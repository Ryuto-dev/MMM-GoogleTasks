/* MMM-GoogleTasks - test/token-store.test.js */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tokenStore = require("../lib/token-store");

function tmpDir () {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mmm-gt-test-"));
}

/* ------------------------------------------------------------------ *
 * parseCredentials
 * ------------------------------------------------------------------ */

test("parseCredentials: installed 形式（デスクトップアプリ）を読める", () => {
  const parsed = tokenStore.parseCredentials({
    installed: {
      client_id: "abc.apps.googleusercontent.com",
      client_secret: "secret123",
      redirect_uris: ["http://localhost"]
    }
  });
  assert.equal(parsed.clientId, "abc.apps.googleusercontent.com");
  assert.equal(parsed.clientSecret, "secret123");
  assert.deepEqual(parsed.redirectUris, ["http://localhost"]);
});

test("parseCredentials: web 形式も読める", () => {
  const parsed = tokenStore.parseCredentials({
    web: { client_id: "web-id", client_secret: "web-secret" }
  });
  assert.equal(parsed.clientId, "web-id");
});

test("parseCredentials: ラップされていないフラットな形式も読める", () => {
  const parsed = tokenStore.parseCredentials({
    client_id: "flat-id",
    client_secret: "flat-secret"
  });
  assert.equal(parsed.clientId, "flat-id");
});

test("parseCredentials: client_id 欠落時は分かるメッセージで throw", () => {
  assert.throws(
    () => tokenStore.parseCredentials({ installed: { client_secret: "s" } }),
    /client_id/
  );
});

test("parseCredentials: 非オブジェクトは throw", () => {
  assert.throws(() => tokenStore.parseCredentials(null), /不正/);
  assert.throws(() => tokenStore.parseCredentials("string"), /不正/);
});

/* ------------------------------------------------------------------ *
 * loadTokens
 * ------------------------------------------------------------------ */

test("loadTokens: ファイルが無ければ MMM_GT_NO_TOKENS を投げる", () => {
  const dir = tmpDir();
  try {
    tokenStore.loadTokens(path.join(dir, "nope.json"));
    assert.fail("throw されるべき");
  } catch (err) {
    assert.equal(err.code, "MMM_GT_NO_TOKENS");
    assert.match(err.message, /get-token\.js/);
  }
});

test("loadTokens: 壊れたJSONは MMM_GT_NO_TOKENS を投げる", () => {
  const dir = tmpDir();
  const p = path.join(dir, "tokens.json");
  fs.writeFileSync(p, "{ this is not json");
  try {
    tokenStore.loadTokens(p);
    assert.fail("throw されるべき");
  } catch (err) {
    assert.equal(err.code, "MMM_GT_NO_TOKENS");
  }
});

test("loadTokens: refresh_token 欠落は MMM_GT_NO_REFRESH_TOKEN を投げる", () => {
  const dir = tmpDir();
  const p = path.join(dir, "tokens.json");
  fs.writeFileSync(p, JSON.stringify({ access_token: "at" }));
  try {
    tokenStore.loadTokens(p);
    assert.fail("throw されるべき");
  } catch (err) {
    assert.equal(err.code, "MMM_GT_NO_REFRESH_TOKEN");
  }
});

test("loadTokens: 正常なトークンを読める", () => {
  const dir = tmpDir();
  const p = path.join(dir, "tokens.json");
  const tokens = { access_token: "at", refresh_token: "rt", expiry_date: 123 };
  fs.writeFileSync(p, JSON.stringify(tokens));

  assert.deepEqual(tokenStore.loadTokens(p), tokens);
});

/* ------------------------------------------------------------------ *
 * saveTokens
 * ------------------------------------------------------------------ */

test("saveTokens: 0600 のパーミッションで保存する（仕様 9章）", () => {
  const dir = tmpDir();
  const p = path.join(dir, "tokens.json");
  tokenStore.saveTokens(p, { refresh_token: "rt" });

  const mode = fs.statSync(p).mode & 0o777;
  assert.equal(mode, 0o600, `期待 0600 だが ${mode.toString(8)} だった`);
});

test("saveTokens: 保存したトークンを読み戻せる（ラウンドトリップ）", () => {
  const dir = tmpDir();
  const p = path.join(dir, "tokens.json");
  const tokens = {
    access_token: "at",
    refresh_token: "rt",
    scope: "https://www.googleapis.com/auth/tasks.readonly",
    token_type: "Bearer",
    expiry_date: 1756500000000
  };
  tokenStore.saveTokens(p, tokens);
  assert.deepEqual(tokenStore.loadTokens(p), tokens);
});

test("saveTokens: 既存ファイルの緩いパーミッションを 0600 に是正する", () => {
  const dir = tmpDir();
  const p = path.join(dir, "tokens.json");
  fs.writeFileSync(p, "{}", { mode: 0o644 });

  tokenStore.saveTokens(p, { refresh_token: "rt" });
  assert.equal(fs.statSync(p).mode & 0o777, 0o600);
});

test("saveTokens: 存在しないディレクトリを作成する", () => {
  const dir = tmpDir();
  const p = path.join(dir, "nested", "deep", "tokens.json");
  tokenStore.saveTokens(p, { refresh_token: "rt" });
  assert.ok(fs.existsSync(p));
});

test("saveTokens: 一時ファイルを残さない（atomic rename）", () => {
  const dir = tmpDir();
  const p = path.join(dir, "tokens.json");
  tokenStore.saveTokens(p, { refresh_token: "rt" });

  const leftovers = fs.readdirSync(dir).filter((f) => f.includes(".tmp-"));
  assert.deepEqual(leftovers, []);
});

/* ------------------------------------------------------------------ *
 * mergeTokens
 * ------------------------------------------------------------------ */

test("mergeTokens: リフレッシュ応答に refresh_token が無くても既存値を保持する", () => {
  const existing = { access_token: "old", refresh_token: "rt-keep", expiry_date: 1 };
  const incoming = { access_token: "new", expiry_date: 2 };

  const merged = tokenStore.mergeTokens(existing, incoming);
  assert.equal(merged.access_token, "new");
  assert.equal(merged.refresh_token, "rt-keep");
  assert.equal(merged.expiry_date, 2);
});

test("mergeTokens: 新しい refresh_token が来たら更新する", () => {
  const merged = tokenStore.mergeTokens(
    { refresh_token: "old-rt" },
    { refresh_token: "new-rt" }
  );
  assert.equal(merged.refresh_token, "new-rt");
});

test("mergeTokens: null 引数でも落ちない", () => {
  assert.deepEqual(tokenStore.mergeTokens(null, { access_token: "a" }), { access_token: "a" });
  assert.deepEqual(tokenStore.mergeTokens({ refresh_token: "r" }, null), { refresh_token: "r" });
  assert.deepEqual(tokenStore.mergeTokens(null, null), {});
});
