/* MMM-GoogleTasks - test/frontend.test.js
 *
 * フロントエンド (MMM-GoogleTasks.js) は MagicMirror のグローバル
 * （Module / Log / moment / document）に依存するため、
 * 最小限のスタブを用意して Module.register に渡された定義オブジェクトを取り出し、
 * DOM生成・分岐ロジックを検証する。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

/* ------------------------------------------------------------------ *
 * 極小 DOM スタブ
 * ------------------------------------------------------------------ */

class FakeElement {
  constructor (tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this._className = "";
    this._innerHTML = "";
    this._textContent = "";
    this.colSpan = null;
    this.classList = {
      add: (...names) => {
        for (const n of names) {
          if (!this._classSet().has(n)) {
            this._className = `${this._className} ${n}`.trim();
          }
        }
      },
      contains: (n) => this._classSet().has(n)
    };
  }

  _classSet () {
    return new Set(this._className.split(/\s+/).filter(Boolean));
  }

  get className () { return this._className; }
  set className (v) { this._className = v || ""; }

  get innerHTML () { return this._innerHTML; }
  set innerHTML (v) { this._innerHTML = String(v); }

  get textContent () {
    if (this._textContent) return this._textContent;
    return this.children.map((c) => c.textContent).join("");
  }

  set textContent (v) { this._textContent = String(v); }

  appendChild (child) {
    this.children.push(child);
    return child;
  }

  /** 指定クラスを持つ子孫を再帰的に集める（テスト用ヘルパー） */
  findAll (className) {
    const out = [];
    for (const child of this.children) {
      if (child._classSet().has(className)) out.push(child);
      out.push(...child.findAll(className));
    }
    return out;
  }

  findAllByTag (tag) {
    const out = [];
    const upper = tag.toUpperCase();
    for (const child of this.children) {
      if (child.tagName === upper) out.push(child);
      out.push(...child.findAllByTag(tag));
    }
    return out;
  }

  /** 表示テキスト全体（innerHTML と textContent の両方を拾う） */
  allText () {
    let text = `${this._innerHTML} ${this._textContent}`;
    for (const child of this.children) text += ` ${child.allText()}`;
    return text;
  }
}

/* ------------------------------------------------------------------ *
 * moment スタブ（使用しているAPIのみ）
 * ------------------------------------------------------------------ */

function momentStub (value, format) {
  return {
    format: () => (typeof value === "string" ? value : "FORMATTED"),
    fromNow: () => "5 minutes ago"
  };
}
momentStub.locale = () => {};

/* ------------------------------------------------------------------ *
 * モジュール定義の読み込み
 * ------------------------------------------------------------------ */

function loadModuleDefinition () {
  const source = fs.readFileSync(
    path.resolve(__dirname, "..", "MMM-GoogleTasks.js"),
    "utf8"
  );

  let captured = null;
  const sandbox = {
    Module: {
      register (name, definition) {
        captured = { name, definition };
      }
    },
    Log: { info () {}, warn () {}, error () {} },
    moment: momentStub,
    config: { language: "ja" },
    document: {
      createElement: (tag) => new FakeElement(tag)
    },
    console
  };

  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: "MMM-GoogleTasks.js" });

  assert.ok(captured, "Module.register が呼ばれていない");
  return captured;
}

/**
 * モジュールインスタンス相当のオブジェクトを組み立てる。
 * translate / sendSocketNotification / updateDom はスタブ化して呼び出しを記録する。
 */
function createInstance (overrides = {}) {
  const { definition } = loadModuleDefinition();

  const sentSocket = [];
  const domUpdates = [];

  const instance = Object.create(definition);
  Object.assign(instance, {
    name: "MMM-GoogleTasks",
    identifier: "module_1_MMM-GoogleTasks",
    data: { header: "やることリスト" },
    config: { ...definition.defaults },
    // 翻訳はキーをそのまま返し、変数は素朴に埋め込む
    translate (key, vars) {
      if (vars && vars.days) return `${key}:${vars.days}`;
      if (vars && vars.time) return `${key}:${vars.time}`;
      return key;
    },
    sendSocketNotification (notification, payload) {
      sentSocket.push({ notification, payload });
    },
    updateDom (speed) {
      domUpdates.push(speed);
    },
    file: (f) => `/modules/MMM-GoogleTasks/${f}`
  });

  Object.assign(instance.config, overrides.config || {});
  instance.start();

  return { instance, sentSocket, domUpdates, definition };
}

function makeTask (over = {}) {
  return {
    id: over.id || "t1",
    title: over.title || "タスク",
    notes: over.notes || "",
    due: over.due || null,
    dueDateKey: over.dueDateKey || null,
    dueState: over.dueState || "none",
    daysUntil: over.daysUntil === undefined ? null : over.daysUntil,
    status: over.status || "needsAction",
    position: over.position || "1",
    parent: over.parent || null,
    listId: over.listId || "L1",
    listTitle: over.listTitle || "家族",
    listIndex: over.listIndex || 0
  };
}

function dataPayload (instance, tasks, meta = {}) {
  return {
    identifier: instance.identifier,
    tasks,
    totalCount: meta.totalCount === undefined ? tasks.length : meta.totalCount,
    listCount: meta.listCount === undefined ? 1 : meta.listCount,
    lists: meta.lists || [{ id: "L1", title: "家族" }],
    fetchedAt: Date.now()
  };
}

/* ------------------------------------------------------------------ *
 * 起動・設定
 * ------------------------------------------------------------------ */

test("defaults: 仕様7章の設定項目が既定値として定義されている", () => {
  const { definition } = loadModuleDefinition();
  const d = definition.defaults;

  assert.equal(d.updateInterval, 5 * 60 * 1000);
  // vm サンドボックス由来の配列は別realmの Array なので中身で検証する
  assert.equal(Array.isArray(d.taskListIds), true);
  assert.equal(d.taskListIds.length, 0);
  assert.equal(d.showCompleted, false);
  assert.equal(d.showListName, true);
  assert.equal(d.showNotes, false);
  assert.equal(d.maximumEntries, 15);
  assert.equal(d.fadeCompletedOut, true);
  assert.equal(d.debug, false);
});

test("start: helper へ identifier 付きで設定を送信する", () => {
  const { instance, sentSocket } = createInstance();

  assert.equal(sentSocket.length, 1);
  assert.equal(sentSocket[0].notification, "GT_CONFIG");
  assert.equal(sentSocket[0].payload.identifier, instance.identifier);
  assert.equal(sentSocket[0].payload.config.maximumEntries, 15);
});

test("socketNotificationReceived: 他インスタンス宛の通知は無視する", () => {
  const { instance, domUpdates } = createInstance();

  instance.socketNotificationReceived("GT_DATA", {
    identifier: "module_9_OTHER",
    tasks: [makeTask()]
  });

  assert.equal(instance.tasks.length, 0);
  assert.equal(domUpdates.length, 0);
});

test("socketNotificationReceived: payload なしでも落ちない", () => {
  const { instance } = createInstance();
  assert.doesNotThrow(() => instance.socketNotificationReceived("GT_DATA", null));
  assert.doesNotThrow(() => instance.socketNotificationReceived("GT_DATA", undefined));
});

/* ------------------------------------------------------------------ *
 * getDom: 状態ごとの分岐
 * ------------------------------------------------------------------ */

test("getDom: 初回ロード前は LOADING を表示する", () => {
  const { instance } = createInstance();
  const dom = instance.getDom();
  assert.match(dom.allText(), /LOADING/);
});

test("getDom: タスク0件なら NO_TASKS を表示する", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, []));

  assert.match(instance.getDom().allText(), /NO_TASKS/);
});

test("getDom: showEmptyMessage: false なら0件時に何も出さない", () => {
  const { instance } = createInstance({ config: { showEmptyMessage: false } });
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, []));

  assert.equal(instance.getDom().children.length, 0);
});

test("getDom: タスクのタイトルが表示される", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", title: "ゴミ出し" }),
    makeTask({ id: "2", title: "牛乳を買う" })
  ]));

  const text = instance.getDom().allText();
  assert.match(text, /ゴミ出し/);
  assert.match(text, /牛乳を買う/);
});

test("getDom: 行数がタスク件数と一致する", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1" }), makeTask({ id: "2" }), makeTask({ id: "3" })
  ]));

  assert.equal(instance.getDom().findAll("mmm-googletasks-task").length, 3);
});

/* ------------------------------------------------------------------ *
 * 強調表示（仕様 6.3）
 * ------------------------------------------------------------------ */

test("getDom: 今日が期限のタスクに today クラスが付く", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", dueDateKey: "2026-08-30", dueState: "today", daysUntil: 0 })
  ]));

  const rows = instance.getDom().findAll("mmm-googletasks-task");
  assert.ok(rows[0].classList.contains("mmm-googletasks-today"));
});

test("getDom: 期限切れタスクに overdue クラスが付く", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", dueDateKey: "2026-08-01", dueState: "overdue", daysUntil: -29 })
  ]));

  const rows = instance.getDom().findAll("mmm-googletasks-task");
  assert.ok(rows[0].classList.contains("mmm-googletasks-overdue"));
});

test("getDom: highlightToday: false なら today クラスを付けない", () => {
  const { instance } = createInstance({ config: { highlightToday: false } });
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", dueState: "today", dueDateKey: "2026-08-30" })
  ]));

  const rows = instance.getDom().findAll("mmm-googletasks-task");
  assert.equal(rows[0].classList.contains("mmm-googletasks-today"), false);
});

test("getDom: 完了タスクに completed クラス、fadeCompletedOut で dimmed が付く", () => {
  const { instance } = createInstance({ config: { showCompleted: true, fadeCompletedOut: true } });
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", status: "completed" })
  ]));

  const row = instance.getDom().findAll("mmm-googletasks-task")[0];
  assert.ok(row.classList.contains("mmm-googletasks-completed"));
  assert.ok(row.classList.contains("dimmed"));
});

test("getDom: 期限切れかつ完了済みの場合は overdue 強調をしない", () => {
  const { instance } = createInstance({ config: { showCompleted: true } });
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", status: "completed", dueState: "overdue", dueDateKey: "2026-08-01" })
  ]));

  const row = instance.getDom().findAll("mmm-googletasks-task")[0];
  assert.equal(row.classList.contains("mmm-googletasks-overdue"), false);
});

/* ------------------------------------------------------------------ *
 * リスト名・メモ
 * ------------------------------------------------------------------ */

test("getDom: 単一リストならリスト名見出しを出さない（仕様 6.3）", () => {
  const { instance } = createInstance({ config: { showListName: true } });
  instance.socketNotificationReceived("GT_DATA",
    dataPayload(instance, [makeTask({ id: "1" })], { listCount: 1 }));

  assert.equal(instance.getDom().findAll("mmm-googletasks-listheader").length, 0);
});

test("getDom: 複数リストならリスト名見出しを出す", () => {
  const { instance } = createInstance({ config: { showListName: true } });
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", listId: "L1", listTitle: "家族" }),
    makeTask({ id: "2", listId: "L2", listTitle: "買い物" })
  ], { listCount: 2 }));

  const headers = instance.getDom().findAll("mmm-googletasks-listheader");
  assert.equal(headers.length, 2);
  assert.match(instance.getDom().allText(), /家族/);
  assert.match(instance.getDom().allText(), /買い物/);
});

test("getDom: showListName: false なら複数リストでも見出しを出さない", () => {
  const { instance } = createInstance({ config: { showListName: false } });
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", listId: "L1" }), makeTask({ id: "2", listId: "L2" })
  ], { listCount: 2 }));

  assert.equal(instance.getDom().findAll("mmm-googletasks-listheader").length, 0);
});

test("getDom: showNotes: false（既定）ならメモを表示しない", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", notes: "秘密のメモ" })
  ]));

  assert.doesNotMatch(instance.getDom().allText(), /秘密のメモ/);
});

test("getDom: showNotes: true ならメモを1行で表示する", () => {
  const { instance } = createInstance({ config: { showNotes: true } });
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", notes: "改行を\n含む\nメモ" })
  ]));

  const notes = instance.getDom().findAll("mmm-googletasks-notes");
  assert.equal(notes.length, 1);
  // 改行はスペースに畳まれる
  assert.equal(notes[0].textContent, "改行を 含む メモ");
});

test("getDom: メモが notesMaxLength を超えたら省略される", () => {
  const { instance } = createInstance({ config: { showNotes: true, notesMaxLength: 10 } });
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", notes: "あ".repeat(50) })
  ]));

  const text = instance.getDom().findAll("mmm-googletasks-notes")[0].textContent;
  assert.equal(text.length, 11); // 10文字 + 省略記号
  assert.ok(text.endsWith("…"));
});

test("getDom: サブタスクに subtask クラスが付く", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "child", parent: "parent1" })
  ]));

  assert.equal(instance.getDom().findAll("mmm-googletasks-subtask").length, 1);
});

/* ------------------------------------------------------------------ *
 * 期限表示
 * ------------------------------------------------------------------ */

test("formatDue: 相対表記が有効なら今日/明日を翻訳キーで返す", () => {
  const { instance } = createInstance({ config: { useRelativeDates: true } });

  assert.equal(instance.formatDue(makeTask({ dueDateKey: "2026-08-30", dueState: "today" })), "TODAY");
  assert.equal(instance.formatDue(makeTask({ dueDateKey: "2026-08-31", dueState: "tomorrow" })), "TOMORROW");
});

test("formatDue: 期限切れは遅延日数を含めて返す", () => {
  const { instance } = createInstance({ config: { useRelativeDates: true } });
  const out = instance.formatDue(makeTask({
    dueDateKey: "2026-08-25", dueState: "overdue", daysUntil: -5
  }));
  assert.equal(out, "OVERDUE_DAYS:5");
});

test("formatDue: useRelativeDates: false なら常に絶対表記", () => {
  const { instance } = createInstance({ config: { useRelativeDates: false } });
  const out = instance.formatDue(makeTask({ dueDateKey: "2026-08-30", dueState: "today" }));
  assert.equal(out, "2026-08-30");
});

test("getDom: showDueDate: false なら期限を出さない", () => {
  const { instance } = createInstance({ config: { showDueDate: false, useRelativeDates: true } });
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", dueDateKey: "2026-08-30", dueState: "today" })
  ]));

  assert.doesNotMatch(instance.getDom().allText(), /TODAY/);
});

/* ------------------------------------------------------------------ *
 * エラー表示（仕様 8章）
 * ------------------------------------------------------------------ */

test("GT_ERROR(needsReauth): 再認証バナーを表示する", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_ERROR", {
    identifier: instance.identifier,
    message: "invalid_grant",
    needsReauth: true,
    transient: false,
    hasCachedData: false
  });

  const dom = instance.getDom();
  assert.equal(dom.findAll("mmm-googletasks-reauth-banner").length, 1);
  assert.match(dom.allText(), /REAUTH_REQUIRED/);
  assert.match(dom.allText(), /REAUTH_HINT/);
});

test("GT_ERROR(needsReauth): キャッシュがあればバナーと共に旧データも薄く表示する", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", title: "前回取得したタスク" })
  ]));
  instance.socketNotificationReceived("GT_ERROR", {
    identifier: instance.identifier,
    message: "invalid_grant",
    needsReauth: true,
    transient: false,
    hasCachedData: true
  });

  const dom = instance.getDom();
  assert.equal(dom.findAll("mmm-googletasks-reauth-banner").length, 1);
  assert.match(dom.allText(), /前回取得したタスク/);
  assert.equal(dom.findAll("mmm-googletasks-outdated").length, 1);
});

test("GT_ERROR(transient): キャッシュがあればタスク表示を消さない（仕様 8章）", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [
    makeTask({ id: "1", title: "ネット断でも残るタスク" })
  ]));
  instance.socketNotificationReceived("GT_ERROR", {
    identifier: instance.identifier,
    message: "ETIMEDOUT",
    needsReauth: false,
    transient: true,
    hasCachedData: true
  });

  const dom = instance.getDom();
  assert.match(dom.allText(), /ネット断でも残るタスク/);
  assert.equal(dom.findAll("mmm-googletasks-reauth-banner").length, 0);
  // 最終更新時刻の注記が付く
  assert.equal(dom.findAll("mmm-googletasks-stale").length, 1);
});

test("GT_ERROR(transient): キャッシュが無ければエラーメッセージを表示する", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_ERROR", {
    identifier: instance.identifier,
    message: "getaddrinfo ENOTFOUND",
    needsReauth: false,
    transient: true,
    hasCachedData: false
  });

  const dom = instance.getDom();
  assert.match(dom.allText(), /ERROR_PREFIX/);
  assert.match(dom.allText(), /ENOTFOUND/);
});

test("GT_DATA: 取得成功で再認証バナーが解除される（自動復帰）", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_ERROR", {
    identifier: instance.identifier,
    message: "invalid_grant",
    needsReauth: true,
    transient: false,
    hasCachedData: false
  });
  assert.equal(instance.needsReauth, true);

  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [makeTask({ id: "1" })]));

  assert.equal(instance.needsReauth, false);
  assert.equal(instance.getDom().findAll("mmm-googletasks-reauth-banner").length, 0);
});

/* ------------------------------------------------------------------ *
 * ヘッダー・通知・サスペンド
 * ------------------------------------------------------------------ */

test("getHeader: showItemCount: false（既定）なら件数を付けない", () => {
  const { instance } = createInstance();
  instance.socketNotificationReceived("GT_DATA", dataPayload(instance, [makeTask()]));
  assert.equal(instance.getHeader(), "やることリスト");
});

test("getHeader: showItemCount: true で 表示件数/全件数 を付ける", () => {
  const { instance } = createInstance({ config: { showItemCount: true } });
  instance.socketNotificationReceived("GT_DATA",
    dataPayload(instance, [makeTask({ id: "1" })], { totalCount: 20 }));

  assert.equal(instance.getHeader(), "やることリスト (1/20)");
});

test("getHeader: 全件表示中なら総数のみを付ける", () => {
  const { instance } = createInstance({ config: { showItemCount: true } });
  instance.socketNotificationReceived("GT_DATA",
    dataPayload(instance, [makeTask({ id: "1" }), makeTask({ id: "2" })], { totalCount: 2 }));

  assert.equal(instance.getHeader(), "やることリスト (2)");
});

test("notificationReceived: GOOGLE_TASKS_REFRESH で helper に再取得を依頼する", () => {
  const { instance, sentSocket } = createInstance();
  instance.notificationReceived("GOOGLE_TASKS_REFRESH", null);

  const refresh = sentSocket.filter((s) => s.notification === "GT_REFRESH");
  assert.equal(refresh.length, 1);
  assert.equal(refresh[0].payload.identifier, instance.identifier);
});

test("notificationReceived: 他インスタンス宛の REFRESH は無視する", () => {
  const { instance, sentSocket } = createInstance();
  instance.notificationReceived("GOOGLE_TASKS_REFRESH", { identifier: "module_9_OTHER" });

  assert.equal(sentSocket.filter((s) => s.notification === "GT_REFRESH").length, 0);
});

test("suspend/resume: 復帰時に再取得を依頼する", () => {
  const { instance, sentSocket } = createInstance();
  instance.suspend();
  instance.resume();

  assert.equal(sentSocket.filter((s) => s.notification === "GT_REFRESH").length, 1);
});

test("resume: suspend していなければ再取得しない", () => {
  const { instance, sentSocket } = createInstance();
  instance.resume();
  assert.equal(sentSocket.filter((s) => s.notification === "GT_REFRESH").length, 0);
});

/* ------------------------------------------------------------------ *
 * 静的資産の整合性
 * ------------------------------------------------------------------ */

test("getStyles/getScripts/getTranslations: 必要な資産を宣言している", () => {
  const { instance } = createInstance();

  const styles = instance.getStyles();
  assert.ok(styles.some((s) => s.includes("MMM-GoogleTasks.css")));
  assert.ok(styles.includes("font-awesome.css"));

  assert.ok(instance.getScripts().includes("moment.js"));

  const translations = instance.getTranslations();
  assert.equal(translations.ja, "translations/ja.json");
  assert.equal(translations.en, "translations/en.json");
});

test("翻訳ファイル: en/ja で同じキー集合を持ち、使用キーを網羅している", () => {
  const dir = path.resolve(__dirname, "..", "translations");
  const en = JSON.parse(fs.readFileSync(path.join(dir, "en.json"), "utf8"));
  const ja = JSON.parse(fs.readFileSync(path.join(dir, "ja.json"), "utf8"));

  assert.deepEqual(Object.keys(en).sort(), Object.keys(ja).sort());

  const required = [
    "LOADING", "NO_TASKS", "UNTITLED_LIST", "TODAY", "TOMORROW",
    "OVERDUE_DAYS", "REAUTH_REQUIRED", "REAUTH_HINT", "STALE_DATA", "ERROR_PREFIX"
  ];
  for (const key of required) {
    assert.ok(key in ja, `ja.json に ${key} が無い`);
    assert.ok(key in en, `en.json に ${key} が無い`);
  }
});

test("CSS: JS が参照するクラスが定義されている", () => {
  const css = fs.readFileSync(
    path.resolve(__dirname, "..", "MMM-GoogleTasks.css"), "utf8"
  );
  const required = [
    "mmm-googletasks-table",
    "mmm-googletasks-task",
    "mmm-googletasks-today",
    "mmm-googletasks-overdue",
    "mmm-googletasks-completed",
    "mmm-googletasks-listheader-cell",
    "mmm-googletasks-notes",
    "mmm-googletasks-due-cell",
    "mmm-googletasks-reauth-banner",
    "mmm-googletasks-outdated",
    "mmm-googletasks-stale",
    "mmm-googletasks-ellipsis",
    "mmm-googletasks-subtask"
  ];
  for (const cls of required) {
    assert.ok(css.includes(cls), `CSS に .${cls} の定義が無い`);
  }
});
