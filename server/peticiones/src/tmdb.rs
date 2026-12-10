//! TMDB lookups: the server takes only `media_type + tmdb_id (+ season)` from
//! the app and fetches title, year and poster itself, so a request can't carry
//! made-up metadata.

use std::collections::HashMap;

use serde::Deserialize;

use crate::db::NewRequest;
use crate::error::AppError;

#[derive(Clone)]
pub enum Tmdb {
    Api { client: reqwest::Client, key: String },
    /// Canned answers for tests: (media_type, tmdb_id) → title, year, seasons.
    Fixed(HashMap<(String, i64), (String, Option<i64>, Vec<i64>)>),
}

#[derive(Deserialize)]
struct MovieDto {
    title: Option<String>,
    release_date: Option<String>,
    poster_path: Option<String>,
}

#[derive(Deserialize)]
struct SeasonDto {
    season_number: i64,
    poster_path: Option<String>,
}

#[derive(Deserialize)]
struct TvDto {
    name: Option<String>,
    first_air_date: Option<String>,
    poster_path: Option<String>,
    #[serde(default)]
    seasons: Vec<SeasonDto>,
}

fn year_of(date: Option<&str>) -> Option<i64> {
    date.and_then(|d| d.get(..4)).and_then(|y| y.parse().ok())
}

impl Tmdb {
    pub fn from_key(key: String) -> Self {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self::Api { client, key }
    }

    async fn get<T: for<'de> Deserialize<'de>>(&self, path: &str) -> Result<Option<T>, AppError> {
        let Self::Api { client, key } = self else { return Ok(None) };
        let url = format!("https://api.themoviedb.org/3/{path}?language=es-ES");
        // v4 read tokens are long JWTs (Bearer); v3 keys are 32 hex chars.
        let req = if key.len() > 40 {
            client.get(&url).bearer_auth(key)
        } else {
            client.get(&url).query(&[("api_key", key.as_str())])
        };
        let unavailable = |detail: String| {
            eprintln!("[tmdb] {path}: {detail}");
            AppError::new(axum::http::StatusCode::BAD_GATEWAY, "No he podido consultar TMDB. Prueba más tarde.")
        };
        let resp = req.send().await.map_err(|e| unavailable(e.without_url().to_string()))?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Err(unavailable(format!("HTTP {}", resp.status())));
        }
        resp.json::<T>().await.map(Some).map_err(|e| unavailable(format!("json: {}", e.without_url())))
    }

    /// Checks the title (and season) exist and returns the stored metadata.
    pub async fn resolve(&self, media_type: &str, tmdb_id: i64, season: Option<i64>) -> Result<NewRequest, AppError> {
        let missing = || AppError::not_found("No encuentro ese título en TMDB.");
        let no_season = || AppError::not_found("Esa temporada no existe en TMDB.");
        let base = |title: String, year: Option<i64>, poster: Option<String>| NewRequest {
            media_type: media_type.to_string(),
            tmdb_id,
            season,
            title,
            year,
            poster_path: poster,
        };

        if let Self::Fixed(map) = self {
            let (title, year, seasons) = map.get(&(media_type.to_string(), tmdb_id)).ok_or_else(missing)?;
            if let Some(s) = season {
                if !seasons.contains(&s) {
                    return Err(no_season());
                }
            }
            return Ok(base(title.clone(), *year, None));
        }

        match media_type {
            "movie" => {
                let m: MovieDto = self.get(&format!("movie/{tmdb_id}")).await?.ok_or_else(missing)?;
                Ok(base(m.title.unwrap_or_default(), year_of(m.release_date.as_deref()), m.poster_path))
            }
            _ => {
                let t: TvDto = self.get(&format!("tv/{tmdb_id}")).await?.ok_or_else(missing)?;
                let s = season.unwrap_or(-1);
                let found = t.seasons.iter().find(|x| x.season_number == s).ok_or_else(no_season)?;
                let poster = found.poster_path.clone().or(t.poster_path);
                Ok(base(t.name.unwrap_or_default(), year_of(t.first_air_date.as_deref()), poster))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn year_parsing() {
        assert_eq!(year_of(Some("2024-05-01")), Some(2024));
        assert_eq!(year_of(Some("")), None);
        assert_eq!(year_of(None), None);
    }
}
