//! Copies of a film or episode that another program put in the same folders.
//!
//! The auto-download knows what BoxTeam fetched, but a library is often shared
//! with a torrent client or another downloader that names its folders its own
//! way. Before fetching something new, look for it on disk: finished, or still
//! on its way.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::season_folder::normalize_title;

/// Folders where downloaders keep what they have not finished.
const INCOMING_DIRS: &[&str] = &["incomplete", ".incomplete", "incompleto", "incoming"];
const PARTIAL_EXTS: &[&str] = &["part", "!qb", "!ut", "crdownload"];
const VIDEO_EXTS: &[&str] = &["mkv", "mp4", "avi", "m4v", "mov", "m2ts", "ts", "wmv", "iso"];
/// An unfinished file nobody has written to for this long is a leftover.
const STALLED_AFTER: Duration = Duration::from_secs(24 * 3600);
/// Show folder → season folder → release folder → file.
const MAX_DEPTH: usize = 4;

/// The film (`episode` empty) or episode to look for.
#[derive(Debug, Clone, Default)]
pub struct Wanted {
    pub titles: Vec<String>,
    pub year: Option<i64>,
    pub imdb_id: Option<String>,
    pub tmdb_id: Option<i64>,
    /// Season and episode.
    pub episode: Option<(i64, i64)>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Found {
    Complete(PathBuf),
    /// Another program is still fetching it.
    Arriving(PathBuf),
}

/// Looks for `wanted` under `roots` (the folders where this kind of title is
/// saved) and in the unfinished-downloads folders of `base`. `own` holds the
/// files BoxTeam itself is in charge of, which are not somebody else's copy.
/// A finished copy wins over one on its way.
pub fn find(roots: &[PathBuf], base: &Path, wanted: &Wanted, own: &HashSet<PathBuf>) -> Option<Found> {
    let mut arriving = None;
    for root in roots {
        for entry in title_entries(root) {
            if !entry_is_title(&entry, wanted) {
                continue;
            }
            let mut files = Vec::new();
            collect_files(&entry, MAX_DEPTH, &mut files);
            for file in files {
                if own.contains(&file) {
                    continue;
                }
                let Some((name, partial)) = video_name(&file) else { continue };
                if !is_wanted_file(&file, &name, wanted) {
                    continue;
                }
                if !partial {
                    return Some(Found::Complete(file));
                }
                if recently_written(&file) {
                    arriving.get_or_insert(Found::Arriving(file));
                }
            }
        }
    }
    arriving.or_else(|| {
        incoming_dirs(base)
            .iter()
            .flat_map(|dir| children(dir))
            .find(|e| !own.contains(e) && release_is_wanted(e, wanted) && recently_written(e))
            .map(Found::Arriving)
    })
}

fn children(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir)
        .map(|entries| entries.flatten().map(|e| e.path()).collect())
        .unwrap_or_default()
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// What hangs from a library folder, looking inside the alphabetical ones
/// ("A", "0-9", "#").
fn title_entries(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for entry in children(root) {
        let name = file_name(&entry);
        if (name.chars().count() == 1 || name == "0-9") && entry.is_dir() {
            out.extend(children(&entry));
        } else {
            out.push(entry);
        }
    }
    out
}

fn collect_files(path: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if path.is_dir() {
        if depth > 0 {
            for child in children(path) {
                collect_files(&child, depth - 1, out);
            }
        }
    } else {
        out.push(path.to_path_buf());
    }
}

/// The name of a video without its unfinished-file ending, and whether it had
/// one. `None` for anything that is not the film or episode itself.
fn video_name(path: &Path) -> Option<(String, bool)> {
    let full = file_name(path);
    let (name, partial) = match full.rsplit_once('.') {
        Some((stem, ext)) if PARTIAL_EXTS.contains(&ext.to_ascii_lowercase().as_str()) => (stem.to_string(), true),
        _ => (full.clone(), false),
    };
    let (stem, ext) = name.rsplit_once('.')?;
    if !VIDEO_EXTS.contains(&ext.to_ascii_lowercase().as_str()) {
        return None;
    }
    let extra = normalize_title(stem);
    let is_extra = extra.split(' ').any(|w| matches!(w, "sample" | "trailer" | "featurette"));
    (!is_extra).then_some((name, partial))
}

/// "Primetime (2026) {imdb-tt34206385}" → "Primetime", 2026.
fn folder_title(name: &str) -> (String, Option<i64>) {
    let cut = name.find(['{', '[']).unwrap_or(name.len());
    let name = &name[..cut];
    if let Some(open) = name.rfind('(') {
        let year = name[open + 1..].split(')').next().and_then(|y| y.trim().parse::<i64>().ok());
        if let Some(year) = year.filter(|y| (1880..2200).contains(y)) {
            return (name[..open].to_string(), Some(year));
        }
    }
    (name.to_string(), None)
}

fn same_title(title: &str, wanted: &Wanted) -> bool {
    let title = normalize_title(title);
    !title.is_empty() && wanted.titles.iter().any(|t| normalize_title(t) == title)
}

fn years_agree(year: Option<i64>, wanted: &Wanted) -> bool {
    match (year, wanted.year) {
        (Some(a), Some(b)) => (a - b).abs() <= 1,
        _ => true,
    }
}

/// `Some` when the name carries an id the title also has: it decides alone.
fn ids_agree(name: &str, wanted: &Wanted) -> Option<bool> {
    let parsed = crate::parser::parse_media_path("", name);
    if let (Some(a), Some(b)) = (parsed.imdb_id.as_deref(), wanted.imdb_id.as_deref()) {
        return Some(a.eq_ignore_ascii_case(b));
    }
    if let (Some(a), Some(b)) = (parsed.tmdb_id, wanted.tmdb_id) {
        return Some(a == b);
    }
    None
}

fn entry_is_title(entry: &Path, wanted: &Wanted) -> bool {
    let name = file_name(entry);
    if let Some(same) = ids_agree(&name, wanted) {
        return same;
    }
    let (title, year) = folder_title(&name);
    if same_title(&title, wanted) && years_agree(year, wanted) {
        return true;
    }
    // Named like a release: "Primetime.2026.1080p.WEB-DL".
    let parsed = crate::parser::parse_media_path("", &name);
    same_title(&parsed.title, wanted) && years_agree(parsed.year.map(i64::from), wanted)
}

/// Whether a file inside the title's folder is the film, or the episode.
fn is_wanted_file(path: &Path, name: &str, wanted: &Wanted) -> bool {
    let Some((season, episode)) = wanted.episode else { return true };
    let parsed = crate::parser::parse_media_path(&path.to_string_lossy(), name);
    let Some(first) = parsed.episode.map(i64::from) else { return false };
    let last = parsed.episode_end.map(i64::from).unwrap_or(first).max(first);
    parsed.season.map(i64::from) == Some(season) && (first..=last).contains(&episode)
}

/// Whether something in an unfinished-downloads folder will be `wanted`. Its
/// name is the release's, often with the episode's subtitle after the title.
fn release_is_wanted(entry: &Path, wanted: &Wanted) -> bool {
    let name = file_name(entry);
    let name = video_name(entry).map_or(name, |(n, _)| n);
    let parsed = crate::parser::parse_media_path("", &name);
    let year = parsed.year.map(i64::from);
    let Some((season, episode)) = wanted.episode else {
        return parsed.season.is_none()
            && ids_agree(&name, wanted).unwrap_or_else(|| same_title(&parsed.title, wanted) && years_agree(year, wanted));
    };
    if parsed.season.map(i64::from) != Some(season) {
        return false;
    }
    // No episode: the whole season.
    if let Some(first) = parsed.episode.map(i64::from) {
        let last = parsed.episode_end.map(i64::from).unwrap_or(first).max(first);
        if !(first..=last).contains(&episode) {
            return false;
        }
    }
    ids_agree(&name, wanted).unwrap_or_else(|| {
        let title = normalize_title(&parsed.title);
        wanted.titles.iter().map(|t| normalize_title(t)).any(|t| {
            !t.is_empty() && (title == t || title.strip_prefix(&t).is_some_and(|rest| rest.starts_with(' ')))
        })
    })
}

/// "incomplete" and the like, in the download folder or one level down.
fn incoming_dirs(base: &Path) -> Vec<PathBuf> {
    let is_incoming = |p: &PathBuf| INCOMING_DIRS.contains(&file_name(p).to_ascii_lowercase().as_str()) && p.is_dir();
    let top = children(base);
    let mut out: Vec<PathBuf> = top.iter().filter(|p| is_incoming(p)).cloned().collect();
    for dir in &top {
        out.extend(INCOMING_DIRS.iter().map(|name| dir.join(name)).filter(|p| p.is_dir()));
    }
    out
}

fn recently_written(path: &Path) -> bool {
    let mut files = Vec::new();
    collect_files(path, MAX_DEPTH, &mut files);
    files.iter().any(|f| {
        std::fs::metadata(f)
            .and_then(|m| m.modified())
            .is_ok_and(|at| SystemTime::now().duration_since(at).map_or(true, |age| age < STALLED_AFTER))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Tmp(PathBuf);
    impl Tmp {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("boxteam-copies-{name}-{}", std::process::id()));
            std::fs::remove_dir_all(&dir).ok();
            std::fs::create_dir_all(&dir).expect("dir");
            Tmp(dir)
        }
        fn put(&self, path: &str) -> PathBuf {
            let p = self.0.join(path);
            std::fs::create_dir_all(p.parent().expect("parent")).expect("dirs");
            std::fs::write(&p, b"x").expect("file");
            p
        }
        fn find(&self, w: &Wanted) -> Option<Found> {
            self.find_except(w, &HashSet::new())
        }
        fn find_except(&self, w: &Wanted, own: &HashSet<PathBuf>) -> Option<Found> {
            find(&[self.0.join("Movies"), self.0.join("TV")], &self.0, w, own)
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }

    fn film(title: &str, year: i64) -> Wanted {
        Wanted { titles: vec![title.into()], year: Some(year), ..Wanted::default() }
    }
    fn episode(title: &str, year: i64, s: i64, e: i64) -> Wanted {
        Wanted { episode: Some((s, e)), ..film(title, year) }
    }

    #[test]
    fn a_film_in_a_folder_named_by_another_program() {
        let t = Tmp::new("film");
        let p = t.put("Movies/Primetime (2026) {imdb-tt34206385} [imdbid=tt34206385]/Primetime.2026.1080p.WEB-DL.mkv");
        assert_eq!(t.find(&film("Primetime", 2026)), Some(Found::Complete(p.clone())));
        assert_eq!(t.find(&film("Primetime", 2011)), None, "another film with that title");
        // The id decides: another language's title is the same film…
        let mut other = film("Hora punta", 2026);
        assert_eq!(t.find(&other), None);
        other.imdb_id = Some("tt34206385".into());
        assert_eq!(t.find(&other), Some(Found::Complete(p)));
        // …and the same title with another id is not.
        let mut twin = film("Primetime", 2026);
        twin.imdb_id = Some("tt0000001".into());
        assert_eq!(t.find(&twin), None);
    }

    #[test]
    fn alphabetical_folders_loose_files_and_accents() {
        let t = Tmp::new("alpha");
        t.put("Movies/E/El señor de la guerra (2005)/a.mkv");
        t.put("Movies/Gremlins (1984).mkv");
        assert!(t.find(&film("El Senor de la Guerra", 2005)).is_some());
        assert!(t.find(&film("Gremlins", 1984)).is_some());
        assert_eq!(t.find(&film("Gremlins 2", 1990)), None);
    }

    #[test]
    fn a_folder_without_the_film_is_not_a_copy() {
        let t = Tmp::new("empty");
        t.put("Movies/Primetime (2026)/poster.jpg");
        t.put("Movies/Primetime (2026)/Primetime-trailer.mkv");
        assert_eq!(t.find(&film("Primetime", 2026)), None);
    }

    #[test]
    fn only_the_episode_that_is_there() {
        let t = Tmp::new("tv");
        t.put("TV/Harry Potter (2026)/Season 1 {imdb-tt13918446}/Harry.Potter.y.la.piedra.filosofal.S01E01.1080p.mkv");
        assert!(t.find(&episode("Harry Potter", 2026, 1, 1)).is_some());
        assert_eq!(t.find(&episode("Harry Potter", 2026, 1, 2)), None);
        assert_eq!(t.find(&episode("Harry Potter", 2026, 2, 1)), None);
    }

    #[test]
    fn what_a_torrent_client_is_fetching() {
        let t = Tmp::new("incoming");
        t.put("downloads/incomplete/Harry.Potter.y.la.piedra.filosofal.S01E03.2160p.AMZN.WEB-DL.mkv.part");
        t.put("downloads/incomplete/Primetime.2026.2160p.WEB-DL/Primetime.2026.2160p.WEB-DL.mkv.part");
        assert!(matches!(t.find(&episode("Harry Potter", 2026, 1, 3)), Some(Found::Arriving(_))));
        assert_eq!(t.find(&episode("Harry Potter", 2026, 1, 4)), None);
        assert!(matches!(t.find(&film("Primetime", 2026)), Some(Found::Arriving(_))));
        assert_eq!(t.find(&film("Harry Potter", 2026)), None);
    }

    #[test]
    fn a_stalled_leftover_does_not_block_for_ever() {
        let t = Tmp::new("stalled");
        let p = t.put("Movies/Primetime (2026)/Primetime.2026.mkv.part");
        assert!(matches!(t.find(&film("Primetime", 2026)), Some(Found::Arriving(_))));
        let old = SystemTime::now() - Duration::from_secs(48 * 3600);
        std::fs::File::options().write(true).open(&p).expect("open").set_modified(old).expect("mtime");
        assert_eq!(t.find(&film("Primetime", 2026)), None);
    }

    #[test]
    fn own_files_are_not_somebody_elses() {
        let t = Tmp::new("own");
        let p = t.put("Movies/P/Primetime (2026)/Primetime (2026).mkv.part");
        assert_eq!(t.find_except(&film("Primetime", 2026), &HashSet::from([p])), None);
    }
}
