# MMM-GoogleTasks

[English](README.md) | 日本語

[MagicMirror²](https://magicmirror.builders/) 用モジュール。Google Tasks API からタスクを取得し、ミラー画面に「今日やること」として表示します（**読み取り専用**）。

家族が普段使っている Google Tasks アプリ（スマホ / PC / Gmail サイドバー）でタスクを追加・完了するだけで、ミラー側は自動的に最新状態を反映します。**ラベル付けなどの追加運用ルールは不要**です。

## 特徴

- 指定した複数のタスクリストを統合表示（期限順）
- 期限による強調表示：**今日**は黄色、**期限切れ**は赤字＋太字
- 相対日付表記（「今日」「明日」「3日遅れ」）
- サブタスクのインデント表示
- アクセストークンの自動リフレッシュ（ユーザー操作不要）
- リフレッシュトークン失効時は画面上に**再認証要求バナー**を表示
- ネットワーク一時断などの一過性エラーでは**直近のタスク表示を維持**（画面が空にならない）
- 読み取り専用スコープ（`tasks.readonly`）のみを要求

## 依存API

| 項目 | 内容 |
| --- | --- |
| API | [Google Tasks API v1](https://developers.google.com/tasks) |
| 認証 | OAuth 2.0（デスクトップアプリ型クライアント） |
| スコープ | `https://www.googleapis.com/auth/tasks.readonly`（読み取り専用） |
| APIキー | 不要。OAuth クライアントID / シークレットを使用 |
| 料金 | 無料 |
| クォータ | プロジェクトあたり 50,000 リクエスト/日（既定 5 分間隔なら 1 日約 290 リクエスト。十分な余裕があります） |

## 動作確認環境

- MagicMirror² v2.37.0（serverOnly モード / pm2 管理）
- Node.js 22.x
- Raspberry Pi 5（サーバー） + Raspberry Pi Zero 2 W（Chromium キオスク表示）

## インストール

```bash
cd ~/MagicMirror/modules
git clone https://github.com/Ryuto-dev/MMM-GoogleTasks.git
cd MMM-GoogleTasks
npm install
```

## セットアップ

### 1. Google Cloud Console の設定

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作成
2. **API とサービス → ライブラリ** で「Google Tasks API」を検索して**有効化**
3. **API とサービス → OAuth 同意画面** を設定
   - User Type：**外部**
   - スコープに `.../auth/tasks.readonly` を追加
   - **テストユーザー**にミラーで表示したい Google アカウントを追加
   - （公開ステータスが「テスト」のままでも動作します。ただしリフレッシュトークンが 7 日で失効するため、長期運用する場合は「本番環境に公開」してください。詳細は[後述](#リフレッシュトークンが7日で切れる場合)）
4. **API とサービス → 認証情報 → 認証情報を作成 → OAuth クライアント ID**
   - アプリケーションの種類：**デスクトップアプリ**
5. 作成したクライアントの JSON をダウンロードし、**`credentials.json`** という名前でモジュール直下（`~/MagicMirror/modules/MMM-GoogleTasks/credentials.json`）に配置

### 2. 初回認証（一度だけ）

モジュールディレクトリで以下を実行します。

```bash
cd ~/MagicMirror/modules/MMM-GoogleTasks
node setup/get-token.js
```

コンソールに認証URLが表示されます。ブラウザで開いてログイン・許可すると `tokens.json` が生成されます。

認証コードの受け取り方は2通りあります。

#### 方式A：ループバック方式（既定）

ミラーのサーバー（Pi 5）と同じマシンの GUI ブラウザで認証できる場合。スクリプトが一時HTTPサーバーを立て、認証コードを自動受信します。

```bash
node setup/get-token.js
# ポートを変えたい場合
node setup/get-token.js --port 9000
```

#### 方式B：手動貼り付け方式（`--manual`）

**Pi に GUI ブラウザが無い場合や、別のPC / スマホのブラウザで認証したい場合はこちら。**

```bash
node setup/get-token.js --manual
```

1. 表示されたURLを手元の端末のブラウザで開き、ログイン・許可
2. 許可後、ブラウザは `http://localhost:8421/oauth2callback?code=...` にリダイレクトされ「接続できません」というエラー画面になります（**これは正常です**）
3. そのときの**アドレスバーのURL全体をコピー**して、ターミナルに貼り付けます

セットアップが完了すると、利用可能なタスクリストとそのIDが一覧表示されます。`config.js` の `taskListIds` にそのまま貼り付けられる形式で出力されます。

### 3. タスクリストIDの確認（任意）

あとからIDを確認したい場合は以下を実行します。

```bash
node setup/list-tasklists.js

# 各リストの未完了タスクも表示して動作確認する
node setup/list-tasklists.js --tasks
```

### 4. config.js への追加

`~/MagicMirror/config/config.js` の `modules` 配列に追加します。

```js
{
  module: "MMM-GoogleTasks",
  position: "top_right",
  header: "やることリスト",
  config: {
    updateInterval: 5 * 60 * 1000,  // 更新間隔(ms)
    taskListIds: [],                // 空配列ならデフォルトリストのみ
    showCompleted: false,           // 完了済みタスクを表示するか
    showListName: true,             // タスクリスト名を表示するか（複数リスト時）
    showNotes: false,               // メモを表示するか
    maximumEntries: 15,             // 最大表示件数
    fadeCompletedOut: true,         // 完了タスクをフェードさせるか
    debug: false                    // デバッグログの詳細出力
  }
}
```

MagicMirror を再起動します。

```bash
pm2 restart MagicMirror   # サービス名は環境に合わせてください
```

## 設定項目

### 取得

| オプション | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `updateInterval` | Number | `300000`（5分） | ポーリング間隔（ms）。**下限 60000**。それ未満を指定すると既定値に丸められます |
| `taskListIds` | Array\<String\> | `[]` | 対象タスクリストID。空配列なら既定リスト（My Tasks）のみ。リスト名（タイトル）でも指定可。`"@default"` も使用可 |
| `showCompleted` | Boolean | `false` | 完了済みタスクを表示するか |
| `maximumEntries` | Number | `15` | 全リストを統合・ソートした後に適用される最大表示件数 |
| `sortType` | String | `"dueDateAsc"` | 並び順。下表参照 |

#### `sortType` の選択肢

| 値 | 説明 |
| --- | --- |
| `dueDateAsc` | **既定。** 期限昇順（期限切れが最上位）。期限なしは末尾に、リスト内の並び順で配置 |
| `dueDateDesc` | 期限降順。期限なしは末尾 |
| `listOrder` | Google Tasks アプリ上の並び順そのまま |
| `titleAsc` | タイトル昇順 |
| `incompleteFirst` | 未完了を先に、その中では期限昇順 |

### 表示

| オプション | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `showListName` | Boolean | `true` | タスクリスト名の見出しを表示。**複数リストを表示している場合のみ**有効 |
| `showNotes` | Boolean | `false` | メモ（notes）を表示するか。改行は畳んで1行に丸められます |
| `notesMaxLength` | Number | `60` | メモの最大文字数。超過分は `…` で省略 |
| `showDueDate` | Boolean | `true` | 期限を表示するか |
| `dateFormat` | String | `"M/D(ddd)"` | 期限の表示フォーマット（moment.js 形式） |
| `useRelativeDates` | Boolean | `true` | 今日 / 明日 / n日遅れ を相対表記にするか |
| `fadeCompletedOut` | Boolean | `true` | 完了タスクを薄く表示するか |
| `highlightToday` | Boolean | `true` | 今日が期限のタスクを強調するか |
| `highlightOverdue` | Boolean | `true` | 期限切れのタスクを強調するか |
| `showEmptyMessage` | Boolean | `true` | タスク0件のときにメッセージを表示するか |
| `wrapTitle` | Boolean | `true` | 長いタイトルを折り返すか（`false` なら1行省略） |
| `showIndentedSubtasks` | Boolean | `true` | サブタスクをインデント表示するか |
| `showItemCount` | Boolean | `false` | ヘッダーに「表示件数/全件数」を付けるか |
| `animationSpeed` | Number | `1000` | DOM更新アニメーション（ms） |

### 認証ファイル

| オプション | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `credentialsPath` | String | `""` | 空ならモジュール直下の `credentials.json`。相対パスはモジュールディレクトリ基準 |
| `tokensPath` | String | `""` | 空ならモジュール直下の `tokens.json`。**複数アカウントを別インスタンスで表示する場合に使用** |

### その他

| オプション | 型 | 既定値 | 説明 |
| --- | --- | --- | --- |
| `debug` | Boolean | `false` | 詳細なデバッグログを出力 |

## 設定例

### 複数のタスクリストを統合表示

```js
{
  module: "MMM-GoogleTasks",
  position: "top_right",
  header: "やることリスト",
  config: {
    taskListIds: [
      "MTIzNDU2Nzg5MDEyMzQ1Njc4OTA",  // 家族
      "OTg3NjU0MzIxMDk4NzY1NDMyMTA"   // 買い物
    ],
    showListName: true,
    maximumEntries: 20
  }
}
```

### メモも表示し、完了済みも含める

```js
config: {
  showCompleted: true,
  fadeCompletedOut: true,
  sortType: "incompleteFirst",
  showNotes: true,
  notesMaxLength: 40
}
```

### 複数の Google アカウントを別インスタンスで表示

`tokensPath` を分けることで、アカウントごとに認証情報を持たせられます。

```js
// 1つ目：node setup/get-token.js -t tokens.dad.json で認証
{
  module: "MMM-GoogleTasks",
  position: "top_right",
  header: "父",
  config: { tokensPath: "tokens.dad.json" }
},
// 2つ目：node setup/get-token.js -t tokens.mom.json で認証
{
  module: "MMM-GoogleTasks",
  position: "top_right",
  header: "母",
  config: { tokensPath: "tokens.mom.json" }
}
```

## 他モジュールからの手動更新

`GOOGLE_TASKS_REFRESH` 通知を送ると即座に再取得します。

```js
this.sendNotification("GOOGLE_TASKS_REFRESH");

// 特定インスタンスのみを対象にする場合
this.sendNotification("GOOGLE_TASKS_REFRESH", { identifier: "module_3_MMM-GoogleTasks" });
```

## セキュリティ・運用上の注意

- **`credentials.json` と `tokens.json` は絶対に Git にコミットしないでください。** 本リポジトリの `.gitignore` で除外済みです。
- `tokens.json` は本モジュールが自動的に **パーミッション 600**（所有者のみ読み書き）で保存します。手動で作成・コピーした場合は以下を実行してください。

  ```bash
  chmod 600 tokens.json credentials.json
  ```

- 要求スコープは `tasks.readonly` のみです。**ミラー側からタスクを追加・変更・削除することはできません。**
- リフレッシュトークンは失効しない限り有効です。アクセス権を取り消したい場合は [Google アカウントの接続済みアプリ](https://myaccount.google.com/connections) から削除してください。

## トラブルシューティング

### 画面に「Googleタスクの再認証が必要です」と表示される

リフレッシュトークンが失効しています。以下を実行してください。

```bash
cd ~/MagicMirror/modules/MMM-GoogleTasks
node setup/get-token.js
```

`tokens.json` を差し替えると、**MagicMirror の再起動なしに**次回のポーリングで自動復帰します。

主な原因：

- OAuth 同意画面が「テスト」ステータスのまま 7 日経過（下記参照）
- Google アカウント側でアクセス権を取り消した
- パスワードを変更した
- `tokens.json` が未生成、または壊れている

### リフレッシュトークンが7日で切れる場合

OAuth 同意画面の公開ステータスが **「テスト」** の場合、Google の仕様によりリフレッシュトークンは **7 日で失効** します。長期運用するには次のいずれかを行ってください。

1. **推奨：** Google Cloud Console の「OAuth 同意画面」で **「アプリを公開」** を実行して本番環境ステータスにする
   - 自分専用の読み取り専用スコープ（`tasks.readonly`）は「機密性の高いスコープ」ではないため、Google の審査は不要で即座に公開できます
2. 7 日ごとに `node setup/get-token.js` を実行し直す

### `refresh_token が取得できませんでした` と表示される

Google は同一クライアントへの再同意時に `refresh_token` を返さないことがあります。[Google アカウントの接続済みアプリ](https://myaccount.google.com/connections) から本アプリのアクセス権を削除した上で、もう一度実行してください。

### タスクが表示されない

```bash
# 1. 認証とAPI疎通を確認する
node setup/list-tasklists.js --tasks

# 2. MagicMirror のログを確認する
pm2 logs MagicMirror --nostream --lines 50 | grep GoogleTasks
```

`config.js` で `debug: true` にすると、取得件数・次回取得タイミング・トークン更新などの詳細がログに出ます。

チェックポイント：

- Google Cloud Console で **Google Tasks API が有効化**されているか
- `taskListIds` に指定したIDが正しいか（`node setup/list-tasklists.js` で確認）
- 未完了タスクが実際に存在するか（既定では完了済みは非表示）

### `ポートは既に使用されています`

```bash
node setup/get-token.js --port 9000
# または手動方式に切り替える
node setup/get-token.js --manual
```

## アーキテクチャ

```
MMM-GoogleTasks/
├── MMM-GoogleTasks.js        # フロントエンド：DOM生成、socketNotification 受信
├── MMM-GoogleTasks.css       # スタイル
├── node_helper.js            # バックエンド：API通信、トークン管理、ポーリング
├── lib/
│   ├── tasks-util.js         # 正規化・ソート・フィルタ・エラー分類（純ロジック / I/Oなし）
│   ├── token-store.js        # credentials.json / tokens.json の読み書き
│   └── google-client.js      # googleapis の OAuth2 クライアントと Tasks API 呼び出し
├── setup/
│   ├── get-token.js          # 初回認証スクリプト
│   └── list-tasklists.js     # タスクリストID確認スクリプト
├── test/                     # ユニットテスト（node --test）
└── translations/
    ├── en.json
    └── ja.json
```

### socketNotification

| 方向 | 通知名 | payload | 説明 |
| --- | --- | --- | --- |
| front → helper | `GT_CONFIG` | `{ identifier, config }` | インスタンス登録・ポーリング開始 |
| front → helper | `GT_REFRESH` | `{ identifier }` | 手動での即時再取得 |
| helper → front | `GT_DATA` | `{ identifier, tasks, totalCount, listCount, lists, fetchedAt }` | 正常時のタスク一覧 |
| helper → front | `GT_ERROR` | `{ identifier, message, needsReauth, transient, code, httpStatus, hasCachedData }` | エラー発生時 |

`node_helper` はモジュール種別ごとに1インスタンスしか生成されないため、すべての payload に `identifier` を含め、フロント側で自分宛かを判定しています。これにより同一モジュールの複数配置に対応しています。

### エラー処理方針

| 状況 | `needsReauth` | `transient` | 画面の挙動 |
| --- | --- | --- | --- |
| リフレッシュトークン失効（`invalid_grant`） | `true` | `false` | 再認証バナーを表示。旧データは薄く併記 |
| `tokens.json` 未生成 | `true` | `false` | 同上 |
| HTTP 401 / スコープ不足 | `true` | `false` | 同上 |
| ネットワーク断・タイムアウト | `false` | `true` | **直近データを表示継続**。最終更新時刻を注記 |
| レート制限・5xx | `false` | `true` | 同上。指数バックオフで再試行 |
| 分類不能なエラー | `false` | `true` | 安全側に倒し、表示を維持 |

一過性エラーは 30 秒から指数バックオフ（最大 `updateInterval` まで）で再試行します。再認証が必要な状態でも最低 60 秒間隔のポーリングは継続するため、`tokens.json` を差し替えるだけで自動復帰します。

## 開発

```bash
npm test     # ユニットテスト（134件、ネットワークアクセスなし）
npm run lint # 全スクリプトの構文チェック
```

## 本バージョンのスコープ外

以下は将来の拡張候補です。

- ミラー画面上でのタスクの追加・編集・完了操作（タッチ対応）
- webhook によるリアルタイム更新（現状はポーリングのみ）
- MMM-pages と組み合わせた曜日・時間帯によるリスト切り替え

## ライセンス

MIT — [LICENSE](LICENSE) を参照
