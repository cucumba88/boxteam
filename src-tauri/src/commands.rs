use std::sync::Arc;
use std::sync::LazyLock;
use std::sync::Mutex;
use tauri::Emitter;
use tauri::Manager;
use tauri::WebviewWindow;

/// Shared HTTP client for Plex / Emby calls. Reused across requests so TLS
/// sessions + DNS + connection pool aren't rebuilt every check. 8 s timeout
/// matches the previous per-call setup; long enough for slow local servers,
/// short enough not to stall the UI when one is offline.
static MEDIA_SERVER_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .expect("Failed to build media-server HTTP client")
});

static TV_CONTENT_HINT_RE: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(
        r"(?ix)
        (?:\b[ST]\d{1,3}[\s._-]*E\d{1,3}\b)
        |(?:\b\d{1,2}x\d{1,3}\b)
        # The keyword must be followed by a number: a bare word is common in
        # movie titles (Season of the Witch, Star Wars Episode IV).
        |(?:\b(?:season|temporada|episode|episodio|cap|cap[ií]tulo)[\s._-]*\d{1,4}\b)
        # Date-stamped daily shows: The Daily Show 2024 11 05
        |(?:\b(?:19|20)\d{2}[\s-](?:0[1-9]|1[0-2])[\s-](?:0[1-9]|[12]\d|3[01])\b)
        ",
    )
    .expect("valid tv content hint regex")
});

static PLEX_IMDB_GUID_RE: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r#"imdb://(tt\d+)"#).expect("valid plex imdb guid regex")
});

const BADGE_CACHE_TTL_SECS: u64 = 300;

#[derive(Debug, Clone)]
pub(crate) struct BadgeCacheEntry {
    checked_at: std::time::Instant,
    check: MediaServerCheck,
}

pub(crate) static BADGE_RESULT_CACHE: LazyLock<Mutex<std::collections::HashMap<String, BadgeCacheEntry>>> =
    LazyLock::new(|| Mutex::new(std::collections::HashMap::new()));

fn emit_index_log(window: &Option<tauri::WebviewWindow>, msg: String) {
    // Warnings and reconnects also go to stdout/stderr so a headless (Docker)
    // install shows why a pass is slow or failing in `docker logs`.
    if msg.starts_with('⚠') || msg.starts_with('↻') || msg.starts_with('✓') {
        eprintln!("[index] {msg}");
    }
    #[cfg(debug_assertions)]
    {
        if let Some(w) = window {
            w.emit("index:log", serde_json::json!({ "msg": msg })).ok();
        }
    }

    #[cfg(not(debug_assertions))]
    {
        let _ = window;
        let _ = msg;
    }
}

fn persist_download_state(
    db: &crate::db::Db,
    queue: &crate::downloads::SharedQueue,
) {
    let snapshot = {
        let queue = queue.lock().unwrap();
        queue.items.clone()
    };
    db.save_download_state(&snapshot).ok();
}

/// Whether a stored audio label ("TrueHD Atmos", "DTS:X", legacy "TRUEHD")
/// satisfies a quality-profile preference ("Atmos", "DTS-X", "TrueHD").
/// Punctuation and case are ignored, and a preference may name one word of a
/// combined label — so "Atmos" matches "TrueHD Atmos" and "EAC3 Atmos" — but
/// "AC3" never matches "EAC3".
pub(crate) fn audio_codec_matches(actual: &str, preferred: &str) -> bool {
    let norm = |s: &str| -> String {
        s.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_lowercase()
    };
    let want = norm(preferred);
    if want.is_empty() {
        return false;
    }
    norm(actual) == want || actual.split_whitespace().any(|w| norm(w) == want)
}

fn persist_upload_state(
    db: &crate::db::Db,
    queue: &crate::uploads::SharedUploadQueue,
) {
    let (snapshot, paused) = {
        let queue = queue.lock().unwrap();
        (queue.items.clone(), queue.paused)
    };
    db.save_upload_state(&snapshot).ok();
    db.save_uploads_paused(paused).ok();
}

pub fn restore_upload_queue(
    db: crate::db::Db,
    queue_state: crate::uploads::SharedUploadQueue,
) {
    let restored = db.load_upload_state().unwrap_or_default();
    let paused = db.load_uploads_paused().unwrap_or(false);
    let queue_mode = db.load_upload_queue_mode().unwrap_or(false);
    queue_state.lock().unwrap().queue_mode = queue_mode;
    if restored.is_empty() && !paused {
        return;
    }
    {
        let mut queue = queue_state.lock().unwrap();
        queue.restore(restored, paused);
    }
    persist_upload_state(&db, &queue_state);
}

pub async fn resume_pending_uploads(
    db: crate::db::Db,
    queue_state: crate::uploads::SharedUploadQueue,
    app: tauri::AppHandle,
) -> Result<(), String> {
    pump_uploads(&db, &queue_state, &upload_events(&app));
    Ok(())
}

/// Personal Telegram notice ("Mis avisos → cuando terminen mis descargas")
/// for the user who queued the download.
async fn notify_download_done(db: &crate::db::Db, item: &crate::downloads::DownloadItem) {
    let Some(user_id) = item.requested_by else { return };
    let Ok(Some(sub)) = db.get_telegram_sub(user_id) else { return };
    if !sub.notify_downloads || sub.telegram_bot_token.is_empty() || sub.telegram_chat_id.is_empty() {
        return;
    }
    let msg = crate::upload_notify::build_download_done(
        item.media_title.as_deref(),
        &item.filename,
        item.bytes_total,
    );
    if let Err(e) = crate::telegram::send_message(&sub.telegram_bot_token, &sub.telegram_chat_id, &msg).await {
        eprintln!("[download] personal Telegram notify (user {user_id}) failed: {e}");
    }
}

pub(crate) fn spawn_download_job_pub(
    db: crate::db::Db,
    queue_state: crate::downloads::SharedQueue,
    window: Option<tauri::WebviewWindow>,
    config: crate::db::AppConfig,
    id: u64,
    ftp_path: String,
    local_path: String,
    semaphore: Arc<tokio::sync::Semaphore>,
    cancel_flag: Arc<std::sync::atomic::AtomicBool>,
) {
    tokio::spawn(async move {
        use std::sync::atomic::Ordering;

        let _permit = match semaphore.acquire().await {
            Ok(p) => p,
            Err(_) => return,
        };

        // A job of the same file that is still stopping (paused and resumed
        // straight away) finishes with the partial file first.
        let file_lock = queue_state.lock().unwrap().file_lock(&local_path);
        let _file = file_lock.lock().await;

        // Cancelled, paused or replaced while waiting: whoever stopped it has
        // already updated the item.
        let replace_existing = {
            let mut queue = queue_state.lock().unwrap();
            if cancel_flag.load(Ordering::SeqCst) || !queue.is_current(id, &cancel_flag) {
                return;
            }
            queue.mark_started(id);
            queue.items.iter().find(|i| i.id == id)
                .is_some_and(|i| i.replace_existing)
        };
        persist_download_state(&db, &queue_state);
        let started_at_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        if let Some(ref w) = window {
            w.emit("download:update", serde_json::json!({
                "id": id,
                "status": "downloading",
                "started_at_ms": started_at_ms,
            })).ok();
        }

        let endpoint = crate::ftp::FtpEndpoint::from_config(&config);
        // Failures since the last new byte. A cut connection is tried again
        // by itself and goes on from the partial file.
        let mut failures = 0usize;
        // A copy already complete on disk ends well without downloading:
        // that isn't one more download for the statistics.
        let had_file = !replace_existing && std::path::Path::new(&local_path).exists();
        let moved = std::sync::atomic::AtomicBool::new(false);
        let result = loop {
            let known_size = queue_state.lock().unwrap().items.iter()
                .find(|i| i.id == id)
                .map_or(0, |i| i.bytes_total);
            // While the server is silent the callback repeats the same numbers
            // just to ask about stopping; those repeats aren't progress events.
            let last_done = std::sync::atomic::AtomicU64::new(u64::MAX);
            let first_done = std::sync::atomic::AtomicU64::new(u64::MAX);
            let advanced = std::sync::atomic::AtomicBool::new(false);
            let result = crate::ftp::download_file(
                &endpoint,
                &ftp_path,
                &local_path,
                replace_existing,
                known_size,
                |done, total| {
                    if cancel_flag.load(Ordering::SeqCst) {
                        return false;
                    }
                    if last_done.swap(done, Ordering::SeqCst) == done {
                        return true;
                    }
                    // The first report of a resumed download is what was
                    // already on disk, not progress.
                    let first = first_done
                        .compare_exchange(u64::MAX, done, Ordering::SeqCst, Ordering::SeqCst)
                        .is_ok();
                    let recovered = !first && !advanced.swap(true, Ordering::SeqCst);
                    moved.fetch_or(!first, Ordering::SeqCst);
                    let mut was_retrying = false;
                    {
                        let mut queue = queue_state.lock().unwrap();
                        if let Some(item) = queue.items.iter_mut().find(|i| i.id == id) {
                            item.bytes_done = done;
                            item.bytes_total = total;
                            if recovered && item.attempt > 0 {
                                item.attempt = 0;
                                was_retrying = true;
                            }
                        }
                    }
                    if let Some(ref w) = window {
                        if was_retrying {
                            w.emit("download:update", serde_json::json!({ "id": id, "attempt": 0 })).ok();
                        }
                        let now_ms = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
                        w.emit("download:progress", serde_json::json!({
                            "id": id,
                            "bytes_done": done,
                            "bytes_total": total,
                            "timestamp_ms": now_ms,
                        })).ok();
                    }
                    true
                },
            ).await;

            let error = match result {
                Err(e) if !cancel_flag.load(Ordering::SeqCst)
                    && crate::ftp::is_transient_download_error(&e) => e,
                other => break other,
            };
            if advanced.load(Ordering::SeqCst) {
                failures = 0;
            }
            let Some(&delay) = crate::downloads::RETRY_DELAYS_SECS.get(failures) else {
                break Err(error);
            };
            failures += 1;
            eprintln!("[download {id}] {error} — retry {failures} in {delay}s");
            {
                let mut queue = queue_state.lock().unwrap();
                if let Some(item) = queue.items.iter_mut().find(|i| i.id == id) {
                    item.attempt = failures as u32;
                }
            }
            if let Some(ref w) = window {
                w.emit("download:update", serde_json::json!({ "id": id, "attempt": failures })).ok();
            }
            let until = std::time::Instant::now() + std::time::Duration::from_secs(delay);
            while std::time::Instant::now() < until && !cancel_flag.load(Ordering::SeqCst) {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            }
            if cancel_flag.load(Ordering::SeqCst) {
                break Err("Cancelled".to_string());
            }
        };

        // Stopped: the item already says cancelled or paused, or belongs to a
        // newer job. A file that got complete anyway still counts as done,
        // unless that newer job is there to find out.
        let current = queue_state.lock().unwrap().is_current(id, &cancel_flag);
        if !current || (result.is_err() && cancel_flag.load(Ordering::SeqCst)) {
            persist_download_state(&db, &queue_state);
            return;
        }

        let completed_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        match result {
            Ok(()) => {
                let finished = {
                    let mut q = queue_state.lock().unwrap();
                    q.mark_done(id);
                    // The replacement is in place; a later retry of a failed
                    // attempt must resume, not throw progress away.
                    if let Some(item) = q.items.iter_mut().find(|i| i.id == id) {
                        item.replace_existing = false;
                    }
                    q.items.iter().find(|i| i.id == id).cloned()
                };
                persist_download_state(&db, &queue_state);
                remove_replaced_copies(&db, &queue_state, id);
                if let Some(item) = finished {
                    if !had_file || moved.load(Ordering::SeqCst) {
                        crate::stats::download_ended(&db, &item);
                    }
                    crate::notices::download_ended(&db, &item);
                    notify_download_done(&db, &item).await;
                }
                if let Some(ref w) = window {
                    w.emit("download:update", serde_json::json!({
                        "id": id,
                        "status": "done",
                        "local_path": local_path,
                        "completed_at_ms": completed_ms,
                    })).ok();
                }
            }
            Err(e) => {
                let failed = {
                    let mut q = queue_state.lock().unwrap();
                    q.mark_error(id, e.clone());
                    q.items.iter().find(|i| i.id == id).cloned()
                };
                persist_download_state(&db, &queue_state);
                if let Some(item) = failed {
                    crate::notices::download_ended(&db, &item);
                }
                if let Some(ref w) = window {
                    w.emit("download:update", serde_json::json!({
                        "id": id,
                        "status": "error",
                        "error": e,
                        "completed_at_ms": completed_ms,
                    })).ok();
                }
            }
        }
    });
}

/// After an improvement has arrived whole, deletes the copies it replaces.
fn remove_replaced_copies(db: &crate::db::Db, queue_state: &crate::downloads::SharedQueue, id: u64) {
    let old = queue_state.lock().unwrap().take_replaced(id);
    if old.is_empty() {
        return;
    }
    for path in old {
        match std::fs::remove_file(&path) {
            Ok(()) => println!("[watchlist] replaced by a better version: {path}"),
            Err(e) => eprintln!("[watchlist] could not delete the replaced copy {path}: {e}"),
        }
    }
    persist_download_state(db, queue_state);
}

/// Deletes the partial file of a cancelled or removed download once its job,
/// if it was running, has let go of it.
pub(crate) fn discard_partial(queue_state: &crate::downloads::SharedQueue, local_path: String) {
    let queue_state = queue_state.clone();
    tokio::spawn(async move {
        let lock = queue_state.lock().unwrap().file_lock(&local_path);
        let _file = lock.lock().await;
        // Asked for again in the meantime: that download goes on with it.
        if !queue_state.lock().unwrap().partial_wanted(&local_path) {
            tokio::fs::remove_file(crate::downloads::partial_path(&local_path)).await.ok();
        }
    });
}

/// Stops a download and throws away what had arrived.
pub(crate) fn cancel_download_item(
    db: &crate::db::Db,
    queue_state: &crate::downloads::SharedQueue,
    window: Option<&WebviewWindow>,
    id: u64,
) {
    let path = {
        let mut queue = queue_state.lock().unwrap();
        queue.cancel(id);
        queue.items.iter().find(|i| i.id == id)
            .filter(|i| i.status == crate::downloads::DownloadStatus::Cancelled)
            .map(|i| i.local_path.clone())
    };
    persist_download_state(db, queue_state);
    let Some(path) = path else { return };
    discard_partial(queue_state, path);
    if let Some(w) = window {
        w.emit("download:update", serde_json::json!({
            "id": id,
            "status": "cancelled",
            "attempt": 0,
            "error": serde_json::Value::Null,
            "completed_at_ms": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64,
        })).ok();
    }
}

/// Stops a download keeping what has arrived, to go on later.
pub(crate) fn pause_download_item(
    db: &crate::db::Db,
    queue_state: &crate::downloads::SharedQueue,
    window: Option<&WebviewWindow>,
    id: u64,
) {
    if !queue_state.lock().unwrap().pause(id) {
        return;
    }
    persist_download_state(db, queue_state);
    if let Some(w) = window {
        w.emit("download:update", serde_json::json!({
            "id": id,
            "status": "paused",
            "attempt": 0,
            "error": serde_json::Value::Null,
        })).ok();
    }
}

/// Puts a failed, cancelled, paused or finished download back in the queue.
/// Goes on from the partial file when there is one.
pub(crate) fn restart_download_item(
    db: &crate::db::Db,
    queue_state: &crate::downloads::SharedQueue,
    window: Option<WebviewWindow>,
    id: u64,
) -> Result<u64, String> {
    let account_id = {
        let queue = queue_state.lock().unwrap();
        queue.items.iter().find(|i| i.id == id).map(|i| i.account_id).ok_or("Download not found")?
    };
    let config = db.load_config_for(account_id)?;
    let (item, semaphore, cancel_flag) = queue_state.lock().unwrap().retry(id)?;
    if let Some(parent) = std::path::Path::new(&item.local_path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    persist_download_state(db, queue_state);
    if let Some(ref w) = window {
        w.emit("download:update", serde_json::json!({
            "id": item.id,
            "status": "queued",
            "attempt": 0,
            "bytes_done": item.bytes_done,
            "error": serde_json::Value::Null,
            "started_at_ms": serde_json::Value::Null,
            "completed_at_ms": serde_json::Value::Null,
        })).ok();
    }
    spawn_download_job_pub(
        db.clone(),
        queue_state.clone(),
        window,
        config,
        item.id,
        item.ftp_path,
        item.local_path,
        semaphore,
        cancel_flag,
    );
    Ok(item.id)
}

pub fn restore_download_queue(
    db: crate::db::Db,
    queue_state: crate::downloads::SharedQueue,
) {
    let restored = db.load_download_state().unwrap_or_default();
    if restored.is_empty() {
        return;
    }
    {
        let mut queue = queue_state.lock().unwrap();
        queue.restore(restored);
    }
    persist_download_state(&db, &queue_state);
}

pub async fn resume_pending_downloads(
    db: crate::db::Db,
    queue_state: crate::downloads::SharedQueue,
    window: Option<WebviewWindow>,
) -> Result<(), String> {
    let pending = {
        let queue = queue_state.lock().unwrap();
        queue.items
            .iter()
            .filter(|item| matches!(item.status, crate::downloads::DownloadStatus::Queued))
            .cloned()
            .collect::<Vec<_>>()
    };

    for item in pending {
        let config = match db.load_config_for(item.account_id) {
            Ok(c) => c,
            Err(e) => {
                queue_state.lock().unwrap().mark_error(item.id, e);
                persist_download_state(&db, &queue_state);
                continue;
            }
        };
        let (semaphore, cancel_flag) = {
            let mut queue = queue_state.lock().unwrap();
            let (_, semaphore, cancel_flag) = queue.retry(item.id)?;
            (semaphore, cancel_flag)
        };
        let resumed_bytes = std::fs::metadata(crate::downloads::partial_path(&item.local_path))
            .map(|meta| meta.len())
            .unwrap_or(0);
        if let Some(ref w) = window {
            w.emit("download:update", serde_json::json!({
                "id": item.id,
                "status": "queued",
                "bytes_done": resumed_bytes,
                "error": serde_json::Value::Null,
            })).ok();
        }
        persist_download_state(&db, &queue_state);
        spawn_download_job_pub(
            db.clone(),
            queue_state.clone(),
            window.clone(),
            config,
            item.id,
            item.ftp_path,
            item.local_path,
            semaphore,
            cancel_flag,
        );
    }
    Ok(())
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaBadgeQuery {
    pub id: i64,
    pub ftp_path: String,
    pub filename: String,
    /// Size of the file on the FTP, from the index. Lets the check tell a
    /// complete local copy from a broken one.
    #[serde(default)]
    pub size_bytes: Option<i64>,
    pub title: Option<String>,
    pub title_en: Option<String>,
    pub year: Option<i64>,
    pub imdb_id: Option<String>,
    pub tmdb_id: Option<i64>,
    pub media_type: Option<String>,
}

#[derive(Debug, serde::Serialize)]
pub struct MediaBadgeResult {
    pub id: i64,
    /// A local copy with the FTP file's size is in the download folder.
    pub downloaded: bool,
    /// A local copy is there but its size differs from the FTP file's:
    /// it is incomplete or corrupt and should be downloaded again.
    pub size_mismatch: bool,
    pub in_emby: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plex_in_library: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emby_in_library: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub debug: Option<String>,
}

/// Whether the download folder holds `query`'s file: `(complete, mismatch)`.
/// Without a known FTP size any local file counts as complete.
pub(crate) fn local_copy_state(
    config: &crate::db::AppConfig,
    query: &MediaBadgeQuery,
) -> (bool, bool) {
    let Ok(path) = compute_local_path(config, &query.ftp_path, &query.filename, query.media_type.as_deref(), None) else {
        return (false, false);
    };
    let Ok(meta) = std::fs::metadata(&path) else {
        return (false, false);
    };
    match query.size_bytes {
        Some(expected) if expected > 0 => {
            let complete = meta.len() == expected as u64;
            (complete, !complete)
        }
        _ => (true, false),
    }
}

#[derive(Debug, Clone)]
pub(crate) struct MediaServerCheck {
    pub(crate) hit: bool,
    pub(crate) plex_hit: bool,
    pub(crate) emby_hit: bool,
    pub(crate) cache_state: String,
    pub(crate) debug: String,
}

fn detect_media_type(
    path: &str,
    root: &str,
    folder_types: &std::collections::HashMap<String, String>,
) -> Option<String> {
    if folder_types.is_empty() { return None; }
    let rel = path.strip_prefix(root.trim_end_matches('/')).unwrap_or(path);
    let (first_seg, _) = rel.trim_start_matches('/').split_once('/')?;
    folder_types.get(first_seg).cloned().or_else(|| {
        // The saved mapping wins. A folder of classics it doesn't mention yet
        // (created on the server after setup) needs no visit to Settings.
        crate::parser::classic_folder_type(first_seg).map(str::to_string)
    })
}

/// What a library type is for TMDB, Plex and Emby: classics are films and
/// series like any other.
pub(crate) fn plain_media_type(media_type: &str) -> &str {
    match media_type {
        "classic" => "movie",
        "classic_tv" => "tv",
        other => other,
    }
}

fn looks_like_tv_content(path: &str, filename: &str, parsed: &crate::parser::ParsedMedia) -> bool {
    if parsed.season.is_some() || parsed.episode.is_some() || parsed.episode_end.is_some() {
        return true;
    }

    let normalized = format!("{} {}", path, filename)
        .replace(['.', '_'], " ")
        .to_lowercase();
    TV_CONTENT_HINT_RE.is_match(&normalized)
}

fn normalize_title(value: &str) -> String {
    value
        .chars()
        .flat_map(|ch| ch.to_lowercase())
        .map(|ch| if ch.is_alphanumeric() { ch } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn desired_episode_target(query: &MediaBadgeQuery) -> Option<(u32, u32, u32)> {
    let media_type = plain_media_type(query.media_type.as_deref().unwrap_or_default());
    if media_type != "tv" && media_type != "documentary" {
        return None;
    }

    let parsed = crate::parser::parse_media_path(&query.ftp_path, &query.filename);
    let season = parsed.season? as u32;
    let episode = parsed.episode? as u32;
    let episode_end = parsed
        .episode_end
        .map(|value| value as u32)
        .unwrap_or(episode)
        .max(episode);

    Some((season, episode, episode_end))
}

pub(crate) fn plex_badge_cache_key(query: &MediaBadgeQuery) -> Option<String> {
    // For TV/documentary episodes, include the episode coordinates in the key so that
    // different episodes of the same show don't poison each other's cache slot.
    let episode_suffix = {
        let media_type = plain_media_type(query.media_type.as_deref().unwrap_or_default());
        if media_type == "tv" || media_type == "documentary" {
            let parsed = crate::parser::parse_media_path(&query.ftp_path, &query.filename);
            match (parsed.season, parsed.episode) {
                (Some(s), Some(e)) => format!(":S{s:02}E{e:02}"),
                _ => String::new(),
            }
        } else {
            String::new()
        }
    };

    if let Some(imdb_id) = query.imdb_id.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        return Some(format!("imdb:{imdb_id}{episode_suffix}"));
    }
    if let Some(tmdb_id) = query.tmdb_id {
        // TMDB numbers films and series separately: 1396 is a film and a show.
        let kind = query.media_type.as_deref().unwrap_or_default();
        return Some(format!("tmdb:{kind}:{tmdb_id}{episode_suffix}"));
    }

    let title = query
        .title
        .as_deref()
        .or(query.title_en.as_deref())
        .map(normalize_title)
        .filter(|t| !t.is_empty())?;

    Some(format!("title:{title}:{}{episode_suffix}", query.year.unwrap_or_default()))
}

/// Item types to ask Emby for. Documentaries can be films or series.
fn emby_item_types(media_type: Option<&str>) -> &'static str {
    match media_type.map(plain_media_type) {
        Some("tv") => "Series",
        Some("documentary") => "Movie,Series",
        _ => "Movie",
    }
}

#[derive(Debug, Default, serde::Deserialize)]
pub(crate) struct EmbyItem {
    #[serde(rename = "Id", default)]
    id: Option<String>,
    #[serde(rename = "Name", default)]
    name: Option<String>,
    #[serde(rename = "Type", default)]
    item_type: Option<String>,
    #[serde(rename = "ProductionYear", default)]
    production_year: Option<i64>,
    #[serde(rename = "ProviderIds", default)]
    provider_ids: std::collections::HashMap<String, serde_json::Value>,
    #[serde(rename = "ParentIndexNumber", default)]
    parent_index_number: Option<u32>,
    #[serde(rename = "IndexNumber", default)]
    index_number: Option<u32>,
    #[serde(rename = "IndexNumberEnd", default)]
    index_number_end: Option<u32>,
    #[serde(rename = "LocationType", default)]
    location_type: Option<String>,
}

#[derive(Debug, Default, serde::Deserialize)]
struct EmbyItemsResponse {
    #[serde(rename = "Items", default)]
    items: Vec<EmbyItem>,
}

impl EmbyItem {
    /// Provider id by name, case-insensitive (`Imdb`, `imdb`, `Tmdb`…). Emby
    /// returns them as strings; tolerate numbers too.
    fn provider_id(&self, provider: &str) -> Option<String> {
        self.provider_ids
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(provider))
            .and_then(|(_, value)| match value {
                serde_json::Value::String(s) => Some(s.trim().to_string()),
                serde_json::Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .filter(|v| !v.is_empty())
    }
}

/// How an Emby item relates to what we are looking for.
#[derive(Debug, PartialEq, Eq)]
enum EmbyMatch {
    /// Same IMDb or TMDB id.
    Id,
    /// Same title and year (±1), and no id that says otherwise.
    TitleYear,
    No,
}

fn emby_item_matches(item: &EmbyItem, query: &MediaBadgeQuery) -> EmbyMatch {
    let want_imdb = query.imdb_id.as_deref().map(str::trim).filter(|v| !v.is_empty());
    let want_tmdb = query.tmdb_id.map(|v| v.to_string());
    let have_imdb = item.provider_id("Imdb");
    let have_tmdb = item.provider_id("Tmdb");

    let imdb_eq = matches!((want_imdb, have_imdb.as_deref()), (Some(a), Some(b)) if a.eq_ignore_ascii_case(b));
    let tmdb_eq = matches!((want_tmdb.as_deref(), have_tmdb.as_deref()), (Some(a), Some(b)) if a == b);
    if imdb_eq || tmdb_eq {
        return EmbyMatch::Id;
    }

    // Both sides know the same kind of id and it differs: a different title
    // that happens to share the name (remakes, homonyms).
    let imdb_conflict = want_imdb.is_some() && have_imdb.is_some();
    let tmdb_conflict = want_tmdb.is_some() && have_tmdb.is_some();
    if imdb_conflict || tmdb_conflict {
        return EmbyMatch::No;
    }

    let Some(name) = item.name.as_deref().map(normalize_title).filter(|n| !n.is_empty()) else {
        return EmbyMatch::No;
    };
    let title_match = [query.title.as_deref(), query.title_en.as_deref()]
        .into_iter()
        .flatten()
        .map(normalize_title)
        .any(|candidate| !candidate.is_empty() && candidate == name);
    let year_match = match (query.year, item.production_year) {
        (Some(expected), Some(found)) => (expected - found).abs() <= 1,
        _ => true,
    };
    if title_match && year_match {
        EmbyMatch::TitleYear
    } else {
        EmbyMatch::No
    }
}

/// `(season, episode)` pairs present in an Emby episode list. Multi-episode
/// files (`IndexNumberEnd`) count for every episode they span.
fn emby_episode_set(items: &[EmbyItem]) -> std::collections::HashSet<(u32, u32)> {
    let mut set = std::collections::HashSet::new();
    for item in items {
        // Listed because it aired, with no file behind it.
        if item.location_type.as_deref() == Some("Virtual") {
            continue;
        }
        let (Some(season), Some(start)) = (item.parent_index_number, item.index_number) else {
            continue;
        };
        let end = item.index_number_end.unwrap_or(start).max(start);
        for episode in start..=end {
            set.insert((season, episode));
        }
    }
    set
}

async fn emby_get_items(base: &str, api_key: &str, path_and_query: &str) -> Result<Vec<EmbyItem>, String> {
    let resp = MEDIA_SERVER_CLIENT
        .get(format!("{base}{path_and_query}"))
        .header("X-Emby-Token", api_key)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Could not query Emby library: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Emby returned HTTP {}", resp.status().as_u16()));
    }
    let body: EmbyItemsResponse = resp
        .json()
        .await
        .map_err(|e| format!("Could not parse Emby response: {e}"))?;
    Ok(body.items)
}

async fn emby_series_has_episodes(
    base: &str,
    api_key: &str,
    series_id: &str,
    target: (u32, u32, u32),
) -> Result<bool, String> {
    let (season, ep_start, ep_end) = target;
    let path = format!(
        "/Items?ParentId={}&Recursive=true&IncludeItemTypes=Episode&ParentIndexNumber={season}&Fields=ParentIndexNumber,IndexNumber,IndexNumberEnd",
        urlencoding::encode(series_id),
    );
    let episodes = emby_get_items(base, api_key, &path).await?;
    let present = emby_episode_set(&episodes);
    Ok((ep_start..=ep_end).all(|episode| present.contains(&(season, episode))))
}

async fn exists_in_emby(
    config: &crate::db::AppConfig,
    query: &MediaBadgeQuery,
) -> Result<bool, String> {
    let base = config.emby_url.trim().trim_end_matches('/');
    let api_key = config.emby_api_key.trim();
    if base.is_empty() || api_key.is_empty() {
        return Ok(false);
    }
    exists_in_emby_at(base, api_key, query).await
}

/// Emby lookup: first by IMDb/TMDB id (`AnyProviderIdEquals`), then by title
/// with an exact title + year (±1) check. For an episode, the series must
/// also have that season/episode (every one of a multi-episode file).
pub(crate) async fn exists_in_emby_at(
    base: &str,
    api_key: &str,
    query: &MediaBadgeQuery,
) -> Result<bool, String> {
    let item_types = emby_item_types(query.media_type.as_deref());
    let episode_target = desired_episode_target(query);
    let fields = "ProductionYear,ProviderIds";

    let mut provider_ids = Vec::new();
    if let Some(imdb) = query.imdb_id.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        provider_ids.push(format!("imdb.{imdb}"));
    }
    if let Some(tmdb) = query.tmdb_id {
        provider_ids.push(format!("tmdb.{tmdb}"));
    }

    let mut candidates: Vec<EmbyItem> = Vec::new();
    if !provider_ids.is_empty() {
        let path = format!(
            "/Items?Recursive=true&IncludeItemTypes={item_types}&AnyProviderIdEquals={}&Fields={fields}&Limit=20",
            urlencoding::encode(&provider_ids.join(",")),
        );
        // Re-check the ids: an older server that ignores the filter would
        // otherwise make everything look present.
        candidates.extend(
            emby_get_items(base, api_key, &path)
                .await?
                .into_iter()
                .filter(|item| emby_item_matches(item, query) == EmbyMatch::Id),
        );
    }

    if candidates.is_empty() {
        let titles = [query.title.as_deref(), query.title_en.as_deref()]
            .into_iter()
            .flatten()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .collect::<std::collections::BTreeSet<_>>();
        for title in titles {
            let path = format!(
                "/Items?Recursive=true&IncludeItemTypes={item_types}&SearchTerm={}&Fields={fields}&Limit=20",
                urlencoding::encode(title),
            );
            candidates.extend(
                emby_get_items(base, api_key, &path)
                    .await?
                    .into_iter()
                    .filter(|item| emby_item_matches(item, query) != EmbyMatch::No),
            );
            if !candidates.is_empty() {
                break;
            }
        }
    }

    let Some(target) = episode_target else {
        return Ok(!candidates.is_empty());
    };
    for series in candidates
        .iter()
        .filter(|item| item.item_type.as_deref().is_none_or(|t| t.eq_ignore_ascii_case("Series")))
    {
        let Some(series_id) = series.id.as_deref() else { continue };
        if emby_series_has_episodes(base, api_key, series_id, target).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(crate) async fn check_media_server_presence(
    config: &crate::db::AppConfig,
    query: &MediaBadgeQuery,
) -> Result<MediaServerCheck, String> {
    {
        let ttl = std::time::Duration::from_secs(BADGE_CACHE_TTL_SECS);
        let mut cache = BADGE_RESULT_CACHE.lock().unwrap();
        cache.retain(|_, entry| entry.checked_at.elapsed() < ttl);
    }

    if let Some(cache_key) = plex_badge_cache_key(query) {
        if let Some(entry) = BADGE_RESULT_CACHE.lock().unwrap().get(&cache_key).cloned() {
            let age = entry.checked_at.elapsed();
            if age < std::time::Duration::from_secs(BADGE_CACHE_TTL_SECS) {
                let mut cached = entry.check;
                cached.cache_state = format!("global-hit:{}ms", age.as_millis());
                return Ok(cached);
            }
        }
    }

    let mut traces: Vec<String> = Vec::new();
    let mut plex_hit = false;
    let mut emby_hit = false;

    let plex_configured = !config.plex_url.trim().is_empty() && !config.plex_token.trim().is_empty();
    if plex_configured {
        match exists_in_plex(config, query).await {
            Ok(true) => {
                plex_hit = true;
                traces.push("plex:match".to_string());
            }
            Ok(false) => traces.push("plex:no-match".to_string()),
            Err(err) => {
                traces.push(format!("plex:error:{err}"));
                eprintln!("[badges] Plex lookup failed: {err}");
            }
        }
    } else {
        traces.push("plex:not-configured".to_string());
    }

    let emby_configured = !config.emby_url.trim().is_empty() && !config.emby_api_key.trim().is_empty();
    if emby_configured {
        match exists_in_emby(config, query).await {
            Ok(true) => {
                emby_hit = true;
                traces.push("emby:match".to_string());
            }
            Ok(false) => traces.push("emby:no-match".to_string()),
            Err(err) => {
                traces.push(format!("emby:error:{err}"));
                eprintln!("[badges] Emby lookup failed: {err}");
            }
        }
    } else {
        traces.push("emby:not-configured".to_string());
    }

    let check = MediaServerCheck {
        hit: plex_hit || emby_hit,
        plex_hit,
        emby_hit,
        cache_state: "global-miss".to_string(),
        debug: traces.join(" | "),
    };

    // Only cache if at least one server was actually queried — don't cache
    // "not-configured" results, which would become stale as soon as the user
    // saves their Plex/Emby credentials.
    if plex_configured || emby_configured {
        if let Some(cache_key) = plex_badge_cache_key(query) {
            BADGE_RESULT_CACHE.lock().unwrap().insert(
                cache_key,
                BadgeCacheEntry {
                    checked_at: std::time::Instant::now(),
                    check: check.clone(),
                },
            );
        }
    }

    Ok(check)
}

#[derive(Debug, Default, serde::Deserialize)]
pub(crate) struct PlexGuid {
    #[serde(default)]
    id: String,
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlexItem {
    #[serde(default, deserialize_with = "plex_string_or_number")]
    rating_key: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    original_title: Option<String>,
    #[serde(default)]
    year: Option<i64>,
    /// Primary guid: `plex://movie/…` on the current agents,
    /// `com.plexapp.agents.imdb://tt…?lang=es` on the legacy ones.
    #[serde(default)]
    guid: Option<String>,
    /// External ids (`imdb://tt…`, `tmdb://…`), only with `includeGuids=1`.
    #[serde(rename = "Guid", default)]
    guids: Vec<PlexGuid>,
    #[serde(default)]
    parent_index: Option<u32>,
    #[serde(default)]
    index: Option<u32>,
}

#[derive(Debug, Default, serde::Deserialize)]
struct PlexContainer {
    #[serde(rename = "Metadata", default)]
    metadata: Vec<PlexItem>,
}

#[derive(Debug, Default, serde::Deserialize)]
struct PlexResponse {
    #[serde(rename = "MediaContainer", default)]
    media_container: PlexContainer,
}

fn plex_string_or_number<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = <Option<serde_json::Value> as serde::Deserialize>::deserialize(deserializer)?;
    Ok(match value {
        Some(serde_json::Value::String(s)) => Some(s),
        Some(serde_json::Value::Number(n)) => Some(n.to_string()),
        _ => None,
    })
}

impl PlexItem {
    /// External ids of this item, from the `Guid` list and the legacy primary
    /// guid, as `(provider, id)` with provider `imdb` or `tmdb`.
    fn external_ids(&self) -> Vec<(&'static str, String)> {
        let mut ids = Vec::new();
        let sources = self
            .guids
            .iter()
            .map(|g| g.id.as_str())
            .chain(self.guid.as_deref());
        for raw in sources {
            let raw = raw.split('?').next().unwrap_or(raw);
            let Some((scheme, id)) = raw.split_once("://") else { continue };
            let provider = match scheme {
                "imdb" | "com.plexapp.agents.imdb" => "imdb",
                "tmdb" | "com.plexapp.agents.themoviedb" => "tmdb",
                _ => continue,
            };
            let id = id.trim_matches('/').trim();
            if !id.is_empty() {
                ids.push((provider, id.to_string()));
            }
        }
        ids
    }
}

/// Same idea as [`emby_item_matches`]: id first, then exact title + year
/// (±1) when no id contradicts it.
fn plex_item_matches(item: &PlexItem, query: &MediaBadgeQuery) -> EmbyMatch {
    let want_imdb = query.imdb_id.as_deref().map(str::trim).filter(|v| !v.is_empty());
    let want_tmdb = query.tmdb_id.map(|v| v.to_string());
    let ids = item.external_ids();
    let have = |provider: &'static str| ids.iter().filter(move |(p, _)| *p == provider).map(|(_, id)| id.as_str());

    let imdb_eq = want_imdb.is_some_and(|w| have("imdb").any(|h| h.eq_ignore_ascii_case(w)));
    let tmdb_eq = want_tmdb.as_deref().is_some_and(|w| have("tmdb").any(|h| h == w));
    if imdb_eq || tmdb_eq {
        return EmbyMatch::Id;
    }
    let imdb_conflict = want_imdb.is_some() && have("imdb").next().is_some();
    let tmdb_conflict = want_tmdb.is_some() && have("tmdb").next().is_some();
    if imdb_conflict || tmdb_conflict {
        return EmbyMatch::No;
    }

    let names = [item.title.as_deref(), item.original_title.as_deref()]
        .into_iter()
        .flatten()
        .map(normalize_title)
        .filter(|n| !n.is_empty())
        .collect::<Vec<_>>();
    let title_match = [query.title.as_deref(), query.title_en.as_deref()]
        .into_iter()
        .flatten()
        .map(normalize_title)
        .any(|candidate| !candidate.is_empty() && names.contains(&candidate));
    let year_match = match (query.year, item.year) {
        (Some(expected), Some(found)) => (expected - found).abs() <= 1,
        _ => true,
    };
    if title_match && year_match {
        EmbyMatch::TitleYear
    } else {
        EmbyMatch::No
    }
}

/// Plex library types: 1 = movie, 2 = show.
fn plex_library_types(media_type: Option<&str>) -> &'static [u8] {
    match media_type.map(plain_media_type) {
        Some("tv") => &[2],
        Some("documentary") => &[1, 2],
        _ => &[1],
    }
}

async fn plex_get_items(base: &str, token: &str, path_and_query: &str) -> Result<Vec<PlexItem>, String> {
    let resp = MEDIA_SERVER_CLIENT
        .get(format!("{base}{path_and_query}"))
        .header("X-Plex-Token", token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Could not query Plex library: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Plex returned HTTP {}", resp.status().as_u16()));
    }
    let body: PlexResponse = resp
        .json()
        .await
        .map_err(|e| format!("Could not parse Plex response: {e}"))?;
    Ok(body.media_container.metadata)
}

async fn plex_show_has_episodes(
    base: &str,
    token: &str,
    rating_key: &str,
    target: (u32, u32, u32),
) -> Result<bool, String> {
    let (season, ep_start, ep_end) = target;
    let path = format!("/library/metadata/{}/allLeaves", urlencoding::encode(rating_key));
    let present = plex_get_items(base, token, &path)
        .await?
        .into_iter()
        .filter_map(|ep| ep.parent_index.zip(ep.index))
        .collect::<std::collections::HashSet<_>>();
    Ok((ep_start..=ep_end).all(|episode| present.contains(&(season, episode))))
}

pub(crate) async fn exists_in_plex(
    config: &crate::db::AppConfig,
    query: &MediaBadgeQuery,
) -> Result<bool, String> {
    let base = config.plex_url.trim().trim_end_matches('/');
    let token = config.plex_token.trim();
    if base.is_empty() || token.is_empty() {
        return Ok(false);
    }
    exists_in_plex_at(base, token, query).await
}

/// Plex lookup: by external guid first (`imdb://`, `tmdb://` and the legacy
/// agent forms), then by title with an exact title + year (±1) check. The
/// ids in every answer are re-checked, so a server that ignores a filter
/// never turns into "everything is present". Episodes need the show to have
/// that season/episode.
pub(crate) async fn exists_in_plex_at(
    base: &str,
    token: &str,
    query: &MediaBadgeQuery,
) -> Result<bool, String> {
    let episode_target = desired_episode_target(query);
    let types = plex_library_types(query.media_type.as_deref());

    let mut guids = Vec::new();
    if let Some(imdb_id) = query.imdb_id.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        guids.push(format!("imdb://{imdb_id}"));
        guids.push(format!("com.plexapp.agents.imdb://{imdb_id}"));
    }
    if let Some(tmdb_id) = query.tmdb_id {
        guids.push(format!("tmdb://{tmdb_id}"));
        guids.push(format!("com.plexapp.agents.themoviedb://{tmdb_id}"));
    }

    let mut candidates: Vec<PlexItem> = Vec::new();
    'guids: for guid in &guids {
        for library_type in types {
            let path = format!(
                "/library/all?type={library_type}&guid={}&includeGuids=1",
                urlencoding::encode(guid),
            );
            candidates.extend(
                plex_get_items(base, token, &path)
                    .await?
                    .into_iter()
                    .filter(|item| plex_item_matches(item, query) == EmbyMatch::Id),
            );
            if !candidates.is_empty() {
                break 'guids;
            }
        }
    }

    if candidates.is_empty() {
        let titles = [query.title.as_deref(), query.title_en.as_deref()]
            .into_iter()
            .flatten()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .collect::<std::collections::BTreeSet<_>>();
        'titles: for title in titles {
            for library_type in types {
                let path = format!(
                    "/library/all?type={library_type}&title={}&includeGuids=1",
                    urlencoding::encode(title),
                );
                candidates.extend(
                    plex_get_items(base, token, &path)
                        .await?
                        .into_iter()
                        .filter(|item| plex_item_matches(item, query) != EmbyMatch::No),
                );
                if !candidates.is_empty() {
                    break 'titles;
                }
            }
        }
    }

    let Some(target) = episode_target else {
        return Ok(!candidates.is_empty());
    };
    for show in &candidates {
        let Some(rating_key) = show.rating_key.as_deref() else { continue };
        if plex_show_has_episodes(base, token, rating_key, target).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

async fn resolve_plex_imdb_id(
    config: &crate::db::AppConfig,
    title: &str,
    year: Option<u16>,
    media_type: &str,
) -> Result<Option<String>, String> {
    if config.plex_url.trim().is_empty() || config.plex_token.trim().is_empty() {
        return Ok(None);
    }

    let type_param = if media_type == "tv" { "2" } else { "1" };
    let base = config.plex_url.trim_end_matches('/');
    let mut endpoint = format!(
        "{base}/library/all?type={type_param}&title={}&X-Plex-Token={}",
        urlencoding::encode(title),
        urlencoding::encode(&config.plex_token),
    );
    if let Some(y) = year {
        endpoint.push_str(&format!("&year={y}"));
    }

    let client = &*MEDIA_SERVER_CLIENT;

    let resp = client
        .get(&endpoint)
        .send()
        .await
        .map_err(|e| format!("Could not query Plex for match: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Plex returned HTTP {}", resp.status().as_u16()));
    }

    let body = resp
        .text()
        .await
        .map_err(|e| format!("Could not parse Plex response: {e}"))?;

    Ok(PLEX_IMDB_GUID_RE
        .captures(&body)
        .and_then(|caps| caps.get(1).map(|value| value.as_str().to_string())))
}

/// Key that identifies one TMDB lookup during an indexing run. Every episode
/// of a show parses to the same title/year/type, so they share one lookup.
pub(crate) fn tmdb_lookup_key(title: &str, year: Option<u16>, search_type: &str) -> String {
    format!("{}|{}|{}", search_type, year.map(|y| y.to_string()).unwrap_or_default(), title.trim().to_lowercase())
}

async fn resolve_tmdb_match_with_plex(
    config: &crate::db::AppConfig,
    api_key: &str,
    title: &str,
    year: Option<u16>,
    tmdb_search_type: &str,
) -> Result<Option<(crate::tmdb::TmdbMovie, String)>, String> {
    if let Ok(Some(imdb_id)) = resolve_plex_imdb_id(config, title, year, tmdb_search_type).await {
        if let Some(movie) = crate::tmdb::find_by_imdb_id(api_key, &imdb_id, tmdb_search_type).await? {
            let actual_type = if tmdb_search_type == "tv" { "tv" } else { "movie" }.to_string();
            return Ok(Some((movie, actual_type)));
        }
    }

    let result = if tmdb_search_type == "tv" {
        // Pass the parsed year: it is what tells "Doctor Who (2005)" from the
        // 1963 series, or "Shogun (2024)" from the 1980 miniseries.
        crate::tmdb::tv_auto_match(api_key, title, year)
            .await
            .ok()
            .flatten()
            .map(|(m, ep)| (m, ep.to_string()))
    } else {
        crate::tmdb::smart_search(api_key, title, year, tmdb_search_type)
            .await
            .ok()
            .flatten()
            .map(|(m, ep)| (m, ep.to_string()))
    };

    if let Some((movie, actual_type)) = result {
        let movie = match crate::tmdb::fetch_movie_by_id(api_key, movie.id, &actual_type).await {
            Ok(full) => full,
            Err(_) => movie,
        };
        return Ok(Some((movie, actual_type)));
    }

    Ok(None)
}

#[tauri::command]
pub async fn get_config(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<crate::db::AppConfig, String> {
    state.load_config()
}

#[tauri::command]
pub async fn ftp_list_raw(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<String>, String> {
    let config = state.load_config()?;
    // Goes through ftp::list_raw so the login error is password-redacted and
    // the root path is checked for CR/LF before hitting the control channel.
    crate::ftp::list_raw(
        &crate::ftp::FtpEndpoint::from_config(&config),
        &config.ftp_root,
    )
    .await
}

#[tauri::command]
pub async fn test_ftp_connection(
    host: String,
    port: u16,
    user: String,
    pass: String,
    tls: Option<bool>,
    tls_accept_invalid_certs: Option<bool>,
) -> Result<(), String> {
    crate::ftp::test_connection(&crate::ftp::FtpEndpoint {
        host,
        port,
        user,
        pass,
        tls: tls.unwrap_or(false),
        tls_accept_invalid_certs: tls_accept_invalid_certs.unwrap_or(false),
    })
    .await
}

#[tauri::command]
pub async fn test_tmdb_key(api_key: String) -> Result<bool, String> {
    Ok(crate::tmdb::validate_api_key(&api_key).await)
}

#[tauri::command]
pub async fn test_omdb_key(api_key: String) -> Result<bool, String> {
    Ok(crate::omdb::validate_api_key(&api_key).await)
}

#[tauri::command]
pub async fn test_tvdb_key(api_key: String) -> Result<bool, String> {
    Ok(crate::tvdb::validate_api_key(&api_key).await)
}

/// Emit a log line into the activity log channel — works in both debug and
/// release builds (unlike `emit_index_log`) and also broadcasts over the WS
/// so web-mode clients can see refresh progress.
fn emit_ratings_log(window: &Option<tauri::WebviewWindow>, msg: impl Into<String>) {
    let msg = msg.into();
    eprintln!("[ratings] {msg}");
    let payload = serde_json::json!({ "msg": msg });
    if let Some(w) = window {
        w.emit("index:log", payload.clone()).ok();
    }
    crate::ws_broadcast("index:log", payload);
}

/// Fetch OMDb + TVDB ratings for a single row's IMDb id and persist them.
/// Soft-fails on every error path — the caller's flow (indexing, refresh)
/// must never abort because a third-party API is down or rate-limited.
///
/// Returns the resolved ratings so callers can emit `index:update` events
/// without re-reading from disk. `log_window` (when set) receives per-fetch
/// log lines through the activity-log channel.
async fn enrich_extra_ratings(
    db: &crate::db::Db,
    config: &crate::db::AppConfig,
    item_id: i64,
    imdb_id: &str,
    log_window: Option<&tauri::WebviewWindow>,
) -> ExtraRatings {
    let fetched = fetch_extra_ratings(config, imdb_id, log_window).await;
    persist_extra_ratings(db, item_id, &fetched, log_window);
    (fetched.omdb, fetched.tvdb)
}

/// Same as `enrich_extra_ratings`, but every file sharing an IMDb id (all the
/// episodes of a show) reuses one OMDb/TVDB fetch from `cache`. OMDb's free
/// tier is 1 000 requests a day, so this matters on big libraries.
async fn enrich_extra_ratings_cached(
    db: &crate::db::Db,
    config: &crate::db::AppConfig,
    item_id: i64,
    imdb_id: &str,
    log_window: Option<&tauri::WebviewWindow>,
    cache: &LookupCache,
) -> ExtraRatings {
    let cell = cache.ratings_cell(imdb_id.trim());
    let fetched = cell
        .get_or_init(|| fetch_extra_ratings(config, imdb_id, log_window))
        .await
        .clone();
    persist_extra_ratings(db, item_id, &fetched, log_window);
    (fetched.omdb, fetched.tvdb)
}

/// Persist whatever came back. `ratings_fetched_at` is only stamped when
/// every configured service answered (`fetched.complete`): that timestamp is
/// what the background refresh uses to wait days before asking again for a
/// title that has no rating yet, so a network error or an exhausted OMDb
/// quota must not start that wait.
fn persist_extra_ratings(
    db: &crate::db::Db,
    item_id: i64,
    fetched: &FetchedRatings,
    log_window: Option<&tauri::WebviewWindow>,
) {
    if fetched.omdb.is_some() || fetched.tvdb.is_some() || fetched.complete {
        if let Err(e) = db.update_extra_ratings(
            item_id,
            fetched.omdb.as_ref(),
            fetched.tvdb.as_ref(),
            fetched.complete,
        ) {
            emit_ratings_log(&log_window.cloned(), format!("✗ Persist id={item_id}: {e}"));
        }
    }
}

type ExtraRatings = (Option<crate::omdb::OmdbRating>, Option<crate::tvdb::TvdbRating>);

/// Result of one OMDb + TVDB lookup. `complete` is true when every
/// configured service returned a real answer (even "no rating yet"), and
/// false when at least one of them failed (network, quota, bad key…).
#[derive(Clone, Default)]
struct FetchedRatings {
    omdb: Option<crate::omdb::OmdbRating>,
    tvdb: Option<crate::tvdb::TvdbRating>,
    complete: bool,
}
type TmdbMatch = Option<(crate::tmdb::TmdbMovie, String)>;

/// Ids a file names itself with ("{tmdb-…}" / "{imdb-tt…}" tags).
#[derive(Clone, Copy, Default)]
pub(crate) struct FileIds<'a> {
    pub tmdb_id: Option<i64>,
    pub imdb_id: Option<&'a str>,
}

impl<'a> FileIds<'a> {
    pub fn from_parsed(parsed: &'a crate::parser::ParsedMedia) -> Self {
        Self { tmdb_id: parsed.tmdb_id, imdb_id: parsed.imdb_id.as_deref() }
    }
}

/// Memo of remote lookups for the duration of one indexing / refresh run.
/// Every episode of a show parses to the same title, year and type, so
/// without this a 60-episode show cost 60 identical TMDB searches (each
/// several throttled requests) plus 60 OMDb/TVDB fetches. Concurrent tasks
/// asking for the same key wait for the first one instead of racing it.
/// Failed TMDB lookups are not cached, so the next file retries them.
#[derive(Clone, Default)]
pub(crate) struct LookupCache {
    tmdb: Arc<Mutex<std::collections::HashMap<String, Arc<tokio::sync::OnceCell<TmdbMatch>>>>>,
    ratings: Arc<Mutex<std::collections::HashMap<String, Arc<tokio::sync::OnceCell<FetchedRatings>>>>>,
}

impl LookupCache {
    fn tmdb_cell(&self, key: String) -> Arc<tokio::sync::OnceCell<TmdbMatch>> {
        let mut map = self.tmdb.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(key).or_default().clone()
    }

    fn ratings_cell(&self, imdb_id: &str) -> Arc<tokio::sync::OnceCell<FetchedRatings>> {
        let mut map = self.ratings.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(imdb_id.to_string()).or_default().clone()
    }

    /// The TMDB entry for one file. A "{tmdb-…}" / "{imdb-tt…}" tag in its
    /// name (written by BoxTeam's uploader) is fetched directly; without a
    /// tag, or when the tagged id can't be fetched, this falls back to
    /// `resolve_tmdb_match_with_plex`, memoised by (type, year, title).
    async fn tmdb_match(
        &self,
        config: &crate::db::AppConfig,
        api_key: &str,
        ids: FileIds<'_>,
        title: &str,
        year: Option<u16>,
        tmdb_search_type: &str,
    ) -> Result<TmdbMatch, String> {
        if let Some(found) = self.tmdb_from_ids(api_key, ids, tmdb_search_type).await {
            return Ok(Some(found));
        }
        let cell = self.tmdb_cell(tmdb_lookup_key(title, year, tmdb_search_type));
        cell.get_or_try_init(|| {
            resolve_tmdb_match_with_plex(config, api_key, title, year, tmdb_search_type)
        })
        .await
        .cloned()
    }

    /// `tmdb::fetch_movie_by_id`, memoised by (tmdb_id, type).
    async fn tmdb_by_id(
        &self,
        api_key: &str,
        tmdb_id: i64,
        media_type: &str,
    ) -> Result<crate::tmdb::TmdbMovie, String> {
        let cell = self.tmdb_cell(format!("id|{media_type}|{tmdb_id}"));
        let found = cell
            .get_or_try_init(|| async {
                crate::tmdb::fetch_movie_by_id(api_key, tmdb_id, media_type)
                    .await
                    .map(|movie| Some((movie, media_type.to_string())))
            })
            .await?;
        found
            .as_ref()
            .map(|(movie, _)| movie.clone())
            .ok_or_else(|| format!("TMDB id {tmdb_id} not found"))
    }

    /// TMDB entry for the id tags of a file, or None to fall back to search.
    async fn tmdb_from_ids(
        &self,
        api_key: &str,
        ids: FileIds<'_>,
        tmdb_search_type: &str,
    ) -> Option<(crate::tmdb::TmdbMovie, String)> {
        if let Some(tmdb_id) = ids.tmdb_id {
            match self.tmdb_by_id(api_key, tmdb_id, tmdb_search_type).await {
                Ok(movie) => return Some((movie, tmdb_search_type.to_string())),
                Err(e) => eprintln!(
                    "[tmdb] tagged id {tmdb_search_type}/{tmdb_id} failed, trying next: {e}"
                ),
            }
        }
        if let Some(imdb_id) = ids.imdb_id.filter(|s| !s.trim().is_empty()) {
            let key = format!("imdb|{tmdb_search_type}|{imdb_id}");
            let cell = self.tmdb_cell(key);
            let found = cell
                .get_or_try_init(|| async {
                    crate::tmdb::find_by_imdb_id_typed(api_key, imdb_id, tmdb_search_type)
                        .await
                        .map(|hit| hit.map(|(movie, kind)| (movie, kind.to_string())))
                })
                .await;
            match found {
                Ok(Some(hit)) => return Some(hit.clone()),
                Ok(None) => {}
                Err(e) => eprintln!("[tmdb] tagged imdb id {imdb_id} failed, searching instead: {e}"),
            }
        }
        None
    }

    fn has_tmdb_by_id(&self, tmdb_id: i64, media_type: &str) -> bool {
        let map = self.tmdb.lock().unwrap_or_else(|e| e.into_inner());
        map.get(&format!("id|{media_type}|{tmdb_id}"))
            .is_some_and(|cell| cell.initialized())
    }
}

/// Fetch OMDb + TVDB ratings for an IMDb id without persisting them.
async fn fetch_extra_ratings(
    config: &crate::db::AppConfig,
    imdb_id: &str,
    log_window: Option<&tauri::WebviewWindow>,
) -> FetchedRatings {
    let imdb_id = imdb_id.trim();
    if imdb_id.is_empty() {
        return FetchedRatings::default();
    }

    let log_target: Option<tauri::WebviewWindow> = log_window.cloned();
    let omdb_fut = async {
        if config.omdb_api_key.trim().is_empty() {
            (None, true)
        } else {
            match crate::omdb::fetch_by_imdb_id(&config.omdb_api_key, imdb_id).await {
                Ok(r) => {
                    if r.imdb_rating.is_none() {
                        emit_ratings_log(
                            &log_target,
                            format!("• OMDb {imdb_id}: no rating returned"),
                        );
                    } else {
                        emit_ratings_log(
                            &log_target,
                            format!(
                                "• OMDb {imdb_id} → {:.1} ({} votes)",
                                r.imdb_rating.unwrap(),
                                r.imdb_votes.unwrap_or(0)
                            ),
                        );
                    }
                    (Some(r), true)
                }
                Err(e) => {
                    emit_ratings_log(&log_target, format!("✗ OMDb {imdb_id}: {e}"));
                    (None, false)
                }
            }
        }
    };
    let tvdb_fut = async {
        if config.tvdb_api_key.trim().is_empty() {
            (None, true)
        } else {
            match crate::tvdb::fetch_by_imdb(&config.tvdb_api_key, imdb_id).await {
                Ok(r) => {
                    match (r.tvdb_id, r.rating) {
                        (Some(id), Some(score)) => emit_ratings_log(
                            &log_target,
                            format!("• TVDB {imdb_id} → tvdb:{id} score {score:.1}"),
                        ),
                        (Some(id), None) => emit_ratings_log(
                            &log_target,
                            format!("• TVDB {imdb_id} → tvdb:{id} (no score field)"),
                        ),
                        (None, _) => emit_ratings_log(
                            &log_target,
                            format!("• TVDB {imdb_id}: no remote-id match"),
                        ),
                    }
                    (Some(r), true)
                }
                Err(e) => {
                    emit_ratings_log(&log_target, format!("✗ TVDB {imdb_id}: {e}"));
                    (None, false)
                }
            }
        }
    };

    let ((omdb, omdb_ok), (tvdb, tvdb_ok)) = tokio::join!(omdb_fut, tvdb_fut);
    FetchedRatings {
        omdb,
        tvdb,
        complete: omdb_ok && tvdb_ok,
    }
}

/// Global guard so concurrent "Refresh ratings" presses (or a desktop press
/// while the web GUI already triggered one) don't double the request load on
/// OMDb/TVDB. Reset when the job finishes.
pub static RATINGS_REFRESH_RUNNING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Which rows a ratings refresh looks at.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RatingsRefreshMode {
    /// Background top-up (startup, the 15-minute cycle, after an index).
    /// Rows still missing a rating are skipped while their last complete
    /// lookup is recent — see `ratings_retry_after`.
    Auto,
    /// Manual "Refresh ratings" press: every row still missing a rating,
    /// ignoring the backoff.
    Missing,
    /// Re-fetch everything, including rows that already have ratings.
    Force,
}

/// How long the background top-up waits before asking OMDb/TVDB again for a
/// title that came back without a rating. Recent releases usually get their
/// IMDb rating within days, so they're retried daily; older titles that
/// still have none almost certainly never will, so once a week is plenty.
/// Without this every 15-minute cycle re-requested the same titles forever
/// (≈150 rows × 96 cycles a day against OMDb's 1 000-a-day free quota).
fn ratings_retry_after(release_date: Option<&str>, now: chrono::DateTime<chrono::Utc>) -> chrono::Duration {
    let released = release_date
        .and_then(|d| chrono::NaiveDate::parse_from_str(d.get(..10).unwrap_or(d), "%Y-%m-%d").ok());
    match released {
        Some(date) if (now.date_naive() - date).num_days() > 90 => chrono::Duration::days(7),
        _ => chrono::Duration::days(1),
    }
}

/// True when an `Auto` refresh should skip a row that is still missing a
/// rating because its last complete lookup is younger than the backoff.
fn ratings_recently_checked(
    fetched_at: Option<&str>,
    release_date: Option<&str>,
    now: chrono::DateTime<chrono::Utc>,
) -> bool {
    fetched_at
        .and_then(|raw| chrono::DateTime::parse_from_rfc3339(raw).ok())
        .map(|last| now - last.with_timezone(&chrono::Utc) < ratings_retry_after(release_date, now))
        .unwrap_or(false)
}

/// Re-fetch OMDb + TVDB ratings for library items with an IMDb id.
/// Rows are grouped by IMDb id so all the episodes of a show share one
/// OMDb + one TVDB lookup, and titles are processed one at a time — the
/// per-service throttles enforce pacing further. Which rows are included
/// depends on `mode` (see `RatingsRefreshMode`).
///
/// Emits `ratings:start` (only when there is work), `ratings:progress`
/// (every 5 titles + at completion), and `ratings:complete` over both Tauri
/// events and the WS broadcast channel. Progress counts titles, not files.
pub async fn refresh_all_ratings_internal(
    db: crate::db::Db,
    window: Option<tauri::WebviewWindow>,
    mode: RatingsRefreshMode,
) -> Result<usize, String> {
    if RATINGS_REFRESH_RUNNING
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::SeqCst,
            std::sync::atomic::Ordering::SeqCst,
        )
        .is_err()
    {
        return Err("Ratings refresh already running".to_string());
    }

    // RAII-style guard so the flag is always cleared, even on panic / early return.
    struct RunningGuard;
    impl Drop for RunningGuard {
        fn drop(&mut self) {
            RATINGS_REFRESH_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
        }
    }
    let _guard = RunningGuard;

    let config = db.load_config()?;
    let omdb_enabled = !config.omdb_api_key.trim().is_empty();
    let tvdb_enabled = !config.tvdb_api_key.trim().is_empty();
    if !omdb_enabled && !tvdb_enabled {
        return Err("Neither OMDb nor TVDB is configured".to_string());
    }

    // Pull all matched rows and decide locally which still need work — the
    // shared `get_all_media` query already returns the rating columns.
    let now = chrono::Utc::now();
    let media = db.get_all_media()?;
    let mut groups: Vec<(String, Vec<i64>)> = Vec::new();
    let mut group_index: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut skipped_backoff = 0usize;
    for item in media {
        let imdb = item.imdb_id.as_deref().unwrap_or_default().trim().to_string();
        if imdb.is_empty() {
            continue;
        }
        if mode != RatingsRefreshMode::Force {
            let omdb_done = !omdb_enabled || item.imdb_rating.is_some();
            let tvdb_done = !tvdb_enabled || item.tvdb_rating.is_some();
            if omdb_done && tvdb_done {
                continue;
            }
            if mode == RatingsRefreshMode::Auto
                && ratings_recently_checked(
                    item.ratings_fetched_at.as_deref(),
                    item.tmdb_release_date.as_deref(),
                    now,
                )
            {
                skipped_backoff += 1;
                continue;
            }
        }
        match group_index.get(&imdb) {
            Some(&i) => groups[i].1.push(item.id),
            None => {
                group_index.insert(imdb.clone(), groups.len());
                groups.push((imdb, vec![item.id]));
            }
        }
    }

    let total = groups.len();
    if total == 0 {
        // Nothing to do: no banner. Still send `complete` so a manual press
        // in Settings resolves to "done" instead of waiting forever.
        if skipped_backoff > 0 {
            eprintln!("[ratings] nothing due — {skipped_backoff} row(s) waiting for their retry window");
        }
        let complete = serde_json::json!({ "total": 0 });
        if let Some(ref w) = window {
            w.emit("ratings:complete", complete.clone()).ok();
        }
        crate::ws_broadcast("ratings:complete", complete);
        return Ok(0);
    }

    if let Some(ref w) = window {
        w.emit("ratings:start", serde_json::json!({ "total": total })).ok();
    }
    crate::ws_broadcast("ratings:start", serde_json::json!({ "total": total }));
    emit_ratings_log(
        &window,
        format!(
            "🌟 Refreshing ratings for {total} title(s){}",
            match mode {
                RatingsRefreshMode::Force => " (forced — re-fetching everything)",
                _ => "",
            },
        ),
    );

    for (idx, (imdb_id, ids)) in groups.into_iter().enumerate() {
        emit_ratings_log(
            &window,
            format!("🌟 [{}/{}] {imdb_id} ({} file(s))", idx + 1, total, ids.len()),
        );
        let fetched = fetch_extra_ratings(&config, &imdb_id, window.as_ref()).await;

        for id in ids {
            persist_extra_ratings(&db, id, &fetched, window.as_ref());

            // Push the live patch to the Tauri window (local listener — no
            // broadcast cost). We deliberately do NOT ws_broadcast each item:
            // for a 3000-row catalog that produced ~3000 WS messages over the
            // refresh, each one triggering a React setItems → re-render storm
            // that starved poster <img> loads of main-thread time in web mode.
            // Web clients pick up the new ratings through `ratings:complete` →
            // useIndexing re-fetches /api/media in one shot.
            if let Some(ref w) = window {
                if fetched.omdb.is_some() || fetched.tvdb.is_some() {
                    let update_payload = serde_json::json!({
                        "id": id,
                        "imdb_rating": fetched.omdb.as_ref().and_then(|o| o.imdb_rating),
                        "imdb_votes":  fetched.omdb.as_ref().and_then(|o| o.imdb_votes),
                        "tvdb_id":     fetched.tvdb.as_ref().and_then(|t| t.tvdb_id),
                        "tvdb_rating": fetched.tvdb.as_ref().and_then(|t| t.rating),
                    });
                    w.emit("index:update", update_payload).ok();
                }
            }
        }

        let done = idx + 1;
        if done % 5 == 0 || done == total {
            let progress = serde_json::json!({ "done": done, "total": total });
            if let Some(ref w) = window {
                w.emit("ratings:progress", progress.clone()).ok();
            }
            crate::ws_broadcast("ratings:progress", progress);
        }
    }

    let complete = serde_json::json!({ "total": total });
    if let Some(ref w) = window {
        w.emit("ratings:complete", complete.clone()).ok();
    }
    crate::ws_broadcast("ratings:complete", complete);
    emit_ratings_log(
        &window,
        format!("✓ Ratings refresh complete — {total} title(s) processed"),
    );
    Ok(total)
}

/// Spawn-and-return: the Tauri command kicks off the refresh in the
/// background so the frontend doesn't await the entire job. Progress is
/// reported via the `ratings:*` events the internal helper emits.
#[tauri::command]
pub async fn refresh_all_ratings(
    state: tauri::State<'_, crate::db::Db>,
    window: WebviewWindow,
    force: Option<bool>,
) -> Result<(), String> {
    if RATINGS_REFRESH_RUNNING.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Ratings refresh already running".to_string());
    }
    let db = state.inner().clone();
    let mode = if force.unwrap_or(false) {
        RatingsRefreshMode::Force
    } else {
        RatingsRefreshMode::Missing
    };
    tauri::async_runtime::spawn(async move {
        if let Err(e) = refresh_all_ratings_internal(db, Some(window), mode).await {
            eprintln!("[ratings] refresh job failed: {e}");
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn test_emby_connection(url: String, api_key: String) -> Result<String, String> {
    let base = url.trim_end_matches('/');
    let endpoint = format!("{base}/System/Info?api_key={api_key}");
    let client = &*MEDIA_SERVER_CLIENT;
    let resp = client
        .get(&endpoint)
        .send()
        .await
        .map_err(|e| format!("Could not reach Emby server: {e}"))?;
    if resp.status().is_success() {
        let body: serde_json::Value = resp.json().await.unwrap_or_default();
        let server_name = body["ServerName"].as_str().unwrap_or("Emby Server");
        let version = body["Version"].as_str().unwrap_or("?");
        Ok(format!("{server_name} (v{version})"))
    } else if resp.status().as_u16() == 401 {
        Err("Invalid API key — check your Emby API key".to_string())
    } else {
        Err(format!("Emby returned HTTP {}", resp.status().as_u16()))
    }
}

#[tauri::command]
pub async fn test_plex_connection(url: String, token: String) -> Result<String, String> {
    let base = url.trim_end_matches('/');
    let endpoint = format!("{base}?X-Plex-Token={token}");
    let client = &*MEDIA_SERVER_CLIENT;
    let resp = client
        .get(&endpoint)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Could not reach Plex server: {e}"))?;
    if resp.status().is_success() {
        let body: serde_json::Value = resp.json().await.unwrap_or_default();
        let name = body["MediaContainer"]["friendlyName"]
            .as_str()
            .unwrap_or("Plex Media Server");
        let version = body["MediaContainer"]["version"]
            .as_str()
            .unwrap_or("?");
        Ok(format!("{name} (v{version})"))
    } else if resp.status().as_u16() == 401 {
        Err("Invalid token — check your Plex token".to_string())
    } else {
        Err(format!("Plex returned HTTP {}", resp.status().as_u16()))
    }
}

#[tauri::command]
pub async fn save_config(
    state: tauri::State<'_, crate::db::Db>,
    mut config: crate::db::AppConfig,
) -> Result<(), String> {
    config.peticiones_url = crate::peticiones::normalize_url(&config.peticiones_url)?;
    let result = state.save_config(&config);
    // Invalidate badge cache so stale "not-configured" entries are evicted immediately.
    BADGE_RESULT_CACHE.lock().unwrap().clear();
    result
}

#[tauri::command]
pub async fn has_config(state: tauri::State<'_, crate::db::Db>) -> Result<bool, String> {
    state.has_config()
}

#[tauri::command]
pub async fn get_applied_migrations(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<crate::db::AppliedMigration>, String> {
    state.list_applied_migrations()
}

#[tauri::command]
pub async fn export_library_backup(
    state: tauri::State<'_, crate::db::Db>,
    destination_path: String,
) -> Result<(), String> {
    state.export_database_to(&destination_path)
}

#[tauri::command]
pub async fn import_library_backup(
    state: tauri::State<'_, crate::db::Db>,
    source_path: String,
) -> Result<(), String> {
    state.import_database_from(&source_path)
}

// ── Storage / portable-mode commands ─────────────────────────────────────────

/// Returns the directory that currently holds `library.db`.
#[tauri::command]
pub async fn get_db_path(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<String, String> {
    Ok(state.data_dir().to_string_lossy().to_string())
}

/// First-run only: record the desired data directory in bootstrap.json without
/// performing a VACUUM (the DB hasn't been used yet, so nothing to migrate).
///
/// Validates that the chosen directory exists (creating it if needed) and is
/// writable by this process *before* persisting the choice — so the wizard
/// fails here, where the user picked it, instead of on the next launch with
/// a cryptic "unable to open database file" error.
#[tauri::command]
pub async fn init_db_path(
    _state: tauri::State<'_, crate::db::Db>,
    dir: String,
) -> Result<(), String> {
    let path = std::path::Path::new(&dir);
    if dir.trim().is_empty() {
        return Err("Selected data directory is empty".into());
    }
    std::fs::create_dir_all(path)
        .map_err(|e| format!("Cannot create {}: {}", path.display(), e))?;
    let probe = path.join(".boxteam-write-test");
    std::fs::write(&probe, b"").map_err(|e| {
        format!(
            "Selected data directory {} is not writable: {}",
            path.display(),
            e
        )
    })?;
    let _ = std::fs::remove_file(&probe);
    crate::db::Db::write_bootstrap(Some(path))
}

/// Migrate the live database to a new directory and persist the path in
/// bootstrap.json. The caller must prompt the user to restart the app.
#[tauri::command]
pub async fn set_db_path(
    state: tauri::State<'_, crate::db::Db>,
    dir: String,
) -> Result<(), String> {
    state.migrate_to(std::path::Path::new(&dir))
}

/// Whether the app booted in portable mode (`.boxteam-portable` or legacy `.oscata-portable` marker found).
#[tauri::command]
pub async fn is_portable_mode(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<bool, String> {
    Ok(state.is_portable())
}

/// Whether this install can update itself in place with the Tauri updater.
///
/// Only the installed builds can: the macOS .app, the Windows NSIS install
/// and the Linux AppImage. The portable Windows zip, the .deb/.rpm packages
/// (owned by the system package manager) and the Docker image are updated
/// by replacing them, so the app doesn't offer an update there. Neither does
/// a beta (`x.y.z-beta.n`): a normal release would replace it with a version
/// that can't read its database.
#[tauri::command]
pub async fn app_update_supported(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<bool, String> {
    let beta = env!("CARGO_PKG_VERSION").contains('-');
    Ok(!beta && update_supported_for(
        std::env::consts::OS,
        state.is_portable(),
        std::env::var_os("APPIMAGE").is_some(),
        cfg!(debug_assertions),
    ))
}

/// Pure decision behind [`app_update_supported`].
pub(crate) fn update_supported_for(
    os: &str,
    portable: bool,
    running_as_appimage: bool,
    debug_build: bool,
) -> bool {
    if debug_build || portable {
        return false;
    }
    match os {
        "macos" | "windows" => true,
        "linux" => running_as_appimage,
        _ => false,
    }
}

#[cfg(test)]
mod update_supported_tests {
    use super::update_supported_for;

    #[test]
    fn installed_desktop_builds_can_update() {
        assert!(update_supported_for("macos", false, false, false));
        assert!(update_supported_for("windows", false, false, false));
        assert!(update_supported_for("linux", false, true, false));
    }

    #[test]
    fn portable_packages_and_dev_builds_cannot() {
        assert!(!update_supported_for("windows", true, false, false));
        assert!(!update_supported_for("linux", false, false, false));
        assert!(!update_supported_for("macos", false, false, true));
    }
}

/// Remove the custom path from bootstrap.json so the next launch uses the
/// default app-data location. The caller must prompt the user to restart.
#[tauri::command]
pub async fn reset_db_path(
    _state: tauri::State<'_, crate::db::Db>,
) -> Result<(), String> {
    crate::db::Db::write_bootstrap(None)
}

/// Library list for the UI. Synopses are left out (see
/// `Db::get_library_media`); the detail views call `get_media_overview`.
#[tauri::command]
pub async fn get_all_media(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<crate::db::MediaItem>, String> {
    state.get_library_media()
}

#[derive(serde::Serialize)]
pub struct MediaOverview {
    pub tmdb_overview: Option<String>,
    pub tmdb_overview_en: Option<String>,
}

#[tauri::command]
pub async fn get_media_overview(
    state: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<MediaOverview, String> {
    let (tmdb_overview, tmdb_overview_en) = state
        .get_media_overview(id)?
        .ok_or_else(|| format!("Media item {id} not found"))?;
    Ok(MediaOverview { tmdb_overview, tmdb_overview_en })
}

#[tauri::command]
pub async fn start_indexing(
    state: tauri::State<'_, crate::db::Db>,
    queue_state: tauri::State<'_, crate::downloads::SharedQueue>,
    window: WebviewWindow,
) -> Result<StartIndexingOutcome, String> {
    // Shared with the web handler, the 15-minute scheduler and the reset
    // commands: one index pass at a time, and a reset can't wipe the table
    // under a running one. A press while a pass is running returns at once
    // with `started: false` so the UI shows that pass as running: right
    // after launch the scheduler's pass often started before the window was
    // listening, and the button looked like it did nothing.
    let Some(_guard) = IndexingGuard::try_acquire() else {
        return Ok(StartIndexingOutcome { started: false });
    };
    let result = start_indexing_internal(
        state.inner().clone(),
        Some(window.clone()),
        Some(queue_state.inner().clone()),
    ).await;
    drop(_guard);
    if result.is_ok() {
        spawn_post_index_topups(state.inner().clone(), Some(window));
    }
    result.map(|()| StartIndexingOutcome { started: true })
}

/// Answer of `start_indexing`: `started` is false when another pass (the
/// 15-minute scheduler's, or one from the web GUI) was already running.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct StartIndexingOutcome {
    pub started: bool,
}

/// Whether an index pass is running right now. The library asks on load,
/// because a pass the scheduler started at launch may have sent
/// `index:start` before the window was listening.
#[tauri::command]
pub fn get_indexing_status(
    state: tauri::State<'_, crate::db::Db>,
) -> crate::web::dto::IndexingStatusResponse {
    crate::web::dto::IndexingStatusResponse {
        running: is_indexing_running(),
        last_indexed_at: state.load_last_indexed_at().ok().flatten(),
        library_rev: state.library_revision().ok(),
    }
}

/// After a manual index, run the same top-ups as the automatic 15-minute
/// cycle in `lib.rs`: missing metadata first, then IMDb/TVDB ratings and
/// streaming platforms. This is what lets the library header offer a single
/// "Refresh" button instead of one menu entry per job. Fire-and-forget;
/// each job no-ops when nothing is missing and swallows its own errors
/// (e.g. an API key not configured).
pub fn spawn_post_index_topups(db: crate::db::Db, window: Option<tauri::WebviewWindow>) {
    tauri::async_runtime::spawn(async move {
        refresh_all_metadata_internal(db.clone(), window.clone(), MetadataRefreshMode::Auto).await.ok();
        let (db_r, win_r) = (db.clone(), window.clone());
        tauri::async_runtime::spawn(async move {
            refresh_all_ratings_internal(db_r, win_r, RatingsRefreshMode::Auto).await.ok();
        });
        refresh_watch_providers_internal(db, window).await.ok();
    });
}

#[tauri::command]
pub async fn rematch_all(
    state: tauri::State<'_, crate::db::Db>,
    window: WebviewWindow,
) -> Result<(), String> {
    rematch_all_internal(state.inner().clone(), Some(window)).await
}

pub async fn rematch_all_internal(
    db: crate::db::Db,
    window: Option<tauri::WebviewWindow>,
) -> Result<(), String> {
    let config = db.load_config()?;
    let items = db.get_all_media()?;
    let items: Vec<_> = items
        .into_iter()
        .filter(|item| item.manual_match.unwrap_or(0) == 0)
        .collect();
    let total = items.len();

    emit_index_log(&window, format!("🔄 Re-matching {} items with TMDB…", total));

    for (i, item) in items.into_iter().enumerate() {
        let title = item.tmdb_title.clone()
            .or_else(|| item.title.clone())
            .unwrap_or_else(|| item.filename.clone());

        // Determine media_type: prefer stored value, fallback to "movie"
        let mtype = item.media_type.clone()
            .or_else(|| item.tmdb_type.clone())
            .unwrap_or_else(|| "movie".to_string());

        // TMDB search type: documentary series search as TV, documentary films as movie
        let parsed = crate::parser::parse_media_path(&item.ftp_path, &item.filename);
        let tmdb_search_type = match plain_media_type(&mtype) {
            "tv" => "tv",
            "documentary" => if parsed.season.is_some() { "tv" } else { "movie" },
            _ => "movie",
        };
        let year = item.year.map(|y| y as u16);

        emit_index_log(
            &window,
            format!("🌐 [{}/{}] Matching: {} ({})", i + 1, total, title, mtype),
        );

        // Rate limit: 40 req/10s
        tokio::time::sleep(std::time::Duration::from_millis(260)).await;

        let api_key = &config.tmdb_api_key;
        let result = LookupCache::default()
            .tmdb_match(&config, api_key, FileIds::from_parsed(&parsed), &title, year, tmdb_search_type)
            .await;

        if let Ok(Some((movie, actual_type))) = result {
            emit_index_log(
                &window,
                format!(
                    "✓ Matched: {} → {} ({})",
                    title,
                    movie.title,
                    movie.release_date.as_deref().unwrap_or("?")
                ),
            );
            db.update_tmdb_auto(item.id, &movie, &actual_type).ok();
            let (omdb, tvdb) = match movie.imdb_id.as_deref() {
                Some(imdb) if !imdb.is_empty() =>
                    enrich_extra_ratings(&db, &config, item.id, imdb, window.as_ref()).await,
                _ => (None, None),
            };
            if let Some(ref w) = window {
                w.emit("index:update", serde_json::json!({
                    "id": item.id,
                    "tmdb_id": movie.id,
                    "imdb_id": movie.imdb_id,
                    "tmdb_title": movie.title,
                    "tmdb_title_en": movie.title_en,
                    "tmdb_poster": movie.poster_path,
                    "tmdb_poster_en": movie.poster_path_en,
                    "tmdb_rating": movie.vote_average,
                    "tmdb_overview": movie.overview,
                    "tmdb_overview_en": movie.overview_en,
                    "tmdb_genres": movie.genre_ids,
                    "tmdb_watch_providers": movie.watch_providers,
                    "tmdb_watch_countries": movie.watch_countries,
                    "tmdb_release_date": movie.release_date,
                    "tmdb_type": actual_type,
                    "imdb_rating": omdb.as_ref().and_then(|o| o.imdb_rating),
                    "imdb_votes":  omdb.as_ref().and_then(|o| o.imdb_votes),
                    "tvdb_id":     tvdb.as_ref().and_then(|t| t.tvdb_id),
                    "tvdb_rating": tvdb.as_ref().and_then(|t| t.rating),
                })).ok();
            }
        } else {
            emit_index_log(&window, format!("⚠ No match found for: {}", title));
        }
    }

    emit_index_log(&window, format!("✓ Re-match complete — {} items processed", total));
    Ok(())
}

pub async fn start_indexing_internal(
    db: crate::db::Db,
    window: Option<tauri::WebviewWindow>,
    queue: Option<crate::downloads::SharedQueue>,
) -> Result<(), String> {
    let _turn = PASS.lock().await;
    let result = run_index_passes(db.clone(), window, queue).await;
    match &result {
        Ok(()) => {
            println!("[index] Index pass finished");
            // Requests for titles that are now in the library close on their own.
            tokio::spawn(async move { crate::peticiones::sync_library(&db).await });
        }
        Err(e) => eprintln!("[index] Index pass failed: {e}"),
    }
    result
}

/// Held by whatever is adding FTP files to the library: a full pass or
/// [`index_announced`]. A full pass waits for its turn (seconds at most), so
/// it never takes a file added halfway through its crawl for a deleted one.
static PASS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Adds to the library the files other apps (or this one) say they have just
/// uploaded, without walking the FTP: only their folders are listed, and only
/// those files are added, since the rest of the folder may still be uploading.
/// Nothing is removed; full passes do that.
///
/// `paths` are looked for in the account's own FTP, so a wrong one adds
/// nothing. `None`: another pass is running, try later. Otherwise, how many
/// files were new.
pub(crate) async fn index_announced(
    db: &crate::db::Db,
    window: Option<tauri::WebviewWindow>,
    queue: Option<crate::downloads::SharedQueue>,
    account_id: i64,
    paths: &[String],
) -> Result<Option<usize>, String> {
    let Ok(_turn) = PASS.try_lock() else { return Ok(None) };
    let stamp = crate::ftp::ConfigStamp::now(account_id);
    let config = db.load_config_for(account_id)?;
    let known = db.library_dirs(account_id)?;
    let wanted: std::collections::BTreeSet<String> =
        paths.iter().flat_map(|p| crate::ftp_changes::here(p, &config.ftp_root, &known)).collect();
    let dirs: std::collections::BTreeSet<String> =
        wanted.iter().filter_map(|p| p.rsplit_once('/')).map(|(dir, _)| if dir.is_empty() { "/" } else { dir }.to_string()).collect();
    if dirs.is_empty() {
        return Ok(Some(0));
    }
    let mut files = crate::ftp::list_dirs(&crate::ftp::FtpEndpoint::from_config(&config), &dirs).await?;
    // Listings give repeated spaces in a name as one.
    let spaced = |p: &str| p.split_whitespace().collect::<Vec<_>>().join(" ");
    let names: std::collections::HashSet<String> = wanted.iter().map(|p| spaced(p)).collect();
    files.retain(|f| names.contains(&spaced(&f.path)));
    if files.is_empty() {
        return Ok(Some(0));
    }
    let ctx = PassContext { quiet: true, ..PassContext::new(db, None, &[]) };
    let stored = store_files(&ctx, account_id, &config, stamp, files).await?;
    println!("[index] {} announced file(s) looked at, {} new", wanted.len(), stored.new_items);
    if stored.new_items > 0 {
        crate::notices::followed(db);
        if let Some(q) = queue {
            trigger_watchlist_auto_downloads(db.clone(), q, window).await;
        }
        let db = db.clone();
        tokio::spawn(async move { crate::peticiones::sync_library(&db).await });
    }
    Ok(Some(stored.new_items))
}

/// How many accounts are crawled at once. Each crawl opens up to 8
/// connections of its own.
const MAX_ACCOUNT_CRAWLS: usize = 2;

/// What the accounts of one index pass share.
struct PassContext {
    db: crate::db::Db,
    window: Option<tauri::WebviewWindow>,
    crawls: tokio::sync::Semaphore,
    /// One per server: two accounts on the same host take turns, since
    /// servers limit the connections they accept from one address.
    hosts: std::collections::HashMap<String, tokio::sync::Mutex<()>>,
    /// The accounts share one SQLite connection, which can only have one
    /// batch open.
    writing: tokio::sync::Mutex<()>,
    // Counters for TMDB enrichment progress events (index:tmdb_progress)
    tmdb_done: Arc<std::sync::atomic::AtomicUsize>,
    tmdb_total: Arc<std::sync::atomic::AtomicUsize>,
    lookups: LookupCache,
    /// Nothing on screen says it is running.
    quiet: bool,
}

impl PassContext {
    fn new(db: &crate::db::Db, window: Option<tauri::WebviewWindow>, accounts: &[crate::accounts::FtpAccount]) -> Self {
        Self {
            db: db.clone(),
            window,
            crawls: tokio::sync::Semaphore::new(MAX_ACCOUNT_CRAWLS),
            hosts: accounts.iter().map(|a| (host_key(&a.host), tokio::sync::Mutex::new(()))).collect(),
            writing: tokio::sync::Mutex::new(()),
            tmdb_done: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            tmdb_total: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            lookups: LookupCache::default(),
            quiet: false,
        }
    }
}

#[derive(Default)]
struct PassTotals {
    total: usize,
    new_items: usize,
    metadata_queued: usize,
    removed: usize,
}

fn host_key(host: &str) -> String {
    host.trim().to_lowercase()
}

/// Indexes every FTP account. They go on independently: one that fails is
/// noted on the account and the rest still finish. The pass as a whole fails
/// only when no account could be indexed.
async fn run_index_passes(
    db: crate::db::Db,
    window: Option<tauri::WebviewWindow>,
    queue: Option<crate::downloads::SharedQueue>,
) -> Result<(), String> {
    db.load_config()?;
    let mut accounts = db.ftp_accounts()?;
    if accounts.len() > 1 {
        // The extra accounts work on their own when the main one isn't set up.
        accounts.retain(|a| !a.host.trim().is_empty());
    }

    if let Some(ref w) = window { w.emit("index:start", serde_json::json!({})).ok(); }
    crate::ws_broadcast("index:start", serde_json::json!({}));

    let ctx = Arc::new(PassContext::new(&db, window.clone(), &accounts));
    let mut passes = Vec::with_capacity(accounts.len());
    for account in accounts {
        let ctx = ctx.clone();
        let pass = tokio::spawn(async move { run_index_pass(&ctx, account.id).await });
        passes.push((account.id, account.name, pass));
    }
    let mut results = Vec::with_capacity(passes.len());
    for (id, name, pass) in passes {
        let result = pass.await.unwrap_or_else(|e| Err(format!("La indexación se ha interrumpido: {e}")));
        db.set_ftp_account_indexed(id, result.as_ref().err().map(String::as_str)).ok();
        results.push((name, result));
    }
    db.purge_orphan_media().ok();

    let mut totals = PassTotals::default();
    let mut failed: Vec<(String, String)> = Vec::new();
    let mut indexed = 0usize;
    for (name, result) in results {
        match result {
            Ok(t) => {
                indexed += 1;
                totals.total += t.total;
                totals.new_items += t.new_items;
                totals.metadata_queued += t.metadata_queued;
                totals.removed += t.removed;
            }
            Err(e) => {
                eprintln!("[index] Account '{name}' failed: {e}");
                failed.push((name, e));
            }
        }
    }

    if indexed == 0 {
        let message = match failed.as_slice() {
            [] => "No hay ninguna cuenta FTP configurada.".to_string(),
            [(_, e)] => e.clone(),
            many => many.iter().map(|(name, e)| format!("{name}: {e}")).collect::<Vec<_>>().join(" · "),
        };
        if let Some(ref w) = window { w.emit("index:error", serde_json::json!({ "message": message })).ok(); }
        crate::ws_broadcast("index:error", serde_json::json!({ "message": message }));
        return Err(message);
    }

    let complete_payload = serde_json::json!({
        "total": totals.total,
        "new_items": totals.new_items,
        "metadata_queued": totals.metadata_queued,
        "removed": totals.removed,
        // Names only: any signed-in user may see these.
        "failed_accounts": failed.iter().map(|(name, _)| name).collect::<Vec<_>>(),
    });
    if let Some(ref w) = window {
        w.emit("index:complete", complete_payload.clone()).ok();
    }
    crate::ws_broadcast("index:complete", complete_payload);

    db.save_last_indexed_at(&chrono::Utc::now().to_rfc3339()).ok();

    crate::notices::followed(&db);

    // Trigger watchlist auto-downloads now that tmdb_ids are fully written.
    if let Some(q) = queue {
        trigger_watchlist_auto_downloads(db, q, window).await;
    }

    Ok(())
}

/// Crawls one account and brings its library rows up to date.
async fn run_index_pass(ctx: &PassContext, account_id: i64) -> Result<PassTotals, String> {
    let PassContext { db, window, .. } = ctx;
    // Taken before the settings: a change saved after this point stops the crawl.
    let stamp = crate::ftp::ConfigStamp::now(account_id);
    let config = db.load_config_for(account_id)?;
    println!(
        "[index] Index pass started: account {account_id}, {}:{} root {}",
        config.ftp_host.trim(),
        config.ftp_port,
        config.ftp_root
    );

    let window_log = window.clone();
    let on_log = Arc::new(move |msg: String| {
        emit_index_log(&window_log, msg);
    });

    let root = config.ftp_root.clone();

    const MAX_RETRIES: u32 = 3;
    const RETRY_DELAY_SECS: u64 = if cfg!(test) { 0 } else { 5 };

    let crate::ftp::FtpCrawl { files, failed_dirs } = {
        // The host first, so waiting for it doesn't hold a crawl slot.
        let _host = match ctx.hosts.get(&host_key(&config.ftp_host)) {
            Some(lock) => Some(lock.lock().await),
            None => None,
        };
        let _slot = ctx.crawls.acquire().await.map_err(|e| e.to_string())?;
        let mut attempt = 0u32;
        loop {
            match crate::ftp::list_files(
                &crate::ftp::FtpEndpoint::from_config(&config),
                &root,
                stamp,
                on_log.clone(),
            )
            .await
            {
                Ok(crawl) => break crawl,
                Err(e) => {
                    attempt += 1;
                    // Retrying would reuse the old settings; the scheduler's
                    // next pass picks up the new ones.
                    if attempt >= MAX_RETRIES || e == crate::ftp::FTP_CONFIG_CHANGED_ERROR {
                        return Err(e);
                    }
                    on_log(format!("⚠ {e} — retrying in {RETRY_DELAY_SECS}s ({attempt}/{MAX_RETRIES})…"));
                    tokio::time::sleep(std::time::Duration::from_secs(RETRY_DELAY_SECS)).await;
                }
            }
        }
    };

    let total = files.len();
    let current_paths: Vec<String> = files.iter().map(|file| file.path.clone()).collect();

    if total == 0 {
        // An empty listing is far more often a wrong root than an emptied
        // server, so the titles already known are kept.
        on_log("⚠ FTP crawl returned 0 media files. Check the root path setting.".to_string());
        return Err("No se ha encontrado ningún vídeo en el FTP. Revisa la carpeta raíz en Ajustes.".to_string());
    }

    let Stored { new_items, metadata_queued } = store_files(ctx, account_id, &config, stamp, files).await?;

    if !failed_dirs.is_empty() {
        on_log(format!(
            "⚠ {} folder(s) could not be listed; their titles are kept until the next complete scan",
            failed_dirs.len()
        ));
    }
    // The listing came from settings that are no longer saved: removing what
    // it lacks would wipe the new server's titles.
    if !stamp.is_current() {
        return Err(crate::ftp::FTP_CONFIG_CHANGED_ERROR.to_string());
    }
    let removed_stale = db.delete_media_missing_from_scan(account_id, &current_paths, &failed_dirs)?;
    if removed_stale > 0 {
        on_log(format!(
            "🧹 Cleanup removed {} stale item{} no longer present on FTP",
            removed_stale,
            if removed_stale == 1 { "" } else { "s" }
        ));
    }

    on_log(format!(
        "✓ Indexing complete — {} files scanned, {} new, {} sent to TMDB, {} stale item{} removed",
        total,
        new_items,
        metadata_queued,
        removed_stale,
        if removed_stale == 1 { "" } else { "s" }
    ));

    Ok(PassTotals { total, new_items, metadata_queued, removed: removed_stale })
}

struct Stored {
    new_items: usize,
    metadata_queued: usize,
}

/// Saves files found on an account's FTP, and looks up on TMDB the ones that
/// need it.
async fn store_files(
    ctx: &PassContext,
    account_id: i64,
    config: &crate::db::AppConfig,
    stamp: crate::ftp::ConfigStamp,
    files: Vec<crate::ftp::FtpFile>,
) -> Result<Stored, String> {
    let PassContext { db, window, tmdb_done, tmdb_total, lookups, .. } = ctx;
    let quiet = ctx.quiet;
    let window_log = window.clone();
    let on_log = Arc::new(move |msg: String| {
        emit_index_log(&window_log, msg);
    });
    let folder_types: std::collections::HashMap<String, String> =
        serde_json::from_str(&config.folder_types).unwrap_or_default();
    let root = config.ftp_root.clone();
    let total = files.len();
    let mut metadata_tasks: Vec<tokio::task::JoinHandle<()>> = Vec::new();
    let mut metadata_queued = 0usize;
    let mut new_items = 0usize;

    // Titles another account already has matched need no TMDB request.
    let twins = db.metadata_twins(account_id).unwrap_or_default();
    let writing = ctx.writing.lock().await;
    if !stamp.is_current() {
        return Err(crate::ftp::FTP_CONFIG_CHANGED_ERROR.to_string());
    }

    // ── IPC progress event batching ────────────────────────────────────────
    // Emit one index:progress event per PROGRESS_BATCH_SIZE files (or at loop
    // end) rather than one per file. The payload is an array so the frontend
    // can apply them all in a single React state update, cutting IPC overhead
    // on large libraries from O(N) individual events to O(N/50).
    const PROGRESS_BATCH_SIZE: usize = 50;
    let mut progress_batch: Vec<serde_json::Value> = Vec::with_capacity(PROGRESS_BATCH_SIZE);

    let flush_progress_batch = |batch: &mut Vec<serde_json::Value>, window: &Option<tauri::WebviewWindow>| {
        if batch.is_empty() { return; }
        if let Some(ref w) = window {
            w.emit("index:progress", serde_json::json!(batch)).ok();
        }
        // Web clients only need the counter (the desktop payload carries the
        // full items and would flood the WS channel).
        if let Some(last) = batch.last().filter(|_| !quiet) {
            crate::ws_broadcast(
                "index:progress",
                serde_json::json!({ "current": last["current"], "total": last["total"] }),
            );
        }
        batch.clear();
    };

    // Wrap the entire upsert loop in a single explicit transaction.
    // Without this, rusqlite commits a transaction per statement (autocommit),
    // producing N WAL write round-trips instead of one.
    db.begin_batch().map_err(|e| {
        on_log(format!("⚠ Failed to begin index transaction: {e}"));
        e
    })?;

    for (i, file) in files.into_iter().enumerate() {
        let parsed = crate::parser::parse_media_path(&file.path, &file.filename);

        // Detect media_type from folder_types mapping (first path segment after root)
        let media_type = detect_media_type(&file.path, &root, &folder_types);
        let looks_episode = looks_like_tv_content(&file.path, &file.filename, &parsed);
        let media_type = match media_type.as_deref() {
            Some("mixed") => if looks_episode { Some("tv".to_string()) } else { Some("movie".to_string()) },
            Some("movie") if looks_episode => Some("tv".to_string()),
            Some("classic") if looks_episode => Some("classic_tv".to_string()),
            Some(t) => Some(t.to_string()),
            None => if looks_episode { Some("tv".to_string()) } else { None },
        };
        let media_type_str = media_type.as_deref();

        // TMDB search type: documentaries with seasons search as TV shows
        let tmdb_search_type = match media_type.as_deref().map(plain_media_type) {
            Some("documentary") => if parsed.season.is_some() { "tv" } else { "movie" },
            Some("tv") => "tv",
            _ => "movie",
        }.to_string();

        let upsert = match db.upsert_media(
            account_id,
            &file.path,
            &file.filename,
            Some(file.size),
            &parsed,
            media_type_str,
            file.modified_at.as_deref(),
            &root,
        ) {
            Ok(upsert) => upsert,
            Err(e) => {
                // Close the batch transaction before bailing out. Left open,
                // every later write from any part of the app (downloads,
                // ratings, web handlers) piled into a transaction that was
                // never committed, and the next index failed to BEGIN.
                db.rollback_batch().ok();
                for task in &metadata_tasks {
                    task.abort();
                }
                return Err(format!("Error guardando {}: {e}", file.path));
            }
        };
        let id = upsert.id;

        on_log(format!("⚙ Indexing [{}/{}]: {}", i + 1, total, parsed.title));

        progress_batch.push(serde_json::json!({
            "id": id,
            "account_id": account_id,
            "current": i + 1,
            "total": total,
            "filename": file.filename,
            "ftp_path": file.path,
            "title": parsed.title,
            "year": parsed.year,
            "season": parsed.season,
            "episode": parsed.episode,
            "episode_end": parsed.episode_end,
            "resolution": parsed.resolution,
            "codec": parsed.codec,
            "audio_codec": parsed.audio_codec,
            "hdr": parsed.hdr,
            // Same shape as the stored row (comma-joined, null when none):
            // the frontend splits it as a string, and an array here crashed
            // the library on the first new card.
            "languages": (!parsed.languages.is_empty()).then(|| parsed.languages.join(",")),
            "release_type": parsed.release_type,
            "release_group": parsed.release_group,
            "media_type": media_type_str,
            "tmdb_type": media_type_str.map(plain_media_type),
        }));

        if progress_batch.len() >= PROGRESS_BATCH_SIZE {
            flush_progress_batch(&mut progress_batch, window);
        }

        if upsert.is_new {
            new_items += 1;
        }

        let twin = twins
            .get(&(parsed.title.to_lowercase(), parsed.year.map(i64::from), tmdb_search_type.clone()))
            // An id in the file name outranks a match by title.
            .filter(|t| {
                parsed.tmdb_id.is_none_or(|id| id as i64 == t.tmdb_id)
                    && (parsed.imdb_id.is_none() || parsed.imdb_id == t.imdb_id)
            });
        let copied = upsert.needs_metadata
            && twin.is_some_and(|t| db.copy_metadata(t.id, id).is_ok());

        if upsert.needs_metadata && !copied {
            metadata_queued += 1;
            let api_key = config.tmdb_api_key.clone();
            let title = parsed.title.clone();
            let year = parsed.year;
            let _mtype = media_type.clone().unwrap_or_else(|| "movie".to_string());
            let tmdb_stype = tmdb_search_type.clone();
            let tagged_tmdb_id = parsed.tmdb_id;
            let tagged_imdb_id = parsed.imdb_id.clone();

            // Whether the file is new or existing, spawn the TMDB enrichment as a
            // background task so it never blocks the index loop.
            // The TMDB throttle (35 ms minimum interval, enforced inside
            // fetch_json_with_retry) handles rate limiting — no artificial sleep needed.
            {
                let window_clone = window.clone();
                let db_clone = db.clone();
                let config_clone = config.clone();
                let on_log_clone = on_log.clone();
                let label = if upsert.is_new { "new" } else { "existing" };
                let tmdb_done_clone = tmdb_done.clone();
                let tmdb_total_clone = tmdb_total.clone();
                let lookups_clone = lookups.clone();
                tmdb_total.fetch_add(1, std::sync::atomic::Ordering::SeqCst);

                metadata_tasks.push(tokio::spawn(async move {
                    on_log_clone(format!("🌐 TMDB ({label}): {title}"));
                    let ids = FileIds { tmdb_id: tagged_tmdb_id, imdb_id: tagged_imdb_id.as_deref() };
                    let result = lookups_clone
                        .tmdb_match(&config_clone, &api_key, ids, &title, year, &tmdb_stype)
                        .await;
                    match result {
                        Ok(Some((movie, actual_type))) => {
                            on_log_clone(format!("🌐 TMDB: {} → {}", title, movie.title));
                            db_clone.update_tmdb_auto(id, &movie, &actual_type).ok();
                            db_clone.mark_metadata_checked(&[id]).ok();
                            let (omdb, tvdb) = match movie.imdb_id.as_deref() {
                                Some(imdb) if !imdb.is_empty() =>
                                    enrich_extra_ratings_cached(&db_clone, &config_clone, id, imdb, window_clone.as_ref(), &lookups_clone).await,
                                _ => (None, None),
                            };
                            if let Some(ref w) = window_clone {
                                w.emit(
                                    "index:update",
                                    serde_json::json!({
                                        "id": id,
                                        "tmdb_id": movie.id,
                                        "imdb_id": movie.imdb_id,
                                        "tmdb_title": movie.title,
                                        "tmdb_title_en": movie.title_en,
                                        "tmdb_poster": movie.poster_path,
                                        "tmdb_poster_en": movie.poster_path_en,
                                        "tmdb_rating": movie.vote_average,
                                        "tmdb_overview": movie.overview,
                                        "tmdb_overview_en": movie.overview_en,
                                        "tmdb_genres": movie.genre_ids,
                    "tmdb_watch_providers": movie.watch_providers,
                    "tmdb_watch_countries": movie.watch_countries,
                                        "tmdb_release_date": movie.release_date,
                                        "tmdb_type": actual_type,
                                        "imdb_rating": omdb.as_ref().and_then(|o| o.imdb_rating),
                                        "imdb_votes":  omdb.as_ref().and_then(|o| o.imdb_votes),
                                        "tvdb_id":     tvdb.as_ref().and_then(|t| t.tvdb_id),
                                        "tvdb_rating": tvdb.as_ref().and_then(|t| t.rating),
                                    }),
                                ).ok();
                            }
                        }
                        Ok(None) => {
                            on_log_clone(format!("⚠ TMDB: no match for \"{}\"", title));
                            db_clone.mark_metadata_checked(&[id]).ok();
                        }
                        Err(e) => {
                            on_log_clone(format!("✗ TMDB error for \"{}\": {}", title, e));
                        }
                    }
                    // Emit progress after task completes (success or failure)
                    let done = tmdb_done_clone.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                    let total_val = tmdb_total_clone.load(std::sync::atomic::Ordering::SeqCst);
                    let tmdb_payload = serde_json::json!({ "done": done, "total": total_val });
                    if let Some(ref w) = window_clone {
                        w.emit("index:tmdb_progress", tmdb_payload.clone()).ok();
                    }
                    if !quiet {
                        crate::ws_broadcast("index:tmdb_progress", tmdb_payload);
                    }
                }));
            }
        }
    }

    // Flush any remaining progress items that didn't fill a full batch.
    flush_progress_batch(&mut progress_batch, window);

    // Commit the batch transaction opened before the upsert loop.
    db.commit_batch().map_err(|e| {
        on_log(format!("⚠ Failed to commit index transaction: {e}"));
        db.rollback_batch().ok();
        e
    })?;

    drop(writing);

    for task in metadata_tasks {
        if task.await.is_err() {
            on_log("⚠ TMDB metadata task failed unexpectedly".to_string());
        }
    }

    Ok(Stored { new_items, metadata_queued })
}

pub fn compute_local_path(
    config: &crate::db::AppConfig,
    ftp_path: &str,
    filename: &str,
    db_media_type: Option<&str>,
    tmdb_genres: Option<&str>,
) -> Result<std::path::PathBuf, String> {
    let base = std::path::PathBuf::from(&config.download_folder);
    if base.as_os_str().is_empty() {
        return Err("Download folder not configured. Open Settings to set it.".into());
    }
    let parsed = crate::parser::parse_media_path(ftp_path, filename);

    // Parse genre IDs from the stored JSON (e.g. "[28,16,878]")
    let item_genre_ids: Vec<i64> = tmdb_genres
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_default();

    // Parse genre routing rules and check for a match
    #[derive(serde::Deserialize)]
    struct GenreDestRule {
        genre_ids: Vec<i64>,
        destination: String,
        media_types: Vec<String>, // "movie", "classic", "tv", "classic_tv", "documentary", "all"
    }
    let rules: Vec<GenreDestRule> = serde_json::from_str(&config.genre_destinations)
        .unwrap_or_default();

    let effective_media_type = db_media_type.unwrap_or("");
    // Classics without a folder of their own are saved like any other film or
    // series, genre rules included.
    let own_folder = match effective_media_type {
        "classic" => config.classic_destination.as_str(),
        "classic_tv" => config.classic_tv_destination.as_str(),
        _ => "",
    };
    let saved_as = if own_folder.is_empty() { plain_media_type(effective_media_type) } else { effective_media_type };
    let genre_base: Option<std::path::PathBuf> = rules.into_iter().find(|rule| {
        if rule.destination.is_empty() { return false; }
        let type_match = rule.media_types.iter().any(|t| {
            t == "all" || t == effective_media_type || t == saved_as
        });
        let genre_match = rule.genre_ids.iter().any(|id| item_genre_ids.contains(id));
        type_match && genre_match
    }).map(|rule| std::path::PathBuf::from(&rule.destination));

    let use_alpha = config.alphabetical_subfolders;

    let alpha_letter = |title: &str| -> String {
        title.chars().find(|c| c.is_alphanumeric())
            .map(|c| if c.is_ascii_digit() { "0-9".to_string() } else { c.to_uppercase().to_string() })
            .unwrap_or_else(|| "#".to_string())
    };

    let local_path = if let Some(season) = parsed.season {
        // TV series (has season) → no alphabetical subfolder
        let season_dir = format!("Season {:02}", season);
        if db_media_type == Some("documentary") {
            let dest = if !config.documentary_destination.is_empty() {
                std::path::PathBuf::from(&config.documentary_destination)
            } else {
                base.join("Documentaries")
            };
            genre_base.unwrap_or(dest).join(&parsed.title).join(season_dir).join(filename)
        } else {
            let dest = if effective_media_type == "classic_tv" && !own_folder.is_empty() {
                std::path::PathBuf::from(own_folder)
            } else if !config.tv_destination.is_empty() {
                std::path::PathBuf::from(&config.tv_destination)
            } else {
                base.join("TV Shows")
            };
            genre_base.unwrap_or(dest).join(&parsed.title).join(season_dir).join(filename)
        }
    } else if db_media_type == Some("documentary") {
        let title = &parsed.title;
        let folder_name = if let Some(y) = parsed.year { format!("{} ({})", title, y) } else { title.clone() };
        let dest = if !config.documentary_destination.is_empty() {
            std::path::PathBuf::from(&config.documentary_destination)
        } else {
            base.join("Documentaries")
        };
        let root = genre_base.unwrap_or(dest);
        if use_alpha {
            root.join(alpha_letter(title)).join(folder_name).join(filename)
        } else {
            root.join(folder_name).join(filename)
        }
    } else {
        let title = &parsed.title;
        let folder_name = if let Some(y) = parsed.year { format!("{} ({})", title, y) } else { title.clone() };
        let dest = if !own_folder.is_empty() {
            std::path::PathBuf::from(own_folder)
        } else if !config.movie_destination.is_empty() {
            std::path::PathBuf::from(&config.movie_destination)
        } else {
            base.join("Movies")
        };
        let root = genre_base.unwrap_or(dest);
        if use_alpha {
            root.join(alpha_letter(title)).join(folder_name).join(filename)
        } else {
            root.join(folder_name).join(filename)
        }
    };
    // suppress unused variable warning for ftp_path
    let _ = ftp_path;
    Ok(local_path)
}

/// Collect the destination roots that must never be removed when pruning empty
/// folders after a delete: the download base (and its default per-type
/// subfolders), the configured per-type destinations, and every genre-routing
/// destination. Mirrors the folder layout produced by [`compute_local_path`].
fn media_dest_roots(config: &crate::db::AppConfig) -> Vec<std::path::PathBuf> {
    use std::path::PathBuf;
    let mut roots: Vec<PathBuf> = Vec::new();
    if !config.download_folder.is_empty() {
        let base = PathBuf::from(&config.download_folder);
        roots.push(base.join("Movies"));
        roots.push(base.join("TV Shows"));
        roots.push(base.join("Documentaries"));
        roots.push(base);
    }
    for dest in [
        &config.movie_destination,
        &config.classic_destination,
        &config.classic_tv_destination,
        &config.tv_destination,
        &config.documentary_destination,
    ] {
        if !dest.is_empty() {
            roots.push(PathBuf::from(dest));
        }
    }
    #[derive(serde::Deserialize)]
    struct GenreDest {
        destination: String,
    }
    if let Ok(rules) = serde_json::from_str::<Vec<GenreDest>>(&config.genre_destinations) {
        for rule in rules {
            if !rule.destination.is_empty() {
                roots.push(PathBuf::from(rule.destination));
            }
        }
    }
    roots
}

/// Remove the empty parent folders left behind after deleting a media file,
/// walking upward from the file's folder. Stops at the first directory that is
/// non-empty, equals one of `roots`, or lies outside every root — so a
/// configured destination (e.g. `…/Movies`) or a folder shared with other
/// titles (e.g. an `A/` alpha bucket still holding another movie) is never
/// removed.
fn prune_empty_media_dirs(file_path: &std::path::Path, roots: &[std::path::PathBuf]) {
    let mut dir = match file_path.parent() {
        Some(p) => p.to_path_buf(),
        None => return,
    };
    loop {
        // Never delete a destination root itself.
        if roots.iter().any(|root| &dir == root) {
            break;
        }
        // Only prune directories that live inside a known destination root.
        if !roots.iter().any(|root| dir.starts_with(root)) {
            break;
        }
        // Stop at the first non-empty (or unreadable) directory.
        match std::fs::read_dir(&dir) {
            Ok(mut entries) => {
                if entries.next().is_some() {
                    break;
                }
            }
            Err(_) => break,
        }
        if std::fs::remove_dir(&dir).is_err() {
            break;
        }
        match dir.parent() {
            Some(p) => dir = p.to_path_buf(),
            None => break,
        }
    }
}

#[tauri::command]
pub async fn queue_download(
    db_state: tauri::State<'_, crate::db::Db>,
    queue_state: tauri::State<'_, crate::downloads::SharedQueue>,
    window: WebviewWindow,
    ftp_path: String,
    filename: String,
    media_title: Option<String>,
    replace_existing: Option<bool>,
    account_id: Option<i64>,
) -> Result<u64, String> {
    let db = db_state.inner().clone();
    let account_id = account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT);
    let config = db.load_config_for(account_id)?;
    let db_media_type: Option<String> = db_state.get_media_type_by_path(account_id, &ftp_path).ok().flatten();
    let tmdb_genres: Option<String> = db_state.get_tmdb_genres_by_path(account_id, &ftp_path).ok().flatten();
    let local_path = compute_local_path(&config, &ftp_path, &filename, db_media_type.as_deref(), tmdb_genres.as_deref())?;

    let local_str = local_path.to_string_lossy().to_string();

    // A paused download of this file goes on from where it was.
    let paused = queue_state.lock().unwrap().find_paused_for(account_id, &ftp_path, &local_str);
    if let Some(id) = paused {
        return restart_download_item(&db, queue_state.inner(), Some(window), id);
    }

    // Deduplicate: if this file (or another FTP file saved to the same local
    // file) is already Queued or Downloading, return the existing id.
    let existing_id = {
        let queue = queue_state.lock().unwrap();
        queue.find_active_for(account_id, &ftp_path, &local_str)
    };
    if let Some(id) = existing_id {
        return Ok(id);
    }

    std::fs::create_dir_all(local_path.parent().unwrap())
        .map_err(|e| format!("Could not create directory: {e}"))?;

    let (id, semaphore, cancel_flag) = {
        let mut queue = queue_state.lock().unwrap();
        let added = queue.add(account_id, ftp_path.clone(), filename.clone(), local_str.clone(), media_title.clone());
        queue.set_requested_by(added.0, 0);
        queue.set_replace_existing(added.0, replace_existing.unwrap_or(false));
        added
    };
    persist_download_state(&db, queue_state.inner());

    let new_item = {
        let queue = queue_state.lock().unwrap();
        queue.items.iter().find(|i| i.id == id).cloned()
    };

    if let Some(item) = new_item {
        window.emit("download:added", &item).ok();
    }

    spawn_download_job_pub(
        db,
        queue_state.inner().clone(),
        Some(window.clone()),
        config,
        id,
        ftp_path,
        local_str,
        semaphore,
        cancel_flag,
    );

    Ok(id)
}

#[tauri::command]
pub async fn get_downloads(
    db: tauri::State<'_, crate::db::Db>,
    queue: tauri::State<'_, crate::downloads::SharedQueue>,
) -> Result<Vec<crate::downloads::DownloadItem>, String> {
    Ok(downloads_snapshot(db.inner(), queue.inner()))
}

/// How often finished downloads are checked against the disk. The list is
/// polled every second or so; the check is a `stat` per finished item.
const FINISHED_AUDIT_INTERVAL: std::time::Duration = std::time::Duration::from_secs(20);
static LAST_FINISHED_AUDIT: LazyLock<Mutex<Option<std::time::Instant>>> =
    LazyLock::new(|| Mutex::new(None));

/// The download list, after turning finished downloads whose file has gone
/// or changed size into failed ones (at most every `FINISHED_AUDIT_INTERVAL`).
pub(crate) fn downloads_snapshot(
    db: &crate::db::Db,
    queue_state: &crate::downloads::SharedQueue,
) -> Vec<crate::downloads::DownloadItem> {
    let due = {
        let mut last = LAST_FINISHED_AUDIT.lock().unwrap();
        let due = last.map_or(true, |at| at.elapsed() >= FINISHED_AUDIT_INTERVAL);
        if due {
            *last = Some(std::time::Instant::now());
        }
        due
    };
    let (items, changed) = {
        let mut queue = queue_state.lock().unwrap();
        let changed = due && queue.flag_broken_finished();
        (queue.items.clone(), changed)
    };
    if changed {
        db.save_download_state(&items).ok();
    }
    items
}

#[tauri::command]
pub async fn cancel_download(
    db: tauri::State<'_, crate::db::Db>,
    window: WebviewWindow,
    queue: tauri::State<'_, crate::downloads::SharedQueue>,
    id: u64,
) -> Result<(), String> {
    cancel_download_item(db.inner(), queue.inner(), Some(&window), id);
    Ok(())
}

#[tauri::command]
pub async fn pause_download(
    db: tauri::State<'_, crate::db::Db>,
    window: WebviewWindow,
    queue: tauri::State<'_, crate::downloads::SharedQueue>,
    id: u64,
) -> Result<(), String> {
    pause_download_item(db.inner(), queue.inner(), Some(&window), id);
    Ok(())
}

#[tauri::command]
pub async fn clear_completed(
    db: tauri::State<'_, crate::db::Db>,
    queue: tauri::State<'_, crate::downloads::SharedQueue>,
) -> Result<(), String> {
    let mut queue = queue.lock().unwrap();
    queue.clear_completed();
    let snapshot = queue.items.clone();
    drop(queue);
    db.save_download_state(&snapshot).ok();
    Ok(())
}

#[tauri::command]
pub async fn delete_download(
    db: tauri::State<'_, crate::db::Db>,
    queue: tauri::State<'_, crate::downloads::SharedQueue>,
    id: u64,
) -> Result<(), String> {
    let queue_state = queue.inner().clone();
    let local_path = {
        let mut queue = queue.lock().unwrap();
        // Cancel any in-progress transfer first so the file handle is released.
        queue.cancel(id);
        let path = queue.items.iter().find(|i| i.id == id).map(|i| i.local_path.clone());
        queue.delete(id);
        let snapshot = queue.items.clone();
        drop(queue);
        db.save_download_state(&snapshot).ok();
        path
    };
    // Delete the file from disk. Ignore errors (file may not exist yet).
    if let Some(path) = local_path {
        std::fs::remove_file(crate::downloads::partial_path(&path)).ok();
        discard_partial(&queue_state, path.clone());
        let path = std::path::PathBuf::from(&path);
        std::fs::remove_file(&path).ok();
        // Clean up the now-empty per-title (and alpha) folders so a deleted
        // movie doesn't leave an orphan empty directory behind. Never touches
        // the configured destination roots.
        if let Ok(config) = db.load_config() {
            prune_empty_media_dirs(&path, &media_dest_roots(&config));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn set_max_concurrent(
    queue: tauri::State<'_, crate::downloads::SharedQueue>,
    max: usize,
) -> Result<(), String> {
    let mut queue = queue.lock().unwrap();
    queue.update_concurrent(max);
    Ok(())
}

#[tauri::command]
pub async fn retry_download(
    db_state: tauri::State<'_, crate::db::Db>,
    queue_state: tauri::State<'_, crate::downloads::SharedQueue>,
    window: WebviewWindow,
    id: u64,
) -> Result<u64, String> {
    restart_download_item(db_state.inner(), queue_state.inner(), Some(window), id)
}

#[tauri::command]
pub async fn open_download_folder(
    app: tauri::AppHandle,
    local_path: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let path = std::path::PathBuf::from(&local_path);
    let folder = if path.is_dir() {
        path
    } else {
        path.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| std::path::PathBuf::from("."))
    };
    app.opener().open_path(folder.to_string_lossy().as_ref(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}


#[tauri::command]
pub async fn clear_item_metadata(
    state: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<(), String> {
    state.clear_item_metadata(id)
}

#[tauri::command]
pub async fn clear_show_metadata(
    state: tauri::State<'_, crate::db::Db>,
    tmdb_id: i64,
) -> Result<usize, String> {
    state.clear_show_metadata(tmdb_id)
}

/// Holds `INDEXING_RUNNING` for one index pass and clears it on drop, even
/// on an early return or a panic. Every entry point (desktop button, web
/// API, 15-minute scheduler) must go through this: two concurrent passes
/// collided on the shared SQLite connection ("cannot start a transaction
/// within a transaction") and the first one to finish cleared the flag
/// while the other was still writing, re-enabling resets mid-index.
pub(crate) struct IndexingGuard(());

impl IndexingGuard {
    pub(crate) fn try_acquire() -> Option<Self> {
        use std::sync::atomic::Ordering;
        crate::INDEXING_RUNNING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| IndexingGuard(()))
    }
}

impl Drop for IndexingGuard {
    fn drop(&mut self) {
        crate::INDEXING_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

pub(crate) fn is_indexing_running() -> bool {
    crate::INDEXING_RUNNING.load(std::sync::atomic::Ordering::SeqCst)
}

/// Refuse destructive resets while an index pass is writing to the library.
pub(crate) fn ensure_not_indexing() -> Result<(), String> {
    if is_indexing_running() {
        return Err("Hay una indexación en curso. Espera a que termine e inténtalo de nuevo.".to_string());
    }
    Ok(())
}

/// Delete every indexed file so the next index re-parses the FTP from scratch.
/// Settings are kept. Returns the number of removed items.
#[tauri::command]
pub async fn reset_library(state: tauri::State<'_, crate::db::Db>) -> Result<usize, String> {
    ensure_not_indexing()?;
    state.reset_library()
}

/// Wipe library + settings and go back to the setup wizard. Web users and
/// the web-GUI block are kept (see `Db::factory_reset`).
#[tauri::command]
pub async fn factory_reset(state: tauri::State<'_, crate::db::Db>) -> Result<(), String> {
    ensure_not_indexing()?;
    state.factory_reset()
}

#[tauri::command]
pub async fn clear_all_metadata(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<usize, String> {
    state.clear_all_metadata()
}

#[tauri::command]
pub async fn refresh_all_metadata(
    state: tauri::State<'_, crate::db::Db>,
    window: WebviewWindow,
) -> Result<(), String> {
    refresh_all_metadata_internal(state.inner().clone(), Some(window), MetadataRefreshMode::Manual).await
}

/// Which rows a metadata refresh looks at.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MetadataRefreshMode {
    /// Background top-up (startup, the 15-minute cycle, after an index):
    /// rows whose last definitive TMDB answer is recent are skipped.
    Auto,
    /// The Settings button: every incomplete row, ignoring the backoff.
    Manual,
}

/// Guard so the startup pass, the post-index top-up and a manual press
/// don't run the same refresh twice in parallel.
static METADATA_REFRESH_RUNNING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// True when an `Auto` metadata refresh should leave a row alone: TMDB gave
/// a definitive answer for it recently. Unmatched rows (no release date) are
/// retried daily; matched rows missing a poster, synopsis, genres… follow
/// the ratings rule (daily for recent releases, weekly otherwise). Without
/// this every 15-minute cycle searched TMDB again for every title it had
/// no match for, and re-fetched every title whose TMDB entry has no
/// synopsis or genres — forever.
fn metadata_recently_checked(
    checked_at: Option<&str>,
    release_date: Option<&str>,
    now: chrono::DateTime<chrono::Utc>,
) -> bool {
    crate::db::checked_within(checked_at, ratings_retry_after(release_date, now), now)
}

pub async fn refresh_all_metadata_internal(
    db: crate::db::Db,
    window: Option<tauri::WebviewWindow>,
    mode: MetadataRefreshMode,
) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    if METADATA_REFRESH_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("Metadata refresh already running".to_string());
    }
    struct RunningGuard;
    impl Drop for RunningGuard {
        fn drop(&mut self) {
            METADATA_REFRESH_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
        }
    }
    let _guard = RunningGuard;

    let config = db.load_config()?;
    let items = db.get_all_media()?;
    let checked = if mode == MetadataRefreshMode::Auto {
        db.metadata_checked_map()?
    } else {
        std::collections::HashMap::new()
    };
    let now = chrono::Utc::now();
    let mut items: Vec<_> = items
        .into_iter()
        .filter(|item| {
            if metadata_recently_checked(
                checked.get(&item.id).map(String::as_str),
                item.tmdb_release_date.as_deref(),
                now,
            ) {
                return false;
            }
            // Always include items that were never matched at all
            if item.tmdb_id.is_none() {
                return true;
            }
            // Include matched items that are missing core display fields.
            // imdb_id, tmdb_title_en, tmdb_overview_en, tmdb_poster_en are intentionally
            // excluded: they are legitimately absent for many items (TV shows have no IMDb ID,
            // non-English originals have no _en variant). Including them caused the same
            // items to be re-fetched every 15 minutes in an infinite loop.
            item.tmdb_title.as_deref().unwrap_or("").is_empty()
                || item.tmdb_poster.as_deref().unwrap_or("").is_empty()
                || item.tmdb_overview.as_deref().unwrap_or("").is_empty()
                || item.tmdb_release_date.as_deref().unwrap_or("").is_empty()
                || item.tmdb_rating.is_none()
                || item.tmdb_genres.as_deref().unwrap_or("").is_empty()
        })
        .collect();

    // Process newest entries first on boot/library refresh.
    items.sort_by(|a, b| {
        let parse_ts = |value: Option<&str>| -> i64 {
            value
                .and_then(|raw| chrono::DateTime::parse_from_rfc3339(raw).ok())
                .map(|dt| dt.with_timezone(&chrono::Utc).timestamp())
                .unwrap_or(0)
        };

        parse_ts(b.indexed_at.as_deref())
            .cmp(&parse_ts(a.indexed_at.as_deref()))
            .then_with(|| b.id.cmp(&a.id))
    });

    let total = items.len();
    emit_index_log(&window, format!("🔄 Refreshing metadata for {} matched items…", total));

    if total == 0 {
        emit_index_log(&window, "✓ Metadata refresh complete — nothing missing".to_string());
        return Ok(());
    }

    // Emit initial progress so the frontend shows the banner immediately
    if let Some(ref w) = window {
        w.emit("metadata:refresh_progress", serde_json::json!({ "done": 0, "total": total })).ok();
    }
    crate::ws_broadcast("metadata:refresh_progress", serde_json::json!({ "done": 0, "total": total }));

    // Episodes of a show share a tmdb_id / search key, so their TMDB and
    // OMDb/TVDB results are fetched once per run (see LookupCache).
    let lookups = LookupCache::default();

    for (i, item) in items.into_iter().enumerate() {
        let media_type = item.tmdb_type
            .clone()
            .or_else(|| item.media_type.as_deref().map(|t| plain_media_type(t).to_string()))
            .unwrap_or_else(|| "movie".to_string());
        let title = item.tmdb_title
            .clone()
            .or_else(|| item.title.clone())
            .unwrap_or_else(|| item.filename.clone());

        emit_index_log(
            &window,
            format!("🌐 [{}/{}] Refreshing metadata: {}", i + 1, total, title),
        );

        // Pace real requests only: a result already in the run cache costs
        // nothing remote, so it skips the delay.
        let cached = item
            .tmdb_id
            .is_some_and(|id| lookups.has_tmdb_by_id(id, &media_type));
        if !cached {
            tokio::time::sleep(std::time::Duration::from_millis(260)).await;
        }

        // Items with no tmdb_id need a full search, not just a detail fetch.
        if item.tmdb_id.is_none() {
            let parsed = crate::parser::parse_media_path(&item.ftp_path, &item.filename);
            let tmdb_search_type = match media_type.as_str() {
                "tv" => "tv",
                "documentary" => if parsed.season.is_some() { "tv" } else { "movie" },
                _ => "movie",
            };
            let year = item.year.map(|y| y as u16);
            let ids = FileIds::from_parsed(&parsed);
            match lookups.tmdb_match(&config, &config.tmdb_api_key, ids, &title, year, tmdb_search_type).await {
                Ok(Some((movie, actual_type))) => {
                    db.update_tmdb_auto(item.id, &movie, &actual_type).ok();
                    db.mark_metadata_checked(&[item.id]).ok();
                    let (omdb, tvdb) = match movie.imdb_id.as_deref() {
                        Some(imdb) if !imdb.is_empty() =>
                            enrich_extra_ratings_cached(&db, &config, item.id, imdb, window.as_ref(), &lookups).await,
                        _ => (None, None),
                    };
                    if let Some(ref w) = window {
                        w.emit("index:update", serde_json::json!({
                            "id": item.id,
                            "tmdb_id": movie.id,
                            "imdb_id": movie.imdb_id,
                            "tmdb_title": movie.title,
                            "tmdb_title_en": movie.title_en,
                            "tmdb_poster": movie.poster_path,
                            "tmdb_poster_en": movie.poster_path_en,
                            "tmdb_rating": movie.vote_average,
                            "tmdb_overview": movie.overview,
                            "tmdb_overview_en": movie.overview_en,
                            "tmdb_genres": movie.genre_ids,
                    "tmdb_watch_providers": movie.watch_providers,
                    "tmdb_watch_countries": movie.watch_countries,
                            "tmdb_release_date": movie.release_date,
                            "tmdb_type": actual_type,
                            "imdb_rating": omdb.as_ref().and_then(|o| o.imdb_rating),
                            "imdb_votes":  omdb.as_ref().and_then(|o| o.imdb_votes),
                            "tvdb_id":     tvdb.as_ref().and_then(|t| t.tvdb_id),
                            "tvdb_rating": tvdb.as_ref().and_then(|t| t.rating),
                        })).ok();
                    }
                }
                Ok(None) => {
                    emit_index_log(&window, format!("⚠ No TMDB match found for: {}", title));
                    db.mark_metadata_checked(&[item.id]).ok();
                }
                Err(err) => {
                    emit_index_log(&window, format!("⚠ TMDB search failed for {}: {}", title, err));
                }
            }
            continue;
        }

        let tmdb_id = item.tmdb_id.unwrap();

        match lookups.tmdb_by_id(&config.tmdb_api_key, tmdb_id, &media_type).await {
            Ok(movie) => {
                db.refresh_tmdb_metadata(
                    item.id,
                    &movie,
                    &media_type,
                    item.manual_match.unwrap_or(0) != 0,
                )?;
                db.mark_metadata_checked(&[item.id]).ok();
                // Only enrich extra ratings when the row is missing them, to
                // keep this 15-minute refresh pass cheap. New matches (the
                // other branch) always enrich.
                // Same backoff as the ratings top-up, so this pass doesn't
                // re-ask OMDb (1 000 requests/day) for titles it just checked.
                let needs_extra_ratings = item.imdb_rating.is_none()
                    && item.tvdb_rating.is_none()
                    && !ratings_recently_checked(
                        item.ratings_fetched_at.as_deref(),
                        item.tmdb_release_date.as_deref(),
                        now,
                    );
                let (omdb, tvdb) = if needs_extra_ratings {
                    match movie.imdb_id.as_deref() {
                        Some(imdb) if !imdb.is_empty() =>
                            enrich_extra_ratings_cached(&db, &config, item.id, imdb, window.as_ref(), &lookups).await,
                        _ => (None, None),
                    }
                } else {
                    (None, None)
                };
                if let Some(ref w) = window {
                    w.emit("index:update", serde_json::json!({
                        "id": item.id,
                        "tmdb_id": movie.id,
                        "imdb_id": movie.imdb_id,
                        "tmdb_title": movie.title,
                        "tmdb_title_en": movie.title_en,
                        "tmdb_poster": movie.poster_path,
                        "tmdb_poster_en": movie.poster_path_en,
                        "tmdb_rating": movie.vote_average,
                        "tmdb_overview": movie.overview,
                        "tmdb_overview_en": movie.overview_en,
                        "tmdb_genres": movie.genre_ids,
                    "tmdb_watch_providers": movie.watch_providers,
                    "tmdb_watch_countries": movie.watch_countries,
                        "tmdb_release_date": movie.release_date,
                        "tmdb_type": media_type,
                        "imdb_rating": omdb.as_ref().and_then(|o| o.imdb_rating),
                        "imdb_votes":  omdb.as_ref().and_then(|o| o.imdb_votes),
                        "tvdb_id":     tvdb.as_ref().and_then(|t| t.tvdb_id),
                        "tvdb_rating": tvdb.as_ref().and_then(|t| t.rating),
                    })).ok();
                }
            }
            Err(err) => {
                emit_index_log(
                    &window,
                    format!("⚠ Metadata refresh failed for {}: {}", title, err),
                );
            }
        }

        // Emit per-item progress
        let refresh_payload = serde_json::json!({ "done": i + 1, "total": total });
        if let Some(ref w) = window {
            w.emit("metadata:refresh_progress", refresh_payload.clone()).ok();
        }
        crate::ws_broadcast("metadata:refresh_progress", refresh_payload);
    }

    emit_index_log(
        &window,
        format!("✓ Metadata refresh complete — {} items processed", total),
    );
    Ok(())
}

/// On-demand backfill: fetch TMDB watch-provider data for every TMDB-matched
/// row that doesn't have it yet. Cheap-per-item (one HTTP call) but uses the
/// shared TMDB throttle, so a 4 000-row library takes a couple of minutes.
#[tauri::command]
pub async fn refresh_watch_providers(
    state: tauri::State<'_, crate::db::Db>,
    window: WebviewWindow,
) -> Result<RefreshProvidersSummary, String> {
    refresh_watch_providers_internal(state.inner().clone(), Some(window)).await
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RefreshProvidersSummary {
    pub total: usize,
    pub updated: usize,
    pub failed: usize,
}

pub async fn refresh_watch_providers_internal(
    db: crate::db::Db,
    window: Option<tauri::WebviewWindow>,
) -> Result<RefreshProvidersSummary, String> {
    let config = db.load_config()?;
    if config.tmdb_api_key.trim().is_empty() {
        return Err("TMDB API key not configured".to_string());
    }

    // Group by (tmdb_id, media_type) so a 60-episode show makes 1 API call,
    // not 60. The bulk update propagates the result to every row sharing the
    // tmdb_id — fixing the prior inconsistency where some episodes of a show
    // ended up with provider data and others NULL after a partial-failure run.
    let pending = db.list_tmdb_ids_needing_watch_providers()?;
    let total = pending.len();
    emit_index_log(
        &window,
        format!("🔄 Refreshing streaming platforms for {} titles…", total),
    );

    if let Some(ref w) = window {
        w.emit(
            "watch_providers:refresh_progress",
            serde_json::json!({ "done": 0, "total": total }),
        )
        .ok();
    }

    let mut updated_rows = 0usize;
    let mut failed = 0usize;

    for (i, (tmdb_id, tmdb_type)) in pending.into_iter().enumerate() {
        let media_type = if plain_media_type(&tmdb_type) == "tv" { "tv" } else { "movie" };
        match crate::tmdb::fetch_watch_providers(&config.tmdb_api_key, tmdb_id, media_type).await {
            Ok(providers) => {
                match db.update_watch_providers_by_tmdb_id(tmdb_id, &providers) {
                    Ok(affected_ids) => {
                        updated_rows += affected_ids.len();
                        if let Some(ref w) = window {
                            for id in affected_ids {
                                w.emit(
                                    "index:update",
                                    serde_json::json!({
                                        "id": id,
                                        "tmdb_watch_providers": providers.ids,
                                        "tmdb_watch_countries": providers.countries,
                                    }),
                                )
                                .ok();
                            }
                        }
                    }
                    Err(err) => {
                        failed += 1;
                        emit_index_log(
                            &window,
                            format!(
                                "⚠ Failed to persist providers for tmdb_id {}: {}",
                                tmdb_id, err
                            ),
                        );
                    }
                }
            }
            Err(err) => {
                failed += 1;
                emit_index_log(
                    &window,
                    format!("⚠ Providers fetch failed for tmdb_id {}: {}", tmdb_id, err),
                );
            }
        }

        if let Some(ref w) = window {
            w.emit(
                "watch_providers:refresh_progress",
                serde_json::json!({ "done": i + 1, "total": total }),
            )
            .ok();
        }
    }

    emit_index_log(
        &window,
        format!(
            "✓ Streaming platform refresh complete — {} rows updated across {} titles, {} failed",
            updated_rows, total, failed
        ),
    );

    Ok(RefreshProvidersSummary {
        total,
        updated: updated_rows,
        failed,
    })
}

#[tauri::command]
pub async fn check_media_badges(
    state: tauri::State<'_, crate::db::Db>,
    items: Vec<MediaBadgeQuery>,
) -> Result<Vec<MediaBadgeResult>, String> {
    let config = state.load_config()?;
    let mut results = Vec::with_capacity(items.len());
    let mut plex_badge_cache: std::collections::HashMap<String, MediaServerCheck> =
        std::collections::HashMap::new();

    for item in items {
        let (downloaded, size_mismatch) = local_copy_state(&config, &item);

        let check = if let Some(cache_key) = plex_badge_cache_key(&item) {
            if let Some(hit) = plex_badge_cache.get(&cache_key).cloned() {
                MediaServerCheck {
                    cache_state: format!("request-hit:{cache_key}"),
                    ..hit
                }
            } else {
                let check = check_media_server_presence(&config, &item).await.unwrap_or(MediaServerCheck {
                    hit: false,
                    plex_hit: false,
                    emby_hit: false,
                    cache_state: "error".to_string(),
                    debug: "media-server-check:error".to_string(),
                });
                plex_badge_cache.insert(cache_key, check.clone());
                check
            }
        } else {
            MediaServerCheck {
                hit: false,
                plex_hit: false,
                emby_hit: false,
                cache_state: "no-cache-key".to_string(),
                debug: "no-cache-key".to_string(),
            }
        };

        results.push(MediaBadgeResult {
            id: item.id,
            downloaded,
            size_mismatch,
            in_emby: check.hit,
            plex_in_library: Some(check.plex_hit),
            emby_in_library: Some(check.emby_hit),
            cache: Some(check.cache_state),
            debug: Some(check.debug),
        });
    }

    Ok(results)
}

#[tauri::command]
pub async fn watchdog_pong(
    window: WebviewWindow,
    state: tauri::State<'_, crate::WatchdogState>,
    nonce: u64,
) -> Result<(), String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    let entry = guard.entry(window.label().to_string()).or_default();
    if entry.awaiting_nonce == Some(nonce) {
        entry.awaiting_nonce = None;
    }
    entry.recovered_once = false;
    Ok(())
}

/// Fan-out search across TMDB, TVDB and OMDb.
///
/// TMDB is the canonical match — display, ratings, and watchlist all key off
/// TMDB ids. So TVDB and OMDb are used as *discovery* sources: when they
/// return a hit with an IMDb id we don't already have in the TMDB results,
/// we look that id up in TMDB and merge it in. The final list is still
/// `Vec<TmdbMovie>` so nothing downstream changes.
///
/// Hits without an IMDb id (rare on TVDB, never on OMDb) are skipped because
/// we can't anchor them to a TMDB row.
#[tauri::command]
pub async fn search_tmdb(
    state: tauri::State<'_, crate::db::Db>,
    query: String,
    media_type: String,
    year: Option<u16>,
) -> Result<Vec<crate::tmdb::TmdbMovie>, String> {
    let config = state.load_config()?;
    let tmdb_key = config.tmdb_api_key.clone();
    let omdb_key = config.omdb_api_key.clone();
    let tvdb_key = config.tvdb_api_key.clone();

    // A pasted IMDb/TMDB id is looked up directly; TVDB/OMDb title discovery
    // has nothing to add to it (a bare number still searches names too).
    if let Some(id) = crate::tmdb::parse_external_id(&query) {
        if !matches!(id, crate::tmdb::ExternalId::Tmdb { explicit: false, .. }) {
            return crate::tmdb::lookup_external_id(&tmdb_key, &id, &media_type).await;
        }
    }

    // 1. Primary TMDB search runs first so its native scoring drives ordering.
    let mut results = crate::tmdb::search_tmdb_or_id(
        &tmdb_key,
        &query,
        &media_type,
        year,
    )
    .await
    .unwrap_or_default();

    // 2. Concurrent discovery on TVDB and OMDb — pulls IMDb ids we can
    //    promote to TMDB matches.
    let tvdb_fut = async {
        if tvdb_key.trim().is_empty() {
            Vec::new()
        } else {
            crate::tvdb::search_by_title(&tvdb_key, &query, &media_type).await
        }
    };
    let omdb_fut = async {
        if omdb_key.trim().is_empty() {
            Vec::new()
        } else {
            let omdb_type = match media_type.as_str() {
                "tv" => "series",
                t => t,
            };
            crate::omdb::search_by_title(&omdb_key, &query, omdb_type).await
        }
    };
    let (tvdb_hits, omdb_hits) = tokio::join!(tvdb_fut, omdb_fut);

    // De-dupe against TMDB hits we already have, then collect candidate IMDb ids.
    let mut already_have: std::collections::HashSet<String> = results
        .iter()
        .filter_map(|m| m.imdb_id.as_ref().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .collect();
    let mut extra_imdb: Vec<String> = Vec::new();
    for (imdb, _title) in tvdb_hits {
        if already_have.insert(imdb.clone()) {
            extra_imdb.push(imdb);
        }
    }
    for (imdb, _title, _year) in omdb_hits {
        if already_have.insert(imdb.clone()) {
            extra_imdb.push(imdb);
        }
    }

    // 3. Resolve each candidate IMDb id back to a full TMDB record.
    //    Done sequentially so the TMDB throttle keeps us under rate-limit
    //    rather than firing N concurrent /find requests.
    if !tmdb_key.trim().is_empty() {
        for imdb_id in extra_imdb {
            match crate::tmdb::find_by_imdb_id(&tmdb_key, &imdb_id, &media_type).await {
                Ok(Some(movie)) => results.push(movie),
                Ok(None) => {} // TVDB/OMDb had it but TMDB doesn't — drop silently.
                Err(e) => {
                    eprintln!("[search] TMDB find_by_imdb_id({imdb_id}) failed: {e}");
                }
            }
        }
    }

    results.truncate(20);
    Ok(results)
}

#[tauri::command]
pub async fn apply_tmdb_match(
    state: tauri::State<'_, crate::db::Db>,
    window: WebviewWindow,
    item_id: i64,
    tmdb_id: i64,
    media_type: String,
) -> Result<(), String> {
    let config = state.load_config()?;
    let movie = crate::tmdb::fetch_movie_by_id(&config.tmdb_api_key, tmdb_id, &media_type).await?;
    state.update_tmdb_manual(item_id, &movie, &media_type)?;
    window.emit(
        "index:update",
        serde_json::json!({
            "id": item_id,
            "tmdb_id": movie.id,
            "imdb_id": movie.imdb_id,
            "tmdb_title": movie.title,
            "tmdb_title_en": movie.title_en,
            "tmdb_poster": movie.poster_path,
            "tmdb_poster_en": movie.poster_path_en,
            "tmdb_rating": movie.vote_average,
            "tmdb_overview": movie.overview,
            "tmdb_overview_en": movie.overview_en,
            "tmdb_genres": movie.genre_ids,
            "tmdb_watch_providers": movie.watch_providers,
            "tmdb_watch_countries": movie.watch_countries,
            "tmdb_release_date": movie.release_date,
            "tmdb_type": media_type,
        }),
    ).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn ftp_list_root_dirs(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<String>, String> {
    let config = state.load_config()?;
    let entries = crate::ftp::list_raw(
        &crate::ftp::FtpEndpoint::from_config(&config),
        &config.ftp_root,
    ).await?;
    Ok(parse_dir_names(entries))
}

/// Directory names from a raw FTP `LIST` (Unix: starts with 'd', Windows:
/// contains '<DIR>'), without `.` and `..`.
pub fn parse_dir_names(entries: Vec<String>) -> Vec<String> {
    entries.into_iter().filter_map(|line| {
        let is_dir = line.starts_with('d') || line.to_uppercase().contains("<DIR>");
        if !is_dir { return None; }
        let parts: Vec<&str> = line.split_whitespace().collect();
        let name_start = if line.starts_with('d') { 8 } else { 3 };
        if parts.len() > name_start {
            let name = parts[name_start..].join(" ");
            if name != "." && name != ".." { Some(name) } else { None }
        } else { None }
    }).collect()
}

#[tauri::command]
pub async fn ftp_list_root_dirs_preview(
    host: String,
    port: u16,
    user: String,
    pass: String,
    root: String,
    tls: Option<bool>,
    tls_accept_invalid_certs: Option<bool>,
) -> Result<Vec<String>, String> {
    let ep = crate::ftp::FtpEndpoint {
        host,
        port,
        user,
        pass,
        tls: tls.unwrap_or(false),
        tls_accept_invalid_certs: tls_accept_invalid_certs.unwrap_or(false),
    };
    let entries = crate::ftp::list_raw(&ep, &root).await?;
    Ok(parse_dir_names(entries))
}

#[tauri::command]
pub async fn get_webgui_config(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<crate::db::WebGuiConfig, String> {
    state.load_webgui_config()
}

#[tauri::command]
pub async fn save_webgui_config(
    state: tauri::State<'_, crate::db::Db>,
    config: crate::db::WebGuiConfig,
) -> Result<(), String> {
    state.save_webgui_config(&config)
}

#[tauri::command]
pub async fn init_webgui_now(
    db: tauri::State<'_, crate::db::Db>,
    queue: tauri::State<'_, crate::downloads::SharedQueue>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::web::spawn_if_enabled(db.inner().clone(), queue.inner().clone(), app);
    Ok(())
}

// ── Watchlist commands ───────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_watchlist(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<crate::db::WatchlistItem>, String> {
    state.get_watchlist(0)
}

#[tauri::command]
pub async fn add_to_watchlist(
    state: tauri::State<'_, crate::db::Db>,
    queue_state: tauri::State<'_, crate::downloads::SharedQueue>,
    app: tauri::AppHandle,
    tmdb_id: i64,
    tmdb_type: String,
    title: String,
    title_en: Option<String>,
    poster: Option<String>,
    overview: Option<String>,
    overview_en: Option<String>,
    status: Option<String>,
    release_date: Option<String>,
    year: Option<i64>,
    latest_season: Option<i64>,
    scope: String,
    auto_download: bool,
    profile_id: Option<i64>,
) -> Result<i64, String> {
    let resolved_profile_id = profile_id.unwrap_or_else(|| {
        state.get_quality_profiles().ok()
            .and_then(|ps| ps.into_iter().next())
            .map(|p| p.id)
            .unwrap_or(1)
    });
    let id = state.add_watchlist_item(
        0,
        tmdb_id,
        &tmdb_type,
        &title,
        title_en.as_deref(),
        poster.as_deref(),
        overview.as_deref(),
        overview_en.as_deref(),
        status.as_deref(),
        release_date.as_deref(),
        year,
        latest_season,
        &scope,
        auto_download,
        resolved_profile_id,
    )?;
    // What it already has is not news.
    crate::notices::followed(&state);

    // If auto-download is enabled, immediately check whether any already-indexed
    // files match this new watchlist entry and queue them.
    if auto_download {
        let db = state.inner().clone();
        let queue = queue_state.inner().clone();
        let window = app.get_webview_window("main")
            .filter(|w| w.is_visible().ok().unwrap_or(false));
        tokio::spawn(async move {
            trigger_watchlist_auto_downloads(db, queue, window).await;
        });
    }

    Ok(id)
}

#[tauri::command]
pub async fn remove_from_watchlist(
    state: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<(), String> {
    state.remove_watchlist_item(id, 0)
}

#[tauri::command]
pub async fn update_watchlist_item(
    state: tauri::State<'_, crate::db::Db>,
    queue_state: tauri::State<'_, crate::downloads::SharedQueue>,
    app: tauri::AppHandle,
    id: i64,
    scope: String,
    auto_download: bool,
    profile_id: Option<i64>,
) -> Result<(), String> {
    state.update_watchlist_item(id, 0, &scope, auto_download, profile_id.unwrap_or(1))?;
    // If auto-download was just enabled, immediately scan for matching indexed files.
    if auto_download {
        let db = state.inner().clone();
        let queue = queue_state.inner().clone();
        let window = app.get_webview_window("main")
            .filter(|w| w.is_visible().ok().unwrap_or(false));
        tokio::spawn(async move {
            trigger_watchlist_auto_downloads(db, queue, window).await;
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn get_quality_profiles(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<crate::db::QualityProfile>, String> {
    state.get_quality_profiles()
}

#[tauri::command]
pub async fn create_quality_profile(
    state: tauri::State<'_, crate::db::Db>,
    name: String,
    min_resolution: Option<String>,
    preferred_resolution: Option<String>,
    prefer_hdr: bool,
    preferred_codecs: String,
    preferred_audio_codecs: String,
    preferred_release_types: String,
    min_size_gb: Option<f64>,
    max_size_gb: Option<f64>,
    allow_upgrades: bool,
) -> Result<crate::db::QualityProfile, String> {
    state.create_quality_profile(
        &name,
        min_resolution.as_deref(),
        preferred_resolution.as_deref(),
        prefer_hdr,
        &preferred_codecs,
        &preferred_audio_codecs,
        &preferred_release_types,
        min_size_gb,
        max_size_gb,
        allow_upgrades,
    )
}

#[tauri::command]
pub async fn update_quality_profile(
    state: tauri::State<'_, crate::db::Db>,
    id: i64,
    name: String,
    min_resolution: Option<String>,
    preferred_resolution: Option<String>,
    prefer_hdr: bool,
    preferred_codecs: String,
    preferred_audio_codecs: String,
    preferred_release_types: String,
    min_size_gb: Option<f64>,
    max_size_gb: Option<f64>,
    allow_upgrades: bool,
) -> Result<(), String> {
    state.update_quality_profile(
        id,
        &name,
        min_resolution.as_deref(),
        preferred_resolution.as_deref(),
        prefer_hdr,
        &preferred_codecs,
        &preferred_audio_codecs,
        &preferred_release_types,
        min_size_gb,
        max_size_gb,
        allow_upgrades,
    )
}

#[tauri::command]
pub async fn delete_quality_profile(
    state: tauri::State<'_, crate::db::Db>,
    id: i64,
) -> Result<(), String> {
    state.delete_quality_profile(id)
}

#[tauri::command]
pub async fn check_watchlist_item(
    state: tauri::State<'_, crate::db::Db>,
    tmdb_id: i64,
) -> Result<Option<crate::db::WatchlistItem>, String> {
    state.check_watchlist_item(tmdb_id, 0)
}

#[tauri::command]
pub async fn get_watchlist_coverage(
    state: tauri::State<'_, crate::db::Db>,
    tmdb_id: i64,
) -> Result<Vec<crate::db::WatchlistCoverageItem>, String> {
    state.get_watchlist_library_coverage(tmdb_id)
}

#[tauri::command]
pub async fn get_tv_seasons(
    state: tauri::State<'_, crate::db::Db>,
    tmdb_id: i64,
) -> Result<Vec<crate::tmdb::TmdbSeason>, String> {
    let config = state.load_config()?;
    crate::tmdb::fetch_tv_seasons(&config.tmdb_api_key, tmdb_id).await
}

/// One row of the Descubrir page (recent, trending, upcoming, top rated),
/// for films, series or both, optionally on one streaming platform.
#[tauri::command]
pub async fn get_discover(
    state: tauri::State<'_, crate::db::Db>,
    kind: String,
    media_type: String,
    provider: Option<i64>,
) -> Result<Vec<crate::discover::DiscoverItem>, String> {
    let kind = crate::discover::DiscoverKind::parse(&kind)
        .ok_or_else(|| "Lista de Descubrir desconocida.".to_string())?;
    let media = crate::discover::DiscoverMedia::parse(&media_type)
        .ok_or_else(|| "Tipo de contenido desconocido.".to_string())?;
    let provider = crate::discover::parse_provider(provider)
        .map_err(|_| "Plataforma desconocida.".to_string())?;
    let config = state.load_config()?;
    crate::discover::fetch_list(&config.tmdb_api_key, kind, media, provider).await
}

/// Streaming platforms of the watch region with TMDB's logos (Descubrir).
#[tauri::command]
pub async fn get_discover_providers(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<crate::discover::DiscoverProvider>, String> {
    let config = state.load_config()?;
    crate::discover::fetch_providers(&config.tmdb_api_key).await
}

/// Trailer of a title in the app's language, or in English if there is none.
#[tauri::command]
pub async fn get_trailer(
    state: tauri::State<'_, crate::db::Db>,
    media_type: String,
    tmdb_id: i64,
    language: String,
) -> Result<Option<crate::trailers::Trailer>, String> {
    let media = crate::trailers::parse_media(&media_type)
        .ok_or_else(|| "Tipo de contenido desconocido.".to_string())?;
    let language = crate::trailers::parse_language(&language)
        .ok_or_else(|| "Idioma desconocido.".to_string())?;
    let config = state.load_config()?;
    crate::trailers::fetch(&config.tmdb_api_key, media, tmdb_id, language).await
}

/// Desktop only: the local page that plays a trailer in the app window.
#[tauri::command]
pub async fn get_trailer_player_url(key: String, language: String) -> Result<String, String> {
    crate::trailer_player::url(&key, &language).await
}

enum CopyElsewhere {
    No,
    /// Another program is still fetching it.
    Arriving(String),
    Yes(String),
}

/// Whether the library already has this film or episode without BoxTeam having
/// fetched it: on disk under another name, or in Plex or Emby. A server that
/// doesn't answer doesn't stop the download, as when downloading by hand.
async fn copy_elsewhere(
    db: &crate::db::Db,
    config: &crate::db::AppConfig,
    item: &crate::db::WatchlistAutoItem,
    local: &std::path::Path,
    own: std::collections::HashSet<std::path::PathBuf>,
) -> CopyElsewhere {
    let is_tv = plain_media_type(item.media_type.as_deref().unwrap_or_default()) == "tv" || item.season.is_some();
    let episode = item.season.zip(item.episode);
    if is_tv && episode.is_none() {
        // An unreadable episode number would match the whole series.
        return CopyElsewhere::No;
    }
    let (title, title_en, year, imdb_id) = match db.title_identity(item.account_id, &item.ftp_path) {
        Ok(identity) => identity,
        Err(e) => {
            eprintln!("[watchlist] auto-download: title of '{}': {e}", item.filename);
            return CopyElsewhere::No;
        }
    };

    // <root>/[letter/]Title (year)/file, or <root>/Title/Season NN/file.
    let above = if is_tv || config.alphabetical_subfolders { 3 } else { 2 };
    let roots: Vec<std::path::PathBuf> = local.ancestors().nth(above).map(Into::into).into_iter().collect();
    let base = std::path::PathBuf::from(&config.download_folder);
    let wanted = crate::other_copies::Wanted {
        titles: [title.clone(), title_en.clone()].into_iter().flatten().collect(),
        year,
        imdb_id: imdb_id.clone(),
        tmdb_id: Some(item.tmdb_id),
        episode,
    };
    let on_disk = tokio::task::spawn_blocking(move || crate::other_copies::find(&roots, &base, &wanted, &own)).await;
    let arriving = match on_disk {
        Ok(Some(crate::other_copies::Found::Complete(p))) => return CopyElsewhere::Yes(p.display().to_string()),
        Ok(Some(crate::other_copies::Found::Arriving(p))) => Some(p.display().to_string()),
        Ok(None) => None,
        Err(e) => {
            eprintln!("[watchlist] auto-download: looking for copies of '{}': {e}", item.filename);
            None
        }
    };

    let query = MediaBadgeQuery {
        id: 0,
        ftp_path: item.ftp_path.clone(),
        filename: item.filename.clone(),
        size_bytes: None,
        title,
        title_en,
        year,
        imdb_id,
        tmdb_id: Some(item.tmdb_id),
        media_type: item.media_type.clone(),
    };
    // Asked directly: the badges' answer can be minutes old. Both read the
    // episode from the file name; without one they would match the series.
    if !is_tv || desired_episode_target(&query).is_some() {
        match exists_in_plex(config, &query).await {
            Ok(true) => return CopyElsewhere::Yes("Plex".into()),
            Ok(false) => {}
            Err(e) => eprintln!("[watchlist] auto-download: Plex lookup of '{}': {e}", item.filename),
        }
        match exists_in_emby(config, &query).await {
            Ok(true) => return CopyElsewhere::Yes("Emby".into()),
            Ok(false) => {}
            Err(e) => eprintln!("[watchlist] auto-download: Emby lookup of '{}': {e}", item.filename),
        }
    }
    arriving.map_or(CopyElsewhere::No, CopyElsewhere::Arriving)
}

/// After indexing completes, enqueue FTP files that match a watchlist entry
/// with `auto_download = 1` and are not already queued or being downloaded.
pub async fn trigger_watchlist_auto_downloads(
    db: crate::db::Db,
    queue: crate::downloads::SharedQueue,
    window: Option<tauri::WebviewWindow>,
) {
    use crate::watchlist_quality::{choose, fallback_profile, KnownCopy};

    // Saving a followed title and an index pass can both get here at once;
    // each has to see what the other queued.
    static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _turn = ONE_AT_A_TIME.lock().await;

    let profiles: std::collections::HashMap<i64, crate::db::QualityProfile> =
        match db.get_quality_profiles() {
            Ok(ps) => ps.into_iter().map(|p| (p.id, p)).collect(),
            Err(e) => {
                eprintln!("[watchlist] auto-download: could not load profiles: {e}");
                return;
            }
        };
    // Used when the entry's profile no longer exists.
    let fallback_profile = fallback_profile();

    let candidates = match db.get_watchlist_auto_download_candidates() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[watchlist] auto-download: could not get candidates: {e}");
            return;
        }
    };
    println!("[watchlist] auto-download: {} candidate file(s) matched watchlist entries", candidates.len());
    // Honour "Latest season" scope: without this, a show followed with
    // scope=latest auto-downloaded its whole back catalogue.
    let mut candidates = crate::db::retain_latest_season_candidates(candidates);
    // Requests (Peticiones) marked to download by themselves go through the
    // same best-release pick and grab history.
    match db.get_peticion_auto_download_candidates() {
        Ok(extra) => {
            if !extra.is_empty() {
                println!("[peticiones] auto-download: {} candidate file(s) matched requests", extra.len());
            }
            candidates.extend(extra);
        }
        Err(e) => eprintln!("[peticiones] auto-download: could not get candidates: {e}"),
    }
    // A title both followed and requested must not be offered twice.
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|c| seen.insert((c.account_id, c.ftp_path.clone())));
    // Between two equally good releases the first one wins: prefer the
    // default account's.
    let default_account = db.default_ftp_account().unwrap_or(crate::accounts::MAIN_ACCOUNT);
    candidates.sort_by_key(|c| c.account_id != default_account);

    // Group candidates by (tmdb_id, season, episode) so we pick the best
    // quality version for each distinct piece of content.
    use std::collections::HashMap;
    type GroupKey = (i64, Option<i64>, Option<i64>);
    let mut groups: HashMap<GroupKey, Vec<crate::db::WatchlistAutoItem>> = HashMap::new();
    for item in candidates {
        let key = (item.tmdb_id, item.season, item.episode);
        groups.entry(key).or_default().push(item);
    }

    for (_key, group) in groups {
        // All items in a group share the same watchlist entry → same profile.
        let profile_id = group[0].profile_id;
        let profile = profiles.get(&profile_id).unwrap_or(&fallback_profile);

        // Releases that can be saved, each with its account's settings and
        // the local file it would be.
        let mut releases = Vec::new();
        let mut configs = Vec::new();
        let mut paths = Vec::new();
        for c in group {
            let config = match db.load_config_for(c.account_id) {
                Ok(config) => config,
                Err(e) => {
                    eprintln!("[watchlist] auto-download: account of '{}': {e}", c.filename);
                    continue;
                }
            };
            match compute_local_path(&config, &c.ftp_path, &c.filename, c.media_type.as_deref(), c.tmdb_genres.as_deref()) {
                Ok(p) => paths.push(p.to_string_lossy().to_string()),
                Err(e) => {
                    eprintln!("[watchlist] auto-download: local_path error for {}: {e}", c.ftp_path);
                    continue;
                }
            }
            releases.push(c);
            configs.push(config);
        }
        let Some(first) = releases.first() else { continue };

        // Stable, root-independent identity for grab-history dedup.
        let rels: Vec<String> = releases.iter().zip(&configs)
            .map(|(c, config)| c.ftp_relative_path.clone()
                .unwrap_or_else(|| crate::db::Db::compute_relative_path(&c.ftp_path, &config.ftp_root)))
            .collect();
        // If the history can't be read, downloading blindly could repeat
        // everything: leave this title for the next pass.
        let tried: Result<Vec<bool>, String> = rels.iter().map(|r| db.is_watchlist_grabbed(r)).collect();
        let grabs = db.watchlist_grabs_of(first.tmdb_id, first.season, first.episode);
        let (tried, grabs) = match (tried, grabs) {
            (Ok(t), Ok(g)) => (t, g),
            (Err(e), _) | (_, Err(e)) => {
                eprintln!("[watchlist] auto-download: grab history of '{}': {e}", first.filename);
                continue;
            }
        };

        // Every copy there is of this film or episode: fetched before, picked
        // by hand, or on its way.
        let copies: Vec<KnownCopy> = {
            let q = queue.lock().unwrap();
            let entry = |ftp_path: &str, local: &str| q.items.iter().rev()
                .find(|i| i.ftp_path == ftp_path || i.local_path == local);
            let copy = |release: crate::db::WatchlistAutoItem, local: &str, grabbed: bool| {
                let item = entry(&release.ftp_path, local);
                let local_path = item.map_or_else(|| local.to_string(), |i| i.local_path.clone());
                KnownCopy {
                    on_disk: std::path::Path::new(&local_path).exists(),
                    busy: item.is_some_and(|i| matches!(
                        i.status,
                        crate::downloads::DownloadStatus::Queued
                            | crate::downloads::DownloadStatus::Downloading
                            | crate::downloads::DownloadStatus::Paused
                    )),
                    automatic: grabbed && item.map_or(true, |i| i.requested_by.is_none()),
                    local_path,
                    release,
                }
            };
            let mut copies: Vec<KnownCopy> = releases.iter().zip(&paths)
                .map(|(c, p)| copy(c.clone(), p, grabs.iter().any(|g| g.ftp_path == c.ftp_path)))
                .filter(|c| c.on_disk || c.busy)
                .collect();
            for g in &grabs {
                if releases.iter().any(|c| c.ftp_path == g.ftp_path) {
                    continue;
                }
                // No longer on the server, or under another name: what it was
                // is read from its file name.
                let p = crate::parser::parse_media_path(&g.ftp_path, &g.filename);
                let mut old = first.clone();
                old.ftp_path = g.ftp_path.clone();
                old.filename = g.filename.clone();
                old.resolution = p.resolution;
                old.release_type = p.release_type;
                old.hdr = p.hdr;
                old.codec = p.codec;
                old.audio_codec = p.audio_codec;
                old.size_bytes = None;
                let Ok(local) = compute_local_path(
                    &configs[0], &g.ftp_path, &g.filename, old.media_type.as_deref(), old.tmdb_genres.as_deref(),
                ) else { continue };
                let mut c = copy(old, &local.to_string_lossy(), true);
                c.release.size_bytes = std::fs::metadata(&c.local_path).ok().map(|m| m.len() as i64);
                copies.push(c);
            }
            copies
        };

        let Some(pick) = choose(&releases, &tried, &paths, &copies, profile) else { continue };
        let item = &releases[pick.index];
        let config = &configs[pick.index];
        let rel = &rels[pick.index];
        let local_str = paths[pick.index].clone();
        // Something new for BoxTeam may not be new for the library: another
        // program can have it already. (An improvement replaces BoxTeam's own
        // copy, so there is nothing to look for.)
        if pick.replaces.is_empty() {
            let own = {
                let q = queue.lock().unwrap();
                q.items.iter().map(|i| i.local_path.clone()).chain(paths.iter().cloned())
                    .flat_map(|p| [crate::downloads::partial_path(&p).into(), p.into()])
                    .collect()
            };
            match copy_elsewhere(&db, config, item, std::path::Path::new(&local_str), own).await {
                CopyElsewhere::No => {}
                CopyElsewhere::Arriving(what) => {
                    println!("[watchlist] auto-download: '{}' left for later, on its way elsewhere: {what}", item.filename);
                    continue;
                }
                CopyElsewhere::Yes(what) => {
                    println!("[watchlist] auto-download: '{}' skipped, already in the library: {what}", item.filename);
                    // Settled, like a grab: it isn't looked up on every pass,
                    // nor downloaded once it has been watched and deleted.
                    db.record_watchlist_grab(rel, &item.ftp_path, item.tmdb_id, &item.filename).ok();
                    continue;
                }
            }
        }
        if !pick.replaces.is_empty() {
            println!("[watchlist] auto-download: '{}' improves on {:?}", item.filename, pick.replaces);
        }

        if let Some(parent) = std::path::Path::new(&local_str).parent() {
            std::fs::create_dir_all(parent).ok();
        }

        let (id, semaphore, cancel_flag) = {
            let mut q = queue.lock().unwrap();
            let added = q.add(
                item.account_id,
                item.ftp_path.clone(),
                item.filename.clone(),
                local_str.clone(),
                item.media_title.clone(),
            );
            q.set_replaces(added.0, pick.replaces);
            added
        };

        persist_download_state(&db, &queue);

        // Record the grab so this release is never auto-downloaded again, even
        // if the file is later moved/deleted or its computed path changes.
        db.record_watchlist_grab(rel, &item.ftp_path, item.tmdb_id, &item.filename).ok();

        if let Some(ref w) = window {
            let q = queue.lock().unwrap();
            if let Some(download_item) = q.items.iter().find(|i| i.id == id).cloned() {
                drop(q);
                w.emit("download:added", &download_item).ok();
            }
        }

        spawn_download_job_pub(
            db.clone(),
            queue.clone(),
            window.clone(),
            config.clone(),
            id,
            item.ftp_path.clone(),
            local_str,
            semaphore,
            cancel_flag,
        );

        println!("[watchlist] auto-queued (profile_id={profile_id}): {}", item.ftp_path);
    }
}

// ── Fix 4: indexing loop decoupling tests ────────────────────────────────────
//
// ─── Analysis / Upload / Telegram commands ────────────────────────────────────

/// Returns the ffprobe version string if found in PATH, or null.
#[tauri::command]
pub fn check_ffprobe() -> Option<String> {
    crate::analysis::check_ffprobe()
}

/// Attempt to install ffmpeg via the system package manager (Homebrew on macOS,
/// apt-get on Linux). Returns a success message or an error string.
#[tauri::command]
pub async fn install_ffprobe() -> Result<String, String> {
    crate::analysis::install_ffmpeg().await
}

/// Run ffprobe on a local file and return media info.
#[tauri::command]
pub fn analyze_local_file(path: String) -> Result<crate::analysis::LocalMediaInfo, String> {
    crate::analysis::ffprobe_analyze(&path)
}

/// List video files inside a local directory, sorted by name.
/// Recursively collects absolute paths to video files under `dir`.
fn collect_video_files_recursive(
    dir: &std::path::Path,
    out: &mut Vec<String>,
    video_exts: &[&str],
) {
    let Ok(read) = std::fs::read_dir(dir) else { return };
    for entry in read.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_video_files_recursive(&p, out, video_exts);
        } else if p.is_file() {
            let is_video = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| video_exts.contains(&e.to_lowercase().as_str()))
                .unwrap_or(false);
            if is_video {
                if let Some(s) = p.to_str() {
                    out.push(s.to_string());
                }
            }
        }
    }
}

/// Returns a sorted list of absolute paths to all video files under `dir` (recursive).
#[tauri::command]
pub fn list_local_video_files(dir: String) -> Result<Vec<String>, String> {
    const VIDEO_EXTS: &[&str] = &["mkv", "mp4", "avi", "m2ts", "mov", "ts"];
    let mut entries: Vec<String> = Vec::new();
    collect_video_files_recursive(std::path::Path::new(&dir), &mut entries, VIDEO_EXTS);
    entries.sort();
    Ok(entries)
}

#[tauri::command]
pub async fn check_ftp_write_permission(
    account_id: Option<i64>,
    state: tauri::State<'_, crate::db::Db>,
) -> Result<bool, String> {
    let config = state.load_config_for(account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT))?;
    crate::ftp::check_write_permission(
        &crate::ftp::FtpEndpoint::from_config(&config),
        &config.ftp_root,
    )
    .await
}

/// Full permission report for Settings → FTP (list / mkdir / upload /
/// download / delete), measured against the saved configuration.
#[tauri::command]
pub async fn get_ftp_permissions(
    account_id: Option<i64>,
    state: tauri::State<'_, crate::db::Db>,
) -> Result<crate::ftp::FtpPermissions, String> {
    let config = state.load_config_for(account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT))?;
    Ok(crate::ftp::probe_permissions(
        &crate::ftp::FtpEndpoint::from_config(&config),
        &config.ftp_root,
    )
    .await)
}

// ─── Upload destination suggestion ───────────────────────────────────────────

#[derive(serde::Serialize)]
pub struct UploadSuggestion {
    pub dest: String,
    pub media_type: String, // "movie" | "classic" | "tv" | "documentary"
    pub detected_title: Option<String>,
    pub detected_season: Option<u32>,
    pub detected_episode: Option<u32>,
    pub detected_year: Option<u32>,
    /// Release type detected from the filename (e.g. "BDREMUX", "WEB-DL", "BDRip")
    pub detected_release_type: Option<String>,
    /// Resolution detected from the filename (e.g. "1080p", "4K")
    pub detected_resolution: Option<String>,
    /// Video codec detected from the filename (e.g. "HEVC", "AVC")
    pub detected_codec: Option<String>,
    /// Audio codec detected from the filename (e.g. "DTS", "AC3")
    pub detected_audio_codec: Option<String>,
    /// Channel layout from the filename ("5.1"), used when ffprobe is missing.
    pub detected_audio_channels: Option<String>,
    /// Languages detected from the filename (e.g. ["spa", "eng"])
    pub detected_languages: Vec<String>,
    /// HDR type detected from the filename (e.g. "HDR", "DV")
    pub detected_hdr: Option<String>,
    /// Base FTP folder configured for movies (sanitised, empty if not set)
    pub movie_dest: String,
    /// FTP folder for classic films (empty if the server has none)
    pub classic_dest: String,
    /// FTP folder for classic series (empty if the server has none)
    pub classic_tv_dest: String,
    /// Base FTP folder configured for TV shows (sanitised, empty if not set)
    pub tv_dest: String,
    /// TV base + resolved category subfolder (e.g. tv_dest/Temporadas en emision).
    /// Season folder uploads should go directly inside this path.
    pub tv_category_dest: String,
    /// All configured FTP folder paths (ftp_root/folder_name) from the folder_types config.
    /// Used by the frontend to populate dest input suggestions.
    pub folder_options: Vec<String>,
}

/// Normalise a string for fuzzy folder matching: lowercase, strip non-alphanumeric, collapse spaces.
fn strip_diacritic(c: char) -> char {
    match c {
        'á' | 'à' | 'ä' | 'â' | 'Á' | 'À' | 'Ä' | 'Â' => 'a',
        'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
        'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
        'ó' | 'ò' | 'ö' | 'ô' | 'Ó' | 'Ò' | 'Ö' | 'Ô' => 'o',
        'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
        'ñ' | 'Ñ' => 'n',
        other => other,
    }
}

fn normalise_for_match(s: &str) -> String {
    s.chars()
        .map(strip_diacritic)
        .map(|c| if c.is_alphanumeric() { c.to_ascii_lowercase() } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Count how many tokens from `query` appear in `candidate` (exact word match after normalisation).
fn token_overlap(query: &str, candidate: &str) -> usize {
    let q_tokens: Vec<&str> = query.split_whitespace().collect();
    let c_tokens: Vec<&str> = candidate.split_whitespace().collect();
    q_tokens.iter().filter(|t| c_tokens.contains(t)).count()
}

/// Given a list of raw FTP LIST lines, extract directory names.
fn extract_dir_names(raw: &[String]) -> Vec<String> {
    raw.iter()
        .filter_map(|line| {
            let is_dir = line.starts_with('d') || line.to_uppercase().contains("<DIR>");
            if !is_dir { return None; }
            let parts: Vec<&str> = line.split_whitespace().collect();
            let name_start = if line.starts_with('d') { 8 } else { 3 };
            if parts.len() > name_start {
                let name = parts[name_start..].join(" ");
                if name != "." && name != ".." && !name.is_empty() {
                    Some(name)
                } else {
                    None
                }
            } else {
                None
            }
        })
        .collect()
}

/// Folders in an account's root. Kept for a few minutes, because the upload
/// form asks once per file. Empty when the server can't be listed.
async fn root_folders(account_id: i64, ep: &crate::ftp::FtpEndpoint, root: &str) -> Vec<String> {
    type Listed = std::collections::HashMap<String, (std::time::Instant, Vec<String>)>;
    static CACHE: LazyLock<tokio::sync::Mutex<Listed>> = LazyLock::new(Default::default);
    let key = format!("{account_id}|{}:{}|{}|{root}", ep.host, ep.port, ep.user);
    // Held while listing, so files analysed at once share one connection.
    let mut cache = CACHE.lock().await;
    if let Some((at, dirs)) = cache.get(&key) {
        if at.elapsed() < std::time::Duration::from_secs(300) {
            return dirs.clone();
        }
    }
    let root = if root.is_empty() { "/" } else { root };
    let Ok(raw) = crate::ftp::list_raw(ep, root).await else { return Vec::new() };
    let dirs = extract_dir_names(&raw);
    cache.insert(key, (std::time::Instant::now(), dirs.clone()));
    dirs
}

/// Find the closest matching show directory name in `dirs` for `show_title`.
/// Returns the dir name with the highest token overlap (minimum 1 token match).
fn fuzzy_best_show(show_title: &str, dirs: &[String]) -> Option<String> {
    let norm_query = normalise_for_match(show_title);
    let mut best: Option<(usize, &String)> = None;
    for dir in dirs {
        let norm_dir = normalise_for_match(dir);
        let overlap = token_overlap(&norm_query, &norm_dir);
        if overlap == 0 { continue; }
        if best.map_or(true, |(best_score, _)| overlap > best_score) {
            best = Some((overlap, dir));
        }
    }
    best.map(|(_, dir)| dir.clone())
}

/// Given a local file or folder path, suggest an FTP destination path and
/// detect whether it's a movie, TV show, or documentary.
#[tauri::command]
pub async fn suggest_upload_destination(
    local_path: String,
    account_id: Option<i64>,
    state: tauri::State<'_, crate::db::Db>,
) -> Result<UploadSuggestion, String> {
    use std::path::Path;
    let account_id = account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT);
    let config = state.load_config_for(account_id)?;
    let p = Path::new(&local_path);

    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
    let mut parsed = crate::parser::parse_media_path("", &name);

    // Scan directory contents to detect season/episode and quality metadata.
    // Priority: episode files (richest metadata) > season subfolder names > recurse into subfolders.
    if p.is_dir() {
        let top_entries: Vec<_> = std::fs::read_dir(&local_path)
            .into_iter().flatten().flatten().collect();

        // Pass 1: iterate all entries once.
        // — Episode FILES: extract full metadata and stop.
        // — Season DIRECTORIES: record season number and try to extract resolution
        //   from the folder name itself (e.g. "S01 2160p"), but keep going so we
        //   can still find episode files with richer info.
        for entry in &top_entries {
            let entry_name = entry.file_name().to_string_lossy().to_string();
            let lower = entry_name.to_lowercase();
            let is_file = entry.file_type().map(|t| t.is_file()).unwrap_or(false);
            let is_dir  = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);

            // Episode file with a season/episode pattern — stop here, it has everything.
            if is_file {
                let ep = crate::parser::parse_media_path("", &entry_name);
                if ep.season.is_some() || ep.episode.is_some() {
                    if parsed.season.is_none() { parsed.season = ep.season.or(Some(1)); }
                    if parsed.episode.is_none() { parsed.episode = ep.episode; }
                    if parsed.resolution.is_none() { parsed.resolution = ep.resolution; }
                    if parsed.codec.is_none() { parsed.codec = ep.codec; }
                    if parsed.audio_codec.is_none() { parsed.audio_codec = ep.audio_codec; parsed.audio_channels = ep.audio_channels; }
                    if parsed.release_type.is_none() { parsed.release_type = ep.release_type; }
                    break; // episode files are the richest source of truth
                }
            }

            // Season subfolder (must actually be a directory to avoid confusing
            // episode files like "S01E01.foo.mkv" with season folders).
            if is_dir && (
                lower.starts_with("season")
                || lower.starts_with("temporada")
                || (lower.len() >= 2 && lower.starts_with('s') && lower.chars().nth(1).map_or(false, |c| c.is_ascii_digit()))
            ) {
                if parsed.season.is_none() {
                    // Extract first run of digits as the season number.
                    let digits: String = entry_name.chars()
                        .skip_while(|c| !c.is_ascii_digit())
                        .take_while(|c| c.is_ascii_digit())
                        .collect();
                    let n: Option<u8> = digits.parse().ok();
                    parsed.season = n.or(Some(1));
                }
                // Season folder names sometimes encode quality ("S01 2160p").
                let sf = crate::parser::parse_media_path("", &entry_name);
                if parsed.resolution.is_none() { parsed.resolution = sf.resolution; }
                if parsed.codec.is_none()      { parsed.codec = sf.codec; }
                // Don't break — keep looking for episode files that have richer info.
            }
        }

        // Pass 2: if we know it's TV but still have no resolution, recurse one
        // level into any subdirectory to find episode filenames there.
        if parsed.season.is_some() && parsed.resolution.is_none() {
            'outer: for entry in &top_entries {
                if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) { continue; }
                if let Ok(sub_entries) = std::fs::read_dir(entry.path()) {
                    for sub in sub_entries.flatten() {
                        if !sub.file_type().map(|t| t.is_file()).unwrap_or(false) { continue; }
                        let sub_name = sub.file_name().to_string_lossy().to_string();
                        let ep = crate::parser::parse_media_path("", &sub_name);
                        if parsed.resolution.is_none() { parsed.resolution = ep.resolution; }
                        if parsed.codec.is_none()      { parsed.codec = ep.codec; }
                        if parsed.audio_codec.is_none(){ parsed.audio_codec = ep.audio_codec; parsed.audio_channels = ep.audio_channels; }
                        if parsed.release_type.is_none(){ parsed.release_type = ep.release_type; }
                        if parsed.resolution.is_some() { break 'outer; }
                    }
                }
            }
        }
    }

    let media_type = if parsed.season.is_some() || parsed.episode.is_some() {
        "tv"
    } else {
        "movie"
    };

    // ── Build FTP destinations from folder_types + ftp_root ──────────────
    let folder_map: std::collections::HashMap<String, String> =
        serde_json::from_str(&config.folder_types).unwrap_or_default();
    let ftp_root = config.ftp_root.trim_end_matches('/').to_string();

    // Score a folder name against parsed file metadata — higher is better.
    let score_folder = |folder: &str| -> i32 {
        let fl = folder.to_lowercase();
        let mut score = 0i32;
        // Resolution
        if let Some(ref res) = parsed.resolution {
            let rl = res.to_lowercase();
            if rl.contains("2160") || rl.contains("4k") || rl.contains("uhd") {
                if fl.contains("2160") || fl.contains("4k") || fl.contains("uhd") {
                    score += 20;
                } else if fl.contains("1080") {
                    score -= 20; // strong penalty: 1080p folder is wrong for 4K content
                } else {
                    score -= 5; // mild penalty for non-4K folders without explicit resolution
                }
            } else if rl.contains("1080") {
                if fl.contains("1080") {
                    score += 20;
                } else if fl.contains("2160") || fl.contains("4k") || fl.contains("uhd") {
                    score -= 20; // strong penalty: 4K folder is wrong for 1080p content
                }
            }
        }
        // Codec — bonus for matching encoder folder, penalty for wrong encoder folder
        if let Some(ref codec) = parsed.codec {
            let cl = codec.to_lowercase();
            let is_x265 = cl.contains("x265") || cl.contains("hevc") || cl.contains("265");
            let is_x264 = cl.contains("x264") || cl.contains("264") || cl.contains("avc");
            if is_x265 {
                if fl.contains("x265") || fl.contains("hevc") { score += 5; }
                else if fl.contains("x264") { score -= 8; } // AVC folder is wrong for HEVC content
            } else if is_x264 {
                if fl.contains("x264") { score += 5; }
                else if fl.contains("x265") || fl.contains("hevc") { score -= 8; } // X265 folder is wrong for AVC content
            }
        }
        // Release type
        if let Some(ref rt) = parsed.release_type {
            let rtl = rt.to_lowercase();
            if rtl.contains("bdremux") || rtl.contains("bd remux") {
                if fl.contains("bdremux") { score += 8; }
            } else if rtl.contains("webdl") || rtl.contains("web-dl") || rtl.contains("web dl") {
                if fl.contains("web dl") || fl.contains("webdl") { score += 8; }
            } else if rtl.contains("bdrip") {
                if fl.contains("bdrip") { score += 8; }
            }
        }
        score
    };

    // Pick the best FTP folder for the given media type.
    let pick_best_folder = |target_type: &str| -> String {
        let mut candidates: Vec<&str> = folder_map
            .iter()
            .filter(|(_, v)| v.as_str() == target_type)
            .map(|(k, _)| k.as_str())
            .collect();
        // Sort for determinism before scoring
        candidates.sort();
        if candidates.is_empty() {
            return String::new();
        }
        let best = candidates
            .iter()
            .copied()
            .max_by_key(|f| score_folder(f))
            .unwrap_or(candidates[0]);
        format!("{}/{}", ftp_root, best)
    };

    let movie_dest = pick_best_folder("movie");
    let mut classic_dest = pick_best_folder("classic");
    let mut classic_tv_dest = pick_best_folder("classic_tv");
    if classic_dest.is_empty() || classic_tv_dest.is_empty() {
        // Recognised by their names, not in the saved mapping yet. Asked to
        // the server: a new folder is empty, so the library doesn't know it.
        for folder in root_folders(account_id, &crate::ftp::FtpEndpoint::from_config(&config), &config.ftp_root).await {
            if folder_map.contains_key(&folder) {
                continue;
            }
            let dest = match crate::parser::classic_folder_type(&folder) {
                Some("classic") => &mut classic_dest,
                Some(_) => &mut classic_tv_dest,
                None => continue,
            };
            if dest.is_empty() {
                *dest = format!("{ftp_root}/{folder}");
            }
        }
    }
    let tv_dest = pick_best_folder("tv");

    let _base_dest = match media_type {
        "tv" => tv_dest.clone(),
        _ => movie_dest.clone(),
    };

    // For TV shows: search for the show across category subfolders (e.g. "Temporadas en emision",
    // For TV: structure is ALWAYS tv_dest/Category/Show where Category is one of
    // "Temporadas en emision" (single episodes) or "Temporadas completas" (full seasons).
    // If the show folder doesn't exist yet it will be created by the FTP uploader.
    let (dest, resolved_tv_category) = if media_type == "tv" && !tv_dest.is_empty() {
        let show_title = parsed.title.trim().replace(['/', '\\'], "");
        let season = parsed.season.unwrap_or(1);
        let is_full_season = p.is_dir(); // directory = full season upload

        // Step 1: list tv_dest to find actual category folder names on the server.
        // If the list fails or no category folders are found, fall back to hardcoded names.
        let level1_dirs = crate::ftp::list_raw(
            &crate::ftp::FtpEndpoint::from_config(&config),
            &tv_dest,
        ).await.map(|r| extract_dir_names(&r)).unwrap_or_default();

        // Category folders contain "temporad", "emisi", or "completa" (ASCII-safe prefixes
        // that survive Latin-1 → UTF-8 replacement char conversion on the ó).
        let category_dirs: Vec<String> = level1_dirs.into_iter()
            .filter(|d| {
                let n = normalise_for_match(d);
                n.contains("temporad") || n.contains("emisi") || n.contains("completa")
            })
            .collect();

        // Step 2: pick the right category folder name.
        // Prefer actual server name if found; otherwise use the standard Spanish name.
        // Never fall back to the opposite category (e.g. put a single episode in "completas").
        let preferred_kw = if is_full_season { "completa" } else { "emisi" };
        let cat_dir = category_dirs.iter()
            .find(|d| normalise_for_match(d).contains(preferred_kw))
            .cloned()
            .unwrap_or_else(|| {
                // Preferred category not found on server — use hardcoded name.
                // ensure_remote_dir will create it on upload.
                if is_full_season {
                    "Temporadas completas".to_string()
                } else {
                    "Temporadas en emision".to_string()
                }
            });

        let cat_path = if cat_dir.is_empty() {
            tv_dest.clone()
        } else {
            format!("{}/{}", tv_dest.trim_end_matches('/'), cat_dir)
        };

        // Step 3: search inside the chosen category for an existing show folder.
        // Use list_raw_sub to CWD to tv_dest then LIST cat_dir relatively — avoids
        // CWD failures from Latin-1 accented chars in the category folder name.
        let existing_show = if !show_title.is_empty() && !cat_dir.is_empty() {
            crate::ftp::list_raw_sub(
                &crate::ftp::FtpEndpoint::from_config(&config),
                &tv_dest, &cat_dir,
            ).await
            .map(|r| {
                let show_dirs = extract_dir_names(&r);
                fuzzy_best_show(&show_title, &show_dirs)
            })
            .unwrap_or(None)
        } else {
            None
        };

        // Step 4: build the final dest path.
        let show_path = if let Some(found) = existing_show {
            // Existing show folder found — use it directly (episodes go flat inside it).
            format!("{}/{}", cat_path.trim_end_matches('/'), found)
        } else {
            // New show — create a folder named "ShowTitle (Year) SXX".
            let year_part = parsed.year.map(|y| format!(" ({})", y)).unwrap_or_default();
            let folder = format!("{}{} S{:02}", show_title, year_part, season);
            format!("{}/{}", cat_path.trim_end_matches('/'), folder)
        };

        (show_path, cat_path)
    } else {
        (movie_dest.clone(), String::new())
    };

    // Ensure tv_category_dest is always populated even when media_type was detected as "movie".
    // The frontend uses it when the user manually switches the content type to TV.
    let resolved_tv_category = if resolved_tv_category.is_empty() && !tv_dest.is_empty() {
        let cat_dirs = crate::ftp::list_raw(
            &crate::ftp::FtpEndpoint::from_config(&config),
            &tv_dest,
        ).await.map(|r| extract_dir_names(&r)).unwrap_or_default();
        let (cat_dirs_fb, _): (Vec<String>, Vec<String>) = cat_dirs
            .into_iter()
            .partition(|d| {
                let n = normalise_for_match(d);
                n.contains("temporad") || n.contains("emisi") || n.contains("completa")
            });
        if !cat_dirs_fb.is_empty() {
            let preferred_kw = if p.is_dir() { "completa" } else { "emisi" };
            let cat = cat_dirs_fb.iter()
                .find(|d| normalise_for_match(d).contains(preferred_kw))
                .cloned()
                .unwrap_or_else(|| {
                    if p.is_dir() { "Temporadas completas".to_string() }
                    else { "Temporadas en emision".to_string() }
                });
            if cat.is_empty() { tv_dest.clone() } else { format!("{}/{}", tv_dest.trim_end_matches('/'), cat) }
        } else {
            // Flat structure — no category layer
            tv_dest.clone()
        }
    } else {
        resolved_tv_category
    };

    Ok(UploadSuggestion {
        dest,
        media_type: media_type.to_string(),
        detected_title: if parsed.title.is_empty() {
            None
        } else {
            Some(parsed.title)
        },
        detected_season: parsed.season.map(|s| s as u32),
        detected_episode: parsed.episode.map(|e| e as u32),
        detected_year: parsed.year.map(|y| y as u32),
        detected_release_type: parsed.release_type,
        detected_resolution: parsed.resolution,
        detected_codec: parsed.codec,
        detected_audio_codec: parsed.audio_codec,
        detected_audio_channels: parsed.audio_channels,
        detected_languages: parsed.languages,
        detected_hdr: parsed.hdr,
        movie_dest,
        classic_dest,
        classic_tv_dest,
        tv_dest,
        tv_category_dest: resolved_tv_category,
        folder_options: {
            let mut opts: Vec<String> = folder_map
                .keys()
                .map(|name| format!("{}/{}", ftp_root, name))
                .collect();
            opts.sort();
            opts
        },
    })
}

/// List all subdirectory names at a given FTP path.
#[tauri::command]
pub async fn ftp_list_dir(
    path: String,
    account_id: Option<i64>,
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<String>, String> {
    let account_id = account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT);
    let config = state.load_config_for(account_id)?;
    let entries = crate::ftp::list_raw(
        &crate::ftp::FtpEndpoint::from_config(&config),
        &path,
    )
    .await?;
    let dirs = entries
        .into_iter()
        .filter_map(|line| {
            let is_dir =
                line.starts_with('d') || line.to_uppercase().contains("<DIR>");
            if !is_dir {
                return None;
            }
            let parts: Vec<&str> = line.split_whitespace().collect();
            let name_start = if line.starts_with('d') { 8 } else { 3 };
            if parts.len() > name_start {
                let name = parts[name_start..].join(" ");
                if name != "." && name != ".." {
                    Some(name)
                } else {
                    None
                }
            } else {
                None
            }
        })
        .collect();
    Ok(dirs)
}

/// The folder inside `parent` (a series category folder) that already holds
/// `season` of the show, if any: see [`crate::season_folder::find_season_folder`].
/// None also when `parent` does not exist yet.
#[tauri::command]
pub async fn find_tv_season_folder(
    parent: String,
    title: String,
    year: Option<u32>,
    season: u32,
    tmdb_id: Option<i64>,
    account_id: Option<i64>,
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Option<String>, String> {
    let account_id = account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT);
    let config = state.load_config_for(account_id)?;
    let entries = match crate::ftp::list_raw(&crate::ftp::FtpEndpoint::from_config(&config), &parent).await {
        Ok(e) => e,
        // A category folder that is not there yet has no season folders.
        Err(e) if e.starts_with("CWD ") => return Ok(None),
        Err(e) => return Err(e),
    };
    let dirs = parse_dir_names(entries);
    Ok(crate::season_folder::find_season_folder(&dirs, &title, year, season, tmdb_id))
}

/// Rename the season folder `parent/from` to its standard name `to` before
/// an episode is uploaded into it. Waiting uploads into it and the indexed
/// files under it follow the new name. Refuses while an upload is running
/// into it, or when a folder named `to` already exists.
#[tauri::command]
pub async fn rename_tv_season_folder(
    parent: String,
    from: String,
    to: String,
    account_id: Option<i64>,
    state: tauri::State<'_, crate::db::Db>,
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
) -> Result<(), String> {
    crate::season_folder::validate_folder_name(&from)?;
    crate::season_folder::validate_folder_name(&to)?;
    if from == to {
        return Ok(());
    }
    let parent = parent.trim_end_matches('/').to_string();
    let old_dir = format!("{parent}/{from}");
    let new_dir = format!("{parent}/{to}");
    // Check before touching the server; the rebase waits until the rename
    // went through.
    let account_id = account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT);
    upload_queue.lock().unwrap().check_no_upload_into(account_id, &old_dir)?;
    let config = state.load_config_for(account_id)?;
    crate::ftp::rename_dir(&crate::ftp::FtpEndpoint::from_config(&config), &parent, &from, &to).await?;
    let moved = upload_queue.lock().unwrap().rebase_dest(account_id, &old_dir, &new_dir).unwrap_or(0);
    if moved > 0 {
        persist_upload_state(state.inner(), upload_queue.inner());
    }
    if let Err(e) = state.rename_ftp_dir(account_id, &old_dir, &new_dir, &config.ftp_root) {
        // The next index run picks the new paths up anyway.
        eprintln!("[rename_tv_season_folder] index update failed: {e}");
    }
    println!("[rename_tv_season_folder] '{old_dir}' → '{new_dir}' ({moved} waiting upload(s) moved)");
    Ok(())
}

/// Build a standard media filename from components.
/// Example: `The Dark Knight`, 2008, `4K`, `HEVC`, `HDR10`, `DTS`, [`spa`, `eng`], `mkv`
/// → `The.Dark.Knight.2008.4K.HEVC.HDR10.DTS.SPA.ENG.mkv`
#[tauri::command]
pub fn generate_upload_filename(
    title: String,
    year: Option<u32>,
    resolution: Option<String>,
    codec: Option<String>,
    hdr: Option<String>,
    audio_codec: Option<String>,
    languages: Vec<String>,
    extension: String,
) -> String {
    let mut parts: Vec<String> = vec![];
    // Replace spaces with dots in the title
    parts.push(title.replace(' ', "."));
    if let Some(y) = year {
        parts.push(y.to_string());
    }
    if let Some(r) = resolution.filter(|s| !s.is_empty()) {
        parts.push(r);
    }
    if let Some(c) = codec.filter(|s| !s.is_empty()) {
        parts.push(c);
    }
    if let Some(h) = hdr.filter(|s| !s.is_empty()) {
        parts.push(h);
    }
    if let Some(a) = audio_codec.filter(|s| !s.is_empty()) {
        parts.push(a);
    }
    for lang in languages {
        if !lang.is_empty() {
            parts.push(lang.to_uppercase());
        }
    }
    let ext = extension.trim_start_matches('.');
    format!("{}.{}", parts.join("."), ext)
}

// ─── Upload queue commands ────────────────────────────────────────────────────

/// Where upload jobs report to: the Tauri event bus in the app, a recorder
/// in tests. Web clients poll `get_uploads` instead.
pub type UploadEvents = Arc<dyn Fn(&str, serde_json::Value) + Send + Sync>;

pub fn upload_events(app: &tauri::AppHandle) -> UploadEvents {
    let app = app.clone();
    Arc::new(move |name, payload| {
        app.emit(name, payload).ok();
    })
}

/// Start every upload the queue lets start now (order, free slots, global
/// pause — see `UploadQueue::claim_next`). Called whenever something may
/// have freed a slot or made an upload startable.
pub fn pump_uploads(
    db: &crate::db::Db,
    queue: &crate::uploads::SharedUploadQueue,
    events: &UploadEvents,
) {
    let claimed = queue.lock().unwrap().claim_all();
    if claimed.is_empty() {
        return;
    }
    persist_upload_state(db, queue);
    for (item, flag) in claimed {
        events("upload:update", serde_json::json!({
            "id": item.id,
            "status": "uploading",
            "attempt": 0,
            "bytes_done": item.bytes_done,
        }));
        spawn_upload_job(db.clone(), queue.clone(), events.clone(), item, flag);
    }
}

fn upload_control(flag: &crate::uploads::StopFlag) -> crate::ftp::UploadControl {
    match flag.load(std::sync::atomic::Ordering::SeqCst) {
        crate::uploads::STOP_NONE => crate::ftp::UploadControl::Continue,
        crate::uploads::STOP_CANCEL => crate::ftp::UploadControl::Cancel,
        _ => crate::ftp::UploadControl::Pause,
    }
}

fn spawn_upload_job(
    db: crate::db::Db,
    upload_queue: crate::uploads::SharedUploadQueue,
    events: UploadEvents,
    item: crate::uploads::UploadItem,
    stop_flag: crate::uploads::StopFlag,
) {
    tokio::spawn(async move {
        use std::sync::atomic::Ordering;

        let crate::uploads::UploadItem {
            id,
            account_id,
            local_path,
            ftp_dest_path,
            filename,
            media_title,
            tmdb_id,
            bytes_total: size_bytes,
            bytes_done: start_bytes,
            resolution,
            hdr,
            languages,
            codec,
            video_bitrate_kbps,
            audio_codec,
            subtitle_langs,
            audio_tracks,
            subtitle_tracks,
            group_id,
            interrupted,
            ..
        } = item;
        let stopped = || stop_flag.load(Ordering::SeqCst) != crate::uploads::STOP_NONE;

        let config = match db.load_config_for(account_id) {
            Ok(c) => c,
            Err(e) => {
                let human = crate::ftp::humanize_ftp_error(&e);
                {
                    let mut q = upload_queue.lock().unwrap();
                    q.mark_error(id, human.clone());
                }
                persist_upload_state(&db, &upload_queue);
                events("upload:update", serde_json::json!({
                    "id": id, "status": "error", "error": human
                }));
                pump_uploads(&db, &upload_queue, &events);
                return;
            }
        };

        // ── Retry loop ────────────────────────────────────────────────────
        // Read max_attempts from the queue; falls back to 3 if for any
        // reason the item is missing (defensive — shouldn't happen).
        let max_attempts = {
            let q = upload_queue.lock().unwrap();
            q.items.iter().find(|i| i.id == id).map(|i| i.max_attempts).unwrap_or(3).max(1)
        };

        let mut last_err: Option<String> = None;
        let mut final_result: Result<(), String> = Err("upload did not start".to_string());
        let mut last_attempt: u8 = 0;
        // Bytes this job has pushed so far (seeded from an earlier run that
        // failed or was paused). Lets the next attempt resume with APPE
        // instead of re-sending a 60 GB remux from byte zero. After the app
        // quit mid-upload the saved count may lag behind the server, so any
        // prefix it kept is trusted (u64::MAX).
        let sent_bytes = Arc::new(std::sync::atomic::AtomicU64::new(
            if interrupted { u64::MAX } else { start_bytes },
        ));

        for attempt in 0..max_attempts {
            last_attempt = attempt;
            if attempt > 0 {
                {
                    let mut q = upload_queue.lock().unwrap();
                    q.mark_attempt(id, attempt);
                }
                persist_upload_state(&db, &upload_queue);
                events("upload:update", serde_json::json!({
                    "id": id,
                    "status": "uploading",
                    "attempt": attempt,
                    "max_attempts": max_attempts,
                    "error": last_err.clone(),
                }));
            }

            if stopped() {
                final_result = Err("Cancelled".to_string());
                break;
            }

            let events_progress = events.clone();
            let upload_id = id;
            let flag_progress = stop_flag.clone();
            let sent_progress = sent_bytes.clone();
            let queue_progress = upload_queue.clone();
            let result = crate::ftp::upload_file(
                &crate::ftp::FtpEndpoint::from_config(&config),
                &ftp_dest_path,
                &filename,
                &local_path,
                sent_bytes.load(Ordering::SeqCst),
                move |done, total| {
                    // Record first: when this call stops the upload, these
                    // bytes are already on their way and the resume point
                    // must cover them.
                    sent_progress.fetch_max(done, Ordering::SeqCst);
                    if let Ok(mut q) = queue_progress.lock() {
                        q.set_progress(upload_id, done);
                    }
                    let control = upload_control(&flag_progress);
                    if control != crate::ftp::UploadControl::Continue {
                        return control;
                    }
                    let ts = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis() as u64;
                    events_progress("upload:progress", serde_json::json!({
                        "id": upload_id,
                        "bytes_done": done,
                        "bytes_total": total,
                        "timestamp_ms": ts,
                    }));
                    crate::ftp::UploadControl::Continue
                },
            )
            .await;

            match result {
                Ok(()) => {
                    final_result = Ok(());
                    break;
                }
                Err(e) if e == "Cancelled" || e == crate::ftp::UPLOAD_PAUSED => {
                    final_result = Err("Cancelled".to_string());
                    break;
                }
                Err(e) => {
                    let is_transient = crate::ftp::is_transient_ftp_error(&e);
                    last_err = Some(e.clone());
                    if !is_transient || attempt + 1 >= max_attempts {
                        final_result = Err(e);
                        break;
                    }
                    // Backoff: 1s, 3s, 9s — but cancellable via cancel_flag.
                    let backoff_secs: u64 = 3u64.pow(attempt as u32);
                    let target = std::time::Instant::now()
                        + std::time::Duration::from_secs(backoff_secs);
                    while std::time::Instant::now() < target {
                        if stopped() {
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                    }
                    if stopped() {
                        final_result = Err("Cancelled".to_string());
                        break;
                    }
                    eprintln!(
                        "[upload {id}] transient error on attempt {}/{}: {} — retrying",
                        attempt + 1,
                        max_attempts,
                        last_err.as_deref().unwrap_or(""),
                    );
                }
            }
        }

        // ── Persist terminal state ────────────────────────────────────────
        match &final_result {
            Ok(()) => {
                {
                    let mut q = upload_queue.lock().unwrap();
                    q.mark_done(id);
                }
                persist_upload_state(&db, &upload_queue);
                events("upload:update", serde_json::json!({
                    "id": id, "status": "done",
                }));
                crate::ftp_changes::uploaded(&db, account_id, &ftp_dest_path, &filename);
            }
            Err(e) if e == "Cancelled" => {
                // Stopped on request: cancel, pause, or the whole queue paused.
                let stop = stop_flag.load(Ordering::SeqCst);
                let status = {
                    let mut q = upload_queue.lock().unwrap();
                    q.finish_stopped(id, stop);
                    q.items.iter().find(|i| i.id == id).map(|i| (i.status.clone(), i.bytes_done))
                };
                persist_upload_state(&db, &upload_queue);
                if let Some((status, bytes_done)) = status {
                    events("upload:update", serde_json::json!({
                        "id": id, "status": status, "bytes_done": bytes_done,
                    }));
                }
                if matches!(stop, crate::uploads::STOP_PAUSE | crate::uploads::STOP_REQUEUE) {
                    // Not finished: no Telegram notice, the slot goes to the next.
                    pump_uploads(&db, &upload_queue, &events);
                    return;
                }
            }
            Err(e) => {
                let human = crate::ftp::humanize_ftp_error(e);
                let display = if max_attempts > 1 {
                    format!("{} ({}/{} intentos)", human, last_attempt + 1, max_attempts)
                } else {
                    human
                };
                {
                    let mut q = upload_queue.lock().unwrap();
                    q.mark_error(id, display.clone());
                }
                persist_upload_state(&db, &upload_queue);
                events("upload:update", serde_json::json!({
                    "id": id, "status": "error", "error": display
                }));
            }
        }
        pump_uploads(&db, &upload_queue, &events);

        // ── Telegram notification ─────────────────────────────────────────
        // Fires regardless of this item's terminal status so partial-failure
        // batches still notify. For grouped uploads we only notify once,
        // when the group reaches `all_finished` for the first time.
        {
            // Each FTP account can have its own channel; a private one is not
            // announced anywhere.
            let channel = db
                .ftp_accounts()
                .ok()
                .and_then(|all| crate::accounts::telegram_channel(&all, account_id));
            if let Some((tg_token, tg_chat)) = channel {
                // For grouped uploads, claim the notification slot atomically:
                // only the first task to observe `all_finished` AND insert into
                // `notified_groups` proceeds. Singletons (no group_id) only
                // notify on success — error/cancel for a single item is shown
                // in the UI and doesn't merit a Telegram message.
                let proceed = if let Some(ref gid) = group_id {
                    let mut q = upload_queue.lock().unwrap();
                    let (_done, _total, all_finished) = q.group_status(gid);
                    if !all_finished { false }
                    else { q.notified_groups.insert(gid.clone()) }
                } else {
                    matches!(final_result, Ok(()))
                };

                if proceed {
                    // For grouped batches we compute success/failure breakdown
                    // up front so we can branch on "all done" vs. "partial".
                    let (group_done, group_total, group_failed_names): (usize, usize, Vec<String>) =
                        if let Some(ref gid) = group_id {
                            let q = upload_queue.lock().unwrap();
                            let total = q.items.iter()
                                .filter(|i| i.group_id.as_deref() == Some(gid))
                                .count();
                            let done = q.items.iter()
                                .filter(|i| i.group_id.as_deref() == Some(gid)
                                    && matches!(i.status, crate::uploads::UploadStatus::Done))
                                .count();
                            let failed: Vec<String> = q.items.iter()
                                .filter(|i| i.group_id.as_deref() == Some(gid)
                                    && !matches!(i.status, crate::uploads::UploadStatus::Done))
                                .map(|i| i.filename.clone())
                                .collect();
                            (done, total, failed)
                        } else {
                            (1, 1, vec![])
                        };

                    use crate::upload_notify::{self as un, MediaKind, Scope};

                    let dest_display = un::display_dest(&ftp_dest_path);
                    let parsed = crate::parser::parse_media_path(&ftp_dest_path, &filename);

                    // The TMDB id only means something together with its
                    // namespace (movie/tv). Use the type the match was searched
                    // with; guess from the destination path only for items
                    // queued by older versions that didn't store it.
                    let item_media_type = {
                        let q = upload_queue.lock().unwrap();
                        q.items.iter().find(|i| i.id == id).and_then(|i| i.media_type.clone())
                    };
                    let kind = match item_media_type.as_deref() {
                        Some(t) => MediaKind::from_str_loose(t),
                        None => {
                            let p = ftp_dest_path.to_lowercase();
                            if p.contains("serie") || p.contains("/tv/") || parsed.season.is_some() {
                                MediaKind::Tv
                            } else {
                                MediaKind::Movie
                            }
                        }
                    };

                    let scope = if let Some(ref gid) = group_id {
                        let names: Vec<String> = {
                            let q = upload_queue.lock().unwrap();
                            q.items.iter()
                                .filter(|i| i.group_id.as_deref() == Some(gid))
                                .map(|i| i.filename.clone())
                                .collect()
                        };
                        let seasons: Vec<u8> = names.iter()
                            .filter_map(|n| crate::parser::parse_media_path(&ftp_dest_path, n).season)
                            .collect();
                        Scope::Batch { seasons, files: group_total }
                    } else if kind == MediaKind::Tv {
                        Scope::Episode {
                            season: parsed.season,
                            episode: parsed.episode,
                            episode_end: parsed.episode_end,
                        }
                    } else {
                        Scope::Whole
                    };

                    let is_partial_failure = !group_failed_names.is_empty();
                    if !is_partial_failure {
                        let tmdb_data = if let (Some(tid), false) = (tmdb_id, config.tmdb_api_key.is_empty()) {
                            crate::tmdb::fetch_movie_by_id(&config.tmdb_api_key, tid, kind.tmdb_path())
                                .await
                                .map_err(|e| eprintln!("[upload] TMDB lookup for notification failed: {e}"))
                                .ok()
                        } else {
                            None
                        };

                        // Title: TMDB (localised) → the match picked in the
                        // upload form → the title parsed from the file name.
                        // Never the raw file name with dots and tags.
                        let display_title = tmdb_data.as_ref()
                            .map(|m| m.title.clone())
                            .filter(|t| !t.trim().is_empty())
                            .or_else(|| media_title.clone().filter(|t| !t.trim().is_empty()))
                            .or_else(|| Some(parsed.title.clone()).filter(|t| !t.trim().is_empty()))
                            .unwrap_or_else(|| filename.clone());
                        let year = tmdb_data.as_ref()
                            .and_then(|m| m.release_date.as_deref())
                            .and_then(|d| d.split('-').next())
                            .filter(|y| y.len() == 4)
                            .map(str::to_string)
                            .or_else(|| parsed.year.map(|y| y.to_string()));

                        let size_total = match group_id {
                            Some(ref gid) => upload_queue.lock().unwrap().group_total_bytes(gid),
                            None => size_bytes,
                        };

                        // Encoder / bit depth: what the upload form queued
                        // (ffprobe), else what the uploaded name says.
                        let (video_encoder, bit_depth) = {
                            let q = upload_queue.lock().unwrap();
                            q.items.iter().find(|i| i.id == id)
                                .map(|i| (i.video_encoder.clone(), i.bit_depth))
                                .unwrap_or((None, None))
                        };
                        let video_encoder = video_encoder
                            .or_else(|| crate::parser::detect_video_encoder(&filename));
                        let bit_depth = bit_depth
                            .or_else(|| crate::parser::detect_bit_depth(&filename));

                        let (marked_finale, peticion, note) = {
                            let q = upload_queue.lock().unwrap();
                            q.items.iter().find(|i| i.id == id)
                                .map(|i| (i.season_finale, i.peticion.clone(), i.note.clone()))
                                .unwrap_or((false, None, None))
                        };
                        let peticion = peticion.filter(|_| config.telegram_request_done);
                        // The note is said once: in the fulfilled request
                        // message when there will be one, else on the card.
                        let (card_note, request_note) = match peticion {
                            Some(_) => (None, note),
                            None => (note, None),
                        };

                        let notice = un::UploadNotice {
                            kind,
                            title: display_title,
                            year,
                            scope,
                            release_type: parsed.release_type.clone(),
                            resolution: resolution.clone(),
                            codec: codec.clone(),
                            video_encoder,
                            bit_depth,
                            hdr: hdr.clone(),
                            video_bitrate_kbps,
                            audio_tracks: audio_tracks.clone(),
                            languages: languages.clone(),
                            audio_codec: audio_codec.clone(),
                            subtitle_tracks: subtitle_tracks.clone(),
                            subtitle_langs: subtitle_langs.clone(),
                            size_bytes: size_total,
                            filename: group_id.is_none().then(|| filename.clone()),
                            tmdb: tmdb_data.as_ref().map(|m| un::TmdbInfo {
                                rating: m.vote_average,
                                runtime_mins: m.runtime_mins,
                                release_date: m.release_date.clone(),
                                country: m.origin_country.as_deref()
                                    .map(un::country_name)
                                    .filter(|c| !c.is_empty())
                                    .map(str::to_string),
                                genres: m.genres.clone(),
                                overview: m.overview.clone(),
                            }),
                            tmdb_id,
                            dest: dest_display.clone(),
                            note: card_note,
                        };
                        let msg = un::build_upload_caption(&notice, un::CAPTION_LIMIT);

                        let poster_url = tmdb_data.as_ref()
                            .and_then(|m| m.poster_path.as_deref())
                            .map(|p| format!("https://image.tmdb.org/t/p/w500{p}"));

                        // Prefer sendPhoto when we have a poster. If it fails
                        // (Telegram can't fetch the image, network blip…) fall
                        // back to sendMessage with the same text so the
                        // announcement still goes out, just without the cover.
                        let notify_result = if let Some(ref url) = poster_url {
                            // 4K uploads: "4K ULTRA HD" band above the poster
                            // (Ajustes › Telegram, on by default). Text unchanged.
                            let band = if config.telegram_mark_4k {
                                crate::poster_badge::uhd_band(resolution.as_deref(), hdr.as_deref())
                            } else {
                                None
                            };
                            match crate::telegram::send_photo(&tg_token, &tg_chat, url, &msg, band).await {
                                Ok(message_id) => Ok(message_id),
                                Err(photo_err) => {
                                    eprintln!("[upload] sendPhoto failed, falling back to text-only: {photo_err}");
                                    crate::telegram::send_message_replying(&tg_token, &tg_chat, &msg, None).await
                                }
                            }
                        } else {
                            crate::telegram::send_message_replying(&tg_token, &tg_chat, &msg, None).await
                        };

                        match notify_result {
                            Ok(message_id) => {
                                if config.telegram_season_finale
                                    && is_finale_upload(&config.tmdb_api_key, &notice, marked_finale).await
                                {
                                    send_season_finale(
                                        &tg_token, &tg_chat, &notice, peticion.as_ref(),
                                        request_note.as_deref(), poster_url.as_deref(), message_id,
                                    ).await;
                                } else if let Some(mark) = &peticion {
                                    send_request_done(
                                        &tg_token, &tg_chat, &notice, mark,
                                        request_note.as_deref(), poster_url.as_deref(), message_id,
                                    ).await;
                                }
                            }
                            Err(e) => eprintln!("[upload] Telegram notify failed: {e}"),
                        }

                        // Personal subscribers who asked for "nuevo contenido".
                        // (Their "mis descargas" toggle is for downloads and is
                        // handled where downloads finish.)
                        if let Ok(subs) = db.list_telegram_subs() {
                            let line = un::build_new_content_line(&notice);
                            for sub in subs {
                                if sub.notify_new_content && !sub.telegram_bot_token.is_empty() {
                                    if let Err(e) = crate::telegram::send_message(&sub.telegram_bot_token, &sub.telegram_chat_id, &line).await {
                                        eprintln!("[upload] personal Telegram notify (user {}) failed: {e}", sub.user_id);
                                    }
                                }
                            }
                        }
                    } else {
                        let display_title = media_title
                            .clone()
                            .filter(|t| !t.trim().is_empty())
                            .unwrap_or_else(|| parsed.title.clone());
                        let body = un::build_partial_failure(
                            &display_title,
                            &scope,
                            group_done,
                            group_total,
                            &group_failed_names,
                            &dest_display,
                        );
                        if let Err(e) = crate::telegram::send_message(&tg_token, &tg_chat, &body).await {
                            eprintln!("[upload] Telegram partial-failure notify failed: {e}");
                        }
                    }
                }
            }
        }
    });
}

/// Whether this upload closes its season: marked in the upload form, or TMDB
/// says so. Only single episodes count; a whole season folder already
/// announces itself as the season.
async fn is_finale_upload(
    tmdb_api_key: &str,
    notice: &crate::upload_notify::UploadNotice,
    marked: bool,
) -> bool {
    use crate::upload_notify::{MediaKind, Scope};
    let Scope::Episode { season, episode, episode_end } = &notice.scope else {
        return false;
    };
    if marked {
        return true;
    }
    let (Some(tmdb_id), Some(season), Some(last)) =
        (notice.tmdb_id, *season, (*episode_end).max(*episode))
    else {
        return false;
    };
    if notice.kind != MediaKind::Tv || season == 0 || tmdb_api_key.is_empty() {
        return false;
    }
    crate::tmdb::is_season_finale(tmdb_api_key, tmdb_id, season, last)
        .await
        .unwrap_or_else(|e| {
            eprintln!("[upload] season finale lookup failed: {e}");
            false
        })
}

/// Season finale card, as a reply to the episode's announcement. Without a
/// poster, or if the card fails, the same text goes out on its own. When the
/// episode also answers a request, one more line says so: one card, not two.
async fn send_season_finale(
    token: &str,
    chat_id: &str,
    notice: &crate::upload_notify::UploadNotice,
    peticion: Option<&crate::uploads::PeticionMark>,
    note: Option<&str>,
    poster_url: Option<&str>,
    reply_to: Option<i64>,
) {
    let mut text = crate::upload_notify::build_season_finale(notice);
    if let Some(mark) = peticion {
        text.push_str(&format!("\n🙋 {}", crate::upload_notify::request_line(mark)));
    }
    if let Some(note) = note {
        text.push_str(&format!("\n\n{}", crate::upload_notify::note_line(note)));
    }
    if let Some(url) = poster_url {
        match crate::telegram::send_finale_card(token, chat_id, url, &text, reply_to).await {
            Ok(_) => return,
            Err(e) => eprintln!("[upload] season finale card failed, sending text only: {e}"),
        }
    }
    if let Err(e) = crate::telegram::send_message_replying(token, chat_id, &text, reply_to).await {
        eprintln!("[upload] season finale notify failed: {e}");
    }
}

/// Fulfilled request card, as a reply to the upload's announcement. Without a
/// poster, or if the card fails, a text says the same.
async fn send_request_done(
    token: &str,
    chat_id: &str,
    notice: &crate::upload_notify::UploadNotice,
    mark: &crate::uploads::PeticionMark,
    note: Option<&str>,
    poster_url: Option<&str>,
    reply_to: Option<i64>,
) {
    if let Some(url) = poster_url {
        match crate::telegram::send_request_card(token, chat_id, url, notice, mark, note, reply_to).await {
            Ok(_) => return,
            Err(e) => eprintln!("[upload] request card failed, sending text only: {e}"),
        }
    }
    let text = crate::upload_notify::build_request_done(notice, mark, note, true);
    if let Err(e) = crate::telegram::send_message_replying(token, chat_id, &text, reply_to).await {
        eprintln!("[upload] request notify failed: {e}");
    }
}

#[tauri::command]
pub async fn queue_upload(
    local_path: String,
    ftp_dest_path: String,
    filename: String,
    media_title: Option<String>,
    tmdb_id: Option<i64>,
    size_bytes: u64,
    resolution: Option<String>,
    hdr: Option<String>,
    languages: Vec<String>,
    codec: Option<String>,
    video_bitrate_kbps: Option<u32>,
    audio_codec: Option<String>,
    subtitle_langs: Vec<String>,
    audio_tracks: Vec<crate::analysis::AudioTrack>,
    subtitle_tracks: Vec<crate::analysis::SubtitleTrack>,
    group_id: Option<String>,
    media_type: Option<String>,
    video_encoder: Option<String>,
    bit_depth: Option<u8>,
    season_finale: Option<bool>,
    peticion: Option<crate::uploads::PeticionMark>,
    note: Option<String>,
    account_id: Option<i64>,
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
    app: tauri::AppHandle,
) -> Result<u64, String> {
    let account_id = account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT);
    if !db.ftp_accounts()?.iter().any(|a| a.id == account_id && a.allow_uploads) {
        return Err("Esta cuenta FTP no admite subidas.".into());
    }
    let item = {
        let mut q = upload_queue.lock().unwrap();
        let id = q.add(
            local_path,
            ftp_dest_path,
            filename,
            media_title,
            tmdb_id,
            size_bytes,
            resolution,
            hdr,
            languages,
            codec,
            video_bitrate_kbps,
            audio_codec,
            subtitle_langs,
            audio_tracks,
            subtitle_tracks,
            group_id,
        );
        let item = q.items.iter_mut().find(|i| i.id == id).ok_or("Upload not found")?;
        item.account_id = account_id;
        item.media_type = media_type
            .as_deref()
            .map(|t| if t.eq_ignore_ascii_case("tv") { "tv" } else { "movie" }.to_string());
        item.video_encoder = video_encoder
            .map(|e| e.trim().to_ascii_lowercase())
            .filter(|e| !e.is_empty());
        item.bit_depth = bit_depth.filter(|&b| (8..=16).contains(&b));
        item.season_finale = season_finale.unwrap_or(false);
        item.peticion = peticion;
        item.note = note.as_deref().and_then(crate::uploads::clean_note);
        q.place_new(id);
        q.items.iter().find(|i| i.id == id).cloned().ok_or("Upload not found")?
    };
    let events = upload_events(&app);
    events("upload:added", serde_json::to_value(&item).unwrap_or_default());
    // Persist immediately so new items survive a crash before upload completes
    persist_upload_state(db.inner(), upload_queue.inner());
    pump_uploads(db.inner(), upload_queue.inner(), &events);
    Ok(item.id)
}

// ─── Queue operations shared by the Tauri commands and the web API ──────────

pub fn uploads_snapshot(queue: &crate::uploads::SharedUploadQueue) -> crate::uploads::UploadsSnapshot {
    queue.lock().unwrap().snapshot()
}

/// Delete what a stopped upload left on the server, in the background.
fn delete_partial_upload(db: &crate::db::Db, item: crate::uploads::UploadItem) {
    let Ok(config) = db.load_config_for(item.account_id) else { return };
    tokio::spawn(async move {
        if let Err(e) = crate::ftp::delete_file(
            &crate::ftp::FtpEndpoint::from_config(&config),
            &item.ftp_dest_path,
            &item.filename,
        ).await {
            eprintln!("[upload {}] could not delete the partial file: {e}", item.id);
        }
    });
}

pub fn uploads_cancel(
    db: &crate::db::Db,
    queue: &crate::uploads::SharedUploadQueue,
    events: &UploadEvents,
    id: u64,
) {
    let leftover = queue.lock().unwrap().cancel(id);
    persist_upload_state(db, queue);
    events("upload:update", serde_json::json!({ "id": id, "status": "cancelled" }));
    if let Some(item) = leftover {
        delete_partial_upload(db, item);
    }
    pump_uploads(db, queue, events);
}

pub fn uploads_pause(
    db: &crate::db::Db,
    queue: &crate::uploads::SharedUploadQueue,
    id: u64,
) -> Result<(), String> {
    queue.lock().unwrap().pause(id)?;
    persist_upload_state(db, queue);
    Ok(())
}

pub fn uploads_resume(
    db: &crate::db::Db,
    queue: &crate::uploads::SharedUploadQueue,
    events: &UploadEvents,
    id: u64,
) -> Result<(), String> {
    queue.lock().unwrap().resume(id)?;
    persist_upload_state(db, queue);
    pump_uploads(db, queue, events);
    Ok(())
}

pub fn uploads_pause_all(db: &crate::db::Db, queue: &crate::uploads::SharedUploadQueue) {
    queue.lock().unwrap().pause_all();
    persist_upload_state(db, queue);
}

pub fn uploads_resume_all(
    db: &crate::db::Db,
    queue: &crate::uploads::SharedUploadQueue,
    events: &UploadEvents,
) {
    queue.lock().unwrap().resume_all();
    persist_upload_state(db, queue);
    pump_uploads(db, queue, events);
}

/// Turn queue mode on or off and remember it.
pub fn uploads_set_queue_mode(
    db: &crate::db::Db,
    queue: &crate::uploads::SharedUploadQueue,
    events: &UploadEvents,
    on: bool,
) -> Result<(), String> {
    db.save_upload_queue_mode(on)?;
    queue.lock().unwrap().set_queue_mode(on);
    persist_upload_state(db, queue);
    pump_uploads(db, queue, events);
    Ok(())
}

pub fn uploads_reorder(
    db: &crate::db::Db,
    queue: &crate::uploads::SharedUploadQueue,
    events: &UploadEvents,
    ids: &[u64],
) -> Result<(), String> {
    queue.lock().unwrap().reorder(ids)?;
    persist_upload_state(db, queue);
    pump_uploads(db, queue, events);
    Ok(())
}

/// Put failed/cancelled uploads back in the queue. `filter` picks which.
/// Clears the "already announced" mark of their groups so finishing them
/// sends a fresh Telegram notice. Returns how many were requeued.
pub fn uploads_retry_where(
    db: &crate::db::Db,
    queue: &crate::uploads::SharedUploadQueue,
    events: &UploadEvents,
    filter: impl Fn(&crate::uploads::UploadItem) -> bool,
) -> u32 {
    let count = {
        let mut q = queue.lock().unwrap();
        let ids: Vec<(u64, Option<String>)> = q.items.iter()
            .filter(|i| filter(i))
            .map(|i| (i.id, i.group_id.clone()))
            .collect();
        let mut count = 0;
        for (id, group) in ids {
            if q.retry(id).is_ok() {
                count += 1;
                if let Some(g) = group {
                    q.notified_groups.remove(&g);
                }
            }
        }
        count
    };
    persist_upload_state(db, queue);
    pump_uploads(db, queue, events);
    count
}

pub async fn uploads_delete(
    db: &crate::db::Db,
    queue: &crate::uploads::SharedUploadQueue,
    id: u64,
    delete_remote: bool,
) -> Result<(), String> {
    // Stop a running job first, otherwise it keeps uploading with no entry
    // left to show or cancel it.
    let (leftover, item) = {
        let mut q = queue.lock().unwrap();
        let leftover = q.cancel(id);
        (leftover, q.items.iter().find(|i| i.id == id).cloned())
    };
    if let Some(item) = &item {
        // A failed upload that already sent bytes left a truncated file on the
        // server (kept so a retry can resume), and so does a paused one.
        // Discarding the entry must not leave it behind for the indexer to
        // list as a broken release.
        let partial_left = leftover.is_some()
            || (item.status == crate::uploads::UploadStatus::Error && item.bytes_done > 0);
        let finished = item.status == crate::uploads::UploadStatus::Done;
        if (delete_remote && finished) || partial_left {
            if let Ok(config) = db.load_config_for(item.account_id) {
                if let Err(e) = crate::ftp::delete_file(
                    &crate::ftp::FtpEndpoint::from_config(&config),
                    &item.ftp_dest_path,
                    &item.filename,
                ).await {
                    eprintln!("[delete_upload] FTP delete failed (removing from queue anyway): {e}");
                }
            }
        }
    }
    queue.lock().unwrap().delete(id);
    persist_upload_state(db, queue);
    Ok(())
}

pub fn uploads_clear_completed(db: &crate::db::Db, queue: &crate::uploads::SharedUploadQueue) {
    queue.lock().unwrap().clear_completed();
    persist_upload_state(db, queue);
}

// ─── Tauri commands ──────────────────────────────────────────────────────────

#[tauri::command]
pub fn get_uploads(
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
) -> crate::uploads::UploadsSnapshot {
    uploads_snapshot(upload_queue.inner())
}

#[tauri::command]
pub async fn cancel_upload(
    id: u64,
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    uploads_cancel(db.inner(), upload_queue.inner(), &upload_events(&app), id);
    Ok(())
}

#[tauri::command]
pub async fn pause_upload(
    id: u64,
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
) -> Result<(), String> {
    uploads_pause(db.inner(), upload_queue.inner(), id)
}

#[tauri::command]
pub async fn resume_upload(
    id: u64,
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    uploads_resume(db.inner(), upload_queue.inner(), &upload_events(&app), id)
}

#[tauri::command]
pub async fn pause_all_uploads(
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
) -> Result<(), String> {
    uploads_pause_all(db.inner(), upload_queue.inner());
    Ok(())
}

#[tauri::command]
pub async fn resume_all_uploads(
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    uploads_resume_all(db.inner(), upload_queue.inner(), &upload_events(&app));
    Ok(())
}

#[tauri::command]
pub async fn set_upload_queue_mode(
    enabled: bool,
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    uploads_set_queue_mode(db.inner(), upload_queue.inner(), &upload_events(&app), enabled)
}

#[tauri::command]
pub async fn reorder_uploads(
    ids: Vec<u64>,
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    uploads_reorder(db.inner(), upload_queue.inner(), &upload_events(&app), &ids)
}

#[tauri::command]
pub async fn retry_upload(
    id: u64,
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    // Retrying a queued/running item would start a second job writing to
    // the same remote file; `retry` refuses anything not failed/cancelled.
    upload_queue.lock().unwrap().retry(id)?;
    persist_upload_state(db.inner(), upload_queue.inner());
    pump_uploads(db.inner(), upload_queue.inner(), &upload_events(&app));
    Ok(())
}

#[tauri::command]
pub async fn delete_upload(
    id: u64,
    // `false` only removes the entry from the list and keeps the uploaded
    // file on the server. Defaults to `true` (the historical behaviour).
    delete_remote: Option<bool>,
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
) -> Result<(), String> {
    uploads_delete(db.inner(), upload_queue.inner(), id, delete_remote.unwrap_or(true)).await
}

/// Stat each path locally and return its byte size (0 on error). Used by the
/// upload prepare flow so multi-episode batches can pass real per-episode
/// sizes to `queue_upload` (otherwise progress bars stay at 0% throughout).
#[tauri::command]
pub fn stat_local_files(paths: Vec<String>) -> Vec<u64> {
    paths.iter()
        .map(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0))
        .collect()
}

/// Requeue all `Error`/`Cancelled` items in the same group_id. Returns the
/// number of items that were requeued.
#[tauri::command]
pub async fn retry_group_uploads(
    group_id: String,
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
    app: tauri::AppHandle,
) -> Result<u32, String> {
    Ok(uploads_retry_where(db.inner(), upload_queue.inner(), &upload_events(&app), |i| {
        i.group_id.as_deref() == Some(group_id.as_str())
            && matches!(i.status, crate::uploads::UploadStatus::Error | crate::uploads::UploadStatus::Cancelled)
    }))
}

/// Requeue every `Error` item across the entire queue (any group, plus
/// ungrouped singletons). Returns the number requeued.
#[tauri::command]
pub async fn retry_all_failed_uploads(
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
    app: tauri::AppHandle,
) -> Result<u32, String> {
    Ok(uploads_retry_where(db.inner(), upload_queue.inner(), &upload_events(&app), |i| {
        matches!(i.status, crate::uploads::UploadStatus::Error)
    }))
}

#[tauri::command]
pub fn clear_completed_uploads(
    upload_queue: tauri::State<'_, crate::uploads::SharedUploadQueue>,
    db: tauri::State<'_, crate::db::Db>,
) -> Result<(), String> {
    uploads_clear_completed(db.inner(), upload_queue.inner());
    Ok(())
}

/// Send a test SMTP email using the saved web GUI SMTP configuration.
/// Sends to the first admin web user's email, or to smtp_from if no web users exist.
#[tauri::command]
pub async fn test_smtp(
    db: tauri::State<'_, crate::db::Db>,
) -> Result<serde_json::Value, String> {
    let cfg = db.load_webgui_config()?;
    if cfg.smtp_host.is_empty() {
        return Err("SMTP host not configured".to_string());
    }
    if cfg.smtp_from.is_empty() {
        return Err("SMTP from address not configured".to_string());
    }
    let sent_to = db.list_web_users()
        .ok()
        .and_then(|users| users.into_iter().find(|u| u.role == "admin").map(|u| u.email))
        .unwrap_or_else(|| cfg.smtp_from.clone());
    crate::web::handlers::send_otp_email(&cfg, &sent_to, "TEST-123456")
        .await
        .map_err(|e| format!("SMTP test failed: {e}"))?;
    Ok(serde_json::json!({ "ok": true, "sent_to": sent_to }))
}

/// Send a test Telegram message with the provided credentials.
#[tauri::command]
pub async fn test_telegram(token: String, chat_id: String) -> Result<(), String> {
    crate::telegram::send_message(
        &token,
        &chat_id,
        "✅ BoxTeam — conexión con Telegram correcta",
    )
    .await
}

/// Send a sample upload card (same formatter as real uploads) so admins can
/// check how announcements look in their channel.
#[tauri::command]
pub async fn test_telegram_upload_sample(token: String, chat_id: String) -> Result<(), String> {
    let caption = crate::upload_notify::build_upload_caption(
        &crate::upload_notify::sample_notice(),
        crate::upload_notify::CAPTION_LIMIT,
    );
    let text = format!("🧪 <i>Ejemplo de aviso de subida</i>\n\n{caption}");
    crate::telegram::send_message(&token, &chat_id, &text).await
}

/// Step-by-step check of the announcement bot (token, bot in the chat,
/// bot's role) for the Settings → Avisos wizard.
#[tauri::command]
pub async fn check_telegram_setup(
    token: String,
    chat_id: String,
) -> Result<crate::telegram::SetupCheck, String> {
    Ok(crate::telegram::check_setup(&token, &chat_id).await)
}

/// Find the chat id of the channel/group/private chat the bot last saw.
#[tauri::command]
pub async fn detect_telegram_chat(token: String) -> Result<crate::telegram::DetectedChat, String> {
    crate::telegram::detect_latest_chat(token.trim())
        .await?
        .ok_or_else(|| {
            "Telegram aún no le ha enviado nada al bot. Añádelo al canal o grupo (en un canal, como administrador), publica un mensaje y vuelve a pulsar Detectar.".to_string()
        })
}

// ─── Personal Telegram subscription commands ───────────────────────────────

/// Returns the current personal subscription for the desktop user (user_id=0).
#[tauri::command]
pub async fn get_telegram_sub(
    app: tauri::AppHandle,
) -> Result<Option<crate::db::TelegramSub>, String> {
    let db = app.state::<crate::db::Db>();
    db.get_telegram_sub(0)
}

/// Generates a 6-digit verification code and sends it to the specified chat_id.
/// The code is stored in the DB with a 24h expiry.
#[tauri::command]
pub async fn link_telegram_bot(
    app: tauri::AppHandle,
    bot_token: String,
) -> Result<crate::db::TelegramSub, String> {
    // Discover the user's chat_id by polling their bot's updates
    let chat_id = crate::telegram::get_updates_first_chat_id(&bot_token)
        .await?
        .ok_or_else(|| {
            "Aún no hay mensajes en tu bot. Abre Telegram, busca tu bot y envíale cualquier mensaje, luego vuelve a intentarlo.".to_string()
        })?;

    let db = app.state::<crate::db::Db>();
    db.upsert_telegram_sub(0, &bot_token, &chat_id, true, true)?;

    // Send a welcome confirmation via the user's own bot
    let welcome = "✅ <b>BoxTeam</b> — Tu bot está vinculado correctamente.\n\nA partir de ahora recibirás avisos personales aquí.";
    crate::telegram::send_message(&bot_token, &chat_id, welcome).await.ok();

    db.get_telegram_sub(0)?.ok_or_else(|| "Error al guardar la suscripción.".to_string())
}

/// Updates notification preferences for the desktop user's personal subscription.
#[tauri::command]
pub async fn update_telegram_sub(
    app: tauri::AppHandle,
    notify_new_content: bool,
    notify_downloads: bool,
) -> Result<(), String> {
    let db = app.state::<crate::db::Db>();
    let sub = db
        .get_telegram_sub(0)?
        .ok_or_else(|| "No hay suscripción activa.".to_string())?;
    db.upsert_telegram_sub(0, &sub.telegram_bot_token, &sub.telegram_chat_id, notify_new_content, notify_downloads)
}

/// Removes the personal subscription for the desktop user.
#[tauri::command]
pub async fn revoke_telegram_sub(app: tauri::AppHandle) -> Result<(), String> {
    let db = app.state::<crate::db::Db>();
    db.delete_telegram_sub(0)
}

// ── Request server ("peticiones") ─────────────────────────────────────────────
// Desktop twins of the /peticiones web routes. The desktop is user 0, and
// `account_id` the FTP account whose request server is used (none = main).

use crate::peticiones::Who;

#[tauri::command]
pub async fn test_peticiones_server(url: String) -> Result<String, String> {
    crate::peticiones::test_server(&url).await.map_err(String::from)
}

/// The links on every FTP account that has a request server.
#[tauri::command]
pub async fn list_peticiones_accounts(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<crate::peticiones::PeticionesStatus>, String> {
    crate::peticiones::statuses(&state, 0).await.map_err(String::from)
}

#[tauri::command]
pub async fn get_peticiones_status(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
) -> Result<crate::peticiones::PeticionesStatus, String> {
    crate::peticiones::status(&state, Who::new(0, account_id)).await.map_err(String::from)
}

#[tauri::command]
pub async fn connect_peticiones(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
    username: String,
    password: String,
) -> Result<crate::peticiones::PeticionesStatus, String> {
    crate::peticiones::connect(&state, Who::new(0, account_id), &username, &password).await.map_err(String::from)
}

/// «Conectar Telegram»: a link and a code for the bot.
#[tauri::command]
pub async fn start_peticiones_telegram(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
) -> Result<crate::peticiones::TelegramLink, String> {
    crate::peticiones::start_telegram(&state, Who::new(0, account_id)).await.map_err(String::from)
}

#[tauri::command]
pub async fn poll_peticiones_telegram(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
) -> Result<crate::peticiones::TelegramLogin, String> {
    crate::peticiones::poll_telegram(&state, Who::new(0, account_id)).await.map_err(String::from)
}

#[tauri::command]
pub async fn get_peticiones_login_options(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
) -> Result<crate::peticiones::LoginOptions, String> {
    crate::peticiones::login_options(&state, Who::new(0, account_id)).await.map_err(String::from)
}

#[tauri::command]
pub async fn get_peticiones_profile(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
) -> Result<crate::peticiones::Profile, String> {
    crate::peticiones::profile(&state, Who::new(0, account_id)).await.map_err(String::from)
}

#[tauri::command]
pub async fn link_peticiones_telegram(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
) -> Result<crate::peticiones::TelegramLink, String> {
    crate::peticiones::telegram_link(&state, Who::new(0, account_id)).await.map_err(String::from)
}

#[tauri::command]
pub async fn disconnect_peticiones(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
) -> Result<(), String> {
    crate::peticiones::disconnect(&state, Who::new(0, account_id)).await.map_err(String::from)
}

/// Aired episodes a requested season still lacks (upload form).
#[tauri::command]
pub async fn get_peticion_missing_episodes(
    state: tauri::State<'_, crate::db::Db>,
    account_id: i64,
    tmdb_id: i64,
    season: i64,
    uhd: bool,
) -> Result<Vec<i64>, String> {
    crate::peticiones::missing_episodes(&state, account_id, tmdb_id, season, uhd).await
}

#[tauri::command]
pub async fn list_peticiones(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
    filter: String,
    sort: Option<String>,
) -> Result<Vec<crate::peticiones::Peticion>, String> {
    let sort = sort.unwrap_or_else(|| "votes".to_string());
    crate::peticiones::list(&state, Who::new(0, account_id), &filter, &sort).await.map_err(String::from)
}

#[tauri::command]
pub async fn set_peticion_note(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
    id: i64,
    note: String,
) -> Result<crate::peticiones::Peticion, String> {
    crate::peticiones::set_note(&state, Who::new(0, account_id), id, &note).await.map_err(String::from)
}

#[tauri::command]
pub async fn ask_peticion(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
    media_type: String,
    tmdb_id: i64,
    season: Option<i64>,
    quality: Option<String>,
    note: Option<String>,
) -> Result<crate::peticiones::AskResult, String> {
    crate::peticiones::ask(&state, Who::new(0, account_id), &media_type, tmdb_id, season, quality, note).await.map_err(String::from)
}

#[tauri::command]
pub async fn set_peticion_status(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
    id: i64,
    status: String,
    reason: Option<String>,
) -> Result<crate::peticiones::Peticion, String> {
    crate::peticiones::set_status(&state, Who::new(0, account_id), id, &status, reason).await.map_err(String::from)
}

/// Requests marked to download by themselves, with their quality profile.
#[tauri::command]
pub async fn list_peticion_autodl(
    state: tauri::State<'_, crate::db::Db>,
) -> Result<Vec<crate::db::PeticionAutodl>, String> {
    state.peticion_autodl_list()
}

/// Marks or unmarks a request to download by itself once it is on the FTP.
/// Turning it on looks at what is already indexed right away.
#[tauri::command]
pub async fn set_peticion_autodl(
    state: tauri::State<'_, crate::db::Db>,
    queue_state: tauri::State<'_, crate::downloads::SharedQueue>,
    app: tauri::AppHandle,
    account_id: Option<i64>,
    id: i64,
    media_type: String,
    tmdb_id: i64,
    season: Option<i64>,
    title: String,
    enabled: bool,
    profile_id: Option<i64>,
) -> Result<(), String> {
    let window = app.get_webview_window("main")
        .filter(|w| w.is_visible().ok().unwrap_or(false));
    apply_peticion_autodl(
        state.inner().clone(),
        queue_state.inner().clone(),
        window,
        account_id.unwrap_or(crate::accounts::MAIN_ACCOUNT),
        id,
        &media_type,
        tmdb_id,
        season,
        &title,
        enabled,
        profile_id,
    )
}

/// Shared by the Tauri command and the web handler.
#[allow(clippy::too_many_arguments)]
pub fn apply_peticion_autodl(
    db: crate::db::Db,
    queue: crate::downloads::SharedQueue,
    window: Option<tauri::WebviewWindow>,
    account_id: i64,
    id: i64,
    media_type: &str,
    tmdb_id: i64,
    season: Option<i64>,
    title: &str,
    enabled: bool,
    profile_id: Option<i64>,
) -> Result<(), String> {
    if media_type != "movie" && media_type != "tv" {
        return Err("Tipo de petición no válido".to_string());
    }
    // Below 0: an ask still waiting for a yes (household.rs).
    if tmdb_id <= 0 || id == 0 {
        return Err("Petición no válida".to_string());
    }
    let title: String = title.trim().chars().take(300).collect();
    let season = if media_type == "tv" { season } else { None };
    // The chosen quality profile when it still exists; otherwise the same
    // default as a new watchlist entry, the first profile.
    let profiles = db.get_quality_profiles().unwrap_or_default();
    let profile_id = profile_id
        .filter(|id| profiles.iter().any(|p| p.id == *id))
        .or_else(|| profiles.first().map(|p| p.id))
        .unwrap_or(1);
    db.set_peticion_autodl(account_id, id, tmdb_id, media_type, season, &title, profile_id, enabled)?;
    if enabled {
        tokio::spawn(async move {
            trigger_watchlist_auto_downloads(db, queue, window).await;
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn unvote_peticion(
    state: tauri::State<'_, crate::db::Db>,
    account_id: Option<i64>,
    id: i64,
) -> Result<String, String> {
    crate::peticiones::unvote(&state, Who::new(0, account_id), id).await.map_err(String::from)
}

// `start_indexing_internal` requires a live FTP connection and a Tauri
// AppHandle, which cannot be constructed in unit tests. Instead we test the
// supporting pure helpers and document the integration-test scenarios.
//
// Integration tests that require a real FTP server:
//   1. Call start_indexing_internal with a live FTP pointing at a small tree.
//      Measure wall-clock time: should complete the upsert loop without
//      waiting for TMDB (i.e. loop finishes before any TMDB response arrives).
//   2. After the loop resolves, verify that `metadata_tasks` are awaited and
//      that `index:update` events fire for each new file.
//   3. Verify `index:complete` fires only AFTER all background tasks finish,
//      even though the loop itself did not block on TMDB.

#[cfg(test)]
mod indexing_tests {
    use super::*;

    #[test]
    fn episodes_of_a_show_share_one_tmdb_lookup_key() {
        let a = tmdb_lookup_key("The Bear", Some(2022), "tv");
        let b = tmdb_lookup_key("the bear ", Some(2022), "tv");
        assert_eq!(a, b);
        assert_ne!(a, tmdb_lookup_key("The Bear", Some(2022), "movie"));
        assert_ne!(a, tmdb_lookup_key("The Bear", None, "tv"));
    }

    #[tokio::test]
    async fn lookup_cache_runs_each_key_once_even_when_concurrent() {
        let cache = LookupCache::default();
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for _ in 0..60 {
            let cell = cache.ratings_cell("tt0000001");
            let calls = calls.clone();
            tasks.push(tokio::spawn(async move {
                cell.get_or_init(|| async {
                    calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                    FetchedRatings::default()
                })
                .await
                .clone()
            }));
        }
        for t in tasks {
            t.await.expect("task");
        }
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    // ── looks_like_tv_content ───────────────────────────────────────────────

    #[test]
    fn looks_like_tv_when_season_is_set() {
        let parsed = crate::parser::parse_media_path("", "Show.S02E05.1080p.mkv");
        assert!(looks_like_tv_content("", "Show.S02E05.1080p.mkv", &parsed));
    }

    #[test]
    fn looks_like_tv_when_path_contains_season_keyword() {
        let parsed = crate::parser::parse_media_path("", "episode.mkv");
        assert!(looks_like_tv_content(
            "/TV/Show/Season 01/episode.mkv",
            "episode.mkv",
            &parsed
        ));
    }

    #[test]
    fn not_tv_for_plain_movie() {
        let parsed = crate::parser::parse_media_path("", "The.Batman.2022.1080p.mkv");
        assert!(!looks_like_tv_content("", "The.Batman.2022.1080p.mkv", &parsed));
    }

    // ── detect_media_type ──────────────────────────────────────────────────

    #[test]
    fn detects_movie_type_from_folder_mapping() {
        let mut folder_types = std::collections::HashMap::new();
        folder_types.insert("Peliculas".to_string(), "movie".to_string());
        let mt = detect_media_type("/Compartida/Peliculas/Batman.mkv", "/Compartida", &folder_types);
        assert_eq!(mt.as_deref(), Some("movie"));
    }

    #[test]
    fn detects_tv_type_from_folder_mapping() {
        let mut folder_types = std::collections::HashMap::new();
        folder_types.insert("Series".to_string(), "tv".to_string());
        let mt = detect_media_type("/Compartida/Series/Show/ep.mkv", "/Compartida", &folder_types);
        assert_eq!(mt.as_deref(), Some("tv"));
    }

    #[test]
    fn returns_none_for_unmapped_folder() {
        let folder_types = std::collections::HashMap::new();
        let mt = detect_media_type("/Compartida/Unknown/file.mkv", "/Compartida", &folder_types);
        assert_eq!(mt, None);
    }

    #[test]
    fn classic_folder_needs_no_mapping_but_the_saved_one_wins() {
        let mut folder_types = std::collections::HashMap::new();
        folder_types.insert("Peliculas".to_string(), "movie".to_string());
        let path = "/Compartida/Cine clásico/Casablanca (1942).mkv";
        assert_eq!(detect_media_type(path, "/Compartida", &folder_types).as_deref(), Some("classic"));
        folder_types.insert("Cine clásico".to_string(), "movie".to_string());
        assert_eq!(detect_media_type(path, "/Compartida", &folder_types).as_deref(), Some("movie"));
        let series = "/Compartida/Series Clasicas/Show/S01E01.mkv";
        assert_eq!(detect_media_type(series, "/Compartida", &folder_types).as_deref(), Some("classic_tv"));
        // A loose file in the root is not a folder.
        assert_eq!(detect_media_type("/Compartida/Clasicos.mkv", "/Compartida", &folder_types), None);
    }

    #[test]
    fn classics_download_with_the_films_unless_they_have_their_own_folder() {
        let config = |classic: &str| -> crate::db::AppConfig {
            serde_json::from_value(serde_json::json!({
                "ftp_host": "", "ftp_port": 21, "ftp_user": "", "ftp_pass": "", "ftp_root": "/",
                "tmdb_api_key": "", "default_language": "es", "download_folder": "/d",
                "folder_types": "{}", "max_concurrent_downloads": 2, "alphabetical_subfolders": false,
                "classic_destination": classic,
                "genre_destinations": r#"[{"genre_ids":[37],"destination":"/west","media_types":["movie"]}]"#
            }))
            .expect("config json")
        };
        let file = "Casablanca (1942).mkv";
        let local = |classic: &str, genres: &str| {
            compute_local_path(&config(classic), &format!("/Cine clasico/{file}"), file, Some("classic"), Some(genres))
                .expect("local path")
        };
        let at = |root: &str| std::path::Path::new(root).join("Casablanca (1942)").join(file);
        assert_eq!(local("", "[18]"), at("/d/Movies"));
        assert_eq!(local("", "[37]"), at("/west"));
        assert_eq!(local("/clasicos", "[18]"), at("/clasicos"));
        assert_eq!(local("/clasicos", "[37]"), at("/clasicos"));

        let episode = "Show S01E01.mkv";
        let local_tv = |own: &str| {
            let config = crate::db::AppConfig { classic_tv_destination: own.into(), ..config("") };
            compute_local_path(&config, &format!("/Series clasicas/Show/{episode}"), episode, Some("classic_tv"), None).expect("local path")
        };
        let at_tv = |root: &str| std::path::Path::new(root).join("Show").join("Season 01").join(episode);
        assert_eq!(local_tv(""), at_tv("/d/TV Shows"));
        assert_eq!(local_tv("/series-clasicas"), at_tv("/series-clasicas"));
    }

    #[test]
    fn classics_are_plain_films_and_series_outside_the_app() {
        assert_eq!(plain_media_type("classic"), "movie");
        assert_eq!(plain_media_type("classic_tv"), "tv");
        assert_eq!(plain_media_type("documentary"), "documentary");
        assert_eq!(emby_item_types(Some("classic_tv")), "Series");
        assert_eq!(plex_library_types(Some("classic_tv")), &[2]);
    }

    #[tokio::test]
    async fn root_folders_finds_an_empty_new_folder() {
        let ftp = crate::test_ftp::FakeFtp::start(Default::default()).await;
        ftp.mkdir("/Series Clasicas");
        assert_eq!(root_folders(1, &ftp.endpoint, "/").await, ["Series Clasicas"]);
        let connections = |log: Vec<String>| log.iter().filter(|l| l.starts_with("USER")).count();
        root_folders(1, &ftp.endpoint, "/").await;
        assert_eq!(connections(ftp.log()), 1, "the second file reuses the listing");
    }

    // ── normalize_title ────────────────────────────────────────────────────

    #[test]
    fn normalizes_title_strips_punctuation_and_lowercases() {
        assert_eq!(normalize_title("The Batman (2022)!"), "the batman 2022");
    }

    #[test]
    fn normalizes_title_collapses_whitespace() {
        assert_eq!(normalize_title("  Dark   Knight  "), "dark knight");
    }

    // ── Background spawn: tokio integration ──────────────────────────────
    // Verifies that spawned tasks (the pattern used in the index loop) run
    // to completion and can write to a shared flag.

    #[tokio::test]
    async fn spawned_metadata_tasks_run_to_completion() {
        use std::sync::{Arc, Mutex};

        let counter = Arc::new(Mutex::new(0usize));
        let mut tasks = Vec::new();

        for _ in 0..5 {
            let counter = counter.clone();
            tasks.push(tokio::spawn(async move {
                // Simulate lightweight async work (no real HTTP)
                tokio::time::sleep(std::time::Duration::from_millis(1)).await;
                let mut c = counter.lock().unwrap();
                *c += 1;
            }));
        }

        for task in tasks {
            task.await.expect("task should not panic");
        }

        assert_eq!(*counter.lock().unwrap(), 5);
    }

    #[tokio::test]
    async fn index_loop_does_not_block_on_background_tasks() {
        // The loop itself must complete without awaiting any background task.
        // We verify this by measuring that spawned heavy tasks don't delay
        // the code that comes after the loop (the commit_batch + cleanup).
        use std::sync::{Arc, Mutex};
        use std::time::Instant;

        let loop_done_at = Arc::new(Mutex::new(None::<Instant>));
        let task_done_at = Arc::new(Mutex::new(None::<Instant>));

        let loop_done_clone = loop_done_at.clone();
        let task_done_clone = task_done_at.clone();

        let mut tasks = Vec::new();

        // Simulate "new file" path: spawn, don't await in loop
        tasks.push(tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            *task_done_clone.lock().unwrap() = Some(Instant::now());
        }));

        // Record when the "loop" finished (before awaiting tasks)
        *loop_done_clone.lock().unwrap() = Some(Instant::now());

        // Now await tasks (as start_indexing_internal does after the loop)
        for task in tasks {
            task.await.unwrap();
        }

        let loop_done = loop_done_at.lock().unwrap().unwrap();
        let task_done = task_done_at.lock().unwrap().unwrap();

        // The task completed after the loop — confirming the loop did not block on it.
        assert!(
            task_done > loop_done,
            "task should complete AFTER loop records completion"
        );
    }
}

#[cfg(test)]
mod prune_tests {
    use super::*;
    use std::path::PathBuf;

    /// Unique temp directory for one test (no external tempfile crate).
    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "boxteam-prune-{}-{}",
            std::process::id(),
            tag
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn prunes_empty_title_and_alpha_but_keeps_root() {
        let root = scratch("keep-root").join("Movies");
        let movie = root.join("A").join("Avatar (2009)");
        std::fs::create_dir_all(&movie).unwrap();
        let file = movie.join("avatar.mkv");
        std::fs::write(&file, b"x").unwrap();

        std::fs::remove_file(&file).unwrap();
        prune_empty_media_dirs(&file, &[root.clone()]);

        assert!(!movie.exists(), "empty title folder should be removed");
        assert!(!root.join("A").exists(), "empty alpha folder should be removed");
        assert!(root.exists(), "destination root must be preserved");

        let _ = std::fs::remove_dir_all(root.parent().unwrap());
    }

    #[test]
    fn stops_at_alpha_folder_shared_with_another_title() {
        let root = scratch("shared-alpha").join("Movies");
        let avatar = root.join("A").join("Avatar (2009)");
        let alien = root.join("A").join("Alien (1979)");
        std::fs::create_dir_all(&avatar).unwrap();
        std::fs::create_dir_all(&alien).unwrap();
        std::fs::write(alien.join("alien.mkv"), b"x").unwrap();
        let file = avatar.join("avatar.mkv");
        std::fs::write(&file, b"x").unwrap();

        std::fs::remove_file(&file).unwrap();
        prune_empty_media_dirs(&file, &[root.clone()]);

        assert!(!avatar.exists(), "deleted title folder should be removed");
        assert!(root.join("A").exists(), "alpha folder still holding another title must stay");
        assert!(alien.exists(), "other title must be untouched");

        let _ = std::fs::remove_dir_all(root.parent().unwrap());
    }

    #[test]
    fn does_nothing_when_outside_any_root() {
        let base = scratch("outside");
        let stray = base.join("somewhere").join("Title");
        std::fs::create_dir_all(&stray).unwrap();
        let file = stray.join("f.mkv");
        std::fs::write(&file, b"x").unwrap();
        std::fs::remove_file(&file).unwrap();

        // Root points elsewhere → nothing should be pruned.
        prune_empty_media_dirs(&file, &[base.join("Movies")]);
        assert!(stray.exists(), "folders outside the roots must be left alone");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn prunes_tv_season_then_show_folder() {
        let root = scratch("tv").join("TV Shows");
        let season = root.join("Breaking Bad").join("Season 01");
        std::fs::create_dir_all(&season).unwrap();
        let file = season.join("ep01.mkv");
        std::fs::write(&file, b"x").unwrap();

        std::fs::remove_file(&file).unwrap();
        prune_empty_media_dirs(&file, &[root.clone()]);

        assert!(!season.exists(), "empty season folder should be removed");
        assert!(!root.join("Breaking Bad").exists(), "empty show folder should be removed");
        assert!(root.exists(), "destination root must be preserved");

        let _ = std::fs::remove_dir_all(root.parent().unwrap());
    }
}

// ── Fix 5: IPC progress batching tests ───────────────────────────────────────
// The batching logic lives inside start_indexing_internal and requires a live
// Tauri window to emit. We test the pure batching arithmetic here to ensure:
// - N files produce ceil(N/50) batches
// - No files are lost (every item appears in exactly one batch)
// - The final partial batch is always flushed

#[cfg(test)]
mod batching_tests {
    /// Simulate the batching logic from start_indexing_internal without Tauri.
    /// Returns a Vec of batch sizes (how many items per emitted event).
    fn simulate_batching(total_files: usize, batch_size: usize) -> Vec<usize> {
        let mut batches: Vec<usize> = Vec::new();
        let mut current_batch = 0usize;

        for _ in 0..total_files {
            current_batch += 1;
            if current_batch >= batch_size {
                batches.push(current_batch);
                current_batch = 0;
            }
        }
        // Flush remainder (equivalent to flush_progress_batch after loop)
        if current_batch > 0 {
            batches.push(current_batch);
        }
        batches
    }

    #[test]
    fn exactly_50_files_produce_one_batch() {
        let batches = simulate_batching(50, 50);
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0], 50);
    }

    #[test]
    fn exactly_100_files_produce_two_batches() {
        let batches = simulate_batching(100, 50);
        assert_eq!(batches.len(), 2);
        assert!(batches.iter().all(|&b| b == 50));
    }

    #[test]
    fn no_files_produce_no_batches() {
        let batches = simulate_batching(0, 50);
        assert!(batches.is_empty());
    }

    #[test]
    fn partial_batch_is_flushed_at_end() {
        // 127 files → 2 full batches (100 total) + 1 partial (27)
        let batches = simulate_batching(127, 50);
        assert_eq!(batches.len(), 3);
        assert_eq!(batches[0], 50);
        assert_eq!(batches[1], 50);
        assert_eq!(batches[2], 27);
    }

    #[test]
    fn single_file_produces_one_batch_of_size_1() {
        let batches = simulate_batching(1, 50);
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0], 1);
    }

    #[test]
    fn no_files_are_lost_for_various_totals() {
        for total in [1, 49, 50, 51, 99, 100, 101, 500, 1001] {
            let batches = simulate_batching(total, 50);
            let sum: usize = batches.iter().sum();
            assert_eq!(sum, total, "Lost files for total={total}: sum={sum}");
        }
    }

    #[test]
    fn batch_count_equals_ceil_total_div_batch_size() {
        for total in [1usize, 49, 50, 51, 99, 100, 101, 500, 1001] {
            let batches = simulate_batching(total, 50);
            let expected_batches = total.div_ceil(50);
            assert_eq!(
                batches.len(),
                expected_batches,
                "Wrong batch count for total={total}"
            );
        }
    }
}

#[cfg(test)]
mod classification_tests {
    use super::looks_like_tv_content;

    fn is_tv(path: &str) -> bool {
        let filename = path.rsplit('/').next().unwrap_or(path);
        let parsed = crate::parser::parse_media_path(path, filename);
        looks_like_tv_content(path, filename, &parsed)
    }

    #[test]
    fn movies_with_tv_words_in_the_title_stay_movies() {
        for path in [
            "/Peliculas/Season.of.the.Witch.2011.1080p.BluRay.mkv",
            "/Peliculas/Star Wars Episode IV - A New Hope (1977).mkv",
            "/Peliculas/Blade.Runner.2049.2017.2160p.mkv",
            "/Peliculas/1917.2019.1080p.BluRay.x264-SPARKS.mkv",
            "/Peliculas/Capitan America Brave New World (2025) 4K.mkv",
            "/Peliculas/Dune (2021)/movie.mkv",
        ] {
            assert!(!is_tv(path), "classified as TV: {path}");
        }
    }

    #[test]
    fn episodes_are_detected_as_tv() {
        for path in [
            "/Mixto/Breaking.Bad.S01E01.1080p.mkv",
            "/Mixto/El Ministerio del Tiempo T2E05.mkv",
            "/Mixto/Merli [HDTV][Cap.312].avi",
            "/Mixto/Los Serrano Capitulo 42.avi",
            "/Mixto/Elite 3x05.mkv",
            "/Mixto/The.Daily.Show.2024.11.05.Guest.1080p.mkv",
            "/Mixto/Breaking Bad/Season 1/01.mkv",
            "/Mixto/[SubsPlease] Shingeki no Kyojin - 87 (1080p).mkv",
        ] {
            assert!(is_tv(path), "not classified as TV: {path}");
        }
    }
}

#[cfg(test)]
mod audio_preference_tests {
    use super::audio_codec_matches;

    #[test]
    fn audio_preferences_match_combined_and_legacy_labels() {
        assert!(audio_codec_matches("TrueHD Atmos", "Atmos"));
        assert!(audio_codec_matches("TrueHD Atmos", "TrueHD"));
        assert!(audio_codec_matches("EAC3 Atmos", "Atmos"));
        assert!(audio_codec_matches("DTS:X", "DTS-X"));
        assert!(audio_codec_matches("DTS-HD MA", "DTS-HD MA"));
        assert!(audio_codec_matches("TRUEHD", "TrueHD"));
        assert!(!audio_codec_matches("EAC3", "AC3"));
        assert!(!audio_codec_matches("DTS-HD MA", "DTS"));
        assert!(!audio_codec_matches("AAC", ""));
    }
}

#[cfg(test)]
mod account_index_tests {
    use crate::accounts::{FtpAccount, MAIN_ACCOUNT};
    use crate::test_ftp::{Behaviour, FakeFtp};

    fn extra(name: &str, server: &FakeFtp) -> FtpAccount {
        serde_json::from_value(serde_json::json!({
            "name": name,
            "host": server.endpoint.host,
            "port": server.endpoint.port,
            "user": server.endpoint.user,
            "pass": server.endpoint.pass,
        }))
        .expect("account json")
    }

    /// The whole pass against three servers: one account per server, one of
    /// them refusing the login.
    #[tokio::test]
    async fn accounts_are_indexed_apart_and_one_failing_does_not_stop_the_rest() {
        let dir = std::env::temp_dir().join(format!("boxteam-accounts-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).expect("dir");
        let db = crate::db::Db::open_at_for_tests(&dir.join("library.db"));

        let main = FakeFtp::start(Behaviour::default()).await;
        main.put("/Films/Alpha.2020.1080p.mkv", vec![1; 10]);
        main.put("/Films/Beta.2021.1080p.mkv", vec![1; 10]);
        let second = FakeFtp::start(Behaviour::default()).await;
        // The same path as on the main server, and another release of Beta.
        second.put("/Films/Alpha.2020.1080p.mkv", vec![1; 20]);
        second.put("/Films/Beta.2021.2160p.mkv", vec![1; 20]);
        let broken = FakeFtp::start(Behaviour { refuse_login: true, ..Behaviour::default() }).await;

        let config: crate::db::AppConfig = serde_json::from_value(serde_json::json!({
            "ftp_host": main.endpoint.host, "ftp_port": main.endpoint.port,
            "ftp_user": main.endpoint.user, "ftp_pass": main.endpoint.pass,
            "ftp_root": "/", "tmdb_api_key": "", "default_language": "es",
            "download_folder": "", "folder_types": "{}", "max_concurrent_downloads": 2
        }))
        .expect("config");
        db.save_config(&config).expect("save config");
        let second_id = db.save_ftp_account(extra("Segunda", &second)).expect("second");
        let broken_id = db.save_ftp_account(extra("Rota", &broken)).expect("broken");

        // Already matched on the main account, so nothing here asks TMDB.
        for name in ["Alpha.2020.1080p.mkv", "Beta.2021.1080p.mkv", "Gone.2019.1080p.mkv"] {
            let path = format!("/Films/{name}");
            let parsed = crate::parser::parse_media_path(&path, name);
            db.upsert_media(MAIN_ACCOUNT, &path, name, Some(10), &parsed, Some("movie"), None, "/").expect("upsert");
        }
        db.fill_synthetic_metadata_for_tests().expect("metadata");

        super::run_index_passes(db.clone(), None, None).await.expect("pass");

        let items = db.get_all_media().expect("media");
        let of = |id: i64| {
            let mut v: Vec<_> = items.iter().filter(|i| i.account_id == id).collect();
            v.sort_by(|a, b| a.ftp_path.cmp(&b.ftp_path));
            v
        };
        // Cleaned up only where the file is gone.
        let (a, b) = (of(MAIN_ACCOUNT), of(second_id));
        assert_eq!(a.len(), 2);
        assert_eq!(b.len(), 2);
        assert_eq!(a[0].ftp_path, b[0].ftp_path);
        assert_eq!((a[0].size_bytes, b[0].size_bytes), (Some(10), Some(20)));
        // The second account got the match the first one already had.
        assert!(a[0].tmdb_id.is_some());
        assert_eq!((a[0].tmdb_id, a[1].tmdb_id), (b[0].tmdb_id, b[1].tmdb_id));

        let accounts = db.ftp_accounts().expect("accounts");
        let by = |id: i64| accounts.iter().find(|a| a.id == id).expect("account");
        assert!(by(second_id).last_indexed_at.is_some() && by(second_id).last_error.is_none());
        assert!(by(broken_id).last_indexed_at.is_none() && by(broken_id).last_error.is_some());

        // A server that stops answering keeps its titles.
        second.with(|b| b.refuse_login = true);
        super::run_index_passes(db.clone(), None, None).await.expect("second pass");
        assert_eq!(db.get_all_media().expect("media").len(), 4);
        std::fs::remove_dir_all(&dir).ok();
    }
}

#[cfg(test)]
mod ratings_backoff_tests {
    use super::ratings_recently_checked;
    use chrono::{Duration, TimeZone, Utc};

    #[test]
    fn never_checked_is_due() {
        let now = Utc.with_ymd_and_hms(2026, 11, 23, 12, 0, 0).unwrap();
        assert!(!ratings_recently_checked(None, Some("2026-11-11"), now));
        assert!(!ratings_recently_checked(Some("garbage"), None, now));
    }

    #[test]
    fn recent_release_retries_daily() {
        let now = Utc.with_ymd_and_hms(2026, 11, 23, 12, 0, 0).unwrap();
        let fifteen_min_ago = (now - Duration::minutes(15)).to_rfc3339();
        let two_days_ago = (now - Duration::days(2)).to_rfc3339();
        assert!(ratings_recently_checked(Some(&fifteen_min_ago), Some("2026-11-11"), now));
        assert!(!ratings_recently_checked(Some(&two_days_ago), Some("2026-11-11"), now));
        // Unknown release date behaves like a recent one.
        assert!(!ratings_recently_checked(Some(&two_days_ago), None, now));
    }

    #[test]
    fn old_release_retries_weekly() {
        let now = Utc.with_ymd_and_hms(2026, 11, 23, 12, 0, 0).unwrap();
        let two_days_ago = (now - Duration::days(2)).to_rfc3339();
        let eight_days_ago = (now - Duration::days(8)).to_rfc3339();
        assert!(ratings_recently_checked(Some(&two_days_ago), Some("2019-05-01"), now));
        assert!(!ratings_recently_checked(Some(&eight_days_ago), Some("2019-05-01"), now));
    }
}

#[cfg(test)]
mod indexing_guard_tests {
    use super::{ensure_not_indexing, is_indexing_running, IndexingGuard};

    #[test]
    fn only_one_index_pass_at_a_time_and_flag_clears_on_drop() {
        let first = IndexingGuard::try_acquire().expect("first pass starts");
        assert!(IndexingGuard::try_acquire().is_none(), "second pass must be refused");
        assert!(ensure_not_indexing().is_err(), "resets blocked while indexing");
        assert!(is_indexing_running(), "status reports the running pass");
        drop(first);
        assert!(ensure_not_indexing().is_ok());
        assert!(!is_indexing_running(), "status clears when the pass ends");
        let again = IndexingGuard::try_acquire();
        assert!(again.is_some(), "a new pass can start after the first ends");
    }
}

#[cfg(test)]
mod metadata_backoff_tests {
    use super::metadata_recently_checked;

    #[test]
    fn unmatched_titles_wait_a_day_old_incomplete_titles_a_week() {
        let now = chrono::Utc::now();
        let ago = |h: i64| (now - chrono::Duration::hours(h)).to_rfc3339();
        // Never checked → due.
        assert!(!metadata_recently_checked(None, None, now));
        // Unmatched (no release date): 1-day window.
        assert!(metadata_recently_checked(Some(&ago(5)), None, now));
        assert!(!metadata_recently_checked(Some(&ago(30)), None, now));
        // Old release missing a synopsis: weekly.
        assert!(metadata_recently_checked(Some(&ago(30)), Some("2001-05-01"), now));
        assert!(!metadata_recently_checked(Some(&ago(24 * 8)), Some("2001-05-01"), now));
    }
}

#[cfg(test)]
mod tagged_match_tests {
    use super::{FileIds, LookupCache};

    /// Live check against TMDB: a "{tmdb-…}" tag matches a title the search
    /// can't find. Run with `TMDB_API_KEY=… cargo test -- --ignored tagged`.
    #[tokio::test]
    #[ignore = "needs network and TMDB_API_KEY"]
    async fn tagged_documentary_matches_without_searching() {
        let Ok(key) = std::env::var("TMDB_API_KEY") else { return };
        let file = "Mínimo contacto (2026.WEB-DL.1080P.AVC.SPA.ENG.EAC3 5.1.EAC3 5.1.SUBS) {tmdb-1632599}.mkv";
        let parsed = crate::parser::parse_media_path(&format!("/Documentales 4K 2160p - HD 1080p/{file}"), file);

        // The title search alone finds nothing (or something else).
        let searched = crate::tmdb::smart_search(&key, &parsed.title, parsed.year, "movie")
            .await
            .expect("search runs");
        println!("untagged search: {:?}", searched.as_ref().map(|(m, t)| (m.id, m.title.clone(), *t)));
        assert_ne!(searched.map(|(m, _)| m.id), Some(1632599));

        let lookups = LookupCache::default();
        let (movie, kind) = lookups
            .tmdb_from_ids(&key, FileIds::from_parsed(&parsed), "movie")
            .await
            .expect("tagged id resolves");
        println!("tagged: {} {:?} / {:?} poster={:?}", movie.id, movie.title, movie.title_en, movie.poster_path);
        assert_eq!((movie.id, kind.as_str()), (1632599, "movie"));
        assert!(movie.poster_path.is_some());

        // A bad id falls through (None), so indexing goes back to searching.
        let bad = FileIds { tmdb_id: Some(999_999_999), imdb_id: None };
        assert!(lookups.tmdb_from_ids(&key, bad, "movie").await.is_none());
    }
}

#[cfg(test)]
mod media_server_presence_tests {
    use super::{exists_in_emby_at, exists_in_plex_at, MediaBadgeQuery};
    use axum::extract::{Path, Query};
    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::{json, Value};
    use std::collections::HashMap;

    fn query(filename: &str, title: &str, year: Option<i64>, tmdb: Option<i64>, media_type: &str) -> MediaBadgeQuery {
        MediaBadgeQuery {
            id: 1,
            ftp_path: format!("/media/{filename}"),
            filename: filename.to_string(),
            title: Some(title.to_string()),
            title_en: None,
            year,
            imdb_id: None,
            tmdb_id: tmdb,
            media_type: Some(media_type.to_string()),
            size_bytes: None,
        }
    }

    #[test]
    fn local_copy_counts_only_with_the_ftp_size() {
        let dir = std::env::temp_dir().join(format!("boxteam-badge-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        let config: crate::db::AppConfig = serde_json::from_value(json!({
            "ftp_host": "ftp.example.test", "ftp_port": 21, "ftp_user": "u", "ftp_pass": "p",
            "ftp_root": "/", "tmdb_api_key": "", "default_language": "es",
            "download_folder": dir.to_string_lossy(), "folder_types": "{}",
            "max_concurrent_downloads": 2
        }))
        .expect("config json");
        let mut q = query("Show (2022) S01E01.mkv", "Show", Some(2022), None, "tv");
        assert_eq!(super::local_copy_state(&config, &q), (false, false), "nothing on disk");

        let path = super::compute_local_path(&config, &q.ftp_path, &q.filename, q.media_type.as_deref(), None)
            .expect("local path");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, vec![0u8; 10]).unwrap();

        assert_eq!(super::local_copy_state(&config, &q), (true, false), "size unknown: trust the file");
        q.size_bytes = Some(10);
        assert_eq!(super::local_copy_state(&config, &q), (true, false));
        q.size_bytes = Some(25);
        assert_eq!(super::local_copy_state(&config, &q), (false, true), "short copy is broken");
        std::fs::remove_dir_all(&dir).ok();
    }

    async fn serve(app: Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind mock server");
        let addr = listener.local_addr().expect("mock server address");
        tokio::spawn(async move {
            axum::serve(listener, app).await.ok();
        });
        format!("http://{addr}")
    }

    /// Fake Emby: Inception and Breaking Bad by id, two films called «Dune»
    /// by title, and three episodes of Breaking Bad season 1.
    async fn emby_server() -> String {
        async fn items(Query(q): Query<HashMap<String, String>>) -> Json<Value> {
            let get = |k: &str| q.get(k).map(String::as_str).unwrap_or_default();
            let items = if get("ParentId") == "series-bb" {
                json!([
                    {"Id": "e1", "Type": "Episode", "ParentIndexNumber": 1, "IndexNumber": 1},
                    {"Id": "e2", "Type": "Episode", "ParentIndexNumber": 1, "IndexNumber": 2, "IndexNumberEnd": 3}
                ])
            } else if get("AnyProviderIdEquals").contains("tmdb.27205") {
                json!([{"Id": "m1", "Name": "Origen", "Type": "Movie", "ProductionYear": 2010, "ProviderIds": {"Tmdb": "27205", "Imdb": "tt1375666"}}])
            } else if get("AnyProviderIdEquals").contains("tmdb.1396") {
                json!([{"Id": "series-bb", "Name": "Breaking Bad", "Type": "Series", "ProductionYear": 2008, "ProviderIds": {"Tmdb": "1396"}}])
            } else if get("AnyProviderIdEquals").contains("tmdb.555") {
                // An old server that ignores the filter and returns anything.
                json!([{"Id": "x", "Name": "Otra", "Type": "Movie", "ProductionYear": 2001, "ProviderIds": {"Tmdb": "1"}}])
            } else if get("SearchTerm") == "Dune" {
                json!([
                    {"Id": "d1", "Name": "Dune", "Type": "Movie", "ProductionYear": 1984, "ProviderIds": {"Tmdb": "841"}},
                    {"Id": "d2", "Name": "Dune", "Type": "Movie", "ProductionYear": 2021, "ProviderIds": {"Tmdb": "438631"}}
                ])
            } else {
                json!([])
            };
            Json(json!({ "Items": items }))
        }
        serve(Router::new().route("/Items", get(items))).await
    }

    #[tokio::test]
    async fn emby_matches_by_id_title_year_and_episode() {
        let base = emby_server().await;
        let check = |q: MediaBadgeQuery| {
            let base = base.clone();
            async move { exists_in_emby_at(&base, "key", &q).await.expect("emby lookup") }
        };
        // By id, even with a localised title.
        assert!(check(query("Inception.2010.mkv", "Inception", Some(2010), Some(27205), "movie")).await);
        // A server that ignores the id filter does not make everything present.
        assert!(!check(query("Nada.2001.mkv", "Nada", Some(2001), Some(555), "movie")).await);
        // Title + year: the 2021 film is there, a 1999 one is not.
        assert!(check(query("Dune.2021.mkv", "Dune", Some(2021), None, "movie")).await);
        assert!(!check(query("Dune.1999.mkv", "Dune", Some(1999), None, "movie")).await);
        // Same title but a different TMDB id: a homonym, not a duplicate.
        assert!(!check(query("Dune.2021.mkv", "Dune", Some(2021), Some(999), "movie")).await);
        // Episodes: S01E02 and S01E03 come from one multi-episode file.
        assert!(check(query("Breaking.Bad.S01E03.mkv", "Breaking Bad", Some(2008), Some(1396), "tv")).await);
        assert!(!check(query("Breaking.Bad.S02E01.mkv", "Breaking Bad", Some(2008), Some(1396), "tv")).await);
        assert!(!check(query("Breaking.Bad.S01E03E04.mkv", "Breaking Bad", Some(2008), Some(1396), "tv")).await);
    }

    /// Fake Plex: Inception with the current agent (ids in `Guid`), Amélie
    /// with the legacy IMDb agent, and Breaking Bad with two episodes.
    async fn plex_server() -> String {
        async fn all(Query(q): Query<HashMap<String, String>>) -> Json<Value> {
            let get = |k: &str| q.get(k).map(String::as_str).unwrap_or_default();
            let metadata = match (get("type"), get("guid"), get("title")) {
                ("1", "tmdb://27205", _) => json!([{
                    "ratingKey": "10", "title": "Origen", "year": 2010, "guid": "plex://movie/abc",
                    "Guid": [{"id": "imdb://tt1375666"}, {"id": "tmdb://27205"}]
                }]),
                // Ignores the filter and lists the whole library.
                ("1", "tmdb://555", _) => json!([{"ratingKey": 11, "title": "Otra", "year": 2001, "Guid": [{"id": "tmdb://1"}]}]),
                ("1", "", "Amelie") => json!([{
                    "ratingKey": "12", "title": "Amelie", "year": 2001,
                    "guid": "com.plexapp.agents.imdb://tt0211915?lang=es"
                }]),
                ("2", "tmdb://1396", _) => json!([{
                    "ratingKey": "20", "title": "Breaking Bad", "year": 2008, "Guid": [{"id": "tmdb://1396"}]
                }]),
                _ => json!([]),
            };
            Json(json!({ "MediaContainer": { "size": 0, "Metadata": metadata } }))
        }
        async fn leaves(Path(key): Path<String>) -> Json<Value> {
            let metadata = if key == "20" {
                json!([{"parentIndex": 1, "index": 1}, {"parentIndex": 1, "index": 2}])
            } else {
                json!([])
            };
            Json(json!({ "MediaContainer": { "Metadata": metadata } }))
        }
        serve(
            Router::new()
                .route("/library/all", get(all))
                .route("/library/metadata/{key}/allLeaves", get(leaves)),
        )
        .await
    }

    #[tokio::test]
    async fn plex_matches_by_guid_legacy_agent_and_episode() {
        let base = plex_server().await;
        let check = |q: MediaBadgeQuery| {
            let base = base.clone();
            async move { exists_in_plex_at(&base, "token", &q).await.expect("plex lookup") }
        };
        assert!(check(query("Inception.2010.mkv", "Inception", Some(2010), Some(27205), "movie")).await);
        assert!(!check(query("Nada.2001.mkv", "Nada", Some(2001), Some(555), "movie")).await);
        // Legacy agent: the IMDb id lives in the primary guid.
        let mut amelie = query("Amelie.2001.mkv", "Amelie", Some(2001), None, "movie");
        amelie.imdb_id = Some("tt0211915".to_string());
        assert!(check(amelie).await);
        let mut other = query("Amelie.2001.mkv", "Amelie", Some(2001), None, "movie");
        other.imdb_id = Some("tt0000001".to_string());
        assert!(!check(other).await);
        // Title fallback still checks the year.
        assert!(!check(query("Amelie.1990.mkv", "Amelie", Some(1990), None, "movie")).await);
        assert!(check(query("Breaking.Bad.S01E02.mkv", "Breaking Bad", Some(2008), Some(1396), "tv")).await);
        assert!(!check(query("Breaking.Bad.S01E05.mkv", "Breaking Bad", Some(2008), Some(1396), "tv")).await);
    }
}

/// The upload queue end to end: scheduler + jobs + persistence against the
/// in-process FTP server, with real files on disk.
#[cfg(test)]
mod upload_queue_tests {
    use super::*;
    use crate::test_ftp::{Behaviour, FakeFtp};
    use crate::uploads::{SharedUploadQueue, UploadQueue, UploadStatus};
    use std::time::Duration;

    const MB: usize = 1024 * 1024;

    struct Rig {
        db: crate::db::Db,
        queue: SharedUploadQueue,
        ftp: FakeFtp,
        events: UploadEvents,
        emitted: Arc<Mutex<Vec<(String, serde_json::Value)>>>,
        dir: std::path::PathBuf,
    }

    fn content(len: usize, seed: u8) -> Vec<u8> {
        (0..len).map(|i| ((i % 251) as u8) ^ seed).collect()
    }

    async fn rig(name: &str, behaviour: Behaviour, max: usize) -> Rig {
        let ftp = FakeFtp::start(behaviour).await;
        let db = crate::db::Db::in_memory_for_tests();
        for (k, v) in [
            ("ftp_host", ftp.endpoint.host.clone()),
            ("ftp_port", ftp.endpoint.port.to_string()),
            ("ftp_user", "user".to_string()),
            ("ftp_pass", "pass".to_string()),
            ("tmdb_api_key", String::new()),
        ] {
            db.set_config_for_tests(k, &v);
        }
        let emitted: Arc<Mutex<Vec<(String, serde_json::Value)>>> = Arc::default();
        let rec = emitted.clone();
        let events: UploadEvents = Arc::new(move |name, payload| {
            rec.lock().unwrap().push((name.to_string(), payload));
        });
        let dir = std::env::temp_dir().join(format!("boxteam-queue-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        Rig { db, queue: Arc::new(Mutex::new(UploadQueue::new(max))), ftp, events, emitted, dir }
    }

    impl Rig {
        fn add(&self, name: &str, data: &[u8]) -> u64 {
            let local = self.dir.join(name);
            std::fs::write(&local, data).unwrap();
            let id = self.queue.lock().unwrap().add(
                local.to_string_lossy().to_string(),
                "/Peliculas".into(),
                name.into(),
                None, None, data.len() as u64, None, None, vec![], None, None, None,
                vec![], vec![], vec![], None,
            );
            persist_upload_state(&self.db, &self.queue);
            id
        }
        /// Like `queue_upload`: add, then place (queue mode rules).
        fn add_placed(&self, name: &str, data: &[u8]) -> u64 {
            let id = self.add(name, data);
            self.queue.lock().unwrap().place_new(id);
            persist_upload_state(&self.db, &self.queue);
            id
        }
        fn pump(&self) {
            pump_uploads(&self.db, &self.queue, &self.events);
        }
        fn item(&self, id: u64) -> crate::uploads::UploadItem {
            self.queue.lock().unwrap().items.iter().find(|i| i.id == id).cloned().expect("item")
        }
        fn status(&self, id: u64) -> UploadStatus {
            self.item(id).status
        }
        fn remote(&self, name: &str) -> Option<Vec<u8>> {
            self.ftp.file(&format!("/Peliculas/{name}"))
        }
        async fn wait(&self, what: &str, cond: impl Fn(&Rig) -> bool) {
            let deadline = std::time::Instant::now() + Duration::from_secs(20);
            while !cond(self) {
                assert!(std::time::Instant::now() < deadline, "timed out waiting for {what}");
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
        fn started(&self) -> Vec<String> {
            self.ftp.started().into_iter().map(|p| p.trim_start_matches("/Peliculas/").to_string()).collect()
        }
    }

    fn slow() -> Behaviour {
        Behaviour { slow: Some(Duration::from_millis(15)), ..Behaviour::default() }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn untouched_queue_uploads_everything_in_arrival_order() {
        let r = rig("order", Behaviour::default(), 1).await;
        let files: Vec<(String, Vec<u8>)> = (0..3u8)
            .map(|n| (format!("{n}.mkv"), content(3 * MB, n)))
            .collect();
        let ids: Vec<u64> = files.iter().map(|(n, d)| r.add(n, d)).collect();
        r.pump();
        r.wait("all done", |r| ids.iter().all(|&id| r.status(id) == UploadStatus::Done)).await;
        assert_eq!(r.started(), vec!["0.mkv", "1.mkv", "2.mkv"]);
        for (n, d) in &files {
            assert_eq!(r.remote(n).as_ref(), Some(d), "{n}");
        }
        // Saved as finished: a restart wouldn't upload them again.
        let saved = r.db.load_upload_state().unwrap();
        assert!(saved.iter().all(|i| i.status == UploadStatus::Done));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn reordering_changes_what_goes_up_next() {
        let r = rig("reorder", slow(), 1).await;
        let a = r.add("a.mkv", &content(2 * MB, 1));
        let b = r.add("b.mkv", &content(MB, 2));
        let c = r.add("c.mkv", &content(MB, 3));
        r.pump();
        r.wait("a running", |r| r.ftp.receiving() == 1).await;
        uploads_reorder(&r.db, &r.queue, &r.events, &[a, c, b]).expect("reorder");
        assert_eq!(r.db.load_upload_state().unwrap().iter().map(|i| i.id).collect::<Vec<_>>(), vec![a, c, b], "order saved");
        r.wait("all done", |r| [a, b, c].iter().all(|&id| r.status(id) == UploadStatus::Done)).await;
        assert_eq!(r.started(), vec!["a.mkv", "c.mkv", "b.mkv"]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn pausing_a_running_upload_frees_the_slot_and_resume_continues_from_the_byte() {
        let r = rig("pause", slow(), 1).await;
        let big = content(12 * MB, 7);
        let a = r.add("a.mkv", &big);
        let b = r.add("b.mkv", &content(MB, 8));
        r.pump();
        r.wait("a halfway", |r| r.item(a).bytes_done >= 4 * MB as u64).await;
        uploads_pause(&r.db, &r.queue, a).expect("pause");
        r.wait("a paused", |r| r.status(a) == UploadStatus::Paused).await;
        let kept = r.remote("a.mkv").expect("partial kept").len() as u64;
        let saved = r.item(a).bytes_done;
        assert!(kept > 0 && kept <= saved && kept < big.len() as u64, "kept {kept} saved {saved}");
        assert_eq!(r.db.load_upload_state().unwrap()[0].status, UploadStatus::Paused, "pause saved");
        assert!(r.emitted.lock().unwrap().iter().any(|(n, v)| n == "upload:update" && v["status"] == "paused"));

        // The next upload took the free slot; the paused one waits.
        r.wait("b done", |r| r.status(b) == UploadStatus::Done).await;
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(r.status(a), UploadStatus::Paused);

        uploads_resume(&r.db, &r.queue, &r.events, a).expect("resume");
        r.wait("a done", |r| r.status(a) == UploadStatus::Done).await;
        assert!(r.ftp.log().iter().any(|l| l == "APPE a.mkv"), "appended, not restarted");
        assert_eq!(r.remote("a.mkv").unwrap(), big, "byte-exact");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn pausing_the_whole_queue_stops_everything_until_resumed() {
        let r = rig("pauseall", slow(), 2).await;
        let data: Vec<Vec<u8>> = (0..3u8).map(|n| content(6 * MB, n)).collect();
        let ids: Vec<u64> = data.iter().enumerate().map(|(n, d)| r.add(&format!("{n}.mkv"), d)).collect();
        r.pump();
        r.wait("two running", |r| r.ftp.receiving() == 2 && r.item(ids[0]).bytes_done > 0).await;
        uploads_pause_all(&r.db, &r.queue);
        r.wait("stopped", |r| r.queue.lock().unwrap().active_count() == 0 && r.ftp.receiving() == 0).await;
        assert!(r.db.load_uploads_paused().unwrap(), "global pause saved");
        assert!(ids.iter().all(|&id| r.status(id) == UploadStatus::Queued), "back in line, not cancelled");
        let started = r.started().len();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(r.started().len(), started, "nothing new starts while paused");

        uploads_resume_all(&r.db, &r.queue, &r.events);
        r.wait("all done", |r| ids.iter().all(|&id| r.status(id) == UploadStatus::Done)).await;
        for (n, d) in data.iter().enumerate() {
            assert_eq!(r.remote(&format!("{n}.mkv")).as_ref(), Some(d));
        }
        assert!(!r.db.load_uploads_paused().unwrap());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn cancelling_deletes_the_partial_file_whether_running_or_paused() {
        let r = rig("cancel", slow(), 1).await;
        let a = r.add("a.mkv", &content(8 * MB, 1));
        let b = r.add("b.mkv", &content(8 * MB, 2));
        r.pump();
        r.wait("a running", |r| r.item(a).bytes_done > 0).await;
        uploads_cancel(&r.db, &r.queue, &r.events, a);
        r.wait("a gone from server", |r| r.remote("a.mkv").is_none() && r.ftp.receiving() == 1).await;
        assert_eq!(r.status(a), UploadStatus::Cancelled);

        r.wait("b running", |r| r.item(b).bytes_done > 0).await;
        uploads_pause(&r.db, &r.queue, b).unwrap();
        r.wait("b paused", |r| r.status(b) == UploadStatus::Paused).await;
        assert!(r.remote("b.mkv").is_some());
        uploads_cancel(&r.db, &r.queue, &r.events, b);
        assert_eq!(r.status(b), UploadStatus::Cancelled);
        r.wait("b partial deleted", |r| r.remote("b.mkv").is_none()).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn network_cut_retries_and_resumes_where_the_server_stopped() {
        let r = rig("cut", Behaviour { cut_after: Some(3 * MB), cuts_left: 1, ..Behaviour::default() }, 1).await;
        let data = content(7 * MB, 5);
        let a = r.add("a.mkv", &data);
        r.pump();
        r.wait("done", |r| r.status(a) == UploadStatus::Done).await;
        assert_eq!(r.remote("a.mkv").unwrap(), data);
        assert!(r.ftp.log().iter().any(|l| l == "APPE a.mkv"), "{:?}", r.ftp.log());
        assert!(r.emitted.lock().unwrap().iter().any(|(_, v)| v["attempt"] == 1), "second attempt reported");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_permanent_error_fails_fast_and_the_queue_moves_on() {
        let r = rig("login", Behaviour { refuse_login: true, ..Behaviour::default() }, 1).await;
        let a = r.add("a.mkv", &content(1024, 1));
        let b = r.add("b.mkv", &content(1024, 2));
        r.pump();
        r.wait("both failed", |r| r.status(a) == UploadStatus::Error && r.status(b) == UploadStatus::Error).await;
        assert_eq!(r.item(a).attempt, 0, "no retries for a 530");
        // Retry puts them back in line once the server accepts us.
        r.ftp.with(|b| b.refuse_login = false);
        let n = uploads_retry_where(&r.db, &r.queue, &r.events, |i| i.status == UploadStatus::Error);
        assert_eq!(n, 2);
        r.wait("both done", |r| r.status(a) == UploadStatus::Done && r.status(b) == UploadStatus::Done).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn restart_resumes_the_saved_queue_in_order_from_where_the_server_stopped() {
        // First run: c was moved to the front and was uploading when the app
        // quit; the server got more than the last saved progress. b was paused.
        let r = rig("restart", Behaviour::default(), 1).await;
        let da = content(2 * MB, 1);
        let db_ = content(2 * MB, 2);
        let dc = content(9 * MB, 3);
        let a = r.add("a.mkv", &da);
        let b = r.add("b.mkv", &db_);
        let c = r.add("c.mkv", &dc);
        {
            let mut q = r.queue.lock().unwrap();
            q.reorder(&[c, a, b]).unwrap();
            q.pause(b).unwrap();
            let (first, _) = q.claim_next().unwrap();
            assert_eq!(first.id, c);
            q.set_progress(c, MB as u64);
        }
        persist_upload_state(&r.db, &r.queue);
        r.ftp.put("/Peliculas/c.mkv", dc[..5 * MB].to_vec());

        // Second run: same database, fresh queue.
        let queue: SharedUploadQueue = Arc::new(Mutex::new(UploadQueue::new(1)));
        restore_upload_queue(r.db.clone(), queue.clone());
        let r2 = Rig { queue, ..r };
        assert_eq!(r2.status(c), UploadStatus::Queued);
        assert_eq!(r2.status(b), UploadStatus::Paused);
        r2.pump();
        r2.wait("c and a done", |r| r.status(c) == UploadStatus::Done && r.status(a) == UploadStatus::Done).await;
        assert_eq!(r2.started(), vec!["c.mkv", "a.mkv"], "saved order kept, paused one skipped");
        assert!(r2.ftp.log().iter().any(|l| l == "APPE c.mkv"), "resumed from the server's 5 MB");
        assert_eq!(r2.remote("c.mkv").unwrap(), dc);
        assert_eq!(r2.remote("a.mkv").unwrap(), da);
        assert_eq!(r2.status(b), UploadStatus::Paused);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_globally_paused_queue_stays_paused_after_restart() {
        let r = rig("restartpaused", Behaviour::default(), 1).await;
        let a = r.add("a.mkv", &content(MB, 1));
        uploads_pause_all(&r.db, &r.queue);
        let queue: SharedUploadQueue = Arc::new(Mutex::new(UploadQueue::new(1)));
        restore_upload_queue(r.db.clone(), queue.clone());
        let r2 = Rig { queue, ..r };
        r2.pump();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(r2.status(a), UploadStatus::Queued);
        assert!(r2.ftp.started().is_empty());
        uploads_resume_all(&r2.db, &r2.queue, &r2.events);
        r2.wait("done", |r| r.status(a) == UploadStatus::Done).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn deleting_a_paused_upload_removes_its_partial_file() {
        let r = rig("delete", slow(), 1).await;
        let a = r.add("a.mkv", &content(8 * MB, 1));
        r.pump();
        r.wait("running", |r| r.item(a).bytes_done > 0).await;
        uploads_pause(&r.db, &r.queue, a).unwrap();
        r.wait("paused", |r| r.status(a) == UploadStatus::Paused).await;
        uploads_delete(&r.db, &r.queue, a, false).await.unwrap();
        assert!(r.remote("a.mkv").is_none());
        assert!(r.queue.lock().unwrap().items.is_empty());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn queue_mode_waits_for_start_then_uploads_one_by_one_in_episode_order() {
        let r = rig("queuemode", slow(), 3).await;
        uploads_set_queue_mode(&r.db, &r.queue, &r.events, true).unwrap();
        let e3 = r.add_placed("Show.S01E03.mkv", &content(MB, 3));
        let m = r.add_placed("Movie.2020.mkv", &content(MB, 9));
        let e1 = r.add_placed("Show.S01E01.mkv", &content(MB, 1));
        let e2 = r.add_placed("Show.S01E02.mkv", &content(MB, 2));
        r.pump();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(r.ftp.started().is_empty(), "nothing starts before «Iniciar cola»");
        let ids = [e1, e2, e3, m];
        uploads_resume_all(&r.db, &r.queue, &r.events);
        let mut most = 0;
        while !ids.iter().all(|&id| r.status(id) == UploadStatus::Done) {
            most = most.max(r.ftp.receiving());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(most, 1, "one upload at a time even with 3 slots");
        assert_eq!(r.started(), vec!["Show.S01E01.mkv", "Show.S01E02.mkv", "Show.S01E03.mkv", "Movie.2020.mkv"]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn queue_mode_and_its_hold_survive_a_restart() {
        let r = rig("queuemoderestart", Behaviour::default(), 2).await;
        uploads_set_queue_mode(&r.db, &r.queue, &r.events, true).unwrap();
        let a = r.add_placed("a.mkv", &content(MB, 1));
        let queue: SharedUploadQueue = Arc::new(Mutex::new(UploadQueue::new(2)));
        restore_upload_queue(r.db.clone(), queue.clone());
        let r2 = Rig { queue, ..r };
        assert!(r2.queue.lock().unwrap().queue_mode);
        r2.pump();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(r2.ftp.started().is_empty());
        // Turning it off lets everything go, as before.
        uploads_set_queue_mode(&r2.db, &r2.queue, &r2.events, false).unwrap();
        r2.wait("done", |r| r.status(a) == UploadStatus::Done).await;
        assert!(!r2.db.load_upload_queue_mode().unwrap());
    }
}

/// The whole download job against an in-process FTP server: pause, resume,
/// cancel and recovering from a cut connection.
#[cfg(test)]
mod download_job_tests {
    use super::*;
    use crate::downloads::{DownloadQueue, DownloadStatus, SharedQueue};
    use crate::test_ftp::{Behaviour, FakeFtp};
    use std::time::Duration;

    const REMOTE: &str = "/Peliculas/Film.mkv";

    struct Rig {
        db: crate::db::Db,
        queue: SharedQueue,
        ftp: FakeFtp,
        dir: std::path::PathBuf,
        local: String,
    }

    fn film() -> Vec<u8> {
        (0..4 * 1024 * 1024usize).map(|i| (i % 251) as u8).collect()
    }

    async fn rig(name: &str, behaviour: Behaviour, max: usize) -> Rig {
        let ftp = FakeFtp::start(behaviour).await;
        ftp.put(REMOTE, film());
        let db = crate::db::Db::in_memory_for_tests();
        for (k, v) in [
            ("ftp_host", ftp.endpoint.host.clone()),
            ("ftp_port", ftp.endpoint.port.to_string()),
            ("ftp_user", "user".to_string()),
            ("ftp_pass", "pass".to_string()),
            ("tmdb_api_key", String::new()),
        ] {
            db.set_config_for_tests(k, &v);
        }
        let dir = std::env::temp_dir().join(format!("boxteam-dljob-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let local = dir.join("Film.mkv").to_string_lossy().to_string();
        Rig { db, queue: Arc::new(Mutex::new(DownloadQueue::new(max))), ftp, dir, local }
    }

    fn slow() -> Behaviour {
        Behaviour { slow: Some(Duration::from_millis(20)), ..Behaviour::default() }
    }

    impl Rig {
        fn start(&self, remote: &str, local: &str) -> u64 {
            let (id, sem, flag) = self.queue.lock().unwrap()
                .add(1, remote.into(), "Film.mkv".into(), local.into(), None);
            let config = self.db.load_config().unwrap();
            spawn_download_job_pub(
                self.db.clone(), self.queue.clone(), None, config, id, remote.into(), local.into(), sem, flag,
            );
            id
        }
        fn film(&self) -> u64 {
            self.start(REMOTE, &self.local)
        }
        fn pause(&self, id: u64) {
            pause_download_item(&self.db, &self.queue, None, id);
        }
        fn resume(&self, id: u64) {
            restart_download_item(&self.db, &self.queue, None, id).expect("resume");
        }
        fn item(&self, id: u64) -> crate::downloads::DownloadItem {
            self.queue.lock().unwrap().items.iter().find(|i| i.id == id).cloned().expect("item")
        }
        fn part(&self) -> Option<u64> {
            std::fs::metadata(crate::downloads::partial_path(&self.local)).ok().map(|m| m.len())
        }
        async fn until(&self, what: &str, cond: impl Fn() -> bool) {
            for _ in 0..1000 {
                if cond() {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            panic!("timed out waiting for {what}");
        }
        async fn some_data(&self, id: u64) {
            self.until("some data", || self.item(id).bytes_done > 500_000).await;
        }
        async fn done(&self, id: u64) {
            self.until("done", || self.item(id).status == DownloadStatus::Done).await;
            assert!(std::fs::read(&self.local).unwrap() == film(), "content differs");
            assert_eq!(self.part(), None);
        }
        fn offsets(&self) -> Vec<String> {
            self.ftp.log().into_iter().filter(|l| l.starts_with("REST")).collect()
        }
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.dir).ok();
        }
    }

    const HD: &str = "Show (2024) S01E01 1080p WEB-DL.mkv";
    const UHD: &str = "Show (2024) S01E01 2160p WEB-DL.mkv";

    impl Rig {
        fn follow(&self, upgrades: bool) {
            let profile = self.db.create_quality_profile("P", None, None, false, "[]", "[]", "[]", None, None, upgrades).expect("profile");
            self.db.set_config_for_tests("download_folder", &self.dir.to_string_lossy());
            self.db.add_watchlist_item(0, 7, "tv", "Show", None, None, None, None, None, None,
                None, Some(1), "all", true, profile.id).expect("follow");
        }
        /// A version of the episode shows up on the server and is indexed.
        fn arrives(&self, name: &str, res: &str) {
            let path = format!("/TV/{name}");
            self.ftp.put(&path, film());
            self.db.conn().unwrap().execute(
                "INSERT INTO media_items (ftp_path, ftp_relative_path, filename, tmdb_id, tmdb_type, media_type, season, episode, resolution, release_type, size_bytes)
                 VALUES (?1, substr(?1, 2), ?2, 7, 'tv', 'tv', 1, 1, ?3, 'WEB-DL', ?4)",
                rusqlite::params![path, name, res, film().len() as i64],
            ).expect("index");
        }
        fn name_title(&self, title: &str) {
            self.db.conn().unwrap().execute("UPDATE media_items SET tmdb_title = ?1", [title]).expect("title");
        }
        async fn pass(&self) {
            trigger_watchlist_auto_downloads(self.db.clone(), self.queue.clone(), None).await;
            self.until("queue idle", || self.queue.lock().unwrap().items.iter()
                .all(|i| i.status == DownloadStatus::Done && i.replaces.is_empty())).await;
        }
        fn on_disk(&self) -> Vec<String> {
            fn walk(d: &std::path::Path, out: &mut Vec<String>) {
                for e in std::fs::read_dir(d).unwrap().flatten() {
                    if e.path().is_dir() { walk(&e.path(), out) } else { out.push(e.file_name().to_string_lossy().to_string()) }
                }
            }
            let mut out = Vec::new();
            walk(&self.dir, &mut out);
            out.sort();
            out
        }
        fn listed(&self) -> Vec<String> {
            self.queue.lock().unwrap().items.iter().map(|i| i.filename.clone()).collect()
        }
    }

    #[tokio::test]
    async fn following_downloads_one_version_when_both_are_there() {
        let r = rig("follow-both", Behaviour::default(), 2).await;
        r.follow(true);
        r.arrives(HD, "1080P");
        r.arrives(UHD, "2160P");
        r.pass().await;
        r.pass().await;
        assert_eq!(r.on_disk(), [UHD]);
    }

    #[tokio::test]
    async fn a_better_version_replaces_the_followed_copy_once_complete() {
        let r = rig("follow-better", Behaviour::default(), 2).await;
        r.follow(true);
        r.arrives(HD, "1080P");
        r.pass().await;
        assert_eq!(r.on_disk(), [HD]);
        r.arrives(UHD, "2160P");
        r.pass().await;
        assert_eq!(r.on_disk(), [UHD]);
        assert_eq!(r.listed(), [UHD], "the old entry goes too, not to 'failed'");
        r.pass().await;
        assert_eq!(r.on_disk(), [UHD]);
    }

    #[tokio::test]
    async fn without_the_profile_option_the_first_copy_stays() {
        let r = rig("follow-off", Behaviour::default(), 2).await;
        r.follow(false);
        r.arrives(HD, "1080P");
        r.pass().await;
        r.arrives(UHD, "2160P");
        r.pass().await;
        assert_eq!(r.on_disk(), [HD]);
    }

    #[tokio::test]
    async fn a_better_version_that_fails_keeps_the_old_copy() {
        let r = rig("follow-fails", Behaviour::default(), 2).await;
        r.follow(true);
        r.arrives(HD, "1080P");
        r.pass().await;
        r.arrives(UHD, "2160P");
        r.db.conn().unwrap().execute(
            "UPDATE media_items SET ftp_path = '/TV/missing/' || filename WHERE filename = ?1", [UHD]).expect("break");
        trigger_watchlist_auto_downloads(r.db.clone(), r.queue.clone(), None).await;
        r.until("failure", || r.queue.lock().unwrap().items.iter().any(|i| i.status == DownloadStatus::Error)).await;
        assert_eq!(r.on_disk(), [HD]);
    }

    impl Rig {
        fn another_program_puts(&self, path: &str) -> std::path::PathBuf {
            let p = self.dir.join(path);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"theirs").unwrap();
            p
        }
    }

    #[tokio::test]
    async fn an_episode_another_program_has_is_not_downloaded() {
        let r = rig("follow-theirs", Behaviour::default(), 2).await;
        r.follow(true);
        let theirs = r.another_program_puts("TV Shows/Show (2024) {imdb-tt1}/Season 1/Show.S01E01.720p.mkv");
        r.arrives(HD, "1080P");
        r.name_title("Show");
        r.pass().await;
        assert!(r.listed().is_empty());
        // Watched and deleted: it stays that way, better versions included.
        std::fs::remove_file(theirs).unwrap();
        r.arrives(UHD, "2160P");
        r.name_title("Show");
        r.pass().await;
        assert!(r.listed().is_empty());
    }

    #[tokio::test]
    async fn an_episode_on_its_way_elsewhere_waits_and_is_downloaded_if_it_never_comes() {
        let r = rig("follow-arriving", Behaviour::default(), 2).await;
        r.follow(true);
        let part = r.another_program_puts("downloads/incomplete/Show.S01E01.1080p.WEB-DL.mkv.part");
        r.arrives(HD, "1080P");
        r.name_title("Show");
        r.pass().await;
        assert!(r.listed().is_empty());
        std::fs::remove_file(part).unwrap();
        r.pass().await;
        assert_eq!(r.on_disk(), [HD]);
    }

    #[tokio::test]
    async fn an_episode_already_in_plex_is_not_downloaded() {
        use axum::{routing::get, Json, Router};
        let plex = Router::new()
            .route("/library/all", get(|| async { Json(serde_json::json!({ "MediaContainer": { "Metadata": [
                { "ratingKey": "9", "title": "Otro nombre", "year": 2024, "Guid": [{ "id": "tmdb://7" }] }
            ] } })) }))
            .route("/library/metadata/{key}/allLeaves", get(|| async { Json(serde_json::json!({ "MediaContainer": { "Metadata": [
                { "ratingKey": "10", "parentIndex": 1, "index": 1 }
            ] } })) }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, plex).await.ok(); });
        let r = rig("follow-plex", Behaviour::default(), 2).await;
        r.follow(true);
        r.db.set_config_for_tests("plex_url", &base);
        r.db.set_config_for_tests("plex_token", "t");
        r.arrives(HD, "1080P");
        r.name_title("Show");
        r.pass().await;
        assert!(r.listed().is_empty());
        // A server that doesn't answer stops nothing.
        server.abort();
        let _ = server.await;
        r.db.conn().unwrap().execute("DELETE FROM watchlist_grabbed", []).unwrap();
        r.pass().await;
        assert_eq!(r.on_disk(), [HD]);
    }

    #[tokio::test]
    async fn a_version_downloaded_by_hand_is_enough() {
        let r = rig("follow-hand", Behaviour::default(), 2).await;
        r.follow(true);
        r.arrives(HD, "1080P");
        r.arrives(UHD, "2160P");
        let config = r.db.load_config().unwrap();
        let local = compute_local_path(&config, &format!("/TV/{HD}"), HD, Some("tv"), None).unwrap();
        std::fs::create_dir_all(local.parent().unwrap()).unwrap();
        let id = r.start(&format!("/TV/{HD}"), &local.to_string_lossy());
        r.queue.lock().unwrap().set_requested_by(id, 0);
        r.pass().await;
        r.pass().await;
        assert_eq!(r.on_disk(), [HD]);
    }

    #[tokio::test]
    async fn pause_keeps_the_partial_file_and_resume_goes_on_from_it() {
        let r = rig("pause", slow(), 1).await;
        let id = r.film();
        r.some_data(id).await;
        r.pause(id);
        assert_eq!(r.item(id).status, DownloadStatus::Paused);
        tokio::time::sleep(Duration::from_millis(400)).await;
        let kept = r.part().expect("partial file kept");
        assert!(kept > 500_000 && kept < film().len() as u64);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(r.part(), Some(kept), "nothing more arrives while paused");
        assert_eq!(r.item(id).status, DownloadStatus::Paused);

        r.resume(id);
        r.done(id).await;
        assert_eq!(r.offsets(), vec![format!("REST {kept}")]);
    }

    #[tokio::test]
    async fn pausing_and_resuming_straight_away_does_not_mix_two_transfers() {
        let r = rig("quick", slow(), 3).await;
        let id = r.film();
        r.some_data(id).await;
        for _ in 0..4 {
            r.pause(id);
            r.resume(id);
        }
        r.done(id).await;
    }

    #[tokio::test]
    async fn a_paused_download_survives_closing_the_app() {
        let r = rig("restart", slow(), 1).await;
        let id = r.film();
        r.some_data(id).await;
        r.pause(id);
        tokio::time::sleep(Duration::from_millis(400)).await;
        let kept = r.part().unwrap();

        let reopened: SharedQueue = Arc::new(Mutex::new(DownloadQueue::new(1)));
        restore_download_queue(r.db.clone(), reopened.clone());
        resume_pending_downloads(r.db.clone(), reopened.clone(), None).await.unwrap();
        let item = reopened.lock().unwrap().items[0].clone();
        assert_eq!((item.status, item.bytes_done), (DownloadStatus::Paused, kept), "still paused");
    }

    #[tokio::test]
    async fn pausing_frees_the_slot_for_the_next_download() {
        let r = rig("slot", slow(), 1).await;
        r.ftp.put("/Peliculas/Other.mkv", vec![7; 1000]);
        let first = r.film();
        r.some_data(first).await;
        let other = r.start("/Peliculas/Other.mkv", &r.dir.join("Other.mkv").to_string_lossy());
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(r.item(other).status, DownloadStatus::Queued);
        r.pause(first);
        r.until("the other one", || r.item(other).status == DownloadStatus::Done).await;
        assert_eq!(r.item(first).status, DownloadStatus::Paused);
    }

    #[tokio::test]
    async fn a_queued_download_can_be_paused_and_resumed() {
        let r = rig("queued", slow(), 1).await;
        r.ftp.put("/Peliculas/Other.mkv", vec![7; 1_000_000]);
        let other = r.start("/Peliculas/Other.mkv", &r.dir.join("Other.mkv").to_string_lossy());
        r.until("started", || r.item(other).status == DownloadStatus::Downloading).await;
        let id = r.film();
        r.pause(id);
        r.until("the other one", || r.item(other).status == DownloadStatus::Done).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(r.item(id).status, DownloadStatus::Paused, "doesn't start by itself");
        r.resume(id);
        r.done(id).await;
    }

    #[tokio::test]
    async fn cancelling_deletes_the_partial_file() {
        let r = rig("cancel", slow(), 1).await;
        let id = r.film();
        r.some_data(id).await;
        cancel_download_item(&r.db, &r.queue, None, id);
        r.until("no partial file", || r.part().is_none()).await;
        assert_eq!(r.item(id).status, DownloadStatus::Cancelled);

        // Also when it was paused, with no job running.
        r.resume(id);
        r.some_data(id).await;
        r.pause(id);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(r.part().is_some());
        cancel_download_item(&r.db, &r.queue, None, id);
        r.until("no partial file", || r.part().is_none()).await;
    }

    #[tokio::test]
    async fn a_cut_connection_is_retried_from_the_same_byte() {
        let r = rig("cut", Behaviour { cut_after: Some(1_000_000), cuts_left: 1, ..slow() }, 1).await;
        let id = r.film();
        r.done(id).await;
        assert_eq!(r.offsets().len(), 1, "resumed once: {:?}", r.offsets());
        assert_eq!(r.item(id).attempt, 0);
    }

    #[tokio::test]
    async fn a_server_that_stays_down_ends_in_an_error_that_can_be_resumed() {
        let r = rig("down", Behaviour { cut_after: Some(0), cuts_left: 99, ..Behaviour::default() }, 1).await;
        std::fs::write(crate::downloads::partial_path(&r.local), &film()[..700_000]).unwrap();
        let id = r.film();
        r.until("error", || r.item(id).status == DownloadStatus::Error).await;
        assert_eq!(r.offsets().len(), crate::downloads::RETRY_DELAYS_SECS.len() + 1);
        assert_eq!(r.part(), Some(700_000));
        r.ftp.with(|b| b.cuts_left = 0);
        r.resume(id);
        r.done(id).await;
    }
}
