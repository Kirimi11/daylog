// Geminiへの中継（ブラウザから直接つながらないときの予備ルート）
import { isApp, json } from './_lib.js';

export async function POST(request) {
  // キーはアプリから送られたもの、なければVercelの環境変数 GEMINI_API_KEY（このときは同期パスワード必須）
  let key = request.headers.get('x-gemini-key');
  if (!key) {
    if (!process.env.GEMINI_API_KEY) return json({ error: { message: 'Gemini APIキーがありません' } }, 400);
    if (!isApp(request)) return json({ error: { message: 'パスワードが違います' } }, 401);
    key = process.env.GEMINI_API_KEY;
  }
  try {
    const { model, body, list } = await request.json();
    if (list) {   // このキーで使えるモデルの一覧
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': key } });
      return new Response(await r.text(), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    }
    if (!/^[\w.\-]+$/.test(model || '')) return json({ error: { message: 'モデル名が正しくありません' } }, 400);
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body) }
    );
    return new Response(await r.text(), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    return json({ error: { message: 'サーバーからGeminiにつながりませんでした：' + e.message } }, 502);
  }
}
