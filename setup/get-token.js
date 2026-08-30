#!/usr/bin/env node
/* MMM-GoogleTasks - setup/get-token.js
 *
 * 初回認証用の「一回限り」のセットアップスクリプト（仕様 5.2 方式A）。
 *
 * 実行手順:
 *   1. Google Cloud Console で OAuth 2.0 クライアントID（種類: デスクトップアプリ）を作成
 *   2. ダウンロードした JSON を <module>/credentials.json として配置
 *   3. モジュールディレクトリで `node setup/get-token.js` を実行
 *   4. 表示されたURLをブラウザ（PC/スマホどちらでもよい）で開いてログイン・許可
 *   5. tokens.json が生成される
 *
 * 認証コードの受け取り方は2通り用意している。
 *   - ループバック方式（既定）: ローカルに一時HTTPサーバーを立てて自動受信。
 *     ミラー本体と同じマシンのブラウザで開く場合はこちらが楽。
 *   - 手動貼り付け方式（--manual）: リダイレクト先URLから code= を取り出して貼り付ける。
 *     Pi に GUI が無く、別PC/スマホのブラウザで認証する場合はこちら。
 *
 * MIT Licensed.
 */

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const readline = require("node:readline");
const { URL } = require("node:url");

const MODULE_ROOT = path.resolve(__dirname, "..");

// googleapis はモジュール直下の node_modules に入る想定
let googleClient;
let tokenStore;
try {
  googleClient = require(path.join(MODULE_ROOT, "lib", "google-client.js"));
  tokenStore = require(path.join(MODULE_ROOT, "lib", "token-store.js"));
} catch (err) {
  console.error("\n[ERROR] 依存モジュールの読み込みに失敗しました。");
  console.error("  モジュールディレクトリで `npm install` を実行してから再試行してください。");
  console.error(`  詳細: ${err.message}\n`);
  process.exit(1);
}

/* ------------------------------------------------------------------ *
 * 引数パース
 * ------------------------------------------------------------------ */

function parseArgs (argv) {
  const args = {
    manual: false,
    port: 8421,
    credentialsPath: path.join(MODULE_ROOT, "credentials.json"),
    tokensPath: path.join(MODULE_ROOT, "tokens.json"),
    force: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--manual":
      case "-m":
        args.manual = true;
        break;
      case "--force":
      case "-f":
        args.force = true;
        break;
      case "--port":
      case "-p":
        args.port = Number(argv[++i]);
        break;
      case "--credentials":
      case "-c":
        args.credentialsPath = path.resolve(process.cwd(), argv[++i]);
        break;
      case "--tokens":
      case "-t":
        args.tokensPath = path.resolve(process.cwd(), argv[++i]);
        break;
      case "--help":
      case "-h":
        printUsage();
        process.exit(0);
        break;
      default:
        console.error(`[WARN] 不明な引数を無視します: ${arg}`);
        break;
    }
  }

  if (!Number.isInteger(args.port) || args.port < 1024 || args.port > 65535) {
    console.error("[ERROR] --port には 1024〜65535 の整数を指定してください。");
    process.exit(1);
  }

  return args;
}

function printUsage () {
  console.log(`
MMM-GoogleTasks 初回認証スクリプト

使い方:
  node setup/get-token.js [オプション]

オプション:
  -m, --manual            手動貼り付け方式を使う（別端末のブラウザで認証する場合）
  -p, --port <番号>       ループバック方式で使うポート番号（既定: 8421）
  -c, --credentials <path> credentials.json のパス（既定: <module>/credentials.json）
  -t, --tokens <path>      tokens.json の出力先（既定: <module>/tokens.json）
  -f, --force             既存の tokens.json を確認なしで上書きする
  -h, --help              このヘルプを表示

事前準備:
  1) Google Cloud Console でプロジェクトを作成
  2) 「API とサービス」→「ライブラリ」で Google Tasks API を有効化
  3) 「OAuth 同意画面」を設定（外部 / テストユーザーに自分のアカウントを追加）
  4) 「認証情報」→「OAuth クライアント ID を作成」→ 種類: デスクトップアプリ
  5) JSON をダウンロードし credentials.json としてモジュール直下に配置
`);
}

/* ------------------------------------------------------------------ *
 * ユーティリティ
 * ------------------------------------------------------------------ */

function ask (question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/**
 * 貼り付けられた文字列から認証コードを取り出す。
 * URL 全体を貼られた場合・code だけを貼られた場合の両方に対応する。
 */
function extractCode (input) {
  if (!input) return null;
  const trimmed = input.trim();

  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      const url = new URL(trimmed);
      const error = url.searchParams.get("error");
      if (error) {
        throw new Error(`Google 側でエラーが返されました: ${error}`);
      }
      return url.searchParams.get("code");
    } catch (err) {
      if (err.message.startsWith("Google 側")) throw err;
      return null;
    }
  }

  // "code=xxxx" 形式で貼られた場合
  const m = trimmed.match(/(?:^|[?&])code=([^&\s]+)/);
  if (m) return decodeURIComponent(m[1]);

  return trimmed;
}

/**
 * 認証URLとポート番号を表示する。
 */
function printAuthPrompt (authUrl, mode) {
  console.log("\n============================================================");
  console.log(" 以下のURLをブラウザで開き、Google アカウントでログインして");
  console.log(" アクセスを許可してください。");
  console.log("============================================================\n");
  console.log(authUrl);
  console.log("");
  if (mode === "loopback") {
    console.log("許可が完了すると、このスクリプトが自動的に認証コードを受け取ります。");
    console.log("（ブラウザは localhost にリダイレクトされます）\n");
  }
}

/* ------------------------------------------------------------------ *
 * ループバック方式
 * ------------------------------------------------------------------ */

/**
 * ローカルHTTPサーバーを立て、Google からのリダイレクトで認証コードを受け取る。
 *
 * @param {number} port
 * @param {number} [timeoutMs=300000] 5分でタイムアウト
 * @returns {Promise<string>} 認証コード
 */
function waitForCodeViaLoopback (port, timeoutMs = 5 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // レスポンス送信を待ってから閉じる
      setTimeout(() => server.close(), 100);
      fn(value);
    };

    const server = http.createServer((req, res) => {
      // favicon 等の余計なリクエストは無視する
      if (!req.url.startsWith("/oauth2callback")) {
        res.writeHead(404).end();
        return;
      }

      const url = new URL(req.url, `http://localhost:${port}`);
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });

      if (error) {
        res.end(renderHtmlPage("認証が拒否されました", `エラー: ${escapeHtml(error)}`, false));
        finish(reject, new Error(`認証が拒否されました: ${error}`));
        return;
      }
      if (!code) {
        res.end(renderHtmlPage("認証コードを取得できませんでした", "URLに code パラメータがありません。", false));
        finish(reject, new Error("リダイレクトURLに code パラメータが含まれていません。"));
        return;
      }

      res.end(renderHtmlPage(
        "認証が完了しました",
        "このタブを閉じて、ターミナルに戻ってください。",
        true
      ));
      finish(resolve, code);
    });

    server.on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        finish(reject, new Error(
          `ポート ${port} は既に使用されています。` +
          " --port で別のポートを指定するか、--manual で手動方式を使ってください。"
        ));
      } else {
        finish(reject, err);
      }
    });

    const timer = setTimeout(() => {
      finish(reject, new Error("認証がタイムアウトしました（5分）。もう一度実行してください。"));
    }, timeoutMs);

    server.listen(port, "127.0.0.1", () => {
      console.log(`[INFO] ローカル待ち受けサーバーを起動しました: http://localhost:${port}/oauth2callback`);
    });
  });
}

function escapeHtml (str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function renderHtmlPage (title, message, success) {
  const color = success ? "#2e7d32" : "#c62828";
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>MMM-GoogleTasks</title></head>
<body style="font-family:sans-serif;text-align:center;padding:48px 16px;">
  <h1 style="color:${color};font-size:1.4rem;">${escapeHtml(title)}</h1>
  <p style="color:#555;">${escapeHtml(message)}</p>
  <p style="color:#999;font-size:.8rem;margin-top:32px;">MMM-GoogleTasks / MagicMirror²</p>
</body></html>`;
}

/* ------------------------------------------------------------------ *
 * メイン
 * ------------------------------------------------------------------ */

async function main () {
  const args = parseArgs(process.argv.slice(2));

  console.log("\n=== MMM-GoogleTasks 初回認証セットアップ ===\n");

  // 1) credentials.json の読み込み
  let credentials;
  try {
    credentials = tokenStore.loadCredentials(args.credentialsPath);
    console.log(`[OK] OAuth クライアント資格情報を読み込みました: ${args.credentialsPath}`);
    console.log(`     client_id: ${credentials.clientId.slice(0, 24)}...`);
  } catch (err) {
    console.error(`\n[ERROR] ${err.message}\n`);
    printUsage();
    process.exit(1);
  }

  // 2) 既存 tokens.json の確認
  if (fs.existsSync(args.tokensPath) && !args.force) {
    const answer = await ask(
      `\n[確認] ${args.tokensPath} は既に存在します。上書きしますか? (y/N): `
    );
    if (answer.toLowerCase() !== "y" && answer.toLowerCase() !== "yes") {
      console.log("中止しました。既存のトークンはそのまま使用されます。\n");
      process.exit(0);
    }
  }

  // 3) 認証フローの実行
  // ループバック方式・手動方式のいずれも同じリダイレクトURIを使う。
  // （デスクトップアプリ型クライアントでは urn:ietf:wg:oauth:2.0:oob が
  //   2022年以降新規利用不可のため、手動方式でもループバックURIを指定し、
  //   リダイレクト先URLから code を手で取り出す運用とする）
  const redirectUri = `http://localhost:${args.port}/oauth2callback`;

  const oauth2Client = googleClient.createOAuth2Client(credentials, redirectUri);
  const authUrl = googleClient.generateAuthUrl(oauth2Client);

  let code;
  if (args.manual) {
    printAuthPrompt(authUrl, "manual");
    console.log("許可後、ブラウザは接続できないページ（localhost）にリダイレクトされます。");
    console.log("そのときのアドレスバーのURL全体をコピーして、以下に貼り付けてください。");
    console.log("（例: http://localhost:8421/oauth2callback?code=4/0Ab... ）\n");

    const input = await ask("リダイレクト先URL（または code の値）: ");
    try {
      code = extractCode(input);
    } catch (err) {
      console.error(`\n[ERROR] ${err.message}\n`);
      process.exit(1);
    }
    if (!code) {
      console.error("\n[ERROR] 認証コードを読み取れませんでした。もう一度実行してください。\n");
      process.exit(1);
    }
  } else {
    printAuthPrompt(authUrl, "loopback");
    try {
      code = await waitForCodeViaLoopback(args.port);
    } catch (err) {
      console.error(`\n[ERROR] ${err.message}\n`);
      console.error("ヒント: ミラー本体（Pi）に GUI ブラウザが無い場合は、");
      console.error("        `node setup/get-token.js --manual` を使って別端末で認証してください。\n");
      process.exit(1);
    }
  }

  console.log("[OK] 認証コードを受け取りました。トークンを交換します...");

  // 4) トークン交換
  let tokens;
  try {
    const response = await oauth2Client.getToken(code);
    tokens = response.tokens;
  } catch (err) {
    const detail = (err.response && err.response.data &&
      (err.response.data.error_description || err.response.data.error)) || err.message;
    console.error(`\n[ERROR] トークンの取得に失敗しました: ${detail}`);
    console.error("  よくある原因:");
    console.error("   - 認証コードの有効期限切れ（数分で失効します）→ もう一度実行してください");
    console.error("   - 認証コードの二重使用 → 一度しか使えません");
    console.error("   - credentials.json のクライアント種別が「デスクトップアプリ」でない\n");
    process.exit(1);
  }

  if (!tokens.refresh_token) {
    console.error("\n[ERROR] refresh_token が取得できませんでした。");
    console.error("  Google アカウントの「サードパーティ アプリとサービス」から");
    console.error("  このアプリのアクセス権を削除した上で、もう一度実行してください。");
    console.error("  https://myaccount.google.com/connections\n");
    process.exit(1);
  }

  // 5) 保存（chmod 600）
  try {
    tokenStore.saveTokens(args.tokensPath, tokens);
  } catch (err) {
    console.error(`\n[ERROR] トークンの保存に失敗しました: ${err.message}\n`);
    process.exit(1);
  }

  console.log(`[OK] トークンを保存しました: ${args.tokensPath} (パーミッション 600)`);
  if (tokens.expiry_date) {
    console.log(`     アクセストークン有効期限: ${new Date(tokens.expiry_date).toLocaleString()}`);
  }
  console.log("     ※ アクセストークンの期限切れは以後自動でリフレッシュされます。");

  // 6) 動作確認：タスクリスト一覧を取得して表示
  console.log("\n[INFO] 接続確認のためタスクリスト一覧を取得します...");
  try {
    oauth2Client.setCredentials(tokens);
    const lists = await googleClient.fetchTaskLists(oauth2Client);

    if (lists.length === 0) {
      console.log("  （タスクリストが見つかりませんでした）");
    } else {
      console.log("\n  利用可能なタスクリスト:");
      lists.forEach((list, i) => {
        const isDefault = i === 0 ? "  ← 既定リスト（taskListIds を空にした場合の対象）" : "";
        console.log(`   - ${list.title}`);
        console.log(`     id: ${list.id}${isDefault}`);
      });
      console.log("\n  config.js で特定のリストを指定する場合の記述例:");
      console.log("    taskListIds: [");
      lists.slice(0, 2).forEach((list) => {
        console.log(`      "${list.id}", // ${list.title}`);
      });
      console.log("    ],");
    }
  } catch (err) {
    console.error(`\n[WARN] タスクリストの取得に失敗しました: ${err.message}`);
    console.error("  Google Cloud Console で Google Tasks API が有効化されているか確認してください。");
  }

  console.log("\n=== セットアップ完了 ===");
  console.log("MagicMirror を再起動（例: pm2 restart mm）すると、タスクが表示されます。\n");
}

main().catch((err) => {
  console.error(`\n[FATAL] 予期しないエラー: ${err.stack || err.message}\n`);
  process.exit(1);
});
