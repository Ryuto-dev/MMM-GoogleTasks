/* MMM-GoogleTasks - test/google-client.test.js
 *
 * resolveTargetLists / fetchAllTasks のロジックを、
 * Google API 呼び出し部（fetchTaskLists / fetchTasksForList）を
 * 第3引数の deps で差し替えて検証する（ネットワークI/Oなし）。
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const googleClient = require("../lib/google-client");

const ALL_LISTS = [
  { id: "MDEyMzQ1", title: "My Tasks" },   // 一覧の先頭 = 既定リスト
  { id: "OTg3NjU0", title: "家族" },
  { id: "NTU1NTU1", title: "買い物" }
];

/** タスクリスト一覧を返すスタブ（deps として渡す） */
const listsDep = { fetchTaskLists: async () => ALL_LISTS };

/** auth はスタブ内で使わないのでダミー */
const AUTH = {};

/* ------------------------------------------------------------------ *
 * 定数
 * ------------------------------------------------------------------ */

test("SCOPES: 読み取り専用スコープのみを要求する（仕様 5.3 / 9章）", () => {
  assert.deepEqual(googleClient.SCOPES,
    ["https://www.googleapis.com/auth/tasks.readonly"]);
  // 書き込みスコープが混入していないことを明示的に確認
  assert.ok(!googleClient.SCOPES.includes("https://www.googleapis.com/auth/tasks"));
});

test("DEFAULT_REDIRECT_URI: ループバック方式のURIが定義されている", () => {
  assert.match(googleClient.DEFAULT_REDIRECT_URI, /^http:\/\/localhost:\d+\/oauth2callback$/);
});

/* ------------------------------------------------------------------ *
 * resolveTargetLists（仕様 6.1）
 * ------------------------------------------------------------------ */

test("resolveTargetLists: taskListIds が空なら既定リストのみを対象にする", async () => {
  for (const input of [[], null, undefined]) {
    const { lists, unknownIds } = await googleClient.resolveTargetLists(AUTH, input, listsDep);
    assert.equal(lists.length, 1);
    assert.equal(lists[0].id, "MDEyMzQ1");
    assert.equal(lists[0].title, "My Tasks");
    assert.deepEqual(unknownIds, []);
  }
});

test("resolveTargetLists: タスクリストが1件も無い場合は @default にフォールバック", async () => {
  const { lists } = await googleClient.resolveTargetLists(AUTH, [],
    { fetchTaskLists: async () => [] });

  assert.equal(lists.length, 1);
  assert.equal(lists[0].id, "@default");
});

test("resolveTargetLists: ID 指定したリストのみを対象にする", async () => {
  const { lists, unknownIds } = await googleClient.resolveTargetLists(AUTH,
    ["OTg3NjU0", "NTU1NTU1"], listsDep);

  assert.deepEqual(lists.map((l) => l.title), ["家族", "買い物"]);
  assert.deepEqual(unknownIds, []);
});

test("resolveTargetLists: 指定順を保持する", async () => {
  const { lists } = await googleClient.resolveTargetLists(AUTH,
    ["NTU1NTU1", "MDEyMzQ1", "OTg3NjU0"], listsDep);

  assert.deepEqual(lists.map((l) => l.title), ["買い物", "My Tasks", "家族"]);
});

test("resolveTargetLists: リスト名（タイトル）でも指定できる（設定ミス耐性）", async () => {
  const { lists, unknownIds } = await googleClient.resolveTargetLists(AUTH, ["家族"], listsDep);

  assert.equal(lists.length, 1);
  assert.equal(lists[0].id, "OTg3NjU0");
  assert.deepEqual(unknownIds, []);
});

test("resolveTargetLists: @default エイリアスを既定リストへ解決する", async () => {
  const { lists } = await googleClient.resolveTargetLists(AUTH, ["@default"], listsDep);
  assert.equal(lists[0].id, "MDEyMzQ1");
});

test("resolveTargetLists: 存在しないIDは unknownIds に集め、処理は継続する", async () => {
  const { lists, unknownIds } = await googleClient.resolveTargetLists(AUTH,
    ["OTg3NjU0", "does-not-exist", "another-bogus"], listsDep);

  assert.equal(lists.length, 1);
  assert.equal(lists[0].title, "家族");
  assert.deepEqual(unknownIds, ["does-not-exist", "another-bogus"]);
});

test("resolveTargetLists: 重複指定を除去する", async () => {
  // ID と タイトル で同じリストを二重指定
  const { lists } = await googleClient.resolveTargetLists(AUTH,
    ["OTg3NjU0", "家族", "OTg3NjU0"], listsDep);

  assert.equal(lists.length, 1);
});

test("resolveTargetLists: 空文字・非文字列の要素を無視する", async () => {
  const { lists, unknownIds } = await googleClient.resolveTargetLists(AUTH,
    ["", "   ", null, 123, "OTg3NjU0"], listsDep);

  assert.equal(lists.length, 1);
  assert.deepEqual(unknownIds, []);
});

test("resolveTargetLists: 前後の空白を許容する", async () => {
  const { lists } = await googleClient.resolveTargetLists(AUTH, ["  OTg3NjU0  "], listsDep);

  assert.equal(lists.length, 1);
  assert.equal(lists[0].title, "家族");
});

/* ------------------------------------------------------------------ *
 * fetchAllTasks
 * ------------------------------------------------------------------ */

test("fetchAllTasks: 対象リスト分のタスクをまとめて返す", async () => {
  const requested = [];
  const { results, unknownIds } = await googleClient.fetchAllTasks(AUTH,
    { taskListIds: ["OTg3NjU0", "NTU1NTU1"] },
    {
      ...listsDep,
      fetchTasksForList: async (auth, listId) => {
        requested.push(listId);
        return [{ id: `${listId}-t1`, title: `task of ${listId}` }];
      }
    });

  assert.equal(results.length, 2);
  assert.deepEqual(requested.sort(), ["NTU1NTU1", "OTg3NjU0"]);
  assert.equal(results[0].list.title, "家族");
  assert.equal(results[0].items.length, 1);
  assert.deepEqual(unknownIds, []);
});

test("fetchAllTasks: showCompleted 設定を各リスト取得へ伝播する", async () => {
  const seenOptions = [];
  const deps = {
    ...listsDep,
    fetchTasksForList: async (auth, listId, options) => {
      seenOptions.push(options);
      return [];
    }
  };

  await googleClient.fetchAllTasks(AUTH,
    { taskListIds: ["OTg3NjU0"], showCompleted: true }, deps);
  assert.equal(seenOptions[0].showCompleted, true);

  seenOptions.length = 0;
  await googleClient.fetchAllTasks(AUTH, { taskListIds: ["OTg3NjU0"] }, deps);
  assert.equal(seenOptions[0].showCompleted, false);
});

test("fetchAllTasks: タスクが空でも例外を投げず空結果を返す", async () => {
  const { results } = await googleClient.fetchAllTasks(AUTH,
    { taskListIds: ["OTg3NjU0"] },
    { ...listsDep, fetchTasksForList: async () => [] });

  assert.equal(results.length, 1);
  assert.deepEqual(results[0].items, []);
});

test("fetchAllTasks: 1リストの取得失敗は全体のエラーとして伝播する（部分表示で誤解させない）", async () => {
  await assert.rejects(
    () => googleClient.fetchAllTasks(AUTH,
      { taskListIds: ["OTg3NjU0", "NTU1NTU1"] },
      {
        ...listsDep,
        fetchTasksForList: async (auth, listId) => {
          if (listId === "NTU1NTU1") {
            const err = new Error("timeout");
            err.code = "ETIMEDOUT";
            throw err;
          }
          return [];
        }
      }),
    /timeout/
  );
});

test("fetchAllTasks: unknownIds をそのまま呼び出し元へ返す", async () => {
  const { results, unknownIds } = await googleClient.fetchAllTasks(AUTH,
    { taskListIds: ["OTg3NjU0", "bogus"] },
    { ...listsDep, fetchTasksForList: async () => [] });

  assert.equal(results.length, 1);
  assert.deepEqual(unknownIds, ["bogus"]);
});

/* ------------------------------------------------------------------ *
 * createOAuth2Client / generateAuthUrl
 * ------------------------------------------------------------------ */

const TEST_CREDENTIALS = {
  clientId: "test-id.apps.googleusercontent.com",
  clientSecret: "test-secret"
};

test("createOAuth2Client: 資格情報から OAuth2 クライアントを生成する", () => {
  const client = googleClient.createOAuth2Client(TEST_CREDENTIALS);
  assert.ok(client);
  assert.equal(typeof client.generateAuthUrl, "function");
  assert.equal(typeof client.getToken, "function");
});

test("generateAuthUrl: offline アクセスと consent を要求する（refresh_token 取得のため）", () => {
  const url = googleClient.generateAuthUrl(
    googleClient.createOAuth2Client(TEST_CREDENTIALS)
  );

  assert.match(url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth/);
  assert.match(url, /access_type=offline/);
  assert.match(url, /prompt=consent/);
  assert.match(url, /tasks\.readonly/);
});

test("generateAuthUrl: リダイレクトURIが認証URLに反映される", () => {
  const url = googleClient.generateAuthUrl(
    googleClient.createOAuth2Client(TEST_CREDENTIALS, "http://localhost:9999/oauth2callback")
  );
  assert.match(url, /redirect_uri=http%3A%2F%2Flocalhost%3A9999%2Foauth2callback/);
});
