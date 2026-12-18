import { ChartCard } from './ChartCard'
import { KpiCard } from './KpiCard'
import { EmptyState } from './LoadingState'
import { SortableTh } from './SortableTh'
import { useFetch } from '../lib/api'
import { useSortable } from '../lib/useSortable'
import { useT } from '../lib/i18n'
import { fmtNum, fmtCents, maskEmail } from '../lib/format'
import type { SessionProject } from '../types'

// /api/analytics/session-projects — projects in the new projects experience
// (GET /v1/organizations/analytics/projects, ids `chan_…`), one row per
// project and product summed over the window by the upstream's rollup mode.
// Classic projects stay on the "Top Chat Projects" card: the two endpoints
// list different projects, and an upgraded project appears on both under two
// ids that no field links.
//
// `project_name` is null for a private, deleted or unnamed project and
// `project_status` is null for a deleted one. Spend fields are decimal
// strings in cents, null while spend reporting is off for the organization.
type Resp = { source: string; reason?: string; partial?: boolean; range?: { starting_date: string; ending_date: string }; data: SessionProject[] }
type Row = SessionProject & { key: string; overageCents: number | null; listCents: number | null }
type K = 'project' | 'product' | 'status' | 'users' | 'messages' | 'overage' | 'list' | 'created'

const PRODUCT_LABELS: Record<string, string> = { claude_code: 'Claude Code', chat_cowork_unified: 'Chat & Cowork unified' }
const cents = (v: string | null | undefined) => {
  if (v == null) return null
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : null
}
const sumNullable = (rows: Row[], pick: (r: Row) => number | null) =>
  rows.reduce<number | null>((acc, r) => { const v = pick(r); return v == null ? acc : (acc ?? 0) + v }, null)

export function SessionProjectsCard({ startingDate, endingDate }: { startingDate: string; endingDate: string }) {
  const t = useT()
  const resp = useFetch<Resp>(`/api/analytics/session-projects?starting_date=${startingDate}&ending_date=${endingDate}`)
  const rows: Row[] = (resp.data?.data ?? []).map((p, i) => ({
    ...p,
    key: `${p.project_id ?? i}:${p.product ?? ''}`,
    overageCents: cents(p.estimated_overage_spend),
    listCents: cents(p.attributed_list_price),
  }))
  const { rows: sorted, sortKey, sortDir, toggle } = useSortable<Row, K>(
    rows,
    {
      project: (r) => r.project_name, product: (r) => r.product, status: (r) => r.project_status,
      users: (r) => r.distinct_user_count, messages: (r) => r.message_count,
      overage: (r) => r.overageCents, list: (r) => r.listCents, created: (r) => r.created_by?.email_address,
    },
    { initialKey: 'messages', initialDir: 'desc' },
  )
  const projectCount = new Set(rows.map((r) => r.project_id)).size
  const messages = rows.reduce((a, r) => a + (r.message_count ?? 0), 0)
  const overage = sumNullable(rows, (r) => r.overageCents)
  const list = sumNullable(rows, (r) => r.listCents)
  const served = resp.data?.range
  const statusLabel = (s: string | null | undefined) =>
    (s === 'active' || s === 'archived' ? t(`sproj.status.${s}` as 'sproj.status.active') : s ?? t('sproj.status.deleted'))

  let body
  if (resp.loading) body = <div className="px-4 py-6 text-sm text-ink-400">{t('common.loading')}</div>
  else if (resp.error || resp.data?.source === 'upstream_error') {
    body = <div className="px-4 py-2"><EmptyState title={t('sproj.unavailable')} hint={t('sproj.unavailable.hint')} /></div>
  } else if (rows.length === 0) {
    body = <div className="px-4 py-2"><EmptyState title={t('sproj.empty')} hint={t('sproj.empty.hint')} /></div>
  } else {
    const th = (label: string, k: K, align: 'left' | 'right' = 'right') =>
      <SortableTh label={label} k={k} sortKey={sortKey} sortDir={sortDir} onClick={toggle} align={align} />
    body = (
      <div className="px-4 pb-4 space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-3 print:grid-cols-3 gap-4">
          <KpiCard accent label={t('sproj.kpi.projects')} value={fmtNum(projectCount)} />
          <KpiCard label={t('sproj.kpi.messages')} value={fmtNum(messages)} />
          <KpiCard label={t('sproj.kpi.overage')} value={fmtCents(overage)}
            hint={list == null ? t('sproj.kpi.overage.off') : t('sproj.kpi.overage.hint', { list: fmtCents(list) })} />
        </div>
        {resp.data?.partial && (
          <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">{t('sproj.partial')}</p>
        )}
        <div className="rounded-lg border border-ink-100 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-paper-muted/60">
              <tr>
                {th(t('adopt.col.project'), 'project', 'left')}
                {th(t('sproj.col.product'), 'product', 'left')}
                {th(t('sproj.col.status'), 'status', 'left')}
                {th(t('adopt.col.users'), 'users')}
                {th(t('adopt.col.messages'), 'messages')}
                {th(t('adopt.col.overage'), 'overage')}
                {th(t('adopt.col.list_value'), 'list')}
                {th(t('adopt.col.created'), 'created', 'left')}
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.key} className="border-t border-ink-100 hover:bg-paper-muted/40">
                  <td className="px-4 py-2 font-medium text-ink-700">
                    {r.project_name
                      ? r.project_name
                      : <span className="font-normal text-ink-500">{t('sproj.unnamed')} <span className="text-[11px] text-ink-400">…{(r.project_id ?? '').slice(-6)}</span></span>}
                  </td>
                  <td className="px-4 py-2 text-ink-600">{r.product ? PRODUCT_LABELS[r.product] ?? r.product : '—'}</td>
                  <td className="px-4 py-2 text-ink-600">{statusLabel(r.project_status)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{fmtNum(r.distinct_user_count)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-claude-600 font-medium">{fmtNum(r.message_count)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{fmtCents(r.overageCents)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-ink-500">{fmtCents(r.listCents)}</td>
                  <td className="px-4 py-2 text-ink-500">{r.created_by?.email_address ? maskEmail(r.created_by.email_address) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {served && served.ending_date !== endingDate && (
          <p className="text-[11px] text-ink-500">{t('sproj.served', { start: served.starting_date, end: served.ending_date })}</p>
        )}
      </div>
    )
  }
  return (
    <ChartCard title={t('sproj.title')} subtitle={t('sproj.sub')}>
      {body}
    </ChartCard>
  )
}
