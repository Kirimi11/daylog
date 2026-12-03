// アプリ ⇔ クラウド保存（LINE通知がデータを読めるようにする）
import { loadData, saveData, isApp, json } from './_lib.js';

export async function GET(request) {
  if (!isApp(request)) return json({ error: 'パスワードが違います' }, 401);
  try {
    return json(await loadData());
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}

export async function POST(request) {
  if (!isApp(request)) return json({ error: 'パスワードが違います' }, 401);
  try {
    const body = await request.json();
    if (!Array.isArray(body.items)) return json({ error: 'データの形式が違います' }, 400);
    await saveData({ items: body.items, weatherPlace: String(body.weatherPlace || '').slice(0, 100), updatedAt: Date.now() });
    return json({ ok: true });
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}
