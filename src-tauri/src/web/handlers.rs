use std::net::SocketAddr;

use axum::{
    extract::{ConnectInfo, Multipart, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::Value;
use tauri::Manager;

use crate::web::{
    auth::{AdminUser, ApiError, ApiResult, AuthUser, EditorUser, generate_otp, hash_password,
           new_session_token, verify_password},
    client_ip::client_ip,
    dto::*,
    rate_limit, redact,
    AppState,
};

const BOOTSTRAP_COMPLETE_KEY: &str = "bootstrap_complete";

#[derive(Debug, serde::Deserialize)]
pub(crate) struct CheckMediaBadgesRequest {
    items: Vec<crate::commands::MediaBadgeQuery>,
}

// ── Public endpoints ─────────────────────────────────────────────────────────

pub async fn health() -> &'static str {
    "ok"
}

pub async fn pwa_manifest(State(state): State<AppState>) -> impl axum::response::IntoResponse {
    let cfg = state.db.load_webgui_config().unwrap_or_default();
    let start_url = if cfg.app_url.is_empty() { "/".to_string() } else { cfg.app_url.clone() };
    let manifest = serde_json::json!({
        "name": cfg.pwa_name,
        "short_name": cfg.pwa_short_name,
        "description": "Gestiona tu biblioteca de medios FTP con enriquecimiento TMDB y cola de descargas.",
        "start_url": start_url,
        "scope": "/",
        "display": "standalone",
        "orientation": "natural",
        "background_color": "#0d0d0f",
        "theme_color": "#0d0d0f",
        "categories": ["entertainment"],
        "icons": [
            { "src": "/icons/icon-128.png", "sizes": "128x128", "type": "image/png" },
            { "src": "/icons/apple-touch-icon-v2.png", "sizes": "180x180", "type": "image/png" },
            { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any maskable" },
            { "src": "/icons/icon-256.png", "sizes": "256x256", "type": "image/png" },
            { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable" }
        ]
    });
    (
        [(axum::http::header::CONTENT_TYPE, "application/manifest+json")],
        manifest.to_string(),
    )
}

pub async fn server_info(State(state): State<AppState>) -> ApiResult<Json<ServerInfoResponse>> {
    let cfg = state.db.load_webgui_config().map_err(ApiError::from)?;
    let has_config = state.db.has_config().unwrap_or(false);
    let bootstrap_required = state.db.web_user_count().map_err(ApiError::from)? == 0;
    Ok(Json(ServerInfoResponse {
        bind_host: cfg.host,
        bind_port: cfg.port,
        exposed_port: state.exposed_port_override.or(cfg.exposed_port),
        app_url: cfg.app_url,
        otp_enabled: cfg.otp_enabled,
        has_config,
        bootstrap_required,
        version: env!("CARGO_PKG_VERSION").to_string(),
    }))
}

// ── Auth ─────────────────────────────────────────────────────────────────────

fn normalize_role(role: Option<&str>) -> Result<String, ApiError> {
    let raw = role.unwrap_or("user").trim().to_lowercase();
    match raw.as_str() {
        "admin" | "editor" | "user" => Ok(raw),
        // Backward compatibility with previously used role label.
        "viewer" => Ok("user".to_string()),
        _ => Err(ApiError::bad_request("Role must be one of: user, editor, admin")),
    }
}

pub async fn auth_bootstrap(
    State(state): State<AppState>,
    Json(body): Json<BootstrapRequest>,
) -> ApiResult<Json<Value>> {
    // One-way "bootstrap complete" flag: even if web_users gets wiped,
    // /api/auth/bootstrap stays closed. The flag is set the first time
    // bootstrap succeeds and never cleared.
    if state
        .db
        .load_app_value(BOOTSTRAP_COMPLETE_KEY)
        .map_err(ApiError::from)?
        .as_deref()
        == Some("1")
    {
        return Err(ApiError::bad_request("Bootstrap already completed"));
    }
    if state.db.web_user_count().map_err(ApiError::from)? > 0 {
        // Safety net: if a user exists but the flag wasn't set (e.g. upgraded
        // from a pre-flag build), set it now and reject the bootstrap.
        state
            .db
            .save_app_value(BOOTSTRAP_COMPLETE_KEY, "1")
            .map_err(ApiError::from)?;
        return Err(ApiError::bad_request("Admin user already exists"));
    }
    if body.email.trim().is_empty() || body.password.len() < 8 {
        return Err(ApiError::bad_request("Email required and password must be at least 8 characters"));
    }
    let hash = hash_password(&body.password)?;
    state.db.create_web_user(&body.email, &hash, "admin").map_err(ApiError::from)?;
    state
        .db
        .save_app_value(BOOTSTRAP_COMPLETE_KEY, "1")
        .map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

pub async fn auth_login(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<LoginRequest>,
) -> ApiResult<Json<LoginResponse>> {
    let ip = client_ip(&headers, peer.ip());

    // Rate-limit / lockout: 5 failures within 5 min → 15-min lockout per (email, ip).
    if let Err(retry_after) = rate_limit::check_login_allowed(&body.email, ip) {
        return Err(ApiError {
            status: StatusCode::TOO_MANY_REQUESTS,
            message: format!(
                "Too many failed attempts. Try again in {} seconds.",
                retry_after.as_secs()
            ),
        });
    }

    let row = match state.db.get_web_user_by_email(&body.email).map_err(ApiError::from)? {
        Some(row) => row,
        None => {
            rate_limit::record_failure(&body.email, ip);
            return Err(ApiError::unauthorized());
        }
    };

    let (user, hash) = row;
    if !user.is_active {
        rate_limit::record_failure(&body.email, ip);
        return Err(ApiError::unauthorized());
    }
    if !verify_password(&body.password, &hash)? {
        rate_limit::record_failure(&body.email, ip);
        return Err(ApiError::unauthorized());
    }

    // Successful credential check → clear failure history for this pair.
    rate_limit::clear(&body.email, ip);

    let cfg = state.db.load_webgui_config().map_err(ApiError::from)?;

    if cfg.otp_enabled && !cfg.smtp_host.is_empty() {
        let code = generate_otp();
        let challenge_id = state.db.create_otp_challenge(user.id, &code).map_err(ApiError::from)?;
        // Fire-and-forget email send
        let smtp_cfg = cfg.clone();
        let email = user.email.clone();
        let otp = code.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = send_otp_email(&smtp_cfg, &email, &otp).await {
                eprintln!("[webgui] OTP email send failed: {e}");
            }
        });
        return Ok(Json(LoginResponse::OtpRequired { challenge_id }));
    }

    let token = new_session_token();
    state.db.create_web_session(user.id, &token).map_err(ApiError::from)?;
    Ok(Json(LoginResponse::Ok { token, user: user.into() }))
}

pub async fn auth_otp_verify(
    State(state): State<AppState>,
    Json(body): Json<OtpVerifyRequest>,
) -> ApiResult<Json<LoginResponse>> {
    let user_id = state.db.verify_otp_challenge(&body.challenge_id, &body.code)
        .map_err(ApiError::from)?
        .ok_or_else(|| ApiError::bad_request("Invalid or expired code"))?;

    let users = state.db.list_web_users().map_err(ApiError::from)?;
    let user = users.into_iter().find(|u| u.id == user_id)
        .ok_or_else(ApiError::unauthorized)?;

    let token = new_session_token();
    state.db.create_web_session(user_id, &token).map_err(ApiError::from)?;
    Ok(Json(LoginResponse::Ok { token, user: user.into() }))
}

pub async fn auth_invite_accept(
    State(state): State<AppState>,
    Json(body): Json<InviteAcceptRequest>,
) -> ApiResult<Json<LoginResponse>> {
    if body.email.trim().is_empty() || body.password.len() < 8 {
        return Err(ApiError::bad_request("Email required and password must be at least 8 characters"));
    }

    let hash = hash_password(&body.password)?;
    let user = match state.db.consume_web_invite(&body.token, &body.email, &hash) {
        Ok(user) => user,
        Err(err)
            if err.contains("Invalid or expired invite")
                || err.contains("Invite email does not match")
                || err.contains("UNIQUE constraint failed: web_users.email") =>
        {
            return Err(ApiError::bad_request(err));
        }
        Err(err) => return Err(ApiError::from(err)),
    };

    let token = new_session_token();
    state.db.create_web_session(user.id, &token).map_err(ApiError::from)?;
    Ok(Json(LoginResponse::Ok { token, user: user.into() }))
}

pub async fn auth_me(AuthUser(user): AuthUser) -> Json<UserResponse> {
    Json(user.into())
}

/// PUT /api/auth/password — self-service password change.
///
/// Requires re-authentication with the current password (so a stolen bearer
/// token alone can't rotate the password). On success, all *other* sessions
/// for this user are revoked, and the in-memory session cache is cleared for
/// those tokens too. The caller's current session remains valid.
pub async fn auth_change_password(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ChangePasswordRequest>,
) -> ApiResult<Json<Value>> {
    if body.new_password.len() < 8 {
        return Err(ApiError::bad_request(
            "New password must be at least 8 characters",
        ));
    }
    if body.new_password == body.current_password {
        return Err(ApiError::bad_request(
            "New password must differ from the current one",
        ));
    }

    let row = state
        .db
        .get_web_user_by_email(&user.email)
        .map_err(ApiError::from)?
        .ok_or_else(ApiError::unauthorized)?;
    let (_user, current_hash) = row;
    if !verify_password(&body.current_password, &current_hash)? {
        return Err(ApiError {
            status: StatusCode::FORBIDDEN,
            message: "Current password is incorrect".into(),
        });
    }

    let new_hash = hash_password(&body.new_password)?;
    state
        .db
        .update_web_user(user.id, None, Some(&new_hash), None, None)
        .map_err(ApiError::from)?;

    // Keep the caller's current session, revoke all others.
    let current_token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let revoked = state
        .db
        .revoke_other_sessions(user.id, &current_token)
        .map_err(ApiError::from)?;

    Ok(Json(serde_json::json!({
        "ok": true,
        "other_sessions_revoked": revoked,
    })))
}

pub async fn auth_logout(
    AuthUser(_user): AuthUser,
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
) -> ApiResult<Json<Value>> {
    if let Some(tok) = headers.get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim())
    {
        state.db.revoke_web_session(tok).ok();
        // Drop the cached session immediately so the revoked token can't
        // squeeze in another minute of authenticated requests.
        crate::web::auth::invalidate_session_cache(tok);
    }
    Ok(Json(serde_json::json!({"ok": true})))
}

// ── User management ───────────────────────────────────────────────────────────

pub async fn list_users(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<UserResponse>>> {
    let users = state.db.list_web_users().map_err(ApiError::from)?
        .into_iter().map(UserResponse::from).collect();
    Ok(Json(users))
}

pub async fn create_user(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<CreateUserRequest>,
) -> ApiResult<(StatusCode, Json<UserResponse>)> {
    if body.email.trim().is_empty() || body.password.len() < 8 {
        return Err(ApiError::bad_request("Email required and password must be at least 8 characters"));
    }
    let hash = hash_password(&body.password)?;
    let role = normalize_role(body.role.as_deref())?;
    let user = state.db.create_web_user(&body.email, &hash, &role).map_err(ApiError::from)?;
    Ok((StatusCode::CREATED, Json(user.into())))
}

pub async fn invite_user(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<InviteUserRequest>,
) -> ApiResult<(StatusCode, Json<InviteUserResponse>)> {
    let role = normalize_role(body.role.as_deref())?;
    let email = body
        .email
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);

    let (invite_token, expires_at) = state
        .db
        .create_web_invite(email.as_deref(), &role)
        .map_err(ApiError::from)?;

    let cfg = state.db.load_webgui_config().map_err(ApiError::from)?;
    let base_url = if !cfg.app_url.trim().is_empty() {
        cfg.app_url.trim().trim_end_matches('/').to_string()
    } else {
        let port = state.exposed_port_override.or(cfg.exposed_port).unwrap_or(cfg.port);
        format!("http://localhost:{port}")
    };
    let invite_link = format!("{base_url}/?invite={invite_token}");

    Ok((
        StatusCode::CREATED,
        Json(InviteUserResponse {
            invited: true,
            invite_token,
            invite_link,
            expires_at,
            email,
            role,
        }),
    ))
}

pub async fn update_user(
    AdminUser(_admin): AdminUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
    Json(body): Json<UpdateUserRequest>,
) -> ApiResult<Json<Value>> {
    let hash = if let Some(ref pw) = body.password {
        if pw.len() < 8 { return Err(ApiError::bad_request("Password must be at least 8 characters")); }
        Some(hash_password(pw)?)
    } else {
        None
    };
    let normalized_role = match body.role.as_deref() {
        Some(role) => Some(normalize_role(Some(role))?),
        None => None,
    };

    state.db.update_web_user(
        id,
        body.email.as_deref(),
        hash.as_deref(),
        normalized_role.as_deref(),
        body.is_active,
    ).map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

pub async fn delete_user(
    AdminUser(admin): AdminUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    if admin.id == id {
        return Err(ApiError::bad_request("Cannot delete your own account"));
    }
    state.db.delete_web_user(id).map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

// ── Media ────────────────────────────────────────────────────────────────────

pub async fn get_media(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::db::MediaItem>>> {
    // rusqlite is sync — without `spawn_blocking` the ~50–500 ms SELECT + sort
    // would block a tokio worker thread, starving every other in-flight
    // request. Db is Arc<Mutex<Connection>> internally so a clone is cheap.
    let db = state.db.clone();
    let items = tokio::task::spawn_blocking(move || db.get_library_media())
        .await
        .map_err(|e| ApiError::internal(format!("join error: {e}")))?
        .map_err(ApiError::from)?;
    Ok(Json(items))
}

pub async fn check_media_badges_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CheckMediaBadgesRequest>,
) -> ApiResult<Json<Vec<crate::commands::MediaBadgeResult>>> {
    let config = state.db.load_config().map_err(ApiError::from)?;
    let mut results = Vec::with_capacity(body.items.len());
    let mut media_presence_cache: std::collections::HashMap<String, crate::commands::MediaServerCheck> =
        std::collections::HashMap::new();

    for item in body.items {
        let (downloaded, size_mismatch) = crate::commands::local_copy_state(&config, &item);

        let check = if let Some(cache_key) = crate::commands::plex_badge_cache_key(&item) {
            if let Some(cached) = media_presence_cache.get(&cache_key).cloned() {
                cached
            } else {
                let result = crate::commands::check_media_server_presence(&config, &item)
                    .await
                    .unwrap_or_else(|_| crate::commands::MediaServerCheck {
                        hit: false,
                        plex_hit: false,
                        emby_hit: false,
                        cache_state: "error".to_string(),
                        debug: "media-server-check:error".to_string(),
                    });
                media_presence_cache.insert(cache_key, result.clone());
                result
            }
        } else {
            crate::commands::MediaServerCheck {
                hit: false,
                plex_hit: false,
                emby_hit: false,
                cache_state: "no-cache-key".to_string(),
                debug: "no-cache-key".to_string(),
            }
        };

        results.push(crate::commands::MediaBadgeResult {
            id: item.id,
            downloaded,
            size_mismatch,
            in_emby: check.hit,
            plex_in_library: Some(check.plex_hit),
            emby_in_library: Some(check.emby_hit),
            cache: Some(check.cache_state),
            debug: Some(check.debug),
        });
    }

    Ok(Json(results))
}

pub async fn apply_tmdb_match(
    AuthUser(_u): AuthUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
    Json(body): Json<ApplyMatchRequest>,
) -> ApiResult<Json<Value>> {
    let api_key = state.db.load_config().map_err(ApiError::from)?.tmdb_api_key;
    let movie = crate::tmdb::fetch_movie_by_id(&api_key, body.tmdb_id, &body.media_type)
        .await.map_err(ApiError::from)?;
    state.db.update_tmdb_manual(id, &movie, &body.media_type).map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

/// Synopsis of one item — the list from `get_media` leaves them out.
pub async fn get_media_overview_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
) -> ApiResult<Json<crate::commands::MediaOverview>> {
    let (tmdb_overview, tmdb_overview_en) = state
        .db
        .get_media_overview(id)
        .map_err(ApiError::from)?
        .ok_or_else(|| ApiError::not_found("Media item not found"))?;
    Ok(Json(crate::commands::MediaOverview { tmdb_overview, tmdb_overview_en }))
}

pub async fn clear_item_metadata_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    state.db.clear_item_metadata(id).map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

/// Admin only: wipes every automatic TMDB match in the library.
pub async fn clear_all_metadata_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    state.db.clear_all_metadata().map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

/// Admin only: forget the whole library so the next index re-parses it.
pub async fn reset_library_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    crate::commands::ensure_not_indexing().map_err(|e| ApiError::bad_request(e))?;
    let removed = state.db.reset_library().map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true, "removed": removed})))
}

/// Admin only: wipe library + settings. Web users, the bootstrap flag and the
/// web-GUI config survive, so the admin keeps access (docs/SECURITY.md §9).
pub async fn factory_reset_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    crate::commands::ensure_not_indexing().map_err(|e| ApiError::bad_request(e))?;
    state.db.factory_reset().map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

// ── Backups (Settings → Sistema → Backups y restauración) ─────────────────────
// Web twins of the desktop export/import buttons. A backup holds every stored
// secret (FTP password, API keys, bot token), so both ask the admin for their
// password again, rate-limited like a login (docs/SECURITY.md §3).

/// Largest backup the import endpoint accepts.
pub const BACKUP_UPLOAD_LIMIT: usize = 1024 * 1024 * 1024;

async fn confirm_admin_password(
    state: &AppState,
    admin: &crate::db::WebUser,
    password: &str,
    headers: &HeaderMap,
    peer: SocketAddr,
) -> ApiResult<()> {
    let ip = client_ip(headers, peer.ip());
    if let Err(retry_after) = rate_limit::check_login_allowed(&admin.email, ip) {
        return Err(ApiError {
            status: StatusCode::TOO_MANY_REQUESTS,
            message: format!(
                "Demasiados intentos. Vuelve a probar en {} s.",
                retry_after.as_secs()
            ),
        });
    }
    let (_user, hash) = state
        .db
        .get_web_user_by_email(&admin.email)
        .map_err(ApiError::from)?
        .ok_or_else(ApiError::unauthorized)?;
    if !verify_password(password, &hash)? {
        rate_limit::record_failure(&admin.email, ip);
        return Err(ApiError {
            status: StatusCode::FORBIDDEN,
            message: "La contraseña no es correcta.".into(),
        });
    }
    rate_limit::clear(&admin.email, ip);
    Ok(())
}

/// A file under `<data dir>/tmp` for one backup transfer.
fn backup_temp_path(state: &AppState, kind: &str) -> ApiResult<std::path::PathBuf> {
    let dir = state.db.data_dir().join("tmp");
    std::fs::create_dir_all(&dir)
        .map_err(|e| ApiError::internal(format!("{}: {e}", dir.display())))?;
    let stamp = chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default();
    Ok(dir.join(format!("backup-{kind}-{stamp}.db")))
}

pub async fn backup_export_handler(
    AdminUser(admin): AdminUser,
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<BackupExportRequest>,
) -> ApiResult<Response> {
    confirm_admin_password(&state, &admin, &body.password, &headers, peer).await?;
    let path = backup_temp_path(&state, "export")?;
    let path_str = path.to_string_lossy().to_string();
    let result = state.db.export_database_for_download(&path_str);
    let bytes = match result {
        Ok(()) => tokio::fs::read(&path).await.map_err(|e| ApiError::internal(e.to_string())),
        Err(e) => Err(ApiError::from(e)),
    };
    let _ = tokio::fs::remove_file(&path).await;
    let bytes = bytes?;
    let filename = format!(
        "boxteam-library-backup-{}.db",
        chrono::Local::now().format("%Y%m%d-%H%M")
    );
    let disposition = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\""))
        .map_err(|e| ApiError::internal(e.to_string()))?;
    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("application/vnd.sqlite3")),
            (header::CONTENT_DISPOSITION, disposition),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        bytes,
    )
        .into_response())
}

/// True when `path` is a SQLite database with a BoxTeam library in it.
fn looks_like_library_backup(path: &std::path::Path) -> bool {
    let Ok(conn) = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    ) else {
        return false;
    };
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('media_items', 'app_config')",
        [],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n == 2)
    .unwrap_or(false)
}

/// Multipart form: `password` (the admin's password) and `file` (the backup).
pub async fn backup_import_handler(
    AdminUser(admin): AdminUser,
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    mut form: Multipart,
) -> ApiResult<Json<Value>> {
    let path = backup_temp_path(&state, "import")?;
    let result = receive_and_import(&state, &admin, &path, &headers, peer, &mut form).await;
    let _ = tokio::fs::remove_file(&path).await;
    result?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn receive_and_import(
    state: &AppState,
    admin: &crate::db::WebUser,
    path: &std::path::Path,
    headers: &HeaderMap,
    peer: SocketAddr,
    form: &mut Multipart,
) -> ApiResult<()> {
    use tokio::io::AsyncWriteExt;

    let mut password: Option<String> = None;
    let mut got_file = false;
    while let Some(mut field) = form
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?
    {
        match field.name() {
            Some("password") => {
                password = Some(field.text().await.map_err(|e| ApiError::bad_request(e.to_string()))?);
            }
            Some("file") => {
                // Check the password before writing anything to disk.
                let Some(pw) = password.as_deref() else {
                    return Err(ApiError::bad_request("Falta la contraseña."));
                };
                confirm_admin_password(state, admin, pw, headers, peer).await?;
                let mut out = tokio::fs::File::create(path)
                    .await
                    .map_err(|e| ApiError::internal(e.to_string()))?;
                while let Some(chunk) = field
                    .chunk()
                    .await
                    .map_err(|e| ApiError::bad_request(e.to_string()))?
                {
                    out.write_all(&chunk).await.map_err(|e| ApiError::internal(e.to_string()))?;
                }
                out.flush().await.map_err(|e| ApiError::internal(e.to_string()))?;
                got_file = true;
            }
            _ => {}
        }
    }
    if !got_file {
        return Err(ApiError::bad_request("No se ha recibido ningún archivo."));
    }
    if !looks_like_library_backup(path) {
        return Err(ApiError::bad_request(
            "Ese archivo no es un backup de BoxTeam.",
        ));
    }
    // Hold the indexing flag so no index pass writes while the DB is swapped.
    let Some(_guard) = crate::commands::IndexingGuard::try_acquire() else {
        return Err(ApiError::bad_request(
            "Hay una indexación en curso. Espera a que termine e inténtalo de nuevo.",
        ));
    };
    state
        .db
        .import_database_keeping_web_access(&path.to_string_lossy())
        .map_err(ApiError::from)?;
    Ok(())
}

// ── Downloads ────────────────────────────────────────────────────────────────

pub async fn get_downloads(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> Json<Vec<crate::downloads::DownloadItem>> {
    Json(crate::commands::downloads_snapshot(&state.db, &state.queue))
}

pub async fn queue_download(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<QueueDownloadRequest>,
) -> ApiResult<Json<u64>> {
    let account_id = body.account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT);
    let config = state.db.load_config_for(account_id).map_err(ApiError::from)?;
    let media_type = state.db.get_media_type_by_path(account_id, &body.ftp_path).ok().flatten();
    let tmdb_genres = state.db.get_tmdb_genres_by_path(account_id, &body.ftp_path).ok().flatten();
    let local_path = crate::commands::compute_local_path(
        &config, &body.ftp_path, &body.filename, media_type.as_deref(), tmdb_genres.as_deref(),
    ).map_err(ApiError::from)?;

    // Deduplicate (also another FTP file that saves to the same local file)
    let local_str = local_path.to_string_lossy().to_string();
    let window = state.app_handle.get_webview_window("main");
    let paused = state.queue.lock().unwrap().find_paused_for(account_id, &body.ftp_path, &local_str);
    if let Some(id) = paused {
        return crate::commands::restart_download_item(&state.db, &state.queue, window, id)
            .map(Json)
            .map_err(ApiError::from);
    }
    let existing = state.queue.lock().unwrap().find_active_for(account_id, &body.ftp_path, &local_str);
    if let Some(id) = existing { return Ok(Json(id)); }

    if let Some(parent) = local_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| ApiError::internal(e.to_string()))?;
    }

    let (id, semaphore, cancel_flag) = {
        let mut queue = state.queue.lock().unwrap();
        let added = queue.add(account_id, body.ftp_path.clone(), body.filename.clone(),
            local_path.to_string_lossy().to_string(), body.media_title.clone());
        queue.set_requested_by(added.0, user.id);
        queue.set_replace_existing(added.0, body.replace_existing);
        added
    };
    { state.db.save_download_state(&state.queue.lock().unwrap().items).ok(); }

    crate::commands::spawn_download_job_pub(
        state.db.clone(), state.queue.clone(), window, config,
        id, body.ftp_path, local_path.to_string_lossy().to_string(), semaphore, cancel_flag,
    );
    Ok(Json(id))
}

pub async fn cancel_download_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<u64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    let window = state.app_handle.get_webview_window("main");
    crate::commands::cancel_download_item(&state.db, &state.queue, window.as_ref(), id);
    Ok(Json(serde_json::json!({"ok": true})))
}

pub async fn pause_download_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<u64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    let window = state.app_handle.get_webview_window("main");
    crate::commands::pause_download_item(&state.db, &state.queue, window.as_ref(), id);
    Ok(Json(serde_json::json!({"ok": true})))
}

pub async fn delete_download_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<u64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    { state.queue.lock().unwrap().items.retain(|i| i.id != id); }
    state.db.save_download_state(&state.queue.lock().unwrap().items).ok();
    Ok(Json(serde_json::json!({"ok": true})))
}

pub async fn clear_completed_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    { state.queue.lock().unwrap().clear_completed(); }
    state.db.save_download_state(&state.queue.lock().unwrap().items).ok();
    Ok(Json(serde_json::json!({"ok": true})))
}

pub async fn retry_download_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<u64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    let window = state.app_handle.get_webview_window("main");
    crate::commands::restart_download_item(&state.db, &state.queue, window, id).map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

pub async fn set_concurrency_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<SetConcurrencyRequest>,
) -> ApiResult<Json<Value>> {
    let max = body.max.clamp(1, 10);
    state.queue.lock().unwrap().update_concurrent(max);
    Ok(Json(serde_json::json!({"ok": true})))
}

// ── Uploads ───────────────────────────────────────────────────────────────────
//
// The upload queue lives in the desktop app (uploads read local files), so
// these only exist to watch and steer it from the web GUI the desktop app
// serves — e.g. from a phone. Admin only: items carry local paths.

fn upload_queue(state: &AppState) -> crate::uploads::SharedUploadQueue {
    state.app_handle.state::<crate::uploads::SharedUploadQueue>().inner().clone()
}

fn upload_events(state: &AppState) -> crate::commands::UploadEvents {
    crate::commands::upload_events(&state.app_handle)
}

fn ok() -> Json<Value> {
    Json(serde_json::json!({"ok": true}))
}

pub async fn get_uploads_handler(
    AdminUser(_u): AdminUser,
    State(state): State<AppState>,
) -> Json<crate::uploads::UploadsSnapshot> {
    Json(crate::commands::uploads_snapshot(&upload_queue(&state)))
}

pub async fn cancel_upload_handler(
    AdminUser(_u): AdminUser,
    Path(id): Path<u64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    crate::commands::uploads_cancel(&state.db, &upload_queue(&state), &upload_events(&state), id);
    Ok(ok())
}

pub async fn pause_upload_handler(
    AdminUser(_u): AdminUser,
    Path(id): Path<u64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    crate::commands::uploads_pause(&state.db, &upload_queue(&state), id).map_err(ApiError::bad_request)?;
    Ok(ok())
}

pub async fn resume_upload_handler(
    AdminUser(_u): AdminUser,
    Path(id): Path<u64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    crate::commands::uploads_resume(&state.db, &upload_queue(&state), &upload_events(&state), id)
        .map_err(ApiError::bad_request)?;
    Ok(ok())
}

pub async fn pause_all_uploads_handler(
    AdminUser(_u): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    crate::commands::uploads_pause_all(&state.db, &upload_queue(&state));
    Ok(ok())
}

pub async fn resume_all_uploads_handler(
    AdminUser(_u): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    crate::commands::uploads_resume_all(&state.db, &upload_queue(&state), &upload_events(&state));
    Ok(ok())
}

pub async fn set_upload_queue_mode_handler(
    AdminUser(_u): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<UploadQueueModeRequest>,
) -> ApiResult<Json<Value>> {
    crate::commands::uploads_set_queue_mode(&state.db, &upload_queue(&state), &upload_events(&state), body.enabled)
        .map_err(ApiError::internal)?;
    Ok(ok())
}

pub async fn reorder_uploads_handler(
    AdminUser(_u): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<ReorderUploadsRequest>,
) -> ApiResult<Json<Value>> {
    crate::commands::uploads_reorder(&state.db, &upload_queue(&state), &upload_events(&state), &body.ids)
        .map_err(ApiError::bad_request)?;
    Ok(ok())
}

pub async fn retry_upload_handler(
    AdminUser(_u): AdminUser,
    Path(id): Path<u64>,
    State(state): State<AppState>,
) -> ApiResult<Json<u32>> {
    let n = crate::commands::uploads_retry_where(&state.db, &upload_queue(&state), &upload_events(&state), |i| {
        i.id == id
    });
    if n == 0 {
        return Err(ApiError::bad_request("Esta subida no se puede reintentar"));
    }
    Ok(Json(n))
}

pub async fn retry_group_uploads_handler(
    AdminUser(_u): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<RetryGroupUploadsRequest>,
) -> ApiResult<Json<u32>> {
    Ok(Json(crate::commands::uploads_retry_where(&state.db, &upload_queue(&state), &upload_events(&state), |i| {
        i.group_id.as_deref() == Some(body.group_id.as_str())
            && matches!(i.status, crate::uploads::UploadStatus::Error | crate::uploads::UploadStatus::Cancelled)
    })))
}

pub async fn retry_all_failed_uploads_handler(
    AdminUser(_u): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<u32>> {
    Ok(Json(crate::commands::uploads_retry_where(&state.db, &upload_queue(&state), &upload_events(&state), |i| {
        matches!(i.status, crate::uploads::UploadStatus::Error)
    })))
}

pub async fn delete_upload_handler(
    AdminUser(_u): AdminUser,
    Path(id): Path<u64>,
    axum::extract::Query(q): axum::extract::Query<DeleteUploadQuery>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    crate::commands::uploads_delete(&state.db, &upload_queue(&state), id, q.delete_remote.unwrap_or(true))
        .await
        .map_err(ApiError::from)?;
    Ok(ok())
}

pub async fn clear_completed_uploads_handler(
    AdminUser(_u): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    crate::commands::uploads_clear_completed(&state.db, &upload_queue(&state));
    Ok(ok())
}

// ── Indexing ──────────────────────────────────────────────────────────────────

pub async fn start_indexing_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    // Take the flag before spawning so two quick requests can't both start
    // a pass (the old load-then-store left a window between them).
    let Some(guard) = crate::commands::IndexingGuard::try_acquire() else {
        return Ok(Json(serde_json::json!({"running": true, "started": false, "message": "Already in progress"})));
    };
    let db = state.db.clone();
    let queue = state.queue.clone();
    let window = state.app_handle.get_webview_window("main");
    tauri::async_runtime::spawn(async move {
        let ok = crate::commands::start_indexing_internal(db.clone(), window.clone(), Some(queue))
            .await
            .is_ok();
        drop(guard);
        if ok {
            crate::commands::spawn_post_index_topups(db, window);
        }
    });
    Ok(Json(serde_json::json!({"running": true, "started": true, "message": "Indexing started"})))
}

/// Admin only: re-matches (and overwrites) every automatic match — long
/// running and hammers the TMDB quota.
pub async fn rematch_all_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    let db = state.db.clone();
    let window = state.app_handle.get_webview_window("main");
    tauri::async_runtime::spawn(async move {
        crate::commands::rematch_all_internal(db, window).await.ok();
    });
    Ok(Json(serde_json::json!({"ok": true, "message": "Re-match started"})))
}

pub async fn refresh_all_metadata_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    let db = state.db.clone();
    let window = state.app_handle.get_webview_window("main");
    tauri::async_runtime::spawn(async move {
        crate::commands::refresh_all_metadata_internal(db, window, crate::commands::MetadataRefreshMode::Manual)
            .await
            .ok();
    });
    Ok(Json(serde_json::json!({"ok": true, "message": "Metadata refresh started"})))
}

pub async fn refresh_watch_providers_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    let db = state.db.clone();
    let window = state.app_handle.get_webview_window("main");
    tauri::async_runtime::spawn(async move {
        crate::commands::refresh_watch_providers_internal(db, window)
            .await
            .ok();
    });
    Ok(Json(serde_json::json!({"ok": true, "message": "Streaming providers refresh started"})))
}

pub async fn indexing_status_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<crate::web::dto::IndexingStatusResponse>> {
    let running = crate::commands::is_indexing_running();
    let last_indexed_at = state.db.load_last_indexed_at().ok().flatten();
    let library_rev = state.db.library_revision().ok();
    Ok(Json(IndexingStatusResponse { running, last_indexed_at, library_rev }))
}

// ── Settings ─────────────────────────────────────────────────────────────────

pub async fn get_settings(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<crate::db::AppConfig>> {
    let mut cfg = state.db.load_config().map_err(ApiError::from)?;
    // Redact all third-party credentials so an authenticated user (or anyone
    // holding a stolen bearer token) can't read them back. PUT round-trips
    // the sentinel as "leave unchanged".
    cfg.ftp_pass = redact::mask(&cfg.ftp_pass);
    cfg.tmdb_api_key = redact::mask(&cfg.tmdb_api_key);
    cfg.emby_api_key = redact::mask(&cfg.emby_api_key);
    cfg.plex_token = redact::mask(&cfg.plex_token);
    cfg.telegram_bot_token = redact::mask(&cfg.telegram_bot_token);
    cfg.omdb_api_key = redact::mask(&cfg.omdb_api_key);
    cfg.tvdb_api_key = redact::mask(&cfg.tvdb_api_key);
    Ok(Json(cfg))
}

/// Admins and editors only: a plain user used to be able to rewrite every
/// setting here, FTP host included, although the UI shows them read-only.
pub async fn put_settings(
    EditorUser(_u): EditorUser,
    State(state): State<AppState>,
    Json(mut config): Json<crate::db::AppConfig>,
) -> ApiResult<Json<Value>> {
    // If the client echoed back the REDACTED sentinel (i.e. the user opened
    // Settings but didn't touch this field), preserve the existing value.
    // On first run there is no stored config yet (load_config fails on the
    // missing keys, which used to make the web setup wizard fail with
    // "Missing config key 'ftp_host'"): nothing to preserve then, and a stray
    // sentinel becomes an empty value instead of being stored.
    let current = state.db.load_config().ok();
    let keep = |provided: &str, stored: fn(&crate::db::AppConfig) -> &String| {
        redact::preserve(provided, current.as_ref().map(stored).map_or("", String::as_str))
    };
    // Secrets sent to a stored address stay bound to it (see
    // redact::preserve_for_endpoint): moving the FTP host, Emby or Plex URL
    // requires typing the credential again.
    let stored = |f: fn(&crate::db::AppConfig) -> &String| {
        current.as_ref().map(f).map_or("", String::as_str)
    };
    let same_ftp = current.as_ref().is_none_or(|c| {
        c.ftp_host == config.ftp_host && c.ftp_port == config.ftp_port && c.ftp_user == config.ftp_user
    });
    let same_emby = current.as_ref().is_none_or(|c| c.emby_url == config.emby_url);
    let same_plex = current.as_ref().is_none_or(|c| c.plex_url == config.plex_url);
    config.ftp_pass = redact::preserve_for_endpoint(&config.ftp_pass, stored(|c| &c.ftp_pass), same_ftp, "la contraseña FTP")
        .map_err(ApiError::bad_request)?;
    config.emby_api_key = redact::preserve_for_endpoint(&config.emby_api_key, stored(|c| &c.emby_api_key), same_emby, "la clave de Emby")
        .map_err(ApiError::bad_request)?;
    config.plex_token = redact::preserve_for_endpoint(&config.plex_token, stored(|c| &c.plex_token), same_plex, "el token de Plex")
        .map_err(ApiError::bad_request)?;
    config.tmdb_api_key = keep(&config.tmdb_api_key, |c| &c.tmdb_api_key);
    config.telegram_bot_token = keep(&config.telegram_bot_token, |c| &c.telegram_bot_token);
    config.omdb_api_key = keep(&config.omdb_api_key, |c| &c.omdb_api_key);
    config.tvdb_api_key = keep(&config.tvdb_api_key, |c| &c.tvdb_api_key);
    config.peticiones_url = crate::peticiones::normalize_url(&config.peticiones_url).map_err(ApiError::bad_request)?;

    state.db.save_config(&config).map_err(ApiError::from)?;
    // Invalidate badge cache so stale "not-configured" entries are evicted on config changes.
    crate::commands::BADGE_RESULT_CACHE.lock().unwrap().clear();
    Ok(Json(serde_json::json!({"ok": true})))
}

pub async fn has_config_handler(State(state): State<AppState>) -> Json<Value> {
    Json(serde_json::json!({"has_config": state.db.has_config().unwrap_or(false)}))
}

/// Builds the FTP endpoint for a Settings probe. Settings may send the stored
/// password redacted (GET /settings returns it that way) — it is swapped back
/// ONLY for the stored host/port/user. Otherwise a client could point the
/// probe at its own server and receive the real FTP password in PASS.
/// `editing` (admin-only callers) lets that account's password follow a new
/// host or port, so moving a server doesn't ask for it again. An admin could
/// use that to learn the password: accepted, and never open to other roles.
fn ftp_probe_endpoint(state: &AppState, body: TestFtpRequest, editing: Option<i64>) -> ApiResult<crate::ftp::FtpEndpoint> {
    let pass = if body.pass == redact::REDACTED {
        // The stored password only ever goes to the server it belongs to.
        let accounts = state.db.ftp_accounts().unwrap_or_default();
        crate::accounts::stored_password(&accounts, editing, &body.host, body.port, &body.user)
            .ok_or_else(|| ApiError::from("Vuelve a escribir la contraseña FTP para probar con otro usuario".to_string()))?
    } else {
        body.pass
    };
    Ok(crate::ftp::FtpEndpoint {
        host: body.host,
        port: body.port,
        user: body.user,
        pass,
        tls: body.tls,
        tls_accept_invalid_certs: body.tls_accept_invalid_certs,
    })
}

pub async fn test_ftp_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<TestFtpRequest>,
) -> ApiResult<Json<Value>> {
    let ep = ftp_probe_endpoint(&state, body, None)?;
    crate::ftp::test_connection(&ep).await.map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

/// How long the account editor waits for the FTP server.
const FTP_FORM_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// Settings → "Cargar carpetas raíz FTP" in web mode (the desktop app uses
/// the `ftp_list_root_dirs_preview` command). Admin-only, like saving settings.
pub async fn ftp_root_dirs_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<crate::web::dto::FtpRootDirsRequest>,
) -> ApiResult<Json<Vec<String>>> {
    let ep = ftp_probe_endpoint(&state, body.ftp, body.account_id)?;
    // The form waits for this: a server that doesn't answer must not leave it
    // on «Guardando…». The text has "timed out" so the UI explains it.
    let entries = tokio::time::timeout(FTP_FORM_TIMEOUT, crate::ftp::list_raw(&ep, &body.root)).await
        .map_err(|_| ApiError::from(format!("{}:{}: timed out after {}s", ep.host, ep.port, FTP_FORM_TIMEOUT.as_secs())))?
        .map_err(ApiError::from)?;
    Ok(Json(crate::commands::parse_dir_names(entries)))
}

/// Swaps a redacted media-server secret for the stored one, but only when the
/// URL is the stored one — same rule as saving (redact::preserve_for_endpoint),
/// so the probe can't ship the stored key to a server the caller picked.
fn media_server_secret(provided: &str, url: &str, stored_url: &str, stored: &str, field: &str) -> ApiResult<String> {
    redact::preserve_for_endpoint(provided, stored, url == stored_url, field).map_err(ApiError::bad_request)
}

pub async fn test_emby_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<crate::web::dto::TestMediaServerRequest>,
) -> ApiResult<Json<String>> {
    let config = state.db.load_config().map_err(ApiError::from)?;
    let key = media_server_secret(&body.secret, &body.url, &config.emby_url, &config.emby_api_key, "la clave de Emby")?;
    let name = crate::commands::test_emby_connection(body.url, key).await.map_err(ApiError::from)?;
    Ok(Json(name))
}

pub async fn test_plex_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<crate::web::dto::TestMediaServerRequest>,
) -> ApiResult<Json<String>> {
    let config = state.db.load_config().map_err(ApiError::from)?;
    let token = media_server_secret(&body.secret, &body.url, &config.plex_url, &config.plex_token, "el token de Plex")?;
    let name = crate::commands::test_plex_connection(body.url, token).await.map_err(ApiError::from)?;
    Ok(Json(name))
}

// ── Telegram announcement channel (Settings → Avisos) ──────────────────────
// Web twins of the desktop `check_telegram_setup`, `detect_telegram_chat`,
// `test_telegram` and `test_telegram_upload_sample` commands. Admin-only,
// like the other connection tests.

/// A redacted token is the one stored for that FTP account's channel (the
/// main channel without an account, or when that one uses the main bot). Any
/// token only ever goes to Telegram.
fn telegram_token(state: &AppState, body: &crate::web::dto::TelegramChannelRequest) -> ApiResult<String> {
    let own = match body.account_id {
        None | Some(crate::accounts::MAIN_ACCOUNT) => None,
        Some(id) => state.db.ftp_accounts().map_err(ApiError::from)?
            .into_iter().find(|a| a.id == id).map(|a| a.telegram_bot_token).filter(|t| !t.is_empty()),
    };
    let stored = match own {
        Some(token) => token,
        None => state.db.load_config().map_err(ApiError::from)?.telegram_bot_token,
    };
    let token = redact::preserve(body.token.trim(), &stored);
    if token.trim().is_empty() {
        return Err(ApiError::bad_request("Falta el token del bot."));
    }
    Ok(token.trim().to_string())
}

pub async fn telegram_setup_check_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<crate::web::dto::TelegramChannelRequest>,
) -> ApiResult<Json<crate::telegram::SetupCheck>> {
    let token = telegram_token(&state, &body)?;
    let check = crate::commands::check_telegram_setup(token, body.chat_id.trim().to_string())
        .await
        .map_err(ApiError::from)?;
    Ok(Json(check))
}

pub async fn telegram_detect_chat_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<crate::web::dto::TelegramChannelRequest>,
) -> ApiResult<Json<crate::telegram::DetectedChat>> {
    let token = telegram_token(&state, &body)?;
    let chat = crate::commands::detect_telegram_chat(token).await.map_err(ApiError::from)?;
    Ok(Json(chat))
}

pub async fn telegram_test_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<crate::web::dto::TelegramChannelRequest>,
) -> ApiResult<Json<Value>> {
    let token = telegram_token(&state, &body)?;
    crate::commands::test_telegram(token, body.chat_id.trim().to_string())
        .await
        .map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn telegram_test_sample_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Json(body): Json<crate::web::dto::TelegramChannelRequest>,
) -> ApiResult<Json<Value>> {
    let token = telegram_token(&state, &body)?;
    crate::commands::test_telegram_upload_sample(token, body.chat_id.trim().to_string())
        .await
        .map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ── FTP accounts ─────────────────────────────────────────────────────────────

#[derive(Debug, serde::Deserialize)]
pub struct FtpAccountQuery {
    #[serde(default)]
    account_id: Option<i64>,
}

/// Names and colours for the library filter: any signed-in user.
pub async fn ftp_account_names_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::accounts::FtpAccountSummary>>> {
    crate::accounts::summaries(&state.db).map(Json).map_err(ApiError::from)
}

/// Accounts with their connection, for Settings. Admin-only, and even then
/// the passwords stay on the server.
pub async fn ftp_accounts_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::accounts::FtpAccount>>> {
    let mut accounts = state.db.ftp_accounts().map_err(ApiError::from)?;
    for a in &mut accounts {
        a.pass = redact::mask(&a.pass);
        a.telegram_bot_token = redact::mask(&a.telegram_bot_token);
    }
    Ok(Json(accounts))
}

pub async fn save_ftp_account_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Json(mut account): Json<crate::accounts::FtpAccount>,
) -> ApiResult<Json<i64>> {
    let stored = state.db.ftp_accounts().map_err(ApiError::from)?
        .into_iter().find(|a| a.id == account.id);
    account.host = account.host.trim().to_string();
    // A new host or port keeps the stored password; another user asks for it.
    let same = stored.as_ref().is_some_and(|a| a.user == account.user);
    if stored.is_none() && account.pass == redact::REDACTED {
        return Err(ApiError::bad_request("Escribe la contraseña de la cuenta."));
    }
    let (current, bot) = stored.map(|a| (a.pass, a.telegram_bot_token)).unwrap_or_default();
    account.telegram_bot_token = redact::preserve(account.telegram_bot_token.trim(), &bot);
    if account.pass == redact::REDACTED && !same {
        return Err(ApiError::bad_request("Has cambiado el usuario: escribe su contraseña para guardar la cuenta."));
    }
    account.pass = redact::preserve(&account.pass, &current);
    state.db.save_ftp_account(account).map(Json).map_err(ApiError::from)
}

pub async fn delete_ftp_account_handler(
    AdminUser(_admin): AdminUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
) -> ApiResult<Json<usize>> {
    let sessions = state.db.peticiones_sessions_of(id).map_err(ApiError::from)?;
    let removed = crate::accounts::remove(&state.db, &state.queue, &state.app_handle, id).map_err(ApiError::from)?;
    crate::peticiones::end_sessions(sessions);
    Ok(Json(removed))
}

/// Settings → FTP permission report. Admin-only: the probe writes (and
/// removes) a temporary folder and file on the FTP server.
pub async fn ftp_permissions_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    axum::extract::Query(query): axum::extract::Query<FtpAccountQuery>,
) -> ApiResult<Json<crate::ftp::FtpPermissions>> {
    let account_id = query.account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT);
    let config = state.db.load_config_for(account_id).map_err(ApiError::from)?;
    Ok(Json(
        crate::ftp::probe_permissions(&crate::ftp::FtpEndpoint::from_config(&config), &config.ftp_root).await,
    ))
}

/// Resolves the REDACTED sentinel back to the stored key so the user can press
/// "Probar" without retyping the existing credential. An empty `api_key` is
/// treated as a deliberate "test with no key" — the upstream probe will fail.
async fn resolve_secret(state: &AppState, provided: &str, current_getter: impl FnOnce(&crate::db::AppConfig) -> String) -> String {
    if provided == redact::REDACTED {
        state.db.load_config().ok().map(|c| current_getter(&c)).unwrap_or_default()
    } else {
        provided.to_string()
    }
}

pub async fn test_tmdb_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<crate::web::dto::TestApiKeyRequest>,
) -> ApiResult<Json<Value>> {
    let key = resolve_secret(&state, &body.api_key, |c| c.tmdb_api_key.clone()).await;
    let ok = crate::tmdb::validate_api_key(&key).await;
    Ok(Json(serde_json::json!(ok)))
}

pub async fn test_omdb_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<crate::web::dto::TestApiKeyRequest>,
) -> ApiResult<Json<Value>> {
    let key = resolve_secret(&state, &body.api_key, |c| c.omdb_api_key.clone()).await;
    let ok = crate::omdb::validate_api_key(&key).await;
    Ok(Json(serde_json::json!(ok)))
}

pub async fn test_tvdb_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<crate::web::dto::TestApiKeyRequest>,
) -> ApiResult<Json<Value>> {
    let key = resolve_secret(&state, &body.api_key, |c| c.tvdb_api_key.clone()).await;
    let ok = crate::tvdb::validate_api_key(&key).await;
    Ok(Json(serde_json::json!(ok)))
}

pub async fn refresh_ratings_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    if crate::commands::RATINGS_REFRESH_RUNNING
        .load(std::sync::atomic::Ordering::SeqCst)
    {
        return Ok(Json(serde_json::json!({
            "ok": false,
            "error": "Ratings refresh already running"
        })));
    }
    let db = state.db.clone();
    // Fire-and-forget: progress is broadcast over the WS channel, the HTTP
    // response just acknowledges the job started.
    tokio::spawn(async move {
        if let Err(e) = crate::commands::refresh_all_ratings_internal(db, None, crate::commands::RatingsRefreshMode::Missing).await {
            eprintln!("[ratings] refresh job failed: {e}");
        }
    });
    Ok(Json(serde_json::json!({"ok": true})))
}

// ── WEBGUI config ─────────────────────────────────────────────────────────────

pub async fn get_webgui_config_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<crate::db::WebGuiConfig>> {
    let mut cfg = state.db.load_webgui_config().map_err(ApiError::from)?;
    cfg.smtp_pass = redact::mask(&cfg.smtp_pass);
    Ok(Json(cfg))
}

pub async fn put_webgui_config_handler(
    EditorUser(_u): EditorUser,
    State(state): State<AppState>,
    Json(mut config): Json<crate::db::WebGuiConfig>,
) -> ApiResult<Json<Value>> {
    let current = state.db.load_webgui_config().map_err(ApiError::from)?;
    let same_smtp = current.smtp_host == config.smtp_host
        && current.smtp_port == config.smtp_port
        && current.smtp_user == config.smtp_user;
    config.smtp_pass = redact::preserve_for_endpoint(&config.smtp_pass, &current.smtp_pass, same_smtp, "la contraseña SMTP")
        .map_err(ApiError::bad_request)?;
    state.db.save_webgui_config(&config).map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true, "note": "Restart required for bind changes to take effect"})))
}

// ── TMDB ─────────────────────────────────────────────────────────────────────

pub async fn search_tmdb_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<TmdbSearchRequest>,
) -> ApiResult<Json<Vec<crate::tmdb::TmdbMovie>>> {
    let config = state.db.load_config().map_err(ApiError::from)?;
    let media_type = body.media_type.as_deref().unwrap_or("movie");
    let year = body.year.map(|y| y as u16);
    let results = crate::tmdb::search_tmdb_or_id(
        &config.tmdb_api_key, &body.query, media_type, None,
    ).await.map_err(ApiError::from)?;
    let _ = year; // year filtering can be added client-side
    Ok(Json(results))
}

// ── Watchlist ─────────────────────────────────────────────────────────────────

pub async fn get_watchlist_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::db::WatchlistItem>>> {
    // Watchlist is shared across the Tauri "house" account (user_id=0) and
    // every authenticated web user, so the desktop app and the web UI see the
    // same titles. Auth is still required to access the endpoint.
    let items = state.db.get_watchlist(0).map_err(ApiError::from)?;
    Ok(Json(items))
}

pub async fn add_watchlist_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<AddWatchlistRequest>,
) -> ApiResult<Json<serde_json::Value>> {
    let auto_download = body.auto_download.unwrap_or(false);
    let id = state.db.add_watchlist_item(
        // Shared house watchlist — see get_watchlist_handler.
        0,
        body.tmdb_id,
        &body.tmdb_type,
        &body.title,
        body.title_en.as_deref(),
        body.poster.as_deref(),
        body.overview.as_deref(),
        body.overview_en.as_deref(),
        body.status.as_deref(),
        body.release_date.as_deref(),
        body.year,
        body.latest_season,
        body.scope.as_deref().unwrap_or("all"),
        auto_download,
        body.profile_id.unwrap_or(1),
    ).map_err(ApiError::from)?;
    // What it already has is not news.
    crate::notices::followed(&state.db);

    // If auto-download is on, check already-indexed files for matches immediately.
    if auto_download {
        let db = state.db.clone();
        let queue = state.queue.clone();
        let window = state.app_handle.get_webview_window("main")
            .filter(|w| w.is_visible().ok().unwrap_or(false));
        tokio::spawn(async move {
            crate::commands::trigger_watchlist_auto_downloads(db, queue, window).await;
        });
    }

    Ok(Json(serde_json::json!({ "id": id })))
}

pub async fn remove_watchlist_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    // Shared house watchlist — see get_watchlist_handler.
    state.db.remove_watchlist_item(id, 0).map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn update_watchlist_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
    Json(body): Json<UpdateWatchlistRequest>,
) -> ApiResult<Json<Value>> {
    // Shared house watchlist — see get_watchlist_handler.
    state.db.update_watchlist_item(id, 0, &body.scope, body.auto_download, body.profile_id.unwrap_or(1)).map_err(ApiError::from)?;
    // If auto-download was just enabled, immediately scan for matching indexed files.
    if body.auto_download {
        let db = state.db.clone();
        let queue = state.queue.clone();
        let window = state.app_handle.get_webview_window("main")
            .filter(|w| w.is_visible().ok().unwrap_or(false));
        tokio::spawn(async move {
            crate::commands::trigger_watchlist_auto_downloads(db, queue, window).await;
        });
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn check_watchlist_handler(
    AuthUser(_u): AuthUser,
    Path(tmdb_id): Path<i64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Option<crate::db::WatchlistItem>>> {
    // Shared house watchlist — see get_watchlist_handler.
    let item = state.db.check_watchlist_item(tmdb_id, 0).map_err(ApiError::from)?;
    Ok(Json(item))
}

pub async fn watchlist_coverage_handler(
    AuthUser(_u): AuthUser,
    Path(tmdb_id): Path<i64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::db::WatchlistCoverageItem>>> {
    let items = state.db.get_watchlist_library_coverage(tmdb_id).map_err(ApiError::from)?;
    Ok(Json(items))
}

pub async fn get_profiles_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::db::QualityProfile>>> {
    let profiles = state.db.get_quality_profiles().map_err(ApiError::from)?;
    Ok(Json(profiles))
}

pub async fn create_profile_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<CreateQualityProfileRequest>,
) -> ApiResult<Json<crate::db::QualityProfile>> {
    let profile = state.db.create_quality_profile(
        &body.name,
        body.min_resolution.as_deref(),
        body.preferred_resolution.as_deref(),
        body.prefer_hdr,
        &body.preferred_codecs,
        &body.preferred_audio_codecs,
        &body.preferred_release_types,
        body.min_size_gb,
        body.max_size_gb,
        body.allow_upgrades,
    ).map_err(ApiError::from)?;
    Ok(Json(profile))
}

pub async fn update_profile_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
    Json(body): Json<UpdateQualityProfileRequest>,
) -> ApiResult<Json<Value>> {
    state.db.update_quality_profile(
        id,
        &body.name,
        body.min_resolution.as_deref(),
        body.preferred_resolution.as_deref(),
        body.prefer_hdr,
        &body.preferred_codecs,
        &body.preferred_audio_codecs,
        &body.preferred_release_types,
        body.min_size_gb,
        body.max_size_gb,
        body.allow_upgrades,
    ).map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn delete_profile_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    state.db.delete_quality_profile(id).map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ── SMTP test ─────────────────────────────────────────────────────────────────

pub async fn smtp_test_handler(
    AuthUser(u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    let cfg = state.db.load_webgui_config().map_err(ApiError::from)?;
    if cfg.smtp_host.is_empty() {
        return Err(ApiError::bad_request("SMTP host not configured"));
    }
    if cfg.smtp_from.is_empty() {
        return Err(ApiError::bad_request("SMTP from address not configured"));
    }
    // Send a real test email to the logged-in user
    send_otp_email(&cfg, &u.email, "TEST-123456")
        .await
        .map_err(|e| ApiError::bad_request(format!("SMTP test failed: {e}")))?;
    Ok(Json(serde_json::json!({"ok": true, "sent_to": u.email})))
}

// ── SMTP email sending (OTP) ──────────────────────────────────────────────────

pub async fn send_otp_email(cfg: &crate::db::WebGuiConfig, to: &str, code: &str) -> Result<(), String> {
    use lettre::{
        message::Mailbox,
        transport::smtp::authentication::Credentials,
        AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
    };

    let from: Mailbox = cfg.smtp_from.parse().map_err(|e: lettre::address::AddressError| e.to_string())?;
    let to_addr: Mailbox = to.parse().map_err(|e: lettre::address::AddressError| e.to_string())?;

    let subject = if code == "TEST-123456" {
        "BoxTeam – SMTP test email".to_string()
    } else {
        "BoxTeam – Your login code".to_string()
    };
    let body = if code == "TEST-123456" {
        "This is a test email from BoxTeam. Your SMTP configuration is working correctly.".to_string()
    } else {
        format!("Your one-time login code is: {code}\n\nThis code expires in 5 minutes.\nIf you did not request this, ignore this email.")
    };

    let email = Message::builder()
        .from(from)
        .to(to_addr)
        .subject(subject)
        .body(body)
        .map_err(|e| e.to_string())?;

    let creds = Credentials::new(cfg.smtp_user.clone(), cfg.smtp_pass.clone());

    // "tls" = implicit TLS (port 465), "starttls" = STARTTLS upgrade (port 587)
    let use_tls = cfg.smtp_tls_mode == "tls";
    if use_tls {
        let mailer = AsyncSmtpTransport::<Tokio1Executor>::relay(&cfg.smtp_host)
            .map_err(|e| e.to_string())?
            .port(cfg.smtp_port)
            .credentials(creds)
            .build();
        mailer.send(email).await.map_err(|e| e.to_string())?;
    } else {
        let mailer = AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&cfg.smtp_host)
            .map_err(|e| e.to_string())?
            .port(cfg.smtp_port)
            .credentials(creds)
            .build();
        mailer.send(email).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ─── Personal Telegram subscription handlers ───────────────────────────────────

/// GET /notifications/subscription — returns the calling user's subscription, if any.
pub async fn get_telegram_sub_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    let sub = state.db.get_telegram_sub(user.id).map_err(ApiError::from)?;
    let masked = sub.map(|mut s| {
        s.telegram_bot_token = redact::mask(&s.telegram_bot_token);
        s
    });
    Ok(Json(serde_json::to_value(masked).unwrap_or(Value::Null)))
}

/// POST /notifications/subscription/link — discovers chat_id via the user's bot and creates the subscription.
pub async fn link_telegram_bot_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<LinkTelegramBotRequest>,
) -> ApiResult<Json<Value>> {
    let chat_id = crate::telegram::get_updates_first_chat_id(&body.bot_token)
        .await
        .map_err(ApiError::from)?
        .ok_or_else(|| {
            ApiError::bad_request(
                "Aún no hay mensajes en tu bot. Abre Telegram, busca tu bot y envíale cualquier mensaje, luego vuelve a intentarlo.",
            )
        })?;

    state
        .db
        .upsert_telegram_sub(user.id, &body.bot_token, &chat_id, true, true)
        .map_err(ApiError::from)?;

    let welcome = "✅ <b>BoxTeam</b> — Tu bot está vinculado correctamente.\n\nA partir de ahora recibirás avisos personales aquí.";
    crate::telegram::send_message(&body.bot_token, &chat_id, welcome)
        .await
        .ok();

    let sub = state.db.get_telegram_sub(user.id).map_err(ApiError::from)?;
    Ok(Json(serde_json::to_value(sub).unwrap_or(Value::Null)))
}

/// PUT /notifications/subscription — updates notification preferences.
pub async fn update_telegram_sub_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateTelegramSubRequest>,
) -> ApiResult<Json<Value>> {
    let sub = state
        .db
        .get_telegram_sub(user.id)
        .map_err(ApiError::from)?
        .ok_or_else(|| ApiError::not_found("No hay suscripción activa."))?;
    state
        .db
        .upsert_telegram_sub(user.id, &sub.telegram_bot_token, &sub.telegram_chat_id, body.notify_new_content, body.notify_downloads)
        .map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

/// DELETE /notifications/subscription — removes the subscription.
pub async fn revoke_telegram_sub_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    state
        .db
        .delete_telegram_sub(user.id)
        .map_err(ApiError::from)?;
    Ok(Json(serde_json::json!({"ok": true})))
}

pub async fn watchlist_seasons_handler(
    AuthUser(_u): AuthUser,
    Path(tmdb_id): Path<i64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::tmdb::TmdbSeason>>> {
    let api_key = state.db.load_config().map_err(ApiError::from)?.tmdb_api_key;
    let seasons = crate::tmdb::fetch_tv_seasons(&api_key, tmdb_id)
        .await
        .map_err(ApiError::from)?;
    Ok(Json(seasons))
}

/// GET /discover?kind=recent|trending|upcoming|top_rated&media_type=movie|tv|all&provider=<id>
pub async fn discover_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<DiscoverQuery>,
) -> ApiResult<Json<Vec<crate::discover::DiscoverItem>>> {
    let kind = crate::discover::DiscoverKind::parse(&q.kind)
        .ok_or_else(|| ApiError::bad_request("Lista de Descubrir desconocida."))?;
    let media = crate::discover::DiscoverMedia::parse(&q.media_type)
        .ok_or_else(|| ApiError::bad_request("Tipo de contenido desconocido."))?;
    let provider = crate::discover::parse_provider(q.provider)
        .map_err(|_| ApiError::bad_request("Plataforma desconocida."))?;
    let api_key = state.db.load_config().map_err(ApiError::from)?.tmdb_api_key;
    let items = crate::discover::fetch_list(&api_key, kind, media, provider)
        .await
        .map_err(ApiError::from)?;
    Ok(Json(items))
}

/// GET /discover/recommendations — what the library has that looks like what
/// the caller downloaded.
pub async fn recommendations_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(q): Query<RecommendationsQuery>,
) -> ApiResult<Json<Vec<crate::recommend::Row>>> {
    let (media, provider, extra) =
        crate::recommend::parse(&q.media_type, q.provider, &q.extra).map_err(ApiError::bad_request)?;
    crate::recommend::recommend(&state.db, user.id, media, provider, extra).await.map(Json).map_err(ApiError::from)
}

/// GET /discover/providers — platforms of the watch region with TMDB logos.
pub async fn discover_providers_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::discover::DiscoverProvider>>> {
    let api_key = state.db.load_config().map_err(ApiError::from)?.tmdb_api_key;
    let list = crate::discover::fetch_providers(&api_key).await.map_err(ApiError::from)?;
    Ok(Json(list))
}

/// GET /trailer?media_type=movie|tv&tmdb_id=<id>&language=es|en
pub async fn trailer_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<TrailerQuery>,
) -> ApiResult<Json<Option<crate::trailers::Trailer>>> {
    let media = crate::trailers::parse_media(&q.media_type)
        .ok_or_else(|| ApiError::bad_request("Tipo de contenido desconocido."))?;
    let language = crate::trailers::parse_language(&q.language)
        .ok_or_else(|| ApiError::bad_request("Idioma desconocido."))?;
    let api_key = state.db.load_config().map_err(ApiError::from)?.tmdb_api_key;
    let trailer = crate::trailers::fetch(&api_key, media, q.tmdb_id, language)
        .await
        .map_err(ApiError::from)?;
    Ok(Json(trailer))
}

/// GET /people/credits?media_type=movie|tv&tmdb_id=<id>
pub async fn title_credits_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<TitleCreditsQuery>,
) -> ApiResult<Json<crate::people::Credits>> {
    let media = crate::trailers::parse_media(&q.media_type)
        .ok_or_else(|| ApiError::bad_request("Tipo de contenido desconocido."))?;
    crate::people::credits(&state.db, media, q.tmdb_id).await.map(Json).map_err(ApiError::from)
}

/// GET /people?query=<name>&section=<library section>
pub async fn search_people_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<PeopleQuery>,
) -> ApiResult<Json<Vec<crate::people::Person>>> {
    let section = match q.section.as_deref().filter(|s| !s.is_empty()) {
        Some(raw) => Some(crate::people::parse_section(raw).ok_or_else(|| ApiError::bad_request("Sección desconocida."))?),
        None => None,
    };
    crate::people::search(&state.db, &q.query, section).map(Json).map_err(ApiError::from)
}

/// GET /people/{id}
pub async fn person_handler(
    AuthUser(_u): AuthUser,
    Path(id): Path<i64>,
    State(state): State<AppState>,
) -> ApiResult<Json<Option<crate::people::Person>>> {
    crate::people::person(&state.db, id).map(Json).map_err(ApiError::from)
}

// ── WebSocket event stream ────────────────────────────────────────────────────

/// Upgrades a connection to a WebSocket that subscribes to all server-push
/// events (indexed via `crate::ws_broadcast`). Requires a valid auth token in
/// the `Authorization: Bearer <token>` header or `?token=<token>` query param.
pub async fn ws_handler(
    ws: axum::extract::ws::WebSocketUpgrade,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
    axum::extract::State(state): axum::extract::State<AppState>,
    headers: axum::http::HeaderMap,
) -> axum::response::Response {
    // Accept token from query-string (?token=…) or Authorization header.
    let token = params.get("token").cloned().or_else(|| {
        headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer ").map(str::to_string))
    });

    let authenticated = match token {
        Some(t) => state.db.validate_web_session(&t).ok().flatten().is_some(),
        None => false,
    };

    ws.on_upgrade(move |socket| handle_ws(socket, authenticated))
}

async fn handle_ws(
    mut socket: axum::extract::ws::WebSocket,
    authenticated: bool,
) {
    use axum::extract::ws::Message;

    if !authenticated {
        let _ = socket
            .send(Message::Text(
                r#"{"event":"error","payload":{"message":"Unauthorized"}}"#.into(),
            ))
            .await;
        return;
    }

    let mut rx = crate::WS_TX.subscribe();

    loop {
        tokio::select! {
            // Receive broadcast event and forward to client
            result = rx.recv() => {
                match result {
                    Ok(msg) => {
                        if socket.send(Message::Text(msg.into())).await.is_err() {
                            break; // Client disconnected
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                        eprintln!("[ws] client lagged, skipped {n} messages");
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
            // Echo client pings back (keep-alive)
            msg = socket.recv() => {
                match msg {
                    Some(Ok(Message::Ping(data))) => {
                        if socket.send(Message::Pong(data)).await.is_err() { break; }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {} // ignore other messages from client
                }
            }
        }
    }
}


// ── Request server ("peticiones") ─────────────────────────────────────────────
// The browser talks to BoxTeam only; BoxTeam calls the request server with
// the caller's own linked account (see crate::peticiones). `?account_id=` picks
// the FTP account whose request server is used; without it, the main one's.

use crate::peticiones::Who;

fn pet_error(e: crate::peticiones::PetError) -> ApiError {
    use crate::peticiones::PetError;
    // Never 401: the web frontend reads that as "BoxTeam session ended".
    let status = match &e {
        PetError::Invalid(_) => StatusCode::BAD_REQUEST,
        PetError::NotConnected(_) => StatusCode::CONFLICT,
        PetError::Upstream(_) => StatusCode::BAD_GATEWAY,
    };
    ApiError { status, message: e.message().to_string() }
}

/// POST /peticiones/test — admin-only, like the other connection probes: it
/// makes the server fetch a URL the caller picked.
pub async fn test_peticiones_handler(
    AdminUser(_admin): AdminUser,
    Json(body): Json<PeticionesTestRequest>,
) -> ApiResult<Json<String>> {
    crate::peticiones::test_server(&body.url).await.map(Json).map_err(pet_error)
}

/// GET /peticiones/accounts — the caller's links on every FTP account.
pub async fn list_peticiones_accounts_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::peticiones::PeticionesStatus>>> {
    crate::peticiones::statuses(&state.db, user.id).await.map(Json).map_err(pet_error)
}

/// GET /peticiones/permissions — who may ask through an admin's account.
pub async fn list_peticion_permissions_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::household::Permission>>> {
    crate::household::permissions(&state.db).map(Json).map_err(ApiError::from)
}

/// PUT /users/{id}/peticiones — lets a user ask in the calling admin's name.
pub async fn set_peticion_permission_handler(
    AdminUser(admin): AdminUser,
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<PeticionPermissionRequest>,
) -> ApiResult<StatusCode> {
    crate::household::set_permission(&state.db, admin.id, id, &body.mode).map_err(ApiError::bad_request)?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /peticiones/waiting — what this install's users ask for and needs a yes.
pub async fn list_waiting_peticiones_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::household::Waiting>>> {
    crate::household::waiting(&state.db).map(Json).map_err(ApiError::from)
}

/// POST /peticiones/waiting/{id} — the yes or the no.
pub async fn answer_waiting_peticion_handler(
    AdminUser(_admin): AdminUser,
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Json(body): Json<WaitingAnswerRequest>,
) -> ApiResult<StatusCode> {
    crate::household::answer(&state.db, id, body.approve, body.reason).await.map_err(pet_error)?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /peticiones/account — the caller's link (never the token).
pub async fn get_peticiones_account_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
) -> ApiResult<Json<crate::peticiones::PeticionesStatus>> {
    crate::peticiones::status(&state.db, Who::new(user.id, on.account_id)).await.map(Json).map_err(pet_error)
}

/// POST /peticiones/account — logs in to the request server and keeps the
/// session token. Rate-limited per (username, real IP) here too, on top of
/// the request server's own limit (docs/SECURITY.md §3).
pub async fn connect_peticiones_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<PeticionesLoginRequest>,
) -> ApiResult<Json<crate::peticiones::PeticionesStatus>> {
    let ip = client_ip(&headers, peer.ip());
    let subject = format!("peticiones:{}", body.username.trim().to_lowercase());
    if let Err(retry_after) = rate_limit::check_login_allowed(&subject, ip) {
        return Err(ApiError {
            status: StatusCode::TOO_MANY_REQUESTS,
            message: format!("Demasiados intentos. Prueba otra vez en {} minutos.", retry_after.as_secs() / 60 + 1),
        });
    }
    match crate::peticiones::connect(&state.db, Who::new(user.id, on.account_id), &body.username, &body.password).await {
        Ok(status) => {
            rate_limit::clear(&subject, ip);
            Ok(Json(status))
        }
        Err(e) => {
            if matches!(e, crate::peticiones::PetError::Invalid(_)) {
                rate_limit::record_failure(&subject, ip);
            }
            Err(pet_error(e))
        }
    }
}

/// POST /peticiones/login/telegram — a link and a code to sign in with Telegram.
pub async fn start_peticiones_telegram_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
) -> ApiResult<Json<crate::peticiones::TelegramLink>> {
    crate::peticiones::start_telegram(&state.db, Who::new(user.id, on.account_id)).await.map(Json).map_err(pet_error)
}

/// POST /peticiones/login/telegram/poll — whether they confirmed in the bot.
pub async fn poll_peticiones_telegram_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
) -> ApiResult<Json<crate::peticiones::TelegramLogin>> {
    crate::peticiones::poll_telegram(&state.db, Who::new(user.id, on.account_id)).await.map(Json).map_err(pet_error)
}

/// GET /peticiones/login — how the caller can sign in.
pub async fn peticiones_login_options_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
) -> ApiResult<Json<crate::peticiones::LoginOptions>> {
    crate::peticiones::login_options(&state.db, Who::new(user.id, on.account_id)).await.map(Json).map_err(pet_error)
}

/// GET /peticiones/profile — the caller's account as the server has it now.
pub async fn peticiones_profile_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
) -> ApiResult<Json<crate::peticiones::Profile>> {
    crate::peticiones::profile(&state.db, Who::new(user.id, on.account_id)).await.map(Json).map_err(pet_error)
}

/// POST /peticiones/telegram — a one-time code to link the caller's Telegram.
pub async fn peticiones_telegram_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
) -> ApiResult<Json<crate::peticiones::TelegramLink>> {
    crate::peticiones::telegram_link(&state.db, Who::new(user.id, on.account_id)).await.map(Json).map_err(pet_error)
}

/// DELETE /peticiones/account — ends the session there and forgets it here.
pub async fn disconnect_peticiones_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
) -> ApiResult<StatusCode> {
    crate::peticiones::disconnect(&state.db, Who::new(user.id, on.account_id)).await.map_err(pet_error)?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /peticiones?filter=open|all|mine&sort=votes|oldest|newest
pub async fn list_peticiones_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    axum::extract::Query(q): axum::extract::Query<PeticionesListQuery>,
) -> ApiResult<Json<Vec<crate::peticiones::Peticion>>> {
    let filter = q.filter.unwrap_or_else(|| "open".to_string());
    let sort = q.sort.unwrap_or_else(|| "votes".to_string());
    crate::peticiones::list(&state.db, Who::new(user.id, on.account_id), &filter, &sort).await.map(Json).map_err(pet_error)
}

/// POST /peticiones/{id}/note — staff note everyone sees; empty clears it.
pub async fn set_peticion_note_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path(id): Path<i64>,
    Json(body): Json<PeticionNoteRequest>,
) -> ApiResult<Json<crate::peticiones::Peticion>> {
    crate::peticiones::set_note(&state.db, Who::new(user.id, on.account_id), id, &body.note).await.map(Json).map_err(pet_error)
}

/// GET /notices — the caller's own bell.
pub async fn list_notices_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<crate::notices::NoticeList>> {
    crate::notices::list(&state.db, user.id).map(Json).map_err(ApiError::from)
}

/// POST /notices/read — one of the caller's notices, or all without `id`.
pub async fn read_notices_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<OptionalIdRequest>,
) -> ApiResult<StatusCode> {
    crate::notices::mark_read(&state.db, user.id, body.id).map_err(ApiError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

/// POST /notices/delete — one of the caller's notices, or all up to `up_to`.
pub async fn delete_notices_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<DeleteNoticesRequest>,
) -> ApiResult<StatusCode> {
    if body.id.is_none() && body.up_to.is_none() {
        return Err(ApiError::bad_request("Falta qué aviso borrar."));
    }
    crate::notices::delete(&state.db, user.id, body.id, body.up_to).map_err(ApiError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /push — the public key a browser needs to subscribe, and what the
/// caller wants pushed.
pub async fn push_key_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Value>> {
    let key = crate::push::public_key(&state.db).map_err(ApiError::from)?;
    let topics = {
        let c = state.db.conn().map_err(ApiError::from)?;
        crate::push::topics(&c, user.id).map_err(ApiError::from)?
    };
    Ok(Json(serde_json::json!({ "key": key, "topics": topics })))
}

/// POST /push — this browser gets the caller's notices, until it signs out.
pub async fn push_on_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<PushOnRequest>,
) -> ApiResult<StatusCode> {
    let session = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .ok_or_else(ApiError::unauthorized)?;
    let browser = crate::push::Browser { endpoint: &body.endpoint, p256dh: &body.p256dh, auth: &body.auth };
    crate::push::subscribe(&state.db, user.id, session, &browser, &body.language).map_err(ApiError::bad_request)?;
    if body.welcome {
        if let Err(message) = crate::push::welcome(&state.db, &browser, &body.language).await {
            crate::push::unsubscribe(&state.db, user.id, &body.endpoint).map_err(ApiError::from)?;
            return Err(ApiError { status: StatusCode::BAD_GATEWAY, message });
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

/// PUT /push/topics — switches one type on or off for the caller, on all their
/// devices.
pub async fn push_topic_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<NoticeTopicRequest>,
) -> ApiResult<Json<Vec<crate::push::Topic>>> {
    crate::push::set_topic(&state.db, user.id, &body.topic, body.enabled).map(Json).map_err(ApiError::from)
}

/// POST /push/off — this browser stops getting them.
pub async fn push_off_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<PushOffRequest>,
) -> ApiResult<StatusCode> {
    crate::push::unsubscribe(&state.db, user.id, &body.endpoint).map_err(ApiError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

/// PUT /notices/topics — switches one type of notice on or off for the caller.
pub async fn set_notice_topic_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<NoticeTopicRequest>,
) -> ApiResult<StatusCode> {
    crate::notices::set_topic(&state.db, user.id, &body.topic, body.enabled).map_err(ApiError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /lists — the group's shared lists; null when its server has none.
pub async fn lists_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
) -> ApiResult<Json<Option<crate::lists::Index>>> {
    crate::lists::index(&state.db, Who::new(user.id, on.account_id)).await.map(Json).map_err(pet_error)
}

/// POST /lists
pub async fn create_list_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Json(body): Json<crate::lists::Head>,
) -> ApiResult<Json<crate::lists::List>> {
    crate::lists::create(&state.db, Who::new(user.id, on.account_id), body).await.map(Json).map_err(pet_error)
}

/// GET /lists/{id}
pub async fn list_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path(id): Path<i64>,
) -> ApiResult<Json<crate::lists::List>> {
    crate::lists::get(&state.db, Who::new(user.id, on.account_id), id).await.map(Json).map_err(pet_error)
}

/// PUT /lists/{id} — name and last day. The request server checks who may.
pub async fn edit_list_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path(id): Path<i64>,
    Json(body): Json<crate::lists::Head>,
) -> ApiResult<Json<crate::lists::List>> {
    crate::lists::edit(&state.db, Who::new(user.id, on.account_id), id, body).await.map(Json).map_err(pet_error)
}

/// DELETE /lists/{id}
pub async fn delete_list_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path(id): Path<i64>,
) -> ApiResult<StatusCode> {
    crate::lists::delete(&state.db, Who::new(user.id, on.account_id), id).await.map(|()| StatusCode::NO_CONTENT).map_err(pet_error)
}

/// POST /lists/{id}/items
pub async fn add_to_list_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path(id): Path<i64>,
    Json(body): Json<crate::lists::Title>,
) -> ApiResult<Json<crate::lists::List>> {
    crate::lists::add(&state.db, Who::new(user.id, on.account_id), id, body).await.map(Json).map_err(pet_error)
}

/// DELETE /lists/{id}/items/{item}
pub async fn remove_from_list_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path((id, item)): Path<(i64, i64)>,
) -> ApiResult<Json<crate::lists::List>> {
    crate::lists::remove(&state.db, Who::new(user.id, on.account_id), id, item).await.map(Json).map_err(pet_error)
}

/// POST /lists/{id}/items/{item}/vote
pub async fn vote_in_list_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path((id, item)): Path<(i64, i64)>,
) -> ApiResult<Json<crate::lists::List>> {
    crate::lists::vote(&state.db, Who::new(user.id, on.account_id), id, item, true).await.map(Json).map_err(pet_error)
}

/// DELETE /lists/{id}/items/{item}/vote
pub async fn unvote_in_list_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path((id, item)): Path<(i64, i64)>,
) -> ApiResult<Json<crate::lists::List>> {
    crate::lists::vote(&state.db, Who::new(user.id, on.account_id), id, item, false).await.map(Json).map_err(pet_error)
}

/// POST /lists/{id}/share — posts it in the group's Telegram.
pub async fn share_list_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path(id): Path<i64>,
) -> ApiResult<Json<crate::lists::List>> {
    crate::lists::share(&state.db, Who::new(user.id, on.account_id), id).await.map(Json).map_err(pet_error)
}

/// GET /stats/downloads — what the caller downloaded.
pub async fn download_stats_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::stats::Downloaded>>> {
    crate::stats::downloaded(&state.db, user.id).map(Json).map_err(ApiError::from)
}

/// GET /stats/group — the request server's figures, with the caller's session.
pub async fn group_stats_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
) -> ApiResult<Json<Option<crate::peticiones::MemberStats>>> {
    crate::peticiones::stats(&state.db, Who::new(user.id, on.account_id)).await.map(Json).map_err(pet_error)
}

/// PUT /stats/named — appear with one's name in the group's statistics, or not.
pub async fn set_stats_named_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Json(body): Json<StatsNamedRequest>,
) -> ApiResult<StatusCode> {
    crate::peticiones::set_stats_named(&state.db, Who::new(user.id, on.account_id), body.named).await.map_err(pet_error)?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /stats/share — whether the caller's downloads add to the group's totals.
pub async fn stats_share_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<crate::stats::Share>> {
    crate::stats::share_of(&state.db, user.id).map(Json).map_err(ApiError::from)
}

/// PUT /stats/share
pub async fn set_stats_share_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<StatsShareRequest>,
) -> ApiResult<StatusCode> {
    crate::stats::set_share(&state.db, user.id, body.enabled, chrono::Utc::now().timestamp()).map_err(ApiError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /personal — the caller's own interface settings.
pub async fn personal_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<crate::personal::Values>> {
    crate::personal::get(&state.db, user.id).map(Json).map_err(ApiError::from)
}

/// PUT /personal — only the ones given change.
pub async fn set_personal_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(values): Json<crate::personal::Values>,
) -> ApiResult<StatusCode> {
    if !crate::personal::valid(&values) {
        return Err(ApiError::bad_request("Unknown or oversized setting"));
    }
    crate::personal::set(&state.db, user.id, &values).map_err(ApiError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /plex — the caller's own Plex account (never its session).
pub async fn plex_account_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<crate::plex::PlexStatus>> {
    crate::plex::status(&state.db, user.id).map(Json).map_err(pet_error)
}

/// POST /plex/login — Plex's page for the caller to sign in on.
pub async fn start_plex_login_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<crate::plex::PlexLogin>> {
    crate::plex::start_login(&state.db, user.id).await.map(Json).map_err(pet_error)
}

/// POST /plex/login/poll — "waiting", "ok" or "expired".
pub async fn poll_plex_login_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<&'static str>> {
    crate::plex::poll_login(&state.db, user.id).await.map(Json).map_err(pet_error)
}

/// DELETE /plex
pub async fn disconnect_plex_handler(AuthUser(user): AuthUser, State(state): State<AppState>) -> ApiResult<StatusCode> {
    crate::plex::disconnect(&state.db, user.id).await.map_err(pet_error)?;
    Ok(StatusCode::NO_CONTENT)
}

/// PUT /plex — ask each time or do it by itself.
pub async fn set_plex_options_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<PlexOptionsRequest>,
) -> ApiResult<Json<crate::plex::PlexStatus>> {
    crate::plex::set_options(&state.db, user.id, &body.mode, body.account_id, &body.quality, body.auto_download, body.profile_id)
        .map(Json).map_err(pet_error)
}

/// GET /plex/titles — what the caller has to choose about.
pub async fn list_plex_titles_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::plex::PlexTitle>>> {
    crate::plex::titles(&state.db, user.id).map(Json).map_err(pet_error)
}

/// POST /plex/titles/answer — one title, or without `id` all that were in the
/// list on connecting.
pub async fn answer_plex_title_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Json(body): Json<OptionalIdRequest>,
) -> ApiResult<StatusCode> {
    crate::plex::answered(&state.db, user.id, body.id).map_err(pet_error)?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /plex/missing-season/{tmdb_id}
pub async fn plex_missing_season_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Path(tmdb_id): Path<i64>,
) -> ApiResult<Json<Option<i64>>> {
    crate::plex::missing_season(&state.db, tmdb_id).await.map(Json).map_err(pet_error)
}

/// GET /peticiones/autodl — ids of the requests that download by themselves.
pub async fn list_peticion_autodl_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
) -> ApiResult<Json<Vec<crate::db::PeticionAutodl>>> {
    // Shared like the watchlist: downloads land on this install's disk.
    state.db.peticion_autodl_list().map(Json).map_err(ApiError::from)
}

/// PUT /peticiones/{id}/autodl — marks or unmarks a request to download by
/// itself once it is on the FTP.
pub async fn set_peticion_autodl_handler(
    AuthUser(_u): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path(id): Path<i64>,
    Json(body): Json<PeticionAutodlRequest>,
) -> ApiResult<Json<Value>> {
    let window = state.app_handle.get_webview_window("main")
        .filter(|w| w.is_visible().ok().unwrap_or(false));
    crate::commands::apply_peticion_autodl(
        state.db.clone(),
        state.queue.clone(),
        window,
        on.account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT),
        id,
        &body.media_type,
        body.tmdb_id,
        body.season,
        &body.title,
        body.enabled,
        body.profile_id,
    )
    .map_err(ApiError::bad_request)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

/// POST /peticiones — asks for a title, or votes for it when it's already asked.
pub async fn ask_peticion_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Json(body): Json<PeticionAskRequest>,
) -> ApiResult<Json<crate::peticiones::AskResult>> {
    crate::peticiones::ask(&state.db, Who::new(user.id, on.account_id), &body.media_type, body.tmdb_id, body.season, body.quality, body.note)
        .await
        .map(Json)
        .map_err(pet_error)
}

/// DELETE /peticiones/{id}/vote
pub async fn unvote_peticion_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path(id): Path<i64>,
) -> ApiResult<Json<String>> {
    crate::peticiones::unvote(&state.db, Who::new(user.id, on.account_id), id).await.map(Json).map_err(pet_error)
}

/// POST /peticiones/{id}/status — staff actions; the request server checks
/// that the linked account is admin or owner.
pub async fn set_peticion_status_handler(
    AuthUser(user): AuthUser,
    State(state): State<AppState>,
    Query(on): Query<FtpAccountQuery>,
    Path(id): Path<i64>,
    Json(body): Json<PeticionStatusRequest>,
) -> ApiResult<Json<crate::peticiones::Peticion>> {
    crate::peticiones::set_status(&state.db, Who::new(user.id, on.account_id), id, &body.status, body.reason)
        .await
        .map(Json)
        .map_err(pet_error)
}
