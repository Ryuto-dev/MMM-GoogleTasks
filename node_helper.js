/* MMM-GoogleTasks - node_helper.js
 *
 * バックエンド：Google Tasks API との通信、OAuth トークン管理、ポーリング。
 *
 * 設計方針（既存モジュール MMM-HomePowerMonitor_forPanasonic の型を踏襲）:
 *  - node_helper はモジュール種別ごとに 1 インスタンスしか生成されない。
 *    そのため、フロント側の各インスタンスを identifier で管理し、
 *    タイマー・設定・キャッシュをインスタンス単位で保持する。
 *  - socketNotification の payload には必ず identifier を含め、
 *    フロント側で自分宛かどうかを判定させる。
 *
 * MIT Licensed.
 */

const path = require("node:path");
const NodeHelper = require("node_helper");
const Log = require("logger");

const tasksUtil = require("./lib/tasks-util");
const googleClient = require("./lib/google-client");

/** フロントとやり取りする socketNotification 名（仕様 8章） */
const NOTIFICATION = {
  CONFIG: "GT_CONFIG",
  REFRESH: "GT_REFRESH",
  DATA: "GT_DATA",
  ERROR: "GT_ERROR"
};

/** 一過性エラー時の短縮リトライ間隔の下限・上限（指数バックオフ） */
const RETRY_MIN_MS = 30 * 1000;
const RETRY_MAX_MS = 10 * 60 * 1000;

module.exports = NodeHelper.create({

  requiresVersion: "2.15.0",

  start () {
    Log.info(`Starting node helper for: ${this.name}`);

    /**
     * インスタンス管理テーブル。
     * key: フロントの this.identifier
     * value: { config, timer, retryCount, lastPayload, fetching }
     */
    this.instances = new Map();

    /**
     * OAuth2 クライアントはアカウント単位で共有できる。
     * tokens.json のパス単位でキャッシュする。
     */
    this.authClients = new Map();
  },

  stop () {
    Log.info(`Stopping node helper for: ${this.name}`);
    for (const instance of this.instances.values()) {
      if (instance.timer) clearTimeout(instance.timer);
    }
    this.instances.clear();
    this.authClients.clear();
  },

  /* ---------------------------------------------------------------- *
   * socket 受信
   * ---------------------------------------------------------------- */

  socketNotificationReceived (notification, payload) {
    if (!payload || typeof payload.identifier !== "string") {
      Log.warn(`${this.name}: identifier を含まない通知を受信しました: ${notification}`);
      return;
    }

    switch (notification) {
      case NOTIFICATION.CONFIG:
        this.registerInstance(payload.identifier, payload.config);
        break;

      case NOTIFICATION.REFRESH:
        // 手動更新（他モジュールからの通知や MMM-Remote-Control 経由）
        this.fetchTasks(payload.identifier, { immediate: true });
        break;

      default:
        break;
    }
  },

  /* ---------------------------------------------------------------- *
   * インスタンス登録・スケジューリング
   * ---------------------------------------------------------------- */

  /**
   * フロントから届いた設定を登録し、初回取得とポーリングを開始する。
   * 同じ identifier から再送された場合（ミラーのリロード等）はタイマーを張り替える。
   */
  registerInstance (identifier, config) {
    const existing = this.instances.get(identifier);
    if (existing && existing.timer) {
      clearTimeout(existing.timer);
      existing.timer = null;
    }

    const normalizedConfig = this.normalizeConfig(config);

    this.instances.set(identifier, {
      config: normalizedConfig,
      timer: null,
      retryCount: 0,
      // 直近成功時のデータを保持し、一過性エラー時に表示を維持する（仕様 8章）
      lastPayload: existing ? existing.lastPayload : null,
      fetching: false
    });

    this.debugLog(normalizedConfig, `instance registered: ${identifier}`, {
      updateInterval: normalizedConfig.updateInterval,
      taskListIds: normalizedConfig.taskListIds,
      tokensPath: normalizedConfig.tokensPath
    });

    // 既にキャッシュがあれば即座に返し、画面の空白時間を減らす
    if (existing && existing.lastPayload) {
      this.sendSocketNotification(NOTIFICATION.DATA, existing.lastPayload);
    }

    this.fetchTasks(identifier, { immediate: true });
  },

  /**
   * 設定値を検証・補完する。
   * config.js の記述ミスで helper が落ちないよう、ここで安全な値に丸める。
   */
  normalizeConfig (config) {
    const c = { ...(config || {}) };

    const interval = Number(c.updateInterval);
    // Google Tasks API のクォータに配慮し、下限 60 秒を設ける
    c.updateInterval = Number.isFinite(interval) && interval >= 60000
      ? interval
      : 5 * 60 * 1000;

    c.taskListIds = Array.isArray(c.taskListIds) ? c.taskListIds : [];
    c.showCompleted = c.showCompleted === true;
    c.debug = c.debug === true;

    const max = Number(c.maximumEntries);
    c.maximumEntries = Number.isInteger(max) && max > 0 ? max : 15;

    if (!tasksUtil.AVAILABLE_SORT_TYPES.includes(c.sortType)) {
      if (c.sortType) {
        Log.warn(
          `${this.name}: 未知の sortType "${c.sortType}" が指定されました。` +
          `dueDateAsc を使用します。指定可能な値: ${tasksUtil.AVAILABLE_SORT_TYPES.join(", ")}`
        );
      }
      c.sortType = "dueDateAsc";
    }

    // トークン・資格情報のパス。既定はモジュール直下。
    c.credentialsPath = this.resolvePath(c.credentialsPath, "credentials.json");
    c.tokensPath = this.resolvePath(c.tokensPath, "tokens.json");

    return c;
  },

  /**
   * 設定で与えられたパスを絶対パスに解決する。
   * 相対パスはモジュールディレクトリ基準として扱う。
   */
  resolvePath (configuredPath, defaultFileName) {
    if (typeof configuredPath === "string" && configuredPath.trim() !== "") {
      const p = configuredPath.trim();
      return path.isAbsolute(p) ? p : path.resolve(this.path, p);
    }
    return path.resolve(this.path, defaultFileName);
  },

  /**
   * 次回取得をスケジュールする。
   * @param {string} identifier
   * @param {number} delay ミリ秒
   */
  scheduleNextFetch (identifier, delay) {
    const instance = this.instances.get(identifier);
    if (!instance) return;

    if (instance.timer) clearTimeout(instance.timer);
    instance.timer = setTimeout(() => {
      instance.timer = null;
      this.fetchTasks(identifier);
    }, delay);

    this.debugLog(instance.config, `next fetch for ${identifier} in ${Math.round(delay / 1000)}s`);
  },

  /* ---------------------------------------------------------------- *
   * 認証クライアント
   * ---------------------------------------------------------------- */

  /**
   * 認証済みクライアントを取得する（tokens.json のパス単位でキャッシュ）。
   * 生成に失敗した場合はキャッシュせず、毎回再試行できるようにする。
   */
  getAuthClient (config) {
    const cacheKey = `${config.credentialsPath}::${config.tokensPath}`;
    if (this.authClients.has(cacheKey)) {
      return this.authClients.get(cacheKey);
    }

    const client = googleClient.createAuthorizedClient({
      credentialsPath: config.credentialsPath,
      tokensPath: config.tokensPath,
      onTokensRefreshed: (tokens, err) => {
        if (err) {
          Log.error(`${this.name}: 更新後トークンの保存に失敗しました: ${err.message}`);
        } else {
          this.debugLog(config, "access token refreshed and persisted", {
            expiry_date: tokens && tokens.expiry_date
          });
        }
      }
    });

    this.authClients.set(cacheKey, client);
    return client;
  },

  /**
   * 認証エラー後にクライアントキャッシュを破棄する。
   * tokens.json を差し替えて再認証した際、再起動なしで復帰できるようにするため。
   */
  invalidateAuthClient (config) {
    const cacheKey = `${config.credentialsPath}::${config.tokensPath}`;
    this.authClients.delete(cacheKey);
  },

  /* ---------------------------------------------------------------- *
   * データ取得
   * ---------------------------------------------------------------- */

  /**
   * Google Tasks からタスクを取得し、フロントへ送信する。
   * @param {string} identifier
   * @param {{immediate?: boolean}} [options]
   */
  async fetchTasks (identifier, options = {}) {
    const instance = this.instances.get(identifier);
    if (!instance) return;

    // 前回の取得が終わっていない場合は重複実行しない（低速回線での多重リクエスト防止）
    if (instance.fetching) {
      this.debugLog(instance.config, `fetch skipped (already running): ${identifier}`);
      return;
    }
    instance.fetching = true;

    const config = instance.config;

    try {
      const auth = this.getAuthClient(config);
      const { results, unknownIds } = await googleClient.fetchAllTasks(auth, config);

      if (unknownIds.length > 0) {
        Log.warn(
          `${this.name}: config.taskListIds に存在しないタスクリストが指定されています: ` +
          `${unknownIds.join(", ")} (無視して続行します。` +
          "`node setup/list-tasklists.js` で正しいIDを確認できます)"
        );
      }

      const display = tasksUtil.buildDisplayTasks(results, config, new Date(Date.now()));

      const payload = {
        identifier,
        tasks: display.tasks,
        totalCount: display.totalCount,
        listCount: display.listCount,
        lists: results.map((r) => ({ id: r.list.id, title: r.list.title })),
        unknownListIds: unknownIds,
        fetchedAt: Date.now()
      };

      instance.lastPayload = payload;
      instance.retryCount = 0;

      this.debugLog(config, `fetched ${display.tasks.length}/${display.totalCount} tasks for ${identifier}`);
      this.sendSocketNotification(NOTIFICATION.DATA, payload);

      this.scheduleNextFetch(identifier, config.updateInterval);
    } catch (err) {
      this.handleFetchError(identifier, err);
    } finally {
      instance.fetching = false;
    }
  },

  /**
   * 取得エラーを分類してフロントへ通知し、次回リトライを組む（仕様 8章）。
   */
  handleFetchError (identifier, err) {
    const instance = this.instances.get(identifier);
    if (!instance) return;

    const config = instance.config;
    const classified = tasksUtil.classifyError(err);

    if (classified.needsReauth) {
      // 認証をやり直せば復帰できるよう、クライアントキャッシュを破棄する
      this.invalidateAuthClient(config);
      Log.error(
        `${this.name}: 再認証が必要です (${classified.code || "unknown"}): ${classified.message}\n` +
        "  → モジュールディレクトリで `node setup/get-token.js` を実行してください。"
      );
    } else {
      Log.warn(
        `${this.name}: タスク取得に失敗しました (${classified.code || "unknown"}): ${classified.message}` +
        `${classified.transient ? " [一過性エラーとして直近データを表示継続]" : ""}`
      );
    }

    if (config.debug && err && err.stack) {
      Log.debug(`${this.name}: ${err.stack}`);
    }

    this.sendSocketNotification(NOTIFICATION.ERROR, {
      identifier,
      message: classified.message,
      needsReauth: classified.needsReauth,
      transient: classified.transient,
      code: classified.code,
      httpStatus: classified.httpStatus,
      // 一過性エラー時、フロントが直近データを保持し続けてよいかの判断材料
      hasCachedData: instance.lastPayload !== null,
      failedAt: Date.now()
    });

    // 次回リトライ間隔の決定
    instance.retryCount += 1;

    if (classified.needsReauth) {
      // 再認証待ちの間、無駄なAPI呼び出しを繰り返さない。
      // ただし運用者が tokens.json を置き換えたら自動復帰したいので、
      // 通常間隔（最低1分）でのポーリングは継続する。
      this.scheduleNextFetch(identifier, Math.max(config.updateInterval, 60000));
      return;
    }

    // 一過性エラーは指数バックオフで短めに再試行する
    const backoff = Math.min(
      RETRY_MIN_MS * Math.pow(2, instance.retryCount - 1),
      RETRY_MAX_MS
    );
    this.scheduleNextFetch(identifier, Math.min(backoff, config.updateInterval));
  },

  /* ---------------------------------------------------------------- *
   * ログ
   * ---------------------------------------------------------------- */

  debugLog (config, message, extra) {
    if (!config || config.debug !== true) return;
    if (extra !== undefined) {
      Log.info(`${this.name} [debug]: ${message} ${JSON.stringify(extra)}`);
    } else {
      Log.info(`${this.name} [debug]: ${message}`);
    }
  }
});

// テスト・他スクリプトからの参照用
module.exports.NOTIFICATION = NOTIFICATION;
