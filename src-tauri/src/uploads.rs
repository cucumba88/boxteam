use std::sync::{Arc, Mutex};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum UploadStatus {
    Queued,
    Uploading,
    Done,
    Error,
    Cancelled,
    /// Paused by hand: waits at its place in the queue until resumed. The
    /// part already sent stays on the server.
    Paused,
}

fn default_max_attempts() -> u8 { 3 }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadItem {
    pub id: u64,
    /// FTP account it goes to. Items saved before there were several belong
    /// to the main one.
    #[serde(default = "crate::accounts::main_account")]
    pub account_id: i64,
    pub local_path: String,
    pub ftp_dest_path: String,
    pub filename: String,
    pub media_title: Option<String>,
    pub tmdb_id: Option<i64>,
    pub status: UploadStatus,
    pub bytes_total: u64,
    pub bytes_done: u64,
    pub error: Option<String>,
    pub added_at_ms: u64,
    pub started_at_ms: Option<u64>,
    pub completed_at_ms: Option<u64>,
    pub resolution: Option<String>,
    pub hdr: Option<String>,
    pub languages: Vec<String>,
    pub codec: Option<String>,
    pub video_bitrate_kbps: Option<u32>,
    pub audio_codec: Option<String>,
    /// Subtitle language codes detected by ffprobe (e.g. ["spa", "eng"]).
    #[serde(default)]
    pub subtitle_langs: Vec<String>,
    /// Full audio track info from ffprobe.
    #[serde(default)]
    pub audio_tracks: Vec<crate::analysis::AudioTrack>,
    /// Full subtitle track info from ffprobe.
    #[serde(default)]
    pub subtitle_tracks: Vec<crate::analysis::SubtitleTrack>,
    /// Optional group id linking all episodes from the same season batch upload.
    pub group_id: Option<String>,
    /// 0-based index of the current/most-recent upload attempt for this item.
    /// Reset to 0 by `retry(...)` and incremented by `mark_attempt(...)` when
    /// the spawned job decides to retry after a transient FTP error.
    #[serde(default)]
    pub attempt: u8,
    /// Maximum number of attempts the job will make before giving up.
    #[serde(default = "default_max_attempts")]
    pub max_attempts: u8,
    /// TMDB namespace of `tmdb_id` ("movie" | "tv"). Ids are only unique per
    /// namespace, so the Telegram card needs it to fetch the right title and
    /// poster. `None` for items queued before it was stored.
    #[serde(default)]
    pub media_type: Option<String>,
    /// Encoder of the video stream ("x265" / "x264"), shown on the Telegram
    /// card next to the codec. `None` when unknown or queued by older versions.
    #[serde(default)]
    pub video_encoder: Option<String>,
    /// Bits per colour sample (8, 10, 12) of the video stream.
    #[serde(default)]
    pub bit_depth: Option<u8>,
    /// Marked in the upload form as the last episode of its season. False
    /// leaves it to TMDB (see `tmdb::is_season_finale`).
    #[serde(default)]
    pub season_finale: bool,
    /// The upload answers a request: detected or marked in the upload form.
    #[serde(default)]
    pub peticion: Option<PeticionMark>,
    /// Free text written in the upload form for the Telegram announcement
    /// (see `clean_note`). A season batch carries it on every episode.
    #[serde(default)]
    pub note: Option<String>,
    /// The app quit while this upload was running. Its saved byte count may
    /// lag behind what the server got, so the next start resumes from any
    /// prefix of this file the server kept (see `ftp::upload_file`).
    #[serde(default)]
    pub interrupted: bool,
    /// Episodes of the same show share this key (see `series_key`). In
    /// queue mode they stay together in the queue, sorted by season and
    /// episode, and move as one block. `None` for anything that isn't an
    /// episode.
    #[serde(default)]
    pub series_key: Option<String>,
    /// Season and episode parsed from the name, used to sort a show's block.
    #[serde(default)]
    pub season: Option<u8>,
    #[serde(default)]
    pub episode: Option<u8>,
}

/// Longest note accepted, so the announcement still fits a photo caption.
/// Same limit as `MAX_UPLOAD_NOTE` in the upload form.
pub const NOTE_MAX_CHARS: usize = 300;

/// Note as it is announced: no blank lines or stray spaces, capped, and
/// `None` when nothing is left.
pub fn clean_note(raw: &str) -> Option<String> {
    let lines: Vec<&str> = raw.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let note: String = lines.join("\n").chars().take(NOTE_MAX_CHARS).collect();
    let note = note.trim_end();
    (!note.is_empty()).then(|| note.to_string())
}

/// Who is behind the request an upload answers, for its Telegram card.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeticionMark {
    /// `None` when the form was marked by hand without saying which request.
    #[serde(default)]
    pub asked_by: Option<String>,
    /// How many voted for it besides who asked.
    #[serde(default)]
    pub others: i64,
}

impl PeticionMark {
    /// "La pidió ana" and "y la votaron 3 más", as far as they are known.
    pub fn lines(&self) -> Vec<String> {
        let Some(name) = self.asked_by.as_deref().map(str::trim).filter(|n| !n.is_empty()) else {
            return Vec::new();
        };
        let mut out = vec![format!("La pidió {name}")];
        match self.others {
            i64::MIN..=0 => {}
            1 => out.push("y la votó 1 más".to_string()),
            n => out.push(format!("y la votaron {n} más")),
        }
        out
    }
}

/// Which show an upload belongs to, when it is an episode: the TMDB id when
/// the upload was matched as a series, otherwise the title parsed from the
/// name. Also returns the parsed season and episode.
pub fn series_info(item: &UploadItem) -> (Option<String>, Option<u8>, Option<u8>) {
    let parsed = crate::parser::parse_media_path(&item.ftp_dest_path, &item.filename);
    let is_tv = item.media_type.as_deref() == Some("tv");
    if parsed.episode.is_none() && !is_tv {
        return (None, None, None);
    }
    let key = match item.tmdb_id {
        Some(id) if is_tv || parsed.episode.is_some() => Some(format!("tmdb:{id}")),
        _ => {
            let title = item.media_title.as_deref().unwrap_or(&parsed.title).trim().to_lowercase();
            (!title.is_empty()).then(|| format!("title:{title}"))
        }
    };
    (key, parsed.season, parsed.episode)
}

/// What a running job's stop flag asks it to do. The job polls the flag
/// between chunks (see `ftp::upload_file`).
pub const STOP_NONE: u8 = 0;
/// Stop and delete the partial remote file → `Cancelled`.
pub const STOP_CANCEL: u8 = 1;
/// Stop, keep the partial remote file → `Paused` (resumed by hand).
pub const STOP_PAUSE: u8 = 2;
/// Stop, keep the partial remote file → back to `Queued` at its place.
/// Used when the whole queue is paused.
pub const STOP_REQUEUE: u8 = 3;

pub type StopFlag = Arc<std::sync::atomic::AtomicU8>;

/// The upload queue. `items` is in queue order: the scheduler
/// (`claim_next`) starts the first `Queued` items, up to `max_concurrent`
/// at once, unless the whole queue is `paused`. Finished items stay in the
/// vector as history.
pub struct UploadQueue {
    pub items: Vec<UploadItem>,
    pub next_id: u64,
    pub max_concurrent: usize,
    /// Whole queue paused: nothing new starts until `resume_all`.
    pub paused: bool,
    /// Queue mode (Settings, off by default). On: one upload at a time,
    /// uploads added to an idle queue wait until the queue is started, and a
    /// show's episodes stay together in season/episode order. Off: uploads
    /// start as they arrive, `max_concurrent` at once, as before.
    pub queue_mode: bool,
    /// One flag per item that has been started at least once in this run.
    pub stop_flags: std::collections::HashMap<u64, StopFlag>,
    /// In-memory set of `group_id`s that have already received their
    /// season-complete Telegram notification. Prevents double-fires when
    /// multiple tasks race to observe `all_finished == true`. Not persisted —
    /// after a process restart, at-most-once becomes at-most-twice in the
    /// pathological crash-during-notify case, which is acceptable.
    pub notified_groups: std::collections::HashSet<String>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// `dest` is the folder `dir` or one inside it.
fn dest_under(dest: &str, dir: &str) -> bool {
    let d = dest.trim_end_matches('/');
    d == dir || d.strip_prefix(dir).is_some_and(|rest| rest.starts_with('/'))
}

fn is_finished(s: &UploadStatus) -> bool {
    matches!(s, UploadStatus::Done | UploadStatus::Error | UploadStatus::Cancelled)
}

impl UploadQueue {
    pub fn new(max_concurrent: usize) -> Self {
        Self {
            items: Vec::new(),
            next_id: 1,
            max_concurrent: max_concurrent.max(1),
            paused: false,
            queue_mode: false,
            stop_flags: std::collections::HashMap::new(),
            notified_groups: std::collections::HashSet::new(),
        }
    }

    fn find_mut(&mut self, id: u64) -> Result<&mut UploadItem, String> {
        self.items.iter_mut().find(|i| i.id == id).ok_or_else(|| "Upload not found".to_string())
    }

    fn signal(&self, id: u64, stop: u8) {
        if let Some(flag) = self.stop_flags.get(&id) {
            flag.store(stop, std::sync::atomic::Ordering::SeqCst);
        }
    }

    /// Append a new upload at the end of the queue. Returns its id; the
    /// scheduler (`claim_next`) decides when it starts.
    pub fn add(
        &mut self,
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
    ) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.items.push(UploadItem {
            id,
            account_id: crate::accounts::MAIN_ACCOUNT,
            local_path,
            ftp_dest_path,
            filename,
            media_title,
            tmdb_id,
            status: UploadStatus::Queued,
            bytes_total: size_bytes,
            bytes_done: 0,
            error: None,
            added_at_ms: now_ms(),
            started_at_ms: None,
            completed_at_ms: None,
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
            attempt: 0,
            max_attempts: default_max_attempts(),
            media_type: None,
            video_encoder: None,
            bit_depth: None,
            season_finale: false,
            peticion: None,
            note: None,
            interrupted: false,
            series_key: None,
            season: None,
            episode: None,
        });
        id
    }

    /// Set the TMDB namespace of a newly added upload and work out its show,
    /// then, in queue mode, hold an idle queue and keep the show's episodes
    /// together. Called right after `add` once the caller filled the item.
    pub fn place_new(&mut self, id: u64) {
        let idle = !self.items.iter().any(|i| {
            i.id != id && matches!(i.status, UploadStatus::Queued | UploadStatus::Uploading)
        });
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            let (key, season, episode) = series_info(item);
            item.series_key = key;
            item.season = season;
            item.episode = episode;
        }
        if self.queue_mode {
            if idle {
                self.paused = true;
            }
            self.arrange_series();
        }
    }

    /// How many uploads may run at once.
    fn limit(&self) -> usize {
        if self.queue_mode { 1 } else { self.max_concurrent }
    }

    /// Turn queue mode on or off. On: the queue is held (nothing new starts;
    /// a running upload finishes) until `resume_all`. Off: back to the plain
    /// behaviour, so nothing stays paused.
    pub fn set_queue_mode(&mut self, on: bool) {
        if on == self.queue_mode {
            return;
        }
        self.queue_mode = on;
        if on {
            self.paused = true;
            self.arrange_series();
        } else {
            self.resume_all();
        }
    }

    /// Queue mode: gather each show's unfinished episodes where its first one
    /// is, sorted by season and episode (a running one stays first). Other
    /// uploads keep their order. Finished items keep their slots.
    pub fn arrange_series(&mut self) {
        let slots: Vec<usize> = self.items.iter()
            .enumerate()
            .filter(|(_, i)| !is_finished(&i.status))
            .map(|(n, _)| n)
            .collect();
        let pending: Vec<UploadItem> = slots.iter().map(|&n| self.items[n].clone()).collect();
        let mut seen = std::collections::HashSet::new();
        let mut ordered: Vec<UploadItem> = Vec::with_capacity(pending.len());
        for item in &pending {
            match &item.series_key {
                None => ordered.push(item.clone()),
                Some(key) => {
                    if !seen.insert(key.clone()) {
                        continue;
                    }
                    let mut block: Vec<UploadItem> = pending.iter()
                        .filter(|i| i.series_key.as_ref() == Some(key))
                        .cloned()
                        .collect();
                    block.sort_by(|a, b| {
                        let running = |i: &UploadItem| i.status != UploadStatus::Uploading;
                        (running(a), a.season.unwrap_or(u8::MAX), a.episode.unwrap_or(u8::MAX), &a.filename)
                            .cmp(&(running(b), b.season.unwrap_or(u8::MAX), b.episode.unwrap_or(u8::MAX), &b.filename))
                    });
                    ordered.extend(block);
                }
            }
        }
        for (slot, item) in slots.into_iter().zip(ordered) {
            self.items[slot] = item;
        }
    }

    /// Uploads running right now.
    pub fn active_count(&self) -> usize {
        self.items.iter().filter(|i| i.status == UploadStatus::Uploading).count()
    }

    /// Start the next upload if a slot is free: the first `Queued` item in
    /// queue order becomes `Uploading`. Returns it (as it was before this
    /// call cleared `interrupted`) with a fresh stop flag, or `None` when the
    /// queue is paused, full or has nothing waiting.
    pub fn claim_next(&mut self) -> Option<(UploadItem, StopFlag)> {
        if self.paused || self.active_count() >= self.limit() {
            return None;
        }
        let item = self.items.iter_mut().find(|i| i.status == UploadStatus::Queued)?;
        let claimed = item.clone();
        item.status = UploadStatus::Uploading;
        item.started_at_ms = Some(now_ms());
        item.completed_at_ms = None;
        item.error = None;
        item.attempt = 0;
        item.interrupted = false;
        if item.max_attempts == 0 {
            item.max_attempts = default_max_attempts();
        }
        let flag: StopFlag = Arc::new(std::sync::atomic::AtomicU8::new(STOP_NONE));
        self.stop_flags.insert(claimed.id, flag.clone());
        Some((claimed, flag))
    }

    /// Every upload `claim_next` would start now, in order.
    pub fn claim_all(&mut self) -> Vec<(UploadItem, StopFlag)> {
        std::iter::from_fn(|| self.claim_next()).collect()
    }

    /// Put an item back in the queue after an error or a cancel. It goes to
    /// the end, like a newly added upload. A failed upload keeps its byte
    /// count so the job resumes from what the server already has (see
    /// `ftp::upload_file`); a cancelled one had its remote file removed.
    pub fn retry(&mut self, id: u64) -> Result<UploadItem, String> {
        let pos = self.items.iter().position(|i| i.id == id).ok_or("Upload not found")?;
        if !matches!(self.items[pos].status, UploadStatus::Error | UploadStatus::Cancelled) {
            return Err("La subida ya está en la cola".to_string());
        }
        let mut item = self.items.remove(pos);
        if item.status != UploadStatus::Error {
            item.bytes_done = 0;
        }
        item.status = UploadStatus::Queued;
        item.error = None;
        item.started_at_ms = None;
        item.completed_at_ms = None;
        item.attempt = 0;
        if item.max_attempts == 0 {
            item.max_attempts = default_max_attempts();
        }
        self.items.push(item.clone());
        if self.queue_mode {
            self.arrange_series();
        }
        Ok(item)
    }

    /// Pause one upload. A waiting one is paused right away; a running one
    /// is asked to stop (the job then calls `finish_stopped`) and keeps the
    /// part already on the server so `resume` continues from there.
    pub fn pause(&mut self, id: u64) -> Result<(), String> {
        let item = self.find_mut(id)?;
        match item.status {
            UploadStatus::Queued => {
                item.status = UploadStatus::Paused;
                Ok(())
            }
            UploadStatus::Uploading => {
                self.signal(id, STOP_PAUSE);
                Ok(())
            }
            UploadStatus::Paused => Ok(()),
            _ => Err("Solo se pueden pausar subidas en cola o en curso".to_string()),
        }
    }

    /// Resume a paused upload: back to `Queued` at the same place, keeping
    /// what was already sent.
    pub fn resume(&mut self, id: u64) -> Result<(), String> {
        let item = self.find_mut(id)?;
        match item.status {
            UploadStatus::Paused => {
                item.status = UploadStatus::Queued;
                Ok(())
            }
            UploadStatus::Queued | UploadStatus::Uploading => Ok(()),
            _ => Err("Esta subida no está pausada".to_string()),
        }
    }

    /// Pause the whole queue: nothing new starts, and running uploads stop
    /// and wait at their place (keeping what they sent). Returns how many
    /// running uploads were asked to stop.
    pub fn pause_all(&mut self) -> usize {
        self.paused = true;
        let running: Vec<u64> = self.items.iter()
            .filter(|i| i.status == UploadStatus::Uploading)
            .map(|i| i.id)
            .collect();
        for id in &running {
            // A cancel already requested wins over the requeue.
            let cancelling = self.stop_flags.get(id)
                .map(|f| f.load(std::sync::atomic::Ordering::SeqCst) == STOP_CANCEL)
                .unwrap_or(false);
            if !cancelling {
                self.signal(*id, STOP_REQUEUE);
            }
        }
        running.len()
    }

    /// Resume the whole queue, including uploads paused one by one.
    pub fn resume_all(&mut self) {
        self.paused = false;
        for item in &mut self.items {
            if item.status == UploadStatus::Paused {
                item.status = UploadStatus::Queued;
            }
        }
    }

    /// Reorder the uploads that haven't finished. `ids` lists them in the new
    /// order; they take the slots those items held, so finished items keep
    /// their place in the history. Every unfinished item must be listed
    /// exactly once (a stale list from another client is rejected rather
    /// than half-applied).
    pub fn reorder(&mut self, ids: &[u64]) -> Result<(), String> {
        let slots: Vec<usize> = self.items.iter()
            .enumerate()
            .filter(|(_, i)| !is_finished(&i.status))
            .map(|(n, _)| n)
            .collect();
        let mut wanted: Vec<u64> = ids.to_vec();
        wanted.sort_unstable();
        wanted.dedup();
        let mut current: Vec<u64> = slots.iter().map(|&n| self.items[n].id).collect();
        current.sort_unstable();
        if wanted.len() != ids.len() || wanted != current {
            return Err("La cola ha cambiado; vuelve a intentarlo".to_string());
        }
        let mut moved: Vec<UploadItem> = ids.iter()
            .map(|id| self.items.iter().find(|i| i.id == *id).cloned().expect("checked above"))
            .collect();
        for (slot, item) in slots.into_iter().zip(moved.drain(..)) {
            self.items[slot] = item;
        }
        if self.queue_mode {
            self.arrange_series();
        }
        Ok(())
    }

    /// The job for `id` stopped because its flag asked it to (`stop` is the
    /// flag's value). Pause and requeue keep the bytes already sent.
    pub fn finish_stopped(&mut self, id: u64, stop: u8) {
        let Some(item) = self.items.iter_mut().find(|i| i.id == id) else { return };
        match stop {
            STOP_PAUSE => {
                item.status = UploadStatus::Paused;
            }
            STOP_REQUEUE => {
                item.status = UploadStatus::Queued;
            }
            _ => {
                item.status = UploadStatus::Cancelled;
                item.error = None;
                item.completed_at_ms = Some(now_ms());
                return;
            }
        }
        item.started_at_ms = None;
        item.attempt = 0;
    }

    /// Record that the job for `id` is now on its `attempt`-th try (0-based).
    pub fn mark_attempt(&mut self, id: u64, attempt: u8) {
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            item.attempt = attempt;
        }
    }

    /// Record bytes sent so far (in memory; persisted with the next state change).
    pub fn set_progress(&mut self, id: u64, bytes_done: u64) {
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            if item.status == UploadStatus::Uploading {
                item.bytes_done = bytes_done;
            }
        }
    }

    pub fn mark_done(&mut self, id: u64) {
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            item.status = UploadStatus::Done;
            item.bytes_done = item.bytes_total;
            item.completed_at_ms = Some(now_ms());
        }
    }

    pub fn mark_error(&mut self, id: u64, error: String) {
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            item.status = UploadStatus::Error;
            item.error = Some(error);
            item.completed_at_ms = Some(now_ms());
        }
    }

    /// Cancel an upload that hasn't finished. A running job is told to stop
    /// (it deletes its partial file itself). Returns the item when it was
    /// waiting or paused with part of the file already on the server, so
    /// the caller can delete that leftover.
    pub fn cancel(&mut self, id: u64) -> Option<UploadItem> {
        let was = self.items.iter().find(|i| i.id == id).map(|i| i.status.clone())?;
        if was == UploadStatus::Uploading {
            self.signal(id, STOP_CANCEL);
        }
        let item = self.items.iter_mut().find(|i| i.id == id)?;
        if is_finished(&item.status) {
            return None;
        }
        let leftover = (was != UploadStatus::Uploading && item.bytes_done > 0).then(|| item.clone());
        item.status = UploadStatus::Cancelled;
        item.error = None;
        item.completed_at_ms = Some(now_ms());
        if leftover.is_some() {
            item.bytes_done = 0;
        }
        leftover
    }

    pub fn clear_completed(&mut self) {
        self.items.retain(|i| !is_finished(&i.status));
        self.stop_flags.retain(|id, _| self.items.iter().any(|item| item.id == *id));
    }

    pub fn delete(&mut self, id: u64) {
        self.items.retain(|i| i.id != id);
        self.stop_flags.remove(&id);
    }

    /// Err when an upload is running into `dir` (or a folder under it).
    pub fn check_no_upload_into(&self, account_id: i64, dir: &str) -> Result<(), String> {
        let dir = dir.trim_end_matches('/');
        if self
            .items
            .iter()
            .any(|i| i.account_id == account_id && i.status == UploadStatus::Uploading && dest_under(&i.ftp_dest_path, dir))
        {
            return Err("Hay una subida en curso en esa carpeta: espera a que termine para renombrarla.".into());
        }
        Ok(())
    }

    /// The folder `old_dir` on the server is about to be renamed `new_dir`:
    /// point the waiting uploads into it (queued, paused, failed) at the new
    /// name. Refuses while one is uploading into it, since its transfer would
    /// end up in a folder that no longer exists. Returns how many moved.
    pub fn rebase_dest(&mut self, account_id: i64, old_dir: &str, new_dir: &str) -> Result<usize, String> {
        let old = old_dir.trim_end_matches('/');
        let new = new_dir.trim_end_matches('/');
        self.check_no_upload_into(account_id, old)?;
        let mut moved = 0;
        for i in self.items.iter_mut() {
            if i.account_id != account_id || is_finished(&i.status) || !dest_under(&i.ftp_dest_path, old) {
                continue;
            }
            let rest = i.ftp_dest_path.trim_end_matches('/')[old.len()..].to_string();
            i.ftp_dest_path = format!("{new}{rest}");
            moved += 1;
        }
        Ok(moved)
    }

    /// Restore persisted items (and the whole-queue pause) from a previous
    /// session. Uploads that were running go back to `Queued` at their place
    /// and keep their byte count: the next start resumes from what the
    /// server kept. Paused and finished items are restored as they were.
    pub fn restore(&mut self, mut items: Vec<UploadItem>, paused: bool) {
        for item in &mut items {
            if item.status == UploadStatus::Uploading {
                item.status = UploadStatus::Queued;
                item.started_at_ms = None;
                item.attempt = 0;
                item.interrupted = true;
            }
            if item.id >= self.next_id {
                self.next_id = item.id + 1;
            }
            if item.series_key.is_none() && !is_finished(&item.status) {
                let (key, season, episode) = series_info(item);
                item.series_key = key;
                item.season = season;
                item.episode = episode;
            }
        }
        self.items = items;
        self.paused = paused;
        if self.queue_mode {
            self.arrange_series();
        }
    }

    /// Sum of `bytes_total` for all items in a group.
    pub fn group_total_bytes(&self, group_id: &str) -> u64 {
        self.items.iter()
            .filter(|i| i.group_id.as_deref() == Some(group_id))
            .map(|i| i.bytes_total)
            .sum()
    }

    /// Check whether all uploads in a group are done (or errored/cancelled).
    /// Returns `(done_count, total_count, all_finished)`. A paused upload is
    /// not finished, so a season with one paused episode doesn't announce.
    pub fn group_status(&self, group_id: &str) -> (usize, usize, bool) {
        let group: Vec<&UploadItem> = self.items.iter()
            .filter(|i| i.group_id.as_deref() == Some(group_id))
            .collect();
        let total = group.len();
        let finished = group.iter().filter(|i| is_finished(&i.status)).count();
        let done = group.iter().filter(|i| matches!(i.status, UploadStatus::Done)).count();
        (done, total, finished == total)
    }
}

/// What `get_uploads` returns: the queue in order plus the global pause.
#[derive(Debug, Clone, Serialize)]
pub struct UploadsSnapshot {
    pub items: Vec<UploadItem>,
    pub paused: bool,
    pub queue_mode: bool,
}

impl UploadQueue {
    pub fn snapshot(&self) -> UploadsSnapshot {
        UploadsSnapshot { items: self.items.clone(), paused: self.paused, queue_mode: self.queue_mode }
    }
}

pub type SharedUploadQueue = Arc<Mutex<UploadQueue>>;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;

    #[test]
    fn note_is_tidied_and_capped() {
        assert_eq!(clean_note("  hola \r\n\n\n  y adiós\n"), Some("hola\ny adiós".into()));
        assert_eq!(clean_note(" \n "), None);
        assert_eq!(clean_note(&"ñ".repeat(500)).unwrap().chars().count(), NOTE_MAX_CHARS);
    }

    fn add(q: &mut UploadQueue, name: &str, size: u64, group: Option<&str>) -> u64 {
        q.add(
            format!("/local/{name}"),
            format!("/ftp/{name}"),
            name.to_string(),
            None,
            None,
            size,
            None,
            None,
            vec![],
            None,
            None,
            None,
            vec![],
            vec![],
            vec![],
            group.map(String::from),
        )
    }

    fn item(q: &UploadQueue, id: u64) -> &UploadItem {
        q.items.iter().find(|i| i.id == id).expect("item")
    }

    #[test]
    fn rebase_dest_moves_waiting_uploads_and_refuses_while_one_runs() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a", 1, None);
        let b = add(&mut q, "b", 1, None);
        let c = add(&mut q, "c", 1, None);
        for (id, dest) in [(a, "/S/Old S01"), (b, "/S/Old S01/"), (c, "/S/Old S01 extra")] {
            q.items.iter_mut().find(|i| i.id == id).expect("item").ftp_dest_path = dest.into();
        }
        assert_eq!(q.rebase_dest(1, "/S/Old S01", "/S/New S01").expect("rebase"), 2);
        assert_eq!(item(&q, a).ftp_dest_path, "/S/New S01");
        assert_eq!(item(&q, b).ftp_dest_path, "/S/New S01");
        assert_eq!(item(&q, c).ftp_dest_path, "/S/Old S01 extra");

        q.items.iter_mut().find(|i| i.id == a).expect("item").status = UploadStatus::Uploading;
        assert!(q.rebase_dest(1, "/S/New S01", "/S/Newer S01").is_err());
        assert_eq!(item(&q, b).ftp_dest_path, "/S/New S01");
    }

    fn status(q: &UploadQueue, id: u64) -> UploadStatus {
        item(q, id).status.clone()
    }

    fn order(q: &UploadQueue) -> Vec<u64> {
        q.items.iter().map(|i| i.id).collect()
    }

    fn claimed_ids(q: &mut UploadQueue) -> Vec<u64> {
        q.claim_all().into_iter().map(|(i, _)| i.id).collect()
    }

    fn flag(q: &UploadQueue, id: u64) -> u8 {
        q.stop_flags.get(&id).expect("flag").load(Ordering::SeqCst)
    }

    #[test]
    fn new_items_are_queued_with_three_attempts() {
        let mut q = UploadQueue::new(1);
        let id = add(&mut q, "a.mkv", 100, None);
        let it = item(&q, id);
        assert_eq!(it.status, UploadStatus::Queued);
        assert_eq!((it.attempt, it.max_attempts), (0, 3));
        assert_eq!(it.bytes_total, 100);
        assert!(!it.interrupted);
    }

    // ── Scheduling: what starts, in which order ─────────────────────────

    #[test]
    fn untouched_queue_starts_in_arrival_order_up_to_the_limit() {
        // Nobody reorders or pauses: same behaviour as before the queue
        // controls existed — first come, first served, two at a time.
        let mut q = UploadQueue::new(2);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        let c = add(&mut q, "c.mkv", 1, None);
        assert_eq!(claimed_ids(&mut q), vec![a, b]);
        assert_eq!(status(&q, a), UploadStatus::Uploading);
        assert!(item(&q, a).started_at_ms.is_some());
        assert_eq!(claimed_ids(&mut q), Vec::<u64>::new(), "both slots busy");
        q.mark_done(a);
        assert_eq!(claimed_ids(&mut q), vec![c]);
        assert_eq!(q.active_count(), 2);
    }

    #[test]
    fn errors_and_cancels_free_the_slot() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        let c = add(&mut q, "c.mkv", 1, None);
        assert_eq!(claimed_ids(&mut q), vec![a]);
        q.mark_error(a, "x".into());
        assert_eq!(claimed_ids(&mut q), vec![b]);
        q.finish_stopped(b, STOP_CANCEL);
        assert_eq!(claimed_ids(&mut q), vec![c]);
    }

    #[test]
    fn zero_concurrency_still_uploads_one_at_a_time() {
        let mut q = UploadQueue::new(0);
        add(&mut q, "a.mkv", 1, None);
        add(&mut q, "b.mkv", 1, None);
        assert_eq!(claimed_ids(&mut q).len(), 1);
    }

    // ── Reordering ──────────────────────────────────────────────────────

    #[test]
    fn reorder_changes_what_starts_next() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        let c = add(&mut q, "c.mkv", 1, None);
        let d = add(&mut q, "d.mkv", 1, None);
        assert_eq!(claimed_ids(&mut q), vec![a]);
        // Move d to the front of what's waiting (a keeps running).
        q.reorder(&[a, d, b, c]).expect("reorder");
        assert_eq!(order(&q), vec![a, d, b, c]);
        q.mark_done(a);
        assert_eq!(claimed_ids(&mut q), vec![d]);
        q.mark_done(d);
        assert_eq!(claimed_ids(&mut q), vec![b]);
    }

    #[test]
    fn reorder_keeps_finished_items_in_place() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        let c = add(&mut q, "c.mkv", 1, None);
        let d = add(&mut q, "d.mkv", 1, None);
        q.mark_done(b);
        q.reorder(&[d, c, a]).expect("reorder");
        assert_eq!(order(&q), vec![d, b, c, a], "b stays in its history slot");
    }

    #[test]
    fn reorder_rejects_a_stale_or_partial_list() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        let c = add(&mut q, "c.mkv", 1, None);
        q.mark_done(c);
        let before = order(&q);
        assert!(q.reorder(&[b]).is_err(), "missing a");
        assert!(q.reorder(&[b, a, a]).is_err(), "duplicate");
        assert!(q.reorder(&[b, a, 99]).is_err(), "unknown id");
        assert!(q.reorder(&[c, b, a]).is_err(), "finished item listed");
        assert_eq!(order(&q), before, "nothing half-applied");
        q.reorder(&[b, a]).expect("valid");
        assert_eq!(order(&q), vec![b, a, c]);
    }

    #[test]
    fn paused_items_can_be_reordered_too() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        q.pause(a).unwrap();
        q.reorder(&[b, a]).expect("reorder");
        q.resume(a).unwrap();
        assert_eq!(claimed_ids(&mut q), vec![b]);
    }

    // ── Pausing one upload ──────────────────────────────────────────────

    #[test]
    fn pausing_a_waiting_upload_lets_the_next_one_go_first() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        q.pause(a).unwrap();
        assert_eq!(status(&q, a), UploadStatus::Paused);
        assert_eq!(claimed_ids(&mut q), vec![b]);
        q.mark_done(b);
        assert_eq!(claimed_ids(&mut q), Vec::<u64>::new(), "paused one never starts by itself");
        q.resume(a).unwrap();
        assert_eq!(claimed_ids(&mut q), vec![a]);
    }

    #[test]
    fn pausing_a_running_upload_signals_the_job_and_keeps_the_bytes() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1000, None);
        let b = add(&mut q, "b.mkv", 1000, None);
        assert_eq!(claimed_ids(&mut q), vec![a]);
        q.set_progress(a, 400);
        q.pause(a).unwrap();
        assert_eq!(flag(&q, a), STOP_PAUSE);
        assert_eq!(status(&q, a), UploadStatus::Uploading, "job still winding down");
        // The job sees the flag and reports back.
        q.finish_stopped(a, STOP_PAUSE);
        assert_eq!(status(&q, a), UploadStatus::Paused);
        assert_eq!(item(&q, a).bytes_done, 400, "resume point kept");
        assert!(item(&q, a).completed_at_ms.is_none());
        assert_eq!(claimed_ids(&mut q), vec![b], "slot freed for the next");
        q.mark_done(b);
        q.resume(a).unwrap();
        let (resumed, f) = q.claim_next().expect("restart");
        assert_eq!(resumed.bytes_done, 400, "job starts from the saved byte");
        assert_eq!(f.load(Ordering::SeqCst), STOP_NONE, "fresh flag");
    }

    #[test]
    fn pause_and_resume_reject_finished_items() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        q.mark_done(a);
        assert!(q.pause(a).is_err());
        assert!(q.resume(a).is_err());
        assert!(q.pause(42).is_err());
        assert!(q.resume(42).is_err());
    }

    #[test]
    fn pause_and_resume_are_idempotent() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        q.pause(a).unwrap();
        q.pause(a).unwrap();
        assert_eq!(status(&q, a), UploadStatus::Paused);
        q.resume(a).unwrap();
        q.resume(a).unwrap();
        assert_eq!(status(&q, a), UploadStatus::Queued);
    }

    // ── Pausing the whole queue ─────────────────────────────────────────

    #[test]
    fn pause_all_stops_new_starts_and_requeues_running_ones_in_place() {
        let mut q = UploadQueue::new(2);
        let a = add(&mut q, "a.mkv", 1000, None);
        let b = add(&mut q, "b.mkv", 1000, None);
        let c = add(&mut q, "c.mkv", 1000, None);
        assert_eq!(claimed_ids(&mut q), vec![a, b]);
        q.set_progress(a, 300);
        assert_eq!(q.pause_all(), 2);
        assert_eq!((flag(&q, a), flag(&q, b)), (STOP_REQUEUE, STOP_REQUEUE));
        q.finish_stopped(a, STOP_REQUEUE);
        q.finish_stopped(b, STOP_REQUEUE);
        assert_eq!(status(&q, a), UploadStatus::Queued);
        assert_eq!(item(&q, a).bytes_done, 300);
        assert_eq!(claimed_ids(&mut q), Vec::<u64>::new(), "queue paused");
        q.resume_all();
        assert_eq!(claimed_ids(&mut q), vec![a, b], "same order as before");
        assert_eq!(status(&q, c), UploadStatus::Queued);
    }

    #[test]
    fn resume_all_also_resumes_uploads_paused_one_by_one() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        q.pause(a).unwrap();
        q.pause_all();
        q.resume_all();
        assert!(!q.paused);
        assert_eq!(status(&q, a), UploadStatus::Queued);
        assert_eq!(claimed_ids(&mut q), vec![a]);
        assert_eq!(status(&q, b), UploadStatus::Queued);
    }

    #[test]
    fn new_uploads_wait_while_the_queue_is_paused() {
        let mut q = UploadQueue::new(1);
        q.pause_all();
        let a = add(&mut q, "a.mkv", 1, None);
        assert_eq!(claimed_ids(&mut q), Vec::<u64>::new());
        q.resume_all();
        assert_eq!(claimed_ids(&mut q), vec![a]);
    }

    #[test]
    fn pause_all_does_not_undo_a_cancel_in_flight() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        assert_eq!(claimed_ids(&mut q), vec![a]);
        q.cancel(a);
        q.pause_all();
        assert_eq!(flag(&q, a), STOP_CANCEL);
    }

    // ── Cancel ──────────────────────────────────────────────────────────

    #[test]
    fn cancel_signals_a_running_job_and_leaves_finished_items_alone() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        assert_eq!(claimed_ids(&mut q), vec![a]);
        q.set_progress(a, 1);
        assert!(q.cancel(a).is_none(), "the job deletes its own partial file");
        assert_eq!(flag(&q, a), STOP_CANCEL);
        assert_eq!(status(&q, a), UploadStatus::Cancelled);
        q.mark_done(b);
        assert!(q.cancel(b).is_none());
        assert_eq!(status(&q, b), UploadStatus::Done);
        assert!(q.cancel(99).is_none());
    }

    #[test]
    fn cancelling_a_paused_upload_reports_the_partial_file_to_delete() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1000, None);
        let b = add(&mut q, "b.mkv", 1000, None);
        q.claim_next();
        q.set_progress(a, 500);
        q.pause(a).unwrap();
        q.finish_stopped(a, STOP_PAUSE);
        let leftover = q.cancel(a).expect("partial file on the server");
        assert_eq!(leftover.filename, "a.mkv");
        assert_eq!(status(&q, a), UploadStatus::Cancelled);
        assert_eq!(item(&q, a).bytes_done, 0);
        // A waiting upload that never sent anything has nothing to clean.
        assert!(q.cancel(b).is_none());
        assert_eq!(status(&q, b), UploadStatus::Cancelled);
    }

    // ── Retry ───────────────────────────────────────────────────────────

    #[test]
    fn retry_after_error_resumes_but_after_cancel_starts_over() {
        let mut q = UploadQueue::new(2);
        let failed = add(&mut q, "a.mkv", 100, None);
        let cancelled = add(&mut q, "b.mkv", 100, None);
        q.claim_all();
        for id in [failed, cancelled] {
            q.set_progress(id, 40);
            q.mark_attempt(id, 2);
        }
        q.mark_error(failed, "timeout".into());
        q.cancel(cancelled);
        q.finish_stopped(cancelled, STOP_CANCEL);

        let a = q.retry(failed).expect("retry");
        assert_eq!(a.bytes_done, 40, "resume from what the server has");
        assert_eq!(a.status, UploadStatus::Queued);
        assert_eq!(a.attempt, 0);
        assert!(a.error.is_none());

        let b = q.retry(cancelled).expect("retry");
        assert_eq!(b.bytes_done, 0, "the remote file was removed on cancel");
        assert!(q.retry(99).is_err());
    }

    #[test]
    fn retry_goes_to_the_back_of_the_queue_and_refuses_live_items() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        let c = add(&mut q, "c.mkv", 1, None);
        q.claim_next();
        q.mark_error(a, "x".into());
        q.retry(a).unwrap();
        assert_eq!(order(&q), vec![b, c, a]);
        assert_eq!(claimed_ids(&mut q), vec![b]);
        assert!(q.retry(b).is_err(), "running");
        assert!(q.retry(c).is_err(), "queued");
        q.pause(c).unwrap();
        assert!(q.retry(c).is_err(), "paused: resume instead");
    }

    // ── Groups ──────────────────────────────────────────────────────────

    #[test]
    fn group_status_and_bytes() {
        let mut q = UploadQueue::new(2);
        let e1 = add(&mut q, "S01E01.mkv", 100, Some("g1"));
        let e2 = add(&mut q, "S01E02.mkv", 200, Some("g1"));
        let e3 = add(&mut q, "S01E03.mkv", 300, Some("g1"));
        add(&mut q, "movie.mkv", 999, None);

        assert_eq!(q.group_total_bytes("g1"), 600);
        assert_eq!(q.group_status("g1"), (0, 3, false));
        q.mark_done(e1);
        q.mark_error(e2, "x".into());
        assert_eq!(q.group_status("g1"), (1, 3, false));
        q.pause(e3).unwrap();
        assert_eq!(q.group_status("g1"), (1, 3, false), "paused isn't finished");
        q.resume(e3).unwrap();
        q.mark_done(e3);
        // Errors count as finished, not as done.
        assert_eq!(q.group_status("g1"), (2, 3, true));
    }

    // ── Restart ─────────────────────────────────────────────────────────

    #[test]
    fn restart_keeps_order_pauses_and_resume_points() {
        let mut old = UploadQueue::new(1);
        let a = add(&mut old, "a.mkv", 1000, None);
        let b = add(&mut old, "b.mkv", 1000, None);
        let c = add(&mut old, "c.mkv", 1000, None);
        let d = add(&mut old, "d.mkv", 1000, None);
        old.reorder(&[c, a, b, d]).unwrap();
        assert_eq!(claimed_ids(&mut old), vec![c]);
        old.set_progress(c, 700);
        old.pause(b).unwrap();
        old.pause_all();
        // App quits before the job for `c` reports back.
        let saved = serde_json::to_string(&old.items).unwrap();
        let paused = old.paused;

        let mut q = UploadQueue::new(1);
        q.restore(serde_json::from_str(&saved).unwrap(), paused);
        assert_eq!(order(&q), vec![c, a, b, d]);
        assert!(q.paused);
        assert_eq!(status(&q, c), UploadStatus::Queued);
        assert_eq!(item(&q, c).bytes_done, 700, "keeps its progress");
        assert!(item(&q, c).interrupted, "next start trusts the server's prefix");
        assert!(item(&q, c).started_at_ms.is_none());
        assert_eq!(status(&q, b), UploadStatus::Paused);
        assert_eq!(q.next_id, 5);
        assert!(q.stop_flags.is_empty(), "flags are made when a job starts");

        assert_eq!(claimed_ids(&mut q), Vec::<u64>::new(), "still paused after restart");
        q.resume_all();
        let (first, _) = q.claim_next().expect("start");
        assert_eq!(first.id, c);
        assert!(first.interrupted, "the job is told");
        assert!(!item(&q, c).interrupted, "only for that one start");
    }

    #[test]
    fn restart_with_nothing_paused_resumes_on_its_own() {
        let mut old = UploadQueue::new(1);
        let a = add(&mut old, "a.mkv", 100, None);
        let b = add(&mut old, "b.mkv", 100, None);
        old.claim_next();
        old.set_progress(a, 70);
        old.mark_done(b);
        let mut q = UploadQueue::new(1);
        q.restore(old.items.clone(), false);
        assert_eq!(status(&q, b), UploadStatus::Done);
        assert_eq!(claimed_ids(&mut q), vec![a]);
    }

    #[test]
    fn clear_completed_and_delete() {
        let mut q = UploadQueue::new(3);
        let a = add(&mut q, "a.mkv", 1, None);
        let b = add(&mut q, "b.mkv", 1, None);
        let c = add(&mut q, "c.mkv", 1, None);
        q.claim_all();
        q.mark_done(a);
        q.pause(b).unwrap();
        q.finish_stopped(b, STOP_PAUSE);
        q.clear_completed();
        assert_eq!(order(&q), vec![b, c], "paused uploads are not history");
        assert!(!q.stop_flags.contains_key(&a));
        q.delete(b);
        assert_eq!(order(&q), vec![c]);
        assert!(!q.stop_flags.contains_key(&b));
    }

    #[test]
    fn items_saved_by_older_versions_still_load() {
        let json = r#"{"id":3,"local_path":"/l/a.mkv","ftp_dest_path":"/f/a.mkv","filename":"a.mkv",
            "media_title":null,"tmdb_id":null,"status":"error","bytes_total":5,"bytes_done":2,
            "error":"x","added_at_ms":1,"started_at_ms":null,"completed_at_ms":null,
            "resolution":null,"hdr":null,"languages":[],"codec":null,"video_bitrate_kbps":null,
            "audio_codec":null,"group_id":null}"#;
        let it: UploadItem = serde_json::from_str(json).expect("legacy item");
        assert_eq!(it.max_attempts, 3);
        assert_eq!(it.attempt, 0);
        assert!(it.subtitle_langs.is_empty() && it.media_type.is_none());
        assert!(!it.interrupted);
    }

    #[test]
    fn paused_status_round_trips_as_snake_case() {
        assert_eq!(serde_json::to_string(&UploadStatus::Paused).unwrap(), "\"paused\"");
        let snap = UploadQueue::new(1).snapshot();
        let v = serde_json::to_value(&snap).unwrap();
        assert_eq!(v["paused"], false);
        assert!(v["items"].as_array().unwrap().is_empty());
    }

    // ── Queue mode ──────────────────────────────────────────────────────────

    /// What `queue_upload` does: add, then place.
    fn queued(q: &mut UploadQueue, name: &str) -> u64 {
        let id = add(q, name, 100, None);
        q.place_new(id);
        id
    }

    fn names(q: &UploadQueue) -> Vec<String> {
        q.items.iter().map(|i| i.filename.clone()).collect()
    }

    #[test]
    fn queue_mode_off_keeps_the_old_behaviour() {
        let mut q = UploadQueue::new(2);
        let a = queued(&mut q, "Show.S01E02.1080p.mkv");
        let b = queued(&mut q, "Movie.2020.1080p.mkv");
        let c = queued(&mut q, "Show.S01E01.1080p.mkv");
        assert!(!q.paused, "an idle queue isn't held without queue mode");
        assert_eq!(order(&q), vec![a, b, c], "arrival order, no grouping");
        assert_eq!(claimed_ids(&mut q), vec![a, b], "max_concurrent at once");
    }

    #[test]
    fn queue_mode_holds_new_uploads_until_started_then_runs_one_at_a_time() {
        let mut q = UploadQueue::new(3);
        q.set_queue_mode(true);
        let a = queued(&mut q, "One.2020.mkv");
        let b = queued(&mut q, "Two.2021.mkv");
        assert!(q.paused);
        assert!(claimed_ids(&mut q).is_empty(), "nothing starts before «Iniciar cola»");
        q.resume_all();
        assert_eq!(claimed_ids(&mut q), vec![a], "one at a time");
        // Added while the queue runs: joins it without holding it.
        let c = queued(&mut q, "Three.2022.mkv");
        assert!(!q.paused);
        q.mark_done(a);
        assert_eq!(claimed_ids(&mut q), vec![b]);
        q.mark_done(b);
        assert_eq!(claimed_ids(&mut q), vec![c]);
        q.mark_done(c);
        // The queue emptied: the next batch waits again.
        queued(&mut q, "Four.2023.mkv");
        assert!(q.paused);
        assert!(claimed_ids(&mut q).is_empty());
    }

    #[test]
    fn queue_mode_keeps_a_shows_episodes_together_in_episode_order() {
        let mut q = UploadQueue::new(1);
        q.set_queue_mode(true);
        queued(&mut q, "Show.S01E03.1080p.mkv");
        queued(&mut q, "Movie.2020.1080p.mkv");
        queued(&mut q, "Show.S01E01.1080p.mkv");
        queued(&mut q, "Other.S01E02.1080p.mkv");
        queued(&mut q, "Show.S02E01.1080p.mkv");
        queued(&mut q, "Show.S01E02.1080p.mkv");
        queued(&mut q, "Other.S01E01.1080p.mkv");
        assert_eq!(names(&q), vec![
            "Show.S01E01.1080p.mkv",
            "Show.S01E02.1080p.mkv",
            "Show.S01E03.1080p.mkv",
            "Show.S02E01.1080p.mkv",
            "Movie.2020.1080p.mkv",
            "Other.S01E01.1080p.mkv",
            "Other.S01E02.1080p.mkv",
        ]);
    }

    #[test]
    fn queue_mode_moves_a_show_as_one_block() {
        let mut q = UploadQueue::new(1);
        q.set_queue_mode(true);
        let m = queued(&mut q, "Movie.2020.mkv");
        let e1 = queued(&mut q, "Show.S01E01.mkv");
        let e2 = queued(&mut q, "Show.S01E02.mkv");
        // The block to the front.
        q.reorder(&[e1, e2, m]).unwrap();
        assert_eq!(order(&q), vec![e1, e2, m]);
        // An order that splits the block (or swaps episodes) is put back together.
        q.reorder(&[e2, m, e1]).unwrap();
        assert_eq!(order(&q), vec![e1, e2, m]);
    }

    #[test]
    fn a_running_episode_stays_first_in_its_block() {
        let mut q = UploadQueue::new(1);
        q.set_queue_mode(true);
        let e2 = queued(&mut q, "Show.S01E02.mkv");
        q.resume_all();
        assert_eq!(claimed_ids(&mut q), vec![e2]);
        let e1 = queued(&mut q, "Show.S01E01.mkv");
        assert_eq!(order(&q), vec![e2, e1], "the running one isn't moved behind");
    }

    #[test]
    fn same_show_by_tmdb_id_even_with_different_titles() {
        let mut q = UploadQueue::new(1);
        let a = add(&mut q, "La.Serie.S01E02.mkv", 1, None);
        let b = add(&mut q, "The.Show.S01E01.mkv", 1, None);
        for id in [a, b] {
            let it = q.items.iter_mut().find(|i| i.id == id).unwrap();
            it.tmdb_id = Some(42);
            it.media_type = Some("tv".into());
        }
        q.place_new(a);
        q.place_new(b);
        assert_eq!(item(&q, a).series_key.as_deref(), Some("tmdb:42"));
        assert_eq!(item(&q, b).series_key.as_deref(), Some("tmdb:42"));
        assert_eq!(item(&q, a).episode, Some(2));
        let movie = queued(&mut q, "Movie.2020.mkv");
        assert_eq!(item(&q, movie).series_key, None);
        q.set_queue_mode(true);
        assert_eq!(order(&q), vec![b, a, movie]);
    }

    #[test]
    fn turning_queue_mode_on_holds_new_starts_and_off_resumes_everything() {
        let mut q = UploadQueue::new(2);
        let a = queued(&mut q, "One.mkv");
        let b = queued(&mut q, "Two.mkv");
        let c = queued(&mut q, "Three.mkv");
        assert_eq!(claimed_ids(&mut q), vec![a, b]);
        q.set_queue_mode(true);
        assert!(q.paused);
        assert_eq!(flag(&q, a), STOP_NONE, "running uploads finish");
        q.mark_done(a);
        assert!(claimed_ids(&mut q).is_empty(), "c waits for the start");
        q.pause(c).unwrap();
        q.set_queue_mode(false);
        assert!(!q.paused);
        assert_eq!(status(&q, c), UploadStatus::Queued, "nothing stays paused without queue mode");
        assert_eq!(claimed_ids(&mut q), vec![c]);
    }

    #[test]
    fn restore_works_out_the_show_of_older_saved_items() {
        let mut old = UploadQueue::new(1);
        let e2 = add(&mut old, "Show.S01E02.mkv", 1, None);
        let m = add(&mut old, "Movie.2020.mkv", 1, None);
        let e1 = add(&mut old, "Show.S01E01.mkv", 1, None);
        let saved = old.items.clone();
        assert!(saved.iter().all(|i| i.series_key.is_none()));
        let mut q = UploadQueue::new(1);
        q.queue_mode = true;
        q.restore(saved, true);
        assert_eq!(order(&q), vec![e1, e2, m]);
    }

    #[test]
    fn snapshot_reports_queue_mode() {
        let mut q = UploadQueue::new(1);
        assert!(!q.snapshot().queue_mode);
        q.set_queue_mode(true);
        assert!(q.snapshot().queue_mode);
    }
}
