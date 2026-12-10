//! Client for a BoxTeam request server ("peticiones").
//!
//! Every call goes through BoxTeam's own backend, on desktop (Tauri command)
//! and on web (Axum handler) alike: the browser never talks to the request
//! server, so it needs no CORS opening there, and the request server's session
//! token stays in BoxTeam's database instead of reaching the frontend.
//!
//! The server URL is shared (`AppConfig::peticiones_url`, set in Settings).
//! Each BoxTeam user links their own request-server account; the link keeps
//! the session token, never the password.

use std::time::Duration;

use reqwest::{Method, StatusCode, Url};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::db::{Db, PeticionesAccount};

const TIMEOUT: Duration = Duration::from_secs(15);

/// One request as the request server lists it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Peticion {
    pub id: i64,
    pub media_type: String,
    pub tmdb_id: i64,
    pub season: Option<i64>,
    pub title: String,
    pub year: Option<i64>,
    pub poster_path: Option<String>,
    /// "pending", "accepted", "uploaded" or "rejected".
    pub status: String,
    pub reject_reason: Option<String>,
    pub created_by: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub votes: i64,
    pub voted_by_me: bool,
}

/// What the account section in Settings shows.
#[derive(Debug, Clone, Serialize)]
pub struct PeticionesStatus {
    /// Server URL from the settings ("" = feature not set up).
    pub server_url: String,
    /// True when this user has a session on that server.
    pub connected: bool,
    pub username: Option<String>,
    pub role: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AskResult {
    /// "created", "voted" or "already_voted".
    pub outcome: String,
    pub request: Peticion,
}

/// Errors, sorted by who has to act on them. The web handlers turn them into
/// HTTP statuses; never 401, which the web frontend reads as "your BoxTeam
/// session ended".
#[derive(Debug, PartialEq)]
pub enum PetError {
    /// The input was refused (by us or by the request server).
    Invalid(String),
    /// No server URL, no linked account, or the session ended.
    NotConnected(String),
    /// The request server could not be reached or answered nonsense.
    Upstream(String),
}

impl PetError {
    pub fn message(&self) -> &str {
        match self {
            PetError::Invalid(m) | PetError::NotConnected(m) | PetError::Upstream(m) => m,
        }
    }
}

impl From<PetError> for String {
    fn from(e: PetError) -> Self {
        match e {
            PetError::Invalid(m) | PetError::NotConnected(m) | PetError::Upstream(m) => m,
        }
    }
}

const NO_SERVER: &str = "Aún no hay servidor de peticiones. Añade su dirección en Ajustes → Peticiones.";
const NO_ACCOUNT: &str = "Conecta tu cuenta de peticiones en Ajustes → Peticiones.";
const EXPIRED: &str =
    "Tu sesión en el servidor de peticiones ha caducado. Vuelve a conectar tu cuenta en Ajustes → Peticiones.";

/// Checks and normalises the server URL typed in Settings: http(s) only, no
/// user:password part, no query or fragment, no trailing slash.
pub fn normalize_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(String::new());
    }
    let url = Url::parse(raw).map_err(|_| "La dirección del servidor de peticiones no es válida.".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("La dirección del servidor de peticiones tiene que empezar por https:// o http://.".to_string());
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("La dirección del servidor de peticiones no es válida.".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Quita el usuario y la contraseña de la dirección del servidor de peticiones.".to_string());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("La dirección del servidor de peticiones no puede llevar ? ni #.".to_string());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

fn endpoint(base: &str, path: &str) -> Result<Url, PetError> {
    Url::parse(&format!("{base}{path}")).map_err(|_| PetError::Invalid(NO_SERVER.to_string()))
}

fn client() -> Result<reqwest::Client, PetError> {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(concat!("BoxTeam/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| PetError::Upstream(format!("No se pudo preparar la conexión: {e}")))
}

/// What a failed call says. `Unauthorized` is kept apart: for login it means
/// a wrong password, for anything else an ended session.
enum CallError {
    Unauthorized(String),
    Other(PetError),
}

#[derive(Deserialize)]
struct ErrorBody {
    error: String,
}

async fn send<T: DeserializeOwned>(
    method: Method,
    url: Url,
    token: Option<&str>,
    body: Option<serde_json::Value>,
) -> Result<Option<T>, CallError> {
    let mut req = client().map_err(CallError::Other)?.request(method, url);
    if let Some(token) = token {
        req = req.bearer_auth(token);
    }
    if let Some(body) = body {
        req = req.json(&body);
    }
    let resp = req.send().await.map_err(|e| {
        let why = if e.is_timeout() { "no responde".to_string() } else { "no está disponible".to_string() };
        CallError::Other(PetError::Upstream(format!("El servidor de peticiones {why}. Prueba otra vez en un rato.")))
    })?;
    let status = resp.status();
    if status.is_success() {
        if status == StatusCode::NO_CONTENT {
            return Ok(None);
        }
        return resp.json::<T>().await.map(Some).map_err(|_| {
            CallError::Other(PetError::Upstream(
                "El servidor de peticiones ha respondido algo inesperado. ¿Es la dirección correcta?".to_string(),
            ))
        });
    }
    let message = resp
        .json::<ErrorBody>()
        .await
        .map(|b| b.error)
        .unwrap_or_else(|_| format!("El servidor de peticiones ha respondido con un error ({}).", status.as_u16()));
    Err(match status {
        StatusCode::UNAUTHORIZED => CallError::Unauthorized(message),
        s if s.is_client_error() => CallError::Other(PetError::Invalid(message)),
        _ => CallError::Other(PetError::Upstream(message)),
    })
}

fn required<T>(value: Option<T>) -> Result<T, PetError> {
    value.ok_or_else(|| PetError::Upstream("El servidor de peticiones no ha devuelto nada.".to_string()))
}

#[derive(Deserialize)]
struct Health {
    service: Option<String>,
    version: Option<String>,
}

/// Settings' "Probar" button: is there a request server at that URL?
pub async fn test_server(raw_url: &str) -> Result<String, PetError> {
    let base = normalize_url(raw_url).map_err(PetError::Invalid)?;
    if base.is_empty() {
        return Err(PetError::Invalid(NO_SERVER.to_string()));
    }
    let health: Health = match send(Method::GET, endpoint(&base, "/api/health")?, None, None).await {
        Ok(h) => required(h)?,
        Err(CallError::Unauthorized(m)) => return Err(PetError::Upstream(m)),
        Err(CallError::Other(e)) => return Err(e),
    };
    if health.service.as_deref() != Some("boxteam-peticiones") {
        return Err(PetError::Upstream(
            "En esa dirección hay un servidor, pero no es uno de peticiones de BoxTeam.".to_string(),
        ));
    }
    Ok(health.version.map(|v| format!("v{v}")).unwrap_or_default())
}

#[derive(Deserialize)]
struct RemoteUser {
    username: String,
    role: String,
}

#[derive(Deserialize)]
struct LoginResponse {
    token: String,
    user: RemoteUser,
}

#[derive(Deserialize)]
struct RequestList {
    requests: Vec<Peticion>,
}

#[derive(Deserialize)]
struct Unvoted {
    outcome: String,
}

fn server_url(db: &Db) -> Result<String, PetError> {
    let config = db.load_config().map_err(PetError::Upstream)?;
    let url = normalize_url(&config.peticiones_url).map_err(PetError::Invalid)?;
    if url.is_empty() {
        return Err(PetError::NotConnected(NO_SERVER.to_string()));
    }
    Ok(url)
}

/// The user's account, if it belongs to the server currently set up. A link
/// made for another server URL doesn't count (its token means nothing there).
fn current_account(db: &Db, user_id: i64, url: &str) -> Result<Option<PeticionesAccount>, PetError> {
    Ok(db
        .get_peticiones_account(user_id)
        .map_err(PetError::Upstream)?
        .filter(|a| a.server_url == url))
}

pub async fn status(db: &Db, user_id: i64) -> Result<PeticionesStatus, PetError> {
    let config = db.load_config().map_err(PetError::Upstream)?;
    let url = normalize_url(&config.peticiones_url).unwrap_or_default();
    let account = if url.is_empty() { None } else { current_account(db, user_id, &url)? };
    Ok(PeticionesStatus {
        server_url: url,
        connected: account.is_some(),
        username: account.as_ref().map(|a| a.username.clone()),
        role: account.map(|a| a.role),
    })
}

pub async fn connect(db: &Db, user_id: i64, username: &str, password: &str) -> Result<PeticionesStatus, PetError> {
    let username = username.trim();
    if username.is_empty() || password.is_empty() {
        return Err(PetError::Invalid("Escribe tu usuario y tu contraseña de peticiones.".to_string()));
    }
    if username.len() > 64 || password.len() > 256 {
        return Err(PetError::Invalid("Usuario o contraseña demasiado largos.".to_string()));
    }
    let url = server_url(db)?;
    let body = serde_json::json!({ "username": username, "password": password });
    let login: LoginResponse = match send(Method::POST, endpoint(&url, "/api/auth/login")?, None, Some(body)).await {
        Ok(r) => required(r)?,
        Err(CallError::Unauthorized(m)) => return Err(PetError::Invalid(m)),
        Err(CallError::Other(e)) => return Err(e),
    };
    // A new login replaces the old link; end the old session on the server.
    if let Some(old) = db.get_peticiones_account(user_id).map_err(PetError::Upstream)? {
        end_session(&old).await;
    }
    db.upsert_peticiones_account(user_id, &url, &login.user.username, &login.user.role, &login.token)
        .map_err(PetError::Upstream)?;
    status(db, user_id).await
}

async fn end_session(account: &PeticionesAccount) {
    if let Ok(url) = endpoint(&account.server_url, "/api/auth/logout") {
        let _ = send::<serde_json::Value>(Method::POST, url, Some(&account.token), None).await;
    }
}

pub async fn disconnect(db: &Db, user_id: i64) -> Result<(), PetError> {
    if let Some(account) = db.get_peticiones_account(user_id).map_err(PetError::Upstream)? {
        end_session(&account).await;
    }
    db.delete_peticiones_account(user_id).map_err(PetError::Upstream)
}

/// Runs one call with the user's session. A 401 means the session ended on
/// the server (expired, password changed, user deactivated): the link is
/// dropped so Settings shows "Conectar" again.
async fn with_session<T: DeserializeOwned>(
    db: &Db,
    user_id: i64,
    method: Method,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<Option<T>, PetError> {
    let url = server_url(db)?;
    let account = current_account(db, user_id, &url)?.ok_or_else(|| PetError::NotConnected(NO_ACCOUNT.to_string()))?;
    match send(method, endpoint(&url, path)?, Some(&account.token), body).await {
        Ok(v) => Ok(v),
        Err(CallError::Unauthorized(_)) => {
            db.delete_peticiones_account(user_id).map_err(PetError::Upstream)?;
            Err(PetError::NotConnected(EXPIRED.to_string()))
        }
        Err(CallError::Other(e)) => Err(e),
    }
}

pub async fn list(db: &Db, user_id: i64, filter: &str) -> Result<Vec<Peticion>, PetError> {
    if !matches!(filter, "open" | "all" | "mine") {
        return Err(PetError::Invalid("Filtro no válido.".to_string()));
    }
    let list: RequestList = required(
        with_session(db, user_id, Method::GET, &format!("/api/requests?filter={filter}"), None).await?,
    )?;
    Ok(list.requests)
}

/// Asks for a title, or adds a vote when someone already asked for it.
pub async fn ask(
    db: &Db,
    user_id: i64,
    media_type: &str,
    tmdb_id: i64,
    season: Option<i64>,
) -> Result<AskResult, PetError> {
    check_ask(media_type, tmdb_id, season)?;
    let body = serde_json::json!({ "media_type": media_type, "tmdb_id": tmdb_id, "season": season });
    required(with_session(db, user_id, Method::POST, "/api/requests", Some(body)).await?)
}

fn check_ask(media_type: &str, tmdb_id: i64, season: Option<i64>) -> Result<(), PetError> {
    if tmdb_id <= 0 {
        return Err(PetError::Invalid("Título no válido.".to_string()));
    }
    match (media_type, season) {
        ("movie", None) => Ok(()),
        ("tv", Some(s)) if (0..=200).contains(&s) => Ok(()),
        ("tv", _) => Err(PetError::Invalid("Elige la temporada que quieres.".to_string())),
        ("movie", Some(_)) => Err(PetError::Invalid("Las películas no llevan temporada.".to_string())),
        _ => Err(PetError::Invalid("Tipo no válido.".to_string())),
    }
}

/// Takes the user's vote back. Returns "removed", or "request_deleted" when
/// it was the last vote and the request went with it.
pub async fn unvote(db: &Db, user_id: i64, request_id: i64) -> Result<String, PetError> {
    if request_id <= 0 {
        return Err(PetError::Invalid("Petición no válida.".to_string()));
    }
    let done: Unvoted = required(
        with_session(db, user_id, Method::DELETE, &format!("/api/requests/{request_id}/vote"), None).await?,
    )?;
    Ok(done.outcome)
}

/// Staff only (admin or owner on the request server, which checks it too):
/// moves a request to "pending" (reopen), "accepted", "uploaded" or
/// "rejected" (with an optional reason).
pub async fn set_status(
    db: &Db,
    user_id: i64,
    request_id: i64,
    status: &str,
    reason: Option<String>,
) -> Result<Peticion, PetError> {
    if request_id <= 0 {
        return Err(PetError::Invalid("Petición no válida.".to_string()));
    }
    if !matches!(status, "pending" | "accepted" | "uploaded" | "rejected") {
        return Err(PetError::Invalid("Estado no válido.".to_string()));
    }
    let reason = reason.map(|r| r.trim().chars().take(300).collect::<String>()).filter(|r| !r.is_empty());
    let body = serde_json::json!({ "status": status, "reason": reason });
    required(with_session(db, user_id, Method::POST, &format!("/api/requests/{request_id}/status"), Some(body)).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_are_checked_and_trimmed() {
        assert_eq!(normalize_url("").unwrap(), "");
        assert_eq!(normalize_url("  https://pet.example.com/ ").unwrap(), "https://pet.example.com");
        assert_eq!(normalize_url("http://192.168.1.5:8787").unwrap(), "http://192.168.1.5:8787");
        assert_eq!(normalize_url("https://example.com/peticiones/").unwrap(), "https://example.com/peticiones");
        assert!(normalize_url("ftp://example.com").is_err());
        assert!(normalize_url("example.com").is_err());
        assert!(normalize_url("https://user:pw@example.com").is_err());
        assert!(normalize_url("https://example.com/?x=1").is_err());
        assert!(normalize_url("https://example.com/#a").is_err());
    }

    #[test]
    fn asks_need_a_season_only_for_series() {
        assert!(check_ask("movie", 603, None).is_ok());
        assert!(check_ask("tv", 1399, Some(1)).is_ok());
        assert!(check_ask("tv", 1399, Some(0)).is_ok());
        assert!(check_ask("tv", 1399, None).is_err());
        assert!(check_ask("tv", 1399, Some(201)).is_err());
        assert!(check_ask("movie", 603, Some(1)).is_err());
        assert!(check_ask("book", 1, None).is_err());
        assert!(check_ask("movie", 0, None).is_err());
    }
}
