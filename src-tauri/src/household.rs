//! Asking for titles through an admin's request-server account.
//!
//! Whoever an admin gives a user to asks without a Telegram of their own: it
//! goes out in an admin's name, after a yes unless the admin says otherwise.
//! With their own Telegram only when the admin picks that for them. The request server knows nothing about it; who
//! asked for what is kept here.
//!
//! Only looking, asking and withdrawing go through the admin's account.
//! Everything else in `peticiones` (staff actions, statistics, lists, the
//! account itself) still needs one's own.

use std::collections::HashMap;

use rusqlite::{params, OptionalExtension, Row};
use serde::Serialize;
use serde_json::json;

use crate::db::{Db, PeticionesAccount};
use crate::peticiones::{self, AskResult, PetError, Peticion, Who};

/// `user_id` has no foreign key, like the rest of what belongs to a user.
pub const TABLES_SQL: &str = "
    CREATE TABLE IF NOT EXISTS peticion_permissions (
        user_id    INTEGER PRIMARY KEY,
        -- The admin in whose name they ask; 0 = with their own Telegram.
        -- Without a row: an admin asks with their own, anyone else in the
        -- name of the first admin with an account, after a yes.
        granted_by INTEGER NOT NULL,
        approval   INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS household_asks (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id     INTEGER NOT NULL,
        account_id  INTEGER NOT NULL,
        server_url  TEXT    NOT NULL,
        media_type  TEXT    NOT NULL,
        tmdb_id     INTEGER NOT NULL,
        season      INTEGER,
        title       TEXT    NOT NULL,
        year        INTEGER,
        poster_path TEXT,
        quality     TEXT,
        note        TEXT,
        -- 'waiting', 'sending', 'sent' or 'rejected'.
        state       TEXT    NOT NULL,
        reason      TEXT,
        -- Once sent: the admin, the request there, and whether the admin's
        -- vote on it comes from this ask (and not from the admin).
        via_user    INTEGER,
        request_id  INTEGER,
        cast_vote   INTEGER NOT NULL DEFAULT 0,
        created_at  INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS household_asks_title
        ON household_asks (user_id, server_url, media_type, tmdb_id, COALESCE(season, -1));
    -- Whoever already has an account of their own keeps asking with it, also
    -- after that session ends.
    INSERT OR IGNORE INTO peticion_permissions (user_id, granted_by, approval)
        SELECT DISTINCT a.user_id, 0, 1 FROM peticiones_accounts a JOIN web_users u ON u.id = a.user_id;
    -- The app closed halfway: asking twice does no harm.
    UPDATE household_asks SET state = 'waiting' WHERE state = 'sending';";

/// Most asks one person can have waiting for a yes.
const MAX_WAITING: i64 = 30;
/// A no stays in their list this long.
const REJECTED_SHOWN_SECS: i64 = 30 * 86_400;

const SPONSOR_GONE: &str = "La cuenta con la que pides ya no está conectada. Quien te dio permiso tiene que volver a entrar en Ajustes → Cuentas FTP.";

/// Whose account someone asks with.
#[derive(Debug, Clone)]
pub struct Sponsor {
    who: Who,
    pub username: String,
    pub approval: bool,
}

/// How a user asks, as admins see it.
#[derive(Debug, Serialize, PartialEq)]
pub struct Permission {
    pub user_id: i64,
    /// "off" (with their own Telegram), "approval" or "direct".
    pub mode: &'static str,
    /// The admin in whose name they ask; "" when there is none.
    pub granted_by: String,
    /// False when that admin has no account connected: nothing can be asked.
    pub connected: bool,
}

/// One ask waiting for a yes.
#[derive(Debug, Serialize, PartialEq)]
pub struct Waiting {
    pub id: i64,
    pub account_id: i64,
    pub who: String,
    pub media_type: String,
    pub tmdb_id: i64,
    pub season: Option<i64>,
    pub title: String,
    pub year: Option<i64>,
    pub poster_path: Option<String>,
    pub quality: Option<String>,
    pub note: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
struct Ask {
    id: i64,
    user_id: i64,
    account_id: i64,
    media_type: String,
    tmdb_id: i64,
    season: Option<i64>,
    title: String,
    year: Option<i64>,
    poster_path: Option<String>,
    quality: Option<String>,
    note: Option<String>,
    state: String,
    reason: Option<String>,
    request_id: Option<i64>,
    cast_vote: bool,
    created_at: i64,
}

const ASK_COLUMNS: &str = "id, user_id, account_id, media_type, tmdb_id, season, title, year, poster_path, quality, note,
     state, reason, request_id, cast_vote, created_at";

fn ask_row(r: &Row) -> rusqlite::Result<Ask> {
    Ok(Ask {
        id: r.get(0)?,
        user_id: r.get(1)?,
        account_id: r.get(2)?,
        media_type: r.get(3)?,
        tmdb_id: r.get(4)?,
        season: r.get(5)?,
        title: r.get(6)?,
        year: r.get(7)?,
        poster_path: r.get(8)?,
        quality: r.get(9)?,
        note: r.get(10)?,
        state: r.get(11)?,
        reason: r.get(12)?,
        request_id: r.get(13)?,
        cast_vote: r.get(14)?,
        created_at: r.get(15)?,
    })
}

/// What someone wants, already checked.
pub struct Wanted<'a> {
    pub media_type: &'a str,
    pub tmdb_id: i64,
    pub season: Option<i64>,
    pub quality: Option<String>,
    pub note: Option<String>,
}

impl Wanted<'_> {
    fn is(&self, r: &Peticion) -> bool {
        r.media_type == self.media_type && r.tmdb_id == self.tmdb_id && r.season == self.season
    }
}

fn sql(e: rusqlite::Error) -> String {
    e.to_string()
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// "marta@example.com" → "marta".
fn short(email: &str) -> String {
    email.split('@').next().unwrap_or(email).to_string()
}

fn is_open(status: &str) -> bool {
    matches!(status, "pending" | "accepted")
}

/// Lists and menus with asks in them have to reload.
fn changed() {
    crate::notices::tell("household:changed");
}

// ── Permissions ──────────────────────────────────────────────────────────────

/// How someone asks.
enum Way {
    Own,
    /// In the name of `admin`, or of the first one with an account.
    Through { admin: Option<i64>, approval: bool },
}

fn way(role: &str, row: Option<(i64, bool)>) -> Way {
    match row {
        Some((0, _)) => Way::Own,
        Some((admin, approval)) => Way::Through { admin: Some(admin), approval },
        None if role == "admin" => Way::Own,
        None => Way::Through { admin: None, approval: true },
    }
}

/// The desktop has no users: it always asks with its own account.
fn way_of(db: &Db, user_id: i64) -> Result<Way, String> {
    let found: Option<(String, Option<i64>, Option<bool>)> = db
        .conn()?
        .query_row(
            "SELECT u.role, p.granted_by, p.approval FROM web_users u
             LEFT JOIN peticion_permissions p ON p.user_id = u.id WHERE u.id = ?1 AND u.is_active = 1",
            params![user_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(sql)?;
    Ok(found.map_or(Way::Own, |(role, admin, approval)| way(&role, admin.zip(approval))))
}

/// They ask through an admin, so signing in is not offered to them.
pub fn is_guest(db: &Db, user_id: i64) -> Result<bool, String> {
    Ok(matches!(way_of(db, user_id)?, Way::Through { .. }))
}

/// The admin's account `who` may ask with, or none. Checked on every call, so
/// taking the permission away (or the admin's role) works at once.
pub fn sponsor(db: &Db, who: Who, url: &str) -> Result<Option<Sponsor>, String> {
    let Way::Through { admin, approval } = way_of(db, who.user_id)? else { return Ok(None) };
    for id in admins(db)?.into_iter().filter(|id| admin.is_none_or(|a| a == *id)) {
        let account: Option<PeticionesAccount> =
            db.get_peticiones_account(id, who.account_id)?.filter(|a| a.server_url == url);
        if let Some(a) = account {
            return Ok(Some(Sponsor { who: Who { user_id: id, ..who }, username: a.username, approval }));
        }
    }
    Ok(None)
}

pub fn permissions(db: &Db) -> Result<Vec<Permission>, String> {
    let c = db.conn()?;
    // Admins that can lend their account, in the order `sponsor` tries them.
    let lenders: Vec<(i64, String)> = {
        let mut stmt = c
            .prepare(
                "SELECT id, email FROM web_users u WHERE is_active = 1 AND role = 'admin'
                   AND EXISTS (SELECT 1 FROM peticiones_accounts x WHERE x.user_id = u.id) ORDER BY id",
            )
            .map_err(sql)?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(sql)?;
        rows.collect::<Result<_, _>>().map_err(sql)?
    };
    let mut stmt = c
        .prepare(
            "SELECT u.id, u.role, p.granted_by, p.approval, a.email FROM web_users u
             LEFT JOIN peticion_permissions p ON p.user_id = u.id
             LEFT JOIN web_users a ON a.id = p.granted_by ORDER BY u.id",
        )
        .map_err(sql)?;
    let rows = stmt
        .query_map([], |r| {
            let row = r.get::<_, Option<i64>>(2)?.zip(r.get::<_, Option<bool>>(3)?);
            let (mode, granted_by, connected) = match way(&r.get::<_, String>(1)?, row) {
                Way::Own => ("off", String::new(), false),
                Way::Through { admin, approval } => {
                    let lender = lenders.iter().find(|(id, _)| admin.is_none_or(|a| a == *id));
                    let named = r.get::<_, Option<String>>(4)?.or_else(|| lender.map(|(_, email)| email.clone()));
                    (if approval { "approval" } else { "direct" }, named.unwrap_or_default(), lender.is_some())
                }
            };
            Ok(Permission { user_id: r.get(0)?, mode, granted_by, connected })
        })
        .map_err(sql)?;
    rows.collect::<Result<_, _>>().map_err(sql)
}

/// `mode`: "off" (with their own Telegram), or "approval" or "direct": from
/// then on they ask in the name of `admin`.
pub fn set_permission(db: &Db, admin: i64, user_id: i64, mode: &str) -> Result<(), String> {
    let approval = match mode {
        "off" => None,
        "approval" => Some(true),
        "direct" => Some(false),
        _ => return Err("Permiso no válido.".into()),
    };
    if admin == user_id && approval.is_some() {
        return Err("Tú ya pides con tu propia cuenta.".into());
    }
    {
        let mut c = db.conn()?;
        let tx = c.transaction().map_err(sql)?;
        let known: bool = tx
            .query_row("SELECT EXISTS(SELECT 1 FROM web_users WHERE id = ?1)", params![user_id], |r| r.get(0))
            .map_err(sql)?;
        if !known {
            return Err("Ese usuario ya no existe.".into());
        }
        tx.execute(
            "INSERT INTO peticion_permissions (user_id, granted_by, approval) VALUES (?1, ?2, ?3)
             ON CONFLICT (user_id) DO UPDATE SET granted_by = excluded.granted_by, approval = excluded.approval",
            params![user_id, if approval.is_some() { admin } else { 0 }, approval.unwrap_or(true)],
        )
        .map_err(sql)?;
        if approval.is_none() {
            let waiting: Vec<(i64, i64)> = {
                let mut stmt = tx
                    .prepare("SELECT id, account_id FROM household_asks WHERE user_id = ?1 AND state = 'waiting'")
                    .map_err(sql)?;
                let rows = stmt.query_map(params![user_id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(sql)?;
                rows.collect::<Result<_, _>>().map_err(sql)?
            };
            for (id, account_id) in waiting {
                forget(&tx, id, account_id)?;
            }
        }
        tx.commit().map_err(sql)?;
    }
    changed();
    crate::notices::tell("notices:changed");
    Ok(())
}

// ── Storage ──────────────────────────────────────────────────────────────────

fn asks_of(db: &Db, user_id: i64, url: &str) -> Result<Vec<Ask>, String> {
    let c = db.conn()?;
    let mut stmt = c
        .prepare(&format!(
            "SELECT {ASK_COLUMNS} FROM household_asks WHERE user_id = ?1 AND server_url = ?2 ORDER BY id DESC"
        ))
        .map_err(sql)?;
    let rows = stmt.query_map(params![user_id, url], ask_row).map_err(sql)?;
    rows.collect::<Result<_, _>>().map_err(sql)
}

/// Keeps an ask in place of an older one for the same title.
fn keep(db: &Db, who: Who, url: &str, a: &Ask, via: Option<i64>) -> Result<i64, String> {
    let mut c = db.conn()?;
    let tx = c.transaction().map_err(sql)?;
    tx.execute(
        "DELETE FROM household_asks WHERE user_id = ?1 AND server_url = ?2 AND media_type = ?3 AND tmdb_id = ?4 AND season IS ?5",
        params![who.user_id, url, a.media_type, a.tmdb_id, a.season],
    )
    .map_err(sql)?;
    tx.execute(
        "INSERT INTO household_asks (user_id, account_id, server_url, media_type, tmdb_id, season, title, year, poster_path,
                                     quality, note, state, via_user, request_id, cast_vote, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        params![
            who.user_id, who.account_id, url, a.media_type, a.tmdb_id, a.season, a.title, a.year, a.poster_path,
            a.quality, a.note, a.state, via, a.request_id, a.cast_vote, a.created_at
        ],
    )
    .map_err(sql)?;
    let id = tx.last_insert_rowid();
    tx.commit().map_err(sql)?;
    Ok(id)
}

/// Drops a waiting ask with what hangs from it: the admins' notice and the
/// mark to download it by itself.
fn forget(c: &rusqlite::Connection, id: i64, account_id: i64) -> Result<(), String> {
    c.execute("DELETE FROM household_asks WHERE id = ?1", params![id]).map_err(sql)?;
    settle(c, id)?;
    c.execute("DELETE FROM peticion_autodl WHERE account_id = ?1 AND peticion_id = ?2", params![account_id, -id])
        .map_err(sql)?;
    Ok(())
}

/// Nobody has to answer it any more.
fn settle(c: &rusqlite::Connection, id: i64) -> Result<(), String> {
    c.execute("DELETE FROM notices WHERE kind = 'household_waiting' AND source = ?1", params![source(id)])
        .map(|_| ())
        .map_err(sql)
}

fn source(id: i64) -> String {
    format!("household#{id}")
}

// ── Looking and asking ───────────────────────────────────────────────────────

/// One of the admin's calls on behalf of someone else: a session that ended
/// is not theirs to renew.
fn gone(e: PetError) -> PetError {
    match e {
        PetError::NotConnected(_) => PetError::NotConnected(SPONSOR_GONE.to_string()),
        other => other,
    }
}

/// The request as this person sees it: their own ask instead of the admin's
/// vote, and nothing that only staff may read.
fn as_theirs(mut r: Peticion, ask: Option<&Ask>) -> Peticion {
    r.voters = None;
    r.voted_by_me = ask.is_some();
    r.my_quality = ask.and_then(|a| a.quality.clone());
    r.my_note = ask.and_then(|a| a.note.clone());
    r
}

/// An ask the server doesn't have (yet), drawn as a request. Negative ids are
/// never the server's.
fn as_request(a: &Ask, by: &str) -> Peticion {
    let waiting = a.state != "rejected";
    Peticion {
        account_id: a.account_id,
        id: -a.id,
        media_type: a.media_type.clone(),
        tmdb_id: a.tmdb_id,
        season: a.season,
        title: a.title.clone(),
        year: a.year,
        poster_path: a.poster_path.clone(),
        status: if waiting { "pending" } else { "rejected" }.to_string(),
        reject_reason: a.reason.clone(),
        created_by: by.to_string(),
        created_at: a.created_at,
        updated_at: a.created_at,
        votes: 0,
        voted_by_me: true,
        admin_note: None,
        admin_note_at: None,
        uploaded_at: None,
        votes_hd: i64::from(waiting && a.quality.as_deref() == Some("hd")),
        votes_uhd: i64::from(waiting && a.quality.as_deref() == Some("uhd")),
        my_quality: a.quality.clone(),
        my_note: a.note.clone(),
        release_date: None,
        release_state: None,
        platforms: vec![],
        platforms_at: vec![],
        premiere: vec![],
        premiere_at: vec![],
        voters: None,
        waiting,
        asked_for: vec![],
    }
}

fn email_of(db: &Db, user_id: i64) -> Result<String, String> {
    db.conn()?
        .query_row("SELECT email FROM web_users WHERE id = ?1", params![user_id], |r| r.get(0))
        .optional()
        .map(Option::unwrap_or_default)
        .map_err(sql)
}

pub async fn list(db: &Db, who: Who, url: &str, s: &Sponsor, filter: &str, sort: &str) -> Result<Vec<Peticion>, PetError> {
    let theirs = peticiones::fetch_list(db, s.who, "all", sort).await.map_err(gone)?;
    let asks = asks_of(db, who.user_id, url).map_err(PetError::Upstream)?;
    let by = short(&email_of(db, who.user_id).map_err(PetError::Upstream)?);
    let mut out = mix(theirs, &asks, &by, now());
    match filter {
        "open" => out.retain(|r| is_open(&r.status)),
        "mine" => out.retain(|r| r.voted_by_me),
        _ => {}
    }
    Ok(out)
}

/// The server's list with this person's asks in it: what waits goes first.
fn mix(theirs: Vec<Peticion>, asks: &[Ask], by: &str, now: i64) -> Vec<Peticion> {
    let same = |a: &Ask, r: &Peticion| a.media_type == r.media_type && a.tmdb_id == r.tmdb_id && a.season == r.season;
    let waits = |a: &&Ask| matches!(a.state.as_str(), "waiting" | "sending");
    let mut out: Vec<Peticion> = asks
        .iter()
        .filter(waits)
        .map(|a| {
            let mut r = as_request(a, by);
            // Someone in the group asked too: one card, with their votes.
            if let Some(there) = theirs.iter().find(|r| same(a, r) && is_open(&r.status)) {
                r.votes = there.votes;
                r.votes_hd += there.votes_hd;
                r.votes_uhd += there.votes_uhd;
            }
            r
        })
        .collect();
    let rejected: Vec<Peticion> = asks
        .iter()
        .filter(|a| a.state == "rejected" && now - a.created_at < REJECTED_SHOWN_SECS)
        .filter(|a| !theirs.iter().any(|r| same(a, r)))
        .map(|a| as_request(a, by))
        .collect();
    out.extend(
        theirs
            .into_iter()
            .filter(|r| !is_open(&r.status) || !asks.iter().filter(waits).any(|a| same(a, r)))
            .map(|r| {
                let mine = asks.iter().find(|a| a.state == "sent" && a.request_id == Some(r.id));
                as_theirs(r, mine)
            }),
    );
    out.extend(rejected);
    out
}

pub async fn ask(db: &Db, who: Who, url: &str, s: &Sponsor, w: Wanted<'_>) -> Result<AskResult, PetError> {
    let there = peticiones::fetch_list(db, s.who, "all", "votes").await.map_err(gone)?.into_iter().find(|r| w.is(r));
    let asks = asks_of(db, who.user_id, url).map_err(PetError::Upstream)?;
    let before = asks.into_iter().find(|a| a.media_type == w.media_type && a.tmdb_id == w.tmdb_id && a.season == w.season);

    if let (Some(r), Some(a)) = (&there, before.as_ref().filter(|a| a.state == "sent")) {
        if is_open(&r.status) && a.request_id == Some(r.id) {
            // Changing it changes the admin's vote: only when that vote is
            // this ask's, and nobody has to say yes to it.
            if s.approval || !a.cast_vote {
                return Ok(AskResult { outcome: "already_voted".into(), request: as_theirs(r.clone(), Some(a)) });
            }
            return send(db, who, url, s, w, a.title.clone(), a.year, a.poster_path.clone(), Some(r)).await;
        }
    }
    let waiting = before.filter(|a| a.state == "waiting");
    let (title, year, poster) = match (&there, &waiting) {
        (Some(r), _) => (r.title.clone(), r.year, r.poster_path.clone()),
        (_, Some(a)) => (a.title.clone(), a.year, a.poster_path.clone()),
        // Asked to TMDB and not taken from the browser: the admin says yes
        // to a title, and it has to be the one that will be requested.
        _ if s.approval => title_of(db, w.media_type, w.tmdb_id).await?,
        _ => (String::new(), None, None),
    };
    if s.approval {
        return wait(db, who, url, w, title, year, poster, waiting).map_err(PetError::Upstream)?;
    }
    send(db, who, url, s, w, title, year, poster, there.as_ref()).await
}

async fn title_of(db: &Db, media_type: &str, tmdb_id: i64) -> Result<(String, Option<i64>, Option<String>), PetError> {
    let key = db.load_config().map_err(PetError::Upstream)?.tmdb_api_key;
    let t = crate::tmdb::fetch_movie_by_id(&key, tmdb_id, media_type)
        .await
        .map_err(|_| PetError::Upstream("TMDB no responde. Prueba otra vez en un rato.".to_string()))?;
    let year = t.release_date.as_deref().and_then(|d| d.get(..4)).and_then(|y| y.parse().ok());
    Ok((t.title, year, t.poster_path))
}

/// Leaves it for an admin to say yes. `before`: it was already waiting, and
/// only the quality or the note change.
#[allow(clippy::too_many_arguments)]
fn wait(
    db: &Db,
    who: Who,
    url: &str,
    w: Wanted<'_>,
    title: String,
    year: Option<i64>,
    poster_path: Option<String>,
    before: Option<Ask>,
) -> Result<Result<AskResult, PetError>, String> {
    let email = email_of(db, who.user_id)?;
    let by = short(&email);
    let note = w.note.filter(|n| !n.is_empty());
    if let Some(mut a) = before {
        a.quality = w.quality.or(a.quality);
        a.note = note;
        let n = db
            .conn()?
            .execute(
                "UPDATE household_asks SET quality = ?2, note = ?3 WHERE id = ?1 AND state = 'waiting'",
                params![a.id, a.quality, a.note],
            )
            .map_err(sql)?;
        if n == 0 {
            return Ok(Err(PetError::Invalid("Esta petición se acaba de responder. Actualiza la lista.".into())));
        }
        changed();
        return Ok(Ok(AskResult { outcome: "updated".into(), request: as_request(&a, &by) }));
    }
    let waiting: i64 = db
        .conn()?
        .query_row(
            "SELECT COUNT(*) FROM household_asks WHERE user_id = ?1 AND state = 'waiting'",
            params![who.user_id],
            |r| r.get(0),
        )
        .map_err(sql)?;
    if waiting >= MAX_WAITING {
        // «peticiones abiertas»: plex.rs knows these words.
        return Ok(Err(PetError::Invalid(format!(
            "Ya tienes {MAX_WAITING} peticiones abiertas sin aprobar. Espera a que te respondan alguna."
        ))));
    }
    let mut a = Ask {
        id: 0,
        user_id: who.user_id,
        account_id: who.account_id,
        media_type: w.media_type.to_string(),
        tmdb_id: w.tmdb_id,
        season: w.season,
        title,
        year,
        poster_path,
        quality: w.quality,
        note,
        state: "waiting".into(),
        reason: None,
        request_id: None,
        cast_vote: false,
        created_at: now(),
    };
    a.id = keep(db, who, url, &a, None)?;
    let data = json!({
        "account_id": a.account_id, "media_type": a.media_type, "tmdb_id": a.tmdb_id, "season": a.season,
        "poster": a.poster_path, "who": email,
    });
    for admin in admins(db)? {
        crate::notices::leave_from(db, admin, "household_waiting", &a.title, &data, &source(a.id))?;
    }
    changed();
    Ok(Ok(AskResult { outcome: "waiting".into(), request: as_request(&a, &by) }))
}

/// Oldest first.
fn admins(db: &Db) -> Result<Vec<i64>, String> {
    let c = db.conn()?;
    let mut stmt = c.prepare("SELECT id FROM web_users WHERE is_active = 1 AND role = 'admin' ORDER BY id").map_err(sql)?;
    let rows = stmt.query_map([], |r| r.get(0)).map_err(sql)?;
    rows.collect::<Result<_, _>>().map_err(sql)
}

/// Asks with the admin's account and keeps who it was for. `there`: the
/// request, when the server already had it.
#[allow(clippy::too_many_arguments)]
async fn send(
    db: &Db,
    who: Who,
    url: &str,
    s: &Sponsor,
    w: Wanted<'_>,
    title: String,
    year: Option<i64>,
    poster_path: Option<String>,
    there: Option<&Peticion>,
) -> Result<AskResult, PetError> {
    let note = w.note.clone().filter(|n| !n.is_empty());
    let voted = there.filter(|r| r.voted_by_me && is_open(&r.status));
    let was_cast = match voted {
        Some(r) => asks_of(db, who.user_id, url)
            .map_err(PetError::Upstream)?
            .iter()
            .any(|a| a.request_id == Some(r.id) && a.cast_vote),
        None => false,
    };
    let (outcome, request, cast_vote) = match voted {
        // The admin's own vote, or another person's: its quality and its
        // note stay as they are.
        Some(r) if !was_cast => ("voted".to_string(), r.clone(), false),
        _ => {
            let done = peticiones::send_ask(db, s.who, w.media_type, w.tmdb_id, w.season, w.quality.clone(), w.note)
                .await
                .map_err(gone)?;
            let cast = was_cast || done.outcome != "already_voted";
            (done.outcome, done.request, cast)
        }
    };
    let a = Ask {
        id: 0,
        user_id: who.user_id,
        account_id: who.account_id,
        media_type: w.media_type.to_string(),
        tmdb_id: w.tmdb_id,
        season: w.season,
        title: if title.is_empty() { request.title.clone() } else { title },
        year: year.or(request.year),
        poster_path: poster_path.or_else(|| request.poster_path.clone()),
        quality: w.quality,
        note,
        state: "sent".into(),
        reason: None,
        request_id: Some(request.id),
        cast_vote,
        created_at: now(),
    };
    keep(db, who, url, &a, Some(s.who.user_id)).map_err(PetError::Upstream)?;
    changed();
    Ok(AskResult { outcome, request: as_theirs(request, Some(&a)) })
}

/// Takes an ask back: one that waits, or their part in a request.
pub async fn withdraw(db: &Db, who: Who, url: &str, s: &Sponsor, id: i64) -> Result<String, PetError> {
    let not_yours = || PetError::Invalid("Esta petición no es tuya.".to_string());
    let asks = asks_of(db, who.user_id, url).map_err(PetError::Upstream)?;
    if id < 0 {
        let a = asks.iter().find(|a| a.id == -id && matches!(a.state.as_str(), "waiting" | "rejected")).ok_or_else(not_yours)?;
        db.conn().and_then(|c| forget(&c, a.id, a.account_id)).map_err(PetError::Upstream)?;
        changed();
        crate::notices::tell("notices:changed");
        return Ok("request_deleted".into());
    }
    let a = asks.iter().find(|a| a.state == "sent" && a.request_id == Some(id)).ok_or_else(not_yours)?;
    // Someone else here wants it as well: the vote is now theirs.
    let heir: Option<i64> = db
        .conn()
        .and_then(|c| {
            c.query_row(
                "SELECT id FROM household_asks WHERE state = 'sent' AND server_url = ?1 AND request_id = ?2 AND via_user = ?3 AND id <> ?4 LIMIT 1",
                params![url, id, s.who.user_id, a.id],
                |r| r.get(0),
            )
            .optional()
            .map_err(sql)
        })
        .map_err(PetError::Upstream)?;
    let outcome = if a.cast_vote && heir.is_none() {
        peticiones::send_unvote(db, s.who, id).await.map_err(gone)?
    } else {
        "removed".to_string()
    };
    db.conn()
        .and_then(|c| {
            if let Some(heir) = heir.filter(|_| a.cast_vote) {
                c.execute("UPDATE household_asks SET cast_vote = 1 WHERE id = ?1", params![heir]).map_err(sql)?;
            }
            c.execute("DELETE FROM household_asks WHERE id = ?1", params![a.id]).map_err(sql)
        })
        .map_err(PetError::Upstream)?;
    changed();
    Ok(outcome)
}

// ── The admin's side ─────────────────────────────────────────────────────────

/// Says for whom each request of the admin's list was asked.
pub fn name_askers(db: &Db, who: Who, url: &str, requests: &mut [Peticion]) -> Result<(), String> {
    let mut names: HashMap<i64, Vec<String>> = HashMap::new();
    {
        let c = db.conn()?;
        let mut stmt = c
            .prepare(
                "SELECT h.request_id, u.email FROM household_asks h JOIN web_users u ON u.id = h.user_id
                 WHERE h.state = 'sent' AND h.via_user = ?1 AND h.server_url = ?2 ORDER BY h.id",
            )
            .map_err(sql)?;
        let rows = stmt
            .query_map(params![who.user_id, url], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(sql)?;
        for row in rows {
            let (id, email) = row.map_err(sql)?;
            names.entry(id).or_default().push(email);
        }
    }
    for r in requests {
        r.asked_for = names.remove(&r.id).unwrap_or_default();
    }
    Ok(())
}

/// What waits for a yes, oldest first.
pub fn waiting(db: &Db) -> Result<Vec<Waiting>, String> {
    let c = db.conn()?;
    let mut stmt = c
        .prepare(
            "SELECT h.id, h.account_id, u.email, h.media_type, h.tmdb_id, h.season, h.title, h.year, h.poster_path,
                    h.quality, h.note, h.created_at
             FROM household_asks h JOIN web_users u ON u.id = h.user_id WHERE h.state = 'waiting' ORDER BY h.id",
        )
        .map_err(sql)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Waiting {
                id: r.get(0)?,
                account_id: r.get(1)?,
                who: r.get(2)?,
                media_type: r.get(3)?,
                tmdb_id: r.get(4)?,
                season: r.get(5)?,
                title: r.get(6)?,
                year: r.get(7)?,
                poster_path: r.get(8)?,
                quality: r.get(9)?,
                note: r.get(10)?,
                created_at: r.get(11)?,
            })
        })
        .map_err(sql)?;
    rows.collect::<Result<_, _>>().map_err(sql)
}

/// Moves an ask from one state to another; false if it wasn't there any more
/// (another admin was quicker, or it was withdrawn).
fn step(db: &Db, id: i64, from: &str, to: &str) -> Result<bool, String> {
    db.conn()?
        .execute("UPDATE household_asks SET state = ?3 WHERE id = ?1 AND state = ?2", params![id, from, to])
        .map(|n| n == 1)
        .map_err(sql)
}

/// A yes sends it in the name of whoever gave that person the permission; a
/// no keeps the reason for them.
pub async fn answer(db: &Db, id: i64, yes: bool, reason: Option<String>) -> Result<(), PetError> {
    let answered = || PetError::Invalid("Esta petición ya no está pendiente.".to_string());
    if !step(db, id, "waiting", "sending").map_err(PetError::Upstream)? {
        changed();
        return Err(answered());
    }
    let done = if yes { approve(db, id).await } else { reject(db, id, reason).map_err(PetError::Upstream) };
    if done.is_err() {
        step(db, id, "sending", "waiting").map_err(PetError::Upstream)?;
    }
    changed();
    crate::notices::tell("notices:changed");
    done
}

fn by_id(db: &Db, id: i64) -> Result<(Ask, String), String> {
    db.conn()?
        .query_row(
            &format!("SELECT {ASK_COLUMNS}, server_url FROM household_asks WHERE id = ?1"),
            params![id],
            |r| Ok((ask_row(r)?, r.get(16)?)),
        )
        .map_err(sql)
}

async fn approve(db: &Db, id: i64) -> Result<(), PetError> {
    let (a, url) = by_id(db, id).map_err(PetError::Upstream)?;
    let who = Who { user_id: a.user_id, account_id: a.account_id };
    let s = sponsor(db, who, &url).map_err(PetError::Upstream)?.ok_or_else(|| {
        PetError::NotConnected("Quien le dio permiso no tiene su cuenta conectada en Ajustes → Cuentas FTP.".to_string())
    })?;
    let w = Wanted {
        media_type: &a.media_type,
        tmdb_id: a.tmdb_id,
        season: a.season,
        quality: a.quality.clone(),
        note: a.note.clone(),
    };
    let there = peticiones::fetch_list(db, s.who, "all", "votes").await?.into_iter().find(|r| w.is(r));
    let done = send(db, who, &url, &s, w, a.title.clone(), a.year, a.poster_path.clone(), there.as_ref()).await?;
    db.conn()
        .and_then(|c| {
            settle(&c, id)?;
            c.execute(
                "UPDATE OR REPLACE peticion_autodl SET peticion_id = ?3 WHERE account_id = ?1 AND peticion_id = ?2",
                params![a.account_id, -id, done.request.id],
            )
            .map_err(sql)
        })
        .map_err(PetError::Upstream)?;
    tell_asker(db, &a, "household_approved", Some(done.request.id), None).map_err(PetError::Upstream)
}

fn reject(db: &Db, id: i64, reason: Option<String>) -> Result<(), String> {
    let (a, _) = by_id(db, id)?;
    let reason = reason.map(|r| r.trim().chars().take(300).collect::<String>()).filter(|r| !r.is_empty());
    {
        let c = db.conn()?;
        c.execute(
            "UPDATE household_asks SET state = 'rejected', reason = ?2, created_at = ?3 WHERE id = ?1",
            params![id, reason, now()],
        )
        .map_err(sql)?;
        settle(&c, id)?;
        c.execute("DELETE FROM peticion_autodl WHERE account_id = ?1 AND peticion_id = ?2", params![a.account_id, -id])
            .map_err(sql)?;
    }
    tell_asker(db, &a, "household_rejected", Some(-id), reason)
}

fn tell_asker(db: &Db, a: &Ask, kind: &str, request_id: Option<i64>, text: Option<String>) -> Result<(), String> {
    let data = json!({
        "account_id": a.account_id, "request_id": request_id, "media_type": a.media_type, "tmdb_id": a.tmdb_id,
        "season": a.season, "poster": a.poster_path, "text": text,
    });
    crate::notices::leave(db, a.user_id, kind, &a.title, &data)
}

/// Who asked for a request through `via`: what the server tells the admin
/// about it concerns them too.
pub fn askers(c: &rusqlite::Connection, via: i64, url: &str, request_id: i64) -> Result<Vec<i64>, String> {
    let mut stmt = c
        .prepare(
            "SELECT DISTINCT user_id FROM household_asks
             WHERE state = 'sent' AND via_user = ?1 AND server_url = ?2 AND request_id = ?3",
        )
        .map_err(sql)?;
    let rows = stmt.query_map(params![via, url, request_id], |r| r.get(0)).map_err(sql)?;
    rows.collect::<Result<_, _>>().map_err(sql)
}

/// The admin changed a request by hand. The server tells nobody about their
/// own doings, so those who asked through them hear it from here.
pub fn status_changed(db: &Db, via: i64, url: &str, r: &Peticion) {
    if !matches!(r.status.as_str(), "accepted" | "uploaded" | "rejected") {
        return;
    }
    let data = json!({
        "account_id": r.account_id, "request_id": r.id, "media_type": r.media_type, "tmdb_id": r.tmdb_id,
        "season": r.season, "poster": r.poster_path, "text": r.reject_reason,
    });
    let told = db.conn().and_then(|c| askers(&c, via, url, r.id)).and_then(|users| {
        users.into_iter().try_for_each(|u| crate::notices::leave(db, u, &format!("request_{}", r.status), &r.title, &data))
    });
    if let Err(e) = told {
        eprintln!("[peticiones] could not tell who asked: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts::MAIN_ACCOUNT;
    use axum::extract::{Path, State};
    use axum::http::{HeaderMap, StatusCode};
    use axum::routing::{delete, get, post};
    use axum::{Json, Router};
    use serde_json::Value;
    use std::sync::{Arc, Mutex};

    type Shared = Arc<Mutex<Vec<Value>>>;

    fn film(id: i64, tmdb: i64, voted: bool) -> Value {
        json!({ "id": id, "media_type": "movie", "tmdb_id": tmdb, "season": null, "title": format!("Film {tmdb}"),
            "year": 2020, "poster_path": null, "status": "pending", "reject_reason": null, "created_by": "laura",
            "created_at": 1, "updated_at": 1, "votes": 1, "voted_by_me": voted, "my_quality": "uhd", "my_note": "mía",
            "voters": [{ "username": "laura", "quality": "uhd", "note": "mía" }] })
    }

    fn allowed(h: &HeaderMap) -> bool {
        h.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer owner")
    }

    /// A request server that only knows the owner's session.
    async fn server(requests: Shared) -> String {
        async fn list(State(s): State<Shared>, h: HeaderMap) -> (StatusCode, Json<Value>) {
            if !allowed(&h) {
                return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "no" })));
            }
            (StatusCode::OK, Json(json!({ "requests": *s.lock().expect("lock") })))
        }
        async fn ask(State(s): State<Shared>, h: HeaderMap, Json(b): Json<Value>) -> (StatusCode, Json<Value>) {
            assert!(allowed(&h));
            let mut all = s.lock().expect("lock");
            if let Some(r) = all.iter_mut().find(|r| r["tmdb_id"] == b["tmdb_id"]) {
                r["my_quality"] = b["quality"].clone();
                let outcome = if r["voted_by_me"] == true { "updated" } else { "voted" };
                r["voted_by_me"] = json!(true);
                return (StatusCode::OK, Json(json!({ "outcome": outcome, "request": r })));
            }
            let mut r = film(100 + all.len() as i64, b["tmdb_id"].as_i64().expect("id"), true);
            r["my_quality"] = b["quality"].clone();
            all.push(r.clone());
            (StatusCode::OK, Json(json!({ "outcome": "created", "request": r })))
        }
        async fn unvote(State(s): State<Shared>, Path(id): Path<i64>) -> Json<Value> {
            s.lock().expect("lock").retain(|r| r["id"] != id);
            Json(json!({ "outcome": "request_deleted" }))
        }
        async fn status(State(s): State<Shared>, Path(id): Path<i64>, Json(b): Json<Value>) -> Json<Value> {
            let mut all = s.lock().expect("lock");
            let r = all.iter_mut().find(|r| r["id"] == id).expect("request");
            r["status"] = b["status"].clone();
            Json(r.clone())
        }
        let app = Router::new()
            .route("/api/requests", get(list).post(ask))
            .route("/api/requests/{id}/vote", delete(unvote))
            .route("/api/requests/{id}/status", post(status))
            .with_state(requests);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move { axum::serve(listener, app).await.ok() });
        format!("http://{addr}")
    }

    struct Home {
        db: Db,
        there: Shared,
        admin: Who,
        user: Who,
    }

    async fn home(mode: &str, there: Vec<Value>) -> Home {
        let there = Arc::new(Mutex::new(there));
        let url = server(there.clone()).await;
        let db = Db::in_memory_for_tests();
        for (k, v) in [("peticiones_url", url.as_str()), ("ftp_host", "ftp.example"), ("ftp_port", "21"), ("ftp_user", "u"), ("ftp_pass", "p"), ("tmdb_api_key", "")] {
            db.set_config_for_tests(k, v);
        }
        let who = |id| Who { user_id: id, account_id: MAIN_ACCOUNT };
        let admin = who(db.create_web_user("jefe@example.com", "x", "admin").expect("admin").id);
        let user = who(db.create_web_user("marta@example.com", "x", "user").expect("user").id);
        db.upsert_peticiones_account(admin.user_id, MAIN_ACCOUNT, &url, "jefe", "owner", "owner").expect("account");
        set_permission(&db, admin.user_id, user.user_id, mode).expect("permission");
        Home { db, there, admin, user }
    }

    async fn ask(h: &Home, tmdb: i64, quality: &str) -> Result<AskResult, PetError> {
        peticiones::ask(&h.db, h.user, "movie", tmdb, None, Some(quality.into()), None).await
    }

    async fn seen(h: &Home, who: Who) -> Vec<Peticion> {
        peticiones::list(&h.db, who, "all", "votes").await.expect("list")
    }

    fn notices(h: &Home, who: Who) -> Vec<String> {
        crate::notices::list(&h.db, who.user_id).expect("notices").notices.into_iter().map(|n| n.kind).collect()
    }

    #[tokio::test]
    async fn with_their_own_telegram_they_sign_in() {
        let h = home("off", vec![film(1, 10, true)]).await;
        let st = peticiones::status(&h.db, h.user).await.expect("status");
        assert!(!st.connected && st.through.is_none() && !st.guest);
        assert!(matches!(ask(&h, 20, "hd").await, Err(PetError::NotConnected(_))));
        assert!(matches!(peticiones::list(&h.db, h.user, "all", "votes").await, Err(PetError::NotConnected(_))));
    }

    #[tokio::test]
    async fn a_new_user_asks_through_an_admin_without_anyone_choosing_it() {
        let h = home("off", vec![film(1, 10, false)]).await;
        let new = |email: &str, role: &str| Who {
            user_id: h.db.create_web_user(email, "x", role).expect("user").id,
            account_id: MAIN_ACCOUNT,
        };
        let (ana, second) = (new("ana@example.com", "user"), new("otro@example.com", "admin"));
        let st = peticiones::status(&h.db, ana).await.expect("status");
        assert!(st.connected && st.guest);
        assert_eq!(st.through.map(|t| (t.username, t.approval)), Some(("jefe".to_string(), true)));
        assert_eq!(peticiones::ask(&h.db, ana, "movie", 10, None, None, None).await.expect("ask").outcome, "waiting");

        // An admin signs in with their own, and lends nothing without it.
        assert!(!peticiones::status(&h.db, second).await.expect("status").guest);
        let modes: Vec<_> = permissions(&h.db).expect("permissions").into_iter().map(|p| (p.mode, p.granted_by, p.connected)).collect();
        let own = ("off", String::new(), false);
        assert_eq!(modes, [own.clone(), own.clone(), ("approval", "jefe@example.com".to_string(), true), own]);

        // Without any admin's account there is nothing to ask with, nor a sign-in to offer.
        h.db.delete_web_user(h.admin.user_id).expect("delete");
        let st = peticiones::status(&h.db, ana).await.expect("status");
        assert!(!st.connected && st.guest);
    }

    #[tokio::test]
    async fn who_already_had_an_account_keeps_it() {
        let h = home("off", vec![film(1, 10, false)]).await;
        let url = peticiones::status(&h.db, h.admin).await.expect("status").server_url;
        h.db.conn().expect("conn").execute("DELETE FROM peticion_permissions", []).expect("before the update");
        h.db.upsert_peticiones_account(h.user.user_id, MAIN_ACCOUNT, &url, "marta", "user", "hers").expect("account");
        h.db.conn().expect("conn").execute_batch(TABLES_SQL).expect("start");
        let st = peticiones::status(&h.db, h.user).await.expect("status");
        assert!(st.username.as_deref() == Some("marta") && st.through.is_none() && !st.guest);

        // Her session ends: she signs in again, and nothing goes out in the admin's name.
        h.db.conn().expect("conn").execute("DELETE FROM peticiones_accounts WHERE user_id = ?1", params![h.user.user_id]).expect("ended");
        let st = peticiones::status(&h.db, h.user).await.expect("status");
        assert!(!st.connected && !st.guest);
    }

    #[tokio::test]
    async fn direct_asks_go_out_in_the_admins_name() {
        let h = home("direct", vec![film(1, 10, true)]).await;
        let st = peticiones::status(&h.db, h.user).await.expect("status");
        assert_eq!((st.connected, st.role.as_deref()), (true, Some("user")), "never the admin's role");
        assert_eq!(st.through.map(|t| (t.username, t.approval)), Some(("jefe".to_string(), false)));

        // The admin's vote and the staff's view are not theirs.
        let list = seen(&h, h.user).await;
        assert!(!list[0].voted_by_me && list[0].voters.is_none() && list[0].my_note.is_none());

        assert_eq!(ask(&h, 20, "hd").await.expect("ask").outcome, "created");
        assert!(seen(&h, h.user).await[1].voted_by_me);
        let admins = seen(&h, h.admin).await;
        assert_eq!(admins[1].asked_for, ["marta@example.com"]);
        assert!(admins[0].asked_for.is_empty() && admins[0].voters.is_some());

        // Changing their own ask, and taking it back.
        assert_eq!(ask(&h, 20, "uhd").await.expect("change").outcome, "updated");
        let id = seen(&h, h.user).await[1].id;
        assert_eq!(peticiones::unvote(&h.db, h.user, id).await.expect("unvote"), "request_deleted");
        assert_eq!(h.there.lock().expect("lock").len(), 1);
    }

    #[tokio::test]
    async fn a_vote_of_the_admins_own_is_left_alone() {
        let h = home("direct", vec![film(1, 10, true)]).await;
        assert_eq!(ask(&h, 10, "hd").await.expect("ask").outcome, "voted");
        assert_eq!(ask(&h, 10, "hd").await.expect("again").outcome, "already_voted");
        assert_eq!(h.there.lock().expect("lock")[0]["my_quality"], "uhd", "not lowered");
        assert_eq!(peticiones::unvote(&h.db, h.user, 1).await.expect("unvote"), "removed");
        assert_eq!(h.there.lock().expect("lock").len(), 1);
        assert!(matches!(peticiones::unvote(&h.db, h.user, 1).await, Err(PetError::Invalid(_))));
    }

    #[tokio::test]
    async fn with_approval_nothing_leaves_before_the_yes() {
        let h = home("approval", vec![film(1, 10, false)]).await;
        let asked = ask(&h, 10, "hd").await.expect("ask");
        assert_eq!((asked.outcome.as_str(), asked.request.waiting), ("waiting", true));
        assert_eq!(h.there.lock().expect("lock")[0]["voted_by_me"], false);
        assert_eq!(notices(&h, h.admin), ["household_waiting"]);
        // One card for it, and asking again only changes it.
        assert_eq!(seen(&h, h.user).await.len(), 1);
        assert_eq!(ask(&h, 10, "uhd").await.expect("change").outcome, "updated");
        let all = waiting(&h.db).expect("waiting");
        assert_eq!((all.len(), all[0].quality.as_deref(), all[0].who.as_str()), (1, Some("uhd"), "marta@example.com"));

        h.db.set_peticion_autodl(MAIN_ACCOUNT, -all[0].id, 10, "movie", None, "Film", 1, true).expect("mark");
        answer(&h.db, all[0].id, true, None).await.expect("yes");
        assert_eq!(h.there.lock().expect("lock")[0]["my_quality"], "uhd");
        assert!(waiting(&h.db).expect("waiting").is_empty() && notices(&h, h.admin).is_empty());
        assert_eq!(notices(&h, h.user), ["household_approved"]);
        assert_eq!(h.db.peticion_autodl_list().expect("marks")[0].peticion_id, 1);
        assert!(matches!(answer(&h.db, all[0].id, true, None).await, Err(PetError::Invalid(_))), "once");

        // Their note or quality would change without a yes.
        assert_eq!(ask(&h, 10, "hd").await.expect("sent").outcome, "already_voted");
        assert_eq!(h.there.lock().expect("lock")[0]["my_quality"], "uhd");

        // The admin marks it by hand: they hear about it.
        peticiones::set_status(&h.db, h.admin, 1, "uploaded", None).await.expect("status");
        assert_eq!(notices(&h, h.user), ["request_uploaded", "household_approved"]);
    }

    #[tokio::test]
    async fn a_no_says_why_and_can_be_asked_again() {
        let h = home("approval", vec![film(1, 10, false)]).await;
        ask(&h, 10, "hd").await.expect("ask");
        let id = waiting(&h.db).expect("waiting")[0].id;
        answer(&h.db, id, false, Some(" Ya la vimos ".into())).await.expect("no");
        assert_eq!(h.there.lock().expect("lock")[0]["voted_by_me"], false);
        h.there.lock().expect("lock").clear();
        let list = seen(&h, h.user).await;
        assert_eq!((list[0].status.as_str(), list[0].reject_reason.as_deref()), ("rejected", Some("Ya la vimos")));
        h.there.lock().expect("lock").push(film(1, 10, false));
        assert_eq!(ask(&h, 10, "hd").await.expect("again").outcome, "waiting");
    }

    #[tokio::test]
    async fn taking_the_permission_away_works_at_once() {
        let h = home("approval", vec![film(1, 10, false)]).await;
        ask(&h, 10, "hd").await.expect("ask");
        let id = waiting(&h.db).expect("waiting")[0].id;
        set_permission(&h.db, h.admin.user_id, h.user.user_id, "off").expect("off");
        assert!(waiting(&h.db).expect("waiting").is_empty() && notices(&h, h.admin).is_empty());
        assert!(answer(&h.db, id, true, None).await.is_err());
        assert!(matches!(ask(&h, 20, "hd").await, Err(PetError::NotConnected(_))));

        // An admin who stops being one lends nothing.
        set_permission(&h.db, h.admin.user_id, h.user.user_id, "direct").expect("on");
        h.db.update_web_user(h.admin.user_id, None, None, Some("user"), None).expect("role");
        assert!(matches!(ask(&h, 20, "hd").await, Err(PetError::NotConnected(_))));
    }

    #[tokio::test]
    async fn the_admins_account_serves_for_asking_and_nothing_else() {
        let h = home("direct", vec![film(1, 10, true)]).await;
        let refused = |e: PetError| matches!(e, PetError::NotConnected(_));
        assert!(refused(peticiones::set_status(&h.db, h.user, 1, "rejected", None).await.unwrap_err()));
        assert!(refused(peticiones::set_note(&h.db, h.user, 1, "x").await.unwrap_err()));
        assert!(refused(peticiones::profile(&h.db, h.user).await.unwrap_err()));
        assert!(refused(peticiones::set_stats_named(&h.db, h.user, true).await.unwrap_err()));
        assert!(refused(peticiones::telegram_link(&h.db, h.user).await.unwrap_err()));
        assert!(refused(crate::lists::vote(&h.db, h.user, 1, 1, true).await.unwrap_err()));
        assert!(refused(peticiones::notices(&h.db, h.user, None).await.unwrap_err()));
        assert!(seen(&h, h.admin).await[0].voted_by_me, "the admin's session is still there");
    }

    #[tokio::test]
    async fn an_ended_session_is_explained_to_who_borrows_it() {
        let h = home("approval", vec![film(1, 10, false)]).await;
        ask(&h, 10, "hd").await.expect("ask");
        let id = waiting(&h.db).expect("waiting")[0].id;
        let url = peticiones::status(&h.db, h.admin).await.expect("status").server_url;
        h.db.upsert_peticiones_account(h.admin.user_id, MAIN_ACCOUNT, &url, "jefe", "owner", "ended").expect("account");
        assert_eq!(ask(&h, 20, "hd").await.unwrap_err(), PetError::NotConnected(SPONSOR_GONE.into()));
        assert!(answer(&h.db, id, true, None).await.is_err());
        assert_eq!(waiting(&h.db).expect("waiting").len(), 1, "it still waits");
        assert!(!permissions(&h.db).expect("permissions")[1].connected);
    }

    #[tokio::test]
    async fn a_deleted_user_leaves_nothing() {
        let h = home("approval", vec![film(1, 10, false)]).await;
        ask(&h, 10, "hd").await.expect("ask");
        h.db.delete_web_user(h.user.user_id).expect("delete");
        assert_eq!(permissions(&h.db).expect("permissions").len(), 1, "only the admin");
        assert!(waiting(&h.db).expect("waiting").is_empty());
        assert!(notices(&h, h.admin).is_empty());
    }
}
