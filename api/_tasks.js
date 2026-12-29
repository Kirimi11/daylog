// アプリの外（Claudeのセッションなど）からタスクを足す・直す・完了にするための仕組み。
// 変更は「操作の記録」（Redis の schedule:ops）に積み、クラウドの予定にもすぐ反映する。
// アプリは同期のときに、まだ受け取っていない操作を自分の予定に取り込む（opsSeen で覚える）。
// アプリが古い一覧で上書きしても、受け取っていない操作はサーバー側でもう一度当てるので消えない。
import crypto from 'node:crypto';
import { loadData, saveData } from './_lib.js';

const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const OPS_KEY = 'schedule:ops';
const URGENT_KEY = 'schedule:urgentSent';   // 「緊急」をLINEで知らせ済みのタスク

async function redis(command) {
  const r = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

export async function loadOps() {
  const v = await redis(['GET', OPS_KEY]);
  return v ? JSON.parse(v) : [];
}
async function saveOps(ops) {
  const cut = Date.now() - 60 * 864e5;   // 60日より前の操作は捨てる
  await redis(['SET', OPS_KEY, JSON.stringify(ops.filter(o => o.at > cut).slice(-500))]);
}

const normTitle = s => String(s || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
export const extId = title => 'ext-' + crypto.createHash('sha1').update(normTitle(title)).digest('hex').slice(0, 10);

// 操作を予定の一覧に当てる（同じ操作を何度当てても結果は同じ）
export function applyOps(items, ops) {
  const out = items.slice();
  for (const o of ops) {
    const k = out.findIndex(i => i.id === (o.item?.id || o.id));
    if (o.op === 'add') { if (k < 0) out.push({ ...o.item }); }
    else if (o.op === 'patch' && k >= 0) out[k] = { ...out[k], ...o.patch };
  }
  return out;
}

// 未完了のタスクからタイトルや id で1件探す
export function findTask(items, q) {
  const n = normTitle(q);
  const open = items.filter(i => i.type === 'task');
  return open.find(i => i.id === q) || open.find(i => normTitle(i.title) === n)
    || open.filter(i => !i.done && normTitle(i.title).includes(n))[0] || null;
}

async function commit(op) {
  const ops = await loadOps();
  ops.push({ opId: crypto.randomUUID(), at: Date.now(), ...op });
  await saveOps(ops);
  const data = await loadData();
  data.items = applyOps(data.items || [], [ops[ops.length - 1]]);
  await saveData(data);
  return data.items;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^\d{2}:\d{2}$/;
function cleanFields(f) {
  const o = {};
  if (f.title !== undefined) o.title = String(f.title).trim();
  if (f.date !== undefined) o.date = DATE.test(f.date) ? f.date : '';
  if (f.time !== undefined) o.time = TIME.test(f.time) ? f.time : '';
  if (f.memo !== undefined) o.memo = String(f.memo);
  if (f.urgent !== undefined) o.urgent = !!f.urgent;
  if (f.alert !== undefined) o.alert = !!f.alert;
  if (f.done !== undefined) o.done = !!f.done;
  return o;
}

// タスクを足す。同じタイトルのタスクがもうあれば足さない
export async function addTask(fields) {
  const data = await loadData();
  const f = cleanFields(fields);
  if (!f.title) throw new Error('タイトルがありません');
  const id = extId(f.title);
  const dup = (data.items || []).find(i => i.type === 'task' && (i.id === id || (normTitle(i.title) === normTitle(f.title) && !i.done)));
  if (dup) return { added: false, item: dup };
  const item = {
    id, type: 'task', title: f.title, date: f.date || '', time: f.time || '', memo: f.memo || '',
    place: '', cost: null, work: false, end: '', breakMin: 0, wage: null, from: '', travel: null,
    done: false, tentative: false, urgent: !!f.urgent, alert: !!f.alert, createdAt: Date.now(),
  };
  await commit({ op: 'add', item });
  return { added: true, item };
}

export async function updateTask(q, fields) {
  const data = await loadData();
  const t = findTask(data.items || [], q);
  if (!t) throw new Error(`タスクが見つかりません：${q}`);
  const patch = cleanFields(fields);
  if (!Object.keys(patch).length) return { item: t };
  const items = await commit({ op: 'patch', id: t.id, patch });
  return { item: items.find(i => i.id === t.id) };
}

// 緊急のタスクで、まだLINEで知らせていないもの（知らせ済みの印もここで付ける）
export async function claimUrgent(items) {
  const list = items.filter(i => i.type === 'task' && i.urgent && !i.done);
  const fresh = [];
  for (const t of list) if ((await redis(['SADD', URGENT_KEY, t.id])) === 1) fresh.push(t);
  return fresh;
}
export async function unclaimUrgent(ids) {
  if (ids.length) await redis(['SREM', URGENT_KEY, ...ids]);
}
