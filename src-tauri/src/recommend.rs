//! «Porque descargaste X»: what the library has that looks like what someone
//! downloaded, asked for or follows.
//!
//! TMDB's own recommendations hardly ever name a title that is on the FTP, so
//! the library is compared with itself: genres, keywords and people (cast and
//! direction), where a rare trait in common weighs more than a common one,
//! plus a push when TMDB recommends that very title. Everything is worked out
//! here; TMDB is only asked about titles, never told who downloaded them.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::db::Db;
use crate::discover::{DiscoverItem, DiscoverMedia};

pub const TABLES_SQL: &str = "
CREATE TABLE IF NOT EXISTS title_traits (
    title_key TEXT PRIMARY KEY,
    traits    TEXT NOT NULL
);";

/// Rows on the page, titles in each, and the fewest worth a row.
const MAX_ROWS: usize = 5;
const ROW_LEN: usize = 20;
const MIN_ROW: usize = 4;
/// Latest downloads looked at to find those rows.
const MAX_SEEDS: usize = 12;
/// Asked for / followed titles the interface may name.
const MAX_EXTRA: usize = 20;
/// Below this two titles don't really look alike.
const MIN_SCORE: f64 = 0.35;
/// How much closer to a later seed a title has to be to wait for its row.
const MUCH_CLOSER: f64 = 1.25;
/// Titles asked to TMDB at once.
const PARALLEL: usize = 4;
const CAST: usize = 8;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
struct Traits {
    genres: Vec<i64>,
    keywords: Vec<i64>,
    people: Vec<i64>,
    /// Title keys TMDB recommends after this one, and those it finds alike.
    recommended: Vec<String>,
    similar: Vec<String>,
}

/// What a row is about.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Seed {
    /// "movie:603".
    pub key: String,
    /// Empty when the library doesn't have it: the interface named it.
    pub title: String,
    pub poster_path: Option<String>,
    /// False for a title the interface named (asked for or followed).
    pub downloaded: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Row {
    pub seed: Seed,
    /// Genres most of the row has in common with the seed.
    pub genres: Vec<i64>,
    pub items: Vec<LibraryItem>,
}

/// A library title, in the shape of Descubrir's cards.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LibraryItem {
    #[serde(flatten)]
    pub item: DiscoverItem,
    pub genres: Vec<i64>,
}

/// "movie:603" → its type and id.
fn parse_key(key: &str) -> Option<(&str, i64)> {
    let (kind, id) = key.split_once(':')?;
    let id = id.parse::<i64>().ok().filter(|n| *n > 0)?;
    matches!(kind, "movie" | "tv").then_some((kind, id))
}

/// The titles the interface names: "movie:603,tv:1399".
pub fn parse_extra(raw: &str) -> Result<Vec<String>, ()> {
    let keys: Vec<String> = raw.split(',').map(str::trim).filter(|k| !k.is_empty()).map(str::to_string).collect();
    if keys.len() > MAX_EXTRA || keys.iter().any(|k| parse_key(k).is_none()) {
        return Err(());
    }
    Ok(keys)
}

/// Series have joint genres (Action & Adventure): split, so they match films.
pub(crate) fn plain_genres(ids: Vec<i64>) -> Vec<i64> {
    let mut out = Vec::new();
    for id in ids {
        let split: &[i64] = match id {
            10759 => &[28, 12],
            10765 => &[878, 14],
            10768 => &[10752],
            10762 => &[10751],
            _ => std::slice::from_ref(&id),
        };
        for g in split {
            if !out.contains(g) {
                out.push(*g);
            }
        }
    }
    out
}

fn ids(raw: Option<String>) -> Vec<i64> {
    raw.and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default()
}

/// The library keeps a TMDB path or its whole address.
fn poster_path(raw: Option<String>) -> Option<String> {
    let raw = raw.filter(|p| !p.is_empty())?;
    match raw.split_once("/t/p/") {
        Some((_, rest)) => rest.find('/').map(|at| rest[at..].to_string()),
        None => raw.starts_with('/').then_some(raw),
    }
}

/// Every matched title of the library, once.
fn library(c: &Connection) -> rusqlite::Result<HashMap<String, LibraryItem>> {
    let mut stmt = c.prepare(
        "SELECT tmdb_type, tmdb_id, MAX(tmdb_title), MAX(tmdb_release_date), MAX(tmdb_poster), MAX(tmdb_rating),
                MAX(tmdb_overview), MAX(tmdb_genres), MAX(tmdb_watch_providers), MAX(tmdb_watch_countries)
         FROM media_items WHERE tmdb_id > 0 AND tmdb_type IN ('movie', 'tv') AND tmdb_title IS NOT NULL
         GROUP BY tmdb_type, tmdb_id",
    )?;
    let rows = stmt.query_map([], |r| {
        let (media_type, id): (String, i64) = (r.get(0)?, r.get(1)?);
        let date: Option<String> = r.get(3)?;
        Ok(LibraryItem {
            genres: plain_genres(ids(r.get(7)?)),
            item: DiscoverItem {
                id,
                media_type,
                title: r.get(2)?,
                original_title: None,
                event_date: date.clone(),
                release_date: date,
                poster_path: poster_path(r.get(4)?),
                backdrop_path: None,
                vote_average: r.get::<_, Option<f64>>(5)?.filter(|v| *v > 0.0),
                overview: r.get(6)?,
                popularity: 0.0,
                providers: ids(r.get(8)?),
                countries: r.get::<_, Option<String>>(9)?.and_then(|c| serde_json::from_str(&c).ok()).unwrap_or_default(),
                season: None,
                episode: None,
                new_series: false,
                genres: Vec::new(),
            },
        })
    })?;
    rows.map(|row| row.map(|i| (format!("{}:{}", i.item.media_type, i.item.id), i))).collect()
}

fn known_traits(c: &Connection) -> rusqlite::Result<HashMap<String, Traits>> {
    let mut stmt = c.prepare("SELECT title_key, traits FROM title_traits")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut out = HashMap::new();
    for row in rows {
        let (key, raw) = row?;
        if let Ok(traits) = serde_json::from_str(&raw) {
            out.insert(key, traits);
        }
    }
    Ok(out)
}

/// What they downloaded, latest first, with what came down by itself.
fn downloaded(c: &Connection, user_id: i64) -> rusqlite::Result<Vec<Seed>> {
    let mut stmt = c.prepare(
        "SELECT title_key, title, poster, MAX(done_at) AS last FROM download_log
         WHERE (user_id = ?1 OR user_id IS NULL) AND (title_key LIKE 'movie:%' OR title_key LIKE 'tv:%')
         GROUP BY title_key ORDER BY last DESC, title_key",
    )?;
    let rows = stmt.query_map(params![user_id], |r| {
        Ok(Seed { key: r.get(0)?, title: r.get(1)?, poster_path: poster_path(r.get(2)?), downloaded: true })
    })?;
    rows.collect()
}

/// Titles that came down before the download log existed: nobody knows whose
/// they were, but they are already here.
fn already_here(c: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = c.prepare(
        "SELECT DISTINCT m.tmdb_type || ':' || m.tmdb_id FROM watchlist_grabbed g
         JOIN media_items m ON m.ftp_path = g.ftp_path WHERE m.tmdb_id > 0 AND m.tmdb_type IN ('movie', 'tv')",
    )?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    rows.collect()
}

// ── Likeness ────────────────────────────────────────────────────────────────

/// How telling each trait is: the fewer titles have it, the more.
struct Weights {
    genres: HashMap<i64, f64>,
    keywords: HashMap<i64, f64>,
    people: HashMap<i64, f64>,
}

fn weigh<'a>(titles: usize, of: impl Iterator<Item = &'a Vec<i64>>) -> HashMap<i64, f64> {
    let mut seen: HashMap<i64, usize> = HashMap::new();
    for list in of {
        for id in list {
            *seen.entry(*id).or_default() += 1;
        }
    }
    seen.into_iter().map(|(id, n)| (id, (titles as f64 / n as f64).ln())).collect()
}

/// 0 = nothing in common, 1 = the same traits.
fn alike(a: &[i64], b: &[i64], weights: &HashMap<i64, f64>) -> f64 {
    let sq = |id: &i64| weights.get(id).copied().unwrap_or(0.0).powi(2);
    let common: f64 = a.iter().filter(|id| b.contains(id)).map(sq).sum();
    if common <= 0.0 {
        return 0.0;
    }
    common / (a.iter().map(sq).sum::<f64>() * b.iter().map(sq).sum::<f64>()).sqrt()
}

fn score(seed: &Traits, other: &Traits, key: &String, w: &Weights) -> f64 {
    0.5 * alike(&seed.genres, &other.genres, &w.genres)
        + 0.9 * alike(&seed.keywords, &other.keywords, &w.keywords)
        + 0.5 * alike(&seed.people, &other.people, &w.people)
        + if seed.recommended.contains(key) { 0.5 } else { 0.0 }
        + if seed.similar.contains(key) { 0.15 } else { 0.0 }
}

fn wanted(item: &DiscoverItem, media: DiscoverMedia, provider: Option<i64>) -> bool {
    let type_ok = match media {
        DiscoverMedia::All => true,
        DiscoverMedia::Movie => item.media_type == "movie",
        DiscoverMedia::Tv => item.media_type == "tv",
    };
    type_ok && provider.is_none_or(|p| crate::discover::on_platform(&item.providers, p))
}

/// The rows, latest seeds first. A title shows up in one row only, left for
/// a later seed if it is much closer to it, and never if they already
/// downloaded it.
fn rows(
    library: &HashMap<String, LibraryItem>,
    mut traits: HashMap<String, Traits>,
    seeds: &[Seed],
    skip: &HashSet<String>,
    media: DiscoverMedia,
    provider: Option<i64>,
) -> Vec<Row> {
    // The library knows the genres before TMDB says the rest.
    for (key, title) in library {
        let t = traits.entry(key.clone()).or_default();
        if t.genres.is_empty() {
            t.genres.clone_from(&title.genres);
        }
    }
    let shelf: Vec<&Traits> = library.keys().filter_map(|k| traits.get(k)).collect();
    let weights = Weights {
        genres: weigh(shelf.len(), shelf.iter().map(|t| &t.genres)),
        keywords: weigh(shelf.len(), shelf.iter().map(|t| &t.keywords)),
        people: weigh(shelf.len(), shelf.iter().map(|t| &t.people)),
    };
    let mut used = skip.clone();
    let mut out: Vec<Row> = Vec::new();
    for (at, seed) in seeds.iter().enumerate() {
        if out.len() == MAX_ROWS {
            break;
        }
        let Some(from) = traits.get(&seed.key) else { continue };
        let next: Vec<&Traits> = seeds[at + 1..].iter().take(MAX_ROWS - 1 - out.len()).filter_map(|s| traits.get(&s.key)).collect();
        let mut found: Vec<(f64, &String, &LibraryItem)> = library
            .iter()
            .filter(|(key, i)| !used.contains(*key) && wanted(&i.item, media, provider))
            .filter_map(|(key, i)| {
                let other = traits.get(key)?;
                let s = score(from, other, key, &weights);
                let better = || next.iter().any(|n| score(n, other, key, &weights) > s * MUCH_CLOSER);
                (s >= MIN_SCORE && !better()).then_some((s, key, i))
            })
            .collect();
        if found.len() < MIN_ROW {
            continue;
        }
        let rating = |i: &LibraryItem| i.item.vote_average.unwrap_or(0.0);
        found.sort_by(|a, b| b.0.total_cmp(&a.0).then(rating(b.2).total_cmp(&rating(a.2))).then(a.1.cmp(b.1)));
        found.truncate(ROW_LEN);
        used.extend(found.iter().map(|(_, key, _)| (*key).clone()));
        let items: Vec<LibraryItem> = found.into_iter().map(|(_, _, i)| i.clone()).collect();
        let genres = from
            .genres
            .iter()
            .copied()
            .filter(|g| items.iter().filter(|i| i.genres.contains(g)).count() * 2 >= items.len())
            .take(2)
            .collect();
        out.push(Row { seed: seed.clone(), genres, items });
    }
    out
}

// ── TMDB ────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct Id {
    id: i64,
}
#[derive(Deserialize)]
struct Crew {
    id: i64,
    #[serde(default)]
    job: String,
}
#[derive(Deserialize, Default)]
struct Keywords {
    /// Films say `keywords`; series, `results`.
    #[serde(default, alias = "results")]
    keywords: Vec<Id>,
}
#[derive(Deserialize, Default)]
struct Credits {
    #[serde(default)]
    cast: Vec<Id>,
    #[serde(default)]
    crew: Vec<Crew>,
}
#[derive(Deserialize, Default)]
struct Page {
    #[serde(default)]
    results: Vec<Id>,
}
#[derive(Deserialize)]
struct RawTitle {
    #[serde(default)]
    genres: Vec<Id>,
    #[serde(default)]
    keywords: Keywords,
    #[serde(default)]
    credits: Credits,
    #[serde(default)]
    recommendations: Page,
    #[serde(default)]
    similar: Page,
}

fn to_traits(kind: &str, raw: RawTitle) -> Traits {
    let list = |ids: Vec<Id>| ids.into_iter().map(|i| i.id).collect::<Vec<_>>();
    let keys = |page: Page| page.results.into_iter().map(|i| format!("{kind}:{}", i.id)).collect();
    let mut people: Vec<i64> = raw.credits.cast.into_iter().take(CAST).map(|p| p.id).collect();
    for p in raw.credits.crew.into_iter().filter(|p| p.job == "Director") {
        if !people.contains(&p.id) {
            people.push(p.id);
        }
    }
    Traits {
        genres: plain_genres(list(raw.genres)),
        keywords: list(raw.keywords.keywords),
        people,
        recommended: keys(raw.recommendations),
        similar: keys(raw.similar),
    }
}

async fn fetch(db: Db, api_key: String, key: String) -> Result<(), String> {
    let (kind, id) = parse_key(&key).ok_or("clave")?;
    let url = format!(
        "https://api.themoviedb.org/3/{kind}/{id}?append_to_response=keywords,credits,recommendations,similar&api_key={api_key}"
    );
    let raw: RawTitle = crate::tmdb::fetch_json_with_retry(&url, "recommend").await?;
    let json = serde_json::to_string(&to_traits(kind, raw)).map_err(|e| e.to_string())?;
    db.conn()?
        .execute("INSERT OR REPLACE INTO title_traits (title_key, traits) VALUES (?1, ?2)", params![key, json])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Asks TMDB about `keys`, a few at a time. What fails is asked again next time.
async fn learn(db: &Db, api_key: &str, keys: Vec<String>) {
    let mut left = keys.into_iter();
    let mut set = tokio::task::JoinSet::new();
    loop {
        while set.len() < PARALLEL {
            let Some(key) = left.next() else { break };
            set.spawn(fetch(db.clone(), api_key.to_string(), key));
        }
        if set.join_next().await.is_none() {
            return;
        }
    }
}

/// One at a time: several people may open the page at once.
static LEARNING: AtomicBool = AtomicBool::new(false);

fn learn_library(db: &Db, api_key: String, missing: Vec<String>) {
    if missing.is_empty() || LEARNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let db = db.clone();
    tokio::spawn(async move {
        learn(&db, &api_key, missing).await;
        LEARNING.store(false, Ordering::SeqCst);
    });
}

/// Rows for one person. The first time, the library's traits are still on
/// their way and the rows go by genre; the next ones have it all.
pub async fn recommend(
    db: &Db,
    user_id: i64,
    media: DiscoverMedia,
    provider: Option<i64>,
    extra: Vec<String>,
) -> Result<Vec<Row>, String> {
    // Without a key the rows still work, by genre.
    let api_key = db.load_config().map(|c| c.tmdb_api_key.trim().to_string()).unwrap_or_default();
    let err = |e: rusqlite::Error| e.to_string();
    let (shelf, mine, here, traits) = {
        let c = db.conn()?;
        (library(&c).map_err(err)?, downloaded(&c, user_id).map_err(err)?, already_here(&c).map_err(err)?, known_traits(&c).map_err(err)?)
    };
    let skip: HashSet<String> = mine.iter().map(|s| s.key.clone()).chain(here).chain(extra.iter().cloned()).collect();
    let mut seeds: Vec<Seed> = mine.into_iter().take(MAX_SEEDS).collect();
    for key in extra {
        if seeds.len() < MAX_SEEDS && !seeds.iter().any(|s| s.key == key) {
            let known = shelf.get(&key);
            seeds.push(Seed {
                title: known.map(|i| i.item.title.clone()).unwrap_or_default(),
                poster_path: known.and_then(|i| i.item.poster_path.clone()),
                key,
                downloaded: false,
            });
        }
    }
    if seeds.is_empty() {
        return Ok(Vec::new());
    }
    let mut traits = traits;
    if !api_key.is_empty() {
        let unknown: Vec<String> = seeds.iter().filter(|s| !traits.contains_key(&s.key)).map(|s| s.key.clone()).collect();
        if !unknown.is_empty() {
            learn(db, &api_key, unknown).await;
            traits = known_traits(&*db.conn()?).map_err(err)?;
        }
        learn_library(db, api_key, shelf.keys().filter(|k| !traits.contains_key(*k)).cloned().collect());
    }
    tokio::task::spawn_blocking(move || rows(&shelf, traits, &seeds, &skip, media, provider))
        .await
        .map_err(|e| e.to_string())
}

/// `media_type`, `provider` and `extra` as the interface sends them.
pub fn parse(media_type: &str, provider: Option<i64>, extra: &str) -> Result<(DiscoverMedia, Option<i64>, Vec<String>), &'static str> {
    Ok((
        DiscoverMedia::parse(media_type).ok_or("Tipo de contenido desconocido.")?,
        crate::discover::parse_provider(provider).map_err(|_| "Plataforma desconocida.")?,
        parse_extra(extra).map_err(|_| "Títulos no válidos.")?,
    ))
}

#[tauri::command]
pub async fn get_recommendations(
    db: tauri::State<'_, Db>,
    media_type: String,
    provider: Option<i64>,
    extra: String,
) -> Result<Vec<Row>, String> {
    let (media, provider, extra) = parse(&media_type, provider, &extra)?;
    recommend(&db, 0, media, provider, extra).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Films 1-6 are heists, 7-12 comedies; 20 is a heist series on Netflix.
    fn db() -> Db {
        let db = Db::in_memory_for_tests();
        {
            let c = db.conn().expect("conn");
            for id in 1..=12 {
                let genres = if id <= 6 { "[28,80]" } else { "[35]" };
                c.execute(
                    "INSERT INTO media_items (ftp_path, account_id, filename, tmdb_type, tmdb_id, tmdb_title, tmdb_genres, tmdb_poster)
                     VALUES (?1, 1, 'f', 'movie', ?2, ?3, ?4, 'https://image.tmdb.org/t/p/w500/p.jpg')",
                    params![format!("/m{id}"), id, format!("Peli {id}"), genres],
                )
                .expect("media");
            }
            c.execute(
                "INSERT INTO media_items (ftp_path, account_id, filename, tmdb_type, tmdb_id, tmdb_title, tmdb_genres, tmdb_watch_providers)
                 VALUES ('/t20', 1, 'f', 'tv', 20, 'Serie', '[28,80]', '[8]')",
                [],
            )
            .expect("tv");
        }
        db
    }

    fn log(db: &Db, user: Option<i64>, key: &str, at: i64) {
        db.conn()
            .expect("conn")
            .execute(
                "INSERT INTO download_log (user_id, title_key, title, media_type, bytes, done_at) VALUES (?1, ?2, ?2, 'movie', 1, ?3)",
                params![user, key, at],
            )
            .expect("log");
    }

    async fn get(db: &Db, user: i64, extra: &[&str]) -> Vec<Row> {
        recommend(db, user, DiscoverMedia::All, None, extra.iter().map(|k| k.to_string()).collect()).await.expect("rows")
    }

    fn keys(row: &Row) -> Vec<String> {
        row.items.iter().map(|i| format!("{}:{}", i.item.media_type, i.item.id)).collect()
    }

    #[tokio::test]
    async fn rows_come_from_what_each_one_downloaded() {
        let db = db();
        log(&db, Some(0), "movie:1", 10);
        log(&db, Some(7), "movie:7", 20);
        let mine = get(&db, 0, &[]).await;
        assert_eq!(mine.len(), 1);
        assert_eq!((mine[0].seed.key.as_str(), mine[0].seed.downloaded), ("movie:1", true));
        assert_eq!(keys(&mine[0]), ["movie:2", "movie:3", "movie:4", "movie:5", "movie:6", "tv:20"]);
        assert_eq!(mine[0].genres, [28, 80]);
        assert_eq!(mine[0].items[0].item.poster_path.as_deref(), Some("/p.jpg"));
        let theirs = get(&db, 7, &[]).await;
        assert_eq!(theirs[0].seed.key, "movie:7");
        assert!(get(&db, 9, &[]).await.is_empty(), "nothing downloaded, nothing said");
    }

    #[tokio::test]
    async fn never_what_they_have_nor_the_same_title_twice() {
        let db = db();
        log(&db, Some(0), "movie:1", 10);
        log(&db, None, "movie:2", 20);
        let rows = get(&db, 0, &[]).await;
        assert_eq!(rows.len(), 1, "the second heist has nothing left to show");
        assert_eq!(rows[0].seed.key, "movie:2", "latest first");
        assert_eq!(keys(&rows[0]), ["movie:3", "movie:4", "movie:5", "movie:6", "tv:20"]);
    }

    #[tokio::test]
    async fn nor_what_came_down_before_the_log() {
        let db = db();
        log(&db, Some(0), "movie:1", 10);
        db.conn()
            .expect("conn")
            .execute("INSERT INTO watchlist_grabbed (ftp_relative_path, ftp_path, grabbed_at) VALUES ('m3', '/m3', 'x')", [])
            .expect("grabbed");
        assert_eq!(keys(&get(&db, 0, &[]).await[0]), ["movie:2", "movie:4", "movie:5", "movie:6", "tv:20"]);
    }

    #[tokio::test]
    async fn asked_or_followed_titles_fill_in() {
        let db = db();
        log(&db, Some(0), "movie:1", 10);
        let rows = get(&db, 0, &["movie:8", "movie:999"]).await;
        assert_eq!(rows.iter().map(|r| (r.seed.key.as_str(), r.seed.downloaded)).collect::<Vec<_>>(), [("movie:1", true), ("movie:8", false)]);
        assert!(!keys(&rows[1]).contains(&"movie:8".to_string()));
    }

    #[tokio::test]
    async fn filters_leave_out_rows_too_short() {
        let db = db();
        log(&db, Some(0), "movie:1", 10);
        let only = |media, provider| recommend(&db, 0, media, provider, Vec::new());
        assert_eq!(only(DiscoverMedia::Movie, None).await.expect("films")[0].items.len(), 5);
        assert!(only(DiscoverMedia::Tv, None).await.expect("tv").is_empty());
        assert!(only(DiscoverMedia::All, Some(8)).await.expect("netflix").is_empty());
    }

    #[test]
    fn a_rare_keyword_beats_a_shared_genre() {
        let db = db();
        let shelf = library(&db.conn().expect("conn")).expect("library");
        let traits = HashMap::from([
            ("movie:1".to_string(), Traits { genres: vec![28, 80], keywords: vec![5], ..Traits::default() }),
            ("movie:6".to_string(), Traits { genres: vec![28, 80], keywords: vec![5], ..Traits::default() }),
        ]);
        let seed = Seed { key: "movie:1".into(), title: String::new(), poster_path: None, downloaded: true };
        let skip = HashSet::from(["movie:1".to_string()]);
        let got = rows(&shelf, traits, &[seed], &skip, DiscoverMedia::All, None);
        assert_eq!(keys(&got[0])[0], "movie:6");
    }

    #[test]
    fn a_title_goes_to_the_seed_it_is_closest_to() {
        let db = db();
        let shelf = library(&db.conn().expect("conn")).expect("library");
        let of = |keywords: &[i64]| Traits { genres: vec![28, 80], keywords: keywords.to_vec(), ..Traits::default() };
        let traits = HashMap::from([
            ("movie:90".to_string(), of(&[1])),
            ("movie:91".to_string(), of(&[5])),
            ("movie:6".to_string(), of(&[5])),
        ]);
        let seed = |key: &str| Seed { key: key.into(), title: String::new(), poster_path: None, downloaded: true };
        let got = rows(&shelf, traits, &[seed("movie:90"), seed("movie:91")], &HashSet::new(), DiscoverMedia::All, None);
        assert!(!keys(&got[0]).contains(&"movie:6".to_string()));
    }

    #[test]
    fn reads_tmdb_films_and_series() {
        let film: RawTitle = serde_json::from_str(
            r#"{"genres":[{"id":28,"name":"x"}],"keywords":{"keywords":[{"id":1}]},"recommendations":{"results":[{"id":9}]},
                "credits":{"cast":[{"id":3}],"crew":[{"id":4,"job":"Director"},{"id":5,"job":"Editor"}]}}"#,
        )
        .expect("film");
        let t = to_traits("movie", film);
        assert_eq!((t.genres, t.keywords, t.people, t.recommended), (vec![28], vec![1], vec![3, 4], vec!["movie:9".to_string()]));
        let show: RawTitle = serde_json::from_str(r#"{"genres":[{"id":10759}],"keywords":{"results":[{"id":2}]}}"#).expect("show");
        let t = to_traits("tv", show);
        assert_eq!((t.genres, t.keywords), (vec![28, 12], vec![2]));
    }

    #[test]
    fn refuses_odd_titles() {
        assert_eq!(parse_extra("movie:1, tv:2,").expect("ok"), ["movie:1", "tv:2"]);
        assert_eq!(parse_extra("").expect("none"), Vec::<String>::new());
        for bad in ["movie:0", "person:1", "movie:1/../x", "movie"] {
            assert!(parse_extra(bad).is_err(), "{bad}");
        }
        assert!(parse_extra(&vec!["movie:1"; MAX_EXTRA + 1].join(",")).is_err());
    }
}
