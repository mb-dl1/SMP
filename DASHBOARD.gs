// DASHBOARD.gs – versiune refactorizată

const DASH_SHEET_NAME = 'DASHBOARD_1';
const FB_SHEET_NAME   = 'FB';

// Coloane FB (0-based)
const COL = {
  pagina:     0,
  data:       1,
  tip:        2,
  descriere:  3,
  reach:      4,
  views:      5,
  reactions:  6,
  comments:   7,
  shares:     8,
  linkClicks: 9,
  link:       10,
  country:    11
};

function refreshDashboard() {
  populateDashboardDropdowns_();
  getDb_().toast('✅ Dropdown-uri actualizate!', 'Dashboard', 3);
}

/**
 * Populează toate dropdown-urile din dashboard (țară + tip postare)
 */
function populateDashboardDropdowns_() {
  const ss       = getDb_();
  const fbSheet  = ss.getSheetByName(FB_SHEET_NAME);
  const dashSheet= ss.getSheetByName(DASH_SHEET_NAME);

  if (!fbSheet || !dashSheet) return;

  const lastRow  = fbSheet.getLastRow();
  if (lastRow < 2) return;

  const data = fbSheet.getRange(2, 1, lastRow - 1, fbSheet.getLastColumn()).getValues();

  const countries = buildUniqueList_(
    data.map(r => r[COL.country]),
    { exclude: ['Unknown', 'Country'] }
  );

  const postTypes = buildUniqueList_(
    data.map(r => r[COL.tip]),
    { exclude: ['Tip'] }
  );

  setDropdown_(dashSheet, 'B2', countries);
  setDropdown_(dashSheet, 'E2', postTypes);
}

/**
 * Creează o listă unică, sortată alfabetic, cu "Toate" în față.
 */
function buildUniqueList_(values, options) {
  options = options || {};
  const exclude = options.exclude || [];

  const cleaned = values
    .map(v => (v || '').toString().trim())
    .filter(v => v && !exclude.includes(v));

  const unique = ['Toate', ...new Set(cleaned)];
  unique.sort((a, b) =>
    a === 'Toate' ? -1 :
    b === 'Toate' ?  1 :
    a.localeCompare(b)
  );
  return unique;
}

/**
 * Setează data validation pentru un dropdown și, dacă e gol, pune "Toate".
 */
function setDropdown_(sheet, a1, list) {
  const range = sheet.getRange(a1);
  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(list, true)
    .setAllowInvalid(false)
    .build();
  range.setDataValidation(rule);
  if (!range.getValue()) {
    range.setValue('Toate');
  }
}

/**
 * Setează perioada la luna trecută.
 */
function setLastMonth() {
  const ss   = getDb_();
  const dash = ss.getSheetByName(DASH_SHEET_NAME);
  if (!dash) return;

  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const end   = new Date(today.getFullYear(), today.getMonth(), 0);

  dash.getRange('B1').setValue(start);
  dash.getRange('E1').setValue(end);

  ss.toast('📅 Setată: luna trecută', 'Dashboard', 3);
}

/**
 * Setează perioada la luna curentă.
 */
function setCurrentMonth() {
  const ss   = getDb_();
  const dash = ss.getSheetByName(DASH_SHEET_NAME);
  if (!dash) return;

  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const end   = new Date(today.getFullYear(), today.getMonth() + 1, 0);

  dash.getRange('B1').setValue(start);
  dash.getRange('E1').setValue(end);

  ss.toast('📅 Setată: luna curentă', 'Dashboard', 3);
}

/**
 * Setează perioada la săptămâna trecută (luni–duminică).
 */
function setLastWeek() {
  const ss   = getDb_();
  const dash = ss.getSheetByName(DASH_SHEET_NAME);
  if (!dash) return;

  const today  = new Date();
  const dayIdx = (today.getDay() + 6) % 7; // 0 = luni, 6 = duminică
  const monday = new Date(today);
  monday.setDate(today.getDate() - dayIdx - 7);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  dash.getRange('B1').setValue(monday);
  dash.getRange('E1').setValue(sunday);

  ss.toast('📅 Setată: săptămâna trecută', 'Dashboard', 3);
}

/**
 * onEdit – doar feedback vizual când se schimbă filtrele.
 */
function onEdit(e) {
  const sheet = e.source.getActiveSheet();
  if (!sheet || sheet.getName() !== DASH_SHEET_NAME) return;

  const cell = e.range.getA1Notation();
  if (['B1', 'E1', 'B2', 'E2'].includes(cell)) {
    e.source.toast('🔄 Filtre actualizate!', 'Dashboard', 2);
  }
}
