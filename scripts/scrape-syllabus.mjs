// 從 iNTUE「公開課表查詢」(訪客) 抓取課程大綱（教學計畫），輸出到 data/syllabus/<學期>/
//
//   node scrape-syllabus.mjs              # 抓系統預設學期＋下一學期
//   SEMESTERS=1151,1152 node scrape-syllabus.mjs
//   LIMIT=20 node scrape-syllabus.mjs     # 測試用：每學期只抓前 20 門
//
// 輸出：
//   data/syllabus/<sem>/index.json   有大綱的課程代碼清單 { "1334": "教育心理學(上)", ... }
//   data/syllabus/<sem>/<代碼>.json  單一課程大綱
//
// 對學校伺服器保持禮貌：同時最多 CONCURRENCY 個請求，每個請求間隔 DELAY_MS。

import { fetch, ProxyAgent, setGlobalDispatcher } from 'undici';
import * as cheerio from 'cheerio';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = 'https://nsa.ntue.edu.tw';
const FORM_URL = `${BASE}/b09/b09120`;
const OUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'syllabus');
const CONCURRENCY = Number(process.env.CONCURRENCY || 2);
const DELAY_MS = Number(process.env.DELAY_MS || 400);
const LIMIT = Number(process.env.LIMIT || 0);
const UA = 'Mozilla/5.0 (compatible; pss-ntue-syllabus/1.0; +https://github.com/ddannnieliu/pss_ntue)';

const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
if (proxy) setGlobalDispatcher(new ProxyAgent(proxy));

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 帶 cookie 的 HTTP client ----------
class Session {
  constructor() { this.jar = new Map(); }
  async req(url, opt = {}) {
    for (let hop = 0; hop < 10; hop++) {
      const r = await fetch(url, {
        ...opt, redirect: 'manual',
        headers: { ...(opt.headers || {}), 'user-agent': UA, cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') },
        signal: AbortSignal.timeout(60000)
      });
      for (const c of r.headers.getSetCookie()) {
        const kv = c.split(';')[0]; const i = kv.indexOf('=');
        if (i > 0) this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
      }
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        url = new URL(r.headers.get('location'), url).href; opt = {}; await r.arrayBuffer(); continue;
      }
      if (r.status >= 500) throw new Error(`HTTP ${r.status} ${url}`);
      return { url, status: r.status, text: await r.text() };
    }
    throw new Error('too many redirects');
  }
  // 從首頁取得訪客入口（網址每次不同），進入訪客模式
  async enterGuest() {
    this.jar.clear();
    const home = await this.req(`${BASE}/`);
    const m = home.text.match(/https:\/\/nsa\.ntue\.edu\.tw\/guest\?_q=[^"'<>\s]+/);
    if (!m) throw new Error('找不到訪客入口連結，iNTUE 首頁可能改版了');
    await this.req(m[0].replace(/&amp;/g, '&'));
  }
}

async function withRetry(fn, label, tries = 4) {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (i >= tries) throw e;
      console.warn(`  ↻ ${label} 失敗（${e.message}），第 ${i} 次重試`);
      await sleep(2000 * i);
    }
  }
}

// 取出頁面中 DataTables 內嵌的 "data":[...] 陣列
function extractDataArray(html, mustContain) {
  const out = [];
  let from = 0;
  while (true) {
    const i = html.indexOf('"data":[', from);
    if (i < 0) break;
    const start = i + 7; let depth = 0, inStr = false, esc = false, end = -1;
    for (let k = start; k < html.length; k++) {
      const c = html[k];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '[') depth++;
      else if (c === ']') { depth--; if (depth === 0) { end = k; break; } }
    }
    if (end < 0) break;
    const chunk = html.slice(start, end + 1);
    if (!mustContain || chunk.includes(mustContain)) { try { out.push(JSON.parse(chunk)); } catch {} }
    from = end;
  }
  return out;
}

const stripTags = s => cheerio.load(`<b>${s}</b>`)('b').text().trim();

// ---------- 課程清單 ----------
async function readForm(session) {
  const page = await session.req(FORM_URL);
  if (!page.url.startsWith(FORM_URL)) throw new Error('無法進入公開課表查詢（訪客模式可能失效）');
  const $ = cheerio.load(page.text);
  const form = $('#main');
  const fields = [];
  form.find('input[name], select[name]').each((_, el) => {
    const $el = $(el); const name = $el.attr('name');
    if ($el.attr('type') === 'checkbox') return;
    if (el.tagName === 'select') fields.push([name, $el.find('option[selected]').attr('value') ?? '']);
    else fields.push([name, $el.attr('value') ?? '']);
  });
  const years = $(`select[id="srh[ACADYear]"] option`).toArray().map(o => $(o).attr('value'));
  return { fields, years };
}

async function listCourses(session, year, term) {
  const { fields } = await readForm(session);
  const fd = new URLSearchParams();
  for (const [k, v] of fields) {
    if (k === 'srh[ACADYear][]') fd.append(k, year);
    else if (k === 'srh[Semester][]') fd.append(k, term);
    else fd.append(k, v);
  }
  fd.append('event', 'search');
  const res = await session.req(FORM_URL, {
    method: 'POST', body: fd.toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', referer: FORM_URL }
  });
  const arr = extractDataArray(res.text, '"SemesterCourseNo"')[0] || [];
  return arr.map(c => {
    const link = (String(c.SemesterCourseName).match(/href="([^"]+\/view\/[^"]+)"/) || [])[1];
    return {
      code: String(c.SemesterCourseNo || '').trim().padStart(4, '0'),
      name: stripTags(c.SemesterCourseName),
      enName: (c.SemesterCourseENGName || '').trim(),
      teacher: (c.Teacher || '').trim(),
      className: (c.StudyClassName || '').trim(),
      url: link ? link.replace(/\\\//g, '/') : ''
    };
  }).filter(c => c.code !== '0000');
}

// ---------- 單一課程大綱 ----------
function parseSyllabus(html) {
  const $ = cheerio.load(html);
  const sections = [];
  const clean = t => t.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  // 版面是一連串 .form-group：「標題格」後面接「內容格（含 <pre>）」，一個 .form-row 可能有好幾組
  $('.form-row').each((_, row) => {
    const groups = $(row).children('.form-group').toArray();
    for (let k = 0; k + 1 < groups.length; k++) {
      const label = $(groups[k]), value = $(groups[k + 1]);
      if (label.find('pre').length || !value.find('pre').length) continue;
      const title = label.text().replace(/\s+/g, ' ').trim();
      const text = clean(value.find('pre').text());
      if (title && text && title.length <= 40) sections.push({ title, text });
      k++;
    }
  });
  const core = (extractDataArray(html, '"CoreCompetency"')[0] || [])
    .map(r => ({ competency: stripTags(r.CoreCompetency || ''), type: stripTags(r.CoreTypeName || '') }))
    .filter(r => r.competency);
  return { sections, core };
}

async function fetchSyllabus(session, course) {
  return withRetry(async () => {
    let res = await session.req(course.url, { headers: { referer: FORM_URL } });
    if (!res.url.includes('/view/')) {           // 訪客 session 過期 → 重新進入
      await session.enterGuest();
      res = await session.req(course.url, { headers: { referer: FORM_URL } });
      if (!res.url.includes('/view/')) throw new Error('無法開啟大綱頁面');
    }
    return parseSyllabus(res.text);
  }, `${course.code} ${course.name}`);
}

// ---------- 主程式 ----------
function nextTerm(year, term) { return term === '1' ? [year, '2'] : [String(Number(year) + 1), '1']; }

async function scrapeSemester(session, year, term) {
  const sem = `${year}${term}`;
  console.log(`\n▶ ${year} 學年第 ${term} 學期`);
  const courses = await withRetry(() => listCourses(session, year, term), '課程清單');
  let todo = courses.filter(c => c.url);
  console.log(`  共 ${courses.length} 門課，${todo.length} 門有大綱`);
  if (!courses.length) return { sem, count: 0 };
  if (LIMIT) todo = todo.slice(0, LIMIT);

  const dir = path.join(OUT_DIR, sem);
  await fs.mkdir(dir, { recursive: true });
  const index = {}; let done = 0, failed = 0, i = 0;

  async function worker() {
    while (i < todo.length) {
      const c = todo[i++];
      try {
        const { sections, core } = await fetchSyllabus(session, c);
        if (sections.length || core.length) {
          const data = { semester: sem, code: c.code, name: c.name, enName: c.enName, teacher: c.teacher, className: c.className, sections, core };
          await fs.writeFile(path.join(dir, `${c.code}.json`), JSON.stringify(data, null, 1) + '\n');
          index[c.code] = c.name;
        }
      } catch (e) { failed++; console.warn(`  ✗ ${c.code} ${c.name}：${e.message}`); }
      if (++done % 100 === 0) console.log(`  … ${done}/${todo.length}`);
      await sleep(DELAY_MS);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  // 移除已不存在的課程（LIMIT 測試時不刪）
  if (!LIMIT) {
    for (const f of await fs.readdir(dir)) {
      if (/^\d+\.json$/.test(f) && !index[f.replace('.json', '')]) await fs.unlink(path.join(dir, f));
    }
  }
  const sorted = Object.fromEntries(Object.entries(index).sort(([a], [b]) => a.localeCompare(b)));
  await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify(sorted, null, 1) + '\n');
  console.log(`  ✓ 寫入 ${Object.keys(index).length} 份大綱${failed ? `，${failed} 份失敗` : ''}`);
  if (failed > todo.length * 0.2) throw new Error(`${sem} 失敗比例過高（${failed}/${todo.length}）`);
  return { sem, count: Object.keys(index).length };
}

async function main() {
  const session = new Session();
  await withRetry(() => session.enterGuest(), '進入訪客模式');

  let targets;
  if (process.env.SEMESTERS) {
    targets = process.env.SEMESTERS.split(/[\s,]+/).filter(Boolean).map(s => {
      const m = s.replace('-', '').match(/^(\d{2,3})(\d)$/);
      if (!m) throw new Error(`學期格式錯誤：${s}（例：1151）`);
      return [m[1], m[2]];
    });
  } else {
    const { fields, years } = await readForm(session);
    const get = k => (fields.find(([n]) => n === k) || [])[1];
    const cur = [get('srh[ACADYear][]'), get('srh[Semester][]')];
    const nxt = nextTerm(...cur);
    targets = [cur]; if (years.includes(nxt[0])) targets.push(nxt);
  }

  const results = [];
  for (const [y, t] of targets) results.push(await scrapeSemester(session, y, t));
  console.log('\n完成：', results.map(r => `${r.sem}=${r.count}`).join(', '));
  if (!results.some(r => r.count > 0)) { console.error('沒有抓到任何大綱'); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
