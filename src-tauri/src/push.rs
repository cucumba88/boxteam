//! Push notifications: what reaches the bell, on the phone with the app closed.
//!
//! Standard Web Push, without anybody in between but the browser's own push
//! service (Apple, Google, Mozilla or Microsoft): the message is encrypted for
//! that browser (RFC 8291) and signed with this install's key (RFC 8292). What
//! each browser got is written down, so a restart or a network failure loses
//! nothing. Only what matters is pushed (`TOPICS`), each type with its switch.
//! Rows keep facts, as in notices.rs: the service worker (src/sw.ts) writes the
//! sentence.

use std::sync::LazyLock;
use std::time::Duration;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use ring::{aead, agreement, hkdf};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

use crate::db::Db;
use crate::downloads::{DownloadStatus, SharedQueue};

/// `session_id`: signing out, or changing the password elsewhere, also ends
/// the notifications of that browser.
pub const TABLES_SQL: &str = "
    CREATE TABLE IF NOT EXISTS push_key (
        id    INTEGER PRIMARY KEY CHECK (id = 1),
        pkcs8 BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id     INTEGER NOT NULL,
        session_id  TEXT    NOT NULL,
        endpoint    TEXT    NOT NULL UNIQUE,
        p256dh      TEXT    NOT NULL,
        auth        TEXT    NOT NULL,
        language    TEXT    NOT NULL DEFAULT 'es',
        -- Notices up to this one were there before: not news.
        since       INTEGER NOT NULL,
        created_at  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS push_sent (
        subscription_id INTEGER NOT NULL,
        notice_id       INTEGER NOT NULL,
        -- A notice that counts more downloads later is told again.
        count           INTEGER NOT NULL,
        PRIMARY KEY (subscription_id, notice_id)
    );
    CREATE TABLE IF NOT EXISTS push_topics (
        user_id INTEGER NOT NULL,
        topic   TEXT    NOT NULL,
        enabled INTEGER NOT NULL,
        PRIMARY KEY (user_id, topic)
    );";

/// What can be pushed, by the name the bell gives its types, and which of
/// their notices matter enough for a sound.
const TOPICS: [(&str, &str); 4] = [
    ("requests", "request_uploaded"),
    ("followed", "followed"),
    ("downloads", "download_done"),
    ("download_errors", "download_failed"),
];

/// The only servers this one will ever post to: the address comes from the
/// browser, so anything else would let a user reach the local network.
const PUSH_HOSTS: [&str; 1] = ["fcm.googleapis.com"];
const PUSH_DOMAINS: [&str; 3] = [".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com"];

/// Who signs, for the push service. Must be a real https or mailto address.
const CONTACT: &str = "https://github.com/cucumba88/boxteam";
const RETRY_EVERY: Duration = Duration::from_secs(60);
/// What happens in one go (a full disk, an index pass) goes out together.
const SETTLE: Duration = Duration::from_secs(3);
/// News older than this is not worth a sound any more.
const FRESH_SECS: i64 = 24 * 3600;
/// More than this at once arrive as a single notification.
const MAX_AT_ONCE: usize = 2;
const MAX_PER_USER: i64 = 20;
/// One record of 4096 bytes minus header, tag and delimiter (RFC 8291 §4).
const MAX_PLAINTEXT: usize = 3993;

static WAKE: LazyLock<tokio::sync::Notify> = LazyLock::new(tokio::sync::Notify::new);

/// There may be new notices to send.
pub fn wake() {
    WAKE.notify_one();
}

pub struct Browser<'a> {
    pub endpoint: &'a str,
    pub p256dh: &'a str,
    pub auth: &'a str,
}

// ── Storage ──────────────────────────────────────────────────────────────────

/// This install's signing key, made the first time.
fn signing_key(db: &Db) -> Result<EcdsaKeyPair, String> {
    let rng = SystemRandom::new();
    let c = db.conn()?;
    let stored: Option<Vec<u8>> = c
        .query_row("SELECT pkcs8 FROM push_key WHERE id = 1", [], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let pkcs8 = match stored {
        Some(k) => k,
        None => {
            let k = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).map_err(|e| e.to_string())?;
            c.execute("INSERT INTO push_key (id, pkcs8) VALUES (1, ?1)", params![k.as_ref()]).map_err(|e| e.to_string())?;
            k.as_ref().to_vec()
        }
    };
    EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &pkcs8, &rng).map_err(|e| e.to_string())
}

/// What the browser needs to subscribe. Public by design.
pub fn public_key(db: &Db) -> Result<String, String> {
    Ok(URL_SAFE_NO_PAD.encode(signing_key(db)?.public_key()))
}

fn allowed(endpoint: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(endpoint) else { return false };
    let Some(host) = url.host_str() else { return false };
    endpoint.len() <= 2048
        && url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && (PUSH_HOSTS.contains(&host) || PUSH_DOMAINS.iter().any(|d| host.ends_with(d)))
}

fn decode(b: &Browser) -> Option<(Vec<u8>, Vec<u8>)> {
    let key = URL_SAFE_NO_PAD.decode(b.p256dh.trim_end_matches('=')).ok()?;
    let auth = URL_SAFE_NO_PAD.decode(b.auth.trim_end_matches('=')).ok()?;
    (key.len() == 65 && key[0] == 4 && auth.len() == 16).then_some((key, auth))
}

/// Remembers a browser of this user. Again for the same one only renews it.
pub fn subscribe(db: &Db, user_id: i64, session_id: &str, b: &Browser, language: &str) -> Result<(), String> {
    if !allowed(b.endpoint) || decode(b).is_none() {
        return Err("Este navegador no da una dirección de notificaciones válida.".into());
    }
    let language = if language == "en" { "en" } else { "es" };
    let c = db.conn()?;
    c.execute(
        "INSERT INTO push_subscriptions (user_id, session_id, endpoint, p256dh, auth, language, since, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, (SELECT COALESCE(MAX(id), 0) FROM notices), ?7)
         ON CONFLICT (endpoint) DO UPDATE SET
             user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh,
             auth = excluded.auth, language = excluded.language,
             since = CASE WHEN user_id = excluded.user_id THEN since ELSE excluded.since END",
        params![user_id, session_id, b.endpoint, b.p256dh, b.auth, language, chrono::Utc::now().timestamp()],
    )
    .map_err(|e| e.to_string())?;
    c.execute(
        "DELETE FROM push_subscriptions WHERE user_id = ?1 AND id NOT IN
           (SELECT id FROM push_subscriptions WHERE user_id = ?1 ORDER BY id DESC LIMIT ?2)",
        params![user_id, MAX_PER_USER],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn unsubscribe(db: &Db, user_id: i64, endpoint: &str) -> Result<(), String> {
    db.conn()?
        .execute("DELETE FROM push_subscriptions WHERE user_id = ?1 AND endpoint = ?2", params![user_id, endpoint])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Topic {
    pub topic: &'static str,
    pub on: bool,
    /// It also reaches them by Telegram.
    pub telegram: bool,
}

/// Each type for this person. What Telegram already tells is off until they
/// ask for it here, so that nothing arrives twice.
pub fn topics(c: &Connection, user_id: i64) -> Result<Vec<Topic>, String> {
    let has = |sql: &str| c.query_row(sql, params![user_id], |r| r.get::<_, bool>(0)).map_err(|e| e.to_string());
    // The bot of the request server writes to whoever is linked to it.
    let requests = has("SELECT EXISTS(SELECT 1 FROM peticiones_accounts WHERE user_id = ?1)")?;
    let downloads = has(
        "SELECT EXISTS(SELECT 1 FROM telegram_subscriptions
         WHERE user_id = ?1 AND notify_downloads = 1 AND telegram_bot_token <> '' AND telegram_chat_id <> '')",
    )?;
    TOPICS
        .iter()
        .map(|&(topic, _)| {
            let chosen: Option<bool> = c
                .query_row("SELECT enabled FROM push_topics WHERE user_id = ?1 AND topic = ?2", params![user_id, topic], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            let in_bell: bool = c
                .query_row(
                    "SELECT NOT EXISTS(SELECT 1 FROM notice_off WHERE user_id = ?1 AND topic = ?2)",
                    params![user_id, topic],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let telegram = (topic == "requests" && requests) || (topic == "downloads" && downloads);
            // Downloads go by one or the other: `set_topic` moves them here.
            let on = in_bell && if topic == "downloads" { !telegram && chosen != Some(false) } else { chosen.unwrap_or(!telegram) };
            Ok(Topic { topic, on, telegram })
        })
        .collect()
}

/// Switching one on also brings back what it needs: the type in the bell. For
/// downloads, Telegram stops telling them.
pub fn set_topic(db: &Db, user_id: i64, topic: &str, enabled: bool) -> Result<Vec<Topic>, String> {
    if !TOPICS.iter().any(|(t, _)| *t == topic) {
        return Err("Tipo de notificación no válido.".into());
    }
    let mut c = db.conn()?;
    let tx = c.transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO push_topics (user_id, topic, enabled) VALUES (?1, ?2, ?3)
         ON CONFLICT (user_id, topic) DO UPDATE SET enabled = excluded.enabled",
        params![user_id, topic, enabled],
    )
    .map_err(|e| e.to_string())?;
    if enabled {
        tx.execute("DELETE FROM notice_off WHERE user_id = ?1 AND topic = ?2", params![user_id, topic])
            .map_err(|e| e.to_string())?;
        if topic == "downloads" {
            tx.execute("UPDATE telegram_subscriptions SET notify_downloads = 0 WHERE user_id = ?1", params![user_id])
                .map_err(|e| e.to_string())?;
        }
    }
    let now = topics(&tx, user_id)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(now)
}

// ── Sending ──────────────────────────────────────────────────────────────────

struct Len(usize);
impl hkdf::KeyType for Len {
    fn len(&self) -> usize {
        self.0
    }
}

fn expand<const N: usize>(salt: &[u8], ikm: &[u8], info: &[&[u8]]) -> Result<[u8; N], ring::error::Unspecified> {
    let mut out = [0u8; N];
    hkdf::Salt::new(hkdf::HKDF_SHA256, salt).extract(ikm).expand(info, Len(N))?.fill(&mut out)?;
    Ok(out)
}

/// RFC 8291: one aes128gcm record, for a browser's key and secret.
fn seal(shared: &[u8], browser_key: &[u8], auth: &[u8], our_key: &[u8], salt: &[u8; 16], text: &[u8]) -> Result<Vec<u8>, ring::error::Unspecified> {
    let ikm: [u8; 32] = expand(auth, shared, &[b"WebPush: info\0", browser_key, our_key])?;
    let cek: [u8; 16] = expand(salt, &ikm, &[b"Content-Encoding: aes128gcm\0"])?;
    let nonce: [u8; 12] = expand(salt, &ikm, &[b"Content-Encoding: nonce\0"])?;
    let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_128_GCM, &cek)?);
    let mut record = text.to_vec();
    record.push(2);
    key.seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(nonce), aead::Aad::empty(), &mut record)?;
    let mut body = salt.to_vec();
    body.extend(4096u32.to_be_bytes());
    body.push(our_key.len() as u8);
    body.extend(our_key);
    body.extend(record);
    Ok(body)
}

fn encrypt(browser_key: &[u8], auth: &[u8], text: &[u8]) -> Result<Vec<u8>, ring::error::Unspecified> {
    let rng = SystemRandom::new();
    let ours = agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &rng)?;
    let our_key = ours.compute_public_key()?;
    let mut salt = [0u8; 16];
    rng.fill(&mut salt)?;
    let theirs = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, browser_key);
    agreement::agree_ephemeral(ours, &theirs, |shared| seal(shared, browser_key, auth, our_key.as_ref(), &salt, text))?
}

/// RFC 8292: who we are, for this push service and for the next hours only.
fn authorization(key: &EcdsaKeyPair, endpoint: &str, now: i64) -> Result<String, String> {
    let audience = reqwest::Url::parse(endpoint).map_err(|e| e.to_string())?.origin().ascii_serialization();
    let head = URL_SAFE_NO_PAD.encode(r#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = URL_SAFE_NO_PAD.encode(json!({ "aud": audience, "exp": now + 12 * 3600, "sub": CONTACT }).to_string());
    let signed = format!("{head}.{claims}");
    let signature = key.sign(&SystemRandom::new(), signed.as_bytes()).map_err(|e| e.to_string())?;
    let public = URL_SAFE_NO_PAD.encode(key.public_key());
    Ok(format!("vapid t={signed}.{}, k={public}", URL_SAFE_NO_PAD.encode(signature)))
}

#[derive(Debug, PartialEq)]
enum Sent {
    Yes,
    /// The browser threw the subscription away.
    Gone,
    /// It will never be accepted.
    Refused(u16),
    /// Worth another try in a while.
    Later,
}

fn outcome(status: u16) -> Sent {
    match status {
        200..=299 => Sent::Yes,
        404 | 410 => Sent::Gone,
        429 | 500..=599 => Sent::Later,
        other => Sent::Refused(other),
    }
}

/// No redirects: only the listed servers.
static CLIENT: LazyLock<Option<reqwest::Client>> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()
});

async fn post(key: &EcdsaKeyPair, b: &Browser<'_>, payload: &Value) -> Sent {
    let ready = CLIENT.as_ref().zip(decode(b)).and_then(|(client, (browser_key, auth))| {
        let body = encrypt(&browser_key, &auth, payload.to_string().as_bytes()).ok()?;
        let who = authorization(key, b.endpoint, chrono::Utc::now().timestamp()).ok()?;
        Some(client.post(b.endpoint).header("authorization", who).body(body))
    });
    let Some(request) = ready.filter(|_| allowed(b.endpoint)) else { return Sent::Refused(0) };
    let sent = request
        .header("content-type", "application/octet-stream")
        .header("content-encoding", "aes128gcm")
        .header("ttl", FRESH_SECS.to_string())
        .header("urgency", "high")
        .send()
        .await;
    match sent {
        Ok(r) => outcome(r.status().as_u16()),
        Err(_) => Sent::Later,
    }
}

/// The first one, to see that it works. An error means it doesn't.
pub async fn welcome(db: &Db, b: &Browser<'_>, language: &str) -> Result<(), String> {
    let key = signing_key(db)?;
    match post(&key, b, &json!({ "language": language, "welcome": true })).await {
        Sent::Yes => Ok(()),
        why => {
            eprintln!("[push] welcome: {why:?}");
            Err("El servicio de notificaciones de tu navegador no ha aceptado el envío. Prueba otra vez en un rato.".into())
        }
    }
}

struct Fresh {
    id: i64,
    kind: String,
    title: String,
    data: Value,
    count: i64,
}

/// A title that is still downloading, and who for (nobody: for everyone).
type Busy = (String, Option<i64>);

fn busy(queue: &SharedQueue) -> Vec<Busy> {
    let q = queue.lock().unwrap_or_else(|e| e.into_inner());
    q.items
        .iter()
        .filter(|i| matches!(i.status, DownloadStatus::Queued | DownloadStatus::Downloading))
        .map(|i| (crate::notices::download_title(i).to_string(), i.requested_by))
        .collect()
}

struct Pending {
    user_id: i64,
    sub: i64,
    endpoint: String,
    p256dh: String,
    auth: String,
    language: String,
    unread: i64,
    fresh: Vec<Fresh>,
}

/// What each browser has not been told yet. The finished downloads of a title
/// wait for the rest of it: a season is one notification.
fn pending(c: &Connection, busy: &[Busy], now: i64) -> Result<Vec<Pending>, String> {
    let err = |e: rusqlite::Error| e.to_string();
    // Signed out, or the user is gone. An expired session is not a sign-out:
    // like any phone app, it goes on telling until someone signs out.
    c.execute("DELETE FROM push_subscriptions WHERE session_id NOT IN (SELECT id FROM web_sessions)", []).map_err(err)?;
    c.execute(
        "DELETE FROM push_sent WHERE subscription_id NOT IN (SELECT id FROM push_subscriptions)
            OR notice_id NOT IN (SELECT id FROM notices)",
        [],
    )
    .map_err(err)?;
    let mut stmt = c
        .prepare(
            "SELECT p.id, p.endpoint, p.p256dh, p.auth, p.language, p.user_id, p.since,
                    (SELECT COUNT(*) FROM notices n WHERE n.user_id = p.user_id AND n.read_at IS NULL)
             FROM push_subscriptions p JOIN web_users u ON u.id = p.user_id AND u.is_active = 1",
        )
        .map_err(err)?;
    let mut news = c
        .prepare(
            "SELECT n.id, n.kind, n.title, n.data, COALESCE(json_extract(n.data, '$.count'), 1) AS files
             FROM notices n LEFT JOIN push_sent s ON s.subscription_id = ?4 AND s.notice_id = n.id
             WHERE n.user_id = ?1 AND n.id > ?2 AND n.read_at IS NULL AND n.created_at > ?3
               AND files > COALESCE(s.count, 0) ORDER BY n.id",
        )
        .map_err(err)?;
    let mut rows = stmt
        .query_map([], |r| {
            let (user_id, since): (i64, i64) = (r.get(5)?, r.get(6)?);
            let fresh = news
                .query_map(params![user_id, since, now - FRESH_SECS, r.get::<_, i64>(0)?], |n| {
                    Ok(Fresh {
                        id: n.get(0)?,
                        kind: n.get(1)?,
                        title: n.get(2)?,
                        data: serde_json::from_str(&n.get::<_, String>(3)?).unwrap_or_default(),
                        count: n.get(4)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(Pending {
                user_id,
                sub: r.get(0)?,
                endpoint: r.get(1)?,
                p256dh: r.get(2)?,
                auth: r.get(3)?,
                language: r.get(4)?,
                unread: r.get(7)?,
                fresh,
            })
        })
        .map_err(err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(err)?;
    for p in &mut rows {
        let on: Vec<&str> = topics(c, p.user_id)?
            .iter()
            .filter(|t| t.on)
            .filter_map(|t| TOPICS.iter().find(|(name, _)| *name == t.topic).map(|(_, kind)| *kind))
            .collect();
        let user_id = p.user_id;
        p.fresh.retain(|n| {
            let more_to_come = || busy.iter().any(|(title, by)| *title == n.title && by.is_none_or(|u| u == user_id));
            on.contains(&n.kind.as_str()) && !(n.kind == "download_done" && more_to_come())
        });
    }
    rows.retain(|p| !p.fresh.is_empty());
    Ok(rows)
}

/// Each message with the notices it covers.
fn messages(p: &Pending) -> Vec<(&[Fresh], Value)> {
    if p.fresh.len() > MAX_AT_ONCE {
        return vec![(&p.fresh, json!({ "language": p.language, "unread": p.unread, "count": p.fresh.len() }))];
    }
    p.fresh
        .iter()
        .map(|n| {
            let message = |data: &Value| {
                json!({ "language": p.language, "unread": p.unread,
                        "notice": { "id": n.id, "kind": n.kind, "title": short(&n.title), "data": data } })
            };
            let mut data = n.data.clone();
            if let Some(fields) = data.as_object_mut() {
                fields.remove("ftp_path");
                for v in fields.values_mut() {
                    if let Value::String(s) = v {
                        *s = short(s);
                    }
                }
            }
            let full = message(&data);
            // A season with hundreds of episodes: the title is enough.
            let fits = full.to_string().len() <= MAX_PLAINTEXT;
            (std::slice::from_ref(n), if fits { full } else { message(&json!({ "season": n.data["season"], "media_type": n.data["media_type"] })) })
        })
        .collect()
}

fn short(s: &str) -> String {
    s.chars().take(200).collect()
}

fn note_sent(c: &Connection, subscription: i64, told: &[Fresh]) -> Result<(), String> {
    for n in told {
        c.execute(
            "INSERT INTO push_sent (subscription_id, notice_id, count) VALUES (?1, ?2, ?3)
             ON CONFLICT (subscription_id, notice_id) DO UPDATE SET count = excluded.count",
            params![subscription, n.id, n.count],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

async fn deliver(db: &Db, queue: &SharedQueue) -> Result<(), String> {
    let busy = busy(queue);
    let waiting = pending(&*db.conn()?, &busy, chrono::Utc::now().timestamp())?;
    if waiting.is_empty() {
        return Ok(());
    }
    let key = signing_key(db)?;
    for p in &waiting {
        let browser = Browser { endpoint: &p.endpoint, p256dh: &p.p256dh, auth: &p.auth };
        for (told, message) in messages(p) {
            let sent = post(&key, &browser, &message).await;
            match sent {
                Sent::Later => break,
                Sent::Gone => {
                    db.conn()?
                        .execute("DELETE FROM push_subscriptions WHERE id = ?1", params![p.sub])
                        .map_err(|e| e.to_string())?;
                    break;
                }
                Sent::Refused(status) => eprintln!("[push] refused: {status}"),
                Sent::Yes => {}
            }
            note_sent(&*db.conn()?, p.sub, told)?;
        }
    }
    Ok(())
}

/// Sends what the bell gets, as it gets it, and what failed a minute later.
pub fn start(db: Db, queue: SharedQueue) {
    tauri::async_runtime::spawn(async move {
        loop {
            if let Err(e) = deliver(&db, &queue).await {
                eprintln!("[push] {e}");
            }
            tokio::time::timeout(RETRY_EVERY, WAKE.notified()).await.ok();
            tokio::time::sleep(SETTLE).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b64(s: &str) -> Vec<u8> {
        URL_SAFE_NO_PAD.decode(s).expect("base64")
    }

    const BROWSER_KEY: &str = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
    const AUTH: &str = "BTBZMqHH6r4Tts7J_aSIgg";

    fn browser(endpoint: &str) -> Browser<'_> {
        Browser { endpoint, p256dh: BROWSER_KEY, auth: AUTH }
    }

    /// A signed-in user, with the session "s".
    fn with_user() -> (Db, i64) {
        let db = Db::in_memory_for_tests();
        let user = db.create_web_user("a@example.com", "x", "user").expect("user").id;
        db.create_web_session(user, "s").expect("session");
        (db, user)
    }

    fn waiting(db: &Db) -> Vec<Pending> {
        waiting_with(db, &[])
    }

    fn waiting_with(db: &Db, busy: &[Busy]) -> Vec<Pending> {
        pending(&db.conn().expect("conn"), busy, chrono::Utc::now().timestamp()).expect("pending")
    }

    fn tell(db: &Db, user: i64, title: &str) {
        crate::notices::leave(db, user, "followed", title, &json!({ "season": 1, "episodes": [2], "ftp_path": "/x" })).expect("leave");
    }

    /// The example of RFC 8291, section 5 and appendix A.
    #[test]
    fn encrypts_as_the_standard_says() {
        let body = seal(
            &b64("kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs"),
            &b64(BROWSER_KEY),
            &b64(AUTH),
            &b64("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"),
            &b64("DGv6ra1nlYgDCS1FRnbzlw").try_into().expect("16 bytes"),
            b"When I grow up, I want to be a watermelon",
        )
        .expect("seal");
        assert_eq!(
            URL_SAFE_NO_PAD.encode(body),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
        );
        assert!(encrypt(&b64(BROWSER_KEY), &b64(AUTH), b"x").is_ok());
    }

    #[test]
    fn signs_for_one_push_service_with_a_key_that_stays() {
        let db = Db::in_memory_for_tests();
        let public = public_key(&db).expect("key");
        assert_eq!(public, public_key(&db).expect("same key"));
        let header = authorization(&signing_key(&db).expect("key"), "https://web.push.apple.com/abc", 1000).expect("jwt");
        let token = header.strip_prefix("vapid t=").and_then(|h| h.strip_suffix(&format!(", k={public}"))).expect("shape");
        let (signed, signature) = token.rsplit_once('.').expect("three parts");
        ring::signature::UnparsedPublicKey::new(&ring::signature::ECDSA_P256_SHA256_FIXED, b64(&public))
            .verify(signed.as_bytes(), &b64(signature))
            .expect("valid signature");
        let claims: Value = serde_json::from_slice(&b64(signed.split_once('.').expect("claims").1)).expect("json");
        assert_eq!((&claims["aud"], &claims["exp"]), (&json!("https://web.push.apple.com"), &json!(1000 + 12 * 3600)));
    }

    #[test]
    fn only_posts_to_push_services() {
        for ok in [
            "https://fcm.googleapis.com/fcm/send/abc",
            "https://web.push.apple.com/QABC",
            "https://updates.push.services.mozilla.com/wpush/v2/x",
            "https://wns2-par02p.notify.windows.com/w/?token=x",
        ] {
            assert!(allowed(ok), "{ok}");
        }
        for no in [
            "http://fcm.googleapis.com/x",
            "https://192.168.1.1/x",
            "https://localhost/x",
            "https://fcm.googleapis.com.evil.example/x",
            "https://evilpush.apple.com/x",
            "https://evil.example#.push.apple.com/x",
            "https://evil.example?.push.apple.com",
            "https://fcm.googleapis.com@evil.example/x",
            "https://user@fcm.googleapis.com/x",
            "https://fcm.googleapis.com:8443/x",
            "file:///etc/passwd",
            "",
        ] {
            assert!(!allowed(no), "{no}");
        }
        let (db, user) = with_user();
        assert!(subscribe(&db, user, "s", &browser("https://192.168.1.1/x"), "es").is_err());
        let bad = Browser { endpoint: "https://web.push.apple.com/a", p256dh: "AAAA", auth: AUTH };
        assert!(subscribe(&db, user, "s", &bad, "es").is_err());
    }

    #[test]
    fn a_browser_hears_what_is_new_for_its_user() {
        let (db, user) = with_user();
        tell(&db, user, "Antes");
        subscribe(&db, user, "s", &browser("https://web.push.apple.com/a"), "es").expect("on");
        assert!(waiting(&db).is_empty(), "what was there is not news");
        tell(&db, 0, "De otro");
        tell(&db, user, "Dune");
        // Opening the app renews the row and forgets nothing.
        subscribe(&db, user, "s", &browser("https://web.push.apple.com/a"), "en").expect("again");
        let w = waiting(&db);
        assert_eq!((w.len(), w[0].unread, w[0].language.as_str()), (1, 2, "en"));
        let m = messages(&w[0]);
        assert_eq!((m.len(), &m[0].1["notice"]["title"], &m[0].1["notice"]["data"]["ftp_path"]), (1, &json!("Dune"), &Value::Null));
        // Many at once: a single one that counts.
        tell(&db, user, "Shogun");
        tell(&db, user, "Fallout");
        let w = waiting(&db);
        let m = messages(&w[0]);
        assert_eq!((m.len(), &m[0].1["count"]), (1, &json!(3)));
        // Read or deleted in time: nothing to say.
        crate::notices::mark_read(&db, user, None).expect("read");
        assert!(waiting(&db).is_empty());
        tell(&db, user, "The Bear");
        crate::notices::delete(&db, user, None, None).expect("delete");
        assert!(waiting(&db).is_empty());
    }

    fn downloaded(db: &Db, user: i64, title: &str) {
        let item: crate::downloads::DownloadItem = serde_json::from_value(json!({
            "id": 1, "ftp_path": "/a.mkv", "filename": "a.mkv", "local_path": "/x/a.mkv", "media_title": title,
            "status": "done", "bytes_total": 1, "bytes_done": 1, "error": null, "added_at_ms": 0,
            "started_at_ms": null, "completed_at_ms": null, "requested_by": user,
        }))
        .expect("item");
        crate::notices::download_ended(db, &item);
    }

    #[test]
    fn a_season_is_one_notification_when_it_ends() {
        let (db, user) = with_user();
        subscribe(&db, user, "s", &browser("https://web.push.apple.com/a"), "es").expect("on");
        let rest = [("The Bear".to_string(), Some(user))];
        for _ in 0..8 {
            downloaded(&db, user, "The Bear");
            assert!(waiting_with(&db, &rest).is_empty(), "more to come");
        }
        // Somebody else downloading the same title holds nothing back.
        let w = waiting_with(&db, &[("The Bear".to_string(), Some(user + 1))]);
        let m = messages(&w[0]);
        assert_eq!((m.len(), &m[0].1["notice"]["data"]["count"]), (1, &json!(8)));
        note_sent(&db.conn().expect("conn"), w[0].sub, m[0].0).expect("note");
        assert!(waiting(&db).is_empty(), "told once");
        // One more later on, still unread: the same notification counts it.
        downloaded(&db, user, "The Bear");
        assert_eq!(messages(&waiting(&db)[0])[0].1["notice"]["data"]["count"], 9);
    }

    #[test]
    fn each_type_has_its_switch_and_telegram_is_not_repeated() {
        let (db, user) = with_user();
        let now = |db: &Db| topics(&db.conn().expect("conn"), user).expect("topics");
        let of = |db: &Db, topic: &str| now(db).into_iter().find(|t| t.topic == topic).map(|t| (t.on, t.telegram)).expect("topic");
        assert!(now(&db).iter().all(|t| t.on && !t.telegram));
        subscribe(&db, user, "s", &browser("https://web.push.apple.com/a"), "es").expect("on");

        // Not worth a sound, whatever the switches say.
        crate::notices::leave(&db, user, "request_accepted", "Dune", &json!({})).expect("leave");
        assert!(waiting(&db).is_empty());

        // Downloads: by Telegram or here, never both.
        db.upsert_telegram_sub(user, "bot", "chat", true, true).expect("telegram");
        assert_eq!(of(&db, "downloads"), (false, true));
        downloaded(&db, user, "Dune");
        assert!(waiting(&db).is_empty());
        set_topic(&db, user, "downloads", true).expect("here");
        assert_eq!(of(&db, "downloads"), (true, false));
        assert!(!db.get_telegram_sub(user).expect("get").expect("sub").notify_downloads);
        assert_eq!(waiting(&db).len(), 1);

        // Requests: linked to Telegram, off until they ask for it.
        db.upsert_peticiones_account(user, crate::accounts::MAIN_ACCOUNT, "https://p.example", "ana", "user", "t").expect("link");
        assert_eq!(of(&db, "requests"), (false, true));
        set_topic(&db, user, "requests", true).expect("on");
        assert_eq!(of(&db, "requests"), (true, true));

        // Out of the bell, nothing to push; switching it on brings it back.
        crate::notices::set_topic(&db, user, "followed", false).expect("bell off");
        assert!(!of(&db, "followed").0);
        set_topic(&db, user, "followed", true).expect("on");
        assert!(crate::notices::list(&db, user).expect("list").off.is_empty());
        assert!(set_topic(&db, user, "otra", true).is_err());
    }

    #[test]
    fn signing_out_or_switching_it_off_ends_it() {
        let (db, user) = with_user();
        let count = |db: &Db| db.conn().expect("conn").query_row("SELECT COUNT(*) FROM push_subscriptions", [], |r| r.get::<_, i64>(0)).expect("count");
        subscribe(&db, user, "s", &browser("https://web.push.apple.com/a"), "es").expect("on");
        unsubscribe(&db, user + 1, "https://web.push.apple.com/a").expect("not theirs");
        assert_eq!(count(&db), 1);
        unsubscribe(&db, user, "https://web.push.apple.com/a").expect("off");
        assert_eq!(count(&db), 0);
        subscribe(&db, user, "s", &browser("https://web.push.apple.com/a"), "es").expect("on");
        db.revoke_web_session("s").expect("sign out");
        tell(&db, user, "Dune");
        assert!(waiting(&db).is_empty());
        assert_eq!(count(&db), 0);
    }

    #[test]
    fn a_huge_notice_still_fits() {
        let (db, user) = with_user();
        subscribe(&db, user, "s", &browser("https://web.push.apple.com/a"), "es").expect("on");
        let episodes: Vec<i64> = (1000..3000).collect();
        crate::notices::leave(&db, user, "followed", &"x".repeat(9000), &json!({ "season": 1, "episodes": episodes })).expect("leave");
        let w = waiting(&db);
        let m = messages(&w[0]);
        assert!(m[0].1.to_string().len() <= MAX_PLAINTEXT);
        assert_eq!(m[0].1["notice"]["data"]["season"], 1);
    }

    #[test]
    fn knows_when_to_try_again() {
        assert_eq!([201, 410, 503, 403].map(outcome), [Sent::Yes, Sent::Gone, Sent::Later, Sent::Refused(403)]);
    }
}
