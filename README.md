# Social Media Dashboard

A multi-client social-media analytics console for agencies, built on **Google Apps Script**. Turns Meta exports + live Graph API data + Marketing API data into one operator-facing dashboard with content, audience, ads, listening, goals, and competitive intelligence — for any number of client pages from a single console.

Optional Anthropic Claude integration powers on-demand AI recommendations and sentiment classification. No third-party JS frameworks. No external infrastructure.

---

## Table of contents

- [Overview](#overview)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Modules](#modules)
  - [Content](#content)
  - [Audience](#audience)
  - [Competitors](#competitors)
  - [Meta Ads](#meta-ads)
  - [Listening](#listening)
  - [Goals](#goals)
  - [Reports](#reports)
  - [Google Ads (Soon)](#google-ads)
  - [Integrations (Soon)](#integrations)
- [Architecture](#architecture)
  - [Data sources](#data-sources)
  - [Spreadsheet layout](#spreadsheet-layout)
  - [AI integration model](#ai-integration-model)
  - [Caching strategy](#caching-strategy)
- [Authentication & permissions](#authentication--permissions)
- [Setup & deployment](#setup--deployment)
- [Configuration reference](#configuration-reference)
  - [Script Properties](#script-properties)
  - [CLIENTS schema](#clients-schema)
  - [USERS schema](#users-schema)
  - [GOALS schema](#goals-schema)
  - [REVENUE_BY_CLIENT schema](#revenue_by_client-schema)
- [Editor helper functions](#editor-helper-functions)
- [Meta API setup](#meta-api-setup)
- [Anthropic API setup](#anthropic-api-setup)
- [Audit logging](#audit-logging)
- [Roadmap](#roadmap)
- [Author](#author)
- [Copyright](#copyright)
- [Terms of use](#terms-of-use)
- [Security policy](#security-policy)

---

## Overview

The dashboard is a single Apps Script web app. An operator logs in, picks a client, picks a platform (Facebook or Instagram), and navigates analytics modules. Data comes from three sources:

- **Sheet data**: Meta exports the operator pastes into a Google Spreadsheet (content rows, follower growth, audience demographics, competitor snapshots).
- **Live Meta APIs**: Graph API for follower counts and Page Insights, Marketing API for ad accounts, all server-side via a Business **system-user token**.
- **Opt-in AI**: Anthropic Claude for ad recommendations, comment sentiment classification, goals strategy. AI is **never** invoked on page load — only when the operator clicks an explicit "Generate with Claude" button. Cost-controlled by design.

The dashboard is designed for an agency managing many client pages from one console with role-scoped access.

---

## Tech stack

- **Google Apps Script** backend (`code.gs`), served as a web app.
- **HtmlService**: `Login.html` and `Index.html` served and swapped client-side via `google.script.run`.
- **Google Sheets** as the persistence layer (one spreadsheet, one tab per client/platform/data type).
- **Meta Graph + Marketing APIs** for live engagement, follower, ad and comment data.
- **Anthropic Claude** (`claude-opus-4-7`) for opt-in AI features.
- **Vanilla JS + hand-rolled SVG** for all charts and UI. No external frontend frameworks.
- CSS custom properties for dark theme.

---

## Project structure

| File | Purpose |
|---|---|
| `code.gs` | Backend: auth, data parsing, aggregation, Meta + Anthropic API calls, every `google.script.run` endpoint. |
| `Login.html` | Login screen with username/password + theme toggle + animated wordmark. |
| `Index.html` | The dashboard SPA: sidebar, module tabs, all renderers, charts, modals. |
| `vectorial-smp` | Inline SVG brand mark used on the login screen. |
| `README.md` | This file. |

---

## Modules

The sidebar holds the platform switch (Facebook / Instagram). The top tab bar holds the module switch.

### Content

Post-level performance for the selected period, sheet-backed:

- **KPI strip**: Reach, Views, Reactions/Likes, Comments, Shares, Link Clicks/Saves, ER %. IG also surfaces Saves and Follows.
- **Strategy SMP card** (live coaching): today's recommended posting plan based on a 4-level intensity matrix (Basic / Moderat / Growth focused / Maximum growth), outperformer detection vs ER median, cadence audit (actual vs target per format), full weekly schedule, pre/post-posting checklists, format-purpose guide.
- Narrative summary card with prior-period comparison.
- Best- and worst-post cards.
- Reach-over-time line chart, engagement-mix donut, reach distribution histogram with median + percentile stats, day-of-week performance.
- Post-type performance table.
- Best-time heatmap (7 × 24).
- Topics & hashtags table.
- **Listening card** in the Topics view: live comments from Meta Graph API + sentiment classification (heuristic by default, Claude on demand).
- Top 10 posts by Reach. On Instagram: also Top 10 by Saves + a Reels duration vs reach panel.
- Posting cadence and consistency score.

### Audience

Audience health + demographics:

- **Health KPI strip**: Total Followers (live Graph API), Net Growth, MoM %, ER per follower, Quality Score with `BUN` / `MEDIU` / `SLAB` status.
- Daily follower-growth chart.
- Demographics: age × gender pyramid, top countries with flags, top cities. Parsed from a Meta Audience-demographics export.
- Active-hours heatmap.
- Cross-platform compare (Facebook ↔ Instagram side-by-side tiles).
- Organic vs Paid reach (live Page Insights API).

### Competitors

Manual biweekly benchmarking:

- Snapshot cards: you vs each competitor (followers, new follows, posts/week).
- Multi-line follower-growth chart.
- Rankings: audience size, posting cadence, growth velocity.
- Auto-insight comparing your scale / cadence / growth to the top competitor.
- Inline form appends a snapshot directly to the sheet (header-mapped, auto-creates the tab).

### Meta Ads

Live from the Meta Marketing API, no sheet involved:

- **Per-account chips** with 3-tier enrichment state: `FULL` (default, all enriched fields), blue `PARTIAL` pill (ROAS / video / funnel work but per-window attribution toggle is disabled), amber `CORE` pill (only spend / impressions / clicks). Fallback banners explain exactly what Meta rejected.
- **Core KPI strip**: Spend, Impressions, Reach, Clicks, CPM, CPC, CTR, Frequency.
- **🔎 Ad search bar** at the top of the module — type any part of an ad name, pick status filter (Active / Paused / Archived / All), click Search. Calls Meta's `/{act}/ads?filtering=[{field:'name',operator:'CONTAIN',...}]` per ad account, returns matched ads with thumbnails + 30-day insights and a deep-link to that ad in Meta Ads Manager. Manual trigger, cached 15 min per (client × query × status).
- **AI Recommendations card** with manual "✨ Generează cu Claude" trigger. Heuristic recs always available; AI recs swap in on click. Cached 1h.
- **ROAS & Attribution**: Meta ROAS + Blended ROAS side-by-side, with an attribution-window toggle (1d click / 7d click / 1d view / 7d view). Toggle is disabled on accounts in `PARTIAL` mode.
- **Video engagement card**: Hook rate (3s / impressions), Hold rate (p75 / 3s), completions, plus a 5-step funnel bar (3s → 25% → 50% → 75% → 100%).
- **Funnel-leak card**: % of `link_click` that didn't fire `landing_page_view`, with severity colouring.
- **Daily trend (Spend + CPM)**: dual SVG line charts with shared tooltip.
- **Format breakdown** (Reels / Feed / Stories / Carousel / etc.) with Spend / Impressions / Clicks / CTR / CPM / Purchases / CPA + "% of spend".
- **🎯 Analiza campaniilor**: per-campaign verdict (`✅ Performant` / `◆ Stabil` / `⚠️ Atenție` / `❌ Slab`) with 1-3 concrete recommendations grounded in that campaign's own numbers.
- **🔥 Ad fatigue** table with thumbnails, frequency, CTR, estimated wasted spend.
- **🎨 Top creative** library — same image/video reused across campaigns is grouped into one row with a verdict pill (`Scalează` / `Atenție` / `Înlocuiește` / `Performanță medie` / `Date insuficiente`). Thumbnails resolved deeply from `creative.object_story_spec` (carousel `child_attachments`, video `video_data.image_url`, dynamic `template_data.image_url`) so real previews render for every ad format.
- **💸 Budget pacing**: per-campaign actual vs target spend with verdict (`under` / `on` / `over`).
- **Top campanii** (raw list, by spend).

**3-tier enrichment fetch**: each ad account is tried with (1) full enriched fields + attribution windows, (2) enriched fields without attribution windows, (3) baseline-only as a last resort. The dominant cause of "partial" mode is a BM-level locked **Unified Attribution Setting** — fixable in Business Settings → Brand Safety → Attribution. The fallback banner surfaces Meta's verbatim error body so the operator can pinpoint the exact cause instead of guessing.

### Listening

Live Meta Graph comments on the client's own page, with sentiment:

- **Status pill**: total comments + posts scanned.
- 4-cell stats: total comments, posts analyzed, unique commenters, avg per post.
- **Sentiment bar** with positive / neutral / negative segments and source badge.
- "✨ Clasifică cu Claude" button — heuristic (RO/EN keyword dictionary) by default, AI when clicked. Cached 1h.
- Recent comments feed (top 10): sentiment-coloured left border, author, timestamp, like count, permalink to the original post.
- Top commenters chip row.

Handles Meta's **New Pages Experience** automatically by exchanging the System User token for a per-page access token (`/{page-id}?fields=access_token`).

### Goals

Monthly targets per client per metric with live pacing:

- **Summary pills**: count of goals hit / on pace / under pace / critical.
- **In-card month picker** (`<input type="month">`) to navigate months.
- **Add / edit / delete** via in-dashboard modal (root-only). One goal per metric per month.
- **Goal cards** with:
  - Metric icon in a tinted square + verdict-coloured left border.
  - Actual / Target.
  - Progress bar with an absolute marker at the expected linear-pace position.
  - Verdict pill (`Atins` / `Peste pace` / `Pe pace` / `Sub pace` / `În pericol` / `Ratat`).
  - Days remaining.
- **"✨ Strategie cu Claude"** button — opt-in. Generates per-goal recovery plays with priority, headline, action plan, single-sentence leverage. Cached 1h.

Available metrics: `reach`, `followers_delta`, `engagement_rate`, `posts_count`, `ads_roas`, `ads_spend`, `ads_purchases`, `blended_roas`, `comments`, `positive_sentiment`. Sources are pulled lazily — a month with only content goals never hits the Marketing API.

### Reports

Professional per-module CSV exports scoped to the active client + selected period. Every module the dashboard tracks has its own dedicated export with a structured multi-section CSV. All exports are manual-trigger — opening the Reports tab does nothing until you click a download button.

**Layout**
- Header strip with the active client name + the live period range.
- 7 export cards (auto-fill grid). Each card has: icon + title, 2-3 sentence description, collapsible "Ce conține" details listing the exact CSV sections it produces, gradient download button.

**Available exports**

| Card | CSV sections |
|---|---|
| **Content Performance** | Summary KPIs (with prev-period delta), Top 10 posts by reach, Performance by post type, Performance by day of week, Top hashtags |
| **Audience** | Growth summary, Daily follower growth, Age × gender demographics, Top countries, Top cities |
| **Competitors** | Snapshots (all dates), Rankings (audience / cadence / growth) |
| **Meta Ads** | Summary KPIs (incl. ROAS / Blended / hook / hold / funnel-leak), Per-ad-account with enrichment mode, Top campaigns by spend, Campaign analysis with verdict + first recommendation, Format breakdown, Ad fatigue list, Top creatives, Budget pacing, Heuristic recommendations |
| **Listening** | Summary (totals / unique commenters / avg per post), Sentiment distribution, Top commenters, Recent comments with sentiment + permalink |
| **Goals & Pacing** | Summary by verdict, Goals full table with target / actual / achieved % / expected % / pacing verdict / days remaining |
| **Full Snapshot** | All of the above stitched into one CSV with one shared header — for monthly archives or client delivery |

**CSV format**
- UTF-8 BOM prefix so Excel opens with correct encoding.
- CRLF line endings (Windows-friendly).
- 5-line standard header on every file: `# Tiny Dashboard Report / Client / Module / Period / Generated by`.
- Each section marked with `# ── SECTION NAME ──` for easy navigation.
- Filename pattern: `<client>_<module>_<since>_<until>.csv`.

**Behaviour**
- Reuses the exact same data fetchers (`getDashboardData`, `getAdsData_`, `getListeningForClient`, `getGoalsForClient`) — numbers match the dashboard.
- `requireClientAccess_` enforces client scoping; a tester user can only export their assigned client(s).
- Every export writes a `REPORT_<MODULE>_CSV` row to `_audit-log` with the client + period + row count.

### Google Ads

Soon. Placeholder module with the structure (Spend / Impressions / CTR / Conversii / CPA / ROAS) it will replicate from the Meta Ads pattern.

### Integrations

Soon. Connector hub placeholder (CRM, project management, communication, video, influencer, DAM, marketing).

---

## Architecture

### Data sources

| Data | Source | Freshness |
|---|---|---|
| Total followers (absolute) | Meta Graph API | Live, 5-min cache |
| Organic vs paid reach | Meta Page Insights API | Live, 30-min cache |
| Content + post metrics | shared `<portfolio>-db-<platform>` tab | As exported (or scheduled sync) |
| Follower daily growth | `<slug>-<platform>-fl` tab | Auto-synced (`syncFollowerGrowth`) or pasted |
| Audience demographics | `<slug>-<platform>-audience` tab | As exported |
| Competitor snapshots | `<slug>-<platform>-competitors` tab | Manual, biweekly |
| Ad accounts (insights + campaigns + ads + budgets) | Meta Marketing API | Live, 30-min cache |
| Ad search results | Meta Marketing API (`/{act}/ads` w/ name filter) | Live, 15-min cache per query |
| Page access token (NPE exchange) | Meta Graph API | 6-hour cache per page |
| Page comments | Meta Graph API (page access token) | Live, 30-min cache |
| Goals | `GOALS` Script Property | Persisted; actuals recomputed per request |
| AI recommendations (Ads / Listening / Goals) | Anthropic Claude (opt-in, button-triggered) | Cached 1h per request |
| Reports | Built on demand from the above | No separate cache (uses upstream caches) |

### Spreadsheet layout

One spreadsheet (its ID in the `MAIN_SHEET_ID` Script Property) holds every client's data.

**Content** is exported once at the Business-portfolio level into two shared tabs:

```
<portfolio>-db-fb
<portfolio>-db-ig
```

The dashboard reads the shared tab and filters rows by the active client's `fbPageId` / `igBusinessId`. There are no per-client content tabs.

**Per-client** data still uses one tab per client / platform / type:

```
<slug>-<platform>-<type>
```

- `<slug>`: from the client's `CLIENTS` entry.
- `<platform>`: `fb` or `ig`.
- `<type>`:
  - `fl`: follower daily growth (auto-synced from the API, or pasted).
  - `audience`: Meta Audience-demographics export.
  - `competitors`: biweekly competitor snapshots.

Shared tabs: `_audit-log`, `_bug-reports`.

The dashboard reads the raw portfolio export directly and maps columns by case-insensitive header name (`COL_ALIASES`) — column order is flexible. Post-type values are normalised across platforms (`video` / `IG reel` → `Reels`; `photo` / `IG image` → `Feed posts`; `IG carousel` → `Carousel`).

### AI integration model

AI features are **opt-in by design**. Default behaviour:

- All recommendations cards show **heuristic** results immediately, computed in pure JS from the existing data.
- A clearly-labelled gradient button (`✨ Generează cu Claude` / `✨ Clasifică cu Claude` / `✨ Strategie cu Claude`) sits beside each AI-capable section.
- Click the button → loading state → Anthropic API call → result swaps in.
- Result cached server-side **1 hour** per (client × period). Re-clicks within the hour reuse the cached output at zero cost.
- Source badge flips from `⚙ Heuristic` to `✨ AI · Claude` when AI mode is active.

A reload or filter change **never** triggers Claude. Cost stays predictable; the operator decides every spend.

### Caching strategy

| Cache layer | TTL | Keyed by |
|---|---|---|
| Live follower count | 5 min | client + platform |
| Page Insights (organic vs paid) | 30 min | client + platform + period |
| Ad-account fetcher | 30 min | client + period + ad accounts |
| Listening (comments) | 30 min | client + period + page id |
| Page access token (NPE) | 6 hours | page id |
| AI recommendations (Ads) | 1 hour | client + period |
| AI sentiment (Listening) | 1 hour | client + period |
| AI strategy (Goals) | 1 hour | client + month |
| Dashboard data (rows + aggregates) | 30 min | client + period + platform |

Negative caches (5 min) on API errors so a transient Meta failure doesn't spam-retry.

---

## Authentication & permissions

- **User accounts** stored in the `USERS` Script Property (JSON array). Passwords stored as salted SHA-256 hashes (iterated).
- Login = username + password. Success mints a **30-day session token** (UUID) stored in Script Properties.
- **Rate limiting**: 5 failed attempts per username per 10-minute window.
- Roles:
  - `root` — full access to all clients (`clientIds: ["*"]`), can add/edit/delete goals.
  - `tester` — scoped access (`clientIds: ["<client-id>", ...]`). Sees only listed clients. Read-only on goals.
- Backend gates every endpoint with `requireClientAccess_(token, clientId)` — even if a tester edits a payload to target another client, the backend refuses.
- Sessions are garbage-collected by `gcSessions()` (wire to a daily time-driven trigger).

To **rotate a password** or **mint a new user**, use the editor helpers:
- `createOrUpdateUser()` — mints a root user. Edit `USERNAME` / `PASSWORD` constants in the function, run it, paste the printed JSON array into `USERS`.
- `createTesterUser()` — mints a client-scoped tester. Edit `USERNAME` / `PASSWORD` / `CLIENT_ID` constants, run it, paste. The helper merges with existing users on username match — your other accounts stay intact.

---

## Setup & deployment

### 1. Apps Script project

Create an Apps Script project and add `code.gs`, `Index.html`, `Login.html`.

### 2. Script Properties

**Project Settings → Script Properties**. See [Configuration reference](#configuration-reference) for every key.

### 3. Spreadsheet

Create the data spreadsheet, put its ID in `MAIN_SHEET_ID`, configure the shared content tabs + per-client tabs following the [Spreadsheet layout](#spreadsheet-layout).

### 4. Meta API integration

See [Meta API setup](#meta-api-setup) below.

### 5. Anthropic API (optional)

See [Anthropic API setup](#anthropic-api-setup) below.

### 6. Deploy

**Deploy → New deployment → Web app**. Pick an execute-as identity and access scope appropriate for your operators. Re-deploy a **new version** after every code change.

Run `checkSetup()` once from the editor to verify required Script Properties are present.

---

## Configuration reference

### Script Properties

| Key | Required | Purpose |
|---|---|---|
| `MAIN_SHEET_ID` | yes | Spreadsheet ID holding all client tabs. |
| `PORTFOLIO` | yes | Prefix for the shared content tabs (e.g. `ttm` → `ttm-db-fb` / `ttm-db-ig`). |
| `CLIENTS` | yes | JSON array of client configs. See [schema](#clients-schema). |
| `USERS` | yes | JSON array of user accounts. See [schema](#users-schema). |
| `META_SYSTEM_TOKEN` | for live data | Meta Business system-user token (non-expiring). |
| `META_API_VERSION` | no | Graph API version override (default tracks a recent stable). |
| `GOALS` | no | JSON of monthly targets. Managed in-dashboard. See [schema](#goals-schema). |
| `REVENUE_BY_CLIENT` | for blended ROAS | JSON of monthly revenue per client. See [schema](#revenue_by_client-schema). |
| `ANTHROPIC_API_KEY` | for AI features | Anthropic API key (enables the AI buttons). |
| `ADMIN_EMAIL` | no | Recipient for bug-report emails. |
| `BRAND_NAME`, `BRAND_TITLE`, `BRAND_SUBTITLE` | no | Branding strings. |
| `CONTACT_WHATSAPP`, `CONTACT_LINKEDIN` | no | Brand contact links shown in the topbar. |
| `sessions`, `loginFails` | auto | Runtime state, not set by hand. |

### CLIENTS schema

JSON array of client configs:

```json
[
  {
    "id": "avaten",
    "name": "Avaten",
    "slug": "avaten",
    "platform": "fb",
    "pageId": "483994054806445",
    "fbPageId": "483994054806445",
    "igBusinessId": "17841472163657278",
    "adAccountIds": ["act_1234567890"],
    "whatsapp": "https://wa.me/...",
    "linkedin": "https://www.linkedin.com/..."
  }
]
```

- `id`: stable internal identifier (used in URLs, audit logs, GOALS / REVENUE_BY_CLIENT keys).
- `name`: display name in the picker.
- `slug`: drives tab names (`<slug>-fb-fl` etc).
- `platform`: default platform when the client is first selected.
- `pageId`: the FB Page ID used for live Graph calls (Listening, Insights). Falls back to `fbPageId` / `igPageId`.
- `fbPageId` / `igBusinessId`: optional. Enable live Graph data when present.
- `adAccountIds`: optional array of `act_<id>` strings for the Meta Ads module.
- `whatsapp` / `linkedin`: optional contact links shown on the client picker.

### USERS schema

```json
[
  {
    "username": "admin",
    "salt": "<random hex 16 bytes>",
    "hash": "<iterated SHA-256>",
    "role": "root",
    "clientIds": ["*"]
  },
  {
    "username": "ttm-tester",
    "salt": "...",
    "hash": "...",
    "role": "tester",
    "clientIds": ["ttm"]
  }
]
```

- `clientIds: ["*"]` = unrestricted.
- `clientIds: ["a", "b"]` = scoped to those clients only.

### GOALS schema

```json
{
  "avaten": {
    "2026-05": [
      {
        "id": "<uuid>",
        "metric": "ads_roas",
        "target": 2.5,
        "label": "ROAS Meta",
        "createdAt": "2026-05-01T08:32:14.123Z",
        "createdBy": "admin"
      }
    ]
  }
}
```

Managed in-dashboard via the Goals tab. Direct JSON editing is supported but not necessary.

### REVENUE_BY_CLIENT schema

For Blended ROAS:

```json
{
  "avaten": { "2026-04": 50000, "2026-05": 62000 },
  "noir":   { "2026-04": 8000,  "2026-05": 9200 }
}
```

Partial-month periods are pro-rated (revenue × days-overlapping-month / days-in-month).

---

## Editor helper functions

Run these from the Apps Script editor (Run dropdown):

| Function | Purpose |
|---|---|
| `checkSetup()` | Verify required Script Properties and spreadsheet access. |
| `createOrUpdateUser()` | Mint or rotate a `root` user (full access). Edit constants inside the function, run, paste printed JSON. |
| `createTesterUser()` | Mint or rotate a client-scoped `tester` user. Edit constants, run, paste. |
| `setUserPassword_(username, plaintext, role, clientIds)` | Lower-level: generate the hash + entry for any user shape. |
| `listAdAccounts()` | Print all Meta Ad Accounts visible to the System User. |
| `testMetaPage()` | Hardcode a `PAGE_ID`, run, see the raw Graph API response. |
| `testMetaConnection(clientId)` | Log a client's Meta IDs and live follower counts. |
| `syncFollowerGrowth()` | Pull follower data from Meta Insights and write to each client's `-fl` tab. |
| `installFollowerSyncTrigger()` | Wire `syncFollowerGrowth` to a daily time-driven trigger. |
| `gcSessions()` | Purge expired session tokens (wire to a daily trigger). |

---

## Meta API setup

The dashboard uses **one System User token** to access many pages + ad accounts.

### 1. Meta App

Create an app at **developers.facebook.com**.

### 2. System User

**Business Settings → Users → System Users → Add**. Give it a name like `dashboard-bot`.

### 3. Assign assets

For each client, assign their **Pages** and **Ad Accounts** to the System User:
- **Business Settings → Accounts → Pages → [page] → Add People → System User → Full Control**
- **Business Settings → Accounts → Ad Accounts → [account] → Add People → System User → Analyst (or higher)**

### 4. Generate token

**Business Settings → Users → System Users → [user] → Generate New Token**:

- App: your Meta App
- Expiration: **Never**
- Scopes (tick all):
  - `pages_show_list`
  - `pages_read_engagement`
  - `pages_read_user_content` *(required for Listening)*
  - `read_insights`
  - `ads_read`
  - `instagram_basic`
  - `instagram_manage_insights`
  - `business_management` (optional, useful for asset discovery)

Copy the token → paste into **Script Properties → META_SYSTEM_TOKEN**.

### 5. Verify

- `testMetaConnection('<clientId>')` — confirms live follower counts work
- `listAdAccounts()` — confirms ad-account visibility for the Ads module
- Open Listening in the dashboard — confirms `pages_read_user_content` is active

### Common errors

| Error | Cause | Fix |
|---|---|---|
| `(#190) Invalid OAuth access token` | Token expired/revoked | Regenerate System User token |
| `(#10) Application does not have permission` | App in dev mode + page in different Business | Submit for App Review or move page to your BM |
| `error_subcode: 2069032` | New Pages Experience | Handled automatically: dashboard exchanges System User token for a page access token via `/{page-id}?fields=access_token` |

---

## Anthropic API setup

AI features are entirely optional. Without an API key the dashboard runs in heuristic mode at zero cost.

### 1. Get a key

**console.anthropic.com → Settings → API Keys → Create Key**.

### 2. Add to Script Properties

**Project Settings → Script Properties → ANTHROPIC_API_KEY** → paste → Save.

### 3. Use

The AI buttons appear immediately:
- Meta Ads → Recomandări card → **✨ Generează cu Claude**
- Content → Listening → **✨ Clasifică cu Claude**
- Goals → **✨ Strategie cu Claude**

Each click is one Anthropic API request. Results cached 1 hour per (client × period).

### Cost ballpark

Per click (uncached):
- Ads recs: ~1.5k input / ~600 output tokens (~$0.02)
- Listening sentiment (50 comments): ~1k input / ~400 output tokens (~$0.01)
- Goals strategy: ~1k input / ~800 output tokens (~$0.02)

Repeated clicks within the cache window are free.

---

## Audit logging

Every backend operation that touches data or AI writes a row to the `_audit-log` tab:

| Action | When |
|---|---|
| `LOGIN`, `LOGOUT` | Auth state changes |
| `CONTENT_FETCH`, `AUDIENCE_FETCH`, `COMPETITORS_FETCH` | Module data loads |
| `ADS_FETCH` | Ads module data loads |
| `ADS_SEARCH` | Ad-name search across active / paused / archived ads |
| `LISTEN_FETCH` | Listening data loads |
| `ADS_AI_RECS`, `LISTEN_AI_SENTIMENT`, `GOALS_AI_STRATEGY` | Opt-in AI buttons |
| `GOALS_WRITE`, `GOALS_DELETE` | Goal mutations |
| `REPORT_CONTENT_CSV`, `REPORT_AUDIENCE_CSV`, `REPORT_COMPETITORS_CSV`, `REPORT_ADS_CSV`, `REPORT_LISTENING_CSV`, `REPORT_GOALS_CSV`, `REPORT_FULL_CSV` | Per-module CSV exports |
| `COMPETITOR_ADD` | Competitor snapshot writes |
| `BUG_REPORT` | Bug-report submissions |
| `UI_PERIOD_CUSTOM`, `UI_CLIENT_SWITCH` | Operator navigation events |

Each row carries: timestamp, session fingerprint, username, role, action, client, platform, period, details, status.

---

## Roadmap

- **Google Ads module**: structure mirrors Meta Ads (KPIs, ROAS, campaign analysis, AI recs). Requires per-client Google Ads Customer ID + MCC access.
- **PDF / HTML reports**: complement the CSV exports with branded printable reports (cover page, charts, narrative). Wires into the existing Reports module.
- **Email digests**: scheduled per-client weekly / monthly snapshot delivered via email.
- **Audience module integration into Goals**: wire `followers_delta` to read live from the audience tap.
- **Goal templates**: copy last month's goals forward + library of "starter packs" per client size.
- **Historical goals view**: per-metric performance vs target trended across months.
- **Alerts**: scheduled watcher for follower drops, viral posts, fatigue spikes, goal-pacing critical thresholds.
- **Multi-client portfolio overview**: rollup ranking all clients by growth / engagement / health.
- **Additional platforms**: TikTok, YouTube, LinkedIn.
- **Fake or inactive follower detection**: requires a paid third-party provider (Meta does not expose per-follower data).

---

## Author

This project is created, developed and maintained by **Batagui Mihai Flavian** (`mb-dl1`).

- LinkedIn: https://www.linkedin.com/in/bataguimihaiflavian/
- Support development: https://buymeacoffee.com/supportsmp

For questions, access requests, or to report a security issue, contact the author directly.

---

## Copyright

Copyright (c) 2026 Batagui Mihai Flavian (`mb-dl1`). All rights reserved.

This software, its source code, design and documentation are the intellectual property of Batagui Mihai Flavian. No part of this project may be copied, reproduced, distributed, modified, sublicensed or used to create derivative works, in whole or in part, without the prior express written permission of the author.

---

## Terms of use

- This software is **proprietary**. It is provided for use by authorized operators only.
- Access is granted at the sole discretion of the author and may be revoked at any time.
- Unauthorized copying, distribution, modification, reverse engineering or use of this software, in whole or in part, is strictly prohibited.
- The dashboard processes third-party social media data from Meta (Facebook and Instagram) and may send compact analytics snapshots to Anthropic when the operator explicitly opts in. Operators are responsible for complying with Meta's Platform Terms and Developer Policies, Anthropic's Usage Policies, and applicable data-protection law (for example the GDPR) when handling client and audience data.
- The software is provided "as is", without warranty of any kind, express or implied. The author accepts no liability for any loss or damage arising from its use, including data loss, service interruption, or reliance on the analytics it presents.
- Continued use of the dashboard constitutes acceptance of these terms.

---

## Security policy

- **Secrets** (Meta system-user token, Anthropic API key, password hashes) must live only in Apps Script Script Properties. They must never be committed to source control, pasted into chats, or shared in plain text.
- **Passwords** are stored exclusively as salted, iterated SHA-256 hashes. Plaintext passwords are never persisted.
- **Session tokens** are 30-day UUIDs. Expired tokens are purged by `gcSessions()`.
- **Login** is rate-limited to 5 failed attempts per username per 10-minute window.
- **Client scoping**: every backend endpoint enforces the session's `clientIds` allowlist via `requireClientAccess_`. A tester account cannot read another client's data even by crafting a custom payload.
- **Meta integration** uses a least-privilege Business System User token with read-only scopes.
- **Anthropic integration** sends only compact analytical snapshots (totals + top-N) — never raw audience PII. Comments sent for sentiment classification are limited to publicly visible page comments.
- Access tokens that are ever exposed must be treated as compromised: rotate immediately via Business Settings → System Users → Generate New Token, and Anthropic Console → API Keys → Revoke.
- **Reporting a vulnerability**: report any suspected vulnerability privately to the author (see [Author](#author)). Do not open a public issue for security matters. Please allow reasonable time for a fix before any disclosure.
