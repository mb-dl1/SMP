# Social Media Dashboard

A multi-client, multi-platform social media analytics platform built on **Google Apps Script**. It turns raw Meta (Facebook and Instagram) exports, together with live Graph API data, into an operator-facing analytics console for content performance, audience health, and competitor benchmarking.

---

## Table of contents

- [Overview](#overview)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Features](#features)
  - [Authentication](#authentication)
  - [Modules](#modules)
- [Architecture](#architecture)
  - [Data model: live vs sheet](#data-model-live-vs-sheet)
  - [Spreadsheet layout and tab naming](#spreadsheet-layout-and-tab-naming)
  - [QUERY formulas](#query-formulas)
- [Setup and deployment](#setup-and-deployment)
- [Configuration reference](#configuration-reference)
- [Editor helper functions](#editor-helper-functions)
- [Roadmap](#roadmap)
- [Changelog](#changelog)
- [Author](#author)
- [Copyright](#copyright)
- [Terms of use](#terms-of-use)
- [Security policy](#security-policy)

---

## Overview

The dashboard is a single Apps Script web app. An operator logs in, picks a client, picks a platform (Facebook or Instagram), and navigates analytics modules. Data comes from two sources:

- **Sheet data**: Meta exports the operator pastes into a Google Spreadsheet (content, follower growth, audience demographics, competitor snapshots).
- **Live data**: the Meta Graph API, called server-side for genuinely live numbers (current follower counts, organic vs paid reach).

It is designed for an agency managing many client pages from one console.

---

## Tech stack

- **Google Apps Script** for the backend (`code.gs`), served as a web app.
- **HtmlService**: `Login.html` and `Index.html` are served and swapped client-side via `google.script.run`.
- **Google Sheets** as the data layer (one spreadsheet, one tab per client, platform and data type).
- **Meta Graph API** for live follower counts and Page Insights, via a Business **system-user token**.
- No external frontend frameworks. Vanilla JS, hand-rolled SVG charts, CSS custom properties for theming (dark and light).

---

## Project structure

| File | Purpose |
|---|---|
| `code.gs` | Backend: auth, data parsing, aggregation, Meta API calls, all `google.script.run` endpoints. |
| `Login.html` | Login screen: username and password, session-token resume, theme toggle. |
| `Index.html` | The dashboard SPA: sidebar, module tabs, all renderers and charts. |
| `vectorial-smp` | Inline SVG wordmark used on the login screen. |
| `README.md` | This file. |

---

## Features

### Authentication

- **User accounts** are defined in the `USERS` constant in `code.gs`. Passwords are stored as SHA-256 hex hashes.
- Login takes a **username and password**. On success the backend mints a **30-day session token** (UUID) stored in Script Properties.
- **Rate limiting**: 5 failed attempts per username per 10-minute window.
- Roles: `root` (full access). All current accounts share the `root` scope.
- Sessions are garbage-collected by `gcSessions()` (wire it to a daily time-driven trigger).
- To rotate a password, run `setUserPassword_('username', 'newPassword')` in the editor, copy the printed hash into `USERS`, and redeploy.

### Modules

The sidebar switches **platform** (Facebook or Instagram). The module tabs switch **view**.

#### Content
Post-level performance for the selected period:
- KPI strip (Reach, Views, Reactions or Likes, Comments, Shares, Link Clicks or Saves, Engagement Rate; plus Saves and Follows on Instagram).
- Narrative summary card with prior-period comparison.
- Best and worst post cards.
- Reach-over-time line chart, engagement-mix donut, reach distribution histogram (with median and percentile stats), day-of-week performance.
- Post-type performance table.
- Best-time-to-post heatmap (7 by 24).
- Topics and hashtags mining.
- Top 10 posts by reach. On Instagram: also **Top 10 by Saves** and a **Reels duration vs reach** panel.
- Posting cadence and consistency score.

#### Audience
Audience health and demographics:
- **Health KPI strip**: Total Followers (live via Graph API), Net Growth, Month-over-Month percent, Engagement Rate per follower, Quality Score (0 to 100 with BUN, MEDIU or SLAB status).
- Daily follower-growth chart.
- Demographics: age by gender pyramid, top countries (with flags), top cities. Parsed from a Meta "Audience demographics" export.
- Active-hours heatmap.
- **Cross-platform compare**: side-by-side per-platform follower and growth tiles.
- **Calitate audienta**: Organic vs Paid reach (live, Page Insights API). Sentiment and fake-follower detection are placeholders pending an LLM or external provider.

#### Competitors
Manual biweekly benchmarking (no third-party API):
- Snapshot cards: you vs each competitor (followers, new follows, posts per week).
- Multi-line follower-growth chart.
- Rankings: audience size, posting frequency, growth velocity.
- Auto-insight comparing your scale, cadence and growth to the top competitor.
- Inline form to append a competitor snapshot directly to the sheet.

#### Reports
CSV export of the current data, plus forward-looking "coming soon" report cards.

#### Ads, Goals, Integrations
Placeholder modules. See [Roadmap](#roadmap).

---

## Architecture

### Data model: live vs sheet

| Data | Source | Freshness |
|---|---|---|
| Total followers (absolute) | Meta Graph API | Live (5-minute cache) |
| Organic vs paid reach | Meta Page Insights API | Live (30-minute cache) |
| Content and post metrics | shared `<portfolio>-db-<platform>` tab | As exported |
| Follower daily growth | `<slug>-<platform>-fl` tab | Auto-synced or as exported |
| Audience demographics | `<slug>-<platform>-audience` (or `-fl`) tab | As exported |
| Competitor snapshots | `<slug>-<platform>-competitors` tab | Manual, biweekly |

The long-term plan is a scheduled Apps Script trigger that auto-populates the sheet tabs from the Graph API, so the sheets become an auto-synced cache and historical archive rather than a manual paste target. See [Roadmap](#roadmap).

### Spreadsheet layout and tab naming

One spreadsheet (its ID in the `MAIN_SHEET_ID` script property) holds every client's data.

**Content** is exported once at the Business-portfolio level into two shared tabs:

```
<portfolio>-db-fb
<portfolio>-db-ig
```

- `<portfolio>`: the `PORTFOLIO` script property (default `ttm`).
- Each tab is the raw Meta content export for every page in the portfolio. Rows are told apart by a **Page ID** column (Facebook) or **Account ID** column (Instagram).
- The dashboard reads the shared tab and filters rows by the active client's `fbPageId` / `igBusinessId`. There are no per-client content tabs.

**Per-client** data still uses one tab per client, platform and type:

```
<slug>-<platform>-<type>
```

- `<slug>`: the client's `slug` from the `CLIENTS` config.
- `<platform>`: `fb` or `ig`.
- `<type>`:
  - `fl`: follower daily growth (auto-synced from the API, or pasted).
  - `audience`: Meta "Audience demographics" export.
  - `competitors`: biweekly competitor snapshots.

Shared tabs: `_audit-log`, `_bug-reports`.

### Content columns

The dashboard reads the raw portfolio export directly and maps columns by case-insensitive header name (`COL_ALIASES`), so column order is flexible. Key columns it looks for: `Page ID` / `Account ID`, `Page name` / `Account username`, `Publish time`, `Post type`, `Description`, `Reach`, `Views`, `Reactions` / `Likes`, `Comments`, `Shares`, `Link Clicks`, `Saves`, `Follows`, `Duration (sec)`, `Permalink`.

Post-type values are normalised (`video`, `videos`, `IG reel` map to `Reels`; `photo`, `IG image` map to `Feed posts`; `IG carousel` maps to `Carousel`).

---

## Setup and deployment

### 1. Apps Script project
Create an Apps Script project and add `code.gs`, `Index.html`, `Login.html`.

### 2. Script Properties
Project Settings, then Script Properties. See [Configuration reference](#configuration-reference) for every key.

### 3. Spreadsheet
Create the data spreadsheet, put its ID in `MAIN_SHEET_ID`, and add per-client tabs following the [naming convention](#spreadsheet-layout-and-tab-naming).

### 4. Meta Graph API integration (live followers)
1. Create a Meta app at developers.facebook.com.
2. In Meta Business Settings, then System users, create a system user, assign the client Pages to it, and Generate token (app set to your Meta app, expiration set to Never, scopes: `pages_show_list`, `pages_read_engagement`, `read_insights`, `instagram_basic`, `instagram_manage_insights`).
3. Store that token in the `META_SYSTEM_TOKEN` script property.
4. Add each client's `fbPageId` and `igBusinessId` to the `CLIENTS` config.
5. Verify with `testMetaPage()` (edit the hardcoded `PAGE_ID`) or `testMetaConnection('<clientId>')`.

### 5. Deploy
Deploy, then New deployment, then Web app. Re-deploy a **new version** after every code change for it to take effect.

Run `checkSetup()` once from the editor to verify required properties are present.

---

## Configuration reference

### Script Properties

| Key | Purpose |
|---|---|
| `MAIN_SHEET_ID` | ID of the spreadsheet holding all client tabs. |
| `PORTFOLIO` | Prefix for the shared content tabs (default `ttm`, giving `ttm-db-fb` / `ttm-db-ig`). |
| `CLIENTS` | JSON array of client configs (see below). |
| `META_SYSTEM_TOKEN` | Meta Business system-user token (non-expiring). |
| `ADMIN_EMAIL` | Recipient for bug-report emails. |
| `BRAND_NAME`, `BRAND_TITLE`, `BRAND_SUBTITLE` | Branding strings. |
| `CONTACT_WHATSAPP`, `CONTACT_LINKEDIN` | Brand contact links shown in the topbar. |
| `ROOT_PW_HASH`, `GUEST_PW_HASH` | Legacy, superseded by the `USERS` constant. |
| `sessions`, `loginFails` | Runtime state, not set by hand. |

### CLIENTS

`CLIENTS` is a JSON array. Each entry:

```json
{
  "id": "avaten",
  "name": "Avaten",
  "slug": "avaten",
  "fbPageId": "483994054806445",
  "igBusinessId": "17841472163657278"
}
```

- `id`: stable internal identifier.
- `name`: display name in the picker.
- `slug`: drives tab names (`<slug>-fb-qr` and so on).
- `fbPageId`, `igBusinessId`: optional. They enable live Graph API data when present.

### Users

Defined in the `USERS` constant in `code.gs` as `{ username, hash (SHA-256), role }`.

---

## Editor helper functions

Run these from the Apps Script editor (the Run button passes no arguments, so use the no-argument variants or hardcode values):

| Function | Purpose |
|---|---|
| `checkSetup()` | Verify required script properties and spreadsheet access. |
| `setUserPassword_(username, plaintext)` | Print the SHA-256 hash for a new password. |
| `testMetaPage()` | Hardcode a `PAGE_ID`, run, and see the raw Graph API response. |
| `testMetaConnection(clientId)` | Log a client's Meta IDs and live follower counts. |
| `gcSessions()` | Purge expired session tokens (wire to a daily trigger). |

---

## Roadmap

- **Scheduled Graph API sync**: follower growth is done (see Changelog). Next phases: demographics (`-audience` tab), then content (`-qr` tab).
- **Automated client reports**: scheduled per-client PDF/HTML report emailed monthly.
- **Agency portfolio overview**: multi-client rollup ranking all clients by growth, engagement and health.
- **Alerts and anomaly detection**: scheduled watcher for follower drops, viral posts, ER thresholds.
- **Ads module**: needs the Meta Marketing API (`ads_read` scope plus a per-client Ad Account ID).
- **Goals module**: target-setting and pacing.
- **Integrations module**: connector hub.
- **Sentiment analysis**: comment-text sentiment, pending an LLM integration.
- **Fake or inactive follower detection**: requires a paid third-party provider (Meta does not expose per-follower data).
- Additional platforms: TikTok, YouTube, LinkedIn.

---

## Changelog

Most recent first. This section is maintained alongside feature changes.

### Shared portfolio content model
- Content moved from 27 per-client `qr` tabs to two shared portfolio-wide raw-export tabs (`<portfolio>-db-fb`, `<portfolio>-db-ig`).
- The dashboard reads the shared tab and filters rows by the client's Page ID (`getContentRows_`), reading the raw export columns directly via `COL_ALIASES`.
- Per-client `db` and `qr` tabs are no longer used; `fl`, `audience` and `competitors` stay per-client.
- New `PORTFOLIO` script property; `findClient_` exposes an optional `igExportId` for when the IG export's Account ID differs from the Graph API id.

### Scheduled sync (Phase 1: follower growth)
- `syncFollowerGrowth()` pulls follower data from the Meta Insights API and writes it into each client's `-fl` tab, replacing manual exports.
- Facebook uses `page_fan_adds` minus `page_fan_removes` for net daily follows; Instagram uses the `follower_count` daily metric.
- The writer merges with existing single-block rows (API data wins per date) so manual history is preserved, and refuses to overwrite a multi-country-format tab.
- `installFollowerSyncTrigger()` wires a daily trigger; `testFollowerSyncProbe()` verifies the metrics before enabling it.

### Documentation
- Added this README, with author credit, copyright, terms of use and security policy.

### Meta Graph API integration
- Live follower counts via the Graph API (`getLiveFollowers_`), 5-minute cache, with `fbPageId` and `igBusinessId` per client.
- Organic vs Paid reach in the Audience module via the Page Insights API (`getOrganicPaidReach_`).
- `getCrossPlatformAudience` endpoint for the side-by-side platform card.
- Editor helpers `testMetaPage()` and `testMetaConnection()`.
- Client picker: removed avatar and icon, cards show name and platform chips only.

### Audience module
- Full rebuild: health KPI strip (total followers, net growth, MoM percent, ER per follower, quality score), demographics, active hours, cross-platform compare, organic and paid.
- Dedicated `<slug>-<platform>-audience` tab support, with fallback to demographics embedded in the `fl` tab.
- Quality score with BUN, MEDIU or SLAB status, plus a live-followers source pill.

### Competitors module
- Per-platform biweekly benchmarking from a `<slug>-<platform>-competitors` tab.
- Snapshot cards, multi-line growth chart, rankings (audience, cadence, growth velocity), auto-insight.
- Inline add-snapshot form that appends rows straight to the sheet (header-mapped, tab auto-created).
- Always-visible help panel, live-from-sheet refresh.

### Instagram support
- Per-platform tab detection, sidebar Facebook and Instagram switcher.
- IG-specific KPIs (Saves, Follows), engagement-mix re-tuned for IG, Reels duration analysis, Top 10 by Saves.
- Post-type label normalisation across platforms.

### Authentication
- Replaced role-pill and shared-password login with username and password user accounts.
- 30-day session tokens, per-username rate limiting, working logout.

### Content module
- Smart prior-period comparison, narrative summary, best and worst posts, day-of-week, cadence and consistency score.
- Engagement-mix donut, reach distribution with median and percentile stats, post-type performance, hashtag mining, best-time heatmap.

### Platform and foundation
- Single-spreadsheet, per-client-tab data model.
- Multi-client picker landing screen, module tabs.
- Range calendar with dual-month picker and presets.
- Bug-report flow, DB status pill, dark and light theme.
- Login screen redesign with animated wordmark.
- Typography: em and en dashes purged in favour of plain hyphens.

---

## Author

This project is created, developed and maintained by **Batagui Mihai Flavian** (`mb-dl1`).

- LinkedIn: https://www.linkedin.com/in/bataguimihaiflavian/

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
- The dashboard processes third-party social media data from Meta (Facebook and Instagram). Operators are responsible for complying with Meta's Platform Terms and Developer Policies, and with applicable data-protection law (for example the GDPR) when handling client and audience data.
- The software is provided "as is", without warranty of any kind, express or implied. The author accepts no liability for any loss or damage arising from its use, including data loss, service interruption, or reliance on the analytics it presents.
- Continued use of the dashboard constitutes acceptance of these terms.

---

## Security policy

- **Secrets** (the Meta system-user token, the Meta app secret, password hashes) must live only in Apps Script Script Properties. They must never be committed to source control, pasted into chats, or shared in plain text.
- **Passwords** are stored exclusively as SHA-256 hashes. Plaintext passwords are never persisted.
- **Session tokens** are 30-day UUIDs. Expired tokens are purged by `gcSessions()`.
- **Login** is rate-limited to 5 failed attempts per username per 10-minute window.
- The **Meta integration** uses a least-privilege Business system-user token with read-only scopes.
- Access tokens that are ever exposed must be treated as compromised: rotate the Meta app secret, revoke the app, and regenerate the system-user token immediately.
- **Reporting a vulnerability**: report any suspected vulnerability privately to the author (see [Author](#author)). Do not open a public issue for security matters. Please allow reasonable time for a fix before any disclosure.
