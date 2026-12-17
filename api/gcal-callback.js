// Googleでログインしたあとに戻ってくる場所。トークンを保存してアプリに戻す
import { kv, googleToken, gcalSaveToken } from './_lib.js';

const back = (request, q) => Response.redirect(new URL('/?' + new URLSearchParams(q), request.url).toString(), 302);

export async function GET(request) {
  const q = new URL(request.url).searchParams;
  if (q.get('error')) return back(request, { gcal: 'error', reason: q.get('error') });
  const state = q.get('state') || '', code = q.get('code') || '';
  if (!/^[0-9a-f]{48}$/.test(state) || !code) return back(request, { gcal: 'error', reason: 'bad_request' });
  try {
    const uri = await kv.get('gcal:state:' + state);
    if (!uri) return back(request, { gcal: 'error', reason: 'expired' });
    await kv.del('gcal:state:' + state);
    const tok = await googleToken({ code, redirect_uri: uri, grant_type: 'authorization_code' });
    await gcalSaveToken(tok);
    return back(request, { gcal: 'ok' });
  } catch (e) {
    console.error('gcal-callback', e.message);
    return back(request, { gcal: 'error', reason: 'token' });
  }
}
