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
    /// Staff note everyone sees (servers before notes don't send it).
    #[serde(default)]
    pub admin_note: Option<String>,
    #[serde(default)]
    pub admin_note_at: Option<i64>,
    /// When it was marked uploaded (only while "uploaded").
    #[serde(default)]
    pub uploaded_at: Option<i64>,
    /// Votes for 1080p and for 2160p (servers before qualities send neither).
    #[serde(default)]
    pub votes_hd: i64,
    #[serde(default)]
    pub votes_uhd: i64,
    /// What this user chose: "hd" or "uhd", and their note for the staff.
    #[serde(default)]
    pub my_quality: Option<String>,
    #[serde(default)]
    pub my_note: Option<String>,
    /// Who voted, with their notes. The server only sends it to staff.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voters: Option<Vec<PeticionVoter>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeticionVoter {
    pub username: String,
    pub quality: Option<String>,
    pub note: Option<String>,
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
    /// "created", "voted", "already_voted" or "updated" (had voted; changed
    /// the quality or the note).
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

/// Logs in and keeps the session. `url` is the server set up in Settings,
/// unless the first-run wizard passes the one it is about to save: the link
/// then belongs to that URL and starts counting once the config has it.
pub async fn connect(
    db: &Db,
    user_id: i64,
    url: Option<&str>,
    username: &str,
    password: &str,
) -> Result<PeticionesStatus, PetError> {
    let username = username.trim();
    if username.is_empty() || password.is_empty() {
        return Err(PetError::Invalid("Escribe tu usuario y tu contraseña de peticiones.".to_string()));
    }
    if username.len() > 64 || password.len() > 256 {
        return Err(PetError::Invalid("Usuario o contraseña demasiado largos.".to_string()));
    }
    let explicit = url.map(str::trim).filter(|u| !u.is_empty());
    let url = match explicit {
        Some(raw) => {
            // Same checks as "Probar": a clear message when the address is
            // not a request server, before sending it a password.
            test_server(raw).await?;
            normalize_url(raw).map_err(PetError::Invalid)?
        }
        None => server_url(db)?,
    };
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
    if explicit.is_some() {
        // First-run wizard: there may be no config yet (status() would fail),
        // and it doesn't hold this URL until the wizard saves it.
        return Ok(PeticionesStatus {
            server_url: url,
            connected: true,
            username: Some(login.user.username),
            role: Some(login.user.role),
        });
    }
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

/// `sort`: "votes" (most voted, ties to the oldest), "oldest" or "newest".
pub async fn list(db: &Db, user_id: i64, filter: &str, sort: &str) -> Result<Vec<Peticion>, PetError> {
    if !matches!(filter, "open" | "all" | "mine") {
        return Err(PetError::Invalid("Filtro no válido.".to_string()));
    }
    if !matches!(sort, "votes" | "oldest" | "newest") {
        return Err(PetError::Invalid("Orden no válido.".to_string()));
    }
    // Servers before ordering ignore `sort` and answer by votes.
    let list: RequestList = required(
        with_session(db, user_id, Method::GET, &format!("/api/requests?filter={filter}&sort={sort}"), None).await?,
    )?;
    Ok(list.requests)
}

/// Asks for a title, or adds a vote when someone already asked for it. On a
/// title already voted it changes the quality or the note; `None` leaves them
/// as they are and an empty note clears it.
pub async fn ask(
    db: &Db,
    user_id: i64,
    media_type: &str,
    tmdb_id: i64,
    season: Option<i64>,
    quality: Option<String>,
    note: Option<String>,
) -> Result<AskResult, PetError> {
    check_ask(media_type, tmdb_id, season)?;
    if quality.as_deref().is_some_and(|q| !matches!(q, "hd" | "uhd")) {
        return Err(PetError::Invalid("Calidad no válida.".to_string()));
    }
    let note = note.map(|n| n.trim().chars().take(300).collect::<String>());
    let body = serde_json::json!({
        "media_type": media_type, "tmdb_id": tmdb_id, "season": season, "quality": quality, "note": note
    });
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

/// Staff only: sets the note everyone sees on a request; empty clears it.
pub async fn set_note(db: &Db, user_id: i64, request_id: i64, note: &str) -> Result<Peticion, PetError> {
    if request_id <= 0 {
        return Err(PetError::Invalid("Petición no válida.".to_string()));
    }
    let note: String = note.trim().chars().take(300).collect();
    let body = serde_json::json!({ "note": note });
    required(with_session(db, user_id, Method::POST, &format!("/api/requests/{request_id}/note"), Some(body)).await?)
}

// ── Library sync ─────────────────────────────────────────────────────────────

/// What the library holds, by TMDB id, for the request server.
#[derive(Debug, Default, Serialize, PartialEq)]
pub struct LibraryReport {
    pub movies: Vec<i64>,
    pub tv: Vec<LibrarySeason>,
    /// The films above that are there in 2160p: a request for UHD stays open
    /// while there is only a 1080p copy.
    pub movies_uhd: Vec<i64>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct LibrarySeason {
    pub tmdb_id: i64,
    pub season: i64,
    pub episodes: Vec<i64>,
    /// The ones above that are there in 2160p.
    pub episodes_uhd: Vec<i64>,
}

/// One library row: (ftp_path, filename, stored tmdb_id, stored imdb_id,
/// stored tmdb_type, season, episode, episode_end, resolution).
pub type TaggedRow =
    (String, String, Option<i64>, Option<String>, Option<String>, Option<i64>, Option<i64>, Option<i64>, Option<String>);

fn is_uhd(resolution: Option<&str>) -> bool {
    resolution.is_some_and(|r| {
        let r = r.to_ascii_uppercase();
        r.contains("2160") || r == "4K" || r == "UHD"
    })
}

/// Builds the report from rows whose name carries an id tag. Only ids the
/// file names itself count, never title-search matches:
/// - "{tmdb-N}": N, as a film or a series by the stored TMDB type (or, before
///   metadata ran, by whether the file has a season);
/// - "{imdb-tt…}": the TMDB id stored for it, when the stored IMDb id agrees.
pub fn library_report(rows: &[TaggedRow]) -> LibraryReport {
    use std::collections::{BTreeMap, BTreeSet};
    let mut movies = BTreeSet::new();
    let mut movies_uhd = BTreeSet::new();
    // (every episode, the 2160p ones)
    let mut seasons: BTreeMap<(i64, i64), (BTreeSet<i64>, BTreeSet<i64>)> = BTreeMap::new();
    for (path, filename, stored_tmdb, stored_imdb, tmdb_type, season, episode, episode_end, resolution) in rows {
        let parsed = crate::parser::parse_media_path(path, filename);
        let id = match (parsed.tmdb_id, parsed.imdb_id.as_deref()) {
            (Some(id), _) => Some(id),
            (None, Some(imdb)) if stored_imdb.as_deref().is_some_and(|s| s.eq_ignore_ascii_case(imdb)) => *stored_tmdb,
            _ => None,
        };
        let Some(id) = id.filter(|&i| i > 0) else { continue };
        // The stored type only describes this id when the stored match is it.
        let kind = match (tmdb_type.as_deref(), *stored_tmdb == Some(id)) {
            (Some(t @ ("movie" | "tv")), true) => t,
            _ if season.is_some() || parsed.season.is_some() => "tv",
            _ => "movie",
        };
        let uhd = is_uhd(resolution.as_deref().or(parsed.resolution.as_deref()));
        if kind == "movie" {
            movies.insert(id);
            if uhd {
                movies_uhd.insert(id);
            }
            continue;
        }
        let Some(s) = season.or(parsed.season.map(i64::from)) else { continue };
        let first = episode.or(parsed.episode.map(i64::from));
        let last = episode_end.or(parsed.episode_end.map(i64::from)).or(first);
        let entry = seasons.entry((id, s)).or_default();
        if let (Some(a), Some(b)) = (first, last) {
            if a <= b && b - a < 100 {
                entry.0.extend(a..=b);
                if uhd {
                    entry.1.extend(a..=b);
                }
            }
        }
    }
    LibraryReport {
        movies: movies.into_iter().collect(),
        tv: seasons
            .into_iter()
            .map(|((tmdb_id, season), (all, uhd))| LibrarySeason {
                tmdb_id,
                season,
                episodes: all.into_iter().collect(),
                episodes_uhd: uhd.into_iter().collect(),
            })
            .collect(),
        movies_uhd: movies_uhd.into_iter().collect(),
    }
}

#[derive(Deserialize)]
struct SyncResult {
    #[serde(default)]
    marked: Vec<Peticion>,
}

/// After an index pass: tells the request server what the library has, so
/// open requests for those titles close on their own (and the bot tells
/// whoever asked). Needs a staff account (admin/owner) linked on this
/// install; without one it does nothing. Errors are only logged.
pub async fn sync_library(db: &Db) {
    let Ok(url) = server_url(db) else { return };
    let staff = match db.staff_peticiones_accounts(&url) {
        Ok(s) => s,
        Err(e) => return eprintln!("[peticiones] library sync: {e}"),
    };
    let Some((user_id, _)) = staff.into_iter().next() else { return };
    let rows = match db.tagged_library_rows() {
        Ok(r) => r,
        Err(e) => return eprintln!("[peticiones] library sync: {e}"),
    };
    let report = library_report(&rows);
    if report.movies.is_empty() && report.tv.is_empty() {
        return;
    }
    let body = match serde_json::to_value(&report) {
        Ok(b) => b,
        Err(e) => return eprintln!("[peticiones] library sync: {e}"),
    };
    match with_session::<SyncResult>(db, user_id, Method::POST, "/api/library/sync", Some(body)).await {
        Ok(Some(r)) if !r.marked.is_empty() => {
            let titles: Vec<&str> = r.marked.iter().map(|p| p.title.as_str()).collect();
            println!("[peticiones] library sync: {} marked uploaded ({})", titles.len(), titles.join(", "));
        }
        Ok(_) => println!(
            "[peticiones] library sync: nothing new ({} films, {} seasons reported)",
            report.movies.len(),
            report.tv.len()
        ),
        Err(e) => eprintln!("[peticiones] library sync: {}", e.message()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(path: &str, tmdb: Option<i64>, imdb: Option<&str>, kind: Option<&str>, s: Option<i64>, e: Option<i64>, e2: Option<i64>) -> TaggedRow {
        let filename = path.rsplit('/').next().unwrap_or(path).to_string();
        (path.to_string(), filename, tmdb, imdb.map(String::from), kind.map(String::from), s, e, e2, None)
    }

    #[test]
    fn report_uses_only_tagged_ids() {
        let rows = vec![
            row("/Peliculas/Dune (2021) {tmdb-438631}.mkv", Some(438631), None, Some("movie"), None, None, None),
            // Tag disagrees with an old stored match: the tag wins, typed by season.
            row("/Peliculas/Her (2013) {tmdb-152601}.mkv", Some(1), None, Some("tv"), None, None, None),
            row("/Series/Show/Show S01E01 {tmdb-1399}.mkv", Some(1399), None, Some("tv"), Some(1), Some(1), None),
            row("/Series/Show/Show S01E02-E03 {tmdb-1399}.mkv", Some(1399), None, Some("tv"), Some(1), Some(2), Some(3)),
            row("/Series/Show/Show S02E01 {tmdb-1399}.mkv", Some(1399), None, Some("tv"), Some(2), Some(1), None),
            // IMDb tag: counts with the TMDB id stored for it.
            row("/Peliculas/Arrival (2016) {imdb-tt2543164}.mkv", Some(329865), Some("tt2543164"), Some("movie"), None, None, None),
            // IMDb tag whose stored match is another title: skipped.
            row("/Peliculas/X (2016) {imdb-tt0000001}.mkv", Some(5), Some("tt9999999"), Some("movie"), None, None, None),
            // "tmdb" in the path but no tag.
            row("/Peliculas/tmdb fans (2020).mkv", Some(77), None, Some("movie"), None, None, None),
        ];
        let r = library_report(&rows);
        assert_eq!(r.movies, vec![152601, 329865, 438631]);
        assert_eq!(
            r.tv,
            vec![
                LibrarySeason { tmdb_id: 1399, season: 1, episodes: vec![1, 2, 3], episodes_uhd: vec![] },
                LibrarySeason { tmdb_id: 1399, season: 2, episodes: vec![1], episodes_uhd: vec![] },
            ]
        );
        let json = serde_json::to_value(&r).expect("json");
        assert_eq!(json["tv"][0]["episodes"], serde_json::json!([1, 2, 3]));
    }

    #[test]
    fn report_says_what_is_there_in_2160p() {
        let mut stored = row("/Peliculas/Heat (1995) {tmdb-949}.mkv", Some(949), None, Some("movie"), None, None, None);
        stored.8 = Some("2160P".into());
        let rows = vec![
            stored,
            // Two copies of the same film: one in 4K is enough.
            row("/Peliculas/Dune (2021) (BluRay.1080P) {tmdb-438631}.mkv", Some(438631), None, Some("movie"), None, None, None),
            row("/Peliculas/Dune (2021) (WEB-DL.2160P) {tmdb-438631}.mkv", Some(438631), None, Some("movie"), None, None, None),
            row("/Peliculas/Her (2013) (1080P) {tmdb-152601}.mkv", Some(152601), None, Some("movie"), None, None, None),
            row("/Series/Show/Show S01E01 (1080P) {tmdb-1399}.mkv", Some(1399), None, Some("tv"), Some(1), Some(1), None),
            row("/Series/Show/Show S01E02 (2160P) {tmdb-1399}.mkv", Some(1399), None, Some("tv"), Some(1), Some(2), None),
        ];
        let r = library_report(&rows);
        assert_eq!(r.movies, vec![949, 152601, 438631]);
        assert_eq!(r.movies_uhd, vec![949, 438631]);
        assert_eq!(r.tv, vec![LibrarySeason { tmdb_id: 1399, season: 1, episodes: vec![1, 2], episodes_uhd: vec![2] }]);
        assert!(is_uhd(Some("4k")) && is_uhd(Some("UHD")) && !is_uhd(Some("1080P")) && !is_uhd(None));
    }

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
