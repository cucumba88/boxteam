//! Configuration from environment variables (see server/peticiones/README.md).

use std::path::PathBuf;

pub struct Config {
    pub bind: String,
    pub data_dir: PathBuf,
    pub public_url: String,
    pub tmdb_api_key: Option<String>,
    pub telegram_bot_token: Option<String>,
    pub telegram_group_id: Option<i64>,
    pub require_approval: bool,
    pub max_open_per_user: i64,
    pub allowed_origins: Vec<String>,
    pub owner_username: Option<String>,
    pub owner_password: Option<String>,
}

fn var(name: &str) -> Option<String> {
    std::env::var(name).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let telegram_group_id = match var("PETICIONES_TELEGRAM_GROUP_ID") {
            Some(v) => Some(v.parse().map_err(|_| format!("PETICIONES_TELEGRAM_GROUP_ID is not a number: {v}"))?),
            None => None,
        };
        let max_open_per_user = match var("PETICIONES_MAX_OPEN_PER_USER") {
            Some(v) => v.parse().map_err(|_| format!("PETICIONES_MAX_OPEN_PER_USER is not a number: {v}"))?,
            None => 5,
        };
        Ok(Self {
            bind: var("PETICIONES_BIND").unwrap_or_else(|| "0.0.0.0:8787".into()),
            data_dir: PathBuf::from(var("PETICIONES_DATA_DIR").unwrap_or_else(|| "./data".into())),
            public_url: var("PETICIONES_PUBLIC_URL").unwrap_or_else(|| "http://localhost:8787".into()),
            tmdb_api_key: var("PETICIONES_TMDB_API_KEY"),
            telegram_bot_token: var("PETICIONES_TELEGRAM_BOT_TOKEN"),
            telegram_group_id,
            require_approval: matches!(var("PETICIONES_REQUIRE_APPROVAL").as_deref(), Some("1" | "true" | "yes")),
            max_open_per_user,
            allowed_origins: var("PETICIONES_ALLOWED_ORIGINS")
                .map(|v| v.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect())
                .unwrap_or_default(),
            owner_username: var("PETICIONES_OWNER_USERNAME"),
            owner_password: var("PETICIONES_OWNER_PASSWORD"),
        })
    }

    #[cfg(test)]
    pub fn for_tests() -> Self {
        Self {
            bind: "127.0.0.1:0".into(),
            data_dir: PathBuf::from("."),
            public_url: "https://peticiones.example".into(),
            tmdb_api_key: None,
            telegram_bot_token: None,
            telegram_group_id: None,
            require_approval: false,
            max_open_per_user: 5,
            allowed_origins: vec![],
            owner_username: None,
            owner_password: None,
        }
    }
}
