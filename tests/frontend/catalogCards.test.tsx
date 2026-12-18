// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectorCatalogCard, connectorNameKey, connectorUsageIndex, type ConnectorUsage } from '../../src/components/ConnectorCatalogCard'
import { PluginCatalogCard } from '../../src/components/PluginCatalogCard'
import { ProjectCostCard } from '../../src/components/ProjectCostCard'
import { SessionProjectsCard } from '../../src/components/SessionProjectsCard'
import { UpstreamChangeNote } from '../../src/components/UpstreamChangeNote'
import { I18nProvider } from '../../src/lib/i18n'
import { OrgProvider } from '../../src/lib/OrgProvider'
import { changesInWindow } from '../../src/lib/upstreamChanges'

// One canned body per API path; anything else answers an empty object.
let bodies: Record<string, unknown>
let requested: URL[]
beforeEach(() => {
  bodies = { '/api/orgs': { orgs: [{ id: 'primary', label: 'Primary' }] } }
  requested = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    requested.push(url)
    return new Response(JSON.stringify(bodies[url.pathname] ?? {}), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
})

const mount = (ui: React.ReactNode) => render(
  <MemoryRouter>
    <I18nProvider>
      <OrgProvider>{ui}</OrgProvider>
    </I18nProvider>
  </MemoryRouter>,
)
const rowOf = (name: string) => screen.getByRole('cell', { name: new RegExp(`^${name}`) }).closest('tr') as HTMLElement

describe('changesInWindow', () => {
  it('reports a change only when the window holds days on both sides of it', () => {
    const ids = (s: string, e: string) => changesInWindow('adoption', s, e).map((c) => c.id)
    expect(ids('2026-12-08', '2026-12-16')).toEqual(['connector_cloud_usage'])
    expect(ids('2026-12-14', '2026-12-18')).toEqual([])   // starts on the change day: every day counted the new way
    expect(ids('2026-12-01', '2026-12-13')).toEqual([])   // ends before it
    expect(ids('2026-11-19', '2026-12-18')).toEqual(['unified_names', 'classic_projects', 'connector_cloud_usage'])
  })
  it('keeps each surface to its own changes', () => {
    expect(changesInWindow('chat', '2026-11-01', '2026-11-30').map((c) => c.id)).toEqual(['web_search', 'unified_sessions'])
    expect(changesInWindow('cowork', '2026-11-01', '2026-11-30').map((c) => c.id)).toEqual(['unified_sessions'])
    expect(changesInWindow('cowork', '', '2026-11-30')).toEqual([])
  })
})

describe('UpstreamChangeNote', () => {
  it('lists the dated changes inside the window and stays silent otherwise', () => {
    const { rerender } = mount(<UpstreamChangeNote surface="chat" startingDate="2026-11-10" endingDate="2026-11-18" />)
    const note = screen.getByRole('note')
    expect(within(note).getByText('2026-11-17')).toBeTruthy()
    expect(within(note).queryByText('2026-11-20')).toBeNull()
    rerender(
      <MemoryRouter><I18nProvider><OrgProvider>
        <UpstreamChangeNote surface="chat" startingDate="2026-12-10" endingDate="2026-12-16" />
      </OrgProvider></I18nProvider></MemoryRouter>,
    )
    expect(screen.queryByRole('note')).toBeNull()
  })
})

describe('PluginCatalogCard', () => {
  const plugin = (over: Record<string, unknown>) => ({
    id: 'plugin_x', name: 'x', display_name: null, owner: 'organization', marketplace: null, installation: 'available',
    installation_inherited: false, pinned: false, update_available: false, reach: 'contained', scan: 'pass', scan_reason: null,
    updated_at: '2026-12-01T00:00:00Z', ...over,
  })
  it('shows the scan verdict with its reason, the reach, and how many plugins need review', async () => {
    bodies['/api/plugins/catalog'] = { source: 'live', marketplaces: [], plugins: [
      plugin({ id: 'p1', name: 'safe-skills' }),
      plugin({ id: 'p2', name: 'binary-tool', scan: 'warn', scan_reason: 'unanalyzable_binary', reach: 'privileged' }),
      plugin({ id: 'p3', name: 'mcp-bridge', reach: 'remote' }),
      plugin({ id: 'p4', name: 'never-scanned', scan: null, reach: null }),
      plugin({ id: 'p5', name: 'future-value', scan: 'quarantined', scan_reason: 'brand_new_reason', reach: 'orbital' }),
    ] }
    mount(<PluginCatalogCard invocationsByName={new Map([['safe-skills', 12]])} />)
    await screen.findByRole('cell', { name: 'safe-skills' })

    expect(within(rowOf('safe-skills')).getByText('Passed')).toBeTruthy()
    expect(within(rowOf('safe-skills')).getByText('12')).toBeTruthy()
    const warned = within(rowOf('binary-tool'))
    expect(warned.getByText('Warning')).toBeTruthy()
    expect(warned.getByText('Binary that cannot be analyzed')).toBeTruthy()
    expect(warned.getByText('Privileged')).toBeTruthy()
    expect(within(rowOf('mcp-bridge')).getByText('Remote')).toBeTruthy()
    expect(within(rowOf('never-scanned')).getByText('Not scanned')).toBeTruthy()
    // Values the API adds later are shown, not hidden.
    const future = within(rowOf('future-value'))
    expect(future.getByText('quarantined')).toBeTruthy()
    expect(future.getByText('brand new reason')).toBeTruthy()
    expect(future.getByText('orbital')).toBeTruthy()
    // warn + remote reach need review; pass, unscanned and unknown values do not.
    expect(screen.getByRole('note').textContent).toContain('2 of 5 plugins need review')
  })
  it('has no review note when nothing is flagged', async () => {
    bodies['/api/plugins/catalog'] = { source: 'live', marketplaces: [], plugins: [plugin({ id: 'p1', name: 'safe-skills' })] }
    mount(<PluginCatalogCard invocationsByName={new Map()} />)
    await screen.findByRole('cell', { name: 'safe-skills' })
    expect(screen.queryByRole('note')).toBeNull()
  })
})

describe('connectorUsageIndex', () => {
  // The three spellings one connector takes in the analytics report.
  const index = connectorUsageIndex([
    { name: 'notion', label: 'notion', users: 1, uses: 4 },
    { name: 'claude-ai-notion', label: 'claude-ai-notion', users: 3, uses: 10 },
    { name: 'claude-ai-google-calendar', label: null, users: 2, uses: 6 },
    { name: '1754e989-1223-48a7-93bf-71eb23f2a6b6', label: 'Internal Wiki', users: 5, uses: 9 },
    { name: 'plugin-context7-context7', label: null, users: 1, uses: 2 },
    { name: 'slack', label: 'Slack', users: 0, uses: 0 },
  ])

  it('files a claude.ai connector under its directory name and combines the rows', () => {
    expect(index.get(connectorNameKey('Notion'))).toEqual({ users: 3, uses: 14 })
    expect(index.get(connectorNameKey('Google Calendar'))).toEqual({ users: 2, uses: 6 })
  })

  it('reaches a UUID-named row through its display name, counted once', () => {
    expect(index.get(connectorNameKey('Internal Wiki'))).toEqual({ users: 5, uses: 9 })
  })

  it('leaves plugin servers and unused rows out of the catalog names', () => {
    expect(index.get(connectorNameKey('Context7'))).toBeUndefined()
    expect(index.get(connectorNameKey('Slack'))).toBeUndefined()
  })

  it('keeps names in other scripts apart and matches them', () => {
    const ko = connectorUsageIndex([
      { name: '사내 Wiki', label: null, users: 2, uses: 30 },
      { name: '영업 Wiki', label: null, users: 4, uses: 100 },
      { name: '문서함', label: null, users: 1, uses: 5 },
    ])
    expect(ko.get(connectorNameKey('사내 Wiki'))).toEqual({ users: 2, uses: 30 })
    expect(ko.get(connectorNameKey('영업 Wiki'))).toEqual({ users: 4, uses: 100 })
    expect(ko.get(connectorNameKey('문서함'))).toEqual({ users: 1, uses: 5 })
    expect(ko.get(connectorNameKey('Wiki'))).toBeUndefined()
  })

  it('strips only the machine prefix, not a name that starts with "Claude AI"', () => {
    const idx = connectorUsageIndex([{ name: 'Claude AI Search', label: null, users: 1, uses: 60 }, { name: 'search', label: null, users: 1, uses: 1 }])
    expect(idx.get(connectorNameKey('Search'))).toEqual({ users: 1, uses: 1 })
    expect(idx.get(connectorNameKey('Claude AI Search'))).toEqual({ users: 1, uses: 60 })
  })
})

describe('ConnectorCatalogCard', () => {
  const connector = (over: Record<string, unknown>) => ({
    id: 'mcpsrv_x', name: 'X', directory_name: 'X', source: 'directory', enabled: true, managed_auth: false,
    default_permission: null, tools_ask: 0, tools_blocked: 0, added_by: 'member', url: null,
    created_at: '2026-10-02T00:00:00Z', updated_at: '2026-11-20T00:00:00Z', ...over,
  })
  const counts = { connectors: 4, enabled: 3, custom: 1, restricted: 2, managed_auth: 1, requests_pending: 1, request_blocks: 0 }
  const usage = new Map<string, ConnectorUsage>([[connectorNameKey('google-drive'), { users: 7, uses: 40 }]])

  it('joins usage by folded name and reports status, limits and requests', async () => {
    bodies['/api/connectors/catalog'] = {
      source: 'live', available: true, counts,
      connectors: [
        connector({ id: 'c1', name: 'Google Drive', directory_name: 'Google Drive', managed_auth: true }),
        connector({ id: 'c2', name: 'Slack', directory_name: 'Slack', tools_ask: 1, tools_blocked: 2 }),
        connector({ id: 'c3', name: 'GitLab', directory_name: 'GitLab', enabled: false, default_permission: 'blocked' }),
        connector({ id: 'c4', name: 'Internal Wiki', directory_name: null, source: 'custom' }),
      ],
      requests: [{ directory_id: 'mcpd_9', name: 'Figma', status: 'pending', blocked: false, in_catalog: false,
        first_requested_at: '2026-12-09T03:00:00Z', latest_requested_at: '2026-12-15T08:00:00Z', resolved_at: null, resolved_by: null }],
    }
    mount(<ConnectorCatalogCard usageByName={usage} />)
    await screen.findByRole('cell', { name: 'Google Drive' })

    const drive = within(rowOf('Google Drive'))
    expect(drive.getByText('7')).toBeTruthy()          // "google-drive" usage matched "Google Drive"
    expect(drive.getByText('40')).toBeTruthy()
    expect(drive.getByText('Managed')).toBeTruthy()
    expect(within(rowOf('Slack')).getByText('1 ask each time, 2 blocked')).toBeTruthy()
    const gitlab = within(rowOf('GitLab'))
    expect(gitlab.getByText('Blocked')).toBeTruthy()
    expect(gitlab.queryByText(/All tools/)).toBeNull()  // a blocked connector is not also listed as a tool limit
    expect(within(rowOf('Internal Wiki')).getByText('Custom')).toBeTruthy()
    // Enabled connectors with no matched usage are named; the blocked one is not.
    const unused = screen.getByText(/enabled connectors had no usage matched/).closest('p') as HTMLElement
    expect(unused.textContent).toContain('2 enabled connectors')
    expect(unused.textContent).toContain('Slack, Internal Wiki')
    expect(unused.textContent).not.toContain('GitLab')
    expect(within(rowOf('Figma')).getByText('Pending')).toBeTruthy()
  })
  it('does not call connectors unused when the name join matched nothing', async () => {
    bodies['/api/connectors/catalog'] = { source: 'live', available: true, counts, connectors: [connector({ id: 'c1', name: 'Slack' })], requests: [] }
    mount(<ConnectorCatalogCard usageByName={new Map()} />)
    await screen.findByRole('cell', { name: 'Slack' })
    expect(screen.queryByText(/no usage matched/)).toBeNull()
    expect(screen.getByText('No member has requested a connector.')).toBeTruthy()
  })
  it('says the requests could not be read instead of claiming there are none', async () => {
    bodies['/api/connectors/catalog'] = {
      source: 'live', available: true, requests_available: false, counts: { ...counts, connectors: 1, requests_pending: 0 },
      connectors: [connector({ id: 'c1', name: 'Slack', directory_name: 'Slack' })], requests: [],
    }
    mount(<ConnectorCatalogCard usageByName={new Map()} />)
    await screen.findByRole('cell', { name: 'Slack' })
    expect(screen.getByText(/requests could not be read, so requests may be missing/i)).toBeTruthy()
    expect(screen.queryByText('No member has requested a connector.')).toBeNull()
    expect(screen.getByText('The requests could not be read')).toBeTruthy()
  })

  it('explains an organization the Connectors API does not serve', async () => {
    bodies['/api/connectors/catalog'] = { source: 'live', available: false, reason: 'upstream 404', connectors: [], requests: [], counts: null }
    mount(<ConnectorCatalogCard usageByName={usage} />)
    expect(await screen.findByText('The connector catalog is not available')).toBeTruthy()
  })
})

describe('ProjectCostCard', () => {
  const body = {
    source: 'live', available: true, period: { starting_date: '2026-12-10', ending_date: '2026-12-16' },
    projects: [
      { project_id: 'claude_proj_01AAA', kind: 'classic', name: 'Billing refactor', status: null, spend_usd: 150, list_usd: 160, requests: 6, share: 0.15 },
      { project_id: 'chan_01BBBXYZ', kind: 'new', name: null, status: 'archived', spend_usd: 50, list_usd: 55, requests: 3, share: 0.05 },
    ],
    unassigned: { spend_usd: 800, list_usd: 900, requests: 40 }, total_spend_usd: 1000, project_spend_usd: 200,
  }
  it('lists projects with their share of all spend and flags a selected group as not applied', async () => {
    bodies['/api/cost/projects'] = body
    mount(<ProjectCostCard startingDate="2026-12-10" endingDate="2026-12-16" groupSelected />)
    await screen.findByRole('cell', { name: 'Billing refactor' })
    expect(requested.some((u) => u.pathname === '/api/cost/projects' && u.searchParams.get('starting_date') === '2026-12-10'
      && u.searchParams.get('ending_date') === '2026-12-16')).toBe(true)
    expect(within(rowOf('Billing refactor')).getByText('Classic')).toBeTruthy()
    expect(within(rowOf('Billing refactor')).getByText('15%')).toBeTruthy()
    const unnamed = within(rowOf('Private or unnamed'))
    expect(unnamed.getByText('…BBBXYZ')).toBeTruthy()
    expect(unnamed.getByText('New experience')).toBeTruthy()
    expect(unnamed.getByText('Archived')).toBeTruthy()
    expect(screen.getByText('20% of all spend in the window')).toBeTruthy()
    expect(screen.getByRole('note').textContent).toContain('organization-wide')
  })
  it('renders nothing when the report is unavailable or no project had spend', async () => {
    bodies['/api/cost/projects'] = { source: 'live', available: false, reason: 'upstream 400', projects: [], unassigned: null }
    const first = mount(<ProjectCostCard startingDate="2026-12-10" endingDate="2026-12-16" groupSelected={false} />)
    await waitFor(() => expect(requested.some((u) => u.pathname === '/api/cost/projects')).toBe(true))
    await waitFor(() => expect(first.container.textContent).toBe(''))
    first.unmount()

    bodies['/api/cost/projects'] = { ...body, projects: [], project_spend_usd: 0 }
    const second = mount(<ProjectCostCard startingDate="2026-12-01" endingDate="2026-12-07" groupSelected={false} />)
    await waitFor(() => expect(requested.some((u) => u.searchParams.get('starting_date') === '2026-12-01')).toBe(true))
    await waitFor(() => expect(second.container.textContent).toBe(''))
  })
})

describe('SessionProjectsCard', () => {
  it('shows named and unnamed projects, masks the creator, and notes a clamped window', async () => {
    bodies['/api/analytics/session-projects'] = {
      source: 'live', range: { starting_date: '2026-12-10', ending_date: '2026-12-16' },
      data: [
        { project_id: 'chan_0001', project_name: 'Vendor review', project_status: 'active', product: 'chat_cowork_unified',
          distinct_user_count: 3, distinct_session_count: null, message_count: 120, estimated_overage_spend: '1250.50',
          attributed_list_price: '1400.00', currency: 'USD', created_at: '2026-12-01T00:00:00Z',
          created_by: { type: 'user', user_id: 'user_1', email_address: 'alice.kim@acme.com' } },
        { project_id: 'chan_0002ZZ', project_name: null, project_status: null, product: 'claude_code',
          distinct_user_count: 1, distinct_session_count: null, message_count: 8, estimated_overage_spend: null,
          attributed_list_price: null, currency: null, created_at: null, created_by: null },
      ],
    }
    mount(<SessionProjectsCard startingDate="2026-12-10" endingDate="2026-12-18" />)
    await screen.findByRole('cell', { name: 'Vendor review' })
    const named = within(rowOf('Vendor review'))
    expect(named.getByText('Chat & Cowork unified')).toBeTruthy()
    expect(named.getByText('$12.51')).toBeTruthy()            // cents → USD
    expect(named.getByText(/^al\*+@acme\.com$/)).toBeTruthy()
    expect(screen.queryByText('alice.kim@acme.com')).toBeNull()
    const unnamed = within(rowOf('Private or unnamed'))
    expect(unnamed.getByText('Deleted')).toBeTruthy()          // null status = a deleted project
    expect(unnamed.getByText('Claude Code')).toBeTruthy()
    expect(screen.getByText('128')).toBeTruthy()               // messages KPI
    expect(screen.getByText(/Data covers 2026-12-10 to 2026-12-16/)).toBeTruthy()
  })
  it('says so when the window has no project activity', async () => {
    bodies['/api/analytics/session-projects'] = { source: 'live', range: { starting_date: '2026-12-10', ending_date: '2026-12-16' }, data: [] }
    mount(<SessionProjectsCard startingDate="2026-12-10" endingDate="2026-12-16" />)
    expect(await screen.findByText('No project activity in this window')).toBeTruthy()
  })
})
