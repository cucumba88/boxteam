//! BoxTeam Peticiones server: the API the app uses to ask for titles and vote,
//! plus a Telegram bot that signs group members up.

mod api;
mod auth;
mod client_ip;
mod config;
mod db;
mod error;
mod rate_limit;
mod telegram;
mod tmdb;

use std::net::SocketAddr;
use std::sync::Arc;

use axum::http::{header, HeaderValue, Method};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::Router;
use tower_http::cors::{AllowOrigin, CorsLayer};

use config::Config;
use error::AppError;
use tmdb::Tmdb;

#[derive(Clone)]
pub struct AppState {
    pub db: db::Db,
    pub tmdb: Arc<Tmdb>,
    pub config: Arc<Config>,
}

async fn security_headers(req: axum::extract::Request, next: Next) -> Response {
    let mut resp = next.run(req).await;
    let h = resp.headers_mut();
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

/// Explicit allowlist only (docs/SECURITY.md §2). The desktop app calls from
/// Rust, so it needs no CORS; only BoxTeam's web mode does.
fn cors(origins: &[String]) -> CorsLayer {
    let list: Vec<HeaderValue> = origins.iter().filter_map(|o| HeaderValue::from_str(o).ok()).collect();
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(list))
        .allow_methods([Method::GET, Method::POST, Method::DELETE])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE])
}

pub fn build_router(state: AppState) -> Router {
    let cors = cors(&state.config.allowed_origins);
    api::router()
        .with_state(state)
        .layer(cors)
        .layer(middleware::from_fn(security_headers))
}

/// Creates the owner from env the first time only (docs/SECURITY.md §9): once
/// an owner exists the variables are ignored.
fn bootstrap_owner(db: &db::Db, config: &Config) -> Result<(), AppError> {
    db.with(|c| {
        if db::owner_exists(c)? {
            if config.owner_password.is_some() {
                println!("[setup] owner already exists; PETICIONES_OWNER_PASSWORD is ignored and can be removed");
            }
            return Ok(());
        }
        let (Some(user), Some(pass)) = (&config.owner_username, &config.owner_password) else {
            println!("[setup] no owner yet: set PETICIONES_OWNER_USERNAME and PETICIONES_OWNER_PASSWORD and restart");
            return Ok(());
        };
        if pass.chars().count() < 12 {
            return Err(AppError::internal("PETICIONES_OWNER_PASSWORD must have at least 12 characters"));
        }
        db::insert_user(c, user, &auth::hash_password(pass)?, "owner", true, None)?;
        println!("[setup] owner '{user}' created; remove PETICIONES_OWNER_PASSWORD from the environment");
        Ok(())
    })
}

#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        eprintln!("[fatal] {e}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), String> {
    let config = Config::from_env()?;
    let db_path = config.data_dir.join("peticiones.db");
    let db = db::Db::open(&db_path).map_err(|e| e.message)?;
    bootstrap_owner(&db, &config).map_err(|e| e.message)?;

    let tmdb = match &config.tmdb_api_key {
        Some(key) => Tmdb::from_key(key.clone()),
        None => return Err("PETICIONES_TMDB_API_KEY is required".into()),
    };
    if config.allowed_origins.is_empty() {
        println!("[setup] PETICIONES_ALLOWED_ORIGINS empty: browsers can't call the API (the desktop app can)");
    }

    let state = AppState { db, tmdb: Arc::new(tmdb), config: Arc::new(config) };

    match (&state.config.telegram_bot_token, state.config.telegram_group_id) {
        (Some(token), Some(group)) => {
            let bot = telegram::Bot::new(token.clone(), group);
            tokio::spawn(telegram::run(state.clone(), bot));
        }
        _ => println!("[setup] Telegram not configured: sign-up through the bot is off"),
    }

    let bind = state.config.bind.clone();
    let listener = tokio::net::TcpListener::bind(&bind).await.map_err(|e| format!("bind {bind}: {e}"))?;
    println!("[http] listening on {bind} (db {})", db_path.display());
    axum::serve(listener, build_router(state).into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .map_err(|e| format!("server: {e}"))
}
