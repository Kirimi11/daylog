// デュエマ大会（DMPランキング）の取り込み
//  GET  （アプリから）          … 今の設定と、見つけた大会を返す
//  GET  （定期実行から）        … 大会を探して、見つけたらDayLogの予定に足す
//        Vercelの定期実行：Authorization: Bearer CRON_SECRET
//        cron-job.orgなど：/api/dmp?key=CRON_SECRET
//  POST （アプリから） action:
//        settings { handle }              … プレイヤー名（全国の大会から探す）
//        add      { url }                 … 大会ページのURLを貼って1件追加
//        remove   { key }                 … 追加した大会を外す
//        scan     { handle? }             … いますぐ探す（名前があれば保存してから）
import { isApp, safeEqual, json } from './_lib.js';
import { loadState, saveState, runScan, takeLock, releaseLock, checkEvent, keyFromUrl, syncServerData, publicState, norm } from './_dmp.js';

function fromCron(request) {
  const cron = process.env.CRON_SECRET;
  if (!cron) return false;
  const key = new URL(request.url).searchParams.get('key');
  return safeEqual(request.headers.get('authorization'), `Bearer ${cron}`) || safeEqual(key, cron);
}

export async function GET(request) {
  const cron = fromCron(request);
  if (!cron && !isApp(request)) return json({ error: 'unauthorized' }, 401);
  try {
    const state = await loadState();
    if (!cron) return json({ ok: true, ...publicState(state) });
    // 毎朝6時台に何回か呼ばれる。前の回の続きから、1か月分の大会を順に確かめる
    if (!(await takeLock())) return json({ ok: true, skipped: 'ほかの確認が動いています' });
    try {
      const s2 = await loadState();   // 鍵を取ってから読み直す
      const report = await runScan(s2, { fresh: false });   // 大会の一覧は6時間以内なら取り直さない
      await saveState(s2);
      await syncServerData(s2.events);
      return json({ ok: true, report });
    } finally { await releaseLock(); }
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}

export async function POST(request) {
  if (!isApp(request)) return json({ error: 'パスワードが違います' }, 401);
  try {
    const body = await request.json().catch(() => ({}));
    const state = await loadState();

    if (body.action === 'settings') {
      state.conf = { handle: norm(body.handle).slice(0, 50) };
      await saveState(state);
      return json({ ok: true, ...publicState(state) });
    }

    if (body.action === 'add') {
      const key = keyFromUrl(body.url);
      if (!key) return json({ error: '大会ページのURLを読み取れませんでした（event.asp?ShopID=… の形のURLを貼ってください）' }, 400);
      const ev = await checkEvent(state, key, true);
      if (!ev.date) return json({ error: '大会ページから開催日を読み取れませんでした' }, 502);
      state.events[key] = ev;
      await saveState(state);
      await syncServerData(state.events);
      return json({ ok: true, added: key, ...publicState(state) });
    }

    if (body.action === 'remove') {
      delete state.events[String(body.key || '')];
      await saveState(state);
      return json({ ok: true, ...publicState(state) });
    }

    if (body.action === 'scan') {
      if (!(await takeLock())) return json({ error: 'いま毎朝の確認が動いています。1分ほどしてから、もう一度押してください' }, 409);
      try {
      // 欄に入っている名前でそのまま探す（保存し忘れても大丈夫なように）
      const h = norm(body.handle || '').slice(0, 50);
      if (h && h !== state.conf.handle) state.conf = { ...state.conf, handle: h };
      const report = await runScan(state, { fresh: false });   // 大会の一覧は朝に取ったものを使う（6時間以内なら）
      await saveState(state);
      await syncServerData(state.events);
      return json({ ok: true, report, ...publicState(state) });
      } finally { await releaseLock(); }
    }

    return json({ error: '不明な操作です' }, 400);
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}
