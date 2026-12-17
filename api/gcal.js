// Googleカレンダーとの連携（アプリから呼ぶ。同期パスワードが必要）
import crypto from 'node:crypto';
import {
  isApp, json, kv, GCAL_SCOPE, gcalConfigured, gcalConnected, gcalDisconnect,
  gcalList, gcalInsert, gcalUpdate, gcalDelete,
} from './_lib.js';

const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const redirectUri = request => process.env.GOOGLE_REDIRECT_URI || `${new URL(request.url).origin}/api/gcal-callback`;

export async function GET(request) {
  if (!isApp(request)) return json({ error: 'パスワードが違います' }, 401);
  const q = new URL(request.url).searchParams;
  try {
    if (q.get('action') === 'events') {
      const from = q.get('from'), to = q.get('to');
      if (!isDate(from) || !isDate(to)) return json({ error: '日付の形式が違います' }, 400);
      return json({ events: await gcalList(from, to) });
    }
    return json({ configured: gcalConfigured(), connected: await gcalConnected(), redirectUri: redirectUri(request) });
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}

export async function POST(request) {
  if (!isApp(request)) return json({ error: 'パスワードが違います' }, 401);
  try {
    const body = await request.json().catch(() => ({}));
    const it = body.item;
    const okItem = it && it.type === 'event' && isDate(it.date);
    switch (body.action) {
      case 'start': {
        if (!gcalConfigured()) return json({ error: 'VercelにGOOGLE_CLIENT_IDとGOOGLE_CLIENT_SECRETが入っていません' }, 400);
        const state = crypto.randomBytes(24).toString('hex');
        const uri = redirectUri(request);
        await kv.set('gcal:state:' + state, uri, 600);
        const p = new URLSearchParams({
          client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: uri, response_type: 'code',
          scope: GCAL_SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
        });
        return json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + p });
      }
      case 'insert':
        if (!okItem) return json({ error: '予定の形式が違います' }, 400);
        return json({ gcalId: await gcalInsert(it) });
      case 'update':
        if (!okItem || !body.gcalId) return json({ error: '予定の形式が違います' }, 400);
        try {
          await gcalUpdate(String(body.gcalId), it);
          return json({ ok: true });
        } catch (e) {
          if (e.status === 404 || e.status === 410) return json({ ok: true, gone: true });
          throw e;
        }
      case 'delete':
        if (!body.gcalId) return json({ error: 'IDがありません' }, 400);
        await gcalDelete(String(body.gcalId));
        return json({ ok: true });
      case 'disconnect':
        await gcalDisconnect();
        return json({ ok: true });
      default:
        return json({ error: '不明な操作です' }, 400);
    }
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}
