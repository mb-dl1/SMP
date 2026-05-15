# Social Media Dashboard

A multi-client, multi-platform social media analytics dashboard built on **Google Apps Script**. It turns raw Meta (Facebook / Instagram) exports — plus live Graph API data — into an operator-facing analytics console covering content performance, audience health, and competitor benchmarking.

---

## Table of contents

- [Overview](#overview)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Features](#features)
  - [Authentication](#authentication)
  - [Modules](#modules)
- [Architecture](#architecture)
  - [Data model — live vs sheet](#data-model--live-vs-sheet)
  - [Spreadsheet layout & tab naming](#spreadsheet-layout--tab-naming)
  - [QUERY formulas](#query-formulas)
- [Setup & deployment](#setup--deployment)
- [Configuration reference](#configuration-reference)
- [Editor helper functions](#editor-helper-functions)
- [Roadmap](#roadmap)
- [Changelog](#changelog)

---

## Overview

The dashboard is a single Apps Script web app. An operator logs in, picks a client, picks a platform (Facebook or Instagram), and navigates analytics modules. Data comes from two sources:

- **Sheet data** — Meta exports the operator pastes into a Google Spreadsheet (content, follower growth, audience demographics, competitor snapshots).
- **Live data** — the Meta Graph API, called server-side for genuinely live numbers (current follower counts, organic vs paid reach).

It is designed for an agency managing many client pages from one console.

---

## Tech stack

- **Google Apps Script** — backend (`code.gs`), served as a web app.
- **HtmlService** — `Login.html` and `Index.html` are served and swapped client-side via `google.script.run`.
- **Google Sheets** — the data layer (one spreadsheet, one tab per client/platform/data-type).
- **Meta Graph API** — live follower counts and Page Insights, via a Business **system-user token**.
- No external frontend frameworks — vanilla JS, hand-rolled SVG charts, CSS custom properties for theming (dark/light).

---

## Project structure

| File | Purpose |
|---|---|
| `code.gs` | Backend: auth, data parsing, aggregation, Meta API calls, all `google.script.run` endpoints. |
| `Login.html` | Login screen — username/password, session-token resume, theme toggle. |
| `Index.html` | The dashboard SPA — sidebar, module tabs, all renderers and charts. |
| `vectorial-smp` | Inline SVG wordmark used on the login screen. |
| `README.md` | This file. |

---

## Features

### Authentication

- **User accounts** are defined in the `USERS` constant in `code.gs`. Passwords are stored as SHA-256 hex hashes.
- Login takes a **username + password**; on success the backend mints a **30-day session token** (UUID) stored in Script Properties.
- **Rate limiting**: 5 failed attempts per username per 10-minute window.
- Roles: `root` (full access). All current accounts share the `root` scope.
- Sessions are garbage-collected by `gcSessions()` (wire it to a daily time-driven trigger).
- To rotate a password: run `setUserPassword_('username', 'newPassword')` in the editor, copy the printed hash into `USERS`, redeploy.

### Modules

The sidebar switches **platform** (Facebook / Instagram); the module tabs switch **view**.

#### Content
Post-level performance for the selected period:
- KPI strip (Reach, Views, Reactions/Likes, Comments, Shares, Link Clicks / Saves, Engagement Rate; +Saves/Follows on Instagram).
- Narrative summary card with prior-period comparison.
- Best / worst post cards.
- Reach-over-time line chart, engagement-mix donut, reach distribution histogram (with median/percentile stats), day-of-week performance.
- Post-type performance table.
- Best-time-to-post heatmap (7×24).
- Topics & hashtags mining.
- Top 10 posts by reach. On Instagram: also **Top 10 by Saves** and a **Reels duration-vs-reach** panel.
- Posting cadence / consistency score.

#### Audience
Audience health and demographics:
- **Health KPI strip** — Total Followers (live via Graph API), Net Growth, Month-over-Month %, Engagement Rate per follower, Quality Score (0-100 with BUN/MEDIU/SLAB status).
- Daily follower-growth chart.
- Demographics — age × gender pyramid, top countries (with flags), top cities. Parsed from a Meta "Audience demographics" export.
- Active-hours heatmap.
- **Cross-platform compare** — side-by-side per-platform follower / growth tiles.
- **Calitate audiență** — Organic vs Paid reach (live, Page Insights API). Sentiment and fake-follower detection are placeholders pending an LLM / external provider.

#### Competitors
Manual biweekly benchmarking (no third-party API):
- Snapshot cards — you vs each competitor (followers, new follows, posts/week).
- Multi-line follower-growth chart.
- Rankings — audience size, posting frequency, growth velocity.
- Auto-insight comparing your scale/cadence/growth to the top competitor.
- Inline form to append a competitor snapshot directly to the sheet.

#### Reports
CSV export of the current data, plus forward-looking "coming soon" report cards.

#### Ads / Goals / Integrations
Placeholder modules — see [Roadmap](#roadmap).

---

## Architecture

### Data model — live vs sheet

| Data | Source | Freshness |
|---|---|---|
| Total followers (absolute) | Meta Graph API | Live (5-min cache) |
| Organic vs paid reach | Meta Page Insights API | Live (30-min cache) |
| Content / post metrics | `…-qr` sheet tab | As exported |
| Follower daily growth | `…-fl` sheet tab | As exported |
| Audience demographics | `…-audience` (or `…-fl`) tab | As exported |
| Competitor snapshots | `…-competitors` tab | Manual, biweekly |

The long-term plan is a scheduled Apps Script trigger that auto-populates the sheet tabs from the Graph API, so the sheets become an auto-synced cache + historical archive rather than a manual paste target. See [Roadmap](#roadmap).

### Spreadsheet layout & tab naming

One spreadsheet (its ID in the `MAIN_SHEET_ID` script property) holds every client's data. Tabs follow:

```
<slug>-<platform>-<type>
```

- `<slug>` — the client's `slug` from the `CLIENTS` config.
- `<platform>` — `fb` or `ig`.
- `<type>`:
  - `db` — raw Meta export (pasted by the operator).
  - `qr` — a `QUERY()` view of `db` the dashboard reads for content.
  - `fl` — follower daily growth (and optionally demographics blocks).
  - `audience` — Meta "Audience demographics" export.
  - `competitors` — biweekly competitor snapshots.

Example for client `riverside`: `riverside-fb-db`, `riverside-fb-qr`, `riverside-fb-fl`, `riverside-fb-audience`, `riverside-fb-competitors`, and the `ig` equivalents.

Shared tabs: `_audit-log`, `_bug-reports`.

### QUERY formulas

The `qr` tab is a live `QUERY()` over the raw `db` tab.

**Facebook** (`<slug>-fb-qr`):
```
=QUERY('<slug>-fb-db'!A:AF, "SELECT G, C, L, D, S, R, U, V, W, Y, I WHERE G IS NOT NULL AND S > 0 ORDER BY G DESC LABEL G 'Date', C 'Page', L 'Post type', D 'Description', S 'Reach', R 'Views', U 'Reactions', V 'Comments', W 'Shares', Y 'Link clicks', I 'Permalink'", 1)
```

**Instagram** (`<slug>-ig-qr`):
```
=QUERY('<slug>-ig-db'!A:R, "SELECT G, C, I, E, M, L, N, Q, O, R, P, F, H WHERE G IS NOT NULL AND M > 0 ORDER BY G DESC LABEL G 'Date', C 'Page', I 'Post type', E 'Description', M 'Reach', L 'Views', N 'Likes', Q 'Comments', O 'Shares', R 'Saves', P 'Follows', F 'Duration', H 'Permalink'", 1)
```

The backend reads the `qr` headers by case-insensitive aliases, so column order is flexible. Post-type values are normalised (`video`/`videos`/`IG reel` → `Reels`, `photo`/`IG image` → `Feed posts`, `IG carousel` → `Carousel`).

---

## Setup & deployment

### 1. Apps Script project
Create an Apps Script project; add `code.gs`, `Index.html`, `Login.html`.

### 2. Script Properties
Project Settings → Script Properties. See [Configuration reference](#configuration-reference) for every key.

### 3. Spreadsheet
Create the data spreadsheet, put its ID in `MAIN_SHEET_ID`, and add per-client tabs following the [naming convention](#spreadsheet-layout--tab-naming).

### 4. Meta Graph API integration (live followers)
1. Create a Meta app at developers.facebook.com.
2. In Meta **Business Settings → System users**, create a system user, assign the client Pages to it, and **Generate token** (app = your Meta app, expiration = Never, scopes: `pages_show_list`, `pages_read_engagement`, `read_insights`, `instagram_basic`, `instagram_manage_insights`).
3. Store that token in the `META_SYSTEM_TOKEN` script property.
4. Add each client's `fbPageId` and `igBusinessId` to the `CLIENTS` config.
5. Verify with `testMetaPage()` (edit the hardcoded `PAGE_ID`) or `testMetaConnection('<clientId>')`.

### 5. Deploy
Deploy → New deployment → Web app. Re-deploy a **new version** after every code change for it to take effect.

Run `checkSetup()` once from the editor to verify required properties are present.

---

## Configuration reference

### Script Properties

| Key | Purpose |
|---|---|
| `MAIN_SHEET_ID` | ID of the spreadsheet holding all client tabs. |
| `CLIENTS` | JSON array of client configs (see below). |
| `META_SYSTEM_TOKEN` | Meta Business system-user token (non-expiring). |
| `ADMIN_EMAIL` | Recipient for bug-report emails. |
| `BRAND_NAME` / `BRAND_TITLE` / `BRAND_SUBTITLE` | Branding strings. |
| `CONTACT_WHATSAPP` / `CONTACT_LINKEDIN` | Brand contact links shown in the topbar. |
| `ROOT_PW_HASH` / `GUEST_PW_HASH` | Legacy — superseded by the `USERS` constant. |
| `sessions` / `loginFails` | Runtime state — not set by hand. |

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

- `id` — stable internal identifier.
- `name` — display name in the picker.
- `slug` — drives tab names (`<slug>-fb-qr`, …).
- `fbPageId` / `igBusinessId` — optional; enable live Graph API data when present.

### Users

Defined in the `USERS` constant in `code.gs` — `{ username, hash (SHA-256), role }`.

---

## Editor helper functions

Run these from the Apps Script editor (the Run button passes no arguments — use the no-arg variants or hardcode values):

| Function | Purpose |
|---|---|
| `checkSetup()` | Verify required script properties + spreadsheet access. |
| `setUserPassword_(username, plaintext)` | Print the SHA-256 hash for a new password. |
| `testMetaPage()` | Hardcode a `PAGE_ID`, run, see the raw Graph API response. |
| `testMetaConnection(clientId)` | Log a client's Meta IDs + live follower counts. |
| `gcSessions()` | Purge expired session tokens (wire to a daily trigger). |

---

## Roadmap

- **Scheduled Graph API sync** — auto-populate the `-fl`, `-audience`, and content tabs from the API so manual exports become a fallback. Phased: follower growth → demographics → content.
- **Ads module** — needs the Meta Marketing API (`ads_read` scope + per-client Ad Account ID).
- **Goals module** — target-setting and pacing.
- **Integrations module** — connector hub.
- **Sentiment analysis** — comment-text sentiment, pending an LLM integration.
- **Fake / inactive follower detection** — requires a paid third-party provider (Meta does not expose per-follower data).
- Additional platforms — TikTok, YouTube, LinkedIn.

---

## Changelog

Most recent first. This section is maintained alongside feature changes.

### Meta Graph API integration
- Live follower counts via the Graph API (`getLiveFollowers_`), 5-minute cache, with `fbPageId` / `igBusinessId` per client.
- Organic vs Paid reach in the Audience module via the Page Insights API (`getOrganicPaidReach_`).
- `getCrossPlatformAudience` endpoint for the side-by-side platform card.
- Editor helpers `testMetaPage()` and `testMetaConnection()`.
- Client picker: removed avatar/icon — cards show name + platform chips only.

### Audience module
- Full rebuild: health KPI strip (total followers, net growth, MoM %, ER per follower, quality score), demographics, active hours, cross-platform compare, organic/paid.
- Dedicated `<slug>-<platform>-audience` tab support, with fallback to demographics embedded in the `fl` tab.
- Quality score with BUN / MEDIU / SLAB status; live-followers source pill.

### Competitors module
- Per-platform biweekly benchmarking from a `<slug>-<platform>-competitors` tab.
- Snapshot cards, multi-line growth chart, rankings (audience, cadence, growth velocity), auto-insight.
- Inline add-snapshot form that appends rows straight to the sheet (header-mapped, tab auto-created).
- Always-visible help panel; live-from-sheet refresh.

### Instagram support
- Per-platform tab detection; sidebar FB/IG switcher.
- IG-specific KPIs (Saves, Follows), engagement-mix re-tuned for IG, Reels duration analysis, Top 10 by Saves.
- Post-type label normalisation across platforms.

### Authentication
- Replaced role-pill + shared-password login with username/password user accounts.
- 30-day session tokens, per-username rate limiting, working logout.

### Content module
- Smart prior-period comparison, narrative summary, best/worst posts, day-of-week, cadence/consistency score.
- Engagement-mix donut, reach distribution with median/percentile stats, post-type performance, hashtag mining, best-time heatmap.

### Platform / foundation
- Single-spreadsheet, per-client-tab data model.
- Multi-client picker landing screen; module tabs.
- Range calendar with dual-month picker + presets.
- Bug-report flow; DB status pill; dark/light theme.
- Login screen redesign with animated wordmark.
- Typography: em/en dashes purged in favour of plain hyphens.
