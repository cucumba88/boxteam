//! Estadísticas: what this BoxTeam downloaded, and the request server's figures.
//!
//! Downloads are counted from the version that added this on, apart from the
//! queue: clearing the list must not lose them. Each request server gets, to
//! add to the group's totals, what was downloaded from its FTP account:
//! title, size, quality, month, weekday and stretch of three hours. The
//! server keeps only sums. Each person is told before the first time, what
//! came before that stays here, and they can switch it off.

use std::collections::HashSet;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::db::Db;
use crate::downloads::{DownloadItem, DownloadStatus};
use crate::peticiones::{self, Who};

/// `user_id` is NULL for what downloaded by itself.
pub const TABLES_SQL: &str = "
CREATE TABLE IF NOT EXISTS download_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER,
    title_key  TEXT NOT NULL,
    title      TEXT NOT NULL,
    media_type TEXT NOT NULL,
    genres     TEXT NOT NULL DEFAULT '[]',
    bytes      INTEGER NOT NULL,
    done_at    INTEGER NOT NULL
);
-- Adding to the group's totals, per person. `told_at`: when they were told.
CREATE TABLE IF NOT EXISTS stats_share (
    user_id INTEGER PRIMARY KEY,
    enabled INTEGER NOT NULL,
    told_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS download_log_user ON download_log (user_id, done_at);";

/// `download_log.share`: still to send, stays here, or sent.
const PENDING: i64 = 0;
const KEPT: i64 = 1;
const SENT: i64 = 2;

/// Columns added after the first version. What was already there was counted
/// under the promise of never sending it, so it stays here.
pub fn migrate(c: &Connection) -> rusqlite::Result<()> {
    let has = c.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('download_log') WHERE name = 'share')", [], |r| r.get(0))?;
    if has {
        return Ok(());
    }
    let tx = c.unchecked_transaction()?;
    tx.execute_batch(&format!(
        "ALTER TABLE download_log ADD COLUMN account_id INTEGER;
         ALTER TABLE download_log ADD COLUMN poster TEXT;
         ALTER TABLE download_log ADD COLUMN uhd INTEGER;
         ALTER TABLE download_log ADD COLUMN batch TEXT;
         ALTER TABLE download_log ADD COLUMN share INTEGER NOT NULL DEFAULT {KEPT};
         UPDATE download_log SET poster = (SELECT m.tmdb_poster FROM media_items m
             WHERE m.tmdb_type || ':' || m.tmdb_id = download_log.title_key AND m.tmdb_poster IS NOT NULL LIMIT 1);"
    ))?;
    tx.commit()
}

/// One title downloaded in one month.
#[derive(Debug, Serialize, PartialEq)]
pub struct Downloaded {
    /// "2026-12", in this computer's time.
    pub month: String,
    /// The same title in two months has the same key.
    pub key: String,
    pub title: String,
    /// "movie", "tv" or "documentary"; "" when it isn't known.
    pub media_type: String,
    pub genres: Vec<i64>,
    pub files: i64,
    pub bytes: i64,
    /// TMDB path or whole address.
    pub poster: Option<String>,
    /// Files known to be 1080p, and 4K.
    pub hd: i64,
    pub uhd: i64,
    /// When the last one ended, in Unix seconds.
    pub last: i64,
    /// One per file: weekday (0 = Monday) × 8 + stretch of three hours.
    pub slots: Vec<i64>,
}

/// Weekday and stretch of `done_at`, in this computer's time.
const SLOT: &str = "(((strftime('%w', done_at, 'unixepoch', 'localtime') + 6) % 7) * 8
    + strftime('%H', done_at, 'unixepoch', 'localtime') / 3)";

/// Counts a download that ended well. Never gets in the way of the download.
pub fn download_ended(db: &Db, item: &DownloadItem) {
    if item.status != DownloadStatus::Done {
        return;
    }
    if let Err(e) = db.conn().and_then(|c| keep(&c, item, chrono::Utc::now().timestamp())) {
        eprintln!("[stats] download: {e}");
    }
}

fn keep(c: &Connection, item: &DownloadItem, now: i64) -> Result<(), String> {
    type Known = (Option<String>, Option<i64>, Option<String>, Option<String>, Option<String>, Option<String>, Option<bool>);
    let known: Option<Known> = c
        .query_row(
            "SELECT tmdb_type, tmdb_id, COALESCE(tmdb_title, title), media_type, tmdb_genres, tmdb_poster,
                    CASE UPPER(resolution) WHEN '2160P' THEN 1 WHEN '1080P' THEN 0 END
             FROM media_items WHERE ftp_path = ?1 AND account_id = ?2",
            params![item.ftp_path, item.account_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (tmdb_type, tmdb_id, title, media_type, genres, poster, uhd) = known.unwrap_or_default();
    let title = title
        .or_else(|| item.media_title.clone())
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| item.filename.clone());
    let key = match (&tmdb_type, tmdb_id) {
        (Some(t), Some(id)) => format!("{t}:{id}"),
        _ => title.to_lowercase(),
    };
    let bytes = i64::try_from(item.bytes_total.max(item.bytes_done)).unwrap_or(0);
    c.execute(
        "INSERT INTO download_log (user_id, title_key, title, media_type, genres, bytes, done_at, account_id, poster, uhd, share)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            item.requested_by,
            key,
            title,
            // Statistics know films and series: classics count as those.
            media_type.map(|t| crate::commands::plain_media_type(&t).to_string()).or(tmdb_type).unwrap_or_default(),
            genres.unwrap_or_else(|| "[]".into()),
            bytes,
            now,
            item.account_id,
            poster,
            uhd,
            PENDING
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// What this person downloaded, plus what came down by itself.
pub fn downloaded(db: &Db, user_id: i64) -> Result<Vec<Downloaded>, String> {
    let c = db.conn()?;
    let mut stmt = c
        .prepare(&format!(
            "SELECT strftime('%Y-%m', done_at, 'unixepoch', 'localtime') AS month, title_key, title, media_type,
                    genres, COUNT(*), SUM(bytes), poster, COUNT(CASE WHEN uhd = 0 THEN 1 END), COUNT(CASE WHEN uhd = 1 THEN 1 END),
                    MAX(done_at), json_group_array({SLOT})
             FROM download_log WHERE user_id = ?1 OR user_id IS NULL
             GROUP BY month, title_key ORDER BY month, title_key"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![user_id], |r| {
            let genres: String = r.get(4)?;
            Ok(Downloaded {
                month: r.get(0)?,
                key: r.get(1)?,
                title: r.get(2)?,
                media_type: r.get(3)?,
                genres: serde_json::from_str(&genres).unwrap_or_default(),
                files: r.get(5)?,
                bytes: r.get(6)?,
                poster: r.get(7)?,
                hd: r.get(8)?,
                uhd: r.get(9)?,
                last: r.get(10)?,
                slots: serde_json::from_str(&r.get::<_, String>(11)?).unwrap_or_default(),
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

// ── The group's totals ──────────────────────────────────────────────────────

const SEND_EVERY: Duration = Duration::from_secs(10 * 60);
/// Time to read the notice and say no before the first time.
const GRACE_SECS: i64 = 3600;
/// Request servers close older months.
const MAX_AGE_SECS: i64 = 60 * 86_400;
const BATCH: i64 = 20;

pub fn start(db: Db) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        loop {
            share_all(&db, chrono::Utc::now().timestamp()).await;
            tokio::time::sleep(SEND_EVERY).await;
        }
    });
}

async fn share_all(db: &Db, now: i64) {
    let people = match db.conn().and_then(|c| connected(&c)) {
        Ok(people) => people,
        Err(e) => return eprintln!("[stats] share: {e}"),
    };
    for who in people {
        if let Err(e) = share(db, who, now).await {
            eprintln!("[stats] share: {e}");
        }
    }
}

/// Who is signed in on a request server, and on which FTP account.
fn connected(c: &Connection) -> Result<Vec<Who>, String> {
    let mut stmt = c
        .prepare("SELECT user_id, account_id FROM peticiones_accounts ORDER BY user_id, account_id")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok(Who { user_id: r.get(0)?, account_id: r.get(1)? }))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

/// Whether they take part and when they were told; nothing until then.
fn told(c: &Connection, user_id: i64) -> Result<Option<(bool, i64)>, String> {
    c.query_row("SELECT enabled, told_at FROM stats_share WHERE user_id = ?1", params![user_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(|e| e.to_string())
}

async fn share(db: &Db, who: Who, now: i64) -> Result<(), String> {
    let known = told(&*db.conn()?, who.user_id)?;
    let Some((enabled, since)) = known else {
        // Nothing to tell while their server doesn't add downloads up.
        if peticiones::adds_downloads(db, who).await? {
            crate::notices::leave_once(db, who.user_id, "stats_share")?;
            set_share(db, who.user_id, true, now)?;
        }
        return Ok(());
    };
    if !enabled || now < since + GRACE_SECS {
        return Ok(());
    }
    loop {
        let Some(batch) = db.conn().and_then(|c| next_batch(&c, who, since, now))? else { return Ok(()) };
        if !peticiones::adds_downloads(db, who).await? {
            return Ok(());
        }
        // Said no meanwhile.
        if !told(&*db.conn()?, who.user_id)?.is_some_and(|(enabled, _)| enabled) {
            return Ok(());
        }
        let state = match peticiones::send_downloads(db, who, batch.body).await {
            Ok(()) => SENT,
            // It will never take this one: don't insist.
            Err(peticiones::PetError::Invalid(e)) => {
                eprintln!("[stats] share refused: {e}");
                KEPT
            }
            // Later, with the same id: it may have got there.
            Err(e) => return Err(e.message().to_string()),
        };
        db.conn()?
            .execute("UPDATE download_log SET share = ?2 WHERE batch = ?1 AND share = ?3", params![batch.id, state, PENDING])
            .map_err(|e| e.to_string())?;
    }
}

struct Batch {
    id: String,
    body: serde_json::Value,
}

/// What goes next: the batch that didn't get an answer, or a new one. What
/// downloaded by itself goes with the first person who takes part.
fn next_batch(c: &Connection, who: Who, since: i64, now: i64) -> Result<Option<Batch>, String> {
    let err = |e: rusqlite::Error| e.to_string();
    let first: Option<i64> = c
        .query_row(
            "SELECT MIN(p.user_id) FROM peticiones_accounts p JOIN stats_share s USING (user_id)
             WHERE p.account_id = ?1 AND s.enabled = 1",
            params![who.account_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    let theirs = if first == Some(who.user_id) { "(user_id = ?1 OR user_id IS NULL)" } else { "user_id = ?1" };
    c.execute(
        &format!("UPDATE download_log SET share = {KEPT} WHERE {theirs} AND account_id = ?2 AND share = {PENDING} AND (done_at < ?3 OR done_at < ?4)"),
        params![who.user_id, who.account_id, since, now - MAX_AGE_SECS],
    )
    .map_err(err)?;
    let open: Option<String> = c
        .query_row(
            &format!("SELECT batch FROM download_log WHERE {theirs} AND account_id = ?2 AND share = {PENDING} AND batch IS NOT NULL LIMIT 1"),
            params![who.user_id, who.account_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let id = match open {
        Some(id) => id,
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            let n = c
                .execute(
                    &format!(
                        "UPDATE download_log SET batch = ?3 WHERE id IN (SELECT id FROM download_log
                         WHERE {theirs} AND account_id = ?2 AND share = {PENDING} ORDER BY id LIMIT {BATCH})"
                    ),
                    params![who.user_id, who.account_id, id],
                )
                .map_err(err)?;
            if n == 0 {
                return Ok(None);
            }
            id
        }
    };

    // What this person already added: the server can't know, so it is said here.
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut periods: HashSet<String> = HashSet::new();
    let month = "strftime('%Y-%m', done_at, 'unixepoch', 'localtime')";
    {
        let mut stmt = c
            .prepare(&format!("SELECT DISTINCT {month}, title_key FROM download_log WHERE {theirs} AND account_id = ?2 AND share = {SENT}"))
            .map_err(err)?;
        let rows = stmt
            .query_map(params![who.user_id, who.account_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(err)?;
        for row in rows {
            let (m, key) = row.map_err(err)?;
            for period in [m[..4].to_string(), m] {
                seen.insert((period.clone(), key.clone()));
                periods.insert(period);
            }
        }
    }
    let mut first_in = Vec::new();
    let mut items = Vec::new();
    let mut stmt = c
        .prepare(&format!("SELECT {month}, {SLOT}, title_key, bytes, uhd FROM download_log WHERE batch = ?1 AND share = {PENDING} ORDER BY id"))
        .map_err(err)?;
    let rows = stmt
        .query_map(params![id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?, r.get::<_, Option<bool>>(4)?))
        })
        .map_err(err)?;
    for row in rows {
        let (m, slot, key, bytes, uhd) = row.map_err(err)?;
        let year = m[..4].to_string();
        // Without a TMDB match the name is the file's: it doesn't leave.
        let title = key
            .split_once(':')
            .filter(|(kind, _)| matches!(*kind, "movie" | "tv"))
            .and_then(|(kind, n)| Some((kind.to_string(), n.parse::<i64>().ok().filter(|n| *n > 0)?)));
        let mut new = |period: &str| {
            if periods.insert(period.to_string()) {
                first_in.push(period.to_string());
            }
            seen.insert((period.to_string(), key.clone())) && title.is_some()
        };
        let (new_month, new_year) = (new(&m), new(&year));
        items.push(serde_json::json!({
            "kind": title.as_ref().map(|t| &t.0), "tmdb_id": title.as_ref().map(|t| t.1), "month": m, "slot": slot,
            "bytes": bytes, "uhd": uhd, "new_month": new_month, "new_year": new_year,
        }));
    }
    Ok(Some(Batch { body: serde_json::json!({ "id": id, "first_in": first_in, "items": items }), id }))
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Share {
    pub enabled: bool,
}

pub fn share_of(db: &Db, user_id: i64) -> Result<Share, String> {
    Ok(Share { enabled: told(&*db.conn()?, user_id)?.is_none_or(|(enabled, _)| enabled) })
}

/// Either way, what they downloaded until now stays here.
pub fn set_share(db: &Db, user_id: i64, enabled: bool, now: i64) -> Result<(), String> {
    let c = db.conn()?;
    c.execute(
        "INSERT INTO stats_share (user_id, enabled, told_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (user_id) DO UPDATE SET enabled = ?2, told_at = CASE WHEN enabled = ?2 THEN told_at ELSE ?3 END",
        params![user_id, enabled, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ── Tauri commands (the web twins are in web/handlers.rs) ───────────────────

#[tauri::command]
pub fn get_download_stats(db: tauri::State<'_, Db>) -> Result<Vec<Downloaded>, String> {
    downloaded(&db, 0)
}

#[tauri::command]
pub async fn get_group_stats(
    db: tauri::State<'_, Db>,
    account_id: Option<i64>,
) -> Result<Option<crate::peticiones::MemberStats>, String> {
    Ok(crate::peticiones::stats(&db, crate::peticiones::Who::new(0, account_id)).await?)
}

#[tauri::command]
pub async fn set_stats_named(db: tauri::State<'_, Db>, account_id: Option<i64>, named: bool) -> Result<(), String> {
    Ok(crate::peticiones::set_stats_named(&db, crate::peticiones::Who::new(0, account_id), named).await?)
}

#[tauri::command]
pub fn get_stats_share(db: tauri::State<'_, Db>) -> Result<Share, String> {
    share_of(&db, 0)
}

#[tauri::command]
pub fn set_stats_share(db: tauri::State<'_, Db>, enabled: bool) -> Result<(), String> {
    set_share(&db, 0, enabled, chrono::Utc::now().timestamp())
}

const MAX_IMAGE: usize = 20 * 1024 * 1024;

/// Desktop only: the browser downloads the image by itself. The person picks
/// where in the system's dialog, so the interface never names a path.
/// False if they cancelled.
#[tauri::command]
pub async fn save_stats_image(app: tauri::AppHandle, name: String, png: Vec<u8>) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") || png.len() > MAX_IMAGE {
        return Err("La imagen no es válida.".into());
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_file_name(name).add_filter("PNG", &["png"]).save_file(move |path| {
        let _ = tx.send(path);
    });
    let Some(path) = rx.await.ok().flatten() else { return Ok(false) };
    let path = path.into_path().map_err(|e| e.to_string())?;
    tokio::fs::write(&path, png).await.map_err(|e| format!("No se ha podido guardar la imagen: {e}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn done(by: Option<i64>, path: &str, bytes: u64) -> DownloadItem {
        serde_json::from_value(serde_json::json!({
            "id": 1, "ftp_path": path, "filename": "f.mkv", "local_path": "/x", "media_title": "Suelta",
            "status": "done", "bytes_total": bytes, "bytes_done": bytes, "error": null, "added_at_ms": 0,
            "started_at_ms": null, "completed_at_ms": null, "requested_by": by,
        }))
        .expect("item")
    }

    fn db() -> Db {
        let db = Db::in_memory_for_tests();
        db.conn()
            .expect("conn")
            .execute_batch(
                "INSERT INTO media_items (ftp_path, account_id, filename, tmdb_type, tmdb_id, tmdb_title, media_type, tmdb_genres) VALUES
                 ('/s1', 1, 'a', 'tv', 5, 'The Bear', 'tv', '[18,35]'), ('/s2', 1, 'b', 'tv', 5, 'The Bear', 'tv', '[18,35]')",
            )
            .expect("media");
        db
    }

    #[test]
    fn counts_by_title_and_keeps_it_per_person() {
        let db = db();
        for item in [done(Some(0), "/s1", 10), done(None, "/s2", 20), done(Some(7), "/otra", 99)] {
            download_ended(&db, &item);
        }
        let mine = downloaded(&db, 0).expect("mine");
        assert_eq!(mine.len(), 1, "{mine:?}");
        assert_eq!((mine[0].title.as_str(), mine[0].files, mine[0].bytes), ("The Bear", 2, 30));
        assert_eq!(mine[0].genres, [18, 35]);
        let theirs = downloaded(&db, 7).expect("theirs");
        assert_eq!(theirs.iter().map(|d| (d.title.as_str(), d.bytes)).collect::<Vec<_>>(), [("Suelta", 99), ("The Bear", 20)]);
    }

    #[test]
    fn only_what_ended_well_counts() {
        let db = db();
        let mut item = done(Some(0), "/s1", 10);
        item.status = DownloadStatus::Error;
        download_ended(&db, &item);
        assert!(downloaded(&db, 0).expect("mine").is_empty());
    }

    const NOW: i64 = 1_796_904_000;

    /// A request server that keeps what it gets and answers with `status`.
    async fn server(adds: bool) -> (String, std::sync::Arc<std::sync::Mutex<(u16, Vec<serde_json::Value>)>>) {
        use axum::{extract::State, http::StatusCode, routing::{get, post}, Json, Router};
        type Got = std::sync::Arc<std::sync::Mutex<(u16, Vec<serde_json::Value>)>>;
        let got: Got = std::sync::Arc::new(std::sync::Mutex::new((204, vec![])));
        let app = Router::new()
            .route("/api/health", get(move || async move {
                Json(serde_json::json!({ "service": "boxteam-peticiones", "stats": true, "download_stats": adds }))
            }))
            .route("/api/stats/downloads", post(|State(got): State<Got>, Json(body): Json<serde_json::Value>| async move {
                let mut g = got.lock().expect("lock");
                g.1.push(body);
                StatusCode::from_u16(g.0).expect("status")
            }))
            .with_state(got.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("addr"));
        tokio::spawn(async move { axum::serve(listener, app).await.expect("serve") });
        (url, got)
    }

    fn signed_in(url: &str) -> Db {
        let db = db();
        for (k, v) in [("peticiones_url", url), ("ftp_host", "ftp.example"), ("ftp_port", "21"), ("ftp_user", "laura"), ("ftp_pass", "clave"), ("tmdb_api_key", "")] {
            db.set_config_for_tests(k, v);
        }
        db.upsert_peticiones_account(0, 1, url, "laura", "user", "t").expect("account");
        db
    }

    fn log(db: &Db, item: DownloadItem, at: i64) {
        keep(&db.conn().expect("conn"), &item, at).expect("keep");
    }

    #[tokio::test]
    async fn adds_to_the_group_only_after_telling() {
        let (url, got) = server(true).await;
        let db = signed_in(&url);
        log(&db, done(Some(0), "/s1", 5), NOW - 10);
        share_all(&db, NOW).await;
        let notices = crate::notices::list(&db, 0).expect("notices").notices;
        assert_eq!(notices.iter().map(|n| n.kind.as_str()).collect::<Vec<_>>(), ["stats_share"]);
        log(&db, done(Some(0), "/s1", 10), NOW + 1);
        log(&db, done(None, "/s2", 20), NOW + 2);
        log(&db, done(Some(0), "/privado", 30), NOW + 3);
        share_all(&db, NOW + GRACE_SECS - 1).await;
        assert!(got.lock().expect("lock").1.is_empty(), "there is time to say no");

        // The server fails: the same batch goes again, whole.
        got.lock().expect("lock").0 = 502;
        share_all(&db, NOW + GRACE_SECS).await;
        got.lock().expect("lock").0 = 204;
        for _ in 0..2 {
            share_all(&db, NOW + GRACE_SECS).await;
        }
        let sent = std::mem::take(&mut got.lock().expect("lock").1);
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0], sent[1]);
        let items = sent[0]["items"].as_array().expect("items");
        let of = |k: &str| items.iter().map(|i| i[k].clone()).collect::<Vec<_>>();
        assert_eq!(of("bytes"), [10, 20, 30], "not what came before telling");
        assert_eq!(of("new_year"), [true, false, false], "a title counts once per person");
        assert_eq!(sent[0]["first_in"].as_array().expect("first").len(), 2);
        // No names: neither the person's nor the file's.
        let text = sent[0].to_string().to_lowercase();
        for private in ["laura", "suelta", "privado", "bear", "f.mkv"] {
            assert!(!text.contains(private), "{private} in {text}");
        }

        log(&db, done(Some(0), "/s1", 40), NOW + 50);
        share_all(&db, NOW + GRACE_SECS).await;
        let sent = std::mem::take(&mut got.lock().expect("lock").1);
        assert_eq!((&sent[0]["first_in"], &sent[0]["items"][0]["new_month"]), (&serde_json::json!([]), &false.into()));
    }

    #[tokio::test]
    async fn switched_off_stays_here_for_good() {
        let (url, got) = server(true).await;
        let db = signed_in(&url);
        share_all(&db, NOW).await;
        assert!(share_of(&db, 0).expect("share").enabled);
        set_share(&db, 0, false, NOW + 10).expect("off");
        log(&db, done(Some(0), "/s1", 10), NOW + 20);
        share_all(&db, NOW + 2 * GRACE_SECS).await;
        set_share(&db, 0, true, NOW + 3 * GRACE_SECS).expect("on");
        share_all(&db, NOW + 5 * GRACE_SECS).await;
        assert!(got.lock().expect("lock").1.is_empty());
        assert_eq!(downloaded(&db, 0).expect("mine").len(), 1, "still in their own");
    }

    #[tokio::test]
    async fn an_older_server_gets_nothing_and_nobody_is_told() {
        let (url, got) = server(false).await;
        let db = signed_in(&url);
        log(&db, done(Some(0), "/s1", 10), NOW);
        share_all(&db, NOW).await;
        share_all(&db, NOW + 2 * GRACE_SECS).await;
        assert!(got.lock().expect("lock").1.is_empty());
        assert!(crate::notices::list(&db, 0).expect("notices").notices.is_empty());
    }

    #[test]
    fn what_the_previous_version_counted_is_never_sent() {
        let c = Connection::open_in_memory().expect("db");
        c.execute_batch(TABLES_SQL).expect("tables");
        c.execute_batch(
            "CREATE TABLE media_items (tmdb_type TEXT, tmdb_id INTEGER, tmdb_poster TEXT);
             INSERT INTO media_items VALUES ('tv', 5, '/p.jpg');
             INSERT INTO download_log (user_id, title_key, title, media_type, bytes, done_at) VALUES (0, 'tv:5', 'X', 'tv', 1, 1);",
        )
        .expect("old");
        for _ in 0..2 {
            migrate(&c).expect("migrate");
        }
        let row: (i64, String) = c.query_row("SELECT share, poster FROM download_log", [], |r| Ok((r.get(0)?, r.get(1)?))).expect("row");
        assert_eq!(row, (KEPT, "/p.jpg".into()));
    }
}
