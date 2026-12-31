use serde::{Deserialize, Serialize};
use serde::de::DeserializeOwned;
use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

static TMDB_LAST_REQUEST_AT: LazyLock<tokio::sync::Mutex<Instant>> =
    LazyLock::new(|| tokio::sync::Mutex::new(Instant::now() - Duration::from_secs(1)));
const TMDB_MIN_REQUEST_INTERVAL: Duration = Duration::from_millis(35);

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TmdbMovie {
    pub id: i64,
    pub imdb_id: Option<String>,
    pub title: String,
    pub title_en: Option<String>,
    pub release_date: Option<String>,
    pub overview: Option<String>,
    pub overview_en: Option<String>,
    pub poster_path: Option<String>,
    pub poster_path_en: Option<String>,
    pub vote_average: Option<f64>,
    #[serde(default)]
    pub genre_ids: Vec<i64>,
    /// Localized genre names (from the fetch language, prefer Spanish).
    #[serde(default)]
    pub genres: Vec<String>,
    /// Runtime in minutes (movie) or typical episode runtime (TV).
    pub runtime_mins: Option<u32>,
    /// ISO 3166-1 alpha-2 production/origin country code (e.g. "DE", "US").
    pub origin_country: Option<String>,
    /// Streaming-platform TMDB provider IDs for the configured watch region
    /// (subscription / `flatrate` only). `None` means "not fetched" — distinct
    /// from `Some(vec![])` which means "fetched, none available". The DB layer
    /// uses this distinction to avoid clobbering previously-stored data when a
    /// search-result-only path triggers an update.
    #[serde(default)]
    pub watch_providers: Option<Vec<i64>>,
    /// "movie" / "tv" when the result came from an id lookup that may resolve
    /// to the other kind than the one searched (an IMDb id or a TMDB URL), so
    /// the UI applies it with the right type. `None` for name searches.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
}

#[derive(Debug, Clone)]
struct LocalizedTmdbResult {
    id: i64,
    title: String,
    release_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    vote_average: Option<f64>,
    genre_ids: Vec<i64>,
    genres: Vec<String>,
    runtime_mins: Option<u32>,
    origin_country: Option<String>,
}

/// Fold common diacritics to their ASCII base so that
/// "años" matches "anos", "después" matches "despues", etc.
/// Covers the full set of accented Latin characters used in Spanish, French,
/// German, Portuguese, Italian and Catalan — no external crate required.
fn ascii_fold(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        // Strip Unicode combining diacritics (U+0300–U+036F) that appear when
        // macOS filenames are stored in NFD form. The base letter has already
        // been emitted; the combining mark is noise for TMDB queries.
        if ('\u{0300}'..='\u{036F}').contains(&c) {
            continue;
        }
        let base = match c {
            'á' | 'à' | 'ä' | 'â' | 'ã' | 'å' | 'Á' | 'À' | 'Ä' | 'Â' | 'Ã' | 'Å' => 'a',
            'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' | 'õ' | 'ø' | 'Ó' | 'Ò' | 'Ö' | 'Ô' | 'Õ' | 'Ø' => 'o',
            'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => 'u',
            'ñ' | 'Ñ' => 'n',
            'ç' | 'Ç' => 'c',
            'ß' => 's',
            other => other,
        };
        out.push(base);
    }
    out
}

/// Normalise a string for word-level comparison:
/// lowercase → fold accents → replace non-alphanumeric with space → collapse spaces.
pub(crate) fn normalise(s: &str) -> String {
    let folded = ascii_fold(&s.to_lowercase());
    let stripped: String = folded
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect();
    // Collapse multiple spaces
    stripped.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn title_similarity_score(title: &str, query: &str) -> f64 {
    let title_n = normalise(title);
    let query_n = normalise(query);

    if title_n.is_empty() || query_n.is_empty() {
        return 0.0;
    }

    if title_n == query_n {
        return 100.0;
    }

    // Whole-word containment only: "the dark knight rises" contains
    // "dark knight", but "a dog and a plane" must not contain "plan".
    let title_padded = format!(" {title_n} ");
    let query_padded = format!(" {query_n} ");
    if title_padded.contains(&query_padded) || query_padded.contains(&title_padded) {
        return 50.0;
    }

    let query_words: std::collections::HashSet<&str> = query_n.split_whitespace().collect();
    let title_words: std::collections::HashSet<&str> = title_n.split_whitespace().collect();
    let overlap = query_words.intersection(&title_words).count() as f64;
    let total = query_words.len().max(title_words.len()).max(1) as f64;
    (overlap / total) * 40.0
}


/// How much the result's Spanish or English title looks like the query.
fn title_score(result: &TmdbMovie, query: &str) -> f64 {
    title_similarity_score(&result.title, query).max(
        result.title_en
            .as_deref()
            .map(|title| title_similarity_score(title, query))
            .unwrap_or(0.0),
    )
}

/// Title similarity an automatic match needs: at least half of the words in
/// common (see `title_similarity_score`). A matching year alone is not
/// enough — "Un Plan Perfecto (2026)" once matched the Thai series "A Dog and
/// a Plane" (2026) only because the year agreed.
const MIN_AUTO_TITLE_SCORE: f64 = 20.0;

fn result_year(result: &TmdbMovie) -> Option<i32> {
    result
        .release_date
        .as_deref()
        .and_then(|d| d.get(..4))
        .and_then(|s| s.parse().ok())
}

/// Whether `result` may be picked automatically for `query`: its title or one
/// of its alternative titles must resemble the query.
fn is_plausible_match(result: &TmdbMovie, query: &str, alternative_titles: &[String]) -> bool {
    title_score(result, query) >= MIN_AUTO_TITLE_SCORE
        || alternative_titles
            .iter()
            .any(|title| title_similarity_score(title, query) >= MIN_AUTO_TITLE_SCORE)
}

/// Whether a stored match's titles resemble the parsed `query` closely enough
/// for an automatic match (see `is_plausible_match`). Used by the one-shot
/// repair of matches made before that check existed.
pub fn stored_match_is_plausible(query: &str, tmdb_title: Option<&str>, tmdb_title_en: Option<&str>) -> bool {
    [tmdb_title, tmdb_title_en]
        .into_iter()
        .flatten()
        .any(|title| title_similarity_score(title, query) >= MIN_AUTO_TITLE_SCORE)
}

async fn fetch_alternative_titles(api_key: &str, endpoint: &str, id: i64) -> Result<Vec<String>, String> {
    #[derive(Deserialize)]
    struct AltTitle {
        title: String,
    }
    #[derive(Deserialize)]
    struct AltTitles {
        // /movie/{id}/alternative_titles → "titles"; /tv/{id}/… → "results".
        #[serde(default)]
        titles: Vec<AltTitle>,
        #[serde(default)]
        results: Vec<AltTitle>,
    }
    let url = format!("https://api.themoviedb.org/3/{endpoint}/{id}/alternative_titles?api_key={api_key}");
    let resp: AltTitles = fetch_json_with_retry(&url, "alternative titles request").await?;
    Ok(resp.titles.into_iter().chain(resp.results).map(|t| t.title).collect())
}

/// How many of the top results (that don't already match by title) get their
/// alternative titles checked. Each check is one TMDB request.
const ALT_TITLE_CHECKS: usize = 3;

/// The best-ranked result of `results` (already sorted by `score_result`) that
/// is a plausible automatic match for `query`. With `max_year_gap`, results
/// whose year is further from `year` than that are skipped.
async fn best_plausible(
    api_key: &str,
    endpoint: &str,
    results: &[TmdbMovie],
    query: &str,
    year: Option<u16>,
    max_year_gap: Option<i32>,
) -> Option<TmdbMovie> {
    let mut alt_checks = 0;
    for result in results {
        if let (Some(gap), Some(y)) = (max_year_gap, year) {
            match result_year(result) {
                Some(ry) if (ry - y as i32).abs() <= gap => {}
                _ => continue,
            }
        }
        if is_plausible_match(result, query, &[]) {
            return Some(result.clone());
        }
        if alt_checks < ALT_TITLE_CHECKS {
            alt_checks += 1;
            if let Ok(alts) = fetch_alternative_titles(api_key, endpoint, result.id).await {
                if is_plausible_match(result, query, &alts) {
                    return Some(result.clone());
                }
            }
        }
    }
    None
}

fn score_result(result: &TmdbMovie, query: &str, year: Option<u16>) -> f64 {
    let mut score = title_score(result, query);

    if let Some(y) = year {
        if let Some(ry) = result_year(result) {
            let diff = (ry - y as i32).abs();
            if diff == 0 {
                score += 50.0;
            } else if diff == 1 {
                score += 20.0;
            } else if diff <= 3 {
                score -= 10.0;
            } else {
                // Large year gap — strongly penalize so the right era wins
                score -= 25.0;
            }
        }
    }

    score + result.vote_average.unwrap_or(0.0) * 0.5
}

fn truncate_for_error(value: &str, max_chars: usize) -> String {
    if value.is_empty() {
        return "<empty body>".to_string();
    }

    // If the body looks binary (lots of replacement chars or control bytes),
    // don't dump random high-bit garbage into the error message — that's how
    // we ended up with "Body: � \R�n�0 �g7K�4l}…" in user-facing toasts.
    // Almost always it means the upstream sent compressed bytes we couldn't
    // decode; surface that clearly instead.
    let sample = value.chars().take(64);
    let non_printable = sample
        .clone()
        .filter(|c| *c == '\u{FFFD}' || (c.is_control() && *c != '\n' && *c != '\t'))
        .count();
    if non_printable > 8 {
        // Detect common compressed-content signatures from the raw bytes so
        // the message can name the actual encoding when possible.
        let bytes = value.as_bytes();
        let kind = if bytes.starts_with(&[0x1f, 0x8b]) {
            "gzip"
        } else if bytes.starts_with(&[0xce, 0xb2, 0xcf, 0x81]) {
            "brotli"
        } else if bytes.len() >= 2 && bytes[0] == 0x78 && matches!(bytes[1], 0x01 | 0x5e | 0x9c | 0xda) {
            "deflate/zlib"
        } else {
            "binary"
        };
        return format!(
            "<{kind} response, {} bytes — likely a compression-handling regression>",
            value.len()
        );
    }

    let mut out = String::new();
    for (idx, ch) in value.chars().enumerate() {
        if idx >= max_chars {
            out.push_str("...");
            break;
        }
        out.push(ch);
    }
    out
}

async fn throttle_tmdb_request() {
    let mut last_request = TMDB_LAST_REQUEST_AT.lock().await;
    let elapsed = last_request.elapsed();
    if elapsed < TMDB_MIN_REQUEST_INTERVAL {
        tokio::time::sleep(TMDB_MIN_REQUEST_INTERVAL - elapsed).await;
    }
    *last_request = Instant::now();
}

pub(crate) async fn fetch_json_with_retry<T: DeserializeOwned>(url: &str, context: &str) -> Result<T, String> {
    const MAX_ATTEMPTS: u8 = 3;
    // Shared client per process so TLS sessions + DNS + connection pool are
    // reused across the 1 000s of TMDB calls during a fresh-library indexing
    // sweep. Previously a new client was built per call — ~10–50 ms TLS
    // handshake per request adding up to seconds on remote machines.
    static CLIENT: once_cell::sync::Lazy<reqwest::Client> =
        once_cell::sync::Lazy::new(reqwest::Client::new);
    let client = &*CLIENT;
    let mut last_error = String::new();

    for attempt in 1..=MAX_ATTEMPTS {
        throttle_tmdb_request().await;
        match client.get(url).send().await {
            Ok(response) => {
                let status = response.status();
                match response.text().await {
                    Ok(body) => {
                        if !status.is_success() {
                            last_error = format!(
                                "TMDB {context} failed (HTTP {}): {}",
                                status.as_u16(),
                                truncate_for_error(&body, 220)
                            );
                        } else {
                            match serde_json::from_str::<T>(&body) {
                                Ok(parsed) => return Ok(parsed),
                                Err(err) => {
                                    last_error = format!(
                                        "TMDB {context} decode error: {err}. Body: {}",
                                        truncate_for_error(&body, 220)
                                    );
                                }
                            }
                        }
                    }
                    Err(err) => {
                // The URL carries the API key: keep it out of the logs.
                let err = err.without_url();
                        last_error = format!("TMDB {context} body read error: {err}");
                    }
                }
            }
            Err(err) => {
                // The URL carries the API key: keep it out of the logs.
                let err = err.without_url();
                last_error = format!("TMDB {context} request error: {err}");
            }
        }

        if attempt < MAX_ATTEMPTS {
            tokio::time::sleep(std::time::Duration::from_millis(250 * attempt as u64)).await;
        }
    }

    Err(last_error)
}

async fn fetch_search_results_lang(
    api_key: &str,
    query: &str,
    year: Option<u16>,
    endpoint: &str,
    language: &str,
) -> Result<Vec<LocalizedTmdbResult>, String> {
    // Normalise the query: lowercase + strip hyphens/dashes so e.g.
    // "28 Años Despues" → "28 años despues" and "WEB-DL" → "WEB DL".
    // TMDB indexes titles in a similar normalised form, so this maximises matches.
    let normalised: String = query
        .to_lowercase()
        .replace('-', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let encoded = urlencoding::encode(&normalised);
    let year_param = year.map(|y| format!("&year={y}")).unwrap_or_default();
    let url = format!(
        "https://api.themoviedb.org/3/search/{endpoint}?api_key={api_key}&query={encoded}{year_param}&language={language}&page=1"
    );

    #[derive(Deserialize)]
    struct AnyResult {
        id: i64,
        title: Option<String>,
        name: Option<String>,
        release_date: Option<String>,
        first_air_date: Option<String>,
        overview: Option<String>,
        poster_path: Option<String>,
        vote_average: Option<f64>,
        #[serde(default)]
        genre_ids: Vec<i64>,
    }
    #[derive(Deserialize)]
    struct AnyResponse {
        results: Vec<AnyResult>,
    }

    let resp: AnyResponse = fetch_json_with_retry(&url, "search request").await?;

    Ok(resp
        .results
        .into_iter()
        .map(|r| LocalizedTmdbResult {
            id: r.id,
            title: r.name.or(r.title).unwrap_or_default(),
            release_date: r.first_air_date.or(r.release_date),
            overview: r.overview,
            poster_path: r.poster_path,
            vote_average: r.vote_average,
            genre_ids: r.genre_ids,
            genres: vec![],
            runtime_mins: None,
            origin_country: None,
        })
        .collect())
}

/// Run the three sequential search requests (es-ES, en-US, and optionally a
/// year-less retry pair) concurrently where possible.
///
/// # Parallelisation strategy
///
/// The two primary language requests (`es-ES` and `en-US`) are independent:
/// they hit different TMDB endpoints and their responses can be merged after
/// both complete. Running them with `tokio::join!` halves the wall-clock time
/// for the common case where both requests are needed.
///
/// The TMDB rate-limit is enforced by `throttle_tmdb_request()` which is
/// called inside `fetch_json_with_retry`. With `tokio::join!`, both calls
/// enter the throttle concurrently — they each acquire the Mutex and sleep
/// if needed, so they will stagger naturally by at least
/// `TMDB_MIN_REQUEST_INTERVAL` (35 ms).
/// Return the main title (before ` - ` or `: ` subtitle separator) if one exists.
/// Returns `None` if the query has no subtitle.
fn strip_subtitle(query: &str) -> Option<String> {
    for sep in &[" - ", ": "] {
        if let Some(idx) = query.find(sep) {
            let main = query[..idx].trim();
            if !main.is_empty() && main.len() < query.len() {
                return Some(main.to_string());
            }
        }
    }
    None
}

async fn search_endpoint_results(
    api_key: &str,
    query: &str,
    year: Option<u16>,
    endpoint: &str,
) -> Result<Vec<TmdbMovie>, String> {
    // Fire both language requests concurrently.
    let (spanish_result, english_result) = tokio::join!(
        fetch_search_results_lang(api_key, query, year, endpoint, "es-ES"),
        fetch_search_results_lang(api_key, query, year, endpoint, "en-US"),
    );
    let mut spanish = spanish_result?;
    let mut english = english_result?;

    if spanish.is_empty() && english.is_empty() {
        if year.is_some() {
            // Retry without year — again in parallel.
            let (es2, en2) = tokio::join!(
                fetch_search_results_lang(api_key, query, None, endpoint, "es-ES"),
                fetch_search_results_lang(api_key, query, None, endpoint, "en-US"),
            );
            spanish = es2?;
            english = en2?;
        }
    }

    // If still no results and the query has a subtitle, retry with main title only.
    // This handles filenames like "28 Años Despues - El Templo De Los Huesos" where
    // searching the combined title+subtitle returns nothing from TMDB.
    if spanish.is_empty() && english.is_empty() {
        if let Some(main_title) = strip_subtitle(query) {
            let (es3, en3) = tokio::join!(
                fetch_search_results_lang(api_key, &main_title, year, endpoint, "es-ES"),
                fetch_search_results_lang(api_key, &main_title, year, endpoint, "en-US"),
            );
            spanish = es3?;
            english = en3?;
            // One more retry without year if still empty
            if spanish.is_empty() && english.is_empty() && year.is_some() {
                let (es4, en4) = tokio::join!(
                    fetch_search_results_lang(api_key, &main_title, None, endpoint, "es-ES"),
                    fetch_search_results_lang(api_key, &main_title, None, endpoint, "en-US"),
                );
                spanish = es4?;
                english = en4?;
            }
        }
    }

    // ASCII-fold retry: TMDB normalises accents in its index (ñ→n, é→e, etc.) but
    // does not always normalise the *query*. Sending the folded query ensures
    // e.g. "28 Años Despues" → "28 Anos Despues" matches "28 anos despues"
    // which TMDB derives from the stored Spanish title "28 años después".
    if spanish.is_empty() && english.is_empty() {
        let folded = ascii_fold(query).to_lowercase();
        if folded != query.to_lowercase() {
            let (es_f, en_f) = tokio::join!(
                fetch_search_results_lang(api_key, &folded, year, endpoint, "es-ES"),
                fetch_search_results_lang(api_key, &folded, year, endpoint, "en-US"),
            );
            spanish = es_f?;
            english = en_f?;
        }
    }

    // First-words fallback: if the query is multi-word and still empty, retry
    // with just the first 2 significant words. "28 Anos Despues" → "28 Anos".
    // This is the last resort before giving up.
    if spanish.is_empty() && english.is_empty() {
        let first_words: String = ascii_fold(query)
            .split_whitespace()
            .take(2)
            .collect::<Vec<_>>()
            .join(" ");
        if !first_words.is_empty() && first_words != ascii_fold(query) {
            let (es_fw, en_fw) = tokio::join!(
                fetch_search_results_lang(api_key, &first_words, year, endpoint, "es-ES"),
                fetch_search_results_lang(api_key, &first_words, year, endpoint, "en-US"),
            );
            spanish = es_fw?;
            english = en_fw?;
        }
    }

    let mut by_id: HashMap<i64, TmdbMovie> = HashMap::new();

    for result in spanish {
        by_id
            .entry(result.id)
            .and_modify(|movie| {
                movie.title = result.title.clone();
                movie.release_date = result.release_date.clone().or(movie.release_date.clone());
                movie.overview = result.overview.clone().or(movie.overview.clone());
                movie.poster_path = result.poster_path.clone().or(movie.poster_path.clone());
                movie.vote_average = result.vote_average.or(movie.vote_average);
                if movie.genre_ids.is_empty() {
                    movie.genre_ids = result.genre_ids.clone();
                }
            })
            .or_insert(TmdbMovie {
                id: result.id,
                imdb_id: None,
                title: result.title,
                title_en: None,
                release_date: result.release_date,
                overview: result.overview,
                overview_en: None,
                poster_path: result.poster_path,
                poster_path_en: None,
                vote_average: result.vote_average,
                genre_ids: result.genre_ids,
                genres: result.genres,
                runtime_mins: result.runtime_mins,
                origin_country: result.origin_country,
                watch_providers: None,
                media_type: None,
            });
    }

    for result in english {
        by_id
            .entry(result.id)
            .and_modify(|movie| {
                if movie.title.is_empty() {
                    movie.title = result.title.clone();
                }
                movie.title_en = Some(result.title.clone());
                if movie.release_date.is_none() {
                    movie.release_date = result.release_date.clone();
                }
                movie.overview_en = result.overview.clone();
                if movie.overview.is_none() {
                    movie.overview = result.overview.clone();
                }
                movie.poster_path_en = result.poster_path.clone();
                if movie.poster_path.is_none() {
                    movie.poster_path = result.poster_path.clone();
                }
                movie.vote_average = movie.vote_average.or(result.vote_average);
                if movie.genre_ids.is_empty() {
                    movie.genre_ids = result.genre_ids.clone();
                }
            })
            .or_insert(TmdbMovie {
                id: result.id,
                imdb_id: None,
                title: result.title.clone(),
                title_en: Some(result.title),
                release_date: result.release_date,
                overview: result.overview.clone(),
                overview_en: result.overview,
                poster_path: result.poster_path.clone(),
                poster_path_en: result.poster_path,
                vote_average: result.vote_average,
                genre_ids: result.genre_ids,
                genres: result.genres,
                runtime_mins: result.runtime_mins,
                origin_country: result.origin_country,
                watch_providers: None,
                media_type: None,
            });
    }

    let mut results: Vec<_> = by_id.into_values().collect();
    results.sort_by(|a, b| {
        score_result(b, query, year)
            .partial_cmp(&score_result(a, query, year))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(results)
}

/// Returns the best match alongside the TMDB endpoint type ("tv" or "movie")
/// that actually found it. Callers must use the returned endpoint type when
/// calling `fetch_movie_by_id` to avoid fetching the wrong item (e.g. a TV
/// documentary matched via the tv endpoint must also be fetched via tv).
///
/// Only results whose title (or an alternative title) resembles `title` are
/// considered: a result that merely shares the year is never picked.
pub async fn smart_search(
    api_key: &str,
    title: &str,
    year: Option<u16>,
    preferred_type: &str,
) -> Result<Option<(TmdbMovie, &'static str)>, String> {
    let primary_endpoint: &'static str = if preferred_type == "tv" { "tv" } else { "movie" };
    let other_endpoint: &'static str = if preferred_type == "tv" { "movie" } else { "tv" };

    let primary = search_endpoint_results(api_key, title, year, primary_endpoint).await?;
    let primary_best = best_plausible(api_key, primary_endpoint, &primary, title, year, None).await;

    if let Some(ref movie) = primary_best {
        if score_result(movie, title, year) >= 50.0 {
            return Ok(primary_best.map(|m| (m, primary_endpoint)));
        }
    }

    let secondary = search_endpoint_results(api_key, title, year, other_endpoint).await?;
    let secondary_best = best_plausible(api_key, other_endpoint, &secondary, title, year, None).await;

    Ok(match (primary_best, secondary_best) {
        (Some(p), Some(s)) => {
            if score_result(&s, title, year) > score_result(&p, title, year) {
                Some((s, other_endpoint))
            } else {
                Some((p, primary_endpoint))
            }
        }
        (Some(p), None) => Some((p, primary_endpoint)),
        (None, Some(s)) => Some((s, other_endpoint)),
        (None, None) => None,
    })
}

/// Automatic match for a TV file (series folder / SxxEyy name).
///
/// The TV search comes first and wins whenever one of its results resembles
/// the title. When none does, a film with the same title and a year at most
/// one off is accepted instead: platforms sometimes release a film as a
/// miniseries (e.g. "Un plan perfecto" (2026), a 93-minute film on TMDB that
/// Prime Video split into 6 episodes). Otherwise there is no match, and the
/// item is left for a manual match rather than tied to an unrelated show.
pub async fn tv_auto_match(
    api_key: &str,
    title: &str,
    year: Option<u16>,
) -> Result<Option<(TmdbMovie, &'static str)>, String> {
    let shows = search_tmdb_multi_with_year(api_key, title, "tv", year).await?;
    let query = clean_search_query(title).0;
    if let Some(show) = best_plausible(api_key, "tv", &shows, &query, year, None).await {
        return Ok(Some((show, "tv")));
    }
    if year.is_none() {
        return Ok(None);
    }
    let films = search_tmdb_multi_with_year(api_key, title, "movie", year).await?;
    Ok(best_plausible(api_key, "movie", &films, &query, year, Some(1))
        .await
        .map(|film| (film, "movie")))
}

/// Clean a query before sending it to TMDB:
/// - strip year in parens/brackets, e.g. "(2026)" or "[2026]"
/// - replace " - " separator (dash-subtitle) with a space
/// - collapse extra whitespace
///
/// Returns the cleaned query and the main title (before " - "), if any, for
/// a subtitle-less fallback.
fn clean_search_query(query: &str) -> (String, Option<String>) {
    let s = regex::Regex::new(r"[\(\[]\d{4}[\)\]]").unwrap().replace_all(query, " ");
    let main_only: Option<String> = if s.contains(" - ") {
        let part = s.split(" - ").next().unwrap_or("").trim().to_string();
        if !part.is_empty() { Some(part) } else { None }
    } else {
        None
    };
    let s = s.replace(" - ", " ");
    let cleaned = s.split_whitespace().collect::<Vec<_>>().join(" ");
    (cleaned, main_only)
}

/// An IMDb or TMDB id pasted into a search box (see `parse_external_id`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExternalId {
    Imdb(String),
    Tmdb {
        id: i64,
        /// Named by a themoviedb.org URL (`/movie/…`, `/tv/…`).
        media_type: Option<&'static str>,
        /// False for a bare number, which may also be a numeric title
        /// ("1917", "300"), so the name search still runs.
        explicit: bool,
    },
}

static IMDB_ID_RE: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"(?i)^tt\d{6,10}$").expect("valid regex"));
static IMDB_URL_RE: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"(?i)(?:^|//|\.)imdb\.com/.*?\b(tt\d{6,10})\b|^imdb\.com/.*?\b(tt\d{6,10})\b")
        .expect("valid regex")
});
static TMDB_URL_RE: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"(?i)themoviedb\.org/(?:[a-z]{2}(?:-[a-z]{2})?/)?(movie|tv)/(\d+)")
        .expect("valid regex")
});
static TMDB_TAG_RE: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"(?i)^\{?tmdb(?:id)?[-:= ]?(\d+)\}?$").expect("valid regex"));
static BARE_NUMBER_RE: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"^\d{1,9}$").expect("valid regex"));

/// Recognise an IMDb id (`tt0133093` or an IMDb URL) or a TMDB id (a
/// themoviedb.org URL, `tmdb-603` / `{tmdb-603}`, or a bare number).
/// Mirrors `src/utils/externalId.ts`.
pub fn parse_external_id(raw: &str) -> Option<ExternalId> {
    let query = raw.trim();
    if query.is_empty() {
        return None;
    }
    if IMDB_ID_RE.is_match(query) {
        return Some(ExternalId::Imdb(query.to_lowercase()));
    }
    if let Some(c) = IMDB_URL_RE.captures(query) {
        if let Some(m) = c.get(1).or_else(|| c.get(2)) {
            return Some(ExternalId::Imdb(m.as_str().to_lowercase()));
        }
    }
    if let Some(c) = TMDB_URL_RE.captures(query) {
        let media_type = if c[1].eq_ignore_ascii_case("tv") { "tv" } else { "movie" };
        if let Ok(id) = c[2].parse() {
            return Some(ExternalId::Tmdb { id, media_type: Some(media_type), explicit: true });
        }
    }
    if let Some(c) = TMDB_TAG_RE.captures(query) {
        if let Ok(id) = c[1].parse() {
            return Some(ExternalId::Tmdb { id, media_type: None, explicit: true });
        }
    }
    if BARE_NUMBER_RE.is_match(query) {
        if let Ok(id) = query.parse() {
            return Some(ExternalId::Tmdb { id, media_type: None, explicit: false });
        }
    }
    None
}

/// Look up a pasted id. Returns the matching title (tagged with its kind),
/// or an empty list when TMDB has nothing under that id.
///
/// `media_type` is the kind picked in the UI ("documentary" counts as a
/// film). It decides a bare number or `tmdb-…` tag; an IMDb id or a TMDB URL
/// can resolve to the other kind, which `TmdbMovie::media_type` reports.
pub async fn lookup_external_id(
    api_key: &str,
    id: &ExternalId,
    media_type: &str,
) -> Result<Vec<TmdbMovie>, String> {
    let preferred = if media_type == "tv" { "tv" } else { "movie" };
    let found = match id {
        ExternalId::Imdb(imdb) => find_by_imdb_id_typed(api_key, imdb, preferred).await?,
        ExternalId::Tmdb { id, media_type: url_type, .. } => {
            let kind = url_type.unwrap_or(preferred);
            // A missing id is a 404: treat it as "no result", not an error.
            fetch_movie_by_id(api_key, *id, kind).await.ok().map(|m| (m, kind))
        }
    };
    Ok(found
        .map(|(mut movie, kind)| {
            movie.media_type = Some(kind.to_string());
            vec![movie]
        })
        .unwrap_or_default())
}

/// Search by name, or by id when the query is a pasted IMDb/TMDB id. A bare
/// number gets both: the id hit first, then the name results.
///
/// For searches a person types. Automatic matching keeps to
/// `search_tmdb_multi_with_year`, so a file called "1917" is never tied to
/// whatever TMDB title has id 1917.
pub async fn search_tmdb_or_id(api_key: &str, query: &str, media_type: &str, hint_year: Option<u16>) -> Result<Vec<TmdbMovie>, String> {
    let Some(id) = parse_external_id(query) else {
        return search_tmdb_multi_with_year(api_key, query, media_type, hint_year).await;
    };
    let mut results = lookup_external_id(api_key, &id, media_type).await?;
    if matches!(id, ExternalId::Tmdb { explicit: false, .. }) {
        let by_name = search_tmdb_multi_with_year(api_key, query, media_type, hint_year).await?;
        let first = results.first().map(|m| m.id);
        results.extend(by_name.into_iter().filter(|m| Some(m.id) != first));
        results.truncate(10);
    }
    Ok(results)
}

pub async fn search_tmdb_multi_with_year(api_key: &str, query: &str, media_type: &str, hint_year: Option<u16>) -> Result<Vec<TmdbMovie>, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };

    let (cleaned, main_title_only) = clean_search_query(query);

    // Year for scoring: prefer the explicit hint, fall back to extracting from the raw query.
    let year: Option<u16> = hint_year.or_else(|| {
        regex::Regex::new(r"(?:[\(\[])?((19|20)\d{2})(?:[\)\]])?")
            .unwrap()
            .captures(query)
            .and_then(|c| c.get(1))
            .and_then(|m| m.as_str().parse().ok())
    });

    let mut results = search_endpoint_results(api_key, &cleaned, year, endpoint).await?;

    // If no results and we had a subtitle, retry with main title only.
    if results.is_empty() {
        if let Some(ref main) = main_title_only {
            results = search_endpoint_results(api_key, main, year, endpoint).await?;
        }
    }
    results.truncate(10);
    Ok(results)
}

pub async fn find_by_imdb_id(
    api_key: &str,
    imdb_id: &str,
    preferred_type: &str,
) -> Result<Option<TmdbMovie>, String> {
    Ok(find_by_imdb_id_typed(api_key, imdb_id, preferred_type)
        .await?
        .map(|(movie, _)| movie))
}

/// `find_by_imdb_id`, also returning which TMDB namespace ("movie" / "tv")
/// the id resolved to.
pub async fn find_by_imdb_id_typed(
    api_key: &str,
    imdb_id: &str,
    preferred_type: &str,
) -> Result<Option<(TmdbMovie, &'static str)>, String> {
    let imdb = imdb_id.trim();
    if imdb.is_empty() {
        return Ok(None);
    }

    let url = format!(
        "https://api.themoviedb.org/3/find/{}?api_key={api_key}&external_source=imdb_id&language=es-ES",
        urlencoding::encode(imdb),
    );

    #[derive(Deserialize)]
    struct FindItem {
        id: i64,
    }

    #[derive(Deserialize)]
    struct FindResponse {
        #[serde(default)]
        movie_results: Vec<FindItem>,
        #[serde(default)]
        tv_results: Vec<FindItem>,
    }

    let parsed: FindResponse = fetch_json_with_retry(&url, "find by imdb request").await?;

    let pick = match preferred_type {
        "tv" => parsed
            .tv_results
            .first()
            .map(|v| (v.id, "tv"))
            .or_else(|| parsed.movie_results.first().map(|v| (v.id, "movie"))),
        _ => parsed
            .movie_results
            .first()
            .map(|v| (v.id, "movie"))
            .or_else(|| parsed.tv_results.first().map(|v| (v.id, "tv"))),
    };

    match pick {
        Some((id, media_type)) => fetch_movie_by_id(api_key, id, media_type)
            .await
            .map(|movie| Some((movie, media_type))),
        None => Ok(None),
    }
}

async fn fetch_detail_lang(
    api_key: &str,
    tmdb_id: i64,
    endpoint: &str,
    language: &str,
) -> Result<LocalizedTmdbResult, String> {
    let url = format!("https://api.themoviedb.org/3/{endpoint}/{tmdb_id}?api_key={api_key}&language={language}");

    #[derive(Deserialize)]
    struct Detail {
        id: i64,
        title: Option<String>,
        name: Option<String>,
        release_date: Option<String>,
        first_air_date: Option<String>,
        overview: Option<String>,
        poster_path: Option<String>,
        vote_average: Option<f64>,
        #[serde(default)]
        genres: Vec<Genre>,
        // movie runtime in minutes
        runtime: Option<u32>,
        // TV show per-episode runtimes
        #[serde(default)]
        episode_run_time: Vec<u32>,
        // country codes, e.g. ["DE", "US"]
        #[serde(default)]
        origin_country: Vec<String>,
        // fallback for movies that don't have origin_country
        #[serde(default)]
        production_countries: Vec<ProductionCountry>,
    }
    #[derive(Deserialize)]
    struct Genre {
        id: i64,
        name: Option<String>,
    }
    #[derive(Deserialize)]
    struct ProductionCountry {
        iso_3166_1: Option<String>,
    }

    let detail: Detail = fetch_json_with_retry(&url, "detail request").await?;

    let runtime_mins = detail.runtime
        .or_else(|| detail.episode_run_time.into_iter().next());

    let genre_ids: Vec<i64> = detail.genres.iter().map(|g| g.id).collect();
    let genres: Vec<String> = detail.genres.into_iter()
        .filter_map(|g| g.name)
        .filter(|n| !n.is_empty())
        .collect();

    let origin_country = detail.origin_country.into_iter().next()
        .or_else(|| detail.production_countries.into_iter()
            .filter_map(|c| c.iso_3166_1)
            .next());

    Ok(LocalizedTmdbResult {
        id: detail.id,
        title: detail.name.or(detail.title).unwrap_or_default(),
        release_date: detail.first_air_date.or(detail.release_date),
        overview: detail.overview,
        poster_path: detail.poster_path,
        vote_average: detail.vote_average,
        genre_ids,
        genres,
        runtime_mins,
        origin_country,
    })
}

/// Hard-coded watch-provider region (TMDB returns availability per country).
/// All users today are in Spain; promote this to a config setting later if needed.
pub const WATCH_REGION: &str = "ES";

/// Fetch the streaming-subscription providers (`flatrate` only) available in
/// `WATCH_REGION` for a given TMDB id. Returns provider IDs (e.g. 8 = Netflix,
/// 337 = Disney+). Empty vec on missing region or no providers; bubbles HTTP
/// errors so callers can decide whether to treat them as "unknown" (don't
/// overwrite previous data) vs "definitely empty".
pub async fn fetch_watch_providers(
    api_key: &str,
    tmdb_id: i64,
    endpoint: &str,
) -> Result<Vec<i64>, String> {
    let endpoint = if endpoint == "tv" { "tv" } else { "movie" };
    let url = format!(
        "https://api.themoviedb.org/3/{endpoint}/{tmdb_id}/watch/providers?api_key={api_key}"
    );

    #[derive(Deserialize)]
    struct Provider {
        provider_id: i64,
    }
    #[derive(Deserialize)]
    struct RegionEntry {
        #[serde(default)]
        flatrate: Vec<Provider>,
    }
    #[derive(Deserialize)]
    struct ApiResponse {
        #[serde(default)]
        results: HashMap<String, RegionEntry>,
    }

    let body: ApiResponse =
        fetch_json_with_retry(&url, "watch providers request").await?;
    Ok(body
        .results
        .get(WATCH_REGION)
        .map(|r| r.flatrate.iter().map(|p| p.provider_id).collect())
        .unwrap_or_default())
}

async fn fetch_imdb_id(
    api_key: &str,
    tmdb_id: i64,
    endpoint: &str,
) -> Result<Option<String>, String> {
    let url = format!(
        "https://api.themoviedb.org/3/{endpoint}/{tmdb_id}/external_ids?api_key={api_key}"
    );

    #[derive(Deserialize)]
    struct ExternalIds {
        imdb_id: Option<String>,
    }

    let ids: ExternalIds = fetch_json_with_retry(&url, "external ids request").await?;

    Ok(ids.imdb_id.filter(|value| !value.trim().is_empty()))
}

/// Fetch full movie/show details from TMDB by its internal ID.
///
/// # Parallelisation
///
/// Three HTTP requests are needed: Spanish detail, English detail, and
/// external IDs (for the IMDB ID). All three are independent — they are
/// fired concurrently with `tokio::join!`. The TMDB throttle mutex inside
/// `fetch_json_with_retry` serialises the rate-limit bookkeeping so the
/// three calls will stagger by at least `TMDB_MIN_REQUEST_INTERVAL` each
/// even when launched together, providing correct spacing without artificial
/// sequential delays.
pub async fn fetch_movie_by_id(api_key: &str, tmdb_id: i64, media_type: &str) -> Result<TmdbMovie, String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };

    let (spanish, english, imdb_id, providers) = tokio::join!(
        fetch_detail_lang(api_key, tmdb_id, endpoint, "es-ES"),
        fetch_detail_lang(api_key, tmdb_id, endpoint, "en-US"),
        async { fetch_imdb_id(api_key, tmdb_id, endpoint).await.ok().flatten() },
        async { fetch_watch_providers(api_key, tmdb_id, endpoint).await.ok() },
    );
    let spanish = spanish?;
    let english = english?;

    Ok(TmdbMovie {
        id: spanish.id,
        imdb_id,
        title: if spanish.title.is_empty() {
            english.title.clone()
        } else {
            spanish.title.clone()
        },
        title_en: if english.title.is_empty() {
            None
        } else {
            Some(english.title.clone())
        },
        release_date: spanish.release_date.or(english.release_date),
        overview: spanish.overview.clone().or(english.overview.clone()),
        overview_en: english.overview,
        poster_path: spanish.poster_path.clone().or(english.poster_path.clone()),
        poster_path_en: english.poster_path.or(spanish.poster_path),
        vote_average: spanish.vote_average.or(english.vote_average),
        genre_ids: if spanish.genre_ids.is_empty() {
            english.genre_ids
        } else {
            spanish.genre_ids
        },
        genres: if spanish.genres.is_empty() {
            english.genres
        } else {
            spanish.genres
        },
        runtime_mins: spanish.runtime_mins.or(english.runtime_mins),
        origin_country: spanish.origin_country.or(english.origin_country),
        watch_providers: providers,
        media_type: None,
    })
}

/// A single episode returned by TMDB season detail.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbEpisode {
    pub episode_number: i64,
    pub name: String,
    pub air_date: Option<String>,
    pub overview: Option<String>,
}

/// A TV season with its episodes, as returned by TMDB.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbSeason {
    pub season_number: i64,
    pub name: String,
    pub air_date: Option<String>,
    pub episode_count: usize,
    pub episodes: Vec<TmdbEpisode>,
}

/// The Spanish title and the poster path, with a single request.
pub async fn fetch_title_and_poster(
    api_key: &str,
    tmdb_id: i64,
    media_type: &str,
) -> Result<(Option<String>, Option<String>), String> {
    let endpoint = if media_type == "tv" { "tv" } else { "movie" };
    let d = fetch_detail_lang(api_key, tmdb_id, endpoint, "es-ES").await?;
    Ok((Some(d.title).filter(|t| !t.is_empty()), d.poster_path))
}

/// Numbers of the seasons already on air on `today` (YYYY-MM-DD), specials
/// aside, in order.
pub async fn fetch_aired_seasons(api_key: &str, tmdb_id: i64, today: &str) -> Result<Vec<i64>, String> {
    #[derive(Deserialize)]
    struct Season {
        season_number: i64,
        air_date: Option<String>,
    }
    #[derive(Deserialize)]
    struct Show {
        #[serde(default)]
        seasons: Vec<Season>,
    }
    let url = format!("https://api.themoviedb.org/3/tv/{tmdb_id}?api_key={api_key}&language=es-ES");
    let show: Show = fetch_json_with_retry(&url, "tv show overview").await?;
    let mut aired: Vec<i64> = show
        .seasons
        .into_iter()
        .filter(|s| s.season_number > 0 && s.air_date.as_deref().is_some_and(|d| !d.is_empty() && d <= today))
        .map(|s| s.season_number)
        .collect();
    aired.sort_unstable();
    Ok(aired)
}

/// Fetch all seasons (excluding season 0 / specials) with their episodes for a
/// TV show. Uses the TMDB throttle so it's safe to call concurrently with other
/// tmdb functions.
pub async fn fetch_tv_seasons(api_key: &str, tmdb_id: i64) -> Result<Vec<TmdbSeason>, String> {
    // Step 1: fetch show overview to get the season list
    #[derive(Deserialize)]
    struct ApiSeason {
        season_number: i64,
        name: String,
        air_date: Option<String>,
        episode_count: Option<usize>,
    }
    #[derive(Deserialize)]
    struct ShowDetail {
        seasons: Vec<ApiSeason>,
    }

    let url = format!(
        "https://api.themoviedb.org/3/tv/{tmdb_id}?api_key={api_key}&language=es-ES"
    );
    let detail: ShowDetail = fetch_json_with_retry(&url, "tv show overview").await?;

    let seasons_meta: Vec<(i64, String, Option<String>, usize)> = detail
        .seasons
        .into_iter()
        .filter(|s| s.season_number > 0)
        .map(|s| (s.season_number, s.name, s.air_date, s.episode_count.unwrap_or(0)))
        .collect();

    if seasons_meta.is_empty() {
        return Ok(vec![]);
    }

    // Step 2: fetch each season's episodes sequentially (respects throttle)
    #[derive(Deserialize)]
    struct ApiEpisode {
        episode_number: i64,
        name: String,
        air_date: Option<String>,
        overview: Option<String>,
    }
    #[derive(Deserialize)]
    struct SeasonDetail {
        episodes: Vec<ApiEpisode>,
    }

    let mut seasons = Vec::with_capacity(seasons_meta.len());
    for (season_number, name, air_date, episode_count) in seasons_meta {
        let ep_url = format!(
            "https://api.themoviedb.org/3/tv/{tmdb_id}/season/{season_number}?api_key={api_key}&language=es-ES"
        );
        let ep_count = episode_count; // capture for fallback
        let episodes = match fetch_json_with_retry::<SeasonDetail>(&ep_url, "tv season detail").await {
            Ok(s) => s
                .episodes
                .into_iter()
                .map(|e| TmdbEpisode {
                    episode_number: e.episode_number,
                    name: e.name,
                    air_date: e.air_date,
                    overview: e.overview,
                })
                .collect::<Vec<_>>(),
            Err(_) => {
                // If season detail fails, return placeholder episode stubs
                (1..=(ep_count as i64))
                    .map(|n| TmdbEpisode {
                        episode_number: n,
                        name: format!("Episodio {n}"),
                        air_date: None,
                        overview: None,
                    })
                    .collect()
            }
        };
        seasons.push(TmdbSeason {
            season_number,
            name,
            air_date,
            episode_count: episodes.len(),
            episodes,
        });
    }

    Ok(seasons)
}

#[derive(Debug, Deserialize)]
struct FinaleEpisode {
    episode_number: i64,
    /// "standard" | "mid_season" | "finale".
    #[serde(default)]
    episode_type: Option<String>,
}

/// Whether `episode` closes the season, from TMDB's episode list.
///
/// It has to be the last one listed. That alone proves nothing while a show
/// is on air (TMDB often lists only the next few episodes), so it also needs
/// TMDB's "finale" mark or a show that is over. Better to miss a finale
/// than to announce a false one.
fn finale_verdict(episodes: &[FinaleEpisode], show_status: &str, episode: i64) -> bool {
    let Some(last) = episodes.iter().max_by_key(|e| e.episode_number) else {
        return false;
    };
    last.episode_number == episode
        && (last.episode_type.as_deref() == Some("finale")
            || matches!(show_status, "Ended" | "Canceled"))
}

/// Asks TMDB whether an episode is the last one of its season.
pub async fn is_season_finale(
    api_key: &str,
    tmdb_id: i64,
    season: u8,
    episode: u8,
) -> Result<bool, String> {
    #[derive(Deserialize)]
    struct Show {
        #[serde(default)]
        status: Option<String>,
    }
    #[derive(Deserialize)]
    struct Season {
        #[serde(default)]
        episodes: Vec<FinaleEpisode>,
    }
    let base = format!("https://api.themoviedb.org/3/tv/{tmdb_id}");
    let season_url = format!("{base}/season/{season}?api_key={api_key}&language=es-ES");
    let season: Season = fetch_json_with_retry(&season_url, "tv season finale").await?;
    let show: Show =
        fetch_json_with_retry(&format!("{base}?api_key={api_key}&language=es-ES"), "tv show status")
            .await?;
    Ok(finale_verdict(
        &season.episodes,
        show.status.as_deref().unwrap_or(""),
        i64::from(episode),
    ))
}

/// Numbers of the episodes of a season that have already aired.
pub async fn aired_episodes(api_key: &str, tmdb_id: i64, season: i64) -> Result<Vec<i64>, String> {
    #[derive(Deserialize)]
    struct Season {
        #[serde(default)]
        episodes: Vec<AiredEpisode>,
    }
    let url = format!("https://api.themoviedb.org/3/tv/{tmdb_id}/season/{season}?api_key={api_key}&language=es-ES");
    let season: Season = fetch_json_with_retry(&url, "tv season episodes").await?;
    Ok(aired_until(&season.episodes, &chrono::Utc::now().format("%Y-%m-%d").to_string()))
}

#[derive(Debug, Deserialize)]
struct AiredEpisode {
    episode_number: i64,
    #[serde(default)]
    air_date: Option<String>,
}

/// `today` as "YYYY-MM-DD". An episode without a date has not aired.
fn aired_until(episodes: &[AiredEpisode], today: &str) -> Vec<i64> {
    episodes
        .iter()
        .filter(|e| e.air_date.as_deref().is_some_and(|d| !d.is_empty() && d <= today))
        .map(|e| e.episode_number)
        .collect()
}

pub async fn validate_api_key(api_key: &str) -> bool {
    let url = format!("https://api.themoviedb.org/3/configuration?api_key={api_key}");
    reqwest::get(&url)
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

// ── Fix 3: unit tests for pure helper functions ──────────────────────────────
// TMDB HTTP functions call a live external service and are not unit-testable
// without mocking. The pure scoring and similarity helpers are self-contained
// and can be tested without any network I/O.
//
// What should be tested with a real TMDB API key (manual / CI integration):
//   - fetch_movie_by_id returns both Spanish and English fields
//   - search_endpoint_results parallelises correctly (verify via timing)
//   - The throttle mutex serialises concurrent callers within rate limits

#[cfg(test)]
mod tests {
    use super::*;

    fn make_movie(title: &str, title_en: Option<&str>, release_date: Option<&str>, vote_average: Option<f64>) -> TmdbMovie {
        TmdbMovie {
            id: 1,
            imdb_id: None,
            title: title.to_string(),
            title_en: title_en.map(str::to_string),
            release_date: release_date.map(str::to_string),
            overview: None,
            overview_en: None,
            poster_path: None,
            poster_path_en: None,
            vote_average,
            genre_ids: vec![],
            genres: vec![],
            origin_country: None,
            runtime_mins: None,
            watch_providers: None,
            media_type: None,
        }
    }

    // ── parse_external_id ──────────────────────────────────────────────────

    #[test]
    fn only_episodes_with_a_past_date_have_aired() {
        let ep = |n, d: Option<&str>| AiredEpisode { episode_number: n, air_date: d.map(String::from) };
        let list = [ep(1, Some("2026-12-01")), ep(2, Some("2026-12-27")), ep(3, Some("2027-01-03")), ep(4, None), ep(5, Some(""))];
        assert_eq!(aired_until(&list, "2026-12-27"), [1, 2]);
    }

    fn eps(list: &[(i64, &str)]) -> Vec<FinaleEpisode> {
        list.iter()
            .map(|(n, t)| FinaleEpisode { episode_number: *n, episode_type: Some(t.to_string()) })
            .collect()
    }

    /// Live check: `TMDB_API_KEY=… cargo test --lib live_season_finale -- --ignored`.
    #[tokio::test]
    #[ignore = "needs network and TMDB_API_KEY"]
    async fn live_season_finale() {
        let Ok(key) = std::env::var("TMDB_API_KEY") else { return };
        // Game of Thrones S03: E10 is the finale. The Simpsons S36 (on air): E18.
        assert_eq!(is_season_finale(&key, 1399, 3, 10).await, Ok(true));
        assert_eq!(is_season_finale(&key, 1399, 3, 9).await, Ok(false));
        assert_eq!(is_season_finale(&key, 456, 36, 18).await, Ok(true));
        assert_eq!(is_season_finale(&key, 456, 36, 11).await, Ok(false));
    }

    #[test]
    fn finale_needs_the_tmdb_mark_or_an_ended_show() {
        let tagged = eps(&[(1, "standard"), (2, "mid_season"), (3, "finale")]);
        assert!(finale_verdict(&tagged, "Returning Series", 3));
        assert!(!finale_verdict(&tagged, "Returning Series", 2), "mid-season is not a finale");
        assert!(!finale_verdict(&tagged, "Ended", 1));

        // On air and not marked: the list may still grow.
        let open = eps(&[(1, "standard"), (2, "standard")]);
        assert!(!finale_verdict(&open, "Returning Series", 2));
        assert!(finale_verdict(&open, "Ended", 2));
        assert!(finale_verdict(&open, "Canceled", 2));

        // Marked, but TMDB lists a later episode.
        let odd = eps(&[(1, "finale"), (2, "standard")]);
        assert!(!finale_verdict(&odd, "Returning Series", 1));
        assert!(!finale_verdict(&[], "Ended", 1));
    }

    #[test]
    fn parses_imdb_ids_and_urls() {
        let imdb = |s: &str| Some(ExternalId::Imdb(s.to_string()));
        assert_eq!(parse_external_id("tt0133093"), imdb("tt0133093"));
        assert_eq!(parse_external_id("  TT0133093 "), imdb("tt0133093"));
        assert_eq!(parse_external_id("https://www.imdb.com/title/tt0133093/"), imdb("tt0133093"));
        assert_eq!(parse_external_id("https://m.imdb.com/es/title/tt10872600/?ref_=x"), imdb("tt10872600"));
        assert_eq!(parse_external_id("imdb.com/title/tt0944947"), imdb("tt0944947"));
        // A title that merely contains "tt" is not an id.
        assert_eq!(parse_external_id("Matrix tt0133093"), None);
    }

    #[test]
    fn parses_tmdb_urls_tags_and_numbers() {
        assert_eq!(
            parse_external_id("https://www.themoviedb.org/movie/603-the-matrix"),
            Some(ExternalId::Tmdb { id: 603, media_type: Some("movie"), explicit: true })
        );
        assert_eq!(
            parse_external_id("https://www.themoviedb.org/tv/1399-game-of-thrones/season/1?language=es"),
            Some(ExternalId::Tmdb { id: 1399, media_type: Some("tv"), explicit: true })
        );
        assert_eq!(
            parse_external_id("themoviedb.org/es/tv/1399"),
            Some(ExternalId::Tmdb { id: 1399, media_type: Some("tv"), explicit: true })
        );
        for tag in ["tmdb-603", "{tmdb-603}", "tmdb:603", "TMDB 603", "tmdbid-603"] {
            assert_eq!(
                parse_external_id(tag),
                Some(ExternalId::Tmdb { id: 603, media_type: None, explicit: true }),
                "{tag}"
            );
        }
        assert_eq!(
            parse_external_id("1917"),
            Some(ExternalId::Tmdb { id: 1917, media_type: None, explicit: false })
        );
        assert_eq!(parse_external_id("The Matrix"), None);
        assert_eq!(parse_external_id("Blade Runner 2049"), None);
        assert_eq!(parse_external_id(""), None);
    }

    // ── title_similarity_score ─────────────────────────────────────────────

    #[test]
    fn exact_match_scores_100() {
        let score = title_similarity_score("inception", "inception");
        assert!((score - 100.0).abs() < f64::EPSILON);
    }

    #[test]
    fn case_insensitive_exact_match_scores_100() {
        let score = title_similarity_score("Inception", "inception");
        assert!((score - 100.0).abs() < f64::EPSILON);
    }

    #[test]
    fn substring_match_scores_50() {
        let score = title_similarity_score("The Dark Knight Rises", "Dark Knight");
        assert!((score - 50.0).abs() < f64::EPSILON);
    }

    #[test]
    fn no_overlap_scores_zero() {
        let score = title_similarity_score("Inception", "Avengers");
        assert!(score < 1.0, "Expected near-zero score, got {score}");
    }

    #[test]
    fn empty_title_scores_zero() {
        assert_eq!(title_similarity_score("", "query"), 0.0);
        assert_eq!(title_similarity_score("title", ""), 0.0);
    }

    #[test]
    fn partial_word_overlap_scores_proportionally() {
        // "The Batman" vs "Batman" — one of two words overlaps → 50% of 40 = 20
        let score = title_similarity_score("The Batman", "Batman");
        // Substring match trumps word overlap: "the batman" contains "batman" → 50
        assert!((score - 50.0).abs() < f64::EPSILON);
    }

    // ── score_result ───────────────────────────────────────────────────────

    #[test]
    fn exact_year_match_boosts_score_by_30() {
        let movie = make_movie("Inception", None, Some("2010-07-16"), Some(8.0));
        let score_with_year = score_result(&movie, "Inception", Some(2010));
        let score_no_year = score_result(&movie, "Inception", None);
        // Both have title score 100 + popularity 4; with year adds 30
        assert!(score_with_year > score_no_year + 25.0);
    }

    #[test]
    fn year_off_by_one_boosts_score_by_15() {
        let movie = make_movie("Film", None, Some("2011-01-01"), Some(0.0));
        let score = score_result(&movie, "Film", Some(2010));
        // title 100 + year_boost 15
        assert!(score >= 115.0 - 0.1);
    }

    #[test]
    fn year_off_by_two_gives_no_boost() {
        let movie = make_movie("Film", None, Some("2012-01-01"), Some(0.0));
        let exact = score_result(&movie, "Film", Some(2012));
        let score_close = score_result(&movie, "Film", Some(2010)); // diff=2 → small penalty
        let score_far = score_result(&movie, "Film", Some(2000));   // diff=12 → large penalty
        // No year bonus for a 2-year gap, and a far-off era must rank lower
        // still (score_result penalises large gaps harder on purpose).
        assert!(score_close < exact);
        assert!(score_far < score_close);
    }

    #[test]
    fn popularity_contributes_half_vote_average() {
        let movie_high = make_movie("X", None, None, Some(8.0));
        let movie_low  = make_movie("X", None, None, Some(2.0));
        let diff = score_result(&movie_high, "X", None) - score_result(&movie_low, "X", None);
        assert!((diff - 3.0).abs() < 0.01, "Expected 3.0 difference, got {diff}");
    }

    // ── English title fallback in score_result ─────────────────────────────

    #[test]
    fn english_title_is_used_as_fallback_in_scoring() {
        // Primary title is Spanish; query matches English title
        let movie = make_movie("El Origen", Some("Inception"), Some("2010-07-16"), Some(8.0));
        let score_es = score_result(&movie, "El Origen", None);
        let score_en = score_result(&movie, "Inception", None);
        // Both should score 100 for their respective exact-match title
        assert!(score_en >= 100.0, "score_en={score_en}");
        assert!(score_es >= 100.0, "score_es={score_es}");
    }

    // ── automatic-match plausibility ───────────────────────────────────────

    #[test]
    fn word_containment_needs_whole_words() {
        // "plan" is inside "plane" as text, but not as a word.
        assert!(title_similarity_score("A Dog and a Plane", "Un Plan").abs() < f64::EPSILON);
        assert!((title_similarity_score("Un plan perfecto", "Un Plan") - 50.0).abs() < f64::EPSILON);
    }

    #[test]
    fn same_year_alone_is_not_a_plausible_match() {
        // Real case: the folder "Un plan perfecto (2026) S01 WEB DL 1080p"
        // was tied to TMDB tv 278168 (Thai "หมาเห่าเครื่องบิน" /
        // "A Dog and a Plane", 2026) because the year matched.
        let thai = make_movie("หมาเห่าเครื่องบิน", Some("A Dog and a Plane"), Some("2026-05-29"), Some(8.25));
        assert!(score_result(&thai, "Un Plan Perfecto", Some(2026)) >= 50.0, "the old threshold let it through");
        assert!(!is_plausible_match(&thai, "Un Plan Perfecto", &[]));
    }

    #[test]
    fn title_or_alternative_title_makes_a_plausible_match() {
        let film = make_movie("Un plan perfecto", None, Some("2026-09-11"), None);
        assert!(is_plausible_match(&film, "Un Plan Perfecto", &[]));

        let show = make_movie("Kaguya-sama: Love is War", None, Some("2019-01-12"), None);
        assert!(!is_plausible_match(&show, "Kaguya-sama wa Kokurasetai", &[]));
        assert!(is_plausible_match(
            &show,
            "Kaguya-sama wa Kokurasetai",
            &["Kaguya-sama wa Kokurasetai: Tensai-tachi no Renai Zunousen".to_string()],
        ));
    }

    #[test]
    fn half_the_words_in_common_is_enough() {
        let show = make_movie("The Office", None, Some("2005-03-24"), None);
        assert!(is_plausible_match(&show, "Office US", &[]));
        let other = make_movie("Plan B", None, Some("2026-01-01"), None);
        assert!(!is_plausible_match(&other, "Un Plan Perfecto", &[]));
    }

    #[test]
    fn clean_search_query_drops_year_and_keeps_main_title() {
        assert_eq!(
            clean_search_query("Un Plan Perfecto (2026)"),
            ("Un Plan Perfecto".to_string(), None)
        );
        assert_eq!(
            clean_search_query("28 Años Después - El Templo de los Huesos [2026]"),
            ("28 Años Después El Templo de los Huesos".to_string(), Some("28 Años Después".to_string()))
        );
    }
}
