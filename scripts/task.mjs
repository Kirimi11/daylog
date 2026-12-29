// DayLog のタスクを、アプリの外（Claudeのセッションなど）から足す・直す・完了にする。
// 必要な環境変数：KV_REST_API_URL と KV_REST_API_TOKEN（Vercel の daylog プロジェクトと同じ値）。
// 鍵はファイルに書かず、実行するときの環境変数で渡すこと。
//
//   node scripts/task.mjs list
//   node scripts/task.mjs add "タイトル" [--urgent] [--date 2026-12-31] [--time 18:00] [--alert] [--memo "補足"]
//   node scripts/task.mjs update "タイトルの一部かid" [--title 新しい名前] [--date …] [--time …] [--urgent|--no-urgent] [--alert|--no-alert] [--memo …]
//   node scripts/task.mjs done "タイトルの一部かid"      （undone で未完了に戻す）
//
// --urgent：緊急。5分以内にLINEへ1通届き、朝のまとめのいちばん上に出る
// --alert ：その日の --time の1時間前にLINEで知らせる（予約投稿・アップロードなど）
// 同じタイトルの未完了タスクがもうあれば、add は何もしない（二重に入らない）。
if (!process.env.KV_REST_API_URL || !process.env.KV_REST_API_TOKEN) {
  console.error('KV_REST_API_URL と KV_REST_API_TOKEN を環境変数で渡してください');
  process.exit(1);
}
const { addTask, updateTask, findTask } = await import('../api/_tasks.js');
const { loadData } = await import('../api/_lib.js');

const [cmd, target, ...rest] = process.argv.slice(2);
const opt = {};
for (let k = 0; k < rest.length; k++) {
  const a = rest[k];
  if (a === '--urgent') opt.urgent = true;
  else if (a === '--no-urgent') opt.urgent = false;
  else if (a === '--alert') opt.alert = true;
  else if (a === '--no-alert') opt.alert = false;
  else if (/^--(title|date|time|memo)$/.test(a)) opt[a.slice(2)] = rest[++k] ?? '';
  else { console.error('わからない指定：' + a); process.exit(1); }
}
const show = t => `${t.done ? '✓' : '□'} ${t.urgent ? '[緊急] ' : ''}${t.title}${t.date ? `  ${t.date}${t.time ? ' ' + t.time : ''}` : ''}${t.alert ? '  (1時間前に通知)' : ''}  [${t.id}]`;

if (cmd === 'list') {
  const { items = [] } = await loadData();
  const tasks = items.filter(i => i.type === 'task');
  console.log(tasks.length ? tasks.map(show).join('\n') : 'タスクはありません');
} else if (cmd === 'add') {
  const r = await addTask({ ...opt, title: target });
  console.log((r.added ? '追加：' : 'もうあるので足しません：') + show(r.item));
} else if (cmd === 'update') {
  console.log('変更：' + show((await updateTask(target, opt)).item));
} else if (cmd === 'done' || cmd === 'undone') {
  console.log((cmd === 'done' ? '完了：' : '未完了に戻す：') + show((await updateTask(target, { done: cmd === 'done' })).item));
} else {
  console.error('使い方は scripts/task.mjs の先頭を見てください');
  process.exit(1);
}
