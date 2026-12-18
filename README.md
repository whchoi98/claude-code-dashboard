# claude-code-dashboard

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/license/mit/)
[![Version](https://img.shields.io/badge/version-2.9.0-blue.svg)](./CHANGELOG.md)
[![한국어](https://img.shields.io/badge/README-한국어-informational)](./README.ko.md)

Enterprise analytics dashboard for Claude Code — engagement, productivity, cost, and audit insights with an AI query layer.

> 🇰🇷 Korean version: **[README.ko.md](./README.ko.md)**
> 🌐 Brochure (GitHub Pages): **https://whchoi98.github.io/claude-code-dashboard/**

## Screenshots

Click any section below to jump directly to it. Every metric shown on these pages is documented in [`docs/metrics-catalog.md`](./docs/metrics-catalog.md).

**Page index** — [Overview](#overview) · [Executive](#executive) · [Users](#users) · [User Productivity](#user-productivity) · [User Search](#user-search) · [Trends](#trends) · [Claude Code](#claude-code) · [Productivity](#productivity) · [Agentic](#agentic) · [Adoption](#adoption) · [Cost](#cost) · [Audit](#audit) · [Analyze (AI)](#analyze-ai) · [Archive](#archive) · [Changelog](#changelog)

---

### Overview

**Purpose** — At-a-glance organization health: who is active, how much code is shipping, and how well AI suggestions are being adopted.

- **KPIs**: Daily Active Users · Weekly Active · Monthly Active · Adoption Rate · Lines of Code · CC Sessions · Commits/PRs · Tool Acceptance
- **Charts**: DAU/WAU/MAU stacked area · Claude Code tool acceptance (stacked bar by tool kind)
- **Data sources**: Analytics API `/summaries` + `/users`

![Overview](./screenshots/overview.png)

---

### Users

**Purpose** — Per-user engagement leaderboard with a slide-in drill-down panel.

- **Columns**: Messages · CC Sessions · LOC Added · Commits · PRs · Tool Acceptance Rate
- **Interactions**: Click row → drill-down panel following the page date range: activity trend (LOC/sessions/messages) + per-tool acceptance + daily table, plus per-product & per-model spend (share of the user's total, Δ vs the previous equal window) and a skills card (org top skills with $/use — the API has no user × skill dimension)
- **Privacy**: Every email masked via `maskEmail()` — `ab*****@domain.com`
- **Data sources**: Analytics `/users/range` for the selected period and `/api/cost/user-tokens` for cache efficiency

![Users](./screenshots/Users.png)

---

### User Productivity

**Purpose** — Per-user activity score from Analytics engagement. Cost efficiency is reported separately on Cost.

- **Score formula**: `0.30·LOC/day + 0.25·acceptance + 0.20·commits/day + 0.15·active-day share + 0.10·sessions/day` — each capped at 1.0, multiplied by 100
- **Components**: Top-10 horizontal bar chart + sortable matrix (Score · LOC · Sessions · Commits/PRs · Accept · Active days)
- **Data source**: Analytics API `/users/range` (S3-first, fan-out over the selected date range)

![User Productivity](./screenshots/user_productivity.png)

---

### Trends

**Purpose** — Longitudinal view of organization-level adoption over up to 366 days.

- **Charts**: DAU/WAU/MAU line · **Active users by product** (Claude Code · Chat · Cowork · Claude Design · Office Agents · Claude Science · Claude Tag in Slack, with a DAU/WAU/MAU switch; products the organization doesn't report are hidden; Claude Tag counts Slack users whether or not they linked a Claude account, so it can exceed total active users) · Seats vs MAU stacked area · Daily adoption rate line (from API)
- **Controls**: 7d / 14d / 30d preset + custom date picker, shared via URL query params
- **Data source**: Analytics API `/summaries`

![Trends](./screenshots/trends.png)

---

### Claude Code

**Purpose** — Productivity metrics specific to the Claude Code CLI: what was written, committed, and merged.

- **KPIs**: Active Developers · Lines of Code (added/removed) · Commits / PRs · Tool Acceptance Rate
- **Charts**: Stacked-bar acceptance by tool · Radial % per tool · Top 10 contributors (LOC)
- **Data source**: Analytics API `/users` → `claude_code_metrics.*`

![Claude Code](./screenshots/claude_code.png)

---

### Productivity

**Purpose** — Organization-wide composite score with trend charts.

- **Score KPI**: Circular gauge (red <40 / amber <70 / green ≥70)
- **Trend charts**: LOC added/removed · Commits & PRs · Tool Acceptance Rate · Active Developers & Sessions (combo)
- **Data source**: Analytics API `/users/range` (S3-first archive)

![Productivity](./screenshots/productivity.png)

---

### Agentic

**Purpose** — "How agentic is the work?" Actions Claude performs per prompt — higher means the team delegates more.

- **KPIs**: Actions/prompt (Cowork `action_count ÷ message_count`, period average) · Prompts · Actions · CC actions/session (Claude Code proxy — the API exposes no prompt count)
- **Charts**: Daily actions-per-prompt line over a prompts bar · org-wide total-spend area chart · spend-by-model bars
- **Table**: Per-user actions/prompt with Δ vs the period average (sortable, group-scoped)
- **Data source**: Analytics API `/users/range` (cowork + claude_code metrics) · `/api/cost/live` for the spend context

---

### Cost

**Purpose** — Token consumption, per-model and per-product spend, user rankings, and an **economic productivity score** that joins the Spend Report CSV with Analytics output.

| Section | Contents |
|---------|----------|
| Top (`cost01.png`) | KPIs (Total Spend · Input · Output · Requests) · Model share pie · Models table with share/input/output |
| Middle (`cost02.png`) | Spend by Product × Model stacked bar · Token usage by type (stacked area) · Daily cost by model · Top 10 users (total/input/output/spend) |
| Bottom (`cost03.png`) | **Economic Productivity Score** section: Spend vs Output scatter · Top 10 score · Most Efficient ($/LOC) · Full efficiency matrix (per-user) |

- **Data sources**: the Usage and Cost Analytics API (beta) — `/analytics/cost` + `/analytics/usage` for the headline, the same endpoints grouped by actor for per-user spend, per-model spend and tokens, grouped by `rbac_group_id` for Cost by Group (real group names via the Compliance groups endpoint) and by `claude_project_id` for Cost by Project — plus the Spend Limits API (monthly limit vs month-to-date). If the new API rejects a call, the server falls back to the legacy `cost_report` / `usage_report` / `user_cost_report` / `user_usage_report` endpoints; figures are the same on both ([ADR-0023](docs/decisions/0023-usage-cost-analytics-api.md)). The Spend Report CSV is a fallback for >31-day reconciliation and live-report outages. Productivity join: Analytics `/users/range`
- **Cost by Project**: spend in the selected range split by claude.ai project, with each project's share of total spend and the amount outside any project. Shown in live mode when at least one project had spend. It is always organization-wide, because the API cannot combine projects with an RBAC group.
- **Model colors**: a model keeps one color in every chart, with one hue per family (fable, opus, sonnet, haiku) and one shade per version.
- **Cost-Efficiency Score (v3)**: `0.55·value + 0.25·acceptance + 0.12·delivery + 0.08·breadth` — per-surface within-cohort normalization (see CHANGELOG 1.3.0)
- **Output score**: `LOC + 100·commits + 1000·PRs + 0.5·tool_accepted`

<table>
  <tr><td width="33%" align="center"><a href="./screenshots/cost01.png"><img src="./screenshots/cost01.png" alt="Cost — KPIs & model share"/></a><br/><sub>① KPIs + Model share</sub></td>
      <td width="33%" align="center"><a href="./screenshots/cost02.png"><img src="./screenshots/cost02.png" alt="Cost — product×model + daily trend"/></a><br/><sub>② Trend + Top 10</sub></td>
      <td width="33%" align="center"><a href="./screenshots/cost03.png"><img src="./screenshots/cost03.png" alt="Cost — economic productivity score"/></a><br/><sub>③ Economic Productivity</sub></td></tr>
</table>

---

### Audit

**Purpose** — Compliance API activity feed with automatic risk-event classification.

- **KPIs**: Total events · High-risk events · Login events · Unique actors
- **Charts**: Event type top-12 bar · Top actors bar · Daily events + daily risk line
- **Security posture**: the current result of every control on the Security posture page in claude.ai Organization settings — failed, not attested, passed and informational counts, plus how many controls could not be read, with the failed and unattested controls listed first beside their current and recommended values. Who attested is never shown.
- **Feed**: Recent events with time/actor/event/detail/IP columns. Risk events are highlighted with a Claude-tone background. Filter by event type or actor via dropdown + search box.
- **Classification** (the API's activity types): Risk (role, RBAC and API-key changes · SSO and IP-restriction settings · data exports · failed logins and failed step-up authentication · revoked trusted devices · reused refresh tokens · account deletion · MCP server creation and deletion · connector request decisions · security scan overrides for plugins and skills · Centralized Management changes · sensitivity-label settings · Security posture attestation changes · inference-hook denials · Anthropic staff access) · Login (SSO, magic-link and social sign-ins, logout; since 2026-11-13 email-link and social sign-ins are recorded only for members on a verified domain) · Activity (everything else). All 11 actor kinds are identified: users, API and admin keys, service accounts, SCIM, federated identities, Anthropic and more.
- **Names**: since 2026-09-24 the feed no longer carries file or artifact names. Names archived earlier are visible to the Cognito `unmasked` group only; other sessions query name-redacted views.
- **Data source**: Compliance API `/v1/compliance/activities` (1000-event pages; past windows use a server-side `created_at` range) · the Security posture endpoint · Athena `compliance_daily` for history

![Audit](./screenshots/audit.png)

---

### Analyze (AI)

**Purpose** — Natural-language query over live analytics and archived SQL, answered by Claude Sonnet 5.5 on Amazon Bedrock with SSE streaming.

- **Two modes**:
  - `Direct` — Claude analyzes the current live snapshot (summaries + users + skills + connectors)
  - `Athena SQL` — Claude autonomously generates sanitized Athena SQL, executes it, and writes the report from the rows
- **Streaming UX**: Status chips ("Generating SQL" → "Running Athena" → "Drafting analysis") · progressive markdown rendering via `react-markdown@10` + `remark-gfm`
- **Safety**: SQL sanitizer (`sanitizeAthenaQuery`) enforces SELECT-only + table allowlist for both user-authored SQL and LLM-generated SQL
- **Locale-aware**: English locale emits English Markdown report; Korean locale emits Korean Markdown report (heading/table formatting identical)
- **Data sources**: Bedrock Runtime (ConverseStream) + live Analytics API snapshot + Athena for the SQL mode

![AI Analyze](./screenshots/AI-Analytics_eng.png)

---

## Overview

`claude-code-dashboard` joins the Anthropic **Analytics**, **Admin**, and **Compliance** APIs — plus an uploaded Spend Report CSV and a daily S3 archive — into a single CloudFront-fronted dashboard. It answers five questions at once: *Who is using Claude?*, *How productive are they?*, *How much are we spending?*, *What did they do (audit)?*, *What does the data mean?* (AI analysis via Amazon Bedrock). See the [Screenshots](#screenshots) section above for each page.

The architecture mirrors the [kiro-dashboard](https://github.com/whchoi98/kiro-dashboard) reference stack: CloudFront → WAF → ALB → ECS Fargate (private subnets) → NAT → external APIs, with S3 / Glue / Athena underneath for retention beyond the 90-day Analytics API window.

## Features

- **20 pages** — Overview · **Executive** (single-screen CFO/CTO snapshot, 12 window-aware KPIs + PDF export) · Users (drill-down incl. per-user cache hit rate + Cowork/Design columns) · User Productivity · User Search (per-user activity heatmap + cost) · Trends · Claude Code (incl. per-user table) · **Claude Chat** (conversation usage & activity) · Cowork · Office · Design · Productivity · **Agentic** (actions-per-prompt delegation metrics + org spend context) · Adoption (skill usage and attributed spend, connector read/write calls, the plugin and connector catalogs, projects) · Cost (live per-user spend/tokens, group-scoped org KPIs, Cost by Group with real RBAC group names, Cost by Project, Spend Limits, PDF export; CSV as fallback) · **Cost Live** (MTD and historical snapshots) · Audit · Analyze (AI, MD/PDF export) · Archive · **Changelog** (in-app release history). Mobile-ready: hamburger drawer navigation + responsive layouts below `lg`.
- **Three API integrations** — Analytics provides live engagement and cost; Admin is optional for the legacy Admin routes. Compliance uses its dedicated key or the Analytics key when its scopes allow. Keyless local engagement views use deterministic mocks; live cost requires an Analytics key.
- **S3-first data layer** — a Lambda collector snapshots the Analytics API daily into partitioned NDJSON. Queries hit S3 first (~150 ms) and fall back to the live API only on cache miss.
- **AI natural-language query** — Amazon Bedrock streams multi-turn answers and chooses among analytics overview, cost, user activity, recent user usage and read-only Athena tools. The Analyze page and floating assistant share this tool-use conversation UI.
- **Cognito + Lambda@Edge authentication** — every dashboard URL sits behind a Cognito Hosted UI login. Four viewer-request Lambda@Edge functions (`check-auth`, `parse-auth`, `refresh-auth`, `sign-out`) run at every CloudFront PoP. Unauthenticated traffic is blocked before it reaches WAF / ALB / ECS. See [ADR-0001](docs/decisions/0001-cognito-lambda-edge-auth.md).
- **Self-service CSV upload** — the Cost page exposes upload / list / delete for Spend Report CSVs directly in the browser, including a client-side preview and period-overlap warnings. No AWS CLI access required. See [ADR-0002](docs/decisions/0002-dashboard-csv-upload.md).
- **Cost-efficiency score** — joins live per-user spend with window-aligned Analytics activity; CSV is a fallback. The User Productivity page separately reports an activity score. Live Cost aggregates follow the selected period; a CSV fallback retains its own export period and displays that difference.
- **Bilingual UI** — runtime English / Korean toggle with localStorage persistence.
- **Identity-aware privacy** — emails are masked by default. Verified members of the Cognito `unmasked` group can see full addresses; tables, exports and AI output follow the documented identity policy. Archived audit file and artifact names follow the same rule.
- **Audit trail** — Compliance API feed with risk-event highlighting (role and key changes, SSO and IP settings, data exports, failed logins, account deletion, connector and MCP server changes, Anthropic access), a Security posture card with the current result of each security control, and a daily S3 archive queryable in Athena.
- **Plugin and connector catalogs** — the Adoption page lists what the organization installed. Plugins show their reach and security scan result; connectors show whether they are on, whether sign-in is managed, how many tools are limited and how many people used them, with the connectors members asked for. Who added or approved an item is shown as a kind, never a name.
- **Counting-change notes** — when the selected range crosses a date on which Anthropic changed how a figure is counted, the Chat, Cowork and Adoption pages say which figure changed and when.
- **IP allowlist readiness** — an organization's IP allowlist also covers the Compliance API. The server and the collector both leave through the VPC's NAT gateway addresses, a banner appears on every page when Anthropic refuses the server's address, and a [runbook](docs/runbooks/ip-allowlist.md) lists what to allow.

## Prerequisites

- Node.js >= 20
- Docker (for CDK image asset builds)
- AWS CLI v2 with credentials for the target account
- AWS CDK v2 (project-local CLI and locked dependencies in `infra/`)
- Optional: Anthropic Analytics API key, Admin API key, Compliance API key

## Installation

```bash
# Clone
git clone https://github.com/whchoi98/claude-code-dashboard.git
cd claude-code-dashboard

# Install all workspaces
npm ci
(cd infra && npm ci)
(cd collector && npm ci)

# Configure local environment
cp .env.example .env
# Edit .env — at minimum set ANTHROPIC_ANALYTICS_KEY

# Run locally (Vite on 5173 + Express on 5174, concurrent)
npm run dev
```

## Usage

```bash
# Build the SPA + start the Express API in production mode
npm run build
npm run server
# → http://localhost:5174

# Update the configured AWS deployment (requires its existing secrets)
npm run build:edge
(cd infra && npx cdk synth ccd-compute --context existingVpcId=vpc-0dfa5610180dfa628)
(cd infra && npx cdk diff ccd-compute --context existingVpcId=vpc-0dfa5610180dfa628)
(cd infra && npx cdk deploy ccd-compute --context existingVpcId=vpc-0dfa5610180dfa628)
```

## Configuration

The deployment commands above update the existing configured account. For another account, provision the Cognito/API secrets and update imported resource IDs first; see [onboarding](docs/onboarding.md) and [the infrastructure guide](infra/CLAUDE.md).

| Variable | Description | Default |
|----------|-------------|---------|
| `ANTHROPIC_ANALYTICS_KEY` | Enterprise Analytics API key (sk-ant-api01-… with Analytics scope) | (required for live mode) |
| `ANTHROPIC_ADMIN_KEY_ADMIN` | Optional Admin API key for `/api/admin/*`; live Cost uses the Analytics key | (optional) |
| `ANTHROPIC_COMPLIANCE_KEY` | Dedicated Compliance key; falls back to the Analytics key | (optional) |
| `ANTHROPIC_ANALYTICS_KEY_2` | Analytics key for the second organization (`org2`) | (optional locally; enabled in committed CDK context) |
| `CCD_COST_API` | `legacy` pins cost reads to the legacy report endpoints instead of the Usage and Cost Analytics API | (unset: new API with per-call fallback) |
| `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID` | Public identifiers used to verify the caller's masking policy | (injected from Cognito config in ECS; masked default if absent) |
| `AWS_REGION` | AWS region for Bedrock / Athena / S3 | `ap-northeast-2` |
| `BEDROCK_MODEL_ID` | Bedrock foundation model or inference profile | `global.anthropic.claude-sonnet-5-5` |
| `ARCHIVE_S3_BUCKET` | S3 bucket for NDJSON archive + spend reports | (set by CDK) |
| `ATHENA_WORKGROUP` | Athena workgroup name | `claude-code-dashboard` |
| `ATHENA_DATABASE` | Glue database name | `claude_code_analytics` |
| `ATHENA_OUTPUT_LOCATION` | S3 URI for Athena query results | (set by CDK) |
| `PORT` | Express listen port | `5174` (dev) / `8080` (container) |

## Project Structure

```
claude-code-dashboard/
├── src/                    # React SPA (Vite)
│   ├── components/         # Shared UI, date picker, dialogs, page recovery
│   ├── pages/              # 20 lazy routes (including Cost Live and Changelog)
│   ├── lib/                # i18n, scoped requests, dates, CSV, preferences
│   └── types.ts            # API schema types
├── server/                 # Express proxy + AWS integrations
│   ├── index.js            # /api/analytics/*, /api/admin/*, /api/compliance/*
│   ├── aws.js              # /api/cost/{live,users,user-tokens,groups,spend-limits,csv,upload,uploads,efficiency}, /api/groups, /api/chat/stream (Bedrock SSE chatbot), Athena, analytics→CsvResp reshape
│   └── mock.js             # Deterministic mocks for local dev
├── collector/              # Daily Lambda — Analytics API → S3 NDJSON
├── infra/                  # AWS CDK (TypeScript) — 4 stacks
├── docs/                   # Architecture, ADRs, runbooks
├── tests/                  # Server/structure harness + frontend + browser tests
└── scripts/                # setup.sh, install-hooks.sh
```

## Cost Estimate (ap-northeast-2)

Monthly AWS charges for a single production deployment. Numbers assume the **default 2-task ECS service**, the **existing VPC reuse** pattern (no new NAT Gateway), and light-to-moderate dashboard traffic.

This is the repository's historical planning example, not a refreshed price quotation. Current configured resources, including org2 and its tables, are described in [architecture](docs/architecture.md).

| Resource | Spec | Monthly |
|----------|------|---------|
| Application Load Balancer | 1 ALB + light LCU | ~$22 |
| AWS WAF (regional) | 1 Web ACL + 2 managed rule groups + rate rule | ~$9 |
| ECS Fargate | 2 ARM64 tasks · 0.5 vCPU · 1 GB · 24/7 | ~$30 |
| Secrets Manager | 3 secrets (Analytics / Admin / Compliance) | ~$1.20 |
| S3 archive | <1 GB NDJSON + versioning | ~$0.05 |
| CloudWatch Logs | 30-day retention, ~1 GB/month | ~$1 |
| Glue Data Catalog | 6 tables + partition projections | ~$1 |
| Athena | Ad-hoc queries, ~10 GB scanned/month | ~$1 |
| CloudFront | 50 GB free tier covers most small deployments | ~$1-3 |
| Lambda collector + EventBridge | 30 invocations/month · 512 MB · 30s avg | ~$0 (free tier) |
| **Fixed subtotal** | | **~$66 – 70** |
| Bedrock (Claude Sonnet 5.5) | 50 analyze requests/month (~$0.20 each) | ~$10 |
| Bedrock (heavy) | 500 analyze requests/month | ~$100 |
| Fargate auto-scale peaks | Up to 6 tasks during spikes | +$10 – 40 |
| Data transfer (CloudFront out) | ~10 GB/month | ~$1 |
| **Total (light)** | Fewer than 100 analyze queries, steady 2 tasks | **~$80 / month** |
| **Total (moderate)** | 200–500 analyze queries, occasional peaks | **~$130 / month** |
| **Total (heavy)** | 1,000+ analyze queries, frequent scale-ups | **~$250 / month** |

If you let CDK create a brand-new VPC (no `existingVpcId` context), add **~$43 / month** for a NAT Gateway.

Free-tier eligible accounts in their first 12 months should pay noticeably less (50 GB CloudFront, 750 h t2/t3 EC2 credits are not used here, but Fargate has no free tier). The cheapest way to lower the baseline is to shrink the ECS service to 1 task (drops ~$15) at the cost of no rolling-deploy headroom.

## Testing

```bash
# Type check
npm run typecheck

# Production build
npm run build

# Server/structure checks + frontend regression tests
npm test

# Desktop and mobile browser tests (synthetic APIs; no AWS or API keys)
npx playwright install chromium
npm run test:e2e

# Server syntax
for file in server/*.js collector/*.js; do node --check "$file" || exit 1; done

# CDK synth
(cd infra && npx cdk synth --context existingVpcId=vpc-xxxxxxxxxxxxxxxxx)

# Run a single layer while developing
npm run test:server
npm run test:ui
```

## Dashboard shortcuts and exports

- Press **Ctrl+K / ⌘K** to find a page, then **Enter** to open the first result. Organization and group selections carry over; each page retains its own date preset policy.
- On **Users** and **Cost Live**, search and sort the table, then choose **Download CSV**. The export follows the displayed rows and email visibility policy, preserves numeric precision, and includes UTF-8 support for Korean spreadsheet labels.
- Custom dates are validated before applying. Escape or Cancel closes the picker and restores focus.
- Failed data requests offer **Try again**. Page loading failures leave navigation available and offer a reload. Tables and mobile navigation support keyboard use.

Documentation starts at [docs/README.md](docs/README.md). Implementation findings and verification scope: [project review](docs/project-review-2026-09-21.md).

## API Documentation

See [docs/api-reference.md](./docs/api-reference.md) for every route exposed by the Express proxy.

## Contributing

1. Fork the repository.
2. Create a feature branch: `git checkout -b feat/short-description`.
3. Commit with [Conventional Commits](https://www.conventionalcommits.org/) format — e.g. `feat: add per-user token heatmap` or `fix: mask email in Adoption page`.
4. Push and open a PR against `main`.
5. Run `npm test` and `npm run build`; include `npm run test:e2e` for UI changes, then fill in the PR checklist.

## License

License reference: [MIT](https://opensource.org/license/mit/). A standalone `LICENSE` file is not present in this repository.

## Contact

- Maintainer: [@whchoi98](https://github.com/whchoi98)
- Issues: [github.com/whchoi98/claude-code-dashboard/issues](https://github.com/whchoi98/claude-code-dashboard/issues)

<!-- harness-eval-badge:start -->
![Harness Score](https://img.shields.io/badge/harness-7.0%2F10-yellow)
![Harness Grade](https://img.shields.io/badge/grade-B-yellow)
![Last Eval](https://img.shields.io/badge/eval-2026--05--09-blue)
<!-- harness-eval-badge:end -->
