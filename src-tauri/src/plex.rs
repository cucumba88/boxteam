//! Each person's Plex watchlist ("Mi lista").
//!
//! Off until someone presses «Conectar con Plex» and signs in on Plex's own
//! site. Every BoxTeam user (0 = desktop) connects their own account, and the
//! Plex token in Settings (for the media server) is never used here. What
//! shows up in the list is offered for Seguimiento when the library has it,
//! and to the request server when it doesn't; in automatic mode that happens
//! by itself.
//!
//! The session stays in this backend: neither the browser nor the request
//! server ever get it. Plex documents the sign-in but not the watchlist; the
//! path is the one other apps use. If it stops working, only this stops.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use reqwest::{Method, StatusCode};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::Manager;
use tokio::sync::Notify;

use crate::db::Db;
use crate::peticiones::{PetError, Who};

/// `user_id` has no foreign key: user 0 (the desktop) has no row anywhere.
pub const TABLES_SQL: &str = "
    CREATE TABLE IF NOT EXISTS plex_accounts (
        user_id    INTEGER PRIMARY KEY,
        plex_id    TEXT    NOT NULL,
        username   TEXT    NOT NULL,
        -- '' when Plex ended the session.
        token      TEXT    NOT NULL,
        mode       TEXT    NOT NULL DEFAULT 'ask',
        -- FTP account and quality the automatic mode asks with.
        account_id INTEGER,
        quality    TEXT    NOT NULL DEFAULT 'hd',
        -- Automatic mode also downloads, with this quality profile.
        auto_download INTEGER NOT NULL DEFAULT 0,
        profile_id INTEGER,
        -- The list it had on connecting is already in plex_titles.
        listed     INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS plex_titles (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id   INTEGER NOT NULL,
        plex_key  TEXT    NOT NULL,
        tmdb_type TEXT    NOT NULL,
        title     TEXT    NOT NULL,
        year      INTEGER,
        tmdb_id   INTEGER,
        poster    TEXT,
        -- Was in the list on connecting: never asked for by itself.
        first     INTEGER NOT NULL,
        -- found (to identify), new (for the person to choose), auto (to do
        -- by itself), waiting (over the limit of open requests), done.
        state     TEXT    NOT NULL DEFAULT 'found',
        tries     INTEGER NOT NULL DEFAULT 0,
        UNIQUE (user_id, plex_key)
    );";

/// Columns an install from before them lacks.
pub fn migrate(c: &Connection) {
    for column in ["auto_download INTEGER NOT NULL DEFAULT 0", "profile_id INTEGER"] {
        c.execute_batch(&format!("ALTER TABLE plex_accounts ADD COLUMN {column};")).ok();
    }
}

const CHECK_EVERY: Duration = Duration::from_secs(5 * 60);
const TIMEOUT: Duration = Duration::from_secs(15);
/// Plex refuses big pages; other apps use 20.
const PAGE: usize = 20;
const MAX_PAGES: usize = 100;
/// Titles identified per round, so a long list doesn't hold up the others.
const IDENTIFY: i64 = 60;
const MAX_TRIES: i64 = 5;
const PRODUCT: &str = "BoxTeam";

const ENDED: &str = "Tu sesión de Plex ha terminado. Vuelve a conectar en Ajustes → Conexión.";

/// Wakes the round: someone has just connected or changed the mode.
static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);

struct Pin {
    id: i64,
    code: String,
    until: Instant,
}

/// The sign-in each person has open. A new one replaces the last.
static PINS: LazyLock<Mutex<HashMap<i64, Pin>>> = LazyLock::new(Mutex::default);

#[derive(Debug, Serialize, PartialEq)]
pub struct PlexStatus {
    pub connected: bool,
    /// Plex ended the session: connect again to go on.
    pub ended: bool,
    pub username: Option<String>,
    /// "ask" or "auto".
    pub mode: String,
    pub account_id: Option<i64>,
    pub quality: String,
    /// Automatic mode also downloads what it follows or asks for.
    pub auto_download: bool,
    pub profile_id: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct PlexLogin {
    /// Plex's page to sign in on.
    pub url: String,
    pub expires_in: i64,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct PlexTitle {
    pub id: i64,
    pub media_type: String,
    pub title: String,
    pub year: Option<i64>,
    /// None: not identified for certain.
    pub tmdb_id: Option<i64>,
    pub poster: Option<String>,
    /// The library has it (some of it, for a series).
    pub has: bool,
    pub followed: bool,
    pub waiting: bool,
    pub first: bool,
}

struct Account {
    user_id: i64,
    token: String,
    auto: bool,
    account_id: Option<i64>,
    quality: String,
    auto_download: bool,
    profile_id: Option<i64>,
    listed: bool,
}

struct Title {
    id: i64,
    plex_key: String,
    tmdb_type: String,
    title: String,
    tmdb_id: Option<i64>,
    poster: Option<String>,
    first: bool,
    state: String,
}

// ── Plex ─────────────────────────────────────────────────────────────────────

const PLEX_TV: &str = "https://plex.tv";
const DISCOVER: &str = "https://discover.provider.plex.tv";

enum PlexError {
    /// The session is over.
    Ended,
    NotFound,
    Other(String),
}

impl From<PlexError> for PetError {
    fn from(e: PlexError) -> Self {
        match e {
            PlexError::Ended => PetError::NotConnected(ENDED.to_string()),
            PlexError::NotFound => PetError::Upstream("Plex no ha encontrado lo que se le pedía.".to_string()),
            PlexError::Other(m) => PetError::Upstream(m),
        }
    }
}

async fn plex(method: Method, url: &str, client_id: &str, token: Option<&str>) -> Result<Value, PlexError> {
    let failed = |what: &str| PlexError::Other(format!("Plex {what}. Prueba otra vez en un rato."));
    // No redirects: they would carry the token to wherever they point.
    let client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| PlexError::Other(format!("No se pudo preparar la conexión: {e}")))?;
    let mut req = client
        .request(method, url)
        .header("Accept", "application/json")
        .header("X-Plex-Product", PRODUCT)
        .header("X-Plex-Version", env!("CARGO_PKG_VERSION"))
        .header("X-Plex-Client-Identifier", client_id);
    if let Some(token) = token {
        req = req.header("X-Plex-Token", token);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| failed(if e.is_timeout() { "no responde" } else { "no está disponible" }))?;
    match resp.status() {
        StatusCode::UNAUTHORIZED => Err(PlexError::Ended),
        StatusCode::NOT_FOUND => Err(PlexError::NotFound),
        StatusCode::NO_CONTENT => Ok(Value::Null),
        s if s.is_success() => resp.json().await.map_err(|_| failed("ha respondido algo inesperado")),
        s => Err(failed(&format!("ha respondido con un error ({})", s.as_u16()))),
    }
}

/// Names this install to Plex, always the same.
fn client_id(db: &Db) -> Result<String, PetError> {
    let run = || -> Result<String, String> {
        let c = db.conn()?;
        c.execute(
            "INSERT OR IGNORE INTO app_config (key, value) VALUES ('plex_client_id', ?1)",
            params![uuid::Uuid::new_v4().to_string()],
        )
        .map_err(|e| e.to_string())?;
        c.query_row("SELECT value FROM app_config WHERE key = 'plex_client_id'", [], |r| r.get(0))
            .map_err(|e| e.to_string())
    };
    run().map_err(PetError::Upstream)
}

/// One entry of the watchlist.
#[derive(Debug, PartialEq)]
struct Entry {
    key: String,
    tmdb_type: &'static str,
    title: String,
    year: Option<i64>,
}

/// The films and series of one page, how many it brought in all, and the
/// length of the whole list.
fn parse_page(body: &Value) -> Option<(Vec<Entry>, usize, usize)> {
    let container = body.get("MediaContainer")?;
    let total = container.get("totalSize")?.as_u64()? as usize;
    let none = Vec::new();
    let items = container.get("Metadata").and_then(Value::as_array).unwrap_or(&none);
    let entries = items
        .iter()
        .filter_map(|m| {
            // It goes into a path: nothing but what Plex uses for its keys.
            let key = m.get("ratingKey")?.as_str().filter(|k| !k.is_empty() && k.bytes().all(|b| b.is_ascii_alphanumeric()))?;
            let tmdb_type = match m.get("type")?.as_str()? {
                "movie" => "movie",
                "show" => "tv",
                _ => return None,
            };
            Some(Entry {
                key: key.to_string(),
                tmdb_type,
                title: m.get("title")?.as_str()?.to_string(),
                year: m.get("year").and_then(Value::as_i64),
            })
        })
        .collect();
    Some((entries, items.len(), total))
}

/// (TMDB id, IMDb id) out of a title's details.
fn parse_guids(body: &Value) -> (Option<i64>, Option<String>) {
    let guids = body["MediaContainer"]["Metadata"][0]["Guid"].as_array().cloned().unwrap_or_default();
    let find = |scheme: &str| guids.iter().find_map(|g| g["id"].as_str()?.strip_prefix(scheme).map(str::to_string));
    (find("tmdb://").and_then(|id| id.parse().ok()).filter(|&id| id > 0), find("imdb://"))
}

// ── The account ──────────────────────────────────────────────────────────────

pub fn status(db: &Db, user_id: i64) -> Result<PlexStatus, PetError> {
    db.conn()
        .and_then(|c| {
            c.query_row(
                "SELECT username, token <> '', mode, account_id, quality, auto_download, profile_id FROM plex_accounts WHERE user_id = ?1",
                params![user_id],
                |r| {
                    let alive: bool = r.get(1)?;
                    Ok(PlexStatus {
                        connected: true,
                        ended: !alive,
                        username: r.get(0)?,
                        mode: r.get(2)?,
                        account_id: r.get(3)?,
                        quality: r.get(4)?,
                        auto_download: r.get(5)?,
                        profile_id: r.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())
        })
        .map(|st| {
            st.unwrap_or(PlexStatus {
                connected: false,
                ended: false,
                username: None,
                mode: "ask".into(),
                account_id: None,
                quality: "hd".into(),
                auto_download: false,
                profile_id: None,
            })
        })
        .map_err(PetError::Upstream)
}

pub async fn start_login(db: &Db, user_id: i64) -> Result<PlexLogin, PetError> {
    #[derive(Deserialize)]
    struct NewPin {
        id: i64,
        code: String,
        #[serde(rename = "expiresIn")]
        expires_in: i64,
    }
    let client = client_id(db)?;
    let body = plex(Method::POST, &format!("{PLEX_TV}/api/v2/pins?strong=true"), &client, None).await?;
    let pin: NewPin = serde_json::from_value(body)
        .map_err(|_| PetError::Upstream("Plex ha respondido algo inesperado. Prueba otra vez en un rato.".to_string()))?;
    let url = format!(
        "https://app.plex.tv/auth#?clientID={}&code={}&context%5Bdevice%5D%5Bproduct%5D={PRODUCT}",
        urlencoding::encode(&client),
        urlencoding::encode(&pin.code),
    );
    let expires_in = pin.expires_in.clamp(60, 3600);
    let until = Instant::now() + Duration::from_secs(expires_in as u64);
    PINS.lock().unwrap_or_else(|e| e.into_inner()).insert(user_id, Pin { id: pin.id, code: pin.code, until });
    Ok(PlexLogin { url, expires_in })
}

/// "waiting", "ok" or "expired".
pub async fn poll_login(db: &Db, user_id: i64) -> Result<&'static str, PetError> {
    let pin = {
        let pins = PINS.lock().unwrap_or_else(|e| e.into_inner());
        pins.get(&user_id).filter(|p| Instant::now() < p.until).map(|p| (p.id, p.code.clone()))
    };
    let Some((id, code)) = pin else { return Ok("expired") };
    let client = client_id(db)?;
    let url = format!("{PLEX_TV}/api/v2/pins/{id}?code={}", urlencoding::encode(&code));
    let body = match plex(Method::GET, &url, &client, None).await {
        Err(PlexError::NotFound) => return Ok("expired"),
        other => other?,
    };
    let Some(token) = body["authToken"].as_str().filter(|t| !t.is_empty()) else { return Ok("waiting") };
    let me = plex(Method::GET, &format!("{PLEX_TV}/api/v2/user"), &client, Some(token)).await?;
    let plex_id = me["uuid"].as_str().map(str::to_string).or_else(|| me["id"].as_i64().map(|n| n.to_string()));
    let Some(plex_id) = plex_id else {
        return Err(PetError::Upstream("Plex no ha dicho de quién es la cuenta. Prueba otra vez.".to_string()));
    };
    let name = ["title", "username"].iter().find_map(|k| me[*k].as_str().filter(|s| !s.is_empty())).unwrap_or("Plex");
    save_account(db, user_id, &plex_id, name, token).map_err(PetError::Upstream)?;
    PINS.lock().unwrap_or_else(|e| e.into_inner()).remove(&user_id);
    WAKE.notify_one();
    Ok("ok")
}

/// Signing in again with the same account goes on where it was; with another
/// one it starts afresh.
fn save_account(db: &Db, user_id: i64, plex_id: &str, username: &str, token: &str) -> Result<(), String> {
    let mut c = db.conn()?;
    let tx = c.transaction().map_err(|e| e.to_string())?;
    let same = tx
        .execute(
            "UPDATE plex_accounts SET token = ?3, username = ?4 WHERE user_id = ?1 AND plex_id = ?2",
            params![user_id, plex_id, token, username],
        )
        .map_err(|e| e.to_string())?;
    if same == 0 {
        forget(&tx, user_id)?;
        tx.execute(
            "INSERT INTO plex_accounts (user_id, plex_id, username, token) VALUES (?1, ?2, ?3, ?4)",
            params![user_id, plex_id, username, token],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

fn forget(c: &Connection, user_id: i64) -> Result<(), String> {
    for table in ["plex_titles", "plex_accounts"] {
        c.execute(&format!("DELETE FROM {table} WHERE user_id = ?1"), params![user_id]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Forgets the session here and ends it at Plex. What was followed or asked
/// for stays.
pub async fn disconnect(db: &Db, user_id: i64) -> Result<(), PetError> {
    let token = db
        .conn()
        .and_then(|c| {
            let token: Option<String> = c
                .query_row("SELECT token FROM plex_accounts WHERE user_id = ?1", params![user_id], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            forget(&c, user_id)?;
            Ok(token)
        })
        .map_err(PetError::Upstream)?;
    changed();
    if let Some(token) = token.filter(|t| !t.is_empty()) {
        let url = format!("{PLEX_TV}/api/v2/users/signout");
        // Gone from here either way; the person can also remove it at Plex.
        let _ = plex(Method::DELETE, &url, &client_id(db)?, Some(&token)).await;
    }
    Ok(())
}

/// `download` and `profile_id` stay as they were when they don't come.
pub fn set_options(
    db: &Db,
    user_id: i64,
    mode: &str,
    account_id: Option<i64>,
    quality: &str,
    download: Option<bool>,
    profile_id: Option<i64>,
) -> Result<PlexStatus, PetError> {
    if !matches!(mode, "ask" | "auto") || !matches!(quality, "hd" | "uhd") {
        return Err(PetError::Invalid("Opción no válida.".to_string()));
    }
    db.conn()
        .and_then(|c| {
            c.execute(
                "UPDATE plex_accounts SET mode = ?2, account_id = ?3, quality = ?4,
                    auto_download = COALESCE(?5, auto_download), profile_id = COALESCE(?6, profile_id)
                 WHERE user_id = ?1",
                params![user_id, mode, account_id, quality, download, profile_id],
            )
            .map_err(|e| e.to_string())?;
            if mode == "ask" {
                c.execute(
                    "UPDATE plex_titles SET state = 'new' WHERE user_id = ?1 AND state IN ('auto', 'waiting')",
                    params![user_id],
                )
                .map_err(|e| e.to_string())?;
            }
            Ok(())
        })
        .map_err(PetError::Upstream)?;
    changed();
    status(db, user_id)
}

// ── The titles ───────────────────────────────────────────────────────────────

const HAS_SQL: &str = "(w.tmdb_id IS NOT NULL AND EXISTS(SELECT 1 FROM media_items m WHERE m.tmdb_id = w.tmdb_id AND ";
const FOLLOWED_SQL: &str =
    "EXISTS(SELECT 1 FROM watchlist f WHERE f.user_id = 0 AND f.tmdb_id = w.tmdb_id AND f.tmdb_type = w.tmdb_type)";

/// What is waiting for this person to choose, the newest first.
pub fn titles(db: &Db, user_id: i64) -> Result<Vec<PlexTitle>, PetError> {
    let run = || -> Result<Vec<PlexTitle>, String> {
        let c = db.conn()?;
        let mut stmt = c
            .prepare(&format!(
                "SELECT w.id, w.tmdb_type, w.title, w.year, w.tmdb_id, w.poster, {HAS_SQL}{})), {FOLLOWED_SQL},
                        w.state = 'waiting', w.first
                 FROM plex_titles w WHERE w.user_id = ?1 AND w.state IN ('new', 'waiting')
                 ORDER BY w.first, CASE WHEN w.first THEN w.id ELSE -w.id END",
                crate::db::WATCHLIST_TYPE_MATCH
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id], |r| {
                Ok(PlexTitle {
                    id: r.get(0)?,
                    media_type: r.get(1)?,
                    title: r.get(2)?,
                    year: r.get(3)?,
                    tmdb_id: r.get(4)?,
                    poster: r.get(5)?,
                    has: r.get(6)?,
                    followed: r.get(7)?,
                    waiting: r.get(8)?,
                    first: r.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;
        // Nothing left to offer for what is there and already followed.
        Ok(rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?.into_iter().filter(|t| !(t.has && t.followed)).collect())
    };
    run().map_err(PetError::Upstream)
}

/// The person has chosen (or let it go): one title, or all that were in the
/// list on connecting.
pub fn answered(db: &Db, user_id: i64, id: Option<i64>) -> Result<(), PetError> {
    db.conn()
        .and_then(|c| {
            c.execute(
                "UPDATE plex_titles SET state = 'done'
                 WHERE user_id = ?1 AND (id = ?2 OR (?2 IS NULL AND first AND state IN ('found', 'new')))",
                params![user_id, id],
            )
            .map_err(|e| e.to_string())
        })
        .map_err(PetError::Upstream)?;
    changed();
    Ok(())
}

/// The first season already on air that the library has nothing of.
pub async fn missing_season(db: &Db, tmdb_id: i64) -> Result<Option<i64>, PetError> {
    let key = tmdb_key(db).ok_or_else(|| PetError::Invalid("Falta la clave de TMDB en Ajustes.".to_string()))?;
    let aired = crate::tmdb::fetch_aired_seasons(&key, tmdb_id, &chrono::Utc::now().format("%Y-%m-%d").to_string())
        .await
        .map_err(PetError::Upstream)?;
    let have: Vec<i64> = db
        .conn()
        .and_then(|c| {
            let mut stmt = c
                .prepare(
                    "SELECT DISTINCT season FROM media_items
                     WHERE tmdb_id = ?1 AND season IS NOT NULL AND COALESCE(NULLIF(tmdb_type, ''), 'tv') = 'tv'",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map(params![tmdb_id], |r| r.get(0)).map_err(|e| e.to_string())?;
            rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
        })
        .map_err(PetError::Upstream)?;
    Ok(aired.into_iter().find(|s| !have.contains(s)))
}

fn tmdb_key(db: &Db) -> Option<String> {
    db.load_config().ok().map(|c| c.tmdb_api_key.trim().to_string()).filter(|k| !k.is_empty())
}

/// Tells the open windows and browsers to reload what Plex left to choose.
fn changed() {
    crate::notices::tell("plex:changed");
}

// ── The round ────────────────────────────────────────────────────────────────

fn accounts(db: &Db) -> Result<Vec<Account>, String> {
    let c = db.conn()?;
    let mut stmt = c
        .prepare("SELECT user_id, token, mode = 'auto', account_id, quality, auto_download, profile_id, listed FROM plex_accounts WHERE token <> ''")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Account {
                user_id: r.get(0)?,
                token: r.get(1)?,
                auto: r.get(2)?,
                account_id: r.get(3)?,
                quality: r.get(4)?,
                auto_download: r.get(5)?,
                profile_id: r.get(6)?,
                listed: r.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

/// Still connected with this session (they may disconnect mid-round).
const STILL: &str = "EXISTS(SELECT 1 FROM plex_accounts WHERE user_id = ?1 AND token = ?2)";

/// What the list has that wasn't known. The first time it reads all of it, or
/// nothing: half a list would turn the other half into news.
async fn read_list(db: &Db, client: &str, a: &Account) -> Result<bool, PlexError> {
    let mut fresh: Vec<Entry> = Vec::new();
    let mut start = 0;
    for _ in 0..MAX_PAGES {
        let url = format!(
            "{DISCOVER}/library/sections/watchlist/all?sort=watchlistedAt:desc&X-Plex-Container-Start={start}&X-Plex-Container-Size={PAGE}"
        );
        let body = plex(Method::GET, &url, client, Some(&a.token)).await?;
        let (entries, brought, total) =
            parse_page(&body).ok_or_else(|| PlexError::Other("Plex ha cambiado el formato de la lista.".to_string()))?;
        let unknown = unknown_entries(db, a.user_id, entries).map_err(PlexError::Other)?;
        start += brought;
        // The newest come first: a page with nothing new ends it.
        let end = brought == 0 || start >= total || (a.listed && unknown.is_empty());
        fresh.extend(unknown);
        if end {
            break;
        }
    }
    keep(db, a, &fresh).map_err(PlexError::Other)
}

fn unknown_entries(db: &Db, user_id: i64, entries: Vec<Entry>) -> Result<Vec<Entry>, String> {
    let c = db.conn()?;
    let mut stmt =
        c.prepare("SELECT EXISTS(SELECT 1 FROM plex_titles WHERE user_id = ?1 AND plex_key = ?2)").map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for e in entries {
        if !stmt.query_row(params![user_id, e.key], |r| r.get::<_, bool>(0)).map_err(|e| e.to_string())? {
            out.push(e);
        }
    }
    Ok(out)
}

fn keep(db: &Db, a: &Account, fresh: &[Entry]) -> Result<bool, String> {
    let mut c = db.conn()?;
    let tx = c.transaction().map_err(|e| e.to_string())?;
    let mut any = false;
    // Oldest first, so the newest get the highest ids. The first list is
    // shown in Plex's own order instead.
    let order: Vec<&Entry> = if a.listed { fresh.iter().rev().collect() } else { fresh.iter().collect() };
    for e in order {
        any |= tx
            .execute(
                &format!(
                    "INSERT OR IGNORE INTO plex_titles (user_id, plex_key, tmdb_type, title, year, first)
                     SELECT ?1, ?3, ?4, ?5, ?6, ?7 WHERE {STILL}"
                ),
                params![a.user_id, a.token, e.key, e.tmdb_type, e.title, e.year, !a.listed],
            )
            .map_err(|e| e.to_string())?
            > 0;
    }
    tx.execute("UPDATE plex_accounts SET listed = 1 WHERE user_id = ?1 AND token = ?2", params![a.user_id, a.token])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(any)
}

fn pending(db: &Db, user_id: i64, states: &str) -> Result<Vec<Title>, String> {
    let c = db.conn()?;
    let mut stmt = c
        .prepare(&format!(
            "SELECT id, plex_key, tmdb_type, title, tmdb_id, poster, first, state FROM plex_titles
             WHERE user_id = ?1 AND state IN ({states}) ORDER BY first, id LIMIT {IDENTIFY}"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![user_id], |r| {
            Ok(Title {
                id: r.get(0)?,
                plex_key: r.get(1)?,
                tmdb_type: r.get(2)?,
                title: r.get(3)?,
                tmdb_id: r.get(4)?,
                poster: r.get(5)?,
                first: r.get(6)?,
                state: r.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

/// Which TMDB title it is, going only by the ids Plex gives for it: never by
/// searching the name. None: not known for certain.
async fn tmdb_id_of(client: &str, a: &Account, t: &Title, key: Option<&str>) -> Result<Option<i64>, PlexError> {
    let url = format!("{DISCOVER}/library/metadata/{}", t.plex_key);
    let (tmdb, imdb) = match plex(Method::GET, &url, client, Some(&a.token)).await {
        Ok(body) => parse_guids(&body),
        Err(PlexError::NotFound) => (None, None),
        Err(e) => return Err(e),
    };
    if tmdb.is_some() {
        return Ok(tmdb);
    }
    let (Some(imdb), Some(key)) = (imdb, key) else { return Ok(None) };
    match crate::tmdb::find_by_imdb_id_typed(key, &imdb, &t.tmdb_type).await {
        Ok(found) => Ok(found.filter(|(_, kind)| *kind == t.tmdb_type).map(|(m, _)| m.id)),
        Err(e) => Err(PlexError::Other(e)),
    }
}

async fn identify(db: &Db, client: &str, a: &Account) -> Result<bool, PlexError> {
    let key = tmdb_key(db);
    let mut any = false;
    for mut t in pending(db, a.user_id, "'found'").map_err(PlexError::Other)? {
        let found = match tmdb_id_of(client, a, &t, key.as_deref()).await {
            Err(PlexError::Ended) => return Err(PlexError::Ended),
            other => other,
        };
        let write = |sql: &str, p: &[&dyn rusqlite::ToSql]| {
            db.conn().and_then(|c| c.execute(sql, p).map_err(|e| e.to_string())).map_err(PlexError::Other)
        };
        match found {
            Ok(id) => t.tmdb_id = id,
            Err(_) => {
                // Try again next round; after a few, leave it unidentified.
                write("UPDATE plex_titles SET tries = tries + 1 WHERE id = ?1", &[&t.id])?;
                let tries: i64 = db
                    .conn()
                    .and_then(|c| {
                        c.query_row("SELECT tries FROM plex_titles WHERE id = ?1", params![t.id], |r| r.get(0))
                            .optional()
                            .map_err(|e| e.to_string())
                    })
                    .map_err(PlexError::Other)?
                    .unwrap_or(0);
                if tries < MAX_TRIES {
                    continue;
                }
            }
        }
        if let (Some(id), Some(key)) = (t.tmdb_id, key.as_deref()) {
            // Plex's title does until TMDB gives the Spanish one and a poster.
            if let Ok((title, poster)) = crate::tmdb::fetch_title_and_poster(key, id, &t.tmdb_type).await {
                t.title = title.unwrap_or(t.title);
                t.poster = poster;
            }
        }
        let state = if a.auto && !t.first && t.tmdb_id.is_some() { "auto" } else { "new" };
        write(
            "UPDATE plex_titles SET tmdb_id = ?2, title = ?3, poster = ?4, state = ?5 WHERE id = ?1 AND state = 'found'",
            &[&t.id, &t.tmdb_id, &t.title, &t.poster, &state],
        )?;
        if state == "new" && !t.first {
            offer(db, a, &t).map_err(PlexError::Other)?;
        }
        any = true;
    }
    Ok(any)
}

fn has_and_followed(db: &Db, title_id: i64) -> Result<(bool, bool), String> {
    db.conn()?
        .query_row(
            &format!(
                "SELECT {HAS_SQL}{})), {FOLLOWED_SQL} FROM plex_titles w WHERE w.id = ?1",
                crate::db::WATCHLIST_TYPE_MATCH
            ),
            params![title_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| e.to_string())
}

fn notice(db: &Db, a: &Account, t: &Title, kind: &str, extra: Value) -> Result<(), String> {
    let mut data = json!({ "media_type": t.tmdb_type, "tmdb_id": t.tmdb_id, "poster": t.poster });
    if let (Some(data), Value::Object(extra)) = (data.as_object_mut(), extra) {
        data.extend(extra);
    }
    crate::notices::leave(db, a.user_id, kind, &t.title, &data)
}

/// Says there is something to choose, unless there is nothing left to do.
fn offer(db: &Db, a: &Account, t: &Title) -> Result<(), String> {
    let (has, followed) = has_and_followed(db, t.id)?;
    if has && followed {
        return set_state(db, t.id, "done");
    }
    notice(db, a, t, "plex_new", json!({ "has": has, "unknown": t.tmdb_id.is_none() }))
}

fn set_state(db: &Db, id: i64, state: &str) -> Result<(), String> {
    db.conn()?.execute("UPDATE plex_titles SET state = ?2 WHERE id = ?1", params![id, state]).map_err(|e| e.to_string())?;
    Ok(())
}

/// How one title went in automatic mode.
enum Done {
    /// Followed, asked for or voted: the notice's kind and what it adds.
    Told(&'static str, Value),
    Nothing,
    /// Over the limit of open requests.
    Waiting,
    /// It can't be done by itself: the person chooses.
    Ask,
}

async fn act(db: &Db, a: &Account, t: &Title) -> Result<Done, PetError> {
    let Some(tmdb_id) = t.tmdb_id else { return Ok(Done::Ask) };
    let (has, followed) = has_and_followed(db, t.id).map_err(PetError::Upstream)?;
    if has {
        if followed && !(a.auto_download && !downloads(db, tmdb_id).map_err(PetError::Upstream)?) {
            return Ok(Done::Nothing);
        }
        follow(db, a, t, tmdb_id).map_err(PetError::Upstream)?;
        return Ok(Done::Told("plex_followed", json!({ "download": a.auto_download })));
    }
    let links = crate::peticiones::statuses(db, a.user_id).await?;
    let mut connected = links.iter().filter(|l| l.connected);
    let link = match a.account_id {
        Some(id) => connected.find(|l| l.account_id == id),
        None => connected.next(),
    };
    let Some(link) = link else { return Ok(Done::Ask) };
    let who = Who { user_id: a.user_id, account_id: link.account_id };
    let season = match t.tmdb_type.as_str() {
        "tv" => match missing_season(db, tmdb_id).await? {
            Some(s) => Some(s),
            // Nothing on air yet.
            None => return Ok(Done::Ask),
        },
        _ => None,
    };
    let there = crate::peticiones::list(db, who, "all", "votes")
        .await?
        .into_iter()
        .find(|r| r.media_type == t.tmdb_type && r.tmdb_id == tmdb_id && r.season == season);
    match &there {
        // Asking again would change the quality they chose by hand.
        Some(r) if r.voted_by_me && r.status != "rejected" => {
            download_when_there(db, a, t, tmdb_id, who.account_id, r.id, season).map_err(PetError::Upstream)?;
            return Ok(Done::Nothing);
        }
        Some(r) if matches!(r.status.as_str(), "rejected" | "uploaded") => return Ok(Done::Ask),
        _ => {}
    }
    match crate::peticiones::ask(db, who, &t.tmdb_type, tmdb_id, season, Some(a.quality.clone()), None).await {
        Ok(done) => {
            let kind = if matches!(done.outcome.as_str(), "created" | "waiting") { "plex_asked" } else { "plex_voted" };
            download_when_there(db, a, t, tmdb_id, who.account_id, done.request.id, season).map_err(PetError::Upstream)?;
            let extra = json!({
                "account_id": who.account_id, "request_id": done.request.id, "season": season, "download": a.auto_download,
            });
            Ok(Done::Told(kind, extra))
        }
        // Every request server says it with these words.
        Err(PetError::Invalid(m)) if m.contains("peticiones abiertas") => Ok(Done::Waiting),
        Err(e) => Err(e),
    }
}

/// The chosen quality profile while it exists, else the first one.
fn profile(db: &Db, a: &Account) -> i64 {
    let ids: Vec<i64> = db.get_quality_profiles().unwrap_or_default().into_iter().map(|p| p.id).collect();
    a.profile_id.filter(|id| ids.contains(id)).or(ids.first().copied()).unwrap_or(1)
}

/// Followed and already downloading by itself.
fn downloads(db: &Db, tmdb_id: i64) -> Result<bool, String> {
    db.conn()?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM watchlist WHERE user_id = 0 AND tmdb_id = ?1 AND auto_download = 1)",
            params![tmdb_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
}

/// Marks a request to download once it is uploaded, unless it already was
/// (with a profile chosen by hand, maybe).
fn download_when_there(
    db: &Db,
    a: &Account,
    t: &Title,
    tmdb_id: i64,
    account_id: i64,
    request: i64,
    season: Option<i64>,
) -> Result<(), String> {
    if !a.auto_download || db.peticion_autodl_list()?.iter().any(|m| m.account_id == account_id && m.peticion_id == request) {
        return Ok(());
    }
    db.set_peticion_autodl(account_id, request, tmdb_id, &t.tmdb_type, season, &t.title, profile(db, a), true)
}

fn follow(db: &Db, a: &Account, t: &Title, tmdb_id: i64) -> Result<(), String> {
    // Downloading a whole series because it is in a list would be too much.
    let scope = if a.auto_download && t.tmdb_type == "tv" { "latest" } else { "all" };
    let poster = t.poster.as_ref().map(|p| format!("https://image.tmdb.org/t/p/w500{p}"));
    db.add_watchlist_item(
        0, tmdb_id, &t.tmdb_type, &t.title, None, poster.as_deref(), None, None, None, None, None, None, scope,
        a.auto_download, profile(db, a),
    )?;
    // What it already has is not news.
    crate::notices::followed(db);
    Ok(())
}

/// Whether anything changed, and whether there is something to download now.
async fn act_all(db: &Db, a: &Account) -> Result<(bool, bool), String> {
    let mut any = false;
    let mut download = false;
    for t in pending(db, a.user_id, "'auto', 'waiting'")? {
        let (state, kind, extra) = match act(db, a, &t).await {
            Ok(Done::Told(kind, extra)) => ("done", Some(kind), extra),
            Ok(Done::Nothing) => ("done", None, Value::Null),
            Ok(Done::Waiting) if t.state == "waiting" => continue,
            Ok(Done::Waiting) => ("waiting", Some("plex_waiting"), Value::Null),
            Ok(Done::Ask) | Err(PetError::Invalid(_)) | Err(PetError::NotConnected(_)) => {
                set_state(db, t.id, "new")?;
                offer(db, a, &t)?;
                any = true;
                continue;
            }
            // Next round.
            Err(PetError::Upstream(_)) => continue,
        };
        set_state(db, t.id, state)?;
        download |= kind == Some("plex_followed") && a.auto_download;
        if let Some(kind) = kind {
            notice(db, a, &t, kind, extra)?;
        }
        any = true;
    }
    Ok((any, download))
}

/// True when there is something to download now.
async fn round(db: &Db) -> bool {
    let list = match accounts(db) {
        Ok(l) if l.is_empty() => return false,
        Ok(l) => l,
        Err(e) => {
            eprintln!("[plex] {e}");
            return false;
        }
    };
    let Ok(client) = client_id(db) else { return false };
    let mut download = false;
    for a in list {
        let mut any = false;
        let mut read = read_list(db, &client, &a).await;
        if let Ok(new) = read {
            any = new;
            read = identify(db, &client, &a).await;
            any |= matches!(read, Ok(true));
        }
        match read {
            Ok(_) => match act_all(db, &a).await {
                Ok((done, get)) => {
                    any |= done;
                    download |= get;
                }
                Err(e) => eprintln!("[plex] {e}"),
            },
            Err(PlexError::Ended) => {
                any = true;
                if let Err(e) = session_ended(db, &a) {
                    eprintln!("[plex] {e}");
                }
            }
            // Plex doesn't answer: nothing to tell, the next round tries again.
            Err(PlexError::NotFound) => eprintln!("[plex] the watchlist is not where it was"),
            Err(PlexError::Other(e)) => eprintln!("[plex] {e}"),
        }
        if any {
            changed();
        }
    }
    download
}

fn session_ended(db: &Db, a: &Account) -> Result<(), String> {
    let n = db
        .conn()?
        .execute("UPDATE plex_accounts SET token = '' WHERE user_id = ?1 AND token = ?2", params![a.user_id, a.token])
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Ok(());
    }
    crate::notices::leave(db, a.user_id, "plex_ended", "Plex", &json!({}))
}

/// Starts looking at the lists every few minutes, window open or not.
pub fn start(app: tauri::AppHandle, db: Db, queue: crate::downloads::SharedQueue) {
    tauri::async_runtime::spawn(async move {
        loop {
            if round(&db).await {
                let window = app.get_webview_window("main").filter(|w| w.is_visible().unwrap_or(false));
                crate::commands::trigger_watchlist_auto_downloads(db.clone(), queue.clone(), window).await;
            }
            // A long first list goes on at once, without the wait.
            let more = db
                .conn()
                .and_then(|c| {
                    c.query_row(
                        "SELECT EXISTS(SELECT 1 FROM plex_titles t JOIN plex_accounts a USING (user_id)
                         WHERE t.state = 'found' AND t.tries = 0 AND a.token <> '')",
                        [],
                        |r| r.get::<_, bool>(0),
                    )
                    .map_err(|e| e.to_string())
                })
                .unwrap_or(false);
            let wait = if more { Duration::from_secs(5) } else { CHECK_EVERY };
            let _ = tokio::time::timeout(wait, WAKE.notified()).await;
        }
    });
}

// ── Tauri commands (the web twins are in web/handlers.rs) ───────────────────

#[tauri::command]
pub fn get_plex_account(db: tauri::State<'_, Db>) -> Result<PlexStatus, String> {
    Ok(status(&db, 0)?)
}

#[tauri::command]
pub async fn start_plex_login(db: tauri::State<'_, Db>) -> Result<PlexLogin, String> {
    Ok(start_login(&db, 0).await?)
}

#[tauri::command]
pub async fn poll_plex_login(db: tauri::State<'_, Db>) -> Result<String, String> {
    Ok(poll_login(&db, 0).await?.to_string())
}

#[tauri::command]
pub async fn disconnect_plex(db: tauri::State<'_, Db>) -> Result<(), String> {
    Ok(disconnect(&db, 0).await?)
}

#[tauri::command]
pub fn set_plex_options(
    db: tauri::State<'_, Db>,
    mode: String,
    account_id: Option<i64>,
    quality: String,
    auto_download: Option<bool>,
    profile_id: Option<i64>,
) -> Result<PlexStatus, String> {
    Ok(set_options(&db, 0, &mode, account_id, &quality, auto_download, profile_id)?)
}

#[tauri::command]
pub fn list_plex_titles(db: tauri::State<'_, Db>) -> Result<Vec<PlexTitle>, String> {
    Ok(titles(&db, 0)?)
}

#[tauri::command]
pub fn answer_plex_title(db: tauri::State<'_, Db>, id: Option<i64>) -> Result<(), String> {
    Ok(answered(&db, 0, id)?)
}

#[tauri::command]
pub async fn plex_missing_season(db: tauri::State<'_, Db>, tmdb_id: i64) -> Result<Option<i64>, String> {
    Ok(missing_season(&db, tmdb_id).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connect(db: &Db, user_id: i64) -> Account {
        save_account(db, user_id, &format!("p{user_id}"), "ana", "tok").expect("account");
        account(db, user_id)
    }

    fn account(db: &Db, user_id: i64) -> Account {
        accounts(db).expect("accounts").into_iter().find(|a| a.user_id == user_id).expect("connected")
    }

    fn entry(key: &str, kind: &'static str) -> Entry {
        Entry { key: key.into(), tmdb_type: kind, title: format!("t-{key}"), year: Some(2024) }
    }

    /// As `identify` leaves it.
    fn identified(db: &Db, key: &str, tmdb_id: Option<i64>, state: &str) {
        db.conn()
            .expect("conn")
            .execute("UPDATE plex_titles SET tmdb_id = ?2, state = ?3 WHERE plex_key = ?1", params![key, tmdb_id, state])
            .expect("update");
    }

    fn file(db: &Db, tmdb_id: i64, kind: &str) {
        db.conn()
            .expect("conn")
            .execute(
                "INSERT INTO media_items (ftp_path, account_id, filename, tmdb_id, tmdb_type) VALUES (hex(randomblob(8)), 1, 'f', ?1, ?2)",
                params![tmdb_id, kind],
            )
            .expect("file");
    }

    #[test]
    fn reads_a_page_and_ignores_what_it_does_not_know() {
        let page = json!({ "MediaContainer": { "totalSize": 40, "Metadata": [
            { "ratingKey": "5d77", "type": "movie", "title": "Dune", "year": 2021 },
            { "ratingKey": "5d78", "type": "show", "title": "The Bear" },
            { "ratingKey": "../user", "type": "movie", "title": "x" },
            { "ratingKey": "5d79", "type": "season", "title": "x" },
        ]}});
        let (entries, brought, total) = parse_page(&page).expect("page");
        assert_eq!((brought, total), (4, 40));
        assert_eq!(
            entries,
            [
                Entry { key: "5d77".into(), tmdb_type: "movie", title: "Dune".into(), year: Some(2021) },
                Entry { key: "5d78".into(), tmdb_type: "tv", title: "The Bear".into(), year: None },
            ]
        );
        assert_eq!(parse_page(&json!({ "MediaContainer": { "totalSize": 0 } })).expect("empty").0, []);
        assert!(parse_page(&json!({ "error": "x" })).is_none(), "another format is not an empty list");
    }

    #[test]
    fn identifies_only_by_id() {
        let with = |ids: Value| parse_guids(&json!({ "MediaContainer": { "Metadata": [{ "Guid": ids }] } }));
        assert_eq!(with(json!([{ "id": "imdb://tt1" }, { "id": "tmdb://438631" }])), (Some(438631), Some("tt1".into())));
        assert_eq!(with(json!([{ "id": "tmdb://0" }])), (None, None));
        assert_eq!(parse_guids(&json!({})), (None, None));
    }

    #[test]
    fn what_was_there_on_connecting_is_apart_and_goes_at_once() {
        let db = Db::in_memory_for_tests();
        let a = connect(&db, 0);
        keep(&db, &a, &[entry("a", "movie"), entry("b", "tv")]).expect("first list");
        let a = account(&db, 0);
        assert!(a.listed);
        assert_eq!(unknown_entries(&db, 0, vec![entry("a", "movie"), entry("c", "movie")]).expect("unknown").len(), 1);
        keep(&db, &a, &[entry("c", "movie")]).expect("news");
        for k in ["a", "b", "c"] {
            identified(&db, k, Some(10), "new");
        }
        let firsts: Vec<(String, bool)> = titles(&db, 0).expect("titles").into_iter().map(|t| (t.title, t.first)).collect();
        assert_eq!(firsts, [("t-c".into(), false), ("t-a".into(), true), ("t-b".into(), true)]);
        answered(&db, 0, None).expect("let them go");
        assert_eq!(titles(&db, 0).expect("titles").len(), 1);
    }

    #[test]
    fn says_what_the_library_has_by_type() {
        let db = Db::in_memory_for_tests();
        let a = connect(&db, 0);
        keep(&db, &a, &[entry("a", "movie"), entry("b", "tv")]).expect("list");
        identified(&db, "a", Some(10), "new");
        identified(&db, "b", Some(10), "new");
        file(&db, 10, "tv");
        let has: Vec<(String, bool)> = titles(&db, 0).expect("titles").into_iter().map(|t| (t.media_type, t.has)).collect();
        assert_eq!(has, [("movie".into(), false), ("tv".into(), true)]);
        // Followed and there: nothing left to offer.
        db.add_watchlist_item(0, 10, "tv", "b", None, None, None, None, None, None, None, None, "all", false, 1).expect("follow");
        assert_eq!(titles(&db, 0).expect("titles").len(), 1);
    }

    #[test]
    fn each_one_has_their_own() {
        let db = Db::in_memory_for_tests();
        let (a, _) = (connect(&db, 0), connect(&db, 7));
        keep(&db, &a, &[entry("a", "movie")]).expect("list");
        identified(&db, "a", None, "new");
        let id = titles(&db, 0).expect("titles")[0].id;
        assert!(titles(&db, 7).expect("titles").is_empty());
        answered(&db, 7, Some(id)).expect("not theirs");
        assert_eq!(titles(&db, 0).expect("titles").len(), 1);
        // Plex ended one session: the other goes on, and signing in again keeps the list.
        session_ended(&db, &a).expect("ended");
        assert!(status(&db, 0).expect("status").ended && !status(&db, 7).expect("status").ended);
        connect(&db, 0);
        assert_eq!(titles(&db, 0).expect("titles").len(), 1);
        // Another Plex account: from scratch.
        save_account(&db, 0, "otra", "eva", "tok2").expect("account");
        assert!(titles(&db, 0).expect("titles").is_empty() && !account(&db, 0).listed);
    }

    #[test]
    fn nothing_is_kept_after_disconnecting_mid_round() {
        let db = Db::in_memory_for_tests();
        let a = connect(&db, 0);
        forget(&db.conn().expect("conn"), 0).expect("forget");
        assert!(!keep(&db, &a, &[entry("a", "movie")]).expect("keep"));
    }

    #[test]
    fn going_back_to_asking_hands_over_what_was_waiting() {
        let db = Db::in_memory_for_tests();
        let a = connect(&db, 0);
        keep(&db, &a, &[entry("a", "movie")]).expect("list");
        set_options(&db, 0, "auto", Some(1), "uhd", None, None).expect("auto");
        identified(&db, "a", Some(10), "waiting");
        assert!(titles(&db, 0).expect("titles")[0].waiting);
        set_options(&db, 0, "ask", None, "hd", None, None).expect("ask");
        assert!(!titles(&db, 0).expect("titles")[0].waiting);
        assert!(set_options(&db, 0, "siempre", None, "hd", None, None).is_err());
    }

    #[tokio::test]
    async fn automatic_follows_what_is_there_and_hands_over_what_it_cannot_ask_for() {
        let db = Db::in_memory_for_tests();
        let config: crate::db::AppConfig = serde_json::from_value(json!({
            "ftp_host": "ftp.example", "ftp_port": 21, "ftp_user": "a", "ftp_pass": "b", "ftp_root": "/",
            "tmdb_api_key": "", "default_language": "es", "download_folder": "", "folder_types": "{}",
            "max_concurrent_downloads": 2,
        }))
        .expect("config");
        db.save_config(&config).expect("save config");
        let a = connect(&db, 0);
        keep(&db, &a, &[entry("a", "movie"), entry("b", "movie")]).expect("list");
        set_options(&db, 0, "auto", None, "hd", None, None).expect("auto");
        identified(&db, "a", Some(10), "auto");
        identified(&db, "b", Some(20), "auto");
        file(&db, 10, "movie");
        // No request server connected.
        act_all(&db, &account(&db, 0)).await.expect("act");
        let kinds: Vec<String> = crate::notices::list(&db, 0).expect("list").notices.into_iter().map(|n| n.kind).collect();
        assert_eq!(kinds, ["plex_new", "plex_followed"]);
        assert_eq!(titles(&db, 0).expect("titles").iter().map(|t| t.tmdb_id).collect::<Vec<_>>(), [Some(20)]);
        assert_eq!(db.get_watchlist(0).expect("watchlist").len(), 1);
        assert!(!downloads(&db, 10).expect("downloads"), "off until chosen");
    }

    #[tokio::test]
    async fn automatic_downloads_only_when_chosen_and_the_last_season_of_a_series() {
        let db = Db::in_memory_for_tests();
        let a = connect(&db, 0);
        keep(&db, &a, &[entry("a", "movie"), entry("b", "tv")]).expect("list");
        let st = set_options(&db, 0, "auto", None, "hd", Some(true), Some(2)).expect("auto");
        assert!(st.auto_download);
        // An older client that doesn't send them changes neither.
        let st = set_options(&db, 0, "auto", None, "uhd", None, None).expect("quality");
        assert_eq!((st.auto_download, st.profile_id), (true, Some(2)));
        identified(&db, "a", Some(10), "auto");
        identified(&db, "b", Some(20), "auto");
        file(&db, 10, "movie");
        file(&db, 20, "tv");
        // Followed by hand, without downloading: adding it to the list turns it on.
        db.add_watchlist_item(0, 10, "movie", "A", None, None, None, None, None, None, None, None, "all", false, 1).expect("followed");
        assert_eq!(act_all(&db, &account(&db, 0)).await.expect("act"), (true, true));
        let list = db.get_watchlist(0).expect("watchlist");
        let of = |id: i64| list.iter().find(|w| w.tmdb_id == id).map(|w| (w.scope.as_str(), w.auto_download == 1)).expect("followed");
        assert_eq!(of(10), ("all", true));
        assert_eq!(of(20), ("latest", true));
    }

    #[test]
    fn a_request_is_marked_once_and_keeps_its_profile() {
        let db = Db::in_memory_for_tests();
        let mut a = connect(&db, 0);
        let t = Title {
            id: 1, plex_key: "a".into(), tmdb_type: "tv".into(), title: "A".into(), tmdb_id: Some(10), poster: None, first: false,
            state: "auto".into(),
        };
        download_when_there(&db, &a, &t, 10, 1, 7, Some(1)).expect("off");
        assert!(db.peticion_autodl_list().expect("list").is_empty());
        a.auto_download = true;
        db.set_peticion_autodl(1, 8, 10, "tv", Some(1), "A", 99, true).expect("by hand");
        download_when_there(&db, &a, &t, 10, 1, 7, Some(1)).expect("on");
        download_when_there(&db, &a, &t, 10, 1, 8, Some(1)).expect("kept");
        let marks: Vec<_> = db.peticion_autodl_list().expect("list").iter().map(|m| (m.peticion_id, m.profile_id)).collect();
        assert_eq!(marks, [(7, profile(&db, &a)), (8, 99)]);
    }
}
