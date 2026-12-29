// 共通の処理（ファイル名が _ で始まるので、Vercelではページとして公開されません）
import crypto from 'node:crypto';

/* ---------- Upstash Redis（無料のクラウド保存） ---------- */
const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const DATA_KEY = 'schedule:data';

async function redis(command) {
  if (!REDIS_URL || !REDIS_TOKEN) throw new Error('Upstash Redisが未接続です');
  const r = await fetch(REDIS_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
export async function loadData() {
  const v = await redis(['GET', DATA_KEY]);
  return v ? JSON.parse(v) : { items: [] };
}
export async function saveData(data) {
  await redis(['SET', DATA_KEY, JSON.stringify(data)]);
}
// 同じ通知を二重に送らないための印（2日で自動的に消える）。初回だけ true
export async function markOnce(key) {
  return (await redis(['SET', key, '1', 'NX', 'EX', '172800'])) === 'OK';
}
export async function unmark(key) {
  await redis(['DEL', key]);
}

/* ---------- 認証 ---------- */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
export function isApp(request) {
  const s = process.env.APP_SECRET;
  return !!s && safeEqual(request.headers.get('x-app-secret'), s);
}
export const json = (obj, status = 200) => Response.json(obj, { status });

/* ---------- 日付（日本時間） ---------- */
const WD = '日月火水木金土';
export function jstDate(offsetDays = 0) {
  return new Date(Date.now() + 9 * 3600e3 + offsetDays * 864e5).toISOString().slice(0, 10);
}
export function md(ds) {
  const [y, m, d] = ds.split('-').map(Number);
  return `${m}/${d}(${WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]})`;
}
const yenText = c => (Number(c) ? `（${Number(c).toLocaleString('ja-JP')}円）` : '');
const byTime = (a, b) => (a.time || '99:99').localeCompare(b.time || '99:99');

// 移動時間から出発の目安を出す（アプリと同じ計算）
export function leaveTime(e) {
  const t = e.travel;
  if (!t || t.status !== 'ok' || !t.minutes || !/^\d{2}:\d{2}$/.test(e.time || '')) return '';
  const [h, m] = e.time.split(':').map(Number);
  const v = Math.floor((h * 60 + m - t.minutes) / 5) * 5;
  if (v < 0) return '';
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
}

/* ---------- LINEに送る文章を作る ---------- */
function dayBlock(items, ds, label) {
  const evs = items.filter(i => i.type === 'event' && i.date === ds).sort(byTime);
  const tks = items.filter(i => i.type === 'task' && !i.done && !i.urgent && i.date === ds).sort(byTime);
  const lines = [`【${label}${md(ds)}】`];
  if (!evs.length && !tks.length) lines.push('　予定なし');
  evs.forEach(e => {
    lines.push(`・${e.time || '終日'} ${e.tentative ? '（仮）' : ''}${e.title}${yenText(e.cost)}`);
    if (e.dmpClose) lines.push(`　受付：${e.time ? e.time + '〜' : ''}${e.dmpClose}まで`);
    if (e.place) {
      const lv = leaveTime(e);
      const mins = e.travel?.status === 'ok' && e.travel.minutes ? ` 約${e.travel.minutes}分` : '';
      lines.push(`　場所：${e.place}${mins}${lv ? `（${lv}ごろ出発）` : ''}`);
    }
  });
  tks.forEach(t => lines.push(`□ ${t.tentative ? '（仮）' : ''}${t.title}（${t.time ? t.time + (t.alert ? '・1時間前に知らせます' : 'まで') : '期限'}）${yenText(t.cost)}`));
  const total = [...evs, ...tks].reduce((a, i) => a + (i.tentative ? 0 : (Number(i.cost) || 0)), 0);
  if (total) lines.push(`費用合計 ${total.toLocaleString('ja-JP')}円`);
  return lines.join('\n');
}
function overdueBlock(items) {
  const t = jstDate();
  const od = items.filter(i => i.type === 'task' && !i.done && !i.urgent && i.date && i.date < t)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!od.length) return '';
  return '【期限切れ】\n' + od.map(i => `□ ${i.title}（${md(i.date)}）`).join('\n');
}
function noDateBlock(items) {
  const nd = items.filter(i => i.type === 'task' && !i.done && !i.urgent && !i.date);
  if (!nd.length) return '';
  return '【日付なしのタスク】\n' + nd.slice(0, 10).map(i => `□ ${i.title}`).join('\n') + (nd.length > 10 ? `\n…ほか${nd.length - 10}件` : '');
}
// 緊急のタスク（期限の近い順）。朝のまとめのいちばん上に出す
function urgentBlock(items) {
  const u = items.filter(i => i.type === 'task' && i.urgent && !i.done)
    .sort((a, b) => ((a.date || '9999') + (a.time || '99')).localeCompare((b.date || '9999') + (b.time || '99')));
  if (!u.length) return '';
  return '【緊急】\n' + u.map(i => `■ ${i.title}${i.date ? `（${md(i.date)}${i.time ? ' ' + i.time : ''}まで）` : ''}`).join('\n');
}
const clip = s => (s.length > 4900 ? s.slice(0, 4900) + '\n…' : s);

export function textToday(items) {
  return clip([urgentBlock(items), overdueBlock(items), dayBlock(items, jstDate(), '今日 '), noDateBlock(items)].filter(Boolean).join('\n\n'));
}
export function textTomorrow(items) {
  return clip(dayBlock(items, jstDate(1), '明日 '));
}
export function textWeek(items) {
  const blocks = [urgentBlock(items), overdueBlock(items)];
  for (let i = 0; i < 7; i++) {
    const ds = jstDate(i);
    const has = items.some(x => x.date === ds && (x.type === 'event' || !x.done));
    if (has || i === 0) blocks.push(dayBlock(items, ds, i === 0 ? '今日 ' : i === 1 ? '明日 ' : ''));
  }
  return clip(blocks.filter(Boolean).join('\n\n'));
}
export function textTasks(items) {
  const open = items.filter(i => i.type === 'task' && !i.done)
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
  if (!open.length) return '未完了のタスクはありません';
  return clip('【未完了のタスク】\n' + open.map(i => `${i.urgent ? '■ 【緊急】' : '□ '}${i.title}${i.date ? `（${md(i.date)}）` : ''}`).join('\n'));
}

/* ---------- LINE Messaging API ---------- */
async function lineCall(path, body) {
  const r = await fetch(`https://api.line.me/v2/bot/message/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`LINE ${r.status}: ${await r.text()}`);
}
export const linePush = (to, text) => lineCall('push', { to, messages: [{ type: 'text', text }] });
export const lineReply = (replyToken, text) => lineCall('reply', { replyToken, messages: [{ type: 'text', text }] });

/* ---------- 天気（Open-Meteo・国土地理院。どちらも無料・キー不要） ---------- */
// [短い言葉, 説明]
const WMO = {
  0: ['晴', '晴れ'], 1: ['晴', '晴れ'], 2: ['晴/曇', '晴れときどきくもり'], 3: ['曇', 'くもり'],
  45: ['霧', '霧'], 48: ['霧', '霧'],
  51: ['小雨', '霧雨'], 53: ['小雨', '霧雨'], 55: ['雨', '強い霧雨'], 56: ['雨', '冷たい霧雨'], 57: ['雨', '冷たい霧雨'],
  61: ['小雨', '小雨'], 63: ['雨', '雨'], 65: ['大雨', '強い雨'], 66: ['雨', '冷たい雨'], 67: ['雨', '冷たい雨'],
  71: ['雪', '小雪'], 73: ['雪', '雪'], 75: ['大雪', '大雪'], 77: ['雪', '雪'],
  80: ['にわか雨', 'にわか雨'], 81: ['にわか雨', 'にわか雨'], 82: ['大雨', '激しいにわか雨'], 85: ['雪', 'にわか雪'], 86: ['大雪', '激しいにわか雪'],
  95: ['雷雨', '雷雨'], 96: ['雷雨', '雷雨（ひょう）'], 99: ['雷雨', '雷雨（ひょう）'],
};
const wmo = c => WMO[c] || ['', ''];

// 「東久留米駅 徒歩10分」→ 地名と緯度経度
export async function geocode(q) {
  const name = String(q || '').replace(/\s*(徒歩|歩いて|から).*$/, '').trim();
  if (!name) return null;
  try {
    const r = await fetch('https://msearch.gsi.go.jp/address-search/AddressSearch?q=' + encodeURIComponent(name));
    const j = await r.json();
    const f = Array.isArray(j) && j[0];
    if (f) return { name: f.properties?.title || name, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] };
  } catch (e) { /* 次の方法へ */ }
  try {
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=ja&countryCode=JP&name=${encodeURIComponent(name.replace(/駅$/, ''))}`);
    const j = await r.json();
    const g = j.results?.[0];
    if (g) return { name: [g.admin1, g.name].filter(Boolean).join(''), lat: g.latitude, lon: g.longitude };
  } catch (e) { /* 見つからない */ }
  return null;
}

// 今日の天気予報（Open-Meteo）。取れなかったら null
async function forecast(place) {
  const g = await geocode(place);
  if (!g) return null;
  const p = new URLSearchParams({
    latitude: g.lat, longitude: g.lon, timezone: 'Asia/Tokyo', forecast_days: '1',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    hourly: 'temperature_2m,precipitation_probability,weather_code',
  });
  const r = await fetch('https://api.open-meteo.com/v1/forecast?' + p);
  if (!r.ok) return null;
  const w = await r.json();
  const hours = w.hourly.time.map((t, k) => ({
    h: Number(t.slice(11, 13)),
    temp: w.hourly.temperature_2m[k],
    rain: w.hourly.precipitation_probability?.[k] ?? 0,
    code: w.hourly.weather_code[k],
  }));
  return { name: g.name, daily: w.daily, hours };
}

const isSnow = c => [71, 73, 75, 77, 85, 86].includes(c);
const isThunder = c => [95, 96, 99].includes(c);

// 出かけるときのひとこと（傘・服装など）。from〜to時の予報から決める。必ず1行以上返す
export function adviceLines(f, from = 6, to = 22) {
  const hs = f.hours.filter(x => x.h >= from && x.h <= to);
  if (!hs.length) return [];
  const maxRain = Math.max(...hs.map(x => x.rain));
  const temps = hs.map(x => x.temp);
  const max = Math.round(Math.max(...temps)), min = Math.round(Math.min(...temps));
  const wet = hs.find(x => x.rain >= 50);
  const out = [];
  if (hs.some(x => isSnow(x.code))) out.push('☃ 雪の予報です。傘と滑りにくい靴で、時間に余裕をもって出かけると安心です');
  else if (wet) out.push(`☂ 傘を持っていくと安心です（${wet.h}時ごろから降水確率${Math.round(maxRain)}%）`);
  else if (maxRain >= 30) out.push(`☂ 折りたたみ傘をかばんに入れておくと安心です（降水確率 最大${Math.round(maxRain)}%）`);
  else out.push('☀ 傘はいらなさそうです');
  if (hs.some(x => isThunder(x.code))) out.push('⚡ 雷雨の予報があります。急な強い雨に気をつけてください');
  if (max >= 30) out.push('🥵 暑くなります。飲み物を持って、こまめに水分をとりましょう');
  else if (max >= 25) out.push('汗ばむ陽気です。薄着で大丈夫そうです');
  else if (max <= 8) out.push('🧣 寒い一日です。コートや手袋であたたかくして出かけましょう');
  else if (max <= 14) out.push('肌寒いので、上着があると安心です');
  if (max - min >= 10) out.push('朝晩と日中の気温差が大きいので、脱ぎ着しやすい服がおすすめです');
  return out;
}

// 今日の天気の文章。取れなかったら空文字（朝のまとめは天気なしで送る）
export async function weatherText(place) {
  try {
    const f = await forecast(place);
    if (!f) return '';
    const d = f.daily;
    const label = wmo(d.weather_code[0])[1];
    const max = Math.round(d.temperature_2m_max[0]), min = Math.round(d.temperature_2m_min[0]);
    const rain = d.precipitation_probability_max?.[0] ?? null;
    const slots = [9, 12, 15, 18, 21].map(h => {
      const x = f.hours.find(x => x.h === h);
      return x ? `${h}時 ${wmo(x.code)[0]} ${Math.round(x.temp)}℃` : '';
    }).filter(Boolean).join('\n');
    return [
      `【天気】${f.name}`,
      `${label}　最高${max}℃／最低${min}℃${rain !== null ? `　降水確率${rain}%` : ''}`,
      slots,
      '',
      ...adviceLines(f),
    ].join('\n').trim();
  } catch (e) {
    return '';
  }
}

// 出発前のお知らせ用：いまから予定が終わるころまでの天気とひとこと。取れなかったら空文字
export async function weatherAdviceText(place, fromHour, toHour) {
  try {
    const f = await forecast(place);
    if (!f) return '';
    const hs = f.hours.filter(x => x.h >= fromHour && x.h <= toHour);
    if (!hs.length) return '';
    const t = hs.map(x => x.temp);
    const codes = [...new Set(hs.map(x => wmo(x.code)[0]).filter(Boolean))].join('→');
    return [
      `【天気】${f.name}　${codes}　${Math.round(Math.min(...t))}〜${Math.round(Math.max(...t))}℃`,
      ...adviceLines(f, fromHour, toHour),
    ].join('\n');
  } catch (e) {
    return '';
  }
}

/* ---------- Googleカレンダー（予定の読み込み・書き込み） ---------- */
// VercelにGOOGLE_CLIENT_IDとGOOGLE_CLIENT_SECRETを入れると使えるようになります。
// つないだときのトークンはUpstash Redisに保存します（コードやGitHubには残しません）。
const GCAL_TOKEN_KEY = 'gcal:token';
const GCAL_ACCESS_KEY = 'gcal:access';
const GCAL_API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
export const GCAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events';

export const kv = {
  get: k => redis(['GET', k]),
  set: (k, v, sec) => redis(sec ? ['SET', k, v, 'EX', String(sec)] : ['SET', k, v]),
  del: k => redis(['DEL', k]),
};
export const gcalConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
export async function gcalConnected() {
  if (!gcalConfigured()) return false;
  return !!(await kv.get(GCAL_TOKEN_KEY));
}

// GoogleのOAuthのトークン取得（コード→トークン、リフレッシュ）
export async function googleToken(params) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      ...params,
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.error_description || j.error || `HTTP ${r.status}`);
    e.code = j.error;
    throw e;
  }
  return j;
}
export async function gcalSaveToken(tok) {
  const old = await kv.get(GCAL_TOKEN_KEY);
  const refresh = tok.refresh_token || (old && JSON.parse(old).refresh_token);
  if (!refresh) throw new Error('Googleから更新用のトークンが届きませんでした。もう一度つないでください');
  await kv.set(GCAL_TOKEN_KEY, JSON.stringify({ refresh_token: refresh, savedAt: Date.now() }));
  if (tok.access_token) await kv.set(GCAL_ACCESS_KEY, tok.access_token, Math.max(60, (tok.expires_in || 3600) - 120));
  else await kv.del(GCAL_ACCESS_KEY);
}
export async function gcalDisconnect() {
  const raw = await kv.get(GCAL_TOKEN_KEY);
  if (raw) {
    try {
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: JSON.parse(raw).refresh_token }),
      });
    } catch (e) { /* 取り消せなくても保存は消す */ }
  }
  await kv.del(GCAL_TOKEN_KEY);
  await kv.del(GCAL_ACCESS_KEY);
}
async function gcalAccessToken() {
  const cached = await kv.get(GCAL_ACCESS_KEY);
  if (cached) return cached;
  const raw = await kv.get(GCAL_TOKEN_KEY);
  if (!raw) throw new Error('Googleカレンダーにつながっていません');
  try {
    const tok = await googleToken({ refresh_token: JSON.parse(raw).refresh_token, grant_type: 'refresh_token' });
    await kv.set(GCAL_ACCESS_KEY, tok.access_token, Math.max(60, (tok.expires_in || 3600) - 120));
    return tok.access_token;
  } catch (e) {
    if (e.code === 'invalid_grant') {
      await kv.del(GCAL_TOKEN_KEY);
      throw new Error('Googleとの接続が切れました。設定からもう一度つないでください');
    }
    throw new Error('Google：' + e.message);
  }
}
async function gcalFetch(path, opts = {}) {
  const token = await gcalAccessToken();
  const r = await fetch(GCAL_API + path, {
    ...opts,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  if (r.status === 204) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error('Google：' + (j.error?.message || `HTTP ${r.status}`));
    e.status = r.status;
    throw e;
  }
  return j;
}

const nextDay = ds => new Date(Date.parse(ds + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
const jstParts = iso => {
  const s = new Date(Date.parse(iso) + 9 * 3600e3).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 16) };
};
// GoogleのメモはHTMLのことがあるので、文字だけにする
const plainText = s => String(s || '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .trim();

// Googleの予定 → DayLogの予定
export function gcalToItem(ev) {
  const allDay = !!ev.start?.date;
  const s = allDay ? { date: ev.start.date, time: '' } : jstParts(ev.start.dateTime);
  const e = !allDay && ev.end?.dateTime ? jstParts(ev.end.dateTime) : null;
  return {
    id: 'g_' + ev.id,
    gcalId: ev.id,
    type: 'event',
    title: ev.summary || '(無題)',
    date: s.date,
    time: s.time,
    gcalEnd: e && e.date === s.date ? e.time : '',
    place: ev.location || '',
    memo: plainText(ev.description),
    createdAt: Date.parse(ev.created) || Date.now(),
  };
}

// DayLogの予定 → Googleの予定
export function itemToGcal(i) {
  const body = { summary: i.title || '(無題)', location: i.place || '', description: i.memo || '' };
  if (i.time) {
    // バイトは終了時刻どおり（夜をまたいでもOK）。それ以外は、終了時刻が開始より後のときだけ使い、なければ1時間
    let end = i.work && i.end ? i.end : (i.gcalEnd && i.gcalEnd > i.time ? i.gcalEnd : '');
    if (!end) {
      const [h, m] = i.time.split(':').map(Number);
      const x = (h * 60 + m + 60) % 1440;
      end = `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
    }
    const endDate = end <= i.time ? nextDay(i.date) : i.date;
    body.start = { dateTime: `${i.date}T${i.time}:00+09:00`, timeZone: 'Asia/Tokyo' };
    body.end = { dateTime: `${endDate}T${end}:00+09:00`, timeZone: 'Asia/Tokyo' };
  } else {
    body.start = { date: i.date };
    body.end = { date: nextDay(i.date) };
  }
  return body;
}

// from〜to（日本時間の日付）の予定を読む
export async function gcalList(from, to) {
  const out = [];
  let pageToken = '';
  do {
    const p = new URLSearchParams({
      timeMin: `${from}T00:00:00+09:00`, timeMax: `${nextDay(to)}T00:00:00+09:00`,
      singleEvents: 'true', orderBy: 'startTime', maxResults: '250', timeZone: 'Asia/Tokyo',
    });
    if (pageToken) p.set('pageToken', pageToken);
    const j = await gcalFetch('?' + p);
    (j.items || []).filter(ev => ev.status !== 'cancelled' && ev.start).forEach(ev => out.push(gcalToItem(ev)));
    pageToken = j.nextPageToken || '';
  } while (pageToken && out.length < 2000);
  return out;
}
export async function gcalInsert(item) {
  return (await gcalFetch('', { method: 'POST', body: JSON.stringify(itemToGcal(item)) })).id;
}
export async function gcalUpdate(gcalId, item) {
  await gcalFetch('/' + encodeURIComponent(gcalId), { method: 'PATCH', body: JSON.stringify(itemToGcal(item)) });
}
export async function gcalDelete(gcalId) {
  try {
    await gcalFetch('/' + encodeURIComponent(gcalId), { method: 'DELETE' });
  } catch (e) {
    if (e.status !== 404 && e.status !== 410) throw e; // もう消えていればOK
  }
}

// DayLogの予定に、from〜toのGoogleの予定を混ぜる（同じ予定は1つにまとめ、DayLog側だけの情報は残す）
export function mergeGcal(items, gItems, from, to) {
  const old = new Map(items.filter(i => i.gcalId).map(i => [i.gcalId, i]));
  const ids = new Set(gItems.map(g => g.gcalId));
  const kept = items.filter(i => !i.gcalId || (!ids.has(i.gcalId) && (!i.date || i.date < from || i.date > to)));
  const fresh = gItems.map(g => {
    const o = old.get(g.gcalId);
    return o ? { ...o, ...g, id: o.id, createdAt: o.createdAt } : g;
  });
  return [...kept, ...fresh];
}

// LINE通知用：つながっていればGoogleの予定も混ぜる。失敗してもDayLogの予定だけで続ける
export async function withGcal(items, from, to) {
  try {
    if (!(await gcalConnected())) return items;
    return mergeGcal(items, await gcalList(from, to), from, to);
  } catch (e) {
    console.error('gcal', e.message);
    return items;
  }
}
