/* MMM-GoogleTasks - test/node-helper.test.js
 *
 * node_helper.js は MagicMirror が提供する `node_helper` / `logger` モジュールを
 * require するため、それらをスタブ化してから読み込む。
 * ネットワーク I/O は lib/google-client.js のメソッドを差し替えて排除する。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");

/* ------------------------------------------------------------------ *
 * MagicMirror コアモジュールのスタブを注入
 * ------------------------------------------------------------------ */

const logRecords = [];

const stubs = {
  node_helper: {
    create (definition) {
      // MagicMirror 実装と同様、渡された定義をそのままプロトタイプ化する
      return definition;
    }
  },
  logger: {
    info: (m) => logRecords.push({ level: "info", m }),
    warn: (m) => logRecords.push({ level: "warn", m }),
    error: (m) => logRecords.push({ level: "error", m }),
    debug: (m) => logRecords.push({ level: "debug", m }),
    log: (m) => logRecords.push({ level: "log", m })
  }
};

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (Object.prototype.hasOwnProperty.call(stubs, request)) return request;
  return originalResolve.call(this, request, ...rest);
};

const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
  return originalLoad.call(this, request, ...rest);
};

const helperDefinition = require("../node_helper.js");
const googleClient = require("../lib/google-client.js");
const MODULE_ROOT = path.resolve(__dirname, "..");

/* ------------------------------------------------------------------ *
 * ヘルパーインスタンス生成
 * ------------------------------------------------------------------ */

/**
 * helper 相当のオブジェクトを作り、start() を呼んだ状態で返す。
 * sendSocketNotification は記録用に差し替える。
 */
function createHelper () {
  const sent = [];
  const helper = Object.create(helperDefinition);
  helper.name = "MMM-GoogleTasks";
  helper.path = MODULE_ROOT;
  helper.sendSocketNotification = (notification, payload) => {
    sent.push({ notification, payload });
  };
  helper.start();
  return { helper, sent };
}

/** テスト間で共有される googleClient のメソッドを退避・復元する */
function withStubbedGoogleClient (overrides, fn) {
  const saved = {
    fetchAllTasks: googleClient.fetchAllTasks,
    createAuthorizedClient: googleClient.createAuthorizedClient
  };
  Object.assign(googleClient, overrides);
  return Promise.resolve()
    .then(fn)
    .finally(() => Object.assign(googleClient, saved));
}

const FAKE_AUTH = { fake: true };

function stubAuthOk () {
  return { createAuthorizedClient: () => FAKE_AUTH };
}

/* ------------------------------------------------------------------ *
 * normalizeConfig
 * ------------------------------------------------------------------ */

test("normalizeConfig: 未指定項目に既定値を埋める", () => {
  const { helper } = createHelper();
  const c = helper.normalizeConfig({});

  assert.equal(c.updateInterval, 5 * 60 * 1000);
  assert.equal(c.maximumEntries, 15);
  assert.equal(c.showCompleted, false);
  assert.equal(c.sortType, "dueDateAsc");
  assert.equal(c.taskListIds.length, 0);
});

test("normalizeConfig: updateInterval の下限を 60 秒に丸める（クォータ保護）", () => {
  const { helper } = createHelper();

  assert.equal(helper.normalizeConfig({ updateInterval: 1000 }).updateInterval, 300000);
  assert.equal(helper.normalizeConfig({ updateInterval: -5 }).updateInterval, 300000);
  assert.equal(helper.normalizeConfig({ updateInterval: "abc" }).updateInterval, 300000);
  // 下限以上ならそのまま採用
  assert.equal(helper.normalizeConfig({ updateInterval: 60000 }).updateInterval, 60000);
  assert.equal(helper.normalizeConfig({ updateInterval: 900000 }).updateInterval, 900000);
});

test("normalizeConfig: maximumEntries の不正値を既定値に丸める", () => {
  const { helper } = createHelper();

  assert.equal(helper.normalizeConfig({ maximumEntries: 0 }).maximumEntries, 15);
  assert.equal(helper.normalizeConfig({ maximumEntries: -3 }).maximumEntries, 15);
  assert.equal(helper.normalizeConfig({ maximumEntries: 1.5 }).maximumEntries, 15);
  assert.equal(helper.normalizeConfig({ maximumEntries: 30 }).maximumEntries, 30);
});

test("normalizeConfig: 未知の sortType は dueDateAsc に丸めて警告する", () => {
  const { helper } = createHelper();
  logRecords.length = 0;

  assert.equal(helper.normalizeConfig({ sortType: "bogus" }).sortType, "dueDateAsc");
  assert.ok(logRecords.some((r) => r.level === "warn" && /sortType/.test(r.m)));
});

test("normalizeConfig: taskListIds が配列でなければ空配列にする", () => {
  const { helper } = createHelper();

  assert.equal(helper.normalizeConfig({ taskListIds: "abc" }).taskListIds.length, 0);
  assert.equal(helper.normalizeConfig({ taskListIds: null }).taskListIds.length, 0);
  assert.equal(helper.normalizeConfig({ taskListIds: ["a", "b"] }).taskListIds.length, 2);
});

test("normalizeConfig: 認証ファイルパスを絶対パスに解決する", () => {
  const { helper } = createHelper();

  const def = helper.normalizeConfig({});
  assert.equal(def.tokensPath, path.join(MODULE_ROOT, "tokens.json"));
  assert.equal(def.credentialsPath, path.join(MODULE_ROOT, "credentials.json"));

  // 相対パスはモジュールディレクトリ基準
  const rel = helper.normalizeConfig({ tokensPath: "secrets/t.json" });
  assert.equal(rel.tokensPath, path.join(MODULE_ROOT, "secrets", "t.json"));

  // 絶対パスはそのまま
  const abs = helper.normalizeConfig({ tokensPath: "/etc/mm/tokens.json" });
  assert.equal(abs.tokensPath, "/etc/mm/tokens.json");
});

/* ------------------------------------------------------------------ *
 * インスタンス管理・socket 受信
 * ------------------------------------------------------------------ */

test("socketNotificationReceived: identifier の無い通知は無視する", () => {
  const { helper } = createHelper();
  logRecords.length = 0;

  helper.socketNotificationReceived("GT_CONFIG", {});
  helper.socketNotificationReceived("GT_CONFIG", null);

  assert.equal(helper.instances.size, 0);
  assert.ok(logRecords.some((r) => r.level === "warn"));
  helper.stop();
});

test("GT_CONFIG: インスタンスを登録し初回取得を行う", async () => {
  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async () => ({
      results: [{
        list: { id: "L1", title: "家族" },
        items: [{ id: "t1", title: "ゴミ出し", status: "needsAction", position: "1" }]
      }],
      unknownIds: []
    })
  }, async () => {
    const { helper, sent } = createHelper();

    helper.socketNotificationReceived("GT_CONFIG", {
      identifier: "module_1",
      config: { updateInterval: 60000 }
    });
    // fetchTasks は async なのでマイクロタスクを消化させる
    await new Promise((r) => setImmediate(r));

    assert.equal(helper.instances.size, 1);

    const data = sent.filter((s) => s.notification === "GT_DATA");
    assert.equal(data.length, 1);
    assert.equal(data[0].payload.identifier, "module_1");
    assert.equal(data[0].payload.tasks.length, 1);
    assert.equal(data[0].payload.tasks[0].title, "ゴミ出し");

    helper.stop();
  });
});

test("GT_CONFIG: 再送時は既存タイマーを張り替え、キャッシュを即返す", async () => {
  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async () => ({
      results: [{ list: { id: "L1", title: "L" }, items: [{ id: "t1", title: "T" }] }],
      unknownIds: []
    })
  }, async () => {
    const { helper, sent } = createHelper();

    helper.socketNotificationReceived("GT_CONFIG", { identifier: "m1", config: {} });
    await new Promise((r) => setImmediate(r));

    const firstCount = sent.filter((s) => s.notification === "GT_DATA").length;
    assert.equal(firstCount, 1);

    // ブラウザリロード相当：同じ identifier から再送
    helper.socketNotificationReceived("GT_CONFIG", { identifier: "m1", config: {} });

    // キャッシュが即座に返される（取得完了を待たずに1件増える）
    assert.equal(sent.filter((s) => s.notification === "GT_DATA").length, firstCount + 1);
    assert.equal(helper.instances.size, 1);

    await new Promise((r) => setImmediate(r));
    helper.stop();
  });
});

test("複数インスタンス: identifier ごとに独立して設定・データを保持する", async () => {
  const calls = [];
  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async (auth, config) => {
      calls.push(config.maximumEntries);
      return {
        results: [{
          list: { id: "L", title: "L" },
          items: [
            { id: "a", title: "A", position: "1" },
            { id: "b", title: "B", position: "2" },
            { id: "c", title: "C", position: "3" }
          ]
        }],
        unknownIds: []
      };
    }
  }, async () => {
    const { helper, sent } = createHelper();

    helper.socketNotificationReceived("GT_CONFIG", {
      identifier: "m1", config: { maximumEntries: 1, sortType: "listOrder" }
    });
    helper.socketNotificationReceived("GT_CONFIG", {
      identifier: "m2", config: { maximumEntries: 3, sortType: "listOrder" }
    });
    await new Promise((r) => setImmediate(r));

    assert.equal(helper.instances.size, 2);

    const byId = {};
    for (const s of sent.filter((x) => x.notification === "GT_DATA")) {
      byId[s.payload.identifier] = s.payload;
    }
    // maximumEntries がインスタンスごとに効いている
    assert.equal(byId.m1.tasks.length, 1);
    assert.equal(byId.m2.tasks.length, 3);
    assert.deepEqual(calls.sort(), [1, 3]);

    helper.stop();
  });
});

test("GT_REFRESH: 手動更新で再取得が走る", async () => {
  let fetchCount = 0;
  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async () => {
      fetchCount += 1;
      return { results: [], unknownIds: [] };
    }
  }, async () => {
    const { helper } = createHelper();

    helper.socketNotificationReceived("GT_CONFIG", { identifier: "m1", config: {} });
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCount, 1);

    helper.socketNotificationReceived("GT_REFRESH", { identifier: "m1" });
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCount, 2);

    helper.stop();
  });
});

test("GT_REFRESH: 未登録の identifier では何も起きない", async () => {
  const { helper } = createHelper();
  assert.doesNotThrow(() =>
    helper.socketNotificationReceived("GT_REFRESH", { identifier: "unknown" }));
  await new Promise((r) => setImmediate(r));
  helper.stop();
});

test("stop: 全タイマーを解除しインスタンスを破棄する", async () => {
  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async () => ({ results: [], unknownIds: [] })
  }, async () => {
    const { helper } = createHelper();
    helper.socketNotificationReceived("GT_CONFIG", { identifier: "m1", config: {} });
    await new Promise((r) => setImmediate(r));

    assert.equal(helper.instances.size, 1);
    helper.stop();
    assert.equal(helper.instances.size, 0);
  });
});

/* ------------------------------------------------------------------ *
 * エラーハンドリング（仕様 8章）
 * ------------------------------------------------------------------ */

test("GT_ERROR: 再認証が必要なエラーは needsReauth: true で通知する", async () => {
  await withStubbedGoogleClient({
    createAuthorizedClient: () => {
      const err = new Error("tokens.json がありません");
      err.code = "MMM_GT_NO_TOKENS";
      throw err;
    }
  }, async () => {
    const { helper, sent } = createHelper();

    helper.socketNotificationReceived("GT_CONFIG", { identifier: "m1", config: {} });
    await new Promise((r) => setImmediate(r));

    const errors = sent.filter((s) => s.notification === "GT_ERROR");
    assert.equal(errors.length, 1);
    assert.equal(errors[0].payload.needsReauth, true);
    assert.equal(errors[0].payload.transient, false);
    assert.equal(errors[0].payload.hasCachedData, false);
    assert.equal(errors[0].payload.identifier, "m1");

    helper.stop();
  });
});

test("GT_ERROR: 一過性エラーは transient: true / hasCachedData でキャッシュ有無を伝える", async () => {
  let shouldFail = false;
  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async () => {
      if (shouldFail) {
        const err = new Error("getaddrinfo ENOTFOUND oauth2.googleapis.com");
        err.code = "ENOTFOUND";
        throw err;
      }
      return {
        results: [{ list: { id: "L", title: "L" }, items: [{ id: "t1", title: "T" }] }],
        unknownIds: []
      };
    }
  }, async () => {
    const { helper, sent } = createHelper();

    // 1回目：成功してキャッシュを作る
    helper.socketNotificationReceived("GT_CONFIG", { identifier: "m1", config: {} });
    await new Promise((r) => setImmediate(r));
    assert.equal(sent.filter((s) => s.notification === "GT_DATA").length, 1);

    // 2回目：ネットワーク断
    shouldFail = true;
    helper.socketNotificationReceived("GT_REFRESH", { identifier: "m1" });
    await new Promise((r) => setImmediate(r));

    const errors = sent.filter((s) => s.notification === "GT_ERROR");
    assert.equal(errors.length, 1);
    assert.equal(errors[0].payload.needsReauth, false);
    assert.equal(errors[0].payload.transient, true);
    // フロントが表示を維持してよいと判断できる
    assert.equal(errors[0].payload.hasCachedData, true);

    helper.stop();
  });
});

test("一過性エラー: リトライ間隔が指数バックオフし updateInterval を超えない", async () => {
  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async () => {
      const err = new Error("timeout");
      err.code = "ETIMEDOUT";
      throw err;
    }
  }, async () => {
    const { helper } = createHelper();

    const delays = [];
    helper.scheduleNextFetch = (identifier, delay) => delays.push(delay);

    helper.socketNotificationReceived("GT_CONFIG", {
      identifier: "m1",
      config: { updateInterval: 300000 }
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(delays[0], 30000); // 1回目: RETRY_MIN

    helper.fetchTasks("m1");
    await new Promise((r) => setImmediate(r));
    assert.equal(delays[1], 60000); // 2回目: 30s * 2

    helper.fetchTasks("m1");
    await new Promise((r) => setImmediate(r));
    assert.equal(delays[2], 120000); // 3回目: 30s * 4

    // どの回も updateInterval を超えない
    for (const d of delays) assert.ok(d <= 300000);

    helper.stop();
  });
});

test("再認証エラー: 無駄なリトライを避け最低1分以上の間隔でポーリングを継続する", async () => {
  await withStubbedGoogleClient({
    createAuthorizedClient: () => {
      const err = new Error("no tokens");
      err.code = "MMM_GT_NO_TOKENS";
      throw err;
    }
  }, async () => {
    const { helper } = createHelper();

    const delays = [];
    helper.scheduleNextFetch = (identifier, delay) => delays.push(delay);

    helper.socketNotificationReceived("GT_CONFIG", {
      identifier: "m1",
      config: { updateInterval: 60000 }
    });
    await new Promise((r) => setImmediate(r));

    assert.equal(delays.length, 1);
    // 再認証待ちでも 60 秒以上の間隔で試行を続ける（tokens.json 差し替えで自動復帰）
    assert.ok(delays[0] >= 60000);

    helper.stop();
  });
});

test("成功後にリトライカウンタがリセットされる", async () => {
  let failNext = true;
  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async () => {
      if (failNext) {
        const err = new Error("timeout");
        err.code = "ETIMEDOUT";
        throw err;
      }
      return { results: [], unknownIds: [] };
    }
  }, async () => {
    const { helper } = createHelper();
    helper.scheduleNextFetch = () => {};

    helper.socketNotificationReceived("GT_CONFIG", { identifier: "m1", config: {} });
    await new Promise((r) => setImmediate(r));
    assert.equal(helper.instances.get("m1").retryCount, 1);

    failNext = false;
    helper.fetchTasks("m1");
    await new Promise((r) => setImmediate(r));
    assert.equal(helper.instances.get("m1").retryCount, 0);

    helper.stop();
  });
});

test("認証エラー時に認証クライアントのキャッシュを破棄する（再認証後の自動復帰）", async () => {
  let createCount = 0;
  await withStubbedGoogleClient({
    createAuthorizedClient: () => {
      createCount += 1;
      const err = new Error("invalid_grant");
      err.response = { status: 400, data: { error: "invalid_grant" } };
      throw err;
    }
  }, async () => {
    const { helper } = createHelper();
    helper.scheduleNextFetch = () => {};

    helper.socketNotificationReceived("GT_CONFIG", { identifier: "m1", config: {} });
    await new Promise((r) => setImmediate(r));

    helper.fetchTasks("m1");
    await new Promise((r) => setImmediate(r));

    // キャッシュされていれば2回目は作られない。破棄されているので毎回再生成される。
    assert.equal(createCount, 2);
    assert.equal(helper.authClients.size, 0);

    helper.stop();
  });
});

/* ------------------------------------------------------------------ *
 * 多重実行防止・警告
 * ------------------------------------------------------------------ */

test("取得中の重複実行を抑止する（低速回線での多重リクエスト防止）", async () => {
  let fetchCount = 0;
  let release;
  const gate = new Promise((r) => { release = r; });

  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async () => {
      fetchCount += 1;
      await gate;
      return { results: [], unknownIds: [] };
    }
  }, async () => {
    const { helper } = createHelper();
    helper.scheduleNextFetch = () => {};

    helper.socketNotificationReceived("GT_CONFIG", { identifier: "m1", config: {} });
    await new Promise((r) => setImmediate(r));

    // 1回目が完了する前に追加要求を出す
    helper.socketNotificationReceived("GT_REFRESH", { identifier: "m1" });
    helper.socketNotificationReceived("GT_REFRESH", { identifier: "m1" });
    await new Promise((r) => setImmediate(r));

    assert.equal(fetchCount, 1, "取得中の重複実行は抑止されるべき");

    release();
    await new Promise((r) => setImmediate(r));
    helper.stop();
  });
});

test("存在しない taskListIds を指定した場合、警告を出して処理を継続する", async () => {
  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async () => ({
      results: [{ list: { id: "L1", title: "家族" }, items: [{ id: "t1", title: "T" }] }],
      unknownIds: ["bogus-list-id"]
    })
  }, async () => {
    const { helper, sent } = createHelper();
    logRecords.length = 0;

    helper.socketNotificationReceived("GT_CONFIG", {
      identifier: "m1",
      config: { taskListIds: ["L1", "bogus-list-id"] }
    });
    await new Promise((r) => setImmediate(r));

    assert.ok(logRecords.some((r) => r.level === "warn" && /bogus-list-id/.test(r.m)));

    // 警告を出しつつ、取得できたタスクは表示される
    const data = sent.filter((s) => s.notification === "GT_DATA");
    assert.equal(data.length, 1);
    assert.equal(data[0].payload.tasks.length, 1);
    assert.deepEqual(data[0].payload.unknownListIds, ["bogus-list-id"]);

    helper.stop();
  });
});

test("GT_DATA payload: フロントが必要とするメタ情報を含む", async () => {
  await withStubbedGoogleClient({
    ...stubAuthOk(),
    fetchAllTasks: async () => ({
      results: [
        { list: { id: "L1", title: "家族" }, items: [{ id: "a", title: "A" }] },
        { list: { id: "L2", title: "買い物" }, items: [{ id: "b", title: "B" }] }
      ],
      unknownIds: []
    })
  }, async () => {
    const { helper, sent } = createHelper();

    helper.socketNotificationReceived("GT_CONFIG", { identifier: "m1", config: {} });
    await new Promise((r) => setImmediate(r));

    const p = sent.find((s) => s.notification === "GT_DATA").payload;
    assert.equal(p.identifier, "m1");
    assert.equal(p.totalCount, 2);
    assert.equal(p.listCount, 2);
    assert.equal(p.lists.length, 2);
    assert.equal(typeof p.fetchedAt, "number");
    // リスト名がタスクに付与されている（showListName 表示用）
    assert.ok(p.tasks.every((t) => typeof t.listTitle === "string"));

    helper.stop();
  });
});

test("NOTIFICATION: フロントと一致する通知名を公開している（仕様 8章）", () => {
  const N = require("../node_helper.js").NOTIFICATION;
  assert.equal(N.DATA, "GT_DATA");
  assert.equal(N.ERROR, "GT_ERROR");
  assert.equal(N.CONFIG, "GT_CONFIG");
  assert.equal(N.REFRESH, "GT_REFRESH");
});
