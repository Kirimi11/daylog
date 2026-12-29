// その日の最初の予定について、家を出る時刻の1時間半前にLINEを送る（移動時間が不明なら予定の開始時刻の2時間前）
// cron-job.org などから5分おきに呼び出す：https://<あなたのURL>/api/remind?key=<CRON_SECRET>
import { claimUrgent, unclaimUrgent } from './_tasks.js';
import { loadData, md, linePush, markOnce, unmark, jstDate, safeEqual, json, leaveTime, weatherAdviceText, withGcal } from './_lib.js';

const BEFORE_MIN = 90;          // 家を出る時刻の何分前に送るか
const BEFORE_MIN_NO_TRAVEL = 120; // 移動時間がわからないときは、予定の開始時刻の何分前に送るか
const TASK_BEFORE_MIN = 60;     // 「時刻の前に知らせる」タスク（予約投稿など）を何分前に送るか

// タスクの知らせ：①緊急のタスクが入ったら1通 ②「時刻の前に知らせる」タスクを1時間前に
async function taskNotices(items, to, today, nowMin) {
  const sent = [];
  const fresh = await claimUrgent(items);
  if (fresh.length) {
    const text = ['緊急のタスクが入りました', ...fresh.map(t =>
      `□ ${t.title}${t.date ? `（期限 ${md(t.date)}${t.time ? ' ' + t.time : ''}）` : ''}${t.memo ? `\n　${t.memo}` : ''}`)].join('\n');
    try { await linePush(to, text); sent.push('urgent'); }
    catch (e) { await unclaimUrgent(fresh.map(t => t.id)); }   // 失敗したら次の呼び出しで送り直す
  }
  const due = items.filter(i => i.type === 'task' && i.alert && !i.done && i.date === today && /^\d{2}:\d{2}$/.test(i.time || ''));
  for (const t of due) {
    const [h, m] = t.time.split(':').map(Number);
    const left = h * 60 + m - nowMin;
    if (left > TASK_BEFORE_MIN || left <= 0) continue;
    const mark = `remindTask:${today}:${t.id}:${t.time}`;
    if (!(await markOnce(mark))) continue;
    const text = [`${t.time}まで あと${left}分です`, '', `□ ${t.urgent ? '【緊急】' : ''}${t.title}`, t.memo ? `メモ：${t.memo}` : ''].filter(Boolean).join('\n');
    try { await linePush(to, text); sent.push(t.id); } catch (e) { await unmark(mark); }
  }
  return sent;
}

export async function GET(request) {
  const cron = process.env.CRON_SECRET;
  const key = new URL(request.url).searchParams.get('key');
  const ok = !!cron && (safeEqual(key, cron) || safeEqual(request.headers.get('authorization'), `Bearer ${cron}`));
  if (!ok) return json({ error: 'unauthorized' }, 401);

  const to = process.env.LINE_USER_ID;
  if (!to) return json({ error: 'LINE_USER_IDが未設定です' }, 500);

  try {
    const today = jstDate();
    const data = await loadData();
    const weatherPlace = data.weatherPlace || '';
    const items = await withGcal(data.items || [], today, today);  // Googleカレンダーの予定も入れる
    const jst0 = new Date(Date.now() + 9 * 3600e3);
    try { await taskNotices(data.items || [], to, today, jst0.getUTCHours() * 60 + jst0.getUTCMinutes()); }
    catch (e) { /* タスクの知らせに失敗しても、予定の知らせは続ける */ }
    // 時刻つきの予定のうち、今日いちばん早いもの
    const first = items
      .filter(i => i.type === 'event' && !i.tentative && i.date === today && /^\d{2}:\d{2}$/.test(i.time || ''))  // 仮の予定は除く
      .sort((a, b) => a.time.localeCompare(b.time))[0];
    if (!first) return json({ ok: true, sent: false, reason: '今日は時刻つきの予定なし' });

    const jst = new Date(Date.now() + 9 * 3600e3);
    const nowMin = jst.getUTCHours() * 60 + jst.getUTCMinutes();
    // 移動時間がわかっていれば「家を出る時刻」、わからなければ予定の開始時刻を基準にする
    const lv = leaveTime(first);
    const base = lv || first.time;
    const [h, m] = base.split(':').map(Number);
    const left = h * 60 + m - nowMin;
    // まだ早い／もう出る時刻を過ぎている場合は送らない
    const before = lv ? BEFORE_MIN : BEFORE_MIN_NO_TRAVEL;
    if (left > before || left <= 0) return json({ ok: true, sent: false, left });

    const mark = `remind:${today}:${first.id || first.title}`;
    if (!(await markOnce(mark))) return json({ ok: true, sent: false, reason: '送信済み' });

    const lh = Math.floor(left / 60), lm = left % 60;
    const leftText = (lh ? `${lh}時間` : '') + (lm ? `${lm}分` : '');
    const others = items.filter(i => i.type === 'event' && i.date === today && i !== first).length;
    const tr = first.travel?.status === 'ok' ? first.travel : null;
    const mapURL = first.place
      ? 'https://www.google.com/maps/dir/?' + new URLSearchParams({ api: '1', destination: first.place, travelmode: 'transit' })
      : '';
    // 出発から予定のあと3時間までの天気（場所は予定の場所、なければ設定の天気の地域）
    const fromH = Math.floor(nowMin / 60), toH = Math.min(23, h + 3 + (lv ? Math.ceil((tr?.minutes || 0) / 60) : 0));
    const weather = await weatherAdviceText(first.place || weatherPlace || process.env.WEATHER_PLACE || '', fromH, toH)
      || (weatherPlace && first.place ? await weatherAdviceText(weatherPlace, fromH, toH) : '');
    const text = [
      lv ? `家を出る時刻（${lv}ごろ）まで あと${leftText}です` : `今日最初の予定まで あと${leftText}です`,
      '',
      `${first.time} ${first.title}`,
      first.place ? `場所：${first.place}` : '',
      lv ? `${lv}ごろ出発（移動 約${tr.minutes}分）` : '',
      tr && tr.steps?.length ? tr.steps.map(s => `　${s}`).join('\n') : '',
      first.memo ? `メモ：${first.memo}` : '',
      mapURL ? `経路：${mapURL}` : '',
      others ? `\n今日はほかに${others}件の予定があります` : '',
      weather ? `\n${weather}` : '',
    ].filter(Boolean).join('\n');

    try {
      await linePush(to, text);
    } catch (e) {
      await unmark(mark); // 失敗したら次の呼び出しで再送できるように
      throw e;
    }
    return json({ ok: true, sent: true });
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}
