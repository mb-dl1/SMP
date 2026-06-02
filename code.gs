// code.gs - Social Media Dashboard backend

// ── PROPERTY KEYS ──────────────────────────────────────
const PROP = {
  mainSheetId   : 'MAIN_SHEET_ID',    // single Drive spreadsheet holding ALL clients
  clients       : 'CLIENTS',          // JSON: [{id, name, slug, fbPageId, igBusinessId}, ...]
  rootPwHash    : 'ROOT_PW_HASH',
  guestPwHash   : 'GUEST_PW_HASH',
  adminEmail    : 'ADMIN_EMAIL',
  brandName     : 'BRAND_NAME',
  brandTitle    : 'BRAND_TITLE',
  brandSubtitle : 'BRAND_SUBTITLE',
  contactWA     : 'CONTACT_WHATSAPP',
  contactLI     : 'CONTACT_LINKEDIN',
  metaSystemToken: 'META_SYSTEM_TOKEN', // Meta Business system-user token (non-expiring)
  goals         : 'GOALS',              // JSON: { "<clientId>": { "<yyyy-MM>": [ { id, metric, target, label, createdAt, createdBy } ] } }
  sessions      : 'sessions',
  loginFails    : 'loginFails'
};

// Graph API version is configurable via Script Property `META_API_VERSION`
// so it can be bumped without a code change. Default tracks a recent stable
// release; older accounts on retired versions should override.
const META_API_VERSION_DEFAULT = 'v19.0';
function metaApiVersion_() {
  return props_().getProperty('META_API_VERSION') || META_API_VERSION_DEFAULT;
}

// ── SHEET / COLUMN LAYOUT ──────────────────────────────
// Content lives in two shared portfolio-wide raw-export tabs:
//   <portfolio>-db-fb  and  <portfolio>-db-ig   (default portfolio: "ttm")
// The dashboard reads the shared tab and filters rows by the client's
// Page ID. Per-client tabs remain for followers (fl), audience and
// competitors.
const PLATFORMS = ['fb', 'ig'];
const TAB_SUFFIX = {
  fb: { followers: '-fb-fl', competitors: '-fb-competitors', audience: '-fb-audience' },
  ig: { followers: '-ig-fl', competitors: '-ig-competitors', audience: '-ig-audience' }
};
const AUDIT_TAB  = '_audit-log';
const BUGS_TAB   = '_bug-reports';

// Name of the shared content tab for a platform. The portfolio prefix is
// configurable via the PORTFOLIO script property (default "ttm").
function contentDbTab_(platform) {
  const portfolio = props_().getProperty('PORTFOLIO') || 'ttm';
  return portfolio + '-db-' + normalizePlatform_(platform);
}

// Header aliases for the raw portfolio export tabs. First match wins,
// case-insensitive, exact-cell match. FB and IG share internal keys where
// the metric is semantically the same.
// - `data` prefers "Publish time" (has the hour, needed for the heatmap)
//    over the date-only "Date" column.
// - `pagina` resolves to "Page name" on FB, "Account username" on IG.
// - `pageId` is the per-row page identifier used to filter the shared tab.
const COL_ALIASES = {
  pagina:     ['page name', 'account username', 'account name', 'page', 'pagina'],
  pageId:     ['page id', 'account id'],
  data:       ['publish time', 'date', 'data'],
  tip:        ['post type', 'type', 'tip'],
  descriere:  ['description', 'descriere', 'title'],
  reach:      ['reach'],
  views:      ['views'],
  reactions:  ['reactions', 'likes'],
  comments:   ['comments'],
  shares:     ['shares'],
  linkClicks: ['link clicks', 'clicks'],
  link:       ['permalink', 'link'],
  country:    ['country', 'tara', 'țară'],
  saves:      ['saves', 'saved'],
  follows:    ['follows', 'new followers'],
  duration:   ['duration', 'duration (sec)', 'duration sec']
};

// ── RATE LIMIT / SESSION POLICY ────────────────────────
const LOGIN_FAIL_WINDOW_MIN = 10;
const LOGIN_FAIL_MAX        = 5;
const SESSION_DAYS          = 30;

// ── USER ACCOUNTS ──────────────────────────────────────
// User table is loaded from the `USERS` Script Property (a JSON array) so
// hashed credentials never live in source control. The inline
// `USERS_FALLBACK` array is the legacy escape hatch when the property is
// missing; keep it empty in production.
//
// Each entry:
//   { username, salt, hash, role, clientIds }
//     salt     - random hex (16 bytes), per user
//     hash     - hashPw_(plaintext, salt) - salted, iterated SHA-256
//     role     - 'root' (full admin); extend as needed
//     clientIds - ['*'] for all clients, or an explicit list to scope access
//
// To rotate a password run `setUserPassword_('username','newPassword')`
// from the Apps Script editor; it prints a ready-to-paste JSON record.
const USERS_FALLBACK = [];

function loadUsers_() {
  const raw = props_().getProperty('USERS');
  if (raw) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    } catch (e) { /* fall through to fallback */ }
  }
  return USERS_FALLBACK;
}

function findUser_(username) {
  if (!username) return null;
  const norm = String(username).trim().toLowerCase();
  return loadUsers_().find(u => u && String(u.username).toLowerCase() === norm) || null;
}

// Editor-runnable wrapper. Apps Script's Run dropdown hides functions
// ending in "_" (the trailing-underscore convention is for private
// helpers) and the Run button can't pass arguments either - so to create
// or rotate a user, EDIT the two constants below, hit Run, then copy the
// JSON array the execution log prints into the USERS Script Property.
function createOrUpdateUser() {
  const USERNAME = 'admin';        // ← edit me
  const PASSWORD = 'change-me';    // ← edit me, then click Run
  setUserPassword_(USERNAME, PASSWORD, 'root', ['*']);
}

// Mint (or rotate) a tester account scoped to a specific client. The
// tester can log into the dashboard and see ONLY this client's data - 
// the requireClientAccess_ guard refuses anything else. Edit the four
// constants below, hit Run, then paste the printed JSON block into the
// USERS Script Property (the helper merges with existing users so you
// don't lose your admin account).
function createTesterUser() {
  const USERNAME  = 'ttm-tester';   // ← edit me
  const PASSWORD  = 'change-me';    // ← edit me
  const CLIENT_ID = 'ttm';          // ← must match the client id in the CLIENTS property
  setUserPassword_(USERNAME, PASSWORD, 'tester', [CLIENT_ID]);
}

function setUserPassword_(username, plaintext, role, clientIds) {
  const salt = Utilities.getUuid().replace(/-/g, '');
  const hash = hashPw_(plaintext, salt);
  const entry = {
    username:  username,
    salt:      salt,
    hash:      hash,
    role:      role || 'root',
    clientIds: Array.isArray(clientIds) && clientIds.length ? clientIds : ['*']
  };
  // Merge with the existing USERS array (case-insensitive replace on
  // matching username) so rotating a password or adding a new account
  // doesn't blow away the rest of the table.
  const existing = loadUsers_();
  const norm = String(username).toLowerCase();
  const merged = existing.filter(function (u) {
    return u && String(u.username || '').toLowerCase() !== norm;
  });
  merged.push(entry);
  Logger.log(
    'Paste the BLOCK BELOW (it is wrapped in [ ... ] - the USERS Script\n' +
    'Property MUST be a JSON array) into Project Settings → Script\n' +
    'Properties → USERS, then redeploy as a new version.\n\n' +
    'User: ' + username + '  ·  role: ' + entry.role + '  ·  clientIds: ' + JSON.stringify(entry.clientIds) + '\n\n' +
    JSON.stringify(merged, null, 2)
  );
  return entry;
}

// Editor helper: verify the USERS Script Property is well-formed AND that
// a given username + password actually authenticates. Run from the editor
// like:  checkUserSetup('admin', 'mypassword')
function checkUserSetup(username, plaintext) {
  const raw = props_().getProperty('USERS');
  if (!raw) { Logger.log('❌ USERS Script Property is NOT set. Create it under Project Settings → Script Properties.'); return; }
  Logger.log('USERS raw (first 200 chars): ' + raw.substring(0, 200));
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (e) { Logger.log('❌ USERS is not valid JSON: ' + e.message + '\nMake sure it starts with [ and ends with ].'); return; }
  if (!Array.isArray(parsed)) {
    Logger.log('❌ USERS is a ' + typeof parsed + ', not an array. Wrap your entry in [ ... ] like: [ { "username": "...", "salt": "...", "hash": "...", "role": "root", "clientIds": ["*"] } ]');
    return;
  }
  Logger.log('✅ USERS parses as an array with ' + parsed.length + ' entry/entries.');
  parsed.forEach(function (u, i) {
    Logger.log('  [' + i + '] username=' + JSON.stringify(u.username) +
               ' salt=' + (u.salt ? '(' + u.salt.length + ' chars)' : '∅') +
               ' hash=' + (u.hash ? '(' + u.hash.length + ' chars)' : '∅') +
               ' role=' + JSON.stringify(u.role) +
               ' clientIds=' + JSON.stringify(u.clientIds));
  });
  if (!username) { Logger.log('(Pass a username + password to also test the credentials.)'); return; }
  const u = findUser_(username);
  if (!u) { Logger.log('❌ No USERS entry matches username "' + username + '" (case-insensitive). Check the spelling.'); return; }
  Logger.log('✅ Matched USERS entry for "' + username + '".');
  if (plaintext == null) return;
  const ok = verifyUserPassword_(u, plaintext);
  Logger.log(ok ? '✅ Password matches - login should work.' : '❌ Password does NOT match. Re-run setUserPassword_(' + JSON.stringify(username) + ', "...") and replace the USERS entry.');
}

// ── MAIN SHEET / CLIENTS ───────────────────────────────
function props_() { return PropertiesService.getScriptProperties(); }

let _ss = null;
function getMainSs_() {
  if (_ss) return _ss;
  const id = props_().getProperty(PROP.mainSheetId);
  if (!id) throw new Error('MAIN_SHEET_ID nu este setat în Script Properties.');
  return (_ss = SpreadsheetApp.openById(id));
}

function getClientsConfig_() {
  const raw = props_().getProperty(PROP.clients);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

function findClient_(clientId) {
  const c = getClientsConfig_().find(c => c && c.id === clientId);
  if (!c) return null;
  // adAccountIds: prefer the new array form; fall back to the legacy
  // singular adAccountId so older CLIENTS entries keep working.
  let adIds = [];
  if (Array.isArray(c.adAccountIds)) {
    adIds = c.adAccountIds.filter(Boolean).map(String);
  } else if (c.adAccountId) {
    adIds = [String(c.adAccountId)];
  }
  return {
    id: c.id,
    name: c.name,
    slug: c.slug || c.id,
    // Graph API identifiers (used for live-follower / insights API calls).
    fbPageId:     c.fbPageId     || '',
    igBusinessId: c.igBusinessId || '',
    // Identifiers as they appear in the content export tabs (used to filter
    // ttm-db-fb / ttm-db-ig). The FB content export uses a different page-id
    // namespace than the Graph API, so fbExportId is usually set explicitly;
    // the IG export id matches igBusinessId once the column is stored as text.
    fbExportId:   c.fbExportId   || c.fbPageId     || '',
    igExportId:   c.igExportId   || c.igBusinessId || '',
    // Marketing API: one or more Ad Account ids per client (`act_<numeric>`).
    adAccountIds: adIds
  };
}

// The page identifier used to filter the shared content tab for a client.
function contentFilterId_(client, platform) {
  return normalizePlatform_(platform) === 'ig' ? client.igExportId : client.fbExportId;
}

// ── META GRAPH API - LIVE FOLLOWER COUNTS ──────────────
// Calls the Meta Graph API with the Business system-user token stored in
// Script Properties (PROP.metaSystemToken). Returns the live follower count
// for a client's page (fb) or IG business account (ig), or null when the
// integration isn't configured / the call fails. Cached 5 minutes so
// clicking around the dashboard doesn't hammer the API.
function getLiveFollowers_(client, platform) {
  try {
    const token = props_().getProperty(PROP.metaSystemToken);
    if (!token) return null;
    const plat = normalizePlatform_(platform);
    const id = plat === 'ig' ? client.igBusinessId : client.fbPageId;
    if (!id) return null;

    const cache    = CacheService.getScriptCache();
    const cacheKey = 'livefoll_' + plat + '_' + id;
    const cached   = cache.get(cacheKey);
    if (cached != null) return cached === 'null' ? null : Number(cached);

    // IG business accounts only expose followers_count; FB pages expose both
    // followers_count and the legacy fan_count.
    const fields = plat === 'ig' ? 'followers_count' : 'followers_count,fan_count';
    const url = 'https://graph.facebook.com/' + metaApiVersion_() + '/' +
                encodeURIComponent(id) + '?fields=' + fields +
                '&access_token=' + encodeURIComponent(token);
    const resp = fetchWithRetry_(url, { muteHttpExceptions: true });
    const code = resp.getResponseCode();
    const body = resp.getContentText();
    if (code !== 200) {
      Logger.log('getLiveFollowers_ HTTP ' + code + ' for ' + plat + '/' + id + ': ' + body);
      cache.put(cacheKey, 'null', 120); // brief negative cache so we don't retry every click
      return null;
    }
    const data  = JSON.parse(body);
    const count = (typeof data.followers_count === 'number') ? data.followers_count
                : (typeof data.fan_count === 'number')       ? data.fan_count
                : null;
    cache.put(cacheKey, count == null ? 'null' : String(count), 300);
    return count;
  } catch (e) {
    Logger.log('getLiveFollowers_ error: ' + e.message);
    return null;
  }
}

// ── META MARKETING API - ADS INSIGHTS ──────────────────
// Reads paid-campaign performance from the Marketing API for a client.
// Requires:
//  - `META_SYSTEM_TOKEN` with `ads_read` scope
//  - the System User assigned to each Ad Account (Business Settings →
//     Asset access) with at least the "Analyst" role
//  - the client's `adAccountIds` in CLIENTS (array of "act_<numeric-id>");
//     the legacy singular `adAccountId` field is still accepted as a
//     one-element fallback so older configs keep working.
//
// Returns:
//   {
//     configured: bool,
//     totals: { spend, impressions, reach, clicks, cpm, cpc, ctr, frequency, currency },
//     dailySeries: [ { date, spend, impressions } ],
//     topCampaigns: [ { name, accountId, accountCurrency, spend, impressions,
//                       reach, clicks, ctr, cpm } ],
//     perAccount:   [ { accountId, currency, totals, error } ],
//     mixedCurrencies: bool          // when accounts span more than one currency
//   }
// or { configured: false, reason: '...' } when the client / token isn't set up.
//
// Cached 30 minutes per (client, period) so the dashboard isn't hammered
// on every refresh.
function _normalizeAdAccountId_(raw) {
  let id = String(raw || '').trim();
  if (!id) return '';
  if (!/^act_/i.test(id)) id = 'act_' + id.replace(/^act_/i, '');
  return id;
}

// Maps Meta's (publisher_platform, platform_position) breakdown pair to
// the operator-facing format label (Reels / Stories / Feed / Carousel
// substitutes / Search / Other). Both axes have to be considered because
// "stream" can mean Reels on IG and Watch on FB, etc.
function _adsFormatLabel_(publisher, position) {
  const pub = String(publisher || '').toLowerCase();
  const pos = String(position  || '').toLowerCase();
  // Reels positions across platforms.
  if (pos.indexOf('reels') >= 0)      return 'Reels';
  // Stories positions.
  if (pos.indexOf('story') >= 0)      return 'Stories';
  if (pos === 'story_card')           return 'Stories';
  // Marketplace / Search / Messenger
  if (pos.indexOf('marketplace') >= 0)return 'Marketplace';
  if (pos.indexOf('search') >= 0)     return 'Search';
  if (pub === 'messenger')            return 'Messenger';
  // Stream / Watch (in-stream video on FB).
  if (pos.indexOf('stream') >= 0 || pos.indexOf('watch') >= 0) return 'In-stream video';
  // Right column (FB desktop).
  if (pos === 'right_hand_column')    return 'Right column';
  // Feed-style positions (IG and FB).
  if (pos.indexOf('feed') >= 0)       return 'Feed';
  if (pos === 'explore' || pos === 'explore_home') return 'Explore';
  // Audience Network catch-all.
  if (pub === 'audience_network')     return 'Audience Network';
  return pub ? (pub + ' / ' + (pos || 'other')) : 'Other';
}

// Attribution windows we always request. Each insight metric (purchases /
// purchase_value / etc.) is returned with both the default value and a
// per-window breakdown so the frontend can toggle without re-fetching.
const ADS_ATTRIBUTION_WINDOWS = ['1d_click', '7d_click', '1d_view', '7d_view'];

// Pluck a single action entry by `action_type` from the `actions` /
// `action_values` / `purchase_roas` arrays Meta returns. Returns 0 (or
// the requested window's value) when absent.
function _actionValue_(actions, type, window) {
  if (!Array.isArray(actions)) return 0;
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    if (!a || a.action_type !== type) continue;
    if (window && a[window] != null) return Number(a[window]) || 0;
    return Number(a.value) || 0;
  }
  return 0;
}

// Purchase action types Meta surfaces - `omni_purchase` covers the
// preferred unified definition; the fb-pixel-specific name appears on
// older / native-only setups; `purchase` is the catch-all. We sum across
// all three and rely on Meta to not double-count the same conversion.
function _purchaseValue_(actions, window) {
  const types = ['omni_purchase', 'offsite_conversion.fb_pixel_purchase', 'purchase'];
  let v = 0;
  types.forEach(function (t) { v += _actionValue_(actions, t, window); });
  return v;
}
function _purchaseCount_(actions, window) {
  return _purchaseValue_(actions, window);   // same shape, different array
}

function _fetchAdAccountInsights_(actId, timeRange, token) {
  // Fetch totals + daily series + top campaigns for ONE ad account.
  // Returns { ok: true, totals, dailySeries, campaigns, formatBreakdown }
  // or { ok: false, reason }.
  //
  // Robust path: the *enriched* totals request (with purchase_roas / video
  // / action arrays / attribution windows) is tried first; if Meta rejects
  // any of those fields/params for this account (some accounts lack Pixel
  // perms, some token scopes are narrower), we fall back to the original
  // baseline fields so the account still contributes its core KPIs.
  const v = metaApiVersion_();
  const auth = '&access_token=' + encodeURIComponent(token);
  // Attribution windows are optional - JSON-array form per Meta docs.
  // We do NOT set use_unified_attribution_setting=false anymore; that
  // flag triggers 400s on accounts whose unified setting is locked.
  const attr = '&action_attribution_windows=' +
               encodeURIComponent(JSON.stringify(ADS_ATTRIBUTION_WINDOWS));

  // Enriched fields: purchase / video / action arrays.
  // Baseline fields: only the v1 set, guaranteed to work on any account
  // the token can read at all.
  const enrichedFields = [
    'spend', 'impressions', 'reach', 'clicks',
    'cpm', 'cpc', 'ctr', 'frequency', 'account_currency',
    'actions', 'action_values', 'purchase_roas',
    'video_play_actions',
    'video_3_sec_watched_actions',
    'video_p25_watched_actions',
    'video_p50_watched_actions',
    'video_p75_watched_actions',
    'video_p100_watched_actions'
  ].join(',');
  const baselineFields = 'spend,impressions,reach,clicks,cpm,cpc,ctr,frequency,account_currency';

  function _try_(url) {
    const r = fetchWithRetry_(url, { muteHttpExceptions: true });
    if (!r) return { code: -1, body: '' };
    return { code: r.getResponseCode(), body: r.getContentText() };
  }

  // 3-tier fetch strategy. The previous design was 2-tier (enriched
  // OR baseline) but it threw away purchase / video data whenever the
  // attribution-windows param was the only thing being rejected - which
  // is the dominant cause in practice (locked unified-attribution at
  // the BM level returns 400 specifically on that param).
  //   Tier 1: enriched fields + action_attribution_windows
  //   Tier 2: enriched fields WITHOUT attribution windows (still gets
  //           purchase data + video + funnel; just no per-window split)
  //   Tier 3: baseline fields only (last resort)
  // enrichmentMode rides out to the response so the UI can be precise
  // about what's actually available per account.
  const url1 = 'https://graph.facebook.com/' + v + '/' + actId +
               '/insights?fields=' + enrichedFields +
               '&time_range=' + timeRange + '&level=account' + attr + auth;
  let acctBody = null;
  let enrichmentMode = 'full';        // 'full' | 'partial' | 'baseline'
  let lastError = '';                 // first non-200 body for diagnostics

  const r1 = _try_(url1);
  if (r1.code === 200) {
    acctBody = r1.body;
  } else {
    lastError = (r1.body || '').substring(0, 280);
    Logger.log('  ads totals ' + actId + ' tier-1 HTTP ' + r1.code + ': ' + lastError);
    // Tier 2: same fields, drop the attribution-windows param. Catches
    // accounts whose BM-level unified attribution rejects per-window
    // breakdown but accepts the underlying purchase / video fields.
    const url2 = 'https://graph.facebook.com/' + v + '/' + actId +
                 '/insights?fields=' + enrichedFields +
                 '&time_range=' + timeRange + '&level=account' + auth;
    const r2 = _try_(url2);
    if (r2.code === 200) {
      acctBody = r2.body;
      enrichmentMode = 'partial';
      Logger.log('  ads totals ' + actId + ' tier-2 OK (no attribution windows)');
    } else {
      Logger.log('  ads totals ' + actId + ' tier-2 HTTP ' + r2.code + ': ' + (r2.body || '').substring(0, 280));
      // Tier 3: drop the enriched fields entirely. Only core KPIs.
      const url3 = 'https://graph.facebook.com/' + v + '/' + actId +
                   '/insights?fields=' + baselineFields +
                   '&time_range=' + timeRange + '&level=account' + auth;
      const r3 = _try_(url3);
      if (r3.code === 200) {
        acctBody = r3.body;
        enrichmentMode = 'baseline';
      } else {
        Logger.log('  ads totals ' + actId + ' tier-3 HTTP ' + r3.code + ': ' + (r3.body || '').substring(0, 280));
        return { ok: false, reason: 'api-error', error: lastError };
      }
    }
  }
  // Back-compat boolean: usedFallback === enrichmentMode is 'baseline'.
  const usedFallback = (enrichmentMode === 'baseline');
  const acct = ((JSON.parse(acctBody).data) || [])[0] || {};

  // Derived metrics from the action arrays - all default to 0 when the
  // fallback path was taken (these fields simply aren't present).
  const videoPlays   = _actionValue_(acct.video_play_actions, 'video_view');
  const video3s      = _actionValue_(acct.video_3_sec_watched_actions, 'video_view');
  const videoP25     = _actionValue_(acct.video_p25_watched_actions, 'video_view');
  const videoP50     = _actionValue_(acct.video_p50_watched_actions, 'video_view');
  const videoP75     = _actionValue_(acct.video_p75_watched_actions, 'video_view');
  const videoP100    = _actionValue_(acct.video_p100_watched_actions, 'video_view');
  const linkClicks   = _actionValue_(acct.actions, 'link_click');
  const landingViews = _actionValue_(acct.actions, 'landing_page_view');
  const purchases    = _purchaseCount_(acct.actions);
  const purchaseValue= _purchaseValue_(acct.action_values);
  // purchase_roas is its own array, indexed by action type.
  const roasMeta = _actionValue_(acct.purchase_roas, 'omni_purchase') ||
                   _actionValue_(acct.purchase_roas, 'offsite_conversion.fb_pixel_purchase') ||
                   _actionValue_(acct.purchase_roas, 'purchase');
  const impressions = Number(acct.impressions) || 0;

  const totals = {
    spend:        Number(acct.spend)       || 0,
    impressions:  impressions,
    reach:        Number(acct.reach)       || 0,
    clicks:       Number(acct.clicks)      || 0,
    cpm:          Number(acct.cpm)         || 0,
    cpc:          Number(acct.cpc)         || 0,
    ctr:          Number(acct.ctr)         || 0,
    frequency:    Number(acct.frequency)   || 0,
    currency:     String(acct.account_currency || 'USD'),
    // Marker so the aggregator + UI can show "limited data" when an
    // account had to fall back. Doesn't affect the per-account totals
    // themselves - they're correct, just a smaller subset.
    enrichmentFallback: usedFallback,
    enrichmentMode:     enrichmentMode,   // 'full' | 'partial' | 'baseline'
    enrichmentError:    lastError,        // first non-200 Meta error body
    // Purchase / ROAS
    purchases:    purchases,
    purchaseValue:purchaseValue,
    roas:         roasMeta,
    // Video engagement
    videoPlays:   videoPlays,
    video3s:      video3s,
    videoP25:     videoP25,
    videoP50:     videoP50,
    videoP75:     videoP75,
    videoP100:    videoP100,
    hookRate:     impressions > 0 ? (video3s / impressions) * 100 : 0,
    holdRate:     video3s > 0     ? (videoP75 / video3s) * 100    : 0,
    // Funnel leak
    linkClicks:   linkClicks,
    landingPageViews: landingViews,
    funnelLeakPct: linkClicks > 0 ? Math.max(0, (linkClicks - landingViews) / linkClicks * 100) : 0
  };

  // Per-window purchase / ROAS so the attribution toggle is fed without
  // a second API call. Only available when tier-1 (enriched + attribution
  // windows) succeeded - tier-2 has the purchase data but no per-window
  // split, tier-3 has nothing. UI gates the toggle on this object's
  // presence.
  const attribution = {};
  if (enrichmentMode === 'full') {
    ADS_ATTRIBUTION_WINDOWS.forEach(function (w) {
      const p   = _purchaseCount_(acct.actions, w);
      const pv  = _purchaseValue_(acct.action_values, w);
      const rs  = _actionValue_(acct.purchase_roas, 'omni_purchase', w) ||
                  _actionValue_(acct.purchase_roas, 'offsite_conversion.fb_pixel_purchase', w) ||
                  _actionValue_(acct.purchase_roas, 'purchase', w);
      attribution[w] = { purchases: p, purchaseValue: pv, roas: rs };
    });
  }

  // ── Daily series ───────────────────────────────────────
  const urlDay = 'https://graph.facebook.com/' + v + '/' + actId +
                 '/insights?fields=spend,impressions&time_range=' + timeRange +
                 '&time_increment=1&level=account' + auth;
  const respDay = fetchWithRetry_(urlDay, { muteHttpExceptions: true });
  let dailySeries = [];
  if (respDay && respDay.getResponseCode() === 200) {
    dailySeries = (JSON.parse(respDay.getContentText()).data || [])
      .map(function (d) {
        const imp = Number(d.impressions) || 0;
        const sp  = Number(d.spend)       || 0;
        return {
          date:        String(d.date_start || ''),
          spend:       sp,
          impressions: imp,
          cpm:         imp > 0 ? (sp / imp) * 1000 : 0
        };
      }).filter(function (d) { return d.date; });
  }

  // ── Top campaigns ──────────────────────────────────────
  // Campaign-level fields mirror the account-level enrichment so per-
  // campaign verdicts (Performant / Atenție / Slab) can be derived
  // from frequency + actions in addition to the basic perf metrics.
  // attr (attribution windows) is intentionally NOT included here - 
  // it tends to inflate per-campaign error rates on accounts whose
  // BM-level attribution is locked.
  const cmpFields = !usedFallback
    ? 'campaign_id,campaign_name,spend,impressions,reach,clicks,ctr,cpm,frequency,actions,action_values'
    : 'campaign_name,spend,impressions,reach,clicks,ctr,cpm';
  const urlCmp = 'https://graph.facebook.com/' + v + '/' + actId +
                 '/insights?fields=' + cmpFields +
                 '&time_range=' + timeRange + '&level=campaign&limit=200' + auth;
  const respCmp = fetchWithRetry_(urlCmp, { muteHttpExceptions: true });
  let campaigns = [];
  if (respCmp && respCmp.getResponseCode() === 200) {
    campaigns = (JSON.parse(respCmp.getContentText()).data || []).map(function (c) {
      const sp  = Number(c.spend)       || 0;
      const imp = Number(c.impressions) || 0;
      const cls = Number(c.clicks)      || 0;
      const lpv = _actionValue_(c.actions, 'landing_page_view');
      const lc  = _actionValue_(c.actions, 'link_click');
      const pu  = _purchaseCount_(c.actions);
      const pv  = _purchaseValue_(c.action_values);
      return {
        campaignId:      String(c.campaign_id || ''),
        name:            String(c.campaign_name || '(unnamed)'),
        accountId:       actId,
        accountCurrency: totals.currency,
        spend:           sp,
        impressions:     imp,
        reach:           Number(c.reach)     || 0,
        clicks:          cls,
        ctr:             Number(c.ctr)       || 0,
        cpm:             Number(c.cpm)       || 0,
        frequency:       Number(c.frequency) || 0,
        linkClicks:      lc,
        landingPageViews:lpv,
        purchases:       pu,
        purchaseValue:   pv,
        roas:            sp > 0 ? pv / sp : 0,
        funnelLeakPct:   lc > 0 ? Math.max(0, (lc - lpv) / lc * 100) : 0
      };
    });
  }

  // ── Format breakdown (publisher_platform × platform_position) ──
  // Lets the UI compare Reels vs Stories vs Feed vs Carousel performance.
  // Meta returns one row per (publisher, position) combination.
  // Best-effort: if this account didn't even support the enriched totals,
  // skip the breakdown entirely (it requests the same actions field).
  let formatBreakdown = [];
  if (!usedFallback) {
    const urlBd = 'https://graph.facebook.com/' + v + '/' + actId +
                  '/insights?fields=spend,impressions,reach,clicks,ctr,cpm,actions' +
                  '&time_range=' + timeRange + '&level=account' +
                  '&breakdowns=publisher_platform,platform_position' + auth;
    const respBd = fetchWithRetry_(urlBd, { muteHttpExceptions: true });
    if (respBd && respBd.getResponseCode() === 200) {
      formatBreakdown = (JSON.parse(respBd.getContentText()).data || []).map(function (r) {
        const impB = Number(r.impressions) || 0;
        return {
          publisher: String(r.publisher_platform || ''),
          position:  String(r.platform_position  || ''),
          spend:     Number(r.spend)       || 0,
          impressions: impB,
          reach:     Number(r.reach)       || 0,
          clicks:    Number(r.clicks)      || 0,
          ctr:       Number(r.ctr)         || 0,
          cpm:       Number(r.cpm)         || 0,
          purchases: _purchaseCount_(r.actions),
          linkClicks: _actionValue_(r.actions, 'link_click')
        };
      });
    } else {
      Logger.log('  ads breakdown ' + actId + ' HTTP ' + (respBd ? respBd.getResponseCode() : 'no-response') +
                 ': ' + (respBd ? respBd.getContentText().substring(0, 300) : ''));
    }
  }

  return {
    ok: true,
    totals: totals,
    attribution: attribution,
    dailySeries: dailySeries,
    campaigns: campaigns,
    formatBreakdown: formatBreakdown
  };
}

// ── Ad-level data + creative metadata ─────────────────────
// Pulls per-ad insights and merges them with each ad's creative payload
// (image hash, video id, thumbnail) so the frontend can group identical
// creatives across campaigns and show thumbnails next to fatigue cards.
// Two calls per account:
//   1. /insights?level=ad → per-ad performance (sorted-by-spend top 100)
//   2. /?ids=<ad_ids>&fields=creative{...} → batch creative lookup
// Returns [] on any failure so the rest of the module still renders.
// Walk Meta's creative payload (which varies wildly by ad format) and
// return the first usable thumbnail URL. Order matters: direct image
// fields first, then the nested object_story_spec for link / video /
// template / carousel creatives. Falls back to the carousel's first
// child_attachment image when nothing else is present so dynamic /
// carousel ads still render real thumbnails instead of placeholders.
function _extractCreativeThumb_(creative) {
  if (!creative) return '';
  // Top-level: covers most static and many video ads.
  if (creative.thumbnail_url) return String(creative.thumbnail_url);
  if (creative.image_url)     return String(creative.image_url);
  // Nested object_story_spec - present on link_data / video_data /
  // template_data ad creatives. link_data covers single-image / link
  // ads; video_data covers video ads where the top-level thumbnail
  // didn't resolve; template_data covers dynamic / catalog ads.
  const oss = creative.object_story_spec;
  if (oss) {
    if (oss.link_data) {
      if (oss.link_data.image_url) return String(oss.link_data.image_url);
      if (oss.link_data.picture)   return String(oss.link_data.picture);
      // Carousel ads stash their first slide here.
      const kids = oss.link_data.child_attachments;
      if (Array.isArray(kids) && kids.length) {
        for (let i = 0; i < kids.length; i++) {
          if (kids[i] && (kids[i].image_url || kids[i].picture)) {
            return String(kids[i].image_url || kids[i].picture);
          }
        }
      }
    }
    if (oss.video_data) {
      if (oss.video_data.image_url) return String(oss.video_data.image_url);
      if (oss.video_data.picture)   return String(oss.video_data.picture);
    }
    if (oss.template_data) {
      if (oss.template_data.image_url) return String(oss.template_data.image_url);
      if (oss.template_data.picture)   return String(oss.template_data.picture);
    }
    if (oss.photo_data && oss.photo_data.image_url) return String(oss.photo_data.image_url);
  }
  return '';
}

function _fetchAdLevelData_(actId, timeRange, token) {
  const v = metaApiVersion_();
  const auth = '&access_token=' + encodeURIComponent(token);

  const insFields = 'ad_id,ad_name,campaign_name,campaign_id,spend,impressions,reach,clicks,ctr,cpm,frequency,actions';
  const urlIns = 'https://graph.facebook.com/' + v + '/' + actId +
                 '/insights?fields=' + insFields +
                 '&time_range=' + timeRange + '&level=ad&limit=200' + auth;
  const respIns = fetchWithRetry_(urlIns, { muteHttpExceptions: true });
  if (!respIns || respIns.getResponseCode() !== 200) {
    Logger.log('  ads-level ' + actId + ' HTTP ' + (respIns ? respIns.getResponseCode() : 'no-response') +
               ': ' + (respIns ? respIns.getContentText().substring(0, 300) : ''));
    return [];
  }
  let ads = (JSON.parse(respIns.getContentText()).data || []).map(function (a) {
    return {
      adId:         String(a.ad_id || ''),
      adName:       String(a.ad_name || '(unnamed)'),
      campaignName: String(a.campaign_name || ''),
      campaignId:   String(a.campaign_id || ''),
      spend:        Number(a.spend)       || 0,
      impressions:  Number(a.impressions) || 0,
      reach:        Number(a.reach)       || 0,
      clicks:       Number(a.clicks)      || 0,
      ctr:          Number(a.ctr)         || 0,
      cpm:          Number(a.cpm)         || 0,
      frequency:    Number(a.frequency)   || 0,
      purchases:    _purchaseCount_(a.actions),
      linkClicks:   _actionValue_(a.actions, 'link_click'),
      // Filled below from the creative batch fetch.
      thumbnail:    '',
      imageHash:    '',
      videoId:      ''
    };
  }).filter(function (a) { return a.adId && a.spend > 0; });

  if (!ads.length) return [];

  // Keep top-100 by spend for the creative batch.
  ads.sort(function (a, b) { return b.spend - a.spend; });
  ads = ads.slice(0, 100);

  // Batch creative lookup via /?ids=... Apps Script's UrlFetchApp caps
  // URLs at ~2KB, and the access token alone is ~200 chars; with the
  // fields spec + each ad id at ~18 chars we comfortably fit 25 ids per
  // request. Each chunk is independently try/catched so a single bad
  // batch (URL malformation, transient API hiccup, one bogus id) doesn't
  // wipe out the thumbnails for the whole account.
  const CHUNK = 25;
  for (let i = 0; i < ads.length; i += CHUNK) {
    const chunk = ads.slice(i, i + CHUNK);
    const adIds = chunk.map(function (a) { return a.adId; }).join(',');
    const urlCr = 'https://graph.facebook.com/' + v + '/?ids=' + encodeURIComponent(adIds) +
                  '&fields=creative{thumbnail_url,image_url,image_hash,video_id,object_story_spec}' + auth;
    try {
      const respCr = fetchWithRetry_(urlCr, { muteHttpExceptions: true });
      if (respCr && respCr.getResponseCode() === 200) {
        const byId = JSON.parse(respCr.getContentText()) || {};
        chunk.forEach(function (a) {
          const entry = byId[a.adId];
          if (entry && entry.creative) {
            a.thumbnail = _extractCreativeThumb_(entry.creative);
            a.imageHash = String(entry.creative.image_hash || '');
            a.videoId   = String(entry.creative.video_id   || '');
          }
        });
      } else {
        Logger.log('  ads creative lookup ' + actId + ' chunk ' + i + ' HTTP ' +
                   (respCr ? respCr.getResponseCode() : 'no-response') +
                   ': ' + (respCr ? respCr.getContentText().substring(0, 200) : ''));
      }
    } catch (e) {
      // UrlFetchApp throws on URL-length violations and a handful of
      // other malformed-input cases (it's not a normal HTTP error path).
      // Swallow + log so the rest of the account still gets thumbnails.
      Logger.log('  ads creative lookup ' + actId + ' chunk ' + i + ' threw: ' + e.message);
    }
  }

  return ads;
}

// ── Campaign budgets (for pacing card) ────────────────────
// Pulls daily_budget / lifetime_budget / status for active campaigns so
// the frontend can compare actual MTD spend against the linear-pace
// target ("you're at 65% spend with 70% of the month elapsed → on pace").
// Best-effort: returns [] on any error. CBO campaigns store the budget
// at adset level - those show as 0 daily_budget; we just skip them.
function _fetchCampaignBudgets_(actId, token) {
  const v = metaApiVersion_();
  const auth = '&access_token=' + encodeURIComponent(token);
  const url = 'https://graph.facebook.com/' + v + '/' + actId +
              '/campaigns?fields=id,name,status,objective,daily_budget,lifetime_budget,budget_remaining' +
              '&limit=200&effective_status=' + encodeURIComponent('["ACTIVE","PAUSED"]') + auth;
  const resp = fetchWithRetry_(url, { muteHttpExceptions: true });
  if (!resp || resp.getResponseCode() !== 200) {
    Logger.log('  ads budgets ' + actId + ' HTTP ' + (resp ? resp.getResponseCode() : 'no-response'));
    return [];
  }
  return (JSON.parse(resp.getContentText()).data || []).map(function (c) {
    // Meta returns budgets in account-currency MINOR units (cents). The
    // /100 conversion brings them to whole-currency for comparison.
    const daily    = (Number(c.daily_budget)    || 0) / 100;
    const lifetime = (Number(c.lifetime_budget) || 0) / 100;
    const remain   = (Number(c.budget_remaining)|| 0) / 100;
    return {
      id:        String(c.id   || ''),
      name:      String(c.name || ''),
      status:    String(c.status || ''),
      objective: String(c.objective || ''),
      dailyBudget:    daily,
      lifetimeBudget: lifetime,
      budgetRemaining: remain
    };
  });
}

// ── Ad fatigue detector ───────────────────────────────────
// Flags ads where frequency is high AND CTR is low - both relative to
// the account-wide baseline so we don't false-positive on inherently
// low-CTR objectives (awareness vs conversion). An ad must have at
// least 1000 impressions to qualify (small ads are too noisy).
function _detectFatigue_(ads, accountTotals) {
  const baseline = {
    frequency: Math.max(1.5, Number(accountTotals.frequency) || 0),
    ctr:       Math.max(0.4, Number(accountTotals.ctr) || 0)
  };
  return ads.filter(function (a) {
    if (a.impressions < 1000) return false;
    // Fatigue signal: freq > max(3, baseline×1.5) AND ctr < baseline×0.6.
    const freqThresh = Math.max(3, baseline.frequency * 1.5);
    const ctrThresh  = baseline.ctr * 0.6;
    return a.frequency >= freqThresh && a.ctr <= ctrThresh;
  }).map(function (a) {
    // Wasted-spend proxy: assume the ad would have performed at baseline
    // CTR if not fatigued; the delta in expected clicks at baseline CPC
    // approximates "money on table". Conservative - caps at total spend.
    const expectedClicks = a.impressions * (baseline.ctr / 100);
    const lostClicks     = Math.max(0, expectedClicks - a.clicks);
    const cpcBaseline    = a.clicks > 0 ? a.spend / a.clicks : 0;
    const wastedSpend    = Math.min(a.spend, lostClicks * cpcBaseline * 0.5);
    return Object.assign({}, a, {
      fatigueScore:  (a.frequency / freqThresh) * (ctrThresh / Math.max(a.ctr, 0.05)),
      wastedSpend:   wastedSpend
    });
  }).sort(function (a, b) { return b.fatigueScore - a.fatigueScore; });
}

// ── Per-campaign verdict + specific recommendations ──────
// Looks at each top campaign and answers the question the operator
// actually wants: "is this campaign working, and what should I do?"
//
// Verdict rules (in order of severity; first match wins):
//   ❌ Slab        ROAS < 1.5× (with purchases > 5), OR funnel-leak > 40%,
//                 OR (CTR < baseline×0.5 AND impressions > 5000)
//   ⚠️ Atenție   Frequency > 3, OR CTR < baseline×0.8, OR ROAS 1.5-2,
//                 OR funnel-leak > 25%, OR CPM > baseline×1.5
//   ✅ Performant CTR > baseline×1.2 AND (ROAS > 2 OR no purchase data)
//                 AND frequency < 3
//   ◆ Neutru    everything else (data is fine, no strong signal)
//
// Each campaign gets 1–3 concrete recommendations grounded in its own
// numbers - never a generic platitude.
function _analyzeCampaign_(c, baseline) {
  const issues = [];
  const wins   = [];
  const recs   = [];
  const hasPurchaseData = c.purchases > 0;

  // Frequency
  if (c.frequency > 3) {
    issues.push('freq');
    recs.push({
      type: 'fatigue',
      text: 'Frecvența este ' + c.frequency.toFixed(2) + ' (>3). Audiența vede aceleași anunțuri repetat - pauzează creative-urile vechi și introdu 2-3 variante noi.'
    });
  } else if (c.frequency >= 1 && c.frequency < 2) {
    wins.push('freq-healthy');
  }

  // CTR vs baseline
  if (baseline.ctr > 0 && c.impressions >= 5000) {
    if (c.ctr < baseline.ctr * 0.5) {
      issues.push('ctr-very-low');
      recs.push({
        type: 'creative',
        text: 'CTR ' + c.ctr.toFixed(2) + '% - sub jumătate din media contului (' + baseline.ctr.toFixed(2) + '%). Creative-ul nu rezonează: schimbă hook-ul video / primul frame al imaginii și copy-ul principal.'
      });
    } else if (c.ctr < baseline.ctr * 0.8) {
      issues.push('ctr-low');
      recs.push({
        type: 'creative',
        text: 'CTR ' + c.ctr.toFixed(2) + '% sub media contului (' + baseline.ctr.toFixed(2) + '%). Testează un hook mai puternic în primele 3 secunde sau un copy cu beneficiu direct.'
      });
    } else if (c.ctr > baseline.ctr * 1.2) {
      wins.push('ctr-high');
    }
  }

  // CPM
  if (baseline.cpm > 0 && c.cpm > baseline.cpm * 1.5 && c.impressions >= 5000) {
    issues.push('cpm-high');
    recs.push({
      type: 'audience',
      text: 'CPM ' + c.cpm.toFixed(2) + ' este cu peste 50% mai scump ca media contului. Audiența e probabil suprasaturată sau prea îngustă - extinde targeting-ul sau exclude segmentele cu engagement scăzut.'
    });
  }

  // ROAS / purchases
  if (hasPurchaseData) {
    if (c.roas < 1.5 && c.purchases >= 5) {
      issues.push('roas-bad');
      recs.push({
        type: 'roas',
        text: 'ROAS ' + c.roas.toFixed(2) + '× - sub pragul de breakeven (~2×). Pauzează campania sau redu bugetul; investește în campanii cu ROAS > 2.5×.'
      });
    } else if (c.roas < 2 && c.purchases >= 5) {
      issues.push('roas-low');
      recs.push({
        type: 'roas',
        text: 'ROAS ' + c.roas.toFixed(2) + '× - marginal profitabil. Optimizează către conversie de valoare mai mare sau retește o audiență warm.'
      });
    } else if (c.roas > 3) {
      wins.push('roas-strong');
    }
  }

  // Funnel leak
  if (c.linkClicks >= 50 && c.funnelLeakPct > 40) {
    issues.push('funnel-bad');
    recs.push({
      type: 'landing',
      text: c.funnelLeakPct.toFixed(0) + '% din click-uri nu ajung la landing page. Verifică viteza site-ului (LCP < 2.5s), redirect-urile și că Pixel-ul fires <code>PageView</code>.'
    });
  } else if (c.linkClicks >= 50 && c.funnelLeakPct > 25) {
    issues.push('funnel-warn');
    recs.push({
      type: 'landing',
      text: 'Pierdere click→LPV de ' + c.funnelLeakPct.toFixed(0) + '%. Acceptabil pe mobile, dar verifică LCP.'
    });
  }

  // Verdict
  let verdict;
  if (issues.some(function (x) { return x.indexOf('bad') >= 0 || x === 'ctr-very-low'; })) verdict = 'bad';
  else if (issues.length >= 1) verdict = 'warn';
  else if (wins.length >= 2 || (wins.indexOf('ctr-high') >= 0 && (wins.indexOf('roas-strong') >= 0 || !hasPurchaseData))) verdict = 'good';
  else verdict = 'neutral';

  // No issues → 1 positive note instead of an empty rec list.
  if (!recs.length) {
    if (verdict === 'good') {
      recs.push({
        type: 'scale',
        text: 'Performanța este bună' + (wins.indexOf('ctr-high') >= 0 ? ' (CTR peste medie)' : '') + (wins.indexOf('roas-strong') >= 0 ? ' (ROAS > 3×)' : '') + '. Crește bugetul cu 20–30% și monitorizează ca frecvența să rămână sub 3.'
      });
    } else {
      recs.push({
        type: 'monitor',
        text: 'Metrici stabile, fără semnale critice. Continuă monitorizarea și pregătește 1-2 creative noi pentru testare A/B în următoarele 2 săptămâni.'
      });
    }
  }

  return {
    verdict:    verdict,
    issueCount: issues.length,
    winCount:   wins.length,
    recommendations: recs.slice(0, 3)
  };
}

// ── Creative library aggregator ───────────────────────────
// Groups ads by their creative identity - primarily image_hash for
// static, video_id for video, with name fallback when neither is
// available (rare, usually means a dynamic/catalog creative). Returns
// rows sorted by total spend across all occurrences, with the best CTR
// across uses called out so the operator can see which creative wins
// regardless of which campaign hosts it.
function _groupCreatives_(ads) {
  const groups = {};
  ads.forEach(function (a) {
    let key;
    if (a.videoId)        key = 'v:' + a.videoId;
    else if (a.imageHash) key = 'i:' + a.imageHash;
    else                  key = 'n:' + a.adName;
    const g = groups[key] || (groups[key] = {
      key: key,
      type: a.videoId ? 'video' : (a.imageHash ? 'image' : 'dynamic'),
      thumbnail: a.thumbnail,
      name: a.adName,
      adCount: 0,
      campaigns: {},
      spend: 0, impressions: 0, clicks: 0, purchases: 0,
      bestCtr: 0, bestCtrCampaign: ''
    });
    g.adCount     += 1;
    g.spend       += a.spend;
    g.impressions += a.impressions;
    g.clicks      += a.clicks;
    g.purchases   += a.purchases;
    if (a.thumbnail && !g.thumbnail) g.thumbnail = a.thumbnail;
    if (a.campaignName) g.campaigns[a.campaignName] = (g.campaigns[a.campaignName] || 0) + a.spend;
    if (a.ctr > g.bestCtr) { g.bestCtr = a.ctr; g.bestCtrCampaign = a.campaignName; }
  });
  return Object.keys(groups).map(function (k) {
    const g = groups[k];
    g.ctr      = g.impressions > 0 ? (g.clicks / g.impressions) * 100 : 0;
    g.cpm      = g.impressions > 0 ? (g.spend  / g.impressions) * 1000 : 0;
    g.cpa      = g.purchases   > 0 ? g.spend / g.purchases : 0;
    g.campaignList = Object.keys(g.campaigns).sort(function (a, b) {
      return g.campaigns[b] - g.campaigns[a];
    });
    return g;
  }).sort(function (a, b) { return b.spend - a.spend; });
}

// Tag each creative-library row with a verdict relative to the account
// baseline CTR. Called after _groupCreatives_ so the analysis has the
// summed CTR/spend already. Only creatives with material spend get a
// strong verdict - small spenders are tagged as 'new' to signal they
// haven't accumulated enough signal yet for a real call.
function _annotateCreatives_(library, baselineCtr, totalSpend) {
  const minSpend = Math.max(50, totalSpend * 0.02);   // 2% of total or 50 units
  return library.map(function (g) {
    let verdict = 'neutral', label = 'Monitorizează';
    if (g.spend < minSpend) {
      verdict = 'new';
      label   = 'Insuficient data';
    } else if (baselineCtr > 0 && g.ctr > baselineCtr * 1.3) {
      verdict = 'scale';
      label   = 'Scalează';
    } else if (baselineCtr > 0 && g.ctr < baselineCtr * 0.6) {
      verdict = 'replace';
      label   = 'Înlocuiește';
    } else if (baselineCtr > 0 && g.ctr < baselineCtr * 0.85) {
      verdict = 'watch';
      label   = 'Atenție';
    }
    return Object.assign({}, g, {
      verdict:      verdict,
      verdictLabel: label,
      // Human-readable type - no more 🔄 emoji confusion.
      typeLabel:    g.type === 'video' ? 'Video' : (g.type === 'image' ? 'Imagine' : 'Dinamic')
    });
  });
}

// ── Budget pacing ─────────────────────────────────────────
// For each campaign with a daily budget, compares the actual spend
// within the selected period against the linear target
// (daily_budget × days_in_period). Status thresholds:
//   under   <85% of target  · likely won't spend the budget
//   on-pace 85–115%
//   over   >115%            · spending faster than budget allows
// Pacing only renders for active campaigns with a non-zero daily budget
// - CBO campaigns and lifetime-budget campaigns show their actual spend
// without a pacing verdict.
function _computePacing_(budgets, campaignSpend, since, until) {
  const daysInPeriod = Math.max(1, Math.round((new Date(until) - new Date(since)) / 86400000) + 1);
  // Index spend by name (campaign insights don't include id reliably).
  const spendByName = {};
  campaignSpend.forEach(function (c) { spendByName[c.name] = (spendByName[c.name] || 0) + c.spend; });
  return budgets.filter(function (b) { return b.status === 'ACTIVE' && b.dailyBudget > 0; })
    .map(function (b) {
      const actual = Number(spendByName[b.name]) || 0;
      const target = b.dailyBudget * daysInPeriod;
      const ratio  = target > 0 ? actual / target : 0;
      let verdict;
      if (ratio < 0.85)      verdict = 'under';
      else if (ratio > 1.15) verdict = 'over';
      else                   verdict = 'on';
      return {
        id:           b.id,
        name:         b.name,
        objective:    b.objective,
        dailyBudget:  b.dailyBudget,
        targetSpend:  target,
        actualSpend:  actual,
        ratio:        ratio,
        verdict:      verdict,
        daysInPeriod: daysInPeriod
      };
    }).sort(function (a, b) { return b.actualSpend - a.actualSpend; });
}

// ── Recommendations ──────────────────────────────────────
// Generates 3-5 prioritized recommendations. With ANTHROPIC_API_KEY
// set, sends a structured snapshot to Claude and parses a JSON array
// back. Without the key, falls back to deterministic local heuristics
// - same shape, no LLM cost. The frontend renders both identically.
// Default recommendations dispatcher - heuristic only. AI mode is now
// strictly opt-in via the explicit getAdsRecommendationsAi endpoint
// invoked from a button in the UI, so the Claude API never fires on a
// passive dashboard reload. Keeps the bill predictable; the operator
// pulls AI when they actually want it.
function _generateRecommendations_(snapshot) {
  return _heuristicRecommendations_(snapshot);
}

// Same dispatcher signature as before, but explicit: only triggered
// by the manual button. Returns null on any failure (missing key,
// non-200, parse error) so callers can show the heuristic baseline
// as a graceful fallback.
function _generateRecommendationsClaude_(snapshot) {
  const apiKey = props_().getProperty('ANTHROPIC_API_KEY');
  if (!apiKey) return null;
  try {
    const sys = 'You are a senior Meta Ads strategist analysing a client\'s 30-day performance snapshot. ' +
                'Output strictly a JSON array of 3 to 5 recommendations, each shaped: ' +
                '{"priority":"high"|"med"|"low","title":"<short Romanian title>","body":"<2-4 sentence Romanian explanation>","evidence":"<the specific metric / number that triggered this>"}. ' +
                'Reference actual numbers from the snapshot. No prose outside the JSON array.';
    const payload = {
      model: 'claude-opus-4-7',
      max_tokens: 2000,
      system: sys,
      messages: [{ role: 'user', content: 'Snapshot:\n' + JSON.stringify(snapshot, null, 2) }]
    };
    const resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) {
      Logger.log('Anthropic API HTTP ' + resp.getResponseCode() + ': ' + resp.getContentText().substring(0, 400));
      return null;
    }
    const parsed = JSON.parse(resp.getContentText());
    const text = (parsed.content || []).map(function (c) { return c.text || ''; }).join('');
    const match = text.match(/\[[\s\S]*\]/);
    if (!match) return null;
    const recs = JSON.parse(match[0]);
    return Array.isArray(recs) ? recs.slice(0, 5).map(function (r) {
      return {
        priority: String(r.priority || 'med').toLowerCase(),
        title:    String(r.title    || '(no title)'),
        body:     String(r.body     || ''),
        evidence: String(r.evidence || ''),
        source:   'ai'
      };
    }) : null;
  } catch (e) {
    Logger.log('Anthropic call failed: ' + e.message);
    return null;
  }
}

function _heuristicRecommendations_(snapshot) {
  const t = snapshot.totals || {};
  const recs = [];
  const push = function (priority, title, body, evidence) {
    recs.push({ priority: priority, title: title, body: body, evidence: evidence, source: 'heuristic' });
  };
  if (t.frequency > 3) {
    push('high', 'Frecvență prea mare - refresh creative',
      'Frecvența medie este ' + (t.frequency || 0).toFixed(2) + ' (>3). Audiența vede aceleași anunțuri repetat, CPM va crește și CTR va scădea. Rotește creative-urile sau extinde audiența.',
      'Frequency: ' + (t.frequency || 0).toFixed(2));
  }
  if (t.funnelLeakPct > 30) {
    push('high', 'Pierdere mare click → landing page',
      (t.funnelLeakPct || 0).toFixed(0) + '% din click-uri nu ajung la landing page. Cauze probabile: site lent (LCP > 3s), redirect-uri, pop-up-uri intruzive. Verifică Core Web Vitals.',
      'Funnel leak: ' + (t.funnelLeakPct || 0).toFixed(1) + '%');
  }
  if (t.roas != null && t.purchases > 0 && t.roas < 2) {
    push('high', 'ROAS sub 2× - nerentabil',
      'ROAS-ul Meta este ' + (t.roas || 0).toFixed(2) + '×. Sub 2× rar acoperă marja. Pauză campanii cu ROAS < 1.5×, dublează bugetul pe cele cu ROAS > 3×.',
      'Meta ROAS: ' + (t.roas || 0).toFixed(2) + '×');
  }
  if (t.video3s > 0 && t.hookRate < 25) {
    push('med', 'Hook rate scăzut (<25%)',
      'Doar ' + (t.hookRate || 0).toFixed(1) + '% din vizualizări trec de 3 secunde. Testează intro mai vizual, text overlay în primele frame-uri, întrebare directă către viewer.',
      'Hook rate: ' + (t.hookRate || 0).toFixed(1) + '%');
  }
  if (t.video3s > 0 && t.holdRate < 15) {
    push('med', 'Hold rate scăzut (<15%)',
      'Numai ' + (t.holdRate || 0).toFixed(1) + '% din viewerii care văd 3s ajung la 75%. Scurtează durata, varietate mai mare în scene, ritm mai alert.',
      'Hold rate: ' + (t.holdRate || 0).toFixed(1) + '%');
  }
  if (t.ctr < 1.0 && t.impressions > 10000) {
    push('med', 'CTR sub 1% - creative slab',
      'Cu CTR de ' + (t.ctr || 0).toFixed(2) + '% pe ' + (Number(t.impressions)||0).toLocaleString('ro-RO') + ' impresii, creative-urile nu captează atenția. Testează: hook video mai puternic, copy direct cu beneficiu clar, CTA explicit.',
      'CTR: ' + (t.ctr || 0).toFixed(2) + '%');
  }
  const fa = snapshot.fatigueAds || [];
  if (fa.length > 0) {
    push('high', fa.length + ' anunț(uri) cu fatigue',
      'Există ' + fa.length + ' anunț(uri) cu frecvență mare și CTR sub jumătate din media contului. Pauză-le și înlocuiește cu variante noi. Spend "irosit" estimat: ' +
      fa.reduce(function (s, a) { return s + (a.wastedSpend || 0); }, 0).toFixed(0) + ' ' + (t.currency || ''),
      fa.slice(0, 3).map(function (a) { return a.adName; }).join(' · '));
  }
  const pacing = (snapshot.budgetPacing || []).filter(function (p) { return p.verdict !== 'on'; });
  if (pacing.length > 0) {
    const under = pacing.filter(function (p) { return p.verdict === 'under'; });
    const over  = pacing.filter(function (p) { return p.verdict === 'over';  });
    if (over.length > 0) {
      push('med', 'Campanii peste pace',
        over.length + ' campanie/campanii cheltuie peste 115% din pace-ul liniar - ajustează bugetele dacă bugetul lunar e fix.',
        over.slice(0, 3).map(function (p) { return p.name + ' (' + (p.ratio * 100).toFixed(0) + '%)'; }).join(' · '));
    }
    if (under.length > 0) {
      push('low', 'Campanii sub pace',
        under.length + ' campanie/campanii sub 85% din pace - verifică audiența, sumarul de licitație sau pauzează dacă nu mai sunt prioritare.',
        under.slice(0, 3).map(function (p) { return p.name + ' (' + (p.ratio * 100).toFixed(0) + '%)'; }).join(' · '));
    }
  }
  if (t.blendedRoas != null && t.roas != null && t.blendedRoas > 0 && t.roas > 0) {
    const gap = t.blendedRoas - t.roas;
    if (gap > 1) {
      push('low', 'Atribuire sub-raportată',
        'Blended ROAS (' + t.blendedRoas.toFixed(2) + '×) este mult peste Meta ROAS (' + t.roas.toFixed(2) + '×). Diferența probabil vine de la conversii ne-atribuite de Pixel (iOS 14.5+, AdBlock). Investește în CAPI server-side pentru atribuire corectă.',
        'Gap: ' + gap.toFixed(2) + '×');
    }
  }
  if (!recs.length) {
    push('low', 'Performanță în limite normale',
      'Nu am identificat semnale critice în datele curente. Continuă monitorizarea și testează creative noi periodic pentru a evita ad fatigue înainte să apară.',
      ' - ');
  }
  return recs.slice(0, 6);
}

function getAdsData_(client, platform, filters) {
  const empty = { configured: false, totals: null, dailySeries: [], topCampaigns: [], perAccount: [] };
  try {
    if (!client) return Object.assign(empty, { reason: 'no-client' });
    // Resolve the list of Ad Account ids (new array or legacy singular).
    let ids = (client.adAccountIds || []).slice();
    if (!ids.length && client.adAccountId) ids = [client.adAccountId];
    ids = ids.map(_normalizeAdAccountId_).filter(Boolean);
    // Dedupe while preserving order.
    const seen = {};
    ids = ids.filter(function (x) { if (seen[x]) return false; seen[x] = 1; return true; });
    if (!ids.length) return Object.assign(empty, { reason: 'no-ad-account' });

    const token = props_().getProperty(PROP.metaSystemToken);
    if (!token) return Object.assign(empty, { reason: 'no-token' });

    // Period: dashboard's filters (UTC), default last 30 days.
    const tz = Session.getScriptTimeZone();
    const dEnd   = filters && filters.dateEnd   ? new Date(filters.dateEnd)   : new Date();
    const dStart = filters && filters.dateStart ? new Date(filters.dateStart) : new Date(dEnd.getTime() - 29 * 86400000);
    const since = Utilities.formatDate(dStart, tz, 'yyyy-MM-dd');
    const until = Utilities.formatDate(dEnd,   tz, 'yyyy-MM-dd');
    const timeRange = encodeURIComponent(JSON.stringify({ since: since, until: until }));

    const cache = CacheService.getScriptCache();
    // Cache key carries a schema version so deploys that change the
    // response shape (or the upstream request) don't serve stale rows
    // from before the change. Bump on every backend schema change.
    const ck = 'ads_v9_' + (client.id || 'x') + '_' + since + '_' + until + '_' + ids.join(',');
    const cached = cache.get(ck);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (parsed.__neg) return Object.assign(empty, { reason: parsed.reason || 'cached-error' });
        return parsed;
      } catch (_) { /* fall through to refetch */ }
    }

    // Fetch each account in parallel-ish (Apps Script is single-threaded
    // per execution, but UrlFetchApp.fetchAll batches efficiently). Keep
    // the single-request path simple; for >1 account we still call them
    // sequentially because each makes 3 sub-requests.
    const perAccount = ids.map(function (actId) {
      const r = _fetchAdAccountInsights_(actId, timeRange, token);
      if (!r.ok) return { accountId: actId, error: r.reason };
      // Best-effort ad-level + budget data. Both return [] on failure
      // AND any thrown exception is caught so a transient issue in one
      // sub-call (rate limit, URL malformation, weird permissions edge)
      // doesn't cascade into killing getAdsData_ entirely. We already
      // saw "Invalid argument" from UrlFetchApp on a 40-id batch when
      // CHUNK was 100 - this catch is the last line of defence even
      // after the chunking fix.
      let ads = [];
      let budgets = [];
      try { ads     = _fetchAdLevelData_(actId, timeRange, token); }
      catch (e) { Logger.log('  ads-level ' + actId + ' threw: ' + e.message); }
      try { budgets = _fetchCampaignBudgets_(actId, token); }
      catch (e) { Logger.log('  ads-budget ' + actId + ' threw: ' + e.message); }
      return {
        accountId:    actId,
        currency:     r.totals.currency,
        totals:       r.totals,
        _daily:       r.dailySeries,
        _campaigns:   r.campaigns,
        _attribution: r.attribution,
        _format:      r.formatBreakdown,
        _ads:         ads,
        _budgets:     budgets
      };
    });

    // Surface a hard failure only when EVERY account errored.
    const liveAccounts = perAccount.filter(function (a) { return !a.error; });
    if (!liveAccounts.length) {
      cache.put(ck, JSON.stringify({ __neg: true, reason: 'api-error' }), 300);
      return Object.assign(empty, { reason: 'api-error', perAccount: perAccount });
    }

    // ── Aggregation ────────────────────────────────────────
    // Sum the additive metrics; for derived rates we re-derive from the
    // sums (more accurate than averaging Meta's already-rounded values).
    const agg = {
      spend: 0, impressions: 0, reach: 0, clicks: 0,
      frequency_w: 0, frequency_w_div: 0,
      // New: purchases + ROAS inputs + video + funnel
      purchases: 0, purchaseValue: 0,
      videoPlays: 0, video3s: 0,
      videoP25: 0, videoP50: 0, videoP75: 0, videoP100: 0,
      linkClicks: 0, landingViews: 0
    };
    const currencies = {};
    liveAccounts.forEach(function (a) {
      const t = a.totals;
      agg.spend         += t.spend;
      agg.impressions   += t.impressions;
      agg.reach         += t.reach;
      agg.clicks        += t.clicks;
      // Frequency is impressions/reach per account; weight by impressions
      // so cross-account averages don't distort small accounts.
      agg.frequency_w     += (Number(t.frequency) || 0) * (Number(t.impressions) || 0);
      agg.frequency_w_div += (Number(t.impressions) || 0);
      agg.purchases     += Number(t.purchases)    || 0;
      agg.purchaseValue += Number(t.purchaseValue)|| 0;
      agg.videoPlays    += Number(t.videoPlays)   || 0;
      agg.video3s       += Number(t.video3s)      || 0;
      agg.videoP25      += Number(t.videoP25)     || 0;
      agg.videoP50      += Number(t.videoP50)     || 0;
      agg.videoP75      += Number(t.videoP75)     || 0;
      agg.videoP100     += Number(t.videoP100)    || 0;
      agg.linkClicks    += Number(t.linkClicks)   || 0;
      agg.landingViews  += Number(t.landingPageViews) || 0;
      currencies[t.currency] = (currencies[t.currency] || 0) + t.spend;
    });
    // Pick the dominant currency (by spend); flag mixed if more than one.
    const currencyList = Object.keys(currencies);
    const mixedCurrencies = currencyList.length > 1;
    let dominantCurrency = currencyList[0] || 'USD';
    if (mixedCurrencies) {
      dominantCurrency = currencyList.reduce(function (best, c) {
        return currencies[c] > currencies[best] ? c : best;
      }, currencyList[0]);
    }
    const totals = {
      spend:       agg.spend,
      impressions: agg.impressions,
      reach:       agg.reach,
      clicks:      agg.clicks,
      cpm:         agg.impressions > 0 ? (agg.spend / agg.impressions) * 1000 : 0,
      cpc:         agg.clicks      > 0 ? (agg.spend / agg.clicks)             : 0,
      ctr:         agg.impressions > 0 ? (agg.clicks / agg.impressions) * 100 : 0,
      frequency:   agg.frequency_w_div > 0 ? (agg.frequency_w / agg.frequency_w_div) : 0,
      currency:    dominantCurrency,
      // Purchase / ROAS - derived from the summed purchase value, NOT from
      // averaging per-account ROAS (which would double-weight tiny accounts).
      purchases:     agg.purchases,
      purchaseValue: agg.purchaseValue,
      roas:          agg.spend > 0 ? agg.purchaseValue / agg.spend : 0,
      // Video engagement - same re-derivation logic.
      videoPlays:    agg.videoPlays,
      video3s:       agg.video3s,
      videoP25:      agg.videoP25,
      videoP50:      agg.videoP50,
      videoP75:      agg.videoP75,
      videoP100:     agg.videoP100,
      hookRate:      agg.impressions > 0 ? (agg.video3s / agg.impressions) * 100 : 0,
      holdRate:      agg.video3s     > 0 ? (agg.videoP75 / agg.video3s) * 100    : 0,
      // Funnel leak: link clicks that didn't end up in a landing-page view.
      // Only meaningful when LPV is firing (pixel installed). When LPV is 0
      // and link clicks are 0, leak is 0 (not -Infinity).
      linkClicks:        agg.linkClicks,
      landingPageViews:  agg.landingViews,
      funnelLeakPct:     agg.linkClicks > 0
        ? Math.max(0, (agg.linkClicks - agg.landingViews) / agg.linkClicks * 100)
        : 0
    };

    // Per-window attribution - sum across accounts so the frontend toggle
    // sees the same per-window numbers regardless of how many ad accounts
    // the client owns.
    const attribution = {};
    ADS_ATTRIBUTION_WINDOWS.forEach(function (w) {
      let p = 0, pv = 0, sp = 0;
      liveAccounts.forEach(function (a) {
        const aw = (a._attribution && a._attribution[w]) || {};
        p  += Number(aw.purchases)     || 0;
        pv += Number(aw.purchaseValue) || 0;
        sp += Number(a.totals.spend)   || 0;
      });
      attribution[w] = {
        purchases:     p,
        purchaseValue: pv,
        roas:          sp > 0 ? pv / sp : 0
      };
    });

    // ── Blended ROAS ─────────────────────────────────────
    // Revenue comes from a Script Property `REVENUE_BY_CLIENT` shaped as:
    //   { "<clientId>": { "yyyy-MM": <revenue-number>, ... }, ... }
    // The dashboard period is mapped to the months it spans and matching
    // monthly totals are summed. Partial-month periods get a pro-rated
    // share (revenue × days-in-period-overlapping-month / days-in-month).
    let revenue = null, blendedRoas = null;
    let revenueDetail = { configured: false, months: [], note: '' };
    try {
      const revRaw = props_().getProperty('REVENUE_BY_CLIENT');
      if (revRaw && client.id) {
        const all = JSON.parse(revRaw);
        const byMonth = (all && all[client.id]) || null;
        if (byMonth && typeof byMonth === 'object') {
          revenueDetail.configured = true;
          let total = 0;
          // Iterate every month between since and until inclusive.
          const start = new Date(since + 'T00:00:00');
          const end   = new Date(until + 'T00:00:00');
          let cursor = new Date(start.getFullYear(), start.getMonth(), 1);
          while (cursor <= end) {
            const monthKey = Utilities.formatDate(cursor, tz, 'yyyy-MM');
            const monthRevenue = Number(byMonth[monthKey]) || 0;
            if (monthRevenue > 0) {
              const monthStart = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
              const monthEnd   = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
              const overlapStart = start > monthStart ? start : monthStart;
              const overlapEnd   = end   < monthEnd   ? end   : monthEnd;
              const overlapDays  = Math.max(0, Math.round((overlapEnd - overlapStart) / 86400000) + 1);
              const monthDays    = monthEnd.getDate();
              const share        = monthDays > 0 ? overlapDays / monthDays : 0;
              const portion      = monthRevenue * share;
              total += portion;
              revenueDetail.months.push({ month: monthKey, total: monthRevenue, used: portion });
            } else {
              revenueDetail.months.push({ month: monthKey, total: 0, used: 0, missing: true });
            }
            cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
          }
          revenue = total;
          blendedRoas = agg.spend > 0 ? total / agg.spend : 0;
        } else {
          revenueDetail.note = 'No revenue entries for client ' + client.id;
        }
      } else {
        revenueDetail.note = 'REVENUE_BY_CLIENT Script Property not set';
      }
    } catch (e) {
      revenueDetail.note = 'REVENUE_BY_CLIENT parse error: ' + e.message;
    }
    if (revenue != null) {
      totals.revenue     = revenue;
      totals.blendedRoas = blendedRoas;
    }

    // Daily series - sum by date across accounts. Currencies differ?
    // We still sum the spend numbers in the dominant currency's column,
    // but the UI surfaces a "mixed currencies" warning so the operator
    // knows the chart is approximate.
    const dailyByDate = {};
    liveAccounts.forEach(function (a) {
      (a._daily || []).forEach(function (d) {
        const slot = dailyByDate[d.date] || (dailyByDate[d.date] = { date: d.date, spend: 0, impressions: 0 });
        slot.spend       += d.spend;
        slot.impressions += d.impressions;
      });
    });
    const dailySeries = Object.keys(dailyByDate).sort().map(function (k) {
      // Derive CPM per day from the summed spend/impressions so the chart
      // and the daily CPM trend stay consistent.
      const d = dailyByDate[k];
      d.cpm = d.impressions > 0 ? (d.spend / d.impressions) * 1000 : 0;
      return d;
    });

    // Top campaigns - merge across accounts, sort by spend, top 5. Each
    // entry carries its source account id + currency so the operator can
    // disambiguate identical campaign names across accounts and read the
    // amount in the right currency.
    const allCampaigns = [];
    liveAccounts.forEach(function (a) {
      (a._campaigns || []).forEach(function (c) { allCampaigns.push(c); });
    });
    const topCampaigns = allCampaigns
      .sort(function (a, b) { return b.spend - a.spend; })
      .slice(0, 5);

    // Format breakdown - merge per (publisher, position) across accounts.
    // Sum spend/impressions/clicks/purchases; re-derive CTR/CPM/CVR from
    // the sums for the same reason as the totals block.
    const fmtKey = function (r) { return (r.publisher || '') + '|' + (r.position || ''); };
    const fmtAcc = {};
    liveAccounts.forEach(function (a) {
      (a._format || []).forEach(function (r) {
        const k = fmtKey(r);
        const slot = fmtAcc[k] || (fmtAcc[k] = {
          publisher: r.publisher, position: r.position,
          spend: 0, impressions: 0, reach: 0, clicks: 0, purchases: 0, linkClicks: 0
        });
        slot.spend       += r.spend;
        slot.impressions += r.impressions;
        slot.reach       += r.reach;
        slot.clicks      += r.clicks;
        slot.purchases   += r.purchases;
        slot.linkClicks  += r.linkClicks;
      });
    });
    const formatBreakdown = Object.keys(fmtAcc).map(function (k) {
      const r = fmtAcc[k];
      return {
        publisher:   r.publisher,
        position:    r.position,
        format:      _adsFormatLabel_(r.publisher, r.position),
        spend:       r.spend,
        impressions: r.impressions,
        reach:       r.reach,
        clicks:      r.clicks,
        purchases:   r.purchases,
        linkClicks:  r.linkClicks,
        ctr:         r.impressions > 0 ? (r.clicks / r.impressions) * 100 : 0,
        cpm:         r.impressions > 0 ? (r.spend / r.impressions) * 1000 : 0,
        cpa:         r.purchases > 0 ? r.spend / r.purchases : 0
      };
    }).sort(function (a, b) { return b.spend - a.spend; });

    // ── Cross-account ad-level merge ──────────────────────
    // Each ad's `accountId` rides along so the UI can disambiguate
    // identical ad names across accounts.
    const allAds = [];
    liveAccounts.forEach(function (a) {
      (a._ads || []).forEach(function (ad) {
        allAds.push(Object.assign({}, ad, { accountId: a.accountId, currency: a.currency }));
      });
    });
    const fatigueAds = _detectFatigue_(allAds, totals);
    const creativeLibrary = _annotateCreatives_(_groupCreatives_(allAds).slice(0, 20), totals.ctr, totals.spend);

    // ── Per-campaign analysis ─────────────────────────────
    // Each top-spend campaign gets a verdict + 1-3 specific recs. The
    // baseline is the account-level totals so a campaign's CTR is
    // compared against its own account's average, not a universal one.
    // Top 10 by spend covers more than the top-5 table - operators
    // need every active campaign judged, not just the biggest spenders.
    const baseline = { ctr: totals.ctr, cpm: totals.cpm, frequency: totals.frequency };
    const campaignVerdicts = allCampaigns
      .slice(0)
      .sort(function (a, b) { return b.spend - a.spend; })
      .slice(0, 10)
      .map(function (c) {
        const analysis = _analyzeCampaign_(c, baseline);
        return Object.assign({}, c, analysis);
      });

    // ── Budget pacing across all accounts ─────────────────
    const allBudgets = [];
    liveAccounts.forEach(function (a) {
      (a._budgets || []).forEach(function (b) {
        allBudgets.push(Object.assign({}, b, { accountId: a.accountId, currency: a.currency }));
      });
    });
    const budgetPacing = _computePacing_(allBudgets, allCampaigns, since, until);

    // ── AI recommendations (or heuristic fallback) ────────
    // Snapshot is purposefully compact - only the high-signal fields,
    // capped lists - so token use stays bounded when Claude is wired up.
    const recommendations = _generateRecommendations_({
      period:           { since: since, until: until },
      totals:           totals,
      formatBreakdown:  formatBreakdown.slice(0, 5),
      topCampaigns:     topCampaigns,
      fatigueAds:       fatigueAds.slice(0, 8),
      creativeLibrary:  creativeLibrary.slice(0, 5),
      campaignVerdicts: campaignVerdicts.slice(0, 8),
      budgetPacing:     budgetPacing
    });

    // Strip the leading-underscore working fields from perAccount so the
    // wire payload is minimal.
    const perAccountClean = perAccount.map(function (a) {
      if (a.error) return { accountId: a.accountId, error: a.error };
      return { accountId: a.accountId, currency: a.currency, totals: a.totals };
    });

    const out = {
      configured:      true,
      adAccountIds:    ids,
      period:          { since: since, until: until },
      totals:          totals,
      attribution:     attribution,
      attributionWindows: ADS_ATTRIBUTION_WINDOWS,
      revenueDetail:   revenueDetail,
      dailySeries:     dailySeries,
      topCampaigns:    topCampaigns,
      formatBreakdown: formatBreakdown,
      perAccount:      perAccountClean,
      mixedCurrencies: mixedCurrencies,
      // New in v2.1
      fatigueAds:        fatigueAds.slice(0, 12),
      creativeLibrary:   creativeLibrary,
      campaignVerdicts:  campaignVerdicts,
      budgetPacing:      budgetPacing,
      recommendations:   recommendations,
      // Marker so the UI can show "AI" vs "Heuristic" badge on the recs card.
      recommendationsSource: (recommendations[0] && recommendations[0].source) || 'heuristic'
    };
    try { cache.put(ck, JSON.stringify(out), 1800); } catch (_) { /* skip on size cap */ }
    return out;
  } catch (e) {
    Logger.log('getAdsData_ error: ' + e.message + '\n' + e.stack);
    return Object.assign(empty, { reason: 'exception', error: e.message });
  }
}

// ── Listening (page comments + sentiment) ─────────────────
// Pulls live comments from the page's own posts via Meta Graph API,
// aggregates them by sentiment / commenter / volume, and returns a
// snapshot for the Content > Listening section.
//
// Token model: uses META_SYSTEM_TOKEN (the same one the Ads module
// uses). The page must be assigned to the System User in Business
// Settings with at least pages_read_engagement + pages_read_user_content
// scopes for comments to be readable. Without them the call fails with
// 400 ("Insufficient permission"); the renderer surfaces that reason
// explicitly so the operator knows the fix.
//
// Sentiment: defaults to a Romanian-keyword heuristic; if Script
// Property ANTHROPIC_API_KEY is set, comments are batched to Claude
// for proper classification. Source ('ai' vs 'heuristic') rides along
// in the response so the UI can show the right badge.
function getListeningForClient(token, clientId, platform, filters) {
  const v = requireClientAccess_(token, clientId);
  const _t0 = Date.now();
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);

  const empty = {
    configured: false, totals: null, sentiment: null,
    recentComments: [], topCommenters: [], byPost: []
  };

  // Resolve the FB page id from the client config. Order: explicit
  // pageId, FB-specific, then IG. The FB page id is what Graph uses
  // for /posts and /comments endpoints regardless of which surface
  // the content was published on.
  const pageId = client.pageId || client.fbPageId || client.igPageId || '';
  if (!pageId) return Object.assign(empty, { reason: 'no-page-id' });

  const metaToken = props_().getProperty(PROP.metaSystemToken);
  if (!metaToken) return Object.assign(empty, { reason: 'no-token' });

  // Period: dashboard filters (UTC), default last 30 days. Same shape
  // as the Ads module so the cache keys are predictable.
  const tz = Session.getScriptTimeZone();
  const dEnd   = filters && filters.dateEnd   ? new Date(filters.dateEnd)   : new Date();
  const dStart = filters && filters.dateStart ? new Date(filters.dateStart) : new Date(dEnd.getTime() - 29 * 86400000);
  const since = Utilities.formatDate(dStart, tz, 'yyyy-MM-dd');
  const until = Utilities.formatDate(dEnd,   tz, 'yyyy-MM-dd');

  const cache = CacheService.getScriptCache();
  const ck = 'listen_v5_' + clientId + '_' + since + '_' + until + '_' + pageId;
  const cached = cache.get(ck);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (!parsed.__neg) return parsed;
      // Negative-cache rows now also carry the Meta error body so the
      // operator gets the actual diagnostic on cached hits, not just
      // the generic "scope is missing" hint.
      return Object.assign(empty, {
        reason: parsed.reason || 'cached-error',
        error:  parsed.error  || ''
      });
    } catch (_) { /* refetch */ }
  }

  // ── New Pages Experience (NPE) workaround ─────────────
  // Pages migrated to the New Pages Experience reject user / System
  // User tokens directly for content reads (error_subcode 2069032).
  // The fix: exchange the System User token for a per-page access
  // token via /{page-id}?fields=access_token. The returned token is
  // a Page Access Token that the new experience accepts.
  // Cached separately so we don't hit /{page}?fields=access_token on
  // every dashboard load (page tokens for System Users don't expire
  // as long as the assignment stays in place).
  let pageToken = metaToken;
  const pageTokKey = 'pagetok_' + pageId;
  const cachedPageTok = cache.get(pageTokKey);
  if (cachedPageTok) {
    pageToken = cachedPageTok;
  } else {
    const tokExUrl = 'https://graph.facebook.com/' + metaApiVersion_() + '/' + pageId +
                     '?fields=access_token&access_token=' + encodeURIComponent(metaToken);
    const tokExResp = fetchWithRetry_(tokExUrl, { muteHttpExceptions: true });
    if (tokExResp && tokExResp.getResponseCode() === 200) {
      try {
        const tj = JSON.parse(tokExResp.getContentText());
        if (tj && tj.access_token) {
          pageToken = tj.access_token;
          // Cache for 6 hours - long enough to amortize the exchange
          // call across normal usage, short enough that a revoked
          // page assignment self-heals within a working session.
          cache.put(pageTokKey, pageToken, 21600);
        }
      } catch (_) { /* fall back to system token */ }
    } else if (tokExResp) {
      Logger.log('Page token exchange for ' + pageId + ' HTTP ' + tokExResp.getResponseCode() + ': ' +
                 tokExResp.getContentText().substring(0, 300));
    }
  }

  // One Graph call: page posts in the period with up to 25 comments
  // each nested inline. Uses the page-scoped token (NPE-compatible).
  // Includes commenter id + like_count so we can build top-commenters +
  // sentiment-by-engagement views.
  const apiV = metaApiVersion_();
  const auth = '&access_token=' + encodeURIComponent(pageToken);
  const url = 'https://graph.facebook.com/' + apiV + '/' + pageId + '/posts' +
              '?fields=' + encodeURIComponent('id,message,created_time,permalink_url,comments.limit(25){id,message,from{name,id},created_time,like_count}') +
              '&since=' + since + '&until=' + until + '&limit=25' + auth;
  const resp = fetchWithRetry_(url, { muteHttpExceptions: true });
  if (!resp || resp.getResponseCode() !== 200) {
    const code = resp ? resp.getResponseCode() : 0;
    const body = resp ? resp.getContentText() : '';
    Logger.log('Listening fetch HTTP ' + code + ': ' + body.substring(0, 400));
    // Persist the error body inside the negative cache too so the UI
    // diagnostic survives across the 5-min negative TTL.
    const errSnippet = body ? body.substring(0, 280) : ('HTTP ' + code + ' / no response body');
    cache.put(ck, JSON.stringify({ __neg: true, reason: 'api-error', error: errSnippet }), 300);
    return Object.assign(empty, { reason: 'api-error', error: errSnippet });
  }

  const posts = JSON.parse(resp.getContentText()).data || [];
  const allComments = [];
  let postsWithComments = 0;
  const byPost = [];
  posts.forEach(function (p) {
    const cs = (p.comments && p.comments.data) || [];
    if (cs.length) postsWithComments++;
    byPost.push({
      postId:        String(p.id || ''),
      message:       String(p.message || '').substring(0, 140),
      createdTime:   String(p.created_time || ''),
      permalink:     String(p.permalink_url || ''),
      commentCount:  cs.length
    });
    cs.forEach(function (c) {
      const fromName = (c.from && c.from.name) || 'Anonim';
      const fromId   = (c.from && c.from.id)   || '';
      allComments.push({
        postId:        String(p.id || ''),
        postSnippet:   String(p.message || '').substring(0, 80),
        postPermalink: String(p.permalink_url || ''),
        commentId:     String(c.id || ''),
        message:       String(c.message || ''),
        fromName:      String(fromName),
        fromId:        String(fromId),
        createdTime:   String(c.created_time || ''),
        likeCount:     Number(c.like_count) || 0
      });
    });
  });

  const scored = _scoreSentiment_(allComments);
  const sentimentTotals = { positive: 0, neutral: 0, negative: 0 };
  scored.forEach(function (c) { sentimentTotals[c.sentiment] = (sentimentTotals[c.sentiment] || 0) + 1; });

  // Top commenters: by count, tiebreak by total likes received.
  const commenterMap = {};
  scored.forEach(function (c) {
    const key = c.fromId || c.fromName || '?';
    if (!commenterMap[key]) commenterMap[key] = { name: c.fromName, id: c.fromId, count: 0, totalLikes: 0 };
    commenterMap[key].count      += 1;
    commenterMap[key].totalLikes += c.likeCount;
  });
  const topCommenters = Object.keys(commenterMap).map(function (k) { return commenterMap[k]; })
    .sort(function (a, b) { return (b.count - a.count) || (b.totalLikes - a.totalLikes); })
    .slice(0, 10);

  // Recent feed: newest first, capped at 25 for the wire payload.
  const recentComments = scored.slice(0)
    .sort(function (a, b) { return new Date(b.createdTime) - new Date(a.createdTime); })
    .slice(0, 25);

  byPost.sort(function (a, b) { return b.commentCount - a.commentCount; });

  const out = {
    configured: true,
    period:     { since: since, until: until },
    pageId:     pageId,
    totals: {
      totalComments:      scored.length,
      postsScanned:       posts.length,
      postsWithComments:  postsWithComments,
      avgCommentsPerPost: posts.length > 0 ? scored.length / posts.length : 0,
      uniqueCommenters:   Object.keys(commenterMap).length
    },
    sentiment: {
      positive: sentimentTotals.positive,
      neutral:  sentimentTotals.neutral,
      negative: sentimentTotals.negative,
      // Sentiment is always heuristic on the initial fetch; the explicit
      // 'Classify with Claude' button calls getListeningSentimentAi which
      // returns AI-classified sentiment without re-fetching the comments.
      source:   'heuristic'
    },
    recentComments: recentComments,
    topCommenters:  topCommenters,
    byPost:         byPost.slice(0, 10)
  };
  try { cache.put(ck, JSON.stringify(out), 1800); } catch (_) { /* skip on size cap */ }

  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   'LISTEN_FETCH',
    client:   clientId,
    platform: normalizePlatform_(platform),
    tabs:     pageId,
    period:   since + '..' + until,
    details:  'posts=' + posts.length + ' comments=' + scored.length + ' source=' + out.sentiment.source + ' dur=' + (Date.now()-_t0) + 'ms',
    status:   'OK'
  });
  return out;
}

// Sentiment classifier dispatcher. Uses Claude when ANTHROPIC_API_KEY
// is configured AND volume is bounded (<=200 comments per call so
// token use stays predictable); otherwise falls back to the Romanian-
// keyword heuristic. Both paths return the same shape: each comment
// gets a `sentiment` field of 'positive' / 'neutral' / 'negative'.
// Default sentiment dispatcher - heuristic only. AI mode is now strictly
// opt-in via the explicit getListeningSentimentAi endpoint invoked from
// a button in the UI, so the Anthropic API never fires on a passive
// dashboard reload. Operator pulls AI when they want a deeper read.
function _scoreSentiment_(comments) {
  if (!comments || !comments.length) return comments || [];
  return _scoreSentimentHeuristic_(comments);
}

function _scoreSentimentHeuristic_(comments) {
  // Romanian + common English social-media positive/negative tokens.
  // Diacritic-folded so "bună" / "buna" / "BUNĂ" all match the same way.
  const POS = ('bun bună buna super excelent grozav minunat iubesc mulțumesc multumesc perfect frumos wow top recomand placut plăcut adoram excelente fantastic amazing great love loved nice awesome best happy thanks').split(' ');
  const NEG = ('rău rau prost dezamăgit dezamagit urât urat oribil aiurea jenant păcălit pacalit escroc nemultumit nemulțumit jignit naspa nasol slab varza bad hate terrible awful worst hated boring disappointed').split(' ');
  function fold(s) {
    return String(s || '').toLowerCase()
      .replace(/[ăâ]/g, 'a').replace(/î/g, 'i').replace(/[șş]/g, 's').replace(/[țţ]/g, 't');
  }
  const posSet = {}, negSet = {};
  POS.forEach(function (w) { posSet[fold(w)] = 1; });
  NEG.forEach(function (w) { negSet[fold(w)] = 1; });
  return comments.map(function (c) {
    const folded = fold(c.message);
    const tokens = folded.split(/[^a-z0-9]+/);
    let p = 0, n = 0;
    tokens.forEach(function (t) {
      if (!t) return;
      if (posSet[t]) p++;
      if (negSet[t]) n++;
    });
    let s = 'neutral';
    if (p > n)      s = 'positive';
    else if (n > p) s = 'negative';
    return Object.assign({}, c, { sentiment: s, sentimentScore: p - n });
  });
}

function _scoreSentimentClaude_(comments, apiKey) {
  try {
    // Send the comments as an indexed array so Claude responds with
    // a parallel JSON array of {i, s} pairs - cheap to parse, no order drift.
    const items = comments.map(function (c, i) { return { i: i, t: c.message }; });
    const sys = 'You are a sentiment classifier for Romanian and English social-media comments. ' +
                'Read each input message and assign exactly one label: "positive", "neutral", or "negative". ' +
                'Reply with ONLY a JSON array of {"i": <index>, "s": "<label>"} entries - no prose, no markdown.';
    const payload = {
      model: 'claude-opus-4-7',
      max_tokens: Math.min(4000, 50 + comments.length * 12),
      system: sys,
      messages: [{ role: 'user', content: JSON.stringify(items) }]
    };
    const resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) {
      Logger.log('Sentiment Claude HTTP ' + resp.getResponseCode() + ': ' + resp.getContentText().substring(0, 300));
      return null;
    }
    const parsed = JSON.parse(resp.getContentText());
    const text = (parsed.content || []).map(function (c) { return c.text || ''; }).join('');
    const match = text.match(/\[[\s\S]*\]/);
    if (!match) return null;
    const labels = JSON.parse(match[0]);
    const byIdx = {};
    labels.forEach(function (r) {
      const lab = String(r.s || '').toLowerCase();
      byIdx[r.i] = (lab === 'positive' || lab === 'negative') ? lab : 'neutral';
    });
    return comments.map(function (c, i) {
      return Object.assign({}, c, { sentiment: byIdx[i] || 'neutral', sentimentScore: 0 });
    });
  } catch (e) {
    Logger.log('Sentiment Claude error: ' + e.message);
    return null;
  }
}

// Public, token-gated, per-client-scoped endpoint that the Ads module
// calls directly. (Kept separate from getDashboardData so the Marketing
// API isn't hit unless the operator actually opens the Ads tab.)
function getAdsForClient(token, clientId, platform, filters) {
  const v = requireClientAccess_(token, clientId);
  const _t0 = Date.now();
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);
  const result = getAdsData_(client, platform, filters || {});
  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   'ADS_FETCH',
    client:   clientId,
    platform: normalizePlatform_(platform),
    tabs:     (result.adAccountIds || []).join(','),
    period:   (filters && filters.dateStart) ? (filters.dateStart + '..' + (filters.dateEnd || '')) : 'last-30d',
    details:  result.configured
      ? ('accounts=' + (result.perAccount || []).length + ' spend=' + (result.totals && result.totals.spend) + ' ' + (result.totals && result.totals.currency) + ' dur=' + (Date.now()-_t0) + 'ms')
      : ('reason=' + (result.reason || 'unknown')),
    status:   result.configured ? 'OK' : 'EMPTY'
  });
  return result;
}

// ── Explicit AI triggers (button-driven, opt-in cost) ─────
// These two endpoints fire Claude ONLY when the user clicks the
// dedicated 'Generate with Claude' / 'Classify with Claude' buttons.
// Passive dashboard reloads stay heuristic-only so the bill is
// predictable and the operator decides when to spend tokens.
//
// Both endpoints cache their AI output server-side under a separate
// key with a 1-hour TTL so consecutive clicks within an hour (e.g.
// the operator showing the result to a colleague) don't re-bill.

function getAdsRecommendationsAi(token, clientId, platform, filters) {
  const v = requireClientAccess_(token, clientId);
  const apiKey = props_().getProperty('ANTHROPIC_API_KEY');
  if (!apiKey) return { ok: false, reason: 'no-api-key' };

  // Pull the same ads snapshot the heuristic recs see. Reusing
  // getAdsData_ rather than rebuilding so the AI sees the EXACT same
  // numbers the operator sees in the rest of the module.
  const client = findClient_(clientId);
  if (!client) return { ok: false, reason: 'no-client' };
  const ads = getAdsData_(client, platform, filters || {});
  if (!ads || !ads.configured) {
    return { ok: false, reason: 'no-ads-data', detail: ads && ads.reason };
  }

  // Period key for the AI cache so re-clicks within an hour reuse the
  // cached output. Mirrors the ads-cache key format.
  const tz = Session.getScriptTimeZone();
  const dEnd   = filters && filters.dateEnd   ? new Date(filters.dateEnd)   : new Date();
  const dStart = filters && filters.dateStart ? new Date(filters.dateStart) : new Date(dEnd.getTime() - 29 * 86400000);
  const since = Utilities.formatDate(dStart, tz, 'yyyy-MM-dd');
  const until = Utilities.formatDate(dEnd,   tz, 'yyyy-MM-dd');
  const cache = CacheService.getScriptCache();
  const aiCk = 'ads_recs_ai_v1_' + clientId + '_' + since + '_' + until;
  const cached = cache.get(aiCk);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.ok) return Object.assign(parsed, { cached: true });
    } catch (_) { /* refetch */ }
  }

  // Build the same compact snapshot the heuristic uses so token spend
  // stays bounded. Then call Claude explicitly.
  const snapshot = {
    period:           { since: since, until: until },
    totals:           ads.totals,
    formatBreakdown:  (ads.formatBreakdown || []).slice(0, 5),
    topCampaigns:     ads.topCampaigns,
    fatigueAds:       (ads.fatigueAds || []).slice(0, 8),
    creativeLibrary:  (ads.creativeLibrary || []).slice(0, 5),
    campaignVerdicts: (ads.campaignVerdicts || []).slice(0, 8),
    budgetPacing:     ads.budgetPacing
  };
  const recs = _generateRecommendationsClaude_(snapshot);
  if (!recs || !recs.length) {
    return { ok: false, reason: 'ai-error', detail: 'Claude did not return parseable recommendations.' };
  }

  const out = { ok: true, source: 'ai', recommendations: recs, period: { since: since, until: until } };
  try { cache.put(aiCk, JSON.stringify(out), 3600); } catch (_) { /* skip on size cap */ }

  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   'ADS_AI_RECS',
    client:   clientId,
    platform: normalizePlatform_(platform),
    period:   since + '..' + until,
    details:  'recs=' + recs.length,
    status:   'OK'
  });
  return out;
}

function getListeningSentimentAi(token, clientId, platform, filters) {
  const v = requireClientAccess_(token, clientId);
  const apiKey = props_().getProperty('ANTHROPIC_API_KEY');
  if (!apiKey) return { ok: false, reason: 'no-api-key' };

  // Reuse the cached comments from the listening fetch. If they're not
  // cached we fall back to refetching them - same call path as the
  // heuristic-mode endpoint, just feeding the AI classifier instead.
  const baseRes = getListeningForClient(token, clientId, platform, filters);
  if (!baseRes || !baseRes.configured) {
    return { ok: false, reason: 'no-listening-data', detail: baseRes && baseRes.reason };
  }
  const comments = (baseRes.recentComments || []);
  if (!comments.length) {
    return { ok: false, reason: 'no-comments' };
  }

  const tz = Session.getScriptTimeZone();
  const dEnd   = filters && filters.dateEnd   ? new Date(filters.dateEnd)   : new Date();
  const dStart = filters && filters.dateStart ? new Date(filters.dateStart) : new Date(dEnd.getTime() - 29 * 86400000);
  const since = Utilities.formatDate(dStart, tz, 'yyyy-MM-dd');
  const until = Utilities.formatDate(dEnd,   tz, 'yyyy-MM-dd');
  const cache = CacheService.getScriptCache();
  const aiCk = 'listen_sent_ai_v1_' + clientId + '_' + since + '_' + until;
  const cached = cache.get(aiCk);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.ok) return Object.assign(parsed, { cached: true });
    } catch (_) { /* refetch */ }
  }

  // Send comments to Claude. _scoreSentimentClaude_ returns the same
  // comments array with sentiment + sentimentScore filled in; if it
  // fails we surface that to the UI instead of silently downgrading.
  const ai = _scoreSentimentClaude_(comments, apiKey);
  if (!ai) return { ok: false, reason: 'ai-error', detail: 'Claude sentiment call failed.' };

  // Re-aggregate totals + recent feed from the AI-labelled comments.
  const sentimentTotals = { positive: 0, neutral: 0, negative: 0 };
  ai.forEach(function (c) { sentimentTotals[c.sentiment] = (sentimentTotals[c.sentiment] || 0) + 1; });

  const out = {
    ok: true,
    source: 'ai',
    sentiment: {
      positive: sentimentTotals.positive,
      neutral:  sentimentTotals.neutral,
      negative: sentimentTotals.negative,
      source:   'ai'
    },
    recentComments: ai,
    period: { since: since, until: until }
  };
  try { cache.put(aiCk, JSON.stringify(out), 3600); } catch (_) { /* skip on size cap */ }

  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   'LISTEN_AI_SENTIMENT',
    client:   clientId,
    platform: normalizePlatform_(platform),
    period:   since + '..' + until,
    details:  'classified=' + ai.length,
    status:   'OK'
  });
  return out;
}

// ── GOALS module ─────────────────────────────────────────
// Monthly targets per client per metric. Storage: GOALS Script Property
// shaped as { "<clientId>": { "yyyy-MM": [ { id, metric, target,
// label, createdAt, createdBy } ] } }. Reading is open to anyone with
// client access; writing is root-only and gated by requireRoot_.
//
// Each metric is mapped to a source ('content' / 'ads' / 'listening')
// and a `pull` function that extracts the actual value from that
// source's existing data fetcher. So when the dashboard asks for goals
// + actuals, we call only the sources that any goal actually needs -
// no wasted RPCs.

// Metric registry. The icon names map to the frontend _icon() table.
const GOAL_METRICS = {
  reach: {
    label:  'Reach lunar',
    icon:   'eye',
    format: 'number',
    source: 'content',
    pull:   function (ctx) { return Number(ctx.contentTotals && ctx.contentTotals.reach) || 0; }
  },
  followers_delta: {
    label:  'Followers noi',
    icon:   'users',
    format: 'number',
    source: 'content',
    pull:   function (ctx) { return Number(ctx.contentTotals && ctx.contentTotals.followersDelta) || 0; }
  },
  engagement_rate: {
    label:  'Engagement rate',
    icon:   'heart',
    format: 'percent',
    source: 'content',
    pull:   function (ctx) { return Number(ctx.contentTotals && ctx.contentTotals.engagementRate) || 0; }
  },
  posts_count: {
    label:  'Postări publicate',
    icon:   'file',
    format: 'number',
    source: 'content',
    pull:   function (ctx) { return Number(ctx.contentTotals && ctx.contentTotals.postsCount) || 0; }
  },
  ads_roas: {
    label:  'ROAS Meta',
    icon:   'trending',
    format: 'multiplier',
    source: 'ads',
    pull:   function (ctx) { return Number(ctx.adsTotals && ctx.adsTotals.roas) || 0; }
  },
  ads_spend: {
    label:  'Spend Meta',
    icon:   'dollar',
    format: 'currency',
    source: 'ads',
    pull:   function (ctx) { return Number(ctx.adsTotals && ctx.adsTotals.spend) || 0; }
  },
  ads_purchases: {
    label:  'Purchases Meta',
    icon:   'cart',
    format: 'number',
    source: 'ads',
    pull:   function (ctx) { return Number(ctx.adsTotals && ctx.adsTotals.purchases) || 0; }
  },
  blended_roas: {
    label:  'Blended ROAS',
    icon:   'chart',
    format: 'multiplier',
    source: 'ads',
    pull:   function (ctx) { return Number(ctx.adsTotals && ctx.adsTotals.blendedRoas) || 0; }
  },
  comments: {
    label:  'Comentarii',
    icon:   'comment',
    format: 'number',
    source: 'listening',
    pull:   function (ctx) { return Number(ctx.listenTotals && ctx.listenTotals.totalComments) || 0; }
  },
  positive_sentiment: {
    label:  'Sentiment pozitiv',
    icon:   'smile',
    format: 'percent',
    source: 'listening',
    pull:   function (ctx) {
      const s = ctx.listenSent || {};
      const tot = (s.positive||0) + (s.neutral||0) + (s.negative||0);
      return tot > 0 ? (s.positive / tot) * 100 : 0;
    }
  }
};

function _loadGoals_() {
  const raw = props_().getProperty(PROP.goals);
  if (!raw) return {};
  try { return JSON.parse(raw) || {}; }
  catch (_) { return {}; }
}
function _saveGoalsToProperty_(goals) {
  props_().setProperty(PROP.goals, JSON.stringify(goals));
}

// Resolve the month key for the period. If the period spans multiple
// months, we use the END month - that's the one whose targets are most
// likely to be the "active" goal at the time the dashboard is open.
function _goalMonthKey_(filters, tz) {
  const dEnd = (filters && filters.dateEnd) ? new Date(filters.dateEnd) : new Date();
  return Utilities.formatDate(dEnd, tz, 'yyyy-MM');
}

// Compute pacing verdict for a (target, actual, monthKey) triple.
// daysElapsed / daysInMonth gives the linear-pace expectation; we then
// compare actual against that to assign one of five verdicts. End-of-
// month logic flips 'under' -> 'missed' and 'on/ahead' -> 'hit' when
// actual >= target.
function _goalPacing_(actual, target, monthKey, tz) {
  if (target <= 0) return { verdict: 'neutral', achievedPct: 0, expectedPct: 0, daysElapsed: 0, daysInMonth: 0, daysRemaining: 0 };
  const now      = new Date();
  const monthDate = new Date(monthKey + '-01T00:00:00');
  const monthStart = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1);
  const monthEnd   = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0);
  const daysInMonth = monthEnd.getDate();
  // Days elapsed counted from the 1st through the earlier of (today, monthEnd).
  const compareEnd = now < monthEnd ? now : monthEnd;
  const daysElapsed = Math.max(1, Math.min(daysInMonth,
    Math.round((compareEnd - monthStart) / 86400000) + 1));
  const daysRemaining = Math.max(0, daysInMonth - daysElapsed);
  const expectedPct = (daysElapsed / daysInMonth) * 100;
  const achievedPct = (actual / target) * 100;
  const paceRatio   = expectedPct > 0 ? achievedPct / expectedPct : 0;
  let verdict;
  if (achievedPct >= 100)            verdict = 'hit';
  else if (daysRemaining === 0)      verdict = 'missed';
  else if (paceRatio > 1.10)         verdict = 'ahead';
  else if (paceRatio >= 0.95)        verdict = 'on';
  else if (paceRatio >= 0.85)        verdict = 'under';
  else                               verdict = 'critical';
  return {
    verdict:       verdict,
    achievedPct:   Math.round(achievedPct * 10) / 10,
    expectedPct:   Math.round(expectedPct * 10) / 10,
    paceRatio:     Math.round(paceRatio   * 100) / 100,
    daysElapsed:   daysElapsed,
    daysInMonth:   daysInMonth,
    daysRemaining: daysRemaining
  };
}

// Build the ctx object the metric pull functions consume. Only the
// sources actually needed by at least one goal are fetched, so a month
// with only content goals doesn't hit the Marketing API or Graph API.
function _buildGoalsCtx_(client, filters, sourcesNeeded) {
  const ctx = {};
  if (sourcesNeeded.content) {
    // Reuse getDashboardData's totals row. Calls the same fetcher the
    // Content module uses; respects cache, so repeated goals views are
    // cheap.
    try {
      // We need totals only - reach, ER, posts count, followers delta.
      // Get them by running getDashboardData for the current platform.
      // Since getDashboardData needs a token (validated up the stack)
      // we call the internal getContentRows / aggregator instead.
      const plat = normalizePlatform_(client.platform || 'fb');
      const { header, rows } = getContentRows_(client.id, plat);
      const COL = buildColMap_(header);
      const dEnd   = filters && filters.dateEnd   ? atEndOfDay_(new Date(filters.dateEnd))   : null;
      const dStart = filters && filters.dateStart ? atStartOfDay_(new Date(filters.dateStart)) : null;
      const filtered = (rows || []).filter(function (r) {
        const raw = r[COL.data];
        if (!raw) return false;
        const d = (raw instanceof Date) ? raw : new Date(raw);
        if (isNaN(d.getTime())) return false;
        if (dStart && d < dStart) return false;
        if (dEnd   && d > dEnd)   return false;
        return true;
      });
      let totReach = 0, totEng = 0;
      filtered.forEach(function (r) {
        totReach += Number(r[COL.reach]) || 0;
        totEng   += (Number(r[COL.reactions])||0) + (Number(r[COL.comments])||0) + (Number(r[COL.shares])||0) + (Number(r[COL.saves])||0);
      });
      ctx.contentTotals = {
        reach:           totReach,
        engagementRate:  totReach > 0 ? (totEng / totReach) * 100 : 0,
        postsCount:      filtered.length,
        followersDelta:  0  // wired by audience module in a later iteration
      };
    } catch (e) {
      Logger.log('goals content ctx error: ' + e.message);
      ctx.contentTotals = { reach: 0, engagementRate: 0, postsCount: 0, followersDelta: 0 };
    }
  }
  if (sourcesNeeded.ads) {
    try {
      const ads = getAdsData_(client, client.platform || 'fb', filters || {});
      ctx.adsTotals = (ads && ads.configured) ? ads.totals : null;
    } catch (e) {
      Logger.log('goals ads ctx error: ' + e.message);
      ctx.adsTotals = null;
    }
  }
  if (sourcesNeeded.listening) {
    try {
      const pageId = client.pageId || client.fbPageId || client.igPageId || '';
      if (pageId) {
        // Reuse the listening pipeline - cached, so repeated views are
        // free.
        const listen = _fetchListeningForCtx_(client, filters);
        ctx.listenTotals = listen ? listen.totals    : null;
        ctx.listenSent   = listen ? listen.sentiment : null;
      }
    } catch (e) {
      Logger.log('goals listening ctx error: ' + e.message);
    }
  }
  return ctx;
}

// Internal helper to fetch listening data without going through the
// token-gated public RPC. Used by the goals ctx builder.
function _fetchListeningForCtx_(client, filters) {
  // Simplest: call getListeningForClient with a fake authenticated
  // session is not viable - so we re-implement the no-auth core inline
  // by leveraging the cached listening payload when available.
  const tz = Session.getScriptTimeZone();
  const dEnd   = filters && filters.dateEnd   ? new Date(filters.dateEnd)   : new Date();
  const dStart = filters && filters.dateStart ? new Date(filters.dateStart) : new Date(dEnd.getTime() - 29 * 86400000);
  const since = Utilities.formatDate(dStart, tz, 'yyyy-MM-dd');
  const until = Utilities.formatDate(dEnd,   tz, 'yyyy-MM-dd');
  const pageId = client.pageId || client.fbPageId || client.igPageId || '';
  if (!pageId) return null;
  const cache = CacheService.getScriptCache();
  const ck = 'listen_v5_' + client.id + '_' + since + '_' + until + '_' + pageId;
  const cached = cache.get(ck);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (!parsed.__neg) return parsed;
    } catch (_) { /* fall through */ }
  }
  // No cached row - return null. We don't pay the cost of a fresh
  // Graph API call from the Goals tab; the Content tab fills the
  // cache once opened.
  return null;
}

// Public: list goals for a client + selected period with computed
// actuals + pacing.
function getGoalsForClient(token, clientId, filters) {
  const v = requireClientAccess_(token, clientId);
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);

  const tz = Session.getScriptTimeZone();
  const monthKey = _goalMonthKey_(filters || {}, tz);
  const all = _loadGoals_();
  const goals = (all && all[clientId] && all[clientId][monthKey]) || [];

  // Decide which data sources to actually fetch (only the ones at
  // least one goal needs).
  const sourcesNeeded = { content: false, ads: false, listening: false };
  goals.forEach(function (g) {
    const m = GOAL_METRICS[g.metric];
    if (m) sourcesNeeded[m.source] = true;
  });
  const ctx = _buildGoalsCtx_(client, filters || {}, sourcesNeeded);

  // Hydrate each goal with actual + pacing.
  const enriched = goals.map(function (g) {
    const m = GOAL_METRICS[g.metric];
    if (!m) return Object.assign({}, g, { error: 'unknown-metric' });
    const actual = m.pull(ctx);
    const pacing = _goalPacing_(actual, Number(g.target) || 0, monthKey, tz);
    return Object.assign({}, g, {
      label:  g.label || m.label,
      icon:   m.icon,
      format: m.format,
      source: m.source,
      actual: actual,
      pacing: pacing
    });
  });

  // Roll-up: how many hit / on-pace / under / critical / missed.
  const summary = { hit: 0, ahead: 0, on: 0, under: 0, critical: 0, missed: 0, neutral: 0 };
  enriched.forEach(function (g) {
    const v = g.pacing && g.pacing.verdict || 'neutral';
    summary[v] = (summary[v] || 0) + 1;
  });

  return {
    configured:    true,
    canEdit:       v.role === 'root',
    month:         monthKey,
    goals:         enriched,
    summary:       summary,
    metricsCatalog: Object.keys(GOAL_METRICS).map(function (k) {
      return { key: k, label: GOAL_METRICS[k].label, icon: GOAL_METRICS[k].icon, format: GOAL_METRICS[k].format };
    })
  };
}

// Write: create / update a goal. Root-only. Generates an id on create,
// reuses it on update so the frontend's delete buttons still work.
function saveGoalForClient(token, clientId, month, metric, target, label) {
  const v = requireClientAccess_(token, clientId);
  if (v.role !== 'root') throw new Error('Doar root poate edita goals.');
  if (!GOAL_METRICS[metric]) throw new Error('Metric necunoscut: ' + metric);
  if (!/^\d{4}-\d{2}$/.test(String(month))) throw new Error('Format luna invalid (yyyy-MM): ' + month);
  const num = Number(target);
  if (!isFinite(num) || num <= 0) throw new Error('Target invalid: ' + target);

  const all = _loadGoals_();
  if (!all[clientId]) all[clientId] = {};
  if (!all[clientId][month]) all[clientId][month] = [];
  const list = all[clientId][month];
  // If a goal for this metric already exists in this month, update it
  // in place (one goal per metric per month - simpler UX, no duplicates).
  const existing = list.find(function (g) { return g.metric === metric; });
  if (existing) {
    existing.target    = num;
    existing.label     = label || GOAL_METRICS[metric].label;
    existing.updatedAt = new Date().toISOString();
    existing.updatedBy = v.username;
  } else {
    list.push({
      id:        Utilities.getUuid(),
      metric:    metric,
      target:    num,
      label:     label || GOAL_METRICS[metric].label,
      createdAt: new Date().toISOString(),
      createdBy: v.username
    });
  }
  _saveGoalsToProperty_(all);

  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   'GOALS_WRITE',
    client:   clientId,
    tabs:     metric,
    period:   month,
    details:  'target=' + num,
    status:   'OK'
  });
  return { ok: true };
}

// Delete a goal by id. Root-only.
function deleteGoalForClient(token, clientId, month, goalId) {
  const v = requireClientAccess_(token, clientId);
  if (v.role !== 'root') throw new Error('Doar root poate șterge goals.');
  const all = _loadGoals_();
  if (!all[clientId] || !all[clientId][month]) return { ok: true };
  const before = all[clientId][month].length;
  all[clientId][month] = all[clientId][month].filter(function (g) { return g.id !== goalId; });
  _saveGoalsToProperty_(all);

  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   'GOALS_DELETE',
    client:   clientId,
    period:   month,
    details:  'before=' + before + ' after=' + all[clientId][month].length,
    status:   'OK'
  });
  return { ok: true };
}

// Opt-in AI: gap-closing strategy for the current goals state. Reuses
// the same Claude pattern as the Ads recs - returns null on failure so
// the UI shows a clean error toast.
function getGoalsAiStrategy(token, clientId, filters) {
  const v = requireClientAccess_(token, clientId);
  const apiKey = props_().getProperty('ANTHROPIC_API_KEY');
  if (!apiKey) return { ok: false, reason: 'no-api-key' };

  const state = getGoalsForClient(token, clientId, filters);
  if (!state.goals || !state.goals.length) {
    return { ok: false, reason: 'no-goals' };
  }

  const tz = Session.getScriptTimeZone();
  const cache = CacheService.getScriptCache();
  const aiCk = 'goals_ai_v1_' + clientId + '_' + state.month;
  const cached = cache.get(aiCk);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.ok) return Object.assign(parsed, { cached: true });
    } catch (_) { /* refetch */ }
  }

  const snapshot = {
    month:    state.month,
    summary:  state.summary,
    goals:    state.goals.map(function (g) {
      return {
        metric:      g.metric,
        label:       g.label,
        target:      g.target,
        actual:      g.actual,
        achievedPct: g.pacing && g.pacing.achievedPct,
        expectedPct: g.pacing && g.pacing.expectedPct,
        verdict:     g.pacing && g.pacing.verdict,
        daysRemaining: g.pacing && g.pacing.daysRemaining
      };
    })
  };

  try {
    const sys = 'You are a senior social-media strategist analyzing a client monthly goals snapshot. ' +
                'For EACH goal that is under, critical, or missed, produce a concrete recovery play with: ' +
                '{"metric":<metric-key>,"priority":"high"|"med"|"low","headline":"<short RO title>","action":"<2-4 sentence RO action plan>","leverage":"<the single biggest lever to pull>"}. ' +
                'For goals on/ahead/hit, produce instead: ' +
                '{"metric":<metric-key>,"priority":"low","headline":"<RO win note>","action":"<one-sentence RO reinforcement>","leverage":"<keep doing>"}. ' +
                'Output strictly a JSON array. Reference the numbers from the snapshot. No prose outside the JSON.';
    const payload = {
      model:      'claude-opus-4-7',
      max_tokens: 2000,
      system:     sys,
      messages:   [{ role: 'user', content: 'Snapshot:\n' + JSON.stringify(snapshot, null, 2) }]
    };
    const resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) {
      Logger.log('Goals AI HTTP ' + resp.getResponseCode() + ': ' + resp.getContentText().substring(0, 400));
      return { ok: false, reason: 'ai-error', detail: 'HTTP ' + resp.getResponseCode() };
    }
    const parsed = JSON.parse(resp.getContentText());
    const text   = (parsed.content || []).map(function (c) { return c.text || ''; }).join('');
    const match  = text.match(/\[[\s\S]*\]/);
    if (!match) return { ok: false, reason: 'ai-error', detail: 'no JSON array in response' };
    const plays = JSON.parse(match[0]);
    if (!Array.isArray(plays)) return { ok: false, reason: 'ai-error', detail: 'non-array response' };

    const out = { ok: true, source: 'ai', month: state.month, plays: plays };
    try { cache.put(aiCk, JSON.stringify(out), 3600); } catch (_) { /* skip on size cap */ }

    writeAuditLog({
      session:  sessionFingerprint_(token),
      username: v.username,
      role:     v.role,
      action:   'GOALS_AI_STRATEGY',
      client:   clientId,
      period:   state.month,
      details:  'plays=' + plays.length,
      status:   'OK'
    });
    return out;
  } catch (e) {
    Logger.log('Goals AI exception: ' + e.message);
    return { ok: false, reason: 'ai-error', detail: e.message };
  }
}

// ── Ad search across the client's ad accounts ────────────
// Searches name + status across every ad account the client owns, via
// Meta's filtering=[{field:'name',operator:'CONTAIN',value:q}] on the
// /{act_id}/ads endpoint. Supports an `status` filter:
//   active           - effective_status ACTIVE only
//   active_paused    - ACTIVE + PAUSED (default - currently-live work)
//   paused           - PAUSED only
//   archived         - ARCHIVED + DELETED (past ads)
//   all              - no filter (everything Meta will return)
//
// Returns matched ads with 30-day insights (spend / CTR / etc.) so the
// frontend can rank by recency or performance without a second round-trip.
// Cached 15 min per (client × query × status) - long enough to support
// rapid typing-with-debounce, short enough that a newly-launched ad
// shows up on the next reload.
function searchAdsForClient(token, clientId, query, opts) {
  const v = requireClientAccess_(token, clientId);
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);

  let ids = (client.adAccountIds || []).slice();
  if (!ids.length && client.adAccountId) ids = [client.adAccountId];
  ids = ids.map(_normalizeAdAccountId_).filter(Boolean);
  if (!ids.length) return { ok: false, reason: 'no-ad-account' };

  const metaToken = props_().getProperty(PROP.metaSystemToken);
  if (!metaToken) return { ok: false, reason: 'no-token' };

  const q      = String((query || '')).trim();
  const status = String((opts && opts.status) || 'active_paused').toLowerCase();
  const limit  = Math.min(Math.max(Number(opts && opts.limit) || 30, 5), 100);

  const cache = CacheService.getScriptCache();
  const ck = 'ads_search_v1_' + clientId + '_' + status + '_' + q.toLowerCase() + '_' + ids.join(',');
  const cached = cache.get(ck);
  if (cached) {
    try { return JSON.parse(cached); } catch (_) { /* refetch */ }
  }

  // effective_status filter
  let statusFilter = null;
  switch (status) {
    case 'active':        statusFilter = ['ACTIVE']; break;
    case 'paused':        statusFilter = ['PAUSED']; break;
    case 'archived':      statusFilter = ['ARCHIVED', 'DELETED']; break;
    case 'all':           statusFilter = null; break;
    case 'active_paused':
    default:              statusFilter = ['ACTIVE', 'PAUSED']; break;
  }

  const apiV = metaApiVersion_();
  const auth = '&access_token=' + encodeURIComponent(metaToken);
  const results = [];
  const errors  = [];

  ids.forEach(function (actId) {
    let url = 'https://graph.facebook.com/' + apiV + '/' + actId + '/ads' +
              '?fields=' + encodeURIComponent('id,name,status,effective_status,created_time,updated_time,campaign{id,name},creative{thumbnail_url,image_url,video_id,object_story_spec}') +
              '&limit=' + limit + auth;
    if (statusFilter) {
      url += '&effective_status=' + encodeURIComponent(JSON.stringify(statusFilter));
    }
    if (q) {
      const filtering = [{ field: 'name', operator: 'CONTAIN', value: q }];
      url += '&filtering=' + encodeURIComponent(JSON.stringify(filtering));
    }
    try {
      const resp = fetchWithRetry_(url, { muteHttpExceptions: true });
      if (resp && resp.getResponseCode() === 200) {
        const list = JSON.parse(resp.getContentText()).data || [];
        list.forEach(function (ad) {
          results.push({
            id:               String(ad.id || ''),
            accountId:        actId,
            name:             String(ad.name || '(unnamed)'),
            status:           String(ad.status || ''),
            effectiveStatus:  String(ad.effective_status || ''),
            createdTime:      String(ad.created_time || ''),
            updatedTime:      String(ad.updated_time || ''),
            campaignName:     (ad.campaign && ad.campaign.name) ? String(ad.campaign.name) : '',
            campaignId:       (ad.campaign && ad.campaign.id)   ? String(ad.campaign.id)   : '',
            thumbnail:        _extractCreativeThumb_(ad.creative),
            videoId:          (ad.creative && ad.creative.video_id) || '',
            // Deep-link straight to this ad in Meta Ads Manager.
            managerUrl:       'https://www.facebook.com/ads/manager/manage/ads?act=' +
                              actId.replace(/^act_/i, '') + '&selected_ad_ids=' + ad.id,
            // Filled below by the insights pass.
            spend30d: 0, impressions30d: 0, ctr30d: 0, cpm30d: 0, clicks30d: 0, frequency30d: 0
          });
        });
      } else if (resp) {
        const body = resp.getContentText() || '';
        Logger.log('searchAds ' + actId + ' HTTP ' + resp.getResponseCode() + ': ' + body.substring(0, 300));
        errors.push({ accountId: actId, code: resp.getResponseCode(), body: body.substring(0, 200) });
      }
    } catch (e) {
      Logger.log('searchAds ' + actId + ' threw: ' + e.message);
      errors.push({ accountId: actId, code: 0, body: e.message });
    }
  });

  // Sort by created_time DESC so newest matches surface first.
  results.sort(function (a, b) { return new Date(b.createdTime) - new Date(a.createdTime); });

  // Enrich top 30 matches with last-30-days insights (single batch call
  // per chunk of 25 ids to respect Apps Script's URL length cap).
  if (results.length) {
    const tz = Session.getScriptTimeZone();
    const now = new Date();
    const since = Utilities.formatDate(new Date(now.getTime() - 29 * 86400000), tz, 'yyyy-MM-dd');
    const until = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
    const tr    = JSON.stringify({ since: since, until: until });
    const topIds = results.slice(0, 30).map(function (r) { return r.id; });
    const CHUNK = 25;
    for (let i = 0; i < topIds.length; i += CHUNK) {
      const chunk = topIds.slice(i, i + CHUNK);
      const urlIns = 'https://graph.facebook.com/' + apiV + '/?ids=' + encodeURIComponent(chunk.join(',')) +
                     '&fields=' + encodeURIComponent('insights.time_range(' + tr + '){spend,impressions,ctr,cpm,clicks,frequency}') + auth;
      try {
        const ir = fetchWithRetry_(urlIns, { muteHttpExceptions: true });
        if (ir && ir.getResponseCode() === 200) {
          const byId = JSON.parse(ir.getContentText()) || {};
          results.forEach(function (r) {
            const entry = byId[r.id];
            if (entry && entry.insights && entry.insights.data && entry.insights.data.length) {
              const ins = entry.insights.data[0];
              r.spend30d        = Number(ins.spend)       || 0;
              r.impressions30d  = Number(ins.impressions) || 0;
              r.ctr30d          = Number(ins.ctr)         || 0;
              r.cpm30d          = Number(ins.cpm)         || 0;
              r.clicks30d       = Number(ins.clicks)      || 0;
              r.frequency30d    = Number(ins.frequency)   || 0;
            }
          });
        }
      } catch (e) {
        Logger.log('searchAds insights chunk threw: ' + e.message);
      }
    }
  }

  const out = {
    ok:              true,
    query:           q,
    status:          status,
    accountsSearched: ids.length,
    results:         results,
    errors:          errors,
    totalFound:      results.length,
    period:          { since: 'last 30 days' }
  };
  try { cache.put(ck, JSON.stringify(out), 900); } catch (_) { /* skip on size cap */ }

  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   'ADS_SEARCH',
    client:   clientId,
    details:  'q="' + q + '" status=' + status + ' found=' + results.length,
    status:   'OK'
  });
  return out;
}

// ── REPORTS module ───────────────────────────────────────
// Professional per-module CSV exports scoped to the active client +
// selected period. Each exporter reuses the same data fetchers the
// dashboard already uses (zero duplication, identical numbers).
//
// Output CSV shape:
//   # Tiny Dashboard Report
//   # Client: <name>  Module: <module>
//   # Period: <since> to <until>   Generated: <iso-ts> by <user>
//   #
//   # ── SECTION NAME ──
//   header1,header2,header3
//   row,row,row
//   ...
//   # ── NEXT SECTION ──
//   ...
//
// Each public endpoint returns { ok, filename, csv } so the frontend
// can wrap in a Blob and trigger a download.

function _csvEsc_(v) {
  if (v == null) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function _csvRow_(arr) { return arr.map(_csvEsc_).join(','); }
function _csvSection_(title, headers, rows) {
  const out = [];
  out.push('');
  out.push('# ── ' + title.toUpperCase() + ' ──');
  if (headers && headers.length) out.push(_csvRow_(headers));
  (rows || []).forEach(function (r) { out.push(_csvRow_(r)); });
  return out.join('\r\n');
}
function _reportHeader_(client, moduleName, period, username) {
  const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
  const lines = [
    '# Tiny Dashboard Report',
    '# Client: ' + (client && client.name ? client.name : (client && client.id) || '?'),
    '# Module: ' + moduleName,
    '# Period: ' + (period && period.since ? period.since : '?') + ' to ' + (period && period.until ? period.until : '?'),
    '# Generated: ' + now + ' by ' + (username || '?')
  ];
  return lines.join('\r\n');
}
function _slug_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'report';
}
function _reportFilename_(client, module, period) {
  const slug = _slug_((client && client.id) || 'client');
  const mod  = _slug_(module);
  const dates = (period && period.since && period.until) ? '_' + period.since + '_' + period.until : '';
  return slug + '_' + mod + dates + '.csv';
}
function _resolvePeriod_(filters) {
  const tz = Session.getScriptTimeZone();
  const dEnd   = filters && filters.dateEnd   ? new Date(filters.dateEnd)   : new Date();
  const dStart = filters && filters.dateStart ? new Date(filters.dateStart) : new Date(dEnd.getTime() - 29 * 86400000);
  return {
    since: Utilities.formatDate(dStart, tz, 'yyyy-MM-dd'),
    until: Utilities.formatDate(dEnd,   tz, 'yyyy-MM-dd')
  };
}
function _bomCsv_(parts) {
  // BOM so Excel opens with UTF-8 correctly.
  return '﻿' + parts.filter(function (p) { return p; }).join('\r\n');
}
function _logReport_(token, v, clientId, action, period, rowCount, ok) {
  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   action,
    client:   clientId,
    period:   (period && period.since) ? (period.since + '..' + period.until) : '',
    details:  'rows=' + (rowCount || 0),
    status:   ok ? 'OK' : 'EMPTY'
  });
}

// ── Content report ───────────────────────────────────────
function getContentReportCsv(token, clientId, platform, filters) {
  const v = requireClientAccess_(token, clientId);
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);

  const data = getDashboardData(filters, token, clientId, platform);
  const period = _resolvePeriod_(filters);

  const sections = [];
  sections.push(_reportHeader_(client, 'Content Performance', period, v.username));

  // KPI summary
  if (data && data.summary) {
    const s = data.summary;
    sections.push(_csvSection_('Summary KPIs', ['Metric', 'Value', 'Prev. period', 'Change %'], [
      ['Reach',        s.reach || 0,       s.reachPrev || 0,       s.reachPctChange || 0],
      ['Views',        s.views || 0,       s.viewsPrev || 0,       s.viewsPctChange || 0],
      ['Reactions',    s.reactions || 0,   s.reactionsPrev || 0,   s.reactionsPctChange || 0],
      ['Comments',     s.comments || 0,    s.commentsPrev || 0,    s.commentsPctChange || 0],
      ['Shares',       s.shares || 0,      s.sharesPrev || 0,      s.sharesPctChange || 0],
      ['Link Clicks',  s.linkClicks || 0,  s.linkClicksPrev || 0,  s.linkClicksPctChange || 0],
      ['Saves',        s.saves || 0,       s.savesPrev || 0,       s.savesPctChange || 0],
      ['Posts count',  s.postsCount || 0,  s.postsCountPrev || 0,  s.postsCountPctChange || 0],
      ['Engagement Rate %', (s.engagementRate || 0).toFixed(2), (s.engagementRatePrev || 0).toFixed(2), s.engagementRatePctChange || 0]
    ]));
  }

  // Top 10 posts
  if (data && data.top10 && data.top10.length) {
    const top = data.top10.map(function (p, i) {
      return [i + 1, p.pagina || '', (p.descriere || '').substring(0, 280), p.data || '', p.reach || 0, p.views || 0,
              p.linkClicks || 0, p.saves || 0, (Number(p.engagementRate) || 0).toFixed(2), p.link || ''];
    });
    sections.push(_csvSection_('Top 10 Posts by Reach',
      ['Rank', 'Page', 'Description', 'Date', 'Reach', 'Views', 'Link Clicks', 'Saves', 'ER %', 'Link'], top));
  }

  // Post type performance
  if (data && data.byType && data.byType.length) {
    sections.push(_csvSection_('Performance by Post Type',
      ['Type', 'Count', 'Avg Reach', 'Avg ER %'],
      data.byType.map(function (t) {
        return [t.type, t.count || 0, t.avgReach || 0, (Number(t.avgEr) || 0).toFixed(2)];
      })));
  }

  // Day of week
  if (data && data.byDayOfWeek && data.byDayOfWeek.length) {
    sections.push(_csvSection_('Performance by Day of Week',
      ['Day', 'Posts', 'Avg Reach', 'Avg ER %'],
      data.byDayOfWeek.map(function (d) {
        return [d.day || d.name || '?', d.count || 0, d.avgReach || 0, (Number(d.avgEr) || 0).toFixed(2)];
      })));
  }

  // Top hashtags
  if (data && data.topHashtags && data.topHashtags.length) {
    sections.push(_csvSection_('Top Hashtags',
      ['Hashtag', 'Count', 'Avg Reach', 'Avg ER %'],
      data.topHashtags.map(function (h) {
        return [h.tag, h.count || 0, h.avgReach || 0, (Number(h.avgEr) || 0).toFixed(2)];
      })));
  }

  const csv = _bomCsv_(sections);
  const rowCount = (data && data.top10 || []).length + (data && data.byType || []).length;
  _logReport_(token, v, clientId, 'REPORT_CONTENT_CSV', period, rowCount, true);
  return { ok: true, filename: _reportFilename_(client, 'content', period), csv: csv };
}

// ── Audience report ──────────────────────────────────────
function getAudienceReportCsv(token, clientId, platform, filters) {
  const v = requireClientAccess_(token, clientId);
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);

  const data = getDashboardData(filters, token, clientId, platform);
  const period = _resolvePeriod_(filters);
  const sections = [_reportHeader_(client, 'Audience', period, v.username)];

  if (data && data.followersData && data.followersData.all) {
    const a = data.followersData.all;
    sections.push(_csvSection_('Follower Growth Summary', ['Metric', 'Value'], [
      ['Total followers (period)', a.total || 0],
      ['Avg per day',              a.avgPerDay || 0],
      ['vs previous period',       (a.prevPct != null ? (a.prevPct + '%') : '-')]
    ]));
    if (Array.isArray(a.daily) && a.daily.length) {
      sections.push(_csvSection_('Daily Follower Growth',
        ['Date', 'New followers'],
        a.daily.map(function (d) { return [d.date, d.value || 0]; })));
    }
  }

  if (data && data.audienceData) {
    const ad = data.audienceData;
    if (ad.ageGender && ad.ageGender.length) {
      sections.push(_csvSection_('Demographics: Age x Gender',
        ['Age band', 'Female', 'Male', 'Unknown'],
        ad.ageGender.map(function (r) { return [r.age, r.f || 0, r.m || 0, r.u || 0]; })));
    }
    if (ad.countries && ad.countries.length) {
      sections.push(_csvSection_('Top Countries',
        ['Country', 'Followers', '%'],
        ad.countries.map(function (c) { return [c.country || c.name, c.value || c.count || 0, (c.pct || 0).toFixed(2)]; })));
    }
    if (ad.cities && ad.cities.length) {
      sections.push(_csvSection_('Top Cities',
        ['City', 'Followers', '%'],
        ad.cities.map(function (c) { return [c.city || c.name, c.value || c.count || 0, (c.pct || 0).toFixed(2)]; })));
    }
  }

  const csv = _bomCsv_(sections);
  _logReport_(token, v, clientId, 'REPORT_AUDIENCE_CSV', period,
    (data && data.followersData && data.followersData.all && data.followersData.all.daily || []).length, true);
  return { ok: true, filename: _reportFilename_(client, 'audience', period), csv: csv };
}

// ── Competitors report ───────────────────────────────────
function getCompetitorsReportCsv(token, clientId, platform, filters) {
  const v = requireClientAccess_(token, clientId);
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);

  const data = getDashboardData(filters, token, clientId, platform);
  const period = _resolvePeriod_(filters);
  const sections = [_reportHeader_(client, 'Competitors', period, v.username)];

  if (data && data.competitorsData) {
    const c = data.competitorsData;
    if (c.snapshots && c.snapshots.length) {
      sections.push(_csvSection_('Snapshots',
        ['Date', 'Brand', 'Followers', 'New Follows', 'Posts/week', 'Notes'],
        c.snapshots.map(function (s) {
          return [s.date, s.brand || s.name, s.followers || 0, s.newFollows || 0, s.postsPerWeek || 0, s.notes || ''];
        })));
    }
    if (c.rankings) {
      ['audience', 'cadence', 'growth'].forEach(function (key) {
        const list = c.rankings[key];
        if (!list || !list.length) return;
        sections.push(_csvSection_('Ranking: ' + key,
          ['Rank', 'Brand', 'Value'],
          list.map(function (r, i) { return [i + 1, r.brand || r.name, r.value || 0]; })));
      });
    }
  }

  const csv = _bomCsv_(sections);
  _logReport_(token, v, clientId, 'REPORT_COMPETITORS_CSV', period,
    (data && data.competitorsData && data.competitorsData.snapshots || []).length, true);
  return { ok: true, filename: _reportFilename_(client, 'competitors', period), csv: csv };
}

// ── Meta Ads report ──────────────────────────────────────
function getAdsReportCsv(token, clientId, platform, filters) {
  const v = requireClientAccess_(token, clientId);
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);

  const ads = getAdsData_(client, platform, filters || {});
  const period = _resolvePeriod_(filters);
  const sections = [_reportHeader_(client, 'Meta Ads', period, v.username)];

  if (!ads || !ads.configured) {
    sections.push(_csvSection_('Status', ['Field', 'Value'], [
      ['Module status', 'not-configured'],
      ['Reason',        (ads && ads.reason) || 'unknown']
    ]));
    const csv = _bomCsv_(sections);
    _logReport_(token, v, clientId, 'REPORT_ADS_CSV', period, 0, false);
    return { ok: true, filename: _reportFilename_(client, 'ads', period), csv: csv };
  }

  const t = ads.totals || {};
  sections.push(_csvSection_('Summary KPIs', ['Metric', 'Value'], [
    ['Spend',            t.spend || 0],
    ['Impressions',      t.impressions || 0],
    ['Reach',            t.reach || 0],
    ['Clicks',           t.clicks || 0],
    ['CPM',              (t.cpm || 0).toFixed(2)],
    ['CPC',              (t.cpc || 0).toFixed(2)],
    ['CTR %',            (t.ctr || 0).toFixed(2)],
    ['Frequency',        (t.frequency || 0).toFixed(2)],
    ['Currency',         t.currency || ''],
    ['Purchases',        t.purchases || 0],
    ['Purchase value',   t.purchaseValue || 0],
    ['Meta ROAS',        (t.roas || 0).toFixed(2)],
    ['Blended ROAS',     t.blendedRoas != null ? t.blendedRoas.toFixed(2) : ''],
    ['Hook rate %',      (t.hookRate || 0).toFixed(2)],
    ['Hold rate %',      (t.holdRate || 0).toFixed(2)],
    ['Funnel leak %',    (t.funnelLeakPct || 0).toFixed(2)],
    ['Link clicks',      t.linkClicks || 0],
    ['Landing page views', t.landingPageViews || 0]
  ]));

  if (ads.perAccount && ads.perAccount.length) {
    sections.push(_csvSection_('Per Ad Account',
      ['Account ID', 'Currency', 'Mode', 'Spend', 'Impressions', 'Clicks', 'CTR %', 'Purchases', 'ROAS'],
      ads.perAccount.map(function (a) {
        const at = a.totals || {};
        return [a.accountId, at.currency || '', at.enrichmentMode || (at.enrichmentFallback ? 'baseline' : 'full'),
                at.spend || 0, at.impressions || 0, at.clicks || 0, (at.ctr || 0).toFixed(2),
                at.purchases || 0, (at.roas || 0).toFixed(2)];
      })));
  }

  if (ads.topCampaigns && ads.topCampaigns.length) {
    sections.push(_csvSection_('Top Campaigns by Spend',
      ['Campaign', 'Account', 'Spend', 'Impressions', 'Reach', 'Clicks', 'CTR %', 'CPM', 'Currency'],
      ads.topCampaigns.map(function (c) {
        return [c.name, c.accountId, c.spend || 0, c.impressions || 0, c.reach || 0,
                c.clicks || 0, (c.ctr || 0).toFixed(2), (c.cpm || 0).toFixed(2), c.accountCurrency || ''];
      })));
  }

  if (ads.campaignVerdicts && ads.campaignVerdicts.length) {
    sections.push(_csvSection_('Campaign Analysis (verdicts)',
      ['Campaign', 'Verdict', 'Spend', 'CTR %', 'CPM', 'Freq', 'Purchases', 'ROAS', 'Recommendation #1'],
      ads.campaignVerdicts.map(function (c) {
        const r0 = (c.recommendations && c.recommendations[0]) || {};
        return [c.name, c.verdict, c.spend || 0, (c.ctr || 0).toFixed(2), (c.cpm || 0).toFixed(2),
                (c.frequency || 0).toFixed(2), c.purchases || 0, (c.roas || 0).toFixed(2),
                (r0.text || '').replace(/<[^>]+>/g, '')];
      })));
  }

  if (ads.formatBreakdown && ads.formatBreakdown.length) {
    sections.push(_csvSection_('Format Breakdown',
      ['Format', 'Publisher', 'Position', 'Spend', 'Impressions', 'Clicks', 'CTR %', 'CPM', 'Purchases', 'CPA'],
      ads.formatBreakdown.map(function (r) {
        return [r.format, r.publisher, r.position, r.spend || 0, r.impressions || 0, r.clicks || 0,
                (r.ctr || 0).toFixed(2), (r.cpm || 0).toFixed(2), r.purchases || 0, (r.cpa || 0).toFixed(2)];
      })));
  }

  if (ads.fatigueAds && ads.fatigueAds.length) {
    sections.push(_csvSection_('Ad Fatigue (flagged ads)',
      ['Ad', 'Campaign', 'Account', 'Frequency', 'CTR %', 'Impressions', 'Spend', 'Wasted spend (est.)'],
      ads.fatigueAds.map(function (a) {
        return [a.adName || a.name, a.campaignName, a.accountId, (a.frequency || 0).toFixed(2),
                (a.ctr || 0).toFixed(2), a.impressions || 0, (a.spend || 0).toFixed(2),
                (a.wastedSpend || 0).toFixed(2)];
      })));
  }

  if (ads.creativeLibrary && ads.creativeLibrary.length) {
    sections.push(_csvSection_('Top Creatives (cross-campaign)',
      ['Name', 'Type', 'Verdict', 'Spend', 'Impressions', 'CTR %', 'CPM', 'Reused (×)', 'Top campaign'],
      ads.creativeLibrary.map(function (g) {
        return [g.name, g.typeLabel || g.type, g.verdictLabel || g.verdict, g.spend || 0, g.impressions || 0,
                (g.ctr || 0).toFixed(2), (g.cpm || 0).toFixed(2), g.adCount || 0,
                (g.campaignList && g.campaignList[0]) || ''];
      })));
  }

  if (ads.budgetPacing && ads.budgetPacing.length) {
    sections.push(_csvSection_('Budget Pacing',
      ['Campaign', 'Verdict', 'Daily Budget', 'Days in period', 'Target Spend', 'Actual Spend', 'Ratio %'],
      ads.budgetPacing.map(function (p) {
        return [p.name, p.verdict, (p.dailyBudget || 0).toFixed(2), p.daysInPeriod || 0,
                (p.targetSpend || 0).toFixed(2), (p.actualSpend || 0).toFixed(2),
                ((p.ratio || 0) * 100).toFixed(1)];
      })));
  }

  if (ads.recommendations && ads.recommendations.length) {
    sections.push(_csvSection_('Heuristic Recommendations',
      ['Priority', 'Title', 'Body', 'Evidence'],
      ads.recommendations.map(function (r) {
        return [r.priority || '', r.title || '', (r.body || '').replace(/\s+/g, ' '), r.evidence || ''];
      })));
  }

  const csv = _bomCsv_(sections);
  _logReport_(token, v, clientId, 'REPORT_ADS_CSV', period,
    (ads.topCampaigns || []).length + (ads.fatigueAds || []).length, true);
  return { ok: true, filename: _reportFilename_(client, 'meta-ads', period), csv: csv };
}

// ── Listening report ─────────────────────────────────────
function getListeningReportCsv(token, clientId, platform, filters) {
  const v = requireClientAccess_(token, clientId);
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);

  const res = getListeningForClient(token, clientId, platform, filters);
  const period = _resolvePeriod_(filters);
  const sections = [_reportHeader_(client, 'Listening (Comments)', period, v.username)];

  if (!res || !res.configured) {
    sections.push(_csvSection_('Status', ['Field', 'Value'], [
      ['Module status', 'not-configured'],
      ['Reason',        (res && res.reason) || 'unknown'],
      ['Error',         (res && res.error)  || '']
    ]));
    const csv = _bomCsv_(sections);
    _logReport_(token, v, clientId, 'REPORT_LISTENING_CSV', period, 0, false);
    return { ok: true, filename: _reportFilename_(client, 'listening', period), csv: csv };
  }

  const t = res.totals || {};
  sections.push(_csvSection_('Summary', ['Metric', 'Value'], [
    ['Total comments',    t.totalComments || 0],
    ['Posts scanned',     t.postsScanned || 0],
    ['Posts w/ comments', t.postsWithComments || 0],
    ['Avg / post',        (t.avgCommentsPerPost || 0).toFixed(2)],
    ['Unique commenters', t.uniqueCommenters || 0]
  ]));

  const s = res.sentiment || {};
  sections.push(_csvSection_('Sentiment Distribution',
    ['Label', 'Count', 'Source'],
    [['positive', s.positive || 0, s.source || ''],
     ['neutral',  s.neutral  || 0, s.source || ''],
     ['negative', s.negative || 0, s.source || '']]));

  if (res.topCommenters && res.topCommenters.length) {
    sections.push(_csvSection_('Top Commenters',
      ['Name', 'Comments', 'Total Likes'],
      res.topCommenters.map(function (p) { return [p.name, p.count || 0, p.totalLikes || 0]; })));
  }

  if (res.recentComments && res.recentComments.length) {
    sections.push(_csvSection_('Recent Comments',
      ['Date', 'Author', 'Sentiment', 'Likes', 'Message', 'Post permalink'],
      res.recentComments.map(function (c) {
        return [c.createdTime, c.fromName, c.sentiment || '', c.likeCount || 0,
                (c.message || '').replace(/\s+/g, ' '), c.postPermalink || ''];
      })));
  }

  const csv = _bomCsv_(sections);
  _logReport_(token, v, clientId, 'REPORT_LISTENING_CSV', period,
    (res.recentComments || []).length, true);
  return { ok: true, filename: _reportFilename_(client, 'listening', period), csv: csv };
}

// ── Goals report ─────────────────────────────────────────
function getGoalsReportCsv(token, clientId, filters) {
  const v = requireClientAccess_(token, clientId);
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);

  const res = getGoalsForClient(token, clientId, filters || {});
  const period = { since: res.month + '-01', until: res.month + '-31' };
  const sections = [_reportHeader_(client, 'Goals & Pacing', period, v.username)];

  if (!res.goals || !res.goals.length) {
    sections.push(_csvSection_('Status', ['Field', 'Value'], [
      ['Month',  res.month || ''],
      ['Goals',  '0'],
      ['Note',   'No goals configured for this month.']
    ]));
  } else {
    const sum = res.summary || {};
    sections.push(_csvSection_('Summary', ['Verdict', 'Count'], [
      ['Hit',       sum.hit       || 0],
      ['Ahead',     sum.ahead     || 0],
      ['On pace',   sum.on        || 0],
      ['Under',     sum.under     || 0],
      ['Critical',  sum.critical  || 0],
      ['Missed',    sum.missed    || 0]
    ]));
    sections.push(_csvSection_('Goals',
      ['Metric', 'Label', 'Target', 'Actual', 'Achieved %', 'Expected %', 'Verdict', 'Days remaining', 'Created by'],
      res.goals.map(function (g) {
        const p = g.pacing || {};
        return [g.metric, g.label, g.target, g.actual, (p.achievedPct || 0), (p.expectedPct || 0),
                p.verdict || '', p.daysRemaining || 0, g.createdBy || ''];
      })));
  }

  const csv = _bomCsv_(sections);
  _logReport_(token, v, clientId, 'REPORT_GOALS_CSV', period, (res.goals || []).length, true);
  return { ok: true, filename: _reportFilename_(client, 'goals-' + res.month, null), csv: csv };
}

// ── Full snapshot (everything in one CSV) ────────────────
function getFullReportCsv(token, clientId, platform, filters) {
  const v = requireClientAccess_(token, clientId);
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);
  const period = _resolvePeriod_(filters);

  // Run each module's report and stitch the CSVs together (minus their
  // individual file headers - we keep one shared header at the top).
  const parts = [_reportHeader_(client, 'Full Snapshot', period, v.username)];
  const submodules = [
    { fn: getContentReportCsv,     label: 'content' },
    { fn: getAudienceReportCsv,    label: 'audience' },
    { fn: getCompetitorsReportCsv, label: 'competitors' },
    { fn: getAdsReportCsv,         label: 'ads' },
    { fn: getListeningReportCsv,   label: 'listening' }
  ];
  submodules.forEach(function (sm) {
    try {
      const out = sm.fn(token, clientId, platform, filters);
      if (out && out.csv) {
        // Strip the per-module header lines (everything before the first
        // section marker '# ──') so we only carry their data sections.
        const idx = out.csv.indexOf('# ── ');
        if (idx >= 0) parts.push(out.csv.substring(idx));
      }
    } catch (e) {
      Logger.log('full report sub ' + sm.label + ' failed: ' + e.message);
      parts.push(_csvSection_(sm.label + ' (failed)',
        ['Field', 'Value'], [['error', e.message]]));
    }
  });
  // Goals - no platform/filter param shape
  try {
    const g = getGoalsReportCsv(token, clientId, filters);
    if (g && g.csv) {
      const idx = g.csv.indexOf('# ── ');
      if (idx >= 0) parts.push(g.csv.substring(idx));
    }
  } catch (e) {
    Logger.log('full report goals failed: ' + e.message);
  }

  const csv = _bomCsv_(parts);
  _logReport_(token, v, clientId, 'REPORT_FULL_CSV', period, submodules.length + 1, true);
  return { ok: true, filename: _reportFilename_(client, 'full-snapshot', period), csv: csv };
}

// Editor helper: verify the Marketing API is reachable for a client.
// Edit CLIENT_ID and click Run.
function testAds() {
  const CLIENT_ID = 'riverside';   // ← edit
  const client = findClient_(CLIENT_ID);
  if (!client) { Logger.log('❌ Client "' + CLIENT_ID + '" not in CLIENTS config.'); return; }
  Logger.log('Client: ' + client.name +
             ' | adAccountIds=' + JSON.stringify(client.adAccountIds || []));
  Logger.log('META_SYSTEM_TOKEN set: ' + (props_().getProperty(PROP.metaSystemToken) ? 'yes' : 'NO'));
  const result = getAdsData_(client, 'fb', {});
  Logger.log(JSON.stringify(result, null, 2));
}

// Editor-runnable: list every Ad Account the system-user token can see,
// then cross-reference with CLIENTS and print paste-ready snippets that
// match each client to its likely Ad Account by name. Run once after the
// `ads_read` scope is enabled on the token.
function listAdAccounts() {
  const token = props_().getProperty(PROP.metaSystemToken);
  if (!token) { Logger.log('❌ META_SYSTEM_TOKEN not set in Script Properties.'); return; }
  // Skip `business{name}` - it requires the `business_management` scope
  // which the analytics token shouldn't need. The Ad Account `name` field
  // alone is enough to match clients in the cross-reference below.
  let url = 'https://graph.facebook.com/' + metaApiVersion_() +
            '/me/adaccounts?fields=account_id,name,account_status,currency,timezone_name' +
            '&limit=200&access_token=' + encodeURIComponent(token);
  const accounts = [];
  let pages = 0;
  while (url && pages < 20) {
    const resp = fetchWithRetry_(url, { muteHttpExceptions: true });
    if (!resp || resp.getResponseCode() !== 200) {
      Logger.log('❌ HTTP ' + (resp ? resp.getResponseCode() : 'no-response') + ': ' +
                 (resp ? resp.getContentText() : ''));
      Logger.log('Most common cause: the token does not have ads_read scope, or\n' +
                 'the System User is not assigned to any Ad Accounts in\n' +
                 'Business Settings → Users → System users → Assign assets.');
      return;
    }
    const body = JSON.parse(resp.getContentText());
    (body.data || []).forEach(function (a) { accounts.push(a); });
    url = body.paging && body.paging.next ? body.paging.next : null;
    pages++;
  }
  if (!accounts.length) {
    Logger.log('Token works but the System User is not assigned to any Ad Account.');
    return;
  }
  Logger.log('✅ Found ' + accounts.length + ' Ad Account(s) the token can see:');
  const statusLabel = {
    1: 'ACTIVE', 2: 'DISABLED', 3: 'UNSETTLED', 7: 'PENDING_RISK',
    8: 'PENDING_SETTLEMENT', 9: 'IN_GRACE', 100: 'PENDING_CLOSURE',
    101: 'CLOSED', 102: 'ANY_ACTIVE'
  };
  accounts.forEach(function (a) {
    Logger.log('  act_' + a.account_id + '  ' +
               (statusLabel[a.account_status] || ('STATUS_' + a.account_status)) +
               '  ' + (a.currency || '?') +
               '  · ' + JSON.stringify(a.name));
  });

  // Cross-reference with CLIENTS config so the operator gets a paste-ready
  // suggestion per client. Matching is name-substring (case-insensitive),
  // tolerant of common Romanian diacritics being stripped.
  const norm = function (s) {
    return String(s || '').toLowerCase()
      .replace(/[ăâ]/g, 'a').replace(/[î]/g, 'i').replace(/[șş]/g, 's')
      .replace(/[țţ]/g, 't').replace(/[éè]/g, 'e').replace(/[^a-z0-9 ]+/g, ' ')
      .trim().replace(/\s+/g, ' ');
  };
  const clients = getClientsConfig_();
  if (!clients.length) {
    Logger.log('\n(CLIENTS Script Property is empty - nothing to match against.)');
    return accounts;
  }
  Logger.log('\n=== Suggested adAccountIds per client ===');
  Logger.log('Paste each suggested line into the matching CLIENTS entry,');
  Logger.log('then save. Verify the matches - name-based heuristic is fallible.\n');
  clients.forEach(function (c) {
    const cName = norm(c.name);
    const cId   = norm(c.id);
    const matches = accounts.filter(function (a) {
      const aName = norm(a.name);
      if (!aName) return false;
      // Match if either name contains the other (substring), or shares 2+ words.
      if (aName.indexOf(cName) >= 0 || (cName && cName.indexOf(aName) >= 0)) return true;
      if (cId && (aName.indexOf(cId) >= 0)) return true;
      const aWords = new Set(aName.split(' '));
      const cWords = cName.split(' ');
      let shared = 0;
      cWords.forEach(function (w) { if (w.length > 2 && aWords.has(w)) shared++; });
      return shared >= 2;
    });
    if (!matches.length) {
      Logger.log('  ⚠️  ' + c.id + '  (' + c.name + ') - no obvious match. Pick manually from the list above and add:');
      Logger.log('       "adAccountIds": ["act_<id>"]');
    } else {
      Logger.log('  ✅ ' + c.id + '  (' + c.name + '):');
      Logger.log('       "adAccountIds": ' +
                 JSON.stringify(matches.map(function (m) { return 'act_' + m.account_id; })) +
                 '   // ' + matches.map(function (m) { return JSON.stringify(m.name); }).join(' + '));
    }
  });
  return accounts;
}

// Editor-runnable: report how many clients in CLIENTS have at least one
// Ad Account configured.
function checkAdsSetupAll() {
  const clients = getClientsConfig_();
  let withAds = 0, withoutAds = 0;
  Logger.log('=== Ads setup status, ' + clients.length + ' client(s) ===');
  clients.forEach(function (c) {
    const ids = Array.isArray(c.adAccountIds) ? c.adAccountIds.filter(Boolean) :
                (c.adAccountId ? [c.adAccountId] : []);
    if (ids.length) {
      withAds++;
      Logger.log('  ✅ ' + c.id + ' (' + c.name + '): ' + ids.length + ' account(s) → ' + JSON.stringify(ids));
    } else {
      withoutAds++;
      Logger.log('  ∅  ' + c.id + ' (' + c.name + '): no adAccountIds');
    }
  });
  Logger.log('\nSummary: ' + withAds + ' configured, ' + withoutAds + ' missing.');
  Logger.log('Run listAdAccounts() to discover Ad Account ids and get paste-ready suggestions.');
}

// Organic vs paid reach from the Facebook Page Insights API. FB only - IG
// doesn't expose an equivalent organic/paid split at the account level.
// Returns { organic, paid, total, organicPct, paidPct } or null. Cached 30m.
function getOrganicPaidReach_(client, platform) {
  try {
    if (normalizePlatform_(platform) !== 'fb') return null;
    const token = props_().getProperty(PROP.metaSystemToken);
    if (!token || !client.fbPageId) return null;

    const cache = CacheService.getScriptCache();
    const ck = 'orgpaid_' + client.fbPageId;
    const cached = cache.get(ck);
    if (cached != null) return cached === 'null' ? null : JSON.parse(cached);

    const metrics = 'page_impressions_organic_unique,page_impressions_paid_unique';
    const url = 'https://graph.facebook.com/' + metaApiVersion_() + '/' +
                encodeURIComponent(client.fbPageId) + '/insights?metric=' + metrics +
                '&period=days_28&access_token=' + encodeURIComponent(token);
    const resp = fetchWithRetry_(url, { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) {
      Logger.log('getOrganicPaidReach_ HTTP ' + resp.getResponseCode() + ': ' + resp.getContentText());
      cache.put(ck, 'null', 120);
      return null;
    }
    const series = JSON.parse(resp.getContentText()).data || [];
    let organic = 0, paid = 0;
    series.forEach(function (m) {
      // Insights returns daily snapshots - sort by end_time so the
      // "latest" pick is correct regardless of server-side ordering.
      const vals = (m.values || []).slice().sort(function (a, b) {
        return new Date(a.end_time || 0) - new Date(b.end_time || 0);
      });
      const last = vals.length ? (Number(vals[vals.length - 1].value) || 0) : 0;
      if (m.name.indexOf('organic') >= 0) organic = last;
      if (m.name.indexOf('paid')    >= 0) paid    = last;
    });
    const total = organic + paid;
    const result = {
      organic: organic,
      paid: paid,
      total: total,
      organicPct: total > 0 ? Math.round(organic / total * 100) : null,
      paidPct:    total > 0 ? Math.round(paid    / total * 100) : null
    };
    cache.put(ck, JSON.stringify(result), 1800);
    return result;
  } catch (e) {
    Logger.log('getOrganicPaidReach_ error: ' + e.message);
    return null;
  }
}

// Editor helper: verify the Meta integration for a client without touching
// the dashboard. Run from the Apps Script editor: testMetaConnection('avaten').
function testMetaConnection(clientId) {
  const c = findClient_(clientId);
  if (!c) { Logger.log('No such client: ' + clientId); return; }
  Logger.log('Client: ' + c.name + ' | fbPageId=' + (c.fbPageId || '(none)') +
             ' | igBusinessId=' + (c.igBusinessId || '(none)'));
  Logger.log('META_SYSTEM_TOKEN set: ' + (props_().getProperty(PROP.metaSystemToken) ? 'yes' : 'NO'));
  Logger.log('FB live followers: ' + getLiveFollowers_(c, 'fb'));
  Logger.log('IG live followers: ' + getLiveFollowers_(c, 'ig'));
}

// Editor helper with NO arguments - the Apps Script Run button can't pass
// parameters, so edit PAGE_ID below, click Run, and read the raw Graph API
// response in the execution log. Confirms the token + page work before any
// CLIENTS config is touched.
function testMetaPage() {
  const PAGE_ID = '483994054806445';   // ← edit this to the page you want to test
  const token = props_().getProperty(PROP.metaSystemToken);
  Logger.log('META_SYSTEM_TOKEN set: ' + (token ? 'yes' : 'NO'));
  if (!token) { Logger.log('Add META_SYSTEM_TOKEN in Script Properties first.'); return; }
  const url = 'https://graph.facebook.com/' + metaApiVersion_() + '/' + PAGE_ID +
              '?fields=name,followers_count,fan_count,instagram_business_account' +
              '&access_token=' + encodeURIComponent(token);
  const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  Logger.log('HTTP ' + resp.getResponseCode());
  Logger.log(resp.getContentText());
}

function clientTab_(client, suffix) {
  return getMainSs_().getSheetByName(client.slug + suffix);
}

// ── SCHEDULED SYNC: follower growth from the Graph API ──
// syncFollowerGrowth() is the daily-trigger entry point. For every client
// that has fbPageId / igBusinessId configured it pulls follower data from
// the Meta Insights API and writes it into the <slug>-<platform>-fl tab,
// replacing the manual export/paste workflow. Run installFollowerSyncTrigger()
// once to wire the daily trigger; run testFollowerSyncProbe() first to
// confirm which insight metrics return data against the live token.
const SYNC_WINDOW_DAYS = 180;

// HTTP fetch with retry + exponential backoff. Retries 5xx and 429 (rate
// limit) responses, plus the Graph API's "transient" error codes (1, 2,
// 4, 17, 32, 613). 4xx other than 429 are treated as terminal.
function fetchWithRetry_(url, opts, maxRetries) {
  const max = maxRetries == null ? 2 : maxRetries;
  let attempt = 0;
  let last = null;
  while (attempt <= max) {
    const resp = UrlFetchApp.fetch(url, opts || { muteHttpExceptions: true });
    const code = resp.getResponseCode();
    if (code >= 200 && code < 300) return resp;
    last = resp;
    let retry = code >= 500 || code === 429;
    if (!retry && code === 400) {
      // Look for the Meta transient error codes in the body.
      try {
        const e = JSON.parse(resp.getContentText()).error || {};
        if ([1, 2, 4, 17, 32, 613].indexOf(Number(e.code)) >= 0) retry = true;
      } catch (_) { /* ignore */ }
    }
    if (!retry || attempt === max) return resp;
    Utilities.sleep(500 * Math.pow(2, attempt));   // 500ms, 1s, 2s
    attempt++;
  }
  return last;
}

// Generic Insights fetcher. Returns the `data` array or null on failure.
function metaInsights_(objectId, metricCsv, period, sinceDays, token) {
  const until = Math.floor(Date.now() / 1000);
  const since = until - sinceDays * 86400;
  let url = 'https://graph.facebook.com/' + metaApiVersion_() + '/' +
              encodeURIComponent(objectId) + '/insights?metric=' + metricCsv +
              '&period=' + period + '&since=' + since + '&until=' + until +
              '&access_token=' + encodeURIComponent(token);
  // Follow `paging.next` so longer windows aren't silently truncated.
  let acc = [];
  let pages = 0;
  while (url && pages < 10) {
    const resp = fetchWithRetry_(url, { muteHttpExceptions: true });
    if (!resp || resp.getResponseCode() !== 200) {
      Logger.log('metaInsights_ HTTP ' + (resp ? resp.getResponseCode() : 'no-response') +
                 ' (' + objectId + ' / ' + metricCsv + '): ' + (resp ? resp.getContentText() : ''));
      return null;
    }
    const body = JSON.parse(resp.getContentText());
    const data = body.data || [];
    if (!acc.length) {
      acc = data;
    } else {
      // Merge subsequent pages into the existing metric series.
      data.forEach(function (m) {
        const found = acc.find(function (x) { return x.name === m.name; });
        if (found) found.values = (found.values || []).concat(m.values || []);
        else acc.push(m);
      });
    }
    url = body.paging && body.paging.next ? body.paging.next : null;
    pages++;
  }
  return acc;
}

// Returns [{date:'yyyy-MM-dd', value:<net daily follows>}, ...] for a page
// (fb) or IG business account (ig), or null.
function _fetchFollowerSeries_(objId, platform, token) {
  const tz = Session.getScriptTimeZone();
  if (platform === 'ig') {
    // IG: follower_count is a daily new-followers metric (max ~30 days back).
    const data = metaInsights_(objId, 'follower_count', 'day', 30, token);
    if (!data || !data.length) return null;
    const values = (data[0].values || []).slice().sort(function (a, b) {
      return new Date(a.end_time || 0) - new Date(b.end_time || 0);
    });
    return values.map(v => ({
      date:  Utilities.formatDate(new Date(v.end_time), tz, 'yyyy-MM-dd'),
      value: Number(v.value) || 0
    }));
  }
  // FB: net daily follows = page_fan_adds - page_fan_removes.
  const data = metaInsights_(objId, 'page_fan_adds,page_fan_removes', 'day', SYNC_WINDOW_DAYS, token);
  if (!data || !data.length) return null;
  const adds = {}, removes = {};
  data.forEach(m => {
    (m.values || []).forEach(v => {
      const d = Utilities.formatDate(new Date(v.end_time), tz, 'yyyy-MM-dd');
      if (m.name.indexOf('adds')    >= 0) adds[d]    = Number(v.value) || 0;
      if (m.name.indexOf('removes') >= 0) removes[d] = Number(v.value) || 0;
    });
  });
  // Iterate the UNION of dates so days with only `removes` (no `adds`) are
  // preserved as negative net-growth, not dropped.
  const allDates = {};
  Object.keys(adds).forEach(d => { allDates[d] = 1; });
  Object.keys(removes).forEach(d => { allDates[d] = 1; });
  return Object.keys(allDates).sort().map(d => ({ date: d, value: (adds[d] || 0) - (removes[d] || 0) }));
}

// Writes the follower series into the <slug>-<platform>-fl tab in the
// single-block format the dashboard parser expects. Merges with any
// existing single-block rows (API data wins per-date) so manual history is
// preserved; refuses to touch a multi-country-format tab.
function _writeFollowerTab_(client, platform, series) {
  const ss = getMainSs_();
  const tabName = client.slug + TAB_SUFFIX[platform].followers;
  const tz = Session.getScriptTimeZone();
  let sheet = ss.getSheetByName(tabName);
  const merged = {};

  if (sheet) {
    const lr = sheet.getLastRow(), lc = sheet.getLastColumn();
    if (lr >= 3 && lc >= 2) {
      const m = sheet.getRange(1, 1, lr, Math.max(lc, 2)).getValues();
      const h = String(m[2][0] || '').trim().toLowerCase();
      if (h !== 'date' && h !== 'data') {
        Logger.log('_writeFollowerTab_: ' + tabName + ' is not single-block format; skipping to avoid data loss.');
        return false;
      }
      for (let r = 3; r < lr; r++) {
        const dRaw = m[r][0];
        const d = dRaw instanceof Date ? dRaw : (dRaw ? new Date(dRaw) : null);
        if (d && !isNaN(d.getTime())) {
          merged[Utilities.formatDate(d, tz, 'yyyy-MM-dd')] = Number(m[r][1]) || 0;
        }
      }
    }
  }
  series.forEach(s => { merged[s.date] = s.value; });

  const label = (platform === 'ig' ? 'Instagram' : 'Facebook') + ' follows (auto-sync)';
  const rows = [['sep=', ''], [label, ''], ['Date', 'Primary']];
  Object.keys(merged).sort().forEach(d => rows.push([d, merged[d]]));

  if (!sheet) sheet = ss.insertSheet(tabName);
  sheet.clearContents();
  sheet.getRange(1, 1, rows.length, 2).setValues(rows);
  return true;
}

// Daily-trigger entry point.
function syncFollowerGrowth() {
  const token = props_().getProperty(PROP.metaSystemToken);
  if (!token) { Logger.log('syncFollowerGrowth: META_SYSTEM_TOKEN not set.'); return; }
  let synced = 0, skipped = 0, failed = 0;
  getClientsConfig_().forEach(cfg => {
    const client = findClient_(cfg.id);
    if (!client) return;
    PLATFORMS.forEach(plat => {
      const objId = plat === 'ig' ? client.igBusinessId : client.fbPageId;
      if (!objId) { skipped++; return; }
      try {
        const series = _fetchFollowerSeries_(objId, plat, token);
        if (series && series.length && _writeFollowerTab_(client, plat, series)) {
          synced++;
        } else {
          skipped++;
        }
      } catch (e) {
        Logger.log('syncFollowerGrowth ' + cfg.id + '/' + plat + ': ' + e.message);
        failed++;
      }
    });
  });
  Logger.log('syncFollowerGrowth done - synced=' + synced + ' skipped=' + skipped + ' failed=' + failed);
}

// Run once from the editor to install the daily sync trigger (~04:00).
function installFollowerSyncTrigger() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'syncFollowerGrowth') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncFollowerGrowth').timeBased().everyDays(1).atHour(4).create();
  Logger.log('Daily follower-growth sync trigger installed (runs ~04:00).');
}

// Probe: confirm which follower metrics return data against the live token
// before enabling the trigger. Edit the two IDs if testing another client.
function testFollowerSyncProbe() {
  const token = props_().getProperty(PROP.metaSystemToken);
  if (!token) { Logger.log('META_SYSTEM_TOKEN not set.'); return; }
  const FB = '483994054806445', IG = '17841472163657278';
  Logger.log('--- FB page_fan_adds,page_fan_removes (30d) ---');
  Logger.log(JSON.stringify(metaInsights_(FB, 'page_fan_adds,page_fan_removes', 'day', 30, token)));
  Logger.log('--- FB page_follows (30d) ---');
  Logger.log(JSON.stringify(metaInsights_(FB, 'page_follows', 'day', 30, token)));
  Logger.log('--- IG follower_count (30d) ---');
  Logger.log(JSON.stringify(metaInsights_(IG, 'follower_count', 'day', 30, token)));
}

// Editor helper: explain why an Audience module looks empty for a given
// client+platform. Edit CLIENT_ID / PLATFORM below if needed and click Run.
// Logs the data sources the dashboard actually reads (fl tab, shared
// portfolio audience tab, live Graph API) and what each one returned.
function testAudience() {
  const CLIENT_ID = 'riverside';   // ← edit
  const PLATFORM  = 'fb';          // ← edit (fb or ig)
  const client = findClient_(CLIENT_ID);
  if (!client) { Logger.log('❌ Client "' + CLIENT_ID + '" not in CLIENTS config.'); return; }
  const plat = normalizePlatform_(PLATFORM);
  const tz = Session.getScriptTimeZone();
  Logger.log('=== Audience diagnostic for ' + client.name + ' / ' + plat.toUpperCase() + ' ===');

  // 1) Per-client fl tab.
  const flName = client.slug + TAB_SUFFIX[plat].followers;
  const flTab  = clientTab_(client, TAB_SUFFIX[plat].followers);
  if (!flTab) {
    Logger.log('  fl tab "' + flName + '": MISSING (no per-client follower growth data).');
  } else {
    const lr = flTab.getLastRow(), lc = flTab.getLastColumn();
    Logger.log('  fl tab "' + flName + '": exists, rows=' + lr + ' cols=' + lc);
    if (lr >= 4 && lc >= 2) {
      const m = flTab.getRange(1, 1, lr, lc).getValues();
      const h = String(m[2][0] || '').trim().toLowerCase();
      Logger.log('  fl row 3 header A: "' + m[2][0] + '"  B: "' + m[2][1] + '"  ' +
                 (h === 'date' || h === 'data' ? '✅ single-block format' : '⚠️ NOT single-block'));
      // Count valid date rows and report range.
      let n = 0, minD = null, maxD = null;
      for (let r = 3; r < lr; r++) {
        const d = parseFollowersDate_(m[r][0]);
        if (!d) continue;
        n++;
        if (!minD || d < minD) minD = d;
        if (!maxD || d > maxD) maxD = d;
      }
      Logger.log('  fl data rows with valid date: ' + n);
      if (n > 0) Logger.log('  fl date range: ' + Utilities.formatDate(minD, tz, 'yyyy-MM-dd') +
                            ' → ' + Utilities.formatDate(maxD, tz, 'yyyy-MM-dd'));
    }
  }

  // 2) Shared portfolio audience tab (`<portfolio>-db-<plat>-audience`).
  const sharedTabName = audienceDbTab_(plat);
  const sharedSheet = getMainSs_().getSheetByName(sharedTabName);
  Logger.log('  shared tab "' + sharedTabName + '": ' + (sharedSheet ? 'exists' : 'MISSING'));
  if (sharedSheet) {
    const blocks = getSharedClientBlocks_(client, plat);
    Logger.log('    follower-growth block for this client: ' + (blocks.followerMatrix ? '✅ present' : '∅ none'));
    Logger.log('    demographics block:                    ' + (blocks.demographics    ? '✅ present' : '∅ none'));
    Logger.log('    explicit Followers cell:               ' + (blocks.followers ? blocks.followers : '∅ none'));
  }

  // 3) Live Graph API.
  const haveToken = !!props_().getProperty(PROP.metaSystemToken);
  Logger.log('  META_SYSTEM_TOKEN set: ' + (haveToken ? 'yes' : 'NO'));
  const apiId = plat === 'ig' ? client.igBusinessId : client.fbPageId;
  Logger.log('  Graph API id (' + plat + '): ' + (apiId || '∅ none - add fbPageId/igBusinessId to CLIENTS'));
  if (haveToken && apiId) {
    const live = getLiveFollowers_(client, plat);
    Logger.log('  live followers: ' + (live == null ? '∅ null (call failed or page returned no count)' : live));
  }

  // 4) Simulate a dashboard read with no filter (= "alltime") so we see
  //    what the Audience module would render before date-range filtering.
  const fd = getFollowersData_({}, client, plat);
  Logger.log('  getFollowersData_({}) → countries=' + (fd.countries ? fd.countries.length : 0) +
             '  dailyValues=' + ((fd.all && fd.all.dailyValues) ? fd.all.dailyValues.length : 0) +
             '  total=' + (fd.all ? fd.all.total : '∅'));

  Logger.log('=== End diagnostic ===');
}
// Diagnostic for the shared-content model. Run from the editor (edit
// CLIENT_ID if needed). Logs, per platform: the tab name, whether it
// exists, row/col counts, the detected header row + page-id column, the
// client's filter id, the distinct page IDs found, and how many rows
// match the client. This pinpoints why a client shows 0 data.
function testContent() {
  const CLIENT_ID = 'riverside';   // ← edit to test another client
  const client = findClient_(CLIENT_ID);
  if (!client) { Logger.log('Client "' + CLIENT_ID + '" NOT found in CLIENTS config.'); return; }
  Logger.log('Client: ' + client.name + ' | fbPageId=' + (client.fbPageId || '(none)') +
             ' | igBusinessId=' + (client.igBusinessId || '(none)'));
  PLATFORMS.forEach(plat => {
    const tabName = contentDbTab_(plat);
    Logger.log('=== ' + plat.toUpperCase() + ' === tab: ' + tabName);
    const sheet = getMainSs_().getSheetByName(tabName);
    if (!sheet) { Logger.log('  TAB MISSING - create it and paste the portfolio export.'); return; }
    const lr = sheet.getLastRow(), lc = sheet.getLastColumn();
    Logger.log('  rows=' + lr + ' cols=' + lc);
    if (lr < 1) { Logger.log('  TAB EMPTY.'); return; }
    const probe = sheet.getRange(1, 1, Math.min(lr, 10), lc).getValues();
    const hdr = _findContentHeader_(probe);
    Logger.log('  header row index=' + hdr.headerIdx + ' | page-id col=' + hdr.pidCol);
    if (hdr.headerIdx >= 0) Logger.log('  header: ' + JSON.stringify(probe[hdr.headerIdx]));
    const fid = String(contentFilterId_(client, plat) || '').trim();
    Logger.log('  client filter id (' + plat + ')=' + (fid || '(EMPTY - add it to CLIENTS)'));
    if (hdr.pidCol >= 0 && lr > hdr.headerIdx + 1) {
      const vals = sheet.getRange(hdr.headerIdx + 2, hdr.pidCol + 1, lr - hdr.headerIdx - 1, 1).getValues();
      const counts = {};
      vals.forEach(r => { const v = String(r[0] == null ? '' : r[0]).trim(); counts[v] = (counts[v] || 0) + 1; });
      Logger.log('  distinct page IDs in tab: ' + JSON.stringify(counts));
      Logger.log('  >>> rows matching this client: ' + (counts[fid] || 0));
    } else {
      Logger.log('  NO page-id column found - header row not detected correctly.');
    }
  });
}

// Dumps every distinct "<Page ID> = <Page name>" pair from both shared
// content tabs. Run from the editor, paste the log - it's the mapping
// needed to fill fbExportId / igExportId in the CLIENTS config.
function dumpPortfolioPages() {
  PLATFORMS.forEach(plat => {
    const tabName = contentDbTab_(plat);
    Logger.log('=== ' + tabName + ' ===');
    const sheet = getMainSs_().getSheetByName(tabName);
    if (!sheet) { Logger.log('  TAB MISSING'); return; }
    const lr = sheet.getLastRow(), lc = sheet.getLastColumn();
    if (lr < 2) { Logger.log('  EMPTY'); return; }
    const all = sheet.getRange(1, 1, lr, lc).getValues();
    const hdr = _findContentHeader_(all);
    if (hdr.pidCol < 0) { Logger.log('  no Page ID / Account ID column found'); return; }
    const low = all[hdr.headerIdx].map(h => String(h == null ? '' : h).trim().toLowerCase());
    let nameCol = low.indexOf('page name');
    if (nameCol < 0) nameCol = low.indexOf('account username');
    if (nameCol < 0) nameCol = low.indexOf('account name');
    const seen = {};
    for (let r = hdr.headerIdx + 1; r < lr; r++) {
      const id = String(all[r][hdr.pidCol] == null ? '' : all[r][hdr.pidCol]).trim();
      if (!id || seen[id]) continue;
      seen[id] = true;
      const nm = nameCol >= 0 ? String(all[r][nameCol] == null ? '' : all[r][nameCol]).trim() : '';
      Logger.log('  ' + id + '  =  ' + nm);
    }
  });
}

function normalizePlatform_(p) {
  const s = String(p || 'fb').toLowerCase();
  return PLATFORMS.indexOf(s) >= 0 ? s : 'fb';
}

// Finds the header row of a content tab: the first row (within the first
// 10) that contains a "Page ID" or "Account ID" cell. Handles exports that
// carry a `sep=` or blank preamble above the real header. Returns
// { headerIdx, pidCol }, both -1 if not found.
function _findContentHeader_(matrix) {
  for (let i = 0; i < Math.min(matrix.length, 10); i++) {
    const low = matrix[i].map(h => String(h == null ? '' : h).trim().toLowerCase());
    let p = low.indexOf('page id');
    if (p < 0) p = low.indexOf('account id');
    if (p >= 0) return { headerIdx: i, pidCol: p };
  }
  return { headerIdx: -1, pidCol: -1 };
}

// Reads the shared portfolio content tab for a platform and returns the
// raw header row plus the data rows belonging to one client (filtered by
// Page ID). Replaces the old per-client qr-tab model.
//
// The full `getRange().getValues()` of the shared tab is cached in
// CacheService for 60 seconds and shared across all clients on the same
// platform - concurrent dashboard requests don't re-read the entire
// portfolio export.
const _contentMatrixMem = {};
function _readContentMatrix_(plat) {
  const tabName = contentDbTab_(plat);
  const memKey  = plat + '|' + tabName;
  if (_contentMatrixMem[memKey]) return _contentMatrixMem[memKey];

  const cache = CacheService.getScriptCache();
  const ck = 'contentmtx_' + plat + '_' + (props_().getProperty('PORTFOLIO') || 'ttm');
  const cached = cache.get(ck);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      _contentMatrixMem[memKey] = parsed;
      return parsed;
    } catch (e) { /* fall through to re-read */ }
  }

  const sheet = getMainSs_().getSheetByName(tabName);
  if (!sheet) throw new Error('Tab-ul de conținut "' + tabName + '" lipsește. Creează-l în spreadsheet și lipește exportul de conținut Meta pentru toate paginile din portofoliu.');
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) {
    const empty = { all: [], lastRow: lastRow, lastCol: lastCol, tabName: tabName };
    _contentMatrixMem[memKey] = empty;
    return empty;
  }
  const all = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  // Apps Script CacheService is capped at 100KB per entry; only cache the
  // matrix when it's small enough to round-trip cleanly. Larger exports
  // still benefit from the per-request memoisation in `_contentMatrixMem`.
  const out = { all: all, lastRow: lastRow, lastCol: lastCol, tabName: tabName };
  try {
    const ser = JSON.stringify(out);
    if (ser.length < 95 * 1024) cache.put(ck, ser, 60);
  } catch (_) { /* skip caching, still return data */ }
  _contentMatrixMem[memKey] = out;
  return out;
}

function getContentRows_(clientId, platform) {
  const client = findClient_(clientId);
  if (!client) throw new Error('Client necunoscut: ' + clientId);
  const plat    = normalizePlatform_(platform);
  const matrix  = _readContentMatrix_(plat);
  const tabName = matrix.tabName;
  const lastRow = matrix.lastRow;
  const lastCol = matrix.lastCol;
  if (lastRow < 2 || lastCol < 1) return { client: client, header: [], rows: [], platform: plat };

  const all = matrix.all;
  // Locate the header row (tolerates a sep= / blank preamble).
  const hdr = _findContentHeader_(all);
  const headerIdx = hdr.headerIdx >= 0 ? hdr.headerIdx : 0;
  const pidCol    = hdr.pidCol;
  const header    = all[headerIdx];

  const filterId = String(contentFilterId_(client, plat) || '').trim();
  let rows = all.slice(headerIdx + 1);
  if (pidCol >= 0 && filterId) {
    rows = rows.filter(r => String(r[pidCol] == null ? '' : r[pidCol]).trim() === filterId);
  } else if (pidCol >= 0 && !filterId) {
    // Client has no configured page id for this platform → no rows.
    rows = [];
  }
  return { client: client, header: header, rows: rows, platform: plat };
}

// Build a column-index map from a header row, using COL_ALIASES.
// Throws if a required column is missing.
function buildColMap_(headerRow) {
  const norm = h => String(h == null ? '' : h).trim().toLowerCase();
  const lower = headerRow.map(norm);
  const map = {};
  Object.keys(COL_ALIASES).forEach(key => {
    for (const a of COL_ALIASES[key]) {
      const i = lower.indexOf(a);
      if (i >= 0) { map[key] = i; break; }
    }
  });
  // Only date + reach + the shared engagement primitives are strictly
  // required. Platform-specific columns (linkClicks for FB, saves/follows/
  // duration for IG) are checked at use-site via `COL.<key> != null`.
  const required = ['data', 'reach', 'views', 'reactions', 'comments', 'shares'];
  const missing = required.filter(k => map[k] == null);
  if (missing.length) throw new Error('Coloane lipsă în tab-ul content: ' + missing.join(', '));
  return map;
}

// Facebook + Instagram content: relabel raw Meta export types to friendlier
// names. Applied at the read boundary so filters, aggregations and snapshots
// stay consistent across the whole dashboard.
//   Facebook:
//     "video"  / "videos"     -> "Reels"
//     "photo"  / "photos"     -> "Feed posts"
//   Instagram:
//     "ig reel"               -> "Reels"
//     "ig carousel" (+album)  -> "Carousel"
//     "ig image"              -> "Feed Post"
function normalizePostType_(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const k = s.toLowerCase();
  if (k === 'video' || k === 'videos') return 'Reels';
  if (k === 'photo' || k === 'photos') return 'Feed posts';
  if (k === 'ig reel'  || k === 'ig reels') return 'Reels';
  if (k === 'ig carousel' || k === 'ig carousel album') return 'Carousel';
  if (k === 'ig image' || k === 'ig images') return 'Feed Post';
  return s;
}
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// Defang strings being written into a spreadsheet against CSV-injection /
// formula-injection. Anything that starts with =, +, -, @, or a tab is
// prefixed with an apostrophe so Sheets treats it as text on export.
function cellEscape_(v) {
  if (v == null) return '';
  if (v instanceof Date) return v;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  const s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) return "'" + s;
  return s;
}

// ── ENTRY POINTS ───────────────────────────────────────
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Login')
    .setTitle('Social Media Dashboard')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function getIndexHtml() {
  return HtmlService.createHtmlOutputFromFile('Index').getContent();
}

function getLoginHtml() {
  return HtmlService.createHtmlOutputFromFile('Login').getContent();
}

function getBrandConfig() {
  const p = props_();
  return {
    name:     p.getProperty(PROP.brandName)     || 'Social Media Dashboard',
    title:    p.getProperty(PROP.brandTitle)    || 'Social Media Dashboard',
    subtitle: p.getProperty(PROP.brandSubtitle) || 'Performance Analytics Platform',
    whatsapp: p.getProperty(PROP.contactWA)     || '',
    linkedin: p.getProperty(PROP.contactLI)     || ''
  };
}

// Public, token-gated: list of clients for the picker.
// platforms.fb / platforms.ig are true when the client's Page ID actually
// appears in the shared content tab for that platform. `connected` stays
// for backwards compatibility (true iff at least one platform is connected).
function getClients(token) {
  const v = requireAuth_(token);
  const allowedIds = v.clientIds || ['*'];
  const unrestricted = allowedIds.indexOf('*') >= 0;
  // Collect the set of page IDs present in each shared content tab.
  const idsByPlatform = {};
  PLATFORMS.forEach(p => {
    const ids = new Set();
    try {
      const sheet = getMainSs_().getSheetByName(contentDbTab_(p));
      if (sheet) {
        const lr = sheet.getLastRow(), lc = sheet.getLastColumn();
        if (lr >= 2 && lc >= 1) {
          // Probe the first rows to locate the header (tolerates a preamble).
          const probe = sheet.getRange(1, 1, Math.min(lr, 10), lc).getValues();
          const hdr = _findContentHeader_(probe);
          if (hdr.pidCol >= 0 && lr > hdr.headerIdx + 1) {
            sheet.getRange(hdr.headerIdx + 2, hdr.pidCol + 1, lr - hdr.headerIdx - 1, 1).getValues()
              .forEach(row => { const v = String(row[0] == null ? '' : row[0]).trim(); if (v) ids.add(v); });
          }
        }
      }
    } catch (e) { /* silent */ }
    idsByPlatform[p] = ids;
  });

  // Single read of every sheet name in the workbook - used below to test
  // whether a client has per-client follower / audience / competitors tabs.
  // O(1) lookups per client instead of one getSheetByName call per check.
  const tabNames = new Set();
  try {
    getMainSs_().getSheets().forEach(s => tabNames.add(s.getName()));
  } catch (_) { /* silent */ }

  // Cross-reference the shared portfolio audience tab once so per-client
  // membership checks don't re-scan it 13 times.
  const audienceClientIds = { fb: new Set(), ig: new Set() };
  PLATFORMS.forEach(p => {
    try {
      const sheet = getMainSs_().getSheetByName(audienceDbTab_(p));
      if (!sheet) return;
      const lr = sheet.getLastRow();
      if (lr < 1) return;
      const colA = sheet.getRange(1, 1, lr, 1).getValues();
      colA.forEach(row => {
        const cell = String(row[0] == null ? '' : row[0]).trim();
        if (cell.toLowerCase().indexOf('sep=') !== 0) return;
        const id = cell.substring(4).replace(/^[,;\s]+/, '').trim().toLowerCase();
        if (id) audienceClientIds[p].add(id);
      });
    } catch (_) { /* silent */ }
  });

  return getClientsConfig_()
    .filter(c => c && c.id && c.name)
    .filter(c => unrestricted || allowedIds.indexOf(c.id) >= 0)
    .map(c => {
      // Match against the export-id namespace (what's actually in the
      // content tabs), not the Graph API ids.
      const fbId = String(c.fbExportId || c.fbPageId     || '').trim();
      const igId = String(c.igExportId || c.igBusinessId || '').trim();
      const slug = String(c.slug || c.id || '').trim();
      const hasAds = (Array.isArray(c.adAccountIds) && c.adAccountIds.filter(Boolean).length > 0) ||
                     !!c.adAccountId;

      const cands = [c.id, c.slug, c.fbExportId, c.fbPageId, c.igExportId, c.igBusinessId]
                      .map(x => String(x == null ? '' : x).trim().toLowerCase())
                      .filter(Boolean);
      const fbHasAud = cands.some(x => audienceClientIds.fb.has(x));
      const igHasAud = cands.some(x => audienceClientIds.ig.has(x));

      // Per-source signals - what data sources we actually have for each
      // platform. The UI can light up the platform dot whenever ANY of
      // these is true.
      const fbSources = {
        content:    !!fbId && idsByPlatform.fb.has(fbId),
        followers:  !!slug && tabNames.has(slug + TAB_SUFFIX.fb.followers),
        audience:   !!slug && tabNames.has(slug + TAB_SUFFIX.fb.audience) || fbHasAud,
        competitors:!!slug && tabNames.has(slug + TAB_SUFFIX.fb.competitors),
        ads:        hasAds        // ad accounts span both platforms in practice
      };
      const igSources = {
        content:    !!igId && idsByPlatform.ig.has(igId),
        followers:  !!slug && tabNames.has(slug + TAB_SUFFIX.ig.followers),
        audience:   !!slug && tabNames.has(slug + TAB_SUFFIX.ig.audience) || igHasAud,
        competitors:!!slug && tabNames.has(slug + TAB_SUFFIX.ig.competitors),
        ads:        hasAds
      };
      const fbAny = Object.keys(fbSources).some(k => fbSources[k]);
      const igAny = Object.keys(igSources).some(k => igSources[k]);

      return {
        id:        c.id,
        name:      c.name,
        platforms: { fb: fbAny, ig: igAny },
        // Per-source detail so the frontend can render richer state
        // (e.g. "Ads only" chip) without re-querying the backend.
        sources:   { fb: fbSources, ig: igSources },
        connected: fbAny || igAny
      };
    });
}

// ── ONE-TIME SETUP CHECK ───────────────────────────────
// Set required Properties via Project Settings → Script Properties,
// then run this from the editor to verify nothing is missing.
//
// Requirements have shifted with the current code:
//  - MAIN_SHEET_ID, USERS  (mandatory)
//  - META_SYSTEM_TOKEN     (warning if missing - live API features off)
//  - ADMIN_EMAIL           (warning if missing - bug-report mails off)
//  - CLIENTS               (warning if missing - picker empty)
// The legacy ROOT_PW_HASH / GUEST_PW_HASH are no longer used by checkLogin
// - the USERS array supersedes them - so this no longer fails when they
// are absent.
function checkSetup() {
  const required = [PROP.mainSheetId];
  const missing  = required.filter(k => !props_().getProperty(k));
  if (missing.length) throw new Error('Missing Script Properties: ' + missing.join(', '));

  try { getMainSs_(); }
  catch (e) { throw new Error('Cannot open MAIN_SHEET_ID: ' + e.message); }

  // USERS: mandatory for login to work, but checkSetup shouldn't HARD-fail
  // on it because the operator may want to validate the rest before
  // creating the first user. Surface as a clear warning.
  const usersRaw = props_().getProperty('USERS');
  if (!usersRaw) {
    Logger.log('⚠️ USERS Script Property not set - nobody can log in. Run createOrUpdateUser to mint the first account.');
  } else {
    try {
      const u = JSON.parse(usersRaw);
      if (!Array.isArray(u))      Logger.log('⚠️ USERS is not a JSON array. Wrap your entry in [ ... ].');
      else if (!u.length)         Logger.log('⚠️ USERS array is empty.');
      else                        Logger.log('✅ USERS: ' + u.length + ' account(s).');
    } catch (e) {
      Logger.log('⚠️ USERS is not valid JSON: ' + e.message);
    }
  }

  // Optional Properties - log a warning so the operator knows which
  // dashboard features will silently degrade if they stay unset.
  const optional = [
    [PROP.metaSystemToken, 'live followers / organic-paid reach / Ads will be disabled'],
    [PROP.adminEmail,      'bug-report emails will not be sent'],
    ['PORTFOLIO',          'will default to "ttm" (rename your shared tabs to <portfolio>-db-<plat>)']
  ];
  optional.forEach(function (pair) {
    if (!props_().getProperty(pair[0])) Logger.log('⚠️ ' + pair[0] + ' not set - ' + pair[1] + '.');
  });

  const raw = props_().getProperty(PROP.clients);
  if (!raw) { Logger.log('⚠️ CLIENTS not set - picker will be empty.'); return; }
  let arr;
  try { arr = JSON.parse(raw); }
  catch (e) { throw new Error('CLIENTS is not valid JSON: ' + e.message); }
  if (!Array.isArray(arr)) throw new Error('CLIENTS must be a JSON array.');
  const slugs = {};
  arr.forEach((c, i) => {
    if (!c || !c.id || !c.name) throw new Error('CLIENTS[' + i + '] missing id or name.');
    const slug = String(c.slug || c.id).trim().toLowerCase();
    if (slugs[slug]) {
      throw new Error('CLIENTS slug collision on "' + slug + '" (entries ' +
        slugs[slug] + ' and ' + i + '). Two clients with the same slug would silently share tabs.');
    }
    slugs[slug] = i;
  });
  Logger.log('✅ Setup OK. ' + arr.length + ' client(s) configured.');
}

// Helper for the operator to set a password hash without storing the
// plaintext anywhere. Run from the editor: setPasswordHash('root', 'newPw').
function setPasswordHash(role, plaintext) {
  const key = role === 'root' ? PROP.rootPwHash : PROP.guestPwHash;
  props_().setProperty(key, hash_(plaintext));
  Logger.log('Updated ' + key);
}

// ── HASHING ────────────────────────────────────────────
// Legacy single-round SHA-256. Retained only so older `USERS_FALLBACK`
// entries (no salt field) continue to authenticate while operators rotate
// to the salted format.
function hash_(str) {
  const raw = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, str || '', Utilities.Charset.UTF_8
  );
  return raw.map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');
}

// Salted, iterated SHA-256. ~10k rounds is well under Apps Script's
// per-call CPU budget while making offline rainbow-table attacks infeasible.
const PW_ITERATIONS = 10000;
function hashPw_(plaintext, salt) {
  let acc = String(salt || '') + '|' + String(plaintext || '');
  for (let i = 0; i < PW_ITERATIONS; i++) {
    const raw = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256, acc, Utilities.Charset.UTF_8
    );
    acc = raw.map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');
  }
  return acc;
}

// Constant-time-ish hex string comparison. Apps Script lacks a true
// timing-safe primitive; this at least removes the short-circuit length
// shortcut that bare === would offer.
function constTimeEq_(a, b) {
  a = String(a || ''); b = String(b || '');
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Verify a plaintext password against a USERS entry. Supports both the
// new salted format and the legacy single-round SHA-256 entries so older
// USERS_FALLBACK records keep working until rotated.
function verifyUserPassword_(user, plaintext) {
  if (!user || !plaintext) return false;
  if (user.salt) return constTimeEq_(hashPw_(plaintext, user.salt), user.hash);
  // Legacy fallback: bare SHA-256 hash, no salt.
  return constTimeEq_(hash_(plaintext), user.hash);
}

// ── RATE LIMITING (failures only, per role, locked) ────
function recordLoginFail_(role) {
  withLock_(() => {
    const now = Date.now();
    const winMs = LOGIN_FAIL_WINDOW_MIN * 60 * 1000;
    const all   = JSON.parse(props_().getProperty(PROP.loginFails) || '{}');
    const list  = (all[role] || []).filter(ts => now - ts < winMs);
    list.push(now);
    all[role] = list;
    props_().setProperty(PROP.loginFails, JSON.stringify(all));
  });
}
function canAttemptLogin_(role) {
  const now = Date.now();
  const winMs = LOGIN_FAIL_WINDOW_MIN * 60 * 1000;
  const all  = JSON.parse(props_().getProperty(PROP.loginFails) || '{}');
  const list = (all[role] || []).filter(ts => now - ts < winMs);
  return list.length < LOGIN_FAIL_MAX;
}

// Atomic check-and-record. Prevents the read/check/write race between
// `canAttemptLogin_` and `recordLoginFail_` that lets parallel failed
// logins evade the limiter.
// Returns: { allowed: bool, remaining: number }.
function checkAndRecordLoginFail_(role) {
  return withLock_(() => {
    const now = Date.now();
    const winMs = LOGIN_FAIL_WINDOW_MIN * 60 * 1000;
    const all   = JSON.parse(props_().getProperty(PROP.loginFails) || '{}');
    const list  = (all[role] || []).filter(ts => now - ts < winMs);
    if (list.length >= LOGIN_FAIL_MAX) return { allowed: false, remaining: 0 };
    list.push(now);
    all[role] = list;
    props_().setProperty(PROP.loginFails, JSON.stringify(all));
    return { allowed: true, remaining: Math.max(0, LOGIN_FAIL_MAX - list.length) };
  });
}

// ── SESSIONS ───────────────────────────────────────────
function getSessions_()        { return JSON.parse(props_().getProperty(PROP.sessions) || '{}'); }
function setSessions_(sessions){ props_().setProperty(PROP.sessions, JSON.stringify(sessions)); }
function cleanupSessions_(sessions) {
  const now = Date.now();
  Object.keys(sessions).forEach(k => {
    const v = sessions[k];
    if (!v || typeof v !== 'object' || !v.exp || v.exp < now) delete sessions[k];
  });
}

// Public: schedule this once via a daily time-driven trigger.
function gcSessions() {
  withLock_(() => {
    const s = getSessions_();
    cleanupSessions_(s);
    setSessions_(s);
  });
}

function checkLogin(username, password) {
  const uname = String(username || '').trim();
  const rateKey = (uname || '_unknown').toLowerCase();

  // Generic error message - never differentiates between "unknown user",
  // "bad password" or "rate limited" so attackers can't enumerate accounts.
  const GENERIC_FAIL = { ok: false, error: 'Date de autentificare invalide.' };

  const user = findUser_(uname);
  const valid = user && verifyUserPassword_(user, password);

  if (!valid) {
    // Atomic check-and-record - locked together so parallel attempts
    // can't slip past the limit.
    const rl = checkAndRecordLoginFail_(rateKey);
    writeAuditLog({
      username: uname || '(empty)',
      action:   'LOGIN_FAIL',
      status:   rl.allowed ? 'FAIL' : 'BLOCKED',
      details:  rl.allowed ? 'invalid credentials' : 'rate-limited'
    });
    return GENERIC_FAIL;
  }

  // Successful login still has to respect the limit window for the rate key.
  if (!canAttemptLogin_(rateKey)) {
    return GENERIC_FAIL;
  }

  const token   = Utilities.getUuid();
  const expires = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  // Default to ['*'] (all clients) when a legacy USERS entry omits the
  // scope so existing setups keep working; new entries should set it.
  const clientIds = Array.isArray(user.clientIds) && user.clientIds.length
                    ? user.clientIds.slice() : ['*'];

  withLock_(() => {
    const sessions = getSessions_();
    sessions[token] = { exp: expires, role: user.role, username: user.username, clientIds: clientIds };
    cleanupSessions_(sessions);
    setSessions_(sessions);
  });

  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: user.username,
    role:     user.role,
    action:   'LOGIN',
    details:  'clientIds=' + JSON.stringify(clientIds)
  });
  return { ok: true, token, expires, role: user.role, username: user.username };
}

function validateToken(token) {
  if (!token) return false;
  const sessions = getSessions_();
  const entry = sessions[token];
  if (!entry || typeof entry !== 'object' || !entry.exp) return false;
  if (Date.now() > entry.exp) {
    withLock_(() => {
      const s = getSessions_();
      delete s[token];
      setSessions_(s);
    });
    return false;
  }
  return {
    ok: true,
    role: entry.role || 'root',
    username: entry.username || null,
    clientIds: Array.isArray(entry.clientIds) && entry.clientIds.length ? entry.clientIds.slice() : ['*']
  };
}

function logout(token) {
  if (!token) return { ok: true };
  // Resolve the session BEFORE deletion so the audit row still has the
  // username/role attached.
  let session = null;
  try { session = getSessions_()[token] || null; } catch (_) { /* ignore */ }
  withLock_(() => {
    const s = getSessions_();
    delete s[token];
    setSessions_(s);
  });
  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: (session && session.username) || '-',
    role:     (session && session.role) || '-',
    action:   'LOGOUT'
  });
  return { ok: true };
}

function requireAuth_(token) {
  const v = validateToken(token);
  if (!v) throw new Error('Sesiune expirată. Reîncărcați pagina.');
  return v;
}

// Authorize a session to act on a specific client. Sessions carry an
// explicit `clientIds` allowlist (or ['*'] for unrestricted); anything
// else throws. Wraps requireAuth_ so callers replace one helper call.
function requireClientAccess_(token, clientId) {
  const v = requireAuth_(token);
  const ids = v.clientIds || ['*'];
  if (ids.indexOf('*') >= 0) return v;
  const target = String(clientId || '').trim();
  if (!target || ids.indexOf(target) < 0) {
    throw new Error('Acces interzis pentru acest client.');
  }
  return v;
}

// ── DASHBOARD DATA ─────────────────────────────────────
function getDashboardData(filters, token, clientId, platform) {
  const v = requireClientAccess_(token, clientId);
  const _t0 = Date.now();

  const plat = normalizePlatform_(platform);
  // Content now comes from the shared portfolio tab, filtered by Page ID.
  const { client, header, rows } = getContentRows_(clientId, plat);
  // No header → the shared tab is empty; no rows → this client has no
  // content yet. Both render as a clean empty dashboard.
  if (!header.length || !rows.length) return Object.assign(emptyDashboardResponse_(), { platform: plat });

  const COL = buildColMap_(header);

  const dateStart = filters.dateStart ? atStartOfDay_(new Date(filters.dateStart)) : null;
  const dateEnd   = filters.dateEnd   ? atEndOfDay_(new Date(filters.dateEnd))     : null;
  const country   = filters.country  || 'Toate';
  const postType  = filters.postType || 'Toate';

  // Smart prior period: same length as current, immediately before. Skipped
  // if no current range. Both bounds are aligned to day boundaries so the
  // length matches `dateStart..dateEnd` exactly across DST transitions.
  let prevStart = null, prevEnd = null;
  if (dateStart && dateEnd) {
    const days = Math.round((dateEnd.getTime() - dateStart.getTime()) / 86400000) + 1;
    prevEnd   = atEndOfDay_(new Date(dateStart.getTime() - 86400000));
    prevStart = atStartOfDay_(new Date(prevEnd.getTime() - (days - 1) * 86400000));
  }

  const tz = Session.getScriptTimeZone();

  // Single pass over rows: build current/prev KPIs, byCountry, monthly chart, last-update,
  // post-type / by-hour / by-dow / reach distribution / best & worst post / cadence.
  const cur = blankKpis_();
  const prev = blankKpis_();
  const byCountry = {};
  const monthly = {};
  const monthlyPrev = {};                                   // same months as current, but prior-period values keyed by same yyyy-MM offset
  const byType = {};
  const byHour = new Array(7 * 24).fill(0).map(() => ({ count: 0, totalReach: 0 }));
  const byDow  = new Array(7).fill(0).map(() => ({ count: 0, totalReach: 0, totalEng: 0 }));
  const reachBuckets = [0, 0, 0, 0, 0];
  const hashtagAgg = {};                                    // hashtag(lowercase) → { display, count, totalReach, totalEng }
  let postsWithHashtag = 0;
  let bestPost = null, worstPost = null;
  let curPostCount = 0, prevPostCount = 0;
  const curDates = [];                                       // for cadence stats
  let maxDate = null;
  const filtered = [];

  rows.forEach(r => {
    const reachVal = Number(r[COL.reach]);
    if (!reachVal || isNaN(reachVal)) return;

    const rDate = r[COL.data] instanceof Date ? r[COL.data] :
                  (r[COL.data] ? new Date(r[COL.data]) : null);
    if (rDate && !isNaN(rDate.getTime()) && (!maxDate || rDate > maxDate)) maxDate = rDate;

    const matchesFilters =
      (!country  || country  === 'Toate' || r[COL.country] === country) &&
      (!postType || postType === 'Toate' || normalizePostType_(r[COL.tip]) === normalizePostType_(postType));

    if (matchesFilters && rDate &&
        (!dateStart || rDate >= dateStart) &&
        (!dateEnd   || rDate <= dateEnd)) {
      addToKpis_(cur, r, COL);
      filtered.push(r);
      curPostCount++;
      curDates.push(new Date(rDate));

      if (COL.country != null) {
        const c = r[COL.country] || 'Unknown';
        if (!byCountry[c]) byCountry[c] = blankKpis_();
        addToKpis_(byCountry[c], r, COL);
      }

      const mk = Utilities.formatDate(rDate, tz, 'yyyy-MM');
      if (!monthly[mk]) monthly[mk] = { reach: 0, views: 0 };
      monthly[mk].reach += Number(r[COL.reach]) || 0;
      monthly[mk].views += Number(r[COL.views]) || 0;

      // post-type aggregation
      if (COL.tip != null) {
        const t = normalizePostType_(r[COL.tip]) || 'Necunoscut';
        if (!byType[t]) byType[t] = { count: 0, totalReach: 0, totalEng: 0 };
        const eng = (Number(r[COL.reactions]) || 0) + (Number(r[COL.comments]) || 0) + (Number(r[COL.shares]) || 0);
        byType[t].count++;
        byType[t].totalReach += reachVal;
        byType[t].totalEng   += eng;
      }

      // day-of-week × hour heatmap + day-of-week summary. Bin in the
      // script's configured timezone explicitly - V8's default zone may
      // differ from Session.getScriptTimeZone() and skew the buckets.
      if (rDate && !isNaN(rDate.getTime())) {
        // 'u' returns 1..7 (Mon..Sun), map to 0..6 with Mon=0.
        const dow  = (parseInt(Utilities.formatDate(rDate, tz, 'u'), 10) - 1);
        const hour = parseInt(Utilities.formatDate(rDate, tz, 'H'), 10);
        const slot = byHour[dow * 24 + hour];
        slot.count++;
        slot.totalReach += reachVal;

        const eng = (Number(r[COL.reactions]) || 0) + (Number(r[COL.comments]) || 0) + (Number(r[COL.shares]) || 0);
        byDow[dow].count++;
        byDow[dow].totalReach += reachVal;
        byDow[dow].totalEng   += eng;
      }

      reachBuckets[reachBucketIdx_(reachVal)]++;

      // hashtag aggregation (from description column, if present)
      if (COL.descriere != null) {
        const hashtags = extractHashtags_(r[COL.descriere]);
        if (hashtags.length) {
          postsWithHashtag++;
          const eng = (Number(r[COL.reactions]) || 0) + (Number(r[COL.comments]) || 0) + (Number(r[COL.shares]) || 0);
          // Use a Set to count each hashtag once per post even if it appears multiple times.
          const seen = new Set();
          hashtags.forEach(h => {
            const key = h.toLowerCase();
            if (seen.has(key)) return;
            seen.add(key);
            if (!hashtagAgg[key]) hashtagAgg[key] = { display: h, count: 0, totalReach: 0, totalEng: 0 };
            hashtagAgg[key].count++;
            hashtagAgg[key].totalReach += reachVal;
            hashtagAgg[key].totalEng   += eng;
          });
        }
      }

      // best / worst post tracking
      const postSnapshot = () => buildPostSnapshot_(r, tz, COL);
      if (!bestPost  || reachVal > bestPost._reach)  bestPost  = Object.assign(postSnapshot(), { _reach: reachVal });
      if (!worstPost || reachVal < worstPost._reach) worstPost = Object.assign(postSnapshot(), { _reach: reachVal });
    }

    if (prevStart && prevEnd && matchesFilters && rDate && rDate >= prevStart && rDate <= prevEnd) {
      addToKpis_(prev, r, COL);
      prevPostCount++;
    }
  });

  // Cadence stats
  const cadence = computeCadence_(curDates, dateStart, dateEnd);

  // Summary narrative
  const summary = buildSummary_(cur, prev, curPostCount, prevPostCount, byType, prevStart, prevEnd, tz);

  // Strip trackers from best/worst payloads
  if (bestPost)  delete bestPost._reach;
  if (worstPost) delete worstPost._reach;
  if (bestPost && worstPost && curPostCount < 2) worstPost = null;   // a single post can't be both

  // Followers data is needed both for the response and to feed the audience
  // health computation. Compute once to avoid two reads of the fl tab.
  const fdData = getFollowersData_(filters, client, plat);

  const result = {
    kpis:       finalizeKpis_(cur),
    prevKpis:   finalizeKpis_(prev),
    prevPeriod: prevStart && prevEnd ? {
      start: Utilities.formatDate(prevStart, tz, 'dd/MM/yyyy'),
      end:   Utilities.formatDate(prevEnd,   tz, 'dd/MM/yyyy'),
      label: Utilities.formatDate(prevStart, tz, 'dd/MM/yyyy') + ' - ' + Utilities.formatDate(prevEnd, tz, 'dd/MM/yyyy')
    } : null,
    summary,
    bestPost,
    worstPost,
    cadence,
    byDow:      byDow.map((v, i) => ({
                  dow:      i,
                  count:    v.count,
                  avgReach: v.count > 0 ? Math.round(v.totalReach / v.count) : 0,
                  avgEr:    v.totalReach > 0 ? (v.totalEng / v.totalReach) * 100 : 0
                })),
    byCountry:  Object.entries(byCountry)
                  .map(([c, v]) => ({ country: c, ...finalizeKpis_(v) }))
                  .sort((a, b) => b.reach - a.reach),
    top10:      buildTop10_(filtered, tz, COL),
    top10Saves: buildTop10Saves_(filtered, tz, COL),
    byDuration: buildByDuration_(filtered, COL),
    chartData:  Object.entries(monthly)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([month, v]) => ({ month, reach: v.reach, views: v.views })),
    byType:     Object.entries(byType)
                  .map(([type, v]) => ({
                    type,
                    count:    v.count,
                    avgReach: Math.round(v.totalReach / v.count),
                    avgEr:    v.totalReach > 0 ? (v.totalEng / v.totalReach) * 100 : 0
                  }))
                  .sort((a, b) => b.avgReach - a.avgReach),
    byHour:     byHour.map((v, i) => ({
                  dow:      Math.floor(i / 24),
                  hour:     i % 24,
                  count:    v.count,
                  avgReach: v.count > 0 ? Math.round(v.totalReach / v.count) : 0
                })),
    engagementMix: {
      reactions:  cur.reactions,
      comments:   cur.comments,
      shares:     cur.shares,
      linkClicks: cur.linkClicks,
      saves:      cur.saves,
      follows:    cur.follows
    },
    reachBuckets: [
      { label: '<1k',     count: reachBuckets[0] },
      { label: '1k-5k',   count: reachBuckets[1] },
      { label: '5k-10k',  count: reachBuckets[2] },
      { label: '10k-25k', count: reachBuckets[3] },
      { label: '25k+',    count: reachBuckets[4] }
    ],
    reachStats: (function () {
      const arr = filtered.map(r => Number(r[COL.reach]) || 0).filter(v => v > 0).sort((a, b) => a - b);
      const n = arr.length;
      if (!n) return { n: 0, median: 0, avg: 0, p90: 0, max: 0, paretoShare: 0, paretoPosts: 0 };
      const sum = arr.reduce((s, v) => s + v, 0);
      const pick = q => arr[Math.min(n - 1, Math.max(0, Math.floor(q * n)))];
      // Pareto: how much of total reach comes from the top 20% of posts.
      const topN = Math.max(1, Math.ceil(n * 0.2));
      const topSum = arr.slice(n - topN).reduce((s, v) => s + v, 0);
      return {
        n,
        median:       pick(0.5),
        avg:          Math.round(sum / n),
        p90:          pick(0.9),
        max:          arr[n - 1],
        paretoShare:  sum > 0 ? Math.round(topSum / sum * 100) : 0,
        paretoPosts:  Math.round(topN / n * 100)
      };
    })(),
    topics: {
      totalPosts:        curPostCount,
      postsWithHashtag,
      uniqueHashtags:    Object.keys(hashtagAgg).length,
      topHashtags:       Object.values(hashtagAgg)
                           .map(v => ({
                             tag:      v.display,
                             count:    v.count,
                             avgReach: Math.round(v.totalReach / v.count),
                             avgEr:    v.totalReach > 0 ? (v.totalEng / v.totalReach) * 100 : 0
                           }))
                           .sort((a, b) => b.avgReach - a.avgReach)
                           .slice(0, 12)
    },
    followersData:   fdData,
    competitorsData: getCompetitorsData_(client, plat, filtered, COL, tz),
    audienceData:    getAudienceData_(client, plat, filters, cur, prev, prevStart, prevEnd, tz, fdData),
    platform: plat,
    countries:  COL.country != null ? uniqueList_(rows.map(r => r[COL.country]), ['Unknown', 'Country']) : ['Toate'],
    postTypes:  COL.tip     != null ? uniqueList_(rows.map(r => normalizePostType_(r[COL.tip])), ['Tip']) : ['Toate'],
    dbLastUpdate: maxDate ? Utilities.formatDate(maxDate, tz, 'dd/MM/yyyy') : ''
  };
  const extraFilters = [];
  if (filters && filters.country  && filters.country  !== 'Toate') extraFilters.push('country=' + filters.country);
  if (filters && filters.postType && filters.postType !== 'Toate') extraFilters.push('postType=' + filters.postType);
  if (filters && filters.trigger) extraFilters.push('trigger=' + filters.trigger);
  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   'DASHBOARD_FETCH',
    client:   clientId,
    platform: plat,
    tabs:     contentDbTab_(plat),
    period:   (filters && filters.dateStart ? filters.dateStart : 'alltime') + '..' + (filters && filters.dateEnd ? filters.dateEnd : ''),
    details:  'rows=' + rows.length + ' filtered=' + filtered.length + ' dur=' + (Date.now() - _t0) + 'ms' +
              (extraFilters.length ? ' ' + extraFilters.join(' ') : '')
  });
  return result;
}

function buildPostSnapshot_(r, tz, COL) {
  const reach = Number(r[COL.reach]) || 0;
  const reactions = Number(r[COL.reactions]) || 0;
  const comments  = Number(r[COL.comments])  || 0;
  const shares    = Number(r[COL.shares])    || 0;
  const saves     = COL.saves    != null ? (Number(r[COL.saves])    || 0) : 0;
  const follows   = COL.follows  != null ? (Number(r[COL.follows])  || 0) : 0;
  const duration  = COL.duration != null ? (Number(r[COL.duration]) || 0) : 0;
  const desc = String(r[COL.descriere] || '');
  // Engagement rate includes saves when present (Instagram); falls back to
  // reactions+comments+shares otherwise (Facebook).
  const engNum = reactions + comments + shares + saves;
  return {
    pagina:    String(r[COL.pagina]  || ''),
    data:      r[COL.data] ? Utilities.formatDate(new Date(r[COL.data]), tz, 'dd/MM/yyyy HH:mm') : '',
    type:      COL.tip != null ? normalizePostType_(r[COL.tip]) : '',
    descriere: desc.length > 160 ? desc.substring(0, 160) + '…' : desc,
    reach,
    views:      Number(r[COL.views])      || 0,
    reactions,
    comments,
    shares,
    saves,
    follows,
    duration,
    linkClicks: COL.linkClicks != null ? (Number(r[COL.linkClicks]) || 0) : 0,
    link:       String(r[COL.link] || ''),
    engagementRate: reach > 0 ? (engNum / reach) * 100 : 0
  };
}

function computeCadence_(dates, dateStart, dateEnd) {
  if (!dates.length) {
    return { posts: 0, daysCovered: 0, postsPerWeek: 0, longestGapDays: 0, consistencyScore: 0, grade: '-' };
  }
  const sorted = dates.slice().sort((a, b) => a - b);
  const periodStart = dateStart || sorted[0];
  const periodEnd   = dateEnd   || sorted[sorted.length - 1];
  const daysCovered = Math.max(1, Math.round((periodEnd - periodStart) / 86400000) + 1);
  const postsPerWeek = +(dates.length / daysCovered * 7).toFixed(1);

  // gaps between consecutive posts (days)
  const gaps = [];
  for (let i = 1; i < sorted.length; i++) {
    gaps.push(Math.round((sorted[i] - sorted[i - 1]) / 86400000));
  }
  // Include the lead/trail gaps relative to selected period for honest "longest gap"
  if (dateStart) gaps.unshift(Math.round((sorted[0] - dateStart) / 86400000));
  if (dateEnd)   gaps.push(Math.round((dateEnd - sorted[sorted.length - 1]) / 86400000));

  const longestGapDays = gaps.length ? Math.max.apply(null, gaps) : 0;

  // Consistency: lower stdev of gaps + reasonable cadence → higher score
  let consistencyScore = 0;
  if (gaps.length >= 2) {
    const mean = gaps.reduce((s, g) => s + g, 0) / gaps.length;
    const variance = gaps.reduce((s, g) => s + (g - mean) * (g - mean), 0) / gaps.length;
    const std = Math.sqrt(variance);
    // normalize: cv = std/mean; lower cv = better. score = max(0, 100 - cv*60)
    const cv = mean > 0 ? std / mean : 1;
    consistencyScore = Math.max(0, Math.min(100, Math.round(100 - cv * 60)));
  } else if (gaps.length === 1) {
    consistencyScore = 60;
  }

  const grade =
    consistencyScore >= 85 ? 'A' :
    consistencyScore >= 70 ? 'B' :
    consistencyScore >= 50 ? 'C' :
    consistencyScore >= 30 ? 'D' : 'F';

  return { posts: dates.length, daysCovered, postsPerWeek, longestGapDays, consistencyScore, grade };
}

function buildSummary_(cur, prev, curN, prevN, byType, prevStart, prevEnd, tz) {
  const pct = (a, b) => b > 0 ? Math.round((a - b) / b * 100) : null;
  const topType = Object.entries(byType)
    .map(([type, v]) => ({ type, avgReach: v.count > 0 ? v.totalReach / v.count : 0 }))
    .sort((a, b) => b.avgReach - a.avgReach)[0];
  const engNum     = cur.reactions + cur.comments + cur.shares + (cur.saves || 0);
  const er         = cur.reach > 0 ? (engNum / cur.reach) * 100 : 0;
  const savesRate  = cur.reach > 0 ? ((cur.saves   || 0) / cur.reach) * 100 : 0;
  const followsRate= cur.reach > 0 ? ((cur.follows || 0) / cur.reach) * 100 : 0;
  return {
    posts:           curN,
    postsDelta:      prevStart ? pct(curN, prevN) : null,
    reach:           cur.reach,
    reachDelta:      prevStart ? pct(cur.reach, prev.reach) : null,
    views:           cur.views,
    viewsDelta:      prevStart ? pct(cur.views, prev.views) : null,
    engagementRate:  er,
    savesRate,
    followsRate,
    saves:           cur.saves   || 0,
    follows:         cur.follows || 0,
    savesDelta:      prevStart ? pct(cur.saves   || 0, prev.saves   || 0) : null,
    followsDelta:    prevStart ? pct(cur.follows || 0, prev.follows || 0) : null,
    topType:         topType ? { type: topType.type, avgReach: Math.round(topType.avgReach) } : null
  };
}

// Extract hashtags from a free-text post description.
// Matches "#" followed by Latin letters (incl Romanian diacritics), digits and underscores.
// Strips a trailing punctuation. Returns the original case (we'll lowercase only for grouping).
function extractHashtags_(text) {
  if (!text) return [];
  const s = String(text);
  const matches = s.match(/#[A-Za-z0-9_À-ſ]+/g);
  if (!matches) return [];
  return matches
    .map(t => t.replace(/[.,;:!?)\]]+$/, ''))
    .filter(t => t.length > 1 && t.length <= 60);
}

function reachBucketIdx_(r) {
  if (r < 1000)  return 0;
  if (r < 5000)  return 1;
  if (r < 10000) return 2;
  if (r < 25000) return 3;
  return 4;
}

function blankKpis_() {
  return { reach: 0, views: 0, reactions: 0, comments: 0, shares: 0, linkClicks: 0, saves: 0, follows: 0 };
}
function addToKpis_(k, r, COL) {
  k.reach      += Number(r[COL.reach])      || 0;
  k.views      += Number(r[COL.views])      || 0;
  k.reactions  += Number(r[COL.reactions])  || 0;
  k.comments   += Number(r[COL.comments])   || 0;
  k.shares     += Number(r[COL.shares])     || 0;
  k.linkClicks += COL.linkClicks != null ? (Number(r[COL.linkClicks]) || 0) : 0;
  k.saves      += COL.saves      != null ? (Number(r[COL.saves])      || 0) : 0;
  k.follows    += COL.follows    != null ? (Number(r[COL.follows])    || 0) : 0;
}
function finalizeKpis_(k) {
  const er          = k.reach > 0 ? ((k.reactions + k.comments + k.shares + (k.saves || 0)) / k.reach) * 100 : 0;
  const savesRate   = k.reach > 0 ? ((k.saves   || 0) / k.reach) * 100 : 0;
  const followsRate = k.reach > 0 ? ((k.follows || 0) / k.reach) * 100 : 0;
  return Object.assign({}, k, { engagementRate: er, savesRate, followsRate });
}
function atStartOfDay_(d) { d.setHours(0,0,0,0); return d; }
function atEndOfDay_(d)   { d.setHours(23,59,59,999); return d; }

function emptyDashboardResponse_() {
  return {
    kpis: blankKpis_(), prevKpis: blankKpis_(),
    prevPeriod: null,
    summary: { posts: 0, postsDelta: null, reach: 0, reachDelta: null, views: 0, viewsDelta: null, engagementRate: 0, topType: null },
    bestPost: null, worstPost: null,
    cadence: { posts: 0, daysCovered: 0, postsPerWeek: 0, longestGapDays: 0, consistencyScore: 0, grade: '-' },
    byDow: new Array(7).fill(0).map((_, i) => ({ dow: i, count: 0, avgReach: 0, avgEr: 0 })),
    byCountry: [], top10: [], top10Saves: [], byDuration: [], chartData: [],
    byType: [],
    byHour: new Array(7 * 24).fill(0).map((_, i) => ({ dow: Math.floor(i / 24), hour: i % 24, count: 0, avgReach: 0 })),
    engagementMix: { reactions: 0, comments: 0, shares: 0, linkClicks: 0, saves: 0, follows: 0 },
    reachBuckets: [
      { label: '<1k', count: 0 }, { label: '1k-5k', count: 0 },
      { label: '5k-10k', count: 0 }, { label: '10k-25k', count: 0 },
      { label: '25k+', count: 0 }
    ],
    reachStats: { n: 0, median: 0, avg: 0, p90: 0, max: 0, paretoShare: 0, paretoPosts: 0 },
    topics: { totalPosts: 0, postsWithHashtag: 0, uniqueHashtags: 0, topHashtags: [] },
    followersData:   emptyFollowers_(),
    competitorsData: emptyCompetitors_(),
    audienceData:    emptyAudience_(),
    countries: ['Toate'], postTypes: ['Toate'],
    dbLastUpdate: ''
  };
}

function buildTop10_(rows, tz, COL) {
  return [...rows]
    .sort((a, b) => (Number(b[COL.reach]) || 0) - (Number(a[COL.reach]) || 0))
    .slice(0, 10)
    .map(r => {
      const reach = Number(r[COL.reach]) || 0;
      const reactions = Number(r[COL.reactions]) || 0;
      const comments  = Number(r[COL.comments])  || 0;
      const shares    = Number(r[COL.shares])    || 0;
      const desc = String(r[COL.descriere] || '');
      return {
        pagina:    String(r[COL.pagina]  || ''),
        data:      r[COL.data] ? Utilities.formatDate(new Date(r[COL.data]), tz, 'dd/MM/yyyy') : '',
        country:   String(r[COL.country] || ''),
        descriere: desc.length > 80 ? desc.substring(0, 80) + '...' : desc,
        reach,
        views:      Number(r[COL.views])      || 0,
        linkClicks: Number(r[COL.linkClicks]) || 0,
        link:       String(r[COL.link] || ''),
        engagementRate: reach > 0 ? ((reactions + comments + shares) / reach) * 100 : 0
      };
    });
}

// Top 10 by Saves - Instagram-relevant ranking. Returns empty list when
// the saves column is absent (e.g. Facebook qr tab) so the frontend can
// just hide the panel.
function buildTop10Saves_(rows, tz, COL) {
  if (COL.saves == null) return [];
  return [...rows]
    .filter(r => (Number(r[COL.saves]) || 0) > 0)
    .sort((a, b) => (Number(b[COL.saves]) || 0) - (Number(a[COL.saves]) || 0))
    .slice(0, 10)
    .map(r => {
      const reach = Number(r[COL.reach]) || 0;
      const saves = Number(r[COL.saves]) || 0;
      const desc  = String(r[COL.descriere] || '');
      return {
        pagina:    String(r[COL.pagina]  || ''),
        data:      r[COL.data] ? Utilities.formatDate(new Date(r[COL.data]), tz, 'dd/MM/yyyy') : '',
        type:      COL.tip != null ? normalizePostType_(r[COL.tip]) : '',
        descriere: desc.length > 80 ? desc.substring(0, 80) + '...' : desc,
        reach,
        views:     Number(r[COL.views]) || 0,
        saves,
        savesRate: reach > 0 ? (saves / reach) * 100 : 0,
        link:      String(r[COL.link] || '')
      };
    });
}

// Reels duration buckets - only meaningful for Instagram (Duration column
// only exists on the IG qr). Returns [] when the column is absent.
function buildByDuration_(rows, COL) {
  if (COL.duration == null) return [];
  const buckets = [
    { label: '<15s',   min: 0,   max: 15  },
    { label: '15-30s', min: 15,  max: 30  },
    { label: '30-60s', min: 30,  max: 60  },
    { label: '60-90s', min: 60,  max: 90  },
    { label: '90s+',   min: 90,  max: Infinity }
  ].map(b => Object.assign(b, { count: 0, totalReach: 0, totalEng: 0, totalSaves: 0 }));
  rows.forEach(r => {
    const dur = Number(r[COL.duration]) || 0;
    if (dur <= 0) return;  // skip non-Reel posts (Image/Carousel report duration 0)
    const b = buckets.find(b => dur >= b.min && dur < b.max);
    if (!b) return;
    const reach     = Number(r[COL.reach])     || 0;
    const reactions = Number(r[COL.reactions]) || 0;
    const comments  = Number(r[COL.comments])  || 0;
    const shares    = Number(r[COL.shares])    || 0;
    const saves     = COL.saves != null ? (Number(r[COL.saves]) || 0) : 0;
    b.count++;
    b.totalReach += reach;
    b.totalEng   += reactions + comments + shares + saves;
    b.totalSaves += saves;
  });
  return buckets.map(b => ({
    label:     b.label,
    count:     b.count,
    avgReach:  b.count > 0 ? Math.round(b.totalReach / b.count) : 0,
    avgEr:     b.totalReach > 0 ? (b.totalEng / b.totalReach) * 100 : 0,
    savesRate: b.totalReach > 0 ? (b.totalSaves / b.totalReach) * 100 : 0
  }));
}

function uniqueList_(values, exclude) {
  const skip = new Set(exclude || []);
  const cleaned = values
    .map(v => (v == null ? '' : v).toString().trim())
    .filter(v => v && !skip.has(v));
  const unique = ['Toate', ...new Set(cleaned)];
  return unique.sort((a, b) =>
    a === 'Toate' ? -1 : b === 'Toate' ? 1 : a.localeCompare(b)
  );
}

// ── FOLLOWERS (RAW_IMPORT) ─────────────────────────────
// Layout: row1 sep=|Country|sep=|Country2…  row3 Date|Primary|Date|Primary…  row4+ data.
function getFollowersData_(filters, client, platform) {
  try {
    const plat   = normalizePlatform_(platform);
    // Data source: the per-client <slug>-<platform>-fl tab if present,
    // otherwise the client's follower block in the shared audience tab.
    let matrix, lastRow, lastCol;
    const sheet = clientTab_(client, TAB_SUFFIX[plat].followers);
    if (sheet && sheet.getLastRow() >= 2 && sheet.getLastColumn() >= 1) {
      lastRow = sheet.getLastRow();
      lastCol = sheet.getLastColumn();
      matrix  = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    } else {
      const shared = getSharedClientBlocks_(client, plat);
      if (shared.followerMatrix && shared.followerMatrix.length >= 2) {
        matrix  = shared.followerMatrix;
        lastRow = matrix.length;
        lastCol = matrix.reduce((m, r) => Math.max(m, r.length), 0);
      } else {
        return emptyFollowers_();
      }
    }

    // Demographics live alongside (or instead of) the daily-growth blocks.
    const demographics = parseDemographics_(matrix, lastRow, lastCol);

    const dateStart = filters && filters.dateStart ? atStartOfDay_(new Date(filters.dateStart)) : null;
    const dateEnd   = filters && filters.dateEnd   ? atEndOfDay_(new Date(filters.dateEnd))     : null;
    const countryFilter = (filters && filters.country && filters.country !== 'Toate') ? filters.country : null;

    const HEADER_ROW = 2;     // 0-based → row 3 in sheet
    const DATA_START = 3;     // 0-based → row 4 in sheet

    const empty = emptyFollowers_();
    if (lastCol < 2 || lastRow < 4) return Object.assign(empty, { demographics });

    const tz = Session.getScriptTimeZone();

    const dateCols = [];
    for (let c = 0; c < lastCol - 1; c++) {
      const h  = String(matrix[HEADER_ROW][c]   || '').trim().toLowerCase();
      const h2 = String(matrix[HEADER_ROW][c+1] || '').trim().toLowerCase();
      if ((h === 'date' || h === 'data') && h2 === 'primary') {
        dateCols.push({ dateCol: c, primaryCol: c + 1 });
      }
    }

    const countries = [];
    for (let col = 0; col < lastCol; col++) {
      if (String(matrix[0][col] || '').trim().toLowerCase() !== 'sep=') continue;
      const name = String(matrix[0][col + 1] || '').trim();
      if (!name || name.toLowerCase() === 'sep=') continue;
      if (countryFilter && countryFilter !== name) continue;
      const pair = dateCols.find(p => p.dateCol === col || p.dateCol === col + 1) ||
                   dateCols.find(p => p.dateCol >= col && p.dateCol <= col + 3);
      if (!pair) continue;
      countries.push({ name, dateCol: pair.dateCol, primaryCol: pair.primaryCol });
    }

    // Single-block fallback: Meta's per-page export skips the country marker
    // and just has "sep=" on row 1, a section label on row 2 ("Facebook
    // follows"), the Date|Primary header on row 3 and data below. Treat that
    // as the global feed (fd.all) with no country breakdown.
    if (!countries.length) {
      if (!dateCols.length) return Object.assign(empty, { demographics });
      const pair  = dateCols[0];
      const daily = {};
      let rawCount = 0;
      for (let r = DATA_START; r < lastRow; r++) {
        const d = parseFollowersDate_(matrix[r][pair.dateCol]);
        if (!d) continue;
        rawCount++;
        if (dateStart && d < dateStart) continue;
        if (dateEnd   && d > dateEnd)   continue;
        const key = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
        daily[key] = (daily[key] || 0) + (parseInt(matrix[r][pair.primaryCol], 10) || 0);
      }
      const sortedDates  = Object.keys(daily).sort();
      const dailyValues  = sortedDates.map(d => ({ date: d, value: daily[d] }));
      const total        = dailyValues.reduce((s, v) => s + v.value, 0);
      const prevTotal    = computePrevFollowers_(matrix, pair, dateStart, dateEnd, DATA_START, lastRow);
      return {
        countries: [],
        all: {
          dailyValues,
          total,
          avgPerDay:   dailyValues.length ? Math.round(total / dailyValues.length) : 0,
          prevTotal,
          prevDiff:    total - prevTotal,
          prevPct:     prevTotal > 0 ? Math.round((total - prevTotal) / prevTotal * 100) : null,
          rawCount
        },
        demographics
      };
    }

    const perCountryDaily = {};
    let rawCount = 0;

    countries.forEach(ct => {
      const daily = {};
      for (let r = DATA_START; r < lastRow; r++) {
        const d = parseFollowersDate_(matrix[r][ct.dateCol]);
        if (!d) continue;
        rawCount++;
        if (dateStart && d < dateStart) continue;
        if (dateEnd   && d > dateEnd)   continue;
        const key = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
        daily[key] = (daily[key] || 0) + (parseInt(matrix[r][ct.primaryCol], 10) || 0);
      }
      perCountryDaily[ct.name] = daily;
    });

    const allDates = new Set();
    Object.values(perCountryDaily).forEach(dm => Object.keys(dm).forEach(d => allDates.add(d)));
    const sortedDates = Array.from(allDates).sort();

    const aggDaily = {};
    sortedDates.forEach(d => {
      aggDaily[d] = 0;
      Object.values(perCountryDaily).forEach(dm => { aggDaily[d] += dm[d] || 0; });
    });

    const countriesResult = countries.map(ct => {
      const dm = perCountryDaily[ct.name];
      const dates = Object.keys(dm).sort();
      const dailyValues = dates.map(d => ({ date: d, value: dm[d] }));
      const total = dailyValues.reduce((s, v) => s + v.value, 0);
      const avgPerDay = dailyValues.length ? Math.round(total / dailyValues.length) : 0;
      const prevTotal = computePrevFollowers_(matrix, ct, dateStart, dateEnd, DATA_START, lastRow);
      return {
        name: ct.name, dailyValues, total, avgPerDay,
        prevTotal,
        prevDiff: total - prevTotal,
        prevPct:  prevTotal > 0 ? Math.round((total - prevTotal) / prevTotal * 100) : null
      };
    });

    const allDailyValues = sortedDates.map(d => ({ date: d, value: aggDaily[d] }));
    const allTotal = allDailyValues.reduce((s, v) => s + v.value, 0);
    const allPrev  = countriesResult.reduce((s, c) => s + c.prevTotal, 0);

    return {
      countries: countriesResult,
      all: {
        dailyValues: allDailyValues,
        total:       allTotal,
        avgPerDay:   allDailyValues.length ? Math.round(allTotal / allDailyValues.length) : 0,
        prevTotal:   allPrev,
        prevDiff:    allTotal - allPrev,
        prevPct:     allPrev > 0 ? Math.round((allTotal - allPrev) / allPrev * 100) : null,
        rawCount
      },
      demographics
    };
  } catch (e) {
    Logger.log('getFollowersData_ error: ' + e.message + '\n' + e.stack);
    return emptyFollowers_();
  }
}

function parseFollowersDate_(v) {
  if (v == null || v === '') return null;
  let d;
  if (v instanceof Date) {
    d = new Date(v);
  } else {
    const s = String(v).trim().substring(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
    d = new Date(s);
  }
  if (!d || isNaN(d.getTime())) return null;
  d.setHours(0, 0, 0, 0);
  return d;
}

// ── COMPETITORS (manual biweekly snapshots) ─────────────
// Tab layout: <slug>-<platform>-competitors. Header row in row 1 with
// columns (any order, case-insensitive):
//   Date | Competitor | Handle | Followers | Posts | Avg Likes
//   | Avg Comments | Avg Shares | Notes
// Each row is one biweekly snapshot for one competitor. The operator
// just appends rows; the dashboard reads the whole tab and groups by
// competitor name.
function emptyCompetitors_() {
  return { configured: false, snapshots: [], competitors: [], self: null };
}

function getCompetitorsData_(client, platform, filteredRows, COL, tz) {
  try {
    const plat  = normalizePlatform_(platform);
    const sheet = clientTab_(client, TAB_SUFFIX[plat].competitors);
    // Mutable: when the operator adds a "self" row in the competitors tab
    // we merge the manually-entered followers/Δ into this object below.
    let self = buildCompetitorSelf_(filteredRows, COL, tz, client);
    if (!sheet) return Object.assign(emptyCompetitors_(), { self });

    const lastCol = sheet.getLastColumn();
    const lastRow = sheet.getLastRow();
    if (lastCol < 2 || lastRow < 2) return Object.assign(emptyCompetitors_(), { self });

    const matrix = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    const header = matrix[0].map(h => String(h == null ? '' : h).trim().toLowerCase());
    const idx = name => {
      const aliases = COMP_HEADER_ALIASES[name] || [name];
      for (const a of aliases) {
        const i = header.indexOf(a);
        if (i >= 0) return i;
      }
      return -1;
    };
    const cDate   = idx('date');
    const cName   = idx('competitor');
    const cHandle = idx('handle');
    const cFoll   = idx('followers');
    const cPosts  = idx('posts');
    const cNewF   = idx('new follows');
    const cNotes  = idx('notes');
    if (cDate < 0 || cName < 0) {
      return Object.assign(emptyCompetitors_(), { configured: true, self, error: 'Tab-ul competitors trebuie să conțină măcar coloanele Date și Competitor.' });
    }

    const snapshots = [];
    for (let r = 1; r < lastRow; r++) {
      const row  = matrix[r];
      const name = String(row[cName] || '').trim();
      if (!name) continue;
      const dRaw = row[cDate];
      const d    = dRaw instanceof Date ? dRaw : (dRaw ? new Date(dRaw) : null);
      if (!d || isNaN(d.getTime())) continue;
      snapshots.push({
        date:        Utilities.formatDate(d, tz, 'yyyy-MM-dd'),
        dateLabel:   Utilities.formatDate(d, tz, 'dd/MM/yyyy'),
        competitor:  name,
        handle:      cHandle >= 0 ? String(row[cHandle] || '').trim() : '',
        followers:   cFoll   >= 0 ? Number(row[cFoll])   || 0 : 0,
        posts:       cPosts  >= 0 ? Number(row[cPosts])  || 0 : 0,
        newFollows:  cNewF   >= 0 ? Number(row[cNewF])   || 0 : 0,
        notes:       cNotes  >= 0 ? String(row[cNotes] || '') : ''
      });
    }
    // Sort chronologically so the trend chart joins points in order.
    snapshots.sort((a, b) => a.date.localeCompare(b.date));

    // Group by competitor, expose the latest snapshot + the prior snapshot.
    const byName = {};
    snapshots.forEach(s => { (byName[s.competitor] = byName[s.competitor] || []).push(s); });
    let competitors = Object.keys(byName).sort().map(name => {
      const series = byName[name];
      const latest = series[series.length - 1];
      const prev   = series.length > 1 ? series[series.length - 2] : null;
      // Posts/week derived from the actual gap between the two latest
      // snapshots (in days) rather than assuming a fixed 14-day cadence.
      // Falls back to 14 days when only one snapshot exists.
      let spanDays = 14;
      if (prev) {
        const dPrev = new Date(prev.date), dCur = new Date(latest.date);
        const diff = Math.round((dCur - dPrev) / 86400000);
        if (diff >= 1) spanDays = diff;
      }
      const postsPerWeek = Math.round((latest.posts || 0) / spanDays * 7 * 10) / 10;
      const followersDelta = prev ? (latest.followers - prev.followers) : null;
      return {
        name,
        handle:       latest.handle,
        snapshots:    series,
        latest,
        followers:    latest.followers,
        followersDelta,
        followersPct: prev && prev.followers > 0 ? Math.round((latest.followers - prev.followers) / prev.followers * 1000) / 10 : null,
        newFollows:   latest.newFollows || 0,
        postsPerWeek
      };
    });

    // If the operator added a row with the client's own name in the
    // competitors tab, treat it as the "self" snapshot - merge auto-derived
    // posts/week with manually-entered followers + new-follows numbers so
    // the self card has the same shape as competitor cards.
    const clientNameLc = String(client.name || '').toLowerCase();
    const selfTabIdx   = clientNameLc ? competitors.findIndex(c => c.name.toLowerCase() === clientNameLc) : -1;
    if (selfTabIdx >= 0) {
      const sTab = competitors[selfTabIdx];
      self = Object.assign({}, self, {
        followers:      sTab.followers,
        followersDelta: sTab.followersDelta,
        followersPct:   sTab.followersPct,
        newFollows:     sTab.newFollows,
        snapshots:      sTab.snapshots
      });
      competitors.splice(selfTabIdx, 1);
    }

    return { configured: true, snapshots, competitors, self };
  } catch (e) {
    Logger.log('getCompetitorsData_ error: ' + e.message + '\n' + e.stack);
    return Object.assign(emptyCompetitors_(), { error: e.message });
  }
}

// Derive the client's own biweekly snapshot from the qr tab so the
// comparison cards never lag behind. Uses the last 14 days from the
// most recent date in `filteredRows` (or "now" if filtering yielded
// nothing).
function buildCompetitorSelf_(filteredRows, COL, tz, client) {
  if (!filteredRows || !filteredRows.length || !COL) {
    return { name: client.name, posts: 0, avgLikes: 0, avgComments: 0, avgShares: 0, engagementPerPost: 0, er: 0, postsPerWeek: 0, followers: 0 };
  }
  // Most recent date in the filtered set.
  let maxDate = null;
  filteredRows.forEach(r => {
    const d = r[COL.data] instanceof Date ? r[COL.data] : (r[COL.data] ? new Date(r[COL.data]) : null);
    if (d && !isNaN(d.getTime()) && (!maxDate || d > maxDate)) maxDate = d;
  });
  if (!maxDate) maxDate = new Date();
  const lower = new Date(maxDate.getTime() - 14 * 24 * 60 * 60 * 1000);
  let posts = 0, reach = 0, likes = 0, comments = 0, shares = 0;
  filteredRows.forEach(r => {
    const d = r[COL.data] instanceof Date ? r[COL.data] : (r[COL.data] ? new Date(r[COL.data]) : null);
    if (!d || d < lower || d > maxDate) return;
    posts++;
    reach    += Number(r[COL.reach])     || 0;
    likes    += Number(r[COL.reactions]) || 0;
    comments += Number(r[COL.comments])  || 0;
    shares   += Number(r[COL.shares])    || 0;
  });
  const avgLikes    = posts > 0 ? Math.round(likes    / posts) : 0;
  const avgComments = posts > 0 ? Math.round(comments / posts) : 0;
  const avgShares   = posts > 0 ? Math.round(shares   / posts) : 0;
  const engPerPost  = avgLikes + avgComments + avgShares;
  // ER proxy on the self side uses reach (we have it). This is the *real*
  // ER - the competitor proxy uses engagement/followers because we don't
  // have their reach.
  const er          = reach > 0 ? ((likes + comments + shares) / reach) * 100 : 0;
  return {
    name:        client.name,
    posts,
    avgLikes,
    avgComments,
    avgShares,
    engagementPerPost: engPerPost,
    er,
    postsPerWeek:      posts / 2,
    followers:         0,                       // we don't surface this on self for now
    selfPeriod:        Utilities.formatDate(lower, tz, 'dd/MM/yyyy') + ' - ' + Utilities.formatDate(maxDate, tz, 'dd/MM/yyyy')
  };
}

const COMP_HEADER_ALIASES = {
  'date':         ['date', 'data', 'snapshot date'],
  'competitor':   ['competitor', 'name', 'brand'],
  'handle':       ['handle', '@', 'username', 'url'],
  'followers':    ['followers', 'urmaritori', 'urmăritori'],
  'posts':        ['posts', 'postari', 'postări', 'posts (14d)'],
  'avg likes':    ['avg likes', 'likes', 'reactions', 'avg reactions'],
  'avg comments': ['avg comments', 'comments'],
  'avg shares':   ['avg shares', 'shares', 'reshares'],
  'avg saves':    ['avg saves', 'saves'],
  'new follows':  ['new follows', 'new followers', 'follows new', 'follows (14d)'],
  'notes':        ['notes', 'note', 'observatii', 'observații']
};

// Public, token-gated: append one competitor snapshot row to the
// <slug>-<platform>-competitors tab. Creates the tab + header row if it
// doesn't exist yet so the operator can start using the dashboard form
// without any spreadsheet setup.
function addCompetitorSnapshot(token, clientId, platform, payload) {
  const _authV = requireClientAccess_(token, clientId);
  const plat = normalizePlatform_(platform);
  const c    = findClient_(clientId);
  if (!c) throw new Error('Client necunoscut: ' + clientId);
  if (!payload || typeof payload !== 'object') throw new Error('Payload invalid.');
  const name = String(payload.competitor || '').trim();
  if (!name) throw new Error('Numele competitorului este obligatoriu.');

  let date = payload.date ? new Date(payload.date) : new Date();
  if (isNaN(date.getTime())) date = new Date();

  const tabName = c.slug + TAB_SUFFIX[plat].competitors;
  const ss      = getMainSs_();
  Logger.log('addCompetitorSnapshot → client=' + clientId + ' plat=' + plat + ' tab=' + tabName + ' payload=' + JSON.stringify(payload));

  return withLock_(function () {
    let sheet = ss.getSheetByName(tabName);
    if (!sheet) {
      sheet = ss.insertSheet(tabName);
      sheet.getRange(1, 1, 1, 7).setValues([['Date', 'Competitor', 'Handle', 'Followers', 'Posts', 'New Follows', 'Notes']]);
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, 7).setFontWeight('bold');
    }
    // Read the existing header row so we can place each value in the
    // operator's actual column. This survives older tabs that still
    // carry the legacy "Avg Likes/Comments/Shares" columns alongside
    // the current schema - new rows land in the right columns instead
    // of bleeding into the wrong ones.
    const lastCol = Math.max(sheet.getLastColumn(), 7);
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0]
                      .map(h => String(h == null ? '' : h).trim().toLowerCase());
    function findCol(logicalKey) {
      const aliases = COMP_HEADER_ALIASES[logicalKey] || [logicalKey];
      for (const a of aliases) {
        const i = headers.indexOf(a);
        if (i >= 0) return i;
      }
      return -1;
    }
    const payloadByKey = {
      'date':        date,
      'competitor':  cellEscape_(name),
      'handle':      cellEscape_(String(payload.handle  || '').trim()),
      'followers':   Number(payload.followers)  || 0,
      'posts':       Number(payload.posts)      || 0,
      'new follows': Number(payload.newFollows) || 0,
      'notes':       cellEscape_(String(payload.notes   || '').trim())
    };
    const row = new Array(headers.length).fill('');
    Object.keys(payloadByKey).forEach(k => {
      const i = findCol(k);
      if (i >= 0) row[i] = payloadByKey[k];
    });
    sheet.appendRow(row);
    Logger.log('addCompetitorSnapshot → appended to "' + tabName + '" row=' + JSON.stringify(row));
    writeAuditLog({
      session:  sessionFingerprint_(token),
      username: _authV.username,
      role:     _authV.role,
      action:   'COMP_ADD',
      client:   clientId,
      platform: plat,
      tabs:     tabName,
      details:  'competitor=' + name + ' followers=' + (Number(payload.followers)||0)
    });
    return { ok: true, tab: tabName, rowCount: sheet.getLastRow() };
  });
}

function emptyFollowers_() {
  return {
    countries: [],
    all: { dailyValues: [], total: 0, avgPerDay: 0, prevTotal: 0, prevDiff: 0, prevPct: null },
    demographics: null
  };
}

// ── AUDIENCE (health KPIs + demographics) ──────────────
// Reads the dedicated <slug>-<plat>-audience tab if it exists (Meta
// "Audience demographics" export pasted as-is). Falls back to demographics
// embedded in the fl tab so older setups keep working. Health KPIs are
// derived from the same period the dashboard is filtered on, plus the
// previous period for MoM growth.
function emptyAudience_() {
  return {
    configured:    false,
    demographics:  null,
    demographicsSource: null,
    organicPaid:   null,
    health: {
      totalFollowers:       null,
      totalFollowersSource: null,
      netGrowth:            0,
      netGrowthPrev:        0,
      netGrowthDelta:       null,
      momGrowthPct:         null,
      avgPerDay:            0,
      erPerFollower:        null,
      qualityScore:         null,
      qualityTrend:         'flat',
      qualityNote:          ''
    }
  };
}

function getAudienceData_(client, platform, filters, cur, prev, prevStart, prevEnd, tz, fdData) {
  try {
    const plat = normalizePlatform_(platform);
    const out  = emptyAudience_();
    // Look for an explicit live followers number anywhere in the audience tab
    // (operator types "Followers: 89800" or "Total followers | 89800" at the
    // top, between sep= and the demographics blocks). Most authoritative for
    // the absolute count - the demographics export itself only has %s.
    let liveFollowersFromAudienceTab = null;

    // 1. Demographics source priority:
    //    a) shared portfolio audience tab (<portfolio>-db-<platform>-audience)
    //    b) per-client <slug>-<platform>-audience tab (legacy)
    //    c) demographics embedded in the fl tab (oldest setups)
    const sharedDemo = getSharedClientBlocks_(client, plat);
    if (sharedDemo && sharedDemo.demographics) {
      out.demographics = sharedDemo.demographics;
      out.demographicsSource = 'shared-audience-tab';
      out.configured = true;
      if (sharedDemo.followers) liveFollowersFromAudienceTab = sharedDemo.followers;
    }

    const audTab = out.demographics ? null : clientTab_(client, TAB_SUFFIX[plat].audience);
    if (audTab) {
      const lastCol = audTab.getLastColumn();
      const lastRow = audTab.getLastRow();
      if (lastCol >= 1 && lastRow >= 2) {
        const matrix = audTab.getRange(1, 1, lastRow, lastCol).getValues();
        // Scan for an absolute follower count row.
        for (let r = 0; r < Math.min(lastRow, 12); r++) {
          const a = String(matrix[r][0] || '').trim().toLowerCase();
          if (a === 'followers' || a === 'total followers' || a === 'urmaritori' || a === 'urmăritori') {
            // Value may be in B (same row, "Followers | 89800") or in A as
            // "Followers: 89800" / "Total followers 89800".
            let v = matrix[r][1];
            if (v == null || v === '') {
              const parts = String(matrix[r][0]).split(/[:|]/);
              if (parts.length > 1) v = parts[parts.length - 1];
            }
            const num = Number(String(v).replace(/[^\d.-]/g, ''));
            if (num && !isNaN(num) && num > 0) {
              liveFollowersFromAudienceTab = num;
              break;
            }
          }
        }
        const demo = parseDemographics_(matrix, lastRow, lastCol);
        if (demo) {
          out.demographics = demo;
          out.demographicsSource = 'audience-tab';
          out.configured = true;
        }
      }
    }
    if (!out.demographics) {
      // Fall back to demographics embedded in the fl tab.
      const flTab = clientTab_(client, TAB_SUFFIX[plat].followers);
      if (flTab) {
        const lc = flTab.getLastColumn(), lr = flTab.getLastRow();
        if (lc >= 1 && lr >= 2) {
          const m = flTab.getRange(1, 1, lr, lc).getValues();
          const demo = parseDemographics_(m, lr, lc);
          if (demo) {
            out.demographics = demo;
            out.demographicsSource = 'fl-tab';
            out.configured = true;
          }
        }
      }
    }

    // 2. Total followers, in priority order:
    //    a) Meta Graph API live count (genuinely live)
    //    b) audience tab "Followers" cell (operator-maintained)
    //    c) competitors-tab "self" row (biweekly snapshot)
    // The cumulative net growth is NEVER used here - it's a period delta,
    // not an absolute count, and would break engagement-per-follower.
    let totalFollowers = null, totalFollowersSource = null;
    const liveCount = getLiveFollowers_(client, plat);
    if (liveCount != null && liveCount > 0) {
      totalFollowers = liveCount;
      totalFollowersSource = 'live-api';
    }
    if (totalFollowers == null && liveFollowersFromAudienceTab) {
      totalFollowers = liveFollowersFromAudienceTab;
      totalFollowersSource = 'audience-tab';
    }
    if (totalFollowers == null) {
      try {
      const compTab = clientTab_(client, TAB_SUFFIX[plat].competitors);
      if (compTab) {
        const lc = compTab.getLastColumn(), lr = compTab.getLastRow();
        if (lc >= 2 && lr >= 2) {
          const m = compTab.getRange(1, 1, lr, lc).getValues();
          const header = m[0].map(h => String(h || '').trim().toLowerCase());
          const cName = header.indexOf('competitor');
          const cFoll = header.indexOf('followers');
          const cDate = header.indexOf('date');
          if (cName >= 0 && cFoll >= 0) {
            const clientNameLc = String(client.name || '').toLowerCase();
            let latest = null, latestDate = 0;
            for (let r = 1; r < lr; r++) {
              if (String(m[r][cName] || '').trim().toLowerCase() !== clientNameLc) continue;
              const d = cDate >= 0 ? new Date(m[r][cDate]) : null;
              const t = d && !isNaN(d.getTime()) ? d.getTime() : r;
              if (t > latestDate) { latestDate = t; latest = m[r]; }
            }
            if (latest) {
              const f = Number(latest[cFoll]) || 0;
              if (f > 0) { totalFollowers = f; totalFollowersSource = 'self-comp'; }
            }
          }
        }
      }
      } catch (e) { /* silent */ }
    }

    // 3. Net growth in the active period from the fl tab (reuse the
    // pre-fetched fdData so we don't read the fl sheet twice per request).
    const fd = fdData || getFollowersData_(filters, client, plat);
    const netGrowth = (fd && fd.all && fd.all.total) || 0;
    const avgPerDay = (fd && fd.all && fd.all.avgPerDay) || 0;
    const netGrowthPrev = fd && fd.all && fd.all.prevTotal != null ? fd.all.prevTotal : 0;
    const netGrowthDelta = netGrowthPrev > 0 ? Math.round((netGrowth - netGrowthPrev) / netGrowthPrev * 100) : null;

    // Note: we deliberately don't fall back to fl-cumulative for
    // totalFollowers - that's a period delta, not an absolute count, and
    // using it for ER per follower produces wildly wrong percentages.

    // 4. Month-over-month growth: net growth in the last 30 days vs the prior
    // 30 days from the fl tab (independent of the dashboard's filter window).
    let momGrowthPct = null;
    try {
      const flTab = clientTab_(client, TAB_SUFFIX[plat].followers);
      if (flTab && flTab.getLastRow() >= 4) {
        const lc = flTab.getLastColumn(), lr = flTab.getLastRow();
        const m = flTab.getRange(1, 1, lr, lc).getValues();
        const dateCols = [];
        for (let c = 0; c < lc - 1; c++) {
          const h = String(m[2][c] || '').trim().toLowerCase();
          const h2 = String(m[2][c+1] || '').trim().toLowerCase();
          if ((h === 'date' || h === 'data') && h2 === 'primary') {
            dateCols.push({ d: c, p: c+1 });
          }
        }
        if (dateCols.length) {
          const pair = dateCols[0];
          const points = [];
          for (let r = 3; r < lr; r++) {
            const dRaw = m[r][pair.d];
            const d = dRaw instanceof Date ? dRaw : (dRaw ? new Date(dRaw) : null);
            if (!d || isNaN(d.getTime())) continue;
            points.push({ d, v: parseInt(m[r][pair.p], 10) || 0 });
          }
          if (points.length >= 2) {
            points.sort((a, b) => a.d - b.d);
            const last = points[points.length - 1].d;
            const cutA = new Date(last.getTime() - 30 * 86400000);
            const cutB = new Date(last.getTime() - 60 * 86400000);
            let cur30 = 0, prev30 = 0;
            points.forEach(p => {
              if (p.d > cutA && p.d <= last) cur30 += p.v;
              else if (p.d > cutB && p.d <= cutA) prev30 += p.v;
            });
            momGrowthPct = prev30 > 0 ? Math.round((cur30 - prev30) / prev30 * 1000) / 10 : null;
          }
        }
      }
    } catch (e) { /* silent */ }

    // 5. Engagement-per-follower: (reactions + comments + shares + saves) /
    // total followers * 100. Only meaningful if we have a credible follower
    // count; null otherwise.
    let erPerFollower = null;
    if (totalFollowers && totalFollowers > 0) {
      const eng = (cur.reactions || 0) + (cur.comments || 0) + (cur.shares || 0) + (cur.saves || 0);
      erPerFollower = (eng / totalFollowers) * 100;
    }

    // 6. Quality signal score (0-100). Combines three components:
    //  - Net growth in period > 0  → +25, ≤ 0 → 0
    //  - Reach delta vs prev period → up to +25 (proxy for content carrying
    //     audience growth instead of pure follower-count vanity)
    //  - ER ratio vs previous period → up to +50 if engagement grows
    //     proportionally with followers; penalty if followers grow but
    //     engagement drops (the "quality leak" signal you asked for).
    let quality = 50, qNote = '';
    if (netGrowth > 0) quality += 15;
    else if (netGrowth < 0) quality -= 15;
    const reachDelta = prev.reach > 0 ? (cur.reach - prev.reach) / prev.reach : 0;
    if (reachDelta > 0) quality += Math.min(20, Math.round(reachDelta * 100));
    if (reachDelta < 0) quality -= Math.min(20, Math.round(Math.abs(reachDelta) * 100));
    // Quality leak detection.
    const curEng  = (cur.reactions  || 0) + (cur.comments  || 0) + (cur.shares  || 0) + (cur.saves  || 0);
    const prevEng = (prev.reactions || 0) + (prev.comments || 0) + (prev.shares || 0) + (prev.saves || 0);
    let qualityTrend = 'flat';
    if (netGrowth > 0 && prevEng > 0 && curEng < prevEng) {
      quality -= 15;
      qualityTrend = 'down';
      qNote = 'Urmăritori în creștere, dar engagement-ul a scăzut: posibil semnal de scădere a calității conținutului sau de audiență mai puțin activă.';
    } else if (curEng > prevEng && netGrowth > 0) {
      qualityTrend = 'up';
      qNote = 'Engagement-ul crește odată cu audiența: semn bun de scalare sănătoasă.';
    } else if (netGrowth <= 0 && curEng < prevEng) {
      qualityTrend = 'down';
      qNote = 'Audiență și engagement în scădere simultan: revizuiește mixul de conținut și cadența.';
    }
    quality = Math.max(0, Math.min(100, Math.round(quality)));

    out.health = {
      totalFollowers,
      totalFollowersSource,
      netGrowth,
      netGrowthPrev,
      netGrowthDelta,
      momGrowthPct,
      avgPerDay,
      erPerFollower,
      qualityScore: quality,
      qualityTrend,
      qualityNote:  qNote
    };
    out.organicPaid = getOrganicPaidReach_(client, plat);
    if (out.demographics || totalFollowers != null || netGrowth !== 0) out.configured = true;
    return out;
  } catch (e) {
    Logger.log('getAudienceData_ error: ' + e.message + '\n' + e.stack);
    return Object.assign(emptyAudience_(), { error: e.message });
  }
}

// Cross-platform audience snapshot: returns a small per-platform summary
// for every platform the client has connected. Lets the Audience module
// render a "side-by-side platforms" card without re-running the full
// dashboard pipeline twice.
function getCrossPlatformAudience(token, clientId) {
  const v = requireClientAccess_(token, clientId);
  const _t0 = Date.now();
  const c = findClient_(clientId);
  if (!c) throw new Error('Client necunoscut: ' + clientId);
  const tabNames = new Set(getMainSs_().getSheets().map(s => s.getName()));
  // A platform is relevant if the client has a configured page id for it,
  // or has a follower (fl) tab for it.
  const out = PLATFORMS
    .filter(p => !!contentFilterId_(c, p) || tabNames.has(c.slug + TAB_SUFFIX[p].followers))
    .map(p => {
      try {
        const summary = _quickAudienceSummary_(c, p);
        return Object.assign({ platform: p, available: true }, summary);
      } catch (e) {
        return { platform: p, available: true, error: e.message };
      }
    });
  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   'AUDIENCE_FETCH',
    client:   clientId,
    tabs:     out.map(r => r.platform).join(','),
    details:  'platforms=' + out.length + ' dur=' + (Date.now() - _t0) + 'ms'
  });
  return out;
}

// Minimal per-platform audience summary used by the cross-platform view.
function _quickAudienceSummary_(client, platform) {
  const fd = getFollowersData_({}, client, platform);
  const netGrowth = (fd && fd.all && fd.all.total) || 0;
  let totalFollowers = null;
  let source = null;
  // Live API count takes priority.
  const liveCount = getLiveFollowers_(client, platform);
  if (liveCount != null && liveCount > 0) { totalFollowers = liveCount; source = 'live-api'; }
  // Then the audience tab's "Followers" cell.
  if (totalFollowers == null) try {
    const audTab = clientTab_(client, TAB_SUFFIX[platform].audience);
    if (audTab) {
      const lc = audTab.getLastColumn(), lr = audTab.getLastRow();
      if (lc >= 1 && lr >= 2) {
        const m = audTab.getRange(1, 1, Math.min(lr, 12), Math.max(lc, 2)).getValues();
        for (let r = 0; r < m.length; r++) {
          const a = String(m[r][0] || '').trim().toLowerCase();
          if (a === 'followers' || a === 'total followers' || a === 'urmaritori' || a === 'urmăritori') {
            let v = m[r][1];
            if (v == null || v === '') {
              const parts = String(m[r][0]).split(/[:|]/);
              if (parts.length > 1) v = parts[parts.length - 1];
            }
            const num = Number(String(v).replace(/[^\d.-]/g, ''));
            if (num && !isNaN(num) && num > 0) { totalFollowers = num; source = 'audience-tab'; break; }
          }
        }
      }
    }
  } catch (e) { /* silent */ }
  // Then competitors self row.
  if (totalFollowers == null) {
    try {
      const compTab = clientTab_(client, TAB_SUFFIX[platform].competitors);
      if (compTab) {
        const lc = compTab.getLastColumn(), lr = compTab.getLastRow();
        if (lc >= 2 && lr >= 2) {
          const m = compTab.getRange(1, 1, lr, lc).getValues();
          const header = m[0].map(h => String(h || '').trim().toLowerCase());
          const cName = header.indexOf('competitor'), cFoll = header.indexOf('followers');
          if (cName >= 0 && cFoll >= 0) {
            const clientNameLc = String(client.name || '').toLowerCase();
            for (let r = lr - 1; r >= 1; r--) {
              if (String(m[r][cName] || '').trim().toLowerCase() === clientNameLc) {
                const f = Number(m[r][cFoll]) || 0;
                if (f > 0) { totalFollowers = f; source = 'self-comp'; break; }
              }
            }
          }
        }
      }
    } catch (e) { /* silent */ }
  }
  const hasData = totalFollowers != null || netGrowth !== 0;
  return {
    totalFollowers,
    totalFollowersSource: source,
    netGrowth,
    growthDirection: netGrowth > 0 ? 'up' : (netGrowth < 0 ? 'down' : 'flat'),
    hasData
  };
}

// Shared portfolio audience tab name, e.g. ttm-db-fb-audience.
function audienceDbTab_(platform) {
  return contentDbTab_(platform) + '-audience';
}

// Reads a client's blocks from the shared portfolio audience tab
// (<portfolio>-db-<platform>-audience). The operator stacks each client's
// data VERTICALLY, marking the start of every block with a `sep=` row in
// COLUMN A and the client identifier in column A (`sep=<id>`) or column B.
// A client may have two blocks: one demographics export, one Results→Follows
// export. They are classified by content. The identifier matches the
// client's id / slug / page id / export id.
// Returns { demographics, followerMatrix, followers }.
function getSharedClientBlocks_(client, platform) {
  const empty = { demographics: null, followerMatrix: null, followers: null };
  try {
    const plat  = normalizePlatform_(platform);
    const sheet = getMainSs_().getSheetByName(audienceDbTab_(plat));
    if (!sheet) return empty;
    const lr = sheet.getLastRow(), lc = sheet.getLastColumn();
    if (lr < 2 || lc < 1) return empty;
    const all = sheet.getRange(1, 1, lr, lc).getValues();

    // Every separator row sits in column A.
    const seps = [];
    for (let r = 0; r < lr; r++) {
      const a = String(all[r][0] == null ? '' : all[r][0]).trim();
      if (a.toLowerCase().indexOf('sep=') === 0) {
        let id = a.substring(4).replace(/^[,;\s]+/, '').trim();
        if (!id && lc >= 2) id = String(all[r][1] == null ? '' : all[r][1]).trim();
        seps.push({ row: r, id: id });
      }
    }
    if (!seps.length) return empty;

    const cands = [client.id, client.slug, client.fbExportId, client.fbPageId,
                   client.igExportId, client.igBusinessId]
                   .map(x => String(x == null ? '' : x).trim().toLowerCase()).filter(Boolean);

    let demographics = null, followerMatrix = null, followers = null;
    for (let i = 0; i < seps.length; i++) {
      if (cands.indexOf(String(seps[i].id).trim().toLowerCase()) < 0) continue;
      const start = seps[i].row, end = (i + 1 < seps.length) ? seps[i + 1].row : lr;
      const block = all.slice(start, end);

      // Follower-growth block? It has a Date|Primary header row.
      let isFollows = false;
      for (let r = 0; r < block.length - 1; r++) {
        const h  = String(block[r][0] || '').trim().toLowerCase();
        const h2 = block[r].length > 1 ? String(block[r][1] || '').trim().toLowerCase() : '';
        if ((h === 'date' || h === 'data') && h2 === 'primary') { isFollows = true; break; }
      }
      if (isFollows) {
        if (!followerMatrix) {
          // Blank the id cell so the follower parser reads it as single-block.
          const fm = block.map(row => row.slice());
          if (fm[0]) fm[0] = ['sep='];
          followerMatrix = fm;
        }
        continue;
      }
      // Otherwise it's a demographics block.
      if (!demographics) {
        const demo = parseDemographics_(block, block.length, lc);
        if (demo) demographics = demo;
      }
      for (let r = 0; r < block.length; r++) {
        const a = String(block[r][0] || '').trim().toLowerCase();
        if (a === 'followers' || a === 'total followers' || a === 'urmaritori' || a === 'urmăritori') {
          let v = block[r].length > 1 ? block[r][1] : '';
          if (v == null || v === '') {
            const parts = String(block[r][0]).split(/[:|]/);
            if (parts.length > 1) v = parts[parts.length - 1];
          }
          const num = Number(String(v).replace(/[^\d.-]/g, ''));
          if (num && !isNaN(num) && num > 0 && followers == null) followers = num;
        }
      }
    }
    return { demographics: demographics, followerMatrix: followerMatrix, followers: followers };
  } catch (e) {
    Logger.log('getSharedClientBlocks_ error: ' + e.message);
    return empty;
  }
}

// Parse the Meta "Audience demographics" snapshot export (sections: Age & gender,
// Top cities, Top countries). Returns null if no recognised section is found.
function parseDemographics_(matrix, lastRow, lastCol) {
  const ageGender = [];
  const topCities = [];
  const topCountries = [];

  for (let r = 0; r < lastRow; r++) {
    const cell0 = String(matrix[r][0] || '').trim().toLowerCase();

    if (cell0 === 'age & gender' || cell0 === 'age and gender') {
      // Header row at r+1: [empty, 'Women', 'Men']. Data starts at r+2.
      for (let i = r + 2; i < lastRow; i++) {
        const bucket = String(matrix[i][0] || '').trim();
        if (!bucket) break;
        const women = Number(matrix[i][1]);
        const men   = Number(matrix[i][2]);
        if (!isNaN(women) || !isNaN(men)) {
          ageGender.push({ age: bucket, women: isNaN(women) ? 0 : women, men: isNaN(men) ? 0 : men });
        }
      }
    } else if (cell0 === 'top cities') {
      const names = matrix[r + 1] || [];
      const pcts  = matrix[r + 2] || [];
      for (let c = 0; c < lastCol; c++) {
        const name = String(names[c] || '').trim();
        const pct  = Number(pcts[c]);
        if (name && !isNaN(pct)) topCities.push({ name, pct });
      }
    } else if (cell0 === 'top countries') {
      const names = matrix[r + 1] || [];
      const pcts  = matrix[r + 2] || [];
      for (let c = 0; c < lastCol; c++) {
        const name = String(names[c] || '').trim();
        const pct  = Number(pcts[c]);
        if (name && !isNaN(pct)) topCountries.push({ name, pct, flag: countryFlag_(name) });
      }
    }
  }

  if (!ageGender.length && !topCities.length && !topCountries.length) return null;
  return { ageGender, topCities, topCountries };
}

// Country name → flag emoji (best-effort for the common ones we'll see).
function countryFlag_(name) {
  const map = {
    'romania':'🇷🇴', 'united kingdom':'🇬🇧', 'uk':'🇬🇧', 'great britain':'🇬🇧',
    'italy':'🇮🇹', 'germany':'🇩🇪', 'spain':'🇪🇸', 'belgium':'🇧🇪',
    'netherlands':'🇳🇱', 'france':'🇫🇷', 'austria':'🇦🇹', 'united states':'🇺🇸',
    'usa':'🇺🇸', 'us':'🇺🇸', 'ireland':'🇮🇪', 'sweden':'🇸🇪', 'switzerland':'🇨🇭',
    'denmark':'🇩🇰', 'norway':'🇳🇴', 'finland':'🇫🇮', 'poland':'🇵🇱',
    'hungary':'🇭🇺', 'czech republic':'🇨🇿', 'czechia':'🇨🇿', 'slovakia':'🇸🇰',
    'bulgaria':'🇧🇬', 'greece':'🇬🇷', 'portugal':'🇵🇹', 'turkey':'🇹🇷',
    'moldova':'🇲🇩', 'ukraine':'🇺🇦', 'serbia':'🇷🇸', 'croatia':'🇭🇷',
    'canada':'🇨🇦', 'australia':'🇦🇺', 'new zealand':'🇳🇿', 'japan':'🇯🇵'
  };
  return map[String(name).trim().toLowerCase()] || '🌐';
}

function computePrevFollowers_(matrix, ct, dateStart, dateEnd, dataStart, lastRow) {
  if (!dateStart || !dateEnd) return 0;
  const days = Math.round((dateEnd - dateStart) / 86400000) + 1;
  const prevEnd   = atEndOfDay_(new Date(dateStart.getTime() - 86400000));
  const prevStart = atStartOfDay_(new Date(prevEnd.getTime() - (days - 1) * 86400000));
  let total = 0;
  for (let r = dataStart; r < lastRow; r++) {
    const d = parseFollowersDate_(matrix[r][ct.dateCol]);
    if (!d) continue;
    if (d >= prevStart && d <= prevEnd) total += parseInt(matrix[r][ct.primaryCol], 10) || 0;
  }
  return total;
}

// ── AUDIT LOG ──────────────────────────────────────────
// Writes to the `_audit-log` tab in MAIN_SHEET_ID with a richer schema
// than the old 8-column format. Falls back to Logger if no main sheet is
// configured. If a pre-existing `_audit-log` tab has the old schema,
// it's auto-archived to `_audit-log-archived-<timestamp>` and a fresh
// one is created - old entries stay accessible, new ones land in the
// correct columns from now on.
const AUDIT_HEADERS = [
  'Timestamp',     // ISO-ish local timestamp
  'Session',       // Stable 12-hex-char fingerprint of the session token.
                   // Lets you correlate events from the same session
                   // without ever storing the token itself.
  'Username',
  'Role',
  'Action',        // LOGIN / LOGIN_FAIL / LOGOUT / DASHBOARD_FETCH /
                   // AUDIENCE_FETCH / ADS_FETCH / COMP_ADD / BUG_REPORT
  'Client',        // Client id (e.g., riverside) - not the display name
  'Platform',      // fb / ig / -
  'Tabs',          // Sheet tabs touched on this call (comma-separated)
  'Period',        // Date range filter, "<start>..<end>" or "alltime"
  'Details',       // Free-text: row counts, durations, error text
  'Status'         // OK / FAIL / ERR
];

// Stable session fingerprint. 12 hex chars of SHA-256(token) is enough
// to correlate events across calls but cannot be replayed as a token.
function sessionFingerprint_(token) {
  if (!token) return '-';
  const raw = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, String(token), Utilities.Charset.UTF_8
  );
  return raw.slice(0, 6).map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');
}

function _ensureAuditTab_() {
  const ss = getMainSs_();
  let sheet = ss.getSheetByName(AUDIT_TAB);
  function createFresh() {
    const s = ss.insertSheet(AUDIT_TAB);
    s.getRange(1, 1, 1, AUDIT_HEADERS.length).setValues([AUDIT_HEADERS])
      .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff');
    s.setColumnWidths(1, AUDIT_HEADERS.length, 130);
    s.setColumnWidth(10, 360);   // "Details"
    s.setColumnWidth(8,  240);   // "Tabs"
    s.setFrozenRows(1);
    return s;
  }
  if (!sheet) return createFresh();
  // Migrate: if the header row does not match the current schema, archive
  // the old tab (so historical entries survive) and create a fresh one.
  const lc = Math.max(sheet.getLastColumn(), 1);
  const existing = sheet.getRange(1, 1, 1, lc).getValues()[0].map(h => String(h || '').trim());
  const match = existing.length >= AUDIT_HEADERS.length &&
                AUDIT_HEADERS.every((h, i) => existing[i] === h);
  if (match) return sheet;
  const ts = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');
  try { sheet.setName(AUDIT_TAB + '-archived-' + ts); }
  catch (e) { /* if the rename collides, the new sheet insertion below will throw and we'll surface that */ }
  return createFresh();
}

function writeAuditLog(entry) {
  try {
    if (!props_().getProperty(PROP.mainSheetId)) {
      Logger.log('audit: ' + JSON.stringify(entry));
      return;
    }
    const sheet = _ensureAuditTab_();
    const tz = Session.getScriptTimeZone();
    sheet.appendRow([
      Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss'),
      cellEscape_(entry.session  || '-'),
      cellEscape_(entry.username || '-'),
      cellEscape_(entry.role     || '-'),
      cellEscape_(entry.action   || ''),
      cellEscape_(entry.client   || '-'),
      cellEscape_(entry.platform || '-'),
      cellEscape_(entry.tabs     || '-'),
      cellEscape_(entry.period   || '-'),
      cellEscape_(entry.details  || ''),
      cellEscape_(entry.status   || 'OK')
    ]);
    const lr = sheet.getLastRow();
    sheet.getRange(lr, 1, 1, AUDIT_HEADERS.length).setBackground(lr % 2 === 0 ? '#f8f9ff' : '#ffffff');
    const colorMap = Object.assign({
      LOGIN:           '#059669',
      LOGOUT:          '#0891b2',
      LOGIN_FAIL:      '#dc2626',
      DASHBOARD_FETCH: '#4f46e5',
      AUDIENCE_FETCH:  '#7c3aed',
      ADS_FETCH:       '#ea580c',
      COMP_ADD:        '#16a34a',
      BUG_REPORT:      '#d97706'
    }, UI_AUDIT_ACTIONS || {});
    if (colorMap[entry.action]) {
      sheet.getRange(lr, 5).setFontColor(colorMap[entry.action]).setFontWeight('bold');
    }
    const status = entry.status || 'OK';
    if (status !== 'OK') {
      sheet.getRange(lr, AUDIT_HEADERS.length).setFontColor('#dc2626').setFontWeight('bold');
    }
  } catch (e) {
    Logger.log('AuditLog error: ' + e.message);
  }
}

// Public, token-gated endpoint for frontend UI events that don't trigger
// a data fetch (module switch, theme toggle, calendar open, etc.). The
// action is checked against a whitelist so a compromised client can't
// spam arbitrary entries into the audit log.
//
// Fire-and-forget from the frontend - the UI doesn't wait on the response.
const UI_AUDIT_ACTIONS = {
  UI_MODULE_SWITCH:   '#6366f1',
  UI_CLIENT_SWITCH:   '#0ea5e9',
  UI_PLATFORM_SWITCH: '#6366f1',
  UI_PERIOD_PRESET:   '#0d9488',
  UI_PERIOD_CUSTOM:   '#0d9488',
  UI_REFRESH_CLICK:   '#4f46e5',
  UI_CSV_DOWNLOAD:    '#7c3aed',
  UI_THEME_TOGGLE:    '#64748b',
  UI_SIDEBAR_TOGGLE:  '#64748b',
  UI_BUG_MODAL_OPEN:  '#d97706',
  UI_CALENDAR_OPEN:   '#64748b',
  UI_COMP_FORM_OPEN:  '#16a34a',
  UI_PAGE_LOAD:       '#6366f1'
};

function logUiEvent(token, action, details, context) {
  // Soft-validate: if the token is missing or expired we silently drop
  // the event instead of throwing - UI events are fire-and-forget and
  // shouldn't surface RPC failures to the operator.
  let v = null;
  try { v = validateToken(token); } catch (_) { /* ignore */ }
  if (!v) return { ok: false };
  if (typeof action !== 'string' || !UI_AUDIT_ACTIONS[action]) return { ok: false };
  // Truncate strings hard so a buggy/malicious client can't blow up the
  // sheet with a 100kB Details cell.
  function trunc(s) {
    return String(s == null ? '' : s).slice(0, 500);
  }
  context = context || {};
  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username,
    role:     v.role,
    action:   action,
    client:   trunc(context.client),
    platform: trunc(context.platform),
    period:   trunc(context.period),
    details:  trunc(details)
  });
  return { ok: true };
}

// Editor helper: dump the latest 20 audit-log entries to the execution
// log so the operator can inspect activity without opening the sheet.
function checkAuditLog() {
  try {
    const sheet = getMainSs_().getSheetByName(AUDIT_TAB);
    if (!sheet) { Logger.log('No audit-log tab yet.'); return; }
    const lr = sheet.getLastRow();
    if (lr < 2) { Logger.log('Audit log is empty.'); return; }
    const start = Math.max(2, lr - 19);
    const rows = sheet.getRange(start, 1, lr - start + 1, AUDIT_HEADERS.length).getValues();
    Logger.log('Last ' + rows.length + ' entries (most recent at the bottom):');
    Logger.log(AUDIT_HEADERS.join(' | '));
    rows.forEach(r => Logger.log(r.join(' | ')));
  } catch (e) {
    Logger.log('checkAuditLog error: ' + e.message);
  }
}

function logAction(entry, token) {
  requireAuth_(token);
  writeAuditLog(entry);
  return { ok: true };
}

// ── BUG REPORTS ────────────────────────────────────────
// Writes to _bug-reports tab in MAIN_SHEET_ID and emails the admin.
function submitBugReport(payload, token) {
  const v = requireAuth_(token);
  payload = payload || {};
  const description = String(payload.description || '').trim();
  if (!description) return { ok: false, error: 'Descrierea nu poate fi goală.' };
  if (description.length > 5000) return { ok: false, error: 'Descrierea e prea lungă (max 5000 caractere).' };

  const tz = Session.getScriptTimeZone();
  const when = Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm:ss');
  const row = {
    timestamp:   when,
    operator:    v.role || 'guest',
    client:      String(payload.client    || '-'),
    module:      String(payload.module    || '-'),
    filters:     String(payload.filters   || '-'),
    userAgent:   String(payload.userAgent || '-').substring(0, 500),
    screen:      String(payload.screen    || '-'),
    description: description.substring(0, 5000),
    status:      'OPEN'
  };

  // 1) Append to sheet (best-effort)
  try {
    if (props_().getProperty(PROP.mainSheetId)) {
      const ss = getMainSs_();
      let sheet = ss.getSheetByName(BUGS_TAB);
      if (!sheet) {
        sheet = ss.insertSheet(BUGS_TAB);
        const headers = ['Timestamp', 'Reporter', 'Client', 'Module', 'Filters', 'User Agent', 'Screen', 'Descriere', 'Status'];
        sheet.getRange(1, 1, 1, headers.length).setValues([headers])
          .setFontWeight('bold').setBackground('#1a1a2e').setFontColor('#ffffff');
        sheet.setColumnWidths(1, headers.length, 160);
        sheet.setColumnWidth(8, 420);
        sheet.setFrozenRows(1);
      }
      sheet.appendRow([
        row.timestamp,
        cellEscape_(row.operator),
        cellEscape_(row.client),
        cellEscape_(row.module),
        cellEscape_(row.filters),
        cellEscape_(row.userAgent),
        cellEscape_(row.screen),
        cellEscape_(row.description),
        row.status
      ]);
      const lr = sheet.getLastRow();
      sheet.getRange(lr, 1, 1, 9).setBackground(lr % 2 === 0 ? '#fff8f0' : '#ffffff');
      sheet.getRange(lr, 9).setFontColor('#d97706').setFontWeight('bold');
    }
  } catch (e) {
    Logger.log('BugReport sheet error: ' + e.message);
  }

  // 2) Notify admin (best-effort)
  try {
    const adminEmail = props_().getProperty(PROP.adminEmail);
    if (adminEmail) {
      const brand = getBrandConfig().name;
      MailApp.sendEmail({
        to: adminEmail,
        subject: '🐛 Bug Report ' + brand + ' - ' + row.client + ' / ' + row.module,
        body:
          'Raport nou de bug înregistrat în dashboard:\n\n' +
          '🕐 Data:        ' + row.timestamp + '\n' +
          '👤 Reporter:    ' + row.operator + '\n' +
          '🏢 Client:      ' + row.client + '\n' +
          '📊 Modul:       ' + row.module + '\n' +
          '🔎 Filtre:      ' + row.filters + '\n' +
          '🖥️ Screen:      ' + row.screen + '\n' +
          '🌐 User Agent:  ' + row.userAgent + '\n\n' +
          '─── DESCRIERE ───\n' +
          row.description + '\n\n' +
          '- ' + brand
      });
    }
  } catch (e) {
    Logger.log('BugReport mail error: ' + e.message);
  }

  writeAuditLog({
    session:  sessionFingerprint_(token),
    username: v.username || v.role || '-',
    role:     v.role || '-',
    action:   'BUG_REPORT',
    client:   row.client,
    details:  'module=' + row.module + ' chars=' + row.description.length
  });
  return { ok: true };
}

// ── ACCESS REQUEST (pre-auth, public) ──────────────────
function sendAccessRequest(name, email) {
  try {
    const adminEmail = props_().getProperty(PROP.adminEmail);
    if (!adminEmail) return { ok: false, error: 'Admin email not configured.' };
    const brand = getBrandConfig().name;
    MailApp.sendEmail({
      to: adminEmail,
      subject: '🔐 Solicitare Acces ' + brand + ' - ' + name,
      body:
        'Nouă solicitare de acces la ' + brand + ':\n\n' +
        '👤 Nume: ' + name + '\n' +
        '📧 Email: ' + email + '\n' +
        '🕐 Data: ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm') + '\n\n' +
        'Pentru a acorda acces, răspunde la acest email cu parola.\n\n' +
        '- ' + brand
    });
    return { ok: true };
  } catch (e) {
    Logger.log('sendAccessRequest error: ' + e.message);
    return { ok: false, error: e.message };
  }
}
