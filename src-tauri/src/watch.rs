//! Which subscription platforms have a title, and in which countries.
//!
//! TMDB (JustWatch data) answers for every country at once. Spain's platforms
//! go first: when a title has some there, those are its platforms. When it has
//! none, they are the ones that have it in most other countries.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

use crate::tmdb::WATCH_REGION;

/// Most platforms kept of a title that isn't in Spain.
const MAX_ABROAD: usize = 3;
/// Most countries named for a platform; the rest are only counted.
const MAX_COUNTRIES: usize = 3;

/// Where a platform has a title.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Countries {
    /// ISO 3166-1 codes, Spain first; not all of them when there are many.
    pub countries: Vec<String>,
    /// How many countries in all.
    pub total: usize,
}

/// By TMDB provider id.
pub type CountryMap = BTreeMap<i64, Countries>;

#[derive(Debug, Deserialize, Default)]
pub struct RawProviderRef {
    provider_id: i64,
    #[serde(default)]
    provider_name: String,
}
#[derive(Debug, Deserialize, Default)]
pub struct RawRegion {
    #[serde(default)]
    flatrate: Vec<RawProviderRef>,
}
/// TMDB's answer, by country.
#[derive(Debug, Deserialize, Default)]
pub struct RawWatch {
    #[serde(default)]
    results: HashMap<String, RawRegion>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Platforms {
    pub ids: Vec<i64>,
    pub countries: CountryMap,
}

/// Spain, then the countries people here know best, then by code.
fn country_order(code: &str) -> (usize, &str) {
    let first = [WATCH_REGION, "US", "GB", "MX", "FR", "DE", "IT", "PT"];
    (first.iter().position(|c| *c == code).unwrap_or(first.len()), code)
}

/// Sold through another shop ("Max Amazon Channel"): says nothing new.
fn is_channel(p: &RawProviderRef) -> bool {
    p.provider_name.trim_end().ends_with("Channel")
}

/// The subscription platforms of a title. `main_id` joins the ids that are the
/// same platform (ad tiers, rebrands).
pub fn platforms(watch: &RawWatch, main_id: impl Fn(i64) -> i64) -> Platforms {
    let mut codes: Vec<&str> = watch.results.keys().map(String::as_str).collect();
    codes.sort_by_key(|c| country_order(c));
    let mut at: HashMap<i64, Vec<&str>> = HashMap::new();
    // In the order they are first seen: Spain's as TMDB has them.
    let mut seen: Vec<i64> = Vec::new();
    for code in codes {
        for p in &watch.results[code].flatrate {
            if code != WATCH_REGION && is_channel(p) {
                continue;
            }
            let id = main_id(p.provider_id);
            let list = at.entry(id).or_insert_with(|| {
                seen.push(id);
                Vec::new()
            });
            if list.last() != Some(&code) && !list.contains(&code) {
                list.push(code);
            }
        }
    }
    let here: Vec<i64> = seen.iter().copied().filter(|id| at[id].first() == Some(&WATCH_REGION)).collect();
    let ids = if here.is_empty() {
        seen.sort_by_key(|id| std::cmp::Reverse(at[id].len()));
        seen.truncate(MAX_ABROAD);
        seen
    } else {
        here
    };
    let countries = ids
        .iter()
        .map(|id| {
            let all = &at[id];
            (*id, Countries { countries: all.iter().take(MAX_COUNTRIES).map(|c| c.to_string()).collect(), total: all.len() })
        })
        .collect();
    Platforms { ids, countries }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(json: &str) -> Platforms {
        platforms(&serde_json::from_str(json).expect("json"), |id| if id == 1796 { 8 } else { id })
    }

    fn at(countries: &[&str], total: usize) -> Countries {
        Countries { countries: countries.iter().map(|c| c.to_string()).collect(), total }
    }

    #[test]
    fn spain_first_with_its_other_countries() {
        let p = read(
            r#"{"results":{"US":{"flatrate":[{"provider_id":15},{"provider_id":8}]},"ES":{"flatrate":[{"provider_id":63},{"provider_id":8},{"provider_id":1796}]},
                "AR":{"flatrate":[{"provider_id":8}]},"CL":{"flatrate":[{"provider_id":8}]},"FR":{}}}"#,
        );
        assert_eq!(p.ids, [63, 8], "only Spain's");
        assert_eq!(p.countries[&8], at(&["ES", "US", "AR"], 4));
        assert_eq!(p.countries[&63], at(&["ES"], 1));
    }

    #[test]
    fn elsewhere_when_spain_has_none() {
        let p = read(
            r#"{"results":{"ES":{},"US":{"flatrate":[{"provider_id":15},{"provider_id":9,"provider_name":"Hulu Amazon Channel "}]},
                "JP":{"flatrate":[{"provider_id":84},{"provider_id":1796}]},"KR":{"flatrate":[{"provider_id":8}]},"CA":{"flatrate":[{"provider_id":230}]}}}"#,
        );
        assert_eq!(p.ids, [8, 15, 230], "most countries first, three at most");
        assert_eq!(p.countries[&8], at(&["JP", "KR"], 2));
        assert_eq!(p.countries[&15], at(&["US"], 1));
        assert_eq!(read(r#"{"results":{}}"#), Platforms::default());
    }
}
