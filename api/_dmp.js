// DMPランキング（デュエマ公認大会サイト）から、参加表明した大会を読み取る処理
// ファイル名が _ で始まるので、Vercelではページとして公開されません。
//
// しくみ：
//  - DMPランキングのパスワードは使いません（保存もしません）
//  - 参加表明した大会のページ（URL）をアプリに貼ると、その大会ページだけを読んで予定にします
//  - 取り消しの確認は、アプリのボタンを押したときに、追加した大会の「参加表明者一覧」だけを見ます
//  - サイトのrobots.txtが自動の巡回を認めていないので、決まった時刻に全国の大会を巡回することはしません
//    （下の runScan は前の作りの名残で、今はどこからも呼びません）
import { loadData, saveData } from './_lib.js';

const BASE = 'https://www.dmp-ranking.com';
const UA = 'DayLog/1.0 (personal schedule tool)';

/* ---------- 保存（Upstash Redis） ---------- */
const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
async function redis(command) {
  if (!REDIS_URL || !REDIS_TOKEN) throw new Error('Upstash Redisが未接続です');
  const r = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
const STATE_KEY = 'dmp:state';
// state = { conf:{handle}, events:{key: ev}, checked:{key: 時刻}, areas:{地域: 参加した回数}, lastRun:{...} }
export async function loadState() {
  const v = await redis(['GET', STATE_KEY]);
  const s = v ? JSON.parse(v) : {};
  return {
    conf: { handle: '', ...(s.conf || {}) },
    events: s.events || {},
    checked: s.checked || {},
    areas: s.areas || {},
    lastRun: s.lastRun || null,
    listCache: s.listCache || null,
    home: s.home || null,
  };
}
// 同時に2つの確認が動いて、結果を上書きし合わないようにする（75秒で自然に外れる）
export async function takeLock() {
  return (await redis(['SET', 'dmp:lock', String(Date.now()), 'NX', 'EX', '75'])) === 'OK';
}
export async function releaseLock() {
  await redis(['DEL', 'dmp:lock']).catch(() => {});
}
export async function saveState(s) {
  // 終わった大会は14日たったら消す
  const old = jstToday(-14);
  for (const [k, ev] of Object.entries(s.events)) if (ev.date && ev.date < old) delete s.events[k];
  for (const [k, t] of Object.entries(s.checked)) if (Date.now() - t > 30 * 864e5) delete s.checked[k];
  await redis(['SET', STATE_KEY, JSON.stringify(s)]);
}

/* ---------- 小さな道具 ---------- */
const jstToday = (offset = 0) => new Date(Date.now() + 9 * 3600e3 + offset * 864e5).toISOString().slice(0, 10);
const pad = n => String(n).padStart(2, '0');
export const norm = s => String(s || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', yen: '¥' };
const decodeEntities = s => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);

// HTML → 行ごとの文字（表のマスや改行で区切る）
export function htmlLines(html) {
  const t = String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(td|th|tr|div|p|li|h\d|table|span)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(t).split('\n').map(norm).filter(Boolean);
}

// 大会のキー（ShopID-EventID-Seq）とURL
export const eventKey = (shop, ev, seq) => `${shop}-${ev}-${seq}`;
export const eventUrl = key => {
  const [s, e, q] = key.split('-');
  return `${BASE}/event.asp?ShopID=${s}&EventID=${e}&Seq=${q}`;
};
const entryUrl = key => eventUrl(key).replace('/event.asp', '/evententry.asp');
// 貼り付けられたURL（または文字）から大会のキーを取り出す
export function keyFromUrl(text) {
  const t = String(text || '');
  if (!/dmp-ranking\.com/i.test(t) && /^https?:/i.test(t.trim())) return null;
  const m = t.match(/ShopID=(\d+)[^\d]+EventID=(\d+)[^\d]+Seq=(\d+)/i);
  return m ? eventKey(m[1], m[2], m[3]) : null;
}

/* ---------- ページを読む（文字コードはShift_JISのことがあるので見分ける） ---------- */
const TIMEOUT = 10 * 1000;   // 1ページを待つ長さ（止まったページで全体が時間切れにならないように）
export async function fetchHtml(url, timeout = TIMEOUT) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ja' }, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
  if (!r.ok) throw new Error(`DMPランキングを開けませんでした（HTTP ${r.status}）`);
  const buf = new Uint8Array(await r.arrayBuffer());
  return decodeBody(buf, r.headers.get('content-type') || '');
}
export function decodeBody(buf, contentType = '') {
  const head = new TextDecoder('latin1').decode(buf.slice(0, 3000));
  const cs = (contentType.match(/charset=([\w-]+)/i) || head.match(/charset=["']?([\w-]+)/i) || [])[1];
  const label = /shift|sjis|x-sjis|windows-31j|cp932/i.test(cs || '') ? 'shift_jis' : /euc/i.test(cs || '') ? 'euc-jp' : (cs || 'utf-8');
  let text;
  try { text = new TextDecoder(label).decode(buf); } catch (e) { text = new TextDecoder('utf-8').decode(buf); }
  // 文字コードが書かれていなくて文字化けしたら、Shift_JISで読み直す
  if (!cs && (text.match(/\uFFFD/g) || []).length > 5) text = new TextDecoder('shift_jis').decode(buf);
  return text;
}

/* ---------- 大会ページ（event.asp）を読む ---------- */
const PREF_RE = /^(北海道|東京都|京都府|大阪府|.{2,3}県)\S/;
export function parseEvent(html, key) {
  const lines = htmlLines(html);
  const all = lines.join('\n');
  const pick = re => (all.match(re) || [])[1] || '';
  const dm = all.match(/開催日\s*[:：]\s*(\d{4})\s*[\/年\-]\s*(\d{1,2})\s*[\/月\-]\s*(\d{1,2})/);
  if (!dm) throw new Error('大会ページから開催日を読み取れませんでした');
  const date = `${dm[1]}-${pad(dm[2])}-${pad(dm[3])}`;
  const hm = s => { const m = String(s).match(/(\d{1,2}):(\d{2})/); return m ? `${pad(m[1])}:${m[2]}` : ''; };
  const reception = hm(pick(/受付開始時刻\s*[:：]\s*(\d{1,2}:\d{2})/));
  const start = hm(pick(/大会開始時刻\s*[:：]\s*(\d{1,2}:\d{2})/));
  const endTime = hm(pick(/終了予定時[刻間]\s*[:：]?\s*(\d{1,2}:\d{2})/));
  // 受付終了：決まった欄はないので、主催者のスケジュール欄の書き方から探す。
  // 「受付終了 13:20」「受付締切：13:20」→「受付… 13:05～13:25」の順。なければ大会開始時刻
  const toMin = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  let receptionEnd = hm(pick(/受付\s*(?:終了|締め?切り?|〆切?|しめきり)[^\n\d]{0,12}(\d{1,2}:\d{2})/));
  if (!receptionEnd) {
    const rm = all.match(/受付[^\n]{0,30}?(\d{1,2}:\d{2})\s*[～〜~\-－ー]\s*(\d{1,2}:\d{2})/);
    if (rm) receptionEnd = hm(rm[2]);
  }
  if (receptionEnd && reception && toMin(receptionEnd) <= toMin(reception)) receptionEnd = '';
  const receptionEndGuess = !receptionEnd && !!start;
  if (!receptionEnd) receptionEnd = start;
  const feeText = pick(/参加費\s*[:：]\s*([^\n]+)/);
  const cost = /無料/.test(feeText) ? 0 : (Number((feeText.match(/[\d,]+/) || [''])[0].replace(/,/g, '')) || null);
  const venue = pick(/会場\s*[:：]\s*([^\n]+)/);
  const format = pick(/フォーマット\s*[:：]\s*([^\n]+?)(?:\s+大会方式|$)/m);
  const capacity = pick(/定員\s*[:：]\s*(\d+)/);
  // 住所：会場の行より後で、都道府県から始まる最初の行
  const vi = lines.findIndex(l => /^会場\s*[:：]/.test(l));
  const addrLine = lines.slice(vi >= 0 ? vi + 1 : 0).find(l => PREF_RE.test(l)) || '';
  const address = addrLine.replace(/\[地図\]|［地図］/g, '').trim();
  // 大会名：「開催日」の行の前にある、ボタン以外の行
  const di = lines.findIndex(l => /開催日\s*[:：]/.test(l));
  let name = '';
  for (let k = di - 1; k >= 0 && k >= di - 4; k--) {
    if (!/^(戻る|参加表明者一覧)$/.test(lines[k])) { name = lines[k]; break; }
  }
  return {
    key, url: eventUrl(key), name: name || 'デュエマ大会', date,
    reception, receptionEnd, receptionEndGuess, start, endTime, cost, venue, address, format, capacity,
  };
}

/* ---------- 参加表明者一覧（evententry.asp）に自分の名前があるか ---------- */
export function hasEntrant(html, handle) {
  const h = norm(handle);
  if (!h) return false;
  return htmlLines(html).some(l => l === h);
}

/* ---------- 大会日程（schedule.asp）の一覧から、近い大会を拾う ---------- */
// 返す形：[{key, date, pref, name}]
export function parseSchedule(html) {
  const rows = String(html).split(/<tr[\s>]/i).slice(1);
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    let m = row.match(/ShopID=(\d+)(?:&amp;|&)EventID=(\d+)(?:&amp;|&)Seq=(\d+)/i);
    if (!m) m = row.match(/on\w+\s*=\s*["'][^"']*\(\s*['"]?(\d+)['"]?\s*,\s*['"]?(\d+)['"]?\s*,\s*['"]?(\d+)['"]?\s*\)/i);
    if (!m) continue;
    const key = eventKey(m[1], m[2], m[3]);
    if (seen.has(key)) continue;
    const cells = row.split(/<t[dh][\s>]/i).slice(1).map(cellText);
    const di = cells.findIndex(c => /^\d{2,4}\/\d{1,2}\/\d{1,2}$/.test(c));
    if (di < 0) continue;
    const [y, mo, d] = cells[di].split('/').map(Number);
    const date = `${y < 100 ? 2000 + y : y}-${pad(mo)}-${pad(d)}`;
    seen.add(key);
    out.push({ key, date, pref: cells[di + 1] || '', name: cells[di + 2] || '' });
  }
  return out;
}

// 表のマス1つぶんの文字。大会名は1文字ずつ別のタグに入っているので、つなげて読む
function cellText(c) {
  const t = String(c).split(/<\/t[dh]>/i)[0]
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(div|p)>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  return norm(decodeEntities(t));
}

/* ---------- 大会格（CS・超CS・GP・エリア・日本一）で絞った一覧 ---------- */
// 大会日程ページの検索フォームの「大会格」を選んで送ると、その種類の大会だけが一覧に出る。
// 検索条件はサイト側のセッション（クッキー）に覚えられる。
export const GRADES = ['CS', '超CS', 'GP', 'エリア', '日本一'];
const GRADE_NAME_RE = /CS|ＣＳ|ｃｓ|GP|ＧＰ|グランプリ|エリア|日本一/i;   // フォームが使えなかったときの予備（大会名で判断）

const attr = (tag, name) => {
  const m = String(tag).match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
};
export function parseSearchForm(html) {
  const forms = String(html).match(/<form\b[\s\S]*?<\/form>/gi) || [];
  for (const f of forms) {
    const selects = [...f.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)];
    const grade = selects.find(m => /超\s*CS/i.test(norm(m[2].replace(/<[^>]+>/g, ' '))));
    if (!grade) continue;
    const fields = [];
    for (const [tag] of f.matchAll(/<input\b[^>]*>/gi)) {
      const name = attr(tag, 'name'); if (!name) continue;
      const type = (attr(tag, 'type') || 'text').toLowerCase();
      if (['button', 'image', 'reset', 'file'].includes(type)) continue;
      if ((type === 'checkbox' || type === 'radio') && !/\bchecked\b/i.test(tag)) continue;
      fields.push({ name, value: attr(tag, 'value') ?? (type === 'checkbox' ? 'on' : ''), submit: type === 'submit' });
    }
    for (const m of f.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/gi)) {
      const name = attr(m[1], 'name'); if (name) fields.push({ name, value: decodeEntities(m[2]) });
    }
    let gradeName = null; const gradeValues = {};
    for (const m of selects) {
      const name = attr(m[1], 'name'); if (!name) continue;
      const opts = [...m[2].matchAll(/<option\b([^>]*)>([^<]*)/gi)].map(o => ({ value: attr(o[1], 'value') ?? norm(decodeEntities(o[2])), label: norm(decodeEntities(o[2])), selected: /\bselected\b/i.test(o[1]) }));
      if (m === grade) { gradeName = name; opts.forEach(o => { gradeValues[o.label] = o.value; }); }
      const sel = opts.find(o => o.selected) || opts[0];
      fields.push({ name, value: sel ? sel.value : '' });
    }
    // 「検索」ボタンがJavaScriptで隠し欄に値を入れてから送る作りなら、それも真似する
    for (const [tag] of f.matchAll(/<(?:input|button)\b[^>]*>/gi)) {
      const label = attr(tag, 'value') || '';
      const onclick = attr(tag, 'onclick') || '';
      if (!/検索/.test(label + onclick) || /リセット|reset|clear/i.test(label + onclick)) continue;
      for (const m of onclick.matchAll(/\.?(\w+)\.value\s*=\s*['"]([^'"]*)['"]/g)) {
        const fld = fields.find(x => x.name === m[1]); if (fld) fld.value = m[2]; else fields.push({ name: m[1], value: m[2] });
      }
    }
    // 送信ボタンは「検索」のものだけを残す
    const subs = fields.filter(x => x.submit);
    const keep = subs.find(x => /検索/.test(x.value)) || subs[0];
    const out = fields.filter(x => !x.submit || x === keep);
    const formTag = f.match(/<form\b[^>]*>/i)[0];
    return { action: attr(formTag, 'action') || 'schedule.asp', method: (attr(formTag, 'method') || 'get').toLowerCase(), fields: out, gradeName, gradeValues };
  }
  return null;
}

// Shift_JISでURLの形にする（サイトはShift_JIS）
let SJIS = null;
function sjisMap() {
  if (SJIS) return SJIS;
  SJIS = new Map();
  const dec = new TextDecoder('shift_jis');
  for (let a = 0x81; a <= 0xfc; a++) {
    if (a > 0x9f && a < 0xe0) continue;
    for (let b = 0x40; b <= 0xfc; b++) {
      if (b === 0x7f) continue;
      const ch = dec.decode(new Uint8Array([a, b]));
      if (ch.length === 1 && ch !== '\uFFFD' && !SJIS.has(ch)) SJIS.set(ch, [a, b]);
    }
  }
  for (let c = 0xa1; c <= 0xdf; c++) SJIS.set(dec.decode(new Uint8Array([c])), [c]);
  return SJIS;
}
export function sjisEncode(str) {
  let out = '';
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out += /[A-Za-z0-9*\-._]/.test(ch) ? ch : ch === ' ' ? '+' : '%' + c.toString(16).toUpperCase().padStart(2, '0');
    else for (const b of (sjisMap().get(ch) || [0x3f])) out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

// クッキーを覚えながら開く
async function fetchJar(jar, url, opts = {}) {
  const headers = { 'User-Agent': UA, 'Accept-Language': 'ja', ...(opts.headers || {}) };
  if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await fetch(url, { ...opts, headers, redirect: 'follow', signal: AbortSignal.timeout(opts.timeout || TIMEOUT) });
  const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : (r.headers.get('set-cookie') ? [r.headers.get('set-cookie')] : []);
  for (const c of sc) { const m = String(c).match(/^\s*([^=;\s]+)=([^;]*)/); if (m) jar.set(m[1], m[2]); }
  if (!r.ok) throw new Error(`DMPランキングを開けませんでした（HTTP ${r.status}）`);
  return decodeBody(new Uint8Array(await r.arrayBuffer()), r.headers.get('content-type') || '');
}

// CS・超CS・GP・エリア・日本一の大会を集める。{ list, grades:{CS:件数,...}, how:'form'|'name' }
export async function fetchGradedSchedule() {
  const first = await fetchJar(new Map(), `${BASE}/schedule.asp`, { timeout: 15000 });
  const all = parseSchedule(first);
  const allSig = all.map(x => x.key).join(',');
  const form = parseSearchForm(first);
  const byName = () => ({ list: all.filter(x => GRADE_NAME_RE.test(x.name)), grades: {}, how: 'name', total: all.length });
  if (!form || !form.gradeName || !GRADES.every(g => form.gradeValues[g] != null)) return byName();
  const action = new URL(form.action, `${BASE}/schedule.asp`).href;
  // 5種類を同時に調べる（1種類ずつ別のセッションで。待ち時間を短くするため）
  const one = async g => {
    const jar = new Map();
    const body = form.fields.map(f => `${sjisEncode(f.name)}=${sjisEncode(f.name === form.gradeName ? form.gradeValues[g] : f.value)}`).join('&');
    const html = form.method === 'post'
      ? await fetchJar(jar, action, { method: 'POST', body, timeout: 15000, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: `${BASE}/schedule.asp` } })
      : await fetchJar(jar, `${action}${action.includes('?') ? '&' : '?'}${body}`, { timeout: 15000 });
    let rows = parseSchedule(html);
    // 検索結果が空なら、覚えた条件で一覧を開き直す
    if (!rows.length && jar.size) {
      const again = parseSchedule(await fetchJar(jar, `${BASE}/schedule.asp`, { timeout: 15000 }));
      if (again.map(x => x.key).join(',') !== allSig) rows = again;
    }
    return rows;
  };
  const res = await Promise.all(GRADES.map(g => one(g).catch(() => null)));
  if (res.every(r => r === null)) return byName();
  const grades = {}, seen = new Map(), sets = [];
  GRADES.forEach((g, i) => {
    const rows = res[i];
    grades[g] = rows ? rows.length : null;
    if (!rows) return;
    sets.push(rows.map(x => x.key).join(','));
    for (const x of rows) if (!seen.has(x.key)) seen.set(x.key, { ...x, grade: g });
  });
  // 種類ごとに結果が変わらない（絞り込みが効いていない）ときは、大会名で判断する
  if (sets.length > 1 && new Set(sets).size === 1 && sets[0] === allSig) return byName();
  return { list: [...seen.values()], grades, how: 'form', total: all.length };
}

// 一覧は6時間とっておき、「いま探す」で毎回取り直さない
const LIST_TTL = 6 * 3600e3;
async function gradedList(state, fresh) {
  const c = state.listCache;
  if (!fresh && c && Date.now() - c.at < LIST_TTL && c.list?.length) return { ...c, cached: true };
  const got = await fetchGradedSchedule();
  state.listCache = { at: Date.now(), how: got.how, grades: got.grades, total: got.total, list: got.list.map(({ key, date, pref }) => ({ key, date, pref })) };
  return got;
}

/* ---------- DayLogの予定にする ---------- */
export function eventToItem(ev) {
  const memo = [
    ev.venue ? `会場：${ev.venue}` : '',
    ev.reception ? `受付 ${ev.reception}〜${ev.receptionEnd || ''}${ev.receptionEndGuess ? '（大会開始まで）' : ''}` : '',
    ev.start ? `大会開始 ${ev.start}` : '',
    ev.endTime ? `終了予定 ${ev.endTime}` : '',
    ev.format ? `フォーマット：${ev.format}` : '',
    ev.capacity ? `定員 ${ev.capacity}人` : '',
    `大会ページ：${ev.url}`,
  ].filter(Boolean).join('\n');
  return {
    id: 'd_' + ev.key,
    dmpKey: ev.key,
    type: 'event',
    title: ev.name,
    date: ev.date,
    time: ev.reception || ev.start || '',   // 受付に間に合うように、受付開始の時刻で入れる
    dmpClose: ev.receptionEnd || '',          // 受付終了（予定の一覧とLINEに出す）
    place: ev.address || ev.venue || '',
    cost: ev.cost,
    memo,
    createdAt: Date.now(),
  };
}

// サーバーに保存しているデータ（LINE通知用）にも大会を入れる。
// seen：アプリが一度でも取り込んだ大会（アプリで消した大会をまた入れないため）
export function mergeIntoItems(items, events, seen = []) {
  const seenSet = new Set(seen);
  const byKey = new Map(Object.values(events).map(e => [e.key, e]));
  // 参加表明が取り消された大会は消す
  let out = items.filter(i => !i.dmpKey || byKey.get(i.dmpKey)?.status !== 'gone');
  // 前に入れた大会にも受付終了を入れる（ほかの欄は、自分で直したかもしれないので触らない）
  out = out.map(i => {
    const ev = i.dmpKey && byKey.get(i.dmpKey);
    return ev?.receptionEnd && i.dmpClose !== ev.receptionEnd ? { ...i, dmpClose: ev.receptionEnd } : i;
  });
  const have = new Set(out.filter(i => i.dmpKey).map(i => i.dmpKey));
  for (const ev of byKey.values()) {
    if (ev.status !== 'entered' || have.has(ev.key) || seenSet.has(ev.key)) continue;
    if (ev.date < jstToday()) continue;
    out.push(eventToItem(ev));
  }
  return out;
}
export async function syncServerData(events) {
  const data = await loadData();
  const before = JSON.stringify(data.items || []);
  data.items = mergeIntoItems(data.items || [], events, data.dmpSeen || []);
  if (JSON.stringify(data.items) !== before) await saveData(data);
}

/* ---------- 1つの大会を調べる ---------- */
// manual：アプリでURLを貼って追加した大会
export async function checkEvent(state, key, manual = false) {
  const { handle } = state.conf;
  let entered = null;   // null＝名前が未設定で確かめられない
  if (handle) {
    entered = hasEntrant(await fetchHtml(entryUrl(key)), handle);
    state.checked[key] = Date.now();
    // まだ参加が見つかっていない大会で名前がなければ、大会ページは開かない（サイトへのアクセスを減らす）
    if (!entered && !manual && !state.events[key]) return { key, status: 'not', checkedAt: Date.now() };
  }
  const ev = { ...(state.events[key] || {}), ...parseEvent(await fetchHtml(eventUrl(key)), key) };
  if (manual) ev.manual = true;
  if (entered === true) { ev.status = 'entered'; ev.confirmed = true; }
  // 一覧で名前を一度見つけた大会から名前が消えたら「取り消し」
  else if (entered === false) ev.status = ev.confirmed ? 'gone' : ev.manual ? 'entered' : 'not';
  else ev.status = ev.manual ? 'entered' : (ev.status || 'not');
  ev.checkedAt = Date.now();
  state.checked[key] = Date.now();
  return ev;
}

// 並べて少しずつ調べる（相手のサイトに負担をかけないよう同時に4件まで）
// deadline（時刻）を過ぎたら、新しくは始めない（結果は undefined のまま）
async function pool(list, n, fn, deadline = Infinity) {
  const res = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length && Date.now() < deadline) { const k = i++; res[k] = await fn(list[k]).catch(e => ({ error: e.message })); }
  }));
  return res;
}

/* ---------- まとめて調べる（毎日の定期実行・アプリの「いま探す」） ---------- */
// 全国の大会から探す。何日先まで見るかは決めず、時間が許す分だけ近い日の大会から順に確かめる。
// 前に確かめた大会は、日が近いほどこまめに、遠いほど間を空けて確かめ直す
const TIME_BUDGET = 40 * 1000;   // 新しく確かめ始めるのはここまで（1ページ最大10秒待つので、Vercelの上限60秒に収まる）
const MAX_CHECKS = 800;          // 念のための上限
// 1か月先までの大会を、毎日1回ずつ確かめ直す（毎朝の数回の実行で全部回る）
const DAYS_AHEAD = 31;
const recheckAfter = () => 20 * 3600e3;
const areaOf = pref => norm(pref).split(' ')[0].replace(/[都府県]$/, '');

/* ---------- ランキングから、その人がふだん出ている地方を知る ---------- */
// 全国ランキング（ranking.asp）の行は「399位 名前 3650pts 関東133位」の形。地方名から都道府県を決める
const REGIONS = {
  '北海道': ['北海道'],
  '東北': ['青森', '岩手', '宮城', '秋田', '山形', '福島'],
  '北関東甲信': ['茨城', '栃木', '群馬', '山梨', '長野', '新潟'],
  '関東': ['東京', '神奈川', '千葉', '埼玉'],
  '東海': ['愛知', '岐阜', '三重', '静岡'],
  '北陸': ['新潟', '富山', '石川', '福井'],
  '関西': ['大阪', '京都', '兵庫', '奈良', '和歌山', '滋賀'],
  '中国四国': ['鳥取', '島根', '岡山', '広島', '山口', '徳島', '香川', '愛媛', '高知'],
  '北九州': ['福岡', '佐賀', '長崎', '大分'],
  '南九州沖縄': ['熊本', '宮崎', '鹿児島', '沖縄'],
};
const REGION_RE = new RegExp(`^(${Object.keys(REGIONS).join('|')})(?:エリア)?\\s*\\d+位$`);
export function findRegion(html, handle) {
  const h = norm(handle);
  if (!h) return '';
  const lines = htmlLines(html);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== h) continue;
    for (let k = i + 1; k < lines.length && k <= i + 8; k++) {
      const m = lines[k].match(REGION_RE);
      if (m) return m[1];
    }
  }
  return '';
}
async function homeRegion(state) {
  const handle = state.conf.handle;
  const h = state.home;
  // 見つかったら7日、見つからなかったら1日とっておく
  if (h && h.handle === handle && Date.now() - h.at < (h.region ? 7 : 1) * 864e5) return h.region;
  let region = '';
  try { region = findRegion(await fetchHtml(`${BASE}/ranking.asp`, 15 * 1000), handle); }
  catch (e) { return h?.handle === handle ? h.region : ''; }
  state.home = { handle, region, at: Date.now() };
  return region;
}
export async function runScan(state, { fresh: refreshList = true } = {}) {
  state.areas ||= {}; state.events ||= {}; state.checked ||= {};
  const { handle } = state.conf;
  const started = Date.now();
  const report = { at: started, listed: 0, candidates: 0, checked: 0, found: 0, errors: 0, until: '', later: 0, note: '' };
  const today = jstToday(), until = jstToday(DAYS_AHEAD);

  // 1) すでに見つけた大会・貼り付けた大会を確かめ直す（取り消しに気づくため）
  const known = Object.values(state.events).filter(e => e.date >= today && (e.status === 'entered' || e.manual)).map(e => e.key);

  // 2) 名前が決まっていれば、全国の大会日程から新しい大会を探す
  let fresh = [], prefOf = {}, dateOf = {};
  if (handle) {
    const [got, region] = await Promise.all([gradedList(state, refreshList), homeRegion(state)]);
    const homePrefs = REGIONS[region] || [];
    report.home = region;
    const list = got.list;
    report.listed = list.length;
    report.grades = got.grades;
    report.how = got.how;
    if (!got.total) report.note = '大会日程の一覧を読み取れませんでした（サイトの作りが変わったかもしれません）';
    else if (got.how === 'name') report.note = '大会格で絞り込めなかったので、大会名にCS・GP・エリア・日本一が入っている大会を確かめました';
    // 前に参加した地域とリモート大会を先に確かめる
    const usual = a => (state.areas[a] || 0) > 0 || /リモート/.test(a);
    const due = list
      .filter(x => x.date >= today && x.date <= until && !known.includes(x.key))
      .filter(x => Date.now() - (state.checked[x.key] || 0) >= recheckAfter(x.date, today))
      // 0：前に参加した地域・リモート　1：ランキングに出ている地方　2：ほかの地域
      .map(x => ({ ...x, first: usual(areaOf(x.pref)) || /リモート/.test(x.pref) ? 0 : homePrefs.includes(areaOf(x.pref)) ? 1 : 2 }))
      .sort((a, b) => a.first - b.first || a.date.localeCompare(b.date));
    fresh = due.slice(0, MAX_CHECKS).map(x => x.key);
    due.forEach(x => { prefOf[x.key] = x.pref; dateOf[x.key] = x.first === 2 ? x.date : ''; });
  } else {
    report.note = 'プレイヤー名が未設定なので、貼り付けた大会だけを確かめました';
  }

  const keys = [...known, ...fresh];
  const results = await pool(keys, 8, k => checkEvent(state, k), started + TIME_BUDGET);
  for (let idx = 0; idx < keys.length; idx++) {
    const ev = results[idx];
    if (ev === undefined) { if (idx >= known.length) report.later++; continue; }   // 時間切れで次に回した
    if (!ev || ev.error) { report.errors++; continue; }
    report.checked++;
    const k = keys[idx];
    if (idx >= known.length) report.candidates++;
    if (ev.status === 'not' && !state.events[k]?.manual) { delete state.events[k]; continue; }
    if (prefOf[k]) ev.pref = prefOf[k];
    const isNew = !state.events[k]?.confirmed && ev.confirmed;
    state.events[k] = { ...state.events[k], ...ev };
    if (ev.status === 'entered') report.found++;
    if (isNew && ev.pref) { const a = areaOf(ev.pref); state.areas[a] = (state.areas[a] || 0) + 1; }
  }
  // ほかの地域の大会を、どの日の分まで確かめたか（全部確かめ終わったときは空）
  if (report.later) {
    report.until = fresh.filter((k, i) => results[known.length + i] !== undefined)
      .map(k => dateOf[k]).filter(Boolean).sort().pop() || '';
  }
  // 1か月分のうち、きょう確かめ終わった大会の数
  if (handle && report.listed) {
    const inRange = (state.listCache?.list || []).filter(x => x.date >= today && x.date <= until);
    report.total = inRange.length;
    report.done = inRange.filter(x => Date.now() - (state.checked[x.key] || 0) < recheckAfter()).length;
  }
  state.lastRun = report;
  return report;
}

/* ---------- 追加した大会だけを確かめ直す（アプリの「表明を確かめ直す」） ---------- */
// 名前が参加表明者一覧から消えていたら「取り消し」にして、予定から外す。
// 相手のサイトに負担をかけないよう、同時に2件まで・40秒まで
export async function recheckKnown(state) {
  state.events ||= {}; state.checked ||= {};
  const started = Date.now();
  const today = jstToday();
  const report = { at: started, mode: 'recheck', checked: 0, gone: 0, errors: 0, later: 0, note: '' };
  if (!state.conf.handle) {
    report.note = 'プレイヤー名が未設定なので、取り消しは確かめられませんでした';
    state.lastRun = report;
    return report;
  }
  const keys = Object.values(state.events)
    .filter(e => e.date >= today && (e.status === 'entered' || e.manual))
    .map(e => e.key);
  const results = await pool(keys, 2, k => checkEvent(state, k), started + TIME_BUDGET);
  keys.forEach((k, i) => {
    const ev = results[i];
    if (ev === undefined) { report.later++; return; }
    if (!ev || ev.error) { report.errors++; return; }
    report.checked++;
    if (ev.status === 'gone' && state.events[k]?.status !== 'gone') report.gone++;
    state.events[k] = { ...state.events[k], ...ev };
  });
  state.lastRun = report;
  return report;
}

// アプリに返す形
export const publicState = s => ({
  conf: s.conf,
  events: Object.values(s.events).filter(e => e.date >= jstToday(-1)).sort((a, b) => a.date.localeCompare(b.date)),
  items: Object.values(s.events).filter(e => e.status === 'entered' || e.status === 'gone').map(e => ({ ...eventToItem(e), dmpStatus: e.status })),
  lastRun: s.lastRun,
});
