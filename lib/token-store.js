/* MMM-GoogleTasks - lib/token-store.js
 *
 * OAuth クライアント資格情報（credentials.json）と
 * 認証トークン（tokens.json）の読み書きを担当する。
 *
 * MIT Licensed.
 */

const fs = require("node:fs");
const path = require("node:path");

/**
 * Google Cloud Console からダウンロードした credentials.json は
 * ルートキーが "installed"（デスクトップアプリ）または "web" になっている。
 * どちらの形式でも受け付け、必要なフィールドのみを取り出す。
 *
 * @param {object} raw JSON.parse 済みオブジェクト
 * @returns {{clientId: string, clientSecret: string, redirectUris: string[]}}
 */
function parseCredentials (raw) {
  if (!raw || typeof raw !== "object") {
    throw new Error("credentials.json の内容が不正です（オブジェクトではありません）。");
  }
  const root = raw.installed || raw.web || raw;
  const clientId = root.client_id || root.clientId;
  const clientSecret = root.client_secret || root.clientSecret;

  if (!clientId || !clientSecret) {
    throw new Error(
      "credentials.json に client_id / client_secret が見つかりません。" +
      " Google Cloud Console で「OAuth 2.0 クライアント ID（デスクトップアプリ）」を作成し、" +
      " ダウンロードした JSON をそのまま配置してください。"
    );
  }

  const redirectUris = Array.isArray(root.redirect_uris)
    ? root.redirect_uris
    : (Array.isArray(root.redirectUris) ? root.redirectUris : []);

  return { clientId, clientSecret, redirectUris };
}

/**
 * credentials.json を読み込む。
 * @param {string} filePath
 * @returns {{clientId: string, clientSecret: string, redirectUris: string[]}}
 */
function loadCredentials (filePath) {
  if (!fs.existsSync(filePath)) {
    const err = new Error(
      `OAuth クライアント資格情報が見つかりません: ${filePath}\n` +
      "Google Cloud Console で作成した OAuth クライアント (デスクトップアプリ) の JSON を" +
      " credentials.json という名前でモジュール直下に配置してください。"
    );
    err.code = "MMM_GT_NO_CREDENTIALS";
    throw err;
  }
  return parseCredentials(JSON.parse(fs.readFileSync(filePath, "utf8")));
}

/**
 * tokens.json を読み込む。存在しない場合は専用エラーコードを投げる
 * （= 初回セットアップ未実施。フロントに「再認証が必要」と伝えるため）。
 *
 * @param {string} filePath
 * @returns {object} OAuth2 credentials
 */
function loadTokens (filePath) {
  if (!fs.existsSync(filePath)) {
    const err = new Error(
      `トークンファイルが見つかりません: ${filePath}\n` +
      "モジュールディレクトリで `node setup/get-token.js` を実行して初回認証を行ってください。"
    );
    err.code = "MMM_GT_NO_TOKENS";
    throw err;
  }

  let tokens;
  try {
    tokens = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (parseError) {
    const err = new Error(
      `トークンファイルの解析に失敗しました (${filePath}): ${parseError.message}\n` +
      "ファイルを削除して `node setup/get-token.js` を再実行してください。"
    );
    err.code = "MMM_GT_NO_TOKENS";
    throw err;
  }

  if (!tokens || typeof tokens !== "object" || !tokens.refresh_token) {
    const err = new Error(
      "トークンファイルに refresh_token が含まれていません。\n" +
      "`node setup/get-token.js` を再実行して認証をやり直してください" +
      "（Google は同一クライアントへの再同意時に refresh_token を返さないことがあるため、" +
      " スクリプトは prompt=consent を指定しています）。"
    );
    err.code = "MMM_GT_NO_REFRESH_TOKEN";
    throw err;
  }

  return tokens;
}

/**
 * tokens.json を保存する。
 * - 一時ファイル経由の atomic rename で、書き込み中断による破損を防ぐ。
 * - パーミッションは 0600（所有者のみ読み書き）に固定する（仕様 9章）。
 *
 * @param {string} filePath
 * @param {object} tokens
 */
function saveTokens (filePath, tokens) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(tokens, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);

  // rename 後に念のため再適用（既存ファイルのモードが緩い場合の是正）
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Windows 等 chmod が無意味な環境では無視する
  }
}

/**
 * 既存トークンに新しいトークンをマージする。
 *
 * googleapis の 'tokens' イベントは、アクセストークン更新時に
 * refresh_token を含まないことがある。上書きで消さないよう明示的にマージする。
 *
 * @param {object} existing
 * @param {object} incoming
 * @returns {object}
 */
function mergeTokens (existing, incoming) {
  const merged = { ...(existing || {}), ...(incoming || {}) };
  if (!merged.refresh_token && existing && existing.refresh_token) {
    merged.refresh_token = existing.refresh_token;
  }
  return merged;
}

module.exports = {
  parseCredentials,
  loadCredentials,
  loadTokens,
  saveTokens,
  mergeTokens
};
