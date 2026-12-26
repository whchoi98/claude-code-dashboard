// Standalone ESM test for server/chat-tools.js pure helpers.
// Runs with: node tests/server/test-chat-tools.mjs
// Exit code 0 on success, 1 on any failure (TAP-like output).

import {
  maskEmail, maskEmailsDeep, historyToBedrockMessages,
  parseFollowups, rankUsers, compactOverview, textBlockSeparator, blocksToBedrockContent,
} from '../../server/chat-tools.js'

let testNum = 0
let failed = 0
function ok(name, cond) {
  testNum += 1
  if (cond) { console.log(`ok ${testNum} - ${name}`) }
  else { failed += 1; console.log(`not ok ${testNum} - ${name}`) }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// maskEmail
ok('maskEmail keeps 2 chars + domain', maskEmail('alice.kim@acme.com') === 'al*******@acme.com')
ok('maskEmail short local untouched', maskEmail('ab@x.com') === 'ab@x.com')
ok('maskEmail null → empty', maskEmail(null) === '')

// maskEmailsDeep
ok('maskEmailsDeep masks nested', eq(
  maskEmailsDeep({ rows: [{ user_email: 'bob.lee@acme.com', n: 5 }] }),
  { rows: [{ user_email: 'bo*****@acme.com', n: 5 }] },
))
ok('maskEmailsDeep leaves non-emails', maskEmailsDeep('hello world') === 'hello world')
// percent-encoded emails inside recorded urls/bodies (compliance_daily payload)
ok('maskEmailsDeep masks %40-encoded in url', maskEmailsDeep('GET /v1/users?email=alice%40acme.com') === 'GET /v1/users?email=al***%40acme.com')
ok('maskEmailsDeep masks %40 with +tag encoding', maskEmailsDeep('email=bob%2Btag%40acme.com') === 'email=bo***%40acme.com')
ok('maskEmailsDeep leaves email-free urls alone', maskEmailsDeep('https://api.anthropic.com/v1/compliance/activities?limit=100') === 'https://api.anthropic.com/v1/compliance/activities?limit=100')

// historyToBedrockMessages
ok('history maps roles + drops empties', eq(
  historyToBedrockMessages([
    { role: 'user', text: 'hi' },
    { role: 'assistant', text: '' },
    { role: 'assistant', text: 'hello' },
  ]),
  [
    { role: 'user', content: [{ text: 'hi' }] },
    { role: 'assistant', content: [{ text: 'hello' }] },
  ],
))
ok('history drops leading assistant', eq(
  historyToBedrockMessages([{ role: 'assistant', text: 'x' }, { role: 'user', text: 'q' }]),
  [{ role: 'user', content: [{ text: 'q' }] }],
))
ok('history caps to last 12 turns', historyToBedrockMessages(
  Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `m${i}` })),
).length <= 12)

// parseFollowups
ok('parseFollowups reads schema object, caps at 3', eq(
  parseFollowups('{"questions":["Q1?","Q2?","Q3?","Q4?"]}'),
  ['Q1?', 'Q2?', 'Q3?'],
))
ok('parseFollowups wrong shape → []', eq(parseFollowups('{"questions":"x"}'), []))
ok('parseFollowups garbage → []', eq(parseFollowups('no questions here'), []))

// textBlockSeparator — a later hop's "## Heading" must start its own paragraph
ok('textBlockSeparator: nothing streamed yet → no break', textBlockSeparator('') === '')
ok('textBlockSeparator: pre-tool line → paragraph break', textBlockSeparator('데이터를 가져오겠습니다!') === '\n\n')
ok('textBlockSeparator: one trailing newline → one more', textBlockSeparator('Done.\n') === '\n')
ok('textBlockSeparator: already a paragraph end → none', textBlockSeparator('Done.\n\n') === '')

// blocksToBedrockContent — reasoning blocks go back unchanged
const redactedBytes = new Uint8Array([1, 2, 3])
const hopContent = blocksToBedrockContent([
  { type: 'reasoning', text: 'Checking cost first.', signature: 'sig-abc' },
  undefined,
  { type: 'tool', toolUseId: 'tu1', name: 'get_cost_summary', json: '{"starting_date":"2026-10-01"}' },
])
ok('blocksToBedrockContent: reasoning keeps text + signature, in stream order', eq(hopContent, [
  { reasoningContent: { reasoningText: { text: 'Checking cost first.', signature: 'sig-abc' } } },
  { toolUse: { toolUseId: 'tu1', name: 'get_cost_summary', input: { starting_date: '2026-10-01' } } },
]))
ok('blocksToBedrockContent: a thinking block with no text keeps its signature', eq(
  blocksToBedrockContent([{ type: 'reasoning', text: '', signature: 'sig-xyz' }]),
  [{ reasoningContent: { reasoningText: { text: '', signature: 'sig-xyz' } } }],
))
ok('blocksToBedrockContent: redacted reasoning passes the bytes through',
  blocksToBedrockContent([{ type: 'reasoning', text: '', signature: '', redacted: redactedBytes }])[0]
    .reasoningContent.redactedContent === redactedBytes)
ok('blocksToBedrockContent: unsigned reasoning omits signature', eq(
  blocksToBedrockContent([{ type: 'reasoning', text: 'note', signature: '' }]),
  [{ reasoningContent: { reasoningText: { text: 'note' } } }],
))
ok('blocksToBedrockContent: text + empty tool input', eq(
  blocksToBedrockContent([{ type: 'text', text: 'Answer' }, { type: 'tool', toolUseId: 't2', name: 'get_analytics_overview', json: '' }]),
  [{ text: 'Answer' }, { toolUse: { toolUseId: 't2', name: 'get_analytics_overview', input: {} } }],
))

// rankUsers (UserRecord shape from src/types.ts)
const U = (email, loc, commits) => ({
  user: { id: email, email_address: email },
  claude_code_metrics: {
    core_metrics: { distinct_session_count: 1, commit_count: commits, pull_request_count: 0,
      lines_of_code: { added_count: loc, removed_count: 0 } },
    tool_actions: { edit_tool: { accepted_count: 8, rejected_count: 2 },
      multi_edit_tool: { accepted_count: 0, rejected_count: 0 },
      write_tool: { accepted_count: 0, rejected_count: 0 },
      notebook_edit_tool: { accepted_count: 0, rejected_count: 0 } },
  },
})
const ranked = rankUsers([U('a@x.com', 10, 1), U('bob@x.com', 500, 9)], { limit: 5 })
ok('rankUsers sorts by activity desc', ranked[0].email === 'bo*@x.com' || ranked[0].email.startsWith('bo'))
ok('rankUsers masks email', !ranked.some((r) => r.email.includes('bob@')))
ok('rankUsers honors limit', rankUsers([U('a@x.com', 1, 0), U('b@x.com', 2, 0), U('c@x.com', 3, 0)], { limit: 2 }).length === 2)
ok('rankUsers query filter', rankUsers([U('alice@x.com', 1, 0), U('bob@x.com', 2, 0)], { query: 'alice' }).length === 1)

// compactOverview
const snap = {
  window: { starting_date: '2026-05-20', ending_date: '2026-06-03' },
  summaries: [{ daily_active_user_count: 40, weekly_active_user_count: 90, assigned_seat_count: 120 }],
  users_today: [U('a@x.com', 1, 0), U('b@x.com', 2, 0)],
  skills: [{ skill_name: 'pdf', distinct_user_count: 12 }, { skill_name: 'sql', distinct_user_count: 3 }],
  connectors: [{ connector_name: 'github', distinct_user_count: 30 }],
}
const ov = compactOverview(snap)
ok('compactOverview drops raw user list', ov.users_today === undefined && ov.active_user_count === 2)
ok('compactOverview keeps summaries + seats', ov.summaries.length === 1)
ok('compactOverview top skills sorted', ov.top_skills[0].skill_name === 'pdf')

import { TOOL_SPECS, CHAT_SYSTEM_PROMPT, makeToolRunner } from '../../server/chat-tools.js'

ok('TOOL_SPECS has 5 tools', TOOL_SPECS.length === 5)
ok('TOOL_SPECS names', eq(
  TOOL_SPECS.map((t) => t.toolSpec.name).sort(),
  ['get_analytics_overview', 'get_cost_summary', 'get_user_usage', 'run_athena_sql', 'search_users'],
))
// Recent-day strategy: the prompt must forbid a bare "no data" for buffer
// days and point at both recent-capable sources.
const bufPrompt = CHAT_SYSTEM_PROMPT('en', '2026-07-28')
ok('prompt has buffer-day strategy', bufPrompt.includes('NEVER reply "no data"')
  && bufPrompt.includes('get_user_usage') && bufPrompt.includes('compliance_daily'))
ok('system prompt localized ko', CHAT_SYSTEM_PROMPT('ko', '2026-06-09').includes('한국어'))
// Multi-org: the optional 3rd arg pins the session to one org; omitting it
// (legacy callers / single-org deployments) leaves the prompt org-free.
ok('system prompt org-free by default', !CHAT_SYSTEM_PROMPT('en', '2026-07-21').includes('scoped to the organization'))
const org2Prompt = CHAT_SYSTEM_PROMPT('en', '2026-07-21', { id: 'org2', label: 'Acme EU' })
ok('system prompt names the org2 label', org2Prompt.includes('"Acme EU"') && org2Prompt.includes('(org2)'))
ok('system prompt routes org2 to *_org2 tables', org2Prompt.includes('claude_code_analytics_org2'))
const primaryPrompt = CHAT_SYSTEM_PROMPT('en', '2026-07-21', { id: 'primary', label: 'Org 1' })
ok('system prompt routes primary to unsuffixed tables', primaryPrompt.includes('use the unsuffixed tables'))
ok('athena tool hint mentions the *_org2 twins', TOOL_SPECS.find((t) => t.toolSpec.name === 'run_athena_sql').toolSpec.description.includes('summaries_daily_org2'))

// makeToolRunner with stubbed deps
const runner = makeToolRunner({
  fetchAnalytics: async () => snap,
  runAthenaSafe: async (sql) => ({ columns: ['user_email'], rows: [{ user_email: 'xyz@y.com' }] }),
  fetchCostSummary: async () => ({ totals: { net_spend_usd: 5 } }),
  fetchUserUsage: async ({ starting_date, ending_date }) => ({
    period: { starting_date, ending_date },
    data_refreshed_at: '2026-07-28T00:50:00Z',
    span_clamped: true,   // must survive into the tool payload
    stale: true,
    users: [
      { email: 'light@x.com', name: null, requests: 3, input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      { email: 'heavy@x.com', name: 'Real Person Name', requests: 900, input_tokens: 999, output_tokens: 500, total_tokens: 1499 },
      { email: 'mid@x.com', name: null, requests: 40, input_tokens: 100, output_tokens: 50, total_tokens: 150 },
    ],
  }),
})
ok('runner overview ok', (await runner('get_analytics_overview', {})).data.active_user_count === 2)
ok('runner athena masks emails', (await runner('run_athena_sql', { sql: 'SELECT 1' })).data.rows[0].user_email.includes('*'))
ok('runner unknown tool → error', (await runner('nope', {})).ok === false)
// get_user_usage: ranked by requests desc, masked, period passthrough, limit clamped
const uu = await runner('get_user_usage', { starting_date: '2026-07-27', ending_date: '2026-07-27', limit: 2 })
ok('user_usage ok + rowCount respects limit', uu.ok === true && uu.rowCount === 2)
ok('user_usage ranked by requests desc', uu.data.users[0].requests === 900 && uu.data.users[1].requests === 40)
ok('user_usage masks emails', uu.data.users[0].email.includes('*') && !uu.data.users[0].email.startsWith('heavy@'))
ok('user_usage keeps full user_count + period', uu.data.user_count === 3 && uu.data.period.starting_date === '2026-07-27')
const uuBadLimit = await runner('get_user_usage', { starting_date: '2026-07-27', ending_date: '2026-07-27', limit: 9999 })
ok('user_usage limit hard-capped at 100', uuBadLimit.rowCount === 3) // 3 users < cap, no throw
// Privacy: real names must NEVER reach the model — masked email is the only
// identity key (a name next to a masked email fully re-identifies the person).
ok('user_usage strips real names', uu.data.users.every((u) => !('name' in u))
  && !JSON.stringify(uu.data).includes('Real Person Name'))
// Degrade/clamp flags pass through so the model can state the served window.
ok('user_usage passes span_clamped + stale through', uu.data.span_clamped === true && uu.data.stale === true)

// ── unmask option (identity-aware masking, ADR-0020) ───────────────────────
// A runner built with unmask:true serves an 'unmasked'-group admin session:
// tool results keep RAW emails. Real-name stripping is NOT relaxed — the raw
// email already identifies, names stay out of the model context either way.
const unmaskedRunner = makeToolRunner({
  // maskable local part (>2 chars) — 'a@x.com'-style fixtures mask to
  // themselves and would make the raw-email assertions vacuous.
  fetchAnalytics: async () => ({ ...snap, users_today: [U('longname@x.com', 1, 0)] }),
  runAthenaSafe: async () => ({ columns: ['user_email'], rows: [{ user_email: 'xyz@y.com' }] }),
  fetchCostSummary: async () => ({ totals: { net_spend_usd: 5 } }),
  fetchUserUsage: async ({ starting_date, ending_date }) => ({
    period: { starting_date, ending_date },
    users: [{ email: 'heavy@x.com', name: 'Real Person Name', requests: 900, input_tokens: 999, output_tokens: 500, total_tokens: 1499 }],
  }),
  unmask: true,
})
ok('unmask: athena rows keep raw emails',
  (await unmaskedRunner('run_athena_sql', { sql: 'SELECT 1' })).data.rows[0].user_email === 'xyz@y.com')
const unmaskSearch = await unmaskedRunner('search_users', {})
ok('unmask: search_users keeps raw emails', unmaskSearch.data.users[0].email === 'longname@x.com')
const unmaskUu = await unmaskedRunner('get_user_usage', { starting_date: '2026-08-10', ending_date: '2026-08-10' })
ok('unmask: user_usage keeps raw emails', unmaskUu.data.users[0].email === 'heavy@x.com')
ok('unmask: user_usage STILL strips real names', unmaskUu.data.users.every((u) => !('name' in u))
  && !JSON.stringify(unmaskUu.data).includes('Real Person Name'))
// The system prompt must match the session: masked sessions keep the
// echo-masked-emails mandate; unmasked sessions must NOT instruct the model
// that emails are masked (it would hedge or refuse to show them).
{
  const failing = makeToolRunner({
    fetchAnalytics: async () => ({}), fetchCostSummary: async () => ({}), fetchUserUsage: async () => ({}),
    runAthenaSafe: async () => { throw new Error("INVALID_CAST_ARGUMENT: Cannot cast 'alice.kim@acme.com' to INT") },
  })
  const r = await failing('run_athena_sql', { sql: 'SELECT 1' })
  ok('tool error messages are email-masked for masked sessions', r.ok === false && !r.data.error.includes('alice.kim@') && r.data.error.includes('@acme.com'))
}
ok('default prompt keeps masked-email mandate', CHAT_SYSTEM_PROMPT('en', '2026-08-11').includes('already masked'))
const unmaskPrompt = CHAT_SYSTEM_PROMPT('en', '2026-08-11', null, true)
ok('unmask prompt drops masked-email mandate', !unmaskPrompt.includes('already masked'))
ok('unmask prompt states emails are real', unmaskPrompt.includes('REAL') || unmaskPrompt.includes('unmasked'))
ok('only admin sessions are told archived audit names are visible',
  unmaskPrompt.includes('archived before 2026-09-24') && !CHAT_SYSTEM_PROMPT('en', '2026-09-26').includes('archived before 2026-09-24'))

// clampChatUserWindow (aws.js pure export) — the chat-side 31-day span cap.
const { clampChatUserWindow } = await import('../../server/aws.js')
const NOW = new Date('2026-07-28T12:00:00Z')
const c1 = clampChatUserWindow({ starting_date: '2026-07-27', ending_date: '2026-07-27' }, NOW)
ok('clamp: single day untouched', c1.starting_date === '2026-07-27' && c1.ending_date === '2026-07-27' && c1.span_clamped === false)
const c2 = clampChatUserWindow({ starting_date: '2026-06-28', ending_date: '2026-07-28' }, NOW)
ok('clamp: exactly 31 days untouched', c2.span_clamped === false && c2.starting_date === '2026-06-28')
const c3 = clampChatUserWindow({ starting_date: '2025-07-28', ending_date: '2026-07-28' }, NOW)
ok('clamp: 1-year ask → newest 31 days + flag', c3.span_clamped === true && c3.starting_date === '2026-06-28' && c3.ending_date === '2026-07-28')

console.log(`\n1..${testNum}`)
process.exit(failed === 0 ? 0 : 1)
