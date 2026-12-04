// app.js - 核心業務邏輯

// ⚠️ 請填入您的 Google Apps Script 網址
const API_URL = "https://script.google.com/macros/s/AKfycbw1tjPCIgpEXB0M5PhjHvGp3OhDu_INFtUFZbO8QvaPzNrOlqnTKXuQIWU25RIfHdWq/exec";

async function apiCall(action, params = {}) {
  params.action = action; 
  const response = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(params)
  });
  return await response.json();
}

let allData = [], currentSemData = [], userSchedules = {}, mySchedule = [], setupData = {}, schedules = [];
let currentSchedulesForModal = []; 
let currentUserId = "";
let loginModal, successModal, existModal, clearModal, removeModal, infoModal, courseModal, listModal, unsavedModal, noTimeModal;
let courseToRemoveId = null;
let currentSemesterVal = ""; 
let isDirty = false, pendingSemester = null, toastEl;

let selectedTimeSlots = new Set();
let isTimeFilterActive = false;

const SESSION_TIMEOUT = 604800000; 
// 移除 syllabus，回歸乾淨欄位
const COL = { SEM: 0, ID: 1, NAME: 2, TYPE: 4, CATEGORY: 5, CLASS: 6, DEPT: 7, SYS: 8, TEACHER: 9, TIME: 10, ROOM: 11, CREDIT: 12, NOTE: 20 };
const PERIODS = ["OM", "01", "02", "03", "04", "ON", "05", "06", "07", "08", "OE", "09", "10", "11", "12"];
const PERIOD_MAP = { "OM": "07:10-08:00", "01": "08:10-09:00", "02": "09:10-10:00", "03": "10:10-11:00", "04": "11:10-12:00", "ON": "12:10-13:20", "05": "13:30-14:20", "06": "14:30-15:20", "07": "15:30-16:20", "08": "16:30-17:20", "OE": "17:30-18:20", "09": "18:30-19:15", "10": "19:15-20:00", "11": "20:10-20:55", "12": "20:55-21:40" };
const WEEKDAY_MAP = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 7 };

window.onload = function() {
  renderTimetableGrid();
  renderTimeGrid(); 
  
  loginModal = new bootstrap.Modal(document.getElementById('loginModal'));
  successModal = new bootstrap.Modal(document.getElementById('successModal'));
  existModal = new bootstrap.Modal(document.getElementById('existModal'));
  clearModal = new bootstrap.Modal(document.getElementById('clearModal'));
  removeModal = new bootstrap.Modal(document.getElementById('removeModal'));
  infoModal = new bootstrap.Modal(document.getElementById('infoModal'));
  courseModal = new bootstrap.Modal(document.getElementById('courseModal'));
  listModal = new bootstrap.Modal(document.getElementById('listModal'));
  unsavedModal = new bootstrap.Modal(document.getElementById('unsavedModal'));
  noTimeModal = new bootstrap.Modal(document.getElementById('noTimeModal'));
  toastEl = new bootstrap.Toast(document.getElementById('liveToast'), {delay: 2000});
  initCreditPanel();
  initFilterControls();
  trackTopbarHeight();
  window.addEventListener('beforeunload', function (e) { if (isDirty) { e.preventDefault(); e.returnValue = ''; } });
  
  initApp();
};

// ⚡ 課程資料快取：存在 localStorage，並以「資料更新日期」當版本號，後台資料更新時自動失效
const COURSE_CACHE_PREFIX = "course_cache_";
const LAST_SEM_KEY = "schedule_last_sem";
let prefetch = null; // { sem, promise }：與 appStart 並行預先下載的課程資料

function readCourseCache(sem, ver) {
  try {
    const raw = localStorage.getItem(COURSE_CACHE_PREFIX + sem);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return (obj && obj.ver === ver && Array.isArray(obj.data)) ? obj.data : null;
  } catch (e) { return null; }
}
function writeCourseCache(sem, ver, data) {
  try { localStorage.setItem(COURSE_CACHE_PREFIX + sem, JSON.stringify({ ver, data })); }
  catch (e) {
    // 空間不足時清掉其他學期的快取再試一次
    try {
      Object.keys(localStorage).filter(k => k.startsWith(COURSE_CACHE_PREFIX)).forEach(k => localStorage.removeItem(k));
      localStorage.setItem(COURSE_CACHE_PREFIX + sem, JSON.stringify({ ver, data }));
    } catch (e2) {}
  }
}
function hasAnyCourseCache(sem) {
  try { return !!localStorage.getItem(COURSE_CACHE_PREFIX + sem); } catch (e) { return false; }
}

async function initApp() {
  // ⚡ 回訪者：若上次的學期沒有快取，與 appStart 同時開始下載課程資料，省下一次往返
  let lastSem = null;
  try { lastSem = localStorage.getItem(LAST_SEM_KEY); } catch (e) {}
  if (lastSem && !hasAnyCourseCache(lastSem)) {
    prefetch = { sem: lastSem, promise: apiCall('getCourseData', { semester: lastSem }).catch(() => null) };
  }

  const savedId = localStorage.getItem("schedule_uid");
  const lastTime = localStorage.getItem("schedule_last_active");
  let isSessionValid = (savedId && lastTime && (Date.now() - parseInt(lastTime) < SESSION_TIMEOUT));
  
  try {
    // 🚀 步驟1：先抓取輕量級設定檔 (fetchCourse: false)
    const payload = { email: isSessionValid ? savedId : "", fetchCourse: false };
    const res = await apiCall('appStart', payload);
    if (res.error) throw new Error(res.error);

    setupData = res.setupData || {};
    schedules = res.schedules || [];
    document.getElementById("footerInfo").innerText = `資料更新：${setupData['DataUpdateDate'] || 'N/A'} | 版本：${setupData['SystemVerDate'] || 'V3.0'}`;
    
    if (setupData['Announcement'] && setupData['Announcement'].trim() !== "") {
        document.getElementById('announcementText').innerText = setupData['Announcement'];
        document.getElementById('announcementBanner').classList.remove('d-none');
    }

    const semList = res.semesterList || [];
    let select = document.getElementById("globalSemester");
    semList.forEach(s => select.add(new Option(formatSemesterTitle(s), s)));
    if (semesterDD) semesterDD.syncFromSelect();
    currentSemesterVal = res.defaultSemester;
    try { localStorage.setItem(LAST_SEM_KEY, currentSemesterVal); } catch (e) {}
    select.value = currentSemesterVal;
    updateScheduleTitle(currentSemesterVal, isSessionValid ? savedId : "");

    if (isSessionValid && res.userData && res.userData.status === "success") {
      currentUserId = savedId;
      userSchedules = res.userData.scheduleMap;
      document.getElementById("currentUserDisplay").innerText = currentUserId;
      refreshSession();
      mySchedule = userSchedules[currentSemesterVal] || [];
    } else {
      localStorage.removeItem("schedule_uid");
      loginModal.show();
    }
    
    // 🚀 步驟2：UI 準備好後，非同步加載課程資料 (加速視覺體驗)
    document.getElementById("loadingText").innerText = "載入課程中...";
    await changeSemester(currentSemesterVal);

  } catch (err) {
    console.error(err);
    alert("系統初始化失敗，請確認 API_URL 是否正確。");
    loginModal.show();
    document.getElementById("loadingOverlay").style.display = 'none';
  }
}

function logout() {
  if(isDirty && !confirm("您有未儲存的變更，確定要登出並放棄變更嗎？")) return;
  localStorage.removeItem("schedule_uid");
  localStorage.removeItem("schedule_last_active");
  currentUserId = "";
  mySchedule = [];
  userSchedules = {};
  isDirty = false;
  document.getElementById("currentUserDisplay").innerText = "未登入";
  updateScheduleTitle(currentSemesterVal, "");
  document.getElementById("loginId").value = "";
  refreshTimetableUI(); 
  loginModal.show();
}

async function submitLogin() {
  let email = document.getElementById("loginId").value.trim(); 
  if (!email) return; 
  let btn = document.getElementById("loginBtn");
  btn.disabled = true; btn.innerText = "驗證中...";
  
  try {
    const res = await apiCall('handleUserLogin', { email: email });
    if (res.status === "success") { 
      currentUserId = email; 
      userSchedules = res.scheduleMap; 
      document.getElementById("currentUserDisplay").innerText = currentUserId; 
      updateScheduleTitle(currentSemesterVal, currentUserId);
      refreshSession(); 
      loginModal.hide(); 
      mySchedule = userSchedules[currentSemesterVal] || [];
      refreshTimetableUI();
    } else { 
      document.getElementById("loginError").innerText = res.msg; 
    }
  } catch(err) {
    document.getElementById("loginError").innerText = "連線失敗，請檢查網路";
  } finally {
    btn.disabled = false; btn.innerText = "進入我的課表";
  }
}

function onSemesterSelectChange() {
  const newSem = document.getElementById("globalSemester").value;
  if (isDirty) { pendingSemester = newSem; unsavedModal.show(); document.getElementById("globalSemester").value = currentSemesterVal; } 
  else { changeSemester(newSem); }
}
function handleUnsavedLeave() { unsavedModal.hide(); isDirty = false; if(pendingSemester) { document.getElementById("globalSemester").value = pendingSemester; changeSemester(pendingSemester); pendingSemester = null; } }
function handleUnsavedSave() { unsavedModal.hide(); saveToBackend(false); }

async function changeSemester(sem) {
  if(!sem) sem = document.getElementById("globalSemester").value;
  currentSemesterVal = sem; 
  refreshSession();
  updateScheduleTitle(sem, currentUserId);
  document.querySelectorAll("td[id^='cell-']").forEach(td => td.innerHTML = "");
  
  const dataVer = String(setupData['DataUpdateDate'] || "");
  const cachedData = readCourseCache(sem, dataVer);
  if(cachedData) {
      currentSemData = cachedData;
      updateFilterOptions(); filterCourses(); 
      mySchedule = userSchedules[sem] || []; 
      refreshTimetableUI(); 
      isDirty = false;
      document.getElementById("loadingOverlay").style.display = 'none';
      return;
  }
  
  document.getElementById("loadingOverlay").style.display = 'flex';
  try {
    let res = null;
    if (prefetch && prefetch.sem === sem) { res = await prefetch.promise; prefetch = null; }
    if (!res || res.error) res = await apiCall('getCourseData', { semester: sem });
    if(res.error) throw new Error(res.error);
    currentSemData = res.data; 
    writeCourseCache(sem, dataVer, currentSemData);
    updateFilterOptions(); filterCourses(); 
    mySchedule = userSchedules[sem] || []; 
    refreshTimetableUI(); 
    isDirty = false;
  } catch(err) {
    alert("讀取課程失敗");
  } finally {
    document.getElementById("loadingOverlay").style.display = 'none';
  }
}

function parseCourseTime(timeStr) {
  if (!timeStr) return [];
  let raw = timeStr.replace(/[\uFF01-\uFF5E]/g, function(c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).replace(/\u3000/g, " ");
  raw = raw.toUpperCase().replace(/0N/g, "ON").replace(/0E/g, "OE").replace(/0M/g, "OM");
  let weekType = "ALL";
  if (raw.includes("單週") && !raw.includes("雙週")) weekType = "ODD";
  else if (raw.includes("雙週") && !raw.includes("單週")) weekType = "EVEN";
  let cleanRaw = raw.replace(/-[\u4e00-\u9fa5]+/g, ""); 
  const regex = /([\u4e00-\u9fa5])\s*\(([^)]+)\)/g;
  let results = [], match;
  while ((match = regex.exec(cleanRaw)) !== null) {
    let weekdayIndex = WEEKDAY_MAP[match[1]];
    let periods = match[2].split(',').map(p => {
        let s = p.trim();
        if (/^\d$/.test(s)) return '0' + s; 
        if (s === 'E' || s === '0E') return 'OE';
        if (s === 'N' || s === '0N') return 'ON';
        if (s === 'M' || s === '0M') return 'OM';
        return s;
    }).filter(p => p);
    if (weekdayIndex && periods.length > 0) results.push({ weekdayIndex, periods, weekType });
  }
  return results;
}

function renderTimeGrid() {
  const tbody = document.getElementById("timeGridBody");
  let html = "";
  PERIODS.forEach(p => {
    html += `<tr>`;
    for (let d = 1; d <= 7; d++) {
      let key = `${d}-${p}`;
      html += `<td id="tg-${key}" class="time-grid-cell" onclick="toggleTimeSlot('${key}')">${p}</td>`;
    }
    html += `</tr>`;
  });
  tbody.innerHTML = html;
}

function toggleTimeSlot(key) {
  const cell = document.getElementById(`tg-${key}`);
  if (selectedTimeSlots.has(key)) {
    selectedTimeSlots.delete(key);
    cell.classList.remove('selected');
  } else {
    selectedTimeSlots.add(key);
    cell.classList.add('selected');
  }
}

function clearTimeFilter() {
  selectedTimeSlots.clear();
  document.querySelectorAll('.time-grid-cell.selected').forEach(c => c.classList.remove('selected'));
  isTimeFilterActive = false;
  document.getElementById('strictTimeSearch').checked = false;
  updateTimeFilterBtnUI();
  filterCourses();
}

function applyTimeFilter(fromButton = false) {
  isTimeFilterActive = selectedTimeSlots.size > 0;
  updateTimeFilterBtnUI();
  if (fromButton) filterCourses();
}

function updateTimeFilterBtnUI() {
  let btn = document.getElementById('timeFilterBtn');
  if (isTimeFilterActive) {
    btn.classList.replace('btn-primary', 'btn-success');
    btn.innerHTML = `<i class="bi bi-check-circle-fill"></i> 節次 (${selectedTimeSlots.size})`;
  } else {
    btn.classList.replace('btn-success', 'btn-primary');
    btn.innerHTML = `<i class="bi bi-clock"></i> 節次`;
  }
}

function filterCourses() {
  const key = document.getElementById("keyword").value.toLowerCase();
  const classVal = document.getElementById("classInput").value;
  const deptVal = document.getElementById("deptInput").value;
  const isStrict = document.getElementById('strictTimeSearch').checked;
  const listDiv = document.getElementById("courseList");
  
  let count = 0;
  let html = '<div class="list-group list-group-flush">';
  
  for (let row of currentSemData) {
    if (count >= 50) break;
    
    let matchKey = !key || `${row[COL.NAME]} ${row[COL.TEACHER]} ${row[COL.SYS]} ${row[COL.ID]}`.toLowerCase().includes(key);
    let matchClass = !classVal || String(row[COL.CLASS]).includes(classVal);
    let matchDept = !deptVal || String(row[COL.DEPT]).includes(deptVal);
    
    let matchTime = true;
    if (isTimeFilterActive) {
        let parsedTime = parseCourseTime(row[COL.TIME]);
        let courseSlots = [];
        parsedTime.forEach(seg => { seg.periods.forEach(p => { courseSlots.push(`${seg.weekdayIndex}-${p}`); }); });
        if (courseSlots.length === 0) matchTime = false; 
        else if (isStrict) matchTime = courseSlots.every(slot => selectedTimeSlots.has(slot));
        else matchTime = courseSlots.some(slot => selectedTimeSlots.has(slot));
    }

    if (matchKey && matchClass && matchDept && matchTime) {
      let idSafe = String(row[COL.ID]);
      let displayId = idSafe.padStart(4, '0');
      let isRequired = String(row[COL.TYPE]).includes("必");
      let typeBadge = isRequired ? '<span class="badge bg-primary me-1">必</span>' : '<span class="badge bg-secondary me-1">選</span>';
      let roomIcon = row[COL.ROOM] ? `<span class="ms-2"><i class="bi bi-geo-alt"></i> ${row[COL.ROOM]}</span>` : '';
      html += `<div style="--i:${count}" class="list-group-item course-list-item d-flex justify-content-between align-items-center p-2"><div style="flex-grow: 1;"><div class="fw-bold text-dark mb-1">${typeBadge} ${row[COL.NAME]}</div><div class="text-muted" style="font-size: 0.8rem;"><span class="code-chip me-1"><span class="badge bg-light text-dark border">${displayId}</span>${copyBtnHtml(displayId, '複製課程代碼 ' + displayId)}</span><span>${row[COL.CLASS]}</span> | <span>${row[COL.TEACHER]}</span><div class="mt-1"><i class="bi bi-clock"></i> ${row[COL.TIME]} ${roomIcon}</div></div></div><button class="btn btn-sm ms-2" title="加入課表" aria-label="加入 ${row[COL.NAME]}" onclick="addToSchedule('${idSafe}', this)"><i class="bi bi-plus-lg"></i></button></div>`;
      count++;
    }
  }
  const countEl = document.getElementById("resultCount");
  if (countEl) countEl.innerText = count >= 50 ? "前 50 筆" : `${count} 筆`;
  if (count === 0) listDiv.innerHTML = '<div class="empty-state"><i class="bi bi-search"></i>查無符合課程<br><span class="small">試試其他關鍵字或清除篩選條件</span></div>';
  else listDiv.innerHTML = html + '</div>';
}

function refreshTimetableUI() {
  document.querySelectorAll("td[id^='cell-']").forEach(td => td.innerHTML = "");
  let hasConflictAlert = false;
  let gridMap = {};

  mySchedule.forEach(course => {
    let timeSegments = [];
    if (course.parsed) {
        if (Array.isArray(course.parsed)) timeSegments = course.parsed;
        else if (typeof course.parsed === 'object') timeSegments = [course.parsed]; 
    }
    timeSegments.forEach(seg => {
      let type = seg.weekType || "ALL";
      seg.periods.forEach(p => {
          let key = `${seg.weekdayIndex}-${p}`;
          if (!gridMap[key]) gridMap[key] = [];
          gridMap[key].push({ course, type });
      });
    });
  });

  for (const [key, items] of Object.entries(gridMap)) {
      let cell = document.getElementById(`cell-${key}`);
      if (!cell) continue;
      let isConflict = false;
      if (items.length > 1) {
          if (items.length === 2) {
              let t1 = items[0].type, t2 = items[1].type;
              if (!((t1 === "ODD" && t2 === "EVEN") || (t1 === "EVEN" && t2 === "ODD"))) isConflict = true;
          } else isConflict = true;
      }
      if (isConflict) hasConflictAlert = true;

      items.forEach(item => {
          let course = item.course;
          let row = course.fullData;
          if(!row) return; 
          let idSafe = String(course.id);
          let isGeneral = String(row[COL.CATEGORY]).includes("通識");
          let isRequired = String(row[COL.TYPE]).includes("必");
          let colorClass = isGeneral ? "type-general" : (isRequired ? "type-required" : "type-elective");
          if (isConflict) colorClass = "status-conflict";
          let typeChar = isRequired ? "必" : "選";
          let badgeHtml = `<span class="type-badge">${typeChar}</span>`;
          let weekBadge = "";
          if (item.type === "ODD") weekBadge = `<span class="week-badge">單週</span>`;
          if (item.type === "EVEN") weekBadge = `<span class="week-badge even">雙週</span>`;

          let enter = idSafe === lastAddedId ? " is-new" : "";
          cell.innerHTML += `<div class="course-cell ${colorClass}${enter}" data-id="${idSafe}" onclick="showCourseDetails('${idSafe}')"><div class="btn-delete" onclick="event.stopPropagation(); removeCourse('${idSafe}')"><i class="bi bi-trash3-fill"></i></div><div class="cell-class text-truncate">${row[COL.CLASS]}</div><div class="cell-title text-truncate">${weekBadge}${badgeHtml}${row[COL.NAME]}</div><div class="cell-teacher text-truncate"><i class="bi bi-person-fill" style="font-size:0.7rem;"></i> ${row[COL.TEACHER]}</div><div class="cell-room text-truncate"><i class="bi bi-geo-alt-fill" style="font-size:0.6rem;"></i> ${row[COL.ROOM] || "未定"}</div></div>`;
      });
  }
  document.getElementById("conflictAlert").style.display = hasConflictAlert ? "flex" : "none";
  lastAddedId = null;
  updateCreditPanel();
}

let lastAddedId = null;

function addToSchedule(idStr, btn) {
  const id = String(idStr);
  let row = currentSemData.find(r => String(r[COL.ID]) === id);
  if(!row) { alert("系統錯誤：找不到該課程資料"); return; }
  if (mySchedule.some(c => String(c.id) === id)) { existModal.show(); return; }
  let parsed = parseCourseTime(row[COL.TIME]);
  mySchedule.push({ id, name: row[COL.NAME], time: row[COL.TIME], parsed, fullData: row, personalNote: "" });
  isDirty = true;
  lastAddedId = id;
  if (btn) {
    btn.classList.add('is-added');
    btn.innerHTML = '<i class="bi bi-check-lg"></i>';
    setTimeout(() => { btn.classList.remove('is-added'); btn.innerHTML = '<i class="bi bi-plus-lg"></i>'; }, 1100);
  }
  
  let msg = document.getElementById("toastMsg");
  msg.innerHTML = `<i class="bi bi-check-circle-fill me-2"></i> 已加入 ${row[COL.NAME]}`;
  toastEl.show();
  
  refreshTimetableUI();
  if (parsed.length === 0) noTimeModal.show();
}

function updateNote(id, noteVal) {
    let course = mySchedule.find(c => String(c.id) === String(id));
    if(course) {
        course.personalNote = noteVal;
        isDirty = true;
    }
}

function openListModal() {
  let tbody = document.getElementById("listModalBody");
  tbody.innerHTML = "";
  let total = 0;
  if (mySchedule.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-3">尚未加入任何課程</td></tr>';
  } else {
      mySchedule.forEach(c => {
          let r = c.fullData;
          if(!r) return;
          let credit = parseFloat(r[COL.CREDIT]) || 0;
          total += credit;
          let idSafe = String(c.id);
          tbody.innerHTML += `<tr>
              <td><span class="code-chip"><span class="badge code-badge">${String(r[COL.ID]).padStart(4,'0')}</span>${copyBtnHtml(String(r[COL.ID]).padStart(4,'0'), '複製課程代碼')}</span></td>
              <td>
                  <div class="fw-bold text-dark">${r[COL.NAME]}</div>
                  <input type="text" class="form-control form-control-sm mt-1 note-input" style="min-width: 140px; font-size: 0.8rem;" placeholder="輸入個人備註 (如: 志願1)" value="${c.personalNote || ''}" onchange="updateNote('${idSafe}', this.value)">
              </td>
              <td>${r[COL.TEACHER]}</td>
              <td class="small text-muted">${r[COL.TIME]}</td>
              <td><span class="fw-bold text-primary">${credit}</span></td>
              <td><button class="btn btn-soft danger btn-sm btn-icon" title="移除" aria-label="移除 ${r[COL.NAME]}" onclick="listRemove('${idSafe}')"><i class="bi bi-trash3"></i></button></td>
          </tr>`;
      });
  }
  document.getElementById("listTotalCredit").innerText = total;
  listModal.show();
}

function listRemove(id) { courseToRemoveId = id; removeModal.show(); }

function confirmRemove() {
  if (courseToRemoveId) {
    const id = String(courseToRemoveId);
    mySchedule = mySchedule.filter(c => String(c.id) !== id);
    courseToRemoveId = null;
    isDirty = true;
    if (document.getElementById('listModal').classList.contains('show')) openListModal();
    const leaving = document.querySelectorAll(`.course-cell[data-id="${CSS.escape(id)}"]`);
    leaving.forEach(el => el.classList.add('is-leaving'));
    setTimeout(refreshTimetableUI, leaving.length && !prefersReducedMotion() ? 220 : 0);
  }
  removeModal.hide();
}

function printList() {
  let content = `
    <html><head><title>已選課程清單</title>
    <style>
      body { font-family: 'Helvetica Neue', Arial, sans-serif; padding: 20px; color: #333; }
      h2 { text-align: center; border-bottom: 2px solid #000; padding-bottom: 10px; margin-bottom: 20px; }
      table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
      th, td { border: 1px solid #ddd; padding: 12px 8px; text-align: left; }
      th { background: #f8f9fa; color: #000; font-weight: bold; border-bottom: 2px solid #ccc; }
      tr:nth-child(even) { background-color: #fcfcfc; }
      .total-row { background: #eee; font-weight: bold; font-size: 1.1em; }
      .text-right { text-align: right; }
      .note-text { color: #d97706; font-size: 0.9em; font-weight: bold; }
    </style>
    </head><body>
    <h2>${document.getElementById("scheduleTitle").innerText} - 選課清單</h2>
    <table><thead><tr><th>代碼</th><th>課程名稱</th><th>教師</th><th>時間</th><th>學分</th><th>個人備註</th></tr></thead><tbody>`;
  
  let total = 0;
  mySchedule.forEach(c => { 
      let r = c.fullData; if(!r) return; 
      let credit = parseFloat(r[COL.CREDIT]) || 0; total += credit; 
      let note = c.personalNote ? `<span class="note-text">${c.personalNote}</span>` : "";
      content += `<tr><td>${String(r[COL.ID]).padStart(4,'0')}</td><td><b>${r[COL.NAME]}</b></td><td>${r[COL.TEACHER]}</td><td>${r[COL.TIME]}</td><td>${credit}</td><td>${note}</td></tr>`; 
  });
  content += `</tbody><tfoot><tr class="total-row"><td colspan="4" class="text-right">總學分</td><td>${total}</td><td></td></tr></tfoot></table>
    <div style="text-align: center; font-size: 0.8rem; color: #666; margin-top: 30px;">印出時間: ${new Date().toLocaleString()}</div>
    </body></html>`;
  let win = window.open('', '', 'height=600,width=800'); win.document.write(content); win.document.close(); win.print();
}
function removeCourse(id) { courseToRemoveId = id; removeModal.show(); }
function openClearModal() { clearModal.show(); }

async function confirmClear() { 
  if (!currentUserId) { loginModal.show(); return; } 
  refreshSession(); 
  mySchedule = []; 
  refreshTimetableUI(); 
  clearModal.hide(); 
  await saveToBackend(true); 
}

async function saveSchedule() { 
  if (!currentUserId) { loginModal.show(); return; } 
  refreshSession(); 
  await saveToBackend(true); 
}

async function saveToBackend(showSuccess = false) {
  document.getElementById("loadingOverlay").style.display = 'flex';
  const sem = currentSemesterVal;
  try {
    const res = await apiCall('saveUserSchedule', { semester: sem, json: JSON.stringify(mySchedule), email: currentUserId });
    if(res.status === "success") {
      userSchedules[sem] = mySchedule;
      isDirty = false;
      if(showSuccess) successModal.show();
      if(pendingSemester) { 
          document.getElementById("globalSemester").value = pendingSemester; 
          changeSemester(pendingSemester); 
          pendingSemester = null; 
      }
    } else alert(res.msg);
  } catch(err) {
    alert("儲存失敗：" + err);
  } finally {
    document.getElementById("loadingOverlay").style.display = 'none';
  }
}

function printSchedule() { window.print(); }
function refreshSession() { if (currentUserId) { localStorage.setItem("schedule_uid", currentUserId); localStorage.setItem("schedule_last_active", Date.now()); } }

function updateScheduleTitle(sem, userEmail) {
    document.getElementById("scheduleTitle").innerText = formatSemesterTitle(sem);
    document.getElementById("scheduleTitle").setAttribute("data-user", userEmail || "未登入");
}

function formatSemesterTitle(sem) {
    // 支援 "1141" 與 "114-1" 兩種格式 → "114學年度第一學期"
    const m = String(sem || "").trim().match(/^(\d{2,3})-?(\d)$/);
    if (!m) return sem || "";
    const termMap = { "1": "第一學期", "2": "第二學期", "3": "暑期" };
    return `${m[1]}學年度${termMap[m[2]] || `第${m[2]}學期`}`;
}

function updateFilterOptions() {
  const uniq = col => [...new Set(currentSemData.map(r => r[col]).filter(v => v !== "" && v != null).map(String))].sort();
  classDD.setOptions(uniq(COL.CLASS).map(v => ({ value: v, label: v })));
  deptDD.setOptions(uniq(COL.DEPT).map(v => ({ value: v, label: v })));
}

function clearFilters() {
  document.getElementById("keyword").value = "";
  classDD.setValue("", true);
  deptDD.setValue("", true);
  collapseSearchIfEmpty();
  filterCourses();
}

function renderTimetableGrid() {
  const tbody = document.getElementById("timetableBody");
  let html = "";
  const today = ((new Date().getDay() + 6) % 7) + 1; // 1=週一 ... 7=週日
  document.querySelectorAll(".timetable thead th").forEach((th, i) => th.classList.toggle("is-today", i === today));
  PERIODS.forEach(p => {
    const [start, end] = PERIOD_MAP[p].split('-');
    const isBreak = p.startsWith("O");
    html += `<tr class="${isBreak ? 'break-row' : ''}"><td class="period-col"><div class="period-no">${p}</div><div class="period-time">${start}<br>${end}</div></td>`;
    for (let d = 1; d <= 7; d++) html += `<td id="cell-${d}-${p}"${d === today ? ' class="is-today"' : ''}></td>`;
    html += `</tr>`;
  });
  tbody.innerHTML = html;
}

function showCourseDetails(id) {
  const c = mySchedule.find(x => String(x.id) === String(id)); if(!c) return; const r = c.fullData;
  document.getElementById("modalCourseTitle").innerText = r[COL.NAME];
  
  let html = `<tr><th width="30%">學期</th><td>${r[COL.SEM]}</td></tr>
              <tr><th>代碼</th><td><span class="code-chip">${String(r[COL.ID]).padStart(4,'0')}${copyBtnHtml(String(r[COL.ID]).padStart(4,'0'), '複製課程代碼')}</span></td></tr>
              <tr><th>教師</th><td>${r[COL.TEACHER]}</td></tr>
              <tr><th>班級</th><td>${r[COL.CLASS]}</td></tr>
              <tr><th>選別</th><td>${r[COL.TYPE]}</td></tr>
              <tr><th>修別</th><td>${r[COL.CATEGORY]}</td></tr>
              <tr><th>時間</th><td>${r[COL.TIME]}</td></tr>
              <tr><th>教室</th><td>${r[COL.ROOM]}</td></tr>
              <tr><th>學分</th><td>${r[COL.CREDIT]}</td></tr>
              <tr><th>備註</th><td class="text-danger">${r[COL.NOTE] || ""}</td></tr>`;
  
  document.getElementById("modalBody").innerHTML = html;
  courseModal.show();
}

// ===== 學分試算（直接顯示在課表上方，隨課表即時更新） =====
const GRADE_KEY = "credit_grade";
const CREDIT_RULES = {
  "1": { min: 15, max: 27, text: "下限 15 · 上限 27" },
  "2": { min: 15, max: null, text: "下限 15 · 無上限" },
  "3": { min: 15, max: null, text: "下限 15 · 無上限" },
  "4": { min: null, max: null, text: "大四 (含延修生)：至少修習一門課程" }
};
let currentGrade = "1", shownCredit = 0, creditAnim = null;

function prefersReducedMotion() { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; }

function initCreditPanel() {
  try { currentGrade = localStorage.getItem(GRADE_KEY) || "1"; } catch (e) {}
  if (!CREDIT_RULES[currentGrade]) currentGrade = "1";
  setGrade(currentGrade, true);
  window.addEventListener('resize', () => moveSegIndicator(true));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => moveSegIndicator(true));
}

function setGrade(grade, instant = false) {
  currentGrade = grade;
  try { localStorage.setItem(GRADE_KEY, grade); } catch (e) {}
  document.querySelectorAll('#gradeSeg button').forEach(b => {
    const on = b.dataset.grade === grade;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  moveSegIndicator(instant);
  updateCreditPanel();
}

function moveSegIndicator(instant) {
  const seg = document.getElementById('gradeSeg');
  const btn = seg && seg.querySelector('button.active');
  if (!btn) return;
  const ind = seg.querySelector('.seg-indicator');
  if (instant) ind.style.transition = 'none';
  ind.style.width = btn.offsetWidth + 'px';
  ind.style.transform = `translateX(${btn.offsetLeft}px)`;
  if (instant) { ind.offsetWidth; ind.style.transition = ''; }
}

function getTotalCredits() {
  let total = 0;
  mySchedule.forEach(c => { const r = c.fullData; if (r) { const v = parseFloat(r[COL.CREDIT]); if (!isNaN(v)) total += v; } });
  return total;
}

function updateCreditPanel() {
  const total = getTotalCredits();
  const rule = CREDIT_RULES[currentGrade];
  const count = mySchedule.length;

  let state = "ok", label = "符合規範";
  if (currentGrade === "4") { if (count === 0) { state = "bad"; label = "尚未選課"; } }
  else if (rule.min !== null && total < rule.min) { state = "bad"; label = `還差 ${+(rule.min - total).toFixed(1)} 學分`; }
  else if (rule.max !== null && total > rule.max) { state = "bad"; label = `超過上限 ${+(total - rule.max).toFixed(1)} 學分`; }

  // 量表刻度：有上限時以上限為滿格，否則至少 30 學分
  const scale = Math.max(rule.max || 30, total, 1);
  const pct = v => Math.min(100, (v / scale) * 100) + '%';
  document.getElementById('creditFill').style.width = pct(total);
  const minMark = document.getElementById('creditMinMark'), maxMark = document.getElementById('creditMaxMark');
  minMark.hidden = rule.min === null; if (rule.min !== null) minMark.style.left = pct(rule.min);
  maxMark.hidden = rule.max === null; if (rule.max !== null) maxMark.style.left = pct(rule.max);

  const panel = document.getElementById('creditPanel');
  panel.classList.toggle('is-bad', state === 'bad');
  const status = document.getElementById('creditStatus');
  status.innerHTML = state === 'ok' ? `<i class="bi bi-check-circle-fill"></i> ${label}` : `<i class="bi bi-exclamation-triangle-fill"></i> ${label}`;
  status.title = state === 'ok' ? '' : '學分未在規範內，選課前請務必確認，以免違反選課辦法。';
  document.getElementById('creditRuleText').innerText = rule.text;
  document.getElementById('creditCount').innerText = count;
  animateCredit(total);
}

function animateCredit(to) {
  const el = document.getElementById('creditTotal');
  const from = shownCredit;
  shownCredit = to;
  if (creditAnim) cancelAnimationFrame(creditAnim);
  const fmt = v => (Math.round(v * 10) / 10).toString();
  if (from === to || prefersReducedMotion()) { el.innerText = fmt(to); return; }
  el.classList.remove('bump'); el.offsetWidth; el.classList.add('bump');
  const t0 = performance.now(), dur = 520;
  const step = now => {
    const t = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - t, 3);
    el.innerText = fmt(from + (to - from) * e);
    if (t < 1) creditAnim = requestAnimationFrame(step); else { el.innerText = fmt(to); creditAnim = null; }
  };
  creditAnim = requestAnimationFrame(step);
}

// 側欄黏在頂部導覽列下方：導覽列高度可能隨公告、換行改變
function trackTopbarHeight() {
  const bar = document.querySelector('.app-topbar');
  if (!bar) return;
  const set = () => document.documentElement.style.setProperty('--topbar-h', bar.offsetHeight + 'px');
  set();
  if (window.ResizeObserver) new ResizeObserver(set).observe(bar); else window.addEventListener('resize', set);
  initSidebarFit();
}

// 課程搜尋欄與課表等高：上緣貼齊導覽列（或欄位頂端），下緣貼齊課表底邊或視窗底部，捲動、縮放、課表變高時都會重新計算
function initSidebarFit() {
  const card = document.querySelector('.filter-card');
  const table = document.querySelector('.timetable');
  const col = document.querySelector('.sidebar');
  if (!card || !table || !col) return;
  let queued = false;
  const fit = () => {
    queued = false;
    if (window.innerWidth < 768) { card.style.height = ''; return; }
    const bar = document.querySelector('.app-topbar');
    const topH = bar ? bar.offsetHeight : 0;
    const c = col.getBoundingClientRect(), t = table.getBoundingClientRect();
    const top = Math.max(c.top, topH);
    const bottom = Math.min(t.bottom, window.innerHeight);
    card.style.height = Math.max(260, Math.round(bottom - top)) + 'px';
  };
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(fit); } };
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  if (window.ResizeObserver) { const ro = new ResizeObserver(schedule); ro.observe(table); ro.observe(col); }
  fit();
}

function openInfoModal() {
  const sem = document.getElementById("globalSemester").value; 
  document.getElementById("infoModalTitle").innerText = formatSemesterTitle(sem).replace(" 預排課表", "") + " 選課時程公告";
  currentSchedulesForModal = schedules.filter(item => item.semester === sem);
  
  const filterGroup = document.getElementById('scheduleFilterGroup');
  
  if (/1$/.test(sem) && currentSchedulesForModal.length > 0) {
      filterGroup.style.setProperty('display', 'flex', 'important');
      document.getElementById('schedOld').checked = true; 
      renderScheduleCards('舊生');
  } else {
      filterGroup.style.setProperty('display', 'none', 'important');
      renderScheduleCards('ALL'); 
  }
  infoModal.show();
}

function renderScheduleCards(filterTarget) {
  const container = document.getElementById("infoModalBody"); 
  if(!currentSchedulesForModal || currentSchedulesForModal.length === 0) { 
      container.innerHTML = '<div class="text-center text-muted py-4 w-100">本學期尚無選課公告</div>'; 
      return; 
  }
  
  const now = new Date(); 
  let html = "";
  
  currentSchedulesForModal.forEach(item => {
    let target = item.target || '全部';
    
    if (filterTarget !== 'ALL' && target !== '全部') {
        if (target === '新生' && (filterTarget === '大學部新生' || filterTarget === '碩博班新生')) {
        } else if (!target.includes(filterTarget)) {
            return; 
        }
    }

    let startTime = new Date(item.startISO); 
    let endTime = new Date(item.endISO); 
    let statusClass = "", badgeHtml = "";
    
    let validThemes = ['primary', 'secondary', 'success', 'danger', 'warning', 'info', 'dark'];
    let safeTheme = validThemes.includes(item.theme) ? item.theme : 'primary';
    let themeColor = `var(--bs-${safeTheme})`;

    if (now >= startTime && now <= endTime) { 
        statusClass = "active"; 
        badgeHtml = `<span class="badge bg-${safeTheme} float-end small fw-bold">進行中</span>`; 
    } else if (now > endTime) { 
        statusClass = "past"; 
        badgeHtml = '<span class="badge bg-secondary float-end small fw-bold">已結束</span>'; 
    } else {
        badgeHtml = '<span class="badge bg-light text-secondary border float-end small fw-bold">未開始</span>';
    }
    
    let stepsHtml = '<ul class="step-list">'; 
    item.steps.split('\n').forEach(step => { 
        let cleanStep = step.replace(/^[\d\.\-•、\s]+/, '');
        if(cleanStep) {
            stepsHtml += `<li class="step-item"><i class="bi bi-dot text-${safeTheme}"></i> ${cleanStep}</li>`; 
        }
    }); 
    stepsHtml += '</ul>';
    
    html += `
      <div class="timeline-item ${statusClass}" style="--item-theme: ${themeColor};">
        <div class="timeline-content shadow-sm" style="${statusClass === 'active' ? `border-color: ${themeColor};` : ''}">
          ${badgeHtml}
          <h6 class="fw-bold text-dark mb-1 fs-5" style="padding-right: 70px;">${item.title}</h6>
          <div class="small text-muted fw-bold mb-2"><i class="bi bi-clock"></i> ${item.dateRange}</div>
          ${stepsHtml}
        </div>
      </div>`;
  });
  
  if (html === "") {
      container.innerHTML = `<div class="text-center text-muted py-4 w-100">查無符合條件的選課時程</div>`;
  } else {
      container.innerHTML = html; 
  }
}


// ===================================================================
// UI 元件（v4.4）：下拉選單、展開搜尋框、複製按鈕
// ===================================================================

const escapeHtml = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- 下拉選單（Dropdown Reveal） ----------
   箭頭翻轉 180°、面板自上緣回彈展開、選項逐一滑入；可選擇在面板內加搜尋框 */
const openDropdowns = new Set();
class Dropdown {
  constructor(root, { placeholder = "請選擇", allLabel = null, searchable = false, align = "left", onChange = null } = {}) {
    this.root = root; this.placeholder = placeholder; this.allLabel = allLabel;
    this.searchable = searchable; this.onChange = onChange; this.options = []; this.value = "";
    root.classList.add('dd', align === 'right' ? 'dd-right' : 'dd-left');
    const uid = 'dd-' + Math.random().toString(36).slice(2, 8);
    root.innerHTML = `
      <button type="button" class="dd-btn" aria-haspopup="listbox" aria-expanded="false" aria-controls="${uid}">
        <span class="dd-value is-placeholder">${escapeHtml(placeholder)}</span><i class="bi bi-chevron-down dd-arrow" aria-hidden="true"></i>
      </button>
      <div class="dd-panel" id="${uid}" role="listbox" aria-label="${escapeHtml(placeholder)}">
        ${searchable ? `<div class="dd-search"><i class="bi bi-search" aria-hidden="true"></i><input type="text" placeholder="搜尋${escapeHtml(placeholder)}…" aria-label="搜尋${escapeHtml(placeholder)}"></div>` : ''}
        <div class="dd-options"></div>
      </div>`;
    this.btn = root.querySelector('.dd-btn');
    this.label = root.querySelector('.dd-value');
    this.panel = root.querySelector('.dd-panel');
    this.list = root.querySelector('.dd-options');
    this.search = root.querySelector('.dd-search input');

    this.btn.addEventListener('click', () => this.toggle());
    this.btn.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); this.open(); }
    });
    this.list.addEventListener('click', e => {
      const opt = e.target.closest('.dd-opt'); if (!opt) return;
      this.setValue(opt.dataset.value); this.close(true);
    });
    this.panel.addEventListener('keydown', e => this.onKey(e));
    if (this.search) this.search.addEventListener('input', () => this.filter(this.search.value));
  }
  setOptions(options) {
    this.options = options;
    const items = (this.allLabel !== null ? [{ value: "", label: this.allLabel, isAll: true }] : []).concat(options);
    this.list.innerHTML = items.map((o, i) =>
      `<button type="button" role="option" class="dd-opt${o.isAll ? ' is-all' : ''}" style="--i:${Math.min(i, 10)}" data-value="${escapeHtml(o.value)}" tabindex="-1">${escapeHtml(o.label)}<i class="bi bi-check-lg dd-check" aria-hidden="true"></i></button>`
    ).join('') + '<div class="dd-empty">沒有符合的選項</div>';
    if (this.value && !options.some(o => o.value === this.value)) this.value = "";
    this.render();
  }
  setValue(v, silent = false) {
    const changed = String(v) !== this.value;
    this.value = String(v);
    this.render();
    if (changed && !silent && this.onChange) this.onChange(this.value);
  }
  render() {
    const o = this.options.find(x => x.value === this.value);
    this.label.textContent = o ? o.label : this.placeholder;
    this.label.classList.toggle('is-placeholder', !o);
    this.root.classList.toggle('has-value', !!o && this.value !== "");
    this.list.querySelectorAll('.dd-opt').forEach(b => {
      const on = b.dataset.value === this.value;
      b.classList.toggle('selected', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  filter(q) {
    q = q.trim().toLowerCase(); let n = 0;
    this.list.querySelectorAll('.dd-opt').forEach(b => {
      const show = !q || b.classList.contains('is-all') || b.textContent.toLowerCase().includes(q);
      b.hidden = !show;
      if (show) b.style.setProperty('--i', Math.min(n++, 10));
    });
    this.list.classList.toggle('is-empty', n === 0 || (n === 1 && this.allLabel !== null && q !== ""));
  }
  get isOpen() { return this.root.classList.contains('open'); }
  toggle() { this.isOpen ? this.close(true) : this.open(); }
  open() {
    openDropdowns.forEach(d => d !== this && d.close());
    if (this.search) { this.search.value = ""; this.filter(""); }
    this.root.classList.add('open'); this.btn.setAttribute('aria-expanded', 'true');
    openDropdowns.add(this);
    const sel = this.list.querySelector('.dd-opt.selected');
    requestAnimationFrame(() => {
      if (sel) sel.scrollIntoView({ block: 'nearest' });
      (this.search || sel || this.list.querySelector('.dd-opt'))?.focus({ preventScroll: true });
    });
  }
  close(focusBtn = false) {
    if (!this.isOpen) return;
    this.root.classList.remove('open'); this.btn.setAttribute('aria-expanded', 'false');
    openDropdowns.delete(this);
    if (focusBtn) this.btn.focus({ preventScroll: true });
  }
  onKey(e) {
    const opts = [...this.list.querySelectorAll('.dd-opt:not([hidden])')];
    const idx = opts.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); (opts[idx + 1] || opts[0])?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); (idx <= 0 ? (this.search || opts[opts.length - 1]) : opts[idx - 1])?.focus(); }
    else if (e.key === 'Enter' && document.activeElement === this.search) { e.preventDefault(); opts[this.allLabel !== null && opts.length > 1 ? 1 : 0]?.click(); }
    else if (e.key === 'Tab') this.close();
  }
}
document.addEventListener('pointerdown', e => openDropdowns.forEach(d => { if (!d.root.contains(e.target)) d.close(); }));

let classDD, deptDD, semesterDD;

// 把原生 <select> 換成 Dropdown 外觀，原本讀寫 select.value 的程式不用改
function enhanceSelect(select, opts) {
  const host = document.createElement('div');
  select.insertAdjacentElement('afterend', host);
  select.classList.add('visually-hidden'); select.tabIndex = -1; select.setAttribute('aria-hidden', 'true');
  const dd = new Dropdown(host, Object.assign({}, opts, {
    onChange: v => { setNative.call(select, v); select.dispatchEvent(new Event('change')); }
  }));
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const setNative = desc.set;
  Object.defineProperty(select, 'value', {
    configurable: true,
    get() { return desc.get.call(this); },
    set(v) { setNative.call(this, v); dd.setValue(desc.get.call(this), true); }
  });
  dd.syncFromSelect = () => {
    dd.setOptions([...select.options].map(o => ({ value: o.value, label: o.text })));
    dd.setValue(desc.get.call(select), true);
  };
  dd.syncFromSelect();
  return dd;
}

function initFilterControls() {
  classDD = new Dropdown(document.getElementById('classDD'), {
    placeholder: '班級', allLabel: '全部班級', searchable: true,
    onChange: v => { document.getElementById('classInput').value = v; filterCourses(); }
  });
  deptDD = new Dropdown(document.getElementById('deptDD'), {
    placeholder: '系所', allLabel: '全部系所', searchable: true, align: 'right',
    onChange: v => { document.getElementById('deptInput').value = v; filterCourses(); }
  });
  // clearFilters 會直接改隱藏欄位的值，讓它們保持同步
  const origSet = classDD.setValue.bind(classDD);
  classDD.setValue = (v, silent) => { document.getElementById('classInput').value = v; origSet(v, silent); };
  const origSetD = deptDD.setValue.bind(deptDD);
  deptDD.setValue = (v, silent) => { document.getElementById('deptInput').value = v; origSetD(v, silent); };

  semesterDD = enhanceSelect(document.getElementById('globalSemester'), { placeholder: '選擇學期', align: 'right' });
  semesterDD.root.classList.add('dd-semester');

  initExpandingSearch();
}

/* ---------- 展開搜尋框（Expanding Search） ---------- */
function initExpandingSearch() {
  const box = document.getElementById('xsearch'), input = document.getElementById('keyword');
  input.addEventListener('blur', () => setTimeout(collapseSearchIfEmpty, 120));
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape') { input.value = ''; filterCourses(); input.blur(); }
  });
  // 按「/」快速開啟搜尋
  document.addEventListener('keydown', e => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (document.querySelector('.modal.show')) return;
    e.preventDefault(); openSearch();
  });
}
function openSearch() {
  const box = document.getElementById('xsearch'), input = document.getElementById('keyword');
  if (box.classList.contains('open')) { input.focus(); return; }
  box.classList.add('open');
  document.getElementById('xsearchBtn').setAttribute('aria-expanded', 'true');
  input.tabIndex = 0;
  input.focus({ preventScroll: true });
}
function collapseSearchIfEmpty() {
  const box = document.getElementById('xsearch'), input = document.getElementById('keyword');
  if (!box || input.value.trim() !== '' || document.activeElement === input) return;
  box.classList.remove('open');
  document.getElementById('xsearchBtn').setAttribute('aria-expanded', 'false');
  input.tabIndex = -1;
}

/* ---------- 複製按鈕（Copy Feedback） ---------- */
function copyBtnHtml(text, label) {
  const t = escapeHtml(text);
  return `<button type="button" class="copy-btn" data-copy="${t}" aria-label="${escapeHtml(label || '複製')}" title="${escapeHtml(label || '複製')}" onclick="event.stopPropagation(); copyText(this)">` +
    `<i class="bi bi-clipboard ic-copy" aria-hidden="true"></i><i class="bi bi-check-lg ic-check" aria-hidden="true"></i>` +
    `<span class="copy-tip" role="status">已複製</span></button>`;
}
async function copyText(btn) {
  const text = btn.dataset.copy || '';
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; }
  catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch (e2) {}
    ta.remove();
  }
  if (!ok) return;
  // 太靠近捲動區頂端時，提示框改顯示在下方避免被裁掉
  const scroller = btn.closest('#courseList, .modal-body');
  const below = scroller && (btn.getBoundingClientRect().top - scroller.getBoundingClientRect().top < 40);
  btn.classList.toggle('tip-below', !!below);
  btn.classList.remove('copied'); void btn.offsetWidth; btn.classList.add('copied');
  clearTimeout(btn._copyTimer);
  btn._copyTimer = setTimeout(() => btn.classList.remove('copied'), 1500);
}
