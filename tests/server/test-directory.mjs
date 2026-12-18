// Standalone ESM tests for server/directory.js (Compliance directory + Plugins API shapers).
// Runs with: node tests/server/test-directory.mjs — exit 0 on success, 1 on failure.
import { summarizeOrgDirectory, toPluginCatalog, toConnectorCatalog, scanVerdict, scanReason, ORGANIZATION_ROLES } from '../../server/directory.js'

let n = 0, failed = 0
const ok = (name, cond) => { n++; console.log(`${cond ? 'ok' : 'not ok'} ${n} - ${name}`); if (!cond) failed++ }

// Shapes from the compliance-org-data guide (List organization users +
// List user preferences with include_unset=true).
const raw = {
  org: { uuid: 'o-1', name: 'Acme Engineering', created_at: '2025-06-01T10:00:00Z' },
  users: { ok: true, data: [
    { id: 'u1', email: 'a@x.com', organization_role: 'admin' },
    { id: 'u2', email: 'b@x.com', organization_role: 'user' },
    { id: 'u3', email: 'c@x.com', organization_role: 'user' },
    { id: 'u4', email: 'd@x.com' },
  ] },
  prefs: { ok: true, data: [
    { user: { id: 'u1', email_address: 'a@x.com' }, conversation_preferences: 'Keep answers brief.', cowork_global_instructions: null },
    { user: { id: 'u2', email_address: 'b@x.com' }, conversation_preferences: null, cowork_global_instructions: 'Never delete files.' },
    { user: { id: 'u3', email_address: 'c@x.com' }, conversation_preferences: '   ', cowork_global_instructions: null },
    { user: { id: 'u4', email_address: 'd@x.com' }, conversation_preferences: null, cowork_global_instructions: null },
  ] },
}

const masked = summarizeOrgDirectory(raw)
ok('members = listed organization users', masked.members === 4)
ok('roles counted per organization_role; missing role → unknown', masked.roles.admin === 1 && masked.roles.user === 2 && masked.roles.unknown === 1)
ok('preference counts: whitespace-only text is not "set"', masked.preferences.conversation_set === 1 && masked.preferences.cowork_set === 1
  && masked.preferences.any_set === 2 && masked.preferences.listed === 4)
ok('PRIVACY: a masked session never receives preference text', !('members' in masked.preferences) && !JSON.stringify(masked).includes('Keep answers brief'))
ok('PRIVACY: a masked session never receives member emails', !JSON.stringify(masked).includes('@x.com'))

const admin = summarizeOrgDirectory(raw, { unmask: true })
ok('unmasked admin: only members with saved text are listed', admin.preferences.members.length === 2)
ok('unmasked admin: texts + email carried, blanks normalized to null', admin.preferences.members[0].email === 'a@x.com'
  && admin.preferences.members[0].conversation_preferences === 'Keep answers brief.' && admin.preferences.members[0].cowork_global_instructions === null)

const degraded = summarizeOrgDirectory({ org: raw.org, users: raw.users, prefs: { ok: false, status: 404, data: [] } })
ok('a failed beta preferences walk degrades only that part', degraded.members === 4 && degraded.preferences === null && degraded.errors.preferences === 404)
const noUsers = summarizeOrgDirectory({ org: raw.org, users: { ok: false, status: 403, data: [] }, prefs: raw.prefs })
ok('a 403 on users keeps the preference counts', noUsers.members === null && noUsers.errors.users === 403 && noUsers.preferences.any_set === 2)
ok('a full listing is not partial', masked.partial === false)
ok('a page-capped listing is flagged partial', summarizeOrgDirectory({ org: raw.org, users: { ...raw.users, truncated: true }, prefs: raw.prefs }).partial === true)
ok('documented role list covers the 9 built-in levels', ORGANIZATION_ROLES.length === 9 && ORGANIZATION_ROLES.includes('claude_code_user'))

// Plugins API (GET /v1/organizations/plugins + /plugin_marketplaces).
const { plugins, marketplaces } = toPluginCatalog([
  { id: 'plugin_1', name: 'sales-toolkit', display_name: 'Sales Toolkit', served_version_id: 'pluginver_a', served_version_pinned: true,
    latest_version_id: 'pluginver_b', owner: { type: 'organization' }, marketplace_id: 'marketplace_1',
    organization_installation_preference: 'available', organization_installation_preference_inherited: true,
    content_scan: { status: 'completed', assessment: 'warn', reason: 'credential-exposure' }, reach: 'remote', created_by: { id: 'user_x' }, updated_at: '2026-09-15T14:12:30Z' },
  { id: 'plugin_2', name: 'my-helper', served_version_id: 'pluginver_c', latest_version_id: 'pluginver_c', owner: { type: 'user', user_id: 'user_9' } },
], [{ id: 'marketplace_1', name: 'acme-internal', source: 'github' }])
ok('catalog: marketplace id resolves to its name', plugins[0].marketplace === 'acme-internal')
ok('catalog: a served version behind latest is flagged', plugins[0].update_available === true && plugins[1].update_available === false)
ok('catalog: pinned / installation / scan carried', plugins[0].pinned && plugins[0].installation === 'available' && plugins[0].installation_inherited && plugins[0].scan === 'warn')
ok('catalog: scan reason carried in the underscore spelling', plugins[0].scan_reason === 'credential_exposure' && plugins[1].scan === null && plugins[1].scan_reason === null)
ok('catalog: member-owned plugin → owner "user", display name falls back to name', plugins[1].owner === 'user' && plugins[1].display_name === 'my-helper')
ok('catalog: owner user ids and created_by are dropped', !JSON.stringify(plugins).includes('user_9') && !JSON.stringify(plugins).includes('user_x'))
ok('catalog: marketplaces listed with source', marketplaces[0].name === 'acme-internal' && marketplaces[0].source === 'github')
ok('catalog: empty / missing inputs are safe', toPluginCatalog().plugins.length === 0 && toPluginCatalog(null, null).marketplaces.length === 0)

// ── content scan verdict (Plugins API, GA 2026-12-14) ───────────────────────
ok('scan: a completed scan reads as its assessment', scanVerdict({ status: 'completed', assessment: 'pass', reason: null }) === 'pass'
  && scanVerdict({ status: 'completed', assessment: 'fail', reason: 'hidden_code_execution' }) === 'fail')
ok('scan: completed without an assessment → unknown', scanVerdict({ status: 'completed', assessment: null }) === 'unknown')
ok('scan: an unfinished scan reads as its status', scanVerdict({ status: 'processing' }) === 'processing' && scanVerdict({ status: 'errored' }) === 'errored')
ok('scan: never scanned → null', scanVerdict(null) === null && scanVerdict(undefined) === null && scanVerdict('pass') === null)
ok('scan reason: hyphen and underscore spellings fold to one', scanReason({ reason: 'unanalyzable-binary' }) === 'unanalyzable_binary'
  && scanReason({ reason: 'unanalyzable_binary' }) === 'unanalyzable_binary')
ok('scan reason: absent / empty → null', scanReason({ reason: null }) === null && scanReason({ reason: '' }) === null && scanReason(null) === null)

// ── connector catalog (Connectors API) ──────────────────────────────────────
const who = { type: 'user_actor', user_id: 'user_secret_1', name: 'Dana Owner', email_address: 'dana@x.com' }
const cat = toConnectorCatalog([
  { type: 'connector', id: 'mcpsrv_1', name: 'GitHub', installation_source: 'directory', enabled: true, managed_auth: true,
    url: 'https://mcp.example.com/github', directory_connector: { id: 'mcpd_1', name: 'GitHub', url: 'https://mcp.example.com/github' },
    tool_policies: [{ tool_name: 'create_issue', max_permission: 'ask' }, { tool_name: 'delete_repo', max_permission: 'blocked' }, { tool_name: 'list_repos', max_permission: 'allow' }],
    created_by: who, updated_by: who, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' },
  { type: 'connector', id: 'mcpsrv_2', name: null, installation_source: 'directory', enabled: false, managed_auth: false,
    directory_connector: { id: 'mcpd_2', name: 'Jira', url: 'https://mcp.example.com/jira' },
    tool_policies: [{ tool_name: '*', max_permission: 'blocked' }], created_by: { type: 'api_actor', api_key_id: 'apikey_secret_2' } },
  { type: 'connector', id: 'mcpsrv_3', name: 'Internal Wiki', installation_source: 'custom', enabled: true, managed_auth: false,
    url: 'https://wiki.x.com/mcp', directory_connector: null, tool_policies: [], created_by: { type: 'system_actor', service: 'provisioning' } },
  { type: 'connector', id: 'mcpsrv_4', name: 'Plain', installation_source: 'directory', enabled: true, tool_policies: [], created_by: null },
], [
  { type: 'connector_request', directory_connector: { id: 'mcpd_9', name: 'Figma' }, status: 'pending', blocked: false, connector_id: null,
    created_at: '2026-12-09T03:00:00Z', latest_requested_at: '2026-12-15T08:00:00Z', resolved_at: null, resolved_by: null },
  { type: 'connector_request', directory_connector: { id: 'mcpd_1', name: 'GitHub' }, status: 'approved', blocked: false, connector_id: 'mcpsrv_1',
    created_at: '2026-12-01T00:00:00Z', latest_requested_at: '2026-12-01T00:00:00Z', resolved_at: '2026-12-02T00:00:00Z', resolved_by: who },
  { type: 'connector_request', directory_connector: { id: 'mcpd_7', name: null }, status: 'denied', blocked: true, connector_id: null,
    resolved_by: { type: 'api_actor', api_key_id: 'apikey_secret_2' } },
], [{ directory_connector_id: 'mcpd_7' }])
const [gh, jira, wiki, plain] = cat.connectors
ok('connectors: per-tool limits are counted, tool names are not carried', gh.tools_ask === 1 && gh.tools_blocked === 1
  && gh.default_permission === null && !JSON.stringify(cat).includes('delete_repo'))
ok('connectors: the * entry is the connector-wide default, not a tool', jira.default_permission === 'blocked' && jira.tools_blocked === 0 && jira.enabled === false)
ok('connectors: a nameless connector falls back to its directory name', jira.name === 'Jira' && jira.directory_name === 'Jira')
ok('connectors: source / managed sign-in / url carried', wiki.source === 'custom' && gh.source === 'directory' && gh.managed_auth === true
  && wiki.managed_auth === false && jira.url === 'https://mcp.example.com/jira')
ok('connectors: who added it is reduced to a kind', gh.added_by === 'member' && jira.added_by === 'api_key' && wiki.added_by === 'anthropic' && plain.added_by === null)
ok('connectors: member names, emails, user ids and API key ids are dropped',
  !/user_secret_1|Dana Owner|dana@x\.com|apikey_secret_2/.test(JSON.stringify(cat)))
ok('requests: status, block flag and catalog presence carried', cat.requests[0].status === 'pending' && cat.requests[0].in_catalog === false
  && cat.requests[1].in_catalog === true && cat.requests[1].resolved_by === 'member' && cat.requests[2].blocked === true)
ok('requests: a nameless directory entry falls back to its id', cat.requests[2].name === 'mcpd_7')
ok('counts: totals follow the rows', cat.counts.connectors === 4 && cat.counts.enabled === 3 && cat.counts.custom === 1
  && cat.counts.restricted === 2 && cat.counts.managed_auth === 1 && cat.counts.requests_pending === 1 && cat.counts.request_blocks === 1)
{
  const open = toConnectorCatalog([{ id: 'mcpsrv_9', name: 'Open', enabled: true, tool_policies: [{ tool_name: '*', max_permission: 'allow' }, { tool_name: 'read', max_permission: 'allow' }] }])
  ok('counts: a default of allow (and tools set to allow) is not a restriction', open.connectors[0].default_permission === 'allow' && open.counts.restricted === 0)
}
ok('connectors: empty / missing inputs are safe', toConnectorCatalog().connectors.length === 0 && toConnectorCatalog(null, null, null).counts.connectors === 0)

console.log(`\n1..${n}`)
process.exit(failed === 0 ? 0 : 1)
