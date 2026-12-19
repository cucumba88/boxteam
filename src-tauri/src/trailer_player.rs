//! Desktop only: the page that hosts YouTube's player for the app window.
//!
//! YouTube refuses to play (error 153) in a page that sends no HTTP Referer,
//! and WebKit sends none from `tauri://localhost`. So the desktop app frames
//! this tiny page instead, served on a random loopback port from the first
//! trailer on. It serves nothing else: no library data, no API.

use axum::{
    extract::{Path, Query},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Router,
};
use serde::Deserialize;
use tokio::sync::OnceCell;

/// Only the app's own window (and Vite in dev) may frame the page.
const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; \
    frame-src https://www.youtube-nocookie.com; base-uri 'none'; \
    frame-ancestors tauri://localhost http://tauri.localhost https://tauri.localhost http://localhost:1420";

static PORT: OnceCell<u16> = OnceCell::const_new();

#[derive(Debug, Deserialize)]
struct PlayerQuery {
    #[serde(default)]
    lang: String,
}

fn headers() -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(CSP));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("strict-origin-when-cross-origin"));
    h.insert(HeaderName::from_static("x-content-type-options"), HeaderValue::from_static("nosniff"));
    h
}

fn page(key: &str, language: &str) -> String {
    format!(
        r#"<!doctype html><html lang="{language}"><meta charset="utf-8"><title>BoxTeam</title>
<style>html,body{{margin:0;height:100%;background:#000;overflow:hidden}}iframe{{display:block;width:100%;height:100%;border:0}}</style>
<iframe title="YouTube" src="https://www.youtube-nocookie.com/embed/{key}?autoplay=1&amp;playsinline=1&amp;rel=0&amp;enablejsapi=1&amp;hl={language}" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
<script src="/player.js"></script></html>"#
    )
}

async fn player(Path(key): Path<String>, Query(q): Query<PlayerQuery>) -> Response {
    if !crate::trailers::is_video_key(&key) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let language = crate::trailers::parse_language(&q.lang).unwrap_or("es");
    (headers(), Html(page(&key, language))).into_response()
}

async fn script() -> impl IntoResponse {
    let mut h = headers();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/javascript"));
    (h, include_str!("trailer_player.js"))
}

fn router() -> Router {
    Router::new().route("/player/{key}", get(player)).route("/player.js", get(script))
}

async fn start() -> Result<u16, String> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = axum::serve(listener, router()).await {
            eprintln!("[trailers] player page stopped: {e}");
        }
    });
    Ok(port)
}

/// Address of the player page for a video, starting the server if needed.
pub async fn url(key: &str, language: &str) -> Result<String, String> {
    if !crate::trailers::is_video_key(key) {
        return Err("Tráiler desconocido.".to_string());
    }
    let language = crate::trailers::parse_language(language).unwrap_or("es");
    let port = PORT.get_or_try_init(start).await.map_err(|e| {
        eprintln!("[trailers] player page failed to start: {e}");
        "No se ha podido abrir el reproductor.".to_string()
    })?;
    Ok(format!("http://127.0.0.1:{port}/player/{key}?lang={language}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn serves_only_the_player() {
        assert!(url("\"><script>", "es").await.is_err());
        let address = url("aqz-KE-bpKQ", "en").await.unwrap();
        assert!(address.starts_with("http://127.0.0.1:"));

        let res = reqwest::get(&address).await.unwrap();
        assert_eq!(res.status(), 200);
        assert!(res.headers()["content-security-policy"].to_str().unwrap().contains("frame-ancestors tauri://localhost"));
        assert_eq!(res.headers()["referrer-policy"], "strict-origin-when-cross-origin");
        let body = res.text().await.unwrap();
        assert!(body.contains("/embed/aqz-KE-bpKQ?") && body.contains("hl=en"));

        let base = address.split("/player/").next().unwrap();
        assert_eq!(reqwest::get(format!("{base}/player/nope")).await.unwrap().status(), 404);
        assert_eq!(reqwest::get(format!("{base}/api/media")).await.unwrap().status(), 404);
        assert_eq!(reqwest::get(format!("{base}/player.js")).await.unwrap().status(), 200);
    }
}
