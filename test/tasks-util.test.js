/* MMM-GoogleTasks - test/tasks-util.test.js
 *
 * 実行: npm test  （node --test test/）
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const util = require("../lib/tasks-util");

/* ------------------------------------------------------------------ *
 * 日付ユーティリティ
 * ------------------------------------------------------------------ */

test("dueToDateKey: RFC3339 から日付部分のみを抽出する", () => {
  assert.equal(util.dueToDateKey("2026-08-30T00:00:00.000Z"), "2026-08-30");
  assert.equal(util.dueToDateKey("2026-01-05T00:00:00.000Z"), "2026-01-05");
});

test("dueToDateKey: 不正な入力には null を返す", () => {
  assert.equal(util.dueToDateKey(null), null);
  assert.equal(util.dueToDateKey(undefined), null);
  assert.equal(util.dueToDateKey(""), null);
  assert.equal(util.dueToDateKey("not-a-date"), null);
  assert.equal(util.dueToDateKey(20260830), null);
});

test("diffInDays: 月末・年末を跨ぐ日数差を正しく計算する", () => {
  assert.equal(util.diffInDays("2026-09-01", "2026-08-31"), 1);
  assert.equal(util.diffInDays("2026-01-01", "2025-12-31"), 1);
  assert.equal(util.diffInDays("2026-08-30", "2026-08-30"), 0);
  assert.equal(util.diffInDays("2026-08-28", "2026-08-30"), -2);
  // 閏年（2028-02-29 が存在する）
  assert.equal(util.diffInDays("2028-03-01", "2028-02-28"), 2);
});

test("classifyDue: 期限状態を overdue/today/tomorrow/future に分類する", () => {
  // ローカルタイムの 2026-08-30 12:00 を基準とする
  const now = new Date(2026, 7, 30, 12, 0, 0);

  assert.equal(util.classifyDue("2026-08-29T00:00:00.000Z", now).state, "overdue");
  assert.equal(util.classifyDue("2026-08-30T00:00:00.000Z", now).state, "today");
  assert.equal(util.classifyDue("2026-08-31T00:00:00.000Z", now).state, "tomorrow");
  assert.equal(util.classifyDue("2026-09-05T00:00:00.000Z", now).state, "future");
  assert.equal(util.classifyDue(null, now).state, "none");
});

test("classifyDue: daysUntil に符号付き日数を返す", () => {
  const now = new Date(2026, 7, 30, 23, 59, 0);
  assert.equal(util.classifyDue("2026-08-27T00:00:00.000Z", now).daysUntil, -3);
  assert.equal(util.classifyDue("2026-09-02T00:00:00.000Z", now).daysUntil, 3);
});

test("classifyDue: 深夜・正午いずれの基準時刻でも同じ日付判定になる", () => {
  const due = "2026-08-30T00:00:00.000Z";
  const midnight = new Date(2026, 7, 30, 0, 0, 1);
  const noon = new Date(2026, 7, 30, 12, 0, 0);
  const lateNight = new Date(2026, 7, 30, 23, 59, 59);

  assert.equal(util.classifyDue(due, midnight).state, "today");
  assert.equal(util.classifyDue(due, noon).state, "today");
  assert.equal(util.classifyDue(due, lateNight).state, "today");
});

/* ------------------------------------------------------------------ *
 * 正規化
 * ------------------------------------------------------------------ */

const NOW = new Date(2026, 7, 30, 10, 0, 0);
const LIST_A = { id: "listA", title: "家族" };

test("normalizeTask: 必要なフィールドを揃えて返す", () => {
  const task = util.normalizeTask({
    id: "t1",
    title: "  牛乳を買う  ",
    notes: " 低脂肪 ",
    due: "2026-08-30T00:00:00.000Z",
    status: "needsAction",
    position: "00000000000000000001"
  }, LIST_A, NOW);

  assert.equal(task.id, "t1");
  assert.equal(task.title, "牛乳を買う");
  assert.equal(task.notes, "低脂肪");
  assert.equal(task.dueDateKey, "2026-08-30");
  assert.equal(task.dueState, "today");
  assert.equal(task.status, "needsAction");
  assert.equal(task.listId, "listA");
  assert.equal(task.listTitle, "家族");
});

test("normalizeTask: id が無いデータは null を返す", () => {
  assert.equal(util.normalizeTask({ title: "no id" }, LIST_A, NOW), null);
  assert.equal(util.normalizeTask(null, LIST_A, NOW), null);
  assert.equal(util.normalizeTask("string", LIST_A, NOW), null);
});

test("normalizeTask: タイトルが空なら (no title) で補う", () => {
  assert.equal(util.normalizeTask({ id: "t1" }, LIST_A, NOW).title, "(no title)");
  assert.equal(util.normalizeTask({ id: "t2", title: "   " }, LIST_A, NOW).title, "(no title)");
});

test("normalizeTaskLists: 複数リストを平坦化し listIndex を振る", () => {
  const results = [
    { list: LIST_A, items: [{ id: "a1", title: "A1" }, { id: "a2", title: "A2" }] },
    { list: { id: "listB", title: "仕事" }, items: [{ id: "b1", title: "B1" }] }
  ];
  const tasks = util.normalizeTaskLists(results, NOW);

  assert.equal(tasks.length, 3);
  assert.deepEqual(tasks.map((t) => t.id), ["a1", "a2", "b1"]);
  assert.deepEqual(tasks.map((t) => t.listIndex), [0, 1, 0]);
});

test("normalizeTaskLists: 不正な入力でも例外を投げない", () => {
  assert.deepEqual(util.normalizeTaskLists(null, NOW), []);
  assert.deepEqual(util.normalizeTaskLists(undefined, NOW), []);
  assert.deepEqual(util.normalizeTaskLists([null, { list: LIST_A }], NOW), []);
});

/* ------------------------------------------------------------------ *
 * フィルタ
 * ------------------------------------------------------------------ */

test("filterTasks: 既定では完了済みを除外する", () => {
  const tasks = [
    { id: "1", status: "needsAction" },
    { id: "2", status: "completed" }
  ];
  assert.deepEqual(util.filterTasks(tasks, {}).map((t) => t.id), ["1"]);
  assert.deepEqual(util.filterTasks(tasks, { showCompleted: false }).map((t) => t.id), ["1"]);
});

test("filterTasks: showCompleted: true なら完了済みも含める", () => {
  const tasks = [
    { id: "1", status: "needsAction" },
    { id: "2", status: "completed" }
  ];
  assert.equal(util.filterTasks(tasks, { showCompleted: true }).length, 2);
});

/* ------------------------------------------------------------------ *
 * ソート
 * ------------------------------------------------------------------ */

function makeTask (over) {
  return {
    id: over.id,
    title: over.title || over.id,
    dueDateKey: over.dueDateKey || null,
    status: over.status || "needsAction",
    listTitle: over.listTitle || "L",
    position: over.position || "",
    listIndex: over.listIndex || 0
  };
}

test("sortTasks(dueDateAsc): 期限昇順、期限なしは末尾", () => {
  const tasks = [
    makeTask({ id: "none1", listIndex: 0 }),
    makeTask({ id: "future", dueDateKey: "2026-09-10" }),
    makeTask({ id: "overdue", dueDateKey: "2026-08-01" }),
    makeTask({ id: "none2", listIndex: 1 }),
    makeTask({ id: "today", dueDateKey: "2026-08-30" })
  ];
  const sorted = util.sortTasks(tasks, "dueDateAsc");
  assert.deepEqual(sorted.map((t) => t.id),
    ["overdue", "today", "future", "none1", "none2"]);
});

test("sortTasks: 元配列を破壊しない（非破壊）", () => {
  const tasks = [
    makeTask({ id: "b", dueDateKey: "2026-09-01" }),
    makeTask({ id: "a", dueDateKey: "2026-08-01" })
  ];
  const before = tasks.map((t) => t.id);
  util.sortTasks(tasks, "dueDateAsc");
  assert.deepEqual(tasks.map((t) => t.id), before);
});

test("sortTasks: 同一期限では position によるリスト内順序を保つ", () => {
  const tasks = [
    makeTask({ id: "second", dueDateKey: "2026-08-30", position: "00002" }),
    makeTask({ id: "first", dueDateKey: "2026-08-30", position: "00001" })
  ];
  assert.deepEqual(util.sortTasks(tasks, "dueDateAsc").map((t) => t.id),
    ["first", "second"]);
});

test("sortTasks(listOrder): リスト名→position の順に並ぶ", () => {
  const tasks = [
    makeTask({ id: "b1", listTitle: "B", position: "00001" }),
    makeTask({ id: "a2", listTitle: "A", position: "00002" }),
    makeTask({ id: "a1", listTitle: "A", position: "00001" })
  ];
  assert.deepEqual(util.sortTasks(tasks, "listOrder").map((t) => t.id),
    ["a1", "a2", "b1"]);
});

test("sortTasks(incompleteFirst): 未完了を先に並べる", () => {
  const tasks = [
    makeTask({ id: "done", status: "completed", dueDateKey: "2026-08-01" }),
    makeTask({ id: "todo", status: "needsAction", dueDateKey: "2026-09-01" })
  ];
  assert.deepEqual(util.sortTasks(tasks, "incompleteFirst").map((t) => t.id),
    ["todo", "done"]);
});

test("sortTasks: 未知の sortType は dueDateAsc にフォールバックする", () => {
  const tasks = [
    makeTask({ id: "late", dueDateKey: "2026-09-01" }),
    makeTask({ id: "early", dueDateKey: "2026-08-01" })
  ];
  assert.deepEqual(util.sortTasks(tasks, "nonexistentSort").map((t) => t.id),
    ["early", "late"]);
});

test("AVAILABLE_SORT_TYPES: 仕様上必要な方式が揃っている", () => {
  assert.ok(util.AVAILABLE_SORT_TYPES.includes("dueDateAsc"));
  assert.ok(util.AVAILABLE_SORT_TYPES.includes("listOrder"));
  assert.ok(util.AVAILABLE_SORT_TYPES.includes("titleAsc"));
});

/* ------------------------------------------------------------------ *
 * buildDisplayTasks（統合）
 * ------------------------------------------------------------------ */

test("buildDisplayTasks: 複数リストを統合し期限順に並べ maximumEntries を適用する", () => {
  const results = [
    {
      list: { id: "L1", title: "家族" },
      items: [
        { id: "1", title: "ゴミ出し", due: "2026-08-30T00:00:00.000Z", status: "needsAction", position: "1" },
        { id: "2", title: "電球交換", status: "needsAction", position: "2" }
      ]
    },
    {
      list: { id: "L2", title: "買い物" },
      items: [
        { id: "3", title: "米", due: "2026-08-28T00:00:00.000Z", status: "needsAction", position: "1" },
        { id: "4", title: "洗剤", due: "2026-09-15T00:00:00.000Z", status: "needsAction", position: "2" },
        { id: "5", title: "完了済み", status: "completed", position: "3" }
      ]
    }
  ];

  const out = util.buildDisplayTasks(results, {
    maximumEntries: 3,
    showCompleted: false
  }, NOW);

  // 完了済みは除外 → 4件、期限順に並べて先頭3件
  assert.equal(out.totalCount, 4);
  assert.equal(out.listCount, 2);
  assert.deepEqual(out.tasks.map((t) => t.id), ["3", "1", "4"]);
  assert.equal(out.tasks[0].dueState, "overdue");
  assert.equal(out.tasks[1].dueState, "today");
});

test("buildDisplayTasks: maximumEntries 未指定なら全件返す", () => {
  const results = [{
    list: { id: "L1", title: "L" },
    items: [{ id: "1" }, { id: "2" }, { id: "3" }]
  }];
  const out = util.buildDisplayTasks(results, {}, NOW);
  assert.equal(out.tasks.length, 3);
});

test("buildDisplayTasks: 空入力でも安全に空結果を返す", () => {
  assert.deepEqual(util.buildDisplayTasks([], {}, NOW),
    { tasks: [], totalCount: 0, listCount: 0 });
  const out = util.buildDisplayTasks(null, {}, NOW);
  assert.deepEqual(out.tasks, []);
});

test("buildDisplayTasks: showCompleted: true で完了済みも含まれる", () => {
  const results = [{
    list: { id: "L1", title: "L" },
    items: [
      { id: "1", status: "needsAction" },
      { id: "2", status: "completed" }
    ]
  }];
  const out = util.buildDisplayTasks(results, { showCompleted: true }, NOW);
  assert.equal(out.totalCount, 2);
});

/* ------------------------------------------------------------------ *
 * エラー分類（仕様 8章）
 * ------------------------------------------------------------------ */

test("classifyError: refresh_token 失効 (invalid_grant) は needsReauth", () => {
  const err = new Error("invalid_grant");
  err.response = { status: 400, data: { error: "invalid_grant", error_description: "Token has been expired or revoked." } };

  const c = util.classifyError(err);
  assert.equal(c.needsReauth, true);
  assert.equal(c.transient, false);
  assert.match(c.message, /expired or revoked/);
});

test("classifyError: tokens.json 未生成 (MMM_GT_NO_TOKENS) は needsReauth", () => {
  const err = new Error("tokens.json がありません");
  err.code = "MMM_GT_NO_TOKENS";

  const c = util.classifyError(err);
  assert.equal(c.needsReauth, true);
  assert.equal(c.transient, false);
  assert.equal(c.code, "MMM_GT_NO_TOKENS");
});

test("classifyError: refresh_token 欠落も needsReauth", () => {
  const err = new Error("refresh_token がありません");
  err.code = "MMM_GT_NO_REFRESH_TOKEN";
  assert.equal(util.classifyError(err).needsReauth, true);
});

test("classifyError: HTTP 401 は needsReauth", () => {
  const err = new Error("Unauthorized");
  err.code = 401;
  err.response = { status: 401, data: { error: { code: 401, message: "Invalid Credentials", errors: [{ reason: "authError" }] } } };

  const c = util.classifyError(err);
  assert.equal(c.needsReauth, true);
  assert.equal(c.httpStatus, 401);
});

test("classifyError: 403 スコープ不足は needsReauth", () => {
  const err = new Error("Forbidden");
  err.code = 403;
  err.response = { status: 403, data: { error: { code: 403, message: "Insufficient Permission", errors: [{ reason: "insufficientPermissions" }] } } };

  const c = util.classifyError(err);
  assert.equal(c.needsReauth, true);
  assert.equal(c.transient, false);
});

test("classifyError: 403 レート制限は一過性（再認証不要）", () => {
  const err = new Error("Rate Limit Exceeded");
  err.code = 403;
  err.response = { status: 403, data: { error: { code: 403, message: "Rate Limit Exceeded", errors: [{ reason: "rateLimitExceeded" }] } } };

  const c = util.classifyError(err);
  assert.equal(c.needsReauth, false);
  assert.equal(c.transient, true);
});

test("classifyError: ネットワーク断・タイムアウトは一過性", () => {
  for (const code of ["ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN"]) {
    const err = new Error(`network error ${code}`);
    err.code = code;
    const c = util.classifyError(err);
    assert.equal(c.needsReauth, false, `${code} は needsReauth: false であるべき`);
    assert.equal(c.transient, true, `${code} は transient: true であるべき`);
  }
});

test("classifyError: 5xx / 429 は一過性", () => {
  for (const status of [429, 500, 502, 503, 504]) {
    const err = new Error(`http ${status}`);
    err.code = status;
    err.response = { status, data: {} };
    const c = util.classifyError(err);
    assert.equal(c.transient, true, `${status} は transient であるべき`);
    assert.equal(c.needsReauth, false, `${status} は needsReauth: false であるべき`);
  }
});

test("classifyError: 分類不能なエラーは安全側（表示維持）に倒す", () => {
  const c = util.classifyError(new Error("something odd happened"));
  assert.equal(c.needsReauth, false);
  assert.equal(c.transient, true);
  assert.equal(c.message, "something odd happened");
});

test("classifyError: null/undefined でも例外を投げない", () => {
  assert.doesNotThrow(() => util.classifyError(null));
  assert.doesNotThrow(() => util.classifyError(undefined));
  assert.equal(util.classifyError(null).needsReauth, false);
});
