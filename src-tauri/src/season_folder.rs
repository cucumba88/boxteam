//! Season folders on the FTP: finding the folder a show's season already has,
//! so a new episode goes into it (renamed to the standard name) instead of
//! a second folder next to it.
//!
//! Series are stored flat, one folder per season inside a category folder:
//! `/Series HD 1080p/Temporadas en emisión/Show (2023) S03 WEB-DL 1080p {tmdb-103540}/`.
//! Older folders were named by hand ("Show (2023) S03 WEB DL 1080p") and have
//! no id tag, so they are matched by title, year and season too.

use regex::Regex;
use std::sync::LazyLock;

/// "S03" / "S3" as a whole word (not the "S03" of "S03E01").
static SEASON_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\bS(\d{1,3})\b").expect("valid season regex"));

/// "(2023)" anywhere in the name.
static YEAR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\(((?:19|20)\d{2})\)").expect("valid year regex"));

/// Lower-case letters and digits of a title, single-spaced, accents folded
/// ("Stick - Cracks del Golf" → "stick cracks del golf"). Combining marks of
/// decomposed (NFD) names are not alphanumeric, so they drop out too.
pub fn normalize_title(s: &str) -> String {
    let folded = crate::parser::fold_accents(s).to_lowercase();
    let mut out = String::with_capacity(folded.len());
    let mut space = false;
    for c in folded.chars() {
        if c.is_alphanumeric() {
            if space && !out.is_empty() {
                out.push(' ');
            }
            out.push(c);
            space = false;
        } else if c.is_whitespace() || matches!(c, '-' | '.' | '_' | ',' | ':' | ';' | '/') {
            // Spaces and separators split words. Anything else (an apostrophe,
            // a combining accent) is dropped: "Grey's" → "greys".
            space = true;
        }
    }
    out
}

/// What a season folder's name says about itself.
#[derive(Debug, Clone, PartialEq)]
pub struct SeasonFolder {
    pub title: String,
    pub year: Option<u32>,
    pub season: u32,
    pub tmdb_id: Option<i64>,
}

/// Read a season folder name. None when it names no season ("S03").
pub fn parse_season_folder(name: &str) -> Option<SeasonFolder> {
    let (tmdb_id, _) = crate::parser::id_tags(name);
    let m = SEASON_RE.captures(name)?;
    let season: u32 = m[1].parse().ok()?;
    let season_start = m.get(0)?.start();
    let before = &name[..season_start];
    let year = YEAR_RE
        .captures(before)
        .and_then(|c| c[1].parse().ok());
    let title_part = match YEAR_RE.find(before) {
        Some(y) => &before[..y.start()],
        None => before,
    };
    let title = normalize_title(title_part);
    if title.is_empty() {
        return None;
    }
    Some(SeasonFolder { title, year, season, tmdb_id })
}

/// The folder among `dirs` that holds `season` of the show, if any.
///
/// A folder tagged with this show's TMDB id and season wins. Otherwise the
/// folder's title must equal the show's (accents, case and punctuation
/// aside), and its year, when it has one, must match. A folder tagged with a
/// different TMDB id is never picked: it is another show of the same name.
pub fn find_season_folder(
    dirs: &[String],
    title: &str,
    year: Option<u32>,
    season: u32,
    tmdb_id: Option<i64>,
) -> Option<String> {
    let want = normalize_title(title);
    let mut by_title: Option<&String> = None;
    for dir in dirs {
        let Some(f) = parse_season_folder(dir) else { continue };
        if f.season != season {
            continue;
        }
        match (tmdb_id, f.tmdb_id) {
            (Some(a), Some(b)) if a == b => return Some(dir.clone()),
            (Some(_), Some(_)) => continue,
            _ => {}
        }
        if want.is_empty() || f.title != want {
            continue;
        }
        if let (Some(a), Some(b)) = (year, f.year) {
            if a != b {
                continue;
            }
        }
        if by_title.is_none() {
            by_title = Some(dir);
        }
    }
    by_title.cloned()
}

/// A folder name is one path segment: no separators, no "." / "..", nothing
/// FTP or Windows clients reject.
pub fn validate_folder_name(name: &str) -> Result<(), String> {
    let n = name.trim();
    if n.is_empty() || n == "." || n == ".." {
        return Err("Nombre de carpeta vacío.".into());
    }
    if n != name {
        return Err("El nombre de carpeta no puede empezar ni acabar en espacio.".into());
    }
    if name.chars().any(|c| matches!(c, '/' | '\\' | '\r' | '\n' | '\0')) {
        return Err(format!("Nombre de carpeta no válido: {name}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dirs(names: &[&str]) -> Vec<String> {
        names.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_hand_named_and_standard_folders() {
        assert_eq!(
            parse_season_folder("Percy Jackson y los dioses del Olimpo (2023) S03 WEB DL 1080p"),
            Some(SeasonFolder {
                title: "percy jackson y los dioses del olimpo".into(),
                year: Some(2023),
                season: 3,
                tmdb_id: None,
            })
        );
        assert_eq!(
            parse_season_folder("Tulsa King (2022) S04 WEB-DL 1080p {tmdb-153312}"),
            Some(SeasonFolder {
                title: "tulsa king".into(),
                year: Some(2022),
                season: 4,
                tmdb_id: Some(153312),
            })
        );
        // No year, one-digit season.
        let f = parse_season_folder("Scrubs S2 WEB-DL 1080p").unwrap();
        assert_eq!((f.title.as_str(), f.year, f.season), ("scrubs", None, 2));
        // No season → not a season folder.
        assert_eq!(parse_season_folder("Percy Jackson (2023)"), None);
        // "S01E01" is an episode, not a season folder.
        assert_eq!(parse_season_folder("Show (2020) S01E01 WEB-DL"), None);
    }

    #[test]
    fn finds_old_folder_by_title_year_and_season() {
        let d = dirs(&[
            "Percy Jackson y los dioses del Olimpo (2023) S02 WEB DL 1080p",
            "Percy Jackson y los dioses del Olimpo (2023) S03 WEB DL 1080p",
            "The Paper (2025) S02 WEB DL 1080p",
        ]);
        assert_eq!(
            find_season_folder(&d, "Percy Jackson y los dioses del Olimpo", Some(2023), 3, Some(103540)),
            Some("Percy Jackson y los dioses del Olimpo (2023) S03 WEB DL 1080p".into())
        );
        assert_eq!(find_season_folder(&d, "Percy Jackson y los dioses del Olimpo", Some(2023), 4, None), None);
    }

    #[test]
    fn accents_case_and_punctuation_do_not_matter() {
        let d = dirs(&["El instituto (2025) S02 WEB DL 1080p", "Stick - Cracks Del Golf (2025) S02 WEB-DL 1080p"]);
        assert_eq!(
            find_season_folder(&d, "El Instituto", Some(2025), 2, None),
            Some("El instituto (2025) S02 WEB DL 1080p".into())
        );
        assert_eq!(
            find_season_folder(&d, "Stick: Cracks del golf", Some(2025), 2, None),
            Some("Stick - Cracks Del Golf (2025) S02 WEB-DL 1080p".into())
        );
        // Decomposed accents (macOS / some FTP servers).
        let nfd = dirs(&["Temporada de la Emisio\u{301}n (2024) S01 WEB-DL 1080p"]);
        assert!(find_season_folder(&nfd, "Temporada de la Emisión", Some(2024), 1, None).is_some());
    }

    #[test]
    fn tmdb_tag_wins_and_other_tags_are_never_matched() {
        let d = dirs(&[
            "Dexter Resurrection (2025) S02 WEB DL 1080p",
            "Dexter - Resurrection (2025) S02 WEB-DL 1080p {tmdb-259909}",
        ]);
        assert_eq!(
            find_season_folder(&d, "Dexter: Resurrection", Some(2025), 2, Some(259909)),
            Some("Dexter - Resurrection (2025) S02 WEB-DL 1080p {tmdb-259909}".into())
        );
        // Same title, other show (different id): not this one.
        let other = dirs(&["The Office (2005) S02 WEB-DL 1080p {tmdb-2316}"]);
        assert_eq!(find_season_folder(&other, "The Office", Some(2005), 2, Some(9999)), None);
    }

    #[test]
    fn year_mismatch_is_another_show() {
        let d = dirs(&["Scrubs (2001) S02 WEB-DL 1080p"]);
        assert_eq!(find_season_folder(&d, "Scrubs", Some(2026), 2, None), None);
        // A folder without year still matches by title.
        let d = dirs(&["Scrubs S02 WEB-DL 1080p"]);
        assert!(find_season_folder(&d, "Scrubs", Some(2026), 2, None).is_some());
    }

    #[test]
    fn folder_names_are_one_segment() {
        assert!(validate_folder_name("Show (2020) S01 WEB-DL 1080p {tmdb-1}").is_ok());
        for bad in ["", "..", "a/b", "a\\b", " x", "x\n"] {
            assert!(validate_folder_name(bad).is_err(), "{bad:?}");
        }
    }
}
