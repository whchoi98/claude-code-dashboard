import express from 'express'
import compression from 'compression'
import dotenv from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3'
import { generateMock } from './mock.js'
import { registerAwsRoutes, makeTtlCache, utcNextDay } from './aws.js'
import { summarizeOrgDirectory, toPluginCatalog, toConnectorCatalog } from './directory.js'
import { summarizePosture } from './posture.js'
import { isIpAllowlistBlock, makeIpBlockTracker } from './ip-allowlist.js'
import { maskEmailsDeep } from './chat-tools.js'
import { inflateUser, withUserShape } from './inflate.js'
import { hasOrg2, orgFromReq, analyticsKeyFor, complianceKeyFor, adminKeyFor, s3PrefixFor, orgList } from './orgs.js'
import { makeIdentityResolver } from './identity.js'
import { parseLatestAvailable, recordEngagementLatest, engagementMaxDay, engagementBufferDays, summariesUpstreamParams, summariesRetryParams, summariesShortfallParams } from './freshness.js'
import { AUDIT_UPSTREAM_PAGE, activitiesWindowParams, nextActivitiesCursor, emptyPageCursor, walkOutOfBudget } from './compliance.js'

dotenv.config()

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = express()
const PORT = Number(process.env.PORT) || 5174
const PROD = process.env.NODE_ENV === 'production'

// API keys are resolved PER REQUEST via server/orgs.js (orgFromReq +
// analyticsKeyFor/complianceKeyFor/adminKeyFor) so a second org can ride the
// same routes through ?org=org2. The old module constants ANALYTICS_KEY /
// ADMIN_KEY / COMPLIANCE_KEY (and the compliance→analytics scope-fallback
// chain) live there now. Admin routes stay primary-only by contract.
const API_URL = process.env.ANTHROPIC_API_URL || 'https://api.anthropic.com'
const API_VERSION = process.env.ANTHROPIC_VERSION || '2023-06-01'
const UA = 'ClaudeCodeDashboard/0.1.0 (+https://github.com/whchoi98/claude-code-dashboard)'

const ARCHIVE_BUCKET = process.env.ARCHIVE_S3_BUCKET
const s3Client = new S3Client({ region: process.env.AWS_REGION || 'ap-northeast-2' })

// Try to read one day of user data from S3. Returns null if the partition
// is missing (caller should fall back to Analytics API). org2 partitions
// live under the org2/ prefix; primary keeps the legacy layout exactly.
async function readUsersFromS3(date, org = 'primary') {
  if (!ARCHIVE_BUCKET) return null
  // Prefer the RAW sidecar (exact live-API records, collector writeRaw): the
  // columnar partition drops fields inflateUser can only zero-fill — chat
  // distinct_projects_used/created, shared-content views, cowork connectors,
  // science_metrics — so archive-served days under-counted Claude Chat's
  // project KPIs. Days archived before the sidecar existed fall back to the
  // columnar partition + inflate below.
  // withUserShape guarantees the nested objects pages read unguarded. A
  // failed raw read (corrupt object, transient S3 error) falls back to the
  // columnar partition instead of failing the day.
  try {
    const raw = await readRawFromS3('users', date, org)
    if (raw) return raw.map(withUserShape)
  } catch (err) {
    console.warn(`[s3] raw users ${org} ${date} unreadable, using columnar:`, err?.message || err)
  }
  const Key = `${s3PrefixFor(org)}users/date=${date}/users-${date}.json`
  try {
    const resp = await s3Client.send(new GetObjectCommand({ Bucket: ARCHIVE_BUCKET, Key }))
    const body = await resp.Body.transformToString()
    const rows = body.split('\n').filter(Boolean).map((l) => JSON.parse(l))
    return rows.map(inflateUser)
  } catch (err) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null
    throw err
  }
}

// Read one day of a table's RAW sidecar (unflattened live-API-shape records —
// collector/handler.js writeRaw). Used by the skills/connectors/projects range
// routes: the columnar partitions drop fields those consumers need
// (invocation_count, nested *_metrics, created_by …), while raw/ rows are the
// exact upstream records, so no inflate step is required. Returns null when
// the partition is missing (caller falls back to the live API); a present but
// EMPTY object is a valid zero-row day, NOT a miss.
async function readRawFromS3(table, date, org = 'primary') {
  if (!ARCHIVE_BUCKET) return null
  const Key = `${s3PrefixFor(org)}raw/${table}/date=${date}/${table}-${date}.json`
  try {
    const resp = await s3Client.send(new GetObjectCommand({ Bucket: ARCHIVE_BUCKET, Key }))
    const body = await resp.Body.transformToString()
    return body.split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch (err) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null
    throw err
  }
}

const keyClass = (key) =>
  !key ? 'none' : key.startsWith('sk-ant-admin') ? 'admin' : key.startsWith('sk-ant-api') ? 'analytics' : 'unknown'

// Compress everything compressible (API JSON + the ~1.1 MB SPA bundle →
// ~324 KB): CloudFront can't do it for us — its compression rides the cache
// policy, and every dynamic behavior here runs CACHING_DISABLED. The SSE
// chat stream is safe: it sets Cache-Control no-transform, which this
// middleware honors (no buffering of the event stream).
app.use(compression())
app.use(express.json())

// ── Identity (ADR-0020): who is logged in, may they see unmasked emails? ──
// The Lambda@Edge auth gate stores the Cognito ID token in the ccd_id
// HttpOnly cookie and CloudFront's ALL_VIEWER origin-request policy forwards
// it here. verifyJwt-equivalent checks live in server/identity.js
// (unit-tested); every failure fails CLOSED to { unmask: false } — local dev
// (no COGNITO_* env) and direct-ALB probes therefore always see masked data.
// Registered before every /api route so req.identity is uniformly available
// (chat + archive read it; RSA verify is sub-ms, JWKS cached 1h).
const resolveIdentity = makeIdentityResolver({
  userPoolId: process.env.COGNITO_USER_POOL_ID,
  clientId: process.env.COGNITO_CLIENT_ID,
  region: process.env.COGNITO_REGION || process.env.AWS_REGION || 'ap-northeast-2',
})
app.use('/api', async (req, _res, next) => {
  req.identity = await resolveIdentity(req.headers.cookie)
  next()
})
// The caller's own identity — consumed once by the frontend BEFORE React
// mounts (src/main.tsx) to flip maskEmail() into passthrough for the
// 'unmasked' Cognito group. email here is the caller's own address, not
// another user's PII.
app.get('/api/me', (req, res) => {
  const { email, unmask } = req.identity || { email: null, unmask: false }
  // no-store: this body varies by the ccd_id cookie. CloudFront's dynamic
  // behaviors are CACHING_DISABLED today, but a per-user payload must never
  // be one cache-policy edit away from cross-user contamination.
  res.set('Cache-Control', 'no-store')
  res.json({ email, unmask })
})

// Simple in-memory cache: key → { t, data }.
// 5-minute TTL fits the Analytics API's 3-day buffer comfortably — the data
// barely changes on the day it's being pulled, so a longer cache buys repeat
// page loads at ~0ms while only costing a few minutes of freshness.
const cache = new Map()
const TTL_MS = 600_000  // 10 min — paired with the 5-min compliance prewarm interval below
// Expired entries are never served (fetchJson re-fetches past TTL_MS) but
// were never removed either: every audit refresh mints new page-2+ cursor
// URLs, so the Map grew until the task restarted. Sweep on the TTL cadence.
setInterval(() => {
  const now = Date.now()
  for (const [k, v] of cache) if (now - v.t >= TTL_MS) cache.delete(k)
}, TTL_MS).unref?.()

// NEVER rejects. Network-level failures (DNS, TCP reset, TLS, mid-body cut,
// abort) return { ok:false, status:0 } like any upstream error — every call
// site already handles !ok, whereas a rejection out of a bare async Express
// handler is an unhandledRejection that EXITS the Node 20 process (observed:
// one dead upstream socket killed the whole task). A default 30s timeout
// bounds hung sockets when the caller doesn't pass its own signal.
// When Anthropic refuses this server's address under the organization's IP
// allowlist (403 permission_error — docs/runbooks/ip-allowlist.md), remember
// it per key so /api/health can say so. The allowlist covers the Compliance
// and Admin APIs; a later Compliance success clears the mark.
const ipBlocks = makeIpBlockTracker()

async function fetchJson(path, params, key, { signal, learnFreshness = true, headers: extraHeaders } = {}) {
  const url = new URL(path, API_URL)
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach((vv) => url.searchParams.append(k, String(vv)))
    else if (v !== undefined && v !== null) url.searchParams.set(k, String(v))
  }
  // Extra headers (e.g. an anthropic-beta opt-in) change the response, so
  // they are part of the cache identity.
  const cacheKey = `${key?.slice(-8)}:${extraHeaders ? `${JSON.stringify(extraHeaders)}:` : ''}${url.toString()}`
  const hit = cache.get(cacheKey)
  if (hit && Date.now() - hit.t < TTL_MS) return { ...hit.data, _cached: true }

  try {
    const res = await fetch(url, {
      signal: signal ?? AbortSignal.timeout(30_000),
      headers: {
        'x-api-key': key,
        'anthropic-version': API_VERSION,
        'User-Agent': UA,
        ...extraHeaders,
      },
    })
    const text = await res.text()
    let json
    try { json = JSON.parse(text) } catch { json = { raw: text } }
    const result = { ok: res.ok, status: res.status, body: json }
    if (res.ok) cache.set(cacheKey, { t: Date.now(), data: result })
    if (isIpAllowlistBlock(res.status, json)) ipBlocks.record(key)
    else if (res.ok && path.startsWith('/v1/compliance')) ipBlocks.clear(key)
    // Opportunistic freshness learning: an engagement 400 names the newest
    // served day — record it so clampAnalyticsEnd() tracks the real horizon
    // (the hourly probe in the listen callback is the primary source).
    if (!res.ok && res.status === 400 && learnFreshness) {
      const day = parseLatestAvailable(json?.error?.message)
      if (day) recordEngagementLatest(key, day, todayUtc(0))
    }
    return result
  } catch (err) {
    return { ok: false, status: 0, body: { error: { type: 'network_error', message: String(err?.message || err) } } }
  }
}

// Walk a `next_page`-cursor listing (the `page` query parameter) to the end
// or `maxPages`. Returns fetchJson's ok/status/body of the LAST page plus the
// merged `data`, and `truncated: true` when the page cap stopped the walk
// with a cursor still pending. The other query parameters stay fixed — these
// cursors are bound to the query that issued them. A failed page fails the
// whole walk.
async function fetchAllNextPage(path, params, key, opts = {}, maxPages = 10) {
  const data = []
  let page
  let last = { ok: false, status: 0, body: {} }
  for (let i = 0; i < maxPages; i++) {
    last = await fetchJson(path, { ...params, ...(page ? { page } : {}) }, key, { learnFreshness: false, ...opts })
    if (!last.ok) return { ...last, data: [] }
    if (Array.isArray(last.body?.data)) data.push(...last.body.data)
    page = last.body?.next_page
    if (!page) break
  }
  return { ...last, data, truncated: Boolean(page) }
}

function todayUtc(offsetDays = 0) {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + offsetDays)
  return d.toISOString().slice(0, 10)
}

// The Analytics engagement family rejects dates newer than its finalization
// horizon with HTTP 400 ("Latest available data for this query is …"). The
// DateRangeControl picker allows today as the end date by design (the
// footnote spells out the partial-count caveat), so the proxy clamps any
// incoming ending_date here. The horizon is DYNAMIC (server/freshness.js):
// typically today−2 since 2026-08, learned per key from the hourly probe
// below plus any 400 that names a day, falling back to the conservative
// today−3 until something is learned. Callers passing `undefined` get the
// horizon itself as the default (preserves prior behavior).
function clampAnalyticsEnd(raw, key) {
  const max = engagementMaxDay(key, todayUtc(0))
  if (!raw) return max
  return raw > max ? max : raw
}

function rangeDates(startingDate, endingDate) {
  const out = []
  const start = new Date(`${startingDate}T00:00:00Z`)
  const end = new Date(`${endingDate}T00:00:00Z`)
  for (let t = start.getTime(); t <= end.getTime(); t += 86400000) {
    out.push(new Date(t).toISOString().slice(0, 10))
  }
  return out
}

// Run fn over items with at most `limit` in flight. Order-preserving.
async function mapPool(items, limit, fn) {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }))
  return out
}

// ── Range fan-out policy ─────────────────────────────────────────────────────
// The engagement /range routes used to slice every request to its last 31
// days while echoing the full requested window — the ">30-day numbers are
// wrong" bug. They now serve the whole window S3-archive-first (S3 reads are
// effectively free: KB-scale objects, no rate limit), with the LIVE Analytics
// API only as a bounded fallback for days missing from the archive:
//  - live calls go to the NEWEST missing days (the archive lags ~3-4 days by
//    design, and recent gaps are the ones inside the API's 90-day lookback),
//  - at most LIVE_FALLBACK_MAX_DAYS live calls per request, pooled LIVE_POOL
//    wide — an unbounded 90-day Promise.all burst was measured to blow the
//    shared 60 rpm org budget and 429 the requests that followed it,
//  - older missing days come back as source:'unarchived' with empty data.
// Every response carries a `coverage` block so pages can tell served days
// from silence instead of trusting the requested-window echo.
const MAX_RANGE_DAYS = 366
const LIVE_FALLBACK_MAX_DAYS = 31
const S3_POOL = 24
const LIVE_POOL = 5
// The engagement API rejects dates beyond its ~90-day lookback — live
// fallback must not burn its per-request budget on days that can NEVER
// return data (e.g. UserSearch's fixed 2026-01-01 window start).
const LIVE_LOOKBACK_DAYS = 90

// Serve one date-range fan-out. readS3(date) → rows|null; fetchLive(date) →
// { source, data, error } day object. Returns { days, coverage }.
async function serveArchiveRange(dates, { readS3, fetchLive, liveMaxDays = LIVE_FALLBACK_MAX_DAYS }) {
  // Phase 1: the whole window from the archive. Only a missing partition
  // (readS3 → null) is a miss; a REAL S3 failure (AccessDenied, throttle,
  // truncated body) must not masquerade as "before the archive began" —
  // record it so unrescued days surface as error_days, not unarchived.
  const s3Errors = new Map()
  const s3Days = await mapPool(dates, S3_POOL, async (date) => {
    try {
      const rows = await readS3(date)
      if (rows) return { date, source: 's3', data: rows, error: null }
    } catch (err) {
      s3Errors.set(date, err)
    }
    return null
  })
  if (s3Errors.size > 0) {
    const sample = s3Errors.values().next().value
    console.warn(`[range] ${s3Errors.size} archive read(s) failed (${sample?.name || 'error'}: ${String(sample?.message || sample).slice(0, 120)})`)
  }

  // Phase 2: live fallback for the newest missing days INSIDE the API
  // lookback, within budget. Both fetchLive and a 429-flagged result get one
  // retry; any thrown error degrades to an upstream_error day — a rejected
  // fetch here must never escape (an unhandled rejection exits the process).
  const liveFloor = todayUtc(-LIVE_LOOKBACK_DAYS)
  const missing = dates.filter((_, i) => !s3Days[i])
  const liveDates = new Set(missing.filter((d) => d >= liveFloor).slice(-liveMaxDays))
  const liveResults = new Map()
  await mapPool([...liveDates], LIVE_POOL, async (date) => {
    const attempt = async () => {
      try { return await fetchLive(date) }
      catch (err) {
        return { date, source: 'upstream_error', data: [], error: { message: String(err?.message || err) } }
      }
    }
    let day = await attempt()
    if (day.source === 'upstream_error' && JSON.stringify(day.error ?? '').includes('rate_limit')) {
      await new Promise((r) => setTimeout(r, 2000 + Math.random() * 1000))
      day = await attempt()
    }
    liveResults.set(date, day)
  })

  const days = dates.map((date, i) =>
    s3Days[i]
    ?? liveResults.get(date)
    ?? (s3Errors.has(date)
      ? { date, source: 'upstream_error', data: [], error: { type: 'archive_error', message: String(s3Errors.get(date)?.message || s3Errors.get(date)) } }
      : { date, source: 'unarchived', data: [], error: null }))

  const count = (src) => days.filter((d) => d.source === src).length
  return {
    days,
    coverage: {
      requested_days: dates.length,
      s3_days: count('s3'),
      live_days: count('live') + count('mock'),
      unarchived_days: count('unarchived'),
      error_days: count('upstream_error'),
    },
  }
}

app.get('/api/health', (req, res) => {
  // Key badges reflect the REQUESTED org (?org=) — under org2 the sidebar
  // must not claim the primary org's Admin key exists.
  const org = orgFromReq(req)
  const dedicatedCompliance = org === 'org2'
    ? process.env.ANTHROPIC_COMPLIANCE_KEY_2
    : process.env.ANTHROPIC_COMPLIANCE_KEY
  res.json({
    ok: true,
    org,
    analyticsKey: keyClass(analyticsKeyFor(org)),
    adminKey: keyClass(adminKeyFor(org)),
    // 'compliance' = dedicated key · 'analytics-fallback' = riding the
    // Analytics key's read:compliance_activities scope · 'none' = audit off.
    complianceKey: dedicatedCompliance
      ? 'compliance'
      : complianceKeyFor(org) ? 'analytics-fallback' : 'none',
    orgs: orgList(),
    // ISO time of the latest refusal under the org's IP allowlist, or null.
    // The UI turns it into a banner (docs/runbooks/ip-allowlist.md).
    ipAllowlistBlockedAt: ipBlocks.blockedAt(complianceKeyFor(org)) || ipBlocks.blockedAt(analyticsKeyFor(org)),
    apiUrl: API_URL,
    apiVersion: API_VERSION,
    dataConstraints: {
      firstAvailableDate: '2026-01-01',
      // Live engagement horizon, not a constant: learned from the hourly
      // upstream probe (falls back to 3 until something is learned). The
      // frontend uses it to window-align cost joins with what the
      // engagement routes actually serve (Users.tsx tokens column).
      bufferDays: engagementBufferDays(analyticsKeyFor(org), todayUtc(0)),
      maxLookbackDays: 90,
      summariesMaxRangeDays: 366,
      rateLimitPerMinute: 60,
    },
  })
})

// Org switcher discovery: which orgs exist (id/label/capabilities). The
// frontend renders a switcher only when more than one org is listed.
app.get('/api/orgs', (_req, res) => {
  res.json({ orgs: orgList(), default: 'primary' })
})

// ─── Analytics API ──────────────────────────────────────────────────────────

// Summaries fetch shared by the route and the chat snapshot: inclusive→
// exclusive translation (summariesUpstreamParams), ONE retry when the
// horizon form still gets a 400 naming the latest available day, and a trim
// to the requested inclusive days. Returns fetchJson's result plus `rows`.
// Explicit shortfall re-requests that failed recently (key-tag|params →
// ms). 400s aren't cached by fetchJson, so without this a persistent
// summaries lag would re-send the failing request on every page load and
// prewarm tick against the shared 60 rpm budget.
const summariesExplicitFailedAt = new Map()

// API version 2026-10-21 drops the deprecated `summaries` response key; `data`
// already carries the same rows on 2023-06-01, so read it first.
const summaryRowsOf = (body) => body?.data ?? body?.summaries ?? []

async function fetchSummaries(analyticsKey, rawStart, rawEnd) {
  const { params, firstDay, lastDay, endInclusive } = summariesUpstreamParams(
    rawStart, rawEnd, engagementMaxDay(analyticsKey, todayUtc(0)),
  )
  // learnFreshness:false — a summaries 400 names summaries' own latest day,
  // which must not drag the shared users/skills horizon (the hourly users
  // probe owns it).
  const get = (p) => fetchJson('/v1/organizations/analytics/summaries', p, analyticsKey, { learnFreshness: false })
  let upstream = await get(params)
  if (!upstream.ok && upstream.status === 400) {
    const retry = summariesRetryParams(params, parseLatestAvailable(upstream.body?.error?.message))
    // A retry that has to pull the start back returns only days the trim
    // below would discard — skip the extra request.
    if (retry && retry.starting_date === params.starting_date) upstream = await get(retry)
  } else if (upstream.ok) {
    // Horizon form came back 2+ days short of the requested end: the
    // upstream default did not behave as documented — ask explicitly once,
    // keeping the first answer if that fails.
    const explicit = summariesShortfallParams(params, summaryRowsOf(upstream.body), endInclusive)
    const failKey = explicit && `${analyticsKey?.slice(-8)}|${explicit.starting_date}|${explicit.ending_date}`
    if (explicit && Date.now() - (summariesExplicitFailedAt.get(failKey) || 0) >= TTL_MS) {
      const again = await get(explicit)
      if (again.ok) upstream = again
      else {
        summariesExplicitFailedAt.set(failKey, Date.now())
        if (summariesExplicitFailedAt.size > 64) summariesExplicitFailedAt.delete(summariesExplicitFailedAt.keys().next().value)
      }
    }
  }
  const rows = (upstream.ok ? summaryRowsOf(upstream.body) : []).filter((r) => {
    const day = String(r?.starting_at || '').slice(0, 10)
    return day >= firstDay && (!lastDay || day <= lastDay)
  })
  return { ...upstream, rows, firstDay, endInclusive }
}

app.get('/api/analytics/summaries', async (req, res) => {
  // Async Express 4 handlers don't forward rejections — anything thrown here
  // would be an unhandledRejection that exits the process.
  try {
    const analyticsKey = analyticsKeyFor(orgFromReq(req))
    const rawStart = req.query.starting_date || todayUtc(-33)
    if (!analyticsKey) {
      const { firstDay, endInclusive } = summariesUpstreamParams(rawStart, req.query.ending_date, engagementMaxDay(analyticsKey, todayUtc(0)))
      return res.json({ source: 'mock', ...generateMock.summaries(firstDay, endInclusive) })
    }
    // ending_date is EXCLUSIVE upstream — passing the inclusive horizon day
    // dropped the newest served day from every window and turned the '1d'
    // preset (start = end) into a zero-width request.
    const upstream = await fetchSummaries(analyticsKey, rawStart, req.query.ending_date)
    if (!upstream.ok) {
      // Mock is for KEYLESS dev only. A keyed deployment must never substitute
      // fake rows for a transient upstream failure (a 429 here was observed
      // rendering deterministic mock numbers on Executive as if they were real).
      return res.json({
        source: 'upstream_error',
        reason: `upstream ${upstream.status}: ${JSON.stringify(upstream.body).slice(0, 240)}`,
        data: [],
      })
    }
    // Upstream rows arrive as `data` (deprecated duplicate: `summaries`); fetchSummaries normalizes both.
    res.json({ source: 'live', data: upstream.rows })
  } catch (err) {
    console.error('[summaries] unexpected failure:', err?.message || err)
    res.status(500).json({ source: 'upstream_error', reason: 'internal_error', data: [] })
  }
})

app.get('/api/analytics/users', async (req, res) => {
  const analyticsKey = analyticsKeyFor(orgFromReq(req))
  const date = clampAnalyticsEnd(req.query.date, analyticsKey)
  const limit = Number(req.query.limit || 1000)

  if (!analyticsKey) {
    return res.json({ source: 'mock', date, ...generateMock.users(date) })
  }

  // Paginate through all pages to get full org snapshot
  const aggregated = []
  let page
  for (let i = 0; i < 20; i++) {
    const upstream = await fetchJson(
      '/v1/organizations/analytics/users',
      { date, limit, ...(page ? { page } : {}) },
      analyticsKey,
    )
    if (!upstream.ok) {
      // Keyed deployments degrade to honest empty data — never mock rows.
      return res.json({
        source: 'upstream_error',
        date,
        reason: `upstream ${upstream.status}: ${JSON.stringify(upstream.body).slice(0, 240)}`,
        data: [],
      })
    }
    if (Array.isArray(upstream.body?.data)) aggregated.push(...upstream.body.data)
    // Engagement envelopes document `next_page` only (no has_more) — a
    // missing has_more must not end the walk after page 1. Same rule as the
    // collector's fetchAllPages.
    if (!(upstream.body?.has_more ?? true) || !upstream.body?.next_page) break
    page = upstream.body.next_page
  }
  res.json({ source: 'live', date, data: aggregated })
})

app.get('/api/analytics/skills', async (req, res) => {
  const analyticsKey = analyticsKeyFor(orgFromReq(req))
  const date = clampAnalyticsEnd(req.query.date, analyticsKey)
  if (!analyticsKey) {
    return res.json({ source: 'mock', date, ...generateMock.skills(date) })
  }
  const upstream = await fetchJson(
    '/v1/organizations/analytics/skills',
    { date, limit: 500 },
    analyticsKey,
  )
  if (!upstream.ok) {
    return res.json({ source: 'upstream_error', date, reason: `upstream ${upstream.status}`, data: [] })
  }
  res.json({ source: 'live', date, data: upstream.body?.data || [] })
})

app.get('/api/analytics/connectors', async (req, res) => {
  const analyticsKey = analyticsKeyFor(orgFromReq(req))
  const date = clampAnalyticsEnd(req.query.date, analyticsKey)
  if (!analyticsKey) {
    return res.json({ source: 'mock', date, ...generateMock.connectors(date) })
  }
  const upstream = await fetchJson(
    '/v1/organizations/analytics/connectors',
    { date, limit: 500 },
    analyticsKey,
  )
  if (!upstream.ok) {
    return res.json({ source: 'upstream_error', date, reason: `upstream ${upstream.status}`, data: [] })
  }
  res.json({ source: 'live', date, data: upstream.body?.data || [] })
})

app.get('/api/analytics/projects', async (req, res) => {
  const analyticsKey = analyticsKeyFor(orgFromReq(req))
  const date = clampAnalyticsEnd(req.query.date, analyticsKey)
  if (!analyticsKey) {
    return res.json({ source: 'mock', date, ...generateMock.projects(date) })
  }
  const upstream = await fetchJson(
    '/v1/organizations/analytics/apps/chat/projects',
    { date, limit: 500 },
    analyticsKey,
  )
  if (!upstream.ok) {
    return res.json({ source: 'upstream_error', date, reason: `upstream ${upstream.status}`, data: [] })
  }
  res.json({ source: 'live', date, data: upstream.body?.data || [] })
})

// Users across a date range — S3-first archive over the WHOLE window,
// bounded Analytics API fallback for days missing from the archive (see the
// Range fan-out policy above). Fully-archived windows return in <500ms total.
app.get('/api/analytics/users/range', async (req, res) => {
  const org = orgFromReq(req)
  const analyticsKey = analyticsKeyFor(org)
  const endingDate = clampAnalyticsEnd(req.query.ending_date, analyticsKey)
  const startingDate = clampAnalyticsEnd(req.query.starting_date || todayUtc(-16), analyticsKey)
  const dates = rangeDates(startingDate, endingDate).slice(-MAX_RANGE_DAYS)

  const { days, coverage } = await serveArchiveRange(dates, {
    readS3: (date) => readUsersFromS3(date, org),
    // Mock only when no key is configured. With a real key, missing days
    // return empty data rather than mock placeholders — @acme.com mock emails
    // must not pollute aggregations on days inside the 3-day API buffer.
    fetchLive: async (date) => {
      if (!analyticsKey) {
        return { date, source: 'mock', data: generateMock.users(date).data, error: null }
      }
      // Per-call timeout: one hung socket must not pin the whole range
      // request past the CloudFront 60s origin timeout.
      const upstream = await fetchJson(
        '/v1/organizations/analytics/users',
        { date, limit: 1000 },
        analyticsKey,
        { signal: AbortSignal.timeout(20_000) },
      )
      return {
        date,
        source: upstream.ok ? 'live' : 'upstream_error',
        data: upstream.ok ? (upstream.body?.data || []) : [],
        error: upstream.ok ? null : upstream.body,
      }
    },
  })

  res.json({
    range: { starting_date: dates[0], ending_date: endingDate },
    coverage,
    // legacy field kept for existing consumers of cache stats
    cache: { s3_hits: coverage.s3_days, live_calls: dates.length - coverage.s3_days },
    days,
  })
})

// Daily-snapshot range fan-out for skills / connectors / projects.
// Anthropic's Analytics API only returns daily aggregates for these endpoints,
// so "show 14 days" means fetching 14 separate days and aggregating. We fan
// out here so the SPA only makes one round trip per page; client handles the
// aggregation since semantics differ per page (SUM for usage counts vs MAX
// for distinct_user_count which can't be deduped across days without IDs).
// Archived days are served from the RAW sidecar (raw/<table>/ — exact
// unflattened upstream records, so no field loss; the columnar partitions
// drop invocation_count / nested *_metrics these consumers need), with the
// live API as the bounded fallback per the Range fan-out policy above.
// options.params: extra upstream query params; options.liveMaxDays: a tighter
// live-fallback budget for a table whose archive is still young.
function makeDailyRangeRoute(upstreamPath, mockKey, rawTable, { params: extraParams = {}, liveMaxDays } = {}) {
  return async (req, res) => {
    const org = orgFromReq(req)
    const analyticsKey = analyticsKeyFor(org)
    const endingDate = clampAnalyticsEnd(req.query.ending_date, analyticsKey)
    const startingDate = clampAnalyticsEnd(req.query.starting_date || todayUtc(-16), analyticsKey)
    const dates = rangeDates(startingDate, endingDate).slice(-MAX_RANGE_DAYS)

    const { days, coverage } = await serveArchiveRange(dates, {
      liveMaxDays,
      readS3: (date) => readRawFromS3(rawTable, date, org),
      fetchLive: async (date) => {
        if (!analyticsKey) {
          return { date, source: 'mock', data: generateMock[mockKey](date).data, error: null }
        }
        // extraParams must match what the collector archives for rawTable,
        // or live-served days and archived days would differ in shape.
        const upstream = await fetchJson(upstreamPath, { date, limit: 500, ...extraParams }, analyticsKey, { signal: AbortSignal.timeout(20_000) })
        return {
          date,
          source: upstream.ok ? 'live' : 'upstream_error',
          data: upstream.ok ? (upstream.body?.data || []) : [],
          error: upstream.ok ? null : upstream.body,
        }
      },
    })

    res.json({
      range: { starting_date: dates[0], ending_date: endingDate },
      coverage,
      days,
    })
  }
}

app.get('/api/analytics/skills/range',     makeDailyRangeRoute('/v1/organizations/analytics/skills',             'skills',     'skills'))
app.get('/api/analytics/connectors/range', makeDailyRangeRoute('/v1/organizations/analytics/connectors',         'connectors', 'connectors'))
app.get('/api/analytics/projects/range',   makeDailyRangeRoute('/v1/organizations/analytics/apps/chat/projects', 'projects',   'projects'))
// v2.2: plugin install/invocation usage. Raw sidecar starts at the first
// collector run after this ships — earlier days serve via the bounded live
// fallback, older ones as 'unarchived' (RangeCoverageNote explains them).
app.get('/api/analytics/plugins/range',    makeDailyRangeRoute('/v1/organizations/analytics/plugins',            'plugins',    'plugins'))
// Artifact creation (2026-10): rows per product × MIME type × is_shared. The
// endpoint takes a single `date` only (no range rollup), so it rides the same
// daily fan-out; grouped by product exactly like the collector archives it.
// The archive starts at this route's deploy, so a 30-day window would spend
// up to 30 live calls of the org's shared 60 rpm budget per task — cap the
// live fallback at the newest 7 days; older days report as unarchived.
app.get('/api/analytics/artifacts/range',  makeDailyRangeRoute('/v1/organizations/analytics/artifacts',          'artifacts',  'artifacts', { params: { 'group_by[]': ['product'] }, liveMaxDays: 7 }))

// Per-RBAC-group activity rollup: the users endpoint in date-range rollup
// mode with group_by[]=rbac_group_id — one row per group, metric objects
// summed over the window. Attribution is any-membership (a multi-group user
// counts fully in each group, so rows can sum above the org) and
// distinct_user_count is an HLL estimate (~2%). ending_date is EXCLUSIVE
// upstream and both bounds follow the engagement horizon clamp. Raw grouped
// rows pass through; the page aggregates them (lib/unified.ts).
app.get('/api/analytics/users/groups', async (req, res) => {
  try {
    const org = orgFromReq(req)
    const analyticsKey = analyticsKeyFor(org)
    const endingDate = clampAnalyticsEnd(req.query.ending_date, analyticsKey)
    const requestedStart = clampAnalyticsEnd(req.query.starting_date || todayUtc(-16), analyticsKey)
    const startingDate = rangeDates(requestedStart <= endingDate ? requestedStart : endingDate, endingDate).slice(-MAX_RANGE_DAYS)[0] ?? endingDate
    const range = { starting_date: startingDate, ending_date: endingDate }
    if (!analyticsKey) return res.json({ source: 'mock', range, data: generateMock.userGroups(startingDate, endingDate).data })
    const upstream = await fetchAllNextPage('/v1/organizations/analytics/users', {
      starting_date: startingDate,
      ending_date: utcNextDay(endingDate),
      'group_by[]': ['rbac_group_id'],
      limit: 1000,
    }, analyticsKey, { signal: AbortSignal.timeout(30_000) }, 5)
    if (!upstream.ok) {
      return res.json({
        source: 'upstream_error', range,
        reason: `upstream ${upstream.status}: ${JSON.stringify(upstream.body).slice(0, 240)}`,
        data: [],
      })
    }
    res.json({ source: 'live', range, data: upstream.data })
  } catch (err) {
    console.error('[users/groups] unexpected failure:', err?.message || err)
    res.status(500).json({ source: 'upstream_error', reason: 'internal_error', data: [] })
  }
})

// Projects in the NEW projects experience (beta, 2026-11-30):
// GET /v1/organizations/analytics/projects. A project there is one ongoing
// conversation in which Claude starts a thread per task; its ids start with
// `chan_`. The classic endpoint (/apps/chat/projects, the /projects/range
// route above) reports classic projects only and no id appears on both, so
// covering all project usage takes both calls — and classic figures fall as
// people move over. Served in date-range ROLLUP mode: one row per project for
// the whole window, an exact distinct-user count, and the window's summed
// `estimated_overage_spend` / `attributed_list_price` (decimal strings in
// cents). `distinct_session_count` is null on rollup rows. ending_date is
// EXCLUSIVE upstream and both bounds follow the engagement horizon clamp.
// Raw rows pass through — the page masks `created_by.email_address`.
app.get('/api/analytics/session-projects', async (req, res) => {
  try {
    const org = orgFromReq(req)
    const analyticsKey = analyticsKeyFor(org)
    const endingDate = clampAnalyticsEnd(req.query.ending_date, analyticsKey)
    const requestedStart = clampAnalyticsEnd(req.query.starting_date || todayUtc(-16), analyticsKey)
    const startingDate = rangeDates(requestedStart <= endingDate ? requestedStart : endingDate, endingDate).slice(-MAX_RANGE_DAYS)[0] ?? endingDate
    const range = { starting_date: startingDate, ending_date: endingDate }
    if (!analyticsKey) return res.json({ source: 'mock', range, data: generateMock.sessionProjects(startingDate, endingDate).data })
    const upstream = await fetchAllNextPage('/v1/organizations/analytics/projects', {
      starting_date: startingDate,
      ending_date: utcNextDay(endingDate),
      limit: 1000,
    }, analyticsKey, { signal: AbortSignal.timeout(30_000) }, 5)
    if (!upstream.ok) {
      return res.json({
        source: 'upstream_error', range,
        reason: `upstream ${upstream.status}: ${JSON.stringify(upstream.body).slice(0, 240)}`,
        data: [],
      })
    }
    res.json({ source: 'live', range, ...(upstream.truncated && { partial: true }), data: upstream.data })
  } catch (err) {
    console.error('[session-projects] unexpected failure:', err?.message || err)
    res.status(500).json({ source: 'upstream_error', reason: 'internal_error', data: [] })
  }
})

// ─── Admin API (optional — requires sk-ant-admin key) ───────────────────────

app.get('/api/admin/claude-code', async (req, res) => {
  const adminKey = adminKeyFor('primary') // admin routes are primary-only by contract
  const startingAt = req.query.starting_at || todayUtc(-3)
  if (!adminKey) {
    return res.status(400).json({
      error: 'admin_key_required',
      message: 'This endpoint requires ANTHROPIC_ADMIN_KEY_ADMIN (sk-ant-admin...) to be configured. The Analytics key cannot access per-user cost data.',
    })
  }

  // Paginate through all users for that day
  const data = []
  let page
  for (let i = 0; i < 50; i++) {
    const upstream = await fetchJson(
      '/v1/organizations/usage_report/claude_code',
      { starting_at: startingAt, limit: 1000, ...(page ? { page } : {}) },
      adminKey,
    )
    if (!upstream.ok) return res.status(upstream.status).json(upstream.body)
    if (Array.isArray(upstream.body?.data)) data.push(...upstream.body.data)
    if (!upstream.body?.has_more || !upstream.body?.next_page) break
    page = upstream.body.next_page
  }
  res.json({ source: 'live', starting_at: startingAt, data })
})

// Fan-out: Claude Code usage across a date range
app.get('/api/admin/claude-code/range', async (req, res) => {
  const adminKey = adminKeyFor('primary')
  if (!adminKey) return res.status(400).json({ error: 'admin_key_required' })
  const endingDate   = clampAnalyticsEnd(req.query.ending_date, adminKey)
  const startingDate = clampAnalyticsEnd(req.query.starting_date || todayUtc(-16), adminKey)
  const dates = rangeDates(startingDate, endingDate).slice(-31)

  const results = []
  for (const date of dates) {
    const data = []
    let page
    for (let i = 0; i < 50; i++) {
      const upstream = await fetchJson(
        '/v1/organizations/usage_report/claude_code',
        { starting_at: date, limit: 1000, ...(page ? { page } : {}) },
        adminKey,
      )
      if (!upstream.ok) {
        results.push({ date, source: 'error', error: upstream.body, data: [] })
        break
      }
      if (Array.isArray(upstream.body?.data)) data.push(...upstream.body.data)
      if (!upstream.body?.has_more || !upstream.body?.next_page) {
        results.push({ date, source: 'live', data })
        break
      }
      page = upstream.body.next_page
    }
  }
  res.json({ range: { starting_date: startingDate, ending_date: endingDate }, days: results })
})

// Usage API — token consumption grouped by model
app.get('/api/admin/usage', async (req, res) => {
  const adminKey = adminKeyFor('primary')
  if (!adminKey) return res.status(400).json({ error: 'admin_key_required' })
  const endingDate   = req.query.ending_date   || todayUtc(-1)
  const startingDate = clampAnalyticsEnd(req.query.starting_date || todayUtc(-15), adminKey)
  const params = {
    starting_at:  `${startingDate}T00:00:00Z`,
    ending_at:    `${endingDate}T00:00:00Z`,
    bucket_width: req.query.bucket_width || '1d',
    'group_by[]': req.query.group_by || 'model',
  }
  const upstream = await fetchJson('/v1/organizations/usage_report/messages', params, adminKey)
  if (!upstream.ok) return res.status(upstream.status).json(upstream.body)
  res.json({ source: 'live', ...upstream.body })
})

// ─── Compliance API ─────────────────────────────────────────────────────────
// Activity (audit) feed. Passes through most query params, auto-paginates.
//
// The walk is wrapped in a RESPONSE-level SWR cache (auditCache): the 5-min
// prewarm below top-ups the four preset windows DIRECTLY (same cache-key
// formula as the frontend presets — 1d/7d/14d/30d ending today) with a
// generous background budget, so user requests are served from memory and
// never wait on the sequential after_id walk. Without this, any request
// landing on a task whose 10-min page cache had just expired re-paginated
// the live API in the foreground — with audit volume past 2000 events/window
// that walk takes 30-75s, which blows through the CloudFront 60s origin
// timeout and the Audit page never loads (regression observed 2026-07-15).
const auditCache = makeTtlCache({ ttlMs: TTL_MS, cap: 24 })
// Foreground walks must finish inside the CloudFront/ALB 60s window; return
// what we have past this budget instead of timing out with nothing.
// Background walks (prewarm top-ups, partial-completion retries) get the
// longer budget so they can actually finish the window and replace partial
// entries with complete ones — foreground and page TTLs are equal, so a
// budget-capped refresh would otherwise re-truncate at the same depth
// forever.
const AUDIT_WALK_BUDGET_MS = 45_000
const AUDIT_BG_BUDGET_MS = 240_000
// 30s: pages are 1000 events (AUDIT_UPSTREAM_PAGE) — still inside the 45s
// foreground budget, which caps the whole walk under the CloudFront 60s window.
const AUDIT_PAGE_TIMEOUT_MS = 30_000

// One canonical key per walk-parameter tuple — shared by the route and the
// prewarm so the prewarm genuinely warms the keys real requests use. The org
// id leads the tuple so the two orgs' audit feeds never share an entry.
function auditKey(p) {
  return [
    p.org || 'primary',
    p.startingDate || '', p.endingDate || '',
    p.maxRecords, p.pagesCap, p.limit,
    p.eventType || '', p.initialAfterId || '',
  ].join('|')
}

// Sequential after_id walk over /v1/compliance/activities. Returns the
// response body; NEVER throws once at least one page has been aggregated —
// mid-walk failures (429 under the shared 60 rpm budget, upstream 5xx,
// network errors/timeouts) and budget exhaustion degrade to a partial
// result instead. A first-page failure throws (status attached) so the
// cache can serve stale or the route can surface the real upstream error.
// `complianceKey` is the requesting org's key, threaded through walkParams
// (callers resolve it via complianceKeyFor(org)).
async function walkActivities({ pagesCap, limit, eventType, maxRecords, startingDate, endingDate, initialAfterId, complianceKey }, budgetMs = AUDIT_WALK_BUDGET_MS) {
  const aggregated = []
  let afterId = initialAfterId
  let lastBody
  let stopReason = 'cap'  // cap | empty | has_more=false | starting_date | max | upstream_<status> | upstream_network | time_budget
  let partial = false
  let emptyFollowed = 0  // empty pages followed so far — they count as progress for the time budget
  const t0 = Date.now()
  // Fixed for the whole walk (the cursor is bound to the query that made it):
  // past windows get a server-side created_at range, today-ending windows
  // stay unfiltered so the preset walks share one page chain.
  const windowParams = activitiesWindowParams(startingDate, endingDate, todayUtc(0))
  for (let i = 0; i < pagesCap; i++) {
    // Budget check BEFORE each page, and a per-page abort capped to the
    // remaining budget — a hung upstream socket must not push a foreground
    // response past the CloudFront 60s window (undici's default timeout is
    // minutes, and the in-flight dedup would pin every follower to it).
    const left = budgetMs - (Date.now() - t0)
    if (walkOutOfBudget(left, aggregated.length, emptyFollowed)) { stopReason = 'time_budget'; partial = true; break }
    const params = {
      limit,
      ...windowParams,
      ...(afterId ? { after_id: afterId } : {}),
    }
    let upstream
    try {
      const signal = AbortSignal.timeout(Math.min(AUDIT_PAGE_TIMEOUT_MS, Math.max(2000, left)))
      upstream = await fetchJson('/v1/compliance/activities', params, complianceKey, { signal })
    } catch (err) {
      if (aggregated.length === 0) throw err
      stopReason = 'upstream_network'
      partial = true
      break
    }
    if (!upstream.ok) {
      if (aggregated.length === 0) {
        const err = new Error(`compliance activities upstream ${upstream.status}`)
        err.status = upstream.status
        err.body = upstream.body
        throw err
      }
      stopReason = `upstream_${upstream.status}`
      partial = true
      break
    }
    lastBody = upstream.body
    const pageData = Array.isArray(upstream.body?.data) ? upstream.body.data : []
    if (pageData.length === 0) {
      // An empty page that still claims more and moved the cursor is not the
      // end (2026-12-08: pages can come back short of `limit`). pagesCap
      // bounds how many of these the walk follows.
      const skipTo = emptyPageCursor(upstream.body, afterId)
      if (!skipTo) { stopReason = 'empty'; break }
      afterId = skipTo
      emptyFollowed++
      continue
    }
    aggregated.push(...pageData)

    // Stop walking back once the oldest event on this page predates the
    // requested starting_date. Events come newest-first within a page, so
    // pageData[length-1] is the oldest in the page.
    if (startingDate) {
      const oldestDay = (pageData[pageData.length - 1].created_at || '').slice(0, 10)
      if (oldestDay < startingDate) { stopReason = 'starting_date'; break }
    }
    if (aggregated.length >= maxRecords) { stopReason = 'max'; break }
    if (!upstream.body?.has_more) { stopReason = 'has_more=false'; break }
    afterId = nextActivitiesCursor(upstream.body, pageData)
  }

  // Apply date and type filters. Date filtering is required because the
  // *last* page we fetched may straddle the boundary (some events older,
  // some newer than starting_date).
  const inWindow = (a) => {
    if (!startingDate && !endingDate) return true
    const day = (a.created_at || '').slice(0, 10)
    if (startingDate && day < startingDate) return false
    if (endingDate && day > endingDate) return false
    return true
  }
  let filtered = aggregated.filter(inWindow)
  if (eventType) filtered = filtered.filter((a) => a.type === eventType)

  return {
    source: 'live',
    data: filtered.slice(0, maxRecords),
    has_more: lastBody?.has_more ?? false,
    total_fetched: aggregated.length,
    in_window: filtered.length,
    stop_reason: stopReason,
    ...(partial ? { partial: true } : {}),
  }
}

app.get('/api/compliance/activities', async (req, res) => {
  const org = orgFromReq(req)
  const complianceKey = complianceKeyFor(org)
  if (!complianceKey) {
    return res.status(400).json({
      error: 'compliance_key_required',
      message: 'Set ANTHROPIC_COMPLIANCE_KEY (Enterprise Compliance API scope).',
    })
  }
  // The Compliance API paginates newest-first with an opaque `after_id`
  // cursor (the previous response's `last_id`). Today-ending windows walk
  // back from "now" and stop once they cross the lower bound; past windows
  // add a server-side `created_at` range (activitiesWindowParams) so the walk
  // starts inside the requested days instead of exhausting the record cap on
  // newer events first.
  const walkParams = {
    org,             // leads the auditKey tuple (per-org cache entries)
    complianceKey,   // the org's key, used by walkActivities (NOT in auditKey)
    pagesCap: Math.min(Number(req.query.pages || 50), 200),
    limit: Math.min(Number(req.query.limit || AUDIT_UPSTREAM_PAGE), AUDIT_UPSTREAM_PAGE),
    eventType: req.query.type, // single type filter (client-side after fetch)
    maxRecords: Number(req.query.max || 5000),
    startingDate: req.query.starting_date, // YYYY-MM-DD; older events stop pagination
    endingDate: req.query.ending_date,     // YYYY-MM-DD; newer events filtered out
    initialAfterId: req.query.after_id,    // cursor passthrough for incremental fetches
  }
  const cacheKey = auditKey(walkParams)
  try {
    const out = await auditCache(cacheKey, () => walkActivities(walkParams))
    // A budget/failure-truncated result is served immediately (fast, banner
    // explains the truncation) while a background walk with the long budget
    // finishes the window and replaces the cached entry — otherwise the
    // partial would be latched for the whole TTL. Throttled per key so
    // repeat visitors don't stack walks.
    if (out.partial) scheduleAuditCompletion(cacheKey, walkParams)
    res.json(out)
  } catch (err) {
    res.status(err.status || 502).json(err.body || { error: 'compliance_upstream_failed', message: err.message })
  }
})

// ── Compliance directory: members by built-in role + saved instructions ──
// Per linked organization under the key's parent: List organization users
// (`organization_role`) and List user preferences (beta, 2026-10-15) — the
// text members saved as "Instructions for Claude" (claude.ai) and "Global
// instructions" (Cowork). Both need read:compliance_user_data. Each listing
// is itself an audited Compliance read, so the raw walk is cached for an hour
// per org (stale-while-revalidate) and never prewarmed. Preference TEXT is
// user content: summarizeOrgDirectory copies it only for a VERIFIED unmasked
// identity (ADR-0020) — other sessions get counts.
const DIRECTORY_MAX_ORGS = 10
const DIRECTORY_BUDGET_MS = 45_000   // whole walk, under the CloudFront 60 s origin timeout
const directoryCache = makeTtlCache({ ttlMs: 3_600_000, cap: 8 })
// 0 = network/abort. A transient failure must THROW so makeTtlCache keeps the
// last good walk; only a definitive answer (403/404 — scope or beta missing)
// is cached as "that part unavailable".
const isTransientStatus = (status) => status === 0 || status === 429 || status >= 500
async function fetchDirectoryRaw(key) {
  const opts = { signal: AbortSignal.timeout(DIRECTORY_BUDGET_MS) }
  const fail = (what, status) => { const e = new Error(`compliance ${what} ${status}`); e.status = status; return e }
  const orgs = await fetchAllNextPage('/v1/compliance/organizations', { limit: 100 }, key, opts)
  if (!orgs.ok) throw fail('organizations', orgs.status)
  const out = []
  for (const org of orgs.data.slice(0, DIRECTORY_MAX_ORGS)) {
    const base = `/v1/compliance/organizations/${encodeURIComponent(org.uuid)}`
    const [users, prefs] = await Promise.all([
      fetchAllNextPage(`${base}/users`, { limit: 100 }, key, opts, 50),
      fetchAllNextPage(`${base}/user_preferences`, { include_unset: 'true', limit: 100 }, key, opts, 50),
    ])
    if (!users.ok && isTransientStatus(users.status)) throw fail('users', users.status)
    if (!prefs.ok && isTransientStatus(prefs.status)) throw fail('user_preferences', prefs.status)
    out.push({ org, users, prefs })
  }
  return { orgs: out, truncated: orgs.data.length > DIRECTORY_MAX_ORGS }
}

// Failure cooldown for the 1h-cached Compliance / Plugins reads: without it a
// failing org re-runs the upstream walk on every page view (and every
// directory listing is an audited read — self-noise). While cooling down the
// call throws the remembered status without touching upstream; a cached
// last-good entry keeps serving (stale) meanwhile.
const FAILURE_COOLDOWN_MS = 5 * 60_000
const readFailedAt = new Map()   // cache key → { at, status }
async function withFailureCooldown(key, fn) {
  const f = readFailedAt.get(key)
  if (f && Date.now() - f.at < FAILURE_COOLDOWN_MS) {
    const e = new Error(`cooling down after upstream ${f.status}`)
    e.status = f.status
    throw e
  }
  try {
    const out = await fn()
    readFailedAt.delete(key)
    return out
  } catch (err) {
    readFailedAt.set(key, { at: Date.now(), status: err?.status ?? 0 })
    if (readFailedAt.size > 32) readFailedAt.delete(readFailedAt.keys().next().value)
    throw err
  }
}

app.get('/api/compliance/directory', async (req, res) => {
  const org = orgFromReq(req)
  const key = complianceKeyFor(org)
  const unmask = req.identity?.unmask === true
  // Varies by the caller's identity — never cacheable downstream.
  res.set('Cache-Control', 'no-store')
  try {
    const cacheKey = `${org}:directory`
    const raw = key
      ? await directoryCache(cacheKey, () => withFailureCooldown(cacheKey, () => fetchDirectoryRaw(key)))
      : generateMock.directory()
    res.json({
      source: key ? 'live' : 'mock',
      unmasked: unmask,
      truncated: raw.truncated === true,
      orgs: raw.orgs.map((o) => summarizeOrgDirectory(o, { unmask })),
    })
  } catch (err) {
    res.json({ source: 'upstream_error', reason: `upstream ${err?.status ?? 0}`, unmasked: unmask, orgs: [] })
  }
})

// ── Security posture: current result of every Security Center control ────
// GET /v1/compliance/organizations/{uuid}/security_posture (2026-11-05; out
// of beta for Claude Enterprise since 2026-12-09;
// read:compliance_org_data — the Analytics key carries it). One call reads
// one linked organization, takes NO query parameters (any → 400) and is not
// paginated. Results change only when an admin changes a setting or attests,
// so the walk is cached for an hour per org behind the same failure cooldown
// as the directory. A 404 is a definitive answer — the plan has no Security
// posture, the page is switched off, or it is not served for this org —
// and is cached as `available: false`; transient failures throw so the cache
// keeps the last good walk. The shaper drops who attested and any comment.
const postureCache = makeTtlCache({ ttlMs: 3_600_000, cap: 8 })
async function fetchPostureRaw(key) {
  const opts = { signal: AbortSignal.timeout(DIRECTORY_BUDGET_MS) }
  const fail = (what, status) => { const e = new Error(`compliance ${what} ${status}`); e.status = status; return e }
  const orgs = await fetchAllNextPage('/v1/compliance/organizations', { limit: 100 }, key, opts)
  if (!orgs.ok) throw fail('organizations', orgs.status)
  const out = []
  for (const org of orgs.data.slice(0, DIRECTORY_MAX_ORGS)) {
    const r = await fetchJson(`/v1/compliance/organizations/${encodeURIComponent(org.uuid)}/security_posture`, {}, key, opts)
    if (!r.ok && isTransientStatus(r.status)) throw fail('security_posture', r.status)
    out.push({ org, ok: r.ok, status: r.status, body: r.ok ? r.body : null })
  }
  return { orgs: out, truncated: orgs.data.length > DIRECTORY_MAX_ORGS }
}

app.get('/api/compliance/security-posture', async (req, res) => {
  const org = orgFromReq(req)
  const key = complianceKeyFor(org)
  // Control values are display strings; any email in one is masked unless the
  // caller is a verified unmasked identity (ADR-0020) — so never cacheable downstream.
  const maskText = req.identity?.unmask === true ? null : maskEmailsDeep
  res.set('Cache-Control', 'no-store')
  try {
    const cacheKey = `${org}:security_posture`
    const raw = key
      ? await postureCache(cacheKey, () => withFailureCooldown(cacheKey, () => fetchPostureRaw(key)))
      : generateMock.securityPosture()
    res.json({
      source: key ? 'live' : 'mock',
      truncated: raw.truncated === true,
      ...(raw.stale === true && { stale: true }),
      orgs: raw.orgs.map(({ org: o, ok, status, body }) => ({
        uuid: o?.uuid ?? null,
        name: o?.name ?? null,
        available: ok,
        ...(ok ? summarizePosture(body, { maskText }) : { reason: `upstream ${status}` }),
      })),
    })
  } catch (err) {
    res.json({ source: 'upstream_error', reason: `upstream ${err?.status ?? 0}`, orgs: [] })
  }
})

// ── Org plugin catalog (Plugins API) ──────────────────────────────────────
// The Compliance key's read:compliance_org_data covers every Plugins API GET
// (the Analytics key carries that scope too — complianceKeyFor falls back).
// These calls count against the Admin API rate limits and record no audit
// event (only member-owned version downloads do). 1h cache per org.
// The API left beta on 2026-12-14: no `anthropic-beta` header (verified live
// on both orgs 2026-12-18). Sending the old ce-plugins-2026-09-01 header
// still works but switches `content_scan.reason` to its hyphen spelling.
const pluginCatalogCache = makeTtlCache({ ttlMs: 3_600_000, cap: 8 })
app.get('/api/plugins/catalog', async (req, res) => {
  const org = orgFromReq(req)
  const key = complianceKeyFor(org)
  if (!key) return res.json({ source: 'mock', ...toPluginCatalog(...generateMock.pluginCatalog()) })
  try {
    const cacheKey = `${org}:plugin_catalog`
    const raw = await pluginCatalogCache(cacheKey, () => withFailureCooldown(cacheKey, async () => {
      const [plugins, marketplaces] = await Promise.all([
        fetchAllNextPage('/v1/organizations/plugins', { limit: 100 }, key),
        fetchAllNextPage('/v1/organizations/plugin_marketplaces', { limit: 100 }, key),
      ])
      if (!plugins.ok) {
        const e = new Error(`plugins ${plugins.status}`)
        e.status = plugins.status
        throw e
      }
      // Marketplace names are decoration — a failed listing keeps the ids.
      return { plugins: plugins.data, marketplaces: marketplaces.ok ? marketplaces.data : [] }
    }))
    res.json({ source: 'live', ...toPluginCatalog(raw.plugins, raw.marketplaces) })
  } catch (err) {
    res.json({ source: 'upstream_error', reason: `upstream ${err?.status ?? 0}`, plugins: [], marketplaces: [] })
  }
})

// ── Org connector catalog (Admin API Connectors API, beta) ────────────────
// Since 2026-12-09 a Compliance key's read:compliance_org_data covers the
// Connectors API reads: the connectors the organization has added (on/off,
// per-tool restrictions, managed sign-in), the connectors members asked for
// (pending / approved / denied) and the request blocks. Every request needs
// `anthropic-beta: ce-connectors-2026-09-16` — without it the endpoints answer
// 404. Not available to organizations with HIPAA readiness enabled (404,
// served as `available: false`). Reads record no audit activity; they count
// against the Admin API rate limits. 1h cache per org, same failure cooldown
// as the plugin catalog. The shaper reduces every member identity to a kind.
const CONNECTORS_BETA = { 'anthropic-beta': 'ce-connectors-2026-09-16' }
const connectorCatalogCache = makeTtlCache({ ttlMs: 3_600_000, cap: 8 })
app.get('/api/connectors/catalog', async (req, res) => {
  const org = orgFromReq(req)
  const key = complianceKeyFor(org)
  if (!key) return res.json({ source: 'mock', available: true, ...toConnectorCatalog(...generateMock.connectorCatalog()) })
  try {
    const cacheKey = `${org}:connector_catalog`
    const raw = await connectorCatalogCache(cacheKey, () => withFailureCooldown(cacheKey, async () => {
      const opts = { headers: CONNECTORS_BETA }
      const [connectors, requests, blocks] = await Promise.all([
        fetchAllNextPage('/v1/organizations/connectors', { limit: 100 }, key, opts),
        fetchAllNextPage('/v1/organizations/connector_requests', { limit: 100 }, key, opts),
        fetchAllNextPage('/v1/organizations/connector_request_blocks', { limit: 100 }, key, opts),
      ])
      if (!connectors.ok) {
        // 403/404 is a definitive answer (scope, beta, or plan) — cache it
        // instead of re-asking on every page view.
        if (connectors.status === 403 || connectors.status === 404) return { unavailable: connectors.status }
        const e = new Error(`connectors ${connectors.status}`)
        e.status = connectors.status
        throw e
      }
      // Requests and blocks are secondary listings — a failure keeps the
      // catalog, but the response says the requests could not be read
      // (`requests_available: false`): an empty list must not read as "no
      // member asked". `partial` is only about a page-capped listing.
      return {
        connectors: connectors.data,
        requests: requests.ok ? requests.data : [],
        blocks: blocks.ok ? blocks.data : [],
        requestsUnread: !requests.ok || !blocks.ok,
        partial: Boolean(connectors.truncated || requests.truncated || blocks.truncated),
      }
    }))
    if (raw.unavailable) {
      return res.json({ source: 'live', available: false, reason: `upstream ${raw.unavailable}`, connectors: [], requests: [], counts: null })
    }
    res.json({
      source: 'live',
      available: true,
      ...(raw.partial && { partial: true }),
      ...(raw.requestsUnread && { requests_available: false }),
      ...toConnectorCatalog(raw.connectors, raw.requests, raw.blocks),
    })
  } catch (err) {
    res.json({ source: 'upstream_error', reason: `upstream ${err?.status ?? 0}`, connectors: [], requests: [], counts: null })
  }
})

const auditCompletionAt = new Map() // cacheKey → last background-completion attempt ms
function scheduleAuditCompletion(cacheKey, walkParams) {
  const last = auditCompletionAt.get(cacheKey) || 0
  if (Date.now() - last < 60_000) return
  auditCompletionAt.set(cacheKey, Date.now())
  if (auditCompletionAt.size > 64) auditCompletionAt.delete(auditCompletionAt.keys().next().value)
  auditCache.topUp(cacheKey, () => walkActivities(walkParams, AUDIT_BG_BUDGET_MS))
    .catch((err) => console.warn(`[audit] background completion failed for ${cacheKey}:`, err?.message || err))
}

// Cost API — daily cost breakdown (USD cents)
app.get('/api/admin/cost', async (req, res) => {
  const adminKey = adminKeyFor('primary')
  if (!adminKey) return res.status(400).json({ error: 'admin_key_required' })
  const endingDate   = req.query.ending_date   || todayUtc(-1)
  const startingDate = clampAnalyticsEnd(req.query.starting_date || todayUtc(-31), adminKey)
  const params = {
    starting_at:  `${startingDate}T00:00:00Z`,
    ending_at:    `${endingDate}T00:00:00Z`,
    'group_by[]': req.query.group_by || 'description',
  }
  const upstream = await fetchJson('/v1/organizations/cost_report', params, adminKey)
  if (!upstream.ok) return res.status(upstream.status).json(upstream.body)
  res.json({ source: 'live', ...upstream.body })
})

// Compact snapshot used to ground the AI analyze endpoint. `org` selects
// whose Analytics key grounds the snapshot (chatbot requests pass it through).
async function fetchAnalyticsSnapshot(org = 'primary') {
  const analyticsKey = analyticsKeyFor(org)
  const endingDate = engagementMaxDay(analyticsKey, todayUtc(0)) // newest served engagement day
  const startingDate = todayUtc(-16) // 14-day window
  const snap = { window: { starting_date: startingDate, ending_date: endingDate } }

  const callOrMock = async (path, params, mock) => {
    if (!analyticsKey) return mock // keyless local dev only
    const r = await fetchJson(path, params, analyticsKey)
    // Upstream FAILURE must throw, not silently substitute mock fixtures:
    // this snapshot grounds chatbot tool results, and the model presents
    // tool output as real data — a mistyped org2 key (401) must surface as
    // a tool error, never as fake numbers in an AI answer.
    if (!r.ok) {
      throw new Error(`analytics snapshot upstream ${r.status} for ${path} (org=${org})`)
    }
    return r.body
  }

  // Same exclusive-end translation + retry as the /summaries route.
  let summaries
  if (!analyticsKey) summaries = generateMock.summaries(startingDate, endingDate)
  else {
    const r = await fetchSummaries(analyticsKey, startingDate, endingDate)
    if (!r.ok) throw new Error(`analytics snapshot upstream ${r.status} for /v1/organizations/analytics/summaries (org=${org})`)
    summaries = { ...r.body, summaries: r.rows }
  }
  const users = await callOrMock(
    '/v1/organizations/analytics/users',
    { date: endingDate, limit: 1000 },
    generateMock.users(endingDate),
  )
  const skills = await callOrMock(
    '/v1/organizations/analytics/skills',
    { date: endingDate, limit: 200 },
    generateMock.skills(endingDate),
  )
  const connectors = await callOrMock(
    '/v1/organizations/analytics/connectors',
    { date: endingDate, limit: 200 },
    generateMock.connectors(endingDate),
  )

  return {
    ...snap,
    // `summaries` here is the trimmed fetchSummaries rows set above (the mock
    // may use either key); users/skills/connectors return `{data: [...]}`.
    summaries:   summaries.summaries ?? summaries.data ?? [],
    users_today: users.data ?? [],
    skills:      skills.data ?? [],
    connectors:  connectors.data ?? [],
  }
}

// fetchAnalytics(org?) → snapshot promise; org defaults to 'primary' so
// existing zero-arg call sites in aws.js keep working unchanged.
registerAwsRoutes(app, { fetchAnalytics: (org) => fetchAnalyticsSnapshot(org) })

// In production, serve the built Vite SPA and fall back to index.html for client routing.
if (PROD) {
  const dist = path.resolve(__dirname, '..', 'dist')
  app.use(express.static(dist, { maxAge: '1h', index: false }))
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(path.join(dist, 'index.html'))
  })
}

app.listen(PORT, () => {
  console.log(`\x1b[36m[api]\x1b[0m Claude Code Dashboard proxy on http://localhost:${PORT}`)
  console.log(`\x1b[36m[api]\x1b[0m Analytics key: ${keyClass(analyticsKeyFor('primary'))} | Admin key: ${keyClass(adminKeyFor('primary'))}${hasOrg2() ? ` | org2 key: ${keyClass(analyticsKeyFor('org2'))}` : ''}`)
  // Engagement-freshness probe: learn each org's real finalization horizon
  // so clampAnalyticsEnd() serves the newest day the API actually has
  // (typically today−2 since 2026-08) instead of the static today−3
  // fallback. One users?date=today−1 request per org: a 200 proves today−1
  // is served (the ceiling by design — engagement aggregates daily), a 400
  // names the newest served day and fetchJson records it. 1 req/hour/org —
  // negligible against the 60 rpm org budget; runs before the first
  // analytics prewarm tick (+3s) so the prewarm warms the learned day.
  if (analyticsKeyFor('primary') || hasOrg2()) {
    const probeFreshness = async () => {
      const orgIds = hasOrg2() ? ['primary', 'org2'] : ['primary']
      for (const org of orgIds) {
        const key = analyticsKeyFor(org)
        if (!key) continue
        const target = todayUtc(-1)
        const r = await fetchJson('/v1/organizations/analytics/users', { date: target, limit: 1 }, key)
        if (r.ok) recordEngagementLatest(key, target, todayUtc(0))
        // !ok: a horizon 400 was already parsed + recorded inside fetchJson;
        // other failures (429/5xx/network) keep the previous learned value.
        console.log(`\x1b[36m[freshness]\x1b[0m ${org}: engagement horizon = ${engagementMaxDay(key, todayUtc(0))}`)
        await new Promise((r2) => setTimeout(r2, 2_000).unref?.())
      }
    }
    setTimeout(() => { probeFreshness().catch(() => {}) }, 500)
    setInterval(() => { probeFreshness().catch(() => {}) }, 3_600_000)
  }
  // Background prewarm for the Compliance audit feed. Top-ups the
  // response-level auditCache DIRECTLY for the four DateRangeControl preset
  // windows — the key formula MUST match what the frontend sends
  // (useDateRange presets: start = today-(days-1), 1d = the finalized
  // today-3 day, upper bound = today; Compliance.tsx/Executive.tsx send
  // max=2000&pages=20), otherwise the prewarm warms keys nobody requests
  // and every real request foreground-walks (the first version of this
  // prewarm used the engagement-buffer offsets -9/-16/-32 and never matched).
  // Background walks use the long budget so entries are COMPLETE — a
  // 45s-capped refresh would re-truncate at the same depth forever since
  // the page cache expires in lockstep with the response cache.
  // Orgs warm sequentially within a tick — each org has its OWN upstream
  // 60 rpm budget, so the per-org pacing below is unchanged. hasOrg2()
  // implies complianceKeyFor('org2') resolves (analytics-key fallback), so
  // the gate below covers both orgs; without the org2 env this is exactly
  // the old single-org prewarm.
  if (complianceKeyFor('primary') || hasOrg2()) {
    const prewarm = async () => {
      const today = todayUtc(0)
      const windows = [
        { label: '1d',  starting_date: todayUtc(-3) },   // '1d' preset = finalized day, clamped to end
        { label: '7d',  starting_date: todayUtc(-6) },
        { label: '14d', starting_date: todayUtc(-13) },
        { label: '30d', starting_date: todayUtc(-29) },
      ]
      const orgIds = hasOrg2() ? ['primary', 'org2'] : ['primary']
      for (const org of orgIds) {
        const complianceKey = complianceKeyFor(org)
        if (!complianceKey) continue
        const tag = hasOrg2() ? `${org} ` : ''  // keep single-org log lines identical
        for (const w of windows) {
          const params = {
            org, complianceKey,
            pagesCap: 20, limit: AUDIT_UPSTREAM_PAGE, eventType: undefined,
            maxRecords: 2000, startingDate: w.starting_date, endingDate: today,
            initialAfterId: undefined,
          }
          try {
            const t0 = Date.now()
            // minAge 4 min: each 5-min tick refreshes, so entries never age
            // past ~5 min and user requests always fresh-hit (no SWR
            // foreground-budget refresh that could re-truncate them).
            const body = await auditCache.topUp(auditKey(params), () => walkActivities(params, AUDIT_BG_BUDGET_MS), 240_000)
            const ms = Date.now() - t0
            console.log(`\x1b[36m[prewarm]\x1b[0m audit ${tag}${w.label}: ${body?.in_window ?? 'fail'} events in ${ms}ms (${body?.stop_reason ?? '?'})`)
          } catch (err) {
            console.warn(`[prewarm] audit ${tag}${w.label} failed:`, err?.message || err)
          }
        }
      }
    }
    setTimeout(() => { prewarm().catch(() => {}) }, 1000)
    setInterval(() => { prewarm().catch(() => {}) }, 300_000)
  }
  // Analytics prewarm: every menu boots on the same engagement endpoints
  // (users/range powers 11 pages, summaries 4, the other /range fan-outs the
  // rest) behind the 10-min fetchJson cache. The range routes are
  // DAY-granular (S3-first + per-day upstream cache), so ONE 30d warm covers
  // every preset sub-range (1d/7d/14d/30d) on every page. 2s gaps pace the
  // shared 60 rpm org budget; refresh every 5 min (TTL 10 min — one window
  // of overlap, same math as the audit prewarm above).
  // Same sequential-org rule as the audit prewarm: org2 rides its own
  // upstream budget, and the org2 pass simply tags the self-call URLs with
  // &org=org2 so the routes resolve that org's key (every base target
  // already carries a query string).
  if (analyticsKeyFor('primary') || hasOrg2()) {
    const analyticsPrewarm = async () => {
      const startedAt = Date.now()
      const end = todayUtc(0)
      const d30 = todayUtc(-29)
      const targetsFor = (org) => [
        `/api/analytics/users/range?starting_date=${d30}&ending_date=${end}`,
        `/api/analytics/skills/range?starting_date=${d30}&ending_date=${end}`,
        `/api/analytics/connectors/range?starting_date=${d30}&ending_date=${end}`,
        `/api/analytics/projects/range?starting_date=${d30}&ending_date=${end}`,
        // plugins/range is DELIBERATELY not prewarmed yet: the plugins archive
        // starts empty (no raw sidecar predates v2.2), so a 30d warm would
        // live-fetch every missing day — a ~27-call burst per task per org
        // every other 5-min tick against the shared 60 rpm budget (the
        // 2026-07-22/08-27 saturation class). Re-add once the collector has
        // ~30 days of plugins partitions; until then user traffic warms it
        // (bounded ≤7 live calls for the default 7d window, 10-min cached).
        // users?date follows the org's LEARNED horizon: any frontend date ≥
        // the horizon clamps to it upstream, so this warms the exact
        // fetchJson key those requests will hit (a fixed today−3 would warm
        // a day nobody is served anymore).
        `/api/analytics/users?date=${engagementMaxDay(analyticsKeyFor(org), end)}`,
        `/api/analytics/summaries?starting_date=${todayUtc(-6)}&ending_date=${end}`,
        `/api/analytics/summaries?starting_date=${todayUtc(-13)}&ending_date=${end}`,
        `/api/analytics/summaries?starting_date=${todayUtc(-29)}&ending_date=${end}`,
      ]
      const orgIds = hasOrg2() ? ['primary', 'org2'] : ['primary']
      let ok = 0, failed = 0
      for (const org of orgIds) {
        if (!analyticsKeyFor(org)) continue
        const targets = org === 'org2' ? targetsFor(org).map((p) => `${p}&org=org2`) : targetsFor(org)
        for (const path of targets) {
          try {
            const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { signal: AbortSignal.timeout(60_000) })
            r.ok ? ok++ : failed++
          } catch {
            failed++
          }
          await new Promise((r2) => setTimeout(r2, 2_000).unref?.())
        }
      }
      console.log(`\x1b[36m[prewarm]\x1b[0m analytics: ${ok} warmed, ${failed} failed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
    }
    setTimeout(() => { analyticsPrewarm().catch(() => {}) }, 3_000)
    setInterval(() => { analyticsPrewarm().catch(() => {}) }, 300_000)
  }
})
