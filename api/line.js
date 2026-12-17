// LINEから「今日」などと送ると返事をする（Reply APIなので無料枠を消費しない）
import crypto from 'node:crypto';
import { loadData, textToday, textTomorrow, textWeek, textTasks, lineReply, safeEqual, withGcal, jstDate } from './_lib.js';

const HELP = [
  '使えることば',
  '・今日 … 今日の予定とタスク',
  '・明日 … 明日の予定',
  '・週 … 7日分の予定',
  '・タスク … 未完了のタスク一覧',
  '・ID … あなたのユーザーID（初期設定用）',
].join('\n');

export async function POST(request) {
  const raw = await request.text();
  const secret = process.env.LINE_CHANNEL_SECRET || '';
  const sig = crypto.createHmac('sha256', secret).update(raw).digest('base64');
  if (!secret || !safeEqual(request.headers.get('x-line-signature'), sig)) {
    return new Response('bad signature', { status: 401 });
  }

  const { events = [] } = JSON.parse(raw || '{}');
  for (const ev of events) {
    if (ev.type !== 'message' || ev.message?.type !== 'text') continue;
    const text = ev.message.text.trim();
    const userId = ev.source?.userId;
    try {
      if (/^id$/i.test(text)) {
        await lineReply(ev.replyToken, `あなたのユーザーID:\n${userId}`);
        continue;
      }
      // 自分以外にはデータを見せない
      if (!process.env.LINE_USER_ID || userId !== process.env.LINE_USER_ID) {
        await lineReply(ev.replyToken, 'このアカウントは個人用です。');
        continue;
      }
      const data = await loadData();
      const items = await withGcal(data.items || [], jstDate(), jstDate(6));  // Googleカレンダーの予定も入れる
      let reply;
      if (/今日|きょう/.test(text)) reply = textToday(items);
      else if (/明日|あした/.test(text)) reply = textTomorrow(items);
      else if (/週|しゅう/.test(text)) reply = textWeek(items);
      else if (/タスク|たすく|やること/.test(text)) reply = textTasks(items);
      else reply = HELP;
      await lineReply(ev.replyToken, reply);
    } catch (e) {
      console.error(e);
    }
  }
  return new Response('ok');
}
