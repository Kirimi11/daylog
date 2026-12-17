// 毎朝のまとめ通知（Vercelの定期実行から呼ばれる／アプリのテストボタンからも呼べる）
import { loadData, textToday, linePush, isApp, safeEqual, json, weatherText, withGcal, jstDate } from './_lib.js';

export async function GET(request) {
  const cron = process.env.CRON_SECRET;
  const fromCron = !!cron && safeEqual(request.headers.get('authorization'), `Bearer ${cron}`);
  if (!fromCron && !isApp(request)) return json({ error: 'unauthorized' }, 401);

  const to = process.env.LINE_USER_ID;
  if (!to) return json({ error: 'LINE_USER_IDが未設定です' }, 500);

  try {
    const data = await loadData();
    const weatherPlace = data.weatherPlace || '';
    const items = await withGcal(data.items || [], jstDate(), jstDate());  // Googleカレンダーの予定も入れる
    const weather = await weatherText(weatherPlace || process.env.WEATHER_PLACE || '');
    await linePush(to, ['おはようございます', weather, textToday(items)].filter(Boolean).join('\n\n'));
    return json({ ok: true });
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}
