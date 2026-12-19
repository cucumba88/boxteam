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
//! the session token, never the password. Where the server allows it, the
//! account is the person's own FTP user.

use std::time::Duration;

use reqwest::{Method, StatusCode, Url};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::accounts::MAIN_ACCOUNT;
use crate::db::{Db, PeticionesAccount};

const TIMEOUT: Duration = Duration::from_secs(15);

/// Whose link a call uses: a BoxTeam user (0 = desktop) on one FTP account.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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
    pub account_id: i64,
    /// Server URL of that FTP account ("" = feature not set up).
    pub server_url: String,
    /// True when this user has a session on that server.
    pub connected: bool,
    pub username: Option<String>,
    pub role: Option<String>,
}

/// How this user can sign in on the server set up in Settings.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct LoginOptions {
    /// The server takes FTP users.
    pub ftp: bool,
    /// The FTP user BoxTeam itself can sign in with (desktop only, and only
    /// when the server uses the same FTP).
    pub own_ftp_user: Option<String>,
}

/// The account as the server sees it now. Servers before FTP accounts only
/// send the name and the role.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub username: String,
    pub role: String,
    /// `None`: the server doesn't say.
    #[serde(default)]
    pub telegram_linked: Option<bool>,
    /// Asking and voting need Telegram linked first.
    #[serde(default)]
    pub telegram_required: bool,
    /// The account still needs an admin's OK.
    #[serde(default)]
    pub pending_approval: bool,
    /// "ftp" or "password".
    #[serde(default)]
    pub signed_in_with: Option<String>,
}

/// A one-time code to link Telegram: open `link`, or send `command` to `bot`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramLink {
    pub bot: String,
    pub code: String,
    pub command: String,
    pub link: String,
    pub expires_in: i64,
}

/// FTP credentials to sign in with.
pub struct FtpLogin {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

impl FtpLogin {
    /// The connection of one FTP account.
    fn stored(db: &Db, account_id: i64) -> Result<Self, PetError> {
        let c = db.load_config_for(account_id).map_err(PetError::Upstream)?;
        Ok(Self { host: c.ftp_host, port: c.ftp_port, username: c.ftp_user, password: c.ftp_pass })
    }

    fn usable(&self) -> bool {
        !self.host.trim().is_empty() && !self.username.trim().is_empty() && !self.password.is_empty()
    }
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

const NO_SERVER: &str = "Aún no hay servidor de peticiones. Añade su dirección en Ajustes → Cuenta BoxTeam.";
const NO_ACCOUNT: &str = "Conecta tu cuenta en Ajustes → Cuenta BoxTeam.";
const NO_FTP_LOGIN: &str = "Este servidor todavía no admite entrar con el FTP. Entra con tu usuario y tu contraseña.";
const OTHER_FTP: &str =
    "Esta BoxTeam usa un FTP distinto al del servidor, así que no le he enviado tu contraseña. Entra con tu usuario y tu contraseña.";
const EXPIRED: &str =
    "Tu sesión ha caducado. Vuelve a entrar en Ajustes → Cuenta BoxTeam.";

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

pub async fn status(db: &Db, who: Who) -> Result<PeticionesStatus, PetError> {
    let url = match stored_url(db, who.account_id) {
        // A bad address saved long ago counts as none.
        Err(PetError::Invalid(_)) if who.account_id == MAIN_ACCOUNT => String::new(),
        other => other?,
    };
    let account = if url.is_empty() { None } else { current_account(db, who, &url)? };
    Ok(PeticionesStatus {
        account_id: who.account_id,
        server_url: url,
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

/// Logs in and keeps the session. `url` is the server set up in Settings,
/// unless the first-run wizard passes the one it is about to save: the link
/// then belongs to that URL and starts counting once the config has it.
pub async fn connect(
    db: &Db,
    who: Who,
    url: Option<&str>,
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
    let explicit = url.map(str::trim).filter(|u| !u.is_empty());
    let url = match explicit {
        Some(raw) => {
            // Same checks as "Probar": a clear message when the address is
            // not a request server, before sending it a password.
            test_server(raw).await?;
            normalize_url(raw).map_err(PetError::Invalid)?
        }
        None => server_url(db, who)?,
    };
    sign_in(db, who, url, explicit.is_some(), "/api/auth/login", username, password).await
}

/// Signs in with an FTP user. Before the password leaves this computer the
/// server is asked whether it uses that same FTP; it only gets the password
/// if it does. Desktop only: on the web the stored password is redacted, and
/// sending it to a server whose address can be edited there would undo that.
///
/// `url` and `ftp` come together, from the first-run wizard, where nothing is
/// saved yet. Without them both are the ones in Settings.
pub async fn connect_ftp(
    db: &Db,
    who: Who,
    wizard: Option<(&str, FtpLogin)>,
) -> Result<PeticionesStatus, PetError> {
    let explicit = wizard.is_some();
    let (url, ftp) = match wizard {
        Some((raw, ftp)) => {
            test_server(raw).await?;
            (normalize_url(raw).map_err(PetError::Invalid)?, ftp)
        }
        None => (server_url(db, who)?, FtpLogin::stored(db, who.account_id)?),
    };
    if !ftp.usable() {
        return Err(PetError::Invalid("Configura antes tu FTP en BoxTeam.".to_string()));
    }
    match ftp_match(&url, &ftp.host, ftp.port).await? {
        FtpMatch { enabled: false, .. } => return Err(PetError::Invalid(NO_FTP_LOGIN.to_string())),
        FtpMatch { same: false, .. } => return Err(PetError::Invalid(OTHER_FTP.to_string())),
        _ => {}
    }
    sign_in(db, who, url, explicit, "/api/auth/ftp", ftp.username.trim(), &ftp.password).await
}

#[derive(Default, Deserialize)]
struct FtpMatch {
    enabled: bool,
    #[serde(rename = "match")]
    same: bool,
}

async fn ftp_match(url: &str, host: &str, port: u16) -> Result<FtpMatch, PetError> {
    let body = serde_json::json!({ "host": host.trim(), "port": port });
    match send(Method::POST, endpoint(url, "/api/auth/ftp/match")?, None, Some(body)).await {
        Ok(m) => required(m),
        // A server from before FTP accounts doesn't know the route.
        Err(CallError::Unauthorized(_) | CallError::Other(PetError::Invalid(_))) => Ok(FtpMatch::default()),
        Err(CallError::Other(e)) => Err(e),
    }
}

/// `own`: BoxTeam may sign in with the FTP password it has (desktop).
pub async fn login_options(db: &Db, who: Who, own: bool) -> Result<LoginOptions, PetError> {
    let url = server_url(db, who)?;
    let ftp = FtpLogin::stored(db, who.account_id)?;
    let found = ftp_match(&url, &ftp.host, ftp.port).await?;
    Ok(LoginOptions {
        ftp: found.enabled,
        own_ftp_user: (own && found.enabled && found.same && ftp.usable()).then(|| ftp.username.trim().to_string()),
    })
}

async fn sign_in(
    db: &Db,
    who: Who,
    url: String,
    explicit: bool,
    path: &str,
    username: &str,
    password: &str,
) -> Result<PeticionesStatus, PetError> {
    let body = serde_json::json!({ "username": username, "password": password });
    let login: LoginResponse = match send(Method::POST, endpoint(&url, path)?, None, Some(body)).await {
        Ok(r) => required(r)?,
        Err(CallError::Unauthorized(m)) => return Err(PetError::Invalid(m)),
        Err(CallError::Other(e)) => return Err(e),
    };
    // A new login replaces the old link; end the old session on the server.
    if let Some(old) = db.get_peticiones_account(who.user_id, who.account_id).map_err(PetError::Upstream)? {
        end_session(&old).await;
    }
    db.upsert_peticiones_account(who.user_id, who.account_id, &url, &login.user.username, &login.user.role, &login.token)
        .map_err(PetError::Upstream)?;
    if explicit {
        // First-run wizard: there may be no config yet (status() would fail),
        // and it doesn't hold this URL until the wizard saves it.
        return Ok(PeticionesStatus {
            account_id: who.account_id,
            server_url: url,
            connected: true,
            username: Some(login.user.username),
            role: Some(login.user.role),
        });
    }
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
async fn with_session<T: DeserializeOwned>(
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

/// A new code to link Telegram; the one before stops working.
pub async fn telegram_link(db: &Db, who: Who) -> Result<TelegramLink, PetError> {
    let link: TelegramLink = required(with_session(db, who, Method::POST, "/api/me/telegram", None).await?)?;
    // The app opens it: nothing but Telegram.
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
    let body = serde_json::json!({
        "media_type": media_type, "tmdb_id": tmdb_id, "season": season, "quality": quality, "note": note
    });
    let done: AskResult = required(with_session(db, who, Method::POST, "/api/requests", Some(body)).await?)?;
    Ok(AskResult { outcome: done.outcome, request: from(who, done.request) })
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
    if request_id <= 0 {
        return Err(PetError::Invalid("Petición no válida.".to_string()));
    }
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
    required(with_session(db, who, Method::POST, &format!("/api/requests/{request_id}/status"), Some(body)).await?)
        .map(|r| from(who, r))
}

/// Staff only: sets the note everyone sees on a request; empty clears it.
pub async fn set_note(db: &Db, who: Who, request_id: i64, note: &str) -> Result<Peticion, PetError> {
    if request_id <= 0 {
        return Err(PetError::Invalid("Petición no válida.".to_string()));
    }
    let note: String = note.trim().chars().take(300).collect();
    let body = serde_json::json!({ "note": note });
    required(with_session(db, who, Method::POST, &format!("/api/requests/{request_id}/note"), Some(body)).await?)
        .map(|r| from(who, r))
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

    use axum::{
        extract::State,
        http::{HeaderMap, StatusCode as Http},
        routing::{get, post},
        Json, Router,
    };
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex};

    /// What reached the fake server: (path, body).
    type Seen = Arc<Mutex<Vec<(String, Value)>>>;

    async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });
        format!("http://{addr}")
    }

    /// A request server whose FTP is ftp.example:21, user "lucia".
    async fn ftp_server(seen: Seen) -> String {
        async fn same(State(seen): State<Seen>, Json(b): Json<Value>) -> Json<Value> {
            let same = b["host"] == "ftp.example" && b["port"] == 21;
            seen.lock().expect("seen").push(("match".into(), b));
            Json(json!({ "enabled": true, "match": same }))
        }
        async fn login(State(seen): State<Seen>, Json(b): Json<Value>) -> (Http, Json<Value>) {
            let ok = b["username"] == "lucia" && b["password"] == "clave";
            seen.lock().expect("seen").push(("ftp".into(), b));
            if ok {
                (Http::OK, Json(json!({ "token": "t1", "user": { "username": "lucia", "role": "user" } })))
            } else {
                (Http::UNAUTHORIZED, Json(json!({ "error": "Usuario o contraseña incorrectos." })))
            }
        }
        async fn me(h: HeaderMap) -> (Http, Json<Value>) {
            if h.get("authorization").and_then(|v| v.to_str().ok()) != Some("Bearer t1") {
                return (Http::UNAUTHORIZED, Json(json!({ "error": "no" })));
            }
            (Http::OK, Json(json!({ "username": "Lucía", "role": "admin", "telegram_linked": true,
                "telegram_required": false, "pending_approval": false, "signed_in_with": "ftp" })))
        }
        async fn code() -> Json<Value> {
            Json(json!({ "bot": "bot", "code": "A", "command": "/vincular A", "link": "https://malo.example/x", "expires_in": 600 }))
        }
        serve(
            Router::new()
                .route("/api/health", get(|| async { Json(json!({ "service": "boxteam-peticiones", "version": "1" })) }))
                .route("/api/auth/ftp/match", post(same))
                .route("/api/auth/ftp", post(login))
                .route("/api/me", get(me))
                .route("/api/me/telegram", post(code))
                .with_state(seen),
        )
        .await
    }

    fn db_with(url: &str, host: &str, pass: &str) -> Db {
        let db = Db::in_memory_for_tests();
        for (k, v) in [("peticiones_url", url), ("ftp_host", host), ("ftp_port", "21"), ("ftp_user", "lucia"), ("ftp_pass", pass), ("tmdb_api_key", "")] {
            db.set_config_for_tests(k, v);
        }
        db
    }

    #[tokio::test]
    async fn ftp_sign_in_uses_the_stored_ftp_and_follows_the_profile() {
        let url = ftp_server(Seen::default()).await;
        let db = db_with(&url, "ftp.example", "clave");
        let own = login_options(&db, ME, true).await.expect("options");
        assert_eq!(own, LoginOptions { ftp: true, own_ftp_user: Some("lucia".into()) });
        // The web never offers the stored FTP.
        assert_eq!(login_options(&db, ME, false).await.expect("options").own_ftp_user, None);

        let st = connect_ftp(&db, ME, None).await.expect("sign in");
        assert!(st.connected && st.username.as_deref() == Some("lucia"));
        let me = profile(&db, ME).await.expect("profile");
        assert_eq!(me.telegram_linked, Some(true));
        let st = status(&db, ME).await.expect("status");
        assert_eq!((st.username.as_deref(), st.role.as_deref()), (Some("Lucía"), Some("admin")));
        // Only Telegram links are handed to the app.
        assert!(matches!(telegram_link(&db, ME).await, Err(PetError::Upstream(_))));
    }

    #[tokio::test]
    async fn ftp_password_stays_home_when_the_server_uses_another_ftp() {
        let seen = Seen::default();
        let url = ftp_server(seen.clone()).await;
        let db = db_with(&url, "otro.example", "clave");
        assert_eq!(login_options(&db, ME, true).await.expect("options"), LoginOptions { ftp: true, own_ftp_user: None });
        assert_eq!(connect_ftp(&db, ME, None).await.unwrap_err(), PetError::Invalid(OTHER_FTP.into()));
        let seen = seen.lock().expect("seen");
        assert!(seen.iter().all(|(path, body)| path == "match" && !body.to_string().contains("clave")));
    }

    #[tokio::test]
    async fn wrong_ftp_password_is_not_an_ended_session() {
        let url = ftp_server(Seen::default()).await;
        let db = db_with(&url, "ftp.example", "mala");
        assert!(matches!(connect_ftp(&db, ME, None).await, Err(PetError::Invalid(_))));
        assert!(!status(&db, ME).await.expect("status").connected);
    }

    #[tokio::test]
    async fn the_wizard_signs_in_before_anything_is_saved() {
        let url = ftp_server(Seen::default()).await;
        let db = Db::in_memory_for_tests();
        let ftp = FtpLogin { host: "ftp.example".into(), port: 21, username: "lucia".into(), password: "clave".into() };
        let st = connect_ftp(&db, ME, Some((&url, ftp))).await.expect("sign in");
        assert!(st.connected && st.server_url == url);
    }

    #[tokio::test]
    async fn servers_without_ftp_accounts_keep_the_password_form() {
        let url = serve(
            Router::new().route("/api/me", get(|| async { Json(json!({ "username": "laura", "role": "user" })) })),
        )
        .await;
        let db = db_with(&url, "ftp.example", "clave");
        assert_eq!(login_options(&db, ME, true).await.expect("options"), LoginOptions::default());
        assert_eq!(connect_ftp(&db, ME, None).await.unwrap_err(), PetError::Invalid(NO_FTP_LOGIN.into()));
        db.upsert_peticiones_account(0, MAIN_ACCOUNT, &url, "laura", "user", "t").expect("account");
        let me = profile(&db, ME).await.expect("profile");
        assert!(me.telegram_linked.is_none() && !me.telegram_required && !me.pending_approval);
    }

    #[tokio::test]
    async fn each_ftp_signs_in_on_its_own_server() {
        let url = ftp_server(Seen::default()).await;
        let seen = Seen::default();
        let main = ftp_server(seen.clone()).await;
        // The main FTP isn't this server's; the second one is.
        let db = db_with(&main, "otro.example", "clave");
        let other = db
            .save_ftp_account(
                serde_json::from_value(json!({ "name": "Amigo", "host": "ftp.example", "port": 21, "user": "lucia",
                    "pass": "clave", "peticiones_url": url }))
                .expect("account"),
            )
            .expect("save");
        let amigo = Who { user_id: 0, account_id: other };
        assert_eq!(login_options(&db, amigo, true).await.expect("options").own_ftp_user.as_deref(), Some("lucia"));
        assert!(connect_ftp(&db, amigo, None).await.expect("sign in").connected);

        let all = statuses(&db, 0).await.expect("statuses");
        assert_eq!(
            all.iter().map(|s| (s.account_id, s.server_url.as_str(), s.connected)).collect::<Vec<_>>(),
            [(MAIN_ACCOUNT, main.as_str(), false), (other, url.as_str(), true)]
        );
        // Nothing went to the main one's server, and its link is untouched.
        assert!(seen.lock().expect("seen").is_empty());
        assert!(matches!(profile(&db, ME).await, Err(PetError::NotConnected(_))));
        disconnect(&db, amigo).await.expect("disconnect");
        assert!(!status(&db, amigo).await.expect("status").connected);
    }
}
