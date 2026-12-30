//! News of uploads between the apps of a group, so a new file shows up within
//! a minute or so instead of at the next full pass over the FTP.
//!
//! The app that finishes an upload tells its request server which file it was;
//! the others ask that server once a minute and add just that file
//! ([`crate::commands::index_announced`]). What the server says is only a hint:
//! the file is looked for on this install's own FTP, inside its library root.
//! Full passes go on as always, for whatever was uploaded with something else
//! and for what was deleted.
//!
//! It needs nobody to set anything up: any "Cuenta BoxTeam" linked to the FTP
//! account does, and without one, or with an older server, nothing changes.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use reqwest::Method;
use serde::Deserialize;
use tauri::Manager;

use crate::db::{AppConfig, Db};
use crate::peticiones::{required, with_session, PetError, Who};

const POLL_EVERY: Duration = Duration::from_secs(60);
/// Files are waiting for a full pass to end, or for the FTP to answer.
const POLL_BUSY: Duration = Duration::from_secs(10);
/// A server that fails (or is too old to have this) is left alone a while.
const RETRY_AFTER: Duration = Duration::from_secs(10 * 60);
const TELL_AGAIN_SECS: [u64; 3] = [30, 120, 600];
/// Failed tries before leaving the files to the next full pass.
const MAX_TRIES: u8 = 5;
/// More than this at once is a full pass's job.
const MAX_WAITING: usize = 500;
/// Folders where an announced file may be, when several look alike.
const MAX_PLACES: usize = 4;

#[derive(Default)]
struct Waiting {
    paths: BTreeSet<String>,
    tries: u8,
}

/// FTP account → announced files not looked at yet.
static WAITING: LazyLock<Mutex<BTreeMap<i64, Waiting>>> = LazyLock::new(Mutex::default);
/// What this install told: it comes back with everyone else's.
static MINE: LazyLock<Mutex<HashSet<(i64, String)>>> = LazyLock::new(Mutex::default);
static WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Tells FTP servers apart without saying which one it is.
fn ftp_key(config: &AppConfig) -> String {
    let address = format!("boxteam-ftp:{}:{}", config.ftp_host.trim().to_lowercase(), config.ftp_port);
    ring::digest::digest(&ring::digest::SHA256, address.as_bytes()).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

fn under(path: &str, root: &str) -> bool {
    path.strip_prefix(root.trim_end_matches('/')).is_some_and(|rest| rest.starts_with('/'))
}

/// Where a file announced by another app would be on this account. Two users
/// of one FTP may see it from different home folders ("/Contenido/Series/…"
/// for one is "/Series/…" for the other), so folders are added or taken off
/// the front until it fits the ones the library has (`known`).
pub fn here(path: &str, root: &str, known: &HashSet<String>) -> Vec<String> {
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    let odd = segments.iter().any(|s| matches!(*s, "." | "..")) || path.chars().any(char::is_control);
    let Some((_, dirs)) = segments.split_last().filter(|_| !odd && path.starts_with('/')) else { return vec![] };

    let from = |n: usize| format!("/{}", segments[n..].join("/"));
    let mut places = Vec::new();
    if let Some(n) = (0..dirs.len()).find(|&n| known.contains(&format!("/{}", dirs[n]))) {
        places.push(from(n));
    } else {
        // The deepest folder in common says the most.
        for n in (1..=dirs.len()).rev() {
            let tail = format!("/{}", dirs[..n].join("/"));
            places.extend(known.iter().filter_map(|k| k.strip_suffix(tail.as_str())).map(|front| format!("{front}{}", from(0))));
            if !places.is_empty() {
                break;
            }
        }
    }
    if places.is_empty() {
        places.push(from(0));
    }
    places.retain(|p| under(p, root));
    places.sort();
    places.truncate(MAX_PLACES);
    places
}

fn wait_for(account_id: i64, paths: impl IntoIterator<Item = String>) {
    let mut all = lock(&WAITING);
    let w = all.entry(account_id).or_default();
    for p in paths {
        if w.paths.len() < MAX_WAITING {
            w.paths.insert(p);
        }
    }
    if w.paths.is_empty() {
        all.remove(&account_id);
    }
}

/// `filename` has just been uploaded into `dir`: adds it here and tells the
/// others.
pub fn uploaded(db: &Db, account_id: i64, dir: &str, filename: &str) {
    let Ok(config) = db.load_config_for(account_id) else { return };
    let path = format!("/{}/{filename}", dir.trim_matches('/')).replacen("//", "/", 1);
    // Outside the library nobody would add it, and it may be private.
    if !under(&path, &config.ftp_root) {
        return;
    }
    wait_for(account_id, [path.clone()]);
    WAKE.notify_one();

    let (db, body) = (db.clone(), serde_json::json!({ "ftp": ftp_key(&config), "paths": [path] }));
    lock(&MINE).insert((account_id, path));
    tauri::async_runtime::spawn(async move {
        for wait in TELL_AGAIN_SECS.into_iter().map(Some).chain([None]) {
            match (on_server::<serde_json::Value>(&db, account_id, Method::POST, "/api/ftp/changes", Some(&body)).await, wait) {
                (Err(PetError::Upstream(_)), Some(secs)) => tokio::time::sleep(Duration::from_secs(secs)).await,
                _ => return,
            }
        }
    });
}

/// One call with whichever account of this install is signed in for that FTP.
async fn on_server<T: serde::de::DeserializeOwned>(
    db: &Db,
    account_id: i64,
    method: Method,
    path: &str,
    body: Option<&serde_json::Value>,
) -> Result<Option<T>, PetError> {
    let mut last = PetError::NotConnected(String::new());
    for (user_id, _) in db.peticiones_links().map_err(PetError::Upstream)?.into_iter().filter(|l| l.1 == account_id) {
        match with_session(db, Who { user_id, account_id }, method.clone(), path, body.cloned()).await {
            Err(e @ PetError::NotConnected(_)) => last = e,
            other => return other,
        }
    }
    Err(last)
}

#[derive(Deserialize)]
struct Changes {
    last: i64,
    #[serde(default)]
    more: bool,
    #[serde(default)]
    paths: Vec<String>,
}

/// Where each account goes on from. Not kept between runs: a full pass
/// covers what happened while the app was closed.
#[derive(Default)]
struct Seen {
    last: HashMap<(i64, String), i64>,
    rest_until: HashMap<i64, Instant>,
}

async fn ask(db: &Db, seen: &mut Seen, account_id: i64) -> Result<(), PetError> {
    let key = ftp_key(&db.load_config_for(account_id).map_err(PetError::Upstream)?);
    for _ in 0..5 {
        let at = (account_id, key.clone());
        let after = seen.last.get(&at).map_or(String::new(), |id| format!("&after={id}"));
        let news: Changes =
            required(on_server(db, account_id, Method::GET, &format!("/api/ftp/changes?ftp={key}{after}"), None).await?)?;
        seen.last.insert(at, news.last);
        let mut mine = lock(&MINE);
        wait_for(account_id, news.paths.into_iter().filter(|p| !mine.remove(&(account_id, p.clone()))));
        if !news.more {
            break;
        }
    }
    Ok(())
}

async fn ask_all(db: &Db, seen: &mut Seen) {
    let accounts: BTreeSet<i64> = match db.peticiones_links() {
        Ok(links) => links.into_iter().map(|l| l.1).collect(),
        Err(e) => return eprintln!("[ftp changes] {e}"),
    };
    for id in accounts {
        if seen.rest_until.get(&id).is_some_and(|until| Instant::now() < *until) {
            continue;
        }
        // Not logged: an old server or one that is off would fill the log.
        if ask(db, seen, id).await.is_err() {
            seen.rest_until.insert(id, Instant::now() + RETRY_AFTER);
        }
    }
}

/// Looks at what is waiting. True if the library has something new.
async fn look(db: &Db, window: Option<tauri::WebviewWindow>, queue: Option<crate::downloads::SharedQueue>) -> bool {
    let mut any = false;
    let waiting = std::mem::take(&mut *lock(&WAITING));
    for (account_id, mut w) in waiting {
        let paths: Vec<String> = w.paths.iter().cloned().collect();
        match crate::commands::index_announced(db, window.clone(), queue.clone(), account_id, &paths).await {
            Ok(Some(new)) => {
                any |= new > 0;
                continue;
            }
            Ok(None) => {}
            Err(e) => {
                w.tries += 1;
                if w.tries >= MAX_TRIES {
                    eprintln!("[ftp changes] {} file(s) left for the next full pass: {e}", paths.len());
                    continue;
                }
            }
        }
        wait_for(account_id, w.paths);
        if let Some(again) = lock(&WAITING).get_mut(&account_id) {
            again.tries = w.tries;
        }
    }
    any
}

pub fn start(app: tauri::AppHandle, db: Db) {
    tauri::async_runtime::spawn(async move {
        let mut seen = Seen::default();
        loop {
            ask_all(&db, &mut seen).await;
            let queue = app.state::<crate::downloads::SharedQueue>().inner().clone();
            if look(&db, crate::visible_main_window(&app), Some(queue)).await {
                crate::notify_library_refreshed(&app);
                crate::ws_broadcast("library:refreshed", serde_json::json!({}));
            }
            let pause = if lock(&WAITING).is_empty() { POLL_EVERY } else { POLL_BUSY };
            tokio::time::timeout(pause, WAKE.notified()).await.ok();
        }
    });
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::extract::{Query, State};
    use axum::http::StatusCode;
    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::{json, Value};

    use super::*;
    use crate::test_ftp::{Behaviour, FakeFtp};

    fn known(dirs: &[&str]) -> HashSet<String> {
        dirs.iter().map(|d| d.to_string()).collect()
    }

    #[test]
    fn the_same_file_from_another_home_folder() {
        let file = "/Contenido/Series/Lost/S01/Lost.S01E01.mkv";
        let mine = known(&["/Series", "/Series/Lost", "/Pelis"]);
        assert_eq!(here(file, "/", &mine), ["/Series/Lost/S01/Lost.S01E01.mkv"]);
        // The other way round, a new show included.
        let whole = known(&["/Contenido", "/Contenido/Series", "/Contenido/Pelis", "/Otros", "/Otros/Pelis"]);
        assert_eq!(here(file, "/Contenido", &whole), [file]);
        assert_eq!(here("/Series/Nueva/a.mkv", "/", &whole), ["/Contenido/Series/Nueva/a.mkv"]);
        // Could be either: both are looked at, unless one is out of the library.
        assert_eq!(here("/Pelis/a.mkv", "/", &whole), ["/Contenido/Pelis/a.mkv", "/Otros/Pelis/a.mkv"]);
        assert_eq!(here("/Pelis/a.mkv", "/Otros/", &whole), ["/Otros/Pelis/a.mkv"]);
        assert_eq!(here("/Pelis/a.mkv", "/", &known(&[])), ["/Pelis/a.mkv"], "an empty library");
    }

    #[test]
    fn what_a_server_must_not_make_us_look_at() {
        let k = known(&["/Series"]);
        for path in ["", "/", "a.mkv", "/Series/../secreto/a.mkv", "/Series/a\r\nDELE b.mkv"] {
            assert!(here(path, "/", &k).is_empty(), "{path:?}");
        }
        assert!(here("/Otra/a.mkv", "/Series", &k).is_empty(), "outside the library");
        assert!(here("/Series2/a.mkv", "/Series", &k).is_empty());
    }

    /// Two installs of a group, on the same FTP with different home folders,
    /// and a request server that passes the news on.
    #[tokio::test]
    async fn an_upload_reaches_the_other_app_without_a_full_pass() {
        type Told = Arc<Mutex<Vec<(String, String)>>>;
        async fn tell(State(told): State<Told>, Json(b): Json<Value>) -> StatusCode {
            let ftp = b["ftp"].as_str().unwrap_or_default();
            for p in b["paths"].as_array().into_iter().flatten() {
                lock(&told).push((ftp.to_string(), p.as_str().unwrap_or_default().to_string()));
            }
            StatusCode::NO_CONTENT
        }
        async fn news(State(told): State<Told>, Query(q): Query<HashMap<String, String>>) -> Json<Value> {
            let told = lock(&told);
            let after = q.get("after").and_then(|a| a.parse().ok()).unwrap_or(told.len());
            let paths: Vec<&str> = told.iter().skip(after).filter(|t| Some(&t.0) == q.get("ftp")).map(|t| t.1.as_str()).collect();
            Json(json!({ "last": told.len(), "more": false, "paths": paths }))
        }
        let told = Told::default();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("addr"));
        let app = Router::new().route("/api/ftp/changes", get(news).post(tell)).with_state(told.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.ok() });

        let ftp = FakeFtp::start(Behaviour::default()).await;
        ftp.put("/Series/Lost/Lost.S01E01.1080p.mkv", vec![1; 10]);
        ftp.put("/Series/Lost/Lost.S01E02.1080p.mkv", vec![1; 20]);
        // Half uploaded: nobody has announced it.
        ftp.put("/Series/Lost/Lost.S01E03.1080p.mkv", vec![1; 3]);
        ftp.put("/Pelis/Otra.2020.mkv", vec![1; 3]);
        let db = Db::in_memory_for_tests();
        for (k, v) in [("ftp_host", ""), ("ftp_port", "21"), ("ftp_user", ""), ("ftp_pass", ""), ("tmdb_api_key", "")] {
            db.set_config_for_tests(k, v);
        }
        // Not the main account: what waits is shared with the upload tests.
        let account = serde_json::from_value(json!({ "name": "Grupo", "host": ftp.endpoint.host, "port": ftp.endpoint.port,
            "user": ftp.endpoint.user, "pass": ftp.endpoint.pass, "root": "/", "peticiones_url": url }));
        let id = db.save_ftp_account(account.expect("account")).expect("save");
        let waiting = || lock(&WAITING).contains_key(&id);
        // Like the app, it looks again while a full pass (here, one of
        // another test) has the turn.
        let look_until_done = || async {
            let mut any = false;
            for _ in 0..500 {
                any |= look(&db, None, None).await;
                if !waiting() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            any
        };
        db.upsert_peticiones_account(0, id, &url, "ana", "user", "t").expect("link");
        let old = "/Series/Lost/Lost.S01E01.1080p.mkv";
        let parsed = crate::parser::parse_media_path(old, "Lost.S01E01.1080p.mkv");
        db.upsert_media(id, old, "Lost.S01E01.1080p.mkv", Some(10), &parsed, Some("tv"), None, "/").expect("old");

        let mut seen = Seen::default();
        ask(&db, &mut seen, id).await.expect("start");
        assert!(!waiting(), "the past is not news");

        let key = ftp_key(&db.load_config_for(id).expect("config"));
        lock(&told).push((key.clone(), "/Contenido/Series/Lost/Lost.S01E02.1080p.mkv".into()));
        lock(&told).push(("otro".into(), "/Pelis/Otra.2020.mkv".into()));
        ask(&db, &mut seen, id).await.expect("ask");

        // The FTP doesn't answer at first: it is tried again.
        ftp.with(|b| b.refuse_login = true);
        assert!(!look(&db, None, None).await);
        ftp.with(|b| b.refuse_login = false);
        assert!(look_until_done().await);
        assert!(!waiting());
        let mut paths: Vec<String> = db.get_all_media().expect("media").into_iter().map(|m| m.ftp_path).collect();
        paths.sort();
        assert_eq!(paths, [old, "/Series/Lost/Lost.S01E02.1080p.mkv"], "only what was announced, and nothing removed");
        let listed: Vec<String> = ftp.log().into_iter().filter(|l| l.starts_with("CWD")).collect();
        assert_eq!(listed, ["CWD /Series/Lost"], "one folder, not the whole FTP");

        // This install's own uploads are told, added here and not looked at twice.
        uploaded(&db, id, "/Pelis/", "Otra.2020.mkv");
        assert!(look_until_done().await);
        let mine = (key, "/Pelis/Otra.2020.mkv".to_string());
        for _ in 0..100 {
            if lock(&told).contains(&mine) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(lock(&told).contains(&mine));
        ask(&db, &mut seen, id).await.expect("ask");
        assert!(!waiting());
    }
}
