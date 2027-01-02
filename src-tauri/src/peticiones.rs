//! Client for a BoxTeam request server ("peticiones").
//!
//! Every call goes through BoxTeam's own backend, on desktop (Tauri command)
//! and on web (Axum handler) alike: the browser never talks to the request
//! server, so it needs no CORS opening there, and the request server's session
//! token stays in BoxTeam's database instead of reaching the frontend.
//!
//! Each FTP account may have its own request server. Its URL is shared by the
//! whole install (`FtpAccount::peticiones_url`; the main account's is
//! `AppConfig::peticiones_url`, set in Settings). Each BoxTeam user links
//! their own request-server account ("Cuenta BoxTeam") per FTP; the link keeps
//! the session token, never the password. Members get in from Telegram:
//! the bot asks them to confirm, so there is no password to type at all.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use reqwest::{Method, StatusCode, Url};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::accounts::MAIN_ACCOUNT;
use crate::db::{Db, PeticionesAccount};

const TIMEOUT: Duration = Duration::from_secs(15);

/// Whose link a call uses: a BoxTeam user (0 = desktop) on one FTP account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Who {
    pub user_id: i64,
    pub account_id: i64,
}

impl Who {
    /// `account_id` as it comes from the frontend; without one, the main FTP.
    pub fn new(user_id: i64, account_id: Option<i64>) -> Self {
        Self { user_id, account_id: account_id.unwrap_or(MAIN_ACCOUNT) }
    }
}

/// One request as the request server lists it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Peticion {
    /// FTP account it came through. Set here: ids are only unique per server.
    #[serde(default = "crate::accounts::main_account")]
    pub account_id: i64,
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
    /// First release, "YYYY-MM-DD" (servers before 0.2.2 send none of these).
    #[serde(default)]
    pub release_date: Option<String>,
    /// "future" (no platform has it yet), "stream", "rent" or "none".
    #[serde(default)]
    pub release_state: Option<String>,
    /// Platforms that have it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub platforms: Vec<String>,
    /// The same with their countries (servers before 0.2.8 send neither this
    /// nor `premiere_at`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub platforms_at: Vec<PeticionPlace>,
    /// Where a future one comes out: "cinema", or the platforms (servers
    /// before 0.2.3 don't send it).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub premiere: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub premiere_at: Vec<PeticionPlace>,
    /// Who voted, with their notes. The server only sends it to staff.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voters: Option<Vec<PeticionVoter>>,
    /// Someone's ask that still needs an admin's yes. Set here, see household.rs.
    #[serde(default)]
    pub waiting: bool,
    /// Users of this install it was asked for, through the caller's account.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub asked_for: Vec<String>,
}

/// A platform and the countries where it has (or will have) a title.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeticionPlace {
    pub name: String,
    /// ISO 3166-1 codes, Spain first; not all of them when there are many.
    #[serde(default)]
    pub countries: Vec<String>,
    /// How many countries in all.
    #[serde(default)]
    pub total: usize,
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
    pub account_id: i64,
    /// Server URL of that FTP account ("" = feature not set up).
    pub server_url: String,
    /// True when this user has a session on that server.
    pub connected: bool,
    pub username: Option<String>,
    pub role: Option<String>,
    /// No account of their own: they ask with an admin's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub through: Option<Through>,
    /// They ask through an admin: signing in is not offered to them.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub guest: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Through {
    /// The admin's name on the request server.
    pub username: String,
    /// Each ask waits for an admin's yes.
    pub approval: bool,
}

/// How this user can sign in on a request server.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct LoginOptions {
    /// «Conectar Telegram» works there.
    pub telegram: bool,
}

/// How a Telegram sign-in is going.
#[derive(Debug, Clone, Serialize)]
pub struct TelegramLogin {
    /// "waiting", "ok", "refused" or "expired".
    pub state: String,
    /// The bot is already asking them to confirm.
    pub seen: bool,
    /// Why, when refused.
    pub error: Option<String>,
    /// The new link, when ok.
    pub status: Option<PeticionesStatus>,
}

/// The account as the server sees it now. Servers before Telegram sign-in
/// only send the name and the role.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub username: String,
    pub role: String,
    /// `None`: the server doesn't say.
    #[serde(default)]
    pub telegram_linked: Option<bool>,
}

/// A one-time code for the bot: open `link`, or send `command` to `bot`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramLink {
    pub bot: String,
    pub code: String,
    pub command: String,
    pub link: String,
    pub expires_in: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AskResult {
    /// "created", "voted", "already_voted" or "updated" (had voted; changed
    /// the quality or the note).
    pub outcome: String,
    pub request: Peticion,
}

/// Statistics as the request server gives them.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemberStats {
    /// Whether the caller appears with their name; `None` until they answer.
    pub named: Option<bool>,
    pub mine: Vec<MyMonth>,
    pub group: GroupStats,
    /// What the group downloads, by month and year; null on an older server.
    #[serde(default)]
    pub downloads: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MyMonth {
    pub month: String,
    pub requested: i64,
    pub votes: i64,
    pub uploaded: i64,
    /// Seconds from asking to having it, added up over `uploaded`.
    pub waited: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroupStats {
    pub months: Vec<GroupMonth>,
    pub avg_wait: Option<i64>,
    pub movies: i64,
    pub tv: i64,
    pub hd: i64,
    pub uhd: i64,
    pub most_voted: Vec<StatsTitle>,
    pub longest_waiting: Vec<StatsTitle>,
    /// What was uploaded, as the server lists it; missing on an older one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uploaded: Option<serde_json::Value>,
    /// Only who agreed to appear.
    pub members: Vec<StatsMember>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GroupMonth {
    pub month: String,
    pub requested: i64,
    pub uploaded: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatsTitle {
    pub id: i64,
    pub media_type: String,
    pub season: Option<i64>,
    pub title: String,
    pub year: Option<i64>,
    pub poster_path: Option<String>,
    pub votes: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatsMember {
    pub username: String,
    pub requested: i64,
    pub uploaded: i64,
    pub votes: i64,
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

const NO_SERVER: &str = "Aún no hay servidor de peticiones. Añade su dirección en Ajustes → Cuentas FTP.";
const NO_ACCOUNT: &str = "Conecta tu cuenta en Ajustes → Cuentas FTP.";
const NO_TELEGRAM_LOGIN: &str =
    "Este servidor todavía no admite entrar con Telegram. Entra con tu usuario y tu contraseña.";
const EXPIRED: &str =
    "Tu sesión ha caducado. Vuelve a entrar en Ajustes → Cuentas FTP.";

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

pub(crate) fn required<T>(value: Option<T>) -> Result<T, PetError> {
    value.ok_or_else(|| PetError::Upstream("El servidor de peticiones no ha devuelto nada.".to_string()))
}

#[derive(Deserialize)]
struct Health {
    service: Option<String>,
    version: Option<String>,
    /// Servers before Telegram sign-in don't send it.
    #[serde(default)]
    telegram_login: bool,
    /// Servers before the statistics don't send it.
    #[serde(default)]
    stats: bool,
    /// Servers before the group's download totals don't send it.
    #[serde(default)]
    download_stats: bool,
    /// Servers before the shared lists don't send it.
    #[serde(default)]
    lists: bool,
}

/// Settings' "Probar" button: is there a request server at that URL?
pub async fn test_server(raw_url: &str) -> Result<String, PetError> {
    Ok(health(raw_url).await?.version.map(|v| format!("v{v}")).unwrap_or_default())
}

async fn health(raw_url: &str) -> Result<Health, PetError> {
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
    Ok(health)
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

/// "" when that FTP account has no request server.
fn stored_url(db: &Db, account_id: i64) -> Result<String, PetError> {
    let raw = if account_id == MAIN_ACCOUNT {
        db.load_config().map_err(PetError::Upstream)?.peticiones_url
    } else {
        db.ftp_accounts()
            .map_err(PetError::Upstream)?
            .into_iter()
            .find(|a| a.id == account_id)
            .ok_or_else(|| PetError::Invalid("Esta cuenta FTP ya no existe.".to_string()))?
            .peticiones_url
    };
    normalize_url(&raw).map_err(PetError::Invalid)
}

fn server_url(db: &Db, who: Who) -> Result<String, PetError> {
    let url = stored_url(db, who.account_id)?;
    if url.is_empty() {
        return Err(PetError::NotConnected(NO_SERVER.to_string()));
    }
    Ok(url)
}

/// The user's account, if it belongs to the server currently set up. A link
/// made for another server URL doesn't count (its token means nothing there).
fn current_account(db: &Db, who: Who, url: &str) -> Result<Option<PeticionesAccount>, PetError> {
    Ok(db
        .get_peticiones_account(who.user_id, who.account_id)
        .map_err(PetError::Upstream)?
        .filter(|a| a.server_url == url))
}

/// The admin's account to use when `who` has none of their own.
fn borrowed(db: &Db, who: Who, url: &str) -> Result<Option<crate::household::Sponsor>, PetError> {
    if current_account(db, who, url)?.is_some() {
        return Ok(None);
    }
    crate::household::sponsor(db, who, url).map_err(PetError::Upstream)
}

pub async fn status(db: &Db, who: Who) -> Result<PeticionesStatus, PetError> {
    let url = match stored_url(db, who.account_id) {
        // A bad address saved long ago counts as none.
        Err(PetError::Invalid(_)) if who.account_id == MAIN_ACCOUNT => String::new(),
        other => other?,
    };
    let account = if url.is_empty() { None } else { current_account(db, who, &url)? };
    let guest = account.is_none() && crate::household::is_guest(db, who.user_id).map_err(PetError::Upstream)?;
    if guest && !url.is_empty() {
        if let Some(s) = crate::household::sponsor(db, who, &url).map_err(PetError::Upstream)? {
            return Ok(PeticionesStatus {
                account_id: who.account_id,
                server_url: url,
                connected: true,
                username: None,
                role: Some("user".to_string()),
                through: Some(Through { username: s.username, approval: s.approval }),
                guest,
            });
        }
    }
    Ok(PeticionesStatus {
        account_id: who.account_id,
        server_url: url,
        through: None,
        guest,
        connected: account.is_some(),
        username: account.as_ref().map(|a| a.username.clone()),
        role: account.map(|a| a.role),
    })
}

/// The user's link on every FTP account with a request server.
pub async fn statuses(db: &Db, user_id: i64) -> Result<Vec<PeticionesStatus>, PetError> {
    let mut out = Vec::new();
    for a in db.ftp_accounts().map_err(PetError::Upstream)? {
        let st = status(db, Who { user_id, account_id: a.id }).await?;
        if !st.server_url.is_empty() {
            out.push(st);
        }
    }
    Ok(out)
}

/// Logs in and keeps the session.
pub async fn connect(
    db: &Db,
    who: Who,
    username: &str,
    password: &str,
) -> Result<PeticionesStatus, PetError> {
    let username = username.trim();
    if username.is_empty() || password.is_empty() {
        return Err(PetError::Invalid("Escribe tu usuario y tu contraseña.".to_string()));
    }
    if username.len() > 64 || password.len() > 256 {
        return Err(PetError::Invalid("Usuario o contraseña demasiado largos.".to_string()));
    }
    sign_in(db, who, server_url(db, who)?, username, password).await
}

/// Telegram sign-ins under way → the server's ticket and when it ends. The
/// ticket turns into a session, so like the token it stays in the backend.
/// In memory: after a restart people just press the button again.
static LOGINS: LazyLock<Mutex<HashMap<(Who, String), (String, Instant)>>> = LazyLock::new(Mutex::default);

fn logins() -> std::sync::MutexGuard<'static, HashMap<(Who, String), (String, Instant)>> {
    let mut map = LOGINS.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    map.retain(|_, (_, until)| now < *until);
    map
}

pub async fn login_options(db: &Db, who: Who) -> Result<LoginOptions, PetError> {
    Ok(LoginOptions { telegram: health(&server_url(db, who)?).await?.telegram_login })
}

#[derive(Deserialize)]
struct LoginTicket {
    ticket: String,
    #[serde(flatten)]
    link: TelegramLink,
}

/// Opens a Telegram sign-in: a link and a code for the bot. The caller then
/// polls until the person has confirmed there. A new one replaces the last.
pub async fn start_telegram(db: &Db, who: Who) -> Result<TelegramLink, PetError> {
    let url = server_url(db, who)?;
    if !health(&url).await?.telegram_login {
        return Err(PetError::Invalid(NO_TELEGRAM_LOGIN.to_string()));
    }
    let login: LoginTicket = match send(Method::POST, endpoint(&url, "/api/auth/telegram")?, None, None).await {
        Ok(r) => required(r)?,
        Err(CallError::Unauthorized(m)) => return Err(PetError::Upstream(m)),
        Err(CallError::Other(e)) => return Err(e),
    };
    let link = only_telegram(login.link)?;
    let until = Instant::now() + Duration::from_secs(link.expires_in.clamp(1, 3600) as u64);
    logins().insert((who, url), (login.ticket, until));
    Ok(link)
}

#[derive(Deserialize)]
struct Polled {
    status: String,
    #[serde(default)]
    seen: bool,
    error: Option<String>,
    token: Option<String>,
    user: Option<RemoteUser>,
}

/// Whether the person has confirmed in Telegram yet; keeps the session if so.
pub async fn poll_telegram(db: &Db, who: Who) -> Result<TelegramLogin, PetError> {
    let url = server_url(db, who)?;
    let key = (who, url.clone());
    let mut out = TelegramLogin { state: "expired".into(), seen: false, error: None, status: None };
    let Some(ticket) = logins().get(&key).map(|(t, _)| t.clone()) else { return Ok(out) };
    let body = serde_json::json!({ "ticket": ticket });
    let polled: Polled = match send(Method::POST, endpoint(&url, "/api/auth/telegram/poll")?, None, Some(body)).await {
        Ok(r) => required(r)?,
        Err(CallError::Unauthorized(m)) => return Err(PetError::Upstream(m)),
        Err(CallError::Other(e)) => return Err(e),
    };
    if polled.status != "waiting" {
        // Unless a newer one took its place meanwhile.
        let mut map = logins();
        if map.get(&key).is_some_and(|(t, _)| *t == ticket) {
            map.remove(&key);
        }
    }
    match (polled.status.as_str(), polled.token, polled.user) {
        ("ok", Some(token), Some(user)) => {
            out.status = Some(keep_session(db, who, url, LoginResponse { token, user }).await?);
        }
        ("waiting" | "refused" | "expired", ..) => {}
        _ => return Err(PetError::Upstream("El servidor de peticiones ha respondido algo inesperado.".to_string())),
    }
    out.state = polled.status;
    out.seen = polled.seen;
    out.error = polled.error;
    Ok(out)
}

async fn sign_in(
    db: &Db,
    who: Who,
    url: String,
    username: &str,
    password: &str,
) -> Result<PeticionesStatus, PetError> {
    let body = serde_json::json!({ "username": username, "password": password });
    let login: LoginResponse = match send(Method::POST, endpoint(&url, "/api/auth/login")?, None, Some(body)).await {
        Ok(r) => required(r)?,
        Err(CallError::Unauthorized(m)) => return Err(PetError::Invalid(m)),
        Err(CallError::Other(e)) => return Err(e),
    };
    keep_session(db, who, url, login).await
}

async fn keep_session(
    db: &Db,
    who: Who,
    url: String,
    login: LoginResponse,
) -> Result<PeticionesStatus, PetError> {
    // A new login replaces the old link; end the old session on the server.
    if let Some(old) = db.get_peticiones_account(who.user_id, who.account_id).map_err(PetError::Upstream)? {
        end_session(&old).await;
    }
    db.upsert_peticiones_account(who.user_id, who.account_id, &url, &login.user.username, &login.user.role, &login.token)
        .map_err(PetError::Upstream)?;
    status(db, who).await
}

async fn end_session(account: &PeticionesAccount) {
    if let Ok(url) = endpoint(&account.server_url, "/api/auth/logout") {
        let _ = send::<serde_json::Value>(Method::POST, url, Some(&account.token), None).await;
    }
}

/// Ends the sessions of an FTP account that was removed, without waiting.
pub fn end_sessions(sessions: Vec<PeticionesAccount>) {
    tokio::spawn(async move {
        for account in &sessions {
            end_session(account).await;
        }
    });
}

pub async fn disconnect(db: &Db, who: Who) -> Result<(), PetError> {
    if let Some(account) = db.get_peticiones_account(who.user_id, who.account_id).map_err(PetError::Upstream)? {
        end_session(&account).await;
    }
    db.delete_peticiones_account(who.user_id, who.account_id).map_err(PetError::Upstream)
}

/// Runs one call with the user's session. A 401 means the session ended on
/// the server (expired, password changed, user deactivated): the link is
/// dropped so Settings shows "Conectar" again.
pub(crate) async fn with_session<T: DeserializeOwned>(
    db: &Db,
    who: Who,
    method: Method,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<Option<T>, PetError> {
    let url = server_url(db, who)?;
    let account = current_account(db, who, &url)?.ok_or_else(|| PetError::NotConnected(NO_ACCOUNT.to_string()))?;
    match send(method, endpoint(&url, path)?, Some(&account.token), body).await {
        Ok(v) => Ok(v),
        Err(CallError::Unauthorized(_)) => {
            db.delete_peticiones_account(who.user_id, who.account_id).map_err(PetError::Upstream)?;
            Err(PetError::NotConnected(EXPIRED.to_string()))
        }
        Err(CallError::Other(e)) => Err(e),
    }
}

/// The account as it is now on the server. Linking Telegram can change the
/// name and the role, so the stored link follows.
pub async fn profile(db: &Db, who: Who) -> Result<Profile, PetError> {
    let me: Profile = required(with_session(db, who, Method::GET, "/api/me", None).await?)?;
    if let Some(a) = db.get_peticiones_account(who.user_id, who.account_id).map_err(PetError::Upstream)? {
        if a.username != me.username || a.role != me.role {
            db.upsert_peticiones_account(who.user_id, who.account_id, &a.server_url, &me.username, &me.role, &a.token)
                .map_err(PetError::Upstream)?;
        }
    }
    Ok(me)
}

/// A new code to link Telegram to the account already in use; the one before stops working.
pub async fn telegram_link(db: &Db, who: Who) -> Result<TelegramLink, PetError> {
    let link: TelegramLink = required(with_session(db, who, Method::POST, "/api/me/telegram", None).await?)?;
    only_telegram(link)
}

/// The app opens the link: nothing but Telegram.
fn only_telegram(link: TelegramLink) -> Result<TelegramLink, PetError> {
    if !link.link.starts_with("https://t.me/") {
        return Err(PetError::Upstream("El servidor ha devuelto un enlace de Telegram no válido.".to_string()));
    }
    Ok(link)
}

/// `sort`: "votes" (most voted, ties to the oldest), "oldest" or "newest".
pub async fn list(db: &Db, who: Who, filter: &str, sort: &str) -> Result<Vec<Peticion>, PetError> {
    if !matches!(filter, "open" | "all" | "mine") {
        return Err(PetError::Invalid("Filtro no válido.".to_string()));
    }
    if !matches!(sort, "votes" | "oldest" | "newest") {
        return Err(PetError::Invalid("Orden no válido.".to_string()));
    }
    let url = server_url(db, who)?;
    if let Some(s) = borrowed(db, who, &url)? {
        return crate::household::list(db, who, &url, &s, filter, sort).await;
    }
    let mut requests = fetch_list(db, who, filter, sort).await?;
    crate::household::name_askers(db, who, &url, &mut requests).map_err(PetError::Upstream)?;
    Ok(requests)
}

/// The list as the server gives it to that account.
pub(crate) async fn fetch_list(db: &Db, who: Who, filter: &str, sort: &str) -> Result<Vec<Peticion>, PetError> {
    // Servers before ordering ignore `sort` and answer by votes.
    let list: RequestList = required(
        with_session(db, who, Method::GET, &format!("/api/requests?filter={filter}&sort={sort}"), None).await?,
    )?;
    Ok(list.requests.into_iter().map(|r| from(who, r)).collect())
}

fn from(who: Who, mut request: Peticion) -> Peticion {
    request.account_id = who.account_id;
    request
}

/// Asks for a title, or adds a vote when someone already asked for it. On a
/// title already voted it changes the quality or the note; `None` leaves them
/// as they are and an empty note clears it.
pub async fn ask(
    db: &Db,
    who: Who,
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
    let url = server_url(db, who)?;
    if let Some(s) = borrowed(db, who, &url)? {
        let wanted = crate::household::Wanted { media_type, tmdb_id, season, quality, note };
        return crate::household::ask(db, who, &url, &s, wanted).await;
    }
    send_ask(db, who, media_type, tmdb_id, season, quality, note).await
}

/// Asks with that account; everything is already checked.
pub(crate) async fn send_ask(
    db: &Db,
    who: Who,
    media_type: &str,
    tmdb_id: i64,
    season: Option<i64>,
    quality: Option<String>,
    note: Option<String>,
) -> Result<AskResult, PetError> {
    let body = serde_json::json!({
        "media_type": media_type, "tmdb_id": tmdb_id, "season": season, "quality": quality, "note": note
    });
    let done: AskResult = required(with_session(db, who, Method::POST, "/api/requests", Some(body)).await?)?;
    Ok(AskResult { outcome: done.outcome, request: from(who, done.request) })
}

/// What happened to this user's requests after notice `after` (for the bell).
pub async fn notices(db: &Db, who: Who, after: Option<i64>) -> Result<crate::notices::RemoteNotices, PetError> {
    let path = after.map_or("/api/notices".to_string(), |id| format!("/api/notices?after={id}"));
    required(with_session(db, who, Method::GET, &path, None).await?)
}

/// The caller's own figures and the group's. `None`: that server is older and
/// has none to give.
pub async fn stats(db: &Db, who: Who) -> Result<Option<MemberStats>, PetError> {
    match with_session(db, who, Method::GET, "/api/stats", None).await {
        Err(PetError::Invalid(_)) if !health(&server_url(db, who)?).await?.stats => Ok(None),
        other => required(other?).map(Some),
    }
}

/// Appear with one's name in the group's statistics, or only in the totals.
/// Whether that server adds up what the group downloads.
pub async fn adds_downloads(db: &Db, who: Who) -> Result<bool, PetError> {
    Ok(health(&server_url(db, who)?).await?.download_stats)
}

/// Whether that server has shared lists.
pub async fn has_lists(db: &Db, who: Who) -> Result<bool, PetError> {
    Ok(health(&server_url(db, who)?).await?.lists)
}

pub async fn send_downloads(db: &Db, who: Who, body: serde_json::Value) -> Result<(), PetError> {
    with_session::<serde_json::Value>(db, who, Method::POST, "/api/stats/downloads", Some(body)).await?;
    Ok(())
}

pub async fn set_stats_named(db: &Db, who: Who, named: bool) -> Result<(), PetError> {
    let body = serde_json::json!({ "named": named });
    with_session::<serde_json::Value>(db, who, Method::PUT, "/api/stats/named", Some(body)).await?;
    Ok(())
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
pub async fn unvote(db: &Db, who: Who, request_id: i64) -> Result<String, PetError> {
    let url = server_url(db, who)?;
    if let Some(s) = borrowed(db, who, &url)? {
        return crate::household::withdraw(db, who, &url, &s, request_id).await;
    }
    if request_id <= 0 {
        return Err(PetError::Invalid("Petición no válida.".to_string()));
    }
    send_unvote(db, who, request_id).await
}

pub(crate) async fn send_unvote(db: &Db, who: Who, request_id: i64) -> Result<String, PetError> {
    let done: Unvoted = required(
        with_session(db, who, Method::DELETE, &format!("/api/requests/{request_id}/vote"), None).await?,
    )?;
    Ok(done.outcome)
}

/// Staff only (admin or owner on the request server, which checks it too):
/// moves a request to "pending" (reopen), "accepted", "uploaded" or
/// "rejected" (with an optional reason).
pub async fn set_status(
    db: &Db,
    who: Who,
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
    let done: Peticion =
        required(with_session(db, who, Method::POST, &format!("/api/requests/{request_id}/status"), Some(body)).await?)?;
    let mut done = [from(who, done)];
    let url = server_url(db, who)?;
    crate::household::status_changed(db, who.user_id, &url, &done[0]);
    crate::household::name_askers(db, who, &url, &mut done).map_err(PetError::Upstream)?;
    let [done] = done;
    Ok(done)
}

/// Staff only: sets the note everyone sees on a request; empty clears it.
pub async fn set_note(db: &Db, who: Who, request_id: i64, note: &str) -> Result<Peticion, PetError> {
    if request_id <= 0 {
        return Err(PetError::Invalid("Petición no válida.".to_string()));
    }
    let note: String = note.trim().chars().take(300).collect();
    let body = serde_json::json!({ "note": note });
    let done: Peticion =
        required(with_session(db, who, Method::POST, &format!("/api/requests/{request_id}/note"), Some(body)).await?)?;
    let mut done = [from(who, done)];
    crate::household::name_askers(db, who, &server_url(db, who)?, &mut done).map_err(PetError::Upstream)?;
    let [done] = done;
    Ok(done)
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

/// Aired episodes of a requested season that the library still lacks (in
/// 2160p when `uhd`), so the upload form knows whether an upload completes it.
pub async fn missing_episodes(db: &Db, account_id: i64, tmdb_id: i64, season: i64, uhd: bool) -> Result<Vec<i64>, String> {
    let api_key = db.load_config()?.tmdb_api_key;
    if api_key.is_empty() {
        return Err("Falta la clave de TMDB.".into());
    }
    let aired = crate::tmdb::aired_episodes(&api_key, tmdb_id, season).await?;
    if aired.is_empty() {
        return Err("TMDB no tiene los episodios de esta temporada.".into());
    }
    // The same FTP accounts that count when the server closes requests.
    let targets = crate::accounts::report_targets(&db.ftp_accounts()?);
    let ids = targets.into_values().find(|ids| ids.contains(&account_id)).unwrap_or_else(|| vec![account_id]);
    Ok(still_missing(&aired, &library_report(&db.tagged_library_rows(&ids)?), tmdb_id, season, uhd))
}

fn still_missing(aired: &[i64], library: &LibraryReport, tmdb_id: i64, season: i64, uhd: bool) -> Vec<i64> {
    let have = library
        .tv
        .iter()
        .find(|s| s.tmdb_id == tmdb_id && s.season == season)
        .map(|s| if uhd { s.episodes_uhd.as_slice() } else { s.episodes.as_slice() })
        .unwrap_or_default();
    aired.iter().copied().filter(|e| !have.contains(e)).collect()
}

#[derive(Deserialize)]
struct SyncResult {
    #[serde(default)]
    marked: Vec<Peticion>,
}

/// After an index pass: tells each request server what its FTP accounts hold,
/// so open requests for those titles close on their own (and the bot tells
/// whoever asked). Needs a staff account (admin/owner) linked on this
/// install; without one it does nothing. Errors are only logged.
pub async fn sync_library(db: &Db) {
    let accounts = match db.ftp_accounts() {
        Ok(a) => a,
        Err(e) => return eprintln!("[peticiones] library sync: {e}"),
    };
    for (url, ids) in crate::accounts::report_targets(&accounts) {
        if let Err(e) = sync_one(db, &url, &ids).await {
            eprintln!("[peticiones] library sync: {e}");
        }
    }
}

async fn sync_one(db: &Db, url: &str, account_ids: &[i64]) -> Result<(), String> {
    let staff = db.staff_peticiones_accounts(url)?;
    // A link left over from another address doesn't count.
    let who = staff
        .into_iter()
        .map(|(user_id, account_id)| Who { user_id, account_id })
        .find(|w| stored_url(db, w.account_id).is_ok_and(|u| u == url));
    let Some(who) = who else { return Ok(()) };
    let report = library_report(&db.tagged_library_rows(account_ids)?);
    if report.movies.is_empty() && report.tv.is_empty() {
        return Ok(());
    }
    let body = serde_json::to_value(&report).map_err(|e| e.to_string())?;
    let done: Option<SyncResult> = with_session(db, who, Method::POST, "/api/library/sync", Some(body)).await?;
    match done {
        Some(r) if !r.marked.is_empty() => {
            let titles: Vec<&str> = r.marked.iter().map(|p| p.title.as_str()).collect();
            println!("[peticiones] library sync: {} marked uploaded ({})", titles.len(), titles.join(", "));
        }
        _ => println!(
            "[peticiones] library sync: nothing new ({} films, {} seasons reported)",
            report.movies.len(),
            report.tv.len()
        ),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: Who = Who { user_id: 0, account_id: MAIN_ACCOUNT };

    fn row(path: &str, tmdb: Option<i64>, imdb: Option<&str>, kind: Option<&str>, s: Option<i64>, e: Option<i64>, e2: Option<i64>) -> TaggedRow {
        let filename = path.rsplit('/').next().unwrap_or(path).to_string();
        (path.to_string(), filename, tmdb, imdb.map(String::from), kind.map(String::from), s, e, e2, None)
    }

    /// The screen only gets what this struct names: a field it lacks is lost.
    #[test]
    fn what_the_server_says_of_a_release_reaches_the_screen() {
        let sent = json!({
            "id": 1, "media_type": "movie", "tmdb_id": 2, "season": null, "title": "x", "year": 2027, "poster_path": null,
            "status": "accepted", "reject_reason": null, "created_by": "ana", "created_at": 1, "updated_at": 1, "votes": 1, "voted_by_me": false,
            "release_date": "2027-04-30", "release_state": "future", "platforms": ["Filmin"], "premiere": ["cinema"],
            "platforms_at": [{"name": "Filmin", "countries": ["ES"], "total": 1}], "premiere_at": [{"name": "cinema", "countries": [], "total": 0}],
        });
        let shown = serde_json::to_value(serde_json::from_value::<Peticion>(sent.clone()).expect("a request")).expect("json");
        for (key, value) in sent.as_object().expect("an object") {
            assert_eq!(shown.get(key), Some(value), "{key}");
        }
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
    fn missing_episodes_depend_on_the_quality_asked_for() {
        let library = LibraryReport {
            tv: vec![LibrarySeason { tmdb_id: 7, season: 2, episodes: vec![1, 2], episodes_uhd: vec![1] }],
            ..Default::default()
        };
        assert_eq!(still_missing(&[1, 2, 3], &library, 7, 2, false), [3]);
        assert_eq!(still_missing(&[1, 2, 3], &library, 7, 2, true), [2, 3]);
        assert_eq!(still_missing(&[1, 2, 3], &library, 7, 1, false), [1, 2, 3]);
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

    use axum::{
        extract::State,
        http::{HeaderMap, StatusCode as Http},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex};

    async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });
        format!("http://{addr}")
    }

    /// A request server with Telegram sign-in. Whoever confirms in the bot
    /// is "lucia"; until `said` has an answer, it waits.
    async fn telegram_server(said: Arc<Mutex<Value>>) -> String {
        async fn poll(State(said): State<Arc<Mutex<Value>>>, Json(b): Json<Value>) -> Json<Value> {
            if b["ticket"] != "ticket1" {
                return Json(json!({ "status": "expired" }));
            }
            Json(said.lock().expect("said").clone())
        }
        async fn me(h: HeaderMap) -> (Http, Json<Value>) {
            if h.get("authorization").and_then(|v| v.to_str().ok()) != Some("Bearer t1") {
                return (Http::UNAUTHORIZED, Json(json!({ "error": "no" })));
            }
            (Http::OK, Json(json!({ "username": "Lucía", "role": "admin", "telegram_linked": true })))
        }
        fn code(link: &str) -> Value {
            json!({ "ticket": "ticket1", "bot": "bot", "code": "A", "command": "/vincular A", "link": link, "expires_in": 600 })
        }
        serve(
            Router::new()
                .route("/api/health", get(|| async { Json(json!({ "service": "boxteam-peticiones", "version": "1", "telegram_login": true })) }))
                .route("/api/auth/telegram", post(|| async { Json(code("https://t.me/bot?start=link_x")) }))
                .route("/api/auth/telegram/poll", post(poll))
                .route("/api/me", get(me))
                .route("/api/me/telegram", post(|| async { Json(code("https://malo.example/x")) }))
                .with_state(said),
        )
        .await
    }

    fn waiting() -> Arc<Mutex<Value>> {
        Arc::new(Mutex::new(json!({ "status": "waiting", "seen": true })))
    }

    fn yes() -> Value {
        json!({ "status": "ok", "token": "t1", "user": { "username": "lucia", "role": "user" } })
    }

    fn db_with(url: &str) -> Db {
        let db = Db::in_memory_for_tests();
        for (k, v) in [("peticiones_url", url), ("ftp_host", "ftp.example"), ("ftp_port", "21"), ("ftp_user", "lucia"), ("ftp_pass", "clave"), ("tmdb_api_key", "")] {
            db.set_config_for_tests(k, v);
        }
        db
    }

    #[tokio::test]
    async fn telegram_sign_in_waits_for_the_yes_and_follows_the_profile() {
        let said = waiting();
        let url = telegram_server(said.clone()).await;
        let db = db_with(&url);
        assert!(login_options(&db, ME).await.expect("options").telegram);
        assert_eq!(poll_telegram(&db, ME).await.expect("poll").state, "expired", "not started");

        let link = start_telegram(&db, ME).await.expect("start");
        assert!(!serde_json::to_string(&link).expect("json").contains("ticket1"), "the ticket stays here");
        let p = poll_telegram(&db, ME).await.expect("poll");
        assert!(p.state == "waiting" && p.seen && !status(&db, ME).await.expect("status").connected);

        *said.lock().expect("said") = yes();
        let p = poll_telegram(&db, ME).await.expect("poll");
        assert_eq!((p.state.as_str(), p.status.expect("status").username.as_deref()), ("ok", Some("lucia")));
        assert_eq!(poll_telegram(&db, ME).await.expect("poll").state, "expired", "once");

        assert_eq!(profile(&db, ME).await.expect("profile").telegram_linked, Some(true));
        let st = status(&db, ME).await.expect("status");
        assert_eq!((st.username.as_deref(), st.role.as_deref()), (Some("Lucía"), Some("admin")));
        // Only Telegram links are handed to the app.
        assert!(matches!(telegram_link(&db, ME).await, Err(PetError::Upstream(_))));
    }

    #[tokio::test]
    async fn a_refused_sign_in_says_why_and_leaves_the_account_alone() {
        let said = waiting();
        let url = telegram_server(said.clone()).await;
        let db = db_with(&url);
        db.upsert_peticiones_account(0, MAIN_ACCOUNT, &url, "laura", "user", "t").expect("account");
        start_telegram(&db, ME).await.expect("start");
        *said.lock().expect("said") = json!({ "status": "refused", "error": "No estás en el grupo." });
        let p = poll_telegram(&db, ME).await.expect("poll");
        assert_eq!((p.state.as_str(), p.error.as_deref()), ("refused", Some("No estás en el grupo.")));
        assert_eq!(status(&db, ME).await.expect("status").username.as_deref(), Some("laura"));
    }

    #[tokio::test]
    async fn servers_without_telegram_sign_in_keep_the_password_form() {
        let url = serve(
            Router::new()
                .route("/api/health", get(|| async { Json(json!({ "service": "boxteam-peticiones", "version": "1" })) }))
                .route("/api/me", get(|| async { Json(json!({ "username": "laura", "role": "user" })) })),
        )
        .await;
        let db = db_with(&url);
        assert_eq!(login_options(&db, ME).await.expect("options"), LoginOptions::default());
        assert_eq!(start_telegram(&db, ME).await.unwrap_err(), PetError::Invalid(NO_TELEGRAM_LOGIN.into()));
        db.upsert_peticiones_account(0, MAIN_ACCOUNT, &url, "laura", "user", "t").expect("account");
        assert!(profile(&db, ME).await.expect("profile").telegram_linked.is_none());
    }

    #[tokio::test]
    async fn statistics_need_a_server_that_has_them() {
        let health = |stats: bool| get(move || async move { Json(json!({ "service": "boxteam-peticiones", "stats": stats })) });
        let old = serve(Router::new().route("/api/health", health(false))).await;
        let db = db_with(&old);
        assert!(matches!(stats(&db, ME).await, Err(PetError::NotConnected(_))));
        db.upsert_peticiones_account(0, MAIN_ACCOUNT, &old, "laura", "user", "t").expect("account");
        assert!(stats(&db, ME).await.expect("old server").is_none());

        let new = serve(Router::new().route("/api/health", health(true)).route(
            "/api/stats",
            get(|| async {
                Json(json!({ "named": null, "mine": [], "group": { "months": [], "avg_wait": null, "movies": 1, "tv": 0,
                    "hd": 0, "uhd": 0, "most_voted": [], "longest_waiting": [], "members": [],
                    "uploaded": [{ "title": "Sirat", "uploaded_at": 5 }] } }))
            }),
        ))
        .await;
        let db = db_with(&new);
        db.upsert_peticiones_account(0, MAIN_ACCOUNT, &new, "laura", "user", "t").expect("account");
        let s = stats(&db, ME).await.expect("stats").expect("some");
        assert_eq!((s.named, s.group.movies), (None, 1));
        // The page draws it, so it has to get through.
        assert_eq!(json!(s)["group"]["uploaded"][0]["title"], "Sirat");
    }

    #[tokio::test]
    async fn lists_need_a_server_that_has_them() {
        let health = |lists: bool| get(move || async move { Json(json!({ "service": "boxteam-peticiones", "lists": lists })) });
        let old = serve(Router::new().route("/api/health", health(false))).await;
        let db = db_with(&old);
        db.upsert_peticiones_account(0, MAIN_ACCOUNT, &old, "laura", "user", "t").expect("account");
        assert!(crate::lists::index(&db, ME).await.expect("old server").is_none());

        let list = json!({ "id": 7, "name": "Navidad", "until": null, "closed": false, "created_by": "laura", "created_at": 1, "items": [] });
        let new = serve(
            Router::new()
                .route("/api/health", health(true))
                .route("/api/lists", get(|| async { Json(json!({ "lists": [], "telegram": true })) }))
                .route("/api/lists/{id}/items/{item}/vote", post(move || async move { Json(list) })),
        )
        .await;
        let db = db_with(&new);
        db.upsert_peticiones_account(0, MAIN_ACCOUNT, &new, "laura", "user", "t").expect("account");
        assert!(crate::lists::index(&db, ME).await.expect("lists").expect("some").telegram);
        assert_eq!(crate::lists::vote(&db, ME, 7, 1, true).await.expect("vote").name, "Navidad");
        assert!(matches!(crate::lists::vote(&db, ME, 7, 1, false).await, Err(PetError::Invalid(_))));
    }

    #[tokio::test]
    async fn each_ftp_signs_in_on_its_own_server() {
        let url = telegram_server(Arc::new(Mutex::new(yes()))).await;
        let main = telegram_server(waiting()).await;
        let db = db_with(&main);
        let other = db
            .save_ftp_account(
                serde_json::from_value(json!({ "name": "Amigo", "host": "otro.example", "port": 21, "user": "lucia",
                    "pass": "clave", "peticiones_url": url }))
                .expect("account"),
            )
            .expect("save");
        let amigo = Who { user_id: 0, account_id: other };
        start_telegram(&db, amigo).await.expect("start");
        assert_eq!(poll_telegram(&db, ME).await.expect("poll").state, "expired", "not the main one's");
        assert_eq!(poll_telegram(&db, amigo).await.expect("poll").state, "ok");

        let all = statuses(&db, 0).await.expect("statuses");
        assert_eq!(
            all.iter().map(|s| (s.account_id, s.server_url.as_str(), s.connected)).collect::<Vec<_>>(),
            [(MAIN_ACCOUNT, main.as_str(), false), (other, url.as_str(), true)]
        );
        assert!(matches!(profile(&db, ME).await, Err(PetError::NotConnected(_))));

        // The main account's address is edited in its card too.
        let mut first = db.ftp_accounts().expect("accounts").remove(0);
        first.peticiones_url = format!(" {url}/ ");
        db.save_ftp_account(first).expect("save main");
        assert_eq!(status(&db, ME).await.expect("status").server_url, url);
        disconnect(&db, amigo).await.expect("disconnect");
        assert!(!status(&db, amigo).await.expect("status").connected);
    }
}
