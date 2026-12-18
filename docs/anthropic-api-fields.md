# Anthropic API field reference

> Scope: documents the **upstream Anthropic API contract** (Analytics + Compliance) as consumed by this dashboard. For the project's own `/api/*` proxy surface, see [`api-reference.md`](./api-reference.md).

This file is the source of truth for "what fields does Anthropic actually return" — extracted from `src/types.ts`, `server/aws.js`, `server/index.js`, `collector/handler.js`, and `src/pages/Compliance.tsx`. Update it when you discover a new field; the LLM SQL prompt in `server/aws.js` and the Glue schema in `collector/glue-schemas.md` should be kept in lockstep.

| Family | Base URL | Auth header | Key scope |
|---|---|---|---|
| Analytics — productivity + cost | `https://api.anthropic.com/v1/organizations/analytics/*` | `x-api-key: sk-ant-api01-…` | Analytics |
| Compliance | `https://api.anthropic.com/v1/compliance/*` | `x-api-key: sk-ant-api01-…` | Compliance |
| Admin (still wired but not the primary cost path in v0.5.x) | `https://api.anthropic.com/v1/organizations/usage_report/*` + `/cost_report` | `x-api-key: sk-ant-admin01-…` | Admin |

All three keys also need the `anthropic-version: 2023-06-01` header.

---

## 0. Official Anthropic documentation

The tables below were reverse-engineered from the live API responses observed by this project — they reflect what the dashboard actually consumes, not necessarily everything Anthropic publishes. **Always cross-check against the canonical docs before relying on a field, especially when adding a new endpoint or chasing a schema change.**

### Analytics API

| Doc | URL |
|---|---|
| Claude Enterprise Analytics API — overview, scopes, freshness, all `/v1/organizations/analytics/*` endpoints (users, summaries, skills, connectors, plugins, artifacts, chat projects, cost_report, usage_report, user_cost_report, user_usage_report) | <https://platform.claude.com/docs/en/manage-claude/analytics-api> |
| Endpoint reference (field-level; `.md` suffix = raw markdown) | <https://platform.claude.com/docs/en/api/beta/organization/analytics> |
| Claude Code Analytics API — the Admin-key `usage_report/claude_code` endpoint (not the dashboard's primary path) | <https://platform.claude.com/docs/en/manage-claude/claude-code-analytics-api> |

### Compliance API

| Doc | URL |
|---|---|
| Compliance API — overview | <https://platform.claude.com/docs/en/manage-claude/compliance-api> |
| Get access (key provisioning + scopes) | <https://platform.claude.com/docs/en/manage-claude/compliance-api-access> |
| Activity Feed — query patterns, pagination semantics, retention | <https://platform.claude.com/docs/en/manage-claude/compliance-activity-feed> |
| API reference root | <https://platform.claude.com/docs/en/api/compliance> |
| Query compliance activities (`GET /v1/compliance/activities`) | <https://platform.claude.com/docs/en/api/compliance/activities/list> |
| Errors | <https://platform.claude.com/docs/en/manage-claude/compliance-errors> |
| Design your integration (recommended access patterns) | <https://platform.claude.com/docs/en/manage-claude/compliance-integration-patterns> |
| FAQ | <https://platform.claude.com/docs/en/manage-claude/compliance-faq> |

### Tip for Claude (or any LLM) reading these docs

The human-facing URLs above (no suffix) return a Mintlify SPA — fine for a browser but useless for `curl` or `WebFetch`. For agent consumption append `.md` to any URL above to get a plain-markdown rendering of the same page (e.g. `…/compliance-activity-feed.md`). The whole doc tree's URL list lives at <https://docs.claude.com/llms.txt>.

---

## 1. Analytics API — productivity family

Canonical reference: [Claude Code Analytics API](https://platform.claude.com/docs/en/manage-claude/claude-code-analytics-api).

### `GET /v1/organizations/analytics/users?date=YYYY-MM-DD`

Per-user engagement + Claude Code productivity for a single day. Response is `{ data: UserRecord[], next_page, has_more }`.

#### `UserRecord`

| Field | Type | Notes |
|---|---|---|
| `user.id` | string | Anthropic user UUID |
| `user.email_address` | string | render via `maskEmail()` |
| `chat_metrics.distinct_conversation_count` | number | |
| `chat_metrics.message_count` | number | |
| `chat_metrics.thinking_message_count` | number | extended-thinking turns |
| `chat_metrics.distinct_projects_used_count` | number | |
| `chat_metrics.distinct_projects_created_count` | number | |
| `chat_metrics.distinct_artifacts_created_count` | number | |
| `chat_metrics.distinct_skills_used_count` | number | |
| `chat_metrics.connectors_used_count` | number | |
| `chat_metrics.distinct_files_uploaded_count` | number | |
| `chat_metrics.shared_conversations_viewed_count` | number? | optional |
| `chat_metrics.distinct_shared_artifacts_viewed_count` | number? | optional |
| `claude_code_metrics.core_metrics.distinct_session_count` | number | |
| `claude_code_metrics.core_metrics.commit_count` | number | by Claude Code |
| `claude_code_metrics.core_metrics.pull_request_count` | number | by Claude Code |
| `claude_code_metrics.core_metrics.lines_of_code.added_count` | number | |
| `claude_code_metrics.core_metrics.lines_of_code.removed_count` | number | |
| `claude_code_metrics.tool_actions.edit_tool.{accepted,rejected}_count` | number | |
| `claude_code_metrics.tool_actions.multi_edit_tool.{accepted,rejected}_count` | number | |
| `claude_code_metrics.tool_actions.write_tool.{accepted,rejected}_count` | number | |
| `claude_code_metrics.tool_actions.notebook_edit_tool.{accepted,rejected}_count` | number | |
| `office_metrics.{excel,powerpoint,word?}.distinct_session_count` | number | `word` is optional |
| `office_metrics.{excel,powerpoint,word?}.message_count` | number | |
| `office_metrics.{excel,powerpoint,word?}.skills_used_count` | number | |
| `office_metrics.{excel,powerpoint,word?}.distinct_skills_used_count` | number | |
| `office_metrics.{excel,powerpoint,word?}.connectors_used_count` | number | |
| `office_metrics.{excel,powerpoint,word?}.distinct_connectors_used_count` | number | |
| `cowork_metrics.distinct_session_count` | number | |
| `cowork_metrics.action_count` | number | |
| `cowork_metrics.dispatch_turn_count` | number | |
| `cowork_metrics.message_count` | number | |
| `cowork_metrics.skills_used_count` | number | |
| `cowork_metrics.distinct_skills_used_count` | number | |
| `cowork_metrics.connectors_used_count` | number | |
| `cowork_metrics.distinct_connectors_used_count` | number | |
| `web_search_count` | number | per-user web-search invocations. Undercount fixed for data from 2026-11-17 (every search tool in chats); earlier days were not recounted |
| `claude_apps_tagged_request_count` | number | chats and sessions that carried a tag (2026-12). Typed only — 0 for every user in both orgs on 2026-12-18 |
| `connector_file_download_count` / `connector_file_upload_count` | number | files moved through connectors, from 2026-12-14. Typed only — 0 in both orgs on 2026-12-18 |
| `claude_tag_metrics.active_day_count` | number \| null | Claude Tag (Claude in Slack), users who linked a Claude account only: 1 on an active day. Block omitted on deployments without Claude Tag reporting; null = could not be read. Archived as `claude_tag_active_days` |
| `claude_tag_metrics.active_message_count` | number \| null | Slack messages that made the user active (@-mentions, DMs, answered thread posts). Archived as `claude_tag_active_messages` |

> ⚠ No USD / cost / token field on this endpoint. Use `cost_report` + `usage_report` for spend, joined client-side.

### `GET /v1/organizations/analytics/summaries?starting_date=&ending_date=`

Org-wide daily roll-up over the requested range. Returns `{ data: Summary[] }` (server normalizes Anthropic's `summaries` key → `data`).

#### `Summary`

| Field | Type | Notes |
|---|---|---|
| `starting_at` | string | ISO 8601 — bucket start, e.g. `2026-05-09T00:00:00Z` |
| `ending_at` | string | ISO 8601 — bucket end (exclusive) |
| `daily_active_user_count` | number | DAU |
| `weekly_active_user_count` | number | rolling 7-day |
| `monthly_active_user_count` | number | rolling 30-day |
| `cowork_daily_active_user_count` | number | |
| `cowork_weekly_active_user_count` | number | |
| `cowork_monthly_active_user_count` | number | |
| `assigned_seat_count` | number | |
| `pending_invite_count` | number | |
| `daily_adoption_rate` | number | percent (0-100) — DAU ÷ assigned_seat_count |
| `weekly_adoption_rate` | number | percent |
| `monthly_adoption_rate` | number | percent |
| `claude_tag_{daily,weekly,monthly}_active_user_count` | number \| null | Claude Tag (Claude in Slack): distinct SLACK users, including people who have not linked a Claude account — can exceed `daily_active_user_count` and `assigned_seat_count`. Null on unmeasured days and in group-scoped responses; omitted where Claude Tag reporting is not offered. Drawn on Trends as its own series |

### `GET /v1/organizations/analytics/skills?date=YYYY-MM-DD`

#### `Skill`

| Field | Type | Notes |
|---|---|---|
| `skill_name` | string | |
| `distinct_user_count` | number | per-day distinct |
| `chat_metrics.distinct_conversation_skill_used_count` | number | |
| `claude_code_metrics.distinct_session_skill_used_count` | number | |
| `office_metrics.{excel,powerpoint,word?}.distinct_session_skill_used_count` | number | |
| `cowork_metrics.distinct_session_skill_used_count` | number | |

### `GET /v1/organizations/analytics/connectors?date=YYYY-MM-DD`

#### `Connector`

| Field | Type | Notes |
|---|---|---|
| `connector_name` | string | one connector appears under several names: its directory name (`notion`), the name Claude Code gives a claude.ai connector (`claude-ai-notion`), a UUID for some custom connectors, or `plugin-<plugin>-<server>` for a server a plugin brought (observed 2026-12-18). The connector catalog card folds the first three (`connectorUsageIndex`) |
| `connector_display_name` | string \| null | readable name; set on UUID-named rows, null on the others (observed) |
| `distinct_user_count` | number | includes Cowork cloud sessions from 2026-12-14 |
| `read_call_count` / `write_call_count` / `unclassified_call_count` | number \| null | from 2026-12-14 cloud-session calls count as unclassified, so read / write can fall |
| `individual_auth_distinct_user_count` / `managed_auth_distinct_user_count` | number \| null | undercount fixed 2026-11-19 |
| `chat_metrics.distinct_conversation_connector_used_count` | number | |
| `claude_code_metrics.distinct_session_connector_used_count` | number | |
| `office_metrics.{excel,powerpoint,word?}.distinct_session_connector_used_count` | number | |
| `cowork_metrics.distinct_session_connector_used_count` | number | |

### `GET /v1/organizations/analytics/apps/chat/projects?date=YYYY-MM-DD`

#### `ChatProject`

| Field | Type | Notes |
|---|---|---|
| `project_id` | string | |
| `project_name` | string | mid-window renames are common — take latest day |
| `distinct_user_count` | number | |
| `distinct_conversation_count` | number | |
| `message_count` | number | |
| `created_at` | string | ISO 8601 |
| `created_by.id` | string | Actor — Anthropic user UUID |
| `created_by.email_address` | string | mask before display |
| `estimated_overage_spend` / `attributed_list_price` | string \| null | decimal strings in CENTS (`currency`), shown on Adoption when reported |

Ids start with `claude_proj_`. Activity includes messages sent after a chat moved into a Cowork cloud session for data from 2026-11-20. A rollup mode (`starting_date` + exclusive `ending_date`, optional — defaults to today) returns one row per project for the range.

### `GET /v1/organizations/analytics/projects` (new projects experience, beta, 2026-11-30)

Projects in the new projects experience; ids start with `chan_`. Per day (`date=`) or as a rollup (`starting_date` + optional exclusive `ending_date`, ≤ 366 days). The dashboard reads the rollup for the selected range (`/api/analytics/session-projects`) and uses both project endpoints to name the rows of Cost by Project.

| Field | Type | Notes |
|---|---|---|
| `project_id` | string | `chan_…` |
| `project_name` | string \| null | null when private, deleted or unnamed |
| `project_status` | string \| null | `active` \| `archived`; null = deleted |
| `product` | string | `claude_code` \| `chat_cowork_unified` |
| `distinct_user_count` / `message_count` | number | |
| `distinct_session_count` | number \| null | null in a rollup |
| `estimated_overage_spend` / `attributed_list_price` | string \| null | decimal strings in cents |
| `created_at`, `created_by.{type,email_address,user_id}` | | mask the email before display |

Verified live 2026-12-18: primary org 2 rows over 85 days, org2 none.

---

## 2. Analytics API — cost family

Canonical reference: [Claude Enterprise Analytics API](https://platform.claude.com/docs/en/manage-claude/analytics-api) · [cost report reference](https://platform.claude.com/docs/en/api/beta/organization/analytics/cost).

> ADR-0003 documents the decision to use these two endpoints (with the analytics key) instead of the admin-key cost path.

### `GET /v1/organizations/analytics/cost_report?starting_at=&ending_at=`

Response: `{ data: [{ starting_at, ending_at, results: [...] }] }` — one envelope per day. `starting_at` / `ending_at` are RFC 3339 timestamps and `ending_at` is exclusive (`dailyReportParams` sends `[D, E+1)`).

With `group_by[]` set, each bucket has one row per group and **no combined total row** ("a single combined row when `group_by[]` is omitted, or one row per group"). A row with `product` and `model` both null is a real group: code-execution spans "surface with `product: null`". `analyticsReportsToCostResp` counts it as `Other` / `unspecified`.

#### `cost_report.results[]`

| Field | Type | Notes |
|---|---|---|
| `product` | string\|null | e.g. `"Claude Code"`, `"Chat"`, `"Cowork"`. Null on un-grouped totals — **skip these** to avoid double-counting. |
| `model` | string\|null | e.g. `"claude_sonnet_4_6"`, `"claude_opus_4_6"`. Null on un-grouped totals. |
| `amount` | string | **Decimal string in MINOR currency units (cents).** Parse with `parseFloat` then `/100` — do not round, the value can carry sub-cent precision. |
| `requests` | number | request count for the (product, model, day) bucket |

### `GET /v1/organizations/analytics/usage_report?starting_at=&ending_at=`

Response: same envelope shape as `cost_report` but `results[]` carries token breakdowns instead of currency.

#### `usage_report.results[]`

| Field | Type | Notes |
|---|---|---|
| `product` | string\|null | join key with `cost_report` |
| `model` | string\|null | join key |
| `uncached_input_tokens` | number | |
| `cache_read_input_tokens` | number | |
| `cache_creation.ephemeral_1h_input_tokens` | number | |
| `cache_creation.ephemeral_5m_input_tokens` | number | |
| `output_tokens` | number | |

> The reshape in `server/aws.js:analyticsReportsToCostResp` joins the two on `(product, model)` and emits a `daily[]` array of `{ date, model, spend, input, output, requests }` for the trend chart.

### `GET /v1/organizations/analytics/user_cost_report`

Per-user USD spend for the requested period. Paginated via `?page=` token (same convention as other Analytics endpoints). Returns `{ data: [], has_more, next_page, data_refreshed_at }`.

#### Query parameters

| Parameter | Type | Notes |
|---|---|---|
| `starting_at` | string (RFC 3339) | Start of the window, e.g. `2026-05-08T00:00:00Z` |
| `ending_at` | string (RFC 3339) | End of the window (exclusive). Serves the 3-day finalization buffer with **partial** data — same semantics as `cost_report` (verified live 2026-07-03; the endpoint previously rejected buffer dates). `starting_at` must be strictly before `ending_at` or the API returns 400. |
| `limit` | number | Max results per page (up to 1000). |
| `page` | string | Pagination cursor returned in `body.next_page`. |

#### Per-result fields (`data[]`)

| Field | Type | Notes |
|---|---|---|
| `actor.type` | string | Documented as `"user_actor"`. `email` can be null for deleted accounts and service accounts; those rows are excluded from the email-keyed per-user join. |
| `actor.user_id` | string? | Anthropic user UUID (present on `user_actor`). |
| `actor.name` | string? | Display name (present on `user_actor`). |
| `actor.email` | string? | Raw email address (present on `user_actor`). Mask via `maskEmail()` before display. |
| `actor.deleted` | boolean? | Whether the user has been deleted from the org. |
| `currency` | string | Always `"USD"`. |
| `amount` | string | **Fractional cents (decimal string)** — divide by 100 for USD. Same convention as `cost_report`. |
| `list_amount` | string? | Gross (list-price) amount in fractional cents; may be absent — fall back to `amount`. |
| `requests` | number | Request count for the actor in the period. |

> **No per-user token counts on this endpoint** — `user_cost_report` is cost + requests only. Per-user token counts ARE available live since 2026-07 via `GET /v1/organizations/analytics/user_usage_report` (same envelope/window rules; per-row `uncached_input_tokens`, `cache_creation{1h,5m}`, `cache_read_input_tokens`, `output_tokens`, `total_tokens`, `requests`) — the Spend Report CSV is now a fallback, not a requirement.

> **Confirmed negative**: `GET /v1/organizations/analytics/cost_report?group_by[]=actor` → HTTP 400. Use `user_cost_report` instead (ADR-0009).

> **Per-user dimension now live** — ADR-0003's "No per-user dimension" constraint is resolved by `user_cost_report`. The CSV reconciliation path is retained as optional (per-user token granularity + billing-grade reconciliation older than the live correction window). See [ADR-0009](decisions/0009-live-user-cost.md).

---

### Usage and Cost Analytics API (beta, 2026-10-29) — the default cost source since ADR-0023

`GET /v1/organizations/analytics/cost` and `/usage`, header `anthropic-beta: analytics-usage-cost-2026-08-24`, same Analytics key. The four report endpoints above are legacy since the same date (still served; the dashboard falls back to them per call). Guide: <https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api>.

| Topic | Contract |
|---|---|
| Row shape | `{ starting_at, ending_at, group: {every dimension, null unless grouped}, cost \| usage }` — metric fields inside `cost` / `usage` are the legacy row's (`amount`, `list_amount`, `currency`, `requests`; token counts, `cache_creation`, `server_tool_use`, `total_tokens`, `requests`) |
| Buckets | `time_bucket_width` = `1m` \| `1h` \| `1d`, no default, `ending_at` required with it; a bucket without data has NO row (the legacy reports listed empty buckets) |
| Paging | `limit` counts rows (1–1000, default 20); `cost_type` / `token_type` fan-out rows do not count toward it; `has_more` + `next_page` |
| Grouping | up to 5 of `actor`, `actor_type`, `product`, `model`, `rbac_group_id`, `context_window`, `inference_geo`, `speed`, `slack_channel_id`, `claude_tag_category`, `claude_tag_user_id`, `organization_id`, plus Console-only dimensions; `cost_type` and `token_type` (cost only) are extra |
| Per user | `group_by[]=actor&actor_types[]=user_actor` — `group.actor` = `{ type, user_id, email_address, name, deleted }` (no `email`) |
| Values that differ | product `claude_tag` (legacy: `claude-tag`); cost type adds `session_usage` |
| Span / freshness | 31 days per request, 365-day lookback, `data_refreshed_at` watermark (~4 h), values revised until about 7 days after month end — all as on the legacy reports |
| By project (2026-12-10) | `group_by[]=claude_project_id` — one row per claude.ai project plus a null-id row for spend outside projects; the rows add up to the ungrouped total. Alone: ≤ 31 days per request. With another dimension: ≤ 3 days. Cannot be combined with an `rbac_group_id` group-by or filter. `tags.claude_project[<key>]` groups by a project tag and answers 400 while the organization has no tag keys (both orgs, 2026-12-18). Drives `/api/cost/projects`; verified live 2026-12-18 on both orgs (project rows + the null row equal the total to the cent) |
| Verified live 2026-11-13 | totals equal the legacy reports to 6 decimals; per-user rows identical; `ending_at` = tomorrow accepted; the response `group` also carries `claude_project_id`, `slack_conversation_type`, `teams_channel_id` |

## 3. Compliance API

Canonical references: [Compliance API overview](https://platform.claude.com/docs/en/manage-claude/compliance-api) · [Activity Feed guide](https://platform.claude.com/docs/en/manage-claude/compliance-activity-feed) · [`GET /v1/compliance/activities` API ref](https://platform.claude.com/docs/en/api/compliance/activities/list).

### `GET /v1/compliance/activities?starting_date=&ending_date=&type=&after_id=&limit=`

Response: `{ data: ActivityEvent[], has_more: boolean }`. Pagination is **`after_id`-cursor**, NOT `next_page` (ADR-0004) — derive the cursor from `data[data.length - 1].id` on each page.

### `GET /v1/compliance/organizations/{org_uuid}/security_posture` (2026-11-05; out of beta for Claude Enterprise 2026-12-09)

Current result of every control on the claude.ai Security posture page. Scope `read:compliance_org_data`. One organization per call, **no query parameters** (any → 400), not paginated. 404 on other plans, while the page is switched off, and for some eligible organizations. Verified live 2026-11-13 (primary org: 63 controls in 10 sections) and 2026-12-18 (78 controls: 8 failed, 9 not attested, 3 passed, 58 descriptive).

| Field | Type | Notes |
|---|---|---|
| `evaluated_at` | string | ISO 8601 — when the results were computed |
| `comments_status` | string | e.g. `not_enabled` |
| `controls[].id` / `display_name` / `section` / `setting_name` | string | `section` ∈ `identity_access`, `data_privacy`, `capabilities`, `connectors_integrations`, `chats_desktop_mdm`, `cowork_admin_console`, `cowork_desktop_mdm`, `claude_code_admin_console`, `claude_code_managed_settings`, `healthy_adoption` (as observed) |
| `controls[].rating` | string | `passed` \| `failed` \| `not_attested` \| `descriptive` |
| `controls[].status` | string | finer than `rating`: also `failed_check_accepted_risk` (rated `passed`), `not_applicable` (rated `descriptive`), `matches_profile`, `exceeds_baseline`, `review`, and `not_evaluated` — the setting could not be read; rated `descriptive`, so the dashboard counts these separately (`counts.not_evaluated`) and says so on the card |
| `controls[].current_value` / `desired_state` | string \| null | display strings; `desired_state` null on information-only controls |
| `controls[].attestation` | object \| null | `{ state, attested_at, comment, attested_by }` — the dashboard forwards `state` and `attested_at` only |

### Activity envelope (every event)

| Field | Type | Notes |
|---|---|---|
| `id` | string | Anthropic event UUID — also serves as the next page's `after_id` |
| `type` | string | event-type slug — see catalog below |
| `created_at` | string | ISO 8601 timestamp |
| `actor.type` | `"user_actor" \| "api_actor"` | discriminator |
| `actor.email_address` | string? | present on `user_actor` |
| `actor.user_id` | string? | present on `user_actor` (may be the only id when email is unmapped) |
| `actor.api_key_id` | string? | present on `api_actor` |
| `actor.ip_address` | string? | optional |
| `actor.user_agent` | string? | optional |
| `organization_id` | string\|null | |

Event-specific extra fields land at the **top level** of the event object (sibling of `id`/`type`/`actor`), so consumers must read them dynamically. The dashboard models this via `[k: string]: unknown` on `ActivityEvent`.

### Event-type catalog

Categorized as the dashboard does internally (`src/pages/Compliance.tsx:RISK_TYPES`/`LOGIN_TYPES`). Anything not in either set is treated as `info`.

#### Risk events
> **2026-12 (checked 2026-12-18):** the activity enum has about 1,100 values. Every name in `src/lib/auditTypes.ts` still exists. Added to the risk set: `org_domain_sso_enforcement_updated`, `step_up_authentication_failed`, `org_user_trusted_devices_revoked`, `refresh_token_reused`, `account_deleted`, `mcp_server_created` / `mcp_server_deleted`, `admin_connector_request_resolved`, `org_connector_domain_guard_updated`, the plugin and skill security-scan override updates, the `parent_organization_*` Centralized Management events, `org_external_key_*` and `org_purview_sensitivity_label_updated`.
>
> **Account-owned activities (2026-11-13):** email-link and social sign-ins, sign-outs, account deletion, trusted-device, step-up, consent and user-settings events are recorded only for members whose email is on a domain the parent organization verified, and carry `organization_id: null` (339 of 800 sampled events on 2026-12-18). With Centralized Management (GA 2026-12-08) sign-ins, sign-outs and security-setting changes are copied once per linked organization.
>
> **Sensitivity labels (2026-12-09):** file events can carry `purview_sensitivity_labels` = `{ type: 'found', labels: [{ label_id, entra_tenant_id }] }` (GUIDs, no label names). The event detail panel shows the count.
>

| `type` | Extra top-level fields the dashboard reads |
|---|---|
| `claude_user_role_updated` | `user_email`, `previous_role`, `current_role` |
| `org_user_invite_sent` | `user_email` (target invitee, if available) |
| `org_user_invite_deleted` | `user_email` |
| `org_user_deleted` | `user_email` |
| `org_sso_toggled` | (no event-specific field — actor identity is the signal) |
| `org_security_control_attestation_updated` | Security posture (2026-11): `control`, `action` (`attested` / `changed` / `renewed` / `cleared` / `lapsed`), `status`, `previous_status`, `review_date`; actor is `system_actor` for an automatic lapse |
| `org_ip_restriction_created` / `_updated` / `_deleted` | changes to the organization's IP allowlist (see `docs/runbooks/ip-allowlist.md`) |
| `org_sso_connection_deleted` | |
| `org_data_export_started` | |
| `org_data_export_completed` | |
| `org_domain_verified` | |
| `project_deleted` | `project_name` |

#### Login events

| `type` | Extra top-level fields |
|---|---|
| `user_signed_in_sso` | |
| `user_signed_in_google` | |
| `user_signed_in_apple` | |
| `user_signed_out` | |
| `user_logged_out` | |
| `social_login_succeeded` | `provider` (e.g. `"google"`, `"apple"`) |

#### Activity events (informational)

| `type` | Extra top-level fields |
|---|---|
| `claude_chat_viewed` | `claude_chat_id` |
| `claude_user_role_updated` | `user_email`, `previous_role`, `current_role` |
| `compliance_api_accessed` | `request_method`, `status_code` |
| `social_login_succeeded` | `provider` |
| `admin_request_created` | `request_type` |
| `admin_connector_request_resolved` | `decision`, `resolved_count` |
| `claude_file_*` / `claude_project_file_*` | `claude_file_id` (`filename` is empty since 2026-09-24) |
| `claude_file_exported` | `claude_file_id`, `export_destination` |
| `claude_artifact_*` | `claude_artifact_version_id`, `artifact_type` (`title` is empty since 2026-09-24) |

> The feed's activity enum has 514 values (2026-09) plus the Access Transparency types `anthropic_access` and `cmek_preserve`. The risk and login sets the UI uses live in `src/lib/auditTypes.ts`; any other type is labeled `info`. Add a case to `eventSummary()` in `Compliance.tsx` when you start surfacing a new one.
>
> **2026-09-24:** the feed stopped returning file, project-document and artifact names, retroactively. A name lookup needs the content endpoints under `read:compliance_user_data`. Names archived before that date stay in `compliance_daily`, readable by administrators only — other sessions query `compliance_daily_redacted` (ADR-0022). `claude_*_viewed` records a Claude app loading content (not deduplicated), not a person viewing it.
>
> **Actors:** 11 `actor.type` values — `user_actor`, `api_actor`, `admin_api_key_actor`, `service_account_actor`, `scim_directory_sync_actor`, `system_actor`, `anthropic_actor`, `unauthenticated_user_actor`, `federated_identity_actor`, `federated_actor`, `attested_device_actor`. Each has its own identifying fields (see `actorKey()` in `src/lib/auditTypes.ts`).

### Admin API reads with the Compliance key — plugin and connector catalogs

The Compliance key's `read:compliance_org_data` scope covers every GET of two Admin API families (the Analytics key fallback carries it). Both count against the Admin API rate limits, page with `limit` ≤ 100 + `next_page`, and are cached 1 h per org.

**Plugins API** — `GET /v1/organizations/plugins`, `/plugin_marketplaces`. Out of beta since 2026-12-14: no `anthropic-beta` header, and without it `content_scan.reason` is spelled with underscores.

| Field | Notes |
|---|---|
| `content_scan` | `{ status: processing \| completed \| errored, assessment: pass \| warn \| fail \| unknown \| null, reason }` or null when never scanned. `/api/plugins/catalog` folds it into one word (`scan`) and keeps `scan_reason` (14 documented reasons, e.g. `unanalyzable_binary`) |
| `reach` | `contained` \| `privileged` \| `remote` \| null — what the plugin can touch |
| Review rule | Anthropic's nightly check flags a plugin when reach is `remote`, the assessment is `warn` / `fail` / `unknown`, or the scan `errored`; the catalog card counts the same set |

Verified live 2026-12-18: primary org 48 plugins (31 pass, 1 warn `unanalyzable_binary`, 16 never scanned; reach 36 contained / 10 privileged / 2 remote), org2 7 (none scanned).

**Connectors API** — `GET /v1/organizations/connectors`, `/connector_requests`, `/connector_request_blocks`. Beta header `anthropic-beta: ce-connectors-2026-09-16`; readable with the Compliance key since 2026-12-09; not available to HIPAA organizations.

| Field | Notes |
|---|---|
| `id` / `name` / `url` / `type` | `id` = `mcpsrv_…`; `name` can differ from the directory name (3 of 45 on 2026-12-18) |
| `directory_connector` | `{ type, id (mcpd_…), name, description, url, directory_url }`; null on a custom connector |
| `installation_source` | `directory` \| `custom` |
| `enabled` / `managed_auth` | booleans |
| `tool_policies[]` | `{ tool_name, max_permission: allow \| ask \| blocked }` — the MOST a member may allow per tool; a `*` entry is the connector-wide default (none present in either org on 2026-12-18). The dashboard forwards counts, never tool names |
| `created_by` / `updated_by` | `{ type, user_id, name, email_address }` or null — reduced to a kind before leaving the server |
| requests | `{ directory_connector, status: pending \| approved \| denied, blocked, connector_id, created_at, latest_requested_at, resolved_at, resolved_by }` |

Verified live 2026-12-18: primary org 46 connectors (45 directory, 1 custom; 3 with limited tools), org2 25; no requests or blocks in either.

---

## 4. Pagination conventions

| Family | Cursor field | Returned in | Stop condition |
|---|---|---|---|
| Analytics engagement — `users`, `skills`, `connectors`, `plugins`, `projects` | `?page=<token>` | `body.next_page` (no `has_more` documented) | empty `next_page` (a missing `has_more` means "follow `next_page`") |
| Analytics — `summaries` | — (not paginated) | — | `ending_date` is **exclusive**; see `summariesUpstreamParams()` |
| Analytics — `cost_report`, `usage_report` | same | same | same |
| Admin — `usage_report/*`, `cost_report` | same | same | same |
| **Compliance — `activities`** | **`?after_id=<last_id>`** | **`body.last_id`** (opaque; fallback `data[-1].id`); also `first_id` for `before_id` | `has_more=false` — a page can hold fewer events than `limit`, including none, so an EMPTY page with `has_more: true` and a new `last_id` is followed (stated 2026-12-08; `emptyPageCursor`, and the same rule in the collector). Filters: `created_at.{gte,gt,lte,lt}` (RFC 3339), `activity_types[]` / `exclude_activity_types[]`, `actor_ids[]`; `limit` ≤ 5000. Keep params fixed within a walk. |

The Compliance cursor is the most common drift point. The proxy at `server/index.js` enforces the right shape; never paginate Compliance from the client side without re-checking.

---

## 5. Other contract details

- **Rate limit**: Analytics allows 60 requests per minute per **organization**, shared by every key and every dashboard task. The collector and the range proxies stay inside it by reading S3 first. Compliance has its own budget of 600 per minute per parent organization, and every Compliance read is itself logged as a `compliance_api_accessed` activity.
- **Data freshness**: the engagement endpoints serve up to a finalization horizon that the server learns per key (`server/freshness.js`: typically today−1 or today−2, today−3 fallback; exposed as `bufferDays` via `/api/health`). The cost family serves recent days with partial data at a ~4 h `data_refreshed_at` watermark. Compliance is real-time.
- **Available history**: Analytics goes back to `2026-01-01`. Older windows return empty `data` arrays.
- **Empty days vs. missing days**: a day with no activity returns an empty `data` array, not a 404. The collector writes a partition file regardless so Athena queries don't have to handle missing partitions.
- **Email casing**: Anthropic returns lowercased email addresses. `maskEmail()` doesn't normalize, so consumers should be case-insensitive when matching against external user lists.

---

## 6. Where each field surfaces in the dashboard

| Source field | Dashboard surface |
|---|---|
| `Summary.daily_active_user_count` | Overview KPI · Trends chart · Executive headline · `/api/analytics/summaries` |
| `Summary.<product>_{daily,weekly,monthly}_active_user_count` (claude_code, chat, cowork, claude_design, office_agent, science; omitted when not reported) | Trends "Active users by product" |
| `Skill.skill_display_name` · `invocation_count` · `share_status` · `estimated_overage_spend` · `attributed_list_price` | Adoption skill labels + skill usage & spend table |
| `Connector.connector_display_name` · `read/write/unclassified_call_count` · `managed_auth_distinct_user_count` | Adoption connector labels + tool-call table |
| Plugin `plugin_name = "third-party"` (aggregate bucket) | Adoption plugin chart (labeled, excluded from stale detection) |
| `Summary.monthly_adoption_rate` | Overview KPI · Executive KPI |
| `UserRecord.claude_code_metrics.core_metrics.lines_of_code.added_count` | Claude Code "LOC" KPI · Productivity trend · Executive headline |
| `UserRecord.claude_code_metrics.tool_actions.*.{accepted,rejected}_count` | Tool-acceptance leaderboard + WoW context · Productivity composite score |
| `Skill.distinct_user_count` | Adoption "peak users per skill" bar · stale-skill detector |
| `cost_report.results[].amount` | Cost page total spend · Executive spend KPI · per-developer KPI |
| `usage_report.results[].output_tokens` | Cost page output-tokens KPI · cost reshape |
| Compliance `actor` (11 kinds; emails masked) | Audit feed table · Top actors chart · unique-actor KPI (`actorKey`) |
| Compliance `type ∈ RISK_TYPES` | Audit risk KPI · daily risk bars · Executive risk count |

Updates to any of these should also touch [`metrics-catalog.md`](./metrics-catalog.md) so the user-facing definition stays aligned.
