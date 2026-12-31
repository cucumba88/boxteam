use serde::{Deserialize, Serialize};

// ── Auth ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct BootstrapRequest {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "state")]
pub enum LoginResponse {
    #[serde(rename = "ok")]
    Ok { token: String, user: UserResponse },
    #[serde(rename = "otp_required")]
    OtpRequired { challenge_id: String },
}

#[derive(Debug, Deserialize)]
pub struct OtpVerifyRequest {
    pub challenge_id: String,
    pub code: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct UserResponse {
    pub id: i64,
    pub email: String,
    pub role: String,
    pub is_active: bool,
}

impl From<crate::db::WebUser> for UserResponse {
    fn from(u: crate::db::WebUser) -> Self {
        let role = if u.role == "viewer" { "user".to_string() } else { u.role };
        Self { id: u.id, email: u.email, role, is_active: u.is_active }
    }
}

// ── User management ──────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct CreateUserRequest {
    pub email: String,
    pub password: String,
    pub role: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct InviteUserRequest {
    pub email: Option<String>,
    pub role: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct InviteUserResponse {
    pub invited: bool,
    pub invite_token: String,
    pub invite_link: String,
    pub expires_at: String,
    pub email: Option<String>,
    pub role: String,
}

#[derive(Debug, Deserialize)]
pub struct InviteAcceptRequest {
    pub token: String,
    pub email: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateUserRequest {
    pub email: Option<String>,
    pub password: Option<String>,
    pub role: Option<String>,
    pub is_active: Option<bool>,
}

/// Self-service password change. Requires the caller's current password as a
/// re-authentication check so a stolen bearer token alone can't rotate the
/// password and lock the real user out.
#[derive(Debug, Deserialize)]
pub struct ChangePasswordRequest {
    pub current_password: String,
    pub new_password: String,
}

// ── Downloads ────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct QueueDownloadRequest {
    pub ftp_path: String,
    pub filename: String,
    pub media_title: Option<String>,
    /// Download again even if a complete copy is already on disk.
    #[serde(default)]
    pub replace_existing: bool,
    /// FTP account of the file; the main one when missing.
    #[serde(default)]
    pub account_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct SetConcurrencyRequest {
    pub max: usize,
}

// ── Uploads ──────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct ReorderUploadsRequest {
    pub ids: Vec<u64>,
}

#[derive(Debug, Deserialize)]
pub struct UploadQueueModeRequest {
    pub enabled: bool,
}

#[derive(Debug, Deserialize)]
pub struct DeleteUploadQuery {
    /// `false` only drops the entry; default `true` also deletes a finished
    /// upload from the FTP server (same as the desktop command).
    pub delete_remote: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct RetryGroupUploadsRequest {
    pub group_id: String,
}

// ── Indexing ─────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct IndexingStatusResponse {
    pub running: bool,
    pub last_indexed_at: Option<String>,
    /// `Db::library_revision`: changes whenever the Library list would.
    pub library_rev: Option<String>,
}

// ── Server info ──────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
pub struct ServerInfoResponse {
    pub bind_host: String,
    pub bind_port: u16,
    pub exposed_port: Option<u16>,
    pub app_url: String,
    pub otp_enabled: bool,
    pub has_config: bool,
    pub bootstrap_required: bool,
    pub version: String,
}

// ── TMDB ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct TmdbSearchRequest {
    pub query: String,
    pub media_type: Option<String>,
    pub year: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct ApplyMatchRequest {
    pub tmdb_id: i64,
    pub media_type: String,
}

// ── Media actions ────────────────────────────────────────────────────────────

// ── Watchlist ─────────────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct AddWatchlistRequest {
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
    pub scope: Option<String>,
    pub auto_download: Option<bool>,
    pub profile_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateWatchlistRequest {
    pub scope: String,
    pub auto_download: bool,
    pub profile_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateQualityProfileRequest {
    pub name: String,
    pub min_resolution: Option<String>,
    pub preferred_resolution: Option<String>,
    pub prefer_hdr: bool,
    pub preferred_codecs: String,
    pub preferred_audio_codecs: String,
    pub preferred_release_types: String,
    pub min_size_gb: Option<f64>,
    pub max_size_gb: Option<f64>,
    #[serde(default)]
    pub allow_upgrades: bool,
}

#[derive(Debug, Deserialize)]
pub struct UpdateQualityProfileRequest {
    pub name: String,
    pub min_resolution: Option<String>,
    pub preferred_resolution: Option<String>,
    pub prefer_hdr: bool,
    pub preferred_codecs: String,
    pub preferred_audio_codecs: String,
    pub preferred_release_types: String,
    pub min_size_gb: Option<f64>,
    pub max_size_gb: Option<f64>,
    #[serde(default)]
    pub allow_upgrades: bool,
}

// ─── Telegram personal subscription DTOs ──────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct LinkTelegramBotRequest {
    pub bot_token: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateTelegramSubRequest {
    pub notify_new_content: bool,
    pub notify_downloads: bool,
}


#[derive(Debug, Deserialize)]
pub struct TestFtpRequest {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub pass: String,
    #[serde(default)]
    pub tls: bool,
    #[serde(default)]
    pub tls_accept_invalid_certs: bool,
}

#[derive(Debug, Deserialize)]
pub struct FtpRootDirsRequest {
    #[serde(flatten)]
    pub ftp: TestFtpRequest,
    #[serde(default)]
    pub root: String,
    /// Account being edited: its stored password also works on a new host or port.
    #[serde(default)]
    pub account_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct TestMediaServerRequest {
    pub url: String,
    /// Emby API key or Plex token; `***REDACTED***` reuses the stored one.
    pub secret: String,
}

/// Settings → Sistema → "Exportar backup": the admin types their password
/// again, so a stolen session token alone can't download every stored secret.
#[derive(Debug, Deserialize)]
pub struct BackupExportRequest {
    pub password: String,
}

/// Settings → Avisos → announcement channel checks. The token may be
/// `***REDACTED***` to reuse the stored one: it is only ever sent to
/// Telegram's own API, so there is no endpoint to redirect it to.
#[derive(Debug, Deserialize)]
pub struct TelegramChannelRequest {
    pub token: String,
    #[serde(default)]
    pub chat_id: String,
    /// FTP account whose stored token a redacted one stands for.
    #[serde(default)]
    pub account_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct TestApiKeyRequest {
    pub api_key: String,
}

// ── Request server ("peticiones") ─────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct PeticionesTestRequest {
    pub url: String,
}

#[derive(Deserialize)]
pub struct PeticionesLoginRequest {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct PeticionesListQuery {
    pub filter: Option<String>,
    pub sort: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PeticionAskRequest {
    pub media_type: String,
    pub tmdb_id: i64,
    pub season: Option<i64>,
    pub quality: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PeticionStatusRequest {
    pub status: String,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PeticionNoteRequest {
    #[serde(default)]
    pub note: String,
}

/// PUT /users/{id}/peticiones — "off", "approval" or "direct".
#[derive(Debug, Deserialize)]
pub struct PeticionPermissionRequest {
    pub mode: String,
}

/// POST /peticiones/waiting/{id}
#[derive(Debug, Deserialize)]
pub struct WaitingAnswerRequest {
    pub approve: bool,
    #[serde(default)]
    pub reason: Option<String>,
}

/// PUT /peticiones/{id}/autodl — the request's title is copied so the
/// post-indexing trigger can match files without the request server.
#[derive(Debug, Deserialize)]
pub struct PeticionAutodlRequest {
    pub media_type: String,
    pub tmdb_id: i64,
    #[serde(default)]
    pub season: Option<i64>,
    #[serde(default)]
    pub title: String,
    pub enabled: bool,
    /// Quality profile; missing or unknown = the first profile.
    #[serde(default)]
    pub profile_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct DiscoverQuery {
    pub kind: String,
    pub media_type: String,
    pub provider: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct RecommendationsQuery {
    pub media_type: String,
    pub provider: Option<i64>,
    /// Titles they asked for or follow: "movie:603,tv:1399".
    #[serde(default)]
    pub extra: String,
}

#[derive(Debug, Deserialize)]
pub struct TrailerQuery {
    pub media_type: String,
    pub tmdb_id: i64,
    pub language: String,
}

#[derive(Debug, Deserialize)]
pub struct TitleCreditsQuery {
    pub media_type: String,
    pub tmdb_id: i64,
}

#[derive(Debug, Deserialize)]
pub struct PeopleQuery {
    #[serde(default)]
    pub query: String,
    pub section: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct StatsNamedRequest {
    pub named: bool,
}

#[derive(Debug, Deserialize)]
pub struct StatsShareRequest {
    pub enabled: bool,
}

#[derive(Debug, Deserialize)]
pub struct OptionalIdRequest {
    #[serde(default)]
    pub id: Option<i64>,
}

/// One notice (`id`), or all up to the newest one on screen (`up_to`).
#[derive(Debug, Deserialize)]
pub struct DeleteNoticesRequest {
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default)]
    pub up_to: Option<i64>,
}

/// A browser's push subscription. No Debug: its address is a secret.
#[derive(Deserialize)]
pub struct PushOnRequest {
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    pub language: String,
    /// Just switched on: send one to see that it works.
    #[serde(default)]
    pub welcome: bool,
}

#[derive(Deserialize)]
pub struct PushOffRequest {
    pub endpoint: String,
}

#[derive(Debug, Deserialize)]
pub struct NoticeTopicRequest {
    pub topic: String,
    pub enabled: bool,
}

#[derive(Debug, Deserialize)]
pub struct PlexOptionsRequest {
    pub mode: String,
    #[serde(default)]
    pub account_id: Option<i64>,
    pub quality: String,
    #[serde(default)]
    pub auto_download: Option<bool>,
    #[serde(default)]
    pub profile_id: Option<i64>,
}
