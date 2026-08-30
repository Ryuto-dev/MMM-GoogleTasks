#!/usr/bin/env node
/* MMM-GoogleTasks - setup/list-tasklists.js
 *
 * config.js の `taskListIds` に書くためのタスクリストIDを確認する補助スクリプト。
 * 既に tokens.json がある状態で実行する。
 *
 * 使い方:
 *   node setup/list-tasklists.js            # リストID一覧を表示
 *   node setup/list-tasklists.js --tasks    # 各リストの未完了タスクも表示（動作確認用）
 *
 * MIT Licensed.
 */

const path = require("node:path");

const MODULE_ROOT = path.resolve(__dirname, "..");

let googleClient;
let tasksUtil;
try {
  googleClient = require(path.join(MODULE_ROOT, "lib", "google-client.js"));
  tasksUtil = require(path.join(MODULE_ROOT, "lib", "tasks-util.js"));
} catch (err) {
  console.error("\n[ERROR] 依存モジュールの読み込みに失敗しました。");
  console.error("  モジュールディレクトリで `npm install` を実行してから再試行してください。");
  console.error(`  詳細: ${err.message}\n`);
  process.exit(1);
}

function parseArgs (argv) {
  const args = {
    showTasks: false,
    credentialsPath: path.join(MODULE_ROOT, "credentials.json"),
    tokensPath: path.join(MODULE_ROOT, "tokens.json")
  };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case "--tasks":
        args.showTasks = true;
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
        console.log(`
使い方: node setup/list-tasklists.js [オプション]

  --tasks                  各リストの未完了タスクも表示する
  -c, --credentials <path> credentials.json のパス
  -t, --tokens <path>      tokens.json のパス
  -h, --help               このヘルプ
`);
        process.exit(0);
        break;
      default:
        console.error(`[WARN] 不明な引数を無視します: ${argv[i]}`);
        break;
    }
  }
  return args;
}

async function main () {
  const args = parseArgs(process.argv.slice(2));

  let auth;
  try {
    auth = googleClient.createAuthorizedClient({
      credentialsPath: args.credentialsPath,
      tokensPath: args.tokensPath
    });
  } catch (err) {
    console.error(`\n[ERROR] ${err.message}\n`);
    process.exit(1);
  }

  let lists;
  try {
    lists = await googleClient.fetchTaskLists(auth);
  } catch (err) {
    const classified = tasksUtil.classifyError(err);
    console.error(`\n[ERROR] タスクリストの取得に失敗しました: ${classified.message}`);
    if (classified.needsReauth) {
      console.error("  → `node setup/get-token.js` を実行して再認証してください。\n");
    } else {
      console.error("  → ネットワーク接続および Tasks API の有効化状況を確認してください。\n");
    }
    process.exit(1);
  }

  if (lists.length === 0) {
    console.log("\nタスクリストが見つかりませんでした。\n");
    return;
  }

  console.log("\n=== Google Tasks タスクリスト一覧 ===\n");
  for (let i = 0; i < lists.length; i += 1) {
    const list = lists[i];
    console.log(`${i + 1}. ${list.title}${i === 0 ? "   [既定リスト]" : ""}`);
    console.log(`   id: ${list.id}`);

    if (args.showTasks) {
      try {
        const items = await googleClient.fetchTasksForList(auth, list.id, { showCompleted: false });
        if (items.length === 0) {
          console.log("   （未完了タスクなし）");
        } else {
          const now = new Date(Date.now());
          for (const item of items) {
            const t = tasksUtil.normalizeTask(item, list, now);
            if (!t) continue;
            const due = t.dueDateKey ? ` [${t.dueDateKey} / ${t.dueState}]` : "";
            const indent = t.parent ? "     └ " : "   - ";
            console.log(`${indent}${t.title}${due}`);
          }
        }
      } catch (err) {
        console.log(`   （タスク取得に失敗: ${err.message}）`);
      }
    }
    console.log("");
  }

  console.log("--- config.js への記述例 ---");
  console.log("taskListIds: [");
  for (const list of lists) {
    console.log(`  "${list.id}", // ${list.title}`);
  }
  console.log("],\n");
}

main().catch((err) => {
  console.error(`\n[FATAL] 予期しないエラー: ${err.stack || err.message}\n`);
  process.exit(1);
});
