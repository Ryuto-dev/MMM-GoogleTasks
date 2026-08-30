/* MMM-GoogleTasks - lib/google-client.js
 *
 * googleapis の OAuth2 クライアント生成と Google Tasks API 呼び出しをまとめる層。
 * node_helper からは「認証済みクライアントを取得する」「タスクを取ってくる」だけを
 * 呼べばよい状態にしておく。
 *
 * MIT Licensed.
 */

const { google } = require("googleapis");
const tokenStore = require("./token-store");

/** 仕様 5.3：読み取り専用スコープのみ要求する */
const SCOPES = ["https://www.googleapis.com/auth/tasks.readonly"];

/** ループバック方式の既定リダイレクトURI（デスクトップアプリ用） */
const DEFAULT_REDIRECT_URI = "http://localhost:8421/oauth2callback";

/** Google Tasks API が1リクエストで返せる最大件数 */
const MAX_RESULTS_PER_PAGE = 100;

/**
 * OAuth2 クライアントを生成する（トークンはまだセットしない）。
 *
 * @param {{clientId: string, clientSecret: string}} credentials
 * @param {string} [redirectUri]
 * @returns {import("google-auth-library").OAuth2Client}
 */
function createOAuth2Client (credentials, redirectUri = DEFAULT_REDIRECT_URI) {
  return new google.auth.OAuth2(
    credentials.clientId,
    credentials.clientSecret,
    redirectUri
  );
}

/**
 * 認証済み OAuth2 クライアントを構築する。
 *
 * googleapis は setCredentials() された refresh_token を使い、
 * アクセストークンの期限切れを検知して自動でリフレッシュする。
 * その際 'tokens' イベントが発火するので、そこで tokens.json へ書き戻す
 * （仕様 5.2 の 5 番）。
 *
 * @param {object} options
 * @param {string} options.credentialsPath
 * @param {string} options.tokensPath
 * @param {(tokens: object) => void} [options.onTokensRefreshed] 保存後に呼ばれる通知用フック
 * @returns {import("google-auth-library").OAuth2Client}
 */
function createAuthorizedClient ({ credentialsPath, tokensPath, onTokensRefreshed }) {
  const credentials = tokenStore.loadCredentials(credentialsPath);
  const tokens = tokenStore.loadTokens(tokensPath);

  const client = createOAuth2Client(credentials);
  client.setCredentials(tokens);

  client.on("tokens", (newTokens) => {
    try {
      // refresh_token が欠けたレスポンスで既存値を消さないようマージする
      let existing = {};
      try {
        existing = tokenStore.loadTokens(tokensPath);
      } catch {
        existing = tokens;
      }
      const merged = tokenStore.mergeTokens(existing, newTokens);
      tokenStore.saveTokens(tokensPath, merged);
      if (typeof onTokensRefreshed === "function") {
        onTokensRefreshed(merged);
      }
    } catch (err) {
      // 保存に失敗してもメモリ上のトークンで動作は継続できるため、投げずに通知に留める
      if (typeof onTokensRefreshed === "function") {
        onTokensRefreshed(null, err);
      }
    }
  });

  return client;
}

/**
 * 認証URLを生成する（setup/get-token.js から使用）。
 *
 * access_type: "offline"  → refresh_token を得るために必須
 * prompt: "consent"       → 再実行時にも refresh_token を確実に再発行させる
 *
 * @param {import("google-auth-library").OAuth2Client} client
 * @returns {string}
 */
function generateAuthUrl (client) {
  return client.generateAuthUrl({
    access_type: "offline",
    scope: SCOPES,
    prompt: "consent",
    include_granted_scopes: true
  });
}

/**
 * Tasks API サービスオブジェクトを得る。
 * @param {import("google-auth-library").OAuth2Client} auth
 */
function getTasksService (auth) {
  return google.tasks({ version: "v1", auth });
}

/**
 * タスクリスト一覧を取得する（ページング対応）。
 *
 * @param {import("google-auth-library").OAuth2Client} auth
 * @returns {Promise<Array<{id: string, title: string}>>}
 */
async function fetchTaskLists (auth) {
  const service = getTasksService(auth);
  const lists = [];
  let pageToken;

  do {
    const res = await service.tasklists.list({
      maxResults: MAX_RESULTS_PER_PAGE,
      pageToken
    });
    const items = (res.data && res.data.items) || [];
    for (const item of items) {
      lists.push({ id: item.id, title: item.title || "" });
    }
    pageToken = res.data && res.data.nextPageToken;
  } while (pageToken);

  return lists;
}

/**
 * 単一タスクリストのタスクを取得する（ページング対応）。
 *
 * @param {import("google-auth-library").OAuth2Client} auth
 * @param {string} tasklistId
 * @param {object} [options]
 * @param {boolean} [options.showCompleted=false] 完了済みを含めるか
 * @param {number} [options.maxResults] 取得上限（省略時は全件）
 * @returns {Promise<Array<object>>}
 */
async function fetchTasksForList (auth, tasklistId, options = {}) {
  const service = getTasksService(auth);
  const showCompleted = options.showCompleted === true;
  const items = [];
  let pageToken;

  do {
    const res = await service.tasks.list({
      tasklist: tasklistId,
      // showCompleted を true にする場合は showHidden も true にしないと、
      // Google Tasks アプリ上で「非表示」になった完了済みタスクが返らない。
      showCompleted,
      showHidden: showCompleted,
      showDeleted: false,
      maxResults: MAX_RESULTS_PER_PAGE,
      pageToken
    });

    const pageItems = (res.data && res.data.items) || [];
    items.push(...pageItems);

    pageToken = res.data && res.data.nextPageToken;

    if (options.maxResults && items.length >= options.maxResults) break;
  } while (pageToken);

  return items;
}

/**
 * 対象タスクリストを解決する。
 *
 * 仕様 6.1：
 *  - config.taskListIds が空 → デフォルトリスト（"@default"）のみ
 *  - 指定あり → 指定IDのみ（存在しないIDは無視し、警告として返す）
 *
 * @param {import("google-auth-library").OAuth2Client} auth
 * @param {string[]} taskListIds
 * @param {{fetchTaskLists?: Function}} [deps] テスト時にAPI呼び出しを差し替えるための注入口
 * @returns {Promise<{lists: Array<{id: string, title: string}>, unknownIds: string[]}>}
 */
async function resolveTargetLists (auth, taskListIds, deps = {}) {
  const listFetcher = deps.fetchTaskLists || fetchTaskLists;
  const allLists = await listFetcher(auth);

  if (!Array.isArray(taskListIds) || taskListIds.length === 0) {
    // Google Tasks の既定リストは "@default" というエイリアスで参照できる。
    // ただし表示用のリスト名が欲しいので、一覧の先頭（=既定リスト）を採用する。
    if (allLists.length > 0) {
      return { lists: [allLists[0]], unknownIds: [] };
    }
    return { lists: [{ id: "@default", title: "My Tasks" }], unknownIds: [] };
  }

  const byId = new Map(allLists.map((l) => [l.id, l]));
  const byTitle = new Map(allLists.map((l) => [l.title, l]));

  const lists = [];
  const unknownIds = [];

  for (const idOrTitle of taskListIds) {
    if (typeof idOrTitle !== "string" || idOrTitle.trim() === "") continue;
    const key = idOrTitle.trim();

    if (key === "@default") {
      lists.push(allLists.length > 0 ? allLists[0] : { id: "@default", title: "My Tasks" });
      continue;
    }
    // ID 指定が本来の使い方だが、リスト名でも指定できると設定ミスに強い。
    const found = byId.get(key) || byTitle.get(key);
    if (found) {
      lists.push(found);
    } else {
      unknownIds.push(key);
    }
  }

  // 同一リストの重複指定を除去する
  const seen = new Set();
  const deduped = lists.filter((l) => {
    if (seen.has(l.id)) return false;
    seen.add(l.id);
    return true;
  });

  return { lists: deduped, unknownIds };
}

/**
 * 対象タスクリスト全てのタスクを取得する。
 *
 * @param {import("google-auth-library").OAuth2Client} auth
 * @param {object} config
 * @param {{fetchTaskLists?: Function, fetchTasksForList?: Function}} [deps]
 *        テスト時にAPI呼び出しを差し替えるための注入口
 * @returns {Promise<{results: Array<{list: object, items: Array<object>}>, unknownIds: string[]}>}
 */
async function fetchAllTasks (auth, config = {}, deps = {}) {
  const taskFetcher = deps.fetchTasksForList || fetchTasksForList;

  const { lists, unknownIds } = await resolveTargetLists(auth, config.taskListIds, deps);

  // リスト単位の取得は互いに独立しているので並列化する。
  // （家庭利用のリスト数は数個程度なのでレート制限の懸念は小さい）
  //
  // Promise.all はいずれかが reject した時点で全体を reject する。
  // 一部リストだけ取得できた状態で表示すると「タスクが消えた」と誤解されるため、
  // あえて部分成功を採用せず、エラーとして node_helper 側の
  // 「一過性エラー → 直近データを表示継続」ロジックに委ねる。
  const results = await Promise.all(
    lists.map(async (list) => ({
      list,
      items: await taskFetcher(auth, list.id, {
        showCompleted: config.showCompleted === true
      })
    }))
  );

  return { results, unknownIds };
}

module.exports = {
  SCOPES,
  DEFAULT_REDIRECT_URI,
  createOAuth2Client,
  createAuthorizedClient,
  generateAuthUrl,
  getTasksService,
  fetchTaskLists,
  fetchTasksForList,
  resolveTargetLists,
  fetchAllTasks
};
