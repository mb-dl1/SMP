// Code.gs – versiune refactorizată

// ─────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────
const SPREADSHEET_ID = '1IbmOJv5-18sS-VcQDdEjNFeMyyRaMQMlUAzU74QlZHM';
const LOGIN_ATTEMPT_WINDOW_MIN = 10;
const LOGIN_ATTEMPT_MAX        = 5;
const GEMINI_API_KEY           = 'AIzaSyDmaIWMKnLEBCW0AZcZ0qWEdsOJdjCkN08';

function getDb_() {
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

// ─────────────────────────────────────────────
// HTML ENTRY
// ─────────────────────────────────────────────
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Login')
    .setTitle('Social Media Dashboard')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function getIndexHtml() {
  return HtmlService.createHtmlOutputFromFile('Index').getContent();
}

function getScriptUrl() {
  return ScriptApp.getService().getUrl();
}

// ─────────────────────────────────────────────
// AI INSIGHTS (Gemini)
// ─────────────────────────────────────────────
function getAIInsights(dataObj) {
  const prompt = `Ești un analist de social media. Pe baza datelor de mai jos, generează 3-4 insight-uri concise și utile în limba română. Fii direct, specific și acționabil. Evidențiază ce e bun, ce e îngrijorător și ce merită investigat.

DATE PERIOADĂ CURENTĂ:
- Reach: ${dataObj.reach} (${dataObj.reachTrend} vs luna precedentă)
- Vizualizări: ${dataObj.vizualizari}
- Reacții: ${dataObj.reactii}
- Link Clicks: ${dataObj.linkClicks}
- Comentarii: ${dataObj.comentarii}
- Share-uri: ${dataObj.shares}
- Engage Rate: ${dataObj.engageRate} (${dataObj.engageTrend} vs luna precedentă)

PERFORMANȚĂ PE ȚARĂ:
${dataObj.tari}

Răspunde DOAR cu insight-urile, fără introducere. Fiecare insight pe o linie nouă, începând cu un emoji relevant.`;

  const payload = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens: 4096, temperature: 0.7, thinkingConfig: { thinkingBudget: 0 } }
  };

  const options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

 const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`;
  const response = UrlFetchApp.fetch(url, options);
  const json = JSON.parse(response.getContentText());

  if (json.error) return 'Eroare: ' + json.error.message;
  return json.candidates[0].content.parts[0].text;
}

// ─────────────────────────────────────────────
// PROPERTIES & HASHING
// ─────────────────────────────────────────────
function setupInitialProperties() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ROOT_PW_HASH')) {
    props.setProperty('ROOT_PW_HASH', hash_('54321'));
  }
  if (!props.getProperty('GUEST_PW_HASH')) {
    props.setProperty('GUEST_PW_HASH', hash_('12345'));
  }
  if (!props.getProperty('ADMIN_EMAIL')) {
    props.setProperty('ADMIN_EMAIL', 'mihaidelti@gmail.com');
  }
}

function hash_(str) {
  const raw = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    str,
    Utilities.Charset.UTF_8
  );
  return raw.map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');
}

// ─────────────────────────────────────────────
// RATE LIMITING LOGIN
// ─────────────────────────────────────────────
function canAttemptLogin_() {
  const props = PropertiesService.getScriptProperties();
  const now   = Date.now();
  const windowMs = LOGIN_ATTEMPT_WINDOW_MIN * 60 * 1000;

  let attempts = JSON.parse(props.getProperty('loginAttempts') || '[]');
  attempts = attempts.filter(ts => now - ts < windowMs);

  if (attempts.length >= LOGIN_ATTEMPT_MAX) {
    props.setProperty('loginAttempts', JSON.stringify(attempts));
    return false;
  }

  attempts.push(now);
  props.setProperty('loginAttempts', JSON.stringify(attempts));
  return true;
}

// ─────────────────────────────────────────────
// AUTH & SESSIONS
// ─────────────────────────────────────────────
function checkLogin(password, role) {
  if (!canAttemptLogin_()) {
    return { ok: false, error: 'Prea multe încercări. Încearcă din nou peste câteva minute.' };
  }

  const normalizedRole = (role || 'guest').toString().toLowerCase();
  const props = PropertiesService.getScriptProperties();
  const ROOT_PW_HASH  = props.getProperty('ROOT_PW_HASH')  || hash_('54321');
  const GUEST_PW_HASH = props.getProperty('GUEST_PW_HASH') || hash_('12345');

  const pwHash = hash_(password || '');
  let ok = false;
  let resolvedRole = 'guest';

  if (normalizedRole === 'root') {
    ok = (pwHash === ROOT_PW_HASH);
    resolvedRole = 'root';
  } else {
    ok = (pwHash === GUEST_PW_HASH);
    resolvedRole = 'guest';
  }

  if (!ok) {
    writeAuditLog({
      operator: 'Autentificare',
      action:   'LOGIN_FAIL',
      details:  'Role: ' + normalizedRole.toUpperCase()
    });
    return { ok: false };
  }

  const token   = Utilities.getUuid();
  const expires = new Date();
  expires.setDate(expires.getDate() + 30);

  const sessions = getSessions_();
  sessions[token] = { exp: expires.getTime(), role: resolvedRole };
  cleanupSessions_(sessions);
  setSessions_(sessions);

  writeAuditLog({
    operator: 'Autentificare',
    action:   'LOGIN',
    details:  'Role: ' + resolvedRole.toUpperCase() + ' | Token: ' + token.substring(0, 8) + '...'
  });

  return { ok: true, token: token, expires: expires.getTime(), role: resolvedRole };
}

function getSessions_() {
  const props = PropertiesService.getScriptProperties();
  return JSON.parse(props.getProperty('sessions') || '{}');
}

function setSessions_(sessions) {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('sessions', JSON.stringify(sessions));
}

function cleanupSessions_(sessions) {
  const now = Date.now();
  Object.keys(sessions).forEach(k => {
    const v = sessions[k];
    const exp = v && typeof v === 'object' ? v.exp : null;
    if (!exp || exp < now) delete sessions[k];
  });
}

function validateToken(token) {
  if (!token) return false;
  const sessions = getSessions_();
  const entry = sessions[token];
  if (!sessionEntryValid_(entry)) return false;

  const exp  = entry.exp;
  const role = entry.role || 'guest';

  if (Date.now() > exp) {
    delete sessions[token];
    setSessions_(sessions);
    return false;
  }
  return { ok: true, role: role };
}

function sessionEntryValid_(entry) {
  return entry && typeof entry === 'object' && entry.exp;
}

function logout(token) {
  const sessions = getSessions_();
  delete sessions[token];
  setSessions_(sessions);
  return { ok: true };
}

// ─────────────────────────────────────────────
// DASHBOARD DATA
// ─────────────────────────────────────────────
function getDashboardData(filters) {
  const ss = getDb_();
  const fb = ss.getSheetByName('FB');
  if (!fb) throw new Error("Sheet 'FB' not found in DB spreadsheet.");

  const lastRow = fb.getLastRow();
  const lastCol = fb.getLastColumn();
  if (lastRow < 2) return emptyDashboardResponse_();

  const data = fb.getRange(1, 1, lastRow, lastCol).getValues();
  const rows = data.slice(1);

  let dateStart = null;
  let dateEnd   = null;
  if (filters.dateStart) { dateStart = new Date(filters.dateStart); dateStart.setHours(0,0,0,0); }
  if (filters.dateEnd)   { dateEnd   = new Date(filters.dateEnd);   dateEnd.setHours(23,59,59,999); }

  const country  = filters.country  || 'Toate';
  const postType = filters.postType || 'Toate';

  const filtered = rows.filter(row => filterRowByMain_(row, { dateStart, dateEnd, country, postType }));

  const kpis          = computeKpis_(filtered);
  const prevKpis      = computePrevKpis_(rows, { country, postType });
  const byCountry     = aggregateByCountry_(filtered);
  const top10         = buildTop10_(filtered);
  const chartData     = buildMonthlyChart_(filtered);
  const followersData = getFollowersData({
    dateStart: filters.dateStart,
    dateEnd:   filters.dateEnd,
    country:   filters.country
  });
  const dropdowns    = buildDropdowns_(rows);
  const dbLastUpdate = computeLastUpdateDate_(rows);

  return {
    kpis,
    prevKpis,
    byCountry,
    top10,
    chartData,
    followersData,
    countries: dropdowns.countries,
    postTypes: dropdowns.postTypes,
    dbLastUpdate
  };
}

function emptyDashboardResponse_() {
  return {
    kpis: {}, prevKpis: {},
    byCountry: [], top10: [],
    chartData: [], followersData: emptyFollowers_(),
    countries: ['Toate'], postTypes: ['Toate'],
    dbLastUpdate: ''
  };
}

function filterRowByMain_(row, opts) {
  if (!row[COL.reach] || isNaN(Number(row[COL.reach]))) return false;

  if (row[COL.data]) {
    const rowDate = new Date(row[COL.data]);
    if (opts.dateStart && rowDate < opts.dateStart) return false;
    if (opts.dateEnd   && rowDate > opts.dateEnd)   return false;
  }

  if (opts.country  && opts.country  !== 'Toate' && row[COL.country] !== opts.country)  return false;
  if (opts.postType && opts.postType !== 'Toate' && row[COL.tip]     !== opts.postType) return false;

  return true;
}

function computeKpis_(rows) {
  const reach     = sumCol_(rows, COL.reach);
  const reactions = sumCol_(rows, COL.reactions);
  const comments  = sumCol_(rows, COL.comments);
  const shares    = sumCol_(rows, COL.shares);

  return {
    reach,
    views:      sumCol_(rows, COL.views),
    reactions,
    comments,
    shares,
    linkClicks: sumCol_(rows, COL.linkClicks),
    engagementRate: reach > 0 ? ((reactions + comments + shares) / reach) * 100 : 0
  };
}

function computePrevKpis_(rows, opts) {
  const today     = new Date();
  const prevStart = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  prevStart.setHours(0,0,0,0);
  const prevEnd   = new Date(today.getFullYear(), today.getMonth(), 0);
  prevEnd.setHours(23,59,59,999);

  const prevFiltered = rows.filter(row => {
    if (!row[COL.reach] || isNaN(Number(row[COL.reach]))) return false;
    if (row[COL.data]) {
      const d = new Date(row[COL.data]);
      if (d < prevStart || d > prevEnd) return false;
    }
    if (opts.country  && opts.country  !== 'Toate' && row[COL.country] !== opts.country)  return false;
    if (opts.postType && opts.postType !== 'Toate' && row[COL.tip]     !== opts.postType) return false;
    return true;
  });

  return computeKpis_(prevFiltered);
}

function sumCol_(rows, colIdx) {
  return rows.reduce((s, r) => s + (Number(r[colIdx]) || 0), 0);
}

function aggregateByCountry_(rows) {
  const map = {};
  rows.forEach(r => {
    const c = r[COL.country] || 'Unknown';
    if (!map[c]) map[c] = { reach:0, views:0, reactions:0, comments:0, shares:0, linkClicks:0 };
    map[c].reach      += Number(r[COL.reach])      || 0;
    map[c].views      += Number(r[COL.views])      || 0;
    map[c].reactions  += Number(r[COL.reactions])  || 0;
    map[c].comments   += Number(r[COL.comments])   || 0;
    map[c].shares     += Number(r[COL.shares])     || 0;
    map[c].linkClicks += Number(r[COL.linkClicks]) || 0;
  });

  return Object.entries(map)
    .map(([country, v]) => ({ country, ...v }))
    .sort((a, b) => b.reach - a.reach);
}

function buildTop10_(rows) {
  const tz = Session.getScriptTimeZone();
  return [...rows]
    .sort((a, b) => (Number(b[COL.reach]) || 0) - (Number(a[COL.reach]) || 0))
    .slice(0, 10)
    .map(r => {
      const pReach     = Number(r[COL.reach])     || 0;
      const pReactions = Number(r[COL.reactions]) || 0;
      const pComments  = Number(r[COL.comments])  || 0;
      const pShares    = Number(r[COL.shares])    || 0;
      const descriere  = String(r[COL.descriere] || '');
      return {
        pagina:     String(r[COL.pagina] || ''),
        data:       r[COL.data] ? Utilities.formatDate(new Date(r[COL.data]), tz, 'dd/MM/yyyy') : '',
        country:    String(r[COL.country] || ''),
        descriere:  descriere.substring(0, 80) + (descriere.length > 80 ? '...' : ''),
        reach:      pReach,
        views:      Number(r[COL.views])      || 0,
        linkClicks: Number(r[COL.linkClicks]) || 0,
        link:       String(r[COL.link] || ''),
        engagementRate: pReach > 0 ? ((pReactions + pComments + pShares) / pReach) * 100 : 0
      };
    });
}

function buildMonthlyChart_(rows) {
  const tz = Session.getScriptTimeZone();
  const monthMap = {};
  rows.forEach(r => {
    if (!r[COL.data]) return;
    const key = Utilities.formatDate(new Date(r[COL.data]), tz, 'yyyy-MM');
    if (!monthMap[key]) monthMap[key] = { reach:0, views:0 };
    monthMap[key].reach += Number(r[COL.reach]) || 0;
    monthMap[key].views += Number(r[COL.views]) || 0;
  });

  return Object.entries(monthMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, v]) => ({ month, reach: v.reach, views: v.views }));
}

function buildDropdowns_(rows) {
  const countries = buildUniqueList_(
    rows.map(r => r[COL.country]),
    { exclude: ['Unknown', 'Country'] }
  );
  const postTypes = buildUniqueList_(
    rows.map(r => r[COL.tip]),
    { exclude: ['Tip'] }
  );
  return { countries, postTypes };
}

function computeLastUpdateDate_(rows) {
  const tz = Session.getScriptTimeZone();
  let maxDate = null;
  rows.forEach(row => {
    const v = row[COL.data];
    if (v instanceof Date && !isNaN(v.getTime())) {
      if (!maxDate || v > maxDate) maxDate = v;
    }
  });
  return maxDate ? Utilities.formatDate(maxDate, tz, 'dd/MM/yyyy') : '';
}

// ─────────────────────────────────────────────
// FOLLOWERS DATA — zilnic, per țară din RAW_IMPORT
// Format: rând1: sep= | NumeTară | sep= | NumeTară2 ...
//         rând2: Facebook follows | ... (label)
//         rând3: Date | Primary | Date | Primary ...
//         rând4+: date efective
// ─────────────────────────────────────────────
function getFollowersData(filters) {
  try {
    const ss    = getDb_();
    const sheet = ss.getSheetByName('RAW_IMPORT');
    if (!sheet) return emptyFollowers_();

    const lastCol = sheet.getLastColumn();
    const lastRow = sheet.getLastRow();
    if (lastCol < 2 || lastRow < 4) return emptyFollowers_();

    const matrix = sheet.getRange(1, 1, lastRow, lastCol).getValues();

    // ── Filtre dată ──
    let dateStart = null, dateEnd = null;
    if (filters && filters.dateStart) { dateStart = new Date(filters.dateStart); dateStart.setHours(0,0,0,0); }
    if (filters && filters.dateEnd)   { dateEnd   = new Date(filters.dateEnd);   dateEnd.setHours(23,59,59,999); }
    const countryFilter = (filters && filters.country && filters.country !== 'Toate') ? filters.country : null;

    // ── Detectează blocurile de țări ──
    // Structura reală din screenshot:
    //   Rând 1 (idx 0): sep= | NumeTară | sep= | NumeTară2 | ...
    //   Rând 2 (idx 1): Facebook follows | (gol) | Facebook follows | ...
    //   Rând 3 (idx 2): Date | Primary | Date | Primary | ...
    //   Rând 4+ (idx 3+): 2025-03-06 0:00:00 | 0 | 2025-03-06 | 2 | ...
    //
    // Deci pentru fiecare bloc: sep= e la col X, NumeTară la col X+1
    // și headerele Date/Primary sunt LA ACEEAȘI poziție col X și col X+1 pe rândul 3.

    // Pasul 1: construim o hartă completă col → { dateCol, primaryCol }
    // din rândul 3 (index 2) — scanăm toate perechile Date+Primary consecutive
    const headerRow = 2; // index 0-based = rândul 3 din sheets
    const colPairMap = {}; // colIdx_sep => { dateCol, primaryCol }

    // Scanăm rândul 3 pentru perechi "Date" + "Primary" alăturate
    const dateCols = [];
    for (let c = 0; c < lastCol; c++) {
      const hdr = String(matrix[headerRow][c] || '').trim().toLowerCase();
      if (hdr === 'date' || hdr === 'data') {
        // Primary ar trebui să fie col+1
        const nextHdr = String(matrix[headerRow][c + 1] || '').trim().toLowerCase();
        if (nextHdr === 'primary') {
          dateCols.push({ dateCol: c, primaryCol: c + 1 });
        }
      }
    }

    // Pasul 2: pentru fiecare sep= din rândul 1, găsim perechea Date/Primary
    // care corespunde — cea cu dateCol >= col și dateCol <= col+1
    const countries = [];
    for (let col = 0; col < lastCol; col++) {
      const cell = String(matrix[0][col] || '').trim().toLowerCase();
      if (cell === 'sep=') {
        const countryName = String(matrix[0][col + 1] || '').trim();
        if (!countryName || countryName.toLowerCase() === 'sep=') continue;
        if (countryFilter && countryFilter !== countryName) continue;

        // Căutăm perechea Date/Primary care începe la col sau col+1
        // (în practică Date e la col, Primary la col+1 conform structurii reale)
        let pair = dateCols.find(p => p.dateCol === col || p.dateCol === col + 1);
        // Fallback: cea mai apropiată pereche cu dateCol >= col
        if (!pair) {
          pair = dateCols.find(p => p.dateCol >= col && p.dateCol <= col + 3);
        }
        if (!pair) continue; // nu am găsit coloane valide, skip

        countries.push({ name: countryName, dateCol: pair.dateCol, primaryCol: pair.primaryCol });
      }
    }

    if (countries.length === 0) return emptyFollowers_();

    const tz = Session.getScriptTimeZone();
    const DATA_START_ROW = 3; // rândul 4 în sheets (0-based = 3)

    // ── Construiește date zilnice per țară ──
    const allCountriesDaily = {};

    countries.forEach(ct => {
      const dailyMap = {};
      for (let r = DATA_START_ROW; r < lastRow; r++) {
        const dateVal    = matrix[r][ct.dateCol];
        const primaryVal = matrix[r][ct.primaryCol];
        if (!dateVal && dateVal !== 0) continue;

        let dateObj = null;
        if (dateVal instanceof Date) {
          dateObj = new Date(dateVal);
        } else {
          const s = String(dateVal).trim().substring(0, 10);
          if (!s.match(/^\d{4}-\d{2}-\d{2}/)) continue;
          dateObj = new Date(s);
        }
        if (!dateObj || isNaN(dateObj.getTime())) continue;
        dateObj.setHours(0, 0, 0, 0);

        if (dateStart && dateObj < dateStart) continue;
        if (dateEnd   && dateObj > dateEnd)   continue;

        const key = Utilities.formatDate(dateObj, tz, 'yyyy-MM-dd');
        dailyMap[key] = (dailyMap[key] || 0) + (parseInt(primaryVal, 10) || 0);
      }
      allCountriesDaily[ct.name] = dailyMap;
    });

    // ── Agregat toate țările ──
    const allDates = new Set();
    Object.values(allCountriesDaily).forEach(dm => Object.keys(dm).forEach(d => allDates.add(d)));
    const sortedAllDates = Array.from(allDates).sort();

    const aggregatedDaily = {};
    sortedAllDates.forEach(d => {
      aggregatedDaily[d] = 0;
      Object.values(allCountriesDaily).forEach(dm => { aggregatedDaily[d] += (dm[d] || 0); });
    });

    // ── Result per țară ──
    const countriesResult = countries.map(ct => {
      const dm = allCountriesDaily[ct.name];
      const sortedDates = Object.keys(dm).sort();
      const dailyValues = sortedDates.map(d => ({ date: d, value: dm[d] }));
      const total = dailyValues.reduce((s, v) => s + v.value, 0);
      const avgPerDay = dailyValues.length > 0 ? Math.round(total / dailyValues.length) : 0;
      const prevComparison = computePrevPeriodFollowers_(matrix, ct, dateStart, dateEnd, tz, DATA_START_ROW, lastRow);
      return {
        name: ct.name,
        dailyValues,
        total,
        avgPerDay,
        prevTotal: prevComparison.total,
        prevDiff:  total - prevComparison.total,
        prevPct:   prevComparison.total > 0 ? Math.round((total - prevComparison.total) / prevComparison.total * 100) : null
      };
    });

    // ── "Toate" agregat ──
    const allDailyValues = sortedAllDates.map(d => ({ date: d, value: aggregatedDaily[d] }));
    const allTotal = allDailyValues.reduce((s, v) => s + v.value, 0);
    const allAvg   = allDailyValues.length > 0 ? Math.round(allTotal / allDailyValues.length) : 0;
    let allPrevTotal = 0;
    countriesResult.forEach(c => { allPrevTotal += c.prevTotal; });
    const allPrevDiff = allTotal - allPrevTotal;
    const allPrevPct  = allPrevTotal > 0 ? Math.round(allPrevDiff / allPrevTotal * 100) : null;

    return {
      countries: countriesResult,
      all: {
        dailyValues: allDailyValues,
        total: allTotal,
        avgPerDay: allAvg,
        prevTotal: allPrevTotal,
        prevDiff: allPrevDiff,
        prevPct: allPrevPct
      }
    };

  } catch(e) {
    Logger.log('getFollowersData error: ' + e.message + '\n' + e.stack);
    return emptyFollowers_();
  }
}

function emptyFollowers_() {
  return { countries: [], all: { dailyValues: [], total: 0, avgPerDay: 0, prevTotal: 0, prevDiff: 0, prevPct: null } };
}

function computePrevPeriodFollowers_(matrix, ct, dateStart, dateEnd, tz, dataStartRow, lastRow) {
  try {
    if (!dateStart || !dateEnd) return { total: 0 };
    const rangeDays = Math.round((dateEnd - dateStart) / (1000 * 60 * 60 * 24)) + 1;
    const prevEnd   = new Date(dateStart.getTime() - 24 * 60 * 60 * 1000);
    const prevStart = new Date(prevEnd.getTime() - (rangeDays - 1) * 24 * 60 * 60 * 1000);
    prevStart.setHours(0,0,0,0); prevEnd.setHours(23,59,59,999);
    let total = 0;
    for (let r = dataStartRow; r < lastRow; r++) {
      const dateVal = matrix[r][ct.dateCol];
      if (!dateVal && dateVal !== 0) continue;
      let dateObj = dateVal instanceof Date ? new Date(dateVal) : new Date(String(dateVal).trim().substring(0,10));
      if (!dateObj || isNaN(dateObj.getTime())) continue;
      dateObj.setHours(0,0,0,0);
      if (dateObj >= prevStart && dateObj <= prevEnd) {
        total += parseInt(matrix[r][ct.primaryCol], 10) || 0;
      }
    }
    return { total };
  } catch(e) { return { total: 0 }; }
}

// ─────────────────────────────────────────────
// AUDIT LOG
// ─────────────────────────────────────────────
function writeAuditLog(entry) {
  try {
    const ss  = getDb_();
    let sheet = ss.getSheetByName('AUDIT_LOG');

    if (!sheet) {
      sheet = ss.insertSheet('AUDIT_LOG');
      const headers = ['Timestamp', 'Operator', 'Actiune', 'Tara Filtru', 'Data Start', 'Data End', 'Detalii'];
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.getRange(1, 1, 1, headers.length)
        .setFontWeight('bold')
        .setBackground('#1a1a2e')
        .setFontColor('#ffffff');
      sheet.setColumnWidths(1, 7, 140);
      sheet.setFrozenRows(1);
    }

    const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm:ss');
    sheet.appendRow([
      now,
      entry.operator  || 'Necunoscut',
      entry.action    || '',
      entry.country   || '—',
      entry.dateStart || '—',
      entry.dateEnd   || '—',
      entry.details   || ''
    ]);

    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      sheet.getRange(lastRow, 1, 1, 7)
        .setBackground(lastRow % 2 === 0 ? '#f8f9ff' : '#ffffff');
    }

    const actionCell = sheet.getRange(lastRow, 3);
    if (entry.action === 'LOGIN')      actionCell.setFontColor('#05a87e').setFontWeight('bold');
    if (entry.action === 'LOGIN_FAIL') actionCell.setFontColor('#d00000').setFontWeight('bold');
    if (entry.action === 'REFRESH')    actionCell.setFontColor('#4361ee').setFontWeight('bold');
    if (entry.action === 'FILTER')     actionCell.setFontColor('#f77f00').setFontWeight('bold');

  } catch (e) {
    Logger.log('AuditLog error: ' + e.message);
  }
}

function logAction(entry) {
  writeAuditLog(entry);
  return { ok: true };
}

// ─────────────────────────────────────────────
// ACCESS REQUEST
// ─────────────────────────────────────────────
function sendAccessRequest(name, email) {
  try {
    const props = PropertiesService.getScriptProperties();
    const adminEmail = props.getProperty('ADMIN_EMAIL') || 'mihaidelti@gmail.com';

    MailApp.sendEmail({
      to: adminEmail,
      subject: '🔐 Solicitare Acces Dashboard - ' + name,
      body:
        'Salut Mihai,\n\n' +
        'Ai primit o nouă solicitare de acces la Social Media Dashboard:\n\n' +
        '👤 Nume: ' + name + '\n' +
        '📧 Email: ' + email + '\n' +
        '🕐 Data: ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm') + '\n\n' +
        'Pentru a acorda acces, răspunde la acest email cu parola.\n\n' +
        '— Social Media Dashboard'
    });
    return { ok: true };
  } catch (e) {
    Logger.log('Eroare sendEmail: ' + e.message);
    return { ok: false, error: e.message };
  }
}

function debugInspectFB() {
  const ss   = SpreadsheetApp.openById('1IbmOJv5-18sS-VcQDdEjNFeMyyRaMQMlUAzU74QlZHM');
  const fb   = ss.getSheetByName('FB');
  if (!fb) { Logger.log('❌ Sheet FB nu există!'); return; }

  const lastRow = fb.getLastRow();
  const lastCol = fb.getLastColumn();
  Logger.log('📋 Sheet FB — rânduri: ' + lastRow + ', coloane: ' + lastCol);

  const headers = fb.getRange(1, 1, 1, lastCol).getValues()[0];
  Logger.log('🗂️ Header-e: ' + JSON.stringify(headers));
  Logger.log('📌 Coloana 12 (index 11) = "' + headers[11] + '"');

  if (lastRow < 2) { Logger.log('⚠️ Nicio dată în sheet!'); return; }

  const allData = fb.getRange(2, 1, lastRow - 1, lastCol).getValues();

  const countrySet = {};
  let zeroReach = 0;
  let emptyCountry = 0;

  allData.forEach((row, i) => {
    const reach   = row[4];
    const country = row[11];
    if (!reach || reach === '' || isNaN(Number(reach)) || Number(reach) === 0) zeroReach++;
    if (!country || country === '') emptyCountry++;
    const key = String(country || '(gol)').trim();
    countrySet[key] = (countrySet[key] || 0) + 1;
  });

  Logger.log('⚠️ Rânduri cu Reach = 0 sau gol: ' + zeroReach + ' din ' + (lastRow - 1));
  Logger.log('⚠️ Rânduri cu Country gol: ' + emptyCountry + ' din ' + (lastRow - 1));

  const sorted = Object.entries(countrySet).sort((a, b) => b[1] - a[1]);
  Logger.log('🌍 Țări unice în sheet (' + sorted.length + ' total):');
  sorted.forEach(([c, n]) => Logger.log('   "' + c + '" → ' + n + ' rânduri'));

  Logger.log('🔍 Primele 5 rânduri de date:');
  allData.slice(0, 5).forEach((row, i) => {
    Logger.log('  Rând ' + (i+2) + ': pagina="' + row[0] + '" | data="' + row[1] + '" | tip="' + row[2] + '" | reach=' + row[4] + ' | country="' + row[11] + '"');
  });
}
