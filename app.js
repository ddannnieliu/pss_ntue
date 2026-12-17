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
  applyLinks();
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
    applyLinks();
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
  const c = mySchedule.find(x => String(x.id) === String(id)); if (!c) return; const r = c.fullData;
  const id4 = String(r[COL.ID]).padStart(4, '0');
  document.getElementById("modalCourseTitle").innerText = r[COL.NAME];
  const fact = (k, v, cls = '') => `<div class="fact${cls}"><dt>${k}</dt><dd>${v}</dd></div>`;
  document.getElementById("modalBody").innerHTML =
    fact('代碼', `<span class="code-chip">${id4}${copyBtnHtml(id4, '複製課程代碼')}</span>`) +
    fact('教師', escapeHtml(r[COL.TEACHER] || '—')) +
    fact('學分', escapeHtml(r[COL.CREDIT] ?? '—')) +
    fact('時間', escapeHtml(r[COL.TIME] || '—')) +
    fact('教室', escapeHtml(r[COL.ROOM] || '—')) +
    fact('班級', escapeHtml(r[COL.CLASS] || '—')) +
    fact('選別', escapeHtml(r[COL.TYPE] || '—')) +
    fact('修別', escapeHtml(r[COL.CATEGORY] || '—')) +
    (r[COL.NOTE] ? fact('備註', escapeHtml(r[COL.NOTE]), ' wide is-note') : '');

  const sys = linkConfig().system;
  const foot = document.getElementById("courseModalFoot");
  foot.innerHTML = sys ? `<a class="btn btn-sm btn-soft" href="${escapeHtml(sys)}" target="_blank" rel="noopener"><i class="bi bi-box-arrow-up-right"></i> 校務系統</a>` : '';
  foot.hidden = !sys;

  renderSyllabus(r[COL.SEM], id4);
  courseModal.show();
}

// ===== 課程大綱（由 GitHub Action 定期從 iNTUE 公開課表抓取，存於 data/syllabus/<學期>/<代碼>.json） =====
const syllabusCache = new Map();
function loadSyllabus(sem, id4) {
  const key = `${sem}/${id4}`;
  if (!syllabusCache.has(key)) {
    const p = fetch(`data/syllabus/${encodeURIComponent(sem)}/${encodeURIComponent(id4)}.json`, { cache: 'no-cache' })
      .then(res => res.ok ? res.json() : null).catch(() => null);
    syllabusCache.set(key, p);
  }
  return syllabusCache.get(key);
}
const SYL_ICONS = { '教學目標': 'bi-bullseye', '教材大綱': 'bi-list-ol', '實施方法': 'bi-easel', '評量方式': 'bi-clipboard-check', '參考資料': 'bi-book', '課程性質': 'bi-tags', 'SDGs連結': 'bi-globe2', 'UCAN共通職能養成': 'bi-person-gear' };
const SYL_TAGS = ['課程性質', 'SDGs連結', 'UCAN共通職能養成'];
const SYL_OPEN = ['教學目標', '評量方式'];
async function renderSyllabus(rawSem, id4) {
  const box = document.getElementById('syllabusBox');
  const sem = String(rawSem || '').replace('-', '');
  box.dataset.key = `${sem}/${id4}`;
  box.innerHTML = `<div class="syl-head"><i class="bi bi-journal-richtext"></i> 課程大綱</div>
    <div class="syl-skel"><span></span><span></span><span></span></div>`;
  const data = await loadSyllabus(sem, id4);
  if (box.dataset.key !== `${sem}/${id4}`) return;   // 使用者已切換到別門課
  if (!data || !(data.sections || []).length && !(data.core || []).length) {
    box.innerHTML = `<div class="syl-head"><i class="bi bi-journal-richtext"></i> 課程大綱</div>
      <div class="syl-empty">目前還沒有這門課的大綱。<br>可能是老師尚未上傳，或學校還沒公布本學期課程，資料每天自動更新。</div>`;
    return;
  }
  const baseTitle = t => t.replace(/\s*【.*】\s*$/, '');
  const tags = (data.sections || []).filter(s => SYL_TAGS.includes(baseTitle(s.title)));
  const main = (data.sections || []).filter(s => !SYL_TAGS.includes(baseTitle(s.title)));
  const tagHtml = tags.map(s => `<div class="syl-tagrow"><span class="syl-taglabel">${escapeHtml(baseTitle(s.title))}</span>${
    s.text.split(/[,，、]\s*/).filter(Boolean).map(t => `<span class="syl-tag">${escapeHtml(t)}</span>`).join('')}</div>`).join('');
  const core = (data.core || []).length
    ? `<details class="syl-sec"><summary><i class="bi bi-stars"></i> 課程核心能力<span class="syl-count">${data.core.length}</span></summary><ul class="syl-core">${
        data.core.map(c => `<li>${escapeHtml(c.competency)}${c.type ? `<small>${escapeHtml(c.type)}</small>` : ''}</li>`).join('')}</ul></details>` : '';
  const secs = main.map(s => {
    const t = baseTitle(s.title), extra = s.title.slice(t.length).trim();
    return `<details class="syl-sec"${SYL_OPEN.includes(t) ? ' open' : ''}><summary><i class="bi ${SYL_ICONS[t] || 'bi-file-text'}"></i> ${escapeHtml(t)}</summary>
      ${extra ? `<div class="syl-note">${escapeHtml(extra)}</div>` : ''}<div class="syl-text">${escapeHtml(s.text)}</div></details>`;
  }).join('');
  box.innerHTML = `<div class="syl-head"><i class="bi bi-journal-richtext"></i> 課程大綱<span class="syl-src">資料來源：iNTUE 公開課表查詢</span></div>
    ${tagHtml ? `<div class="syl-tags">${tagHtml}</div>` : ''}${secs}${core}`;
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

// ===================================================================
// 學校系統連結（可在後台 Setup 表覆寫，不必改程式）
//   SchoolSystemUrl：校務系統入口
// ===================================================================
const DEFAULT_LINKS = {
  system: "https://nsa.ntue.edu.tw/"
};
function linkConfig() {
  return {
    system: String(setupData['SchoolSystemUrl'] || DEFAULT_LINKS.system).trim()
  };
}
function applyLinks() {
  const { system } = linkConfig();
  document.querySelectorAll('[data-link="system"]').forEach(a => {
    a.href = system; a.hidden = !system;
  });
}

// ===================================================================
// 選課時程（v4.5）：倒數提示、時間軸、一鍵加入行事曆
// ===================================================================
const REMIND_KEY = "sched_remind";
const WEEK_ZH = ["日", "一", "二", "三", "四", "五", "六"];
let schedFilterCurrent = 'ALL', schedShowPast = false, schedTicker = null;

function openInfoModal() {
  const sem = document.getElementById("globalSemester").value;
  document.getElementById("infoModalTitle").innerText = formatSemesterTitle(sem) + " 選課時程";
  currentSchedulesForModal = schedules
    .filter(item => item.semester === sem)
    .map((item, i) => ({ ...item, _i: i, _start: new Date(item.startISO), _end: new Date(item.endISO) }))
    .sort((a, b) => (a._start - b._start) || (a._i - b._i));

  const sel = document.getElementById('remindSelect');
  sel.value = getRemindPref();
  if (sel.selectedIndex < 0) sel.value = "60";

  const filterGroup = document.getElementById('scheduleFilterGroup');
  schedShowPast = false;
  if (/1$/.test(sem) && currentSchedulesForModal.length > 0) {
    filterGroup.hidden = false;
    document.getElementById('schedOld').checked = true;
    renderScheduleCards('舊生');
  } else {
    filterGroup.hidden = true;
    renderScheduleCards('ALL');
  }
  applyLinks();
  infoModal.show();
  clearInterval(schedTicker);
  schedTicker = setInterval(() => renderScheduleCards(schedFilterCurrent), 60000);
  document.getElementById('infoModal').addEventListener('hidden.bs.modal', () => clearInterval(schedTicker), { once: true });
}

function schedMatches(item, filterTarget) {
  const target = item.target || '全部';
  if (filterTarget === 'ALL' || target === '全部') return true;
  if (target === '新生' && (filterTarget === '大學部新生' || filterTarget === '碩博班新生')) return true;
  return target.includes(filterTarget);
}
function validDate(d) { return d instanceof Date && !isNaN(d); }
function schedStatus(item, now) {
  if (!validDate(item._start) || !validDate(item._end)) return 'unknown';
  if (now < item._start) return 'upcoming';
  if (now > item._end) return 'past';
  return 'active';
}
function safeThemeOf(item) {
  const valid = ['primary', 'secondary', 'success', 'danger', 'warning', 'info', 'dark'];
  return valid.includes(item.theme) ? item.theme : 'primary';
}

// 「3 天 5 小時」「2 小時 10 分」「8 分鐘」
function humanDuration(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  if (d >= 2) return h ? `${d} 天 ${h} 小時` : `${d} 天`;
  if (d === 1) return `${24 + h} 小時`;
  if (h) return m ? `${h} 小時 ${m} 分` : `${h} 小時`;
  return `${m} 分鐘`;
}
function relDay(date, now) {
  const a = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((a - b) / 86400000);
  return diff === 0 ? '今天' : diff === 1 ? '明天' : diff === -1 ? '昨天' : '';
}
function fmtTime(d) { return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
function fmtDay(d, now) {
  const rel = now ? relDay(d, now) : '';
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEK_ZH[d.getDay()]}）${rel ? ' ' + rel : ''}`;
}
function fmtRange(item, now) {
  const s = item._start, e = item._end;
  if (!validDate(s) || !validDate(e)) return escapeHtml(item.dateRange || '');
  const sameDay = s.toDateString() === e.toDateString();
  if (sameDay) return `<span class="nw">${fmtDay(s, now)} ${fmtTime(s)} – ${fmtTime(e)}</span>`;
  return `<span class="nw">${fmtDay(s, now)} ${fmtTime(s)}</span> <i class="bi bi-arrow-right"></i> <span class="nw">${fmtDay(e, now)} ${fmtTime(e)}</span>`;
}
function stepsOf(item) {
  return String(item.steps || '').split('\n').map(t => t.replace(/^[\d\.\-•、\s]+/, '').trim()).filter(Boolean);
}

function schedHeroHtml(list, now) {
  const active = list.filter(it => schedStatus(it, now) === 'active');
  const next = list.find(it => schedStatus(it, now) === 'upcoming');
  if (active.length) {
    const it = active.slice().sort((a, b) => a._end - b._end)[0];
    const pct = Math.min(100, Math.max(0, (now - it._start) / (it._end - it._start) * 100));
    const left = it._end - now, urgent = left < 86400000;
    return `<div class="sched-hero is-active${urgent ? ' is-urgent' : ''}">
      <div class="hero-main">
        <div class="hero-kicker"><span class="live-dot"></span> 正在進行</div>
        <div class="hero-title">${escapeHtml(it.title)}</div>
        <div class="hero-sub">距離截止還有 <b>${humanDuration(left)}</b> · ${fmtDay(it._end, now)} ${fmtTime(it._end)} 截止</div>
        <div class="hero-bar" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100" aria-label="時程進度"><span style="width:${pct.toFixed(1)}%"></span></div>
      </div>
      <a class="btn btn-primary hero-cta" data-link="system" href="#" target="_blank" rel="noopener"><i class="bi bi-box-arrow-in-right"></i> 前往校務系統選課</a>
    </div>`;
  }
  if (next) {
    return `<div class="sched-hero">
      <div class="hero-main">
        <div class="hero-kicker"><i class="bi bi-hourglass-split"></i> 下一個階段</div>
        <div class="hero-title">${escapeHtml(next.title)}</div>
        <div class="hero-sub"><b>${humanDuration(next._start - now)}</b>後開始 · ${fmtDay(next._start, now)} ${fmtTime(next._start)}</div>
      </div>
      <div class="hero-actions">${calBtnsHtml(next, true)}</div>
    </div>`;
  }
  if (list.length) {
    return `<div class="sched-hero is-done"><div class="hero-main"><div class="hero-kicker"><i class="bi bi-check2-circle"></i> 本學期選課時程已全部結束</div><div class="hero-sub">如需加退選或其他申請，請洽教務處或前往校務系統。</div></div></div>`;
  }
  return '';
}

function calBtnsHtml(item, compact) {
  const k = item._i;
  return `<a class="cal-btn" href="${googleCalUrl(item)}" target="_blank" rel="noopener" title="加入 Google 日曆"><i class="bi bi-google"></i>${compact ? '' : ' Google 日曆'}</a>` +
         `<button type="button" class="cal-btn" onclick="downloadIcs(${k})" title="下載 .ics（Apple 行事曆、Outlook 適用，含提醒）"><i class="bi bi-calendar-plus"></i>${compact ? ' 加入行事曆' : ' Apple / Outlook'}</button>`;
}

function schedCardHtml(item, now) {
  const st = schedStatus(item, now);
  const theme = safeThemeOf(item);
  const s = item._start;
  const statusMap = {
    active: `<span class="sched-chip is-active">進行中 · 剩 ${humanDuration(item._end - now)}</span>`,
    upcoming: `<span class="sched-chip">${humanDuration(s - now)}後開始</span>`,
    past: `<span class="sched-chip is-past">已結束</span>`,
    unknown: ''
  };
  const steps = stepsOf(item);
  const date = validDate(s)
    ? `<div class="sched-date"><span class="m">${s.getMonth() + 1}月</span><span class="d">${s.getDate()}</span><span class="w">週${WEEK_ZH[s.getDay()]}</span></div>`
    : `<div class="sched-date"><i class="bi bi-calendar3"></i></div>`;
  const target = item.target && item.target !== '全部' ? `<span class="sched-target">${escapeHtml(item.target)}</span>` : '';
  return `<article class="sched-card is-${st}" style="--item-theme: var(--bs-${theme});">
    ${date}
    <div class="sched-info">
      <div class="sched-title-row"><h6 class="sched-title">${escapeHtml(item.title)}</h6>${statusMap[st]}</div>
      <div class="sched-when"><i class="bi bi-clock"></i> ${fmtRange(item, now)} ${target}</div>
      ${steps.length ? `<ul class="sched-steps">${steps.map(t => `<li>${escapeHtml(t)}</li>`).join('')}</ul>` : ''}
      ${st !== 'past' && st !== 'unknown' ? `<div class="sched-actions">${st === 'active' ? `<a class="cal-btn primary" data-link="system" href="#" target="_blank" rel="noopener"><i class="bi bi-box-arrow-in-right"></i> 前往校務系統</a>` : ''}${calBtnsHtml(item, false)}</div>` : ''}
    </div>
  </article>`;
}

function renderScheduleCards(filterTarget) {
  schedFilterCurrent = filterTarget;
  const container = document.getElementById("infoModalBody");
  const hero = document.getElementById("schedHero");
  const toolbar = document.getElementById("schedToolbar");
  const list = (currentSchedulesForModal || []).filter(it => schedMatches(it, filterTarget));
  const now = new Date();

  hero.innerHTML = schedHeroHtml(list, now);
  const pending = list.filter(it => ['active', 'upcoming'].includes(schedStatus(it, now)));
  toolbar.hidden = pending.length === 0;

  if (!currentSchedulesForModal || currentSchedulesForModal.length === 0) {
    container.innerHTML = '<div class="sched-empty"><i class="bi bi-calendar-x"></i><div>本學期尚無選課公告</div></div>';
    applyLinks(); return;
  }
  if (!list.length) {
    container.innerHTML = '<div class="sched-empty"><i class="bi bi-funnel"></i><div>查無符合條件的選課時程</div></div>';
    applyLinks(); return;
  }

  const past = list.filter(it => schedStatus(it, now) === 'past');
  const rest = list.filter(it => schedStatus(it, now) !== 'past');
  let html = '';
  if (past.length) {
    html += `<button type="button" class="sched-past-toggle" aria-expanded="${schedShowPast}" onclick="togglePastSchedules()">
      <i class="bi bi-chevron-${schedShowPast ? 'up' : 'down'}"></i> ${schedShowPast ? '收合' : '顯示'}已結束的 ${past.length} 個階段</button>`;
    if (schedShowPast) html += past.map(it => schedCardHtml(it, now)).join('');
  }
  html += rest.map(it => schedCardHtml(it, now)).join('');
  container.innerHTML = html;
  applyLinks();
}
function togglePastSchedules() { schedShowPast = !schedShowPast; renderScheduleCards(schedFilterCurrent); }

// ---------- 加入行事曆 ----------
function getRemindPref() { try { return localStorage.getItem(REMIND_KEY) || "60"; } catch (e) { return "60"; } }
function setRemindPref(v) { try { localStorage.setItem(REMIND_KEY, v); } catch (e) {} showToast('<i class="bi bi-bell-fill me-2"></i> 已更新提醒設定，下載行事曆時套用'); }

function calTitle(item) { return `【北教大選課】${item.title}`; }
function calDetails(item) {
  const steps = stepsOf(item).map((t, i) => `${i + 1}. ${t}`).join('\n');
  const sys = linkConfig().system;
  return [item.target && item.target !== '全部' ? `適用對象：${item.target}` : '', steps, sys ? `校務系統：${sys}` : '', '官方選課專區：https://academicntue.ntue.edu.tw/p/412-1002-485.php']
    .filter(Boolean).join('\n\n');
}
function utcStamp(d) { return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }
function googleCalUrl(item) {
  if (!validDate(item._start) || !validDate(item._end)) return '#';
  const p = new URLSearchParams({
    action: 'TEMPLATE', text: calTitle(item),
    dates: `${utcStamp(item._start)}/${utcStamp(item._end)}`,
    details: calDetails(item), ctz: 'Asia/Taipei'
  });
  return 'https://calendar.google.com/calendar/render?' + p.toString();
}
function icsEscape(t) { return String(t).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
// RFC 5545：每行最多 75 octets，續行以空白開頭（中文字一字 3 bytes，要以 byte 計）
function icsFold(line) {
  const enc = new TextEncoder(); const out = []; let cur = '', bytes = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; bytes = 0; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}
function icsEvent(item) {
  const mins = getRemindPref().split(',').map(Number).filter(n => n > 0);
  const lines = [
    'BEGIN:VEVENT',
    `UID:ntue-${item.semester}-${item._i}-${utcStamp(item._start)}@pss-ntue`,
    `DTSTAMP:${utcStamp(new Date())}`,
    `DTSTART:${utcStamp(item._start)}`,
    `DTEND:${utcStamp(item._end)}`,
    `SUMMARY:${icsEscape(calTitle(item))}`,
    `DESCRIPTION:${icsEscape(calDetails(item))}`
  ];
  const sys = linkConfig().system;
  if (sys) lines.push(`URL:${sys}`);
  mins.forEach(m => lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(item.title + ' 即將開始')}`, `TRIGGER:-PT${m}M`, 'END:VALARM'));
  // 跨日的時程多加一個「截止前 3 小時」提醒，避免只記得開始卻忘了截止
  if (mins.length && item._end - item._start > 86400000) {
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(item.title + ' 即將截止')}`, 'TRIGGER;RELATED=END:-PT3H', 'END:VALARM');
  }
  lines.push('END:VEVENT');
  return lines;
}
function buildIcs(items) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PSS NTUE//Course Schedule//ZH-TW', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:北教大選課時程', 'X-WR-TIMEZONE:Asia/Taipei'];
  items.forEach(it => lines.push(...icsEvent(it)));
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}
function saveIcs(items, filename) {
  const blob = new Blob([buildIcs(items)], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function downloadIcs(idx) {
  const item = currentSchedulesForModal.find(it => it._i === idx);
  if (!item || !validDate(item._start)) return;
  saveIcs([item], `${item.title}.ics`);
  showToast('<i class="bi bi-calendar-check me-2"></i> 已下載，開啟檔案即可加入行事曆');
}
function downloadAllIcs() {
  const now = new Date();
  const items = currentSchedulesForModal.filter(it => schedMatches(it, schedFilterCurrent) && ['active', 'upcoming'].includes(schedStatus(it, now)));
  if (!items.length) return;
  saveIcs(items, `${formatSemesterTitle(items[0].semester)}選課時程.ics`);
  showToast(`<i class="bi bi-calendar-check me-2"></i> 已下載 ${items.length} 個時程，開啟檔案即可匯入`);
}
function showToast(html) {
  document.getElementById('toastMsg').innerHTML = html;
  toastEl && toastEl.show();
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
