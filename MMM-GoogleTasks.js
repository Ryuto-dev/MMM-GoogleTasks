/* global Module, Log, moment, config */

/* MMM-GoogleTasks - MMM-GoogleTasks.js
 *
 * フロントエンド：DOM生成、socketNotification 受信。
 * データ取得・認証は全て node_helper.js 側で行う（表示専用）。
 *
 * MIT Licensed.
 */

Module.register("MMM-GoogleTasks", {

  requiresVersion: "2.15.0",

  /* ---------------------------------------------------------------- *
   * 既定設定（仕様 7章）
   * ---------------------------------------------------------------- */
  defaults: {
    // --- 取得 ---
    updateInterval: 5 * 60 * 1000,  // 更新間隔(ms)。下限は helper 側で 60 秒に丸められる
    taskListIds: [],                // 対象タスクリストID。空配列ならデフォルトリストのみ
    showCompleted: false,           // 完了済みタスクを表示するか
    maximumEntries: 15,             // 最大表示件数
    sortType: "dueDateAsc",         // dueDateAsc | dueDateDesc | listOrder | titleAsc | incompleteFirst

    // --- 表示 ---
    showListName: true,             // タスクリスト名を表示するか（複数リスト時のみ）
    showNotes: false,               // メモを表示するか
    notesMaxLength: 60,             // メモを表示する場合の最大文字数（超過分は省略）
    showDueDate: true,              // 期限を表示するか
    dateFormat: "M/D(ddd)",         // 期限の表示フォーマット（moment.js）
    useRelativeDates: true,         // 今日/明日/n日前を相対表記にするか
    fadeCompletedOut: true,         // 完了タスクをフェードさせるか（見た目のみ）
    highlightToday: true,           // 今日が期限のタスクを強調するか
    highlightOverdue: true,         // 期限切れのタスクを強調するか
    showEmptyMessage: true,         // タスクが0件のときにメッセージを表示するか
    wrapTitle: true,                // 長いタイトルを折り返すか（false なら1行省略）
    showIndentedSubtasks: true,     // サブタスクをインデント表示するか
    showItemCount: false,           // ヘッダーに「表示件数/全件数」を出すか

    // --- 認証ファイル（既定はモジュール直下） ---
    credentialsPath: "",            // 空なら <module>/credentials.json
    tokensPath: "",                 // 空なら <module>/tokens.json

    // --- その他 ---
    animationSpeed: 1000,           // DOM更新アニメーション(ms)
    debug: false                    // デバッグログの詳細出力
  },

  /* ---------------------------------------------------------------- *
   * ライフサイクル
   * ---------------------------------------------------------------- */

  getStyles () {
    return [
      this.file("MMM-GoogleTasks.css"),
      "font-awesome.css" // MagicMirror 同梱（js/vendor.js 定義済み）
    ];
  },

  getScripts () {
    return ["moment.js"];
  },

  getTranslations () {
    return {
      en: "translations/en.json",
      ja: "translations/ja.json"
    };
  },

  start () {
    Log.info(`Starting module: ${this.name}`);

    /** 直近に取得できたタスク一覧（一過性エラー時もこれを表示し続ける） */
    this.tasks = [];
    /** 表示中データのメタ情報 */
    this.meta = null;
    /** 初回データ受信前フラグ */
    this.loaded = false;
    /** 再認証が必要な状態か（true の間はバナーを表示し続ける） */
    this.needsReauth = false;
    /** 直近のエラー情報（一過性エラーは控えめに表示する） */
    this.lastError = null;
    /** サスペンド中フラグ */
    this.suspended = false;

    // 期限表示のロケール。モジュール個別指定が無ければミラー全体の言語設定に従う。
    const locale = this.config.language ||
      (typeof config !== "undefined" && config.language) ||
      "en";
    moment.locale(locale);

    // helper へ設定を送る。これによりバックエンド側の取得ループが開始される。
    this.sendSocketNotification("GT_CONFIG", {
      identifier: this.identifier,
      config: this.config
    });
  },

  /**
   * 他モジュール（MMM-Remote-Control 等）からの手動更新要求に対応する。
   */
  notificationReceived (notification, payload) {
    if (notification === "GOOGLE_TASKS_REFRESH") {
      // payload に identifier が指定されている場合は自分宛かを確認する
      if (payload && payload.identifier && payload.identifier !== this.identifier) return;
      this.sendSocketNotification("GT_REFRESH", { identifier: this.identifier });
    }
  },

  socketNotificationReceived (notification, payload) {
    // node_helper は全インスタンスへブロードキャストするため、自分宛かを必ず判定する
    if (!payload || payload.identifier !== this.identifier) return;

    switch (notification) {
      case "GT_DATA":
        this.handleData(payload);
        break;
      case "GT_ERROR":
        this.handleError(payload);
        break;
      default:
        break;
    }
  },

  /* ---------------------------------------------------------------- *
   * データ・エラー処理
   * ---------------------------------------------------------------- */

  handleData (payload) {
    this.tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
    this.meta = {
      totalCount: payload.totalCount || 0,
      listCount: payload.listCount || 0,
      lists: payload.lists || [],
      fetchedAt: payload.fetchedAt || Date.now()
    };
    this.loaded = true;
    // 取得成功したのでエラー状態を解除する（再認証済みの自動復帰を含む）
    this.needsReauth = false;
    this.lastError = null;

    if (this.config.debug) {
      Log.info(`${this.name}: received ${this.tasks.length} tasks`);
    }

    this.updateDom(this.config.animationSpeed);
  },

  handleError (payload) {
    this.lastError = payload;

    if (payload.needsReauth) {
      // 仕様 8章：再認証が必要な状態はバナーで明示する
      this.needsReauth = true;
      this.loaded = true;
      this.updateDom(this.config.animationSpeed);
      return;
    }

    // 一過性エラー：直近データがあるなら表示を消さず、そのまま維持する
    if (payload.transient && payload.hasCachedData) {
      if (this.config.debug) {
        Log.warn(`${this.name}: transient error, keeping cached data: ${payload.message}`);
      }
      // 「最終更新からの経過時間」表示を更新するため、軽くDOM更新する
      this.updateDom(0);
      return;
    }

    // キャッシュが無い状態でのエラーはメッセージを表示する
    this.loaded = true;
    this.updateDom(this.config.animationSpeed);
  },

  suspend () {
    this.suspended = true;
  },

  resume () {
    if (this.suspended) {
      this.suspended = false;
      // 非表示中に更新が走っていた可能性があるため、明示的に再取得する
      this.sendSocketNotification("GT_REFRESH", { identifier: this.identifier });
    }
  },

  /* ---------------------------------------------------------------- *
   * ヘッダー
   * ---------------------------------------------------------------- */

  getHeader () {
    let header = this.data.header || "";
    if (this.config.showItemCount && this.meta && this.tasks.length > 0) {
      const shown = this.tasks.length;
      const total = this.meta.totalCount;
      header += total > shown ? ` (${shown}/${total})` : ` (${total})`;
    }
    return header;
  },

  /* ---------------------------------------------------------------- *
   * DOM生成
   * ---------------------------------------------------------------- */

  getDom () {
    const wrapper = document.createElement("div");
    wrapper.className = "mmm-googletasks";

    // 1) 再認証が必要：他の情報より優先して警告を出す
    if (this.needsReauth) {
      wrapper.appendChild(this.createReauthBanner());
      // 直近データがあれば、警告の下に薄く表示し続ける（情報の完全消失を避ける）
      if (this.tasks.length > 0) {
        wrapper.appendChild(this.createTaskTable(true));
      }
      return wrapper;
    }

    // 2) 初回ロード前
    if (!this.loaded) {
      wrapper.appendChild(this.createMessage(this.translate("LOADING"), "dimmed light small"));
      return wrapper;
    }

    // 3) データが無く、エラーだけがある場合
    if (this.tasks.length === 0 && this.lastError) {
      wrapper.appendChild(this.createMessage(
        `${this.translate("ERROR_PREFIX")} ${this.lastError.message}`,
        "dimmed light small mmm-googletasks-error"
      ));
      return wrapper;
    }

    // 4) タスク0件
    if (this.tasks.length === 0) {
      if (this.config.showEmptyMessage) {
        wrapper.appendChild(this.createMessage(this.translate("NO_TASKS"), "dimmed light small"));
      }
      return wrapper;
    }

    // 5) 通常表示
    wrapper.appendChild(this.createTaskTable(false));

    // 一過性エラーが継続している場合は、控えめに注記する
    if (this.lastError && this.lastError.transient) {
      wrapper.appendChild(this.createStaleNotice());
    }

    return wrapper;
  },

  /**
   * メッセージ用の div を生成する。
   */
  createMessage (text, className) {
    const div = document.createElement("div");
    div.className = className;
    div.innerHTML = text;
    return div;
  },

  /**
   * 再認証要求バナー。
   * （参考：MMM-NowPlayingOnSpotify のトークン失効警告の思想）
   */
  createReauthBanner () {
    const banner = document.createElement("div");
    banner.className = "mmm-googletasks-reauth-banner";

    const icon = document.createElement("span");
    icon.className = "fa fa-exclamation-triangle mmm-googletasks-reauth-icon";
    banner.appendChild(icon);

    const textWrapper = document.createElement("span");
    textWrapper.className = "mmm-googletasks-reauth-text";

    const title = document.createElement("div");
    title.className = "mmm-googletasks-reauth-title bright";
    title.innerHTML = this.translate("REAUTH_REQUIRED");
    textWrapper.appendChild(title);

    const hint = document.createElement("div");
    hint.className = "mmm-googletasks-reauth-hint xsmall dimmed";
    hint.innerHTML = this.translate("REAUTH_HINT");
    textWrapper.appendChild(hint);

    if (this.config.debug && this.lastError && this.lastError.message) {
      const detail = document.createElement("div");
      detail.className = "mmm-googletasks-reauth-detail xsmall dimmed";
      detail.innerHTML = this.lastError.message;
      textWrapper.appendChild(detail);
    }

    banner.appendChild(textWrapper);
    return banner;
  },

  /**
   * 一過性エラー時の「最終更新時刻」注記。
   */
  createStaleNotice () {
    const notice = document.createElement("div");
    notice.className = "mmm-googletasks-stale xsmall dimmed";
    const since = this.meta && this.meta.fetchedAt
      ? moment(this.meta.fetchedAt).fromNow()
      : "";
    notice.innerHTML = this.translate("STALE_DATA", {
      fallback: `${this.translate("STALE_DATA")} ${since}`,
      time: since
    });
    return notice;
  },

  /**
   * タスク一覧テーブルを生成する。
   * @param {boolean} dimAll 全体を薄く表示するか（再認証バナー併記時）
   */
  createTaskTable (dimAll) {
    const table = document.createElement("table");
    table.className = "mmm-googletasks-table small";
    if (dimAll) table.classList.add("mmm-googletasks-outdated");

    // リスト名を出すのは「複数リストを表示している場合のみ」（仕様 6.3）
    const showListName = this.config.showListName &&
      this.meta && this.meta.listCount > 1;

    let previousListId = null;

    for (const task of this.tasks) {
      // リストが切り替わったタイミングで見出し行を挿入する
      if (showListName && task.listId !== previousListId) {
        table.appendChild(this.createListHeaderRow(task.listTitle));
        previousListId = task.listId;
      }
      table.appendChild(this.createTaskRow(task));
    }

    return table;
  },

  /**
   * タスクリスト名の見出し行。
   */
  createListHeaderRow (listTitle) {
    const row = document.createElement("tr");
    row.className = "mmm-googletasks-listheader";

    const cell = document.createElement("td");
    cell.colSpan = 3;
    cell.className = "mmm-googletasks-listheader-cell xsmall dimmed";
    cell.innerHTML = listTitle || this.translate("UNTITLED_LIST");
    row.appendChild(cell);

    return row;
  },

  /**
   * 1タスク分の行を生成する。
   */
  createTaskRow (task) {
    const row = document.createElement("tr");
    row.className = "mmm-googletasks-task";

    const completed = task.status === "completed";
    if (completed) {
      row.classList.add("mmm-googletasks-completed");
      if (this.config.fadeCompletedOut) row.classList.add("dimmed");
    }
    if (this.config.highlightOverdue && !completed && task.dueState === "overdue") {
      row.classList.add("mmm-googletasks-overdue");
    }
    if (this.config.highlightToday && !completed && task.dueState === "today") {
      row.classList.add("mmm-googletasks-today");
    }

    // --- チェックボックス列 ---
    const iconCell = document.createElement("td");
    iconCell.className = "mmm-googletasks-icon-cell";
    const icon = document.createElement("span");
    icon.className = completed
      ? "fa fa-check-square-o mmm-googletasks-icon"
      : "fa fa-square-o mmm-googletasks-icon";
    iconCell.appendChild(icon);
    row.appendChild(iconCell);

    // --- タイトル / メモ列 ---
    const titleCell = document.createElement("td");
    titleCell.className = "mmm-googletasks-title-cell";
    if (this.config.showIndentedSubtasks && task.parent) {
      titleCell.classList.add("mmm-googletasks-subtask");
    }

    const titleDiv = document.createElement("div");
    titleDiv.className = this.config.wrapTitle
      ? "mmm-googletasks-title"
      : "mmm-googletasks-title mmm-googletasks-ellipsis";
    titleDiv.textContent = task.title;
    titleCell.appendChild(titleDiv);

    if (this.config.showNotes && task.notes) {
      titleCell.appendChild(this.createNotesElement(task.notes));
    }
    row.appendChild(titleCell);

    // --- 期限列 ---
    const dueCell = document.createElement("td");
    dueCell.className = "mmm-googletasks-due-cell xsmall";
    if (this.config.showDueDate && task.dueDateKey) {
      dueCell.innerHTML = this.formatDue(task);
    }
    row.appendChild(dueCell);

    return row;
  },

  /**
   * メモ（notes）を1行に丸めて返す（仕様 6.3）。
   */
  createNotesElement (notes) {
    const div = document.createElement("div");
    div.className = "mmm-googletasks-notes xsmall dimmed mmm-googletasks-ellipsis";

    // 改行はスペースに畳んで1行に収める
    const oneLine = notes.replace(/\s+/g, " ").trim();
    const max = Number.isInteger(this.config.notesMaxLength) && this.config.notesMaxLength > 0
      ? this.config.notesMaxLength
      : 60;
    div.textContent = oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;

    return div;
  },

  /**
   * 期限の表示文字列を組み立てる。
   * 近い日付は相対表記（今日/明日/n日前）にして視認性を上げる。
   */
  formatDue (task) {
    const absolute = moment(task.dueDateKey, "YYYY-MM-DD").format(this.config.dateFormat);

    if (!this.config.useRelativeDates) return absolute;

    switch (task.dueState) {
      case "today":
        return this.translate("TODAY");
      case "tomorrow":
        return this.translate("TOMORROW");
      case "overdue": {
        const days = Math.abs(task.daysUntil);
        return this.translate("OVERDUE_DAYS", {
          fallback: `${absolute} (${days}d)`,
          days: String(days)
        });
      }
      default:
        return absolute;
    }
  }
});
