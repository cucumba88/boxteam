use rusqlite::{params, Connection, OptionalExtension, Result as SqlResult};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use chrono::Datelike;
use crate::accounts::{FtpAccount, MAIN_ACCOUNT};

const DEFAULT_FTP_ROOT: &str = "/";
/// Row of the main FTP account. Its connection lives in `app_config`.
const INSERT_MAIN_ACCOUNT_SQL: &str =
    "INSERT OR IGNORE INTO ftp_accounts (id, name, color, count_peticiones, notify_telegram, allow_uploads)
     VALUES (1, 'Principal', 'violet', 1, 1, 1);";
/// `app_config` key: account uploads go to by default.
const DEFAULT_ACCOUNT_KEY: &str = "ftp_default_account";
const DEFAULT_FOLDER_TYPES: &str =
    r#"{"Documentales 4K 2160p - HD 1080p":"documentary","P-Peticiones":"mixed","Peliculas BDRemux 1080p":"movie","Peliculas BDrip 1080p X264":"movie","Peliculas BDrip 1080p X265":"movie","Peliculas UHDRemux 2160p":"movie","Peliculas WEB DL Micro 1080p":"movie","Peliculas WEB DL-UHDRip 2160p":"movie","Peliculas y Series mas antiguas":"mixed","Series 4K 2160p":"tv","Series HD 1080p":"tv"}"#;
const LEGACY_FOLDER_TYPES: &str =
    r#"{"Peliculas":"movie","Series":"tv","Documentales":"documentary","Movies":"movie","TV Shows":"tv","Documentaries":"documentary"}"#;
const REMOVED_FOLDER_TYPE_KEYS: &[&str] = &[
    "Peliculas",
    "Series",
    "Documentales",
    "Movies",
    "Documentaries",
    "TV Shows",
    "Series HD 1080p X265",
];
const DEFAULT_WEBGUI_HOST: &str = "0.0.0.0";
const DEFAULT_WEBGUI_PORT: u16 = 47860;
const DEFAULT_SMTP_PORT: u16 = 587;
const SESSION_EXPIRY_DAYS: i64 = 7;
const INVITE_EXPIRY_DAYS: i64 = 7;
const OTP_EXPIRY_MINUTES: i64 = 5;
const OTP_MAX_ATTEMPTS: i64 = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub ftp_host: String,
    pub ftp_port: u16,
    pub ftp_user: String,
    pub ftp_pass: String,
    pub ftp_root: String,
    /// Explicit FTPS (AUTH TLS). false = plain FTP (the historic behaviour).
    #[serde(default)]
    pub ftp_tls: bool,
    /// Accept self-signed / invalid certificates when `ftp_tls` is on.
    #[serde(default)]
    pub ftp_tls_accept_invalid_certs: bool,
    pub tmdb_api_key: String,
    pub default_language: String,
    pub download_folder: String,
    pub folder_types: String, // JSON: {"Movies": "movie", "TV Shows": "tv"}
    pub max_concurrent_downloads: u8,
    #[serde(default)]
    pub emby_url: String,
    #[serde(default)]
    pub emby_api_key: String,
    #[serde(default)]
    pub plex_url: String,
    #[serde(default)]
    pub plex_token: String,
    #[serde(default)]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub updater_endpoint: String,
    #[serde(default)]
    pub updater_pubkey: String,
    #[serde(default)]
    pub movie_destination: String,       // "" = use download_folder/Movies
    #[serde(default)]
    pub classic_destination: String,     // "" = same folder as films
    #[serde(default)]
    pub classic_tv_destination: String,  // "" = same folder as series
    #[serde(default)]
    pub tv_destination: String,          // "" = use download_folder/TV Shows
    #[serde(default)]
    pub documentary_destination: String, // "" = use download_folder/Documentaries
    #[serde(default = "default_alphabetical_subfolders")]
    pub alphabetical_subfolders: bool,   // default true
    #[serde(default)]
    pub genre_destinations: String,      // JSON: GenreDestRule[]
    #[serde(default = "default_close_to_tray")]
    pub close_to_tray: bool,             // default true
    #[serde(default)]
    pub telegram_bot_token: String,      // "" = disabled
    #[serde(default)]
    pub telegram_chat_id: String,        // "" = disabled
    /// Upload announcements of 4K files get a "4K ULTRA HD" band above the
    /// poster (see `poster_badge`). Default true.
    #[serde(default = "default_telegram_mark_4k")]
    pub telegram_mark_4k: bool,
    /// The last episode of a season gets a second Telegram message, the
    /// season finale card (see `finale_card`). Default true.
    #[serde(default = "default_telegram_season_finale")]
    pub telegram_season_finale: bool,
    /// An upload someone had asked for gets a second Telegram message, the
    /// fulfilled request card (see `request_card`). Default true.
    #[serde(default = "default_telegram_request_done")]
    pub telegram_request_done: bool,
    #[serde(default)]
    pub omdb_api_key: String,            // "" = IMDb ratings disabled
    #[serde(default)]
    pub tvdb_api_key: String,            // "" = TVDB ratings disabled
    #[serde(default = "default_rating_source_order")]
    pub rating_source_order: String,     // CSV like "imdb,tmdb,tvdb"
    /// Request server ("peticiones") base URL. "" = feature off.
    #[serde(default)]
    pub peticiones_url: String,
}

pub fn default_rating_source_order() -> String {
    "tmdb,imdb,tvdb".to_string()
}

fn default_alphabetical_subfolders() -> bool {
    true
}

fn default_close_to_tray() -> bool {
    true
}

fn default_telegram_mark_4k() -> bool {
    true
}

fn default_telegram_request_done() -> bool {
    true
}

fn default_telegram_season_finale() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WebGuiConfig {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub exposed_port: Option<u16>,
    pub app_url: String,
    pub otp_enabled: bool,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_tls_mode: String, // "starttls" (587) or "tls" (465)
    pub smtp_user: String,
    pub smtp_pass: String,
    pub smtp_from: String,
    pub pwa_name: String,
    pub pwa_short_name: String,
    pub pwa_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebUser {
    pub id: i64,
    pub email: String,
    pub role: String,
    pub is_active: bool,
    pub created_at: String,
}

/// A user's link to a request server. `token` is that server's session
/// token: never serialise it to the frontend.
#[derive(Debug, Clone)]
pub struct PeticionesAccount {
    pub server_url: String,
    pub username: String,
    pub role: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramSub {
    pub user_id: i64,
    pub telegram_bot_token: String,
    pub telegram_chat_id: String,
    pub notify_new_content: bool,
    pub notify_downloads: bool,
    pub created_at: String,
}

/// Parse the genres column (TEXT, holds a JSON array of TMDB genre IDs) and
/// emit it as a real JSON array — saving the client from re-parsing a string
/// inside a string on every render of the Library grid (~3 800 items × every
/// indexing event = the most-hit `JSON.parse` in the app).
///
/// Asymmetric: `serialize_with` only. `MediaItem` is never deserialised from
/// the wire (all API handlers return it; none accept it as input).
fn serialize_genres<S: serde::Serializer>(
    raw: &Option<String>,
    s: S,
) -> Result<S::Ok, S::Error> {
    let parsed: Option<Vec<i64>> = raw
        .as_deref()
        .and_then(|r| serde_json::from_str::<Vec<i64>>(r).ok());
    parsed.serialize(s)
}

fn serialize_countries<S: serde::Serializer>(raw: &Option<String>, s: S) -> Result<S::Ok, S::Error> {
    raw.as_deref().and_then(|r| serde_json::from_str::<crate::watch::CountryMap>(r).ok()).serialize(s)
}

/// A matched library row of another account (see [`Db::metadata_twins`]).
#[derive(Debug, Clone)]
pub struct MetadataTwin {
    pub id: i64,
    pub tmdb_id: i64,
    pub imdb_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaItem {
    pub id: i64,
    /// FTP account the file is on.
    pub account_id: i64,
    pub ftp_path: String,
    pub filename: String,
    pub size_bytes: Option<i64>,
    pub title: Option<String>,
    pub year: Option<i64>,
    pub season: Option<i64>,
    pub episode: Option<i64>,
    pub episode_end: Option<i64>,
    pub resolution: Option<String>,
    pub codec: Option<String>,
    pub audio_codec: Option<String>,
    pub languages: Option<String>,
    pub hdr: Option<String>,
    pub release_type: Option<String>,
    pub release_group: Option<String>,
    /// "x265" / "x264" from the file name.
    pub video_encoder: Option<String>,
    /// Bit depth from the file name (10, 12); None for 8-bit / unknown.
    pub bit_depth: Option<i64>,
    pub media_type: Option<String>,
    pub tmdb_id: Option<i64>,
    pub imdb_id: Option<String>,
    pub tmdb_type: Option<String>,
    pub tmdb_title: Option<String>,
    pub tmdb_title_en: Option<String>,
    pub tmdb_year: Option<String>,
    pub tmdb_release_date: Option<String>,
    pub tmdb_overview: Option<String>,
    pub tmdb_overview_en: Option<String>,
    pub tmdb_poster: Option<String>,
    pub tmdb_poster_en: Option<String>,
    pub tmdb_rating: Option<f64>,
    #[serde(serialize_with = "serialize_genres")]
    pub tmdb_genres: Option<String>,
    #[serde(serialize_with = "serialize_genres")]
    pub tmdb_watch_providers: Option<String>,
    /// Their countries, by provider id. None on rows from before they were
    /// looked at: then the platforms are Spain's.
    #[serde(serialize_with = "serialize_countries")]
    pub tmdb_watch_countries: Option<String>,
    pub indexed_at: Option<String>,
    pub metadata_at: Option<String>,
    #[serde(skip_serializing)]
    pub manual_match: Option<i64>,
    pub imdb_rating: Option<f64>,
    pub imdb_votes: Option<i64>,
    pub tvdb_id: Option<i64>,
    pub tvdb_rating: Option<f64>,
    pub ratings_fetched_at: Option<String>,
}

/// `app_config` keys that survive a factory reset (and don't count as setup).
/// Static SQL: no user input is interpolated.
const PRESERVED_ON_FACTORY_RESET_SQL: &str =
    "key IN ('bootstrap_complete', 'last_app_version', 'last_update_backup_path') \
     OR key LIKE 'webgui\\_%' ESCAPE '\\'";

/// Request-server ("peticiones") link per user (0 = desktop) and FTP account:
/// it holds the server's session token, never the password. And the requests
/// marked to download by themselves once the title shows up on the FTP, keyed
/// on the request server's id; the TMDB id, type and season are copied so the
/// post-indexing trigger matches files without asking the request server.
const PETICIONES_TABLES_SQL: &str = "
    CREATE TABLE IF NOT EXISTS peticiones_accounts (
        user_id     INTEGER NOT NULL,
        account_id  INTEGER NOT NULL DEFAULT 1,
        server_url  TEXT    NOT NULL,
        username    TEXT    NOT NULL,
        role        TEXT    NOT NULL DEFAULT 'user',
        token       TEXT    NOT NULL,
        created_at  TEXT    NOT NULL,
        PRIMARY KEY (user_id, account_id)
    );
    CREATE TABLE IF NOT EXISTS peticion_autodl (
        account_id  INTEGER NOT NULL DEFAULT 1,
        peticion_id INTEGER NOT NULL,
        tmdb_id     INTEGER NOT NULL,
        tmdb_type   TEXT    NOT NULL,
        season      INTEGER,
        title       TEXT    NOT NULL,
        profile_id  INTEGER NOT NULL DEFAULT 1,
        added_at    TEXT    NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (account_id, peticion_id)
    );";

/// Tables holding web access, parents first. Kept from the running database
/// when a backup is restored from the web interface. Static names: they are
/// interpolated into SQL, so never build this from input.
const WEB_ACCESS_TABLES: [&str; 21] = [
    "web_users",
    "web_sessions",
    "web_otp_challenges",
    "web_invites",
    "telegram_subscriptions",
    "telegram_verify_tokens",
    "peticiones_accounts",
    "peticion_permissions",
    "household_asks",
    "notices",
    "notice_off",
    "notice_cursors",
    "plex_accounts",
    "plex_titles",
    "download_log",
    "stats_share",
    "personal_settings",
    "push_key",
    "push_subscriptions",
    "push_sent",
    "push_topics",
];

/// Live login material stripped from a downloaded backup.
const WEB_LOGIN_TABLES: [&str; 8] = [
    "web_sessions",
    "web_otp_challenges",
    "web_invites",
    "telegram_verify_tokens",
    "peticiones_accounts",
    "plex_accounts",
    "push_key",
    "push_subscriptions",
];

/// Rows copied out of one table, with their column names.
struct TableRows {
    table: &'static str,
    columns: Vec<String>,
    rows: Vec<Vec<rusqlite::types::Value>>,
}

impl TableRows {
    fn restore(&self, conn: &Connection) -> Result<(), String> {
        if self.rows.is_empty() {
            return Ok(());
        }
        // Column names come from this database's own schema, never from input.
        let columns = self
            .columns
            .iter()
            .map(|c| format!("\"{}\"", c.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(", ");
        let placeholders = (1..=self.columns.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!("INSERT INTO {} ({columns}) VALUES ({placeholders})", self.table);
        let mut stmt = conn.prepare(&sql).map_err(|e| format!("restore {}: {e}", self.table))?;
        for row in &self.rows {
            stmt.execute(rusqlite::params_from_iter(row.iter()))
                .map_err(|e| format!("restore {}: {e}", self.table))?;
        }
        Ok(())
    }
}

fn snapshot_rows(
    conn: &Connection,
    table: &'static str,
    filter: &str,
) -> Result<TableRows, String> {
    let mut stmt = conn
        .prepare(&format!("SELECT * FROM {table}{filter}"))
        .map_err(|e| format!("snapshot {table}: {e}"))?;
    let columns: Vec<String> = stmt.column_names().map(|c| c.to_string()).collect();
    let width = columns.len();
    let rows = stmt
        .query_map([], |row| {
            (0..width)
                .map(|i| row.get::<_, rusqlite::types::Value>(i))
                .collect::<SqlResult<Vec<_>>>()
        })
        .map_err(|e| format!("snapshot {table}: {e}"))?
        .collect::<SqlResult<Vec<_>>>()
        .map_err(|e| format!("snapshot {table}: {e}"))?;
    Ok(TableRows { table, columns, rows })
}

/// Data folder name under the OS data dir (was `oscata-tauri` before the
/// BoxTeam rename — see `Db::migrate_legacy_dir`).
pub const DATA_DIR_NAME: &str = "boxteam";
const LEGACY_DATA_DIR_NAME: &str = "oscata-tauri";
/// Marker file that enables portable mode next to the executable.
pub const PORTABLE_MARKER: &str = ".boxteam-portable";
const LEGACY_PORTABLE_MARKER: &str = ".oscata-portable";

/// True when the RFC 3339 timestamp `raw` is less than `window` before `now`.
pub(crate) fn checked_within(
    raw: Option<&str>,
    window: chrono::Duration,
    now: chrono::DateTime<chrono::Utc>,
) -> bool {
    raw.and_then(|v| chrono::DateTime::parse_from_rfc3339(v).ok())
        .map(|t| now - t.with_timezone(&chrono::Utc) < window)
        .unwrap_or(false)
}

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
    data_dir: std::path::PathBuf,
    is_portable: bool,
}

pub struct UpsertMediaResult {
    pub id: i64,
    pub needs_metadata: bool,
    pub is_new: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppliedMigration {
    pub id: String,
    pub applied_at: String,
}

/// Shape of `src-tauri/resources/watch_providers.json` — a build-time snapshot
/// of `{tmdb_id, type, providers}` mappings used to pre-fill the new
/// `tmdb_watch_providers` column on existing installs without depending on
/// TMDB being reachable at boot. Bumping `version` triggers a re-run of the
/// bundle migration on already-upgraded installs.
#[derive(Debug, Deserialize)]
struct WatchProvidersBundle {
    version: u32,
    #[allow(dead_code)]
    region: String,
    #[allow(dead_code)]
    generated_at: String,
    entries: Vec<WatchProvidersBundleEntry>,
}

#[derive(Debug, Deserialize)]
struct WatchProvidersBundleEntry {
    tmdb_id: i64,
    #[serde(rename = "type")]
    tmdb_type: String,
    providers: Vec<i64>,
}

// ── Quality profiles ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QualityProfile {
    pub id: i64,
    pub name: String,
    pub min_resolution: Option<String>,       // "720P" | "1080P" | "2160P" | null
    pub preferred_resolution: Option<String>, // target resolution
    pub prefer_hdr: bool,
    pub preferred_codecs: String,             // JSON array e.g. '["HEVC","AVC"]'
    pub preferred_audio_codecs: String,       // JSON array
    pub preferred_release_types: String,      // JSON array
    pub min_size_gb: Option<f64>,
    pub max_size_gb: Option<f64>,
    pub is_builtin: bool,
    pub created_at: String,
    /// Whether a better release replaces a copy already downloaded.
    pub allow_upgrades: bool,
}

// ── Watchlist ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchlistItem {
    pub id: i64,
    pub user_id: i64,
    pub tmdb_id: i64,
    pub tmdb_type: String,
    pub title: String,
    pub title_en: Option<String>,
    pub poster: Option<String>,
    pub overview: Option<String>,
    pub overview_en: Option<String>,
    pub status: Option<String>,
    pub release_date: Option<String>,
    pub year: Option<i64>,
    pub latest_season: Option<i64>,
    pub next_episode_date: Option<String>,
    pub scope: String,
    pub auto_download: i64,
    pub profile_id: i64,  // references quality_profiles.id; 1 = "Any" (default)
    pub added_at: String,
    pub library_count: i64,
    pub library_status: String,  // "pending" | "available"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchlistCoverageItem {
    pub season: Option<i64>,
    pub episode: Option<i64>,
    pub filename: String,
    pub resolution: Option<String>,
    pub ftp_path: String,
    /// `true` only when this file was explicitly transferred via the download queue (status = Done).
    /// `false` for files that were discovered via FTP index scan but not downloaded through BoxTeam.
    pub downloaded: bool,
}

/// A request (Peticiones) marked to download by itself.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PeticionAutodl {
    /// FTP account whose request server has the request.
    pub account_id: i64,
    pub peticion_id: i64,
    pub profile_id: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatchlistAutoItem {
    pub account_id: i64,
    pub ftp_path: String,
    pub filename: String,
    pub tmdb_id: i64,
    pub media_type: Option<String>,
    pub tmdb_genres: Option<String>,
    pub media_title: Option<String>,
    pub resolution: Option<String>,
    pub release_type: Option<String>,
    pub hdr: Option<String>,
    pub codec: Option<String>,
    pub audio_codec: Option<String>,
    pub size_bytes: Option<i64>,
    pub profile_id: i64,  // from watchlist.profile_id
    pub season: Option<i64>,
    pub episode: Option<i64>,
    pub ftp_relative_path: Option<String>,
    /// `watchlist.scope`: "all" or "latest".
    pub scope: String,
    /// `watchlist.latest_season` as stored when the title was added.
    pub latest_season: Option<i64>,
}

/// A release the auto-download has already fetched.
#[derive(Debug, Clone, PartialEq)]
pub struct WatchlistGrab {
    pub ftp_path: String,
    pub filename: String,
}

/// Whether a parsed file name is this film (no season or episode) or episode,
/// also inside a file with several episodes.
fn is_release_of(p: &crate::parser::ParsedMedia, season: Option<i64>, episode: Option<i64>) -> bool {
    p.season.map(i64::from) == season
        && match (episode, p.episode) {
            (None, None) => true,
            (Some(e), Some(first)) => {
                (i64::from(first)..=i64::from(p.episode_end.unwrap_or(first))).contains(&e)
            }
            _ => false,
        }
}

/// SQL predicate (aliases `m` = media_items, `w` = watchlist) that keeps a
/// media row only when its TMDB type agrees with the watchlist entry. TMDB
/// movie and TV ids are separate namespaces, so joining on `tmdb_id` alone
/// let a watched show match (and auto-download) a movie sharing its id.
/// Rows whose type is unknown or not movie/tv (e.g. legacy "documentary")
/// still match, as before.
pub(crate) const WATCHLIST_TYPE_MATCH: &str = "(COALESCE(NULLIF(m.tmdb_type, ''), m.media_type) IS NULL
        OR COALESCE(NULLIF(m.tmdb_type, ''), m.media_type) NOT IN ('movie', 'tv')
        OR COALESCE(NULLIF(m.tmdb_type, ''), m.media_type) = w.tmdb_type)";

/// For watchlist entries with `scope = "latest"`, drops candidates from any
/// season older than the newest one known (the larger of the season stored
/// on the watchlist row and the newest season indexed for that title).
/// Candidates without a season number (movies, unparsed packs) are kept.
pub fn retain_latest_season_candidates(items: Vec<WatchlistAutoItem>) -> Vec<WatchlistAutoItem> {
    let mut newest: std::collections::HashMap<i64, i64> = std::collections::HashMap::new();
    for it in items.iter().filter(|i| i.scope == "latest") {
        let best = it.season.max(it.latest_season);
        if let Some(b) = best {
            let e = newest.entry(it.tmdb_id).or_insert(b);
            if b > *e {
                *e = b;
            }
        }
    }
    items
        .into_iter()
        .filter(|it| {
            if it.scope != "latest" {
                return true;
            }
            match (it.season, newest.get(&it.tmdb_id)) {
                (Some(s), Some(&n)) => s >= n,
                _ => true,
            }
        })
        .collect()
}


impl Db {
    /// The connection, for slices that keep their own tables (notices.rs).
    /// Never hold it across an `.await`.
    pub(crate) fn conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.conn.lock().map_err(|e| e.to_string())
    }

    fn default_folder_types() -> String {
        DEFAULT_FOLDER_TYPES.to_string()
    }

    /// Strip only the legacy keys that are no longer valid folder names; the
    /// stored config is otherwise authoritative. We deliberately do NOT merge
    /// `DEFAULT_FOLDER_TYPES` in here — once the user has saved a config, their
    /// choices win, including folders they intentionally left unmapped. Defaults
    /// are only used to seed a fresh install (see `normalized_folder_types`).
    fn sanitized_folder_types(raw: &str) -> String {
        let parsed = serde_json::from_str::<std::collections::HashMap<String, String>>(raw)
            .unwrap_or_default();
        let sanitized = parsed
            .into_iter()
            .filter(|(key, _)| !REMOVED_FOLDER_TYPE_KEYS.contains(&key.as_str()))
            .collect::<std::collections::HashMap<_, _>>();
        serde_json::to_string(&sanitized).unwrap_or_else(|_| Self::default_folder_types())
    }

    fn normalized_folder_types(value: Option<String>) -> String {
        match value {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() || trimmed == "{}" || trimmed == LEGACY_FOLDER_TYPES {
                    Self::default_folder_types()
                } else {
                    Self::sanitized_folder_types(&raw)
                }
            }
            None => Self::default_folder_types(),
        }
    }

    fn repair_future_indexed_timestamps(conn: &Connection) {
        let now = chrono::Utc::now();
        let future_threshold = now + chrono::Duration::days(1);

        let mut stmt = match conn.prepare(
            "SELECT id, indexed_at FROM media_items WHERE indexed_at IS NOT NULL",
        ) {
            Ok(stmt) => stmt,
            Err(_) => return,
        };

        let rows = match stmt.query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        }) {
            Ok(rows) => rows,
            Err(_) => return,
        };

        let mut updates: Vec<(i64, String)> = Vec::new();
        for row in rows.flatten() {
            let (id, indexed_at) = row;
            let parsed = match chrono::DateTime::parse_from_rfc3339(&indexed_at) {
                Ok(value) => value.with_timezone(&chrono::Utc),
                Err(_) => continue,
            };

            if parsed > future_threshold {
                let normalized = if let Some(value) = parsed.with_year(parsed.year() - 1) {
                    value
                } else {
                    parsed - chrono::Duration::days(365)
                };
                updates.push((id, normalized.to_rfc3339()));
            }
        }

        let mut update_stmt = match conn.prepare("UPDATE media_items SET indexed_at = ?1 WHERE id = ?2") {
            Ok(stmt) => stmt,
            Err(_) => return,
        };

        for (id, normalized) in updates {
            update_stmt.execute(params![normalized, id]).ok();
        }
    }

    // ── Path resolution ──────────────────────────────────────────────────────

    /// The fixed system-level data dir — used to find bootstrap.json regardless
    /// of any custom location configured there.
    ///
    /// On a normal Linux desktop session this resolves to
    /// `$XDG_DATA_HOME/boxteam` or `~/.local/share/boxteam` (migrated from the
    /// legacy `oscata-tauri` folder on first boot after the rename). The
    /// previous code silently fell back to the current working directory if
    /// `dirs_next` couldn't resolve a data dir (e.g., `$HOME` unset, which can
    /// happen under systemd services, some AppImage launchers, or Snap/Flatpak
    /// confinement). The CWD fallback wrote `library.db` into wherever the
    /// user happened to launch from — often unwritable — and the wizard would
    /// die with a confusing SQLite error several steps later.
    ///
    /// We still return *some* PathBuf so the rest of the boot sequence can
    /// continue, but we log a loud warning so the user can see what happened
    /// in the terminal / journald.
    fn default_data_dir() -> std::path::PathBuf {
        if let Some(d) = dirs_next::data_dir() {
            return Self::migrate_legacy_dir(&d.join(LEGACY_DATA_DIR_NAME), d.join(DATA_DIR_NAME));
        }
        eprintln!(
            "[boxteam] WARNING: could not resolve a user data directory \
             (dirs_next::data_dir() returned None — is $HOME set?). \
             Falling back to ./boxteam-data which may not be writable."
        );
        std::path::PathBuf::from("./boxteam-data")
    }

    /// One-shot migration from the pre-rename ("Oscata") data folder.
    ///
    /// If `new` doesn't exist yet but `legacy` does, rename `legacy` → `new`
    /// so the library, bootstrap.json and backups carry over untouched. If
    /// the rename fails (cross-device, permissions…) keep using `legacy` so
    /// the user never boots into an empty library.
    fn migrate_legacy_dir(
        legacy: &std::path::Path,
        new: std::path::PathBuf,
    ) -> std::path::PathBuf {
        if new.exists() || !legacy.exists() {
            return new;
        }
        match std::fs::rename(legacy, &new) {
            Ok(()) => {
                println!(
                    "[boxteam] migrated data dir {} -> {}",
                    legacy.display(),
                    new.display()
                );
                new
            }
            Err(e) => {
                eprintln!(
                    "[boxteam] WARNING: could not rename legacy data dir {} -> {}: {}. \
                     Keeping the legacy location.",
                    legacy.display(),
                    new.display(),
                    e
                );
                legacy.to_path_buf()
            }
        }
    }

    /// Detect portable mode: look for `.boxteam-portable` (or the legacy
    /// `.oscata-portable`) next to the executable.
    /// On macOS the binary lives inside `Foo.app/Contents/MacOS/` so we walk up
    /// three levels to reach the folder that contains the `.app` bundle.
    fn detect_portable() -> Option<std::path::PathBuf> {
        let exe = std::env::current_exe().ok()?;
        let exe_dir = exe.parent()?;

        // On macOS bundles: Contents/MacOS → Contents → .app → parent folder
        let candidates: Vec<std::path::PathBuf> = if exe_dir.ends_with("Contents/MacOS") {
            vec![
                exe_dir.to_path_buf(),
                exe_dir.parent().map(|p| p.to_path_buf()).unwrap_or_default(),
                exe_dir.parent().and_then(|p| p.parent()).map(|p| p.to_path_buf()).unwrap_or_default(),
                exe_dir.parent().and_then(|p| p.parent()).and_then(|p| p.parent()).map(|p| p.to_path_buf()).unwrap_or_default(),
            ]
        } else {
            vec![exe_dir.to_path_buf()]
        };

        for candidate in candidates {
            if candidate.join(PORTABLE_MARKER).exists()
                || candidate.join(LEGACY_PORTABLE_MARKER).exists()
            {
                return Some(Self::migrate_legacy_dir(
                    &candidate.join("oscata-data"),
                    candidate.join("boxteam-data"),
                ));
            }
        }
        None
    }

    /// Read a custom db dir from bootstrap.json stored in the default location.
    fn read_bootstrap() -> Option<std::path::PathBuf> {
        let bootstrap = Self::default_data_dir().join("bootstrap.json");
        let content = std::fs::read_to_string(&bootstrap).ok()?;
        let val: serde_json::Value = serde_json::from_str(&content).ok()?;
        let dir = val.get("db_dir")?.as_str()?;
        if dir.is_empty() { return None; }
        Some(std::path::PathBuf::from(dir))
    }

    /// Write (or delete when `None`) the custom db dir to bootstrap.json.
    ///
    /// Returns `Err` if the bootstrap file can't be written — historically
    /// this was `.ok()`'d, which let the wizard think `init_db_path`
    /// succeeded even when nothing was persisted. The next launch then went
    /// back to the default dir and the user thought their choice was ignored.
    pub fn write_bootstrap(dir: Option<&std::path::Path>) -> Result<(), String> {
        let default_dir = Self::default_data_dir();
        let bootstrap = default_dir.join("bootstrap.json");
        std::fs::create_dir_all(&default_dir).map_err(|e| {
            format!(
                "Cannot create app data directory {}: {}",
                default_dir.display(),
                e
            )
        })?;
        match dir {
            Some(d) => {
                let json = serde_json::json!({ "db_dir": d.to_string_lossy() });
                std::fs::write(&bootstrap, json.to_string()).map_err(|e| {
                    format!("Cannot write {}: {}", bootstrap.display(), e)
                })?;
            }
            None => {
                if bootstrap.exists() {
                    std::fs::remove_file(&bootstrap).map_err(|e| {
                        format!("Cannot remove {}: {}", bootstrap.display(), e)
                    })?;
                }
            }
        }
        Ok(())
    }

    /// Resolve the effective data directory using the priority chain:
    /// 1. Portable marker next to exe (takes precedence over everything)
    /// 2. bootstrap.json custom path
    /// 3. Default system location
    fn resolve_data_dir() -> (std::path::PathBuf, bool) {
        if let Some(portable_dir) = Self::detect_portable() {
            return (portable_dir, true);
        }
        if let Some(custom_dir) = Self::read_bootstrap() {
            return (custom_dir, false);
        }
        (Self::default_data_dir(), false)
    }

    /// Whether `media_items` still has the one-account layout, where a path
    /// was unique in the whole library.
    fn has_single_account_media(conn: &Connection) -> SqlResult<bool> {
        let sql: Option<String> = conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'media_items'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        Ok(sql.is_some_and(|s| s.contains("TEXT UNIQUE NOT NULL")))
    }

    /// Several FTP accounts: every library row belongs to one, and a path is
    /// unique within its account. SQLite can't drop a column's UNIQUE, so an
    /// older table is rebuilt once, in one transaction, keeping ids and
    /// metadata. Existing rows belong to the main account.
    fn migrate_media_to_accounts(conn: &Connection) -> SqlResult<()> {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS ftp_accounts (
                id               INTEGER PRIMARY KEY AUTOINCREMENT,
                name             TEXT NOT NULL,
                color            TEXT NOT NULL DEFAULT 'violet',
                host             TEXT NOT NULL DEFAULT '',
                port             INTEGER NOT NULL DEFAULT 21,
                user             TEXT NOT NULL DEFAULT '',
                pass             TEXT NOT NULL DEFAULT '',
                root             TEXT NOT NULL DEFAULT '/',
                tls              INTEGER NOT NULL DEFAULT 0,
                tls_accept_invalid_certs INTEGER NOT NULL DEFAULT 0,
                folder_types     TEXT NOT NULL DEFAULT '{}',
                count_peticiones INTEGER NOT NULL DEFAULT 0,
                notify_telegram  INTEGER NOT NULL DEFAULT 0,
                allow_uploads    INTEGER NOT NULL DEFAULT 1,
                last_indexed_at  TEXT,
                last_error       TEXT
             );",
        )?;
        conn.execute_batch(INSERT_MAIN_ACCOUNT_SQL)?;
        // Request server and Telegram channel of each account. The main one's
        // stay in `app_config`.
        for column in ["peticiones_url", "telegram_bot_token", "telegram_chat_id"] {
            conn.execute(&format!("ALTER TABLE ftp_accounts ADD COLUMN {column} TEXT NOT NULL DEFAULT ''"), []).ok();
        }

        if Self::has_single_account_media(conn)? {
            conn.execute_batch("ALTER TABLE media_items ADD COLUMN account_id INTEGER NOT NULL DEFAULT 1;").ok();
            let sql: String = conn.query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'media_items'",
                [],
                |r| r.get(0),
            )?;
            // Same definition, columns added over the years included, under a
            // temporary name and without the UNIQUE. It comes from this
            // database's own schema, never from input.
            let rebuilt = sql
                .replacen("media_items", "media_items_rebuilt", 1)
                .replacen("TEXT UNIQUE NOT NULL", "TEXT NOT NULL", 1);
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(&rebuilt)?;
            tx.execute_batch(
                "INSERT INTO media_items_rebuilt SELECT * FROM media_items;
                 DROP TABLE media_items;
                 ALTER TABLE media_items_rebuilt RENAME TO media_items;
                 CREATE INDEX IF NOT EXISTS idx_media_tmdb_id    ON media_items(tmdb_id);
                 CREATE INDEX IF NOT EXISTS idx_media_media_type ON media_items(media_type);
                 CREATE INDEX IF NOT EXISTS idx_media_indexed_at ON media_items(indexed_at);",
            )?;
            tx.commit()?;
        }
        conn.execute_batch(
            "DROP INDEX IF EXISTS idx_media_ftp_relative_path;
             CREATE UNIQUE INDEX IF NOT EXISTS idx_media_account_path
                ON media_items(account_id, ftp_path);
             CREATE INDEX IF NOT EXISTS idx_media_account_relative_path
                ON media_items(account_id, ftp_relative_path);",
        )
    }

    /// True while request-server links are one per user, not per FTP account.
    fn has_single_peticiones_account(conn: &Connection) -> SqlResult<bool> {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('peticiones_accounts'))
                AND NOT EXISTS(SELECT 1 FROM pragma_table_info('peticiones_accounts') WHERE name = 'account_id')",
            [],
            |r| r.get(0),
        )
    }

    /// One request-server link and one set of auto-download marks per FTP
    /// account. What is there belongs to the main account, sessions included:
    /// nobody has to sign in again.
    fn migrate_peticiones_to_accounts(conn: &Connection) -> SqlResult<()> {
        if !Self::has_single_peticiones_account(conn)? {
            return Ok(());
        }
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(&format!(
            "ALTER TABLE peticiones_accounts RENAME TO peticiones_accounts_old;
             ALTER TABLE peticion_autodl RENAME TO peticion_autodl_old;
             {PETICIONES_TABLES_SQL}
             INSERT INTO peticiones_accounts (user_id, account_id, server_url, username, role, token, created_at)
                SELECT user_id, 1, server_url, username, role, token, created_at FROM peticiones_accounts_old;
             INSERT INTO peticion_autodl (account_id, peticion_id, tmdb_id, tmdb_type, season, title, profile_id, added_at)
                SELECT 1, peticion_id, tmdb_id, tmdb_type, season, title, profile_id, added_at FROM peticion_autodl_old;
             DROP TABLE peticiones_accounts_old;
             DROP TABLE peticion_autodl_old;"
        ))?;
        tx.commit()
    }

    /// Copy of the database as it was before the accounts migrations, next to
    /// the other update backups. An older version of the app can't write to
    /// the migrated library, so this is the way back.
    fn backup_before_accounts(conn: &Connection, data_dir: &std::path::Path) -> Result<(), String> {
        let old = Self::has_single_account_media(conn).map_err(|e| e.to_string())?
            || Self::has_single_peticiones_account(conn).map_err(|e| e.to_string())?;
        if !old {
            return Ok(());
        }
        let dir = data_dir.join("backups");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join(format!(
            "library-before-ftp-accounts-{}.sqlite3",
            chrono::Utc::now().format("%Y%m%dT%H%M%SZ")
        ));
        let escaped = Self::validate_and_escape_sqlite_path(&path)?;
        conn.execute_batch(&format!("VACUUM INTO '{escaped}';")).map_err(|e| e.to_string())?;
        println!("[boxteam] library copied to {} before adding FTP accounts", path.display());
        Ok(())
    }

    /// Per-connection performance settings. With WAL, `synchronous=NORMAL`
    /// is still corruption-safe (at worst the last commit is lost on power
    /// failure) and avoids an fsync on every write during indexing.
    /// `busy_timeout` makes a concurrent writer (e.g. a backup) wait instead
    /// of failing with SQLITE_BUSY.
    fn tune_connection(conn: &Connection) -> SqlResult<()> {
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch(
            "PRAGMA synchronous = NORMAL;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -32000;",
        )
    }

    fn apply_migrations(conn: &Connection) -> SqlResult<()> {
        conn.execute_batch("PRAGMA journal_mode=WAL;")?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS app_config (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
             );
                 CREATE TABLE IF NOT EXISTS schema_migrations (
                     id         TEXT PRIMARY KEY,
                     applied_at TEXT NOT NULL
                 );
             CREATE TABLE IF NOT EXISTS media_items (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                ftp_path      TEXT NOT NULL,
                account_id    INTEGER NOT NULL DEFAULT 1,
                filename      TEXT NOT NULL,
                size_bytes    INTEGER,
                title         TEXT,
                year          INTEGER,
                season        INTEGER,
                episode       INTEGER,
                episode_end   INTEGER,
                resolution    TEXT,
                codec         TEXT,
                audio_codec   TEXT,
                languages     TEXT,
                hdr           TEXT,
                release_type  TEXT,
                release_group TEXT,
                media_type    TEXT,
                tmdb_id       INTEGER,
                imdb_id       TEXT,
                tmdb_type     TEXT,
                tmdb_title    TEXT,
                tmdb_title_en TEXT,
                tmdb_year     TEXT,
                tmdb_release_date TEXT,
                tmdb_overview TEXT,
                tmdb_poster   TEXT,
                tmdb_overview_en TEXT,
                tmdb_poster_en TEXT,
                tmdb_rating   REAL,
                tmdb_genres   TEXT,
                indexed_at    TEXT,
                metadata_at   TEXT,
                manual_match  INTEGER DEFAULT 0
             );",
        )?;
        // Indexes for the most-filtered columns. `ftp_path` has its own in
        // `migrate_media_to_accounts`; the rest were full table scans before.
        // Cheap to add (3 871 rows × 4 indexes = milliseconds at start-up).
        conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_media_tmdb_id    ON media_items(tmdb_id);
             CREATE INDEX IF NOT EXISTS idx_media_media_type ON media_items(media_type);
             CREATE INDEX IF NOT EXISTS idx_media_indexed_at ON media_items(indexed_at);",
        ).ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN media_type TEXT;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN tmdb_release_date TEXT;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN season INTEGER;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN episode INTEGER;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN episode_end INTEGER;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN release_type TEXT;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN release_group TEXT;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN manual_match INTEGER DEFAULT 0;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN tmdb_title_en TEXT;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN tmdb_overview_en TEXT;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN tmdb_poster_en TEXT;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN imdb_id TEXT;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN ftp_relative_path TEXT;").ok();
        // `upsert_media` looks every *new* path up by ftp_relative_path (to
        // re-key rows after an ftp_root change). Without an index that was a
        // full table scan per new file, so a first index was O(N²): 20 000
        // files took ~20 s of pure SQLite time. The index is created in
        // `migrate_media_to_accounts`.
        // Multi-source rating fields. OMDb supplies imdb_rating + imdb_votes
        // (by IMDb id); TVDB supplies tvdb_id + tvdb_rating (TVDB's `score`).
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN imdb_rating REAL;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN imdb_votes INTEGER;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN tvdb_id INTEGER;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN tvdb_rating REAL;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN ratings_fetched_at TEXT;").ok();
        // Last time a TMDB lookup for this row got a definitive answer (a match
        // or "no match"). Lets the background passes wait before asking again
        // for titles TMDB doesn't know or has incomplete data for.
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN metadata_checked_at TEXT;").ok();
        // Streaming-platform availability: JSON array of TMDB watch-provider IDs
        // (flatrate / subscription) for the configured region. See tmdb::fetch_watch_providers.
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN tmdb_watch_providers TEXT;").ok();
        // {"<provider id>": {"countries": [...], "total": n}}, see watch.rs.
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN tmdb_watch_countries TEXT;").ok();
        // Encoder ("x265") and bit depth (10) read from the file name.
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN video_encoder TEXT;").ok();
        conn.execute_batch("ALTER TABLE media_items ADD COLUMN bit_depth INTEGER;").ok();
        Self::migrate_media_to_accounts(conn)?;
        // Web GUI auth tables
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS web_users (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                email         TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                role          TEXT NOT NULL DEFAULT 'viewer',
                is_active     INTEGER NOT NULL DEFAULT 1,
                created_at    TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS web_sessions (
                id         TEXT PRIMARY KEY,
                user_id    INTEGER NOT NULL,
                expires_at TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES web_users(id) ON DELETE CASCADE
             );
             CREATE TABLE IF NOT EXISTS web_otp_challenges (
                id         TEXT PRIMARY KEY,
                user_id    INTEGER NOT NULL,
                code       TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                attempts   INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (user_id) REFERENCES web_users(id) ON DELETE CASCADE
                 );
                 CREATE TABLE IF NOT EXISTS web_invites (
                     id         TEXT PRIMARY KEY,
                     email      TEXT,
                     role       TEXT NOT NULL,
                     expires_at TEXT NOT NULL,
                     used_at    TEXT,
                     created_at TEXT NOT NULL
             );",
        ).ok();

        // NOTE: folder-type mappings (app_config.folder_types) are user-owned and
        // are NOT touched by migrations. A prior one-shot here force-rewrote
        // "Peliculas y Series mas antiguas" -> "mixed" on every boot, silently
        // reverting the user's override. Defaults are seeded only for a fresh /
        // empty config in `normalized_folder_types`; saved config is authoritative.

        // Data repair for old installs: episodic entries that were saved as movie
        // should be categorized as TV so they render in the correct tab.
        conn.execute(
            "UPDATE media_items
             SET media_type = 'tv',
                 tmdb_type = CASE
                     WHEN tmdb_type IS NULL OR tmdb_type = '' OR tmdb_type = 'movie' THEN 'tv'
                     ELSE tmdb_type
                 END
             WHERE (season IS NOT NULL OR episode IS NOT NULL OR episode_end IS NOT NULL)
               AND (media_type = 'movie' OR media_type IS NULL OR media_type = '')",
            [],
        )
        .ok();

        // Data repair for clock-skewed FTP dates previously persisted into indexed_at.
        // Rule: if indexed_at is in the future, subtract one year.
        Self::repair_future_indexed_timestamps(conn);

        // Watchlist table (additive migration)
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS watchlist (
                id                INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id           INTEGER NOT NULL DEFAULT 0,
                tmdb_id           INTEGER NOT NULL,
                tmdb_type         TEXT    NOT NULL,
                title             TEXT    NOT NULL,
                title_en          TEXT,
                poster            TEXT,
                overview          TEXT,
                overview_en       TEXT,
                status            TEXT,
                release_date      TEXT,
                year              INTEGER,
                latest_season     INTEGER,
                next_episode_date TEXT,
                scope             TEXT NOT NULL DEFAULT 'all',
                auto_download     INTEGER NOT NULL DEFAULT 0,
                added_at          TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(user_id, tmdb_id)
             );",
        ).ok();
        // Additive column for quality tier (no-op if already exists)
        conn.execute_batch(
            "ALTER TABLE watchlist ADD COLUMN quality_tier TEXT NOT NULL DEFAULT 'any';",
        ).ok();

        // Quality profiles table
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS quality_profiles (
                id                     INTEGER PRIMARY KEY AUTOINCREMENT,
                name                   TEXT    NOT NULL,
                min_resolution         TEXT,
                preferred_resolution   TEXT,
                prefer_hdr             INTEGER NOT NULL DEFAULT 0,
                preferred_codecs       TEXT    NOT NULL DEFAULT '[]',
                preferred_audio_codecs TEXT    NOT NULL DEFAULT '[]',
                preferred_release_types TEXT   NOT NULL DEFAULT '[]',
                max_size_gb            REAL,
                is_builtin             INTEGER NOT NULL DEFAULT 0,
                created_at             TEXT    NOT NULL DEFAULT (datetime('now'))
             );",
        ).ok();

        // Additive column for min_size_gb (no-op if already exists)
        conn.execute_batch(
            "ALTER TABLE quality_profiles ADD COLUMN min_size_gb REAL;",
        ).ok();
        // Improving copies already downloaded is opt-in, per profile.
        conn.execute_batch(
            "ALTER TABLE quality_profiles ADD COLUMN allow_upgrades INTEGER NOT NULL DEFAULT 0;",
        ).ok();

        // Add profile_id to watchlist (references quality_profiles; default=1=Any)
        let profile_id_column_added = conn
            .execute_batch("ALTER TABLE watchlist ADD COLUMN profile_id INTEGER NOT NULL DEFAULT 1;")
            .is_ok();

        // Migrate old quality_tier values to profile_id. Only right after the
        // column is created: running it on every start silently reverted any
        // item the user had set back to profile 1 ("Any") to its legacy tier.
        if profile_id_column_added {
            conn.execute_batch(
            "UPDATE watchlist SET profile_id =
               CASE quality_tier
                 WHEN 'hd'  THEN 2
                 WHEN 'fhd' THEN 3
                 WHEN '4k'  THEN 4
                 ELSE 1
               END
             WHERE profile_id = 1;",
            ).ok();
        }

        // Globalize the watchlist onto the shared house account (user_id=0).
        //
        // Up to and including v0.8.12 the web handlers stored watchlist rows
        // under the logged-in web user's id (`u.id`). The v0.8.13 UX revamp
        // (commit 18ae102) switched every handler to the shared `user_id=0`
        // "house account", but never migrated the existing per-user rows. Those
        // orphaned rows became invisible to `get_watchlist(0)` and unremovable
        // via `remove_watchlist_item(id, 0)` — yet the auto-download scanner
        // reads the whole table, so they kept getting re-downloaded forever
        // (the "old already-removed items keep downloading" bug).
        //
        // Fold every non-zero row down to user_id=0. `UPDATE OR IGNORE` skips
        // rows that would collide with an existing user_id=0 row for the same
        // tmdb_id (the visible row wins); the follow-up DELETE clears those
        // now-redundant leftovers. Runs once, guarded by schema_migrations.
        if !Self::migration_applied(conn, "globalize_watchlist_user_id_v1").unwrap_or(false) {
            conn.execute_batch(
                "UPDATE OR IGNORE watchlist SET user_id = 0 WHERE user_id != 0;
                 DELETE FROM watchlist WHERE user_id != 0;",
            ).ok();
            Self::mark_migration_applied(conn, "globalize_watchlist_user_id_v1").ok();
        }

        // Personal Telegram subscription tables
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS telegram_subscriptions (
                id                   INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id              INTEGER UNIQUE NOT NULL DEFAULT 0,
                telegram_bot_token   TEXT    NOT NULL DEFAULT '',
                telegram_chat_id     TEXT    NOT NULL,
                notify_new_content   INTEGER NOT NULL DEFAULT 1,
                notify_downloads     INTEGER NOT NULL DEFAULT 1,
                created_at           TEXT    NOT NULL
             );
             CREATE TABLE IF NOT EXISTS telegram_verify_tokens (
                token      TEXT    PRIMARY KEY,
                user_id    INTEGER NOT NULL DEFAULT 0,
                chat_id    TEXT    NOT NULL,
                expires_at TEXT    NOT NULL
             );",
        ).ok();
        // Additive migration: add telegram_bot_token column if it doesn't exist yet
        conn.execute(
            "ALTER TABLE telegram_subscriptions ADD COLUMN telegram_bot_token TEXT NOT NULL DEFAULT ''",
            [],
        ).ok();

        // Persistent watchlist grab-history. Keyed on the root-independent
        // `ftp_relative_path` so it survives FTP-root changes, file moves,
        // metadata/parser changes, config changes, and version upgrades.
        // Once a release is auto-grabbed it is recorded here and never
        // auto-downloaded again — this is what prevents the whole watchlist
        // from being re-downloaded after an upgrade.
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS watchlist_grabbed (
                ftp_relative_path TEXT PRIMARY KEY,
                ftp_path          TEXT NOT NULL,
                tmdb_id           INTEGER,
                filename          TEXT,
                grabbed_at        TEXT NOT NULL
             );",
        ).ok();

        conn.execute_batch(PETICIONES_TABLES_SQL)?;
        conn.execute_batch(crate::notices::TABLES_SQL)?;
        conn.execute_batch(crate::push::TABLES_SQL)?;
        conn.execute_batch(crate::household::TABLES_SQL)?;
        conn.execute_batch(crate::plex::TABLES_SQL)?;
        crate::plex::migrate(conn);
        conn.execute_batch(crate::stats::TABLES_SQL)?;
        conn.execute_batch(crate::personal::TABLES_SQL)?;
        crate::stats::migrate(conn)?;
        conn.execute_batch(crate::recommend::TABLES_SQL)?;
        conn.execute_batch(crate::people::TABLES_SQL)?;
        if let Err(e) = Self::repair_names_in_other_alphabets(conn) {
            eprintln!("[people] names in other alphabets not repaired: {e}");
        }
        Self::migrate_peticiones_to_accounts(conn)?;

        // One-time backfill: seed grab-history from already-completed downloads
        // so existing installs don't re-grab their whole watchlist the first
        // time this version indexes. Best-effort — never aborts startup.
        if let Err(e) = Self::backfill_watchlist_grabbed(conn) {
            eprintln!("[watchlist] grab-history backfill skipped: {e}");
        }

        Ok(())
    }

    /// Runs once: see `people::ask_again_other_alphabets`.
    fn repair_names_in_other_alphabets(conn: &Connection) -> Result<(), String> {
        let migration_id = "people_names_other_alphabets_v1";
        if Self::migration_applied(conn, migration_id)? {
            return Ok(());
        }
        crate::people::ask_again_other_alphabets(conn).map_err(|e| e.to_string())?;
        Self::mark_migration_applied(conn, migration_id)
    }

    /// Seeds `watchlist_grabbed` from the persisted `downloads_state` completed
    /// entries. Runs once (guarded by a `schema_migrations` marker). Without
    /// this, the first index after upgrading to the grab-history version may
    /// still re-grab files that have since been moved off disk.
    fn backfill_watchlist_grabbed(conn: &Connection) -> Result<(), String> {
        let migration_id = "backfill_watchlist_grabbed_v1";
        if Self::migration_applied(conn, migration_id)? {
            return Ok(());
        }

        let state_json: Option<String> = conn
            .query_row(
                "SELECT value FROM app_config WHERE key = 'downloads_state'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let ftp_root: String = conn
            .query_row(
                "SELECT value FROM app_config WHERE key = 'ftp_root'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| DEFAULT_FTP_ROOT.to_string());

        if let Some(json) = state_json {
            let items: Vec<crate::downloads::DownloadItem> =
                serde_json::from_str(&json).map_err(|e| e.to_string())?;
            let now = chrono::Utc::now().to_rfc3339();
            for item in items.iter().filter(|i| i.status == crate::downloads::DownloadStatus::Done) {
                let rel = Self::compute_relative_path(&item.ftp_path, &ftp_root);
                conn.execute(
                    "INSERT OR IGNORE INTO watchlist_grabbed
                        (ftp_relative_path, ftp_path, tmdb_id, filename, grabbed_at)
                     VALUES (?1, ?2, NULL, ?3, ?4)",
                    params![rel, item.ftp_path, item.filename, now],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        Self::mark_migration_applied(conn, migration_id)?;
        Ok(())
    }

    pub fn new() -> SqlResult<Self> {
        let (data_dir, is_portable) = Self::resolve_data_dir();
        println!("[boxteam] data dir: {}", data_dir.display());

        // Loudly surface dir-creation failures. Previously this was `.ok()`
        // which meant a Linux user with an unwritable `~/.local/share/`
        // (sandboxed Snap, no $HOME, /root-owned dir, etc.) would see a
        // cryptic "unable to open database file" error several seconds later
        // instead of the actual permission problem.
        if let Err(e) = std::fs::create_dir_all(&data_dir) {
            return Err(rusqlite::Error::InvalidPath(format!(
                "Cannot create data directory {}: {}",
                data_dir.display(),
                e
            )
            .into()));
        }

        // Writability probe — write + delete a 0-byte test file. Catches the
        // case where create_dir_all succeeded (dir already existed) but the
        // process can't actually write into it.
        let probe = data_dir.join(".boxteam-write-test");
        if let Err(e) = std::fs::write(&probe, b"") {
            return Err(rusqlite::Error::InvalidPath(format!(
                "Data directory {} is not writable by this process: {}",
                data_dir.display(),
                e
            )
            .into()));
        }
        let _ = std::fs::remove_file(&probe);

        let db_path = data_dir.join("library.db");
        let conn = Connection::open(&db_path).map_err(|e| {
            rusqlite::Error::InvalidPath(format!(
                "Cannot open SQLite database at {}: {}",
                db_path.display(),
                e
            )
            .into())
        })?;
        Self::tune_connection(&conn)?;
        if let Err(e) = Self::backup_before_accounts(&conn, &data_dir) {
            // The migration itself is one transaction, so it still goes on.
            eprintln!("[boxteam] backup before the accounts migration failed: {e}");
        }
        Self::apply_migrations(&conn)?;
        // Best-effort offline backfill of streaming providers from the
        // bundled JSON snapshot. Defensive by design: parse errors, missing
        // rows, and per-row failures are all logged and skipped — they never
        // abort startup or roll back the DB to an inconsistent state.
        if let Err(err) = Self::apply_bundled_watch_providers(&conn) {
            eprintln!("[watch-providers-bundle] skipped: {err}");
        }
        if let Err(err) = Self::look_abroad_once(&conn) {
            eprintln!("[watch-providers] other countries: {err}");
        }
        Ok(Self { conn: Arc::new(Mutex::new(conn)), data_dir, is_portable })
    }

    /// Embedded JSON snapshot of `{tmdb_id, type, providers}` for known
    /// titles. Generated from a real library at build time, ships read-only.
    /// See `src-tauri/resources/watch_providers.json`.
    const WATCH_PROVIDERS_BUNDLE: &'static str =
        include_str!("../resources/watch_providers.json");

    /// Boot-time entry: skipped (cheap no-op) once the migration has run for
    /// this `version`. Bump the JSON's `version` to force a re-run on existing
    /// installs when shipping fresh bundled data.
    fn apply_bundled_watch_providers(conn: &Connection) -> Result<(), String> {
        let bundle = Self::parse_watch_providers_bundle()?;
        let migration_id = format!("bundle_watch_providers_v{}", bundle.version);
        if Self::migration_applied(conn, &migration_id)? {
            return Ok(());
        }
        let (updated, errors) = Self::apply_bundle_inner(conn, &bundle)?;
        Self::mark_migration_applied(conn, &migration_id)?;
        if updated > 0 || errors > 0 {
            eprintln!(
                "[watch-providers-bundle] {}: {} rows filled, {} errors, {} bundle entries",
                migration_id,
                updated,
                errors,
                bundle.entries.len(),
            );
        }
        Ok(())
    }

    /// Titles without a platform in Spain were looked up when only Spain
    /// counted. Once, they are marked as not looked up: the next pass over the
    /// library asks for them again, other countries included.
    fn look_abroad_once(conn: &Connection) -> Result<(), String> {
        const ID: &str = "watch_providers_abroad_v1";
        if Self::migration_applied(conn, ID)? {
            return Ok(());
        }
        conn.execute(
            "UPDATE media_items SET tmdb_watch_providers = NULL
             WHERE tmdb_watch_providers = '[]' AND tmdb_watch_countries IS NULL",
            [],
        )
        .map_err(|e| e.to_string())?;
        Self::mark_migration_applied(conn, ID)
    }

    fn parse_watch_providers_bundle() -> Result<WatchProvidersBundle, String> {
        serde_json::from_str(Self::WATCH_PROVIDERS_BUNDLE)
            .map_err(|e| format!("bundle parse failed: {e}"))
    }

    /// The actual UPDATE loop, factored out so it can run with or without the
    /// migration-applied gate. Safety contract:
    /// - WHERE `tmdb_watch_providers IS NULL` — never overwrites existing data.
    /// - Per-row error → log + skip, never aborts the batch.
    /// - Runs inside a transaction; commit failure leaves the DB untouched.
    fn apply_bundle_inner(
        conn: &Connection,
        bundle: &WatchProvidersBundle,
    ) -> Result<(usize, usize), String> {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

        let mut stmt = tx
            .prepare(
                "UPDATE media_items
                 SET tmdb_watch_providers = ?1
                 WHERE tmdb_id = ?2
                   AND COALESCE(tmdb_type, media_type, 'movie') = ?3
                   AND tmdb_watch_providers IS NULL",
            )
            .map_err(|e| e.to_string())?;

        let mut updated_rows: usize = 0;
        let mut row_errors: usize = 0;
        for entry in &bundle.entries {
            let providers_json = match serde_json::to_string(&entry.providers) {
                Ok(s) => s,
                Err(_) => {
                    row_errors += 1;
                    continue;
                }
            };
            match stmt.execute(params![providers_json, entry.tmdb_id, entry.tmdb_type]) {
                Ok(n) => updated_rows += n,
                Err(e) => {
                    row_errors += 1;
                    eprintln!(
                        "[watch-providers-bundle] row error tmdb_id={} type={}: {}",
                        entry.tmdb_id, entry.tmdb_type, e
                    );
                }
            }
        }
        drop(stmt);
        tx.commit().map_err(|e| e.to_string())?;
        Ok((updated_rows, row_errors))
    }

    /// The directory where the database and backups are stored.
    pub fn data_dir(&self) -> &std::path::Path {
        &self.data_dir
    }

    /// Whether the app is running in portable mode (marker file detected).
    pub fn is_portable(&self) -> bool {
        self.is_portable
    }

    /// Copy the live database to `new_dir` using SQLite's VACUUM INTO, then
    /// persist the new location in bootstrap.json so the next startup finds it.
    pub fn migrate_to(&self, new_dir: &std::path::Path) -> Result<(), String> {
        std::fs::create_dir_all(new_dir).map_err(|e| e.to_string())?;
        let db_path = new_dir.join("library.db");
        let escaped = Self::validate_and_escape_sqlite_path(&db_path)?;
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(&format!("VACUUM INTO '{}';", escaped))
            .map_err(|e| e.to_string())?;
        drop(conn);
        Self::write_bootstrap(Some(new_dir))?;
        Ok(())
    }

    pub fn save_app_value(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO app_config (key, value) VALUES (?1, ?2)",
            params![key, value],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn load_app_value(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT value FROM app_config WHERE key = ?1",
            params![key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_applied_migrations(&self) -> Result<Vec<AppliedMigration>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT id, applied_at FROM schema_migrations ORDER BY applied_at ASC, id ASC")
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                Ok(AppliedMigration {
                    id: row.get(0)?,
                    applied_at: row.get(1)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    fn sanitize_version_for_filename(version: &str) -> String {
        let sanitized = version
            .chars()
            .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' })
            .collect::<String>();
        if sanitized.is_empty() {
            "unknown".to_string()
        } else {
            sanitized
        }
    }

    /// Escape a filesystem path for use inside a `VACUUM INTO '…'` / `ATTACH '…'`
    /// SQL statement. SQLite doesn't support parameter binding for those
    /// statements, so the path is interpolated as a literal — with the standard
    /// SQL string-literal escape (double single-quotes).
    ///
    /// Returns `Err` if the path contains characters that indicate either
    /// corruption or an injection attempt: control chars, NUL bytes, newlines
    /// (which would break the statement out of the literal), or extreme length.
    /// All sane filesystem paths pass this check.
    fn validate_and_escape_sqlite_path(path: &std::path::Path) -> Result<String, String> {
        let raw = path.to_string_lossy();
        if raw.len() > 4096 {
            return Err(format!("Path too long ({} bytes)", raw.len()));
        }
        if raw.chars().any(|c| c == '\0' || (c.is_control() && c != '\t')) {
            return Err("Path contains control characters".to_string());
        }
        Ok(raw.replace('\'', "''"))
    }

    fn migration_applied(conn: &Connection, migration_id: &str) -> Result<bool, String> {
        conn.query_row(
            "SELECT 1 FROM schema_migrations WHERE id = ?1 LIMIT 1",
            params![migration_id],
            |_row| Ok(()),
        )
        .optional()
        .map(|row| row.is_some())
        .map_err(|e| e.to_string())
    }

    fn mark_migration_applied(conn: &Connection, migration_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?1, ?2)",
            params![migration_id, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Compute the root-relative path: strips `ftp_root` prefix and leading slash.
    /// Used as a stable, root-independent identity for deduplication across root changes.
    /// e.g. root="/Compartida", path="/Compartida/Series/foo.mkv" → "Series/foo.mkv"
    pub fn compute_relative_path(path: &str, ftp_root: &str) -> String {
        let root = ftp_root.trim_end_matches('/');
        path.strip_prefix(root)
            .unwrap_or(path)
            .trim_start_matches('/')
            .to_string()
    }

    /// Backfill `ftp_relative_path` for all existing rows that match the current FTP root
    /// and don't yet have a relative path set. Safe to call on every startup.
    pub fn populate_ftp_relative_paths(&self, ftp_root: &str) -> Result<usize, String> {
        let root = ftp_root.trim_end_matches('/').to_string();
        // LENGTH(root) + 2 skips the root prefix AND the following slash.
        let prefix_len = (root.len() + 2) as i64;
        let like_pattern = format!("{}/%", root);
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items
             SET ftp_relative_path = SUBSTR(ftp_path, ?1)
             WHERE ftp_relative_path IS NULL
               AND account_id = 1
               AND ftp_path LIKE ?2",
            params![prefix_len, like_pattern],
        )
        .map_err(|e| e.to_string())
    }

    /// Re-parse `codec`, `resolution`, `audio_codec`, `hdr`, and `release_type`
    /// for every media item using the current parser (which can now look at
    /// ancestor folder names).  Only updates rows where the parser produces a
    /// non-null value that differs from what is stored, so this is idempotent
    /// and safe to call on every startup.
    pub fn reparse_tech_tags(&self) -> Result<usize, String> {
        // Collect all (id, ftp_path, filename) rows first so we can release
        // the mutex lock before running the parser and doing per-row updates.
        let rows: Vec<(i64, String, String)> = {
            let conn = self.conn.lock().unwrap();
            let mut stmt = conn
                .prepare("SELECT id, ftp_path, filename FROM media_items")
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            let mut rowset = stmt.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = rowset.next().map_err(|e| e.to_string())? {
                out.push((row.get(0).map_err(|e| e.to_string())?,
                          row.get(1).map_err(|e| e.to_string())?,
                          row.get(2).map_err(|e| e.to_string())?));
            }
            out
        };

        let mut updated = 0usize;
        for (id, ftp_path, filename) in rows {
            let parsed = crate::parser::parse_media_path(&ftp_path, &filename);
            let conn = self.conn.lock().unwrap();
            let n = conn
                .execute(
                    "UPDATE media_items SET
                        codec        = COALESCE(?2, codec),
                        resolution   = COALESCE(?3, resolution),
                        audio_codec  = COALESCE(?4, audio_codec),
                        hdr          = COALESCE(?5, hdr),
                        release_type = COALESCE(?6, release_type)
                     WHERE id = ?1
                       AND (
                           (?2 IS NOT NULL AND (codec       IS NULL OR codec       != ?2)) OR
                           (?3 IS NOT NULL AND (resolution  IS NULL OR resolution  != ?3)) OR
                           (?4 IS NOT NULL AND (audio_codec IS NULL OR audio_codec != ?4)) OR
                           (?5 IS NOT NULL AND (hdr         IS NULL OR hdr         != ?5)) OR
                           (?6 IS NOT NULL AND (release_type IS NULL OR release_type != ?6))
                       )",
                    params![
                        id,
                        parsed.codec,
                        parsed.resolution,
                        parsed.audio_codec,
                        parsed.hdr,
                        parsed.release_type,
                    ],
                )
                .map_err(|e| e.to_string())?;
            updated += n;
        }
        Ok(updated)
    }

    /// One-shot data repair for the "leading 4-digit number parsed as the year"
    /// bug (see `parser.rs`). Rows indexed before that fix stored an empty title
    /// (e.g. "1975 El fin de una era (2025)" → year 1975, title "") and were then
    /// matched to an unrelated TMDB id — sometimes locked in with manual_match=1,
    /// which the auto re-matcher deliberately leaves
    /// untouched, so they never self-heal.
    ///
    /// Re-parse every empty-title row with the corrected parser; where a real
    /// title now appears, write it and drop the garbage-based TMDB match
    /// (clearing manual_match) so the next metadata refresh re-matches it
    /// cleanly. Only touches rows whose stored title was blank AND whose
    /// re-parse now yields a title, so rows with good data are never disturbed.
    /// Guarded to run at most once per install. Returns the number of rows fixed.
    pub fn clear_leading_year_mismatches(&self) -> Result<usize, String> {
        let migration_id = "data:clear-leading-year-mismatches:v1";
        {
            let conn = self.conn.lock().unwrap();
            if Self::migration_applied(&conn, migration_id)? {
                return Ok(0);
            }
        }

        // Candidate rows: a blank stored title is the parser-failure signature.
        let rows: Vec<(i64, String, String)> = {
            let conn = self.conn.lock().unwrap();
            let mut stmt = conn
                .prepare(
                    "SELECT id, ftp_path, filename FROM media_items
                     WHERE title IS NULL OR TRIM(title) = ''",
                )
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            let mut rowset = stmt.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = rowset.next().map_err(|e| e.to_string())? {
                out.push((
                    row.get(0).map_err(|e| e.to_string())?,
                    row.get(1).map_err(|e| e.to_string())?,
                    row.get(2).map_err(|e| e.to_string())?,
                ));
            }
            out
        };

        let mut fixed = 0usize;
        for (id, ftp_path, filename) in rows {
            let parsed = crate::parser::parse_media_path(&ftp_path, &filename);
            if parsed.title.trim().is_empty() {
                // The corrected parser still can't recover a title — not the
                // leading-year bug; leave the row exactly as it is.
                continue;
            }
            let conn = self.conn.lock().unwrap();
            let n = conn
                .execute(
                    "UPDATE media_items SET
                        title = ?2,
                        year = ?3,
                        tmdb_id = NULL, imdb_id = NULL, tmdb_type = NULL,
                        tmdb_title = NULL, tmdb_title_en = NULL, tmdb_year = NULL,
                        tmdb_release_date = NULL, tmdb_overview = NULL, tmdb_overview_en = NULL,
                        tmdb_poster = NULL, tmdb_poster_en = NULL, tmdb_rating = NULL,
                        tmdb_genres = NULL, metadata_at = NULL, metadata_checked_at = NULL, manual_match = 0
                     WHERE id = ?1",
                    params![id, parsed.title, parsed.year],
                )
                .map_err(|e| e.to_string())?;
            fixed += n;
        }

        {
            let conn = self.conn.lock().unwrap();
            Self::mark_migration_applied(&conn, migration_id)?;
        }
        Ok(fixed)
    }

    /// One-shot repair for files that name their TMDB / IMDb id
    /// ("{tmdb-…}" / "{imdb-tt…}", see `parser.rs`) but were indexed before
    /// matching read those tags. Without it they waited out the one-day
    /// no-match backoff (or kept a wrong title-search match) even though the
    /// exact id is in the name.
    ///
    /// Non-manual rows that are unmatched, or whose stored match disagrees
    /// with the tag, lose their match and backoff so the next metadata
    /// refresh (run right after this at startup) fetches the tagged entry.
    /// Manual matches are left alone. Runs once per install. Returns the
    /// number of rows reset.
    pub fn rematch_tagged_files(&self) -> Result<usize, String> {
        let migration_id = "data:rematch-tagged-files:v1";
        {
            let conn = self.conn.lock().unwrap();
            if Self::migration_applied(&conn, migration_id)? {
                return Ok(0);
            }
        }

        // Cheap pre-filter: only rows with a tag-looking brace in the path.
        let rows: Vec<(i64, String, String, Option<i64>, Option<String>)> = {
            let conn = self.conn.lock().unwrap();
            let mut stmt = conn
                .prepare(
                    "SELECT id, ftp_path, filename, tmdb_id, imdb_id FROM media_items
                     WHERE COALESCE(manual_match, 0) = 0
                       AND (ftp_path LIKE '%tmdb%' OR ftp_path LIKE '%imdb%')",
                )
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            let mut rowset = stmt.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = rowset.next().map_err(|e| e.to_string())? {
                out.push((
                    row.get(0).map_err(|e| e.to_string())?,
                    row.get(1).map_err(|e| e.to_string())?,
                    row.get(2).map_err(|e| e.to_string())?,
                    row.get(3).map_err(|e| e.to_string())?,
                    row.get(4).map_err(|e| e.to_string())?,
                ));
            }
            out
        };

        let mut reset = 0usize;
        for (id, ftp_path, filename, stored_tmdb, stored_imdb) in rows {
            let parsed = crate::parser::parse_media_path(&ftp_path, &filename);
            if !tag_disagrees_with_match(
                parsed.tmdb_id,
                parsed.imdb_id.as_deref(),
                stored_tmdb,
                stored_imdb.as_deref(),
            ) {
                continue;
            }
            let conn = self.conn.lock().unwrap();
            reset += conn
                .execute(
                    "UPDATE media_items SET
                        tmdb_id = NULL, imdb_id = NULL, tmdb_type = NULL,
                        tmdb_title = NULL, tmdb_title_en = NULL, tmdb_year = NULL,
                        tmdb_release_date = NULL, tmdb_overview = NULL, tmdb_overview_en = NULL,
                        tmdb_poster = NULL, tmdb_poster_en = NULL, tmdb_rating = NULL,
                        tmdb_genres = NULL, metadata_at = NULL, metadata_checked_at = NULL
                     WHERE id = ?1",
                    params![id],
                )
                .map_err(|e| e.to_string())?;
        }

        {
            let conn = self.conn.lock().unwrap();
            Self::mark_migration_applied(&conn, migration_id)?;
        }
        Ok(reset)
    }

    /// One-shot repair for series matched by year alone. Before automatic
    /// matches had to resemble the title, the TV search took TMDB's first
    /// result even when it only came from a last-resort fallback query: the
    /// folder "Un plan perfecto (2026)" got the Thai series "A Dog and a
    /// Plane" (2026), its poster and its IMDb link.
    ///
    /// Non-manual series rows whose stored TMDB titles share too few words
    /// with the parsed title drop their match (and backoff) so the metadata
    /// refresh right after this re-matches them with the stricter search.
    /// Rows matched through a "{tmdb-…}" / "{imdb-…}" tag and manual matches
    /// are left alone. Runs once per install. Returns the number of rows reset.
    pub fn rematch_implausible_tv_matches(&self) -> Result<usize, String> {
        let migration_id = "data:rematch-implausible-tv-matches:v1";
        {
            let conn = self.conn.lock().unwrap();
            if Self::migration_applied(&conn, migration_id)? {
                return Ok(0);
            }
        }

        let rows: Vec<(i64, String, String, String, Option<String>, Option<String>)> = {
            let conn = self.conn.lock().unwrap();
            let mut stmt = conn
                .prepare(
                    "SELECT id, ftp_path, filename, COALESCE(title, ''), tmdb_title, tmdb_title_en
                     FROM media_items
                     WHERE tmdb_id IS NOT NULL
                       AND COALESCE(manual_match, 0) = 0
                       AND COALESCE(tmdb_type, '') = 'tv'
                       AND media_type = 'tv'",
                )
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            let mut rowset = stmt.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = rowset.next().map_err(|e| e.to_string())? {
                out.push((
                    row.get(0).map_err(|e| e.to_string())?,
                    row.get(1).map_err(|e| e.to_string())?,
                    row.get(2).map_err(|e| e.to_string())?,
                    row.get(3).map_err(|e| e.to_string())?,
                    row.get(4).map_err(|e| e.to_string())?,
                    row.get(5).map_err(|e| e.to_string())?,
                ));
            }
            out
        };

        let mut reset = 0usize;
        for (id, ftp_path, filename, title, tmdb_title, tmdb_title_en) in rows {
            if title.trim().is_empty()
                || crate::tmdb::stored_match_is_plausible(&title, tmdb_title.as_deref(), tmdb_title_en.as_deref())
            {
                continue;
            }
            let parsed = crate::parser::parse_media_path(&ftp_path, &filename);
            if parsed.tmdb_id.is_some() || parsed.imdb_id.is_some() {
                continue;
            }
            let conn = self.conn.lock().unwrap();
            reset += conn
                .execute(
                    "UPDATE media_items SET
                        tmdb_id = NULL, imdb_id = NULL, tmdb_type = NULL,
                        tmdb_title = NULL, tmdb_title_en = NULL, tmdb_year = NULL,
                        tmdb_release_date = NULL, tmdb_overview = NULL, tmdb_overview_en = NULL,
                        tmdb_poster = NULL, tmdb_poster_en = NULL, tmdb_rating = NULL,
                        tmdb_genres = NULL, tmdb_watch_providers = NULL, tmdb_watch_countries = NULL,
                        imdb_rating = NULL, imdb_votes = NULL, tvdb_id = NULL, tvdb_rating = NULL,
                        ratings_fetched_at = NULL, metadata_at = NULL, metadata_checked_at = NULL
                     WHERE id = ?1",
                    params![id],
                )
                .map_err(|e| e.to_string())?;
        }

        {
            let conn = self.conn.lock().unwrap();
            Self::mark_migration_applied(&conn, migration_id)?;
        }
        Ok(reset)
    }

    /// One-shot data repair for titles mangled by two parser bugs:
    ///  - a library *category* folder used as the title fallback ("Peliculas",
    ///    "Series HD") — then matched to some random TMDB entry;
    ///  - a word-like tag in title case cutting the title short ("Por" read as
    ///    the POR language code, "Real", "Cat", …).
    ///
    /// Re-parses every row and fixes only those whose stored title is a generic
    /// category name, or a strict word-prefix of the new title, when the new
    /// parse differs. Non-manual rows also drop their TMDB match so the next
    /// metadata refresh re-matches them; manually matched rows keep their match
    /// (the person already chose it) and only get the corrected title/year.
    /// Runs once per install. Returns the number of rows fixed.
    pub fn repair_misparsed_titles(&self) -> Result<usize, String> {
        let migration_id = "data:repair-misparsed-titles:v1";
        {
            let conn = self.conn.lock().unwrap();
            if Self::migration_applied(&conn, migration_id)? {
                return Ok(0);
            }
        }

        let rows: Vec<(i64, String, String, String, i64, String)> = {
            let conn = self.conn.lock().unwrap();
            let mut stmt = conn
                .prepare(
                    "SELECT id, ftp_path, filename, COALESCE(title, ''), COALESCE(manual_match, 0),
                            COALESCE(tmdb_title, '')
                     FROM media_items",
                )
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            let mut rowset = stmt.query([]).map_err(|e| e.to_string())?;
            while let Some(row) = rowset.next().map_err(|e| e.to_string())? {
                out.push((
                    row.get(0).map_err(|e| e.to_string())?,
                    row.get(1).map_err(|e| e.to_string())?,
                    row.get(2).map_err(|e| e.to_string())?,
                    row.get(3).map_err(|e| e.to_string())?,
                    row.get(4).map_err(|e| e.to_string())?,
                    row.get(5).map_err(|e| e.to_string())?,
                ));
            }
            out
        };

        let mut fixed = 0usize;
        for (id, ftp_path, filename, stored, manual, tmdb_title) in rows {
            let parsed = crate::parser::parse_media_path(&ftp_path, &filename);
            let new_title = parsed.title.trim();
            if !needs_title_repair(&stored, new_title) {
                continue;
            }
            let conn = self.conn.lock().unwrap();
            // Keep the match when the person chose it, or when TMDB already
            // agrees with the corrected title (it was matched despite the bug).
            let keep_match = manual != 0 || titles_equivalent(&tmdb_title, new_title);
            let n = if keep_match {
                conn.execute(
                    "UPDATE media_items SET title = ?2, year = COALESCE(?3, year) WHERE id = ?1",
                    params![id, new_title, parsed.year],
                )
            } else {
                conn.execute(
                    "UPDATE media_items SET
                        title = ?2,
                        year = COALESCE(?3, year),
                        tmdb_id = NULL, imdb_id = NULL, tmdb_type = NULL,
                        tmdb_title = NULL, tmdb_title_en = NULL, tmdb_year = NULL,
                        tmdb_release_date = NULL, tmdb_overview = NULL, tmdb_overview_en = NULL,
                        tmdb_poster = NULL, tmdb_poster_en = NULL, tmdb_rating = NULL,
                        tmdb_genres = NULL, metadata_at = NULL, metadata_checked_at = NULL
                     WHERE id = ?1",
                    params![id, new_title, parsed.year],
                )
            }
            .map_err(|e| e.to_string())?;
            fixed += n;
        }

        {
            let conn = self.conn.lock().unwrap();
            Self::mark_migration_applied(&conn, migration_id)?;
        }
        Ok(fixed)
    }

    pub fn prepare_for_app_version(&self, current_version: &str) -> Result<Option<String>, String> {
        let previous_version = self.load_app_value("last_app_version")?;
        match previous_version.as_deref() {
            Some(previous) if previous != current_version => {
                let backup_path = self.backup_database_for_update(previous, current_version)?;
                self.save_app_value("last_app_version", current_version)?;
                if let Some(path) = backup_path.as_deref() {
                    self.save_app_value("last_update_backup_path", path)?;
                }
                Ok(backup_path)
            }
            Some(_) => Ok(None),
            None => {
                self.save_app_value("last_app_version", current_version)?;
                Ok(None)
            }
        }
    }

    pub fn backup_database_for_update(
        &self,
        from_version: &str,
        to_version: &str,
    ) -> Result<Option<String>, String> {
        if from_version.trim().is_empty() || from_version == to_version {
            return Ok(None);
        }

        let backups_dir = self.data_dir.join("backups");
        std::fs::create_dir_all(&backups_dir).map_err(|e| e.to_string())?;
        let timestamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
        let backup_path = backups_dir.join(format!(
            "library-{}-to-{}-{}.sqlite3",
            Self::sanitize_version_for_filename(from_version),
            Self::sanitize_version_for_filename(to_version),
            timestamp
        ));
        let escaped_path = Self::validate_and_escape_sqlite_path(&backup_path)?;

        let conn = self.conn.lock().unwrap();
        conn.execute_batch(&format!("VACUUM INTO '{}';", escaped_path))
            .map_err(|e| e.to_string())?;

        Ok(Some(backup_path.to_string_lossy().to_string()))
    }

    pub fn export_database_to(&self, target_path: &str) -> Result<(), String> {
        let target = std::path::Path::new(target_path);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if target.exists() {
            std::fs::remove_file(target).map_err(|e| e.to_string())?;
        }

        let conn = self.conn.lock().unwrap();
        let mut dest = Connection::open(target).map_err(|e| e.to_string())?;
        let backup =
            rusqlite::backup::Backup::new(&conn, &mut dest).map_err(|e| e.to_string())?;
        backup
            .run_to_completion(128, std::time::Duration::from_millis(5), None)
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn import_database_from(&self, source_path: &str) -> Result<(), String> {
        let source = std::path::Path::new(source_path);
        if !source.exists() {
            return Err("Selected backup file does not exist".to_string());
        }

        let source_conn = Connection::open(source).map_err(|e| e.to_string())?;
        let mut dest_conn = self.conn.lock().unwrap();
        {
            let backup = rusqlite::backup::Backup::new(&source_conn, &mut dest_conn)
                .map_err(|e| e.to_string())?;
            backup
                .run_to_completion(128, std::time::Duration::from_millis(5), None)
                .map_err(|e| e.to_string())?;
        }
        Self::apply_migrations(&dest_conn).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Backup for the web "Exportar backup" button: same copy as
    /// [`Db::export_database_to`], minus live login material (sessions, OTP
    /// codes, pending invites and Telegram link codes). A leaked backup file
    /// must not hand out working sessions.
    pub fn export_database_for_download(&self, target_path: &str) -> Result<(), String> {
        self.export_database_to(target_path)?;
        let copy = Connection::open(target_path).map_err(|e| e.to_string())?;
        for table in WEB_LOGIN_TABLES {
            // Static table names from WEB_LOGIN_TABLES: nothing user-supplied.
            copy.execute(&format!("DELETE FROM {table}"), [])
                .map_err(|e| format!("backup: {table}: {e}"))?;
        }
        copy.execute_batch("VACUUM;").map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Restore from the web interface. Like [`Db::import_database_from`], but
    /// web access stays as it is now: accounts, sessions, invites, personal
    /// Telegram links and the `app_config` keys a factory reset keeps
    /// (bootstrap flag, web-GUI settings) come from the current database, not
    /// the backup. Restoring a desktop backup (no web users, no bootstrap
    /// flag) would otherwise lock the admin out and reopen
    /// `/api/auth/bootstrap` to anyone on the network (docs/SECURITY.md §9).
    pub fn import_database_keeping_web_access(&self, source_path: &str) -> Result<(), String> {
        let source = std::path::Path::new(source_path);
        if !source.exists() {
            return Err("Selected backup file does not exist".to_string());
        }
        let source_conn = Connection::open(source).map_err(|e| e.to_string())?;
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;

        let mut kept = Vec::new();
        for table in WEB_ACCESS_TABLES {
            kept.push(snapshot_rows(&conn, table, "")?);
        }
        let kept_config = snapshot_rows(
            &conn,
            "app_config",
            &format!(" WHERE {PRESERVED_ON_FACTORY_RESET_SQL}"),
        )?;

        {
            let backup = rusqlite::backup::Backup::new(&source_conn, &mut conn)
                .map_err(|e| e.to_string())?;
            backup
                .run_to_completion(128, std::time::Duration::from_millis(5), None)
                .map_err(|e| e.to_string())?;
        }
        Self::apply_migrations(&conn).map_err(|e| e.to_string())?;

        let tx = conn.transaction().map_err(|e| e.to_string())?;
        // Children before parents (sessions/OTP reference web_users).
        for table in WEB_ACCESS_TABLES.iter().rev() {
            tx.execute(&format!("DELETE FROM {table}"), [])
                .map_err(|e| format!("restore: {table}: {e}"))?;
        }
        tx.execute(&format!("DELETE FROM app_config WHERE {PRESERVED_ON_FACTORY_RESET_SQL}"), [])
            .map_err(|e| e.to_string())?;
        for rows in kept.iter().chain(std::iter::once(&kept_config)) {
            rows.restore(&tx)?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn save_config(&self, config: &AppConfig) -> Result<(), String> {
        // Detect whether ftp_root is changing so we can rewrite stored paths.
        let old_root = {
            let conn = self.conn.lock().unwrap();
            conn.query_row(
                "SELECT value FROM app_config WHERE key = 'ftp_root'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .unwrap_or(None)
        };

        let conn = self.conn.lock().unwrap();
        // Connection settings as stored before this save, to tell a running
        // crawl that it is listing the wrong server.
        let ftp_keys = [
            "ftp_host", "ftp_port", "ftp_user", "ftp_pass", "ftp_root",
            "ftp_tls", "ftp_tls_accept_invalid_certs",
        ];
        let stored_ftp: Vec<Option<String>> = ftp_keys
            .iter()
            .map(|k| {
                conn.query_row(
                    "SELECT value FROM app_config WHERE key = ?1",
                    params![k],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .unwrap_or(None)
            })
            .collect();
        let port_value = config.ftp_port.to_string();
        let new_ftp = [
            config.ftp_host.as_str(),
            port_value.as_str(),
            config.ftp_user.as_str(),
            config.ftp_pass.as_str(),
            config.ftp_root.as_str(),
            if config.ftp_tls { "1" } else { "0" },
            if config.ftp_tls_accept_invalid_certs { "1" } else { "0" },
        ];
        let ftp_changed = stored_ftp
            .iter()
            .zip(new_ftp.iter())
            .any(|(old, new)| old.as_deref() != Some(*new));
        let pairs = [
            ("ftp_host", config.ftp_host.as_str()),
            ("ftp_user", config.ftp_user.as_str()),
            ("ftp_pass", config.ftp_pass.as_str()),
            ("ftp_root", config.ftp_root.as_str()),
            ("tmdb_api_key", config.tmdb_api_key.as_str()),
            ("default_language", config.default_language.as_str()),
            ("download_folder", config.download_folder.as_str()),
            ("folder_types", config.folder_types.as_str()),
            ("emby_url", config.emby_url.as_str()),
            ("emby_api_key", config.emby_api_key.as_str()),
            ("plex_url", config.plex_url.as_str()),
            ("plex_token", config.plex_token.as_str()),
            (
                "auto_check_updates",
                if config.auto_check_updates { "1" } else { "0" },
            ),
            ("updater_endpoint", config.updater_endpoint.as_str()),
            ("updater_pubkey", config.updater_pubkey.as_str()),
            ("movie_destination", config.movie_destination.as_str()),
            ("classic_destination", config.classic_destination.as_str()),
            ("classic_tv_destination", config.classic_tv_destination.as_str()),
            ("tv_destination", config.tv_destination.as_str()),
            ("documentary_destination", config.documentary_destination.as_str()),
            (
                "alphabetical_subfolders",
                if config.alphabetical_subfolders { "1" } else { "0" },
            ),
            ("genre_destinations", config.genre_destinations.as_str()),
            (
                "close_to_tray",
                if config.close_to_tray { "1" } else { "0" },
            ),
            ("telegram_bot_token", config.telegram_bot_token.as_str()),
            ("telegram_chat_id", config.telegram_chat_id.as_str()),
            (
                "telegram_mark_4k",
                if config.telegram_mark_4k { "1" } else { "0" },
            ),
            (
                "telegram_season_finale",
                if config.telegram_season_finale { "1" } else { "0" },
            ),
            (
                "telegram_request_done",
                if config.telegram_request_done { "1" } else { "0" },
            ),
            ("omdb_api_key", config.omdb_api_key.as_str()),
            ("tvdb_api_key", config.tvdb_api_key.as_str()),
            ("rating_source_order", config.rating_source_order.as_str()),
            ("peticiones_url", config.peticiones_url.as_str()),
            ("ftp_tls", if config.ftp_tls { "1" } else { "0" }),
            (
                "ftp_tls_accept_invalid_certs",
                if config.ftp_tls_accept_invalid_certs { "1" } else { "0" },
            ),
        ];
        let port_str = config.ftp_port.to_string();
        for (k, v) in &pairs {
            conn.execute(
                "INSERT OR REPLACE INTO app_config (key, value) VALUES (?1, ?2)",
                params![k, v],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT OR REPLACE INTO app_config (key, value) VALUES ('ftp_port', ?1)",
            params![port_str],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO app_config (key, value) VALUES ('max_concurrent_downloads', ?1)",
            params![config.max_concurrent_downloads.to_string()],
        )
        .map_err(|e| e.to_string())?;

        // If ftp_root changed, rewrite all stored ftp_path values in-place.
        let new_root = config.ftp_root.trim_end_matches('/');
        if let Some(ref old) = old_root {
            let old = old.trim_end_matches('/');
            if old != new_root && !old.is_empty() {
                let prefix_len = (old.len() + 1) as i64; // +1 for the slash after root
                let like_pattern = format!("{old}/%");
                // Rewrite ftp_path by replacing old root prefix with new root.
                conn.execute(
                    "UPDATE media_items
                     SET ftp_path = ?1 || '/' || SUBSTR(ftp_path, ?2),
                         ftp_relative_path = SUBSTR(ftp_path, ?2)
                     WHERE account_id = 1 AND ftp_path LIKE ?3",
                    params![new_root, prefix_len, like_pattern],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        if ftp_changed {
            crate::ftp::bump_ftp_config_generation(MAIN_ACCOUNT);
        }
        Ok(())
    }

    pub fn save_last_indexed_at(&self, timestamp: &str) -> Result<(), String> {
        self.save_app_value("last_indexed_at", timestamp)
    }

    pub fn load_last_indexed_at(&self) -> Result<Option<String>, String> {
        self.load_app_value("last_indexed_at")
    }

    /// A cheap fingerprint of what the Library grid shows. Web tabs compare
    /// it when they come back into view (and on their idle heartbeat) and
    /// only download the whole list again when it changed: the list is
    /// megabytes for a big library, the fingerprint one short string.
    /// Covers new and removed files, TMDB matches and un-matches, ratings
    /// and streaming platforms.
    pub fn library_revision(&self) -> Result<String, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT COUNT(*), COALESCE(MAX(id), 0), COUNT(tmdb_id), TOTAL(tmdb_id),
                    COALESCE(MAX(metadata_at), ''), COALESCE(MAX(ratings_fetched_at), ''),
                    TOTAL(LENGTH(tmdb_poster)), TOTAL(LENGTH(tmdb_watch_providers)) + TOTAL(LENGTH(tmdb_watch_countries)),
                    TOTAL(imdb_rating), TOTAL(tvdb_rating)
             FROM media_items",
            [],
            |r| {
                Ok(format!(
                    "{}:{}:{}:{}:{}:{}:{}:{}:{}:{}",
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, f64>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, f64>(6)?,
                    r.get::<_, f64>(7)?,
                    r.get::<_, f64>(8)?,
                    r.get::<_, f64>(9)?,
                ))
            },
        )
        .map_err(|e| e.to_string())
    }

    // ── WebGUI config ──────────────────────────────────────────────────────

    pub fn save_webgui_config(&self, c: &WebGuiConfig) -> Result<(), String> {
        let host = c.host.trim();
        if host.is_empty() { return Err("WEBGUI host cannot be empty".into()); }
        if c.port == 0 { return Err("WEBGUI port must be > 0".into()); }
        self.save_app_value("webgui_enabled",  if c.enabled { "1" } else { "0" })?;
        self.save_app_value("webgui_host",     host)?;
        self.save_app_value("webgui_port",     &c.port.to_string())?;
        self.save_app_value("webgui_exposed_port", &c.exposed_port.map(|p| p.to_string()).unwrap_or_default())?;
        self.save_app_value("webgui_app_url",  &c.app_url)?;
        self.save_app_value("webgui_otp_enabled", if c.otp_enabled { "1" } else { "0" })?;
        self.save_app_value("webgui_smtp_host", &c.smtp_host)?;
        self.save_app_value("webgui_smtp_port", &c.smtp_port.to_string())?;
        self.save_app_value("webgui_smtp_tls_mode", &c.smtp_tls_mode)?;
        self.save_app_value("webgui_smtp_user", &c.smtp_user)?;
        self.save_app_value("webgui_smtp_pass", &c.smtp_pass)?;
        self.save_app_value("webgui_smtp_from", &c.smtp_from)?;
        self.save_app_value("webgui_pwa_name", &c.pwa_name)?;
        self.save_app_value("webgui_pwa_short_name", &c.pwa_short_name)?;
        self.save_app_value("webgui_pwa_enabled", if c.pwa_enabled { "1" } else { "0" })?;
        Ok(())
    }

    pub fn load_webgui_config(&self) -> Result<WebGuiConfig, String> {
        let bool_val = |key: &str| -> bool {
            self.load_app_value(key).ok().flatten()
                .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE" | "True"))
                .unwrap_or(false)
        };
        let str_val = |key: &str| -> String {
            self.load_app_value(key).ok().flatten().unwrap_or_default()
        };
        let port_val = |key: &str, default: u16| -> u16 {
            self.load_app_value(key).ok().flatten()
                .and_then(|v| v.parse::<u16>().ok()).filter(|&p| p > 0)
                .unwrap_or(default)
        };
        let host = str_val("webgui_host");
        let exposed_port_str = str_val("webgui_exposed_port");
        Ok(WebGuiConfig {
            enabled:      bool_val("webgui_enabled"),
            host:         if host.is_empty() { DEFAULT_WEBGUI_HOST.into() } else { host },
            port:         port_val("webgui_port", DEFAULT_WEBGUI_PORT),
            exposed_port: exposed_port_str.parse::<u16>().ok().filter(|&p| p > 0),
            app_url:      str_val("webgui_app_url"),
            otp_enabled:  bool_val("webgui_otp_enabled"),
            smtp_host:    str_val("webgui_smtp_host"),
            smtp_port:    port_val("webgui_smtp_port", DEFAULT_SMTP_PORT),
            smtp_tls_mode: { let v = str_val("webgui_smtp_tls_mode"); if v.is_empty() { "starttls".into() } else { v } },
            smtp_user:    str_val("webgui_smtp_user"),
            smtp_pass:    str_val("webgui_smtp_pass"),
            smtp_from:    str_val("webgui_smtp_from"),
            pwa_name:     { let v = str_val("webgui_pwa_name"); if v.is_empty() { "BoxTeam".into() } else { v } },
            pwa_short_name: { let v = str_val("webgui_pwa_short_name"); if v.is_empty() { "BoxTeam".into() } else { v } },
            pwa_enabled:  bool_val("webgui_pwa_enabled"),
        })
    }

    // ── Web auth ───────────────────────────────────────────────────────────

    pub fn web_user_count(&self) -> Result<i64, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT COUNT(*) FROM web_users", [], |r| r.get(0))
            .map_err(|e| e.to_string())
    }

    pub fn create_web_user(&self, email: &str, hash: &str, role: &str) -> Result<WebUser, String> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO web_users (email, password_hash, role, is_active, created_at) VALUES (?1,?2,?3,1,?4)",
            params![email.trim().to_lowercase(), hash, role, now],
        ).map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        Ok(WebUser { id, email: email.trim().to_lowercase(), role: role.into(), is_active: true, created_at: now })
    }

    pub fn get_web_user_by_email(&self, email: &str) -> Result<Option<(WebUser, String)>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, email, role, is_active, created_at, password_hash FROM web_users WHERE email = ?1",
            params![email.trim().to_lowercase()],
            |r| Ok((
                WebUser { id: r.get(0)?, email: r.get(1)?, role: r.get(2)?,
                    is_active: r.get::<_, i64>(3)? != 0, created_at: r.get(4)? },
                r.get::<_, String>(5)?,
            )),
        ).optional().map_err(|e| e.to_string())
    }

    pub fn list_web_users(&self) -> Result<Vec<WebUser>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, email, role, is_active, created_at FROM web_users ORDER BY id"
        ).map_err(|e| e.to_string())?;
        let users = stmt.query_map([], |r| Ok(WebUser {
            id: r.get(0)?, email: r.get(1)?, role: r.get(2)?,
            is_active: r.get::<_, i64>(3)? != 0, created_at: r.get(4)?,
        })).map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
        Ok(users)
    }

    pub fn update_web_user(
        &self, id: i64,
        email: Option<&str>, hash: Option<&str>, role: Option<&str>, is_active: Option<bool>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        if let Some(e) = email {
            conn.execute("UPDATE web_users SET email=?1 WHERE id=?2",
                params![e.trim().to_lowercase(), id]).map_err(|e| e.to_string())?;
        }
        if let Some(h) = hash {
            conn.execute("UPDATE web_users SET password_hash=?1 WHERE id=?2",
                params![h, id]).map_err(|e| e.to_string())?;
        }
        if let Some(r) = role {
            conn.execute("UPDATE web_users SET role=?1 WHERE id=?2",
                params![r, id]).map_err(|e| e.to_string())?;
        }
        if let Some(a) = is_active {
            conn.execute("UPDATE web_users SET is_active=?1 WHERE id=?2",
                params![if a { 1i64 } else { 0 }, id]).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn delete_web_user(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM web_users WHERE id=?1", params![id])
            .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM notices WHERE kind = 'household_waiting'
               AND source IN (SELECT 'household#' || id FROM household_asks WHERE user_id = ?1)",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM peticion_permissions WHERE granted_by = ?1", params![id])
            .map_err(|e| e.to_string())?;
        // No FK (user 0 is the desktop): drop what is theirs by hand.
        for table in ["peticion_permissions", "household_asks", "peticiones_accounts", "notices", "notice_off", "notice_cursors", "plex_accounts", "plex_titles", "download_log", "stats_share", "personal_settings", "push_subscriptions", "push_topics"] {
            conn.execute(&format!("DELETE FROM {table} WHERE user_id=?1"), params![id])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    // Sessions

    pub fn create_web_session(&self, user_id: i64, token: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now();
        let expires = (now + chrono::Duration::days(SESSION_EXPIRY_DAYS)).to_rfc3339();
        conn.execute(
            "INSERT INTO web_sessions (id, user_id, expires_at, created_at) VALUES (?1,?2,?3,?4)",
            params![token, user_id, expires, now.to_rfc3339()],
        ).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn validate_web_session(&self, token: &str) -> Result<Option<WebUser>, String> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        conn.query_row(
            "SELECT u.id, u.email, u.role, u.is_active, u.created_at
             FROM web_sessions s JOIN web_users u ON u.id = s.user_id
             WHERE s.id = ?1 AND s.expires_at > ?2 AND u.is_active = 1",
            params![token, now],
            |r| Ok(WebUser {
                id: r.get(0)?, email: r.get(1)?, role: r.get(2)?,
                is_active: r.get::<_, i64>(3)? != 0, created_at: r.get(4)?,
            }),
        ).optional().map_err(|e| e.to_string())
    }

    pub fn revoke_web_session(&self, token: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM web_sessions WHERE id=?1", params![token])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Revoke every web session for `user_id` *except* `keep_token`. Used by
    /// the self-service password-change flow so a stolen token can't survive
    /// after the legitimate user rotates their password.
    pub fn revoke_other_sessions(&self, user_id: i64, keep_token: &str) -> Result<usize, String> {
        let conn = self.conn.lock().unwrap();
        let removed = conn
            .execute(
                "DELETE FROM web_sessions WHERE user_id = ?1 AND id <> ?2",
                params![user_id, keep_token],
            )
            .map_err(|e| e.to_string())?;
        Ok(removed)
    }

    // OTP challenges

    pub fn create_otp_challenge(&self, user_id: i64, code: &str) -> Result<String, String> {
        let conn = self.conn.lock().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let expires = (chrono::Utc::now() + chrono::Duration::minutes(OTP_EXPIRY_MINUTES)).to_rfc3339();
        conn.execute(
            "INSERT INTO web_otp_challenges (id, user_id, code, expires_at, attempts) VALUES (?1,?2,?3,?4,0)",
            params![id, user_id, code, expires],
        ).map_err(|e| e.to_string())?;
        Ok(id)
    }

    pub fn verify_otp_challenge(&self, challenge_id: &str, code: &str) -> Result<Option<i64>, String> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        let row: Option<(i64, String, i64)> = conn.query_row(
            "SELECT user_id, code, attempts FROM web_otp_challenges WHERE id=?1 AND expires_at > ?2",
            params![challenge_id, now],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).optional().map_err(|e| e.to_string())?;

        match row {
            None => Ok(None),
            Some((user_id, stored_code, attempts)) => {
                if attempts >= OTP_MAX_ATTEMPTS {
                    conn.execute("DELETE FROM web_otp_challenges WHERE id=?1", params![challenge_id]).ok();
                    return Ok(None);
                }
                if stored_code == code {
                    conn.execute("DELETE FROM web_otp_challenges WHERE id=?1", params![challenge_id]).ok();
                    Ok(Some(user_id))
                } else {
                    conn.execute("UPDATE web_otp_challenges SET attempts=attempts+1 WHERE id=?1", params![challenge_id]).ok();
                    Ok(None)
                }
            }
        }
    }

    // Invite tokens

    pub fn create_web_invite(&self, email: Option<&str>, role: &str) -> Result<(String, String), String> {
        let conn = self.conn.lock().unwrap();
        let token = uuid::Uuid::new_v4().to_string();
        let now = chrono::Utc::now();
        let expires_at = (now + chrono::Duration::days(INVITE_EXPIRY_DAYS)).to_rfc3339();
        let normalized_email = email
            .map(|e| e.trim().to_lowercase())
            .filter(|e| !e.is_empty());
        conn.execute(
            "INSERT INTO web_invites (id, email, role, expires_at, used_at, created_at) VALUES (?1, ?2, ?3, ?4, NULL, ?5)",
            params![token, normalized_email, role, expires_at, now.to_rfc3339()],
        ).map_err(|e| e.to_string())?;
        Ok((token, expires_at))
    }

    pub fn consume_web_invite(
        &self,
        token: &str,
        email: &str,
        password_hash: &str,
    ) -> Result<WebUser, String> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        let normalized_email = email.trim().to_lowercase();

        let invite: Option<(Option<String>, String)> = conn.query_row(
            "SELECT email, role FROM web_invites WHERE id=?1 AND used_at IS NULL AND expires_at > ?2",
            params![token, now],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional().map_err(|e| e.to_string())?;

        let (invited_email, role) = invite.ok_or_else(|| "Invalid or expired invite".to_string())?;

        if let Some(invited_email) = invited_email {
            if invited_email != normalized_email {
                return Err("Invite email does not match".to_string());
            }
        }

        // Race-safe consume: claim the invite first (UPDATE … WHERE used_at IS NULL),
        // and abort if rows_affected != 1 — another concurrent caller already used it.
        // Then insert the user. The whole thing runs inside a transaction so a failed
        // INSERT (e.g. UNIQUE email collision) rolls back the invite claim.
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

        let claimed = tx.execute(
            "UPDATE web_invites SET used_at=?1 WHERE id=?2 AND used_at IS NULL",
            params![now, token],
        ).map_err(|e| e.to_string())?;
        if claimed != 1 {
            return Err("Invalid or expired invite".to_string());
        }

        tx.execute(
            "INSERT INTO web_users (email, password_hash, role, is_active, created_at) VALUES (?1, ?2, ?3, 1, ?4)",
            params![normalized_email, password_hash, role, now],
        ).map_err(|e| e.to_string())?;

        let user_id = tx.last_insert_rowid();
        tx.commit().map_err(|e| e.to_string())?;

        Ok(WebUser {
            id: user_id,
            email: normalized_email,
            role,
            is_active: true,
            created_at: now,
        })
    }

    pub fn save_download_state(&self, items: &[crate::downloads::DownloadItem]) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        let json = serde_json::to_string(items).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO app_config (key, value) VALUES ('downloads_state', ?1)",
            params![json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn load_download_state(&self) -> Result<Vec<crate::downloads::DownloadItem>, String> {
        let conn = self.conn.lock().unwrap();
        let json = conn
            .query_row(
                "SELECT value FROM app_config WHERE key = 'downloads_state'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        match json {
            Some(value) => serde_json::from_str(&value).map_err(|e| e.to_string()),
            None => Ok(Vec::new()),
        }
    }

    pub fn save_upload_state(&self, items: &[crate::uploads::UploadItem]) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        let json = serde_json::to_string(items).map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO app_config (key, value) VALUES ('uploads_state', ?1)",
            params![json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Whether the whole upload queue is paused (survives restarts).
    pub fn save_uploads_paused(&self, paused: bool) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO app_config (key, value) VALUES ('uploads_paused', ?1)",
            params![if paused { "1" } else { "0" }],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Upload queue mode (Settings → Subidas). Off unless turned on.
    pub fn save_upload_queue_mode(&self, on: bool) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO app_config (key, value) VALUES ('upload_queue_mode', ?1)",
            params![if on { "1" } else { "0" }],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn load_upload_queue_mode(&self) -> Result<bool, String> {
        let conn = self.conn.lock().unwrap();
        let value = conn
            .query_row(
                "SELECT value FROM app_config WHERE key = 'upload_queue_mode'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(value.as_deref() == Some("1"))
    }

    pub fn load_uploads_paused(&self) -> Result<bool, String> {
        let conn = self.conn.lock().unwrap();
        let value = conn
            .query_row(
                "SELECT value FROM app_config WHERE key = 'uploads_paused'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(value.as_deref() == Some("1"))
    }

    pub fn load_upload_state(&self) -> Result<Vec<crate::uploads::UploadItem>, String> {
        let conn = self.conn.lock().unwrap();
        let json = conn
            .query_row(
                "SELECT value FROM app_config WHERE key = 'uploads_state'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        match json {
            Some(value) => serde_json::from_str(&value).map_err(|e| e.to_string()),
            None => Ok(Vec::new()),
        }
    }

    pub fn load_config(&self) -> Result<AppConfig, String> {
        let conn = self.conn.lock().unwrap();
        let get = |key: &str| -> Result<String, String> {
            conn.query_row(
                "SELECT value FROM app_config WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .map_err(|e| format!("Missing config key '{key}': {e}"))
        };
        Ok(AppConfig {
            ftp_host: get("ftp_host")?,
            ftp_port: get("ftp_port")?
                .parse()
                .map_err(|_| "Invalid ftp_port".to_string())?,
            ftp_user: get("ftp_user")?,
            ftp_pass: get("ftp_pass")?,
            ftp_root: get("ftp_root").unwrap_or_else(|_| DEFAULT_FTP_ROOT.to_string()),
            ftp_tls: get("ftp_tls").map(|v| v == "1").unwrap_or(false),
            ftp_tls_accept_invalid_certs: get("ftp_tls_accept_invalid_certs")
                .map(|v| v == "1")
                .unwrap_or(false),
            tmdb_api_key: get("tmdb_api_key")?,
            default_language: get("default_language").unwrap_or_else(|_| "es".to_string()),
            download_folder: get("download_folder").unwrap_or_default(),
            folder_types: Self::normalized_folder_types(get("folder_types").ok()),
            max_concurrent_downloads: get("max_concurrent_downloads")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(2),
            emby_url: get("emby_url").unwrap_or_default(),
            emby_api_key: get("emby_api_key").unwrap_or_default(),
            plex_url: get("plex_url").unwrap_or_default(),
            plex_token: get("plex_token").unwrap_or_default(),
            auto_check_updates: get("auto_check_updates")
                .ok()
                .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE" | "True"))
                .unwrap_or(false),
            updater_endpoint: get("updater_endpoint").unwrap_or_default(),
            updater_pubkey: get("updater_pubkey").unwrap_or_default(),
            movie_destination: get("movie_destination").unwrap_or_default(),
            classic_destination: get("classic_destination").unwrap_or_default(),
            classic_tv_destination: get("classic_tv_destination").unwrap_or_default(),
            tv_destination: get("tv_destination").unwrap_or_default(),
            documentary_destination: get("documentary_destination").unwrap_or_default(),
            alphabetical_subfolders: get("alphabetical_subfolders")
                .ok()
                .map(|v| !matches!(v.as_str(), "0" | "false" | "FALSE" | "False"))
                .unwrap_or(true),
            genre_destinations: get("genre_destinations").unwrap_or_else(|_| "[]".to_string()),
            close_to_tray: get("close_to_tray")
                .ok()
                .map(|v| !matches!(v.as_str(), "0" | "false" | "FALSE" | "False"))
                .unwrap_or(true),
            telegram_bot_token: get("telegram_bot_token").unwrap_or_default(),
            telegram_chat_id: get("telegram_chat_id").unwrap_or_default(),
            telegram_mark_4k: get("telegram_mark_4k")
                .ok()
                .map(|v| !matches!(v.as_str(), "0" | "false" | "FALSE" | "False"))
                .unwrap_or(true),
            telegram_request_done: get("telegram_request_done")
                .ok()
                .map(|v| !matches!(v.as_str(), "0" | "false" | "FALSE" | "False"))
                .unwrap_or(true),
            telegram_season_finale: get("telegram_season_finale")
                .ok()
                .map(|v| !matches!(v.as_str(), "0" | "false" | "FALSE" | "False"))
                .unwrap_or(true),
            omdb_api_key: get("omdb_api_key").unwrap_or_default(),
            tvdb_api_key: get("tvdb_api_key").unwrap_or_default(),
            rating_source_order: get("rating_source_order")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .unwrap_or_else(default_rating_source_order),
            peticiones_url: get("peticiones_url").unwrap_or_default(),
        })
    }

    /// The app settings with the FTP part (server, root, folder types) of
    /// `account_id`. Everything that talks to a server starts here.
    pub fn load_config_for(&self, account_id: i64) -> Result<AppConfig, String> {
        let mut config = self.load_config()?;
        if account_id == MAIN_ACCOUNT {
            return Ok(config);
        }
        let a = self
            .ftp_accounts()?
            .into_iter()
            .find(|a| a.id == account_id)
            .ok_or("Esta cuenta FTP ya no existe.")?;
        config.ftp_host = a.host;
        config.ftp_port = a.port;
        config.ftp_user = a.user;
        config.ftp_pass = a.pass;
        config.ftp_root = a.root;
        config.ftp_tls = a.tls;
        config.ftp_tls_accept_invalid_certs = a.tls_accept_invalid_certs;
        config.folder_types = a.folder_types;
        Ok(config)
    }

    /// Every FTP account, the main one first, passwords included. Anything
    /// that leaves the app must go through `FtpAccountSummary` or be masked.
    pub fn ftp_accounts(&self) -> Result<Vec<FtpAccount>, String> {
        let main = self.load_config().ok();
        let default_id = self.default_ftp_account()?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, color, host, port, user, pass, root, tls, tls_accept_invalid_certs,
                        folder_types, count_peticiones, notify_telegram, allow_uploads,
                        last_indexed_at, last_error,
                        peticiones_url, telegram_bot_token, telegram_chat_id
                 FROM ftp_accounts ORDER BY id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let id: i64 = r.get(0)?;
                Ok(FtpAccount {
                    id,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    host: r.get(3)?,
                    port: r.get(4)?,
                    user: r.get(5)?,
                    pass: r.get(6)?,
                    root: r.get(7)?,
                    tls: r.get(8)?,
                    tls_accept_invalid_certs: r.get(9)?,
                    folder_types: r.get(10)?,
                    count_peticiones: r.get(11)?,
                    notify_telegram: r.get(12)?,
                    allow_uploads: r.get(13)?,
                    is_default: id == default_id,
                    last_indexed_at: r.get(14)?,
                    last_error: r.get(15)?,
                    peticiones_url: r.get(16)?,
                    telegram_bot_token: r.get(17)?,
                    telegram_chat_id: r.get(18)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut accounts = rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
        if let (Some(a), Some(c)) = (accounts.iter_mut().find(|a| a.id == MAIN_ACCOUNT), main) {
            a.host = c.ftp_host;
            a.port = c.ftp_port;
            a.user = c.ftp_user;
            a.pass = c.ftp_pass;
            a.root = c.ftp_root;
            a.tls = c.ftp_tls;
            a.tls_accept_invalid_certs = c.ftp_tls_accept_invalid_certs;
            a.folder_types = c.folder_types;
            a.peticiones_url = crate::peticiones::normalize_url(&c.peticiones_url).unwrap_or_default();
            a.telegram_bot_token = c.telegram_bot_token;
            a.telegram_chat_id = c.telegram_chat_id;
        }
        Ok(accounts)
    }

    /// The account uploads go to by default.
    pub fn default_ftp_account(&self) -> Result<i64, String> {
        Ok(self
            .load_app_value(DEFAULT_ACCOUNT_KEY)?
            .and_then(|v| v.parse().ok())
            .unwrap_or(MAIN_ACCOUNT))
    }

    /// Adds (`id` 0) or changes an account and returns its id. For the main
    /// account only the name, colour and switches are stored: its connection
    /// belongs to the app settings, like its request server and channel,
    /// which Settings edits in their own sections.
    pub fn save_ftp_account(&self, account: FtpAccount) -> Result<i64, String> {
        let a = account.validated()?;
        let existing = self.ftp_accounts()?;
        let previous = existing.iter().find(|e| e.id == a.id);
        if a.id != 0 && previous.is_none() {
            return Err("Esta cuenta FTP ya no existe.".into());
        }
        if a.id == 0 && existing.len() >= crate::accounts::MAX_ACCOUNTS {
            return Err(format!("Puedes tener hasta {} cuentas FTP.", crate::accounts::MAX_ACCOUNTS));
        }
        if existing.iter().any(|e| e.id != a.id && e.name.to_lowercase() == a.name.to_lowercase()) {
            return Err("Ya hay una cuenta con ese nombre.".into());
        }
        // The same server, user and folder twice would list every file twice.
        if existing.iter().any(|e| {
            e.id != a.id
                && e.same_endpoint(&a.host, a.port, &a.user)
                && e.root.trim_end_matches('/') == a.root.trim_end_matches('/')
        }) {
            return Err("Ya tienes una cuenta con ese servidor, usuario y carpeta.".into());
        }

        // The main account's connection lives in the app config. Saving it
        // there also moves its stored paths when the root changes.
        if a.id == MAIN_ACCOUNT {
            let mut config = self.load_config()?;
            config.ftp_host = a.host.clone();
            config.ftp_port = a.port;
            config.ftp_user = a.user.clone();
            config.ftp_pass = a.pass.clone();
            config.ftp_root = a.root.clone();
            config.ftp_tls = a.tls;
            config.ftp_tls_accept_invalid_certs = a.tls_accept_invalid_certs;
            config.folder_types = a.folder_types.clone();
            config.peticiones_url = a.peticiones_url.clone();
            self.save_config(&config)?;
        }

        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        // A savepoint also works while an index pass has its batch open.
        let tx = conn.savepoint().map_err(|e| e.to_string())?;
        let id = if a.id == 0 {
            tx.execute("INSERT INTO ftp_accounts (name) VALUES (?1)", params![a.name])
                .map_err(|e| e.to_string())?;
            tx.last_insert_rowid()
        } else {
            a.id
        };
        tx.execute(
            "UPDATE ftp_accounts SET name = ?2, color = ?3, count_peticiones = ?4,
                    notify_telegram = ?5, allow_uploads = ?6 WHERE id = ?1",
            params![id, a.name, a.color, a.count_peticiones, a.notify_telegram, a.allow_uploads],
        )
        .map_err(|e| e.to_string())?;
        if id != MAIN_ACCOUNT {
            tx.execute(
                "UPDATE ftp_accounts SET host = ?2, port = ?3, user = ?4, pass = ?5, root = ?6,
                        tls = ?7, tls_accept_invalid_certs = ?8, folder_types = ?9, peticiones_url = ?10,
                        telegram_bot_token = ?11, telegram_chat_id = ?12 WHERE id = ?1",
                params![
                    id, a.host, a.port, a.user, a.pass, a.root, a.tls, a.tls_accept_invalid_certs, a.folder_types,
                    a.peticiones_url, a.telegram_bot_token, a.telegram_chat_id
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        // An account that takes no uploads can't be where they go by default.
        if a.is_default && a.allow_uploads {
            tx.execute(
                "INSERT OR REPLACE INTO app_config (key, value) VALUES (?1, ?2)",
                params![DEFAULT_ACCOUNT_KEY, id.to_string()],
            )
            .map_err(|e| e.to_string())?;
        } else if previous.is_some_and(|p| p.is_default) {
            tx.execute("DELETE FROM app_config WHERE key = ?1", params![DEFAULT_ACCOUNT_KEY])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        drop(conn);

        let connection_changed = previous.is_none_or(|p| {
            !p.same_endpoint(&a.host, a.port, &a.user)
                || p.pass != a.pass
                || p.root != a.root
                || p.tls != a.tls
                || p.tls_accept_invalid_certs != a.tls_accept_invalid_certs
        });
        if id != MAIN_ACCOUNT && connection_changed {
            crate::ftp::bump_ftp_config_generation(id);
        }
        Ok(id)
    }

    /// Forgets an account and its library rows. Nothing is deleted on the
    /// server or from the downloads folder.
    pub fn delete_ftp_account(&self, id: i64) -> Result<usize, String> {
        if id == MAIN_ACCOUNT {
            return Err("La cuenta principal no se puede quitar.".into());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let removed = tx
            .execute("DELETE FROM media_items WHERE account_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        for table in ["peticiones_accounts", "peticion_autodl", "household_asks"] {
            tx.execute(&format!("DELETE FROM {table} WHERE account_id = ?1"), params![id])
                .map_err(|e| e.to_string())?;
        }
        tx.execute("DELETE FROM ftp_accounts WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM app_config WHERE key = ?1 AND value = ?2",
            params![DEFAULT_ACCOUNT_KEY, id.to_string()],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        crate::ftp::bump_ftp_config_generation(id);
        Ok(removed)
    }

    /// Drops library rows of accounts that no longer exist: a pass that was
    /// writing when its account was removed may have left some.
    pub fn purge_orphan_media(&self) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM media_items WHERE account_id NOT IN (SELECT id FROM ftp_accounts)",
            [],
        )
        .map_err(|e| e.to_string())
    }

    /// Outcome of the last index of an account (`error` `None` = it worked).
    pub fn set_ftp_account_indexed(&self, id: i64, error: Option<&str>) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE ftp_accounts SET last_error = ?2,
                    last_indexed_at = CASE WHEN ?2 IS NULL THEN ?3 ELSE last_indexed_at END
             WHERE id = ?1",
            params![id, error, chrono::Utc::now().to_rfc3339()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Matched rows of the other accounts by (title, year, TMDB type), to
    /// give a title that is already known its metadata without asking TMDB.
    pub fn metadata_twins(
        &self,
        account_id: i64,
    ) -> Result<std::collections::HashMap<(String, Option<i64>, String), MetadataTwin>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT title, year, tmdb_type, id, tmdb_id, imdb_id FROM media_items
                 WHERE account_id <> ?1 AND tmdb_id IS NOT NULL AND metadata_at IS NOT NULL
                   AND title <> '' AND tmdb_type IS NOT NULL
                 ORDER BY COALESCE(manual_match, 0)",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account_id], |r| {
                Ok((
                    (r.get::<_, String>(0)?.to_lowercase(), r.get(1)?, r.get(2)?),
                    MetadataTwin { id: r.get(3)?, tmdb_id: r.get(4)?, imdb_id: r.get(5)? },
                ))
            })
            .map_err(|e| e.to_string())?;
        // Later rows win: a match corrected by hand beats an automatic one.
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
    }

    /// Copies the TMDB match and ratings of row `from` to row `to`.
    pub fn copy_metadata(&self, from: i64, to: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET
                (tmdb_id, imdb_id, tmdb_type, tmdb_title, tmdb_title_en, tmdb_year, tmdb_release_date,
                 tmdb_overview, tmdb_overview_en, tmdb_poster, tmdb_poster_en, tmdb_rating, tmdb_genres,
                 tmdb_watch_providers, tmdb_watch_countries, imdb_rating, imdb_votes, tvdb_id, tvdb_rating, ratings_fetched_at,
                 metadata_at, metadata_checked_at)
              = (SELECT tmdb_id, imdb_id, tmdb_type, tmdb_title, tmdb_title_en, tmdb_year, tmdb_release_date,
                 tmdb_overview, tmdb_overview_en, tmdb_poster, tmdb_poster_en, tmdb_rating, tmdb_genres,
                 tmdb_watch_providers, tmdb_watch_countries, imdb_rating, imdb_votes, tvdb_id, tvdb_rating, ratings_fetched_at,
                 metadata_at, metadata_checked_at
                 FROM media_items WHERE id = ?1)
             WHERE id = ?2",
            params![from, to],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn has_config(&self) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // Only count real setup keys: bookkeeping values (last_indexed_at,
        // bootstrap_complete, …) and the web-GUI block survive a factory
        // reset and must not make the app look configured.
        let count: i64 = conn
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM app_config
                     WHERE key != 'last_indexed_at' AND NOT ({PRESERVED_ON_FACTORY_RESET_SQL})"
                ),
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(count >= 6)
    }

    /// "Reiniciar biblioteca": forget every indexed file (and its TMDB match)
    /// so the next index re-parses the whole FTP from scratch. Settings, the
    /// watchlist, quality profiles and web users are kept. Returns the number
    /// of library rows removed.
    pub fn reset_library(&self) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let removed = tx
            .execute("DELETE FROM media_items", [])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM app_config WHERE key = 'last_indexed_at'", [])
            .map_err(|e| e.to_string())?;
        tx.execute("UPDATE ftp_accounts SET last_indexed_at = NULL, last_error = NULL", [])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    /// "Restablecer de fábrica": wipe the library and every setting so the app
    /// starts at the setup wizard again.
    ///
    /// Deliberately KEPT (see docs/SECURITY.md §9):
    /// - `web_users` / sessions / invites — wiping them would reopen the
    ///   first-admin bootstrap on a public web install and lock out the admin.
    /// - `bootstrap_complete` — the one-way bootstrap flag.
    /// - `webgui_*` — so a Docker/web install stays reachable after the reset.
    /// - `last_app_version` — drives the version-transition backup logic.
    pub fn factory_reset(&self) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for table in [
            "media_items",
            "ftp_accounts",
            "watchlist",
            "watchlist_grabbed",
            "peticion_autodl",
            "quality_profiles",
            "telegram_subscriptions",
            "telegram_verify_tokens",
            "peticiones_accounts",
            "peticion_permissions",
            "household_asks",
            "notices",
            "notice_off",
            "notice_cursors",
            "followed_titles",
            "followed_seen",
            "plex_accounts",
            "plex_titles",
            "download_log",
            "stats_share",
            "personal_settings",
            "push_subscriptions",
            "push_sent",
            "push_topics",
        ] {
            tx.execute(&format!("DELETE FROM {table}"), [])
                .map_err(|e| format!("factory reset: {table}: {e}"))?;
        }
        tx.execute_batch(INSERT_MAIN_ACCOUNT_SQL).map_err(|e| e.to_string())?;
        tx.execute(
            &format!("DELETE FROM app_config WHERE NOT ({PRESERVED_ON_FACTORY_RESET_SQL})"),
            [],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

#[cfg(test)]
    pub fn count_media_items(&self) -> Result<i64, String> {
        let conn = self.conn.lock().unwrap();
        conn
            .query_row("SELECT COUNT(*) FROM media_items", [], |r| r.get(0))
            .map_err(|e| e.to_string())
    }

    /// Stamp `metadata_checked_at` on rows whose TMDB lookup got a definitive
    /// answer (a match, or "no match"). Network errors must not call this, so
    /// they are retried on the next cycle.
    pub fn mark_metadata_checked(&self, ids: &[i64]) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();
        let mut stmt = conn
            .prepare("UPDATE media_items SET metadata_checked_at = ?1 WHERE id = ?2")
            .map_err(|e| e.to_string())?;
        for id in ids {
            stmt.execute(params![now, id]).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// `id → metadata_checked_at` for rows that have one.
    pub fn metadata_checked_map(&self) -> Result<std::collections::HashMap<i64, String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, metadata_checked_at FROM media_items WHERE metadata_checked_at IS NOT NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<std::collections::HashMap<_, _>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    /// Every folder with something of the library in it, at any depth and
    /// without the root itself.
    pub fn library_dirs(&self, account_id: i64) -> Result<std::collections::HashSet<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare("SELECT ftp_path FROM media_items WHERE account_id = ?1").map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![account_id]).map_err(|e| e.to_string())?;
        let mut dirs = std::collections::HashSet::new();
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let path: String = row.get(0).map_err(|e| e.to_string())?;
            let mut rest = path.as_str();
            while let Some((dir, _)) = rest.rsplit_once('/') {
                // The folders above a known one are known too.
                if dir.is_empty() || !dirs.insert(dir.to_string()) {
                    break;
                }
                rest = dir;
            }
        }
        Ok(dirs)
    }

    /// Remove rows whose file was not seen by the latest FTP crawl.
    ///
    /// `unlisted_dirs` are folders the crawl could not list (timeout, dropped
    /// connection…). Their contents are unknown, so rows under them are kept:
    /// otherwise one failed LIST wiped every title in that folder — TMDB
    /// matches, manual matches and ratings included — and the next scan had
    /// to fetch it all again.
    ///
    /// Only `account_id`'s rows are looked at: the crawl says nothing about
    /// the other accounts.
    pub fn delete_media_missing_from_scan(
        &self,
        account_id: i64,
        current_paths: &[String],
        unlisted_dirs: &[String],
    ) -> Result<usize, String> {
        let conn = self.conn.lock().unwrap();

        conn.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS current_scan_paths (
                ftp_path TEXT PRIMARY KEY
             );
             DELETE FROM current_scan_paths;
             CREATE TEMP TABLE IF NOT EXISTS unlisted_scan_dirs (
                prefix TEXT PRIMARY KEY
             );
             DELETE FROM unlisted_scan_dirs;",
        )
        .map_err(|e| e.to_string())?;

        // Wrap the bulk-insert into the temp table in an explicit transaction so
        // all N inserts are committed in a single fsync instead of N individual ones.
        conn.execute_batch("BEGIN").map_err(|e| e.to_string())?;
        {
            let mut insert_stmt = conn
                .prepare("INSERT OR IGNORE INTO current_scan_paths (ftp_path) VALUES (?1)")
                .map_err(|e| e.to_string())?;

            for path in current_paths {
                insert_stmt
                    .execute(params![path])
                    .map_err(|e| e.to_string())?;
            }
            let mut dir_stmt = conn
                .prepare("INSERT OR IGNORE INTO unlisted_scan_dirs (prefix) VALUES (?1)")
                .map_err(|e| e.to_string())?;
            for dir in unlisted_dirs {
                let prefix = format!("{}/", dir.trim_end_matches('/'));
                dir_stmt.execute(params![prefix]).map_err(|e| e.to_string())?;
            }
        }
        conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;

        // substr() instead of LIKE: folder names may contain % or _.
        let deleted = conn
            .execute(
                "DELETE FROM media_items
                 WHERE account_id = ?1
                 AND NOT EXISTS (
                     SELECT 1 FROM current_scan_paths scan
                     WHERE scan.ftp_path = media_items.ftp_path
                 )
                 AND NOT EXISTS (
                     SELECT 1 FROM unlisted_scan_dirs d
                     WHERE substr(media_items.ftp_path, 1, length(d.prefix)) = d.prefix
                 )",
                params![account_id],
            )
            .map_err(|e| e.to_string())?;

        conn.execute_batch("DELETE FROM current_scan_paths; DELETE FROM unlisted_scan_dirs;")
            .map_err(|e| e.to_string())?;

        Ok(deleted)
    }

    /// Begin an explicit write transaction on the underlying connection.
    /// Call this before a batch of `upsert_media` calls, then call
    /// `commit_batch` when the batch is complete. This replaces N implicit
    /// per-statement transactions with a single WAL write round-trip.
    ///
    /// # Safety
    /// Only one batch may be open at a time. Calls are not re-entrant.
    /// The caller MUST call `commit_batch` (or `rollback_batch`) before
    /// initiating another batch or any other write.
    pub fn begin_batch(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch("BEGIN").map_err(|e| e.to_string())
    }

    /// Commit the transaction opened by `begin_batch`.
    pub fn commit_batch(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch("COMMIT").map_err(|e| e.to_string())
    }

    /// Roll back the transaction opened by `begin_batch` (e.g. on error).
    pub fn rollback_batch(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch("ROLLBACK").map_err(|e| e.to_string())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_media(
        &self,
        account_id: i64,
        path: &str,
        filename: &str,
        size_bytes: Option<u64>,
        parsed: &crate::parser::ParsedMedia,
        media_type: Option<&str>,
        ftp_indexed_at: Option<&str>,
        ftp_root: &str,
    ) -> Result<UpsertMediaResult, String> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        let relative_path = Self::compute_relative_path(path, ftp_root);

        #[derive(Debug)]
        struct ExistingRow {
            title: Option<String>,
            year: Option<i64>,
            season: Option<i64>,
            episode: Option<i64>,
            episode_end: Option<i64>,
            media_type: Option<String>,
            metadata_at: Option<String>,
            manual_match: i64,
            metadata_checked_at: Option<String>,
        }

        // Primary lookup: exact ftp_path match (fast path).
        let mut existing = conn
            .query_row(
                "SELECT title, year, season, episode, episode_end, media_type, metadata_at, COALESCE(manual_match, 0), metadata_checked_at
                 FROM media_items WHERE account_id = ?1 AND ftp_path = ?2",
                params![account_id, path],
                |r| {
                    Ok(ExistingRow {
                        title: r.get(0)?,
                        year: r.get(1)?,
                        season: r.get(2)?,
                        episode: r.get(3)?,
                        episode_end: r.get(4)?,
                        media_type: r.get(5)?,
                        metadata_at: r.get(6)?,
                        manual_match: r.get(7)?,
                        metadata_checked_at: r.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        // Fallback: if no exact match, search for a row with the same relative path
        // but a different ftp_path (happens when ftp_root changes or the FTP server
        // exposes the same share under a different mount point).
        // Re-key that row to the current path so all metadata is preserved.
        // Only within the account: two servers may well share a layout.
        if existing.is_none() && !relative_path.is_empty() {
            let stale_id: Option<i64> = conn
                .query_row(
                    "SELECT id FROM media_items
                     WHERE account_id = ?3 AND ftp_relative_path = ?1 AND ftp_path != ?2
                     LIMIT 1",
                    params![relative_path, path, account_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            if let Some(id) = stale_id {
                // Update only the path fields; all metadata columns are preserved.
                conn.execute(
                    "UPDATE media_items SET ftp_path = ?1, ftp_relative_path = ?2 WHERE id = ?3",
                    params![path, relative_path, id],
                )
                .map_err(|e| e.to_string())?;

                // Now read it back as an existing row.
                existing = conn
                    .query_row(
                        "SELECT title, year, season, episode, episode_end, media_type, metadata_at, COALESCE(manual_match, 0), metadata_checked_at
                         FROM media_items WHERE id = ?1",
                        params![id],
                        |r| {
                            Ok(ExistingRow {
                                title: r.get(0)?,
                                year: r.get(1)?,
                                season: r.get(2)?,
                                episode: r.get(3)?,
                                episode_end: r.get(4)?,
                                media_type: r.get(5)?,
                                metadata_at: r.get(6)?,
                                manual_match: r.get(7)?,
                                metadata_checked_at: r.get(8)?,
                            })
                        },
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
            }
        }

        conn.execute(
            "INSERT INTO media_items
                (ftp_path, ftp_relative_path, filename, size_bytes, title, year, season, episode, episode_end,
                 resolution, codec, audio_codec, hdr, languages, release_type, release_group,
                 media_type, indexed_at, video_encoder, bit_depth, account_id)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,COALESCE(?18, ?19),?20,?21,?22)
             ON CONFLICT(account_id, ftp_path) DO UPDATE SET
                ftp_relative_path=excluded.ftp_relative_path,
                filename=excluded.filename, size_bytes=excluded.size_bytes,
                title=excluded.title, year=excluded.year,
                season=excluded.season, episode=excluded.episode, episode_end=excluded.episode_end,
                resolution=excluded.resolution, codec=excluded.codec,
                audio_codec=excluded.audio_codec, hdr=excluded.hdr,
                languages=excluded.languages,
                release_type=excluded.release_type, release_group=excluded.release_group,
                video_encoder=excluded.video_encoder, bit_depth=excluded.bit_depth,
                media_type=COALESCE(excluded.media_type, media_items.media_type),
                indexed_at=CASE WHEN ?18 IS NOT NULL THEN ?18 ELSE media_items.indexed_at END",
            params![
                path,
                relative_path,
                filename,
                size_bytes.map(|s| s as i64),
                parsed.title,
                parsed.year.map(|y| y as i64),
                parsed.season.map(|s| s as i64),
                parsed.episode.map(|e| e as i64),
                parsed.episode_end.map(|e| e as i64),
                parsed.resolution,
                parsed.codec,
                parsed.audio_codec,
                parsed.hdr,
                if parsed.languages.is_empty() { None } else { Some(parsed.languages.join(",")) },
                parsed.release_type,
                parsed.release_group,
                media_type,
                ftp_indexed_at,
                now,
                parsed.video_encoder,
                parsed.bit_depth.map(|b| b as i64),
                account_id,
            ],
        )
        .map_err(|e| e.to_string())?;

        let (id, metadata_at): (i64, Option<String>) = conn
            .query_row(
                "SELECT id, metadata_at FROM media_items WHERE account_id = ?1 AND ftp_path = ?2",
                params![account_id, path],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;

        let parsed_title = Some(parsed.title.clone());
        let parsed_year = parsed.year.map(|value| value as i64);
        let parsed_season = parsed.season.map(|value| value as i64);
        let parsed_episode = parsed.episode.map(|value| value as i64);
        let parsed_episode_end = parsed.episode_end.map(|value| value as i64);

        let existing_missing_metadata = existing
            .as_ref()
            .map(|row| {
                // metadata_at is the canonical "we already fetched TMDB" flag.
                // tmdb_id being NULL with metadata_at set means no match was found — don't retry.
                // imdb_id is intentionally excluded: TV episodes and many TMDB items have no IMDb ID,
                // so checking it caused every re-index to re-queue all existing items.
                // A row TMDB had no match for keeps metadata_at NULL; it is retried
                // once its metadata_checked_at is older than a day instead of on
                // every 15-minute index.
                row.metadata_at.is_none()
                    && !checked_within(
                        row.metadata_checked_at.as_deref(),
                        chrono::Duration::days(1),
                        chrono::Utc::now(),
                    )
            })
            .unwrap_or(false);

        let parsed_changed = existing
            .as_ref()
            .map(|row| {
                let effective_media_type = media_type
                    .map(|value| value.to_string())
                    .or_else(|| row.media_type.clone());
                row.title != parsed_title
                    || row.year != parsed_year
                    || row.season != parsed_season
                    || row.episode != parsed_episode
                    || row.episode_end != parsed_episode_end
                    || row.media_type != effective_media_type
            })
            .unwrap_or(false);

        let is_manual_match = existing
            .as_ref()
            .map(|row| row.manual_match != 0)
            .unwrap_or(false);

        if parsed_changed && !is_manual_match {
            conn.execute(
                "UPDATE media_items SET
                    tmdb_id=NULL, imdb_id=NULL, tmdb_type=NULL, tmdb_title=NULL, tmdb_year=NULL,
                    tmdb_title_en=NULL, tmdb_release_date=NULL, tmdb_overview=NULL, tmdb_overview_en=NULL, tmdb_poster=NULL, tmdb_poster_en=NULL,
                    tmdb_rating=NULL, tmdb_genres=NULL, tmdb_watch_providers=NULL, tmdb_watch_countries=NULL, metadata_at=NULL, metadata_checked_at=NULL, manual_match=0
                 WHERE id=?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        }

        let needs_metadata = if existing.is_none() {
            metadata_at.is_none()
        } else {
            existing_missing_metadata || (parsed_changed && !is_manual_match)
        };

        Ok(UpsertMediaResult {
            id,
            // Request metadata for new rows, incomplete rows, and rows whose parsed signature changed
            // (unless they were manually matched and should remain pinned).
            needs_metadata,
            is_new: existing.is_none(),
        })
    }

    fn update_tmdb_with_mode(
        &self,
        id: i64,
        movie: &crate::tmdb::TmdbMovie,
        media_type: &str,
        manual_match: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        let genres = serde_json::to_string(&movie.genre_ids).ok();
        // None = not fetched on this path (e.g. search result); preserve existing column.
        // Some(vec) = explicit value; overwrite (including with []).
        let providers_json: Option<String> = movie
            .watch_providers
            .as_ref()
            .and_then(|p| serde_json::to_string(p).ok());
        let countries_json: Option<String> = movie
            .watch_countries
            .as_ref()
            .and_then(|c| serde_json::to_string(c).ok());
        let providers_known: bool = movie.watch_providers.is_some();
        conn.execute(
            "UPDATE media_items SET
                tmdb_id=?1, imdb_id=?2, tmdb_type=?3, tmdb_title=?4, tmdb_title_en=?5, tmdb_year=?6,
                tmdb_release_date=?7, tmdb_overview=?8, tmdb_overview_en=?9, tmdb_poster=?10, tmdb_poster_en=?11,
                tmdb_rating=?12, tmdb_genres=?13,
                tmdb_watch_providers = CASE WHEN ?14 = 1 THEN ?15 ELSE tmdb_watch_providers END,
                tmdb_watch_countries = CASE WHEN ?14 = 1 THEN ?19 ELSE tmdb_watch_countries END,
                metadata_at=?16, manual_match=?17
             WHERE id=?18",
            params![
                movie.id,
                movie.imdb_id,
                media_type,
                movie.title,
                movie.title_en,
                movie.release_date.as_deref().and_then(|d| d.get(..4)),
                movie.release_date,
                movie.overview,
                movie.overview_en,
                movie.poster_path,
                movie.poster_path_en,
                movie.vote_average,
                genres,
                if providers_known { 1 } else { 0 },
                providers_json,
                now,
                if manual_match { 1 } else { 0 },
                id,
                countries_json,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Distinct (tmdb_id, tmdb_type) groups that still need watch-provider
    /// data — i.e. at least one row with that tmdb_id has NULL providers.
    /// Grouping in SQL turns a 60-episode show into one TMDB call instead of
    /// 60. Drives the "Refrescar plataformas" backfill flow.
    pub fn list_tmdb_ids_needing_watch_providers(
        &self,
    ) -> Result<Vec<(i64, String)>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT tmdb_id, COALESCE(tmdb_type, media_type, 'movie')
                 FROM media_items
                 WHERE tmdb_id IS NOT NULL AND tmdb_watch_providers IS NULL
                 GROUP BY tmdb_id, COALESCE(tmdb_type, media_type, 'movie')",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    }

    /// Write the same provider list to every row sharing a tmdb_id. Returns
    /// the affected row ids so the caller can emit per-row update events
    /// (the frontend keys its in-memory state by row id).
    pub fn update_watch_providers_by_tmdb_id(
        &self,
        tmdb_id: i64,
        found: &crate::watch::Platforms,
    ) -> Result<Vec<i64>, String> {
        let conn = self.conn.lock().unwrap();
        let json = serde_json::to_string(&found.ids).map_err(|e| e.to_string())?;
        let countries = serde_json::to_string(&found.countries).map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE media_items SET tmdb_watch_providers = ?1, tmdb_watch_countries = ?3 WHERE tmdb_id = ?2",
            params![json, tmdb_id, countries],
        )
        .map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT id FROM media_items WHERE tmdb_id = ?1")
            .map_err(|e| e.to_string())?;
        let ids = stmt
            .query_map(params![tmdb_id], |row| row.get::<_, i64>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(ids)
    }

    pub fn update_tmdb_auto(
        &self,
        id: i64,
        movie: &crate::tmdb::TmdbMovie,
        media_type: &str,
    ) -> Result<(), String> {
        self.update_tmdb_with_mode(id, movie, media_type, false)
    }

    pub fn update_tmdb_manual(
        &self,
        id: i64,
        movie: &crate::tmdb::TmdbMovie,
        media_type: &str,
    ) -> Result<(), String> {
        self.update_tmdb_with_mode(id, movie, media_type, true)
    }

    pub fn refresh_tmdb_metadata(
        &self,
        id: i64,
        movie: &crate::tmdb::TmdbMovie,
        media_type: &str,
        manual_match: bool,
    ) -> Result<(), String> {
        self.update_tmdb_with_mode(id, movie, media_type, manual_match)
    }

    /// Persist OMDb / TVDB ratings on a media row. Either side may be `None`
    /// (the corresponding service is disabled or had no data); columns are
    /// only overwritten when the new value is `Some`, so disabling OMDb later
    /// won't wipe a previously-saved IMDb rating.
    ///
    /// `mark_checked` stamps `ratings_fetched_at` with the current time. Pass
    /// it only when every configured service answered, so a failed lookup is
    /// retried on the next cycle instead of waiting out the backoff.
    pub fn update_extra_ratings(
        &self,
        id: i64,
        omdb: Option<&crate::omdb::OmdbRating>,
        tvdb: Option<&crate::tvdb::TvdbRating>,
        mark_checked: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = mark_checked.then(|| chrono::Utc::now().to_rfc3339());
        conn.execute(
            "UPDATE media_items SET
                imdb_rating       = COALESCE(?1, imdb_rating),
                imdb_votes        = COALESCE(?2, imdb_votes),
                tvdb_id           = COALESCE(?3, tvdb_id),
                tvdb_rating       = COALESCE(?4, tvdb_rating),
                ratings_fetched_at= COALESCE(?5, ratings_fetched_at)
             WHERE id = ?6",
            params![
                omdb.and_then(|o| o.imdb_rating),
                omdb.and_then(|o| o.imdb_votes),
                tvdb.and_then(|t| t.tvdb_id),
                tvdb.and_then(|t| t.rating),
                now,
                id,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }


    /// Every row with all columns. Used by backend jobs (watchlist,
    /// notifications, ratings refresh) that may need the synopsis.
    pub fn get_all_media(&self) -> Result<Vec<MediaItem>, String> {
        self.query_all_media(true)
    }

    /// Every row without `tmdb_overview` / `tmdb_overview_en` (returned as
    /// NULL). This is what the Library loads on start-up: the synopses were
    /// most of the payload (≈ 60 % of 32 MB for 20 000 files) and are only
    /// shown on a detail page, which fetches them with `get_media_overview`.
    pub fn get_library_media(&self) -> Result<Vec<MediaItem>, String> {
        self.query_all_media(false)
    }

    /// Synopsis (Spanish, English) of one row, or None if the row is gone.
    pub fn get_media_overview(&self, id: i64) -> Result<Option<(Option<String>, Option<String>)>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT tmdb_overview, tmdb_overview_en FROM media_items WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    fn query_all_media(&self, with_overviews: bool) -> Result<Vec<MediaItem>, String> {
        let conn = self.conn.lock().unwrap();
        let overview_cols = if with_overviews {
            "tmdb_overview, tmdb_overview_en"
        } else {
            "NULL, NULL"
        };
        let sql = format!(
            "SELECT id, ftp_path, filename, size_bytes, title, year, season, episode, episode_end, \
             resolution, codec, audio_codec, languages, hdr, release_type, release_group, \
             media_type, tmdb_id, imdb_id, tmdb_type, tmdb_title, tmdb_title_en, tmdb_year, tmdb_release_date, \
             {overview_cols}, tmdb_poster, tmdb_poster_en, tmdb_rating, tmdb_genres, tmdb_watch_providers, indexed_at, metadata_at, manual_match, \
             imdb_rating, imdb_votes, tvdb_id, tvdb_rating, ratings_fetched_at, video_encoder, bit_depth, account_id, tmdb_watch_countries \
             FROM media_items ORDER BY COALESCE(tmdb_title, title, filename)"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;

        let items = stmt
            .query_map([], |row| {
                Ok(MediaItem {
                    id: row.get(0)?,
                    account_id: row.get(41)?,
                    ftp_path: row.get(1)?,
                    filename: row.get(2)?,
                    size_bytes: row.get(3)?,
                    title: row.get(4)?,
                    year: row.get(5)?,
                    season: row.get(6)?,
                    episode: row.get(7)?,
                    episode_end: row.get(8)?,
                    resolution: row.get(9)?,
                    codec: row.get(10)?,
                    audio_codec: row.get(11)?,
                    languages: row.get(12)?,
                    hdr: row.get(13)?,
                    release_type: row.get(14)?,
                    release_group: row.get(15)?,
                    video_encoder: row.get(39)?,
                    bit_depth: row.get(40)?,
                    media_type: row.get(16)?,
                    tmdb_id: row.get(17)?,
                    imdb_id: row.get(18)?,
                    tmdb_type: row.get(19)?,
                    tmdb_title: row.get(20)?,
                    tmdb_title_en: row.get(21)?,
                    tmdb_year: row.get(22)?,
                    tmdb_release_date: row.get(23)?,
                    tmdb_overview: row.get(24)?,
                    tmdb_overview_en: row.get(25)?,
                    tmdb_poster: row.get(26)?,
                    tmdb_poster_en: row.get(27)?,
                    tmdb_rating: row.get(28)?,
                    tmdb_genres: row.get(29)?,
                    tmdb_watch_providers: row.get(30)?,
                    tmdb_watch_countries: row.get(42)?,
                    indexed_at: row.get(31)?,
                    metadata_at: row.get(32)?,
                    manual_match: row.get(33)?,
                    imdb_rating: row.get(34)?,
                    imdb_votes: row.get(35)?,
                    tvdb_id: row.get(36)?,
                    tvdb_rating: row.get(37)?,
                    ratings_fetched_at: row.get(38)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        Ok(items)
    }

    pub fn get_media_type_by_path(&self, account_id: i64, ftp_path: &str) -> SqlResult<Option<String>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT media_type FROM media_items WHERE account_id = ?1 AND ftp_path = ?2",
            params![account_id, ftp_path],
            |row| row.get(0),
        ).optional()
    }

    pub fn get_tmdb_genres_by_path(&self, account_id: i64, ftp_path: &str) -> SqlResult<Option<String>> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT tmdb_genres FROM media_items WHERE account_id = ?1 AND ftp_path = ?2",
            params![account_id, ftp_path],
            |row| row.get(0),
        ).optional()
    }

    pub fn clear_item_metadata(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_items SET
                tmdb_id=NULL, imdb_id=NULL, tmdb_type=NULL, tmdb_title=NULL, tmdb_year=NULL,
                tmdb_title_en=NULL, tmdb_release_date=NULL, tmdb_overview=NULL, tmdb_overview_en=NULL, tmdb_poster=NULL, tmdb_poster_en=NULL,
                tmdb_rating=NULL, tmdb_genres=NULL, metadata_at=NULL, metadata_checked_at=NULL, manual_match=0
             WHERE id=?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_all_metadata(&self) -> Result<usize, String> {
        let conn = self.conn.lock().unwrap();
        let count = conn.execute(
            "UPDATE media_items SET
                tmdb_id=NULL, imdb_id=NULL, tmdb_type=NULL, tmdb_title=NULL, tmdb_year=NULL,
                tmdb_title_en=NULL, tmdb_release_date=NULL, tmdb_overview=NULL, tmdb_overview_en=NULL, tmdb_poster=NULL, tmdb_poster_en=NULL,
                tmdb_rating=NULL, tmdb_genres=NULL, tmdb_watch_providers=NULL, tmdb_watch_countries=NULL, metadata_at=NULL, metadata_checked_at=NULL
             WHERE COALESCE(manual_match, 0) = 0",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(count)
    }

    /// Clear metadata for all items sharing the same tmdb_id (all episodes of a show)
    pub fn clear_show_metadata(&self, tmdb_id: i64) -> Result<usize, String> {
        let conn = self.conn.lock().unwrap();
        let count = conn.execute(
            "UPDATE media_items SET
                tmdb_id=NULL, imdb_id=NULL, tmdb_type=NULL, tmdb_title=NULL, tmdb_year=NULL,
                tmdb_title_en=NULL, tmdb_release_date=NULL, tmdb_overview=NULL, tmdb_overview_en=NULL, tmdb_poster=NULL, tmdb_poster_en=NULL,
                tmdb_rating=NULL, tmdb_genres=NULL, metadata_at=NULL, metadata_checked_at=NULL, manual_match=0
             WHERE tmdb_id=?1",
            params![tmdb_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(count)
    }

    // ── Watchlist ─────────────────────────────────────────────────────────────

    pub fn add_watchlist_item(
        &self,
        user_id: i64,
        tmdb_id: i64,
        tmdb_type: &str,
        title: &str,
        title_en: Option<&str>,
        poster: Option<&str>,
        overview: Option<&str>,
        overview_en: Option<&str>,
        status: Option<&str>,
        release_date: Option<&str>,
        year: Option<i64>,
        latest_season: Option<i64>,
        scope: &str,
        auto_download: bool,
        profile_id: i64,
    ) -> Result<i64, String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO watchlist
                (user_id, tmdb_id, tmdb_type, title, title_en, poster, overview, overview_en,
                 status, release_date, year, latest_season, scope, auto_download, profile_id, added_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,datetime('now'))
             ON CONFLICT(user_id, tmdb_id) DO UPDATE SET
                scope         = excluded.scope,
                auto_download = excluded.auto_download,
                profile_id    = excluded.profile_id",
            params![
                user_id, tmdb_id, tmdb_type, title, title_en, poster, overview, overview_en,
                status, release_date, year, latest_season, scope, auto_download as i64, profile_id,
            ],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        Ok(id)
    }

    pub fn get_watchlist(&self, user_id: i64) -> Result<Vec<WatchlistItem>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                &format!("SELECT w.id, w.user_id, w.tmdb_id, w.tmdb_type, w.title, w.title_en,
                        w.poster, w.overview, w.overview_en, w.status, w.release_date,
                        w.year, w.latest_season, w.next_episode_date, w.scope, w.auto_download,
                        w.profile_id, w.added_at,
                        COUNT(m.id) AS library_count,
                        CASE WHEN COUNT(m.id) > 0 THEN 'available' ELSE 'pending' END AS library_status
                 FROM watchlist w
                 LEFT JOIN media_items m ON m.tmdb_id = w.tmdb_id AND {WATCHLIST_TYPE_MATCH}
                 WHERE w.user_id = ?1
                 GROUP BY w.id
                 ORDER BY w.added_at DESC"),
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id], |row| {
                Ok(WatchlistItem {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    tmdb_id: row.get(2)?,
                    tmdb_type: row.get(3)?,
                    title: row.get(4)?,
                    title_en: row.get(5)?,
                    poster: row.get(6)?,
                    overview: row.get(7)?,
                    overview_en: row.get(8)?,
                    status: row.get(9)?,
                    release_date: row.get(10)?,
                    year: row.get(11)?,
                    latest_season: row.get(12)?,
                    next_episode_date: row.get(13)?,
                    scope: row.get(14)?,
                    auto_download: row.get(15)?,
                    profile_id: row.get(16)?,
                    added_at: row.get(17)?,
                    library_count: row.get(18)?,
                    library_status: row.get(19)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn remove_watchlist_item(&self, id: i64, user_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM watchlist WHERE id=?1 AND user_id=?2",
            params![id, user_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_watchlist_item(
        &self,
        id: i64,
        user_id: i64,
        scope: &str,
        auto_download: bool,
        profile_id: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE watchlist SET scope=?3, auto_download=?4, profile_id=?5 WHERE id=?1 AND user_id=?2",
            params![id, user_id, scope, auto_download as i64, profile_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn check_watchlist_item(
        &self,
        tmdb_id: i64,
        user_id: i64,
    ) -> Result<Option<WatchlistItem>, String> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            &format!("SELECT w.id, w.user_id, w.tmdb_id, w.tmdb_type, w.title, w.title_en,
                    w.poster, w.overview, w.overview_en, w.status, w.release_date,
                    w.year, w.latest_season, w.next_episode_date, w.scope, w.auto_download,
                    w.profile_id, w.added_at,
                    COUNT(m.id) AS library_count,
                    CASE WHEN COUNT(m.id) > 0 THEN 'available' ELSE 'pending' END AS library_status
             FROM watchlist w
             LEFT JOIN media_items m ON m.tmdb_id = w.tmdb_id AND {WATCHLIST_TYPE_MATCH}
             WHERE w.tmdb_id=?1 AND w.user_id=?2
             GROUP BY w.id"),
            params![tmdb_id, user_id],
            |row| {
                Ok(WatchlistItem {
                    id: row.get(0)?,
                    user_id: row.get(1)?,
                    tmdb_id: row.get(2)?,
                    tmdb_type: row.get(3)?,
                    title: row.get(4)?,
                    title_en: row.get(5)?,
                    poster: row.get(6)?,
                    overview: row.get(7)?,
                    overview_en: row.get(8)?,
                    status: row.get(9)?,
                    release_date: row.get(10)?,
                    year: row.get(11)?,
                    latest_season: row.get(12)?,
                    next_episode_date: row.get(13)?,
                    scope: row.get(14)?,
                    auto_download: row.get(15)?,
                    profile_id: row.get(16)?,
                    added_at: row.get(17)?,
                    library_count: row.get(18)?,
                    library_status: row.get(19)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn get_watchlist_library_coverage(
        &self,
        tmdb_id: i64,
    ) -> Result<Vec<WatchlistCoverageItem>, String> {
        // Build a set of ftp_paths that were explicitly downloaded via the queue
        // (status = Done) and whose file is still on disk, complete.
        let done_paths: std::collections::HashSet<String> = {
            let downloaded_items = self.load_download_state().unwrap_or_default();
            downloaded_items
                .into_iter()
                .filter(|d| matches!(d.status, crate::downloads::DownloadStatus::Done))
                .filter(|d| crate::downloads::finished_file_problem(d).is_none())
                .map(|d| d.ftp_path)
                .collect()
        };

        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT season, episode, filename, resolution, ftp_path
                 FROM media_items
                 WHERE tmdb_id=?1
                 ORDER BY season, episode",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![tmdb_id], |row| {
                let ftp_path: String = row.get(4)?;
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, ftp_path))
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            let (season, episode, filename, resolution, ftp_path) =
                row.map_err(|e| e.to_string())?;
            let downloaded = done_paths.contains(&ftp_path);
            out.push(WatchlistCoverageItem {
                season,
                episode,
                filename,
                resolution,
                ftp_path,
                downloaded,
            });
        }
        Ok(out)
    }

    /// Returns all media_items that match an auto_download=1 watchlist entry.
    /// Used by the post-indexing trigger to auto-queue new files.
    pub fn get_watchlist_auto_download_candidates(&self) -> Result<Vec<WatchlistAutoItem>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                &format!("SELECT m.ftp_path, m.filename, m.tmdb_id,
                        m.media_type, m.tmdb_genres, COALESCE(m.tmdb_title, m.title),
                        m.resolution, m.release_type, m.hdr, m.codec, m.audio_codec,
                        m.size_bytes, w.profile_id, m.season, m.episode, m.ftp_relative_path,
                        w.scope, w.latest_season, m.account_id
                 FROM media_items m
                 INNER JOIN watchlist w
                    ON w.tmdb_id = m.tmdb_id AND w.auto_download = 1 AND w.user_id = 0
                   AND {WATCHLIST_TYPE_MATCH}"),
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(WatchlistAutoItem {
                    ftp_path: row.get(0)?,
                    filename: row.get(1)?,
                    tmdb_id: row.get(2)?,
                    media_type: row.get(3)?,
                    tmdb_genres: row.get(4)?,
                    media_title: row.get(5)?,
                    resolution: row.get(6)?,
                    release_type: row.get(7)?,
                    hdr: row.get(8)?,
                    codec: row.get(9)?,
                    audio_codec: row.get(10)?,
                    size_bytes: row.get(11)?,
                    profile_id: row.get(12)?,
                    season: row.get(13)?,
                    episode: row.get(14)?,
                    ftp_relative_path: row.get(15)?,
                    scope: row.get(16)?,
                    latest_season: row.get(17)?,
                    account_id: row.get(18)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Marks (or, with `enabled = false`, unmarks) a request to download by
    /// itself once its title is on the FTP.
    pub fn set_peticion_autodl(
        &self,
        account_id: i64,
        peticion_id: i64,
        tmdb_id: i64,
        tmdb_type: &str,
        season: Option<i64>,
        title: &str,
        profile_id: i64,
        enabled: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if enabled {
            conn.execute(
                "INSERT INTO peticion_autodl (account_id, peticion_id, tmdb_id, tmdb_type, season, title, profile_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(account_id, peticion_id) DO UPDATE SET
                    tmdb_id = excluded.tmdb_id, tmdb_type = excluded.tmdb_type,
                    season = excluded.season, title = excluded.title,
                    profile_id = excluded.profile_id",
                params![account_id, peticion_id, tmdb_id, tmdb_type, season, title, profile_id],
            )
        } else {
            conn.execute(
                "DELETE FROM peticion_autodl WHERE account_id = ?1 AND peticion_id = ?2",
                params![account_id, peticion_id],
            )
        }
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Requests marked to download by themselves, with their quality profile.
    pub fn peticion_autodl_list(&self) -> Result<Vec<PeticionAutodl>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT account_id, peticion_id, profile_id FROM peticion_autodl ORDER BY account_id, peticion_id")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok(PeticionAutodl { account_id: r.get(0)?, peticion_id: r.get(1)?, profile_id: r.get(2)? }))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// Indexed files that belong to a request marked to download by itself:
    /// same TMDB id and type, and for a request of one TV season only that
    /// season's files. Shaped like the watchlist candidates (scope "all") so
    /// the same trigger picks the best release and keeps the grab history.
    pub fn get_peticion_auto_download_candidates(&self) -> Result<Vec<WatchlistAutoItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                &format!("SELECT m.ftp_path, m.filename, m.tmdb_id,
                        m.media_type, m.tmdb_genres, COALESCE(m.tmdb_title, m.title),
                        m.resolution, m.release_type, m.hdr, m.codec, m.audio_codec,
                        m.size_bytes, w.profile_id, m.season, m.episode, m.ftp_relative_path, m.account_id
                 FROM media_items m
                 INNER JOIN peticion_autodl w
                    ON w.tmdb_id = m.tmdb_id AND {WATCHLIST_TYPE_MATCH}
                   AND (w.tmdb_type <> 'tv' OR w.season IS NULL OR m.season = w.season)"),
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(WatchlistAutoItem {
                    ftp_path: row.get(0)?,
                    filename: row.get(1)?,
                    tmdb_id: row.get(2)?,
                    media_type: row.get(3)?,
                    tmdb_genres: row.get(4)?,
                    media_title: row.get(5)?,
                    resolution: row.get(6)?,
                    release_type: row.get(7)?,
                    hdr: row.get(8)?,
                    codec: row.get(9)?,
                    audio_codec: row.get(10)?,
                    size_bytes: row.get(11)?,
                    profile_id: row.get(12)?,
                    season: row.get(13)?,
                    episode: row.get(14)?,
                    ftp_relative_path: row.get(15)?,
                    scope: "all".to_string(),
                    latest_season: None,
                    account_id: row.get(16)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// What Plex, Emby and other programs may know an indexed file's title by:
    /// title, English title, year and IMDb id.
    pub fn title_identity(
        &self,
        account_id: i64,
        ftp_path: &str,
    ) -> Result<(Option<String>, Option<String>, Option<i64>, Option<String>), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT COALESCE(tmdb_title, title), tmdb_title_en, COALESCE(CAST(tmdb_year AS INTEGER), year), imdb_id
             FROM media_items WHERE account_id = ?1 AND ftp_path = ?2",
            params![account_id, ftp_path],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|e| e.to_string())
    }

    /// Records that a watchlist file has been auto-grabbed, keyed on its
    /// root-independent relative path. `INSERT OR IGNORE` so repeated calls are
    /// harmless. See [`is_watchlist_grabbed`].
    pub fn record_watchlist_grab(
        &self,
        ftp_relative_path: &str,
        ftp_path: &str,
        tmdb_id: i64,
        filename: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO watchlist_grabbed
                (ftp_relative_path, ftp_path, tmdb_id, filename, grabbed_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                ftp_relative_path,
                ftp_path,
                tmdb_id,
                filename,
                chrono::Utc::now().to_rfc3339()
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Returns true if the given relative path has already been auto-grabbed.
    pub fn is_watchlist_grabbed(&self, ftp_relative_path: &str) -> Result<bool, String> {
        let conn = self.conn.lock().unwrap();
        let found: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM watchlist_grabbed WHERE ftp_relative_path = ?1",
                params![ftp_relative_path],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(found.is_some())
    }

    /// Releases of one film (`season` and `episode` empty) or episode that
    /// were auto-grabbed under any path. Grab history is keyed on the path, and
    /// a season folder renamed on the server (to its standard name) gives its
    /// episodes new paths: without this they would be downloaded again.
    pub fn watchlist_grabs_of(
        &self,
        tmdb_id: i64,
        season: Option<i64>,
        episode: Option<i64>,
    ) -> Result<Vec<WatchlistGrab>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT ftp_path, filename FROM watchlist_grabbed WHERE tmdb_id = ?1 ORDER BY grabbed_at")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![tmdb_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            let (ftp_path, filename) = row.map_err(|e| e.to_string())?;
            let filename = filename.unwrap_or_else(|| ftp_path.rsplit('/').next().unwrap_or("").to_string());
            if is_release_of(&crate::parser::parse_media_path(&ftp_path, &filename), season, episode) {
                out.push(WatchlistGrab { ftp_path, filename });
            }
        }
        Ok(out)
    }

    /// A folder on the server was renamed from `old_dir` to `new_dir` (both
    /// full server paths): move the indexed files and the watchlist grab
    /// history under it to the new path, keeping their metadata, so the
    /// library shows them at once and nothing is grabbed again. Returns how
    /// many indexed files moved.
    pub fn rename_ftp_dir(&self, account_id: i64, old_dir: &str, new_dir: &str, ftp_root: &str) -> Result<usize, String> {
        let old = format!("{}/", old_dir.trim_end_matches('/'));
        let new = format!("{}/", new_dir.trim_end_matches('/'));
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let moved: Vec<(i64, String)> = {
            let mut stmt = tx
                .prepare("SELECT id, ftp_path FROM media_items WHERE account_id = ?2 AND substr(ftp_path, 1, length(?1)) = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![old, account_id], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
        };
        for (id, path) in &moved {
            let new_path = format!("{new}{}", &path[old.len()..]);
            let rel = Self::compute_relative_path(&new_path, ftp_root);
            tx.execute(
                "UPDATE media_items SET ftp_path = ?1, ftp_relative_path = ?2 WHERE id = ?3",
                params![new_path, rel, id],
            )
            .map_err(|e| e.to_string())?;
        }
        let grabbed: Vec<(String, String)> = {
            let mut stmt = tx
                .prepare("SELECT ftp_relative_path, ftp_path FROM watchlist_grabbed WHERE substr(ftp_path, 1, length(?1)) = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![old], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
        };
        for (rel, path) in grabbed {
            let new_path = format!("{new}{}", &path[old.len()..]);
            let new_rel = Self::compute_relative_path(&new_path, ftp_root);
            // OR IGNORE: the new path may already be recorded (harmless).
            tx.execute(
                "UPDATE OR IGNORE watchlist_grabbed SET ftp_path = ?1, ftp_relative_path = ?2 WHERE ftp_relative_path = ?3",
                params![new_path, new_rel, rel],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(moved.len())
    }

    // ── Quality Profiles ─────────────────────────────────────────────────────

    pub fn get_quality_profiles(&self) -> Result<Vec<QualityProfile>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, name, min_resolution, preferred_resolution, prefer_hdr,
                        preferred_codecs, preferred_audio_codecs, preferred_release_types,
                        min_size_gb, max_size_gb, is_builtin, created_at, allow_upgrades
                 FROM quality_profiles ORDER BY id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(QualityProfile {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    min_resolution: row.get(2)?,
                    preferred_resolution: row.get(3)?,
                    prefer_hdr: row.get::<_, i64>(4)? != 0,
                    preferred_codecs: row.get(5)?,
                    preferred_audio_codecs: row.get(6)?,
                    preferred_release_types: row.get(7)?,
                    min_size_gb: row.get(8)?,
                    max_size_gb: row.get(9)?,
                    is_builtin: row.get::<_, i64>(10)? != 0,
                    created_at: row.get(11)?,
                    allow_upgrades: row.get::<_, i64>(12)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn create_quality_profile(
        &self,
        name: &str,
        min_resolution: Option<&str>,
        preferred_resolution: Option<&str>,
        prefer_hdr: bool,
        preferred_codecs: &str,
        preferred_audio_codecs: &str,
        preferred_release_types: &str,
        min_size_gb: Option<f64>,
        max_size_gb: Option<f64>,
        allow_upgrades: bool,
    ) -> Result<QualityProfile, String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO quality_profiles
                (name, min_resolution, preferred_resolution, prefer_hdr,
                 preferred_codecs, preferred_audio_codecs, preferred_release_types,
                 min_size_gb, max_size_gb, allow_upgrades)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                name, min_resolution, preferred_resolution, prefer_hdr as i64,
                preferred_codecs, preferred_audio_codecs, preferred_release_types,
                min_size_gb, max_size_gb, allow_upgrades as i64
            ],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        conn.query_row(
            "SELECT id, name, min_resolution, preferred_resolution, prefer_hdr,
                    preferred_codecs, preferred_audio_codecs, preferred_release_types,
                    min_size_gb, max_size_gb, is_builtin, created_at, allow_upgrades
             FROM quality_profiles WHERE id=?1",
            params![id],
            |row| Ok(QualityProfile {
                id: row.get(0)?,
                name: row.get(1)?,
                min_resolution: row.get(2)?,
                preferred_resolution: row.get(3)?,
                prefer_hdr: row.get::<_, i64>(4)? != 0,
                preferred_codecs: row.get(5)?,
                preferred_audio_codecs: row.get(6)?,
                preferred_release_types: row.get(7)?,
                min_size_gb: row.get(8)?,
                max_size_gb: row.get(9)?,
                is_builtin: row.get::<_, i64>(10)? != 0,
                created_at: row.get(11)?,
                allow_upgrades: row.get::<_, i64>(12)? != 0,
            }),
        )
        .map_err(|e| e.to_string())
    }

    pub fn update_quality_profile(
        &self,
        id: i64,
        name: &str,
        min_resolution: Option<&str>,
        preferred_resolution: Option<&str>,
        prefer_hdr: bool,
        preferred_codecs: &str,
        preferred_audio_codecs: &str,
        preferred_release_types: &str,
        min_size_gb: Option<f64>,
        max_size_gb: Option<f64>,
        allow_upgrades: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE quality_profiles SET name=?2, min_resolution=?3, preferred_resolution=?4,
             prefer_hdr=?5, preferred_codecs=?6, preferred_audio_codecs=?7,
             preferred_release_types=?8, min_size_gb=?9, max_size_gb=?10, allow_upgrades=?11 WHERE id=?1",
            params![
                id, name, min_resolution, preferred_resolution, prefer_hdr as i64,
                preferred_codecs, preferred_audio_codecs, preferred_release_types,
                min_size_gb, max_size_gb, allow_upgrades as i64
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_quality_profile(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        // Reset any watchlist items referencing this profile to 0 (no profile)
        conn.execute(
            "UPDATE watchlist SET profile_id=0 WHERE profile_id=?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM quality_profiles WHERE id=?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ── Request server ("peticiones") accounts ───────────────────────────────

    pub fn get_peticiones_account(&self, user_id: i64, account_id: i64) -> Result<Option<PeticionesAccount>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT server_url, username, role, token FROM peticiones_accounts WHERE user_id = ?1 AND account_id = ?2",
            params![user_id, account_id],
            |row| {
                Ok(PeticionesAccount {
                    server_url: row.get(0)?,
                    username: row.get(1)?,
                    role: row.get(2)?,
                    token: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn upsert_peticiones_account(
        &self,
        user_id: i64,
        account_id: i64,
        server_url: &str,
        username: &str,
        role: &str,
        token: &str,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO peticiones_accounts (user_id, account_id, server_url, username, role, token, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(user_id, account_id) DO UPDATE SET
                 server_url = excluded.server_url,
                 username   = excluded.username,
                 role       = excluded.role,
                 token      = excluded.token,
                 created_at = excluded.created_at",
            params![user_id, account_id, server_url, username, role, token, chrono::Utc::now().to_rfc3339()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Every link to a request server: (user, FTP account).
    pub fn peticiones_links(&self) -> Result<Vec<(i64, i64)>, String> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare("SELECT user_id, account_id FROM peticiones_accounts ORDER BY user_id, account_id")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
    }

    /// Linked accounts with staff rights (admin/owner) on `server_url`, as
    /// (BoxTeam user id, FTP account). The library sync reports with one of them.
    pub fn staff_peticiones_accounts(&self, server_url: &str) -> Result<Vec<(i64, i64)>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT user_id, account_id FROM peticiones_accounts
                 WHERE server_url = ?1 AND role IN ('owner','admin')
                 ORDER BY CASE role WHEN 'owner' THEN 0 ELSE 1 END, user_id, account_id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![server_url], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// Library rows whose path names a "{tmdb-…}" / "{imdb-…}" tag, for the
    /// request-server sync: (ftp_path, filename, tmdb_id, imdb_id, tmdb_type,
    /// season, episode, episode_end). Only of these FTP accounts.
    pub fn tagged_library_rows(
        &self,
        account_ids: &[i64],
    ) -> Result<Vec<crate::peticiones::TaggedRow>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT ftp_path, filename, tmdb_id, imdb_id, tmdb_type, season, episode, episode_end, resolution
                 FROM media_items
                 WHERE (ftp_path LIKE '%tmdb%' OR ftp_path LIKE '%imdb%')
                   AND account_id IN (SELECT value FROM json_each(?1))",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![serde_json::json!(account_ids).to_string()], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// Every user's session on the request server of one FTP account.
    pub fn peticiones_sessions_of(&self, account_id: i64) -> Result<Vec<PeticionesAccount>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT server_url, username, role, token FROM peticiones_accounts WHERE account_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account_id], |r| {
                Ok(PeticionesAccount { server_url: r.get(0)?, username: r.get(1)?, role: r.get(2)?, token: r.get(3)? })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn delete_peticiones_account(&self, user_id: i64, account_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM peticiones_accounts WHERE user_id = ?1 AND account_id = ?2",
            params![user_id, account_id],
        )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ── Telegram personal subscriptions ──────────────────────────────────────

    pub fn get_telegram_sub(&self, user_id: i64) -> Result<Option<TelegramSub>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT user_id, telegram_bot_token, telegram_chat_id, notify_new_content, notify_downloads, created_at
                 FROM telegram_subscriptions WHERE user_id=?1",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query(params![user_id]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            Ok(Some(TelegramSub {
                user_id: row.get(0).map_err(|e| e.to_string())?,
                telegram_bot_token: row.get(1).map_err(|e| e.to_string())?,
                telegram_chat_id: row.get(2).map_err(|e| e.to_string())?,
                notify_new_content: row.get::<_, i64>(3).map_err(|e| e.to_string())? != 0,
                notify_downloads: row.get::<_, i64>(4).map_err(|e| e.to_string())? != 0,
                created_at: row.get(5).map_err(|e| e.to_string())?,
            }))
        } else {
            Ok(None)
        }
    }

    pub fn upsert_telegram_sub(
        &self,
        user_id: i64,
        bot_token: &str,
        chat_id: &str,
        notify_new_content: bool,
        notify_downloads: bool,
    ) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO telegram_subscriptions
                 (user_id, telegram_bot_token, telegram_chat_id, notify_new_content, notify_downloads, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(user_id) DO UPDATE SET
                 telegram_bot_token = excluded.telegram_bot_token,
                 telegram_chat_id   = excluded.telegram_chat_id,
                 notify_new_content = excluded.notify_new_content,
                 notify_downloads   = excluded.notify_downloads",
            params![
                user_id,
                bot_token,
                chat_id,
                notify_new_content as i64,
                notify_downloads as i64,
                now,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_telegram_sub(&self, user_id: i64) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM telegram_subscriptions WHERE user_id=?1",
            params![user_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Returns all active personal subscribers (for broadcast notifications).
    pub fn list_telegram_subs(&self) -> Result<Vec<TelegramSub>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT user_id, telegram_bot_token, telegram_chat_id, notify_new_content, notify_downloads, created_at
                 FROM telegram_subscriptions",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(TelegramSub {
                    user_id: row.get(0)?,
                    telegram_bot_token: row.get(1)?,
                    telegram_chat_id: row.get(2)?,
                    notify_new_content: row.get::<_, i64>(3)? != 0,
                    notify_downloads: row.get::<_, i64>(4)? != 0,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

}

// ── Fix 2: SQLite transaction tests ─────────────────────────────────────────

#[cfg(test)]
impl Db {
    /// Fresh in-memory Db with the schema applied.
    pub(crate) fn in_memory_for_tests() -> Db {
        let conn = Connection::open_in_memory().expect("in-memory db");
        Self::apply_migrations(&conn).expect("migrations");
        Db {
            conn: Arc::new(Mutex::new(conn)),
            data_dir: std::env::temp_dir(),
            is_portable: false,
        }
    }

    pub(crate) fn set_config_for_tests(&self, key: &str, value: &str) {
        self.conn.lock().unwrap()
            .execute("INSERT OR REPLACE INTO app_config (key, value) VALUES (?1, ?2)", params![key, value])
            .expect("set config");
    }

    /// File-backed Db at an explicit path with production tuning (WAL, pragmas).
    pub(crate) fn open_at_for_tests(path: &std::path::Path) -> Db {
        let conn = Connection::open(path).expect("open bench db");
        Self::tune_connection(&conn).expect("tune");
        Self::apply_migrations(&conn).expect("migrations");
        Db {
            conn: Arc::new(Mutex::new(conn)),
            data_dir: path.parent().map(|p| p.to_path_buf()).unwrap_or_default(),
            is_portable: false,
        }
    }

    /// Fill every row with realistic-size TMDB metadata (one tmdb_id per title,
    /// so episodes of a show share it like they do after a real match).
    pub(crate) fn fill_synthetic_metadata_for_tests(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        let rows: Vec<(i64, String)> = {
            let mut stmt = conn
                .prepare("SELECT id, COALESCE(title, filename) FROM media_items")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            mapped.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        let mut ids: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
        let overview = "Una historia sobre ".to_string() + &"personajes que se enfrentan a decisiones difíciles. ".repeat(6);
        conn.execute_batch("BEGIN").map_err(|e| e.to_string())?;
        {
            let mut upd = conn
                .prepare(
                    "UPDATE media_items SET tmdb_id=?1, tmdb_type=media_type, tmdb_title=?2, tmdb_title_en=?2,
                     tmdb_year='2020', tmdb_release_date='2020-05-01', tmdb_overview=?3, tmdb_overview_en=?3,
                     tmdb_poster=?4, tmdb_poster_en=?4, tmdb_rating=7.1, tmdb_genres='[18,53,80]',
                     tmdb_watch_providers='[8,337]', metadata_at='2026-11-01T00:00:00Z', imdb_id=?5
                     WHERE id=?6",
                )
                .map_err(|e| e.to_string())?;
            for (id, title) in rows {
                let next = ids.len() as i64 + 1000;
                let tmdb_id = *ids.entry(title.clone()).or_insert(next);
                upd.execute(params![
                    tmdb_id,
                    title,
                    overview,
                    format!("/p{tmdb_id:07}abcdefghijklmnop.jpg"),
                    format!("tt{tmdb_id:07}"),
                    id
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
        Ok(())
    }
}

/// Case- and accent-insensitive title comparison, ignoring punctuation.
fn titles_equivalent(a: &str, b: &str) -> bool {
    let norm = |s: &str| -> String {
        s.to_lowercase()
            .chars()
            .map(|c| match c {
                'á' | 'à' | 'ä' | 'â' => 'a',
                'é' | 'è' | 'ë' | 'ê' => 'e',
                'í' | 'ì' | 'ï' | 'î' => 'i',
                'ó' | 'ò' | 'ö' | 'ô' => 'o',
                'ú' | 'ù' | 'ü' | 'û' => 'u',
                'ñ' => 'n',
                other => other,
            })
            .filter(|c| c.is_alphanumeric())
            .collect()
    };
    let (a, b) = (norm(a), norm(b));
    !a.is_empty() && a == b
}

/// Whether a stored title is a known mis-parse that the current parser fixes:
/// a generic category name, or a title cut short at a word-like tag.
fn needs_title_repair(stored: &str, new_title: &str) -> bool {
    let stored = stored.trim();
    if new_title.is_empty() || stored.eq_ignore_ascii_case(new_title) {
        return false;
    }
    if crate::parser::is_generic_category_title(new_title) {
        return false;
    }
    if crate::parser::is_generic_category_title(stored) {
        return true;
    }
    let s = stored.to_lowercase();
    let n = new_title.to_lowercase();
    // Title cut short right before a word-like tag ("Lo Que" ← "Lo Que Por Amor").
    if s.is_empty() || n.len() <= s.len() || !n.starts_with(&s) {
        return false;
    }
    n[s.len()..]
        .split_whitespace()
        .next()
        .is_some_and(crate::parser::is_wordlike_tag)
}

/// Whether a file's id tags call for a fresh match: it has a tag and is
/// unmatched, or its stored match is a different TMDB / IMDb entry.
fn tag_disagrees_with_match(
    tag_tmdb: Option<i64>,
    tag_imdb: Option<&str>,
    stored_tmdb: Option<i64>,
    stored_imdb: Option<&str>,
) -> bool {
    let tag_imdb = tag_imdb.map(str::trim).filter(|s| !s.is_empty());
    if tag_tmdb.is_none() && tag_imdb.is_none() {
        return false;
    }
    let Some(stored) = stored_tmdb else {
        return true;
    };
    if let Some(tag) = tag_tmdb {
        return tag != stored;
    }
    match (tag_imdb, stored_imdb.map(str::trim).filter(|s| !s.is_empty())) {
        (Some(tag), Some(stored)) => !tag.eq_ignore_ascii_case(stored),
        // Matched, but we can't compare: leave the match alone.
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    #[test]
    fn migrate_legacy_dir_renames_once_and_keeps_existing_new_dir() {
        let root = std::env::temp_dir().join(format!("boxteam-migrate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let legacy = root.join("oscata-tauri");
        let new = root.join("boxteam");
        std::fs::create_dir_all(&legacy).expect("create legacy");
        std::fs::write(legacy.join("library.db"), b"db").expect("write db");

        // First boot after the rename: legacy folder is moved.
        assert_eq!(Db::migrate_legacy_dir(&legacy, new.clone()), new);
        assert!(new.join("library.db").exists());
        assert!(!legacy.exists());

        // A later stray legacy folder never overwrites the new one.
        std::fs::create_dir_all(&legacy).expect("recreate legacy");
        assert_eq!(Db::migrate_legacy_dir(&legacy, new.clone()), new);
        assert!(legacy.exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    /// Helper: open an in-memory Db for testing (bypasses file I/O).
    #[test]
    fn titles_without_a_platform_in_spain_are_looked_up_again_once() {
        let db = in_memory_db();
        {
            let conn = db.conn.lock().unwrap();
            for (id, providers) in [(1, "'[]'"), (2, "'[8]'")] {
                conn.execute(
                    &format!("INSERT INTO media_items (ftp_path, filename, tmdb_id, tmdb_type, tmdb_watch_providers) VALUES ('/{id}', 'f', {id}, 'movie', {providers})"),
                    [],
                )
                .unwrap();
            }
            Db::look_abroad_once(&conn).unwrap();
        }
        assert_eq!(db.list_tmdb_ids_needing_watch_providers().unwrap(), [(1, "movie".to_string())]);
        // In no country: looked up, and that is that.
        db.update_watch_providers_by_tmdb_id(1, &Default::default()).unwrap();
        Db::look_abroad_once(&db.conn.lock().unwrap()).unwrap();
        assert!(db.list_tmdb_ids_needing_watch_providers().unwrap().is_empty());

        let hulu = crate::watch::Countries { countries: vec!["US".into()], total: 1 };
        db.update_watch_providers_by_tmdb_id(1, &crate::watch::Platforms { ids: vec![15], countries: [(15, hulu)].into() }).unwrap();
        let sent = serde_json::to_value(db.query_all_media(false).unwrap()).unwrap();
        let film = sent.as_array().unwrap().iter().find(|m| m["tmdb_id"] == 1).unwrap();
        assert_eq!(film["tmdb_watch_countries"]["15"]["countries"][0], "US");
    }

    fn in_memory_db() -> Db {
        let conn = Connection::open_in_memory().expect("in-memory db");
        Db::apply_migrations(&conn).expect("migrations");
        Db {
            conn: Arc::new(Mutex::new(conn)),
            data_dir: std::path::PathBuf::from("/tmp/boxteam-test"),
            is_portable: false,
        }
    }

    /// Minimal ParsedMedia for inserting test rows.
    fn parsed(title: &str) -> crate::parser::ParsedMedia {
        crate::parser::ParsedMedia {
            title: title.to_string(),
            year: None,
            season: None,
            episode: None,
            episode_end: None,
            resolution: None,
            codec: None,
            audio_codec: None,
            audio_channels: None,
            hdr: None,
            video_encoder: None,
            bit_depth: None,
            languages: vec![],
            release_type: None,
            release_group: None,
            tmdb_id: None,
            imdb_id: None,
        }
    }

    #[test]
    fn encoder_and_bit_depth_are_stored_and_listed() {
        let db = in_memory_db();
        let file = "Late Fame (2026.BDRIP.1080P.HEVC.X265.10BIT.SPA.EAC3 5.1) {tmdb-1}.mkv";
        let p = crate::parser::parse_media_path(&format!("/Peliculas/{file}"), file);
        db.upsert_media(MAIN_ACCOUNT, &format!("/Peliculas/{file}"), file, Some(1), &p, Some("movie"), None, "/")
            .expect("upsert");
        let items = db.get_all_media().expect("list");
        let it = items.iter().find(|i| i.filename == file).expect("row");
        assert_eq!(it.video_encoder.as_deref(), Some("x265"));
        assert_eq!(it.bit_depth, Some(10));
    }

    #[test]
    fn library_list_leaves_out_overviews_and_they_load_per_item() {
        let db = in_memory_db();
        let r = db
            .upsert_media(MAIN_ACCOUNT, "/m/A (2020)/a.mkv", "a.mkv", Some(1), &parsed("A"), Some("movie"), None, "/m")
            .expect("upsert");
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "UPDATE media_items SET tmdb_overview='es', tmdb_overview_en='en', tmdb_title='A' WHERE id=?1",
                params![r.id],
            )
            .expect("update");
        }
        let list = db.get_library_media().expect("list");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].tmdb_title.as_deref(), Some("A"));
        assert!(list[0].tmdb_overview.is_none() && list[0].tmdb_overview_en.is_none());

        let full = db.get_all_media().expect("full");
        assert_eq!(full[0].tmdb_overview.as_deref(), Some("es"));

        assert_eq!(
            db.get_media_overview(r.id).expect("overview"),
            Some((Some("es".to_string()), Some("en".to_string())))
        );
        assert_eq!(db.get_media_overview(r.id + 999).expect("missing"), None);
    }

    // ── Reset library / factory reset ──────────────────────────────────────

    fn seed_for_reset(db: &Db) {
        for key in [
            "ftp_host", "ftp_port", "ftp_user", "ftp_pass", "ftp_root", "tmdb_api_key",
            "default_language",
        ] {
            db.save_app_value(key, "x").expect("save config");
        }
        db.save_app_value("bootstrap_complete", "1").expect("save flag");
        db.save_app_value("webgui_enabled", "true").expect("save webgui");
        db.save_app_value("last_app_version", "0.16.0").expect("save version");
        db.save_last_indexed_at("2026-01-01T00:00:00Z").expect("save last indexed");
        db.upsert_media(MAIN_ACCOUNT, "/Peliculas/A.mkv", "A.mkv", Some(1), &parsed("A"), Some("movie"), None, "/")
            .expect("insert a");
        db.upsert_media(MAIN_ACCOUNT, "/Series/B.S01E01.mkv", "B.S01E01.mkv", Some(1), &parsed("B"), Some("tv"), None, "/")
            .expect("insert b");
    }

    #[test]
    fn library_revision_changes_with_the_library_only() {
        let db = in_memory_db();
        let empty = db.library_revision().expect("rev");
        db.upsert_media(MAIN_ACCOUNT, "/Peliculas/A.mkv", "A.mkv", Some(1), &parsed("A"), Some("movie"), None, "/")
            .expect("insert a");
        let one = db.library_revision().expect("rev");
        assert_ne!(empty, one, "a new file changes it");
        db.save_app_value("tmdb_api_key", "x").expect("save config");
        assert_eq!(one, db.library_revision().expect("rev"), "settings don't");
        db.upsert_media(MAIN_ACCOUNT, "/Peliculas/A.mkv", "A.mkv", Some(1), &parsed("A"), Some("movie"), None, "/")
            .expect("re-scan a");
        assert_eq!(one, db.library_revision().expect("rev"), "a re-scan of the same file doesn't");
        db.reset_library().expect("reset");
        assert_eq!(empty, db.library_revision().expect("rev"));
    }

    #[test]
    fn reset_library_removes_media_but_keeps_settings() {
        let db = in_memory_db();
        seed_for_reset(&db);
        assert_eq!(db.reset_library().expect("reset"), 2);
        assert_eq!(db.count_media_items().expect("count"), 0);
        assert!(db.has_config().expect("has_config"), "settings must survive");
        assert_eq!(db.load_last_indexed_at().expect("load"), None);
    }

    #[test]
    fn factory_reset_returns_to_wizard_but_keeps_web_access() {
        let db = in_memory_db();
        seed_for_reset(&db);
        assert!(db.has_config().expect("has_config"));
        db.factory_reset().expect("factory reset");
        assert_eq!(db.count_media_items().expect("count"), 0);
        assert!(!db.has_config().expect("has_config"), "wizard must show again");
        assert_eq!(db.load_app_value("bootstrap_complete").ok().flatten().as_deref(), Some("1"));
        assert_eq!(db.load_app_value("webgui_enabled").ok().flatten().as_deref(), Some("true"));
        assert_eq!(db.load_app_value("last_app_version").ok().flatten().as_deref(), Some("0.16.0"));
        assert_eq!(db.load_app_value("ftp_host").ok().flatten(), None);
        assert_eq!(db.load_last_indexed_at().expect("load"), None);
    }

    fn temp_backup_path(name: &str) -> String {
        let dir = std::env::temp_dir().join(format!("boxteam-test-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir.join("backup.db").to_string_lossy().to_string()
    }

    #[test]
    fn web_restore_keeps_current_web_access() {
        // A desktop backup: library + settings, no web users, no bootstrap flag.
        let desktop = in_memory_db();
        seed_for_reset(&desktop);
        {
            let conn = desktop.conn.lock().unwrap();
            conn.execute("DELETE FROM app_config WHERE key = 'bootstrap_complete'", []).unwrap();
            conn.execute("UPDATE app_config SET value = 'false' WHERE key = 'webgui_enabled'", []).unwrap();
        }
        let path = temp_backup_path("restore");
        desktop.export_database_to(&path).expect("export");

        // The running web instance: one admin with a session, its own web config.
        let web = in_memory_db();
        let admin = web.create_web_user("admin@example.test", "hash", "admin").expect("user");
        web.create_web_session(admin.id, "tok").expect("session");
        web.save_app_value("bootstrap_complete", "1").expect("flag");
        web.save_app_value("webgui_enabled", "true").expect("webgui");

        web.import_database_keeping_web_access(&path).expect("restore");

        assert_eq!(web.count_media_items().expect("count"), 2, "library comes from the backup");
        assert_eq!(web.load_app_value("ftp_host").ok().flatten().as_deref(), Some("x"));
        assert_eq!(web.web_user_count().expect("users"), 1, "admin survives");
        assert_eq!(web.load_app_value("bootstrap_complete").ok().flatten().as_deref(), Some("1"));
        assert_eq!(web.load_app_value("webgui_enabled").ok().flatten().as_deref(), Some("true"));
        let sessions: i64 = web.conn.lock().unwrap()
            .query_row("SELECT COUNT(*) FROM web_sessions WHERE id = 'tok'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sessions, 1, "the admin stays logged in");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn downloaded_backup_has_no_live_sessions() {
        let db = in_memory_db();
        seed_for_reset(&db);
        let admin = db.create_web_user("admin@example.test", "hash", "admin").expect("user");
        db.create_web_session(admin.id, "tok").expect("session");
        let path = temp_backup_path("download");
        db.export_database_for_download(&path).expect("export");
        let copy = Connection::open(&path).unwrap();
        let sessions: i64 = copy.query_row("SELECT COUNT(*) FROM web_sessions", [], |r| r.get(0)).unwrap();
        let users: i64 = copy.query_row("SELECT COUNT(*) FROM web_users", [], |r| r.get(0)).unwrap();
        let media: i64 = copy.query_row("SELECT COUNT(*) FROM media_items", [], |r| r.get(0)).unwrap();
        assert_eq!((sessions, users, media), (0, 1, 2));
        drop(copy);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn has_config_ignores_webgui_and_bookkeeping_keys() {
        let db = in_memory_db();
        for key in [
            "webgui_enabled", "webgui_port", "webgui_host", "webgui_app_url",
            "webgui_smtp_host", "webgui_smtp_port", "bootstrap_complete", "last_app_version",
        ] {
            db.save_app_value(key, "x").expect("save");
        }
        db.save_last_indexed_at("2026-01-01T00:00:00Z").expect("save");
        assert!(!db.has_config().expect("has_config"));
    }

    // ── folder_types: saved config is authoritative ────────────────────────

    fn folder_map(raw: &str) -> std::collections::HashMap<String, String> {
        serde_json::from_str(raw).expect("valid folder_types json")
    }

    #[test]
    fn folder_types_does_not_resurrect_a_removed_default_key() {
        // User deleted the mapping for a folder that exists in DEFAULT_FOLDER_TYPES
        // (set it to "ignore"). It must stay gone after normalization.
        let saved = r#"{"Series HD 1080p":"tv"}"#;
        let normalized = Db::normalized_folder_types(Some(saved.to_string()));
        let map = folder_map(&normalized);
        assert_eq!(map.get("Series HD 1080p").map(String::as_str), Some("tv"));
        assert!(
            !map.contains_key("Peliculas BDRemux 1080p"),
            "default key must not be re-injected over the user's saved config"
        );
    }

    #[test]
    fn folder_types_preserves_a_user_override_of_a_default() {
        // The old migration force-rewrote this key to "mixed" on every boot.
        let saved = r#"{"Peliculas y Series mas antiguas":"movie"}"#;
        let normalized = Db::normalized_folder_types(Some(saved.to_string()));
        let map = folder_map(&normalized);
        assert_eq!(
            map.get("Peliculas y Series mas antiguas").map(String::as_str),
            Some("movie"),
            "user override must survive normalization"
        );
    }

    #[test]
    fn folder_types_seeds_defaults_for_fresh_or_legacy_config() {
        let defaults = folder_map(DEFAULT_FOLDER_TYPES);
        for raw in [None, Some(String::new()), Some("{}".to_string())] {
            assert_eq!(folder_map(&Db::normalized_folder_types(raw)), defaults);
        }
        // The known legacy default also seeds the current defaults.
        let legacy = Db::normalized_folder_types(Some(LEGACY_FOLDER_TYPES.to_string()));
        assert_eq!(folder_map(&legacy), defaults);
    }

    #[test]
    fn folder_types_strips_removed_legacy_keys() {
        let saved = r#"{"Series HD 1080p X265":"tv","Series HD 1080p":"tv"}"#;
        let map = folder_map(&Db::normalized_folder_types(Some(saved.to_string())));
        assert!(!map.contains_key("Series HD 1080p X265"));
        assert_eq!(map.get("Series HD 1080p").map(String::as_str), Some("tv"));
    }

    // ── begin/commit_batch ─────────────────────────────────────────────────

    #[test]
    fn batch_upsert_produces_same_results_as_individual_upserts() {
        let db = in_memory_db();
        let ftp_root = "/Compartida";

        // Insert 3 items inside a transaction.
        db.begin_batch().expect("begin_batch");
        for i in 0..3u32 {
            let path = format!("/Compartida/Movies/file{i}.mkv");
            let filename = format!("file{i}.mkv");
            db.upsert_media(
                MAIN_ACCOUNT, &path,
                &filename,
                Some(1024),
                &parsed(&format!("Movie {i}")),
                Some("movie"),
                None,
                ftp_root,
            )
            .expect("upsert");
        }
        db.commit_batch().expect("commit_batch");

        let items = db.get_all_media().expect("get_all_media");
        assert_eq!(items.len(), 3);
        // Titles are stored; order is alphabetical by title
        let titles: Vec<_> = items.iter().filter_map(|i| i.title.as_deref()).collect();
        assert!(titles.contains(&"Movie 0"));
        assert!(titles.contains(&"Movie 1"));
        assert!(titles.contains(&"Movie 2"));
    }

    #[test]
    fn batch_upsert_is_idempotent_for_duplicate_paths() {
        let db = in_memory_db();
        let ftp_root = "/Compartida";
        let path = "/Compartida/Movies/dup.mkv";

        db.begin_batch().expect("begin");
        db.upsert_media(MAIN_ACCOUNT, path, "dup.mkv", Some(100), &parsed("Original"), Some("movie"), None, ftp_root)
            .expect("first upsert");
        db.upsert_media(MAIN_ACCOUNT, path, "dup.mkv", Some(200), &parsed("Updated"), Some("movie"), None, ftp_root)
            .expect("second upsert");
        db.commit_batch().expect("commit");

        let items = db.get_all_media().expect("get_all_media");
        // Must have exactly 1 row (upsert, not insert)
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title.as_deref(), Some("Updated"));
        assert_eq!(items[0].size_bytes, Some(200));
    }

    #[test]
    fn rollback_batch_leaves_db_unchanged() {
        let db = in_memory_db();
        let ftp_root = "/Compartida";

        db.begin_batch().expect("begin");
        db.upsert_media(
            MAIN_ACCOUNT, "/Compartida/Movies/abandoned.mkv",
            "abandoned.mkv",
            Some(999),
            &parsed("Ghost"),
            Some("movie"),
            None,
            ftp_root,
        )
        .expect("upsert");
        // Simulate failure: rollback instead of commit
        db.rollback_batch().expect("rollback");

        let items = db.get_all_media().expect("get_all_media");
        assert_eq!(items.len(), 0, "Rolled-back items must not persist");
    }

    // ── delete_media_missing_from_scan ────────────────────────────────────

    #[test]
    fn delete_missing_removes_stale_entries() {
        let db = in_memory_db();
        let ftp_root = "/Compartida";

        // Seed 3 items
        let paths = [
            "/Compartida/Movies/keep1.mkv",
            "/Compartida/Movies/keep2.mkv",
            "/Compartida/Movies/stale.mkv",
        ];
        db.begin_batch().expect("begin");
        for path in &paths {
            let filename = path.rsplit('/').next().unwrap();
            db.upsert_media(MAIN_ACCOUNT, path, filename, Some(1), &parsed(filename), Some("movie"), None, ftp_root)
                .expect("upsert");
        }
        db.commit_batch().expect("commit");

        assert_eq!(db.get_all_media().expect("get_all_media").len(), 3);

        // Simulate a new scan that no longer sees "stale.mkv"
        let current = vec![
            "/Compartida/Movies/keep1.mkv".to_string(),
            "/Compartida/Movies/keep2.mkv".to_string(),
        ];
        let removed = db
            .delete_media_missing_from_scan(MAIN_ACCOUNT, &current, &[])
            .expect("delete_missing");

        assert_eq!(removed, 1);
        let remaining = db.get_all_media().expect("get_all_media");
        assert_eq!(remaining.len(), 2);
        let paths_left: Vec<_> = remaining.iter().map(|i| i.ftp_path.as_str()).collect();
        assert!(paths_left.contains(&"/Compartida/Movies/keep1.mkv"));
        assert!(paths_left.contains(&"/Compartida/Movies/keep2.mkv"));
    }

    #[test]
    fn delete_missing_with_empty_scan_removes_all() {
        let db = in_memory_db();
        let ftp_root = "/Compartida";

        db.begin_batch().expect("begin");
        db.upsert_media(
            MAIN_ACCOUNT, "/Compartida/Movies/orphan.mkv",
            "orphan.mkv",
            Some(1),
            &parsed("Orphan"),
            Some("movie"),
            None,
            ftp_root,
        )
        .expect("upsert");
        db.commit_batch().expect("commit");

        let removed = db.delete_media_missing_from_scan(MAIN_ACCOUNT, &[], &[]).expect("delete_missing");
        assert_eq!(removed, 1);
        assert_eq!(db.get_all_media().expect("get_all_media").len(), 0);
    }

    #[test]
    fn delete_missing_is_no_op_when_all_paths_present() {
        let db = in_memory_db();
        let ftp_root = "/Compartida";
        let paths: Vec<String> = (0..5)
            .map(|i| format!("/Compartida/Movies/file{i}.mkv"))
            .collect();

        db.begin_batch().expect("begin");
        for path in &paths {
            let filename = path.rsplit('/').next().unwrap();
            db.upsert_media(MAIN_ACCOUNT, path, filename, Some(1), &parsed(filename), Some("movie"), None, ftp_root)
                .expect("upsert");
        }
        db.commit_batch().expect("commit");

        let removed = db.delete_media_missing_from_scan(MAIN_ACCOUNT, &paths, &[]).expect("delete_missing");
        assert_eq!(removed, 0);
        assert_eq!(db.get_all_media().expect("get_all_media").len(), 5);
    }

    #[test]
    fn delete_missing_keeps_rows_under_unlisted_dirs() {
        let db = in_memory_db();
        let ftp_root = "/Compartida";
        let paths = [
            "/Compartida/Movies/kept.mkv",
            "/Compartida/Movies/gone.mkv",
            "/Compartida/Series/Show/S01/e1.mkv",
            "/Compartida/Series/Show/S01/e2.mkv",
            "/Compartida/Series 100%_x/e1.mkv",
            "/Compartida/SeriesExtra/e1.mkv",
        ];
        db.begin_batch().expect("begin");
        for path in &paths {
            let filename = path.rsplit('/').next().unwrap();
            db.upsert_media(MAIN_ACCOUNT, path, filename, Some(1), &parsed(filename), Some("movie"), None, ftp_root)
                .expect("upsert");
        }
        db.commit_batch().expect("commit");

        // The crawl saw kept.mkv but could not list /Compartida/Series nor the
        // folder with LIKE wildcards in its name.
        let current = vec!["/Compartida/Movies/kept.mkv".to_string()];
        let unlisted = vec![
            "/Compartida/Series/".to_string(),
            "/Compartida/Series 100%_x".to_string(),
        ];
        let removed = db
            .delete_media_missing_from_scan(MAIN_ACCOUNT, &current, &unlisted)
            .expect("delete_missing");

        // gone.mkv was in a listed folder and SeriesExtra only shares a prefix
        // with the unlisted folder's name: both go. The rest stays.
        assert_eq!(removed, 2);
        let left: Vec<String> = db
            .get_all_media()
            .expect("get_all_media")
            .into_iter()
            .map(|i| i.ftp_path)
            .collect();
        assert_eq!(left.len(), 4);
        assert!(!left.contains(&"/Compartida/Movies/gone.mkv".to_string()));
        assert!(!left.contains(&"/Compartida/SeriesExtra/e1.mkv".to_string()));
        assert!(left.contains(&"/Compartida/Series/Show/S01/e2.mkv".to_string()));
        assert!(left.contains(&"/Compartida/Series 100%_x/e1.mkv".to_string()));
    }

    #[test]
    fn unmatched_rows_are_not_requeued_for_tmdb_on_every_index() {
        let db = in_memory_db();
        let root = "/Compartida";
        let path = "/Compartida/Movies/obscure.mkv";
        let first = db
            .upsert_media(MAIN_ACCOUNT, path, "obscure.mkv", Some(1), &parsed("Obscure"), Some("movie"), None, root)
            .expect("upsert");
        assert!(first.needs_metadata, "new rows always go to TMDB");

        // Without an answer (e.g. a network error) the next index retries it.
        let again = db
            .upsert_media(MAIN_ACCOUNT, path, "obscure.mkv", Some(1), &parsed("Obscure"), Some("movie"), None, root)
            .expect("upsert");
        assert!(again.needs_metadata);

        // TMDB answered "no match": the next 15-minute index leaves it alone.
        db.mark_metadata_checked(&[first.id]).expect("mark");
        let later = db
            .upsert_media(MAIN_ACCOUNT, path, "obscure.mkv", Some(1), &parsed("Obscure"), Some("movie"), None, root)
            .expect("upsert");
        assert!(!later.needs_metadata);
        assert!(db.metadata_checked_map().expect("map").contains_key(&first.id));

        // A day later it is retried.
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "UPDATE media_items SET metadata_checked_at = ?1 WHERE id = ?2",
                params![(chrono::Utc::now() - chrono::Duration::hours(25)).to_rfc3339(), first.id],
            )
            .unwrap();
        }
        let next_day = db
            .upsert_media(MAIN_ACCOUNT, path, "obscure.mkv", Some(1), &parsed("Obscure"), Some("movie"), None, root)
            .expect("upsert");
        assert!(next_day.needs_metadata);

        // A renamed file (new parsed title) is looked up right away.
        db.mark_metadata_checked(&[first.id]).expect("mark");
        let renamed = db
            .upsert_media(MAIN_ACCOUNT, path, "obscure.mkv", Some(1), &parsed("Obscure Fixed"), Some("movie"), None, root)
            .expect("upsert");
        assert!(renamed.needs_metadata);
        assert!(!db.metadata_checked_map().expect("map").contains_key(&first.id));
    }

    #[test]
    fn checked_within_window() {
        let now = chrono::Utc::now();
        let recent = (now - chrono::Duration::hours(2)).to_rfc3339();
        let old = (now - chrono::Duration::days(3)).to_rfc3339();
        assert!(checked_within(Some(&recent), chrono::Duration::days(1), now));
        assert!(!checked_within(Some(&old), chrono::Duration::days(1), now));
        assert!(!checked_within(None, chrono::Duration::days(1), now));
        assert!(!checked_within(Some("garbage"), chrono::Duration::days(1), now));
    }

    // ── watchlist grab-history ──────────────────────────────────────────────

    #[test]
    fn watchlist_grab_history_records_and_dedups() {
        let db = in_memory_db();
        let rel = "Movies/Foo (2020)/foo.mkv";

        // Not grabbed initially.
        assert!(!db.is_watchlist_grabbed(rel).expect("query"));

        // Record a grab → now recognised.
        db.record_watchlist_grab(rel, "/Compartida/Movies/Foo (2020)/foo.mkv", 42, "foo.mkv")
            .expect("record");
        assert!(db.is_watchlist_grabbed(rel).expect("query"));

        // Recording the same release again is a harmless no-op (PRIMARY KEY / OR IGNORE).
        db.record_watchlist_grab(rel, "/somewhere/else/foo.mkv", 42, "foo.mkv")
            .expect("record again");
        assert!(db.is_watchlist_grabbed(rel).expect("query"));

        // A different release is still eligible (not yet grabbed).
        assert!(!db
            .is_watchlist_grabbed("Movies/Bar (2021)/bar.mkv")
            .expect("query"));
    }

    #[test]
    fn renamed_season_folder_moves_rows_and_grab_history() {
        let db = in_memory_db();
        let old = "/Series/En emision/Show (2023) S03 WEB DL 1080p";
        let new = "/Series/En emision/Show (2023) S03 WEB-DL 1080p {tmdb-7}";
        {
            let conn = db.conn.lock().unwrap();
            for (path, rel) in [
                (format!("{old}/Show (2023) S03E01 WEB DL 1080p.mkv"), format!("{}/Show (2023) S03E01 WEB DL 1080p.mkv", &old[1..])),
                // A folder whose name only starts the same: untouched.
                ("/Series/En emision/Show (2023) S03 WEB DL 1080p extra/x.mkv".to_string(), String::new()),
            ] {
                conn.execute(
                    "INSERT INTO media_items (ftp_path, filename, tmdb_id, media_type, title, ftp_relative_path)
                     VALUES (?1, 'f.mkv', 7, 'tv', 'Kept title', ?2)",
                    params![path, rel],
                )
                .expect("insert");
            }
        }
        let ep = format!("{old}/Show (2023) S03E01 WEB DL 1080p.mkv");
        db.record_watchlist_grab(&ep[1..], &ep, 7, "Show (2023) S03E01 WEB DL 1080p.mkv").expect("grab");

        assert_eq!(db.rename_ftp_dir(MAIN_ACCOUNT, old, new, "/").expect("rename"), 1);

        let conn = db.conn.lock().unwrap();
        let (path, rel, title): (String, String, String) = conn
            .query_row(
                "SELECT ftp_path, ftp_relative_path, title FROM media_items WHERE ftp_path LIKE '%E01%'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .expect("row");
        assert_eq!(path, format!("{new}/Show (2023) S03E01 WEB DL 1080p.mkv"));
        assert_eq!(rel, path[1..]);
        assert_eq!(title, "Kept title");
        let untouched: i64 = conn
            .query_row("SELECT COUNT(*) FROM media_items WHERE ftp_path LIKE '%extra/x.mkv'", [], |r| r.get(0))
            .expect("count");
        assert_eq!(untouched, 1);
        drop(conn);
        assert!(db.is_watchlist_grabbed(&format!("{}/Show (2023) S03E01 WEB DL 1080p.mkv", &new[1..])).expect("q"));
    }

    #[test]
    fn grabbed_episode_is_recognised_under_any_path() {
        let db = in_memory_db();
        db.record_watchlist_grab(
            "Series/Old S03/Show (2023) S03E02 WEB DL 1080p.mkv",
            "/Series/Old S03/Show (2023) S03E02 WEB DL 1080p.mkv",
            7,
            "Show (2023) S03E02 WEB DL 1080p.mkv",
        )
        .expect("grab");
        assert_eq!(db.watchlist_grabs_of(7, Some(3), Some(2)).expect("q").len(), 1);
        assert_eq!(db.watchlist_grabs_of(7, Some(3), Some(3)).expect("q").len(), 0);
        assert_eq!(db.watchlist_grabs_of(8, Some(3), Some(2)).expect("q").len(), 0);
    }

    #[test]
    fn profiles_only_improve_copies_when_asked_to() {
        let db = in_memory_db();
        let p = db.create_quality_profile("A", None, None, false, "[]", "[]", "[]", None, None, false).expect("create");
        assert!(!p.allow_upgrades);
        db.update_quality_profile(p.id, "A", None, None, false, "[]", "[]", "[]", None, None, true).expect("update");
        let saved = db.get_quality_profiles().expect("list");
        assert!(saved.iter().find(|x| x.id == p.id).expect("saved").allow_upgrades);
        // A profile from an older version starts with it off.
        db.conn.lock().unwrap().execute("INSERT INTO quality_profiles (name) VALUES ('old')", []).expect("insert");
        assert!(!db.get_quality_profiles().expect("list").iter().find(|x| x.name == "old").expect("old").allow_upgrades);
    }

    #[test]
    fn auto_download_candidates_only_match_global_user_zero() {
        let db = in_memory_db();
        {
            let conn = db.conn.lock().unwrap();
            // A media item with a known tmdb_id.
            conn.execute(
                "INSERT INTO media_items (ftp_path, filename, tmdb_id, media_type)
                 VALUES ('/Compartida/Movies/foo.mkv', 'foo.mkv', 4242, 'movie')",
                [],
            )
            .expect("insert media");
            // An ORPHAN watchlist row under a real web user id (pre-v0.8.13 style).
            conn.execute(
                "INSERT INTO watchlist (user_id, tmdb_id, tmdb_type, title, scope, auto_download, profile_id)
                 VALUES (7, 4242, 'movie', 'Foo', 'all', 1, 1)",
                [],
            )
            .expect("insert orphan watchlist");
        }

        // Orphan (user_id=7) row must NOT drive auto-download.
        let candidates = db.get_watchlist_auto_download_candidates().expect("candidates");
        assert!(
            candidates.is_empty(),
            "orphan non-zero user_id watchlist rows must not produce candidates"
        );

        // The same row on the global house account (user_id=0) DOES match.
        {
            let conn = db.conn.lock().unwrap();
            conn.execute("UPDATE watchlist SET user_id = 0 WHERE tmdb_id = 4242", [])
                .expect("globalize");
        }
        let candidates = db.get_watchlist_auto_download_candidates().expect("candidates");
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].tmdb_id, 4242);
    }

    #[test]
    fn peticion_autodl_matches_type_and_requested_season_only() {
        let db = in_memory_db();
        {
            let conn = db.conn.lock().unwrap();
            for (path, tmdb, ty, season, ep) in [
                ("/Pelis/foo.mkv", 500, "movie", None, None),
                ("/Series/Show S01E01.mkv", 77, "tv", Some(1), Some(1)),
                ("/Series/Show S02E01.mkv", 77, "tv", Some(2), Some(1)),
                ("/Series/Show S02E02.mkv", 77, "tv", Some(2), Some(2)),
                // A movie sharing the show's TMDB id (separate namespace).
                ("/Pelis/other.mkv", 77, "movie", None, None),
            ] {
                conn.execute(
                    "INSERT INTO media_items (ftp_path, filename, tmdb_id, media_type, season, episode)
                     VALUES (?1, ?1, ?2, ?3, ?4, ?5)",
                    params![path, tmdb, ty, season, ep],
                )
                .expect("insert media");
            }
        }
        assert!(db.get_peticion_auto_download_candidates().expect("c").is_empty());

        db.set_peticion_autodl(MAIN_ACCOUNT, 10, 77, "tv", Some(2), "Show", 1, true).expect("mark");
        let mut paths: Vec<String> = db
            .get_peticion_auto_download_candidates()
            .expect("c")
            .into_iter()
            .map(|c| c.ftp_path)
            .collect();
        paths.sort();
        assert_eq!(paths, vec!["/Series/Show S02E01.mkv", "/Series/Show S02E02.mkv"]);

        // Whole show (no season) takes every season, still not the movie.
        db.set_peticion_autodl(MAIN_ACCOUNT, 10, 77, "tv", None, "Show", 1, true).expect("remark");
        assert_eq!(db.get_peticion_auto_download_candidates().expect("c").len(), 3);

        db.set_peticion_autodl(MAIN_ACCOUNT, 11, 500, "movie", None, "Foo", 1, true).expect("movie");
        // Marking again changes the profile in place.
        db.set_peticion_autodl(MAIN_ACCOUNT, 11, 500, "movie", None, "Foo", 3, true).expect("movie profile");
        assert_eq!(
            db.peticion_autodl_list().expect("list"),
            vec![
                PeticionAutodl { account_id: MAIN_ACCOUNT, peticion_id: 10, profile_id: 1 },
                PeticionAutodl { account_id: MAIN_ACCOUNT, peticion_id: 11, profile_id: 3 },
            ]
        );
        assert_eq!(
            db.get_peticion_auto_download_candidates().expect("c").iter().filter(|c| c.tmdb_id == 500).map(|c| c.profile_id).collect::<Vec<_>>(),
            vec![3]
        );
        assert_eq!(db.get_peticion_auto_download_candidates().expect("c").len(), 4);

        db.set_peticion_autodl(MAIN_ACCOUNT, 10, 77, "tv", None, "Show", 1, false).expect("unmark");
        db.set_peticion_autodl(MAIN_ACCOUNT, 11, 500, "movie", None, "Foo", 1, false).expect("unmark");
        assert!(db.peticion_autodl_list().expect("list").is_empty());
        assert!(db.get_peticion_auto_download_candidates().expect("c").is_empty());
    }

    /// End-to-end of the three behaviours requested:
    /// 1. a watchlisted item is visible on the shared global list (`user_id=0`),
    /// 2. removing it stops it from ever producing download candidates,
    /// 3. an item with auto-download disabled never produces candidates.
    #[test]
    fn watchlist_global_visibility_removal_and_auto_download_flag() {
        let db = in_memory_db();

        // A matching indexed file exists for tmdb_id 555.
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO media_items (ftp_path, filename, tmdb_id, media_type)
                 VALUES ('/Compartida/Movies/baz.mkv', 'baz.mkv', 555, 'movie')",
                [],
            )
            .expect("insert media");
        }

        // (3) auto_download = false → visible but NOT a candidate.
        let id = db
            .add_watchlist_item(0, 555, "movie", "Baz", None, None, None, None, None, None,
                Some(2020), None, "all", false, 1)
            .expect("add");
        assert_eq!(db.get_watchlist(0).expect("list").len(), 1, "must be visible on global list");
        assert!(
            db.get_watchlist_auto_download_candidates().expect("c").is_empty(),
            "auto_download=false must never produce candidates"
        );

        // Enable auto-download → now a candidate.
        db.update_watchlist_item(id, 0, "all", true, 1).expect("enable");
        assert_eq!(db.get_watchlist_auto_download_candidates().expect("c").len(), 1);

        // (1)+(2) Remove it → gone from the global list AND no candidates.
        db.remove_watchlist_item(id, 0).expect("remove");
        assert!(db.get_watchlist(0).expect("list").is_empty(), "removed for everyone");
        assert!(
            db.get_watchlist_auto_download_candidates().expect("c").is_empty(),
            "removed item must no longer download"
        );
    }

    // ── id-tagged files re-match migration ─────────────────────────────────

    #[test]
    fn tag_disagrees_with_match_cases() {
        use super::tag_disagrees_with_match as d;
        assert!(!d(None, None, None, None), "no tag: leave it to the backoff");
        assert!(d(Some(1632599), None, None, None), "tagged and unmatched");
        assert!(d(None, Some("tt1160419"), None, None), "imdb-tagged and unmatched");
        assert!(!d(Some(438631), None, Some(438631), None), "already the tagged entry");
        assert!(d(Some(438631), None, Some(999), None), "wrong title-search match");
        assert!(!d(None, Some("tt1160419"), Some(438631), Some("TT1160419")));
        assert!(d(None, Some("tt1160419"), Some(1), Some("tt0000001")));
        assert!(!d(None, Some("tt1160419"), Some(1), None), "can't compare: keep");
    }

    #[test]
    fn rematch_tagged_files_resets_only_tagged_unmatched_or_mismatched_rows() {
        let db = in_memory_db();
        let checked = "2026-11-26T12:55:45+00:00";
        {
            let conn = db.conn.lock().unwrap();
            let insert = |id: i64, file: &str, tmdb: Option<i64>, manual: i64| {
                conn.execute(
                    "INSERT INTO media_items (id, ftp_path, filename, title, tmdb_id, tmdb_title, media_type,
                                              manual_match, metadata_at, metadata_checked_at)
                     VALUES (?1, ?2, ?3, 'x', ?4, CASE WHEN ?4 IS NULL THEN NULL ELSE 'Old' END, 'movie',
                             ?5, CASE WHEN ?4 IS NULL THEN NULL ELSE ?6 END, ?6)",
                    params![id, format!("/Documentales/{file}"), file, tmdb, manual, checked],
                )
                .expect("insert");
            };
            // 1: tagged, unmatched, still inside the one-day wait.
            insert(1, "Mínimo contacto (2026 WEB-DL 1080p) {tmdb-1632599}.mkv", None, 0);
            // 2: tagged, matched to the wrong entry by the old title search.
            insert(2, "Dune (2021) {tmdb-438631}.mkv", Some(999), 0);
            // 3: tagged and already the tagged entry.
            insert(3, "Arrival (2016) {tmdb-329865}.mkv", Some(329865), 0);
            // 4: tagged but manually matched to something else: the person chose.
            insert(4, "Her (2013) {tmdb-152601}.mkv", Some(1), 1);
            // 5: untagged and unmatched: keeps waiting.
            insert(5, "Sin etiqueta (2020).mkv", None, 0);
        }

        assert_eq!(db.rematch_tagged_files().expect("repair"), 2);
        assert_eq!(db.rematch_tagged_files().expect("second run"), 0, "runs once");

        let conn = db.conn.lock().unwrap();
        let row = |id: i64| -> (Option<i64>, Option<String>, Option<String>) {
            conn.query_row(
                "SELECT tmdb_id, metadata_at, metadata_checked_at FROM media_items WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .expect("row")
        };
        assert_eq!(row(1), (None, None, None), "wait cleared");
        assert_eq!(row(2), (None, None, None), "wrong match dropped");
        assert_eq!(row(3).0, Some(329865));
        assert_eq!(row(4).0, Some(1));
        assert_eq!(row(5).2.as_deref(), Some(checked));
    }

    #[test]
    fn rematch_implausible_tv_matches_drops_year_only_series_matches() {
        let db = in_memory_db();
        let checked = "2026-12-05T07:36:30+00:00";
        {
            let conn = db.conn.lock().unwrap();
            let insert = |id: i64, path: &str, title: &str, tmdb: i64, es: &str, en: &str, kind: &str, manual: i64| {
                let file = path.rsplit('/').next().unwrap();
                conn.execute(
                    "INSERT INTO media_items (id, ftp_path, filename, title, tmdb_id, tmdb_type, tmdb_title,
                                              tmdb_title_en, imdb_id, media_type, manual_match, metadata_at, metadata_checked_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'tt1', 'tv', ?9, ?10, ?10)",
                    params![id, path, file, title, tmdb, kind, es, en, manual, checked],
                )
                .expect("insert");
            };
            // 1: the real case — matched only because the year agreed.
            insert(1, "/Series/Un plan perfecto (2026) S01/Un Plan Perfecto (2026) S01E01 WEB-DL 1080p.mkv",
                   "Un Plan Perfecto", 278168, "หมาเห่าเครื่องบิน", "A Dog and a Plane", "tv", 0);
            // 2: a good match, Spanish title.
            insert(2, "/Series/La Casa de Papel/La Casa de Papel S01E01.mkv",
                   "La Casa de Papel", 71446, "La casa de papel", "Money Heist", "tv", 0);
            // 3: same bad match, but the person chose it.
            insert(3, "/Series/Otro (2026)/Otro (2026) S01E01.mkv", "Otro", 278168, "หมาเห่าเครื่องบิน", "A Dog and a Plane", "tv", 1);
            // 4: matched through the file's id tag.
            insert(4, "/Series/X/Kaguya S01E01 {tmdb-83121}.mkv", "Kaguya", 83121, "Kaguya-sama: Love is War", "Kaguya-sama: Love is War", "tv", 0);
            // 5: a series tied to a film (miniseries cut of a film): not a TV-search match.
            insert(5, "/Series/Y/Un Plan Perfecto (2026) S01E02.mkv", "Un Plan Perfecto", 1732875, "Un plan perfecto", "Un plan perfecto", "movie", 0);
        }

        assert_eq!(db.rematch_implausible_tv_matches().expect("repair"), 1);
        assert_eq!(db.rematch_implausible_tv_matches().expect("second run"), 0, "runs once");

        let conn = db.conn.lock().unwrap();
        let row = |id: i64| -> (Option<i64>, Option<String>, Option<String>) {
            conn.query_row(
                "SELECT tmdb_id, imdb_id, metadata_checked_at FROM media_items WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .expect("row")
        };
        assert_eq!(row(1), (None, None, None), "wrong match and its IMDb id dropped");
        assert_eq!(row(2).0, Some(71446));
        assert_eq!(row(3).0, Some(278168));
        assert_eq!(row(4).0, Some(83121));
        assert_eq!(row(5).0, Some(1732875));
    }

    // ── leading-year mismatch repair migration ─────────────────────────────

    #[test]
    fn clear_leading_year_mismatches_fixes_bad_row_and_spares_good_ones() {
        let db = in_memory_db();
        {
            let conn = db.conn.lock().unwrap();
            // Bug signature: blank title, year mis-read as 1975, locked to an
            // unrelated series tmdb_id via manual_match.
            conn.execute(
                "INSERT INTO media_items (id, ftp_path, filename, title, year, tmdb_id, tmdb_type, tmdb_title, media_type, manual_match)
                 VALUES (1, '/Compartida/Documentales/Largometrajes/1975 El fin de una era (2025) WEB DL 1080p.mkv',
                         '1975 El fin de una era (2025) WEB DL 1080p.mkv', '', 1975, 304597, 'tv', 'Por cuatro perras', 'documentary', 1)",
                [],
            ).expect("insert bad row");
            // A correctly-matched row that must be left untouched.
            conn.execute(
                "INSERT INTO media_items (id, ftp_path, filename, title, year, tmdb_id, tmdb_title, media_type, manual_match)
                 VALUES (2, '/Compartida/Series HD 1080p/Por cuatro perras (2026) S01E01.mkv',
                         'Por cuatro perras (2026) S01E01.mkv', 'Por cuatro perras', 2026, 304597, 'Por cuatro perras', 'tv', 0)",
                [],
            ).expect("insert good row");
        }

        let fixed = db.clear_leading_year_mismatches().expect("migration");
        assert_eq!(fixed, 1, "only the blank-title row should be repaired");

        let conn = db.conn.lock().unwrap();
        // Bad row: title recovered, year corrected, match dropped + unlocked.
        let (title, year, tmdb, manual): (String, Option<i64>, Option<i64>, i64) = conn
            .query_row(
                "SELECT title, year, tmdb_id, manual_match FROM media_items WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(title, "1975 El fin de una era");
        assert_eq!(year, Some(2025));
        assert_eq!(tmdb, None, "garbage TMDB match must be cleared");
        assert_eq!(manual, 0, "manual lock must be released so it re-matches");

        // Good row: untouched.
        let (g_title, g_tmdb): (String, Option<i64>) = conn
            .query_row(
                "SELECT title, tmdb_id FROM media_items WHERE id = 2",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(g_title, "Por cuatro perras");
        assert_eq!(g_tmdb, Some(304597), "correctly-matched row must be preserved");
        drop(conn);

        // One-shot: a second run is a no-op.
        assert_eq!(db.clear_leading_year_mismatches().expect("migration 2"), 0);
    }

    // ── category-folder / word-like-tag title repair ─────────────────────

    #[test]
    fn repair_misparsed_titles_fixes_generic_and_truncated_titles() {
        let db = in_memory_db();
        {
            let conn = db.conn.lock().unwrap();
            // Category folder used as title, matched to a garbage TMDB entry.
            conn.execute(
                "INSERT INTO media_items (id, ftp_path, filename, title, year, tmdb_id, tmdb_type, tmdb_title, media_type, manual_match)
                 VALUES (1, '/Peliculas WEB DL Micro 1080p/¿Por Qué Me Casé Otra Vez (2026) WEB-DL MicroHD 1080p.mkv',
                         '¿Por Qué Me Casé Otra Vez (2026) WEB-DL MicroHD 1080p.mkv', 'Peliculas', 2026, 999, 'movie', 'Películas', 'movie', 0)",
                [],
            ).expect("insert generic row");
            // Same bug but manually matched: keep the match, fix the title.
            conn.execute(
                "INSERT INTO media_items (id, ftp_path, filename, title, year, tmdb_id, tmdb_title, media_type, manual_match)
                 VALUES (2, '/Series HD 1080p/Por cuatro perras (2026) S01E01.mkv',
                         'Por cuatro perras (2026) S01E01.mkv', 'Series HD', 2026, 304597, 'Por cuatro perras', 'tv', 1)",
                [],
            ).expect("insert manual row");
            // Title cut at a title-case word-like tag.
            conn.execute(
                "INSERT INTO media_items (id, ftp_path, filename, title, year, tmdb_id, tmdb_title, media_type, manual_match)
                 VALUES (3, '/Peliculas/Lo Que Por Amor (2020) 1080p.mkv',
                         'Lo Que Por Amor (2020) 1080p.mkv', 'Lo Que', 2020, 555, 'Lo que', 'movie', 0)",
                [],
            ).expect("insert truncated row");
            // Healthy row: untouched.
            conn.execute(
                "INSERT INTO media_items (id, ftp_path, filename, title, year, tmdb_id, tmdb_title, media_type, manual_match)
                 VALUES (4, '/Peliculas/Dune (2021) 1080p.mkv', 'Dune (2021) 1080p.mkv', 'Dune', 2021, 438631, 'Dune', 'movie', 0)",
                [],
            ).expect("insert good row");
            // Truncated title but TMDB already matched correctly: keep it.
            conn.execute(
                "INSERT INTO media_items (id, ftp_path, filename, title, year, tmdb_id, tmdb_title, media_type, manual_match)
                 VALUES (5, '/Peliculas/Guardaespaldas por Navidad (2026) WEB DL 1080p.mkv',
                         'Guardaespaldas por Navidad (2026) WEB DL 1080p.mkv', 'Guardaespaldas', 2026, 777, 'Guardaespaldas por navidad', 'movie', 0)",
                [],
            ).expect("insert already-matched truncated row");
        }

        assert_eq!(db.repair_misparsed_titles().expect("migration"), 4);

        let conn = db.conn.lock().unwrap();
        let row = |id: i64| -> (String, Option<i64>) {
            conn.query_row(
                "SELECT title, tmdb_id FROM media_items WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
        };
        assert_eq!(row(1), ("Por Qué Me Casé Otra Vez".to_string(), None));
        assert_eq!(row(2), ("Por cuatro perras".to_string(), Some(304597)));
        assert_eq!(row(3), ("Lo Que Por Amor".to_string(), None));
        assert_eq!(row(4), ("Dune".to_string(), Some(438631)));
        assert_eq!(row(5), ("Guardaespaldas por Navidad".to_string(), Some(777)));
        drop(conn);

        assert_eq!(db.repair_misparsed_titles().expect("migration 2"), 0);
    }

    #[test]
    fn peticiones_account_round_trip_and_user_delete() {
        let db = in_memory_db();
        assert!(db.get_peticiones_account(0, MAIN_ACCOUNT).expect("get").is_none());
        db.upsert_peticiones_account(0, MAIN_ACCOUNT, "https://a.example", "laura", "user", "tok1").expect("insert");
        db.upsert_peticiones_account(0, MAIN_ACCOUNT, "https://b.example", "laura", "admin", "tok2").expect("replace");
        let a = db.get_peticiones_account(0, MAIN_ACCOUNT).expect("get").expect("row");
        assert_eq!((a.server_url.as_str(), a.role.as_str(), a.token.as_str()), ("https://b.example", "admin", "tok2"));
        db.upsert_peticiones_account(7, MAIN_ACCOUNT, "https://b.example", "javi", "user", "tok3").expect("insert 7");
        db.delete_web_user(7).expect("delete user");
        assert!(db.get_peticiones_account(7, MAIN_ACCOUNT).expect("get").is_none());
        db.delete_peticiones_account(0, MAIN_ACCOUNT).expect("delete");
        assert!(db.get_peticiones_account(0, MAIN_ACCOUNT).expect("get").is_none());

        // Another FTP has its own link, which goes away with it.
        let other = db.save_ftp_account(FtpAccount {
            peticiones_url: " https://c.example/ ".into(), ..account("Amigo", "b.example.test")
        }).expect("save");
        assert_eq!(db.ftp_accounts().expect("list")[1].peticiones_url, "https://c.example");
        db.upsert_peticiones_account(0, MAIN_ACCOUNT, "https://a.example", "laura", "user", "t1").expect("main");
        db.upsert_peticiones_account(0, other, "https://c.example", "lau", "owner", "t2").expect("other");
        db.set_peticion_autodl(MAIN_ACCOUNT, 5, 1, "movie", None, "A", 1, true).expect("mark");
        db.set_peticion_autodl(other, 5, 2, "movie", None, "B", 1, true).expect("same id, other server");
        assert_eq!(db.staff_peticiones_accounts("https://c.example").expect("staff"), [(0, other)]);
        assert_eq!(db.peticiones_sessions_of(other).expect("sessions").len(), 1);
        db.delete_ftp_account(other).expect("delete");
        assert!(db.get_peticiones_account(0, other).expect("get").is_none());
        assert!(db.get_peticiones_account(0, MAIN_ACCOUNT).expect("get").is_some());
        assert_eq!(db.peticion_autodl_list().expect("list").len(), 1);
    }

    // ── watchlist QA (type-aware join, latest-season scope, profile migration) ──

    #[test]
    fn watchlist_does_not_match_media_of_the_other_tmdb_type() {
        let db = in_memory_db();
        {
            let conn = db.conn.lock().unwrap();
            // A MOVIE and a TV episode that happen to share TMDB id 1399.
            conn.execute(
                "INSERT INTO media_items (ftp_path, filename, tmdb_id, tmdb_type, media_type)
                 VALUES ('/F/Movies/m.mkv', 'm.mkv', 1399, 'movie', 'movie')",
                [],
            ).expect("insert movie");
            conn.execute(
                "INSERT INTO media_items (ftp_path, filename, tmdb_id, tmdb_type, media_type, season, episode)
                 VALUES ('/F/TV/s01e01.mkv', 's01e01.mkv', 1399, 'tv', 'tv', 1, 1)",
                [],
            ).expect("insert episode");
        }
        db.add_watchlist_item(0, 1399, "tv", "Show", None, None, None, None, None, None,
            None, Some(1), "all", true, 1).expect("add");

        let list = db.get_watchlist(0).expect("list");
        assert_eq!(list[0].library_count, 1, "only the TV file counts");
        let c = db.get_watchlist_auto_download_candidates().expect("candidates");
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].filename, "s01e01.mkv", "the movie must never be auto-downloaded");
    }

    #[test]
    fn latest_scope_keeps_only_the_newest_season() {
        let db = in_memory_db();
        {
            let conn = db.conn.lock().unwrap();
            for (s, e) in [(1, 1), (1, 2), (2, 1), (3, 1), (3, 2)] {
                conn.execute(
                    "INSERT INTO media_items (ftp_path, filename, tmdb_id, tmdb_type, media_type, season, episode)
                     VALUES (?1, ?1, 77, 'tv', 'tv', ?2, ?3)",
                    params![format!("/F/TV/s{s}e{e}.mkv"), s, e],
                ).expect("insert");
            }
        }
        // Stored latest_season is stale (2); the library already has season 3.
        db.add_watchlist_item(0, 77, "tv", "Show", None, None, None, None, None, None,
            None, Some(2), "latest", true, 1).expect("add");
        let kept = retain_latest_season_candidates(
            db.get_watchlist_auto_download_candidates().expect("candidates"));
        let mut seasons: Vec<i64> = kept.iter().filter_map(|c| c.season).collect();
        seasons.sort();
        assert_eq!(seasons, vec![3, 3]);

        // Scope "all" keeps everything.
        db.update_watchlist_item(1, 0, "all", true, 1).expect("update");
        let all = retain_latest_season_candidates(
            db.get_watchlist_auto_download_candidates().expect("candidates"));
        assert_eq!(all.len(), 5);
    }

    #[test]
    fn profile_choice_any_survives_restart_migrations() {
        let db = in_memory_db();
        db.add_watchlist_item(0, 9, "movie", "M", None, None, None, None, None, None,
            None, None, "all", false, 4).expect("add");
        {
            let conn = db.conn.lock().unwrap();
            // Legacy tier left over from an old install.
            conn.execute("UPDATE watchlist SET quality_tier = '4k'", []).expect("tier");
        }
        db.update_watchlist_item(1, 0, "all", false, 1).expect("set Any");
        {
            let conn = db.conn.lock().unwrap();
            Db::apply_migrations(&conn).expect("re-run migrations");
        }
        assert_eq!(db.get_watchlist(0).expect("list")[0].profile_id, 1);
    }

    // ── FTP accounts ──────────────────────────────────────────────────────

    fn account(name: &str, host: &str) -> FtpAccount {
        serde_json::from_value(serde_json::json!({
            "name": name, "color": "teal", "host": host, "port": 21, "user": "u", "pass": "pw", "root": "/"
        }))
        .expect("account json")
    }

    #[test]
    fn a_one_account_library_migrates_keeping_ids_and_matches() {
        let dir = std::env::temp_dir().join(format!("boxteam-migrate-one-account-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).expect("dir");
        let path = dir.join("library.db");
        let db = Db::open_at_for_tests(&path);
        for f in ["A.mkv", "B.mkv", "C.mkv"] {
            db.upsert_media(MAIN_ACCOUNT, &format!("/P/{f}"), f, Some(7), &parsed(f), Some("movie"), None, "/").expect("upsert");
        }
        {
            // Back to the layout of the version before: UNIQUE path, no account.
            let conn = db.conn.lock().expect("lock");
            conn.execute_batch(
                "DELETE FROM media_items WHERE filename = 'A.mkv';
                 UPDATE media_items SET tmdb_id = 42, manual_match = 1 WHERE filename = 'C.mkv';
                 DROP INDEX idx_media_account_path;
                 DROP INDEX idx_media_account_relative_path;
                 ALTER TABLE media_items DROP COLUMN account_id;
                 DROP TABLE ftp_accounts;",
            ).expect("old layout");
            let sql: String = conn.query_row("SELECT sql FROM sqlite_master WHERE name = 'media_items'", [], |r| r.get(0)).expect("sql");
            let old = sql.replacen("media_items", "old_items", 1).replacen("TEXT NOT NULL", "TEXT UNIQUE NOT NULL", 1);
            conn.execute_batch(&format!("{old}; INSERT INTO old_items SELECT * FROM media_items;
                DROP TABLE media_items; ALTER TABLE old_items RENAME TO media_items;")).expect("old table");
            assert!(Db::has_single_account_media(&conn).expect("layout"));
        }
        let rows = |db: &Db| -> Vec<(i64, String, Option<i64>, Option<i64>)> {
            let conn = db.conn.lock().expect("lock");
            let mut stmt = conn.prepare("SELECT id, ftp_path, tmdb_id, manual_match FROM media_items ORDER BY id").expect("sql");
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).expect("query");
            rows.collect::<Result<_, _>>().expect("rows")
        };
        let before = rows(&db);
        {
            let conn = db.conn.lock().expect("lock");
            Db::backup_before_accounts(&conn, &dir).expect("backup");
            Db::apply_migrations(&conn).expect("migrate");
            Db::apply_migrations(&conn).expect("migrate twice");
            assert!(!Db::has_single_account_media(&conn).expect("layout"));
            // Already migrated: no second copy.
            Db::backup_before_accounts(&conn, &dir).expect("backup");
        }
        assert_eq!(rows(&db), before);
        assert!(db.get_all_media().expect("media").iter().all(|i| i.account_id == MAIN_ACCOUNT));
        let copies: Vec<_> = std::fs::read_dir(dir.join("backups")).expect("backups").flatten().collect();
        assert_eq!(copies.len(), 1);
        // The copy is the library of the old version, whole.
        let copy = Connection::open(copies[0].path()).expect("copy");
        assert!(Db::has_single_account_media(&copy).expect("layout"));
        let n: i64 = copy.query_row("SELECT COUNT(*) FROM media_items", [], |r| r.get(0)).expect("count");
        assert_eq!(n, 2);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Updating must be invisible: the session, the address, the channel and
    /// the auto-download marks go on as they were, under the main account.
    #[test]
    fn the_one_boxteam_account_becomes_the_main_ftps() {
        let dir = std::env::temp_dir().join(format!("boxteam-migrate-pet-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).expect("dir");
        let db = Db::open_at_for_tests(&dir.join("library.db"));
        let mut config = config_with_port(21);
        config.peticiones_url = "https://a.example".into();
        config.telegram_bot_token = "bot".into();
        config.telegram_chat_id = "-100".into();
        db.save_config(&config).expect("config");
        {
            let conn = db.conn.lock().expect("lock");
            conn.execute_batch(
                "DROP TABLE peticiones_accounts;
                 DROP TABLE peticion_autodl;
                 CREATE TABLE peticiones_accounts (
                    user_id INTEGER PRIMARY KEY, server_url TEXT NOT NULL, username TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'user', token TEXT NOT NULL, created_at TEXT NOT NULL);
                 CREATE TABLE peticion_autodl (
                    peticion_id INTEGER PRIMARY KEY, tmdb_id INTEGER NOT NULL, tmdb_type TEXT NOT NULL, season INTEGER,
                    title TEXT NOT NULL, profile_id INTEGER NOT NULL DEFAULT 1, added_at TEXT NOT NULL DEFAULT (datetime('now')));
                 INSERT INTO peticiones_accounts VALUES (0, 'https://a.example', 'laura', 'admin', 'tok', '2026-01-01');
                 INSERT INTO peticiones_accounts VALUES (3, 'https://a.example', 'javi', 'user', 'tok3', '2026-01-02');
                 INSERT INTO peticion_autodl (peticion_id, tmdb_id, tmdb_type, season, title, profile_id) VALUES (9, 77, 'tv', 2, 'Show', 4);",
            ).expect("old layout");
            Db::backup_before_accounts(&conn, &dir).expect("backup");
            Db::apply_migrations(&conn).expect("migrate");
            Db::apply_migrations(&conn).expect("migrate twice");
            Db::backup_before_accounts(&conn, &dir).expect("no second copy");
        }
        for (user, name, token) in [(0, "laura", "tok"), (3, "javi", "tok3")] {
            let a = db.get_peticiones_account(user, MAIN_ACCOUNT).expect("get").expect("kept");
            assert_eq!((a.username.as_str(), a.token.as_str(), a.server_url.as_str()), (name, token, "https://a.example"));
        }
        assert_eq!(db.peticion_autodl_list().expect("list"), [PeticionAutodl { account_id: MAIN_ACCOUNT, peticion_id: 9, profile_id: 4 }]);
        let accounts = db.ftp_accounts().expect("accounts");
        assert_eq!(accounts[0].peticiones_url, "https://a.example");
        assert_eq!(crate::accounts::telegram_channel(&accounts, MAIN_ACCOUNT), Some(("bot".into(), "-100".into())));
        let copies: Vec<_> = std::fs::read_dir(dir.join("backups")).expect("backups").flatten().collect();
        assert_eq!(copies.len(), 1);
        let copy = Connection::open(copies[0].path()).expect("copy");
        assert!(Db::has_single_peticiones_account(&copy).expect("layout"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn accounts_keep_their_rows_apart() {
        let db = in_memory_db();
        let other = db.save_ftp_account(account("Amigo", "b.example.test")).expect("save");
        let add = |acc: i64, path: &str, root: &str| {
            db.upsert_media(acc, path, "a.mkv", Some(1), &parsed("A"), Some("movie"), None, root).expect("upsert")
        };
        let a = add(MAIN_ACCOUNT, "/m/A/a.mkv", "/m");
        let b = add(other, "/m/A/a.mkv", "/m");
        // Same path and then same relative path: still two rows.
        let c = add(other, "/x/A/a.mkv", "/x");
        assert!(a.is_new && b.is_new && a.id != b.id);
        assert_eq!(c.id, b.id);
        assert_eq!(add(MAIN_ACCOUNT, "/m/A/a.mkv", "/m").id, a.id);

        // Cleaning one up leaves the other alone.
        assert_eq!(db.delete_media_missing_from_scan(MAIN_ACCOUNT, &[], &[]).expect("cleanup"), 1);
        assert_eq!(db.get_all_media().expect("media").iter().map(|i| i.account_id).collect::<Vec<_>>(), [other]);

        assert_eq!(db.delete_ftp_account(other).expect("delete"), 1);
        assert!(db.load_config_for(other).is_err());
        assert!(db.delete_ftp_account(MAIN_ACCOUNT).is_err());
    }

    #[test]
    fn saving_accounts_checks_names_servers_and_the_default() {
        let db = in_memory_db();
        let id = db.save_ftp_account(account("Amigo", "b.example.test")).expect("save");
        assert!(db.save_ftp_account(account("amigo", "c.example.test")).is_err());
        assert!(db.save_ftp_account(account("Otra", "b.example.test")).is_err());
        assert!(db.save_ftp_account(FtpAccount { id: 99, ..account("Nueva", "z.example.test") }).is_err());

        assert_eq!(db.default_ftp_account().expect("default"), MAIN_ACCOUNT);
        db.save_ftp_account(FtpAccount { id, is_default: true, ..account("Amigo", "b.example.test") }).expect("default");
        assert_eq!(db.default_ftp_account().expect("default"), id);
        // No uploads allowed: the main one is the default again.
        db.save_ftp_account(FtpAccount { id, is_default: true, allow_uploads: false, ..account("Amigo", "b.example.test") }).expect("save");
        assert_eq!(db.default_ftp_account().expect("default"), MAIN_ACCOUNT);

        let before = crate::ftp::ConfigStamp::now(id);
        db.save_ftp_account(FtpAccount { id, pass: "new".into(), ..account("Amigo", "b.example.test") }).expect("save");
        assert!(!before.is_current());
    }

    #[test]
    fn the_main_account_is_edited_like_the_others() {
        let db = in_memory_db();
        db.save_config(&config_with_port(21)).expect("config");
        let other = db.save_ftp_account(account("Amigo", "b.example.test")).expect("save");
        let before = crate::ftp::ConfigStamp::now(MAIN_ACCOUNT);
        let main = || db.ftp_accounts().expect("list").into_iter().find(|a| a.id == MAIN_ACCOUNT).expect("main");

        // The stamp is shared by the whole process and other tests save main
        // accounts at the same time: one quiet try is enough.
        let quiet = (0..50).any(|i| {
            let before = crate::ftp::ConfigStamp::now(MAIN_ACCOUNT);
            db.save_ftp_account(FtpAccount { name: format!("Casa {i}"), ..main() }).expect("rename");
            before.is_current()
        });
        assert!(quiet, "a new name is not a new connection");
        db.save_ftp_account(FtpAccount { name: "Casa".into(), ..main() }).expect("rename");

        db.save_ftp_account(FtpAccount {
            host: "new.example.test".into(), folder_types: r#"{"Cine HD":"movie"}"#.into(), ..main()
        }).expect("save");
        let config = db.load_config().expect("config");
        assert_eq!((config.ftp_host.as_str(), config.ftp_port), ("new.example.test", 21));
        assert_eq!(config.folder_types, r#"{"Cine HD":"movie"}"#);
        assert_eq!(main().host, "new.example.test");
        assert!(!before.is_current());

        // It can't become a copy of another account.
        let twin = db.ftp_accounts().expect("list").into_iter().find(|a| a.id == other).expect("other");
        assert!(db.save_ftp_account(FtpAccount { id: MAIN_ACCOUNT, name: "Casa".into(), ..twin }).is_err());
    }

    #[test]
    fn only_the_accounts_asked_for_count_for_requests() {
        let db = in_memory_db();
        let other = db.save_ftp_account(account("Privada", "b.example.test")).expect("save");
        let name = "X {tmdb-5}.mkv";
        db.upsert_media(other, &format!("/m/{name}"), name, Some(1), &parsed("X"), Some("movie"), None, "/").expect("upsert");
        assert!(db.tagged_library_rows(&[MAIN_ACCOUNT]).expect("rows").is_empty());
        assert_eq!(db.tagged_library_rows(&[MAIN_ACCOUNT, other]).expect("rows").len(), 1);
    }

    fn config_with_port(port: u16) -> AppConfig {
        serde_json::from_value(serde_json::json!({
            "ftp_host": "ftp.example.test",
            "ftp_port": port,
            "ftp_user": "user",
            "ftp_pass": "secret",
            "ftp_root": "/",
            "tmdb_api_key": "",
            "default_language": "es",
            "download_folder": "/downloads",
            "folder_types": "{}",
            "max_concurrent_downloads": 2
        }))
        .expect("config json")
    }

    #[test]
    fn saving_new_ftp_settings_bumps_the_crawl_generation() {
        let db = in_memory_db();
        db.save_config(&config_with_port(21)).expect("first save");

        let before = crate::ftp::ftp_config_generation(MAIN_ACCOUNT);
        db.save_config(&config_with_port(10015)).expect("port change");
        // Other tests may bump it too, so only "it moved" is checked here.
        assert!(crate::ftp::ftp_config_generation(MAIN_ACCOUNT) > before);
    }
}
