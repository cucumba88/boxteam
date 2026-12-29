//! In-app notices: the bell.
//!
//! Each BoxTeam user (0 = desktop) has their own list. What happens to the
//! requests is asked to each request server once a minute, from the last
//! notice seen; files of followed titles and finished downloads are noticed
//! here. Rows keep facts, never sentences: the frontend writes the text in the
//! user's language.

use std::collections::{BTreeMap, HashMap};
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{Emitter, Manager};

use crate::db::Db;
use crate::downloads::{DownloadItem, DownloadStatus};
use crate::peticiones::{PetError, Who};

/// `user_id` has no foreign key: user 0 (the desktop) has no row anywhere.
pub const TABLES_SQL: &str = "
    CREATE TABLE IF NOT EXISTS notices (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id    INTEGER NOT NULL,
        kind       TEXT    NOT NULL,
        title      TEXT    NOT NULL,
        data       TEXT    NOT NULL DEFAULT '{}',
        -- Where it comes from, when the same thing could arrive twice.
        source     TEXT,
        created_at INTEGER NOT NULL,
        read_at    INTEGER,
        UNIQUE (user_id, source)
    );
    CREATE TABLE IF NOT EXISTS notice_off (
        user_id INTEGER NOT NULL,
        topic   TEXT    NOT NULL,
        PRIMARY KEY (user_id, topic)
    );
    CREATE TABLE IF NOT EXISTS notice_cursors (
        user_id    INTEGER NOT NULL,
        server_url TEXT    NOT NULL,
        username   TEXT    NOT NULL,
        last       INTEGER NOT NULL,
        PRIMARY KEY (user_id, server_url, username)
    );
    CREATE TABLE IF NOT EXISTS followed_titles (
        tmdb_id   INTEGER NOT NULL,
        tmdb_type TEXT    NOT NULL,
        PRIMARY KEY (tmdb_id, tmdb_type)
    );
    CREATE TABLE IF NOT EXISTS followed_seen (
        tmdb_id    INTEGER NOT NULL,
        tmdb_type  TEXT    NOT NULL,
        season     INTEGER NOT NULL,
        episode    INTEGER NOT NULL,
        resolution TEXT    NOT NULL,
        PRIMARY KEY (tmdb_id, tmdb_type, season, episode, resolution)
    );";

/// What each person can switch off, with the kinds it covers.
const TOPICS: [(&str, &[&str]); 7] = [
    (
        "requests",
        &["request_accepted", "request_uploaded", "request_rejected", "request_note", "household_approved", "household_rejected"],
    ),
    ("approvals", &["household_waiting"]),
    ("new_requests", &["request_new"]),
    ("followed", &["followed"]),
    ("downloads", &["download_done"]),
    ("download_errors", &["download_failed"]),
    ("plex", &["plex_new", "plex_followed", "plex_asked", "plex_voted", "plex_waiting", "plex_ended"]),
];

/// What is left of a deleted notice that has a `source`: never shown, only
/// there so the same thing isn't told again.
const DELETED: &str = "deleted";
/// The oldest ones go when a list grows past this.
const KEEP: i64 = 200;
const SHOWN: i64 = 100;
const POLL_EVERY: Duration = Duration::from_secs(60);
/// A server that fails (or is too old to have notices) is left alone a while.
const RETRY_AFTER: Duration = Duration::from_secs(10 * 60);
/// Downloads of one title that end this close together share a notice.
const MERGE_SECS: i64 = 6 * 3600;

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

#[derive(Debug, Serialize, PartialEq)]
pub struct Notice {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub data: Value,
    pub created_at: i64,
    pub read: bool,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct NoticeList {
    pub unread: i64,
    pub notices: Vec<Notice>,
    /// Topics this person switched off.
    pub off: Vec<String>,
}

fn topic_of(kind: &str) -> Option<&'static str> {
    TOPICS.iter().find(|(_, kinds)| kinds.contains(&kind)).map(|(topic, _)| *topic)
}

/// Tells the open windows and browsers to reload their list. Carries nothing:
/// every signed-in browser hears it.
fn changed() {
    tell("notices:changed");
    crate::push::wake();
}

/// An event without content, for every open window and browser.
pub fn tell(event: &str) {
    if let Some(window) = APP.get().and_then(|a| a.get_webview_window("main")) {
        window.emit(event, json!({})).ok();
    }
    crate::ws_broadcast(event, json!({}));
}

/// Leaves one notice for one person, from another slice (plex.rs).
pub fn leave(db: &Db, user_id: i64, kind: &str, title: &str, data: &Value) -> Result<(), String> {
    let added = add(&*db.conn()?, user_id, kind, title, data, None, chrono::Utc::now().timestamp())?;
    if added {
        changed();
    }
    Ok(())
}

/// Like `leave`, for something that can be told only once per `source`.
pub fn leave_from(db: &Db, user_id: i64, kind: &str, title: &str, data: &Value, source: &str) -> Result<(), String> {
    let added = add(&*db.conn()?, user_id, kind, title, data, Some(source), chrono::Utc::now().timestamp())?;
    if added {
        changed();
    }
    Ok(())
}

/// Something to know once in a lifetime, whatever they switched off.
pub fn leave_once(db: &Db, user_id: i64, kind: &str) -> Result<(), String> {
    let n = db
        .conn()?
        .execute(
            "INSERT OR IGNORE INTO notices (user_id, kind, title, data, source, created_at) VALUES (?1, ?2, '', '{}', ?2, ?3)",
            params![user_id, kind, chrono::Utc::now().timestamp()],
        )
        .map_err(|e| e.to_string())?;
    if n > 0 {
        changed();
    }
    Ok(())
}

// ── Storage ──────────────────────────────────────────────────────────────────

/// Leaves a notice unless that topic is off or the same `source` was there.
fn add(c: &Connection, user_id: i64, kind: &str, title: &str, data: &Value, source: Option<&str>, at: i64) -> Result<bool, String> {
    let Some(topic) = topic_of(kind) else { return Ok(false) };
    let n = c
        .execute(
            "INSERT OR IGNORE INTO notices (user_id, kind, title, data, source, created_at)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6
             WHERE NOT EXISTS (SELECT 1 FROM notice_off WHERE user_id = ?1 AND topic = ?7)",
            params![user_id, kind, title, data.to_string(), source, at, topic],
        )
        .map_err(|e| e.to_string())?;
    if n > 0 {
        c.execute(
            "DELETE FROM notices WHERE user_id = ?1
               AND id <= (SELECT id FROM notices WHERE user_id = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)",
            params![user_id, KEEP],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(n > 0)
}

/// Everyone on this install: what is shared (the watchlist) concerns them all.
fn everyone(c: &Connection) -> Result<Vec<i64>, String> {
    let mut stmt = c
        .prepare("SELECT 0 UNION SELECT id FROM web_users WHERE is_active = 1")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

pub fn list(db: &Db, user_id: i64) -> Result<NoticeList, String> {
    let c = db.conn()?;
    let mut stmt = c
        .prepare(
            "SELECT id, kind, title, data, created_at, read_at IS NOT NULL FROM notices
             WHERE user_id = ?1 AND kind <> ?3 ORDER BY created_at DESC, id DESC LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let notices = stmt
        .query_map(params![user_id, SHOWN, DELETED], |r| {
            Ok(Notice {
                id: r.get(0)?,
                kind: r.get(1)?,
                title: r.get(2)?,
                data: serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or_default(),
                created_at: r.get(4)?,
                read: r.get(5)?,
            })
        })
        .and_then(Iterator::collect)
        .map_err(|e| e.to_string())?;
    let unread = c
        .query_row("SELECT COUNT(*) FROM notices WHERE user_id = ?1 AND read_at IS NULL", params![user_id], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let mut stmt =
        c.prepare("SELECT topic FROM notice_off WHERE user_id = ?1 ORDER BY topic").map_err(|e| e.to_string())?;
    let off =
        stmt.query_map(params![user_id], |r| r.get(0)).and_then(Iterator::collect).map_err(|e| e.to_string())?;
    Ok(NoticeList { unread, notices, off })
}

/// Marks one as read, or all of them.
pub fn mark_read(db: &Db, user_id: i64, id: Option<i64>) -> Result<(), String> {
    db.conn()?
        .execute(
            "UPDATE notices SET read_at = ?3 WHERE user_id = ?1 AND read_at IS NULL AND (?2 IS NULL OR id = ?2)",
            params![user_id, id, chrono::Utc::now().timestamp()],
        )
        .map_err(|e| e.to_string())?;
    changed();
    Ok(())
}

/// Deletes one, or all of them up to `up_to`: what arrives while the person
/// confirms stays.
pub fn delete(db: &Db, user_id: i64, id: Option<i64>, up_to: Option<i64>) -> Result<(), String> {
    let which = "user_id = ?1 AND (?2 IS NULL OR id = ?2) AND (?3 IS NULL OR id <= ?3)";
    let mut c = db.conn()?;
    let tx = c.transaction().map_err(|e| e.to_string())?;
    tx.execute(&format!("DELETE FROM notices WHERE {which} AND source IS NULL"), params![user_id, id, up_to])
        .map_err(|e| e.to_string())?;
    tx.execute(
        &format!(
            "UPDATE notices SET kind = ?4, title = '', data = '{{}}', read_at = COALESCE(read_at, ?5)
             WHERE {which} AND source IS NOT NULL"
        ),
        params![user_id, id, up_to, DELETED, chrono::Utc::now().timestamp()],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    drop(c);
    changed();
    Ok(())
}

pub fn set_topic(db: &Db, user_id: i64, topic: &str, enabled: bool) -> Result<(), String> {
    if !TOPICS.iter().any(|(t, _)| *t == topic) {
        return Err("Tipo de aviso no válido.".into());
    }
    let sql = if enabled {
        "DELETE FROM notice_off WHERE user_id = ?1 AND topic = ?2"
    } else {
        "INSERT OR IGNORE INTO notice_off (user_id, topic) VALUES (?1, ?2)"
    };
    db.conn()?.execute(sql, params![user_id, topic]).map_err(|e| e.to_string())?;
    changed();
    Ok(())
}

// ── Downloads ────────────────────────────────────────────────────────────────

/// A download ended, well or badly: whoever started it hears about it, and
/// everyone when it started by itself.
pub fn download_ended(db: &Db, item: &DownloadItem) {
    let kind = match item.status {
        DownloadStatus::Done => "download_done",
        DownloadStatus::Error => "download_failed",
        _ => return,
    };
    let added = db.conn().and_then(|c| {
        let who = item.requested_by.map_or_else(|| everyone(&c), |u| Ok(vec![u]))?;
        let mut any = false;
        for user_id in who {
            any |= add_download(&c, user_id, kind, item, chrono::Utc::now().timestamp())?;
        }
        Ok(any)
    });
    match added {
        Ok(true) => changed(),
        Ok(false) => {}
        Err(e) => eprintln!("[notices] download: {e}"),
    }
}

/// What a download is called in its notice.
pub fn download_title(item: &DownloadItem) -> &str {
    item.media_title.as_deref().filter(|t| !t.trim().is_empty()).unwrap_or(&item.filename)
}

/// A season ends as one notice that counts, not as twenty.
fn add_download(c: &Connection, user_id: i64, kind: &str, item: &DownloadItem, now: i64) -> Result<bool, String> {
    let title = download_title(item);
    let open: Option<(i64, String)> = c
        .query_row(
            "SELECT id, data FROM notices
             WHERE user_id = ?1 AND kind = ?2 AND title = ?3 AND read_at IS NULL AND created_at > ?4
             ORDER BY id DESC LIMIT 1",
            params![user_id, kind, title, now - MERGE_SECS],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some((id, data)) = open {
        let mut data: Value = serde_json::from_str(&data).unwrap_or_default();
        data["count"] = json!(data["count"].as_i64().unwrap_or(1) + 1);
        c.execute("UPDATE notices SET data = ?2, created_at = ?3 WHERE id = ?1", params![id, data.to_string(), now])
            .map_err(|e| e.to_string())?;
        return Ok(true);
    }
    let data = json!({
        "account_id": item.account_id, "ftp_path": item.ftp_path, "filename": item.filename,
        "error": item.error, "count": 1,
    });
    add(c, user_id, kind, title, &data, None, now)
}

// ── Followed titles ──────────────────────────────────────────────────────────

/// One thing a followed title has on the FTP.
struct Have {
    tmdb_id: i64,
    tmdb_type: String,
    title: String,
    poster: Option<String>,
    season: i64,
    episode: i64,
    resolution: String,
    /// The oldest season this person cares about (scope "latest").
    from_season: i64,
}

/// Looks for what followed titles have that wasn't there before. Runs when a
/// title is followed (to note what it already has, which is not news) and
/// after each index pass. Seen things are kept by content and not by file, so
/// moving files or rebuilding the library is not news either.
pub fn followed(db: &Db) {
    match db.conn().and_then(|mut c| scan_followed(&mut c, chrono::Utc::now().timestamp())) {
        Ok(true) => changed(),
        Ok(false) => {}
        Err(e) => eprintln!("[notices] followed titles: {e}"),
    }
}

fn scan_followed(c: &mut Connection, now: i64) -> Result<bool, String> {
    let err = |e: rusqlite::Error| e.to_string();
    let tx = c.transaction().map_err(err)?;
    // No longer followed: following it again starts afresh.
    for table in ["followed_seen", "followed_titles"] {
        tx.execute(
            &format!(
                "DELETE FROM {table} WHERE NOT EXISTS (SELECT 1 FROM watchlist w
                 WHERE w.user_id = 0 AND w.tmdb_id = {table}.tmdb_id AND w.tmdb_type = {table}.tmdb_type)"
            ),
            [],
        )
        .map_err(err)?;
    }
    let fresh: Vec<Have> = {
        // For scope "latest", as the automatic downloads do: the newest season known.
        let mut stmt = tx
            .prepare(&format!(
                "SELECT w.tmdb_id, w.tmdb_type, w.title, w.poster,
                        COALESCE(m.season, -1) AS s, COALESCE(m.episode, -1) AS e, UPPER(COALESCE(m.resolution, '')) AS q,
                        CASE WHEN w.scope = 'latest'
                             THEN MAX(COALESCE(w.latest_season, -1), COALESCE((SELECT MAX(x.season) FROM media_items x
                                  WHERE x.tmdb_id = w.tmdb_id AND x.season IS NOT NULL
                                    AND COALESCE(NULLIF(x.tmdb_type, ''), 'tv') = 'tv'), -1))
                             ELSE -1 END
                 FROM watchlist w JOIN media_items m ON m.tmdb_id = w.tmdb_id AND {}
                 WHERE w.user_id = 0 AND NOT EXISTS (SELECT 1 FROM followed_seen f
                       WHERE f.tmdb_id = w.tmdb_id AND f.tmdb_type = w.tmdb_type AND f.season = COALESCE(m.season, -1)
                         AND f.episode = COALESCE(m.episode, -1) AND f.resolution = UPPER(COALESCE(m.resolution, '')))
                 GROUP BY w.id, s, e, q ORDER BY w.id, s, e",
                crate::db::WATCHLIST_TYPE_MATCH
            ))
            .map_err(err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Have {
                    tmdb_id: r.get(0)?,
                    tmdb_type: r.get(1)?,
                    title: r.get(2)?,
                    poster: r.get(3)?,
                    season: r.get(4)?,
                    episode: r.get(5)?,
                    resolution: r.get(6)?,
                    from_season: r.get(7)?,
                })
            })
            .map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)?
    };

    // One notice per title, season and kind of news.
    /// Title, type, season and whether it is a new version → episodes, resolutions and one of the files.
    type News<'a> = BTreeMap<(i64, String, i64, bool), (Vec<i64>, Vec<String>, &'a Have)>;
    let mut news: News = BTreeMap::new();
    for h in &fresh {
        let known: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM followed_titles WHERE tmdb_id = ?1 AND tmdb_type = ?2)",
                params![h.tmdb_id, h.tmdb_type],
                |r| r.get(0),
            )
            .map_err(err)?;
        // Already there in another resolution before this pass: a new version.
        let version: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM followed_seen
                 WHERE tmdb_id = ?1 AND tmdb_type = ?2 AND season = ?3 AND episode = ?4)",
                params![h.tmdb_id, h.tmdb_type, h.season, h.episode],
                |r| r.get(0),
            )
            .map_err(err)?;
        if known && (h.season < 0 || h.season >= h.from_season) {
            let (episodes, resolutions, _) = news
                .entry((h.tmdb_id, h.tmdb_type.clone(), h.season, version))
                .or_insert_with(|| (Vec::new(), Vec::new(), h));
            if h.episode >= 0 && !episodes.contains(&h.episode) {
                episodes.push(h.episode);
            }
            if !h.resolution.is_empty() && !resolutions.contains(&h.resolution) {
                resolutions.push(h.resolution.clone());
            }
        }
    }
    for h in &fresh {
        tx.execute(
            "INSERT OR IGNORE INTO followed_seen (tmdb_id, tmdb_type, season, episode, resolution) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![h.tmdb_id, h.tmdb_type, h.season, h.episode, h.resolution],
        )
        .map_err(err)?;
    }
    // From now on, whatever any followed title gets is news.
    tx.execute("INSERT OR IGNORE INTO followed_titles SELECT tmdb_id, tmdb_type FROM watchlist WHERE user_id = 0", [])
        .map_err(err)?;

    let users = if news.is_empty() { vec![] } else { everyone(&tx)? };
    let mut any = false;
    for ((tmdb_id, tmdb_type, season, version), (episodes, resolutions, h)) in &news {
        let data = json!({
            "tmdb_id": tmdb_id, "media_type": tmdb_type, "season": (*season >= 0).then_some(season),
            "episodes": episodes, "resolutions": resolutions, "version": version, "poster": h.poster,
        });
        for &user_id in &users {
            any |= add(&tx, user_id, "followed", &h.title, &data, None, now)?;
        }
    }
    tx.commit().map_err(err)?;
    Ok(any)
}

// ── Request servers ──────────────────────────────────────────────────────────

#[derive(Debug, Deserialize)]
pub struct RemoteNotice {
    id: i64,
    kind: String,
    text: Option<String>,
    created_at: i64,
    request_id: i64,
    media_type: String,
    tmdb_id: i64,
    season: Option<i64>,
    title: String,
    poster_path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RemoteNotices {
    last: i64,
    #[serde(default)]
    more: bool,
    notices: Vec<RemoteNotice>,
}

/// Keeps one page of a server's notices and where to go on from.
fn keep_page(c: &mut Connection, who: Who, url: &str, username: &str, page: &RemoteNotices) -> Result<bool, String> {
    let tx = c.transaction().map_err(|e| e.to_string())?;
    let mut any = false;
    for n in &page.notices {
        let data = json!({
            "account_id": who.account_id, "request_id": n.request_id, "media_type": n.media_type, "tmdb_id": n.tmdb_id,
            "season": n.season, "poster": n.poster_path, "text": n.text,
        });
        // Two FTP accounts on the same server tell the same news once.
        let source = format!("{url}#{username}#{}", n.id);
        any |= add(&tx, who.user_id, &format!("request_{}", n.kind), &n.title, &data, Some(&source), n.created_at)?;
        // Whoever asked for it through this account wants to know as well.
        if matches!(n.kind.as_str(), "accepted" | "uploaded" | "rejected" | "note") {
            for user_id in crate::household::askers(&tx, who.user_id, url, n.request_id)? {
                any |= add(&tx, user_id, &format!("request_{}", n.kind), &n.title, &data, Some(&source), n.created_at)?;
            }
        }
    }
    tx.execute(
        "INSERT INTO notice_cursors (user_id, server_url, username, last) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (user_id, server_url, username) DO UPDATE SET last = excluded.last",
        params![who.user_id, url, username, page.last],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(any)
}

/// Asks one server for what's new. The first time only sets the start.
async fn poll_one(db: &Db, who: Who) -> Result<bool, PetError> {
    let st = crate::peticiones::status(db, who).await?;
    let Some(username) = st.username.filter(|_| st.connected) else { return Ok(false) };
    let mut any = false;
    for _ in 0..10 {
        let after: Option<i64> = db
            .conn()
            .and_then(|c| {
                c.query_row(
                    "SELECT last FROM notice_cursors WHERE user_id = ?1 AND server_url = ?2 AND username = ?3",
                    params![who.user_id, st.server_url, username],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())
            })
            .map_err(PetError::Upstream)?;
        let page = crate::peticiones::notices(db, who, after).await?;
        any |= db
            .conn()
            .and_then(|mut c| keep_page(&mut c, who, &st.server_url, &username, &page))
            .map_err(PetError::Upstream)?;
        if !page.more {
            break;
        }
    }
    Ok(any)
}

static WAITING: LazyLock<Mutex<HashMap<Who, Instant>>> = LazyLock::new(Mutex::default);

async fn poll_all(db: &Db) {
    let links = match db.peticiones_links() {
        Ok(l) => l,
        Err(e) => return eprintln!("[notices] {e}"),
    };
    let mut any = false;
    for (user_id, account_id) in links {
        let who = Who { user_id, account_id };
        let waiting = |m: &HashMap<Who, Instant>| m.get(&who).is_some_and(|until| Instant::now() < *until);
        if waiting(&WAITING.lock().unwrap_or_else(|e| e.into_inner())) {
            continue;
        }
        match poll_one(db, who).await {
            Ok(new) => any |= new,
            // Not logged: an old server or one that is off would fill the log.
            Err(_) => {
                WAITING.lock().unwrap_or_else(|e| e.into_inner()).insert(who, Instant::now() + RETRY_AFTER);
            }
        }
    }
    if any {
        changed();
    }
}

/// Starts the once-a-minute round, window open or not.
pub fn start(app: tauri::AppHandle, db: Db) {
    APP.set(app).ok();
    tauri::async_runtime::spawn(async move {
        followed(&db);
        loop {
            poll_all(&db).await;
            tokio::time::sleep(POLL_EVERY).await;
        }
    });
}

// ── Tauri commands (the web twins are in web/handlers.rs) ───────────────────

#[tauri::command]
pub fn get_notices(db: tauri::State<'_, Db>) -> Result<NoticeList, String> {
    list(&db, 0)
}

#[tauri::command]
pub fn mark_notices_read(db: tauri::State<'_, Db>, id: Option<i64>) -> Result<(), String> {
    mark_read(&db, 0, id)
}

#[tauri::command]
pub fn delete_notices(db: tauri::State<'_, Db>, id: Option<i64>, up_to: Option<i64>) -> Result<(), String> {
    delete(&db, 0, id, up_to)
}

#[tauri::command]
pub fn set_notice_topic(db: tauri::State<'_, Db>, topic: String, enabled: bool) -> Result<(), String> {
    set_topic(&db, 0, &topic, enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sql(db: &Db, sql: &str) {
        db.conn().expect("conn").execute_batch(sql).expect("sql");
    }

    fn file(db: &Db, id: i64, kind: &str, season: Option<i64>, episode: Option<i64>, resolution: &str) {
        db.conn()
            .expect("conn")
            .execute(
                "INSERT INTO media_items (ftp_path, account_id, filename, tmdb_id, tmdb_type, season, episode, resolution)
                 VALUES ('/' || hex(randomblob(8)), 1, 'f', ?1, ?2, ?3, ?4, ?5)",
                params![id, kind, season, episode, resolution],
            )
            .expect("file");
    }

    fn follow(db: &Db, id: i64, kind: &str, scope: &str) {
        db.add_watchlist_item(0, id, kind, "The Bear", None, None, None, None, None, None, None, None, scope, false, 1)
            .expect("follow");
        followed(db);
    }

    fn kinds(db: &Db, user: i64) -> Vec<(String, Value)> {
        list(db, user).expect("list").notices.into_iter().map(|n| (n.kind, n.data)).collect()
    }

    fn download(status: DownloadStatus, by: Option<i64>, title: &str) -> DownloadItem {
        let mut item: DownloadItem = serde_json::from_value(json!({
            "id": 1, "ftp_path": "/a.mkv", "filename": "a.mkv", "local_path": "/x/a.mkv", "media_title": title,
            "status": "queued", "bytes_total": 1, "bytes_done": 0, "error": null, "added_at_ms": 0,
            "started_at_ms": null, "completed_at_ms": null,
        }))
        .expect("item");
        item.status = status;
        item.requested_by = by;
        item
    }

    #[test]
    fn followed_titles_tell_what_is_new_and_only_once() {
        let db = Db::in_memory_for_tests();
        file(&db, 10, "tv", Some(1), Some(1), "1080p");
        follow(&db, 10, "tv", "all");
        assert!(kinds(&db, 0).is_empty(), "what it already had is not news");

        file(&db, 10, "tv", Some(1), Some(2), "1080p");
        file(&db, 10, "tv", Some(1), Some(3), "1080p");
        // A film with the same TMDB number is another title.
        file(&db, 10, "movie", None, None, "1080p");
        followed(&db);
        followed(&db);
        let got = kinds(&db, 0);
        assert_eq!(got.len(), 1);
        assert_eq!((&got[0].1["episodes"], &got[0].1["version"]), (&json!([2, 3]), &json!(false)));

        // The library is rebuilt: same content, no news. Then a 4K copy.
        sql(&db, "UPDATE media_items SET ftp_path = ftp_path || 'x'");
        followed(&db);
        assert_eq!(kinds(&db, 0).len(), 1);
        file(&db, 10, "tv", Some(1), Some(2), "2160p");
        followed(&db);
        let got = kinds(&db, 0);
        assert_eq!((got.len(), &got[0].1["version"], &got[0].1["resolutions"]), (2, &json!(true), &json!(["2160P"])));
    }

    #[test]
    fn a_title_followed_before_it_arrives_is_news_when_it_does() {
        let db = Db::in_memory_for_tests();
        follow(&db, 20, "movie", "all");
        file(&db, 20, "movie", None, None, "1080p");
        followed(&db);
        assert_eq!(kinds(&db, 0)[0].1["season"], Value::Null);
    }

    #[test]
    fn scope_latest_ignores_old_seasons() {
        let db = Db::in_memory_for_tests();
        file(&db, 10, "tv", Some(3), Some(1), "1080p");
        follow(&db, 10, "tv", "latest");
        file(&db, 10, "tv", Some(1), Some(1), "1080p");
        followed(&db);
        assert!(kinds(&db, 0).is_empty());
        file(&db, 10, "tv", Some(3), Some(2), "1080p");
        followed(&db);
        assert_eq!(kinds(&db, 0)[0].1["season"], 3);
    }

    #[test]
    fn downloads_reach_whoever_started_them_and_add_up() {
        let db = Db::in_memory_for_tests();
        let user = db.create_web_user("a@example.com", "x", "user").expect("user").id;
        for _ in 0..3 {
            download_ended(&db, &download(DownloadStatus::Done, Some(user), "The Bear"));
        }
        download_ended(&db, &download(DownloadStatus::Paused, Some(user), "The Bear"));
        assert!(kinds(&db, 0).is_empty());
        let got = kinds(&db, user);
        assert_eq!((got.len(), &got[0].1["count"]), (1, &json!(3)));
        // Read: the next one starts a new notice.
        mark_read(&db, user, None).expect("read");
        download_ended(&db, &download(DownloadStatus::Done, Some(user), "The Bear"));
        assert_eq!((kinds(&db, user).len(), list(&db, user).expect("list").unread), (2, 1));
        // Started by itself: for everyone here.
        download_ended(&db, &download(DownloadStatus::Error, None, "Dune"));
        assert_eq!((kinds(&db, 0)[0].0.as_str(), kinds(&db, user)[0].0.as_str()), ("download_failed", "download_failed"));
    }

    #[test]
    fn a_topic_switched_off_leaves_nothing() {
        let db = Db::in_memory_for_tests();
        set_topic(&db, 0, "downloads", false).expect("off");
        assert!(set_topic(&db, 0, "otra", false).is_err());
        download_ended(&db, &download(DownloadStatus::Done, Some(0), "Dune"));
        download_ended(&db, &download(DownloadStatus::Error, Some(0), "Dune"));
        let l = list(&db, 0).expect("list");
        assert_eq!((l.notices.len(), l.off), (1, vec!["downloads".to_string()]));
        set_topic(&db, 0, "downloads", true).expect("on");
        download_ended(&db, &download(DownloadStatus::Done, Some(0), "Dune"));
        assert_eq!(kinds(&db, 0).len(), 2);
    }

    #[test]
    fn nobody_marks_the_notices_of_another() {
        let db = Db::in_memory_for_tests();
        download_ended(&db, &download(DownloadStatus::Done, Some(0), "Dune"));
        let id = list(&db, 0).expect("list").notices[0].id;
        mark_read(&db, 7, Some(id)).expect("nothing to do");
        assert_eq!(list(&db, 0).expect("list").unread, 1);
        mark_read(&db, 0, Some(id)).expect("read");
        assert_eq!(list(&db, 0).expect("list").unread, 0);
    }

    #[test]
    fn deleted_notices_do_not_come_back() {
        let db = Db::in_memory_for_tests();
        for t in ["Dune", "Shogun"] {
            download_ended(&db, &download(DownloadStatus::Done, Some(0), t));
        }
        leave_from(&db, 0, "household_waiting", "Fallout", &json!({}), "household#1").expect("leave");
        let ids: Vec<i64> = list(&db, 0).expect("list").notices.iter().map(|n| n.id).collect();
        delete(&db, 7, Some(ids[0]), None).expect("not theirs");
        assert_eq!(list(&db, 0).expect("list").notices.len(), 3);
        delete(&db, 0, Some(ids[1]), None).expect("one");
        assert_eq!(list(&db, 0).expect("list").unread, 2);
        // One more arrives before they confirm: it stays.
        download_ended(&db, &download(DownloadStatus::Done, Some(0), "Andor"));
        delete(&db, 0, None, Some(ids[0])).expect("all");
        leave_from(&db, 0, "household_waiting", "Fallout", &json!({}), "household#1").expect("again");
        let l = list(&db, 0).expect("list");
        assert_eq!((l.unread, l.notices.len(), l.notices[0].title.as_str()), (1, 1, "Andor"));
    }

    #[test]
    fn a_server_tells_each_thing_once() {
        let db = Db::in_memory_for_tests();
        let page: RemoteNotices = serde_json::from_value(json!({ "last": 9, "notices": [
            { "id": 8, "kind": "accepted", "text": null, "created_at": 5, "request_id": 3, "media_type": "tv",
              "tmdb_id": 10, "season": 2, "title": "The Bear", "poster_path": null },
            { "id": 9, "kind": "del futuro", "text": null, "created_at": 6, "request_id": 3, "media_type": "tv",
              "tmdb_id": 10, "season": 2, "title": "The Bear", "poster_path": null },
        ]}))
        .expect("page");
        for account_id in [1, 1, 2] {
            let mut c = db.conn().expect("conn");
            keep_page(&mut c, Who { user_id: 0, account_id }, "https://p.example", "ana", &page).expect("keep");
        }
        let got = kinds(&db, 0);
        assert_eq!((got.len(), got[0].0.as_str(), &got[0].1["request_id"]), (1, "request_accepted", &json!(3)));
    }

    #[test]
    fn lists_do_not_grow_for_ever() {
        let db = Db::in_memory_for_tests();
        for i in 0..KEEP + 20 {
            download_ended(&db, &download(DownloadStatus::Done, Some(0), &format!("t{i}")));
        }
        let l = list(&db, 0).expect("list");
        assert_eq!((l.unread, l.notices.len() as i64, l.notices[0].title.as_str()), (KEEP, SHOWN, "t219"));
    }
}
