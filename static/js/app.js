// ---------- CONFIG ----------
// Leave blank when the page is served by the Flask app itself.
// If you host the front end elsewhere, set this to your Flask URL, e.g. 'https://attendance.example.com'.
const API_URL = '';

const themeToggle = document.getElementById('themeToggle');
const savedTheme = localStorage.getItem('attendance-monitor-theme');
document.documentElement.dataset.theme = savedTheme === 'dark' ? 'dark' : 'light';

if (themeToggle) {
  const updateThemeToggle = () => {
    const isDark = document.documentElement.dataset.theme === 'dark';
    themeToggle.innerHTML = isDark
      ? '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
      : '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
    themeToggle.setAttribute('aria-pressed', String(isDark));
    themeToggle.title = `Switch to ${isDark ? 'light' : 'dark'} mode`;
    themeToggle.setAttribute('aria-label', themeToggle.title);
  };
  updateThemeToggle();
  themeToggle.addEventListener('click', () => {
    const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = nextTheme;
    localStorage.setItem('attendance-monitor-theme', nextTheme);
    updateThemeToggle();
    document.dispatchEvent(new Event('attendance-theme-change'));
  });
}

window.addEventListener('load', async () => {
  let user;
  try {
    user = await api('/api/me', null, { cache: false });
  } catch (e) {
    return;
  }

  currentUser = user;
  if (window.AuthUI) AuthUI.init(user);
  const permissions = user.permissions || { tabs: ['daily', 'matrix', 'inactive', 'summary'], download: true, change_date: true };
  if (user.must_change_password) {
    document.querySelector('.app-layout').classList.add('hidden');
    document.querySelector('.topbar .controls').classList.add('hidden');
    $('exportActions').classList.add('hidden');
    setMsg('Set a new password to access attendance data.');
    if (window.AuthUI) AuthUI.forcePasswordChange();
    return;
  }

  if (user.role === 'business') {
    const businessSelect = $('businessName');
    businessSelect.innerHTML = `<option value="${esc(user.business)}">${esc(user.business)}</option>`;
    businessSelect.value = user.business;
    businessSelect.disabled = true;
  }
  document.querySelectorAll('.tab[data-tab]').forEach(button =>
    button.classList.toggle('hidden', !permissions.tabs.includes(
      button.dataset.tab === 'employee-wise' ? 'daily'
        : ['presence', 'monthly', 'punchout', 'dashboard'].includes(button.dataset.tab) ? 'punchin' : button.dataset.tab
    ))
  );
  // hide the whole Reports group when none of its reports is allowed
  $('reportsGroup')?.classList.toggle('hidden', !document.querySelector('#reportsOptions .tab[data-tab]:not(.hidden)'));
  if (!permissions.download) $('exportActions').classList.add('hidden');
  dateLocked = !permissions.change_date;
  $('date').value = defaultDate([]);      // show yesterday straight away, before any data loads
  if (!permissions.change_date) {
    ['date', 'from', 'to'].forEach(id => {
      const element = $(id);
      if (element) element.disabled = true;
    });
  }

  $('employeeSearch').addEventListener('input', () => {
    selectedEmployeeName = '';
    filterVisibleRows();
  });
  $('employeeSearch').addEventListener('keydown', event => {
    if (event.key === 'Escape') $('employeeSearchOptions').classList.add('hidden');
  });
  $('employeeSearchOptions').addEventListener('click', event => {
    const option = event.target.closest('.employee-search-option');
    if (!option) return;
    selectedEmployeeName = option.dataset.employeeName;
    $('employeeSearch').value = selectedEmployeeName;
    filterVisibleRows();
  });
  document.addEventListener('click', event => {
    if (!$('employeeSearchRow').contains(event.target))
      $('employeeSearchOptions').classList.add('hidden');
  });
  updateLocationTypeOptions();
  // The Dashboard is the landing page for everyone who may see the punch reports (same permission).
  const firstTab = permissions.tabs.includes('punchin')
    ? 'dashboard'
    : ['daily', 'matrix', 'inactive', 'summary'].find(tab => permissions.tabs.includes(tab)) || 'daily';
  showTab(firstTab);
  try {
    await loadBranches();
  } catch (e) {
    setMsg('Error: ' + (e.message || e), true);
  }
});

const LATE_AFTER = 9 * 60 + 10;   // 09:10
const EARLY_BEFORE = 17 * 60;     // 17:00
const PRESENT_MIN = 5 * 60 + 1;   // > 5h -> P (durations are calculated to whole minutes)
const HALF_MIN = 4 * 60;          // 4h through 5h -> H
const HALF_MAX = 5 * 60;          // 5h inclusive
const ABSENT_AFTER = 14 * 60;     // Punch-in after 2 PM -> A

// ---------- Helpers ----------
const $ = id => document.getElementById(id);
const p2 = n => String(n).padStart(2, '0');
const fmtHM = m => m == null ? '' : p2(Math.floor(m / 60)) + ':' + p2(m % 60);   // durations (late, early, worked)
const fmt12 = m => {                                                              // clock times (punch in / out)
  if (m == null) return '';
  const h = Math.floor(m / 60) % 24;
  return p2(h % 12 || 12) + ':' + p2(m % 60) + ' ' + (h < 12 ? 'AM' : 'PM');
};
const dmy = iso => iso.split('-').reverse().join('-');

// Default report date = YESTERDAY (today's punches are still incomplete). If yesterday has no
// data it falls back to the newest earlier date that has data, then to the newest date overall.
function defaultDate(dates) {
  const t = new Date();
  t.setDate(t.getDate() - 1);
  const yesterday = `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}`;
  // Normal users always get yesterday. Users whose date is locked only receive the latest day
  // of data, so they fall back to the newest date that actually has data.
  if (!dateLocked) return yesterday;
  const sorted = [...new Set(dates)].filter(Boolean).sort();
  if (!sorted.length) return yesterday;
  return sorted.includes(yesterday) ? yesterday : (sorted.filter(d => d <= yesterday).pop() || sorted.pop());
}
let dateLocked = false;
const esc = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toMin(s) {
  const m = String(s || '').match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  let h = +m[1];
  if (/pm/i.test(s) && h < 12) h += 12;
  if (/am/i.test(s) && h === 12) h = 0;
  return h * 60 + +m[2];
}

function status(min) {
  return min >= PRESENT_MIN ? 'P' : (min >= HALF_MIN && min <= HALF_MAX ? 'H' : 'A');
}

function durationMinutes(value) {
  const m = String(value || '').match(/^\s*(\d+):([0-5]?\d)(?::([0-5]?\d))?\s*$/);
  return m ? (+m[1] * 60 + +m[2]) : null;
}

// Punch-out without AM/PM (e.g. "04:55") that is earlier than punch-in (or before 08:00 with no
// punch-in) can only be an afternoon time -> treat as PM (04:55 -> 16:55).
function fixOut(inM, outM, raw) {
  if (outM == null || /[ap]m/i.test(String(raw))) return outM;
  if (outM < 12 * 60 && (inM != null ? outM < inM : outM < 8 * 60)) return outM + 12 * 60;
  return outM;
}

function analyse(r) {
  if (!r) return { inM: null, outM: null, work: 0, st: 'A', noOut: false };
  const inM = toMin(r.inT), outM = fixOut(inM, toMin(r.outT), r.outT);
  const work = inM != null && outM != null && outM > inM
    ? outM - inM
    : (inM != null && outM == null ? (durationMinutes(r.dur) || 0) : 0);
  const st = outM == null || (inM != null && inM > ABSENT_AFTER) ? 'A' : status(work);   // no punch-out -> A
  return { inM, outM, work, st, noOut: inM != null && outM == null };   // noOut: punched in, never punched out
}

function employeeWiseAttendance(r) {
  const attendance = analyse(r);
  if (attendance.outM != null && attendance.inM > ABSENT_AFTER
      && attendance.inM <= ABSENT_AFTER + 10) {
    return { ...attendance, st: 'H' };
  }
  return attendance;
}

function employeeIdentity(row) {
  const code = String(row.code || '').trim();
  return code
    ? `code:${code.toUpperCase()}`
    : `name:${String(row.name || '').trim().toUpperCase()}`;
}

const pill = s => `<span class="pill ${s}">${s}</span>`;
// Daily-report status cell: punched in but no punch-out -> red NO OUT PUNCH (still counted as A)
const statusPill = a => a.noOut
  ? '<span class="pill A" style="display:inline-block;width:auto;min-width:0;max-width:none;height:auto;padding:3px 10px;border-radius:6px;background:#DC2626;color:#fff;font-weight:700;white-space:nowrap;line-height:1.3">NO OUT PUNCH</span>'
  : pill(a.st);

// ---------- API ----------
// Responses are cached with NO expiry. They are dropped only when the server reports a new
// data version (X-Data-Version header / /api/version), i.e. when the stored data changed.
const API_CACHE_MAX_ENTRIES = 200;
const API_CACHE_STORAGE_KEY = 'attendance-monitor-api-cache-v1';
const apiResponseCache = new Map();
const apiInflightRequests = new Map();
let apiCacheGeneration = 0;
let dataVersion = null;
restorePersistentApiCache();

function clearApiCache() {
  apiCacheGeneration++;
  apiResponseCache.clear();
  apiInflightRequests.clear();
  attendanceMatrices.clear();
  branchDataCache.clear();
  try { localStorage.removeItem(API_CACHE_STORAGE_KEY); } catch (e) { /* storage unavailable */ }
}

function savePersistentApiCache() {
  try {
    const entries = [...apiResponseCache.entries()].slice(-API_CACHE_MAX_ENTRIES);
    localStorage.setItem(API_CACHE_STORAGE_KEY, JSON.stringify(entries));
  } catch (e) {
    // A large report or unavailable storage should never prevent the live API from loading.
  }
}

function restorePersistentApiCache() {
  try {
    const entries = JSON.parse(localStorage.getItem(API_CACHE_STORAGE_KEY) || '[]');
    if (!Array.isArray(entries)) return;
    entries.slice(-API_CACHE_MAX_ENTRIES).forEach(entry => {
      if (!Array.isArray(entry) || entry.length !== 2) return;
      if (typeof entry[0] !== 'string' || !entry[1] || typeof entry[1] !== 'object') return;
      apiResponseCache.set(entry[0], { data: entry[1].data });
    });
  } catch (e) {
    try { localStorage.removeItem(API_CACHE_STORAGE_KEY); } catch (_) { /* storage unavailable */ }
  }
}

function noteDataVersion(version) {
  if (!version) return;
  if (dataVersion && dataVersion !== version) clearApiCache();
  dataVersion = version;
}

// Ask the server whether the data changed; reload the visible report only if it did.
async function checkDataVersion() {
  const before = dataVersion;
  try { await api('/api/version', null, { cache: false }); } catch (e) { return; }
  if (before && dataVersion !== before && $('syncPanel').classList.contains('hidden'))
    refreshActiveView();
}
setInterval(checkDataVersion, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDataVersion(); });

async function api(path, params, options = {}) {
  const search = new URLSearchParams();
  if (params) {
    Object.entries(params).sort(([a], [b]) => a.localeCompare(b)).forEach(([key, value]) => {
      (Array.isArray(value) ? value : [value]).forEach(item => search.append(key, item));
    });
  }
  const query = search.toString();
  const url = API_URL + path + (query ? '?' + query : '');
  const useCache = options.cache !== false;
  const force = options.force === true;
  const cached = useCache && !force ? apiResponseCache.get(url) : null;
  if (cached) {
    if (!apiInflightRequests.has(url)) {
      let generation = apiCacheGeneration;
      const revalidation = (async () => {
        try {
          const res = await fetch(url, { method: 'GET', cache: 'no-cache' });
          noteDataVersion(res.headers.get('X-Data-Version'));
          generation = apiCacheGeneration;
          if (res.status === 304) return cached.data;
          const data = await res.json();
          if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
          if (data && data.error) throw new Error(data.error);
          if (generation === apiCacheGeneration) {
            apiResponseCache.set(url, { data });
            if (apiResponseCache.size > API_CACHE_MAX_ENTRIES)
              apiResponseCache.delete(apiResponseCache.keys().next().value);
            savePersistentApiCache();
          }
          return data;
        } catch (e) {
          return cached.data;
        } finally {
          if (apiInflightRequests.get(url) === revalidation) apiInflightRequests.delete(url);
        }
      })();
      apiInflightRequests.set(url, revalidation);
    }
    return cached.data;
  }
  if (useCache && !force && apiInflightRequests.has(url))
    return apiInflightRequests.get(url);

  let generation = apiCacheGeneration;
  const request = (async () => {
    try {
      // 'no-cache' = revalidate with the server's ETag (unchanged data comes back as an empty 304)
      const res = await fetch(url, { method: options.method || 'GET', cache: 'no-cache' });
      noteDataVersion(res.headers.get('X-Data-Version'));
      generation = apiCacheGeneration;
      const data = await res.json();
      if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
      if (data && data.error) throw new Error(data.error);
      if (useCache && generation === apiCacheGeneration) {
        apiResponseCache.set(url, { data });
        if (apiResponseCache.size > API_CACHE_MAX_ENTRIES)
          apiResponseCache.delete(apiResponseCache.keys().next().value);
        savePersistentApiCache();
      }
      return data;
    } finally {
      if (apiInflightRequests.get(url) === request) apiInflightRequests.delete(url);
    }
  })();

  if (useCache) apiInflightRequests.set(url, request);
  return request;
}

// ---------- State ----------
const CORE_OFFICES = {
  MAGNUS: ['HEAD OFFICE', 'R&D', 'FR', 'FCO']
};
const CORE_OFFICE_SOURCE_ALIASES = {
  'HEAD OFFICE': 'HEAD OFFICE',
  'R&D': 'MANJERI R&D',
  FR: 'MANJERI FR',
  FCO: 'FCO MANJERI'
};
const BUSINESS_ORDER = ['MAGNUS', 'ALIMS', 'M&D', 'MERCHX', 'HU', 'GRANDIS'];
const BUSINESS_BRANCHES = {
  MAGNUS: ['Manjeri', 'Kasargod', 'Kannur', 'Kuttiyadi', 'Kozhikode', 'Tirur', 'Palakkad', 'Thrissur', 'Ernakulam', 'Alappuzha', 'Kottayam', 'Kollam', 'Trivandrum', 'Marthandam', 'Nagpur', 'Hyderabad', 'Bangalore'],
  ALIMS: ['Bangalore', 'Calicut', 'Kochi', 'Manjeri'],
  'M&D': ['Manjeri', 'Ernakulam'],
  MERCHX: ['Manjeri', 'Kozhikode', 'Thrissur', 'Ernakulam'],
  HU: ['Manjeri'],
  GRANDIS: ['Thoduppuzha', 'Chennai']
};
const BRANCH_SOURCE_ALIASES = {
  'ALIMS|Calicut': 'ALIMS KOZHIKODE',
  'ALIMS|Kochi': 'ALIMS ERNAKULAM',
  'MAGNUS|Kuttiyadi': 'KUTTIYADI',
  'MERCHX|Manjeri': 'MERCHX MANJERI',
  'HU|Manjeri': 'HU MANJERI'
};
function branchSourceName(business, branch) {
  return BRANCH_SOURCE_ALIASES[`${business}|${branch}`]
    || (business === 'MAGNUS' ? branch.toUpperCase() : `${business} ${branch}`.toUpperCase());
}
window.attendanceBranchCatalog = {
  sourcesForBusiness(business) {
    const sources = (BUSINESS_BRANCHES[business] || []).map(branch => branchSourceName(business, branch));
    if (business === 'MAGNUS')
      sources.push(...CORE_OFFICES.MAGNUS.map(branch => CORE_OFFICE_SOURCE_ALIASES[branch]));
    return sources;
  },
  businessForSource(source) {
    const normalized = String(source || '').toUpperCase();
    return BUSINESS_ORDER.find(business =>
      this.sourcesForBusiness(business).some(branch => branch.toUpperCase() === normalized)) || '';
  }
};
let rows = [];              // raw punch rows of the selected branch
let currentUser = null;
let savedMatrix = { dates: [], rows: [] };
let byKey = new Map();      // "date|name" -> row
let names = [];
let availableBranches = [];
let allBusinessType = 'MAGNUS';
let selectedLocationType = 'branch';
let matrixLoadSequence = 0;
const attendanceMatrices = new Map();
const branchDataCache = new Map();

async function loadBranchData(branches) {
  const missing = [...new Set(branches)].filter(branch => !branchDataCache.has(branch.toUpperCase()));
  if (missing.length) {
    const datasets = await api('/api/data-many', { branch: missing });
    missing.forEach(branch => {
      const data = datasets[branch];
      if (!Array.isArray(data)) throw new Error(`Invalid attendance data for ${branch}.`);
      branchDataCache.set(branch.toUpperCase(), data);
    });
  }
  return branches.map(branch => ({ branch, data: branchDataCache.get(branch.toUpperCase()) }));
}

async function loadAttendanceMatrix(branch) {
  const key = String(branch || '').toUpperCase();
  if (!key) throw new Error('A branch is required to load attendance history.');
  if (attendanceMatrices.has(key)) return attendanceMatrices.get(key);

  const matrix = await api('/api/attendance-matrix', { branch });
  if (!matrix || !Array.isArray(matrix.dates) || !Array.isArray(matrix.rows))
    throw new Error(`Invalid attendance matrix for ${branch}.`);
  attendanceMatrices.set(key, matrix);
  return matrix;
}

async function loadAttendanceMatrices(branches) {
  if (!branches.length) return {};
  const matrices = await api('/api/attendance-matrices', { branch: branches });
  const result = {};
  branches.forEach(branch => {
    const matrix = matrices[branch];
    if (!matrix || !Array.isArray(matrix.dates) || !Array.isArray(matrix.rows))
      throw new Error(`Invalid attendance matrix for ${branch}.`);
    attendanceMatrices.set(branch.toUpperCase(), matrix);
    result[branch] = matrix;
  });
  return result;
}

function findInactiveEmployees(matrix, nDays = 4) {
  const dates = (matrix.dates || [])
    .filter(day => (matrix.rows || []).some(row => String(row.statuses?.[day] || '').trim()))
    .sort();
  if (dates.length < nDays) return [];

  const latestDates = dates.slice(-nDays);
  return matrix.rows.filter(row => latestDates.every(day =>
    String(row.statuses?.[day] || '').trim().toUpperCase() === 'A'
  ));
}

function findInactiveEmployeesForDate(matrix, targetDate, nDays = 4) {
  const dates = (matrix.dates || [])
    .filter(day => day <= targetDate)
    .filter(day => (matrix.rows || []).some(row => String(row.statuses?.[day] || '').trim()))
    .sort();
  if (dates.length < nDays) return [];

  const latestDates = dates.slice(-nDays);
  return (matrix.rows || []).filter(row => latestDates.every(day =>
    String(row.statuses?.[day] || '').trim().toUpperCase() === 'A'
  ));
}

function inactiveEmployeeKeys(branch, sourceRows = [], nDays = 4) {
  const matrix = attendanceMatrices.get(String(branch || '').toUpperCase());
  if (!matrix) return null;
  const inactiveRows = findInactiveEmployees(matrix, nDays);
  const normalized = addEmployeeCodes({ ...matrix, rows: inactiveRows }, sourceRows);
  return new Set(normalized.rows.map(employeeIdentity));
}

function inactiveEmployeeKeysForDate(branch, sourceRows = [], targetDate, nDays = 4) {
  const matrix = attendanceMatrices.get(String(branch || '').toUpperCase());
  if (!matrix || !targetDate) return null;
  const inactiveRows = findInactiveEmployeesForDate(matrix, targetDate, nDays);
  const normalized = addEmployeeCodes({ ...matrix, rows: inactiveRows }, sourceRows);
  return new Set(normalized.rows.map(employeeIdentity));
}

function inactiveEmployeeKeysFromRows(sourceRows, nDays = 4) {
  const dates = [...new Set(sourceRows.map(row => row.d).filter(Boolean))].sort();
  if (dates.length < nDays) return new Set();

  const latestDates = dates.slice(-nDays);
  const employees = new Set();
  const byDay = new Map();
  sourceRows.forEach(row => {
    const identity = employeeIdentity(row);
    employees.add(identity);
    byDay.set(`${row.d}|${identity}`, row);
  });
  return new Set([...employees].filter(identity =>
    latestDates.every(day => analyse(byDay.get(`${day}|${identity}`)).st === 'A')
  ));
}

function indexRows() {
  byKey = new Map();
  const employees = new Map();
  rows.forEach(row => {
    const identity = employeeIdentity(row);
    byKey.set(row.d + '|' + identity, row);
    if (!employees.has(identity))
      employees.set(identity, { key: identity, name: row.name, code: row.code || '' });
  });
  names = [...employees.values()].sort((a, b) =>
    a.name.localeCompare(b.name) || String(a.code).localeCompare(String(b.code))
  );
}

function addEmployeeCodes(matrix, sourceRows) {
  const codeByName = new Map();
  sourceRows.forEach(row => {
    const name = String(row.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const code = String(row.code || '').trim();
    if (name && code && !codeByName.has(name)) codeByName.set(name, code);
  });

  const uniqueRows = new Map();
  (matrix.rows || []).forEach(row => {
    const nameKey = String(row.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const code = String(row.code || '').trim() || codeByName.get(nameKey) || '';
    const key = code ? `code:${code.toUpperCase()}` : `name:${String(row.name || '').trim().toUpperCase()}`;
    const existing = uniqueRows.get(key);
    if (!existing) {
      uniqueRows.set(key, { ...row, code, statuses: { ...(row.statuses || {}) } });
      return;
    }
    Object.entries(row.statuses || {}).forEach(([day, value]) => {
      if (!existing.statuses[day]) existing.statuses[day] = value;
    });
  });

  return { ...matrix, rows: [...uniqueRows.values()] };
}

function setMsg(text, isError = false) {
  const el = $('msg');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

// ---------- Daily ----------
function renderDaily() {
  const d = $('date').value;
  const heads = ['SL NO', 'EMP NAME', 'PUNCH IN TIME', 'LATE TIME', 'PUNCH OUT',
    'EARLY LEAVING TIME', 'TOTAL WORKING HOURS', 'STATUS'];
  $('dailyHead').innerHTML = heads.map(h => `<th>${h}</th>`).join('');

  const branch = $('branch').selectedOptions[0]?.dataset.source || $('branch').value;
  const inactiveKeys = inactiveEmployeeKeysForDate(branch, rows, d);
  const cnt = { P: 0, H: 0, A: 0 };
  const activeNames = inactiveKeys
    ? names.filter(employee => !inactiveKeys.has(employee.key))
    : names;
  $('dailyBody').innerHTML = activeNames.map((employee, i) => {
    const a = analyse(byKey.get(d + '|' + employee.key));
    cnt[a.st]++;
    const afterTwoPm = a.inM != null && a.inM > ABSENT_AFTER;
    const late = !afterTwoPm && a.inM != null && a.inM > LATE_AFTER ? fmtHM(a.inM - LATE_AFTER) : '';
    const early = a.outM != null && a.outM < EARLY_BEFORE ? fmtHM(EARLY_BEFORE - a.outM) : '';
    const out = a.outM != null
      ? fmt12(a.outM)
      : (a.inM != null ? '<span class="no-out">No out punch</span>' : '');
    return `<tr class="${afterTwoPm ? 'after-2pm' : ''}" data-employee-key="${esc(employee.key)}">
      <td>${i + 1}</td><td class="name">${esc(employee.name)}${employee.code ? ` <small>(${esc(employee.code)})</small>` : ''}</td>
      <td>${fmt12(a.inM)}</td>
      <td class="late">${late}</td>
      <td>${out}</td>
      <td class="early">${early}</td>
      <td>${fmtHM(a.work)}</td>
      <td>${statusPill(a)}</td></tr>`;
  }).join('') || `<tr><td colspan="8" class="empty">No data</td></tr>`;

  $('cards').innerHTML = [['P', 'Present'], ['H', 'Half-day'], ['A', 'Absent']].map(([k, l]) =>
    `<div class="card"><div class="label">${l}</div><div class="value">${cnt[k]}</div></div>`).join('');
  filterVisibleRows();
}

const employeeRangeMonths = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const employeeWeekdays = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
let employeeRange = { start: '', end: '' };
let employeeRangeDraft = null;
let employeeCalendarMonth = '';

function localDateIso(date) {
  return `${date.getFullYear()}-${p2(date.getMonth() + 1)}-${p2(date.getDate())}`;
}

function rangeDateLabel(start, end) {
  if (!start || !end) return 'Pick a start and end date';
  return start === end ? dmy(start) : `${dmy(start)} – ${dmy(end)}`;
}

function renderEmployeeRangeCalendar() {
  const container = $('employeeRangeCalendar');
  if (!container) return;
  const base = employeeCalendarMonth || employeeRange.start || $('date').value || localDateIso(new Date());
  const [year, month] = base.split('-').map(Number);
  const firstMonth = new Date(year, month - 1, 1);
  const start = employeeRangeDraft?.start || '';
  const end = employeeRangeDraft?.end || '';
  const months = [0, 1].map(offset => {
    const current = new Date(firstMonth.getFullYear(), firstMonth.getMonth() + offset, 1);
    const days = new Date(current.getFullYear(), current.getMonth() + 1, 0).getDate();
    const leading = current.getDay();
    const cellCount = Math.ceil((leading + days) / 7) * 7;
    const cells = Array.from({ length: cellCount }, (_, index) => {
      const day = new Date(current.getFullYear(), current.getMonth(), index - leading + 1);
      const iso = localDateIso(day);
      const selected = iso === start || iso === end;
      const inRange = start && end && iso > start && iso < end;
      return `<button type="button" class="employee-range-day${day.getMonth() !== current.getMonth() ? ' outside' : ''}${selected ? ' selected' : ''}${inRange ? ' in-range' : ''}"
        data-range-day="${iso}" aria-label="${dmy(iso)}"${selected ? ' aria-pressed="true"' : ' aria-pressed="false"'}>${day.getDate()}</button>`;
    }).join('');
    return `<section class="employee-range-month">
      <h3>${employeeRangeMonths[current.getMonth()]} ${current.getFullYear()}</h3>
      <div class="employee-range-weekdays">${employeeWeekdays.map(day => `<span>${day}</span>`).join('')}</div>
      <div class="employee-range-days">${cells}</div>
    </section>`;
  }).join('');
  container.innerHTML = months;
  $('employeeRangeSelection').textContent = rangeDateLabel(start, end);
  $('employeeRangeApply').disabled = !start || !end || dateLocked;
  $('employeeRangePrev').disabled = dateLocked;
  $('employeeRangeNext').disabled = dateLocked;
}

function updateEmployeeRangeButton() {
  const button = $('employeeRangeButton');
  if (!button) return;
  button.disabled = dateLocked;
  $('employeeRangeLabel').textContent = rangeDateLabel(employeeRange.start, employeeRange.end);
}

function setEmployeeRangePreset(preset) {
  const today = new Date();
  const todayIso = localDateIso(today);
  let start, end = todayIso;
  if (preset === 'all') {
    const dates = rows.map(row => row.d).filter(Boolean).sort();
    start = dates[0] || todayIso;
    end = dates[dates.length - 1] || todayIso;
  } else if (preset === 'yesterday') {
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    start = end = localDateIso(yesterday);
  } else if (preset === 'last7' || preset === 'last30') {
    const days = preset === 'last7' ? 7 : 30;
    start = localDateIso(new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1));
  } else if (preset === 'thisMonth') {
    start = localDateIso(new Date(today.getFullYear(), today.getMonth(), 1));
  } else if (preset === 'lastMonth') {
    start = localDateIso(new Date(today.getFullYear(), today.getMonth() - 1, 1));
    end = localDateIso(new Date(today.getFullYear(), today.getMonth(), 0));
  } else if (preset === 'today') {
    start = todayIso;
  } else {
    employeeRangeDraft = { start: '', end: '' };
    document.querySelectorAll('[data-range-preset]').forEach(button =>
      button.classList.toggle('active', button.dataset.rangePreset === preset)
    );
    renderEmployeeRangeCalendar();
    return;
  }
  employeeRangeDraft = { start, end };
  employeeCalendarMonth = `${start.slice(0, 7)}-01`;
  document.querySelectorAll('[data-range-preset]').forEach(button =>
    button.classList.toggle('active', button.dataset.rangePreset === preset)
  );
  renderEmployeeRangeCalendar();
}

function renderEmployeeWise() {
  const selectedDate = $('date').value;
  if (dateLocked) employeeRange = { start: selectedDate, end: selectedDate };
  else if (!employeeRange.start && selectedDate) employeeRange = { start: selectedDate, end: selectedDate };
  updateEmployeeRangeButton();

  const { start, end } = employeeRange;
  const dateCount = start && end && start <= end
    ? Math.round((new Date(`${end}T00:00:00`) - new Date(`${start}T00:00:00`)) / 86400000) + 1
    : 0;
  const selectedDates = [];
  for (let offset = 0; offset < dateCount; offset++) {
    const current = new Date(`${start}T00:00:00`);
    current.setDate(current.getDate() + offset);
    selectedDates.push(localDateIso(current));
  }
  const activeNames = names.filter(employee => selectedDates.some(date => {
    const attendance = employeeWiseAttendance(byKey.get(date + '|' + employee.key));
    return ['P', 'H'].includes(attendance.st) || attendance.noOut;
  }));
  const reportRows = [];
  selectedDates.forEach(date => activeNames.forEach(employee => reportRows.push({ date, employee })));
  $('employeeWiseHint').textContent = start && end
    ? `${rangeDateLabel(start, end)} · ${reportRows.length} employee-day${reportRows.length === 1 ? '' : 's'}`
    : 'Select a date range to view attendance.';
  $('employeeWiseBody').innerHTML = reportRows.map(({ date, employee }) => {
    const attendance = employeeWiseAttendance(byKey.get(date + '|' + employee.key));
    const afterTwoPm = attendance.inM != null && attendance.inM > ABSENT_AFTER;
    return `<tr class="${afterTwoPm ? 'after-2pm' : ''}">
      <td>${dmy(date)}</td>
      <td class="name">${esc(employee.name)}</td>
      <td>${fmt12(attendance.inM)}</td>
      <td>${fmt12(attendance.outM)}</td>
      <td>${statusPill(attendance)}</td></tr>`;
  }).join('') || '<tr><td colspan="5" class="empty">No attendance for this range.</td></tr>';
  filterVisibleRows();
}

function openEmployeeRangePicker() {
  if (dateLocked) return;
  employeeRangeDraft = { ...employeeRange };
  employeeCalendarMonth = `${employeeRange.start || $('date').value || localDateIso(new Date())}`.slice(0, 7) + '-01';
  document.querySelectorAll('[data-range-preset]').forEach(button => button.classList.remove('active'));
  $('employeeRangePicker').hidden = false;
  $('employeeRangeButton').setAttribute('aria-expanded', 'true');
  renderEmployeeRangeCalendar();
}

function closeEmployeeRangePicker() {
  $('employeeRangePicker').hidden = true;
  $('employeeRangeButton').setAttribute('aria-expanded', 'false');
  $('employeeRangeButton').focus();
}

function chooseEmployeeRangeDay(date) {
  const draft = employeeRangeDraft || { start: '', end: '' };
  if (!draft.start || draft.end) {
    employeeRangeDraft = { start: date, end: '' };
  } else {
    employeeRangeDraft = date < draft.start
      ? { start: date, end: draft.start }
      : { start: draft.start, end: date };
  }
  document.querySelectorAll('[data-range-preset]').forEach(button =>
    button.classList.toggle('active', button.dataset.rangePreset === 'custom')
  );
  renderEmployeeRangeCalendar();
}

function applyEmployeeRange() {
  if (!employeeRangeDraft?.start || !employeeRangeDraft?.end || dateLocked) return;
  employeeRange = { ...employeeRangeDraft };
  closeEmployeeRangePicker();
  renderEmployeeWise();
}

// ---------- Matrix ----------
function renderMatrix() {
  const f = $('from').value, t = $('to').value;
  if (!f || !t || f > t) { $('matrixTable').innerHTML = ''; return; }

  const days = [];
  for (let d = new Date(f + 'T00:00:00'); d <= new Date(t + 'T00:00:00') && days.length < 92; d.setDate(d.getDate() + 1))
    days.push(d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()));

  const head = `<tr><th class="corner code-corner">EMP CODE</th><th class="name-corner">EMP NAME</th>` +
    `<th class="matrix-total-p">P</th><th class="matrix-total-a">A</th>` +
    `<th class="matrix-total-h">H</th><th class="matrix-total-nop">NOP</th>` +
    days.map(day => `<th class="${new Date(`${day}T00:00:00`).getDay() === 0 ? 'sunday' : ''}">${dmy(day)}</th>`).join('') + `</tr>`;

  const visibleRows = savedMatrix.rows.filter(({ statuses }) =>
    days.some(day => ['P', 'H', 'NOP', 'NO OUT PUNCH'].includes(statuses[day]))
  );
  const body = visibleRows.map(({ code, name, statuses }) => {
    const totals = { P: 0, A: 0, H: 0, NOP: 0 };
    days.forEach(day => {
      const value = statuses[day] === 'NO OUT PUNCH' ? 'NOP' : statuses[day];
      if (value === 'A' && new Date(`${day}T00:00:00`).getDay() === 0) return;
      if (value in totals) totals[value]++;
    });
    const cells = days.map(x => {
      const value = statuses[x];
      const sundayClass = new Date(`${x}T00:00:00`).getDay() === 0 ? ' class="sunday"' : '';
      const statusPill = value === 'NOP' || value === 'NO OUT PUNCH'
        ? '<span class="pill no-out">NOP</span>'
        : value ? pill(value) : '';
      return `<td${sundayClass}>${statusPill}</td>`;
    }).join('');
    return `<tr><td class="emp-code">${esc(code)}</td><td class="emp">${esc(name)}</td>` +
      `<td class="matrix-total-p">${totals.P}</td><td class="matrix-total-a">${totals.A}</td>` +
      `<td class="matrix-total-h">${totals.H}</td><td class="matrix-total-nop">${totals.NOP}</td>${cells}</tr>`;
  }).join('') || `<tr><td class="empty" colspan="${days.length + 6}">No employees had attendance during this date range.</td></tr>`;

  $('matrixTable').innerHTML = `<thead>${head}</thead><tbody>${body}</tbody>`;
  filterVisibleRows();
}

let selectedEmployeeName = '';

function filterVisibleRows() {
  const query = $('employeeSearch')?.value.trim().toLocaleLowerCase() || '';
  const activeView = ['daily', 'employee-wise', 'matrix', 'inactive', 'summary']
    .find(id => !$(`${id}`).classList.contains('hidden'));
  const options = $('employeeSearchOptions');
  if (!activeView || activeView === 'summary') {
    options?.classList.add('hidden');
    return;
  }
  const table = document.querySelector(`#${activeView} table`);
  if (!table) return;
  const columns = { daily: [1], 'employee-wise': [1], matrix: [0, 1], inactive: [0, 1], summary: [1] }[activeView];
  const nameColumn = { daily: 1, 'employee-wise': 1, matrix: 1, inactive: 1 }[activeView];
  const employeeRows = [...table.querySelectorAll('tbody tr')].filter(row => !row.querySelector('.empty'));
  const matchingNames = [...new Set(employeeRows
    .map(row => row.cells[nameColumn]?.textContent.trim())
    .filter(name => name && name.toLocaleLowerCase().includes(query)))].slice(0, 20);
  options.replaceChildren();
  matchingNames.forEach(name => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'employee-search-option';
    option.setAttribute('role', 'option');
    option.dataset.employeeName = name;
    option.textContent = name;
    options.appendChild(option);
  });
  options.classList.toggle('hidden', !query || Boolean(selectedEmployeeName) || !matchingNames.length);

  table.querySelectorAll('tbody tr').forEach(row => {
    if (row.querySelector('.empty')) {
      row.classList.remove('hidden');
      return;
    }
    const name = row.cells[nameColumn]?.textContent.trim().toLocaleLowerCase() || '';
    const matchesName = selectedEmployeeName
      ? name === selectedEmployeeName.toLocaleLowerCase()
      : name.includes(query);
    const matchesOtherColumn = !selectedEmployeeName && columns
      .filter(index => index !== nameColumn)
      .some(index => (row.cells[index]?.textContent || '').toLocaleLowerCase().includes(query));
    row.classList.toggle('hidden', Boolean(query) && !matchesName && !matchesOtherColumn);
  });
  if (activeView === 'daily') {
    const counts = { P: 0, H: 0, A: 0 };
    const branch = $('branch').selectedOptions[0]?.dataset.source || $('branch').value;
    const inactiveKeys = inactiveEmployeeKeysForDate(branch, rows, $('date').value);
    table.querySelectorAll('tbody tr:not(.hidden)').forEach(row => {
      if (inactiveKeys?.has(row.dataset.employeeKey)) return;
      let status = row.cells[7]?.textContent.trim();
      if (status === 'NO OUT PUNCH') status = 'A';   // counted as absent
      if (status in counts) counts[status]++;
    });
    if (!inactiveKeys) counts.A = '—';
    $('cards').innerHTML = [['P', 'Present'], ['H', 'Half-day'], ['A', 'Absent']].map(([key, label]) =>
      `<div class="card"><div class="label">${label}</div><div class="value">${counts[key]}</div></div>`).join('');
  }
}

function setMonthRange() {
  const d = $('date').value;
  if (!d) return;
  const [y, m] = d.split('-').map(Number);
  $('from').value = `${y}-${p2(m)}-01`;
  $('to').value = `${y}-${p2(m)}-${p2(new Date(y, m, 0).getDate())}`;
}

// ---------- Load ----------
async function loadMatrix(sourceBranch) {
  const branch = sourceBranch || $('branch').selectedOptions[0]?.dataset.source || $('branch').value;
  if (!branch) return;

  const requestId = ++matrixLoadSequence;
  savedMatrix = { dates: [], rows: [] };
  $('matrixTable').innerHTML = '<tbody><tr><td class="empty">Loading status matrix…</td></tr></tbody>';
  try {
    const matrix = await api('/api/matrix', { branch });
    const selected = $('branch').selectedOptions[0];
    const currentBranch = selected?.dataset.source || $('branch').value;
    if (requestId !== matrixLoadSequence || currentBranch !== branch) return;
    savedMatrix = addEmployeeCodes(matrix, rows);
    renderMatrix();
  } catch (e) {
    const selected = $('branch').selectedOptions[0];
    const currentBranch = selected?.dataset.source || $('branch').value;
    if (requestId !== matrixLoadSequence || currentBranch !== branch) return;
    console.error('Status matrix could not be loaded:', e);
    $('matrixTable').innerHTML =
      `<tbody><tr><td class="empty">Could not load status matrix: ${esc(e.message || e)}</td></tr></tbody>`;
    setMsg('Status matrix load failed: ' + (e.message || e), true);
  }
}

async function loadBranch() {
  setMsg('Loading…');
  try {
    const selectedBranch = $('branch').selectedOptions[0];
    const sourceBranch = selectedBranch?.dataset.source || $('branch').value;
    const [{ data: branchRows }] = await loadBranchData([sourceBranch]);
    rows = branchRows;
    indexRows();
    let attendanceMatrixError = null;
    try {
      await loadAttendanceMatrix(sourceBranch);
    } catch (error) {
      attendanceMatrices.delete(sourceBranch.toUpperCase());
      attendanceMatrixError = error;
      console.error('Attendance history could not be loaded:', error);
    }
    if (!$('date').value || (dateLocked && !rows.some(r => r.d === $('date').value)))
      $('date').value = defaultDate(rows.map(r => r.d));
    setMonthRange();
    renderDaily();
    renderEmployeeWise();
    if (!$('matrix').classList.contains('hidden')) await loadMatrix(sourceBranch);
    if (attendanceMatrixError)
      setMsg(`Inactive status unavailable: ${attendanceMatrixError.message || attendanceMatrixError}`, true);
    else
      setMsg('');
  } catch (e) { setMsg('Error: ' + (e.message || e), true); }
}

function appendSyncLog(message) {
  const logElement = $('syncLog');
  logElement.textContent += `${message}\n`;
  logElement.scrollTop = logElement.scrollHeight;
}

const SYNC_BUTTON = { archive: 'syncArchive', fetch: 'syncFetchData', settings: 'syncFetchDays' };

function showDeveloperSyncPanel(action) {
  ['dashboard', 'daily', 'employee-wise', 'matrix', 'inactive', 'summary', 'punchin', 'punchout', 'presence', 'monthly'].forEach(id => $(id)?.classList.add('hidden'));
  $('dateFilter').classList.remove('hidden');
  $('employeeRangeControl').classList.add('hidden');
  $('employeeRangePicker').hidden = true;
  $('employeeRangeButton').setAttribute('aria-expanded', 'false');
  $('syncPanel').classList.remove('hidden');
  $('employeeSearchRow').classList.add('hidden');
  document.querySelectorAll('.tab[data-tab]').forEach(button => button.classList.remove('active'));
  document.querySelectorAll('.sync-action').forEach(button =>
    button.classList.toggle('active', button.id === SYNC_BUTTON[action])
  );
  ['exportPdf', 'exportAll', 'exportMatrixPdf', 'exportInactivePdf', 'exportSummaryPdf', 'exportMonthlyPdf', 'exportEmployeeWisePdf']
    .forEach(id => $(id)?.classList.add('hidden'));
  $('syncTitle').textContent = action === 'archive' ? 'Archive Attendance' : 'Fetch Attendance Data';
  $('syncLog').textContent = '';
  $('fetchDaysPanel')?.classList.add('hidden');
  $('syncStatus').className = 'sync-status';
  $('syncStatus').style.color = '';
  $('syncStatus').textContent = action === 'archive' ? "Archiving yesterday's attendance..." : 'Starting the attendance fetch...';
}

async function runDeveloperSyncAction(action) {
  showDeveloperSyncPanel(action);
  const buttons = [$('syncArchive'), $('syncFetchData')];
  buttons.forEach(button => { button.disabled = true; });
  try {
    if (action === 'archive') {
      const result = await api('/api/developer/archive', null, { method: 'POST', cache: false });
      appendSyncLog(result.message);
      $('syncStatus').textContent = 'Archive completed.';
      $('syncStatus').classList.add('success');
      return;
    }

    const response = await fetch(API_URL + '/api/developer/fetch-data', {
      method: 'POST',
      headers: { Accept: 'text/event-stream' },
      cache: 'no-store'
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || `Request failed (${response.status})`);
    }
    if (!response.body) throw new Error('This browser cannot stream fetch logs.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    let completion = null;
    const consume = block => {
      if (!block.trim()) return;
      const eventName = block.match(/^event:\s*(.+)$/m)?.[1];
      const data = block.split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim())
        .join('\n');
      if (!data) return;
      const payload = JSON.parse(data);
      if (eventName === 'log') appendSyncLog(payload.message);
      if (eventName === 'done') completion = payload;
    };
    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value || new Uint8Array(), { stream: !done });
      const blocks = pending.split(/\r?\n\r?\n/);
      pending = blocks.pop();
      blocks.forEach(consume);
      if (done) break;
    }
    consume(pending);
    if (!completion) throw new Error('Fetch log stream ended without a completion status.');
    clearApiCache();
    $('syncStatus').textContent = completion.message;
    $('syncStatus').classList.add(completion.ok ? 'success' : 'error');
  } catch (error) {
    const raw = error.message || String(error);
    const busy = /already running/i.test(raw);
    // the server allows one sync action at a time: explain what to do instead of just showing the raw error
    $('syncStatus').textContent = busy
      ? 'Another sync (fetch or archive) is still running on the server. Wait for it to finish, then try again.'
      : raw;
    $('syncStatus').classList.add(busy ? 'warn' : 'error');
    if (busy) {
      $('syncStatus').style.color = '#8f5f0c';
      appendSyncLog('The server is already busy with a sync. If nothing has been running for several minutes, '
        + 'the lock may be stuck: restart the server and click again.');
    } else {
      $('syncStatus').style.color = '';
      appendSyncLog(`ERROR: ${raw}`);
    }
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

window.runDeveloperSyncAction = runDeveloperSyncAction;

// ---------- Developer: how many days to fetch / keep ----------
function showFetchDays(settings) {
  const input = $('fetchDaysInput');
  input.min = settings.min;
  input.max = settings.max;
  input.value = settings.fetch_days;
  input.dataset.current = settings.fetch_days;
  $('syncStatus').textContent = `Currently the last ${settings.fetch_days} days (${dmy(settings.start)} to ${dmy(settings.end)}).`;
  $('fetchDaysHint').textContent = `Allowed: ${settings.min} to ${settings.max} days. The daily fetch and Archive keep only this many days; `
    + `older rows are deleted. Default from .env: ${settings.default_days}.`;
}

async function openFetchDaysSettings() {
  showDeveloperSyncPanel('settings');
  $('syncTitle').textContent = 'Fetch Days';
  $('syncStatus').textContent = 'Loading...';
  $('fetchDaysPanel').classList.remove('hidden');
  try {
    showFetchDays(await api('/api/developer/settings', null, { cache: false }));
  } catch (error) {
    $('syncStatus').textContent = error.message || String(error);
    $('syncStatus').classList.add('error');
  }
}

async function saveFetchDays(thenFetch) {
  const input = $('fetchDaysInput');
  const days = Number(input.value);
  const min = Number(input.min), max = Number(input.max), current = Number(input.dataset.current);
  const status = $('syncStatus');
  status.classList.remove('success', 'error');
  if (!Number.isInteger(days) || days < min || days > max) {
    status.textContent = `Enter a whole number of days between ${min} and ${max}.`;
    status.classList.add('error');
    return;
  }
  if (days < current && !confirm(
    `Reducing from ${current} to ${days} days will DELETE attendance rows older than ${days} days `
    + 'at the next fetch or Archive. Continue?')) return;

  const buttons = [$('fetchDaysSave'), $('fetchDaysSaveFetch')];
  buttons.forEach(button => { button.disabled = true; });
  try {
    const response = await fetch(API_URL + '/api/developer/settings', {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fetch_days: days })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    showFetchDays(data);
    status.textContent = data.message;
    status.classList.add('success');
    if (thenFetch) await runDeveloperSyncAction('fetch');
  } catch (error) {
    status.textContent = error.message || String(error);
    status.classList.add('error');
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

window.openFetchDaysSettings = openFetchDaysSettings;

function setReportsOpen(open) {
  const toggle = $('reportsToggle'), options = $('reportsOptions');
  if (!toggle || !options) return;
  toggle.setAttribute('aria-expanded', String(open));
  options.hidden = !open;
}
$('reportsToggle')?.addEventListener('click', () =>
  setReportsOpen($('reportsToggle').getAttribute('aria-expanded') !== 'true')
);

function showTab(tab) {
  $('syncPanel').classList.add('hidden');
  document.querySelectorAll('.sync-action').forEach(button => button.classList.remove('active'));
  ['dashboard', 'daily', 'employee-wise', 'matrix', 'inactive', 'summary', 'punchin', 'punchout', 'presence', 'monthly'].forEach(id => $(id)?.classList.toggle('hidden', id !== tab));
  $('dateFilter').classList.toggle('hidden', tab === 'employee-wise');
  $('employeeRangeControl').classList.toggle('hidden', tab !== 'employee-wise');
  $('employeeRangePicker').hidden = true;
  $('employeeRangeButton').setAttribute('aria-expanded', 'false');
  $('employeeSearchRow').classList.toggle('hidden', ['dashboard', 'summary', 'punchin', 'punchout', 'presence'].includes(tab));
  document.querySelector('.status-search-row')?.classList.toggle('hidden', tab === 'dashboard');   // no status line on the dashboard
  document.querySelectorAll('.tab[data-tab]').forEach(button =>
    button.classList.toggle('active', button.dataset.tab === tab)
  );
  $('exportPdf').classList.toggle('hidden', tab !== 'daily');
  $('exportAll').classList.toggle('hidden', tab !== 'daily');
  $('exportMatrixPdf').classList.toggle('hidden', tab !== 'matrix');
  $('exportInactivePdf').classList.toggle('hidden', tab !== 'inactive');
  $('exportSummaryPdf').classList.toggle('hidden', tab !== 'summary');
  $('exportMonthlyPdf')?.classList.toggle('hidden', tab !== 'monthly');
  $('exportEmployeeWisePdf')?.classList.toggle('hidden', tab !== 'employee-wise');
  refreshActiveView();
  filterVisibleRows();
}

document.querySelectorAll('.tab[data-tab]').forEach(button =>
  button.addEventListener('click', () => showTab(button.dataset.tab))
);
const bind = (id, event, handler) => {
  const element = $(id);
  if (element) element[event] = handler;
};
bind('employeeRangeButton', 'onclick', () => {
  if ($('employeeRangePicker').hidden) openEmployeeRangePicker();
  else closeEmployeeRangePicker();
});
bind('employeeRangeCalendar', 'onclick', event => {
  const day = event.target.closest('[data-range-day]');
  if (day) chooseEmployeeRangeDay(day.dataset.rangeDay);
});
bind('employeeRangePrev', 'onclick', () => {
  const [year, month] = employeeCalendarMonth.split('-').map(Number);
  employeeCalendarMonth = localDateIso(new Date(year, month - 2, 1));
  renderEmployeeRangeCalendar();
});
bind('employeeRangeNext', 'onclick', () => {
  const [year, month] = employeeCalendarMonth.split('-').map(Number);
  employeeCalendarMonth = localDateIso(new Date(year, month, 1));
  renderEmployeeRangeCalendar();
});
document.querySelectorAll('[data-range-preset]').forEach(button =>
  button.addEventListener('click', () => setEmployeeRangePreset(button.dataset.rangePreset))
);
bind('employeeRangeCancel', 'onclick', closeEmployeeRangePicker);
bind('employeeRangeApply', 'onclick', applyEmployeeRange);
document.addEventListener('pointerdown', event => {
  const picker = $('employeeRangePicker');
  if (picker && !picker.hidden && !picker.contains(event.target) && !$('employeeRangeButton').contains(event.target)) {
    picker.hidden = true;
    $('employeeRangeButton').setAttribute('aria-expanded', 'false');
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('employeeRangePicker') && !$('employeeRangePicker').hidden)
    closeEmployeeRangePicker();
});
bind('branch', 'onchange', () => {
  $('date').value = '';
  refreshActiveView();
});
bind('locationType', 'onchange', () => {
  if ($('businessName').value === 'ALL') allBusinessType = $('locationType').value;
  else selectedLocationType = $('locationType').value;
  updateBranchOptions(false).then(refreshActiveView);
});
bind('businessName', 'onchange', () => {
  updateLocationTypeOptions();
  updateBranchOptions(false).then(refreshActiveView);
});
bind('date', 'onchange', () => {
  setMonthRange();
  renderDaily();
  renderEmployeeWise();
  renderMatrix();
  if (!$('summary').classList.contains('hidden')) loadSummary();
  if (window.dashboardOpen?.()) loadDashboard();
  if (window.punchinOpen?.()) loadPunchin();
  if (window.punchoutOpen?.()) loadPunchout();
  if (window.monthlyOpen?.()) loadMonthly();
});
bind('from', 'onchange', renderMatrix);
bind('to', 'onchange', renderMatrix);
bind('exportPdf', 'onclick', exportBranchPdf);
bind('exportAll', 'onclick', exportAllPdf);
bind('exportMatrixPdf', 'onclick', exportMatrixPdf);
bind('exportInactivePdf', 'onclick', exportInactivePdf);
bind('exportSummaryPdf', 'onclick', exportSummaryPdf);
bind('exportEmployeeWisePdf', 'onclick', exportEmployeeWisePdf);
bind('fetchDaysSave', 'onclick', () => saveFetchDays(false));
bind('fetchDaysSaveFetch', 'onclick', () => saveFetchDays(true));
bind('refresh', 'onclick', () => refreshActiveView(true)); // reload whatever view is open

async function refreshActiveView(force = false) {
  if (!$('branch').value) return;
  if (force) clearApiCache();
  const activeTab = ['dashboard', 'daily', 'employee-wise', 'matrix', 'inactive', 'summary', 'punchin', 'punchout', 'presence', 'monthly']
    .find(id => !$(`${id}`).classList.contains('hidden'));
  if (activeTab === 'dashboard') {
    await loadDashboard();
    return;
  }
  if (activeTab === 'punchin' || activeTab === 'presence') {
    await loadPunchin();
    return;
  }
  if (activeTab === 'punchout') {
    await loadPunchout();
    return;
  }
  if (activeTab === 'monthly') {
    await loadMonthly();
    return;
  }
  if (activeTab === 'summary') {
    await loadSummary();
    return;
  }
  await loadBranch();
  if (activeTab === 'inactive') await loadInactive();
}

async function loadSummary() {
  const body = $('summaryBody');
  body.innerHTML = '<tr><td colspan="7" class="empty">Loading...</td></tr>';
  try {
    const businessNameAll = $('businessName').value === 'ALL';
    const selectedBusiness = $('businessName').value;
    const locationType = $('locationType').value;
    const selectedBusinessType = businessNameAll ? locationType : selectedBusiness;
    const allBusinesses = businessNameAll && selectedBusinessType === 'ALL';
    const businesses = allBusinesses ? BUSINESS_ORDER : [selectedBusinessType];
    const available = await api('/api/branches');
    const availableByName = new Map(available.map(branch => [branch.toUpperCase(), branch]));
    const groupSpecs = [];

    if (currentUser?.role === 'branch') {
      groupSpecs.push({ label: `BRANCH: ${currentUser.branch}`, sources: [currentUser.branch] });
    } else businesses.forEach(business => {
      const branchSources = (BUSINESS_BRANCHES[business] || []).map(branch => branchSourceName(business, branch));
      const officeSources = business === 'MAGNUS'
        ? CORE_OFFICES[business].map(branch => CORE_OFFICE_SOURCE_ALIASES[branch])
        : [];
      if (business === 'MAGNUS') {
        if (businessNameAll || locationType === 'branch')
          groupSpecs.push({ label: 'MAGNUS: BRANCH', sources: branchSources });
        if (businessNameAll || locationType === 'core-office')
          groupSpecs.push({ label: 'MAGNUS: CORE OFFICE', sources: officeSources });
      } else {
        groupSpecs.push({ label: business, sources: branchSources });
      }
    });

    const scopedGroups = groupSpecs.map(group => ({
      ...group,
      sources: group.sources
        .map(source => availableByName.get(source.toUpperCase()))
        .filter(Boolean)
    })).filter(group => group.sources.length);
    const branches = [...new Set(scopedGroups.flatMap(group => group.sources))];
    const [matrices, all] = await Promise.all([
      loadAttendanceMatrices(branches),
      loadBranchData(branches)
    ]);
    const date = $('date').value || defaultDate(all.flatMap(item => item.data.map(row => row.d)));
    const selectedScope = currentUser?.role === 'branch'
      ? `BRANCH: ${currentUser.branch}`
      : allBusinesses
      ? 'ALL BUSINESSES'
      : selectedBusinessType === 'MAGNUS'
        ? businessNameAll ? 'MAGNUS' : `MAGNUS: ${locationType === 'core-office' ? 'CORE OFFICE' : 'BRANCH'}`
        : selectedBusinessType;
    $('summaryHint').textContent = date ? `Attendance summary for ${dmy(date)} (${selectedScope})` : '';

    const rowsByBranch = new Map();
    all.forEach(({ branch, data }) => {
      const employees = [...new Map(data.map(row => [employeeIdentity(row), row])).values()];
      const day = new Map(data.filter(row => row.d === date).map(row => [employeeIdentity(row), row]));
      const inactiveRows = findInactiveEmployees(matrices[branch]);
      const normalizedInactiveRows = addEmployeeCodes({ ...matrices[branch], rows: inactiveRows }, data);
      const inactiveKeys = new Set(normalizedInactiveRows.rows.map(employeeIdentity));
      const activeEmployees = employees.filter(employee => !inactiveKeys.has(employeeIdentity(employee)));
      const cnt = { P: 0, H: 0, A: 0 };
      let work = 0;
      activeEmployees.forEach(employee => {
        const result = analyse(day.get(employeeIdentity(employee)));
        cnt[result.st]++;
        work += result.work;
      });
      rowsByBranch.set(branch.toUpperCase(), {
        branch, total: activeEmployees.length, work, present: cnt.P, half: cnt.H, absent: cnt.A
      });
    });

    const visibleGroups = scopedGroups.map(group => ({
      label: group.label,
      rows: group.sources.map(source => rowsByBranch.get(source.toUpperCase())).filter(Boolean)
    })).filter(group => group.rows.length);
    const includedRows = [...new Map(visibleGroups.flatMap(group => group.rows).map(row => [row.branch, row])).values()];
    const total = { employees: 0, work: 0, present: 0, half: 0, absent: 0 };
    includedRows.forEach(row => {
      total.employees += row.total;
      total.work += row.work;
      total.present += row.present;
      total.half += row.half;
      total.absent += row.absent;
    });

    let serial = 0;
    let html = visibleGroups.map(group => {
      const subtotal = { employees: 0, work: 0, present: 0, half: 0, absent: 0 };
      group.rows.forEach(row => {
        subtotal.employees += row.total;
        subtotal.work += row.work;
        subtotal.present += row.present;
        subtotal.half += row.half;
        subtotal.absent += row.absent;
      });
      const businessRow = `<tr class="business-row"><td></td><td>${esc(group.label)}</td>
        <td>${subtotal.employees}</td><td>${subtotal.present}</td><td>${subtotal.half}</td><td>${subtotal.absent}</td><td>${fmtHM(subtotal.work)}</td></tr>`;
      const branchRows = group.rows.map(row => `<tr><td>${++serial}</td><td class="name summary-branch">${esc(row.branch)}</td>
        <td>${row.total}</td><td>${row.present}</td><td>${row.half}</td><td>${row.absent}</td><td>${fmtHM(row.work)}</td></tr>`).join('');
      return businessRow + branchRows;
    }).join('');
    if (includedRows.length)
      html += `<tr class="total-row"><td></td><td>TOTAL</td><td>${total.employees}</td><td>${total.present}</td><td>${total.half}</td><td>${total.absent}</td><td>${fmtHM(total.work)}</td></tr>`;
    body.innerHTML = html || '<tr><td colspan="7" class="empty">No data</td></tr>';
  } catch (e) {
    body.innerHTML = `<tr><td colspan="7" class="empty">Error: ${esc(e.message || e)}</td></tr>`;
  }
}

async function exportSummaryPdf() {
  const title = `Overall Summary${$('summaryHint').textContent ? ` - ${$('summaryHint').textContent}` : ''}`;
  await exportTablePdf('summaryTable', title, 'overall-summary.pdf', { landscape: true, theme: 'summary' });
}

async function loadBranches() {
  if (currentUser?.role === 'branch') {
    availableBranches = await api('/api/branches');
    const branch = availableBranches.find(name =>
      name.toUpperCase() === String(currentUser.branch || '').toUpperCase()) || currentUser.branch;
    if (!branch) throw new Error('Your assigned branch is missing. Contact the developer.');
    const branchSelect = $('branch');
    branchSelect.innerHTML = `<option value="${esc(branch)}" data-source="${esc(branch)}">${esc(branch)}</option>`;
    branchSelect.value = branch;
    branchSelect.disabled = true;
    $('businessName').closest('label').classList.add('hidden');
    $('locationType').closest('label').classList.add('hidden');
    if (window.dashboardOpen?.()) await loadDashboard();
    else {
      await loadBranch();
      if (!$('summary').classList.contains('hidden')) await loadSummary();
    }
    return;
  }
  if ($('businessName').value === 'ALL' && $('locationType').value === 'ALL') {
    availableBranches = await api('/api/branches');
    await updateBranchOptions();
    return;
  }

  const branchesRequest = api('/api/branches');
  await updateBranchOptions(false);
  const initialSource = $('branch').selectedOptions[0]?.dataset.source;
  const [, branches] = await Promise.all([updateBranchOptions(), branchesRequest]);
  availableBranches = branches;
  await updateBranchOptions(false);
  if ($('branch').selectedOptions[0]?.dataset.source !== initialSource)
    await updateBranchOptions();
}

async function updateBranchOptions(loadData = true) {
  const branchSelect = $('branch');
  if ($('businessName').value === 'ALL' && $('locationType').value === 'ALL') return;
  const currentOption = branchSelect.selectedOptions[0];
  const currentBusiness = currentOption?.dataset.business;
  const currentBranch = currentOption?.dataset.branch;
  let options;
  const allBusinessSelected = $('businessName').value === 'ALL';
  const business = allBusinessSelected ? $('locationType').value : $('businessName').value;
  const coreOffices = CORE_OFFICES[business] || [];
  if (!allBusinessSelected && $('locationType').value === 'core-office' && coreOffices.length) {
    options = coreOffices.map(branch => ({
      business: 'MAGNUS', branch,
      source: CORE_OFFICE_SOURCE_ALIASES[branch],
      label: branch,
      value: `MAGNUS|office|${branch}`
    }));
  } else {
    options = BUSINESS_BRANCHES[business].map(branch => {
      const sourceName = branchSourceName(business, branch);
      const source = availableBranches.find(name => name.toUpperCase() === sourceName.toUpperCase()) || sourceName;
      return {
        business, branch, source,
        label: branch,
        value: `${business}|${branch}`
      };
    });
  }
  branchSelect.innerHTML = options.map(option =>
    `<option value="${esc(option.value)}" data-source="${esc(option.source)}" data-business="${esc(option.business)}" data-branch="${esc(option.branch)}">${esc(option.label)}</option>`
  ).join('');
  if (!options.length) {
    rows = [];
    indexRows();
    renderDaily();
    renderMatrix();
    setMsg('No branches found in the source sheet. Check SHEET_ID and that the tabs have data.', true);
    return;
  }
  const selection = options.find(option => option.business === currentBusiness && option.branch === currentBranch)
    || options.find(option => option.branch === currentBranch)
    || options[0];
  branchSelect.value = selection.value;
  if (loadData) {
    if (window.dashboardOpen?.()) {           // landing page: the dashboard loads its own data
      await loadDashboard();
      return;
    }
    await loadBranch();
    if (!$('summary').classList.contains('hidden')) await loadSummary();
  }
}

function updateLocationTypeOptions() {
  const locationType = $('locationType');
  const isAllBusiness = $('businessName').value === 'ALL';
  const wasBusinessType = locationType.dataset.mode === 'business-type';
  const currentBranchBusiness = $('branch').selectedOptions[0]?.dataset.business;

  if (wasBusinessType) allBusinessType = locationType.value;
  else selectedLocationType = locationType.value;
  if (!wasBusinessType && BUSINESS_ORDER.includes(currentBranchBusiness))
    allBusinessType = currentBranchBusiness;

  if (isAllBusiness) {
    $('locationTypeLabel').textContent = 'Business Type';
    locationType.innerHTML = [['ALL', 'ALL'], ...BUSINESS_ORDER.map(business => [business, business])].map(([value, label]) =>
      `<option value="${esc(value)}">${esc(label)}</option>`
    ).join('');
    locationType.value = allBusinessType;
    locationType.dataset.mode = 'business-type';
    return;
  }

  const coreOffices = CORE_OFFICES[$('businessName').value] || [];
  if (!coreOffices.length && selectedLocationType === 'core-office') selectedLocationType = 'branch';
  $('locationTypeLabel').textContent = 'Location Type';
  const locationOptions = coreOffices.length
    ? [['core-office', 'CORE OFFICE'], ['branch', 'BRANCH']]
    : [['branch', 'BRANCH']];
  locationType.innerHTML = locationOptions.map(([value, label]) =>
    `<option value="${value}">${label}</option>`
  ).join('');
  locationType.value = selectedLocationType;
  locationType.dataset.mode = 'location-type';
}

async function syncSheet() {
  const btn = $('sync');
  btn.disabled = true;
  setMsg('Syncing from Google Sheet…');
  try {
    const r = await api('/api/sync', null, { cache: false });
    clearApiCache();
    const current = $('branch').value;
    await loadBranches();
    if (current && [...$('branch').options].some(o => o.value === current)) {
      $('branch').value = current;
      await loadBranch();
    }
    setMsg(`Synced ${r.rows} rows · matrix saved for ${r.branches} branch(es) in the output Google Sheet.`);
  } catch (e) { setMsg('Sync error: ' + (e.message || e), true); }
  btn.disabled = false;
}

// ---------- PDF export (Daily Report) ----------
function dailyRowsFor(data, date, inactiveKeys = null) {
  const map = new Map(data.map(row => [row.d + '|' + employeeIdentity(row), row]));
  const empMap = new Map();
  data.forEach(row => {
    const identity = employeeIdentity(row);
    if (inactiveKeys?.has(identity)) return;
    if (!empMap.has(identity))
      empMap.set(identity, { ...row, key: identity });
  });
  const employees = [...empMap.values()].sort((a, b) =>
    a.name.localeCompare(b.name) || String(a.code).localeCompare(String(b.code))
  );
  const cnt = { P: 0, H: 0, A: 0 };
  const body = employees.map((employee, i) => {
    const a = analyse(map.get(date + '|' + employee.key));
    cnt[a.st]++;
    return [
      i + 1,
      employee.code ? `${employee.name} (${employee.code})` : employee.name,
      fmt12(a.inM),
      a.inM != null && a.inM > LATE_AFTER ? fmtHM(a.inM - LATE_AFTER) : '',
      a.outM != null ? fmt12(a.outM) : (a.inM != null ? 'No out punch' : ''),
      a.outM != null && a.outM < EARLY_BEFORE ? fmtHM(EARLY_BEFORE - a.outM) : '',
      fmtHM(a.work), a.noOut ? 'NO OUT PUNCH' : a.st
    ];
  });
  return { body, cnt };
}

let loraFontPromise;
let loraBoldFontPromise;

async function registerLoraFont(pdf) {
  if (!loraFontPromise) {
    loraFontPromise = fetchPdfFont('/static/fonts/Lora-Variable.ttf');
    loraBoldFontPromise = fetchPdfFont('/static/fonts/Lora-Bold.ttf');
  }
  const [fontData, boldFontData] = await Promise.all([loraFontPromise, loraBoldFontPromise]);
  pdf.addFileToVFS('Lora-Variable.ttf', fontData);
  pdf.addFont('Lora-Variable.ttf', 'Lora', 'normal');
  pdf.addFileToVFS('Lora-Bold.ttf', boldFontData);
  pdf.addFont('Lora-Bold.ttf', 'Lora', 'bold');
}

async function fetchPdfFont(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Could not load the Lora font file.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

async function makePdf(branch, data, date, sourceBranch = branch) {
  const { jsPDF } = window.jspdf;
  let inactiveKeys = null;
  try {
    const matrix = await loadAttendanceMatrix(sourceBranch);
    inactiveKeys = inactiveEmployeeKeysForDate(sourceBranch, data, date);
    if (inactiveKeys === null)
      inactiveKeys = new Set(findInactiveEmployeesForDate(matrix, date).map(employeeIdentity));
  } catch (error) {
    console.warn(`Could not apply inactive-employee filtering to Daily Report PDF for ${sourceBranch}:`, error);
  }
  const { body, cnt } = dailyRowsFor(data, date, inactiveKeys);
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  await registerLoraFont(doc);
  const pageWidth = doc.internal.pageSize.getWidth();
  doc.setFont('Lora', 'bold');
  doc.setFontSize(16);
  doc.text(`${branch} - Daily Report`, pageWidth / 2, 40, { align: 'center' });
  doc.setFont('Lora', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(100);
  doc.text(`Date: ${dmy(date)}   |   Total: ${body.length}   Present: ${cnt.P}   Half-day: ${cnt.H}   Absent: ${cnt.A}`, pageWidth / 2, 58, { align: 'center' });
  const colors = { P: [[220, 252, 231], [22, 101, 52]], H: [[254, 243, 199], [146, 64, 14]], A: [[254, 226, 226], [153, 27, 27]] };
  doc.autoTable({
    startY: 70,
    head: [['SL NO', 'EMP NAME', 'PUNCH IN', 'LATE', 'PUNCH OUT', 'EARLY LEAVING', 'WORKING HRS', 'STATUS']],
    body,
    styles: { font: 'Lora', fontSize: 8.5, cellPadding: 4, halign: 'center' },
    headStyles: { fillColor: [217, 217, 217], textColor: [0, 0, 0], font: 'Lora', fontStyle: 'bold', halign: 'center' },
    didParseCell: h => {
      if (h.section !== 'body') return;
      if (h.column.index === 1) h.cell.styles.halign = 'left';
      if (h.column.index === 3 || h.column.index === 5) h.cell.styles.textColor = [220, 38, 38];
      if (h.column.index === 7) {
        const [bg, fg] = h.cell.raw === 'NO OUT PUNCH' ? [[220, 38, 38], [255, 255, 255]] : (colors[h.cell.raw] || colors.A);
        h.cell.styles.fillColor = bg; h.cell.styles.textColor = fg;
        h.cell.styles.fontStyle = 'bold'; h.cell.styles.halign = 'center';
      }
    }
  });
  doc.save(String(branch).replace(/[\\/:*?"<>|]/g, '_').trim() + '.pdf');   // e.g. MANJERI.pdf
}

function loadScript(src) {
  return new Promise((ok, fail) => {
    const el = document.createElement('script');
    el.src = src; el.onload = ok; el.onerror = () => fail(new Error('Could not load ' + src));
    document.head.appendChild(el);
  });
}

// jsPDF is normally loaded by index.html; if the page didn't include it, load it here.
async function pdfReady({ requireCanvas = false } = {}) {
  try {
    if (!(window.jspdf && window.jspdf.jsPDF))
      await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
    if (!(window.jspdf.jsPDF.API && window.jspdf.jsPDF.API.autoTable))
      await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js');
    if (requireCanvas && !window.html2canvas)
      await loadScript('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js');
    await document.fonts.load('400 12px Lora');
    await document.fonts.ready;
    return true;
  } catch (e) {
    setMsg('PDF library could not be loaded (check internet / CDN access).', true);
    return false;
  }
}

async function exportBranchPdf() {
  const button = $('exportPdf');
  button.disabled = true;
  try {
    const date = $('date').value;
    if (!(await pdfReady())) return;
    if (!date || !rows.length) return setMsg('No data to export for this branch/date.', true);
    const branch = $('branch').selectedOptions[0]?.textContent || $('branch').value;
    const sourceBranch = $('branch').selectedOptions[0]?.dataset.source || $('branch').value;
    await makePdf(branch, rows, date, sourceBranch);
    setMsg(`Exported ${branch}.pdf`);
  } catch (e) {
    setMsg('Export error: ' + (e.message || e), true);
    console.error(e);
  } finally {
    button.disabled = false;
  }
}

// Source tab names that fall inside the current Business Name / Business Type slicers.
function slicerBranchSources(available) {
  if (currentUser?.role === 'branch') return [...available];
  const byName = new Map(available.map(name => [name.toUpperCase(), name]));
  const businessNameAll = $('businessName').value === 'ALL';
  const locationType = $('locationType').value;
  const selected = businessNameAll ? locationType : $('businessName').value;
  const businesses = businessNameAll && selected === 'ALL' ? BUSINESS_ORDER : [selected];
  const sources = [];
  businesses.forEach(business => {
    if (business !== 'MAGNUS' || businessNameAll || locationType === 'branch')
      (BUSINESS_BRANCHES[business] || []).forEach(branch => sources.push(branchSourceName(business, branch)));
    if (business === 'MAGNUS' && (businessNameAll || locationType === 'core-office'))
      CORE_OFFICES.MAGNUS.forEach(office => sources.push(CORE_OFFICE_SOURCE_ALIASES[office]));
  });
  return [...new Set(sources.map(name => byName.get(name.toUpperCase())).filter(Boolean))];
}

async function exportAllPdf() {
  const btn = $('exportAll');
  btn.disabled = true;
  try {
    const date = $('date').value;
    if (!(await pdfReady())) return;
    if (!date) return setMsg('Select a date first.', true);
    const available = await api('/api/branches');
    const branches = slicerBranchSources(available);
    if (!branches.length) throw new Error('No branches found for the selected Business Name / Business Type.');
    const datasets = await loadBranchData(branches);
    for (let i = 0; i < branches.length; i++) {
      setMsg(`Preparing ${branches[i]}.pdf (${i + 1}/${branches.length})…`);
      await makePdf(branches[i], datasets[i].data, date, branches[i]);
      await new Promise(r => setTimeout(r, 500));   // small gap so the browser accepts every download
    }
    setMsg(`Downloaded ${branches.length} branch PDF(s) for ${dmy(date)}. If some are missing, allow multiple downloads in your browser.`);
  } catch (e) { setMsg('Export error: ' + (e.message || e), true); }
  finally { btn.disabled = false; }
}

function applyStatusColorsForPdfCell(cell, theme = '') {
  if (!cell || !cell.cell) return;
  const value = String(cell.cell.raw ?? cell.cell.text ?? '').trim().toUpperCase();
  const status = value === 'P' ? { bg: [220, 252, 231], fg: [22, 101, 52] }
    : value === 'H' ? { bg: [254, 243, 199], fg: [146, 64, 14] }
      : value === 'A' || value === 'NOP' || value === 'NO OUT PUNCH' ? { bg: [254, 226, 226], fg: [153, 27, 27] }
        : null;

  if (status) {
    cell.cell.styles.fillColor = status.bg;
    cell.cell.styles.textColor = status.fg;
    cell.cell.styles.fontStyle = 'bold';
    cell.cell.styles.halign = 'center';
    return;
  }

  if (theme !== 'summary' || !cell.column) return;
  const summaryPalette = {
    3: { bg: [220, 252, 231], fg: [22, 101, 52] },
    4: { bg: [254, 243, 199], fg: [146, 64, 14] },
    5: { bg: [254, 226, 226], fg: [153, 27, 27] }
  };
  const palette = summaryPalette[cell.column.index];
  if (!palette) return;

  if (cell.section === 'head') {
    cell.cell.styles.fillColor = palette.bg;
    cell.cell.styles.textColor = palette.fg;
  } else {
    cell.cell.styles.textColor = palette.fg;
  }
  cell.cell.styles.fontStyle = 'bold';
  cell.cell.styles.halign = 'center';
}

async function exportTablePdf(tableId, title, filename, options = {}) {
  if (!(await pdfReady({ requireCanvas: true }))) return;
  const table = $(tableId);
  if (!table || !table.querySelector('thead tr') || !table.querySelector('tbody tr') || table.querySelector('tbody .empty'))
    return setMsg('No data to export for this view.', true);

  try {
    const { jsPDF } = window.jspdf;
    const wrapper = document.createElement('div');
    wrapper.style.cssText = `
      background: #f8fafc;
      width: 100%;
      max-width: 1000px;
      padding: 0;
      margin: 0;
      box-sizing: border-box;
      font-family: 'Lora', Georgia, 'Times New Roman', serif;
      color: #1e293b;
    `;

    const titleEl = document.createElement('div');
    titleEl.textContent = title;
    titleEl.style.cssText = `
      font-family: 'Lora', Georgia, 'Times New Roman', serif;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: 0.01em;
      color: #1e293b;
      margin: 0 0 10px 0;
      line-height: 1.2;
    `;

    const tableClone = table.cloneNode(true);
    tableClone.style.margin = '0';
    tableClone.style.width = '100%';
    tableClone.style.maxWidth = '100%';
    tableClone.style.borderCollapse = 'collapse';
    tableClone.style.borderSpacing = '0';
    tableClone.style.display = 'table';
    tableClone.style.background = '#f8fafc';
    tableClone.style.fontFamily = `'Lora', Georgia, 'Times New Roman', serif`;
    tableClone.style.color = '#1e293b';

    const headerCells = tableClone.querySelectorAll('thead th');
    headerCells.forEach((cell, idx) => {
      cell.style.cssText = `
        background: #0f172a;
        color: #ffffff;
        font-weight: 700;
        letter-spacing: 0.02em;
        text-align: center;
        padding: 10px 12px;
        border: 1px solid #dfe7ef;
        line-height: 1.3;
        font-family: 'Lora', Georgia, 'Times New Roman', serif;
      `;
      if (idx === 0 || idx === 1) cell.style.textAlign = 'left';
      if (idx === 3) cell.style.background = '#dcfce7'; cell.style.color = '#166534';
      if (idx === 4) cell.style.background = '#fef3c7'; cell.style.color = '#92400e';
      if (idx === 5) cell.style.background = '#fee2e2'; cell.style.color = '#991b1b';
    });

    const rows = tableClone.querySelectorAll('tbody tr');
    rows.forEach((row) => {
      row.style.background = '#f3f6f8';
      row.style.borderTop = '1px solid #dfe7ef';
      const cells = row.querySelectorAll('td');
      cells.forEach((cell, idx) => {
        cell.style.cssText = `
          padding: 8px 12px;
          border-top: 1px solid #dfe7ef;
          border-bottom: 1px solid #dfe7ef;
          border-left: none;
          border-right: none;
          text-align: center;
          font-family: 'Lora', Georgia, 'Times New Roman', serif;
          color: #1e293b;
          background: transparent;
        `;
        if (idx === 1) {
          cell.style.textAlign = 'left';
          cell.style.fontWeight = '500';
        }
      });

      const label = row.cells[1]?.textContent?.trim() || '';
      if (label.includes(':')) {
        row.style.background = '#e8eef5';
        row.style.fontWeight = '700';
        row.cells[1].style.fontWeight = '700';
      }
    });

    const valueCells = tableClone.querySelectorAll('tbody td:nth-child(4), tbody td:nth-child(5), tbody td:nth-child(6)');
    valueCells.forEach((cell) => {
      const value = (cell.textContent || '').trim();
      if (value === '0') cell.style.color = '#dc2626';
      const colIndex = Array.from(cell.parentElement.children).indexOf(cell) + 1;
      if (colIndex === 4) {
        cell.style.color = '#16a34a';
        cell.style.fontWeight = '700';
      }
      if (colIndex === 5) {
        cell.style.color = '#ca8a04';
        cell.style.fontWeight = '700';
      }
      if (colIndex === 6) {
        cell.style.color = '#dc2626';
        cell.style.fontWeight = '700';
      }
    });

    wrapper.appendChild(titleEl);
    wrapper.appendChild(tableClone);

    document.body.appendChild(wrapper);
    wrapper.style.position = 'absolute';
    wrapper.style.left = '-9999px';
    wrapper.style.top = '0';

    const canvas = await window.html2canvas(wrapper, {
      backgroundColor: '#f8fafc',
      scale: 2,
      useCORS: true,
      logging: false
    });

    document.body.removeChild(wrapper);

    const imgData = canvas.toDataURL('image/png');
    const pdf = new jsPDF({
      unit: 'pt',
      format: 'a4',
      orientation: options.landscape ? 'landscape' : 'portrait'
    });

    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const marginX = 16;
    const marginY = 12;
    const availableWidth = pageWidth - (marginX * 2);
    const availableHeight = pageHeight - (marginY * 2);
    const ratio = Math.min(availableWidth / canvas.width, availableHeight / canvas.height);
    const imgWidth = canvas.width * ratio;
    const imgHeight = canvas.height * ratio;

    pdf.addImage(imgData, 'PNG', marginX, marginY, imgWidth, imgHeight);
    pdf.save(filename);
    setMsg(`Exported ${filename}`);
  } catch (e) {
    setMsg('PDF export failed: ' + (e.message || e), true);
    console.error(e);
  }
}

async function exportMatrixPdf() {
  const branch = $('branch').selectedOptions[0]?.textContent || $('branch').value;
  const from = $('from').value, to = $('to').value;
  const range = from && to ? `${dmy(from)} - ${dmy(to)}` : '';
  const safeBranch = String(branch).replace(/[\\/:*?"<>|]/g, '_').trim();
  const title = `${branch} - Status Matrix${range ? ` (${range})` : ''}`;
  const button = $('exportMatrixPdf');
  button.disabled = true;
  try {
    if (!(await pdfReady())) return;
    const table = $('matrixTable');
    const head = [...table.querySelectorAll('thead tr')].map(row =>
      [...row.cells].map(cell => cell.textContent.trim())
    );
    const body = [...table.querySelectorAll('tbody tr')]
      .filter(row => !row.classList.contains('hidden') && !row.querySelector('.empty'))
      .map(row => [...row.cells].map(cell => cell.textContent.trim()));
    if (!head.length || !body.length) {
      setMsg('No data to export for this view.', true);
      return;
    }

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'landscape' });
    await registerLoraFont(pdf);
    const pageWidth = pdf.internal.pageSize.getWidth();
    pdf.autoTable({
      head,
      body,
      startY: 44,
      margin: { top: 44, right: 16, bottom: 18, left: 16 },
      showHead: 'everyPage',
      horizontalPageBreak: true,
      horizontalPageBreakRepeat: [0, 1, 2, 3, 4, 5],
      rowPageBreak: 'avoid',
      styles: {
        font: 'Lora',
        fontSize: 5.5,
        cellPadding: 2,
        overflow: 'linebreak',
        lineColor: [223, 231, 239],
        lineWidth: 0.3,
        textColor: [30, 41, 59],
        valign: 'middle'
      },
      headStyles: {
        fillColor: [226, 232, 240],
        textColor: [15, 23, 42],
        font: 'Lora',
        fontStyle: 'bold',
        halign: 'center'
      },
      columnStyles: Object.fromEntries(head[0].map((_, index) => [
        index,
        index === 0 ? { cellWidth: 55 } :
          index === 1 ? { cellWidth: 90, halign: 'left' } :
            index < 6 ? { cellWidth: 24, halign: 'center' } : { cellWidth: 20, halign: 'center' }
      ])),
      didParseCell: cell => {
        if (cell.section === 'body') applyStatusColorsForPdfCell(cell);
      },
      willDrawPage: () => {
        pdf.setFont('Lora', 'bold');
        pdf.setFontSize(11);
        pdf.setTextColor(15, 23, 42);
        pdf.text(title, pageWidth / 2, 26, { align: 'center', maxWidth: pageWidth - 32 });
      }
    });
    pdf.save(`${safeBranch}-status-matrix.pdf`);
    setMsg(`Exported ${safeBranch}-status-matrix.pdf`);
  } catch (e) {
    setMsg('PDF export failed: ' + (e.message || e), true);
    console.error(e);
  } finally {
    button.disabled = false;
  }
}

// ---------- Employee wise Report: PDF ----------
async function exportEmployeeWisePdf() {
  const button = $('exportEmployeeWisePdf');
  button.disabled = true;
  try {
    if (!(await pdfReady())) return;
    const { start, end } = employeeRange;
    const body = [...document.querySelectorAll('#employeeWiseBody tr')]
      .filter(row => !row.classList.contains('hidden') && !row.querySelector('.empty'))
      .map(row => [...row.cells].map(cell => cell.textContent.trim()));
    if (!body.length) return setMsg('No employee data to export for this range.', true);

    const branch = $('branch').selectedOptions[0]?.textContent || $('branch').value;
    const safeBranch = String(branch).replace(/[\\/:*?"<>|]/g, '_').trim();
    const rangeText = start === end ? dmy(start) : `${dmy(start)} to ${dmy(end)}`;
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
    await registerLoraFont(pdf);
    const pageWidth = pdf.internal.pageSize.getWidth();
    pdf.setFont('Lora', 'bold');
    pdf.setFontSize(16);
    pdf.setTextColor(0, 0, 0);
    pdf.text(`Employee wise Report - ${branch}`, pageWidth / 2, 34, { align: 'center' });
    pdf.setFont('Lora', 'normal');
    pdf.setFontSize(10);
    pdf.setTextColor(100);
    pdf.text(`${rangeText}   |   Records: ${body.length}`, pageWidth / 2, 52, { align: 'center' });
    const colors = { P: [[220, 252, 231], [22, 101, 52]], H: [[254, 243, 199], [146, 64, 14]], A: [[254, 226, 226], [153, 27, 27]] };
    pdf.autoTable({
      startY: 62,
      margin: { left: 32, right: 32 },
      head: [['DATE', 'EMPLOYEE NAME', 'PUNCH IN TIME', 'PUNCH OUT TIME', 'STATUS']],
      body,
      showHead: 'everyPage',
      styles: { font: 'Lora', fontSize: 9, cellPadding: 5, halign: 'center', textColor: [0, 0, 0] },
      headStyles: { fillColor: [217, 217, 217], textColor: [0, 0, 0], font: 'Lora', fontStyle: 'bold', halign: 'center' },
      didParseCell: h => {
        if (h.section !== 'body') return;
        if (h.column.index === 1) h.cell.styles.halign = 'left';
        if (h.column.index === 4) {
          const [bg, fg] = h.cell.raw === 'NO OUT PUNCH' ? [[220, 38, 38], [255, 255, 255]] : (colors[h.cell.raw] || colors.A);
          h.cell.styles.fillColor = bg; h.cell.styles.textColor = fg; h.cell.styles.fontStyle = 'bold';
        }
      }
    });
    const file = `${safeBranch}-employee-wise-${start}${end !== start ? '_to_' + end : ''}.pdf`;
    pdf.save(file);
    setMsg(`Exported ${file}`);
  } catch (e) {
    setMsg('PDF export failed: ' + (e.message || e), true);
    console.error(e);
  } finally {
    button.disabled = false;
  }
}

async function exportInactivePdf() {
  const button = $('exportInactivePdf');
  button.disabled = true;
  try {
    if (!(await pdfReady())) return;
    const table = $('inactiveTable');
    const body = [...table.querySelectorAll('tbody tr')]
      .filter(row => !row.classList.contains('hidden') && !row.querySelector('.empty'))
      .map(row => [...row.cells].map(cell => cell.textContent.trim()));
    if (!body.length) return setMsg('No inactive employees to export for this view.', true);

    const branch = $('branch').selectedOptions[0]?.textContent || $('branch').value;
    const safeBranch = String(branch).replace(/[\\/:*?"<>|]/g, '_').trim();
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
    await registerLoraFont(pdf);
    const pageWidth = pdf.internal.pageSize.getWidth();
    pdf.setFont('Lora', 'bold');
    pdf.setFontSize(16);
    pdf.setTextColor(0, 0, 0);
    pdf.text(`Inactive Employees - ${branch}`, pageWidth / 2, 34, { align: 'center' });
    pdf.autoTable({
      startY: 52,
      margin: { left: 32, right: 32 },
      head: [['EMPLOYEE CODE', 'EMPLOYEE NAME']],
      body,
      showHead: 'everyPage',
      styles: { font: 'Lora', fontSize: 10, cellPadding: 6, halign: 'center', textColor: [0, 0, 0] },
      headStyles: { fillColor: [217, 217, 217], textColor: [0, 0, 0], font: 'Lora', fontStyle: 'bold', halign: 'center' }
    });
    pdf.save(`${safeBranch}-inactive-employees.pdf`);
    setMsg(`Exported ${safeBranch}-inactive-employees.pdf`);
  } catch (e) {
    setMsg('PDF export failed: ' + (e.message || e), true);
    console.error(e);
  } finally {
    button.disabled = false;
  }
}

async function loadInactive() {
  const body = $('inactiveBody');
  const days = 4;
  body.innerHTML = '<tr><td colspan="2" class="empty">Loading inactive employees…</td></tr>';
  try {
    const selectedOption = $('branch').selectedOptions[0];
    const branch = selectedOption?.dataset.source || $('branch').value;
    const matrix = await loadAttendanceMatrix(branch);
    const sourceRows = String($('branch').selectedOptions[0]?.dataset.source || $('branch').value || '').toUpperCase() === branch.toUpperCase()
      ? rows
      : [];
    const employees = addEmployeeCodes({
      ...matrix,
      rows: findInactiveEmployees(matrix, days)
    }, sourceRows).rows.sort((a, b) => a.name.localeCompare(b.name));
    body.innerHTML = employees.map(row => `<tr>
      <td>${esc(row.code)}</td><td class="name">${esc(row.name)}</td>
    </tr>`).join('') || `<tr><td colspan="2" class="empty">No employees were absent on the latest ${days} populated attendance dates.</td></tr>`;
    filterVisibleRows();
  } catch (e) {
    body.innerHTML = `<tr><td colspan="2" class="empty">Error: ${esc(e.message || e)}</td></tr>`;
  }
}