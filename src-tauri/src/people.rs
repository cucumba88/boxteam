//! Who made and who acts in each title of the library.
//!
//! TMDB is asked once per film or series, in the background, so a library
//! indexed before this existed fills up by itself; a title opened before its
//! turn comes is asked about right then. Everything else (a title's cast, who
//! is in the library, what there is of someone) is answered from here.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::Db;

pub const TABLES_SQL: &str = "
CREATE TABLE IF NOT EXISTS people (
    id     INTEGER PRIMARY KEY,
    name   TEXT NOT NULL,
    -- As it is searched: no accents, no capitals.
    folded TEXT NOT NULL,
    photo  TEXT
);
CREATE TABLE IF NOT EXISTS title_people (
    title_key TEXT    NOT NULL,
    -- 'director' (who created it, for a series) or 'cast'.
    role      TEXT    NOT NULL,
    ord       INTEGER NOT NULL,
    person_id INTEGER NOT NULL,
    character TEXT,
    PRIMARY KEY (title_key, role, ord)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_title_people_person ON title_people (person_id);
-- All that TITLE_KEY_SQL needs, so the library's titles are read from here.
CREATE INDEX IF NOT EXISTS idx_media_title_key ON media_items (tmdb_id, tmdb_type, media_type);
CREATE TABLE IF NOT EXISTS title_people_checked (
    title_key  TEXT PRIMARY KEY,
    checked_at INTEGER NOT NULL,
    found      INTEGER NOT NULL
);";

/// Kept per title, in billing order.
const MAX_CAST: usize = 20;
const MAX_DIRECTORS: usize = 6;
/// Titles asked to TMDB at once.
const PARALLEL: usize = 4;
/// Failures in a row after which TMDB is left alone until the next pass.
const GIVE_UP_AFTER: usize = 8;
/// Casts grow (new seasons, films announced early): asked again after this.
const DAY: i64 = 24 * 60 * 60;
const FRESH_FOR: i64 = 90 * DAY;
const EMPTY_FRESH_FOR: i64 = 7 * DAY;
const MAX_NAMED: i64 = 50;
const MAX_POPULAR: i64 = 24;

/// `media_items` → the title it belongs to ("movie:603"). The same rule as
/// `titleKey` in src/features/people/titleKey.ts.
const TITLE_KEY_SQL: &str = "(CASE
    WHEN tmdb_type = 'tv' THEN 'tv:' WHEN tmdb_type = 'movie' THEN 'movie:'
    WHEN media_type IN ('tv', 'classic_tv') THEN 'tv:' ELSE 'movie:' END || tmdb_id)";

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Credit {
    pub id: i64,
    pub name: String,
    /// TMDB image path ("/abc.jpg").
    pub photo: Option<String>,
    pub character: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Credits {
    /// Directors of a film, creators of a series.
    pub directors: Vec<Credit>,
    pub cast: Vec<Credit>,
}

/// Someone in the library, with the titles there are of theirs.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Person {
    pub id: i64,
    pub name: String,
    pub photo: Option<String>,
    /// "movie:603", "tv:1399"…
    pub titles: Vec<String>,
    /// What was searched is a whole name of theirs or more ("cruz", "tom cr"),
    /// not just how one starts ("cru").
    pub whole: bool,
}

/// The library's sections; anything else is refused.
pub fn parse_section(raw: &str) -> Option<&'static str> {
    ["movie", "classic", "tv", "classic_tv", "documentary"]
        .into_iter()
        .find(|s| *s == raw)
}

// ── TMDB ────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct RawRole {
    #[serde(default)]
    character: Option<String>,
}

#[derive(Deserialize)]
struct RawPerson {
    id: i64,
    #[serde(default)]
    name: String,
    profile_path: Option<String>,
    #[serde(default)]
    character: Option<String>,
    /// Series: one per character, the longest first.
    #[serde(default)]
    roles: Vec<RawRole>,
    #[serde(default)]
    job: String,
    #[serde(default)]
    order: i64,
}

#[derive(Deserialize, Default)]
struct RawCredits {
    #[serde(default)]
    cast: Vec<RawPerson>,
    #[serde(default)]
    crew: Vec<RawPerson>,
}

#[derive(Deserialize)]
struct RawTitle {
    #[serde(default)]
    created_by: Vec<RawPerson>,
    /// Films say `credits`; series, `aggregate_credits` (every season).
    #[serde(default, alias = "aggregate_credits")]
    credits: RawCredits,
}

fn to_credits(raw: RawTitle, is_tv: bool) -> Credits {
    let filled = |s: Option<String>| s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let pick = |people: Vec<RawPerson>, max: usize| {
        let mut seen = HashSet::new();
        people
            .into_iter()
            .filter(|p| p.id > 0 && !p.name.trim().is_empty() && seen.insert(p.id))
            .take(max)
            .map(|p| Credit {
                id: p.id,
                name: p.name.trim().to_string(),
                photo: filled(p.profile_path),
                character: filled(p.character)
                    .or_else(|| p.roles.into_iter().find_map(|r| filled(r.character))),
            })
            .collect::<Vec<_>>()
    };
    let mut cast = raw.credits.cast;
    cast.sort_by_key(|p| p.order);
    let directors = if is_tv {
        raw.created_by
    } else {
        raw.credits
            .crew
            .into_iter()
            .filter(|p| p.job == "Director")
            .collect()
    };
    Credits {
        directors: pick(directors, MAX_DIRECTORS),
        cast: pick(cast, MAX_CAST),
    }
}

/// Without a single letter from a to z: "Ольга Куриленко", "정우성".
fn other_alphabet(text: &str) -> bool {
    !text.chars().any(|ch| ch.is_ascii_alphabetic())
}

fn people_of(credits: &Credits) -> impl Iterator<Item = &Credit> {
    credits.directors.iter().chain(&credits.cast)
}

/// Those written in another alphabet, with their name in English: nobody
/// would find them otherwise. The rest stay in Spanish.
fn with_readable_names(mut credits: Credits, english: &Credits) -> Credits {
    let known: HashMap<i64, &Credit> = people_of(english).map(|p| (p.id, p)).collect();
    for p in credits.directors.iter_mut().chain(&mut credits.cast) {
        let Some(en) = known.get(&p.id) else { continue };
        if other_alphabet(&p.name) {
            p.name = en.name.clone();
        }
    }
    credits
}

async fn ask_tmdb(api_key: &str, key: &str) -> Result<Credits, String> {
    let credits = ask_tmdb_in("es-ES", api_key, key).await?;
    if !people_of(&credits).any(|p| other_alphabet(&p.name)) {
        return Ok(credits);
    }
    // TMDB falls back to the original name when it has none in Spanish.
    let english = ask_tmdb_in("en-US", api_key, key).await?;
    Ok(with_readable_names(credits, &english))
}

async fn ask_tmdb_in(language: &str, api_key: &str, key: &str) -> Result<Credits, String> {
    let (kind, id) = key.split_once(':').ok_or("clave")?;
    let is_tv = kind == "tv";
    let credits = if is_tv {
        "aggregate_credits"
    } else {
        "credits"
    };
    let url = format!(
        "https://api.themoviedb.org/3/{kind}/{id}?language={language}&append_to_response={credits}&api_key={api_key}"
    );
    match crate::tmdb::fetch_json_with_retry::<RawTitle>(&url, "credits").await {
        Ok(raw) => Ok(to_credits(raw, is_tv)),
        // No longer on TMDB: nobody to show, and no point in asking every pass.
        Err(e) if e.contains("(HTTP 404)") => Ok(Credits::default()),
        Err(e) => Err(e.replace(api_key, "***")),
    }
}

// ── Library ─────────────────────────────────────────────────────────────────

fn store(c: &mut Connection, key: &str, credits: &Credits, now: i64) -> rusqlite::Result<()> {
    let tx = c.transaction()?;
    tx.execute(
        "DELETE FROM title_people WHERE title_key = ?1",
        params![key],
    )?;
    for (role, people) in [("director", &credits.directors), ("cast", &credits.cast)] {
        for (ord, p) in people.iter().enumerate() {
            tx.execute(
                "INSERT INTO people (id, name, folded, photo) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (id) DO UPDATE SET name = excluded.name, folded = excluded.folded, photo = excluded.photo",
                params![p.id, p.name, crate::tmdb::normalise(&p.name), p.photo],
            )?;
            tx.execute(
                "INSERT INTO title_people (title_key, role, ord, person_id, character) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![key, role, ord as i64, p.id, p.character],
            )?;
        }
    }
    let found = !(credits.directors.is_empty() && credits.cast.is_empty());
    tx.execute(
        "INSERT OR REPLACE INTO title_people_checked (title_key, checked_at, found) VALUES (?1, ?2, ?3)",
        params![key, now, found],
    )?;
    tx.commit()
}

fn stored(c: &Connection, key: &str) -> rusqlite::Result<Option<Credits>> {
    let known = c
        .query_row(
            "SELECT 1 FROM title_people_checked WHERE title_key = ?1",
            params![key],
            |_| Ok(()),
        )
        .optional()?;
    if known.is_none() {
        return Ok(None);
    }
    let mut stmt = c.prepare(
        "SELECT t.role, p.id, p.name, p.photo, t.character FROM title_people t
         JOIN people p ON p.id = t.person_id WHERE t.title_key = ?1 ORDER BY t.role, t.ord",
    )?;
    let rows = stmt.query_map(params![key], |r| {
        let credit = Credit {
            id: r.get(1)?,
            name: r.get(2)?,
            photo: r.get(3)?,
            character: r.get(4)?,
        };
        Ok((r.get::<_, String>(0)?, credit))
    })?;
    let mut out = Credits::default();
    for row in rows {
        let (role, credit) = row?;
        if role == "director" {
            out.directors.push(credit)
        } else {
            out.cast.push(credit)
        }
    }
    Ok(Some(out))
}

/// 0.38.0 stored some names in another alphabet: their titles are asked again
/// on the next pass, and keep what they have until then.
pub fn ask_again_other_alphabets(c: &Connection) -> rusqlite::Result<usize> {
    c.execute(
        "UPDATE title_people_checked SET checked_at = 0 WHERE title_key IN (
            SELECT t.title_key FROM title_people t JOIN people p ON p.id = t.person_id
            WHERE p.name NOT GLOB '*[A-Za-z]*')",
        [],
    )
}

/// Library titles never asked about, then the ones asked long ago.
fn pending(c: &Connection, now: i64) -> rusqlite::Result<Vec<String>> {
    let mut stmt = c.prepare(&format!(
        "SELECT lib.key FROM (
            SELECT {TITLE_KEY_SQL} AS key, MAX(id) AS newest FROM media_items WHERE tmdb_id > 0 GROUP BY 1
         ) lib
         LEFT JOIN title_people_checked k ON k.title_key = lib.key
         WHERE k.title_key IS NULL OR k.checked_at < ?1 - (CASE k.found WHEN 1 THEN ?2 ELSE ?3 END)
         ORDER BY k.title_key IS NOT NULL, lib.newest DESC"
    ))?;
    let rows = stmt.query_map(params![now, FRESH_FOR, EMPTY_FRESH_FOR], |r| r.get(0))?;
    rows.collect()
}

fn in_library(c: &Connection, tmdb_id: i64, key: &str) -> rusqlite::Result<bool> {
    c.query_row(
        &format!(
            "SELECT EXISTS (SELECT 1 FROM media_items WHERE tmdb_id = ?1 AND {TITLE_KEY_SQL} = ?2)"
        ),
        params![tmdb_id, key],
        |r| r.get(0),
    )
}

/// Who to look for.
enum Who<'a> {
    Id(i64),
    /// The start of any of their names, already folded.
    Named(&'a str),
    /// Those with the most titles.
    Popular,
}

/// The ones with the most credits in a section. Someone who directs and acts
/// in the same title counts twice here: `find` counts the titles.
fn popular(c: &Connection, section: Option<&str>) -> rusqlite::Result<Vec<i64>> {
    let mut stmt = c.prepare(&format!(
        "WITH lib AS MATERIALIZED (
            SELECT DISTINCT {TITLE_KEY_SQL} AS key FROM media_items
            WHERE tmdb_id > 0 AND (?1 IS NULL OR media_type = ?1))
         SELECT t.person_id FROM lib CROSS JOIN title_people t ON t.title_key = lib.key
         GROUP BY t.person_id ORDER BY COUNT(*) DESC, MIN(t.ord) LIMIT ?2"
    ))?;
    let rows = stmt.query_map(params![section, MAX_POPULAR * 3], |r| r.get(0))?;
    rows.collect()
}

/// People with something in the library (in one section, or anywhere): those
/// with that whole name first, and then by titles.
fn find(c: &Connection, who: Who, section: Option<&str>) -> rusqlite::Result<Vec<Person>> {
    let (chosen, name, limit) = match who {
        Who::Id(id) => (format!("p.id = {id}"), "", 1),
        Who::Named(name) => (
            "' ' || p.folded LIKE '% ' || ?2 || '%'".to_string(),
            name,
            MAX_NAMED,
        ),
        Who::Popular => {
            let ids: Vec<String> = popular(c, section)?.iter().map(i64::to_string).collect();
            (format!("p.id IN ({})", ids.join(",")), "", MAX_POPULAR)
        }
    };
    // From the person to their titles, and each one looked up in the library:
    // going through the whole library took 0.15 s with 60,000 files.
    let mut stmt = c.prepare(&format!(
        "SELECT p.id, p.name, p.photo, GROUP_CONCAT(DISTINCT t.title_key), COUNT(DISTINCT t.title_key) AS n,
                ?2 <> '' AND (instr(?2, ' ') > 0 OR ' ' || p.folded || ' ' LIKE '% ' || ?2 || ' %') AS whole
         FROM people p CROSS JOIN title_people t ON t.person_id = p.id
         WHERE {chosen} AND EXISTS (
            SELECT 1 FROM media_items
            WHERE tmdb_id = CAST(substr(t.title_key, instr(t.title_key, ':') + 1) AS INTEGER)
              AND {TITLE_KEY_SQL} = t.title_key AND (?1 IS NULL OR media_type = ?1))
         GROUP BY p.id ORDER BY whole DESC, n DESC, MIN(t.ord), p.name LIMIT ?3"
    ))?;
    let rows = stmt.query_map(params![section, name, limit], |r| {
        let titles: String = r.get(3)?;
        Ok(Person {
            id: r.get(0)?,
            name: r.get(1)?,
            photo: r.get(2)?,
            titles: titles.split(',').map(str::to_string).collect(),
            whole: r.get(5)?,
        })
    })?;
    rows.collect()
}

/// Cast and direction of a title of the library.
pub async fn credits(db: &Db, media: &'static str, tmdb_id: i64) -> Result<Credits, String> {
    let key = format!("{media}:{tmdb_id}");
    {
        let c = db.conn()?;
        if let Some(credits) = stored(&c, &key).map_err(|e| e.to_string())? {
            return Ok(credits);
        }
        if !in_library(&c, tmdb_id, &key).map_err(|e| e.to_string())? {
            return Ok(Credits::default());
        }
    }
    let api_key = db.load_config()?.tmdb_api_key.trim().to_string();
    if api_key.is_empty() {
        return Ok(Credits::default());
    }
    let credits = ask_tmdb(&api_key, &key).await.map_err(|e| {
        eprintln!("[people] {e}");
        "No se ha podido buscar el reparto en TMDB.".to_string()
    })?;
    store(
        &mut *db.conn()?,
        &key,
        &credits,
        chrono::Utc::now().timestamp(),
    )
    .map_err(|e| e.to_string())?;
    Ok(credits)
}

pub fn search(db: &Db, query: &str, section: Option<&str>) -> Result<Vec<Person>, String> {
    let name = crate::tmdb::normalise(query);
    let who = match name.as_str() {
        "" if query.trim().is_empty() => Who::Popular,
        // Only signs: that is nobody's name.
        "" => return Ok(Vec::new()),
        name => Who::Named(name),
    };
    find(&*db.conn()?, who, section).map_err(|e| e.to_string())
}

pub fn person(db: &Db, id: i64) -> Result<Option<Person>, String> {
    find(&*db.conn()?, Who::Id(id), None)
        .map(|found| found.into_iter().next())
        .map_err(|e| e.to_string())
}

/// One pass at a time.
static LEARNING: AtomicBool = AtomicBool::new(false);

struct Pass;
impl Drop for Pass {
    fn drop(&mut self) {
        LEARNING.store(false, Ordering::SeqCst);
    }
}

/// Asks TMDB about the titles that are missing, a few at a time. What fails
/// is asked again on the next pass. Does nothing once the library is complete.
pub async fn learn_library(db: Db) -> Result<usize, String> {
    let api_key = db.load_config()?.tmdb_api_key.trim().to_string();
    if api_key.is_empty() || LEARNING.swap(true, Ordering::SeqCst) {
        return Ok(0);
    }
    let _pass = Pass;
    let missing =
        pending(&*db.conn()?, chrono::Utc::now().timestamp()).map_err(|e| e.to_string())?;
    let mut left = missing.into_iter();
    let mut set = tokio::task::JoinSet::new();
    let (mut done, mut failed_in_a_row) = (0, 0);
    loop {
        while set.len() < PARALLEL && failed_in_a_row < GIVE_UP_AFTER {
            let Some(key) = left.next() else { break };
            let api_key = api_key.clone();
            set.spawn(async move { (ask_tmdb(&api_key, &key).await, key) });
        }
        let Some(answer) = set.join_next().await else {
            break;
        };
        match answer {
            Ok((Ok(credits), key)) => {
                store(
                    &mut *db.conn()?,
                    &key,
                    &credits,
                    chrono::Utc::now().timestamp(),
                )
                .map_err(|e| e.to_string())?;
                failed_in_a_row = 0;
                done += 1;
            }
            Ok((Err(e), key)) => {
                eprintln!("[people] {key}: {e}");
                failed_in_a_row += 1;
            }
            Err(e) => eprintln!("[people] {e}"),
        }
    }
    if done > 0 {
        println!("[people] cast and direction of {done} title(s)");
    }
    Ok(done)
}

// ── Desktop ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_title_credits(
    state: tauri::State<'_, Db>,
    media_type: String,
    tmdb_id: i64,
) -> Result<Credits, String> {
    let media =
        crate::trailers::parse_media(&media_type).ok_or("Tipo de contenido desconocido.")?;
    credits(state.inner(), media, tmdb_id).await
}

#[tauri::command]
pub async fn search_people(
    state: tauri::State<'_, Db>,
    query: String,
    section: Option<String>,
) -> Result<Vec<Person>, String> {
    let section = match section.as_deref() {
        Some(raw) => Some(parse_section(raw).ok_or("Sección desconocida.")?),
        None => None,
    };
    search(state.inner(), &query, section)
}

#[tauri::command]
pub async fn get_person(state: tauri::State<'_, Db>, id: i64) -> Result<Option<Person>, String> {
    person(state.inner(), id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE media_items (id INTEGER PRIMARY KEY, tmdb_id INTEGER, tmdb_type TEXT, media_type TEXT);")
            .unwrap();
        c.execute_batch(TABLES_SQL).unwrap();
        c.execute_batch(
            "INSERT INTO media_items (tmdb_id, tmdb_type, media_type) VALUES
                (1, 'movie', 'movie'), (1, 'movie', 'movie'), (2, 'movie', 'classic'),
                (1, 'tv', 'tv'), (3, 'documentary', 'documentary'), (NULL, NULL, 'movie');",
        )
        .unwrap();
        c
    }

    fn credit(id: i64, name: &str, character: Option<&str>) -> Credit {
        Credit {
            id,
            name: name.into(),
            photo: None,
            character: character.map(str::to_string),
        }
    }

    fn cast(people: &[Credit]) -> Credits {
        Credits {
            directors: Vec::new(),
            cast: people.to_vec(),
        }
    }

    #[test]
    fn film_credits_keep_directors_and_billing_order() {
        let raw: RawTitle = serde_json::from_str(
            r#"{"created_by": [], "credits": {
                "cast": [
                    {"id": 2, "name": "Second", "profile_path": null, "character": "", "order": 1},
                    {"id": 1, "name": "First", "profile_path": "/a.jpg", "character": "Neo", "order": 0},
                    {"id": 1, "name": "First", "profile_path": "/a.jpg", "character": "Clone", "order": 2}],
                "crew": [
                    {"id": 8, "name": "Writer", "profile_path": null, "job": "Writer"},
                    {"id": 9, "name": "Boss", "profile_path": null, "job": "Director"}]}}"#,
        )
        .unwrap();
        let got = to_credits(raw, false);
        assert_eq!(got.directors, vec![credit(9, "Boss", None)]);
        assert_eq!(
            got.cast,
            vec![
                Credit {
                    photo: Some("/a.jpg".into()),
                    ..credit(1, "First", Some("Neo"))
                },
                credit(2, "Second", None)
            ]
        );
    }

    #[test]
    fn series_credits_use_creators_and_every_season() {
        let raw: RawTitle = serde_json::from_str(
            r#"{"created_by": [{"id": 5, "name": "Creator", "profile_path": null}],
                "aggregate_credits": {
                    "cast": [{"id": 1, "name": "Lead", "profile_path": null, "order": 0,
                              "roles": [{"character": "", "episode_count": 1}, {"character": "Walter", "episode_count": 62}]}],
                    "crew": [{"id": 6, "name": "Somebody", "profile_path": null, "jobs": [{"job": "Director"}]}]}}"#,
        )
        .unwrap();
        let got = to_credits(raw, true);
        assert_eq!(got.directors, vec![credit(5, "Creator", None)]);
        assert_eq!(got.cast, vec![credit(1, "Lead", Some("Walter"))]);
    }

    #[test]
    fn names_in_another_alphabet_come_in_english() {
        let spanish = Credits {
            directors: vec![credit(1, "정우성", None)],
            cast: vec![
                credit(2, "Ольга Куриленко", Some("Vera")),
                credit(3, "Penélope Cruz", Some("Ana")),
                credit(4, "張震", None),
            ],
        };
        let english = Credits {
            directors: vec![credit(1, "Jung Woo-sung", None)],
            cast: vec![
                credit(2, "Olga Kurylenko", Some("Vera (voice)")),
                credit(3, "Penelope Cruz", Some("Anna")),
            ],
        };
        let got = with_readable_names(spanish, &english);
        assert_eq!(got.directors, [credit(1, "Jung Woo-sung", None)]);
        assert_eq!(
            got.cast,
            [
                credit(2, "Olga Kurylenko", Some("Vera")),
                credit(3, "Penélope Cruz", Some("Ana")),
                credit(4, "張震", None),
            ]
        );
    }

    #[test]
    fn titles_with_names_in_another_alphabet_are_asked_again() {
        let mut c = library();
        let olga = cast(&[credit(1, "Ольга Куриленко", None)]);
        store(&mut c, "movie:1", &olga, 1000).unwrap();
        for key in ["movie:2", "movie:3", "tv:1"] {
            store(&mut c, key, &cast(&[credit(2, "Ana", None)]), 1000).unwrap();
        }
        assert_eq!(ask_again_other_alphabets(&c).unwrap(), 1);
        let now = FRESH_FOR + 500;
        assert_eq!(pending(&c, now).unwrap(), ["movie:1"]);
        assert_eq!(stored(&c, "movie:1").unwrap(), Some(olga));
    }

    #[test]
    fn every_library_title_is_asked_once_until_it_gets_old() {
        let mut c = library();
        // Newest first; the film and the series with the same number are two.
        assert_eq!(
            pending(&c, 1000).unwrap(),
            ["movie:3", "tv:1", "movie:2", "movie:1"]
        );
        store(&mut c, "movie:1", &cast(&[credit(1, "Ana", None)]), 1000).unwrap();
        store(&mut c, "movie:2", &Credits::default(), 1000).unwrap();
        assert_eq!(pending(&c, 1000).unwrap(), ["movie:3", "tv:1"]);
        // One without anybody is asked again much sooner.
        assert_eq!(
            pending(&c, 1001 + EMPTY_FRESH_FOR).unwrap(),
            ["movie:3", "tv:1", "movie:2"]
        );
        assert_eq!(
            pending(&c, 1001 + FRESH_FOR).unwrap(),
            ["movie:3", "tv:1", "movie:2", "movie:1"]
        );
    }

    #[test]
    fn stored_credits_come_back_and_are_replaced() {
        let mut c = library();
        assert_eq!(stored(&c, "movie:1").unwrap(), None);
        let first = Credits {
            directors: vec![credit(1, "Ana", None)],
            cast: vec![credit(1, "Ana", Some("Eva")), credit(2, "Luis", None)],
        };
        store(&mut c, "movie:1", &first, 1).unwrap();
        assert_eq!(stored(&c, "movie:1").unwrap(), Some(first));
        store(&mut c, "movie:1", &cast(&[credit(2, "Luis", None)]), 2).unwrap();
        assert_eq!(
            stored(&c, "movie:1").unwrap(),
            Some(cast(&[credit(2, "Luis", None)]))
        );
        store(&mut c, "movie:1", &Credits::default(), 3).unwrap();
        assert_eq!(stored(&c, "movie:1").unwrap(), Some(Credits::default()));
    }

    #[test]
    fn people_are_found_by_any_of_their_names_and_only_with_library_titles() {
        let mut c = library();
        let penelope = credit(1, "Penélope Cruz", None);
        store(
            &mut c,
            "movie:1",
            &cast(&[credit(2, "Tom Cruise", None), penelope.clone()]),
            1,
        )
        .unwrap();
        store(
            &mut c,
            "movie:2",
            &Credits {
                directors: vec![penelope.clone()],
                cast: vec![penelope.clone()],
            },
            1,
        )
        .unwrap();
        // Of a film that is no longer in the library.
        store(
            &mut c,
            "movie:99",
            &cast(&[credit(3, "Santa Cruz", None), penelope]),
            1,
        )
        .unwrap();

        let names = |q: &str, section: Option<&str>| {
            let q = crate::tmdb::normalise(q);
            let who = if q.is_empty() {
                Who::Popular
            } else {
                Who::Named(&q)
            };
            find(&c, who, section)
                .unwrap()
                .into_iter()
                .map(|p| (p.name, p.titles.len()))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            names("", None),
            [
                ("Penélope Cruz".to_string(), 2),
                ("Tom Cruise".to_string(), 1)
            ]
        );
        assert_eq!(names("CRU", None).len(), 2);
        assert_eq!(
            names("penelope cr", None),
            [("Penélope Cruz".to_string(), 2)]
        );
        // The middle of a name is not a match, and % is no wildcard.
        assert!(names("ruz", None).is_empty());
        assert_eq!(
            names("", Some("classic")),
            [("Penélope Cruz".to_string(), 1)]
        );
        assert!(names("", Some("tv")).is_empty());
        let whole = |q: &str| {
            let found = find(&c, Who::Named(q), None).unwrap();
            found
                .into_iter()
                .map(|p| (p.id, p.whole))
                .collect::<Vec<_>>()
        };
        assert_eq!(whole("cruise"), [(2, true)]);
        assert_eq!(whole("cru"), [(1, false), (2, false)]);
        assert_eq!(whole("tom cr"), [(2, true)]);
        assert_eq!(find(&c, Who::Id(2), None).unwrap()[0].titles, ["movie:1"]);
        assert!(find(&c, Who::Id(3), None).unwrap().is_empty());
    }

    #[test]
    fn only_known_sections() {
        assert_eq!(parse_section("classic_tv"), Some("classic_tv"));
        assert_eq!(parse_section("all"), None);
    }
}
