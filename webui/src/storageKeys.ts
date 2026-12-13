/**
 * Centralized registry of all localStorage keys used across the webui application.
 */
export const STORAGE_KEYS = {
  SHOW_CONSOLE: 'show_console',
  AUTO_CONTINUE: 'auto_continue',
  EDITOR_ZOOM: 'editor_zoom',
  // Desktop and tablet editor: the title bar folded away, as "Hide the menus" does in Google Docs.
  EDITOR_TITLE_BAR_HIDDEN_V1: 'el-sbobinator.editor-title-bar-hidden.v1',
  HAS_SESSIONS_V1: 'el-sbobinator.has_sessions.v1',
  EDITOR_SESSIONS_V1: 'el-sbobinator.editor-sessions.v1',
  QUEUE_V1: 'el-sbobinator.queue.v1',
  NOTIFICATIONS_V1: 'el-sbobinator.notifications.v1',
  THEME_V1: 'el-sbobinator.theme.v1',
  // Older builds kept the last version seen here, to announce updates: only cleared now.
  LAST_SEEN_APP_VERSION_V1: 'el-sbobinator.last-seen-app-version.v1',
  // How many runs have shown the "open the console" hint, or "done" once it is retired.
  CONSOLE_HINT_V1: 'el-sbobinator.console-hint.v1',
  // Web build only: Gemini keys (one per line) and model, kept in this browser.
  WEB_GEMINI_KEYS_V1: 'el-sbobinator.web.gemini-keys.v1',
  // v1: read once by loadWebModel (webSettings.ts), moved to v3, then removed. A retired model
  // saved in either (2.5 Flash) resolves to its successor.
  WEB_MODEL_V1: 'el-sbobinator.web.model.v1',
  // v2: read once by loadWebModel, moved to v3, then removed. It held 3.6 Flash for nearly everyone,
  // because saving Settings wrote the default too, so that value moves to Hydrogen, the new default.
  WEB_MODEL_V2: 'el-sbobinator.web.model.v2',
  WEB_MODEL_V3: 'el-sbobinator.web.model.v3',
  // Older builds kept here the models the main key lacked, for the automatic model switch that is
  // gone: no longer read or written.
  WEB_UNAVAILABLE_MODELS_V1: 'el-sbobinator.web.unavailable-models.v1',
  // When this browser last downloaded a backup of its sbobine (ISO date).
  WEB_LAST_BACKUP_V1: 'el-sbobinator.web.last-backup.v1',
  // Set once the "data stay in this browser" notice has been shown after the first sbobina.
  WEB_STORAGE_NOTICE_V1: 'el-sbobinator.web.storage-notice.v1',
  // What each Gemini key can still do today (apiUsage.ts): hashes and masked keys only.
  WEB_API_USAGE_V1: 'el-sbobinator.web.api-usage.v1',
  // M0 archive: copied once into IndexedDB by the M2 upgrade, then removed.
  WEB_M0_SESSIONS_V1: 'el-sbobinator.web.m0-sessions.v1',
  // Drive sync (drive/auth.ts): the connected account's email in localStorage. The token key is
  // only cleared now: the token stays in memory, renewed by the site's server.
  WEB_DRIVE_TOKEN_V1: 'el-sbobinator.web.drive-token.v1',
  WEB_DRIVE_ACCOUNT_V1: 'el-sbobinator.web.drive-account.v1',
  // Set by "Disconnetti" until the server confirms it cleared the login cookie (auth.ts): while it
  // stays, the cookie's login is never used and the disconnect is retried.
  WEB_DRIVE_DISCONNECT_PENDING_V1: 'el-sbobinator.web.drive-disconnect-pending.v1',
  WEB_STORAGE_CHOICE_V1: 'el-sbobinator.web.storage-choice.v1',
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];
