//! "Descubrir" page: TMDB lists (trending, upcoming, what each streaming
//! platform offers) trimmed to what a poster row needs.
//!
//! Every list is cached in memory for `CACHE_TTL`: the page asks for a dozen
//! rows at once and the web GUI may serve several people, but TMDB lists only
//! change a few times a day.

use chrono::{Duration as ChronoDuration, NaiveDate};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use crate::tmdb::WATCH_REGION;

const CACHE_TTL: Duration = Duration::from_secs(30 * 60);
/// Plenty for every row of both media types; past it the oldest entry goes.
const CACHE_MAX_ENTRIES: usize = 64;
/// How far ahead "Próximos estrenos" looks.
const UPCOMING_DAYS: i64 = 120;
const LANGUAGE: &str = "es-ES";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DiscoverKind {
    TrendingDay,
    TrendingWeek,
    Upcoming,
    Popular,
    TopRated,
    Provider(i64),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiscoverMedia {
    Movie,
    Tv,
}

impl DiscoverMedia {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "movie" => Some(Self::Movie),
            "tv" => Some(Self::Tv),
            _ => None,
        }
    }
    fn path(self) -> &'static str {
        match self {
            Self::Movie => "movie",
            Self::Tv => "tv",
        }
    }
}

impl DiscoverKind {
    /// `provider` is only read for `kind == "provider"`, where it must be a
    /// positive TMDB watch-provider id.
    pub fn parse(kind: &str, provider: Option<i64>) -> Option<Self> {
        match kind {
            "trending_day" => Some(Self::TrendingDay),
            "trending_week" => Some(Self::TrendingWeek),
            "upcoming" => Some(Self::Upcoming),
            "popular" => Some(Self::Popular),
            "top_rated" => Some(Self::TopRated),
            "provider" => provider.filter(|id| *id > 0).map(Self::Provider),
            _ => None,
        }
    }
}

/// One title of a row, movie or series alike.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DiscoverItem {
    pub id: i64,
    pub media_type: String,
    pub title: String,
    pub original_title: Option<String>,
    /// Release date (movie) or first air date (series), `YYYY-MM-DD`.
    pub release_date: Option<String>,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub vote_average: Option<f64>,
    pub overview: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawItem {
    id: i64,
    title: Option<String>,
    name: Option<String>,
    original_title: Option<String>,
    original_name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    poster_path: Option<String>,
    backdrop_path: Option<String>,
    vote_average: Option<f64>,
    overview: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawPage {
    #[serde(default)]
    results: Vec<RawItem>,
}

fn non_empty(s: Option<String>) -> Option<String> {
    s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn to_item(raw: RawItem, media: DiscoverMedia) -> Option<DiscoverItem> {
    let title = non_empty(raw.title.or(raw.name))?;
    let original = non_empty(raw.original_title.or(raw.original_name)).filter(|o| *o != title);
    Some(DiscoverItem {
        id: raw.id,
        media_type: media.path().to_string(),
        title,
        original_title: original,
        release_date: non_empty(raw.release_date.or(raw.first_air_date)),
        poster_path: non_empty(raw.poster_path),
        backdrop_path: non_empty(raw.backdrop_path),
        vote_average: raw.vote_average.filter(|v| *v > 0.0),
        overview: non_empty(raw.overview),
    })
}

/// The TMDB path and query (without the api key) for one row.
pub fn list_path(kind: &DiscoverKind, media: DiscoverMedia, today: NaiveDate) -> String {
    let m = media.path();
    let common = format!("language={LANGUAGE}&include_adult=false");
    match kind {
        DiscoverKind::TrendingDay => format!("/trending/{m}/day?{common}"),
        DiscoverKind::TrendingWeek => format!("/trending/{m}/week?{common}"),
        DiscoverKind::Popular => {
            format!("/{m}/popular?{common}&region={WATCH_REGION}")
        }
        DiscoverKind::TopRated => {
            format!("/{m}/top_rated?{common}&region={WATCH_REGION}")
        }
        DiscoverKind::Upcoming => {
            let from = today.format("%Y-%m-%d");
            let to = (today + ChronoDuration::days(UPCOMING_DAYS)).format("%Y-%m-%d");
            match media {
                // Theatrical (3) or limited (2) releases in Spain.
                DiscoverMedia::Movie => format!(
                    "/discover/movie?{common}&region={WATCH_REGION}&with_release_type=2%7C3\
                     &release_date.gte={from}&release_date.lte={to}&sort_by=popularity.desc"
                ),
                DiscoverMedia::Tv => format!(
                    "/discover/tv?{common}&first_air_date.gte={from}&first_air_date.lte={to}\
                     &sort_by=popularity.desc"
                ),
            }
        }
        DiscoverKind::Provider(id) => format!(
            "/discover/{m}?{common}&watch_region={WATCH_REGION}&with_watch_providers={id}\
             &with_watch_monetization_types=flatrate&sort_by=popularity.desc"
        ),
    }
}

type CacheMap = HashMap<String, (Instant, Vec<DiscoverItem>)>;
static CACHE: LazyLock<Mutex<CacheMap>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn cached(key: &str) -> Option<Vec<DiscoverItem>> {
    let cache = CACHE.lock().ok()?;
    cache
        .get(key)
        .filter(|(at, _)| at.elapsed() < CACHE_TTL)
        .map(|(_, items)| items.clone())
}

fn store(key: String, items: &[DiscoverItem]) {
    let Ok(mut cache) = CACHE.lock() else { return };
    cache.retain(|_, (at, _)| at.elapsed() < CACHE_TTL);
    if cache.len() >= CACHE_MAX_ENTRIES {
        if let Some(oldest) = cache.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| k.clone()) {
            cache.remove(&oldest);
        }
    }
    cache.insert(key, (Instant::now(), items.to_vec()));
}

/// One row of the Descubrir page. Errors never carry the api key.
pub async fn fetch_list(
    api_key: &str,
    kind: &DiscoverKind,
    media: DiscoverMedia,
) -> Result<Vec<DiscoverItem>, String> {
    if api_key.trim().is_empty() {
        return Err("Falta la clave de TMDB: añádela en Ajustes.".to_string());
    }
    let today = chrono::Local::now().date_naive();
    let path = list_path(kind, media, today);
    if let Some(items) = cached(&path) {
        return Ok(items);
    }
    let url = format!("https://api.themoviedb.org/3{path}&api_key={api_key}");
    let page: RawPage = crate::tmdb::fetch_json_with_retry(&url, "discover list")
        .await
        .map_err(|e| {
            let safe = e.replace(api_key, "***");
            eprintln!("[discover] {safe}");
            "No se ha podido cargar esta lista de TMDB.".to_string()
        })?;
    let items: Vec<DiscoverItem> = page
        .results
        .into_iter()
        .filter_map(|raw| to_item(raw, media))
        .collect();
    store(path, &items);
    Ok(items)
}

/// A streaming platform as TMDB lists it for `WATCH_REGION`, with its logo.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DiscoverProvider {
    pub provider_id: i64,
    pub provider_name: String,
    pub logo_path: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawProviders {
    #[serde(default)]
    results: Vec<DiscoverProvider>,
}

static PROVIDERS: LazyLock<Mutex<Option<(Instant, Vec<DiscoverProvider>)>>> =
    LazyLock::new(|| Mutex::new(None));
/// Platform names and logos hardly ever change.
const PROVIDERS_TTL: Duration = Duration::from_secs(24 * 60 * 60);

/// Movie and TV streaming platforms of `WATCH_REGION`, merged by id, for
/// the row headers (TMDB's own logos). Errors never carry the api key.
pub async fn fetch_providers(api_key: &str) -> Result<Vec<DiscoverProvider>, String> {
    if api_key.trim().is_empty() {
        return Err("Falta la clave de TMDB: añádela en Ajustes.".to_string());
    }
    if let Ok(cache) = PROVIDERS.lock() {
        if let Some((at, list)) = cache.as_ref() {
            if at.elapsed() < PROVIDERS_TTL {
                return Ok(list.clone());
            }
        }
    }
    let mut merged: Vec<DiscoverProvider> = Vec::new();
    for media in ["movie", "tv"] {
        let url = format!(
            "https://api.themoviedb.org/3/watch/providers/{media}?language={LANGUAGE}&watch_region={WATCH_REGION}&api_key={api_key}"
        );
        let page: RawProviders = crate::tmdb::fetch_json_with_retry(&url, "watch provider list")
            .await
            .map_err(|e| {
                eprintln!("[discover] {}", e.replace(api_key, "***"));
                "No se han podido cargar las plataformas de TMDB.".to_string()
            })?;
        for p in page.results {
            if !merged.iter().any(|m| m.provider_id == p.provider_id) {
                merged.push(p);
            }
        }
    }
    if let Ok(mut cache) = PROVIDERS.lock() {
        *cache = Some((Instant::now(), merged.clone()));
    }
    Ok(merged)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 11).unwrap()
    }

    #[test]
    fn parses_only_known_kinds_and_media() {
        assert_eq!(DiscoverKind::parse("trending_day", None), Some(DiscoverKind::TrendingDay));
        assert_eq!(DiscoverKind::parse("provider", Some(8)), Some(DiscoverKind::Provider(8)));
        assert_eq!(DiscoverKind::parse("provider", None), None);
        assert_eq!(DiscoverKind::parse("provider", Some(0)), None);
        assert_eq!(DiscoverKind::parse("../movie", None), None);
        assert_eq!(DiscoverMedia::parse("tv"), Some(DiscoverMedia::Tv));
        assert_eq!(DiscoverMedia::parse("person"), None);
    }

    #[test]
    fn builds_trending_and_provider_paths() {
        assert_eq!(
            list_path(&DiscoverKind::TrendingWeek, DiscoverMedia::Tv, day()),
            "/trending/tv/week?language=es-ES&include_adult=false"
        );
        let netflix = list_path(&DiscoverKind::Provider(8), DiscoverMedia::Movie, day());
        assert!(netflix.starts_with("/discover/movie?"));
        assert!(netflix.contains("watch_region=ES"));
        assert!(netflix.contains("with_watch_providers=8"));
        assert!(netflix.contains("with_watch_monetization_types=flatrate"));
    }

    #[test]
    fn upcoming_looks_ahead_from_today() {
        let movie = list_path(&DiscoverKind::Upcoming, DiscoverMedia::Movie, day());
        assert!(movie.contains("release_date.gte=2026-12-11"));
        assert!(movie.contains("release_date.lte=2027-04-10"));
        assert!(movie.contains("region=ES"));
        let tv = list_path(&DiscoverKind::Upcoming, DiscoverMedia::Tv, day());
        assert!(tv.contains("first_air_date.gte=2026-12-11"));
    }

    #[test]
    fn maps_movies_and_series_to_one_shape() {
        let raw: RawPage = serde_json::from_str(
            r#"{"results":[
                {"id":1,"title":"Película","original_title":"Movie","release_date":"2026-01-02","poster_path":"/p.jpg","vote_average":7.5},
                {"id":2,"name":"Serie","original_name":"Serie","first_air_date":"","vote_average":0},
                {"id":3,"title":"  "}
            ]}"#,
        )
        .unwrap();
        let mut it = raw.results.into_iter();
        let movie = to_item(it.next().unwrap(), DiscoverMedia::Movie).unwrap();
        assert_eq!(movie.title, "Película");
        assert_eq!(movie.original_title.as_deref(), Some("Movie"));
        assert_eq!(movie.release_date.as_deref(), Some("2026-01-02"));
        assert_eq!(movie.media_type, "movie");
        let show = to_item(it.next().unwrap(), DiscoverMedia::Tv).unwrap();
        assert_eq!(show.original_title, None, "same as the title");
        assert_eq!(show.release_date, None);
        assert_eq!(show.vote_average, None);
        assert_eq!(show.media_type, "tv");
        assert!(to_item(it.next().unwrap(), DiscoverMedia::Movie).is_none());
    }

    #[test]
    fn parses_the_provider_list() {
        let raw: RawProviders = serde_json::from_str(
            r#"{"results":[{"provider_id":8,"provider_name":"Netflix","logo_path":"/n.jpg","display_priority":1}]}"#,
        )
        .unwrap();
        assert_eq!(raw.results[0].provider_id, 8);
        assert_eq!(raw.results[0].logo_path.as_deref(), Some("/n.jpg"));
    }
}
