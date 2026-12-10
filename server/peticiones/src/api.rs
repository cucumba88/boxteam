//! HTTP API used by the BoxTeam app.

use std::net::SocketAddr;

use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::auth::{self, AppUser};
use crate::client_ip::client_ip;
use crate::db::{self, AskOutcome, ListFilter, RequestRow, UnvoteOutcome, User};
use crate::error::AppError;
use crate::rate_limit;
use crate::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/me", get(me))
        .route("/api/requests", get(list).post(ask))
        .route("/api/requests/{id}/vote", delete(unvote))
}

#[derive(Serialize)]
struct PublicUser {
    username: String,
    role: String,
}

impl From<&User> for PublicUser {
    fn from(u: &User) -> Self {
        Self { username: u.username.clone(), role: u.role.clone() }
    }
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true, "service": "boxteam-peticiones", "version": env!("CARGO_PKG_VERSION") }))
}

#[derive(Deserialize)]
struct LoginBody {
    username: String,
    password: String,
}

#[derive(Serialize)]
struct LoginResponse {
    token: String,
    user: PublicUser,
}

async fn login(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<LoginBody>,
) -> Result<Json<LoginResponse>, AppError> {
    let username = body.username.trim().to_string();
    if username.is_empty() || body.password.is_empty() || username.len() > 64 || body.password.len() > 256 {
        return Err(AppError::bad_request("Escribe usuario y contraseña."));
    }
    let ip = client_ip(&headers, peer.ip());
    if let Err(wait) = rate_limit::check(&username, ip) {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            format!("Demasiados intentos. Prueba otra vez en {} minutos.", wait.as_secs() / 60 + 1),
        ));
    }

    let lookup = username.clone();
    let found = state.db.call(move |c| db::user_with_hash(c, &lookup)).await?;
    let password = body.password;
    let checked = tokio::task::spawn_blocking(move || match found {
        Some((user, hash)) => auth::verify_password(&password, &hash).then_some(user),
        None => {
            auth::burn_verify(&password);
            None
        }
    })
    .await
    .map_err(|e| AppError::internal(format!("verify task: {e}")))?;

    let wrong = || AppError::new(StatusCode::UNAUTHORIZED, "Usuario o contraseña incorrectos.");
    let Some(user) = checked else {
        rate_limit::record_failure(&username, ip);
        return Err(wrong());
    };
    if !user.is_active {
        // Right password, but say nothing more specific than for a wrong one
        // unless the account is only waiting for approval.
        if user.disabled_reason.as_deref() == Some("pending_approval") {
            return Err(AppError::new(StatusCode::FORBIDDEN, "Tu alta está pendiente de aprobación."));
        }
        return Err(AppError::new(StatusCode::FORBIDDEN, "Tu usuario está desactivado."));
    }
    rate_limit::clear(&username, ip);

    let token = auth::new_token();
    let token_hash = auth::hash_token(&token);
    let user_id = user.id;
    state
        .db
        .call(move |c| {
            db::purge_expired_sessions(c)?;
            db::insert_session(c, &token_hash, user_id, "app", auth::APP_SESSION_TTL)
        })
        .await?;
    Ok(Json(LoginResponse { token, user: PublicUser::from(&user) }))
}

async fn logout(State(state): State<AppState>, who: AppUser) -> Result<StatusCode, AppError> {
    state.db.call(move |c| db::delete_session(c, &who.token_hash)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn me(who: AppUser) -> Json<PublicUser> {
    Json(PublicUser::from(&who.user))
}

#[derive(Deserialize)]
struct ListQuery {
    filter: Option<String>,
}

#[derive(Serialize)]
struct RequestList {
    requests: Vec<RequestRow>,
}

async fn list(
    State(state): State<AppState>,
    who: AppUser,
    Query(q): Query<ListQuery>,
) -> Result<Json<RequestList>, AppError> {
    let filter = match q.filter.as_deref() {
        None | Some("open") => ListFilter::Open,
        Some("all") => ListFilter::All,
        Some("mine") => ListFilter::Mine,
        Some(_) => return Err(AppError::bad_request("Filtro no válido (open, all o mine).")),
    };
    let viewer = who.user.id;
    let requests = state.db.call(move |c| db::list_requests(c, viewer, filter)).await?;
    Ok(Json(RequestList { requests }))
}

#[derive(Deserialize)]
struct AskBody {
    media_type: String,
    tmdb_id: i64,
    season: Option<i64>,
}

#[derive(Serialize)]
struct AskResponse {
    /// "created", "voted" or "already_voted".
    outcome: &'static str,
    request: RequestRow,
}

async fn ask(
    State(state): State<AppState>,
    who: AppUser,
    Json(body): Json<AskBody>,
) -> Result<(StatusCode, Json<AskResponse>), AppError> {
    if body.tmdb_id <= 0 {
        return Err(AppError::bad_request("ID de TMDB no válido."));
    }
    match (body.media_type.as_str(), body.season) {
        ("movie", None) => {}
        ("movie", Some(_)) => return Err(AppError::bad_request("Las películas no llevan temporada.")),
        ("tv", Some(s)) if (0..=200).contains(&s) => {}
        ("tv", _) => return Err(AppError::bad_request("Indica la temporada que quieres.")),
        _ => return Err(AppError::bad_request("Tipo no válido (movie o tv).")),
    }
    let meta = state.tmdb.resolve(&body.media_type, body.tmdb_id, body.season).await?;
    let user_id = who.user.id;
    let max_open = state.config.max_open_per_user;
    let (outcome, request) = state
        .db
        .call(move |c| {
            let outcome = db::ask(c, user_id, &meta, max_open)?;
            let id = match outcome {
                AskOutcome::Created(id) | AskOutcome::Voted(id) | AskOutcome::AlreadyVoted(id) => id,
                AskOutcome::TooManyOpen => return Ok((outcome, None)),
            };
            Ok((outcome, db::get_request(c, user_id, id)?))
        })
        .await?;
    let (label, status) = match outcome {
        AskOutcome::Created(_) => ("created", StatusCode::CREATED),
        AskOutcome::Voted(_) => ("voted", StatusCode::OK),
        AskOutcome::AlreadyVoted(_) => ("already_voted", StatusCode::OK),
        AskOutcome::TooManyOpen => {
            return Err(AppError::new(
                StatusCode::CONFLICT,
                format!("Ya tienes {max_open} peticiones abiertas. Espera a que se resuelva alguna."),
            ))
        }
    };
    let request = request.ok_or_else(|| AppError::internal("request vanished after ask"))?;
    Ok((status, Json(AskResponse { outcome: label, request })))
}

async fn unvote(
    State(state): State<AppState>,
    who: AppUser,
    Path(id): Path<i64>,
) -> Result<Json<serde_json::Value>, AppError> {
    let user_id = who.user.id;
    let outcome = state.db.call(move |c| db::unvote(c, user_id, id)).await?;
    let label = match outcome {
        UnvoteOutcome::NotFound => return Err(AppError::not_found("Esa petición no existe.")),
        UnvoteOutcome::NotVoted => return Err(AppError::bad_request("No habías votado esta petición.")),
        UnvoteOutcome::Closed => return Err(AppError::bad_request("La petición ya está cerrada.")),
        UnvoteOutcome::Removed => "removed",
        UnvoteOutcome::RequestDeleted => "request_deleted",
    };
    Ok(Json(serde_json::json!({ "outcome": label })))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Arc;

    use axum::body::Body;
    use axum::http::{Method, Request};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::*;
    use crate::config::Config;
    use crate::tmdb::Tmdb;

    fn state() -> AppState {
        let mut fixed = HashMap::new();
        fixed.insert(("movie".to_string(), 603), ("Matrix".to_string(), Some(1999), vec![]));
        fixed.insert(("tv".to_string(), 1399), ("Juego de tronos".to_string(), Some(2011), vec![0, 1, 2]));
        let db = db::Db::open_in_memory().expect("db");
        // Low-cost hashes keep the test fast; the cost only matters in prod.
        db.with(|c| {
            for name in ["ana", "bea"] {
                let hash = bcrypt::hash("secreto-largo", 4).map_err(|e| AppError::internal(e.to_string()))?;
                db::insert_user(c, name, &hash, "user", true, None)?;
            }
            Ok(())
        })
        .expect("users");
        AppState { db, tmdb: Arc::new(Tmdb::Fixed(fixed)), config: Arc::new(Config::for_tests()) }
    }

    async fn send(app: &Router, method: Method, uri: &str, token: Option<&str>, body: Option<serde_json::Value>) -> (StatusCode, serde_json::Value) {
        let mut req = Request::builder().method(method).uri(uri);
        if let Some(t) = token {
            req = req.header("authorization", format!("Bearer {t}"));
        }
        let req = match body {
            Some(b) => req.header("content-type", "application/json").body(Body::from(b.to_string())),
            None => req.body(Body::empty()),
        }
        .expect("request");
        let mut req = req;
        req.extensions_mut().insert(ConnectInfo(SocketAddr::from(([192, 0, 2, 1], 1234))));
        let resp = app.clone().oneshot(req).await.expect("response");
        let status = resp.status();
        let bytes = resp.into_body().collect().await.expect("body").to_bytes();
        let json = serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null);
        (status, json)
    }

    async fn login_as(app: &Router, name: &str) -> String {
        let (status, json) = send(app, Method::POST, "/api/auth/login", None, Some(serde_json::json!({"username": name, "password": "secreto-largo"}))).await;
        assert_eq!(status, StatusCode::OK, "{json}");
        json["token"].as_str().expect("token").to_string()
    }

    #[tokio::test]
    async fn full_app_flow() {
        let app = crate::build_router(state());
        let (status, _) = send(&app, Method::GET, "/api/requests", None, None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);

        let (status, _) = send(&app, Method::POST, "/api/auth/login", None, Some(serde_json::json!({"username": "ana", "password": "mal"}))).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);

        let ana = login_as(&app, "ana").await;
        let bea = login_as(&app, "BEA").await;

        let (status, me) = send(&app, Method::GET, "/api/me", Some(&ana), None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(me["username"], "ana");

        let (status, json) = send(&app, Method::POST, "/api/requests", Some(&ana), Some(serde_json::json!({"media_type": "movie", "tmdb_id": 603}))).await;
        assert_eq!(status, StatusCode::CREATED);
        assert_eq!(json["outcome"], "created");
        assert_eq!(json["request"]["title"], "Matrix");
        let id = json["request"]["id"].as_i64().expect("id");

        let (status, json) = send(&app, Method::POST, "/api/requests", Some(&bea), Some(serde_json::json!({"media_type": "movie", "tmdb_id": 603}))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["outcome"], "voted");
        assert_eq!(json["request"]["votes"], 2);

        // TV needs an existing season.
        let (status, _) = send(&app, Method::POST, "/api/requests", Some(&bea), Some(serde_json::json!({"media_type": "tv", "tmdb_id": 1399}))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let (status, _) = send(&app, Method::POST, "/api/requests", Some(&bea), Some(serde_json::json!({"media_type": "tv", "tmdb_id": 1399, "season": 9}))).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        let (status, _) = send(&app, Method::POST, "/api/requests", Some(&bea), Some(serde_json::json!({"media_type": "tv", "tmdb_id": 1399, "season": 2}))).await;
        assert_eq!(status, StatusCode::CREATED);

        let (_, list) = send(&app, Method::GET, "/api/requests", Some(&ana), None).await;
        let reqs = list["requests"].as_array().expect("array");
        assert_eq!(reqs.len(), 2);
        assert_eq!(reqs[0]["id"], id, "most voted first");
        assert_eq!(reqs[0]["voted_by_me"], true);
        assert_eq!(reqs[1]["voted_by_me"], false);

        let (status, json) = send(&app, Method::DELETE, &format!("/api/requests/{id}/vote"), Some(&ana), None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["outcome"], "removed");

        let (status, _) = send(&app, Method::POST, "/api/auth/logout", Some(&ana), None).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let (status, _) = send(&app, Method::GET, "/api/me", Some(&ana), None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn responses_carry_security_headers() {
        let app = crate::build_router(state());
        let req = Request::builder().uri("/api/health").body(Body::empty()).expect("req");
        let resp = app.oneshot(req).await.expect("resp");
        assert_eq!(resp.headers()["x-content-type-options"], "nosniff");
        assert_eq!(resp.headers()["cache-control"], "no-store");
    }
}
