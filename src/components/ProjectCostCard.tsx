import { ChartCard } from './ChartCard'
import { KpiCard } from './KpiCard'
import { SortableTh } from './SortableTh'
import { useFetch } from '../lib/api'
import { useSortable } from '../lib/useSortable'
import { useT } from '../lib/i18n'
import { fmtNum, fmtPct } from '../lib/format'

// /api/cost/projects — spend by claude.ai project from the Usage and Cost
// Analytics API (group_by[]=claude_project_id). One row per project for the
// window, plus `unassigned` for usage outside any project; the rows add up to
// the organization's total, so `share` is of ALL spend.
//
// Always organization-wide: the upstream cannot combine the project dimension
// with an RBAC group, so a selected group does not narrow this card (it says
// so). The card renders nothing when the report is not available to the
// organization or no project had spend — most orgs' spend sits outside
// projects, and an empty card on the Cost page would only add noise.
type ProjectCost = {
  project_id: string; kind: 'classic' | 'new'; name: string | null; status: string | null
  spend_usd: number; list_usd: number; requests: number; share: number
}
type Resp = {
  source: string; available: boolean; reason?: string; stale?: boolean; window_clamped?: boolean
  period?: { starting_date: string; ending_date: string }
  projects: ProjectCost[]
  unassigned: { spend_usd: number; list_usd: number; requests: number } | null
  total_spend_usd?: number
  project_spend_usd?: number
}
type K = 'project' | 'kind' | 'spend' | 'share' | 'list' | 'requests'

const usd = (v: number) => {
  if (v >= 1000) return `$${(v / 1000).toFixed(1)}k`
  if (v >= 10) return `$${v.toFixed(0)}`
  return `$${v.toFixed(2)}`
}

export function ProjectCostCard({ startingDate, endingDate, groupSelected }: { startingDate: string; endingDate: string; groupSelected: boolean }) {
  const t = useT()
  const resp = useFetch<Resp>(`/api/cost/projects?starting_date=${startingDate}&ending_date=${endingDate}`)
  const rows = resp.data?.projects ?? []
  const { rows: sorted, sortKey, sortDir, toggle } = useSortable<ProjectCost, K>(
    rows,
    {
      project: (r) => r.name, kind: (r) => r.kind, spend: (r) => r.spend_usd,
      share: (r) => r.share, list: (r) => r.list_usd, requests: (r) => r.requests,
    },
    { initialKey: 'spend', initialDir: 'desc' },
  )

  if (resp.loading) return null
  if (resp.error) {
    return (
      <div className="rounded-lg border border-ink-100 bg-paper-muted/40 px-4 py-3 text-[12px] text-ink-500 print-hide">
        {t('cost.projects.unavailable')}
      </div>
    )
  }
  const d = resp.data
  if (!d || d.available === false || rows.length === 0) return null

  const total = d.total_spend_usd ?? 0
  const inProjects = d.project_spend_usd ?? 0
  const outside = d.unassigned?.spend_usd ?? 0
  const classic = rows.filter((r) => r.kind === 'classic').length
  const th = (label: string, k: K, align: 'left' | 'right' = 'right') =>
    <SortableTh label={label} k={k} sortKey={sortKey} sortDir={sortDir} onClick={toggle} align={align} />
  return (
    <ChartCard
      title={t('cost.projects.title')}
      subtitle={d.stale ? `${t('cost.projects.sub')} · ${t('cost.groups.stale')}` : t('cost.projects.sub')}
    >
      <div className="px-4 pb-4 space-y-4">
        {groupSelected && (
          <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">{t('cost.projects.org_wide')}</p>
        )}
        <div className="grid grid-cols-2 lg:grid-cols-3 print:grid-cols-3 gap-4">
          <KpiCard accent label={t('cost.projects.kpi.in')} value={usd(inProjects)}
            hint={t('cost.projects.kpi.in.hint', { pct: fmtPct(total > 0 ? inProjects / total : 0) })} />
          <KpiCard label={t('cost.projects.kpi.count')} value={fmtNum(rows.length)}
            hint={t('cost.projects.kpi.count.hint', { classic: fmtNum(classic), fresh: fmtNum(rows.length - classic) })} />
          <KpiCard label={t('cost.projects.kpi.outside')} value={usd(outside)} hint={t('cost.projects.kpi.outside.hint')} />
        </div>
        <div className="max-h-[26rem] overflow-auto rounded-lg border border-ink-100 print:max-h-none">
          <table className="w-full text-sm">
            <caption className="sr-only">{t('cost.projects.title')}</caption>
            <thead className="bg-paper-muted/60">
              <tr>
                {th(t('adopt.col.project'), 'project', 'left')}
                {th(t('cost.projects.col.kind'), 'kind', 'left')}
                {th(t('cost.projects.col.spend'), 'spend')}
                {th(t('cost.projects.col.share'), 'share')}
                {th(t('adopt.col.list_value'), 'list')}
                {th(t('cost.projects.col.requests'), 'requests')}
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.project_id} className="border-t border-ink-100 hover:bg-paper-muted/40">
                  <td className="px-4 py-2 font-medium text-ink-700">
                    {r.name
                      ? r.name
                      : <span className="font-normal text-ink-500">{t('sproj.unnamed')} <span className="text-[11px] text-ink-400">…{r.project_id.slice(-6)}</span></span>}
                    {r.status === 'archived' && <span className="ml-1.5 text-[11px] font-normal text-ink-400">{t('sproj.status.archived')}</span>}
                  </td>
                  <td className="px-4 py-2 text-ink-600">{t(r.kind === 'new' ? 'cost.projects.kind.new' : 'cost.projects.kind.classic')}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-claude-600 font-medium">{usd(r.spend_usd)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{fmtPct(r.share)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-ink-500">{usd(r.list_usd)}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-ink-500">{fmtNum(r.requests)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {d.window_clamped && d.period && (
          <p className="text-[11px] text-ink-500">{t('cost.projects.clamped', { start: d.period.starting_date, end: d.period.ending_date })}</p>
        )}
      </div>
    </ChartCard>
  )
}
