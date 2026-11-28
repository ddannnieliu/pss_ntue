/* Code.gs - V45 後端（快取加速 + 精簡）
 *
 * 部署：貼到 Apps Script 後，「部署 → 管理部署作業 → 編輯 → 版本：新版本 → 部署」，
 *      網址不變，前端不用改。
 * 快取：課程、學期清單、System 設定會快取 6 小時。
 *      在 CourseData / System 手動編輯時會自動清除；用匯入或其他方式整批更新資料後，
 *      請點試算表上方選單「課表工具 → 清除快取」。
 */

const SS = SpreadsheetApp.getActiveSpreadsheet();
const CACHE_TTL = 21600;   // 秒，CacheService 上限 6 小時
const CHUNK = 30000;       // 單一快取值上限 100KB（中文 3 bytes），保守切塊
const USED_COLS = [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 20]; // 前端 app.js 的 COL 有用到的欄位
const ROW_WIDTH = 21;      // 保留原欄位位置，前端索引不用改

// ===== API 入口 =====
function doPost(e) {
  let result;
  try {
    const p = JSON.parse(e.postData.contents);
    const actions = {
      appStart:         () => appStart(p.email),
      getCourseData:    () => ({ data: getCourseData(p.semester) }),
      handleUserLogin:  () => handleUserLogin(p.email),
      saveUserSchedule: () => saveUserSchedule(p.semester, p.json, p.email),
    };
    result = actions[p.action] ? actions[p.action]() : { error: '未知的 API 請求' };
  } catch (err) {
    result = { error: String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput('API is running.');
}

function appStart(email) {
  const sys = cached('system', getSystemData);
  const semesterList = getSemesterList();
  const user = email ? handleUserLogin(email) : null;
  return {
    setupData: sys.setup,
    schedules: sys.schedules,
    semesterList: semesterList,
    defaultSemester: sys.setup.DefaultSemester || semesterList[0] || '',
    userData: user && user.status === 'success' ? user : { status: 'not_logged_in' },
  };
}

// ===== 系統設定 / 選課時程 =====
function getSystemData() {
  const sheet = SS.getSheetByName('System');
  if (!sheet) return { setup: {}, schedules: [] };
  const rows = sheet.getDataRange().getValues().slice(1);

  const setup = {};
  rows.forEach(r => { if (r[0]) setup[r[0]] = r[1]; });

  const schedules = rows
    .filter(r => r[3] && r[7] === 'Show')
    .map(r => ({
      semester: r[3], title: r[4], dateRange: r[5], steps: r[6], display: r[7],
      theme: r[8] || 'primary', startISO: r[9], endISO: r[10], target: r[11] || '全部',
    }));
  return { setup: setup, schedules: schedules };
}

// ===== 課程資料 =====
function getSemesterList() {
  return cacheGet('semesters') || loadCourses().semesters;
}

function getCourseData(semester) {
  const key = 'course_' + semester;
  return cacheGet(key) || loadCourses().bySem[String(semester)] || [];
}

// 讀一次 CourseData，依學期分組、只留前端用到的欄位，並全部寫入快取
function loadCourses() {
  const sheet = SS.getSheetByName('CourseData');
  if (!sheet) throw new Error('找不到 CourseData');

  const bySem = {};
  sheet.getDataRange().getValues().slice(1).forEach(row => {
    const sem = String(row[0]);
    if (!sem) return;
    const slim = new Array(ROW_WIDTH).fill('');
    USED_COLS.forEach(c => { if (c < row.length) slim[c] = row[c]; });
    (bySem[sem] = bySem[sem] || []).push(slim);
  });

  const semesters = Object.keys(bySem).sort().reverse();
  cachePut('semesters', semesters);
  semesters.forEach(s => cachePut('course_' + s, bySem[s]));
  return { semesters: semesters, bySem: bySem };
}

// ===== 使用者 =====
function handleUserLogin(email) {
  if (!email || !String(email).includes('@')) return { status: 'error', msg: '信箱格式不正確' };
  const sheet = SS.getSheetByName('User');
  if (!sheet) return { status: 'error', msg: '找不到 User 工作表' };

  const row = findUserRow(sheet, email);
  if (!row) {
    sheet.appendRow([email, '{}', new Date()]);
    return { status: 'success', scheduleMap: {} };
  }
  return { status: 'success', scheduleMap: parseJSON(sheet.getRange(row, 2).getValue()) };
}

function saveUserSchedule(semester, json, email) {
  if (!email) return { status: 'error', msg: '尚未登入' };
  const sheet = SS.getSheetByName('User');
  const row = sheet ? findUserRow(sheet, email) : 0;
  if (!row) return { status: 'error', msg: '帳號不存在' };

  const map = parseJSON(sheet.getRange(row, 2).getValue());
  map[semester] = JSON.parse(json);
  sheet.getRange(row, 2, 1, 2).setValues([[JSON.stringify(map), new Date()]]);
  return { status: 'success' };
}

// 只搜尋 A 欄、整格完全相符，比讀整張 User 表快很多
function findUserRow(sheet, email) {
  const cell = sheet.getRange('A:A').createTextFinder(String(email))
    .matchEntireCell(true).matchCase(true).findNext();
  return cell ? cell.getRow() : 0;
}

function parseJSON(text) {
  try { return JSON.parse(text) || {}; } catch (e) { return {}; }
}

// ===== 快取（自動切塊，突破單值 100KB 限制）=====
function cacheKey(name) {
  const ver = PropertiesService.getScriptProperties().getProperty('CACHE_VER') || '0';
  return 'v' + ver + '_' + name;
}

function cacheGet(name) {
  const cache = CacheService.getScriptCache();
  const key = cacheKey(name);
  const n = cache.get(key + '_n');
  if (n === null) return null;
  const keys = Array.from({ length: Number(n) }, (_, i) => key + '_' + i);
  const parts = cache.getAll(keys);
  if (keys.some(k => parts[k] == null)) return null;
  return JSON.parse(keys.map(k => parts[k]).join(''));
}

function cachePut(name, value) {
  const key = cacheKey(name);
  const json = JSON.stringify(value);
  const entries = {};
  let n = 0;
  for (let i = 0; i < json.length; i += CHUNK) entries[key + '_' + n++] = json.slice(i, i + CHUNK);
  entries[key + '_n'] = String(n);
  try { CacheService.getScriptCache().putAll(entries, CACHE_TTL); } catch (e) { /* 放不下就不快取 */ }
  return value;
}

function cached(name, loader) {
  const hit = cacheGet(name);
  return hit !== null ? hit : cachePut(name, loader());
}

// 換版本號 = 舊快取全部失效
function clearCache() {
  PropertiesService.getScriptProperties().setProperty('CACHE_VER', String(Date.now()));
}

// （選用）預熱快取：可設定「時間驅動」觸發條件每 5 小時執行一次，讓第一位使用者也不用等
function warmCache() {
  cachePut('system', getSystemData());
  loadCourses();
}

// ===== 試算表觸發 =====
function onEdit(e) {
  const name = e && e.range.getSheet().getName();
  if (name === 'CourseData' || name === 'System') clearCache();
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('課表工具')
    .addItem('清除快取（更新課程資料後）', 'clearCache')
    .addItem('預熱快取', 'warmCache')
    .addToUi();
}
