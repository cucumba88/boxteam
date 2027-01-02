//! "Descubrir" page: TMDB rows (recently released, trending, upcoming, top
//! rated), for films, series or both, optionally on one streaming platform,
//! trimmed to what a poster row needs.
//!
//! Each title is enriched with the platforms it streams on (in Spain, or in
//! other countries when Spain has none) and, for
//! series, the episode the row is about (last aired / next to air). Rows are
//! renewed after `CACHE_TTL` and enrichments after `EXTRA_TTL`: the page asks for
//! several rows at once and the web GUI may serve several people, but TMDB
//! data only changes a few times a day.

use chrono::{Duration as ChronoDuration, NaiveDate};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use crate::tmdb::WATCH_REGION;
use crate::watch::{platforms, CountryMap, Platforms, RawWatch};

const CACHE_TTL: Duration = Duration::from_secs(30 * 60);
/// How long an old row is still served while a new one is fetched.
const STALE_TTL: Duration = Duration::from_secs(48 * 60 * 60);
const EXTRA_TTL: Duration = Duration::from_secs(6 * 60 * 60);
/// Plenty for every row, media type and platform; past it the oldest goes.
const CACHE_MAX_ENTRIES: usize = 160;
const EXTRA_MAX_ENTRIES: usize = 4000;
/// Titles per row.
const ROW_LEN: usize = 20;
/// How far back "Recién estrenado" looks (films / episodes).
const RECENT_MOVIE_DAYS: i64 = 45;
const RECENT_TV_DAYS: i64 = 21;
/// How far ahead "Próximamente" looks: films / series.
const UPCOMING_MOVIE_DAYS: i64 = 90;
const UPCOMING_TV_DAYS: i64 = 60;
/// TV genres that flood "aired recently / soon" with daily programming
/// rather than series anyone downloads: news, reality, soap, talk.
const TV_NOISE_GENRES: &str = "10763%7C10764%7C10766%7C10767";

/// A streaming platform of the page: its TMDB watch-provider ids (the first
/// is the one the app uses; the rest are rebrands and ad tiers, e.g.
/// "Netflix Standard with Ads") and its TMDB TV network ids. Upcoming
/// originals carry their network long before JustWatch lists them as
/// streamable, so "Próximamente" finds series by network.
struct Platform {
    ids: &'static [i64],
    networks: &'static [i64],
    /// Words TMDB writes in a release's note ("Netflix") for a premiere on
    /// the platform: films list no platform before they're out, but their
    /// Spanish digital release often names it.
    notes: &'static [&'static str],
}

const PLATFORMS: &[Platform] = &[
    Platform { ids: &[8, 1796], networks: &[213], notes: &["netflix"] },
    Platform { ids: &[119, 2100, 9], networks: &[1024], notes: &["prime video", "amazon"] },
    Platform { ids: &[1899, 384], networks: &[49, 3186], notes: &["hbo", "max"] },
    Platform { ids: &[337], networks: &[2739], notes: &["disney"] },
    Platform { ids: &[350], networks: &[2552], notes: &["apple"] },
    Platform { ids: &[149, 2241], networks: &[], notes: &["movistar"] },
    Platform { ids: &[1773], networks: &[], notes: &["skyshowtime"] },
    Platform { ids: &[63], networks: &[], notes: &["filmin"] },
    // Not in Spain.
    Platform { ids: &[15], networks: &[453], notes: &["hulu"] },
    Platform { ids: &[386, 387], networks: &[3353], notes: &["peacock"] },
    Platform { ids: &[531, 2303, 2616], networks: &[4330], notes: &["paramount"] },
];

fn platform(id: i64) -> Option<&'static Platform> {
    PLATFORMS.iter().find(|p| p.ids.contains(&id))
}

/// The id the app uses for a platform: ad tiers and rebrands ("Netflix
/// Standard with Ads", "HBO Max") count as the platform itself.
pub fn main_id(id: i64) -> i64 {
    platform(id).map_or(id, |p| p.ids[0])
}

/// TMDB lists what streams in one country at a time: these are the ones asked
/// about, Spain first. Together they have nearly all that comes out.
const LIST_REGIONS: &[&str] = &[WATCH_REGION, "US", "GB", "FR", "DE", "JP"];

fn or_list(ids: impl IntoIterator<Item = i64>) -> String {
    ids.into_iter().map(|id| id.to_string()).collect::<Vec<_>>().join("%7C")
}

/// Whether a title with these providers is on the platform, by any of its ids.
pub fn on_platform(providers: &[i64], id: i64) -> bool {
    match platform(id) {
        Some(p) => p.ids.iter().any(|i| providers.contains(i)),
        None => providers.contains(&id),
    }
}

/// The provider filter, with the platform's other ids (ad tiers, rebrands).
fn provider_param(provider: i64) -> String {
    or_list(platform(provider).map(|p| p.ids.to_vec()).unwrap_or_else(|| vec![provider]))
}

/// Network filter for upcoming series: the platform's networks, or every
/// known network on "Todas"; None when the platform has none on file.
fn network_param(provider: Option<i64>) -> Option<String> {
    let ids: Vec<i64> = match provider {
        Some(id) => platform(id).map(|p| p.networks.to_vec()).unwrap_or_default(),
        None => PLATFORMS.iter().flat_map(|p| p.networks.iter().copied()).collect(),
    };
    (!ids.is_empty()).then(|| or_list(ids))
}
const LANGUAGE: &str = "es-ES";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiscoverKind {
    Recent,
    Trending,
    Upcoming,
    TopRated,
}

impl DiscoverKind {
    pub fn parse(kind: &str) -> Option<Self> {
        match kind {
            "recent" => Some(Self::Recent),
            "trending" => Some(Self::Trending),
            "upcoming" => Some(Self::Upcoming),
            "top_rated" => Some(Self::TopRated),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiscoverMedia {
    Movie,
    Tv,
    /// Films and series together, alternating.
    All,
}

impl DiscoverMedia {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "movie" => Some(Self::Movie),
            "tv" => Some(Self::Tv),
            "all" => Some(Self::All),
            _ => None,
        }
    }
}

/// One concrete media type (what TMDB endpoints take).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Single {
    Movie,
    Tv,
}

impl Single {
    fn path(self) -> &'static str {
        match self {
            Self::Movie => "movie",
            Self::Tv => "tv",
        }
    }
}

/// Validates the optional platform filter (a positive TMDB provider id).
pub fn parse_provider(provider: Option<i64>) -> Result<Option<i64>, ()> {
    match provider {
        None => Ok(None),
        Some(id) if id > 0 => Ok(Some(id)),
        Some(_) => Err(()),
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
    /// The date this row is about: release, or the episode's air date.
    pub event_date: Option<String>,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub vote_average: Option<f64>,
    pub overview: Option<String>,
    pub popularity: f64,
    /// Subscription platforms (TMDB provider ids), see `watch.rs`.
    pub providers: Vec<i64>,
    /// The countries of each of them.
    #[serde(skip_serializing_if = "CountryMap::is_empty")]
    pub countries: CountryMap,
    /// Series: the episode the row is about (last aired / next to air).
    pub season: Option<i64>,
    pub episode: Option<i64>,
    /// Series that premieres (S01E01) in the upcoming row.
    pub new_series: bool,
    /// As films have them. Empty in a library row, which has its own.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub genres: Vec<i64>,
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
    popularity: Option<f64>,
    #[serde(default)]
    genre_ids: Vec<i64>,
}

#[derive(Debug, Deserialize)]
struct RawPage {
    #[serde(default)]
    results: Vec<RawItem>,
}

fn non_empty(s: Option<String>) -> Option<String> {
    s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn to_item(raw: RawItem, media: Single) -> Option<DiscoverItem> {
    let title = non_empty(raw.title.or(raw.name))?;
    let original = non_empty(raw.original_title.or(raw.original_name)).filter(|o| *o != title);
    let release = non_empty(raw.release_date.or(raw.first_air_date));
    Some(DiscoverItem {
        id: raw.id,
        media_type: media.path().to_string(),
        title,
        original_title: original,
        event_date: release.clone(),
        release_date: release,
        poster_path: non_empty(raw.poster_path),
        backdrop_path: non_empty(raw.backdrop_path),
        vote_average: raw.vote_average.filter(|v| *v > 0.0),
        overview: non_empty(raw.overview),
        popularity: raw.popularity.unwrap_or(0.0),
        providers: Vec::new(),
        countries: CountryMap::new(),
        season: None,
        episode: None,
        new_series: false,
        genres: crate::recommend::plain_genres(raw.genre_ids),
    })
}

fn day(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

/// The TMDB path and query (without the api key) for one row, in one country.
pub fn list_path(kind: DiscoverKind, media: Single, provider: Option<i64>, today: NaiveDate, region: &str) -> String {
    let m = media.path();
    let common = format!("language={LANGUAGE}&include_adult=false");
    // "Todas" is every platform of the page: the rows show what streams
    // (or will) on them, not cinema charts.
    let prov = format!(
        "&watch_region={region}&with_watch_providers={}&with_watch_monetization_types=flatrate",
        match provider {
            Some(id) => provider_param(id),
            None => or_list(PLATFORMS.iter().flat_map(|p| p.ids.iter().copied())),
        }
    );
    let tv_clean = format!("&without_genres={TV_NOISE_GENRES}");
    let ago = |days: i64| day(today - ChronoDuration::days(days));
    let ahead = |days: i64| day(today + ChronoDuration::days(days));
    match (kind, media) {
        // Digital releases: what reaches the platforms.
        (DiscoverKind::Recent, Single::Movie) => format!(
            "/discover/movie?{common}&region={region}&with_release_type={}\
             &release_date.gte={}&release_date.lte={}&sort_by=popularity.desc{prov}",
            "4%7C6",
            ago(RECENT_MOVIE_DAYS),
            day(today),
        ),
        // Shows with an episode out in the last weeks.
        (DiscoverKind::Recent, Single::Tv) => format!(
            "/discover/tv?{common}&air_date.gte={}&air_date.lte={}&sort_by=popularity.desc{tv_clean}{prov}",
            ago(RECENT_TV_DAYS),
            day(today),
        ),
        (DiscoverKind::Trending, Single::Movie) => format!("/discover/movie?{common}&sort_by=popularity.desc{prov}"),
        (DiscoverKind::Trending, Single::Tv) => {
            format!("/discover/tv?{common}&sort_by=popularity.desc{tv_clean}{prov}")
        }
        // Films premiering in Spain, in cinemas or digitally. A film only
        // lists its platform once it's out, so on Todas there's no platform
        // filter; on a chip, the films already announced for it.
        (DiscoverKind::Upcoming, Single::Movie) => format!(
            "/discover/movie?{common}&region={region}&with_release_type={}\
             &release_date.gte={}&release_date.lte={}&sort_by=popularity.desc{}",
            if provider.is_some() { "4%7C6" } else { "2%7C3%7C4%7C6" },
            ahead(1),
            ahead(UPCOMING_MOVIE_DAYS),
            if provider.is_some() { prov.as_str() } else { "" },
        ),
        // Unreleased episodes aren't listed as streamable yet: series are
        // found by network (or by provider for platforms without one).
        (DiscoverKind::Upcoming, Single::Tv) => {
            let filter = match network_param(provider) {
                Some(networks) => format!("&with_networks={networks}"),
                None => prov.clone(),
            };
            format!(
                "/discover/tv?{common}&air_date.gte={}&air_date.lte={}&sort_by=popularity.desc{tv_clean}{filter}",
                ahead(1),
                ahead(UPCOMING_TV_DAYS),
            )
        }
        (DiscoverKind::TopRated, _) => format!(
            "/discover/{m}?{common}&sort_by=vote_average.desc&vote_count.gte={}{}{prov}",
            if media == Single::Movie { 1000 } else { 300 },
            if media == Single::Tv { tv_clean.as_str() } else { "" },
        ),
    }
}

// ── Per-title extras (platforms, episodes) ─────────────────────────────────

#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
struct Episode {
    season_number: Option<i64>,
    episode_number: Option<i64>,
    air_date: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
struct Extra {
    platforms: Platforms,
    last_episode: Option<Episode>,
    next_episode: Option<Episode>,
}

#[derive(Debug, Deserialize)]
struct RawTvExtra {
    last_episode_to_air: Option<Episode>,
    next_episode_to_air: Option<Episode>,
    #[serde(rename = "watch/providers", default)]
    watch: RawWatch,
}

type ExtraMap = HashMap<(Single, i64), (Instant, Extra)>;
static EXTRAS: LazyLock<Mutex<ExtraMap>> = LazyLock::new(|| Mutex::new(HashMap::new()));

async fn fetch_extra(api_key: &str, media: Single, id: i64) -> Option<Extra> {
    if let Ok(cache) = EXTRAS.lock() {
        if let Some((at, extra)) = cache.get(&(media, id)) {
            if at.elapsed() < EXTRA_TTL {
                return Some(extra.clone());
            }
        }
    }
    let extra = match media {
        Single::Movie => {
            let url = format!("https://api.themoviedb.org/3/movie/{id}/watch/providers?api_key={api_key}");
            let watch: RawWatch = crate::tmdb::fetch_json_with_retry(&url, "discover providers").await.ok()?;
            Extra { platforms: platforms(&watch, main_id), ..Extra::default() }
        }
        Single::Tv => {
            let url = format!(
                "https://api.themoviedb.org/3/tv/{id}?language={LANGUAGE}&append_to_response=watch/providers&api_key={api_key}"
            );
            let raw: RawTvExtra = crate::tmdb::fetch_json_with_retry(&url, "discover show").await.ok()?;
            Extra {
                platforms: platforms(&raw.watch, main_id),
                last_episode: raw.last_episode_to_air,
                next_episode: raw.next_episode_to_air,
            }
        }
    };
    if let Ok(mut cache) = EXTRAS.lock() {
        if cache.len() >= EXTRA_MAX_ENTRIES {
            cache.retain(|_, (at, _)| at.elapsed() < EXTRA_TTL);
            if cache.len() >= EXTRA_MAX_ENTRIES {
                cache.clear();
            }
        }
        cache.insert((media, id), (Instant::now(), extra.clone()));
    }
    Some(extra)
}

/// Applies a title's extras for the row it is shown in.
fn apply_extra(item: &mut DiscoverItem, extra: Extra, kind: DiscoverKind, today: NaiveDate) {
    item.providers = extra.platforms.ids;
    item.countries = extra.platforms.countries;
    if item.media_type != "tv" {
        return;
    }
    let episode = match kind {
        DiscoverKind::Recent => extra.last_episode,
        DiscoverKind::Upcoming => extra.next_episode,
        _ => None,
    };
    let Some(ep) = episode else { return };
    // An "upcoming" episode must still be ahead; a "recent" one already out.
    let today_s = day(today);
    let date = non_empty(ep.air_date.clone());
    let fits = match (kind, date.as_deref()) {
        (DiscoverKind::Upcoming, Some(d)) => d > today_s.as_str(),
        (DiscoverKind::Recent, Some(d)) => d <= today_s.as_str(),
        _ => false,
    };
    if !fits {
        return;
    }
    item.season = ep.season_number;
    item.episode = ep.episode_number;
    item.event_date = date;
    item.new_series = kind == DiscoverKind::Upcoming && ep.season_number == Some(1) && ep.episode_number == Some(1);
}

async fn enrich(api_key: &str, items: &mut [DiscoverItem], kind: DiscoverKind, today: NaiveDate) {
    let mut set = tokio::task::JoinSet::new();
    for (idx, item) in items.iter().enumerate() {
        let key = api_key.to_string();
        let media = if item.media_type == "tv" { Single::Tv } else { Single::Movie };
        let id = item.id;
        set.spawn(async move { (idx, fetch_extra(&key, media, id).await) });
    }
    while let Some(joined) = set.join_next().await {
        if let Ok((idx, Some(extra))) = joined {
            if let Some(item) = items.get_mut(idx) {
                apply_extra(item, extra, kind, today);
            }
        }
    }
}

// ── Rows ───────────────────────────────────────────────────────────────────

type CacheMap = HashMap<String, (Instant, Vec<DiscoverItem>)>;
static CACHE: LazyLock<Mutex<CacheMap>> = LazyLock::new(|| Mutex::new(HashMap::new()));
/// Rows being renewed right now: several people may open the page at once.
static RENEWING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

/// Marks a row as being renewed; gives it back even if the task panics.
struct Renewal(String);

impl Renewal {
    fn start(key: &str) -> Option<Self> {
        RENEWING.lock().ok()?.insert(key.to_string()).then(|| Self(key.to_string()))
    }
}

impl Drop for Renewal {
    fn drop(&mut self) {
        if let Ok(mut set) = RENEWING.lock() {
            set.remove(&self.0);
        }
    }
}

/// A row's titles and whether it is time to renew them.
fn cached(key: &str) -> Option<(Vec<DiscoverItem>, bool)> {
    let cache = CACHE.lock().ok()?;
    let (at, items) = cache.get(key)?;
    let age = at.elapsed();
    (age < STALE_TTL).then(|| (items.clone(), age >= CACHE_TTL))
}

fn store(key: String, items: &[DiscoverItem]) {
    let Ok(mut cache) = CACHE.lock() else { return };
    cache.retain(|_, (at, _)| at.elapsed() < STALE_TTL);
    if cache.len() >= CACHE_MAX_ENTRIES && !cache.contains_key(&key) {
        if let Some(oldest) = cache.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| k.clone()) {
            cache.remove(&oldest);
        }
    }
    cache.insert(key, (Instant::now(), items.to_vec()));
}

/// Leaves out what was coming when the row was fetched and is out by now.
fn still_fits(kind: DiscoverKind, items: &mut Vec<DiscoverItem>, today: NaiveDate) {
    if kind == DiscoverKind::Upcoming {
        let today = day(today);
        items.retain(|i| i.event_date.as_ref().is_none_or(|d| *d > today));
    }
}

/// The countries a row is asked for. Films to come go by Spain's dates, unless
/// it is about one platform; series to come are found by network, which has no
/// country.
fn list_regions(kind: DiscoverKind, media: Single, provider: Option<i64>) -> &'static [&'static str] {
    let one = match (kind, media) {
        (DiscoverKind::Upcoming, Single::Movie) => provider.is_none(),
        (DiscoverKind::Upcoming, Single::Tv) => network_param(provider).is_some(),
        _ => false,
    };
    if one { &LIST_REGIONS[..1] } else { LIST_REGIONS }
}

/// One list from each country's, in the row's own order. A title in several
/// stays as the first country has it, Spain before any other.
fn join_regions(lists: Vec<Vec<DiscoverItem>>, kind: DiscoverKind) -> Vec<DiscoverItem> {
    let several = lists.len() > 1;
    let mut seen = HashSet::new();
    let mut items: Vec<DiscoverItem> = lists.into_iter().flatten().filter(|i| seen.insert(i.id)).collect();
    if several {
        let rank = |i: &DiscoverItem| if kind == DiscoverKind::TopRated { i.vote_average.unwrap_or(0.0) } else { i.popularity };
        items.sort_by(|a, b| rank(b).total_cmp(&rank(a)));
    }
    items.truncate(ROW_LEN);
    items
}

/// TMDB's list as it comes, before asking about each title.
async fn fetch_single(
    api_key: &str,
    kind: DiscoverKind,
    media: Single,
    provider: Option<i64>,
    today: NaiveDate,
) -> Result<Vec<DiscoverItem>, String> {
    let mut set = tokio::task::JoinSet::new();
    for (i, region) in list_regions(kind, media, provider).iter().enumerate() {
        let path = list_path(kind, media, provider, today, region);
        let (url, key) = (format!("https://api.themoviedb.org/3{path}&api_key={api_key}"), api_key.to_string());
        set.spawn(async move {
            let page = crate::tmdb::fetch_json_with_retry::<RawPage>(&url, "discover list").await;
            (i, page.map_err(|e| eprintln!("[discover] {}", e.replace(&key, "***"))))
        });
    }
    let mut lists: BTreeMap<usize, Vec<DiscoverItem>> = BTreeMap::new();
    while let Some(joined) = set.join_next().await {
        if let Ok((i, Ok(page))) = joined {
            lists.insert(i, page.results.into_iter().filter_map(|raw| to_item(raw, media)).collect());
        }
    }
    // Without Spain's there is no row; the other countries only add.
    if !lists.contains_key(&0) {
        return Err("No se ha podido cargar esta lista de TMDB.".to_string());
    }
    let mut items = join_regions(lists.into_values().collect(), kind);
    if kind == DiscoverKind::Upcoming && media == Single::Movie {
        if let Some(pl) = provider.and_then(platform) {
            let announced = announced_films(api_key, pl, today).await;
            eprintln!("[discover] upcoming films announced in release notes: {}", announced.len());
            for film in announced {
                if !items.iter().any(|i| i.id == film.id) {
                    items.push(film);
                }
            }
            items.sort_by(|a, b| a.event_date.cmp(&b.event_date));
            items.truncate(ROW_LEN);
        }
    }
    Ok(items)
}

#[derive(Debug, Deserialize, Default)]
struct RawReleaseDate {
    #[serde(rename = "type")]
    kind: Option<i64>,
    release_date: Option<String>,
    note: Option<String>,
}
#[derive(Debug, Deserialize, Default)]
struct RawCountryReleases {
    iso_3166_1: String,
    #[serde(default)]
    release_dates: Vec<RawReleaseDate>,
}
#[derive(Debug, Deserialize, Default)]
struct RawReleaseDates {
    #[serde(default)]
    results: Vec<RawCountryReleases>,
}

/// The first day a film premieres digitally on the platform in any country, if
/// its release note names it ("Netflix"), from `today` on.
fn platform_premiere(dates: &RawReleaseDates, pl: &Platform, today: NaiveDate) -> Option<String> {
    let today_s = day(today);
    dates
        .results
        .iter()
        .flat_map(|c| c.release_dates.iter())
        .filter(|d| matches!(d.kind, Some(4) | Some(6)))
        .filter(|d| {
            let note = d.note.as_deref().unwrap_or_default().to_lowercase();
            pl.notes.iter().any(|w| note.contains(w))
        })
        .filter_map(|d| d.release_date.as_deref().map(|r| r.chars().take(10).collect::<String>()))
        .filter(|d| d.as_str() > today_s.as_str())
        .min()
}

type NotesMap = HashMap<i64, (Instant, RawReleaseDates)>;
static RELEASE_NOTES: LazyLock<Mutex<NotesMap>> = LazyLock::new(|| Mutex::new(HashMap::new()));

async fn release_dates(api_key: &str, id: i64) -> Option<RawReleaseDates> {
    if let Ok(cache) = RELEASE_NOTES.lock() {
        if let Some((at, d)) = cache.get(&id) {
            if at.elapsed() < EXTRA_TTL {
                return Some(RawReleaseDates {
                    results: d
                        .results
                        .iter()
                        .map(|c| RawCountryReleases {
                            iso_3166_1: c.iso_3166_1.clone(),
                            release_dates: c
                                .release_dates
                                .iter()
                                .map(|r| RawReleaseDate {
                                    kind: r.kind,
                                    release_date: r.release_date.clone(),
                                    note: r.note.clone(),
                                })
                                .collect(),
                        })
                        .collect(),
                });
            }
        }
    }
    let url = format!("https://api.themoviedb.org/3/movie/{id}/release_dates?api_key={api_key}");
    let mut raw: RawReleaseDates = crate::tmdb::fetch_json_with_retry(&url, "discover release dates").await.ok()?;
    // Only digital releases that say where matter: keep the cache small.
    for c in &mut raw.results {
        c.release_dates.retain(|d| matches!(d.kind, Some(4) | Some(6)) && d.note.as_deref().is_some_and(|n| !n.trim().is_empty()));
    }
    raw.results.retain(|c| !c.release_dates.is_empty());
    if let Ok(mut cache) = RELEASE_NOTES.lock() {
        if cache.len() >= EXTRA_MAX_ENTRIES {
            cache.clear();
        }
        let copy = RawReleaseDates {
            results: raw
                .results
                .iter()
                .map(|c| RawCountryReleases {
                    iso_3166_1: c.iso_3166_1.clone(),
                    release_dates: c
                        .release_dates
                        .iter()
                        .map(|r| RawReleaseDate { kind: r.kind, release_date: r.release_date.clone(), note: r.note.clone() })
                        .collect(),
                })
                .collect(),
        };
        cache.insert(id, (Instant::now(), copy));
    }
    Some(raw)
}

/// Upcoming digital premieres whose release note names the platform: TMDB's
/// first pages of digital releases to come in Spain and the US, each checked.
async fn announced_films(api_key: &str, pl: &'static Platform, today: NaiveDate) -> Vec<DiscoverItem> {
    let mut candidates: Vec<DiscoverItem> = Vec::new();
    let page_of = |region: &'static str, page: u8| {
        let url = format!(
            "https://api.themoviedb.org/3/discover/movie?language={LANGUAGE}&include_adult=false&region={region}\
             &with_release_type=4%7C6&release_date.gte={}&release_date.lte={}&sort_by=popularity.desc&page={page}&api_key={api_key}",
            day(today + ChronoDuration::days(1)),
            day(today + ChronoDuration::days(UPCOMING_MOVIE_DAYS)),
        );
        async move { crate::tmdb::fetch_json_with_retry::<RawPage>(&url, "discover upcoming digital").await }
    };
    let (first, second, us) = tokio::join!(page_of(WATCH_REGION, 1), page_of(WATCH_REGION, 2), page_of("US", 1));
    for raw in [first, second, us].into_iter().flatten() {
        candidates.extend(raw.results.into_iter().filter_map(|r| to_item(r, Single::Movie)));
    }
    let mut seen = HashSet::new();
    candidates.retain(|f| seen.insert(f.id));
    let mut set = tokio::task::JoinSet::new();
    for (idx, film) in candidates.iter().enumerate() {
        let key = api_key.to_string();
        let id = film.id;
        set.spawn(async move { (idx, release_dates(&key, id).await) });
    }
    let mut hits: Vec<(usize, String)> = Vec::new();
    while let Some(joined) = set.join_next().await {
        if let Ok((idx, Some(dates))) = joined {
            if let Some(date) = platform_premiere(&dates, pl, today) {
                hits.push((idx, date));
            }
        }
    }
    hits.sort();
    hits.into_iter()
        .filter_map(|(idx, date)| {
            let mut film = candidates.get(idx)?.clone();
            film.event_date = Some(date);
            Some(film)
        })
        .collect()
}

/// Films and series of one row in one list, alternating so neither crowds
/// the other out.
fn merge(films: Vec<DiscoverItem>, shows: Vec<DiscoverItem>) -> Vec<DiscoverItem> {
    let mut films = films.into_iter();
    let mut shows = shows.into_iter();
    let mut out: Vec<DiscoverItem> = Vec::new();
    loop {
        let (f, s) = (films.next(), shows.next());
        if f.is_none() && s.is_none() {
            break;
        }
        out.extend(f);
        out.extend(s);
    }
    out.truncate(ROW_LEN);
    out
}

/// Asks TMDB for a row and keeps it. Each title costs a request, and those
/// go out one every few milliseconds: only the titles shown are asked about.
async fn fetch_row(
    api_key: &str,
    key: String,
    kind: DiscoverKind,
    media: DiscoverMedia,
    provider: Option<i64>,
    today: NaiveDate,
) -> Result<Vec<DiscoverItem>, String> {
    let started = Instant::now();
    let mut whole = true;
    let mut items = match media {
        DiscoverMedia::Movie => fetch_single(api_key, kind, Single::Movie, provider, today).await?,
        DiscoverMedia::Tv => fetch_single(api_key, kind, Single::Tv, provider, today).await?,
        DiscoverMedia::All => {
            let (films, shows) = tokio::join!(
                fetch_single(api_key, kind, Single::Movie, provider, today),
                fetch_single(api_key, kind, Single::Tv, provider, today),
            );
            whole = films.is_ok() && shows.is_ok();
            match (films, shows) {
                (Err(e), Err(_)) => return Err(e),
                (films, shows) => merge(films.unwrap_or_default(), shows.unwrap_or_default()),
            }
        }
    };
    enrich(api_key, &mut items, kind, today).await;
    // Upcoming reads as a calendar, soonest first.
    if kind == DiscoverKind::Upcoming {
        items.sort_by(|a, b| a.event_date.cmp(&b.event_date));
    }
    eprintln!(
        "[discover] {kind:?} {media:?} provider={provider:?}: {} titles in {} ms",
        items.len(),
        started.elapsed().as_millis()
    );
    // Half a row is shown, but asked for again next time.
    if whole {
        store(key, &items);
    }
    Ok(items)
}

/// One row of the Descubrir page. A row that is due for renewal is served as
/// it is and renewed behind, so only the first one ever waits for TMDB.
/// Errors never carry the api key.
pub async fn fetch_list(
    api_key: &str,
    kind: DiscoverKind,
    media: DiscoverMedia,
    provider: Option<i64>,
) -> Result<Vec<DiscoverItem>, String> {
    if api_key.trim().is_empty() {
        return Err("Falta la clave de TMDB: añádela en Ajustes.".to_string());
    }
    let today = chrono::Local::now().date_naive();
    let key = format!("{kind:?}|{media:?}|{provider:?}");
    let Some((mut items, due)) = cached(&key) else {
        return fetch_row(api_key, key, kind, media, provider, today).await;
    };
    if due {
        if let Some(renewal) = Renewal::start(&key) {
            let api_key = api_key.to_string();
            tokio::spawn(async move {
                let _renewal = renewal;
                // On failure the row stays as it was; the error is logged.
                let _ = fetch_row(&api_key, key, kind, media, provider, today).await;
            });
        }
    }
    still_fits(kind, &mut items, today);
    Ok(items)
}

// ── Platforms ──────────────────────────────────────────────────────────────

/// A streaming platform as TMDB lists it, with its logo.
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

/// Movie and TV streaming platforms of every country, merged by id, for
/// the platform chips and card logos (TMDB's own logos). Errors never carry
/// the api key.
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
    let page_of = |media: &'static str| {
        let url = format!(
            "https://api.themoviedb.org/3/watch/providers/{media}?language={LANGUAGE}&api_key={api_key}"
        );
        async move {
            crate::tmdb::fetch_json_with_retry::<RawProviders>(&url, "watch provider list").await.map_err(|e| {
                eprintln!("[discover] {}", e.replace(api_key, "***"));
                "No se han podido cargar las plataformas de TMDB.".to_string()
            })
        }
    };
    let (films, shows) = tokio::try_join!(page_of("movie"), page_of("tv"))?;
    let mut merged: Vec<DiscoverProvider> = Vec::new();
    for p in films.results.into_iter().chain(shows.results) {
        if !merged.iter().any(|m| m.provider_id == p.provider_id) {
            merged.push(p);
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

    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 11).unwrap()
    }

    fn show(id: i64) -> DiscoverItem {
        to_item(
            RawItem {
                id,
                title: None,
                name: Some(format!("Serie {id}")),
                original_title: None,
                original_name: None,
                release_date: None,
                first_air_date: Some("2020-01-01".into()),
                poster_path: None,
                backdrop_path: None,
                vote_average: None,
                overview: None,
                popularity: Some(id as f64),
                genre_ids: Vec::new(),
            },
            Single::Tv,
        )
        .unwrap()
    }

    fn ep(season: i64, episode: i64, date: &str) -> Option<Episode> {
        Some(Episode { season_number: Some(season), episode_number: Some(episode), air_date: Some(date.into()) })
    }

    #[test]
    fn parses_only_known_kinds_media_and_providers() {
        assert_eq!(DiscoverKind::parse("recent"), Some(DiscoverKind::Recent));
        assert_eq!(DiscoverKind::parse("trending_day"), None);
        assert_eq!(DiscoverKind::parse("../movie"), None);
        assert_eq!(DiscoverMedia::parse("all"), Some(DiscoverMedia::All));
        assert_eq!(DiscoverMedia::parse("person"), None);
        assert_eq!(parse_provider(None), Ok(None));
        assert_eq!(parse_provider(Some(8)), Ok(Some(8)));
        assert_eq!(parse_provider(Some(0)), Err(()));
    }

    #[test]
    fn every_row_is_limited_to_the_page_platforms() {
        let all = list_path(DiscoverKind::Trending, Single::Tv, None, today(), WATCH_REGION);
        assert!(all.starts_with("/discover/tv?"));
        assert!(all.contains("with_watch_providers=8%7C1796%7C119%7C2100%7C9%7C1899%7C384%7C337%7C350%7C149%7C2241%7C1773%7C63%7C15%7C386%7C387%7C531%7C2303%7C2616&"));
        let netflix = list_path(DiscoverKind::Trending, Single::Movie, Some(8), today(), WATCH_REGION);
        assert!(netflix.starts_with("/discover/movie?"));
        assert!(netflix.contains("watch_region=ES&with_watch_providers=8%7C1796&with_watch_monetization_types=flatrate"));
        let top = list_path(DiscoverKind::TopRated, Single::Tv, Some(337), today(), WATCH_REGION);
        assert!(top.contains("sort_by=vote_average.desc&vote_count.gte=300"));
        assert!(list_path(DiscoverKind::TopRated, Single::Movie, None, today(), WATCH_REGION).contains("vote_count.gte=1000"));
    }

    #[test]
    fn recent_and_upcoming_date_windows() {
        let recent = list_path(DiscoverKind::Recent, Single::Movie, None, today(), WATCH_REGION);
        assert!(recent.contains("release_date.gte=2026-10-27&release_date.lte=2026-12-11"));
        assert!(recent.contains("with_release_type=4%7C6"), "digital releases: on a platform, not in cinemas");
        let on_platform = list_path(DiscoverKind::Recent, Single::Movie, Some(8), today(), WATCH_REGION);
        assert!(on_platform.contains("with_release_type=4%7C6"));
        let tv = list_path(DiscoverKind::Recent, Single::Tv, None, today(), WATCH_REGION);
        assert!(tv.contains("air_date.gte=2026-11-20&air_date.lte=2026-12-11"));
        let soon = list_path(DiscoverKind::Upcoming, Single::Movie, None, today(), WATCH_REGION);
        assert!(soon.contains("release_date.gte=2026-12-12&release_date.lte=2027-03-11"));
        assert!(soon.contains("with_release_type=2%7C3%7C4%7C6"), "cinema and digital premieres");
        assert!(!soon.contains("with_watch_providers"), "unreleased films list no platform yet");
        let soon_netflix = list_path(DiscoverKind::Upcoming, Single::Movie, Some(8), today(), WATCH_REGION);
        assert!(soon_netflix.contains("with_release_type=4%7C6") && soon_netflix.contains("with_watch_providers=8%7C1796"));
        let soon_tv = list_path(DiscoverKind::Upcoming, Single::Tv, None, today(), WATCH_REGION);
        assert!(soon_tv.contains("air_date.gte=2026-12-12&air_date.lte=2027-02-09"));
        assert!(soon_tv.contains("without_genres=10763"));
        assert!(soon_tv.contains("with_networks=213%7C1024%7C49%7C3186%7C2739%7C2552"));
    }

    #[test]
    fn upcoming_series_go_by_network_where_there_is_one() {
        let netflix = list_path(DiscoverKind::Upcoming, Single::Tv, Some(8), today(), WATCH_REGION);
        assert!(netflix.contains("with_networks=213"));
        assert!(!netflix.contains("with_watch_providers"), "unreleased episodes aren't streamable yet");
        let max = list_path(DiscoverKind::Upcoming, Single::Tv, Some(1899), today(), WATCH_REGION);
        assert!(max.contains("with_networks=49%7C3186"));
        let filmin = list_path(DiscoverKind::Upcoming, Single::Tv, Some(63), today(), WATCH_REGION);
        assert!(filmin.contains("with_watch_providers=63&"));
        assert!(!filmin.contains("with_networks"));
    }

    #[test]
    fn maps_movies_and_series_to_one_shape() {
        let raw: RawPage = serde_json::from_str(
            r#"{"results":[
                {"id":1,"title":"Película","original_title":"Movie","release_date":"2026-01-02","poster_path":"/p.jpg","vote_average":7.5,"popularity":12.5},
                {"id":2,"name":"Serie","original_name":"Serie","first_air_date":"","vote_average":0,"genre_ids":[10765,18]},
                {"id":3,"title":"  "}
            ]}"#,
        )
        .unwrap();
        let mut it = raw.results.into_iter();
        let movie = to_item(it.next().unwrap(), Single::Movie).unwrap();
        assert_eq!(movie.title, "Película");
        assert_eq!(movie.original_title.as_deref(), Some("Movie"));
        assert_eq!(movie.event_date.as_deref(), Some("2026-01-02"));
        assert_eq!(movie.popularity, 12.5);
        let show = to_item(it.next().unwrap(), Single::Tv).unwrap();
        assert_eq!(show.original_title, None, "same as the title");
        assert_eq!(show.release_date, None);
        assert_eq!(show.vote_average, None);
        assert_eq!(show.genres, [878, 14, 18], "joint genres split");
        assert!(movie.genres.is_empty());
        assert!(to_item(it.next().unwrap(), Single::Movie).is_none());
    }

    #[test]
    fn reads_a_show_with_its_platforms_and_episodes() {
        let raw: RawTvExtra = serde_json::from_str(
            r#"{"last_episode_to_air":{"season_number":2,"episode_number":5,"air_date":"2026-12-08"},
                "next_episode_to_air":null,
                "watch/providers":{"results":{"ES":{"flatrate":[{"provider_id":8}]},"US":{"flatrate":[{"provider_id":9}]}}}}"#,
        )
        .unwrap();
        assert_eq!(platforms(&raw.watch, main_id).ids, vec![8]);
        let ads: RawWatch = serde_json::from_str(
            r#"{"results":{"ES":{"flatrate":[{"provider_id":8},{"provider_id":1796},{"provider_id":384},{"provider_id":1899},{"provider_id":64}]}}}"#,
        )
        .unwrap();
        assert_eq!(platforms(&ads, main_id).ids, vec![8, 1899, 64], "ad tiers and rebrands count once");
        assert_eq!(raw.last_episode_to_air, ep(2, 5, "2026-12-08"));
    }

    #[test]
    fn episodes_label_the_row_they_fit() {
        let extra = Extra { platforms: Platforms { ids: vec![8], ..Platforms::default() }, last_episode: ep(2, 5, "2026-12-08"), next_episode: ep(3, 1, "2027-01-10") };
        let mut recent = show(1);
        apply_extra(&mut recent, extra.clone(), DiscoverKind::Recent, today());
        assert_eq!((recent.season, recent.episode, recent.event_date.as_deref()), (Some(2), Some(5), Some("2026-12-08")));
        assert_eq!(recent.providers, vec![8]);

        let mut soon = show(2);
        apply_extra(&mut soon, extra.clone(), DiscoverKind::Upcoming, today());
        assert_eq!((soon.season, soon.episode, soon.new_series), (Some(3), Some(1), false));

        let premiere = Extra { next_episode: ep(1, 1, "2026-12-20"), ..Extra::default() };
        let mut new_show = show(3);
        apply_extra(&mut new_show, premiere, DiscoverKind::Upcoming, today());
        assert!(new_show.new_series);

        let mut trending = show(4);
        apply_extra(&mut trending, extra, DiscoverKind::Trending, today());
        assert_eq!(trending.season, None, "trending rows show no episode");
        assert_eq!(trending.event_date.as_deref(), Some("2020-01-01"));
    }

    #[test]
    fn a_row_gathers_what_several_countries_have() {
        assert_eq!(list_regions(DiscoverKind::Recent, Single::Movie, None)[0], "ES");
        assert!(list_regions(DiscoverKind::Recent, Single::Movie, None).contains(&"US"));
        assert_eq!(list_regions(DiscoverKind::Upcoming, Single::Movie, None), ["ES"], "cinema dates are Spain's");
        assert_eq!(list_regions(DiscoverKind::Upcoming, Single::Tv, Some(15)), ["ES"], "by network");
        assert!(list_path(DiscoverKind::Recent, Single::Movie, Some(15), today(), "US").contains("&region=US&"));

        let title = |id, popularity, title: &str| DiscoverItem { popularity, title: title.into(), ..show(id) };
        let lists = || vec![vec![title(1, 9.0, "aquí"), title(2, 1.0, "b")], vec![title(3, 5.0, "c"), title(1, 9.0, "allí")]];
        let row = join_regions(lists(), DiscoverKind::Trending);
        assert_eq!(row.iter().map(|i| (i.id, i.title.as_str())).collect::<Vec<_>>(), [(1, "aquí"), (3, "c"), (2, "b")]);
        let alone = join_regions(vec![vec![title(2, 1.0, "b"), title(1, 9.0, "a")]], DiscoverKind::Trending);
        assert_eq!(alone[0].id, 2, "one country: as TMDB sends it");
    }

    #[test]
    fn merges_films_and_series_alternating() {
        let mut a = show(5);
        a.event_date = Some("2027-01-05".into());
        let mut b = show(9);
        b.event_date = Some("2026-12-20".into());
        let merged = merge(vec![a.clone(), a], vec![b]);
        assert_eq!(merged.iter().map(|i| i.id).collect::<Vec<_>>(), vec![5, 9, 5]);
        let full = merge((0..20).map(show).collect(), (100..120).map(show).collect());
        assert_eq!(full.len(), ROW_LEN, "only the titles shown are asked about");
    }

    #[test]
    fn an_old_row_is_served_while_it_is_renewed() {
        let aged = |secs: u64| Instant::now().checked_sub(Duration::from_secs(secs)).unwrap();
        for (key, at) in [("t-new", aged(0)), ("t-due", aged(CACHE_TTL.as_secs() + 1))] {
            CACHE.lock().unwrap().insert(key.into(), (at, vec![show(1)]));
        }
        assert!(!cached("t-new").unwrap().1);
        assert!(cached("t-due").unwrap().1);
        assert!(cached("t-none").is_none());
        let first = Renewal::start("t-due");
        assert!(first.is_some());
        assert!(Renewal::start("t-due").is_none(), "one renewal at a time");
        drop(first);
        assert!(Renewal::start("t-due").is_some());
    }

    #[test]
    fn an_old_upcoming_row_drops_what_is_out() {
        let dated = |id, date: &str| DiscoverItem { event_date: Some(date.into()), ..show(id) };
        let row = || vec![dated(1, "2026-12-10"), dated(2, "2026-12-11"), dated(3, "2026-12-12")];
        let mut soon = row();
        still_fits(DiscoverKind::Upcoming, &mut soon, today());
        assert_eq!(soon.iter().map(|i| i.id).collect::<Vec<_>>(), vec![3]);
        let mut recent = row();
        still_fits(DiscoverKind::Recent, &mut recent, today());
        assert_eq!(recent.len(), 3);
    }

    #[test]
    fn finds_a_platform_premiere_in_the_release_notes() {
        let raw: RawReleaseDates = serde_json::from_str(
            r#"{"results":[
                {"iso_3166_1":"US","release_dates":[{"type":4,"release_date":"2026-12-20T00:00:00.000Z","note":"Netflix"}]},
                {"iso_3166_1":"ES","release_dates":[
                    {"type":3,"release_date":"2026-12-15T00:00:00.000Z","note":""},
                    {"type":4,"release_date":"2026-12-24T00:00:00.000Z","note":"Netflix"}
                ]}
            ]}"#,
        )
        .unwrap();
        let netflix = platform(8).unwrap();
        assert_eq!(platform_premiere(&raw, netflix, today()).as_deref(), Some("2026-12-20"), "the first country that has it");
        assert_eq!(platform_premiere(&raw, platform(337).unwrap(), today()), None);
        let past = NaiveDate::from_ymd_opt(2026, 12, 30).unwrap();
        assert_eq!(platform_premiere(&raw, netflix, past), None, "already out");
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
