// ほかの自分のアプリ（DmLog など）から、持ち主の LINE に短い文を送るための口。
// 共有の合言葉（NOTIFY_SECRET。ヘッダー x-notify-secret）が合うときだけ動く。
// 送り先は LINE_USER_ID に固定で、受け取るのは本文（text・500字まで）だけ。
import { linePush, safeEqual, json } from './_lib.js';

export async function POST(request) {
  const s = process.env.NOTIFY_SECRET;
  if (!s || !safeEqual(request.headers.get('x-notify-secret'), s)) return json({ error: 'unauthorized' }, 401);
  const to = process.env.LINE_USER_ID;
  if (!to) return json({ error: 'LINE_USER_IDが未設定です' }, 500);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'bad json' }, 400);
  }
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > 500) return json({ error: 'text' }, 400);
  try {
    await linePush(to, text);
    return json({ ok: true });
  } catch (e) {
    return json({ error: 'line', detail: String(e?.message || e).slice(0, 100) }, 502);
  }
}
