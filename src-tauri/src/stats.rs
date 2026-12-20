//! Estadísticas: what this BoxTeam downloaded, and the request server's figures.
//!
//! Downloads are counted from the version that added this on, apart from the
//! queue: clearing the list must not lose them. They stay here; nothing about
//! them is ever sent to the request server.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::db::Db;
use crate::downloads::{DownloadItem, DownloadStatus};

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
CREATE INDEX IF NOT EXISTS download_log_user ON download_log (user_id, done_at);";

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
}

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
    type Known = (Option<String>, Option<i64>, Option<String>, Option<String>, Option<String>);
    let known: Option<Known> = c
        .query_row(
            "SELECT tmdb_type, tmdb_id, COALESCE(tmdb_title, title), media_type, tmdb_genres
             FROM media_items WHERE ftp_path = ?1 AND account_id = ?2",
            params![item.ftp_path, item.account_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (tmdb_type, tmdb_id, title, media_type, genres) = known.unwrap_or_default();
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
        "INSERT INTO download_log (user_id, title_key, title, media_type, genres, bytes, done_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            item.requested_by,
            key,
            title,
            media_type.or(tmdb_type).unwrap_or_default(),
            genres.unwrap_or_else(|| "[]".into()),
            bytes,
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// What this person downloaded, plus what came down by itself.
pub fn downloaded(db: &Db, user_id: i64) -> Result<Vec<Downloaded>, String> {
    let c = db.conn()?;
    let mut stmt = c
        .prepare(
            "SELECT strftime('%Y-%m', done_at, 'unixepoch', 'localtime') AS month, title_key, title, media_type,
                    genres, COUNT(*), SUM(bytes), MAX(id)
             FROM download_log WHERE user_id = ?1 OR user_id IS NULL
             GROUP BY month, title_key ORDER BY month, title_key",
        )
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
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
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
}
