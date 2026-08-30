/* MMM-GoogleTasks - lib/tasks-util.js
 *
 * Google Tasks API のレスポンスを画面表示用データへ変換する純粋ロジック層。
 * ここには I/O（ネットワーク・ファイル）を一切置かない。
 * → node_helper から切り離してユニットテストできるようにするため。
 *
 * MIT Licensed.
 */

/* ------------------------------------------------------------------ *
 * 日付ユーティリティ
 * ------------------------------------------------------------------ */

/**
 * Google Tasks の `due` は「日付のみ」の意味を持つ RFC3339 文字列で、
 * 時刻部分は常に 00:00:00.000Z が入る（時刻はAPI上サポートされない）。
 *
 * そのため `new Date(due)` をローカルタイムで解釈すると、
 * UTC+9 では「前日扱い」になるなどのズレは起きないが、
 * UTC-x のロケールでは1日ズレる。
 * よって文字列先頭の YYYY-MM-DD をそのままカレンダー日として扱う。
 *
 * @param {string} due RFC3339 文字列
 * @returns {string|null} "YYYY-MM-DD" 形式、解釈不能なら null
 */
function dueToDateKey (due) {
  if (typeof due !== "string") return null;
  const m = due.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/**
 * Date オブジェクトを「ローカルタイムでの YYYY-MM-DD」に変換する。
 * @param {Date} date
 * @returns {string}
 */
function toLocalDateKey (date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * "YYYY-MM-DD" 同士の日数差を返す（a - b）。
 * @param {string} a
 * @param {string} b
 * @returns {number} 日数差
 */
function diffInDays (a, b) {
  const pa = a.split("-").map(Number);
  const pb = b.split("-").map(Number);
  const ua = Date.UTC(pa[0], pa[1] - 1, pa[2]);
  const ub = Date.UTC(pb[0], pb[1] - 1, pb[2]);
  return Math.round((ua - ub) / 86400000);
}

/**
 * 期限の状態を分類する。フロントエンドの強調表示に使う。
 *
 * @param {string|null} due Google Tasks の due 文字列
 * @param {Date} now 現在時刻（テスト容易性のため引数で受ける）
 * @returns {{state: "none"|"overdue"|"today"|"tomorrow"|"future", dateKey: string|null, daysUntil: number|null}}
 */
function classifyDue (due, now) {
  const dateKey = dueToDateKey(due);
  if (!dateKey) {
    return { state: "none", dateKey: null, daysUntil: null };
  }
  const daysUntil = diffInDays(dateKey, toLocalDateKey(now));
  let state;
  if (daysUntil < 0) state = "overdue";
  else if (daysUntil === 0) state = "today";
  else if (daysUntil === 1) state = "tomorrow";
  else state = "future";
  return { state, dateKey, daysUntil };
}

/* ------------------------------------------------------------------ *
 * 正規化
 * ------------------------------------------------------------------ */

/**
 * Google Tasks API の task リソースを、フロントエンドが扱いやすい形に正規化する。
 *
 * @param {object} task tasks.list() の items 要素
 * @param {{id: string, title: string}} list 所属タスクリスト
 * @param {Date} now 現在時刻
 * @returns {object|null} 正規化済みタスク。id が無い等の不正データは null
 */
function normalizeTask (task, list, now) {
  if (!task || typeof task !== "object" || !task.id) return null;

  const { state, dateKey, daysUntil } = classifyDue(task.due, now);
  const notes = typeof task.notes === "string" ? task.notes.trim() : "";

  return {
    id: task.id,
    title: typeof task.title === "string" && task.title.trim() !== ""
      ? task.title.trim()
      : "(no title)",
    notes,
    due: task.due || null,
    dueDateKey: dateKey,
    dueState: state,
    daysUntil,
    status: task.status === "completed" ? "completed" : "needsAction",
    completed: task.completed || null,
    // Google Tasks の "position" は同一階層内での並び順を表す固定長文字列。
    // 文字列比較でそのままリスト内順序として使える。
    position: typeof task.position === "string" ? task.position : "",
    parent: task.parent || null,
    updated: task.updated || null,
    listId: list && list.id ? list.id : null,
    listTitle: list && list.title ? list.title : ""
  };
}

/**
 * 複数タスクリストのAPI結果をまとめて正規化する。
 *
 * @param {Array<{list: {id: string, title: string}, items: Array<object>}>} listResults
 * @param {Date} now
 * @returns {Array<object>}
 */
function normalizeTaskLists (listResults, now) {
  if (!Array.isArray(listResults)) return [];
  const out = [];
  for (const result of listResults) {
    if (!result) continue;
    const list = result.list || {};
    const items = Array.isArray(result.items) ? result.items : [];
    // 同一リスト内の元の並び順を保持しておく（position が空の場合の保険）。
    let index = 0;
    for (const item of items) {
      const normalized = normalizeTask(item, list, now);
      if (normalized) {
        normalized.listIndex = index++;
        out.push(normalized);
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * フィルタ
 * ------------------------------------------------------------------ */

/**
 * 表示対象タスクを絞り込む。
 *
 * @param {Array<object>} tasks 正規化済みタスク
 * @param {{showCompleted?: boolean, hideEmptyTitle?: boolean}} config
 * @returns {Array<object>}
 */
function filterTasks (tasks, config = {}) {
  const showCompleted = config.showCompleted === true;
  return (Array.isArray(tasks) ? tasks : []).filter((task) => {
    if (!showCompleted && task.status === "completed") return false;
    return true;
  });
}

/* ------------------------------------------------------------------ *
 * ソート
 * ------------------------------------------------------------------ */

/**
 * リスト内の元の並び順で比較する。
 * position（Googleが管理する順序文字列）を優先し、無ければ取得順。
 */
function compareListOrder (a, b) {
  if (a.listTitle !== b.listTitle) {
    return a.listTitle.localeCompare(b.listTitle);
  }
  if (a.position && b.position && a.position !== b.position) {
    return a.position < b.position ? -1 : 1;
  }
  return (a.listIndex || 0) - (b.listIndex || 0);
}

/**
 * 期限昇順で比較する。期限なしは常に後ろ、その中ではリスト内順序を維持する。
 * （仕様 6.1：期限ありは期限順、期限なしはリスト内の並び順）
 */
function compareDueAsc (a, b) {
  const aHas = !!a.dueDateKey;
  const bHas = !!b.dueDateKey;
  if (aHas && !bHas) return -1;
  if (!aHas && bHas) return 1;
  if (aHas && bHas && a.dueDateKey !== b.dueDateKey) {
    return a.dueDateKey < b.dueDateKey ? -1 : 1;
  }
  return compareListOrder(a, b);
}

const SORT_FUNCTIONS = {
  // 既定：期限昇順（期限切れが最上位に来る）
  dueDateAsc: compareDueAsc,
  // 期限降順（期限なしは後ろのまま）
  dueDateDesc: (a, b) => {
    const aHas = !!a.dueDateKey;
    const bHas = !!b.dueDateKey;
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    if (aHas && bHas && a.dueDateKey !== b.dueDateKey) {
      return a.dueDateKey < b.dueDateKey ? 1 : -1;
    }
    return compareListOrder(a, b);
  },
  // Google Tasks アプリ上の並び順そのまま
  listOrder: compareListOrder,
  // タイトル昇順
  titleAsc: (a, b) => a.title.localeCompare(b.title) || compareListOrder(a, b),
  // 未完了を先に、その中では期限昇順
  incompleteFirst: (a, b) => {
    if (a.status !== b.status) return a.status === "completed" ? 1 : -1;
    return compareDueAsc(a, b);
  }
};

/** 利用可能な sortType 一覧（README / バリデーション用） */
const AVAILABLE_SORT_TYPES = Object.keys(SORT_FUNCTIONS);

/**
 * タスクを指定方式で並べ替える（非破壊）。
 * 未知の sortType が来た場合は既定（dueDateAsc）にフォールバックする。
 *
 * @param {Array<object>} tasks
 * @param {string} [sortType="dueDateAsc"]
 * @returns {Array<object>}
 */
function sortTasks (tasks, sortType = "dueDateAsc") {
  const compare = SORT_FUNCTIONS[sortType] || SORT_FUNCTIONS.dueDateAsc;
  return (Array.isArray(tasks) ? tasks : []).slice().sort(compare);
}

/* ------------------------------------------------------------------ *
 * 表示用データ組み立て
 * ------------------------------------------------------------------ */

/**
 * API結果 → 正規化 → フィルタ → ソート → 件数制限 までを一括で行う。
 *
 * @param {Array<{list: object, items: Array<object>}>} listResults
 * @param {object} config モジュール設定
 * @param {Date} [now] 現在時刻（省略時は Date.now()）
 * @returns {{tasks: Array<object>, totalCount: number, listCount: number}}
 */
function buildDisplayTasks (listResults, config = {}, now = new Date(Date.now())) {
  const normalized = normalizeTaskLists(listResults, now);
  const filtered = filterTasks(normalized, config);
  const sorted = sortTasks(filtered, config.sortType);

  const max = Number.isInteger(config.maximumEntries) && config.maximumEntries > 0
    ? config.maximumEntries
    : sorted.length;

  return {
    tasks: sorted.slice(0, max),
    totalCount: filtered.length,
    listCount: Array.isArray(listResults) ? listResults.length : 0
  };
}

/* ------------------------------------------------------------------ *
 * エラー分類
 * ------------------------------------------------------------------ */

/** 一過性（リトライで回復しうる）と判断するネットワークエラーコード */
const TRANSIENT_NETWORK_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "EPIPE",
  "ERR_SOCKET_CONNECTION_TIMEOUT"
]);

/** 一過性と判断するHTTPステータス */
const TRANSIENT_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * OAuth エラーレスポンスの `error` フィールドのうち、再認証が必要なもの。
 * invalid_grant … リフレッシュトークン失効・取り消し・パスワード変更等
 * invalid_client / unauthorized_client … クライアント設定不正（要再セットアップ）
 */
const REAUTH_OAUTH_ERRORS = new Set([
  "invalid_grant",
  "invalid_client",
  "unauthorized_client",
  "invalid_token"
]);

/** APIエラーの reason のうち、再認証（スコープ再同意）が必要なもの */
const REAUTH_REASONS = new Set([
  "authError",
  "insufficientPermissions",
  "accessNotConfigured"
]);

/**
 * エラーオブジェクトから安全に情報を抜き出す。
 * googleapis(gaxios) はエラー形状が階層化されているため一箇所に集約する。
 */
function extractErrorInfo (err) {
  const status = (err && (err.status || err.code)) || null;
  const httpStatus = typeof status === "number"
    ? status
    : (err && err.response && typeof err.response.status === "number"
      ? err.response.status
      : null);

  const data = (err && err.response && err.response.data) || {};
  // OAuth トークンエンドポイントは {error, error_description} を返す
  const oauthError = typeof data.error === "string" ? data.error : null;
  // Tasks API は {error: {code, message, errors: [{reason}]}} を返す
  const apiError = (data.error && typeof data.error === "object") ? data.error : null;
  const reason = apiError && Array.isArray(apiError.errors) && apiError.errors[0]
    ? apiError.errors[0].reason
    : null;

  const messageParts = [];
  if (apiError && apiError.message) messageParts.push(apiError.message);
  if (data.error_description) messageParts.push(data.error_description);
  if (oauthError) messageParts.push(oauthError);
  if (err && err.message) messageParts.push(err.message);

  return {
    httpStatus,
    networkCode: typeof status === "string" ? status : (err && err.errno ? String(err.errno) : null),
    oauthError,
    reason,
    message: messageParts.length > 0 ? messageParts[0] : "Unknown error"
  };
}

/**
 * エラーを「再認証が必要か / 一過性か」に分類する。
 * 仕様 8章：needsReauth の判定と、一過性エラー時の表示維持に使う。
 *
 * @param {Error|object} err
 * @returns {{needsReauth: boolean, transient: boolean, message: string, httpStatus: number|null, code: string|null}}
 */
function classifyError (err) {
  const info = extractErrorInfo(err);

  // 1) セットアップ未了（tokens.json が無い / refresh_token が無い）は明示的に再認証
  if (err && (err.code === "MMM_GT_NO_TOKENS" || err.code === "MMM_GT_NO_REFRESH_TOKEN")) {
    return {
      needsReauth: true,
      transient: false,
      message: info.message,
      httpStatus: null,
      code: err.code
    };
  }

  // 2) OAuth 側の恒久的エラー
  if (info.oauthError && REAUTH_OAUTH_ERRORS.has(info.oauthError)) {
    return {
      needsReauth: true,
      transient: false,
      message: info.message,
      httpStatus: info.httpStatus,
      code: info.oauthError
    };
  }

  // 3) ネットワーク断・タイムアウトは一過性
  if (info.networkCode && TRANSIENT_NETWORK_CODES.has(info.networkCode)) {
    return {
      needsReauth: false,
      transient: true,
      message: info.message,
      httpStatus: null,
      code: info.networkCode
    };
  }

  // 4) HTTPステータスによる判定
  if (info.httpStatus === 401) {
    // 401 は原則トークン不正。googleapis の自動リフレッシュを経ても 401 なら再認証。
    return {
      needsReauth: true,
      transient: false,
      message: info.message,
      httpStatus: 401,
      code: info.reason || "unauthorized"
    };
  }
  if (info.httpStatus === 403) {
    // 403 は「スコープ不足（要再認証）」と「レート制限（一過性）」が混在する。
    const rateLimited = info.reason === "rateLimitExceeded" ||
      info.reason === "userRateLimitExceeded" ||
      info.reason === "quotaExceeded";
    if (rateLimited) {
      return {
        needsReauth: false,
        transient: true,
        message: info.message,
        httpStatus: 403,
        code: info.reason
      };
    }
    return {
      needsReauth: REAUTH_REASONS.has(info.reason) || info.reason === null,
      transient: false,
      message: info.message,
      httpStatus: 403,
      code: info.reason || "forbidden"
    };
  }
  if (info.httpStatus && TRANSIENT_HTTP_STATUS.has(info.httpStatus)) {
    return {
      needsReauth: false,
      transient: true,
      message: info.message,
      httpStatus: info.httpStatus,
      code: info.reason || String(info.httpStatus)
    };
  }

  // 5) 分類できないものは「再認証不要・一過性扱い」＝表示を消さない安全側に倒す
  return {
    needsReauth: false,
    transient: true,
    message: info.message,
    httpStatus: info.httpStatus,
    code: info.networkCode || info.reason || null
  };
}

module.exports = {
  dueToDateKey,
  toLocalDateKey,
  diffInDays,
  classifyDue,
  normalizeTask,
  normalizeTaskLists,
  filterTasks,
  sortTasks,
  buildDisplayTasks,
  classifyError,
  AVAILABLE_SORT_TYPES
};
