import { ChartCard } from './ChartCard'
import { KpiCard } from './KpiCard'
import { EmptyState } from './LoadingState'
import { SortableTh } from './SortableTh'
import { useFetch } from '../lib/api'
import { useSortable } from '../lib/useSortable'
import { useT } from '../lib/i18n'
import { fmtNum, fmtDate } from '../lib/format'

// /api/connectors/catalog — the connectors the organization has added, from
// the Admin API's Connectors API: whether each is enabled, how members sign
// in, how many tools the owner restricted, plus the requests members made for
// connectors from the directory. The server reduces every identity (who added
// a connector, who decided a request) to a kind and never sends tool names.
//
// Usage is joined by NAME — the analytics rows carry connector_name and a
// display name, the catalog a name and its directory name — after folding
// case and punctuation (connectorUsageIndex below). A catalog entry with no
// name match shows '—', and the "no usage" list only appears when at least
// one entry did match: with zero matches the join itself is what failed, not
// adoption.
export type ConnectorUsage = { users: number; uses: number }
type CatalogConnector = {
  id: string | null; name: string | null; directory_name: string | null
  source: 'custom' | 'directory'; enabled: boolean; managed_auth: boolean
  default_permission: string | null; tools_ask: number; tools_blocked: number
  added_by: string | null; url: string | null; created_at: string | null; updated_at: string | null
}
type CatalogRequest = {
  directory_id: string | null; name: string | null; status: string | null; blocked: boolean; in_catalog: boolean
  first_requested_at: string | null; latest_requested_at: string | null; resolved_at: string | null; resolved_by: string | null
}
type Counts = { connectors: number; enabled: number; custom: number; restricted: number; managed_auth: number; requests_pending: number; request_blocks: number }
type CatalogResp = {
  source: string; available?: boolean; reason?: string; partial?: boolean; requests_available?: boolean
  connectors: CatalogConnector[]; requests: CatalogRequest[]; counts: Counts | null
}
type Row = CatalogConnector & { label: string; usage: ConnectorUsage | null }
type K = 'label' | 'source' | 'status' | 'signin' | 'limits' | 'users' | 'uses' | 'added'

// Letters and digits of any script survive the fold: an ASCII-only fold turned a
// Korean name into an empty key and made "사내 Wiki" and "영업 Wiki" one connector.
export const connectorNameKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/**
 * Usage rows → lookup by folded name. One connector reaches the analytics
 * report under several names (checked against live rows, 2026-12):
 * the directory name (`notion`), the name Claude Code gives a claude.ai
 * connector (`claude-ai-notion`), or a UUID whose display name is the
 * readable one. Each row is filed under all of its names, and rows that land
 * on one name are combined — calls add up, users take the larger count
 * (the same person can be in both rows). Plugin-provided servers
 * (`plugin-<plugin>-<server>`) are not organization connectors and stay
 * unmatched.
 */
export function connectorUsageIndex(rows: { name: string; label?: string | null; users: number; uses: number }[]) {
  const by = new Map<string, ConnectorUsage>()
  for (const r of rows) {
    if (r.users === 0 && r.uses === 0) continue
    // Only the exact machine form is a prefix; "Claude AI Search" is a name.
    const names = [r.name, r.label, r.name.replace(/^claude[-_]ai[-_]/i, '')]
    const keys = new Set(names.filter((n): n is string => !!n).map(connectorNameKey).filter(Boolean))
    for (const k of keys) {
      const cur = by.get(k)
      by.set(k, cur ? { users: Math.max(cur.users, r.users), uses: cur.uses + r.uses } : { users: r.users, uses: r.uses })
    }
  }
  return by
}
const PERMISSIONS = ['allow', 'ask', 'blocked']
const REQUEST_STATUS = ['pending', 'approved', 'denied']
const ADDED_BY = ['member', 'api_key', 'anthropic']
const REQUEST_STYLE: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-800', approved: 'bg-emerald-50 text-emerald-700', denied: 'bg-paper-muted text-ink-600',
}

export function ConnectorCatalogCard({ usageByName }: { usageByName: Map<string, ConnectorUsage> }) {
  const t = useT()
  const resp = useFetch<CatalogResp>('/api/connectors/catalog')
  const lookup = (c: CatalogConnector) => {
    for (const k of [c.name, c.directory_name]) {
      const v = k ? usageByName.get(connectorNameKey(k)) : undefined
      if (v) return v
    }
    return null
  }
  const rows: Row[] = (resp.data?.connectors ?? []).map((c) => ({ ...c, label: c.name || c.directory_name || c.id || '—', usage: lookup(c) }))
  const limitCount = (r: Row) => r.tools_ask + r.tools_blocked + (r.default_permission && r.default_permission !== 'allow' ? 1 : 0)
  const { rows: sorted, sortKey, sortDir, toggle } = useSortable<Row, K>(
    rows,
    {
      label: (r) => r.label, source: (r) => r.source, status: (r) => (r.enabled ? 1 : 0),
      signin: (r) => (r.managed_auth ? 1 : 0), limits: (r) => limitCount(r),
      users: (r) => r.usage?.users ?? null, uses: (r) => r.usage?.uses ?? null, added: (r) => r.created_at,
    },
    { initialKey: 'users', initialDir: 'desc' },
  )
  const counts = resp.data?.counts
  const requests = resp.data?.requests ?? []
  // false = a requests listing failed; an empty list then means "unknown", not "none".
  const requestsRead = resp.data?.requests_available !== false
  const matched = rows.filter((r) => r.usage).length
  const unused = rows.filter((r) => r.enabled && !r.usage)
  const permLabel = (v: string) => (PERMISSIONS.includes(v) ? t(`conn.perm.${v}` as 'conn.perm.ask') : v)
  const limitsText = (r: Row) => {
    const parts: string[] = []
    if (r.default_permission && r.default_permission !== 'allow' && r.enabled) parts.push(t('conn.limits.default', { perm: permLabel(r.default_permission) }))
    if (r.tools_ask > 0) parts.push(t('conn.limits.ask', { n: fmtNum(r.tools_ask) }))
    if (r.tools_blocked > 0) parts.push(t('conn.limits.blocked', { n: fmtNum(r.tools_blocked) }))
    return parts.length ? parts.join(', ') : '—'
  }

  let body
  if (resp.loading) body = <div className="px-4 py-6 text-sm text-ink-400">{t('common.loading')}</div>
  else if (resp.error || resp.data?.source === 'upstream_error' || resp.data?.available === false || !counts) {
    body = <div className="px-4 py-2"><EmptyState title={t('conn.unavailable')} hint={t('conn.unavailable.hint')} /></div>
  } else if (rows.length === 0 && requests.length === 0) {
    body = <div className="px-4 py-2"><EmptyState title={t('conn.empty')} /></div>
  } else {
    const th = (label: string, k: K, align: 'left' | 'right' = 'left') =>
      <SortableTh label={label} k={k} sortKey={sortKey} sortDir={sortDir} onClick={toggle} align={align} />
    body = (
      <div className="px-4 pb-4 space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-4">
          <KpiCard accent label={t('conn.kpi.connectors')} value={fmtNum(counts.connectors)}
            hint={t('conn.kpi.connectors.hint', { enabled: fmtNum(counts.enabled), custom: fmtNum(counts.custom) })} />
          <KpiCard label={t('conn.kpi.restricted')} value={fmtNum(counts.restricted)} hint={t('conn.kpi.restricted.hint')} />
          <KpiCard label={t('conn.kpi.managed')} value={fmtNum(counts.managed_auth)} hint={t('conn.kpi.managed.hint')} />
          {requestsRead
            ? <KpiCard label={t('conn.kpi.requests')} value={fmtNum(counts.requests_pending)}
                hint={counts.request_blocks > 0 ? t('conn.kpi.requests.hint_blocks', { n: fmtNum(counts.request_blocks) }) : t('conn.kpi.requests.hint')} />
            : <KpiCard label={t('conn.kpi.requests')} value="—" hint={t('conn.kpi.requests.hint_unavailable')} />}
        </div>
        {resp.data?.partial && (
          <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">{t('conn.partial')}</p>
        )}
        {matched > 0 && unused.length > 0 && (
          <p role="note" className="rounded-lg border border-ink-100 bg-paper-muted/60 px-3 py-2 text-[11.5px] text-ink-600">
            <span className="font-semibold">{t('conn.unused', { n: fmtNum(unused.length) })}</span>
            {' '}
            {unused.slice(0, 12).map((r) => r.label).join(', ')}
            {unused.length > 12 && ` ${t('conn.unused.more', { n: fmtNum(unused.length - 12) })}`}
          </p>
        )}
        {rows.length > 0 && (
          <div className="max-h-[30rem] overflow-auto rounded-lg border border-ink-100 print:max-h-none">
            <table className="w-full text-sm">
              <caption className="sr-only">{t('conn.title')}</caption>
              <thead className="bg-paper-muted/60">
                <tr>
                  {th(t('adopt.col.connector'), 'label')}
                  {th(t('conn.col.source'), 'source')}
                  {th(t('conn.col.status'), 'status')}
                  {th(t('conn.col.signin'), 'signin')}
                  {th(t('conn.col.limits'), 'limits')}
                  {th(t('adopt.col.users'), 'users', 'right')}
                  {th(t('conn.col.uses'), 'uses', 'right')}
                  {th(t('conn.col.added'), 'added', 'right')}
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.id ?? r.label} className="border-t border-ink-100 hover:bg-paper-muted/40">
                    <td className="px-4 py-2 font-medium text-ink-700">{r.label}</td>
                    <td className="px-4 py-2 text-ink-600">{t(r.source === 'custom' ? 'conn.source.custom' : 'conn.source.directory')}</td>
                    <td className="px-4 py-2">
                      {r.enabled
                        ? <span className="text-[11px] text-ink-500">{t('conn.status.enabled')}</span>
                        : <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[11px] text-rose-700">{t('conn.status.blocked')}</span>}
                    </td>
                    <td className="px-4 py-2 text-ink-600">{t(r.managed_auth ? 'conn.signin.managed' : 'conn.signin.individual')}</td>
                    <td className="px-4 py-2 text-ink-600">{limitsText(r)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{r.usage ? fmtNum(r.usage.users) : '—'}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{r.usage ? fmtNum(r.usage.uses) : '—'}</td>
                    <td className="px-4 py-2 text-right tabular-nums text-ink-500"
                      title={r.added_by && ADDED_BY.includes(r.added_by) ? t(`conn.added_by.${r.added_by}` as 'conn.added_by.member') : undefined}>
                      {r.created_at ? fmtDate(r.created_at) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div>
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-500">{t('conn.requests')}</div>
          {!requestsRead && <p role="note" className="mb-1.5 text-xs text-amber-800">{t('conn.requests.unavailable')}</p>}
          {requests.length === 0
            ? requestsRead && <p className="text-xs text-ink-500">{t('conn.requests.none')}</p>
            : (
              <div className="rounded-lg border border-ink-100 overflow-x-auto">
                <table className="w-full text-sm">
                  <caption className="sr-only">{t('conn.requests')}</caption>
                  <thead className="bg-paper-muted/60">
                    <tr className="text-left text-ink-500">
                      <th scope="col" className="px-4 py-2 font-semibold">{t('adopt.col.connector')}</th>
                      <th scope="col" className="px-4 py-2 font-semibold">{t('conn.req.status')}</th>
                      <th scope="col" className="px-4 py-2 font-semibold">{t('conn.req.in_catalog')}</th>
                      <th scope="col" className="px-4 py-2 text-right font-semibold">{t('conn.req.first')}</th>
                      <th scope="col" className="px-4 py-2 text-right font-semibold">{t('conn.req.latest')}</th>
                      <th scope="col" className="px-4 py-2 text-right font-semibold">{t('conn.req.resolved')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map((r, i) => (
                      <tr key={r.directory_id ?? i} className="border-t border-ink-100">
                        <td className="px-4 py-2 font-medium text-ink-700">{r.name ?? '—'}</td>
                        <td className="px-4 py-2">
                          <span className={`rounded px-1.5 py-0.5 text-[11px] ${REQUEST_STYLE[r.status ?? ''] ?? 'bg-paper-muted text-ink-600'}`}>
                            {r.status && REQUEST_STATUS.includes(r.status) ? t(`conn.req.status.${r.status}` as 'conn.req.status.pending') : r.status ?? '—'}
                          </span>
                          {r.blocked && <span className="ml-1.5 text-[11px] text-ink-500">{t('conn.req.blocked')}</span>}
                        </td>
                        <td className="px-4 py-2 text-ink-600">{t(r.in_catalog ? 'conn.req.in_catalog.yes' : 'conn.req.in_catalog.no')}</td>
                        <td className="px-4 py-2 text-right tabular-nums text-ink-500">{r.first_requested_at ? fmtDate(r.first_requested_at) : '—'}</td>
                        <td className="px-4 py-2 text-right tabular-nums text-ink-500">{r.latest_requested_at ? fmtDate(r.latest_requested_at) : '—'}</td>
                        <td className="px-4 py-2 text-right tabular-nums text-ink-500">{r.resolved_at ? fmtDate(r.resolved_at) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      </div>
    )
  }
  return (
    <ChartCard title={t('conn.title')} subtitle={t('conn.sub')}>
      {body}
    </ChartCard>
  )
}
