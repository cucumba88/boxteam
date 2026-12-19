//! Trailers of a film or series: TMDB lists them, YouTube plays them.
//!
//! The caller gets at most one trailer per language, the app's language
//! first and English after it, so the UI only has to play the first one and
//! offer the other.

use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use crate::tmdb::WATCH_REGION;

const CACHE_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const CACHE_MAX_ENTRIES: usize = 1000;
const FALLBACK_LANGUAGE: &str = "en";

/// A trailer on YouTube.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Trailer {
    /// YouTube video id.
    pub key: String,
    pub name: String,
    /// ISO 639-1 language TMDB files the video under.
    pub language: String,
}

#[derive(Debug, Clone, Deserialize)]
struct RawVideo {
    key: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    site: String,
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    official: bool,
    #[serde(default)]
    published_at: String,
    iso_639_1: Option<String>,
    iso_3166_1: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawVideos {
    #[serde(default)]
    results: Vec<RawVideo>,
}

/// TMDB's path segment for a media type.
pub fn parse_media(raw: &str) -> Option<&'static str> {
    match raw {
        "movie" => Some("movie"),
        "tv" => Some("tv"),
        _ => None,
    }
}

/// The app's languages; anything else is refused.
pub fn parse_language(raw: &str) -> Option<&'static str> {
    match raw {
        "es" => Some("es"),
        "en" => Some("en"),
        _ => None,
    }
}

/// YouTube ids are 11 URL-safe characters. Anything else never reaches a URL.
pub fn is_video_key(key: &str) -> bool {
    key.len() == 11 && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Lower is better: full trailers (official first), then teasers. None for
/// clips, featurettes and the rest.
fn kind_rank(video: &RawVideo) -> Option<u8> {
    match (video.kind.as_str(), video.official) {
        ("Trailer", true) => Some(0),
        ("Trailer", false) => Some(1),
        ("Teaser", _) => Some(2),
        _ => None,
    }
}

/// The best trailer in one language. In Spanish, Spain's go before Latin
/// America's; then by kind, the newest first.
fn best_in(videos: &[RawVideo], language: &str) -> Option<Trailer> {
    videos
        .iter()
        .filter(|v| v.site == "YouTube" && is_video_key(&v.key))
        .filter(|v| v.iso_639_1.as_deref() == Some(language))
        .filter_map(|v| {
            let foreign = language == "es" && v.iso_3166_1.as_deref() != Some(WATCH_REGION);
            kind_rank(v).map(|kind| ((foreign, kind, Reverse(v.published_at.as_str())), v))
        })
        .min_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, v)| Trailer { key: v.key.clone(), name: v.name.clone(), language: language.to_string() })
}

fn pick(videos: &[RawVideo], language: &str) -> Vec<Trailer> {
    let mut languages = vec![language];
    if language != FALLBACK_LANGUAGE {
        languages.push(FALLBACK_LANGUAGE);
    }
    languages.into_iter().filter_map(|l| best_in(videos, l)).collect()
}

type CacheMap = HashMap<(&'static str, i64), (Instant, Vec<RawVideo>)>;
static CACHE: LazyLock<Mutex<CacheMap>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Trailers of a title, best language first; empty when there are none.
/// Errors never carry the api key.
pub async fn fetch(
    api_key: &str,
    media: &'static str,
    tmdb_id: i64,
    language: &str,
) -> Result<Vec<Trailer>, String> {
    if api_key.trim().is_empty() {
        return Ok(Vec::new());
    }
    if let Ok(cache) = CACHE.lock() {
        if let Some((at, videos)) = cache.get(&(media, tmdb_id)) {
            if at.elapsed() < CACHE_TTL {
                return Ok(pick(videos, language));
            }
        }
    }
    let url = format!(
        "https://api.themoviedb.org/3/{media}/{tmdb_id}/videos?include_video_language=es,en&api_key={api_key}"
    );
    let raw: RawVideos = crate::tmdb::fetch_json_with_retry(&url, "videos").await.map_err(|e| {
        eprintln!("[trailers] {}", e.replace(api_key, "***"));
        "No se han podido buscar los tráilers en TMDB.".to_string()
    })?;
    let found = pick(&raw.results, language);
    if let Ok(mut cache) = CACHE.lock() {
        if cache.len() >= CACHE_MAX_ENTRIES {
            cache.clear();
        }
        cache.insert((media, tmdb_id), (Instant::now(), raw.results));
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video(key: &str, lang: &str, region: &str, kind: &str, official: bool, date: &str) -> RawVideo {
        RawVideo {
            key: format!("{key:_<11}"),
            name: key.to_string(),
            site: "YouTube".into(),
            kind: kind.into(),
            official,
            published_at: date.into(),
            iso_639_1: Some(lang.into()),
            iso_3166_1: Some(region.into()),
        }
    }

    fn names(videos: &[RawVideo], language: &str) -> Vec<String> {
        pick(videos, language).into_iter().map(|t| t.name).collect()
    }

    #[test]
    fn app_language_first_then_english() {
        let videos = [
            video("en", "en", "US", "Trailer", true, "2026-02-01"),
            video("es", "es", "ES", "Trailer", true, "2026-01-01"),
        ];
        assert_eq!(names(&videos, "es"), ["es", "en"]);
        assert_eq!(names(&videos, "en"), ["en"]);
        assert_eq!(names(&videos[..1], "es"), ["en"]);
        assert!(names(&[], "es").is_empty());
    }

    #[test]
    fn spain_before_latin_america() {
        let videos = [
            video("mx", "es", "MX", "Trailer", true, "2026-03-01"),
            video("es", "es", "ES", "Teaser", false, "2026-01-01"),
        ];
        assert_eq!(names(&videos, "es"), ["es"]);
        assert_eq!(names(&videos[..1], "es"), ["mx"]);
    }

    #[test]
    fn official_trailer_then_unofficial_then_teaser_newest_first() {
        let videos = [
            video("teaser", "en", "US", "Teaser", true, "2026-09-01"),
            video("fan", "en", "US", "Trailer", false, "2026-08-01"),
            video("old", "en", "US", "Trailer", true, "2026-01-01"),
            video("new", "en", "US", "Trailer", true, "2026-02-01"),
        ];
        assert_eq!(names(&videos, "en"), ["new"]);
        assert_eq!(names(&videos[..2], "en"), ["fan"]);
        assert_eq!(names(&videos[..1], "en"), ["teaser"]);
    }

    #[test]
    fn ignores_other_sites_kinds_and_malformed_keys() {
        let mut vimeo = video("vimeo", "en", "US", "Trailer", true, "");
        vimeo.site = "Vimeo".into();
        let mut bad = video("bad", "en", "US", "Trailer", true, "");
        bad.key = "\"><script>".into();
        let clip = video("clip", "en", "US", "Clip", true, "");
        assert!(names(&[vimeo, bad, clip], "en").is_empty());
    }

    #[test]
    fn video_keys() {
        assert!(is_video_key("aqz-KE-bpKQ"));
        assert!(!is_video_key("aqz-KE-bpK"));
        assert!(!is_video_key("aqz/KE-bpKQ"));
        assert!(!is_video_key("añz-KE-bpK"));
    }
}
