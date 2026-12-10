//! SQLite storage: users, sessions, requests, votes and the status history.
//!
//! One connection behind a mutex. Every query runs inside
//! `tokio::task::spawn_blocking` (see [`Db::call`]) so a slow disk never
//! stalls the async runtime. The load is a handful of group members, so a
//! single connection is plenty.

use std::path::Path;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::error::AppError;

/// Requests in these states still collect votes and block duplicates.
pub const OPEN_STATUSES: [&str; 2] = ["pending", "accepted"];

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct User {
    pub id: i64,
    pub username: String,
    pub role: String,
    pub is_active: bool,
    pub telegram_id: Option<i64>,
    pub disabled_reason: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RequestRow {
    pub id: i64,
    pub media_type: String,
    pub tmdb_id: i64,
    pub season: Option<i64>,
    pub title: String,
    pub year: Option<i64>,
    pub poster_path: Option<String>,
    pub status: String,
    pub reject_reason: Option<String>,
    pub created_by: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub votes: i64,
    pub voted_by_me: bool,
}

/// Metadata for a new request, already checked against TMDB.
#[derive(Debug, Clone)]
pub struct NewRequest {
    pub media_type: String,
    pub tmdb_id: i64,
    pub season: Option<i64>,
    pub title: String,
    pub year: Option<i64>,
    pub poster_path: Option<String>,
}

/// Outcome of "ask for this title": a new request, or a vote on an open one.
#[derive(Debug, Clone, PartialEq)]
pub enum AskOutcome {
    Created(i64),
    Voted(i64),
    AlreadyVoted(i64),
    TooManyOpen,
}

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('owner','admin','user')),
    is_active     INTEGER NOT NULL DEFAULT 1,
    telegram_id   INTEGER UNIQUE,
    -- Why an inactive user is inactive: 'left_group', 'admin' or 'pending_approval'.
    disabled_reason TEXT,
    created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope      TEXT NOT NULL CHECK (scope IN ('app','dashboard')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS requests (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    media_type    TEXT NOT NULL CHECK (media_type IN ('movie','tv')),
    tmdb_id       INTEGER NOT NULL,
    season        INTEGER,
    title         TEXT NOT NULL,
    year          INTEGER,
    poster_path   TEXT,
    status        TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','accepted','uploaded','rejected')),
    reject_reason TEXT,
    created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    telegram_message_id INTEGER
);

-- One open request per title (and season). Closed ones don't block a new ask.
CREATE UNIQUE INDEX IF NOT EXISTS requests_open_unique
    ON requests (media_type, tmdb_id, COALESCE(season, -1))
    WHERE status IN ('pending','accepted');

CREATE TABLE IF NOT EXISTS votes (
    request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (request_id, user_id)
);

CREATE TABLE IF NOT EXISTS request_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    from_status TEXT,
    to_status  TEXT NOT NULL,
    note       TEXT,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
";

fn map_user(r: &rusqlite::Row<'_>) -> rusqlite::Result<User> {
    Ok(User {
        id: r.get(0)?,
        username: r.get(1)?,
        role: r.get(2)?,
        is_active: r.get::<_, i64>(3)? != 0,
        telegram_id: r.get(4)?,
        disabled_reason: r.get(5)?,
        created_at: r.get(6)?,
    })
}

impl Db {
    pub fn open(path: &Path) -> Result<Self, AppError> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)
                .map_err(|e| AppError::internal(format!("create {}: {e}", dir.display())))?;
        }
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Self, AppError> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self, AppError> {
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch(SCHEMA)?;
        Ok(Self { conn: Arc::new(Mutex::new(conn)) })
    }

    /// Run `f` with the connection on the blocking pool.
    pub async fn call<T, F>(&self, f: F) -> Result<T, AppError>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T, AppError> + Send + 'static,
    {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = conn.lock().unwrap_or_else(|e| e.into_inner());
            f(&mut guard)
        })
        .await
        .map_err(|e| AppError::internal(format!("db task: {e}")))?
    }

    /// Synchronous access, for startup code and tests.
    pub fn with<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T, AppError>) -> Result<T, AppError> {
        let mut guard = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut guard)
    }
}

// ── Users ────────────────────────────────────────────────────────────────────

pub fn owner_exists(c: &Connection) -> Result<bool, AppError> {
    let n: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE role = 'owner'", [], |r| r.get(0))?;
    Ok(n > 0)
}

pub fn insert_user(
    c: &Connection,
    username: &str,
    password_hash: &str,
    role: &str,
    is_active: bool,
    telegram_id: Option<i64>,
) -> Result<i64, AppError> {
    let reason = if is_active { None } else { Some("pending_approval") };
    c.execute(
        "INSERT INTO users (username, password_hash, role, is_active, telegram_id, disabled_reason, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![username, password_hash, role, is_active as i64, telegram_id, reason, now()],
    )?;
    Ok(c.last_insert_rowid())
}

pub fn username_taken(c: &Connection, username: &str) -> Result<bool, AppError> {
    let n: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE username = ?1", params![username], |r| r.get(0))?;
    Ok(n > 0)
}

/// Returns the user and the stored bcrypt hash.
pub fn user_with_hash(c: &Connection, username: &str) -> Result<Option<(User, String)>, AppError> {
    Ok(c.query_row(
        "SELECT id, username, role, is_active, telegram_id, disabled_reason, created_at, password_hash FROM users WHERE username = ?1",
        params![username],
        |r| Ok((map_user(r)?, r.get::<_, String>(7)?)),
    )
    .optional()?)
}

pub fn user_by_telegram(c: &Connection, telegram_id: i64) -> Result<Option<User>, AppError> {
    Ok(c.query_row(
        "SELECT id, username, role, is_active, telegram_id, disabled_reason, created_at FROM users WHERE telegram_id = ?1",
        params![telegram_id],
        map_user,
    )
    .optional()?)
}

pub fn set_password(c: &Connection, user_id: i64, password_hash: &str) -> Result<(), AppError> {
    c.execute("UPDATE users SET password_hash = ?1 WHERE id = ?2", params![password_hash, user_id])?;
    revoke_sessions(c, user_id)
}

/// Activate (`reason = None`) or deactivate with a reason; deactivating
/// revokes every session (docs/SECURITY.md §7).
pub fn set_active(c: &Connection, user_id: i64, reason: Option<&str>) -> Result<(), AppError> {
    c.execute(
        "UPDATE users SET is_active = ?1, disabled_reason = ?2 WHERE id = ?3",
        params![reason.is_none() as i64, reason, user_id],
    )?;
    if reason.is_some() {
        revoke_sessions(c, user_id)?;
    }
    Ok(())
}

// ── Sessions ─────────────────────────────────────────────────────────────────

pub fn insert_session(c: &Connection, token_hash: &str, user_id: i64, scope: &str, ttl_secs: i64) -> Result<(), AppError> {
    let t = now();
    c.execute(
        "INSERT INTO sessions (token_hash, user_id, scope, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![token_hash, user_id, scope, t, t + ttl_secs],
    )?;
    Ok(())
}

/// Active user behind a non-expired session of the given scope.
pub fn session_user(c: &Connection, token_hash: &str, scope: &str) -> Result<Option<User>, AppError> {
    Ok(c.query_row(
        "SELECT u.id, u.username, u.role, u.is_active, u.telegram_id, u.disabled_reason, u.created_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?1 AND s.scope = ?2 AND s.expires_at > ?3 AND u.is_active = 1",
        params![token_hash, scope, now()],
        map_user,
    )
    .optional()?)
}

pub fn delete_session(c: &Connection, token_hash: &str) -> Result<(), AppError> {
    c.execute("DELETE FROM sessions WHERE token_hash = ?1", params![token_hash])?;
    Ok(())
}

pub fn revoke_sessions(c: &Connection, user_id: i64) -> Result<(), AppError> {
    c.execute("DELETE FROM sessions WHERE user_id = ?1", params![user_id])?;
    Ok(())
}

pub fn purge_expired_sessions(c: &Connection) -> Result<usize, AppError> {
    Ok(c.execute("DELETE FROM sessions WHERE expires_at <= ?1", params![now()])?)
}

// ── Requests & votes ─────────────────────────────────────────────────────────

const REQUEST_SELECT: &str = "
SELECT r.id, r.media_type, r.tmdb_id, r.season, r.title, r.year, r.poster_path, r.status,
       r.reject_reason, COALESCE(u.username, ''), r.created_at, r.updated_at,
       (SELECT COUNT(*) FROM votes v WHERE v.request_id = r.id),
       EXISTS(SELECT 1 FROM votes v WHERE v.request_id = r.id AND v.user_id = ?1)
FROM requests r LEFT JOIN users u ON u.id = r.created_by";

const REQUEST_ORDER: &str =
    " ORDER BY CASE WHEN r.status IN ('pending','accepted') THEN 0 ELSE 1 END, 13 DESC, r.created_at ASC";

fn map_request(r: &rusqlite::Row<'_>) -> rusqlite::Result<RequestRow> {
    Ok(RequestRow {
        id: r.get(0)?,
        media_type: r.get(1)?,
        tmdb_id: r.get(2)?,
        season: r.get(3)?,
        title: r.get(4)?,
        year: r.get(5)?,
        poster_path: r.get(6)?,
        status: r.get(7)?,
        reject_reason: r.get(8)?,
        created_by: r.get(9)?,
        created_at: r.get(10)?,
        updated_at: r.get(11)?,
        votes: r.get(12)?,
        voted_by_me: r.get::<_, i64>(13)? != 0,
    })
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ListFilter {
    Open,
    All,
    Mine,
}

/// Requests seen by `viewer`, most voted first, then oldest first.
pub fn list_requests(c: &Connection, viewer: i64, filter: ListFilter) -> Result<Vec<RequestRow>, AppError> {
    let where_clause = match filter {
        ListFilter::Open => " WHERE r.status IN ('pending','accepted')",
        ListFilter::All => "",
        ListFilter::Mine => " WHERE EXISTS(SELECT 1 FROM votes v WHERE v.request_id = r.id AND v.user_id = ?1)",
    };
    // Only constant fragments are joined here; every value is a bound parameter.
    let sql = [REQUEST_SELECT, where_clause, REQUEST_ORDER].concat();
    let mut stmt = c.prepare(&sql)?;
    let rows = stmt.query_map(params![viewer], map_request)?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn get_request(c: &Connection, viewer: i64, id: i64) -> Result<Option<RequestRow>, AppError> {
    Ok(c.query_row(&[REQUEST_SELECT, " WHERE r.id = ?2"].concat(), params![viewer, id], map_request)
        .optional()?)
}

fn open_request_id(c: &Connection, media_type: &str, tmdb_id: i64, season: Option<i64>) -> Result<Option<i64>, AppError> {
    Ok(c.query_row(
        "SELECT id FROM requests
         WHERE media_type = ?1 AND tmdb_id = ?2 AND COALESCE(season, -1) = COALESCE(?3, -1)
           AND status IN ('pending','accepted')",
        params![media_type, tmdb_id, season],
        |r| r.get(0),
    )
    .optional()?)
}

/// Open requests this user created that are still open.
pub fn open_created_by(c: &Connection, user_id: i64) -> Result<i64, AppError> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM requests WHERE created_by = ?1 AND status IN ('pending','accepted')",
        params![user_id],
        |r| r.get(0),
    )?)
}

/// Ask for a title: votes on the open request when one exists, otherwise
/// creates it (the creator's vote included). Runs in one transaction so two
/// people asking at once end up on the same request.
pub fn ask(c: &mut Connection, user_id: i64, req: &NewRequest, max_open_per_user: i64) -> Result<AskOutcome, AppError> {
    let tx = c.transaction()?;
    let t = now();
    if let Some(id) = open_request_id(&tx, &req.media_type, req.tmdb_id, req.season)? {
        let inserted = tx.execute(
            "INSERT OR IGNORE INTO votes (request_id, user_id, created_at) VALUES (?1, ?2, ?3)",
            params![id, user_id, t],
        )?;
        tx.commit()?;
        return Ok(if inserted == 0 { AskOutcome::AlreadyVoted(id) } else { AskOutcome::Voted(id) });
    }
    if max_open_per_user > 0 && open_created_by(&tx, user_id)? >= max_open_per_user {
        return Ok(AskOutcome::TooManyOpen);
    }
    tx.execute(
        "INSERT INTO requests (media_type, tmdb_id, season, title, year, poster_path, status, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', ?7, ?8, ?8)",
        params![req.media_type, req.tmdb_id, req.season, req.title, req.year, req.poster_path, user_id, t],
    )?;
    let id = tx.last_insert_rowid();
    tx.execute("INSERT INTO votes (request_id, user_id, created_at) VALUES (?1, ?2, ?3)", params![id, user_id, t])?;
    tx.execute(
        "INSERT INTO request_events (request_id, user_id, from_status, to_status, created_at) VALUES (?1, ?2, NULL, 'pending', ?3)",
        params![id, user_id, t],
    )?;
    tx.commit()?;
    Ok(AskOutcome::Created(id))
}

/// What happened when a vote was withdrawn.
#[derive(Debug, Clone, PartialEq)]
pub enum UnvoteOutcome {
    NotFound,
    NotVoted,
    Removed,
    /// Last vote on a pending request: the request is gone.
    RequestDeleted,
    /// Closed requests keep their votes as history.
    Closed,
}

pub fn unvote(c: &mut Connection, user_id: i64, request_id: i64) -> Result<UnvoteOutcome, AppError> {
    let tx = c.transaction()?;
    let status: Option<String> = tx
        .query_row("SELECT status FROM requests WHERE id = ?1", params![request_id], |r| r.get(0))
        .optional()?;
    let Some(status) = status else { return Ok(UnvoteOutcome::NotFound) };
    if !OPEN_STATUSES.contains(&status.as_str()) {
        return Ok(UnvoteOutcome::Closed);
    }
    let removed = tx.execute(
        "DELETE FROM votes WHERE request_id = ?1 AND user_id = ?2",
        params![request_id, user_id],
    )?;
    if removed == 0 {
        return Ok(UnvoteOutcome::NotVoted);
    }
    let left: i64 = tx.query_row("SELECT COUNT(*) FROM votes WHERE request_id = ?1", params![request_id], |r| r.get(0))?;
    let outcome = if left == 0 && status == "pending" {
        tx.execute("DELETE FROM requests WHERE id = ?1", params![request_id])?;
        UnvoteOutcome::RequestDeleted
    } else {
        UnvoteOutcome::Removed
    };
    tx.commit()?;
    Ok(outcome)
}

// ── Key/value (bot offset etc.) ──────────────────────────────────────────────

pub fn kv_get(c: &Connection, key: &str) -> Result<Option<String>, AppError> {
    Ok(c.query_row("SELECT value FROM kv WHERE key = ?1", params![key], |r| r.get(0)).optional()?)
}

pub fn kv_set(c: &Connection, key: &str, value: &str) -> Result<(), AppError> {
    c.execute(
        "INSERT INTO kv (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db_with_users() -> (Db, i64, i64) {
        let db = Db::open_in_memory().expect("db");
        let (a, b) = db
            .with(|c| Ok((insert_user(c, "ana", "x", "user", true, None)?, insert_user(c, "bea", "x", "user", true, None)?)))
            .expect("users");
        (db, a, b)
    }

    fn movie(id: i64) -> NewRequest {
        NewRequest { media_type: "movie".into(), tmdb_id: id, season: None, title: "Film".into(), year: Some(2024), poster_path: None }
    }

    fn season(id: i64, s: i64) -> NewRequest {
        NewRequest { media_type: "tv".into(), tmdb_id: id, season: Some(s), title: "Show".into(), year: Some(2022), poster_path: None }
    }

    #[test]
    fn duplicate_ask_becomes_a_vote() {
        let (db, ana, bea) = db_with_users();
        db.with(|c| {
            let first = ask(c, ana, &movie(10), 5)?;
            let AskOutcome::Created(id) = first else { panic!("expected created, got {first:?}") };
            assert_eq!(ask(c, bea, &movie(10), 5)?, AskOutcome::Voted(id));
            assert_eq!(ask(c, bea, &movie(10), 5)?, AskOutcome::AlreadyVoted(id));
            let r = get_request(c, ana, id)?.expect("row");
            assert_eq!(r.votes, 2);
            assert!(r.voted_by_me);
            assert_eq!(r.created_by, "ana");
            Ok(())
        })
        .expect("ok");
    }

    #[test]
    fn seasons_and_media_types_are_separate_requests() {
        let (db, ana, _) = db_with_users();
        db.with(|c| {
            assert!(matches!(ask(c, ana, &season(5, 1), 5)?, AskOutcome::Created(_)));
            assert!(matches!(ask(c, ana, &season(5, 2), 5)?, AskOutcome::Created(_)));
            // Same TMDB number as a film is a different title.
            assert!(matches!(ask(c, ana, &movie(5), 5)?, AskOutcome::Created(_)));
            assert_eq!(list_requests(c, ana, ListFilter::Open)?.len(), 3);
            Ok(())
        })
        .expect("ok");
    }

    #[test]
    fn closed_request_does_not_block_a_new_one() {
        let (db, ana, bea) = db_with_users();
        db.with(|c| {
            let AskOutcome::Created(id) = ask(c, ana, &movie(7), 5)? else { panic!() };
            c.execute("UPDATE requests SET status = 'rejected' WHERE id = ?1", params![id])?;
            let again = ask(c, bea, &movie(7), 5)?;
            assert!(matches!(again, AskOutcome::Created(n) if n != id));
            Ok(())
        })
        .expect("ok");
    }

    #[test]
    fn open_limit_counts_only_created_requests() {
        let (db, ana, bea) = db_with_users();
        db.with(|c| {
            assert!(matches!(ask(c, ana, &movie(1), 2)?, AskOutcome::Created(_)));
            assert!(matches!(ask(c, ana, &movie(2), 2)?, AskOutcome::Created(_)));
            assert_eq!(ask(c, ana, &movie(3), 2)?, AskOutcome::TooManyOpen);
            // Voting someone else's request is always allowed.
            let AskOutcome::Created(_) = ask(c, bea, &movie(4), 2)? else { panic!() };
            assert!(matches!(ask(c, ana, &movie(4), 2)?, AskOutcome::Voted(_)));
            Ok(())
        })
        .expect("ok");
    }

    #[test]
    fn last_unvote_deletes_pending_request() {
        let (db, ana, bea) = db_with_users();
        db.with(|c| {
            let AskOutcome::Created(id) = ask(c, ana, &movie(9), 5)? else { panic!() };
            ask(c, bea, &movie(9), 5)?;
            assert_eq!(unvote(c, ana, id)?, UnvoteOutcome::Removed);
            assert_eq!(unvote(c, ana, id)?, UnvoteOutcome::NotVoted);
            assert_eq!(unvote(c, bea, id)?, UnvoteOutcome::RequestDeleted);
            assert!(get_request(c, ana, id)?.is_none());
            assert_eq!(unvote(c, bea, id)?, UnvoteOutcome::NotFound);
            Ok(())
        })
        .expect("ok");
    }

    #[test]
    fn list_orders_open_by_votes() {
        let (db, ana, bea) = db_with_users();
        db.with(|c| {
            let AskOutcome::Created(one) = ask(c, ana, &movie(1), 5)? else { panic!() };
            let AskOutcome::Created(two) = ask(c, ana, &movie(2), 5)? else { panic!() };
            ask(c, bea, &movie(2), 5)?;
            let ids: Vec<i64> = list_requests(c, bea, ListFilter::Open)?.iter().map(|r| r.id).collect();
            assert_eq!(ids, vec![two, one]);
            let mine: Vec<i64> = list_requests(c, bea, ListFilter::Mine)?.iter().map(|r| r.id).collect();
            assert_eq!(mine, vec![two]);
            Ok(())
        })
        .expect("ok");
    }

    #[test]
    fn inactive_users_lose_sessions() {
        let (db, ana, _) = db_with_users();
        db.with(|c| {
            insert_session(c, "h1", ana, "app", 3600)?;
            assert!(session_user(c, "h1", "app")?.is_some());
            assert!(session_user(c, "h1", "dashboard")?.is_none());
            set_active(c, ana, Some("admin"))?;
            assert!(session_user(c, "h1", "app")?.is_none());
            Ok(())
        })
        .expect("ok");
    }
}
