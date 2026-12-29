// アプリ ⇔ クラウド保存（LINE通知がデータを読めるようにする）
import { loadData, saveData, isApp, json } from './_lib.js';
import { loadState, mergeIntoItems } from './_dmp.js';
import { loadOps, applyOps } from './_tasks.js';

export async function GET(request) {
  if (!isApp(request)) return json({ error: 'パスワードが違います' }, 401);
  try {
    let ops = [];
    try { ops = await loadOps(); } catch { /* 操作の記録が読めなくても予定は返す */ }
    return json({ ...(await loadData()), ops });
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}

export async function POST(request) {
  if (!isApp(request)) return json({ error: 'パスワードが違います' }, 401);
  try {
    const body = await request.json();
    if (!Array.isArray(body.items)) return json({ error: 'データの形式が違います' }, 400);
    // dmpSeen：アプリにもう取り込んだデュエマ大会（消した大会をまた足さないため）
    const dmpSeen = (Array.isArray(body.dmpSeen) ? body.dmpSeen : []).map(String).slice(-500);
    let items = body.items;
    try {
      // アプリがまだ受け取っていないデュエマ大会を、クラウド側の予定に残す
      items = mergeIntoItems(items, (await loadState()).events, dmpSeen);
    } catch { /* 大会の取り込みに失敗しても、同期は止めない */ }
    // opsSeen：アプリがもう取り込んだ外からの操作。まだのものはサーバー側でも当てておく（消えないように）
    const opsSeen = (Array.isArray(body.opsSeen) ? body.opsSeen : []).map(String).slice(-500);
    try {
      const seen = new Set(opsSeen);
      items = applyOps(items, (await loadOps()).filter(o => !seen.has(o.opId)));
    } catch { /* 取り込みに失敗しても、同期は止めない */ }
    await saveData({ items, weatherPlace: String(body.weatherPlace || '').slice(0, 100), dmpSeen, updatedAt: Date.now() });
    return json({ ok: true });
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}
