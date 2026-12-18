// Spend by claude.ai project (Usage and Cost Analytics API,
// group_by[]=claude_project_id — 2026-12-10): the pure shapers in
// server/cost-api.js and the REAL /api/cost/projects route against a stubbed
// upstream (query shape, name lookup, >31-day chunk merge, unavailable and
// failure paths, per-org isolation).
// Runs with: node tests/server/test-cost-projects.mjs — exit 0 on success, 1 on failure.
process.env.ANTHROPIC_ANALYTICS_KEY = 'test-analytics-key'
process.env.ANTHROPIC_ANALYTICS_KEY_2 = 'test-analytics-key-2'
process.env.ANTHROPIC_API_URL = 'https://upstream.test'
process.env.AWS_REGION = 'us-east-1'
for (const k of ['CCD_COST_API', 'ARCHIVE_S3_BUCKET', 'ANTHROPIC_COMPLIANCE_KEY']) delete process.env[k]

const { projectCostParamsV2, aggregateProjectCost, V2_ROW_LIMIT } = await import('../../server/cost-api.js')

let n = 0, failed = 0
const ok = (name, cond) => { n++; console.log(`${cond ? 'ok' : 'not ok'} ${n} - ${name}`); if (!cond) failed++ }

const row = (id, amount, list = amount, requests = 1) => ({
  starting_at: '2026-11-01T00:00:00Z', ending_at: '2026-11-04T00:00:00Z',
  group: { claude_project_id: id, product: null, model: null },
  cost: { currency: 'USD', amount, list_amount: list, requests },
})

// ── query shaping ───────────────────────────────────────────────────────────
{
  const p = projectCostParamsV2('2026-11-01', '2026-11-04')
  ok('groups by claude_project_id only', p.getAll('group_by[]').join() === 'claude_project_id')
  ok('no time bucket: one row per project for the window', !p.has('time_bucket_width') && !p.has('order_by'))
  ok('window is [start, exclusive end) at UTC midnight', p.get('starting_at') === '2026-11-01T00:00:00Z' && p.get('ending_at') === '2026-11-04T00:00:00Z')
  ok('asks for the largest page', p.get('limit') === String(V2_ROW_LIMIT))
  ok('never sends an rbac filter (cannot combine with the project dimension)', !p.has('rbac_group_ids[]'))
}

// ── aggregateProjectCost ────────────────────────────────────────────────────
{
  const out = aggregateProjectCost([
    row(null, '80000.000000', '90000.000000', 40),
    row('claude_proj_01AAA', '15000.000000', '16000.000000', 6),
    row('chan_01BBB', '5000.000000', '5500.000000', 3),
    row('claude_proj_01AAA', '1000.500000', '1100.000000', 2),   // same project, a second chunk
    row('claude_proj_01CCC', '0.000000', '0.000000', 0),
  ], { claude_proj_01AAA: { name: 'Billing refactor', status: null }, chan_01BBB: { name: null, status: 'archived' } })
  const [a, b, c] = out.projects
  ok('a null project id is usage outside projects, not a project', out.projects.length === 3
    && out.unassigned.spend_usd === 800 && out.unassigned.list_usd === 900 && out.unassigned.requests === 40)
  ok('cents convert to USD; one project across chunks adds up', a.project_id === 'claude_proj_01AAA' && a.spend_usd === 160.005
    && a.list_usd === 171 && a.requests === 8)
  ok('sorted by spend, highest first', b.project_id === 'chan_01BBB' && c.project_id === 'claude_proj_01CCC')
  ok('kind follows the id prefix', a.kind === 'classic' && b.kind === 'new')
  ok('names and status join by id; unknown or unnamed stays null', a.name === 'Billing refactor' && b.name === null
    && b.status === 'archived' && c.name === null && c.status === null)
  ok('totals: projects + outside projects = everything', out.project_spend_usd === 210.005 && out.total_spend_usd === 1010.005)
  ok('share is of ALL spend in the window', a.share === Number((160.005 / 1010.005).toFixed(4)) && c.share === 0)
}
{
  const out = aggregateProjectCost([{ group: { claude_project_id: 'claude_proj_01DDD' }, cost: { amount: '2500.000000', requests: 1 } }])
  ok('a row without a list price counts its amount as the list price', out.projects[0].spend_usd === 25 && out.projects[0].list_usd === 25)
}
{
  const empty = aggregateProjectCost(null)
  ok('empty / malformed input is safe', empty.projects.length === 0 && empty.total_spend_usd === 0 && empty.unassigned.requests === 0
    && aggregateProjectCost([{ cost: null }, null]).projects.length === 0)
}

// ── /api/cost/projects against a stubbed upstream ───────────────────────────
const realFetch = globalThis.fetch
const upstream = []            // { path, params, beta, key }
let scenario = () => null      // (path, params, key) → { status, body } | null

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
function defaultUpstream(path, params, key) {
  if (path === '/v1/organizations/analytics/cost') {
    const start = (params.get('starting_at') || '').slice(0, 10)
    if (key === 'test-analytics-key-2') {
      return json(200, { data: [row(null, '300.000000'), row('claude_proj_02ORG', '700.000000')], has_more: false, data_refreshed_at: '2026-12-18T02:00:00Z' })
    }
    return json(200, { data: [
      row(null, '80000.000000', '90000.000000', 40),
      row('claude_proj_01AAA', start === '2026-11-01' ? '15000.000000' : '100.000000', '16000.000000', 6),
      row('chan_01BBB', '5000.000000', '5500.000000', 3),
    ], has_more: false, next_page: null, data_refreshed_at: '2026-12-18T02:00:00Z' })
  }
  if (path === '/v1/organizations/analytics/apps/chat/projects') {
    // Each org's listing also carries a wrong name for the OTHER org's
    // project, so a name cache shared between orgs shows up as that name.
    return json(200, { data: key === 'test-analytics-key-2'
      ? [{ project_id: 'claude_proj_02ORG', project_name: 'Org two project' }, { project_id: 'claude_proj_01AAA', project_name: 'From the org2 listing' }]
      : [{ project_id: 'claude_proj_01AAA', project_name: 'Billing refactor' }, { project_id: 'claude_proj_02ORG', project_name: 'From the primary listing' }], next_page: null })
  }
  if (path === '/v1/organizations/analytics/projects') {
    return json(200, { data: [{ project_id: 'chan_01BBB', project_name: null, project_status: 'active' }], next_page: null })
  }
  return json(404, { error: { message: `unstubbed ${path}` } })
}
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url))
  if (u.hostname !== 'upstream.test') return realFetch(url, init)
  const key = init.headers?.['x-api-key'] || null
  upstream.push({ path: u.pathname, params: u.searchParams, beta: init.headers?.['anthropic-beta'] || null, key })
  const forced = scenario(u.pathname, u.searchParams, key)
  return forced ? json(forced.status, forced.body) : defaultUpstream(u.pathname, u.searchParams, key)
}

const { default: express } = await import('express')
const { registerAwsRoutes } = await import('../../server/aws.js')
const app = express()
registerAwsRoutes(app, { fetchAnalytics: async () => ({}) })
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
const base = `http://127.0.0.1:${server.address().port}`
const get = async (path) => { const r = await realFetch(base + path); return { status: r.status, body: await r.json() } }
const calls = (suffix) => upstream.filter((c) => c.path.endsWith(suffix))
const reset = () => { upstream.length = 0 }

try {
  // The name lookup fails for org2 first, so this also shows a failed lookup
  // neither fails the report nor leaks another org's names.
  {
    scenario = (path, _p, key) => (key === 'test-analytics-key-2' && path.endsWith('/projects') ? { status: 500, body: {} } : null)
    const r = await get('/api/cost/projects?org=org2&starting_date=2026-11-01&ending_date=2026-11-03')
    scenario = () => null
    ok('a failed name lookup still answers the report', r.status === 200 && r.body.available === true && r.body.projects.length === 1)
    ok('…with the project unnamed', r.body.projects[0].project_id === 'claude_proj_02ORG' && r.body.projects[0].name === null)
    ok('org2 is served with the org2 key', upstream.every((c) => c.key === 'test-analytics-key-2'))
    reset()
  }

  {
    const r = await get('/api/cost/projects?starting_date=2026-11-01&ending_date=2026-11-03')
    ok('/cost/projects answers 200 with live rows', r.status === 200 && r.body.source === 'live' && r.body.available === true)
    const cost = calls('/analytics/cost')
    ok('one cost call for a ≤31-day window, on the new API with its beta header', cost.length === 1 && cost[0].beta === 'analytics-usage-cost-2026-08-24')
    ok('the cost call groups by project over [start, end + 1)', cost[0].params.getAll('group_by[]').join() === 'claude_project_id'
      && cost[0].params.get('starting_at') === '2026-11-01T00:00:00Z' && cost[0].params.get('ending_at') === '2026-11-04T00:00:00Z'
      && !cost[0].params.has('time_bucket_width'))
    ok('no legacy report is called', !upstream.some((c) => /cost_report|usage_report/.test(c.path)))
    const names = upstream.filter((c) => c.path.endsWith('/projects'))
    ok('names come from both project endpoints in rollup mode, without an end date', names.length === 2
      && names.every((c) => c.params.has('starting_date') && !c.params.has('ending_date') && !c.params.has('date') && !c.beta))
    const [a, b] = r.body.projects
    ok('classic project carries its name', a.project_id === 'claude_proj_01AAA' && a.name === 'Billing refactor' && a.kind === 'classic' && a.spend_usd === 150)
    ok('a private / unnamed project in the new experience stays unnamed, with its status', b.project_id === 'chan_01BBB' && b.name === null && b.kind === 'new' && b.status === 'active')
    ok('usage outside projects and the totals are reported', r.body.unassigned.spend_usd === 800 && r.body.total_spend_usd === 1000 && r.body.project_spend_usd === 200)
    ok('period and refresh watermark pass through', r.body.period.starting_date === '2026-11-01' && r.body.period.ending_date === '2026-11-03'
      && r.body.data_refreshed_at === '2026-12-18T02:00:00Z')
    ok('primary names come from the primary listing only', !/Org two|org2 listing/.test(JSON.stringify(r.body)))
    reset()
  }

  {
    const again = await get('/api/cost/projects?starting_date=2026-11-01&ending_date=2026-11-03')
    ok('the same window is served from the cost cache', again.status === 200 && upstream.length === 0)
    const other = await get('/api/cost/projects?starting_date=2026-11-02&ending_date=2026-11-03')
    ok('another window re-queries cost but reuses the cached names', other.status === 200 && calls('/analytics/cost').length === 1
      && !upstream.some((c) => c.path.endsWith('/projects')))
    reset()
  }

  {
    // 71 days → three ≤31-day chunks, rows merged per project.
    const r = await get('/api/cost/projects?starting_date=2026-09-01&ending_date=2026-11-10')
    const cost = calls('/analytics/cost')
    ok('a >31-day window is chunked', r.status === 200 && cost.length === 3)
    ok('each chunk spans at most 31 days', cost.every((c) => (Date.parse(c.params.get('ending_at')) - Date.parse(c.params.get('starting_at'))) / 86_400_000 <= 31))
    ok('project rows merge across chunks', r.body.projects.length === 2 && r.body.projects.find((p) => p.project_id === 'chan_01BBB').spend_usd === 150
      && r.body.unassigned.spend_usd === 2400)
    reset()
  }

  {
    scenario = (path) => (path.endsWith('/analytics/cost') ? { status: 400, body: { error: { message: 'group_by[] value not supported' } } } : null)
    const r = await get('/api/cost/projects?starting_date=2026-10-01&ending_date=2026-10-03')
    ok('a rejected project grouping answers available:false, not an error', r.status === 200 && r.body.available === false
      && r.body.reason === 'upstream 400' && r.body.projects.length === 0)
    ok('…and never falls back to a legacy report', !upstream.some((c) => /cost_report/.test(c.path)))
    reset()

    scenario = (path) => (path.endsWith('/analytics/cost') ? { status: 500, body: {} } : null)
    const down = await get('/api/cost/projects?starting_date=2026-10-05&ending_date=2026-10-06')
    ok('a transient upstream failure is a 502 (nothing cached)', down.status === 502 && down.body.error === 'upstream_error')
    scenario = () => null
    const back = await get('/api/cost/projects?starting_date=2026-10-05&ending_date=2026-10-06')
    ok('…and the next request succeeds', back.status === 200 && back.body.available === true)
    reset()
  }

  {
    const r = await get('/api/cost/projects?org=org2&starting_date=2026-11-05&ending_date=2026-11-06')
    ok('org2 rows are org2 data', r.status === 200 && r.body.total_spend_usd === 10 && r.body.projects[0].project_id === 'claude_proj_02ORG')
    // org2's own lookup failed above and is still cooling down, so its project
    // has no name yet — a name here could only have come from primary's cache.
    ok('org2 never borrows primary\'s cached names', r.body.projects[0].name === null && !upstream.some((c) => c.key !== 'test-analytics-key-2'))
  }
} finally {
  server.close()
  globalThis.fetch = realFetch
}

console.log(`\n${failed === 0 ? 'PASS' : 'FAIL'}: ${n - failed}/${n}`)
process.exit(failed === 0 ? 0 : 1)
