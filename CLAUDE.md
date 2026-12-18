# CLAUDE.md

This file gives Claude Code persistent context about this project. Keep it in sync with the actual code — run `/sync-docs` after major changes.

Codex contributor instructions are in [AGENTS.md](AGENTS.md); public documentation starts at [docs/README.md](docs/README.md).

## Project

- **Name**: claude-code-dashboard
- **Purpose**: Enterprise analytics dashboard for Claude Code — joins Anthropic Analytics / Admin / Compliance APIs and an S3 archive to expose adoption, productivity, cost, and audit insights with an AI natural-language query layer.
- **Stage**: Deployed (CloudFront + ALB + ECS Fargate in ap-northeast-2, account 061525506239)

## Tech Stack

| Layer | Stack |
|---|---|
| Frontend | React 18 · Vite 6 · TypeScript 5 · Tailwind 3 · Recharts 2 · React Router 7 · react-markdown 10 + remark-gfm |
| Backend | Express 4 on Node 20 · AWS SDK v3 (Bedrock Runtime, S3, Athena, Secrets Manager) |
| Infra | AWS CDK v2 (TypeScript; `infra/package-lock.json` pins the library and CLI) — 4 stacks (network/storage/compute/collector) |
| Runtime | Fargate ARM64 · CloudFront + WAF · ALB (CloudFront-prefix-list locked) · Secrets Manager · Lambda |
| Data | S3 NDJSON archive · Glue Data Catalog · Athena · Bedrock (Claude Sonnet 5.5 via global inference profile) |
| External APIs | Anthropic Analytics API · Admin API · Compliance API (the Analytics key's scopes now cover compliance reads — the dedicated Compliance key is optional; server falls back automatically) |

## Project Structure

```
claude-code-dashboard/
├── src/                    React SPA (Vite)
│   ├── components/         Shared UI (Layout, ClaudeIcon, KpiCard, ChartCard, PageHeader, LoadingState, UserDetailPanel, DateRangeControl, CsvUploader, Markdown, SortableTh, RangeCoverageNote, SecurityPostureCard, PluginCatalogCard, ConnectorCatalogCard, SessionProjectsCard, ProjectCostCard, UpstreamChangeNote). Layout pins the sidebar to the viewport via h-screen + per-pane overflow-y-auto so scrolling moves only the main pane; it also renders the version badge (links to /changelog) and the static AWS run-rate label.
│   ├── pages/              20 routes (Overview, Executive, Users, UserProductivity, UserSearch, Trends, ClaudeCode, ClaudeChat, Cowork, Office, Design, Productivity, Agentic, Adoption, Cost, CostLive, Compliance, Analyze, Archive, Changelog). CostLive = "비용 실시간": per-member MTD from the near-real-time Spend Limits API with totals, group scope, and a 60s auto-refresh that bypasses the server TTL via ?fresh=1. Default date range is 7d. The DateRangeControl now allows today as the end date (engagement endpoints clamp server-side to the DYNAMIC finalization horizon — typically today−2, learned hourly via server/freshness.js, today−3 fallback; the cost family serves recent days with partial data). The '1d' preset anchors to today−3 (the conservative fallback day — kept static because the compliance prewarm must predict the exact key the frontend sends) except on Cost, which opts into `freshEnd` so '1d' = today.
│   ├── lib/                i18n (ko/en), useDateRange, useFetch, useHealth, useSortable, format (masking, number, date), modelColors (one chart color per model id), upstreamChanges (dated Anthropic counting changes → window notes)
│   ├── types.ts            Analytics API schema types
│   ├── App.tsx             Router
│   ├── index.css           Tailwind entry + the generic `@media print` block keyed off `body.app-print` that powers Save-as-PDF on Analyze, Cost, and Executive (visibility-isolated `.print-export` subtree, auto-expanded `<details>`, Claude palette preserved on paper)
│   └── main.tsx            Entry + I18nProvider
├── server/                 Express API layer
│   ├── orgs.js             Multi-org resolution (ADR-0018): org ids primary|org2, ?org= validation, per-org key/S3-prefix/label helpers
│   ├── index.js            Proxy routes: /api/analytics/*, /api/admin/*, /api/compliance/* (after_id cursor; response-level SWR cache with 45s-foreground/240s-background walk budgets + partial:true degrade — ADR-0016; 5-min prewarm top-ups the four UI preset windows with frontend-identical keys), /api/health, plus a 10-minute in-memory cache shared across upstream calls; gzip compression middleware (SSE chat stream exempt via no-transform — CloudFront can't compress: its dynamic behaviors run CACHING_DISABLED, only /assets/* is edge-cached+brotli'd)
│   ├── aws.js              registerAwsRoutes(): /api/cost/{live,users,user-tokens,groups,projects,spend-limits,csv,upload,uploads,efficiency} (/cost/live + /cost/groups ride a 10-min success TTL cache with stale-while-revalidate — the rbac dimension runs 12–30s upstream), /api/groups(+/upload — email→group map; source chain: admin CSV > compliance members endpoint (real membership, 1h cache) > spend-derived arrays > last-good), /api/chat/stream (Bedrock SSE chatbot), /api/archive/query (Athena, 60-second polling budget), plus the analytics→CsvResp reshape used by /cost/live
│   ├── cost-api.js         Usage and Cost Analytics API adapter (ADR-0023): the cost routes call `/analytics/{cost,usage}` (beta) first and this module folds its rows back into the legacy report shapes; per-call legacy fallback on 400/403/404 with a 30-min per-org cooldown; `CCD_COST_API=legacy` pins the legacy reports; also the project-grouped query + shaper behind `/api/cost/projects`
│   ├── posture.js          Pure shaper for `/api/compliance/security-posture` (Security posture controls; drops who attested + comments)
│   ├── ip-allowlist.js     Detects the organization IP-allowlist refusal (403 permission_error) and remembers it per key for `/api/health` → UI banner (docs/runbooks/ip-allowlist.md)
│   └── mock.js             Deterministic mock generators (dev fallback only)
├── collector/              Node 20 Lambda — daily S3 snapshot of Analytics API
│   ├── handler.js          Flatten → NDJSON → s3://<bucket>/<table>/date=YYYY-MM-DD/ (+ raw sidecar of unflattened records under raw/<table>/ — retroactive recovery for API fields flatten.js doesn't map yet)
│   └── glue-schemas.md     Columnar schema for Athena
├── infra/                  CDK (TypeScript)
│   ├── bin/app.ts          Entry — 4 stacks with context-driven VPC selection
│   └── lib/                network-stack · storage-stack · compute-stack · collector-stack
├── public/                 Favicon (claude.svg) + iOS/iPadOS PWA assets: manifest.webmanifest (display standalone; the index.html link carries crossorigin="use-credentials" because the manifest fetch passes the Cognito check-auth edge) + apple-touch-icon/icon-192/512/512-maskable PNGs (regenerate via scripts/generate-pwa-icons.mjs). Manifest-only PWA — deliberately NO service worker (a cached shell would break edge session refresh)
├── site/                   Public GitHub Pages brochure (self-contained index.html + img/ masked screenshots + og.png link-preview card; publish via scripts/deploy-pages.sh → gh-pages branch)
├── docs/                   Architecture, ADRs, runbooks, onboarding, API reference
├── scripts/                setup + install-hooks + deploy-pages.sh (gh-pages publish) + generate-pwa-icons.mjs (sharp via `npm i --no-save` — NOT a package.json dep) + generate-og-image.mjs (brochure 1200×630 link-preview card → site/img/og.png, via the E2E suite's Playwright Chromium)
└── tests/                  Server/structure harness + Vitest frontend + Playwright browser tests
```

## Key Commands

```bash
# Local dev
npm install                    # root + infra + collector should be installed separately
npm run dev                    # Vite (5173) + Express (5174) concurrently
npm run build                  # tsc -b && vite build → dist/
npm test                       # server/structure harness + Vitest frontend regression suite
npm run test:e2e                # Playwright: production build, synthetic APIs, desktop + mobile
npm run preview                # preview built bundle
npm run server                 # Express standalone (prod behavior)

# Infra (from repo root; secrets must already exist)
npm run build:edge              # refresh gitignored Lambda@Edge bundle before synth/deploy
cd infra && npm ci
npx cdk synth --context existingVpcId=vpc-0dfa5610180dfa628
npx cdk deploy --all --require-approval never --context existingVpcId=vpc-0dfa5610180dfa628
npx cdk deploy ccd-compute --context existingVpcId=vpc-0dfa5610180dfa628   # single stack

# Collector
aws lambda invoke --region ap-northeast-2 --function-name ccd-collector-Fn9270CBC0-DAPvUci8ngg6 \
  --payload '{"date":"2026-04-18"}' --cli-binary-format raw-in-base64-out /tmp/out.json
```

## Conventions

- **Frontend recovery/navigation**: routes and the floating chat panel load lazily. `Layout` keeps navigation outside `PageErrorBoundary`, carries org/group across page links, and exposes Ctrl/⌘+K menu search. `useFetch` cancels obsolete requests, times out after 65s, rejects malformed JSON, and ignores stale refetch callbacks from prior scopes. Its `refetch()` promise resolves after the request settles. CSV exports on Users/Cost Live must use the shared serializer and `maskEmail()`; the export follows visible filtering/sorting.
- **Test toolchain**: Vite 6, React Router 7 declarative routing, Vitest 4 + Testing Library, Playwright. Runtime remains Node 20-compatible. `qs` is overridden to `^6.16.0` to patch Express 4's older transitive parser; review this override when upgrading Express.

- **Language**: Korean for conversation and commit messages, English for code/identifiers/UI strings (the UI has a runtime en/ko toggle).
- **Version strings** (bump all on release — see `/release`): `package.json` `version` is the single source of truth (the sidebar badge reads it via `Layout.tsx` `pkg.version`, so the UI shows the new version only after the next deploy); README.md + README.ko.md shields badges (`version-X.Y.Z-blue`); `CHANGELOG.md` version heading. Tag as `vX.Y.Z`.
- **TypeScript**: strict mode, noUnusedLocals, noUnusedParameters.
- **Server code**: ESM (`"type": "module"` in package.json). Use `node --check` for syntax validation before deploy.
- **Emails**: Always render via `maskEmail()` in UI (keep first 2 chars + domain). Server prompts enforce this in LLM output.
- **Secrets**: Never hardcoded. Stored in AWS Secrets Manager (`ccd/analytics-key`, `ccd/admin-key`, `ccd/compliance-key`) and injected into ECS tasks via `ecs.Secret.fromSecretsManager`. Local dev reads from gitignored `.env`.
- **CDK context**: Always pass `--context existingVpcId=vpc-0dfa5610180dfa628` in this account (EIP quota exhausted; reuse shared VPC).
- **Regions**: ap-northeast-2 primary. Bedrock model: `global.anthropic.claude-sonnet-5-5` (cross-region inference profile).
- **Multi-org (ADR-0018)**: a second subscription is org `org2` — key env `ANTHROPIC_ANALYTICS_KEY_2` (secret `ccd/analytics-key-2`), enabled in infra by flipping `enableOrg2` to `true` in `infra/cdk.json` (COMMITTED — a CLI-only flag would silently revert org2 on the next routine deploy). Every server route resolves `orgFromReq(req)`; every response-cache key is org-prefixed; org2 S3/Glue live under `org2/` + `*_org2` tables. New routes/pages MUST thread the org (see server/CLAUDE.md Multi-org rules).

## Data Sources

| API | Key | Endpoint | Provides |
|---|---|---|---|
| Analytics — productivity | `sk-ant-api01-...` (Analytics scope) | `/v1/organizations/analytics/{users,summaries,skills,connectors,plugins,artifacts,apps/chat/projects,projects}` (`projects` = the new projects experience, `chan_…` ids, since 2026-11-30) | Per-user engagement + CC productivity (LOC, commits, PRs, tool acceptance). NO USD/cost. Since 2026-10 rows carry **Chat and Cowork unified** (`chat_cowork_unified_metrics`, summaries `chat_cowork_unified_*_active_user_count`) — usage MOVES there from chat/cowork as users migrate (org2 fully by 2026-10), so every per-user chat/cowork read goes through `src/lib/unified.ts` / `server/unified.js`. `users` also serves per-group rollups (`group_by[]=rbac_group_id`). |
| Analytics — cost (live) | same Analytics key | `/v1/organizations/analytics/{cost,usage}` (Usage and Cost Analytics API, beta header `analytics-usage-cost-2026-08-24` — the DEFAULT since ADR-0023) with per-call fallback to the legacy `/v1/organizations/analytics/{cost_report,usage_report,user_cost_report,user_usage_report}` | Org-wide spend (USD) + tokens by `(product, model, rbac_group_id, …)`, plus **per-user USD (user_cost_report) and per-user tokens (user_usage_report)** — ADR-0003's "no per-user dimension" no longer holds (2026-07). Since 2026-12-10 the new API also groups by `claude_project_id` (`/api/cost/projects`; new API only, no legacy fallback, cannot be combined with `rbac_group_id`). ~4h refresh watermark (`data_refreshed_at`), 30-day correction window, **31-day max span per request** (the server CHUNKS longer windows into ≤31-day segments and merges, up to 186 days — ADR-0019). |
| Admin | `sk-ant-admin01-...` | `/v1/organizations/usage_report/{claude_code,messages}` + `/cost_report` | Workspace-scoped per-user × model `estimated_cost`; daily token + USD totals. Used by `/api/admin/*` proxy routes (still wired but not the primary cost path). |
| Compliance | `sk-ant-api01-...` (Compliance scope) | `/v1/compliance/activities` + `/v1/compliance/groups(/{id}/members)` + `/v1/compliance/organizations(/{uuid}/users\|user_preferences\|security_posture)` + Plugins API reads (`/v1/organizations/plugins`; out of beta 2026-12-14, no beta header) + Connectors API reads (`/v1/organizations/connectors`, `/connector_requests`, `/connector_request_blocks`; beta `ce-connectors-2026-09-16`, Compliance key since 2026-12-09) | Member roles + saved custom-instruction counts (text for unmasked admins only, ADR-0020) and the org plugin catalog (since 2026-10) and connector catalog (since 2026-12). Security posture control results (since 2026-11, out of beta 2026-12-09 — Audit page card). An organization IP allowlist, when an owner turns it on, covers this API: the server and the collector must both leave through the VPC NAT addresses (`collectorFixedEgress` in `infra/cdk.json`; docs/runbooks/ip-allowlist.md). Audit events (opaque `after_id` cursor = the response's `last_id`, NOT `next_page`; `created_at.{gte,lt}` windows for past ranges and the daily archive — ADR-0022; since 2026-09-24 file/artifact names are no longer in the feed) + RBAC group names AND authoritative per-group membership (`next_page` cursor, 1h cache; drives `/api/groups` since 2026-07-12 — ADR-0014). |
| CSV (Spend Report) | N/A (manual export) | S3 `spend-reports/` | Per-user × product × model spend totals. **Fallback/reconciliation only** since 2026-07: live per-user spend (user_cost_report) and tokens (user_usage_report) drive the Cost page's Top-N tables; live reports chunk up to 186 days, and CSV is optional reconciliation and an outage/history fallback. |
| S3 Archive | N/A (collector fills) | `s3://<bucket>/<table>/date=YYYY-MM-DD/` | Fast replay of Analytics API data beyond the 90-day window. Since 2026-07-15 compliance audit events are ALSO archived (`compliance/date=…` + raw sidecar, partition day = event `created_at` day, current through yesterday — ADR-0017) and queryable via Athena `compliance_daily`; the live audit PAGE still serves from the in-memory prewarm cache (newest 2000 events). |

## Auto-Sync Rules

1. **Before exiting Plan mode**: update `docs/architecture.md` if the plan touches stacks, data flow, or external dependencies.
2. **After writing/editing source**: `check-doc-sync.sh` hook runs; update the module's `CLAUDE.md` if the change alters its role.
3. **After an ADR**: link it from the Key Design Decisions section of `docs/architecture.md`.
4. **After a CDK deploy**: update the Deployed Stacks section in `docs/architecture.md` if resource names changed.
5. **Run `/sync-docs`** after a major refactor to score documentation freshness and generate a punchlist.
