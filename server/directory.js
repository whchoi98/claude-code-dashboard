// Pure response shapers for the Compliance directory, Plugins API and
// Connectors API routes (server/index.js). Dependency-free — unit-tested in
// tests/server/test-directory.mjs.

// The built-in membership levels List organization users documents for
// `organization_role` — an axis independent of custom RBAC roles.
export const ORGANIZATION_ROLES = [
  'primary_owner', 'owner', 'admin', 'membership_admin', 'billing',
  'developer', 'claude_code_user', 'user', 'managed',
]

const hasText = (v) => typeof v === 'string' && v.trim().length > 0

/**
 * One linked organization's directory summary.
 *   users — the organization users walk ({ ok, status, data })
 *   prefs — the user_preferences walk with include_unset=true
 * Preference TEXT is user-authored content: it is copied into `members` ONLY
 * when `unmask` comes from a verified 'unmasked' identity (ADR-0020). Every
 * other session receives counts alone — never the text, never per-member rows.
 */
export function summarizeOrgDirectory({ org, users, prefs }, { unmask = false } = {}) {
  const out = {
    uuid: org?.uuid ?? null,
    name: org?.name ?? null,
    members: null,
    roles: null,
    preferences: null,
    // The page cap stopped a listing early: counts cover the first pages only.
    partial: Boolean(users?.truncated || prefs?.truncated),
    errors: {},
  }
  if (users?.ok) {
    const roles = {}
    for (const u of users.data ?? []) {
      const r = u?.organization_role || 'unknown'
      roles[r] = (roles[r] ?? 0) + 1
    }
    out.members = (users.data ?? []).length
    out.roles = roles
  } else if (users) {
    out.errors.users = users.status ?? 0
  }
  if (prefs?.ok) {
    const rows = prefs.data ?? []
    const conversation = rows.filter((r) => hasText(r?.conversation_preferences)).length
    const cowork = rows.filter((r) => hasText(r?.cowork_global_instructions)).length
    const either = rows.filter((r) => hasText(r?.conversation_preferences) || hasText(r?.cowork_global_instructions)).length
    out.preferences = { listed: rows.length, conversation_set: conversation, cowork_set: cowork, any_set: either }
    if (unmask) {
      out.preferences.members = rows
        .filter((r) => hasText(r?.conversation_preferences) || hasText(r?.cowork_global_instructions))
        .map((r) => ({
          email: r?.user?.email_address ?? null,
          conversation_preferences: hasText(r?.conversation_preferences) ? r.conversation_preferences : null,
          cowork_global_instructions: hasText(r?.cowork_global_instructions) ? r.cowork_global_instructions : null,
        }))
    }
  } else if (prefs) {
    out.errors.preferences = prefs.status ?? 0
  }
  return out
}

// A plugin's content scan as ONE verdict for the catalog column. `status`
// says where the scan is (processing | completed | errored); the result of a
// finished scan is `assessment` (pass | warn | fail | unknown). Reading
// `status` alone showed "completed" for a passed and a failed scan alike.
// null = the served version was never scanned.
export function scanVerdict(contentScan) {
  if (!contentScan || typeof contentScan !== 'object') return null
  if (contentScan.status === 'completed') return contentScan.assessment || 'unknown'
  return contentScan.status ?? null
}

// `reason` is spelled with underscores (credential_exposure) — or with
// hyphens when the request sends the retired ce-plugins-2026-09-01 beta
// header. One spelling here, so labels never depend on the header.
export const scanReason = (contentScan) =>
  (typeof contentScan?.reason === 'string' && contentScan.reason ? contentScan.reason.replace(/-/g, '_') : null)

/**
 * Org plugin catalog rows from the Plugins API (GET /v1/organizations/plugins
 * + /plugin_marketplaces). Only catalog metadata — the owner's user id and
 * `created_by` are dropped (identities have no place on a catalog table).
 */
export function toPluginCatalog(plugins = [], marketplaces = []) {
  const marketName = new Map(
    (marketplaces ?? []).map((m) => [m?.id, m?.display_name || m?.name || m?.id]),
  )
  const rows = (plugins ?? []).map((p) => ({
    id: p?.id ?? null,
    name: p?.name ?? null,
    display_name: p?.display_name || p?.name || p?.id || null,
    owner: p?.owner?.type === 'user' ? 'user' : 'organization',
    marketplace: p?.marketplace_id ? (marketName.get(p.marketplace_id) || p.marketplace_id) : null,
    installation: p?.organization_installation_preference ?? null,
    installation_inherited: p?.organization_installation_preference_inherited === true,
    pinned: p?.served_version_pinned === true,
    // A pinned or lagging served version differs from the newest published one.
    update_available: Boolean(p?.latest_version_id && p?.served_version_id && p.latest_version_id !== p.served_version_id),
    reach: p?.reach ?? null,
    scan: scanVerdict(p?.content_scan),
    scan_reason: scanReason(p?.content_scan),
    updated_at: p?.updated_at ?? null,
  }))
  return {
    plugins: rows,
    marketplaces: (marketplaces ?? []).map((m) => ({
      id: m?.id ?? null,
      name: m?.display_name || m?.name || m?.id || null,
      source: m?.source ?? null,
    })),
  }
}

// Who added / decided something, as a KIND only. The Connectors API names the
// member (user id, name, email) or the API key; a catalog needs neither.
const actorKind = (actor) => {
  if (actor?.type === 'user_actor') return 'member'
  if (actor?.type === 'api_actor') return 'api_key'
  if (actor?.type === 'system_actor') return 'anthropic'
  return null
}

/**
 * Org connector catalog from the Admin API's Connectors API (beta
 * ce-connectors-2026-09-16; a Compliance key's read:compliance_org_data covers
 * the reads since 2026-12-09): GET /v1/organizations/connectors,
 * /connector_requests and /connector_request_blocks.
 *
 * `tool_policies` are the MOST the owner lets members allow per tool; the `*`
 * entry is the connector-wide default and `enabled` is false exactly when that
 * entry is `blocked`. Rows carry counts of restricted tools, never the tool
 * names. Member identities (who added a connector, who asked, who decided)
 * are reduced to a kind.
 */
export function toConnectorCatalog(connectors = [], requests = [], blocks = []) {
  const rows = (connectors ?? []).map((c) => {
    const policies = Array.isArray(c?.tool_policies) ? c.tool_policies : []
    const perTool = policies.filter((p) => p?.tool_name !== '*')
    return {
      id: c?.id ?? null,
      name: c?.name || c?.directory_connector?.name || c?.id || null,
      directory_name: c?.directory_connector?.name ?? null,
      source: c?.installation_source === 'custom' ? 'custom' : 'directory',
      enabled: c?.enabled !== false,
      managed_auth: c?.managed_auth === true,
      default_permission: policies.find((p) => p?.tool_name === '*')?.max_permission ?? null,
      tools_ask: perTool.filter((p) => p?.max_permission === 'ask').length,
      tools_blocked: perTool.filter((p) => p?.max_permission === 'blocked').length,
      added_by: actorKind(c?.created_by),
      url: c?.url ?? c?.directory_connector?.url ?? null,
      created_at: c?.created_at ?? null,
      updated_at: c?.updated_at ?? null,
    }
  })
  const reqs = (requests ?? []).map((r) => ({
    directory_id: r?.directory_connector?.id ?? null,
    name: r?.directory_connector?.name || r?.directory_connector?.id || null,
    status: r?.status ?? null,
    blocked: r?.blocked === true,
    // The organization already has this connector, however it was added.
    in_catalog: Boolean(r?.connector_id),
    first_requested_at: r?.created_at ?? null,
    latest_requested_at: r?.latest_requested_at ?? null,
    resolved_at: r?.resolved_at ?? null,
    resolved_by: actorKind(r?.resolved_by),
  }))
  return {
    connectors: rows,
    requests: reqs,
    counts: {
      connectors: rows.length,
      enabled: rows.filter((r) => r.enabled).length,
      custom: rows.filter((r) => r.source === 'custom').length,
      // A default of `allow` is not a limit.
      restricted: rows.filter((r) => (r.default_permission && r.default_permission !== 'allow') || r.tools_ask || r.tools_blocked).length,
      managed_auth: rows.filter((r) => r.managed_auth).length,
      requests_pending: reqs.filter((r) => r.status === 'pending').length,
      request_blocks: (blocks ?? []).length,
    },
  }
}
