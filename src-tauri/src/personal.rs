//! The interface settings of each web user, the same on all their devices.
//! What they hold is the frontend's business (`src/lib/personalSync.ts`):
//! here they are only text under a known name.

use std::collections::BTreeMap;

use rusqlite::params;

use crate::db::Db;

pub const TABLES_SQL: &str = "
CREATE TABLE IF NOT EXISTS personal_settings (
    user_id INTEGER NOT NULL,
    key     TEXT NOT NULL,
    value   TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
);";

/// Mirrors `PERSONAL_KEYS` in `src/lib/personalChanged.ts`.
const KEYS: [&str; 7] = [
    "boxteam.prefs.v1",
    "boxteam.menu.v1",
    "boxteam.welcome.v1",
    "boxteam.language",
    "boxteam-theme",
    "boxteam-all-view",
    "boxteam_mark_4k_posters",
];
const MAX_VALUE: usize = 16 * 1024;

pub type Values = BTreeMap<String, String>;

/// A name or a size this version doesn't take.
pub fn valid(values: &Values) -> bool {
    values.iter().all(|(key, value)| KEYS.contains(&key.as_str()) && value.len() <= MAX_VALUE)
}

pub fn get(db: &Db, user_id: i64) -> Result<Values, String> {
    let c = db.conn()?;
    let mut stmt = c
        .prepare("SELECT key, value FROM personal_settings WHERE user_id = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![user_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

/// Only what is given changes.
pub fn set(db: &Db, user_id: i64, values: &Values) -> Result<(), String> {
    let mut c = db.conn()?;
    let tx = c.transaction().map_err(|e| e.to_string())?;
    for (key, value) in values {
        tx.execute(
            "INSERT INTO personal_settings (user_id, key, value) VALUES (?1, ?2, ?3)
             ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value",
            params![user_id, key, value],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(pairs: &[(&str, &str)]) -> Values {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn each_user_has_their_own_and_only_what_is_given_changes() {
        let db = Db::in_memory_for_tests();
        set(&db, 1, &values(&[("boxteam-theme", "dark"), ("boxteam.language", "es")])).unwrap();
        set(&db, 1, &values(&[("boxteam-theme", "light")])).unwrap();
        set(&db, 2, &values(&[("boxteam-theme", "system")])).unwrap();
        assert_eq!(get(&db, 1).unwrap(), values(&[("boxteam-theme", "light"), ("boxteam.language", "es")]));
        assert_eq!(get(&db, 2).unwrap(), values(&[("boxteam-theme", "system")]));
        db.delete_web_user(1).unwrap();
        assert!(get(&db, 1).unwrap().is_empty());
        assert_eq!(get(&db, 2).unwrap().len(), 1);
    }

    #[test]
    fn takes_only_known_names_of_a_sane_size() {
        assert!(valid(&values(&[("boxteam.prefs.v1", "{}")])));
        assert!(!valid(&values(&[("boxteam_web_token", "x")])));
        assert!(!valid(&values(&[("boxteam.prefs.v1", &"x".repeat(MAX_VALUE + 1))])));
    }
}
