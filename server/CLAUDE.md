# server — Express proxy + AWS integrations

## Role

ESM Node 20 process (`"type": "module"` at repo root). Serves `/api/*` routes
that fan out to three Anthropic API families, Amazon Bedrock, Athena, and S3.
In production, also serves the built Vite bundle as static assets with SPA
fallback.

## Multi-org (ADR-0018)

Two subscriptions ride the same routes. `server/orgs.js` is the single
resolution point: `orgFromReq(req)` (validates `?org=`; unknown/keyless →
`primary`), `analyticsKeyFor/complianceKeyFor/adminKeyFor(org)` (org2 has no
Admin key), `s3PrefixFor(org)` (`''` vs `org2/`), `orgList()` (drives
`GET /api/orgs` + the UI switcher). Rules for new code:

- **Every route resolves the org** — a route that forgets `orgFromReq` serves
  primary data silently under org2.
- **Every response-cache key carries `${org}:`** (cost `makeTtlCache`,
  keep-warm registry, `groupLastGood`, groups/member caches; the audit cache
  key tuple leads with the org). The upstream `fetchJson` page cache is
  API-key-suffixed already.
- Keep-warm/prewarm loops iterate configured orgs sequentially — each org has
  its OWN upstream 60 rpm budget.
- Chat binds the whole session to the body's `org` (tools + system prompt);
  `fetchAnalyticsSnapshot` THROWS on upstream failure instead of returning
  mock — fake numbers must never reach the model as tool output.
- `/api/health` reflects the REQUESTED org's keys (sidebar badges are per-org).

## Files

- **`index.js`** — Entry. Loads env, instantiates Express, registers the
  Analytics / Admin / Compliance proxy routes, the S3-first
  `readUsersFromS3` / `readRawFromS3` helpers, and the **10-minute in-memory
  upstream cache** (`cache` Map, `TTL_MS = 600_000`; expired entries are swept every TTL — audit walks mint new cursor URLs each refresh, so an unswept Map grows until restart). The engagement `/range`
  routes serve their WHOLE window via `serveArchiveRange` (ADR-0019): S3
  archive first for every day (24-wide pool; users, skills, connectors and
  projects all read the **raw sidecar** `raw/<table>/` first — exact
  live-API-shape rows the columnar tables would lose fields from (users:
  chat `distinct_projects_*`, shared-content views, `science_metrics`);
  raw user rows are overlaid on the `inflateUser` skeleton via
  `withUserShape` so every nested object pages read exists; users fall back
  to the columnar partition + `inflateUser` for a day without a readable
  sidecar), live-API fallback bounded to the NEWEST ≤31
  missing days (5-wide pool — a 31-wide parallel burst measurably 429s the
  60 rpm org budget), older misses → `source:'unarchived'` empty days, and a
  `coverage` block in every response (`RangeCoverageNote` renders it).
  `MAX_RANGE_DAYS = 366` guard. Mock data is served ONLY when no key is
  configured — keyed upstream failures return
  `{ source:'upstream_error', data: [] }`, never fake rows (a 429 was
  observed rendering deterministic mock numbers on Executive as real).
  Schedules a **compliance prewarm** at
  task startup + every 5 minutes: a direct `auditCache.topUp` (NOT an HTTP
  self-call) of the four DateRangeControl preset windows using the SAME
  key formula the frontend sends (`auditKey`; 1d = today−3, 7d/14d/30d =
  today−(days−1), upper = today, `max=2000&pages=20`) — **the prewarm
  windows and the frontend presets must stay formula-identical or the
  response cache warms keys nobody requests** (the −9/−16/−32
  engagement-buffer offsets were exactly that bug).
  `/api/compliance/activities` rides that **response-level SWR cache**
  (`auditCache` = `makeTtlCache` from `aws.js`; in-flight dedup) around the
  `walkActivities` after_id walk: foreground walks carry a 45s budget +
  30s-per-page `AbortSignal` (`AUDIT_WALK_BUDGET_MS` / `AUDIT_PAGE_TIMEOUT_MS`
  — hard-bounded under the CloudFront 60s origin timeout even against a
  hung socket) and degrade mid-walk failures (429/5xx/network) or budget
  exhaustion to a `partial: true` response; background walks (prewarm
  top-ups + the throttled `scheduleAuditCompletion` retry that follows any
  partial serve) use the 240s `AUDIT_BG_BUDGET_MS` so cached entries
  converge to COMPLETE results — audit volume passed 2000 events/window in
  2026-07 (≈700+/day, mostly `claude_file_viewed`), so an uncached walk
  takes 30–85s and MUST never run unbounded in a user-facing request path
  (the 2026-07-15 Audit-page timeout regression).
  **2026-10 additions (all in `index.js`)**: `fetchJson` takes an optional
  `headers` (e.g. an `anthropic-beta` opt-in — part of the cache key) and
  `fetchAllNextPage(path, params, key, opts, maxPages)` walks `next_page` /
  `page` listings with the other params fixed. Routes:
  `/api/analytics/users/groups` (users rollup mode + `group_by[]=rbac_group_id`,
  horizon-clamped, exclusive end = end + 1), `/api/analytics/artifacts/range`
  (`makeDailyRangeRoute` gained an `extraParams` arg — artifacts sends
  `group_by[]=product`, the SAME query the collector archives),
  `/api/compliance/directory` (organizations → users + `user_preferences`
  beta; 1h `makeTtlCache` per org because every listing is an audited read;
  `no-store`), `/api/plugins/catalog` (Plugins API, Compliance key, 1h
  cache; no beta header since the API left beta on 2026-12-14 — without it
  `content_scan.reason` arrives with underscores).
  **2026-12 additions**: `/api/connectors/catalog` (Admin API Connectors API,
  header `anthropic-beta: ce-connectors-2026-09-16`, Compliance key since
  2026-12-09; connectors + requests + request blocks, 1h cache, 403/404
  cached as `available: false`; a failed requests or blocks listing keeps the
  catalog and sets `requests_available: false`, a page-capped listing sets
  `partial: true`)
  and `/api/analytics/session-projects` (projects in the new projects
  experience — `/v1/organizations/analytics/projects` rollup mode,
  horizon-clamped, exclusive end = end + 1). `walkActivities` keeps paging
  over an EMPTY page while `has_more` is true and the cursor advances
  (`emptyPageCursor` in `compliance.js`): since 2026-12-08 a page can hold
  fewer events than `limit`. Followed empty pages count as progress for the
  time budget (`walkOutOfBudget`) — otherwise a run of them would never stop
  a foreground walk.
  Both 1h-cached reads go through `withFailureCooldown` (a failing org
  re-calls upstream at most every 5 min — directory listings are audited
  reads); the directory walk shares one 45 s abort budget and THROWS on
  transient sub-listing failures (0/429/5xx) so the cache keeps the last
  good walk — only 403/404 are cached as "part unavailable". A page-capped
  listing (`fetchAllNextPage` → `truncated`) surfaces as `partial: true`.
  `makeDailyRangeRoute(path, mockKey, rawTable, { params, liveMaxDays })` —
  artifacts caps its live fallback at the newest 7 days (young archive;
  shared 60 rpm budget), older misses serve as `unarchived`.
  API version `2026-10-21` removes the deprecated summaries response key
  `summaries` and the per-user report `actor.email`: `summaryRowsOf` reads
  `data` first and `reportActorEmail` (aws.js) reads `email_address` first —
  both replacements are already returned on `2023-06-01`.
  `COMPLIANCE_KEY` falls back to the Analytics key (its scopes include
  `read:compliance_activities`, verified live 2026-07-03) — the dedicated
  `ccd/compliance-key` secret is optional; `/api/health` reports which is
  active (`compliance` / `analytics-fallback` / `none`).
- **`unified.js`** — server twin of `src/lib/unified.ts` for Chat and
  Cowork unified (product `chat_cowork_unified`, 2026-10): `chatMessagesOf`
  and `coworkTotalsOf` add `chat_cowork_unified_metrics.{chat,sessions}` to
  `chat_metrics` / `cowork_metrics` (per-user counters are disjoint across the
  blocks — usage MOVES there as users migrate; org2 had moved entirely by
  2026-10). The `/cost/efficiency` productivity join reads through it.
  Distinct-user counts never add. Unit-tested in `tests/server/test-unified.mjs`.
- **`directory.js`** — pure shapers for `/api/compliance/directory`
  (`summarizeOrgDirectory` — role counts + saved-instruction counts; the
  instruction TEXT only when `unmask` is true, ADR-0020) and
  `/api/plugins/catalog` (`toPluginCatalog` — owner ids / `created_by`
  dropped; `scanVerdict` folds `content_scan {status, assessment}` into one
  word — `pass` / `warn` / `fail` / `unknown` / `processing` / `errored` /
  null — and `scanReason` keeps the reason) and `/api/connectors/catalog`
  (`toConnectorCatalog` — per connector: source, enabled, managed sign-in,
  the `*` default permission and COUNTS of tools limited to ask / blocked,
  never tool names; who added a connector or decided a request is reduced
  to a kind). Unit-tested in `tests/server/test-directory.mjs`.
- **`cost-api.js`** — Usage and Cost Analytics API adapter (ADR-0023). The
  four report endpoints the cost features were built on are legacy since
  2026-10-29; `fetchCostSummary`, `fetchUserReport` and `fetchGroupCost`
  (aws.js) now call `/v1/organizations/analytics/{cost,usage}` first (header
  `anthropic-beta: analytics-usage-cost-2026-08-24`). The new API answers in
  ROWS (`{ starting_at, group, cost | usage }`) and emits none for an empty
  bucket, so `rowsToDailyBuckets` rebuilds the legacy day-bucket body
  (zero-filled) and `flattenV2Row` the legacy row — everything below the
  fetch (reshapers, ≤31-day chunking, caches, keep-warm, response shapes) is
  shared. `makeCostApiSwitch().run(org, attempt)` retries ONCE on the legacy
  report for 400/403/404 only (429/5xx/network are not retried: same 60 rpm
  budget, and a second 12–30 s rbac walk would cross the CloudFront 60 s
  timeout) and keeps the org on legacy for 30 min unless legacy rejected the
  same call with 400/403/404 (then the query is at fault, not the API). `CCD_COST_API=legacy` pins legacy. Claude Tag stays `claude-tag`
  (the new API says `claude_tag`); a $0 `session_usage` cost type is dropped.
  `/cost/live` carries `cost_api: 'v2' | 'legacy'`. Per-user queries are
  `group_by[]=actor` + `actor_types[]=user_actor`. Any new cost fetcher must
  go through the switch. Tests: `tests/server/test-cost-api-v2.mjs` (pure) and
  `test-cost-api-routes.mjs` (real routes against a stubbed upstream).
  ONE exception to the switch: `/api/cost/projects` (`fetchProjectCost` in
  aws.js, 2026-12) groups by `claude_project_id`, a dimension no legacy
  report has — it calls the new API only, answers `available: false` on
  400/403/404 or under a `CCD_COST_API=legacy` pin, and is org-wide only (the
  upstream rejects the project dimension with an `rbac_group_id`).
  `projectCostParamsV2` sends no time bucket (one row per project, a null id
  = spend outside projects; ≤31 days per call, so it rides the usual chunks)
  and `aggregateProjectCost` merges chunks, converts cents → USD and attaches
  names from `fetchProjectNames` (both Analytics project endpoints, id prefix
  `claude_proj_` = classic / `chan_` = new experience; 1 h per-org cache, 5
  min after a failed listing). Rides the 10-min cost cache without keep-warm.
  Tests: `tests/server/test-cost-projects.mjs`.
- **`posture.js`** — pure shaper for `/api/compliance/security-posture`
  (index.js): `summarizePosture` turns the Security posture endpoint's
  controls into counts + sections (worst rating first) and DROPS
  `attestation.attested_by` / `.comment` (personal data); the route passes
  `maskEmailsDeep` as `maskText` unless `req.identity.unmask`, so an email
  inside a control's value is masked like everywhere else. The upstream call
  takes NO query parameters (any → 400); 404 is cached as `available: false`.
  Same 1 h cache + failure cooldown as the directory. `counts.not_evaluated`
  = controls whose status is `not_evaluated` (the setting could not be read;
  their rating is `descriptive`, so without this count they pass as
  informational). Tests: `tests/server/test-posture.mjs`.
- **`ip-allowlist.js`** — `isIpAllowlistBlock(status, body)` recognizes the
  organization IP-allowlist refusal (403 `permission_error`, "…allowed
  range") and `makeIpBlockTracker` remembers it per key; `fetchJson` records
  it, a later Compliance success clears it, `/api/health` exposes
  `ipAllowlistBlockedAt` and Layout shows a banner. `collector/ip-allowlist.js`
  is a copy (the Lambda bundle holds only `collector/`). Runbook:
  `docs/runbooks/ip-allowlist.md`. Tests: `tests/server/test-ip-allowlist.mjs`.
- **`freshness.js`** — dynamic engagement-freshness tracker: records the
  newest served engagement day per API key (learned from the hourly
  `users?date=today−1` probe + any 400 naming a day) so
  `clampAnalyticsEnd()` tracks the real finalization horizon (typically
  today−2) instead of a static today−3. Pure module (no index.js import);
  unit-tested in `tests/server/test-freshness.mjs`.
- **`inflate.js`** — pure read-side helper `inflateUser()`: a flattened NDJSON
  row (written by `collector/flatten.js`) → nested Analytics-API user shape.
  Imported by `index.js` `readUsersFromS3` as the fallback for days without
  a raw sidecar (fields the columnar table lacks come back as 0); unit-tested
  in `tests/server/test-flatten-inflate.mjs`.
- **`compliance.js`** — pure helpers for the audit walk (ADR-0022):
  `AUDIT_UPSTREAM_PAGE` (1000-event upstream pages; fixed within a walk),
  `activitiesWindowParams()` (server-side `created_at.gte/lt` for windows
  ending BEFORE today — today-ending preset windows stay unfiltered so they
  share one page chain), `nextActivitiesCursor()` (documented `last_id`,
  falling back to the last event id) and `emptyPageCursor()` (the cursor to
  follow past an empty page: only when `has_more` is true AND `last_id`
  moved — anything else ends the walk, so a repeating cursor cannot loop)
  and `walkOutOfBudget()` (the walk's time-budget stop: always one request,
  then events or followed empty pages both count as progress).
  Unit-tested in `tests/server/test-compliance-walk.mjs`.
- **`identity.js`** — identity-aware masking (ADR-0020).
  `makeIdentityResolver({ userPoolId, clientId, region })` verifies the
  Cognito ID token from the `ccd_id` HttpOnly cookie (CloudFront `ALL_VIEWER`
  forwards it) with the SAME checks as the edge (`JWKS` RS256 + iss/aud/exp/
  token_use; Node 20 crypto, no deps, JWKS cached 1h) →
  `{ email, unmask, groups }`; `unmask` = membership in the `unmasked`
  Cognito group. **Every failure fails CLOSED to masked** (missing env =
  local dev, bad/expired token, JWKS outage). `index.js` registers an
  `/api`-wide middleware attaching `req.identity` + `GET /api/me`; consumers:
  the chat route (binds `unmask` into `makeToolRunner` AND the
  `CHAT_SYSTEM_PROMPT` 4th arg — the prompt's privacy line must match what
  the tools serve) and `/archive/query` (raw rows for unmasked). unmask must
  ONLY ever come from `req.identity` — never from model/tool input.
  Unit-tested in `tests/server/test-identity.mjs`.
- **`aws.js`** — AWS integrations registered via
  `registerAwsRoutes(app, { fetchAnalytics })`. Owns:
  - Cost routes — `/cost/live`, `/cost/groups`, `/cost/spend-limits` and the
    whole `fetchUserReport` family (`/cost/users`, `/cost/user-tokens`, the
    `/cost/efficiency` spend join, `/api/groups` spend-derive) ride a
    **10-min success TTL cache** (`makeTtlCache`: stale-while-revalidate,
    `stale:true`-marked degraded serves propagated to every consumer,
    maxAge 6×TTL foreground fallback, in-flight dedup + 45s per-page
    AbortSignals, `.topUp(key, fetcher, minAge)`; distinct from
    `groupLastGood`, which serves FAILURE fallbacks only). A **keep-warm
    loop** (per task: start-jittered ≤2 min, then every 8 min) re-registers
    the UI's 4 preset windows — '1d' on Cost = `[today, today]` (freshEnd;
    the frontend's default open) with the ONE exception that the ungrouped
    `user_cost_report` key stays on the finalized day `[today−3, today−3]`
    because `/cost/efficiency` clamps its whole window there internally;
    prewarm windows and frontend presets must stay formula-identical or the
    cache warms keys nobody requests (pruning yesterday's generation at UTC
    rollover), then `topUp`s every registered key (user-driven keys idle out
    after 90 min) with a 10s inter-key sleep — pacing the shared 60 rpm org
    budget while keeping both Fargate tasks hot (caches are per-task; the
    rbac dimension runs 12–30s upstream, measured 2026-07-12):
    `GET /cost/live` (Analytics `cost_report` + `usage_report`,
    reshaped via `analyticsReportsToCostResp`; also attaches `data_refreshed_at`,
    `by_cost_type` (tokens/web_search/code_execution), `by_token_type` +
    `token_tiers` (cache-hit ratio) from best-effort secondary `cost_report`
    rollups + the usage body. **All four reports are paginated via
    `fetchAllReportPages`, and every daily-bucket URL is shaped by
    `dailyReportParams` (pure, exported) which requests `limit=31` — the
    daily-bucket max, probed live 2026-08-27. The API DEFAULT is 7/page,
    which made each ≤31-day chunk a ~5-page walk; a 119-day custom window
    then fanned out ~70-90 upstream requests, saturated the shared 60rpm
    org budget, and collapsed the whole live cost path to the CSV fallback
    (the 2026-08-27 incident — collateral 429s even killed keep-warm preset
    refreshes). Pagination must STILL follow `has_more`/`next_page` as
    defense; fetching page 1 only was the v1.1.1 monthly-total bug. 429s in
    multi-chunk walks retry on the shared `RETRY_WAITS_429` two-step ladder
    (~2.5s then ~8s, jittered; injectable as `retryWaits429` on
    `fetchReportPagesChunked`) — a single short retry lands inside the same
    saturated minute — and ladder sleeps draw from a per-walk ~20s budget so
    a 6-chunk walk under sustained saturation stays inside the CloudFront
    60s origin timeout.**),
    `/cost/users` (live per-user USD spend via `user_cost_report`, paginated,
    raw emails, sorted by `net_spend_usd` desc; no per-user token counts.
    **`?by=model` / `?by=product`** → per-user × model / × product breakdown
    (`users[].by_model[]` / `by_product[]`, same `userCostToUsers` dim-generalized
    mapper) — model feeds the Cost chargeback chart, product/model the
    user-detail panel cards),
    `/cost/groups` (org spend by **RBAC group** — `cost_report` ×
    `rbac_group_id`, reshaped via `aggregateGroupCost`; labels are REAL group
    names from `fetchGroupNames` — the documented `GET /v1/compliance/groups`,
    1h-cached because each listing emits a `group_list_viewed` audit event —
    with `grp-<id suffix>` fallback),
    `/cost/user-tokens` (per-user TOKENS via the new `user_usage_report`
    endpoint, mapped by `userUsageToUsers` — supersedes the CSV as the token
    Top-tables source),
    `/cost/spend-limits` (per-member effective limit + month-to-date spend
    via the Spend Limits API `GET /v1/organizations/spend_limits/effective`,
    scope `read:spend_limits`; mapped by `spendLimitsToMembers`; no date
    params — always the current monthly period; `?fresh=1` — the Cost Live
    page's 60s auto-refresh — bypasses the 10-min TTL via
    `cachedCost.topUp(key, fetcher, 15_000)`, floored at 15s, and the
    response carries `fetched_at`),
    `/cost/spend-limits/snapshots` + `/cost/spend-limits/at` (Cost Live
    HISTORY — the upstream has no history params, so a 15-min loop archives
    the payload per org to `<orgPrefix>spend_mtd/date=…/HHMM.json`, slots
    rounded down so both Fargate tasks dedupe on the same key; `/at` serves
    an archived snapshot, or for past dates without one an END-OF-DAY
    reconstruction from `user_cost_report [month-start, date]` — `warm:false`,
    `approx:true`, no limits),
    `/cost/csv`, `/cost/upload`, `/cost/uploads`, `DELETE /cost/uploads/:file`,
    `/cost/efficiency` (live-first: queries `user_cost_report` for the exact
    range via `fetchUserReport`, joins on `email` with `users/range`
    productivity — no activity-weighted scaling on the live path; falls back
    to the CSV path when live data is empty/unavailable; response `source` is
    `"live+analytics"` or `"csv+analytics"`).
  - Pure exported helpers (unit-tested in `tests/server/`): `analyticsReportsToCostResp`,
    `fetchAllReportPages(baseUrl, headers, fetchImpl?, maxPages?)` (paginates a report
    by `has_more`/`next_page`, merges every page's `data[]`; injectable `fetchImpl`
    for tests; never throws on network error → `{ ok:false }`),
    `aggregateAmountBy(body, field)` + `aggregateCostType`/`aggregateTokenTypeCost`,
    `aggregateTokenTiers(usageBody)` (cache-hit ratio from token subtype counts),
    `utcNextDay`, `resolveUserCostWindow({ starting_date, ending_date }, now?)`
    (window guard for `user_cost_report`: ending clamps to **today** only —
    NOT today−3; see the buffer note below — and an inverted pair pins
    starting to ending), and `userCostToUsers(data, { by })` — `by` = `'model' | 'product'`
    (legacy `byModel` boolean still accepted); ungrouped →
    `{ email, user_id, name, deleted, net_spend_usd, gross_spend_usd, requests }`;
    grouped → per-email `{ email, …, net_spend_usd, requests, by_model[] / by_product[] }`.
    Excludes `api_actor` rows (no email).
  - Closure helper inside `registerAwsRoutes`: `fetchUserReport({
    report, starting_date, ending_date, groupBy })` — paginates a per-user
    analytics report (`report`: `'user_cost_report'` default or
    `'user_usage_report'`; up to 50 pages per chunk; `groupBy` appends
    `group_by[]=<dim>`: `'model'` for chargeback, `'product'` for the
    user-detail product card, `'rbac_group_id'` for group-map derivation), resolves its window via `resolveUserCostWindow`
    (exclusive `ending_at` via `utcNextDay`; defaults `[today−30, today]`),
    returns `{ data, period, data_refreshed_at, window_clamped? }`.
    **The upstream cost family caps spans at 31 days — windows beyond that
    are CHUNKED (ADR-0019)**: `splitCostWindow` cuts ≤31-day segments (max 6
    = 186 days; longer clamps to the newest 186 + `window_clamped`),
    `fetchReportPagesChunked` walks them two at a time, and per-user rows
    re-aggregate via `mergeUserReportRows` (per user × dim; without it the
    ungrouped `userCostToUsers` 1:1 mapper would emit one row per chunk per
    user). `fetchCostSummary`/`fetchGroupCost` chunk the same way — their
    consumers aggregate day buckets via Maps so concatenation is exact; the
    best-effort cost_type/token_type rollups are fetched only for
    single-chunk windows. All three helpers + tests live in
    `tests/server/test-cost-chunking.mjs`.
    Sibling closures: `fetchComplianceGroups()` — the documented
    `GET /v1/compliance/groups` listing (compliance-or-analytics key), 1h
    cache shared by `fetchGroupNames()` (id→name, never throws, stale beats
    missing) and `fetchMemberGroupMap()` (per-group
    `GET /v1/compliance/groups/{id}/members` → real email→groups map,
    all-or-nothing + 1h cache — see ADR-0014).
  - Group helpers (pure, tested in `tests/server/test-group-cost.mjs` +
    `test-group-members.mjs`):
    `labelGroupIds(ids)` (`grp-<last-6>` labels, collision-extended),
    `resolveGroupLabels(ids, nameById)` (real names over grp- fallbacks,
    duplicate names id-suffixed), `aggregateGroupCost(costBody, nameById?)`
    (per-group totals + daily; null group id = genuinely-ungrouped remainder,
    accumulated not dropped), `deriveMemberGroupMap(groupList,
    membersByGroupId)` (authoritative membership → email→label**s** map,
    label-sorted arrays; memberless groups still listed) and
    `deriveGroupMap(data, nameById?)` (spend fallback:
    user_cost_report×rbac_group_id → arrays spend-desc; usage-time
    attribution lags moves by up to the 31-day window). `GET /groups` source
    chain: admin CSV (`source:'live'`) > real membership (`'members'`) >
    spend-derive (`'auto'`) > last-good (`stale:true`) > `'empty'`; works
    without `ARCHIVE_S3_BUCKET`.
  - Per-user report mappers (pure, tested in `tests/server/test-user-usage.mjs`):
    `userUsageToUsers(data)` (input = uncached + cache_read + cache_creation
    1h+5m, reconciles with upstream `total_tokens`) and
    `spendLimitsToMembers(data)` (cents→USD; `amount:null` = unlimited →
    `utilization:null`; a `"0"` cap is already at-limit → `utilization:1`;
    one row per member — the monthly/period-less row wins, since the
    reference documents one row per (member, period); actor field is
    `email_address`, not `email`).
  - AI: `POST /chat/stream` (multi-turn tool-use chatbot — Bedrock
    `ConverseStream` + `toolConfig`, `MAX_TOOL_HOPS=4`; tools:
    `get_analytics_overview`, `run_athena_sql` via `sanitizeAthenaQuery`,
    `get_cost_summary`, `search_users`, `get_user_usage` (per-user
    requests/tokens through TODAY via `fetchUserReport`+`userUsageToUsers`
    — the buffer-day answer path; the prompt forbids a bare "no data" for
    recent days and also points at `compliance_daily` per-actor counts.
    Guards: model windows span-cap to the newest 31 days via
    `clampChatUserWindow` BEFORE any multi-chunk walk, the call passes
    `warm: false` so chat-picked windows never register in keep-warm, the
    `span_clamped`/`window_clamped`/`stale` flags pass through to the model,
    and actor real `name`s are STRIPPED — masked email is the only identity
    key, a real name beside it would re-identify the person);
    emails masked in tool results
    before reaching the model; dynamic follow-ups generated after each
    answer). **Model = Claude Sonnet 5.5** (`BEDROCK_MODEL_ID`): both Converse
    calls send `additionalModelRequestFields.thinking = {type:'between_tools'}`
    (its thinking-off setting — an omitted `thinking` runs adaptive, `disabled`
    is a 400; chat adds `output_config.effort: 'medium'`, which must stay ≤
    `high` with it) and NO `temperature` (non-default sampling is a 400). Its
    longer between-tool notes arrive as `reasoningContent` deltas WITH text:
    the loop streams them like text and `blocksToBedrockContent` replays them
    unchanged (text + signature) on the next hop. A `content_filtered`/
    `refusal` stop emits a `status` note instead of an empty answer.
    Pure tool helpers + specs live in `server/chat-tools.js`.
    `fetchCostSummary()` is shared by `GET /cost/live` and the cost tool.
    Athena execution (`runAthena` polls for up to 60 s and throws an
    explicit timeout error rather than falling through to
    `GetQueryResultsCommand` on a still-RUNNING query; `POST /archive/query`
    sanitizes via `sanitizeAthenaQuery` — `ATHENA_ALLOWED_TABLES` = the eight
    Glue tables incl. `compliance_daily` + `plugins_daily` (v2.2) +
    `artifacts_daily` (2026-10), each with its `_org2` twin — and **masks result rows
    server-side** with `maskEmailsDeep` before responding), S3 CSV reading.
  - `sanitizeAthenaQuery(sql, { revealAuditNames })`: unless the session is
    a VERIFIED `unmasked` identity (`req.identity.unmask`, ADR-0020 — never
    request/model input), every `compliance_daily(_org2)` token in the SQL is
    rewritten to the `compliance_daily_redacted(_org2)` Glue view
    (`redactAuditTableRefs`), which nulls `payload` `filename`/`title`/artifact `description` —
    names archived before the feed withheld them (2026-09-24). Token-level on
    the exact text that runs, so comma joins / quoting / subqueries can't
    reach the base table. The default is the redacted form. Both
    `/archive/query` and the chat `run_athena_sql` tool pass the flag.
  - The `analyticsReportsToCostResp` reshape function — pure, exported,
    unit-tested in `tests/server/test-cost-live-reshape.mjs`. With
    `group_by[]` set the upstream returns one row per group and NO combined
    row, so a product+model null row is a real group (code-execution spans)
    and its SPEND is counted (as product `Other` / model `unspecified`, in
    both `rows` and the `daily` series so trends and projections add up to
    the headline) — but not its `requests`, which count execution spans, not
    HTTP requests. `findCombinedTotalRow()` skips only a null/null row whose
    value equals the sum of everything else in the bucket (the combined-total
    shape). `aggregateTokenTiers` follows the same rule.
- **`chat-tools.js`** — Pure, dependency-free helpers + tool registry for
  `/api/chat/stream`. Exports: `maskEmail`, `maskEmailsDeep`,
  `historyToBedrockMessages`, `blocksToBedrockContent` (one stream hop's
  text/reasoning/toolUse blocks → the assistant turn), `parseFollowups` (reads the follow-up call's
  structured output — Converse `outputConfig` json_schema `FOLLOWUPS_SCHEMA`),
  `FOLLOWUPS_SCHEMA`, `rankUsers`, `compactOverview`, `TOOL_SPECS`,
  `CHAT_SYSTEM_PROMPT`, `makeToolRunner`.
  No AWS client instantiation — fully unit-testable in isolation
  (`tests/server/test-chat-tools.mjs`). `maskEmailsDeep` masks BOTH literal
  and **`%40`-percent-encoded** emails (compliance events record other
  clients' request `url`/`request_body` verbatim) — it also masks
  `/api/archive/query` rows server-side, since free-form SQL over
  `compliance_daily` (in the Athena allowlist since ADR-0017) can surface
  `actor_email`/`payload` strings the frontend can't anticipate. The
  chatbot schema hint + system prompt carve out `compliance_daily` from the
  3-day-buffer rule (event-time partitioned, current through yesterday).
- **`mock.js`** — Deterministic mock generators for local dev when no
  Analytics key is configured. Schema must track `src/types.ts`; the fake
  data is only valid when it matches the real shape.

## Conventions

- **ESM only**. No `require`. Validate each file with `for file in server/*.js; do node --check "$file" || exit 1; done` from the repo root.
- **Never instantiate AWS clients per request** — create them once in the
  module scope so SDK credential provider chains cache.
- **Pagination cursor names differ per endpoint** — verify before wiring:
  - Analytics `users/range`, `cost_report`, `usage_report`: `?page=<token>`
    via `body.next_page`.
  - Compliance `/v1/compliance/activities`: **`?after_id=<last_id>`** — the
    response's opaque `last_id` (fallback: `data[-1].id`), stop on
    `has_more:false`. The endpoint does NOT return `next_page`; relying on it
    silently breaks pagination after page 1. Keep every other param fixed
    within a walk (the cursor is bound to its query).
  - Analytics engagement endpoints (`users`, `skills`, `connectors`,
    `plugins`, …) document `next_page` only — treat a MISSING `has_more` as
    "follow `next_page`" (`has_more ?? true`).
  - `/analytics/summaries` `ending_date` is EXCLUSIVE — call through
    `fetchSummaries()` (index.js; shared by the route and the chat snapshot):
    `summariesUpstreamParams()` omits it for horizon-reaching windows and
    sends end+1 otherwise, malformed query days are treated as absent (never
    reach Date math — a RangeError in an async route kills the process), a
    400 on the horizon form retries once with the named latest day + 1 (only
    when that keeps the requested start), a horizon answer ending 2+ days
    before the requested end is re-requested once explicitly (failures
    suppressed for a TTL), and summaries 400s never feed the shared
    freshness horizon (`fetchJson(..., { learnFreshness: false })`).
- **Analytics *usage/engagement* dates must be clamped to the DYNAMIC
  finalization horizon before hitting upstream — but the *cost* endpoints
  must NOT be**. The Analytics engagement endpoints (`users`, `users/range`,
  `summaries`, …) and the Admin API return HTTP 400 for any date newer than
  their finalization horizon (the 400 names the newest served day), so the
  proxy clamps every `ending_date`/`starting_date` it forwards via
  `clampAnalyticsEnd(raw, key)` — use it on every new endpoint of that
  family, passing that route's API key. The horizon is LEARNED per key
  (`server/freshness.js`): an hourly `users?date=today−1` probe in the
  listen callback plus opportunistic parsing of any 400 inside `fetchJson`,
  falling back to the static today−3 until something is learned — typically
  it resolves to today−2 (upstream shortened the buffer in 2026-08; a day
  aggregates at 10:00 UTC the following day, per the official docs, which
  tell clients to parse the 400 rather than hardcode a lag). `/api/health`
  reports the effective value as `dataConstraints.bufferDays`, and
  `Users.tsx` uses it to window-align its tokens join. The analytics
  prewarm's `users?date=` target follows the learned horizon for the same
  reason (a fixed today−3 would warm a key nobody is served anymore). The
  **cost family**
  (`cost_report`, `usage_report`, `user_cost_report`) serves those buffer
  days with *partial* data instead (verified live 2026-07-03), so clamping
  them makes the per-user tables cover fewer days than the headline KPIs —
  the 2026-07 Cost-page inaccuracy bug. Cost windows go through
  `resolveUserCostWindow` (ending ≤ today, never inverted) instead.
  **One deliberate exception**: `/cost/efficiency` clamps its whole window
  to today−3 — its metrics are spend ÷ productivity ratios and the
  `users/range` productivity side is buffer-clamped, so mismatched windows
  would inflate $/LOC and skew the econ score. Headline-consistent
  full-range per-user spend lives in `/cost/users`.
  Compliance endpoints stay un-clamped (they're real-time).
- **Self-call URL params must be `encodeURIComponent`'d** before
  interpolation — `req.query`-derived dates flow into upstream URLs and
  unencoded values can inject extra params.
- **Mask before logging emails**. If you add a debug `console.log`, pass
  the email through `maskEmail` first (or just don't log it).
- **Secret resolution**: read via `process.env.*`. In production these come
  from ECS `secrets:` (Secrets Manager injection). Locally they come from
  `.env` (gitignored, `chmod 600`).

## Route registration patterns

The browser's shared `useFetch` hook validates JSON and HTTP failures, aborts obsolete requests, and stops after 65 seconds. Keep successful `source`, `stale`, `coverage`, snapshot and served-period metadata intact so clients can explain degraded results. HTTP-200 partial responses remain distinct from request errors. CSV table downloads run in the browser and do not add an API endpoint.

- Routes that pre-date `aws.js` use the bare `app.get('/api/...')` style in
  `index.js`.
- Routes added via `registerAwsRoutes` use the `router.get('/cost/...')`
  pattern (an `express.Router` mounted at `/api`). Both styles coexist — pick
  the file based on whether the route needs AWS clients (S3, Bedrock,
  Athena, Secrets Manager).

## Adding a new route

1. Register it on `app.get('/api/...')` in `index.js` (proxy routes that
   only fan out to Anthropic / use the cache) or via `router.get(...)`
   inside `registerAwsRoutes` in `aws.js` (routes that need AWS clients).
2. Auto-paginate upstream if the API returns `has_more`. Verify the cursor
   parameter name (see conventions above).
3. Fall back gracefully: return `[]` with a non-2xx status + `{ error:
   'code', message: '…' }` rather than crashing.
4. Document the route in `docs/api-reference.md`.
