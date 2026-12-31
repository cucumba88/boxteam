/**
 * Transport layer: routes invoke() calls to Tauri commands in desktop mode,
 * or to the HTTP REST API in WEBGUI (browser) mode.
 */

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Origin of the web API (same-origin in WEBGUI mode). */
export const apiBase = "/api";

/** Bearer token key in localStorage (web mode only). */
const TOKEN_KEY = "boxteam_web_token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

/** What the account had last time (`personalSync`): goes with the session. */
export const SYNCED_KEY = "boxteam.synced.v1";

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(SYNCED_KEY);
}

/** FTP account of a request-server call; without one the backend uses the main. */
function onFtp(a: Record<string, unknown>, separator = "?"): string {
  return a.accountId == null ? "" : `${separator}account_id=${Number(a.accountId)}`;
}

// Command-name → [HTTP method, URL path] mapping for web mode
export const WEB_ROUTES: Record<
  string,
  | [string, string]
  | ((args: Record<string, unknown>) => [string, string, unknown?])
> = {
  has_config: ["GET", "/settings/has-config"],
  get_config: ["GET", "/settings"],
  save_config: ["PUT", "/settings"],
  change_password: (a) => [
    "PUT",
    "/auth/password",
    { current_password: a.currentPassword, new_password: a.newPassword },
  ],
  get_all_media: ["GET", "/media"],
  get_downloads: ["GET", "/downloads"],
  clear_completed: ["POST", "/downloads/clear-completed"],
  get_webgui_config: ["GET", "/webgui/config"],
  save_webgui_config: ["PUT", "/webgui/config"],
  test_smtp: ["POST", "/settings/smtp-test"],
  test_tmdb_key: (a) => ["POST", "/settings/tmdb-test", { api_key: a.apiKey }],
  test_omdb_key: (a) => ["POST", "/settings/omdb-test", { api_key: a.apiKey }],
  test_tvdb_key: (a) => ["POST", "/settings/tvdb-test", { api_key: a.apiKey }],
  test_emby_connection: (a) => [
    "POST",
    "/settings/emby-test",
    { url: a.url, secret: a.apiKey },
  ],
  test_plex_connection: (a) => [
    "POST",
    "/settings/plex-test",
    { url: a.url, secret: a.token },
  ],
  ftp_list_root_dirs_preview: (a) => [
    "POST",
    "/ftp/root-dirs",
    {
      host: a.host,
      port: a.port,
      user: a.user,
      pass: a.pass,
      tls: a.tls,
      tls_accept_invalid_certs: a.tlsAcceptInvalidCerts,
      root: a.root,
      account_id: a.accountId ?? null,
    },
  ],
  refresh_all_ratings: ["POST", "/ratings/refresh"],
  // Dynamic paths:
  queue_download: (a) => [
    "POST",
    "/downloads",
    {
      account_id: a.accountId ?? null,
      ftp_path: a.ftp_path ?? a.ftpPath,
      filename: a.filename,
      media_title: a.media_title ?? a.mediaTitle ?? null,
      replace_existing: a.replace_existing ?? a.replaceExisting ?? false,
    },
  ],
  cancel_download: (a) => ["POST", `/downloads/${a.id}/cancel`],
  pause_download: (a) => ["POST", `/downloads/${a.id}/pause`],
  delete_download: (a) => ["DELETE", `/downloads/${a.id}`],
  retry_download: (a) => ["POST", `/downloads/${a.id}/retry`],
  // Upload queue (the desktop app's queue, steered from the web GUI it serves)
  get_uploads: ["GET", "/uploads"],
  cancel_upload: (a) => ["POST", `/uploads/${a.id}/cancel`],
  pause_upload: (a) => ["POST", `/uploads/${a.id}/pause`],
  resume_upload: (a) => ["POST", `/uploads/${a.id}/resume`],
  retry_upload: (a) => ["POST", `/uploads/${a.id}/retry`],
  delete_upload: (a) => [
    "DELETE",
    `/uploads/${a.id}?delete_remote=${a.deleteRemote === false ? "false" : "true"}`,
  ],
  pause_all_uploads: ["POST", "/uploads/pause-all"],
  resume_all_uploads: ["POST", "/uploads/resume-all"],
  reorder_uploads: (a) => ["PUT", "/uploads/order", { ids: a.ids }],
  set_upload_queue_mode: (a) => ["PUT", "/uploads/queue-mode", { enabled: a.enabled }],
  retry_group_uploads: (a) => ["POST", "/uploads/retry-group", { group_id: a.groupId }],
  retry_all_failed_uploads: ["POST", "/uploads/retry-failed"],
  clear_completed_uploads: ["POST", "/uploads/clear-completed"],
  set_max_concurrent: (a) => ["PUT", "/downloads/concurrency", { max: a.max }],
  start_indexing: ["POST", "/indexing/start"],
  get_indexing_status: ["GET", "/indexing/status"],
  rematch_all: ["POST", "/indexing/rematch"],
  refresh_all_metadata: ["POST", "/indexing/refresh-metadata"],
  refresh_watch_providers: ["POST", "/indexing/refresh-watch-providers"],
  clear_item_metadata: (a) => ["DELETE", `/media/${a.id}/metadata`],
  get_media_overview: (a) => ["GET", `/media/${a.id}/overview`],
  clear_all_metadata: ["POST", "/media/clear-all-metadata"],
  reset_library: ["POST", "/maintenance/reset-library"],
  factory_reset: ["POST", "/maintenance/factory-reset"],
  check_media_badges: (a) => ["POST", "/media/badges", { items: a.items }],
  apply_tmdb_match: (a) => [
    "PUT",
    `/media/${a.itemId}/match`,
    { tmdb_id: a.tmdbId, media_type: a.mediaType },
  ],
  search_tmdb: (a) => [
    "POST",
    "/tmdb/search",
    { query: a.query, media_type: a.mediaType, year: a.year },
  ],
  get_watchlist: ["GET", "/watchlist"],
  add_to_watchlist: (a) => [
    "POST",
    "/watchlist",
    {
      tmdb_id: a.tmdbId,
      tmdb_type: a.tmdbType,
      title: a.title,
      title_en: a.titleEn,
      poster: a.poster,
      overview: a.overview,
      overview_en: a.overviewEn,
      release_date: a.releaseDate,
      year: a.year,
      scope: a.scope,
      auto_download: a.autoDownload,
      profile_id: a.profileId,
    },
  ],
  remove_from_watchlist: (a) => ["DELETE", `/watchlist/${a.id}`],
  update_watchlist_item: (a) => [
    "PUT",
    `/watchlist/${a.id}`,
    { scope: a.scope, auto_download: a.autoDownload, profile_id: a.profileId },
  ],
  check_watchlist_item: (a) => ["GET", `/watchlist/check/${a.tmdbId}`],
  get_watchlist_coverage: (a) => ["GET", `/watchlist/${a.tmdbId}/coverage`],
  get_tv_seasons: (a) => ["GET", `/watchlist/${a.tmdbId}/seasons`],
  get_discover_providers: ["GET", "/discover/providers"],
  get_recommendations: (a) => [
    "GET",
    `/discover/recommendations?media_type=${encodeURIComponent(String(a.mediaType))}&extra=${encodeURIComponent(String(a.extra))}${a.provider != null ? `&provider=${encodeURIComponent(String(a.provider))}` : ""}`,
  ],
  get_discover: (a) => [
    "GET",
    `/discover?kind=${encodeURIComponent(String(a.kind))}&media_type=${encodeURIComponent(String(a.mediaType))}${a.provider != null ? `&provider=${encodeURIComponent(String(a.provider))}` : ""}`,
  ],
  get_title_credits: (a) => ["GET", `/people/credits?media_type=${encodeURIComponent(String(a.mediaType))}&tmdb_id=${Number(a.tmdbId)}`],
  search_people: (a) => ["GET", `/people?query=${encodeURIComponent(String(a.query))}&section=${encodeURIComponent(String(a.section ?? ""))}`],
  get_person: (a) => ["GET", `/people/${Number(a.id)}`],
  get_trailer: (a) => [
    "GET",
    `/trailer?media_type=${encodeURIComponent(String(a.mediaType))}&tmdb_id=${encodeURIComponent(String(a.tmdbId))}&language=${encodeURIComponent(String(a.language))}`,
  ],
  get_quality_profiles: ["GET", "/quality-profiles"],
  create_quality_profile: (a) => [
    "POST",
    "/quality-profiles",
    {
      name: a.name,
      min_resolution: a.minResolution,
      preferred_resolution: a.preferredResolution,
      prefer_hdr: a.preferHdr,
      preferred_codecs: a.preferredCodecs,
      preferred_audio_codecs: a.preferredAudioCodecs,
      preferred_release_types: a.preferredReleaseTypes,
      min_size_gb: a.minSizeGb,
      max_size_gb: a.maxSizeGb,
      allow_upgrades: a.allowUpgrades,
    },
  ],
  update_quality_profile: (a) => [
    "PUT",
    `/quality-profiles/${a.id}`,
    {
      name: a.name,
      min_resolution: a.minResolution,
      preferred_resolution: a.preferredResolution,
      prefer_hdr: a.preferHdr,
      preferred_codecs: a.preferredCodecs,
      preferred_audio_codecs: a.preferredAudioCodecs,
      preferred_release_types: a.preferredReleaseTypes,
      min_size_gb: a.minSizeGb,
      max_size_gb: a.maxSizeGb,
      allow_upgrades: a.allowUpgrades,
    },
  ],
  delete_quality_profile: (a) => ["DELETE", `/quality-profiles/${a.id}`],
  // Personal Telegram subscription
  get_telegram_sub: ["GET", "/notifications/subscription"],
  link_telegram_bot: (a) => [
    "POST",
    "/notifications/subscription/link",
    { bot_token: a.botToken },
  ],
  update_telegram_sub: (a) => [
    "PUT",
    "/notifications/subscription",
    { notify_new_content: a.notifyNewContent, notify_downloads: a.notifyDownloads },
  ],
  revoke_telegram_sub: ["DELETE", "/notifications/subscription"],
  // Request server (Settings → Cuentas FTP, Peticiones tab)
  test_peticiones_server: (a) => ["POST", "/peticiones/test", { url: a.url }],
  list_peticiones_accounts: ["GET", "/peticiones/accounts"],
  get_peticiones_status: (a) => ["GET", `/peticiones/account${onFtp(a)}`],
  connect_peticiones: (a) => [
    "POST",
    `/peticiones/account${onFtp(a)}`,
    { username: a.username, password: a.password },
  ],
  get_peticiones_login_options: (a) => ["GET", `/peticiones/login${onFtp(a)}`],
  start_peticiones_telegram: (a) => ["POST", `/peticiones/login/telegram${onFtp(a)}`],
  poll_peticiones_telegram: (a) => ["POST", `/peticiones/login/telegram/poll${onFtp(a)}`],
  get_peticiones_profile: (a) => ["GET", `/peticiones/profile${onFtp(a)}`],
  link_peticiones_telegram: (a) => ["POST", `/peticiones/telegram${onFtp(a)}`],
  disconnect_peticiones: (a) => ["DELETE", `/peticiones/account${onFtp(a)}`],
  list_peticiones: (a) => [
    "GET",
    `/peticiones?filter=${encodeURIComponent(String(a.filter))}&sort=${encodeURIComponent(String(a.sort ?? "votes"))}${onFtp(a, "&")}`,
  ],
  ask_peticion: (a) => [
    "POST",
    `/peticiones${onFtp(a)}`,
    { media_type: a.mediaType, tmdb_id: a.tmdbId, season: a.season, quality: a.quality ?? null, note: a.note ?? null },
  ],
  unvote_peticion: (a) => ["DELETE", `/peticiones/${a.id}/vote${onFtp(a)}`],
  set_peticion_status: (a) => [
    "POST",
    `/peticiones/${a.id}/status${onFtp(a)}`,
    { status: a.status, reason: a.reason },
  ],
  set_peticion_note: (a) => ["POST", `/peticiones/${a.id}/note${onFtp(a)}`, { note: a.note }],
  // Users who ask through an admin's account (no Telegram of their own)
  list_peticion_permissions: ["GET", "/peticiones/permissions"],
  set_peticion_permission: (a) => ["PUT", `/users/${a.userId}/peticiones`, { mode: a.mode }],
  list_waiting_peticiones: ["GET", "/peticiones/waiting"],
  answer_waiting_peticion: (a) => ["POST", `/peticiones/waiting/${a.id}`, { approve: a.approve, reason: a.reason }],
  // The bell
  get_notices: ["GET", "/notices"],
  mark_notices_read: (a) => ["POST", "/notices/read", { id: a.id ?? null }],
  delete_notices: (a) => ["POST", "/notices/delete", { id: a.id ?? null, up_to: a.upTo ?? null }],
  // Push notifications of this browser (there are none in the desktop app)
  get_push: ["GET", "/push"],
  push_on: (a) => ["POST", "/push", { endpoint: a.endpoint, p256dh: a.p256dh, auth: a.auth, language: a.language, welcome: a.welcome }],
  push_off: (a) => ["POST", "/push/off", { endpoint: a.endpoint }],
  set_push_topic: (a) => ["PUT", "/push/topics", { topic: a.topic, enabled: a.enabled }],
  set_notice_topic: (a) => ["PUT", "/notices/topics", { topic: a.topic, enabled: a.enabled }],
  get_plex_account: ["GET", "/plex"],
  start_plex_login: ["POST", "/plex/login"],
  poll_plex_login: ["POST", "/plex/login/poll"],
  disconnect_plex: ["DELETE", "/plex"],
  set_plex_options: (a) => ["PUT", "/plex", {
    mode: a.mode,
    account_id: a.accountId ?? null,
    quality: a.quality,
    auto_download: a.autoDownload ?? null,
    profile_id: a.profileId ?? null,
  }],
  list_plex_titles: ["GET", "/plex/titles"],
  answer_plex_title: (a) => ["POST", "/plex/titles/answer", { id: a.id ?? null }],
  get_lists: (a) => ["GET", `/lists${onFtp(a)}`],
  get_list: (a) => ["GET", `/lists/${a.id}${onFtp(a)}`],
  create_list: (a) => ["POST", `/lists${onFtp(a)}`, { name: a.name, until: a.until }],
  edit_list: (a) => ["PUT", `/lists/${a.id}${onFtp(a)}`, { name: a.name, until: a.until }],
  delete_list: (a) => ["DELETE", `/lists/${a.id}${onFtp(a)}`],
  add_to_list: (a) => ["POST", `/lists/${a.id}/items${onFtp(a)}`, { media_type: a.mediaType, tmdb_id: a.tmdbId }],
  remove_from_list: (a) => ["DELETE", `/lists/${a.id}/items/${a.item}${onFtp(a)}`],
  vote_in_list: (a) => [a.yes ? "POST" : "DELETE", `/lists/${a.id}/items/${a.item}/vote${onFtp(a)}`],
  share_list: (a) => ["POST", `/lists/${a.id}/share${onFtp(a)}`],
  get_download_stats: ["GET", "/stats/downloads"],
  get_group_stats: (a) => ["GET", `/stats/group${onFtp(a)}`],
  set_stats_named: (a) => ["PUT", `/stats/named${onFtp(a)}`, { named: a.named }],
  get_personal: ["GET", "/personal"],
  set_personal: (a) => ["PUT", "/personal", a.values],
  get_stats_share: ["GET", "/stats/share"],
  set_stats_share: (a) => ["PUT", "/stats/share", { enabled: a.enabled }],
  plex_missing_season: (a) => ["GET", `/plex/missing-season/${a.tmdbId}`],
  list_peticion_autodl: ["GET", "/peticiones/autodl"],
  set_peticion_autodl: (a) => [
    "PUT",
    `/peticiones/${a.id}/autodl${onFtp(a)}`,
    { media_type: a.mediaType, tmdb_id: a.tmdbId, season: a.season ?? null, title: a.title, enabled: a.enabled, profile_id: a.profileId ?? null },
  ],
  // Announcement channel (Settings → Avisos → Canal de anuncios)
  check_telegram_setup: (a) => [
    "POST",
    "/telegram/setup-check",
    { token: a.token, chat_id: a.chatId, account_id: a.accountId ?? null },
  ],
  detect_telegram_chat: (a) => ["POST", "/telegram/detect-chat", { token: a.token, account_id: a.accountId ?? null }],
  test_telegram: (a) => [
    "POST",
    "/telegram/test",
    { token: a.token, chat_id: a.chatId, account_id: a.accountId ?? null },
  ],
  test_telegram_upload_sample: (a) => [
    "POST",
    "/telegram/test-sample",
    { token: a.token, chat_id: a.chatId, account_id: a.accountId ?? null },
  ],
  get_ftp_permissions: (a) => ["GET", `/ftp/permissions?account_id=${a.accountId}`],
  list_ftp_accounts: ["GET", "/ftp/accounts/names"],
  get_ftp_accounts: ["GET", "/ftp/accounts"],
  save_ftp_account: (a) => ["PUT", "/ftp/accounts", a.account],
  delete_ftp_account: (a) => ["DELETE", `/ftp/accounts/${a.id}`],
  test_ftp_connection: (a) => [
    "POST",
    "/ftp/test",
    {
      host: a.host,
      port: a.port,
      user: a.user,
      pass: a.pass,
      tls: a.tls,
      tls_accept_invalid_certs: a.tlsAcceptInvalidCerts,
    },
  ],
};

export async function call<T>(
  command: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<T>(command, args);
  }
  // Web mode: look up route
  const route = WEB_ROUTES[command];
  if (!route)
    throw new Error(`[transport] No web route for command "${command}"`);

  let method: string;
  let path: string;
  let body: unknown = undefined;

  if (typeof route === "function") {
    const result = route(args);
    [method, path, body] = result;
  } else {
    [method, path] = route;
    // For PUT/POST, pass the first VALUE in args as body (e.g., save_config passes {config: ...})
    const values = Object.values(args);
    if ((method === "PUT" || method === "POST") && values.length === 1) {
      body = values[0];
    }
  }

  const token = getToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).catch((e: unknown) => {
    console.error(`[transport] ${command}:`, e);
    throw new Error(unreachableText());
  });

  if (!response.ok) {
    const err: { error?: string } | null = await response.json().catch(() => null);
    throw new Error(err?.error ?? failedText(response.status));
  }

  const text = await response.text();
  return text ? (JSON.parse(text) as T) : (undefined as T);
}

// What the browser says ("Failed to fetch", "Internal Server Error") is
// English and no use to a person. Library keeps <html lang> up to date.
const inEnglish = () => document.documentElement.lang === "en";

function unreachableText(): string {
  return inEnglish()
    ? "Can't reach BoxTeam. Check your connection and try again."
    : "No hay conexión con BoxTeam. Comprueba tu conexión y vuelve a intentarlo.";
}

function failedText(status: number): string {
  return inEnglish()
    ? `The server could not answer (error ${status}). Try again in a moment.`
    : `El servidor no ha podido responder (error ${status}). Vuelve a intentarlo en un momento.`;
}

/**
 * Opens a WebSocket connection to the server's event stream (`/api/ws`).
 * The token is passed as a query parameter since browsers cannot set custom
 * headers on WebSocket connections.
 *
 * Returns a cleanup function that closes the socket.
 * Automatically reconnects on unexpected close (with a 3-second delay).
 * `onReconnect` runs when a reconnect succeeds: events sent while the socket
 * was down are lost, so the caller should catch up.
 */
export function connectWs(
  onEvent: (event: string, payload: unknown) => void,
  onReconnect?: () => void,
): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let everOpened = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  function connect() {
    if (stopped) return;
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const token = getToken() ?? "";
    const url = `${protocol}//${window.location.host}/api/ws?token=${encodeURIComponent(token)}`;

    ws = new WebSocket(url);

    ws.onopen = () => {
      if (everOpened) onReconnect?.();
      everOpened = true;
    };

    ws.onmessage = (e) => {
      try {
        const { event, payload } = JSON.parse(e.data as string) as {
          event: string;
          payload: unknown;
        };
        onEvent(event, payload);
      } catch {
        // malformed message — ignore
      }
    };

    ws.onclose = () => {
      if (!stopped) {
        reconnectTimer = setTimeout(connect, 3000);
      }
    };

    ws.onerror = () => {
      ws?.close();
    };
  }

  connect();

  return () => {
    stopped = true;
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    ws?.close();
  };
}

