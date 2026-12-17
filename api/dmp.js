// デュエマ大会（DMPランキング）の取り込み
//  GET  （アプリから）          … 今の設定と、見つけた大会を返す
//  GET  （定期実行から）        … 大会を探して、見つけたらDayLogの予定に足す
//        Vercelの定期実行：Authorization: Bearer CRON_SECRET
//        cron-job.orgなど：/api/dmp?key=CRON_SECRET
//  POST （アプリから） action:
//        settings { handle, prefs, days } … プレイヤー名・地域・何日先まで
//        add      { url }                 … 大会ページのURLを貼って1件追加
//        remove   { key }                 … 追加した大会を外す
//        scan                             … いますぐ探す
import { isApp, safeEqual, json } from './_lib.js';
import { loadState, saveState, runScan, checkEvent, keyFromUrl, syncServerData, publicState, norm } from './_dmp.js';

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
    const report = await runScan(state);
    await saveState(state);
    await syncServerData(state.events);
    return json({ ok: true, report });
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
      const prefs = (Array.isArray(body.prefs) ? body.prefs : String(body.prefs || '').split(/[,、，\s]+/))
        .map(norm).filter(Boolean).slice(0, 10);
      const days = Math.min(Math.max(parseInt(body.days, 10) || 21, 1), 60);
      state.conf = { handle: norm(body.handle).slice(0, 50), prefs, days };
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
      const report = await runScan(state);
      await saveState(state);
      await syncServerData(state.events);
      return json({ ok: true, report, ...publicState(state) });
    }

    return json({ error: '不明な操作です' }, 400);
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}
