# MMM-GoogleTasks

A [MagicMirror²](https://magicmirror.builders/) module that shows your Google Tasks on the mirror
as a "what to do today" list (**read-only**).

Tasks are managed in the ordinary Google Tasks app (phone, desktop, Gmail sidebar). Whatever the
family adds or ticks off there shows up on the mirror automatically — no labels, tags or extra
conventions to maintain.

日本語のドキュメントは [README.ja.md](README.ja.md) を参照してください。

## Features

- Several task lists merged into one view, ordered by due date
- Emphasis by due date: **today** in yellow, **overdue** in red and bold
- Relative dates (`today`, `tomorrow`, `3 days late`)
- Subtasks indented under their parent
- Access tokens refreshed automatically, no user interaction needed
- A **re-authentication banner** on screen when the refresh token is no longer valid
- Transient errors (network hiccups and the like) **keep the last tasks on screen** instead of
  emptying it
- Only the read-only scope (`tasks.readonly`) is requested

## APIs used

| Item | Detail |
| --- | --- |
| API | [Google Tasks API v1](https://developers.google.com/tasks) |
| Auth | OAuth 2.0 (desktop app client) |
| Scope | `https://www.googleapis.com/auth/tasks.readonly` (read-only) |
| API key | Not needed. Uses an OAuth client ID / secret |
| Cost | Free |
| Quota | 50,000 requests per day per project (a 5-minute interval is about 290 requests a day) |

## Tested on

- MagicMirror² v2.37.0 (serverOnly mode, managed by pm2)
- Node.js 22.x
- Raspberry Pi 5 (server) + Raspberry Pi Zero 2 W (Chromium kiosk display)

## Installation

```bash
cd ~/MagicMirror/modules
git clone https://github.com/Ryuto-dev/MMM-GoogleTasks.git
cd MMM-GoogleTasks
npm install
```

## Setup

### 1. Google Cloud Console

1. Create a project in the [Google Cloud Console](https://console.cloud.google.com/)
2. **APIs & Services → Library**: search for "Google Tasks API" and **enable** it
3. **APIs & Services → OAuth consent screen**
   - User type: **External**
   - Add the scope `.../auth/tasks.readonly`
   - Add the Google account to show on the mirror as a **test user**
   - (Leaving the publishing status at "Testing" works, but the refresh token then expires after
     7 days. Publish the app for long-term use — see
     [Refresh token expiring after 7 days](#refresh-token-expiring-after-7-days))
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**
   - Application type: **Desktop app**
5. Download the client JSON, name it **`credentials.json`** and put it directly in the module
   directory (`~/MagicMirror/modules/MMM-GoogleTasks/credentials.json`)

### 2. First authentication (once)

Run this in the module directory:

```bash
cd ~/MagicMirror/modules/MMM-GoogleTasks
node setup/get-token.js
```

The script prints an authorisation URL. Open it in a browser, sign in and approve; `tokens.json`
is then written.

There are two ways to receive the authorisation code.

#### Method A: loopback (default)

For when a GUI browser runs on the same machine as the mirror server. The script starts a
temporary HTTP server and receives the code automatically.

```bash
node setup/get-token.js
# use another port
node setup/get-token.js --port 9000
```

#### Method B: paste manually (`--manual`)

**Use this when the Pi has no GUI browser, or when you want to authenticate in a browser on
another PC or phone.**

```bash
node setup/get-token.js --manual
```

1. Open the printed URL in a browser on your device and sign in / approve
2. The browser is then redirected to `http://localhost:8421/oauth2callback?code=...` and shows a
   "can't connect" error — **this is expected**
3. Copy the **whole URL from the address bar** and paste it into the terminal

When setup finishes, the available task lists and their IDs are printed, already formatted to
paste straight into `taskListIds` in `config.js`.

### 3. Look up task list IDs (optional)

```bash
node setup/list-tasklists.js

# also show the open tasks of each list
node setup/list-tasklists.js --tasks
```

### 4. Add it to config.js

Add the module to the `modules` array in `~/MagicMirror/config/config.js`.

```js
{
  module: "MMM-GoogleTasks",
  position: "top_right",
  header: "To do",
  config: {
    updateInterval: 5 * 60 * 1000,  // refresh interval (ms)
    taskListIds: [],                // empty = default list only
    showCompleted: false,           // show completed tasks
    showListName: true,             // show task list names (multiple lists)
    showNotes: false,               // show notes
    maximumEntries: 15,             // maximum number of entries
    fadeCompletedOut: true,         // fade completed tasks
    debug: false                    // verbose debug logging
  }
}
```

Restart MagicMirror.

```bash
pm2 restart MagicMirror   # adjust the service name to your setup
```

## Options

### Fetching

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `updateInterval` | Number | `300000` (5 min) | Polling interval (ms). **Minimum 60000**; smaller values are rounded up to the default |
| `taskListIds` | Array\<String\> | `[]` | Task list IDs to show. Empty means the default list (My Tasks) only. List titles are accepted too, as is `"@default"` |
| `showCompleted` | Boolean | `false` | Show completed tasks |
| `maximumEntries` | Number | `15` | Maximum entries, applied after merging and sorting all lists |
| `sortType` | String | `"dueDateAsc"` | Sort order, see below |

#### `sortType` values

| Value | Description |
| --- | --- |
| `dueDateAsc` | **Default.** Due date ascending (overdue first). Tasks without a due date go last, in list order |
| `dueDateDesc` | Due date descending. Tasks without a due date go last |
| `listOrder` | The order used by the Google Tasks app |
| `titleAsc` | Title ascending |
| `incompleteFirst` | Incomplete first, then by due date |

### Display

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `showListName` | Boolean | `true` | Show the task list name as a heading. **Only when several lists are shown** |
| `showNotes` | Boolean | `false` | Show notes; line breaks are collapsed into one line |
| `notesMaxLength` | Number | `60` | Maximum note length, truncated with `…` |
| `showDueDate` | Boolean | `true` | Show the due date |
| `dateFormat` | String | `"M/D(ddd)"` | Due date format (moment.js style) |
| `useRelativeDates` | Boolean | `true` | Show today / tomorrow / n days late instead of a date |
| `fadeCompletedOut` | Boolean | `true` | Fade completed tasks |
| `highlightToday` | Boolean | `true` | Highlight tasks due today |
| `highlightOverdue` | Boolean | `true` | Highlight overdue tasks |
| `showEmptyMessage` | Boolean | `true` | Show a message when there are no tasks |
| `wrapTitle` | Boolean | `true` | Wrap long titles (`false` = single line with an ellipsis) |
| `showIndentedSubtasks` | Boolean | `true` | Indent subtasks |
| `showItemCount` | Boolean | `false` | Add "shown / total" to the header |
| `animationSpeed` | Number | `1000` | DOM update animation (ms) |

### Credentials

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `credentialsPath` | String | `""` | Empty means `credentials.json` in the module directory. Relative paths are resolved against the module directory |
| `tokensPath` | String | `""` | Empty means `tokens.json` in the module directory. **Use this to show several accounts in separate instances** |

### Other

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `debug` | Boolean | `false` | Verbose debug logging |

## Examples

### Several task lists merged

```js
{
  module: "MMM-GoogleTasks",
  position: "top_right",
  header: "To do",
  config: {
    taskListIds: [
      "MTIzNDU2Nzg5MDEyMzQ1Njc4OTA",  // family
      "OTg3NjU0MzIxMDk4NzY1NDMyMTA"   // shopping
    ],
    showListName: true,
    maximumEntries: 20
  }
}
```

### With notes and completed tasks

```js
config: {
  showCompleted: true,
  fadeCompletedOut: true,
  sortType: "incompleteFirst",
  showNotes: true,
  notesMaxLength: 40
}
```

### Several Google accounts in separate instances

Give each instance its own `tokensPath`.

```js
// first: authenticate with "node setup/get-token.js -t tokens.dad.json"
{
  module: "MMM-GoogleTasks",
  position: "top_right",
  header: "Dad",
  config: { tokensPath: "tokens.dad.json" }
},
// second: authenticate with "node setup/get-token.js -t tokens.mom.json"
{
  module: "MMM-GoogleTasks",
  position: "top_right",
  header: "Mum",
  config: { tokensPath: "tokens.mom.json" }
}
```

## Manual refresh from another module

Send `GOOGLE_TASKS_REFRESH` to fetch immediately.

```js
this.sendNotification("GOOGLE_TASKS_REFRESH");

// target a single instance only
this.sendNotification("GOOGLE_TASKS_REFRESH", { identifier: "module_3_MMM-GoogleTasks" });
```

## Security notes

- **Never commit `credentials.json` or `tokens.json`.** They are already excluded by this
  repository's `.gitignore`.
- The module writes `tokens.json` with **permission 600** (owner read/write only). If you created
  or copied it by hand, run:

  ```bash
  chmod 600 tokens.json credentials.json
  ```

- The only scope requested is `tasks.readonly`: **the mirror can never add, change or delete a
  task.**
- A refresh token stays valid until it is revoked. To revoke access, remove the app from
  [Google Account → Connections](https://myaccount.google.com/connections).

## Troubleshooting

### The screen says "Google Tasks needs to be re-authorized"

("Googleタスクの再認証が必要です" in Japanese.) The refresh token has expired. Run:

```bash
cd ~/MagicMirror/modules/MMM-GoogleTasks
node setup/get-token.js
```

Replacing `tokens.json` recovers automatically on the next poll, **without restarting
MagicMirror**.

Common causes:

- the OAuth consent screen stayed in "Testing" for 7 days (see below)
- access was revoked from the Google account
- the account password was changed
- `tokens.json` is missing or broken

### Refresh token expiring after 7 days

When the OAuth consent screen is still in **"Testing"**, Google expires refresh tokens after
**7 days**. For long-term use do one of the following:

1. **Recommended:** in the Google Cloud Console's "OAuth consent screen", choose
   **"Publish app"** to move to production
   - A read-only scope such as `tasks.readonly` is not a sensitive scope, so no Google review is
     needed and publishing takes effect immediately
2. Re-run `node setup/get-token.js` every 7 days

### "refresh_token が取得できませんでした"

Google may not return a `refresh_token` when re-consenting to the same client. Remove the app's
access in [Google Account → Connections](https://myaccount.google.com/connections) and run the
script again.

### No tasks appear

```bash
# 1. check authentication and API access
node setup/list-tasklists.js --tasks

# 2. check the MagicMirror log
pm2 logs MagicMirror --nostream --lines 50 | grep GoogleTasks
```

With `debug: true` in `config.js` the log shows entry counts, the next fetch time and token
refreshes.

Checklist:

- is the **Google Tasks API enabled** in the Google Cloud Console?
- are the IDs in `taskListIds` correct (`node setup/list-tasklists.js` shows them)?
- do unfinished tasks actually exist (completed ones are hidden by default)?

### "ポートは既に使用されています" (port already in use)

```bash
node setup/get-token.js --port 9000
# or switch to the manual method
node setup/get-token.js --manual
```

## Architecture

```
MMM-GoogleTasks/
├── MMM-GoogleTasks.js        # frontend: DOM rendering, socketNotification handling
├── MMM-GoogleTasks.css       # styles
├── node_helper.js            # backend: API calls, token handling, polling
├── lib/
│   ├── tasks-util.js         # normalise / sort / filter / classify errors (pure, no I/O)
│   ├── token-store.js        # read and write credentials.json / tokens.json
│   └── google-client.js      # googleapis OAuth2 client and Tasks API calls
├── setup/
│   ├── get-token.js          # one-time authentication script
│   └── list-tasklists.js     # task list ID helper
├── test/                     # unit tests (node --test)
└── translations/
    ├── en.json
    └── ja.json
```

### socketNotification

| Direction | Notification | Payload | Description |
| --- | --- | --- | --- |
| front → helper | `GT_CONFIG` | `{ identifier, config }` | register the instance and start polling |
| front → helper | `GT_REFRESH` | `{ identifier }` | immediate manual refresh |
| helper → front | `GT_DATA` | `{ identifier, tasks, totalCount, listCount, lists, fetchedAt }` | task list on success |
| helper → front | `GT_ERROR` | `{ identifier, message, needsReauth, transient, code, httpStatus, hasCachedData }` | on error |

Only one `node_helper` instance exists per module type, so every payload carries an
`identifier` and the frontend checks whether a message is its own. That is what makes several
instances of the same module work.

### Error handling

| Situation | `needsReauth` | `transient` | On screen |
| --- | --- | --- | --- |
| refresh token expired (`invalid_grant`) | `true` | `false` | re-authentication banner, previous data kept faded |
| `tokens.json` missing | `true` | `false` | same as above |
| HTTP 401 / insufficient scope | `true` | `false` | same as above |
| network down / timeout | `false` | `true` | **keep the latest data**, with the last update time |
| rate limit / 5xx | `false` | `true` | same as above, retried with exponential backoff |
| unclassified error | `false` | `true` | fail safe, keep the display |

Transient errors are retried with exponential backoff starting at 30 seconds (up to
`updateInterval`). Even while re-authentication is needed, polling continues at least every
60 seconds, so dropping in a new `tokens.json` is enough to recover.

## Development

```bash
npm test     # unit tests (134, no network access)
npm run lint # syntax check of every script
```

## Out of scope for this version

Ideas for later:

- adding, editing and completing tasks on the mirror screen (touch support)
- webhook-based real-time updates (currently polling only)
- switching lists by weekday or time of day together with MMM-pages

## License

MIT — see [LICENSE](LICENSE).
