// デュエマ大会（DMPランキング）の取り込み
//  サイトのrobots.txtが自動の巡回を認めていないので、決まった時刻の巡回はしません。
//  参加表明した大会のページをアプリに貼る（共有する）と、その1ページだけを読んで予定に入れます。
//  GET  （アプリから）          … 今の設定と、追加した大会を返す
//  GET  （前の定期実行の名残）  … 何もしないで返す
//  POST （アプリから） action:
//        settings { handle }              … プレイヤー名（取り消しの確認に使う）
//        add      { url }                 … 大会ページのURL（または共有された文）から1件追加
//        remove   { key }                 … 追加した大会を外す
//        recheck  { handle? }             … 追加した大会だけ、参加表明が残っているか確かめる
import { isApp, safeEqual, json } from './_lib.js';
import { loadState, saveState, recheckKnown, takeLock, releaseLock, checkEvent, keyFromUrl, syncServerData, publicState, norm } from './_dmp.js';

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
    // 前は毎朝ここで全国の大会を巡回していた。サイトの決まりに合わせてやめた
    return json({ ok: true, skipped: '自動の巡回はしません（大会ページを貼って追加してください）' });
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
      const key = keyFromUrl(body.url || body.text);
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

    // 'scan' は前の作りのボタン名。古い画面から押されても、追加した大会の確認だけをする
    if (body.action === 'recheck' || body.action === 'scan') {
      if (!(await takeLock())) return json({ error: 'いま別の確認が動いています。1分ほどしてから、もう一度押してください' }, 409);
      try {
        const h = norm(body.handle || '').slice(0, 50);
        if (h && h !== state.conf.handle) state.conf = { ...state.conf, handle: h };
        const report = await recheckKnown(state);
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
