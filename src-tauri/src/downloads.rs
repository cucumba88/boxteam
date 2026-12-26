use std::sync::{Arc, Mutex};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum DownloadStatus {
    Queued,
    Downloading,
    /// Stopped by the user; the partial file waits to be resumed.
    Paused,
    Done,
    Error,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadItem {
    pub id: u64,
    /// FTP account the file comes from. Items saved before there were
    /// several belong to the main one.
    #[serde(default = "crate::accounts::main_account")]
    pub account_id: i64,
    pub ftp_path: String,
    pub filename: String,
    pub local_path: String,
    pub media_title: Option<String>,
    pub status: DownloadStatus,
    pub bytes_total: u64,
    pub bytes_done: u64,
    pub error: Option<String>,
    pub added_at_ms: u64,
    pub started_at_ms: Option<u64>,
    pub completed_at_ms: Option<u64>,
    /// User who asked for this download (0 = desktop user, web users by id).
    /// Used for the personal Telegram "tus descargas" notice. `None` for
    /// automatic downloads and items saved by older versions.
    #[serde(default)]
    pub requested_by: Option<i64>,
    /// Download again even when a complete copy is already on disk. The old
    /// file stays until the new one has been fully received and checked.
    #[serde(default)]
    pub replace_existing: bool,
    /// Automatic retries since the last byte arrived (0 = none): the
    /// connection was cut and the download is trying to go on by itself.
    #[serde(default)]
    pub attempt: u32,
    /// Older copies of the same film or episode that this download improves
    /// on. They are deleted once this one is complete on disk, never before.
    #[serde(default)]
    pub replaces: Vec<String>,
}

/// Waits before each automatic retry of a cut download. The count starts
/// again whenever new bytes arrive.
#[cfg(not(test))]
pub const RETRY_DELAYS_SECS: &[u64] = &[5, 15, 30, 60, 60];
#[cfg(test)]
pub const RETRY_DELAYS_SECS: &[u64] = &[0, 0];

/// Where a download is written while it is in progress. The file only gets
/// its real name once it has been received completely, so a half-written
/// file can never look like a finished one.
pub fn partial_path(local_path: &str) -> String {
    format!("{local_path}.part")
}

/// Bytes already on disk for a download that may resume.
fn bytes_on_disk(local_path: &str) -> u64 {
    std::fs::metadata(partial_path(local_path))
        .map(|meta| meta.len())
        .unwrap_or(0)
}

/// Why a finished download no longer counts as finished, if it doesn't.
/// Checks that the file is still there and still has the size it was
/// downloaded with.
pub fn finished_file_problem(item: &DownloadItem) -> Option<String> {
    match std::fs::metadata(&item.local_path) {
        Err(_) => Some("El archivo ya no está en la carpeta de descargas.".to_string()),
        Ok(meta) if item.bytes_total > 0 && meta.len() != item.bytes_total => Some(format!(
            "El archivo del disco no coincide con el del servidor ({} de {} bytes).",
            meta.len(),
            item.bytes_total
        )),
        Ok(_) => None,
    }
}

pub struct DownloadQueue {
    pub items: Vec<DownloadItem>,
    pub next_id: u64,
    pub max_concurrent: usize,
    pub semaphore: Arc<tokio::sync::Semaphore>,
    /// Set to stop the job of an item (cancelled or paused: the item's status
    /// says which). Each job has its own flag, see [`DownloadQueue::is_current`].
    pub cancel_flags: std::collections::HashMap<u64, Arc<std::sync::atomic::AtomicBool>>,
    /// One lock per local file, held while a job writes its partial file, so
    /// a resumed download never overlaps the job that is still stopping.
    file_locks: std::collections::HashMap<String, Arc<tokio::sync::Mutex<()>>>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl DownloadQueue {
    pub fn new(max_concurrent: usize) -> Self {
        Self {
            items: Vec::new(),
            next_id: 1,
            max_concurrent,
            semaphore: Arc::new(tokio::sync::Semaphore::new(max_concurrent)),
            cancel_flags: std::collections::HashMap::new(),
            file_locks: std::collections::HashMap::new(),
        }
    }

    pub fn add(
        &mut self,
        account_id: i64,
        ftp_path: String,
        filename: String,
        local_path: String,
        media_title: Option<String>,
    ) -> (u64, Arc<tokio::sync::Semaphore>, Arc<std::sync::atomic::AtomicBool>) {
        let id = self.next_id;
        self.next_id += 1;
        let cancel_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        self.cancel_flags.insert(id, cancel_flag.clone());
        self.items.push(DownloadItem {
            id,
            account_id,
            ftp_path,
            filename,
            local_path,
            media_title,
            status: DownloadStatus::Queued,
            bytes_total: 0,
            bytes_done: 0,
            error: None,
            added_at_ms: now_ms(),
            started_at_ms: None,
            completed_at_ms: None,
            requested_by: None,
            replace_existing: false,
            attempt: 0,
            replaces: Vec::new(),
        });
        (id, self.semaphore.clone(), cancel_flag)
    }

    pub fn set_requested_by(&mut self, id: u64, user_id: i64) {
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            item.requested_by = Some(user_id);
        }
    }

    pub fn set_replace_existing(&mut self, id: u64, replace: bool) {
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            item.replace_existing = replace;
            if replace {
                // Leftovers aren't part of the fresh copy; from here on the
                // partial file is, and resumes like any other.
                std::fs::remove_file(partial_path(&item.local_path)).ok();
            }
        }
    }

    pub fn set_replaces(&mut self, id: u64, paths: Vec<String>) {
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            item.replaces = paths;
        }
    }

    /// The copies a finished download makes redundant, taken off the list
    /// together with their entries. Empty unless the new file is really
    /// there, complete.
    pub fn take_replaced(&mut self, id: u64) -> Vec<String> {
        let Some(item) = self.items.iter_mut().find(|i| i.id == id) else { return Vec::new() };
        if item.status != DownloadStatus::Done || finished_file_problem(item).is_some() {
            return Vec::new();
        }
        let new_path = item.local_path.clone();
        let mut old = std::mem::take(&mut item.replaces);
        old.retain(|p| *p != new_path);
        // Asked for by hand in the meantime, or on its way again: it is wanted.
        old.retain(|p| !self.items.iter().any(|i| {
            i.local_path == *p
                && (i.requested_by.is_some()
                    || matches!(i.status, DownloadStatus::Queued | DownloadStatus::Downloading | DownloadStatus::Paused))
        }));
        self.items.retain(|i| i.id == id || !old.contains(&i.local_path));
        old
    }

    pub fn file_lock(&mut self, local_path: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.file_locks.retain(|_, lock| Arc::strong_count(lock) > 1);
        self.file_locks.entry(local_path.to_string()).or_default().clone()
    }

    /// Whether `flag` belongs to the item's latest job. A job that was paused
    /// and replaced by the resumed one must not touch the item any more.
    pub fn is_current(&self, id: u64, flag: &Arc<std::sync::atomic::AtomicBool>) -> bool {
        self.cancel_flags.get(&id).is_some_and(|f| Arc::ptr_eq(f, flag))
    }

    /// Stops a queued or running download, keeping what has arrived.
    /// Returns false when there was nothing to pause.
    pub fn pause(&mut self, id: u64) -> bool {
        let Some(item) = self.items.iter_mut().find(|i| i.id == id) else { return false };
        if !matches!(item.status, DownloadStatus::Queued | DownloadStatus::Downloading) {
            return false;
        }
        item.status = DownloadStatus::Paused;
        item.error = None;
        item.attempt = 0;
        if let Some(flag) = self.cancel_flags.get(&id) {
            flag.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        true
    }

    /// The id of a paused download of this file, which asking for the file
    /// again resumes.
    pub fn find_paused_for(&self, account_id: i64, ftp_path: &str, local_path: &str) -> Option<u64> {
        self.items.iter()
            .find(|i| i.status == DownloadStatus::Paused && ((i.account_id == account_id && i.ftp_path == ftp_path) || i.local_path == local_path))
            .map(|i| i.id)
    }

    /// Whether the partial file of this path still belongs to a download that
    /// may go on with it.
    pub fn partial_wanted(&self, local_path: &str) -> bool {
        self.items.iter().any(|i| {
            i.local_path == local_path && !matches!(i.status, DownloadStatus::Cancelled | DownloadStatus::Done)
        })
    }

    pub fn restore(&mut self, mut items: Vec<DownloadItem>) {
        self.cancel_flags.clear();
        let mut next_id = 1;

        for item in &mut items {
            item.attempt = 0;
            if item.status == DownloadStatus::Paused {
                item.bytes_done = bytes_on_disk(&item.local_path);
            }
            if matches!(item.status, DownloadStatus::Queued | DownloadStatus::Downloading) {
                item.status = DownloadStatus::Queued;
                item.error = None;
                item.started_at_ms = None;
                item.completed_at_ms = None;
                item.bytes_done = bytes_on_disk(&item.local_path);
            }
            next_id = next_id.max(item.id + 1);
            if matches!(item.status, DownloadStatus::Queued | DownloadStatus::Downloading) {
                self.cancel_flags.insert(item.id, Arc::new(std::sync::atomic::AtomicBool::new(false)));
            }
        }

        self.items = items;
        self.next_id = next_id;
    }

    pub fn retry(&mut self, id: u64) -> Result<(DownloadItem, Arc<tokio::sync::Semaphore>, Arc<std::sync::atomic::AtomicBool>), String> {
        let item = self.items.iter_mut().find(|item| item.id == id).ok_or("Download not found")?;
        // Retrying a finished download means "download it again": the copy on
        // disk is replaced once the new one is complete.
        if item.status == DownloadStatus::Done {
            item.replace_existing = true;
            std::fs::remove_file(partial_path(&item.local_path)).ok();
        }
        item.attempt = 0;
        item.status = DownloadStatus::Queued;
        item.error = None;
        item.started_at_ms = None;
        item.completed_at_ms = None;
        item.bytes_done = bytes_on_disk(&item.local_path);
        let cancel_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        // A previous job of this item, if one is still around, steps aside.
        if let Some(old) = self.cancel_flags.insert(id, cancel_flag.clone()) {
            old.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        Ok((item.clone(), self.semaphore.clone(), cancel_flag))
    }

    pub fn mark_started(&mut self, id: u64) {
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            item.status = DownloadStatus::Downloading;
            item.started_at_ms = Some(now_ms());
        }
    }

    pub fn mark_done(&mut self, id: u64) {
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            item.status = DownloadStatus::Done;
            item.attempt = 0;
            item.completed_at_ms = Some(now_ms());
        }
    }

    pub fn mark_error(&mut self, id: u64, error: String) {
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            item.status = DownloadStatus::Error;
            item.attempt = 0;
            item.error = Some(error);
            item.completed_at_ms = Some(now_ms());
        }
    }

    pub fn cancel(&mut self, id: u64) {
        if let Some(flag) = self.cancel_flags.get(&id) {
            flag.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        if let Some(item) = self.items.iter_mut().find(|i| i.id == id) {
            if matches!(
                item.status,
                DownloadStatus::Queued | DownloadStatus::Downloading | DownloadStatus::Paused
            ) {
                item.status = DownloadStatus::Cancelled;
                item.error = None;
                item.attempt = 0;
                item.bytes_done = 0;
                item.completed_at_ms = Some(now_ms());
            }
        }
    }

    pub fn clear_completed(&mut self) {
        self.items.retain(|i| {
            !matches!(i.status, DownloadStatus::Done | DownloadStatus::Error | DownloadStatus::Cancelled)
        });
        self.cancel_flags.retain(|id, _| self.items.iter().any(|item| item.id == *id));
    }

    pub fn delete(&mut self, id: u64) {
        self.items.retain(|i| i.id != id);
        self.cancel_flags.remove(&id);
    }

    pub fn update_concurrent(&mut self, max: usize) {
        self.max_concurrent = max;
        self.semaphore = Arc::new(tokio::sync::Semaphore::new(max));
    }

    /// Returns the id of a `Queued` or `Downloading` item for this FTP file,
    /// or for a different FTP file that is saved to the same local file (the
    /// same name in two FTP folders): two transfers writing one file corrupt
    /// it. Used to prevent duplicate entries.
    pub fn find_active_for(&self, account_id: i64, ftp_path: &str, local_path: &str) -> Option<u64> {
        self.items.iter().find(|i| {
            ((i.account_id == account_id && i.ftp_path == ftp_path) || i.local_path == local_path)
                && matches!(i.status, DownloadStatus::Queued | DownloadStatus::Downloading)
        }).map(|i| i.id)
    }

    /// Turns finished downloads whose file was deleted, moved or changed size
    /// into failed ones, so they can be downloaded again. Returns whether
    /// anything changed.
    pub fn flag_broken_finished(&mut self) -> bool {
        let mut changed = false;
        for item in self.items.iter_mut().filter(|i| i.status == DownloadStatus::Done) {
            if let Some(problem) = finished_file_problem(item) {
                item.status = DownloadStatus::Error;
                item.error = Some(problem);
                changed = true;
            }
        }
        changed
    }
}

pub type SharedQueue = Arc<Mutex<DownloadQueue>>;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;

    fn queue_with(paths: &[&str]) -> DownloadQueue {
        let mut q = DownloadQueue::new(2);
        for p in paths {
            q.add(1, p.to_string(), format!("{p}.mkv"), format!("/nonexistent/boxteam-test/{p}.mkv"), None);
        }
        q
    }

    fn status(q: &DownloadQueue, id: u64) -> DownloadStatus {
        q.items.iter().find(|i| i.id == id).map(|i| i.status.clone()).expect("item")
    }

    #[test]
    fn ids_are_sequential_and_items_start_queued() {
        let q = queue_with(&["a", "b"]);
        assert_eq!(q.items.iter().map(|i| i.id).collect::<Vec<_>>(), vec![1, 2]);
        assert_eq!(q.next_id, 3);
        assert!(q.items.iter().all(|i| i.status == DownloadStatus::Queued));
        assert_eq!(q.cancel_flags.len(), 2);
    }

    #[test]
    fn lifecycle_sets_status_and_timestamps() {
        let mut q = queue_with(&["a", "b"]);
        q.mark_started(1);
        assert_eq!(status(&q, 1), DownloadStatus::Downloading);
        assert!(q.items[0].started_at_ms.is_some());
        q.mark_done(1);
        assert_eq!(status(&q, 1), DownloadStatus::Done);
        assert!(q.items[0].completed_at_ms.is_some());
        q.mark_error(2, "530 Login incorrect".into());
        assert_eq!(status(&q, 2), DownloadStatus::Error);
        assert_eq!(q.items[1].error.as_deref(), Some("530 Login incorrect"));
    }

    #[test]
    fn cancel_sets_the_flag_and_only_cancels_active_items() {
        let mut q = queue_with(&["a", "b"]);
        let flag = q.cancel_flags.get(&1).cloned().expect("flag");
        q.cancel(1);
        assert!(flag.load(Ordering::SeqCst));
        assert_eq!(status(&q, 1), DownloadStatus::Cancelled);

        q.mark_done(2);
        q.cancel(2);
        assert_eq!(status(&q, 2), DownloadStatus::Done, "a finished download stays done");
    }

    #[test]
    fn retry_resets_the_item_with_a_fresh_cancel_flag() {
        let mut q = queue_with(&["a"]);
        q.cancel(1);
        let old = q.cancel_flags.get(&1).cloned().expect("flag");
        let (item, _, flag) = q.retry(1).expect("retry");
        assert_eq!(item.status, DownloadStatus::Queued);
        assert!(item.error.is_none() && item.started_at_ms.is_none() && item.completed_at_ms.is_none());
        assert!(!flag.load(Ordering::SeqCst), "new flag is not cancelled");
        assert!(old.load(Ordering::SeqCst));
        assert!(q.retry(99).is_err());
    }

    #[test]
    fn clear_completed_keeps_active_items_and_their_flags() {
        let mut q = queue_with(&["a", "b", "c", "d"]);
        q.mark_done(1);
        q.mark_error(2, "x".into());
        q.cancel(3);
        q.clear_completed();
        assert_eq!(q.items.iter().map(|i| i.id).collect::<Vec<_>>(), vec![4]);
        assert_eq!(q.cancel_flags.keys().copied().collect::<Vec<_>>(), vec![4]);
    }

    #[test]
    fn find_active_for_ignores_finished_items() {
        let mut q = queue_with(&["a", "b"]);
        assert_eq!(q.find_active_for(1, "a", "/elsewhere/a.mkv"), Some(1));
        q.mark_done(1);
        assert_eq!(q.find_active_for(1, "a", "/elsewhere/a.mkv"), None);
        assert_eq!(q.find_active_for(1, "zzz", "/elsewhere/zzz.mkv"), None);
    }

    #[test]
    fn restore_requeues_interrupted_items_and_continues_ids() {
        let mut old = queue_with(&["a", "b", "c"]);
        old.mark_started(1);
        old.mark_done(2);
        let saved = old.items.clone();

        let mut q = DownloadQueue::new(2);
        q.restore(saved);
        assert_eq!(status(&q, 1), DownloadStatus::Queued);
        assert!(q.items[0].started_at_ms.is_none());
        assert_eq!(q.items[0].bytes_done, 0, "no partial file on disk");
        assert_eq!(status(&q, 2), DownloadStatus::Done);
        assert_eq!(q.next_id, 4);
        assert!(q.cancel_flags.contains_key(&1) && q.cancel_flags.contains_key(&3));
        assert!(!q.cancel_flags.contains_key(&2));
    }

    #[test]
    fn a_finished_improvement_only_takes_copies_nobody_asked_for() {
        let dir = std::env::temp_dir().join(format!("boxteam-replaced-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dir");
        let new = dir.join("new.mkv").to_string_lossy().to_string();
        let mut q = queue_with(&["old", "by-hand"]);
        let (old, by_hand) = (q.items[0].local_path.clone(), q.items[1].local_path.clone());
        q.mark_done(1);
        q.mark_done(2);
        q.set_requested_by(2, 0);
        let (id, _, _) = q.add(1, "new".into(), "new.mkv".into(), new.clone(), None);
        q.set_replaces(id, vec![old.clone(), by_hand, new.clone()]);
        assert!(q.take_replaced(id).is_empty(), "not finished yet");
        q.mark_done(id);
        assert!(q.take_replaced(id).is_empty(), "finished, but the file isn't there");
        std::fs::write(&new, b"x").expect("file");
        assert_eq!(q.take_replaced(id), vec![old]);
        assert_eq!(q.items.iter().map(|i| i.id).collect::<Vec<_>>(), vec![2, id]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn delete_and_concurrency() {
        let mut q = queue_with(&["a", "b"]);
        q.delete(1);
        assert_eq!(q.items.len(), 1);
        assert!(!q.cancel_flags.contains_key(&1));
        q.update_concurrent(5);
        assert_eq!(q.max_concurrent, 5);
        assert_eq!(q.semaphore.available_permits(), 5);
    }

    #[test]
    fn old_saved_items_without_requested_by_still_load() {
        let json = r#"{"id":7,"ftp_path":"/a","filename":"a.mkv","local_path":"/x/a.mkv","media_title":null,
            "status":"done","bytes_total":10,"bytes_done":10,"error":null,"added_at_ms":1,
            "started_at_ms":null,"completed_at_ms":null}"#;
        let item: DownloadItem = serde_json::from_str(json).expect("legacy item");
        assert_eq!(item.status, DownloadStatus::Done);
        assert_eq!(item.requested_by, None);
    }

    fn scratch_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("boxteam-dl-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    #[test]
    fn same_local_file_counts_as_already_queued() {
        let mut q = DownloadQueue::new(2);
        q.add(1, "/ftp/A/Show S01E01.mkv".into(), "Show S01E01.mkv".into(), "/dl/Show S01E01.mkv".into(), None);
        // The same file name in another FTP folder lands on the same local file.
        assert_eq!(q.find_active_for(1, "/ftp/B/Show S01E01.mkv", "/dl/Show S01E01.mkv"), Some(1));
        assert_eq!(q.find_active_for(1, "/ftp/B/Show S01E02.mkv", "/dl/Show S01E02.mkv"), None);
        q.mark_done(1);
        assert_eq!(q.find_active_for(1, "/ftp/B/Show S01E01.mkv", "/dl/Show S01E01.mkv"), None);
    }

    #[test]
    fn retrying_a_finished_download_replaces_the_file() {
        let mut q = queue_with(&["a", "b"]);
        q.mark_done(1);
        q.mark_error(2, "boom".into());
        let (again, _, _) = q.retry(1).expect("retry done");
        assert!(again.replace_existing, "a finished download is fetched again");
        let (failed, _, _) = q.retry(2).expect("retry error");
        assert!(!failed.replace_existing, "a failed one just resumes");
    }

    #[test]
    fn finished_downloads_whose_file_is_gone_or_wrong_become_failed() {
        let dir = scratch_dir("audit");
        let good = dir.join("good.mkv");
        let short = dir.join("short.mkv");
        std::fs::write(&good, vec![0u8; 10]).unwrap();
        std::fs::write(&short, vec![0u8; 4]).unwrap();
        let gone = dir.join("gone.mkv");

        let mut q = DownloadQueue::new(2);
        for path in [&good, &short, &gone] {
            let (id, _, _) = q.add(1, format!("/ftp/{}", path.display()), "x".into(), path.to_string_lossy().into(), None);
            q.items.iter_mut().find(|i| i.id == id).unwrap().bytes_total = 10;
            q.mark_done(id);
        }

        assert!(q.flag_broken_finished());
        assert_eq!(status(&q, 1), DownloadStatus::Done);
        assert_eq!(status(&q, 2), DownloadStatus::Error);
        assert!(q.items[1].error.as_deref().unwrap().contains("4 de 10"));
        assert_eq!(status(&q, 3), DownloadStatus::Error);
        assert!(q.items[2].error.as_deref().unwrap().contains("ya no está"));
        assert!(!q.flag_broken_finished(), "nothing left to flag");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn restore_counts_bytes_of_the_partial_file() {
        let dir = scratch_dir("restore");
        let local = dir.join("ep.mkv");
        std::fs::write(partial_path(&local.to_string_lossy()), vec![0u8; 7]).unwrap();
        let mut old = DownloadQueue::new(2);
        old.add(1, "/ftp/ep.mkv".into(), "ep.mkv".into(), local.to_string_lossy().into(), None);
        old.mark_started(1);
        let mut q = DownloadQueue::new(2);
        q.restore(old.items.clone());
        assert_eq!(q.items[0].bytes_done, 7);
        std::fs::remove_dir_all(&dir).ok();
    }
}
