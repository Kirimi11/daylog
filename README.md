# DayLog アップの手順

予定・タスク・お金をまとめて記録するツールです。
GitHub → Vercel で公開し、LINEに朝のまとめ（天気つき）と、家を出る1時間半前の通知が届きます。

---

## ファイル一覧（全部で19個）

```
（一番上）
  index.html      アプリ本体
  manifest.json   ホーム画面に追加したときの名前とアイコン
  icon.svg / icon-180.png / icon-192.png / icon-512.png   アイコン
  package.json
  vercel.json     毎朝の通知の時刻（朝7時台）
  README.md       この手順書

api フォルダの中
  _lib.js     共通の処理（LINEの文章・天気など）
  sync.js     アプリ → サーバーへの保存
  morning.js  朝のまとめ通知
  remind.js   家を出る時刻の1時間半前の通知
  line.js     LINEで「今日」などと送ったときの返事
  gemini.js   AIの中継（直接つながらないときの予備）
  gcal.js           Googleカレンダーの読み込み・書き込み
  gcal-callback.js  Googleでログインしたあとに戻ってくる場所
  _dmp.js           デュエマ大会（DMPランキング）を読む処理
  dmp.js            デュエマ大会の取り込み（アプリの設定から）
```

---

## 1. GitHubに上げる（iPhoneのSafariでOK）

1. zipを「ファイル」アプリに保存して、タップして展開する
2. GitHubで新しいリポジトリを作る（例：`daylog`、Privateで大丈夫）
3. 「Add file」→「Upload files」で、**一番上のファイル9個**（index.html〜README.md）を選んでアップ →「Commit changes」
4. api フォルダを作る：「Add file」→「Create new file」で、名前の欄に `api/.keep` と入れて（中身は空のまま）「Commit」
5. できた `api` フォルダを開いて、「Add file」→「Upload files」で **api の中の6個** を選んでアップ →「Commit changes」

> ポイント：`_lib.js` のように「_」で始まるファイルも必ず入れてください。

---

## 2. Vercelで公開する

1. Vercelで「Add New → Project」→ さっきのリポジトリを「Import」→「Deploy」
2. 公開されたURL（`〜.vercel.app`）をSafariで開く
3. 共有ボタン →「ホーム画面に追加」

**ここまでで、予定・タスク・カレンダー・費用・AIでの追加が使えます。**
最初に自宅の場所を聞かれるので入れ、設定タブで Gemini APIキーを入れてください（モデルは「自動」のままでOK）。

---

## 3. LINE通知を使う（あとからでもOK）

### 3-1. クラウド保存（Upstash・無料）
Vercelのプロジェクト →「Storage」→ Upstash（Redis）を作って、このプロジェクトに接続。
環境変数は自動で入ります。

### 3-2. LINE公式アカウント
1. LINE Developers でプロバイダーと「Messaging API」のチャネルを作る（無料プラン）
2. 「チャネルシークレット」と「チャネルアクセストークン（長期）」を控える
3. Webhook URL に `https://（あなたのURL）/api/line` を入れて、「Webhookの利用」をオン
4. LINE Official Account Manager で「応答メッセージ」をオフ
5. QRコードで自分のLINEから友だち追加

### 3-3. Vercelの環境変数（Settings → Environment Variables）

| 名前 | 入れるもの |
|---|---|
| `APP_SECRET` | 好きなパスワード（アプリの「同期パスワード」と同じ文字） |
| `CRON_SECRET` | 好きな長めの文字列（定期実行用） |
| `LINE_CHANNEL_SECRET` | チャネルシークレット |
| `LINE_CHANNEL_ACCESS_TOKEN` | チャネルアクセストークン |
| `LINE_USER_ID` | 下の手順で取得 |

`LINE_USER_ID` は、LINEでBotに「ID」と送ると返ってきます。
全部入れたら「Deployments」→ 最新のもの →「Redeploy」。

### 3-4. アプリ側
設定タブ →「同期パスワード」に `APP_SECRET` と同じ文字を入れて「設定を保存」
→「今すぐ同期」→「LINEにテスト送信」で届けば完了。

---

## 4. 家を出る1時間半前の通知（あとからでもOK）

移動時間がわからない予定は、開始時刻の2時間前に届きます。

1. cron-job.org（無料）に登録
2. 新しいジョブのURLに `https://（あなたのURL）/api/remind?key=（CRON_SECRETと同じ文字）`
3. 実行間隔を「5分ごと」にして保存

---

## 5. Googleカレンダーとつなぐ（あとからでもOK）

Googleカレンダーの予定がDayLogに「G」つきで出て、LINE通知にも入ります。DayLogで追加した予定もGoogleカレンダーに入ります。
先に「3. LINE通知を使う」の Upstash と `APP_SECRET`（同期パスワード）を済ませておいてください。

### 5-1. Google Cloud（パソコンのブラウザがやりやすいです）
1. Google Cloud コンソールで新しいプロジェクトを作る
2. 「APIとサービス」→「ライブラリ」で **Google Calendar API** を有効にする
3. 「Google Auth Platform」（OAuth同意画面）を設定する
   - 対象：**外部**
   - データアクセス（スコープ）：`https://www.googleapis.com/auth/calendar.events` を追加
   - 対象ユーザー：自分のGoogleアカウントをテストユーザーに追加
4. 「クライアント」→「クライアントを作成」→ 種類は **ウェブアプリケーション**
   - 承認済みのリダイレクト URI：`https://（あなたのURL）/api/gcal-callback`
5. 出てきた **クライアントID** と **クライアントシークレット** を控える（GitHubには載せない）

### 5-2. Vercelの環境変数
| 名前 | 入れるもの |
|---|---|
| `GOOGLE_CLIENT_ID` | クライアントID |
| `GOOGLE_CLIENT_SECRET` | クライアントシークレット |

入れたら「Redeploy」。

### 5-3. アプリ側
設定タブ →「Googleカレンダー」→「Googleとつなぐ」→ Googleでログインして許可。
「Googleカレンダーとつながりました」と出れば完了です。

### 7日ごとに切れるのを防ぐ
Google Auth Platform の「対象」が **テスト中** のままだと、7日ごとにつなぎ直しが必要です。
動いたのを確かめたら「アプリを公開」で **本番環境** にしてください（自分だけで使うなら審査は要りません）。
そのあと一度「つなぎ直す」を押します。ログインのときに「Googleはこのアプリを確認していません」と出たら、「詳細」から進めます。

---

## 6. デュエマ大会を予定に入れる（あとからでもOK）

DMPランキングで参加表明した大会のページを貼ると、その大会をDayLogの予定に入れます（参加費・会場・受付の時刻も入ります）。
DMPランキングのパスワードは使いません。DMPランキングのrobots.txtは自動の巡回を認めていないので、決まった時刻に全国の大会を探すことはしません。読むのは、貼った大会のページと、その「参加表明者一覧」だけです。

1. 3-1〜3-4（クラウド保存と同期パスワード）を済ませる
2. アプリの 設定 →「デュエマ大会（DMPランキング）」にプレイヤー名を入れて「この内容で保存」（取り消しの確認に使います）
3. DMPランキングで参加表明したら、その大会のページで共有ボタンから「コピー」を選び、DayLogで「コピーしたリンクを貼って追加」を押す（欄に貼って「追加」でもOK）

- 「表明を確かめ直す」を押すと、追加した大会の参加表明者一覧だけを見て、名前が消えていた大会（取り消した大会）を予定から消します。Googleカレンダーに入れた分も消えます
- Androidでホーム画面に追加している場合は、大会ページの共有先にDayLogを選ぶだけで追加できます
- DayLogを `https://（あなたのURL）/?dmpUrl=（大会ページのURL）` で開いても追加できます（iPhoneのショートカットから使うとき）

## LINEで使えることば
今日 ／ 明日 ／ 週 ／ タスク ／ ID

## 困ったとき
- **「Failed to fetch」「404」**：Claudeのプレビュー画面では動きません。Vercelで公開したURLから開いてください
- **AIが動かない**：設定 → AI →「このキーで使えるモデルを調べる」で、キーが使えるか確認できます
- **LINEが届かない**：環境変数を入れたあと「Redeploy」したか、アプリで「今すぐ同期」したかを確認
- **アイコンが変わらない**：ホーム画面のアイコンを消して、Safariから「ホーム画面に追加」をやり直す
