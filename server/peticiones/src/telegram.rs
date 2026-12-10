//! Telegram bot: self sign-up for group members and deactivation when they
//! leave the group.
//!
//! - In a private chat, `/peticiones` (or `/start peticiones` from a
//!   t.me deep link) checks the sender is in the group and creates their user,
//!   sending URL, username and a generated password.
//! - `/nuevaclave` gives an existing user a new password (old sessions die).
//! - `chat_member` updates for the group deactivate users who leave or are
//!   removed. Telegram only sends those when the bot is a group admin.

use serde::Deserialize;

use crate::auth;
use crate::db::{self, User};
use crate::error::AppError;
use crate::AppState;

#[derive(Clone)]
pub struct Bot {
    client: reqwest::Client,
    token: String,
    pub group_id: i64,
}

#[derive(Deserialize, Debug)]
pub struct TgUser {
    pub id: i64,
    #[serde(default)]
    pub is_bot: bool,
    pub username: Option<String>,
}

#[derive(Deserialize, Debug)]
struct Chat {
    id: i64,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize, Debug)]
struct Message {
    chat: Chat,
    from: Option<TgUser>,
    text: Option<String>,
}

#[derive(Deserialize, Debug)]
struct ChatMember {
    status: String,
    user: TgUser,
    #[serde(default)]
    is_member: Option<bool>,
}

#[derive(Deserialize, Debug)]
struct ChatMemberUpdated {
    chat: Chat,
    new_chat_member: ChatMember,
}

#[derive(Deserialize, Debug)]
struct Update {
    update_id: i64,
    message: Option<Message>,
    chat_member: Option<ChatMemberUpdated>,
}

#[derive(Deserialize)]
struct ApiResponse<T> {
    ok: bool,
    result: Option<T>,
    description: Option<String>,
}

/// Whether a chat member status means "in the group".
pub fn is_member_status(status: &str, is_member: Option<bool>) -> bool {
    match status {
        "creator" | "administrator" | "member" => true,
        "restricted" => is_member.unwrap_or(false),
        _ => false,
    }
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

impl Bot {
    pub fn new(token: String, group_id: i64) -> Self {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self { client, token, group_id }
    }

    async fn call<T: for<'de> Deserialize<'de>>(&self, method: &str, body: serde_json::Value) -> Result<T, AppError> {
        let url = format!("https://api.telegram.org/bot{}/{method}", self.token);
        let resp = self
            .client
            .post(&url)
            .json(&body)
            .send()
            .await
            // reqwest errors can include the URL, which holds the token.
            .map_err(|e| AppError::internal(format!("telegram {method}: {}", e.without_url())))?;
        let parsed: ApiResponse<T> = resp
            .json()
            .await
            .map_err(|e| AppError::internal(format!("telegram {method} json: {}", e.without_url())))?;
        match (parsed.ok, parsed.result) {
            (true, Some(r)) => Ok(r),
            _ => Err(AppError::internal(format!(
                "telegram {method}: {}",
                parsed.description.unwrap_or_else(|| "sin descripción".into())
            ))),
        }
    }

    pub async fn send_html(&self, chat_id: i64, html: &str) -> Result<(), AppError> {
        let _: serde_json::Value = self
            .call(
                "sendMessage",
                serde_json::json!({
                    "chat_id": chat_id,
                    "text": html,
                    "parse_mode": "HTML",
                    "link_preview_options": { "is_disabled": true }
                }),
            )
            .await?;
        Ok(())
    }

    pub async fn is_group_member(&self, user_id: i64) -> Result<bool, AppError> {
        let member: ChatMember = self
            .call("getChatMember", serde_json::json!({ "chat_id": self.group_id, "user_id": user_id }))
            .await?;
        Ok(is_member_status(&member.status, member.is_member))
    }

    async fn updates(&self, offset: i64) -> Result<Vec<Update>, AppError> {
        self.call(
            "getUpdates",
            serde_json::json!({
                "offset": offset,
                "timeout": 50,
                "allowed_updates": ["message", "chat_member"]
            }),
        )
        .await
    }
}

/// What a `/peticiones` or `/nuevaclave` ends in, before talking to Telegram.
#[derive(Debug, PartialEq)]
pub enum SignUp {
    Created { username: String, password: String, active: bool },
    NewPassword { username: String, password: String },
    AlreadyRegistered { username: String },
    PendingApproval,
    Disabled,
    NotRegistered,
}

/// Turns a Telegram @ into a username; falls back to `tg<id>`.
pub fn base_username(tg: &TgUser) -> String {
    tg.username
        .as_deref()
        .map(|u| u.to_lowercase())
        .filter(|u| (3..=32).contains(&u.len()) && u.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
        .unwrap_or_else(|| format!("tg{}", tg.id))
}

/// Sign-up / password logic (membership already checked by the caller).
pub fn sign_up(
    c: &rusqlite::Connection,
    tg: &TgUser,
    new_password: bool,
    require_approval: bool,
) -> Result<SignUp, AppError> {
    let existing: Option<User> = db::user_by_telegram(c, tg.id)?;
    match existing {
        Some(u) if !u.is_active => match u.disabled_reason.as_deref() {
            Some("pending_approval") => Ok(SignUp::PendingApproval),
            // Left the group and came back: back in with a fresh password.
            Some("left_group") if !require_approval => {
                let password = auth::generate_password();
                db::set_password(c, u.id, &auth::hash_password(&password)?)?;
                db::set_active(c, u.id, None)?;
                Ok(SignUp::NewPassword { username: u.username, password })
            }
            Some("left_group") => {
                c.execute(
                    "UPDATE users SET disabled_reason = 'pending_approval' WHERE id = ?1",
                    rusqlite::params![u.id],
                )?;
                Ok(SignUp::PendingApproval)
            }
            _ => Ok(SignUp::Disabled),
        },
        Some(u) if new_password => {
            let password = auth::generate_password();
            db::set_password(c, u.id, &auth::hash_password(&password)?)?;
            Ok(SignUp::NewPassword { username: u.username, password })
        }
        Some(u) => Ok(SignUp::AlreadyRegistered { username: u.username }),
        None if new_password => Ok(SignUp::NotRegistered),
        None => {
            let base = base_username(tg);
            let mut username = base.clone();
            let mut n = 2;
            while db::username_taken(c, &username)? {
                username = format!("{base}_{n}");
                n += 1;
            }
            let password = auth::generate_password();
            let active = !require_approval;
            db::insert_user(c, &username, &auth::hash_password(&password)?, "user", active, Some(tg.id))?;
            Ok(SignUp::Created { username, password, active })
        }
    }
}

fn credentials_html(url: &str, username: &str, password: &str) -> String {
    format!(
        "En BoxTeam ve a <b>Ajustes → Peticiones</b> y pon:\n\n\
         URL: <code>{}</code>\nUsuario: <code>{}</code>\nContraseña: <code>{}</code>\n\n\
         Guárdala: no te la volveré a enseñar. Si la pierdes, escríbeme /nuevaclave \
         y te doy otra (la anterior dejará de funcionar).",
        html_escape(url),
        html_escape(username),
        html_escape(password)
    )
}

pub fn reply_text(outcome: &SignUp, public_url: &str) -> String {
    match outcome {
        SignUp::Created { username, password, active: true } => {
            format!("Ya tienes acceso a Peticiones.\n\n{}", credentials_html(public_url, username, password))
        }
        SignUp::Created { active: false, .. } | SignUp::PendingApproval => {
            "Tu alta está pendiente de que un admin la apruebe. Te escribiré cuando esté lista.".into()
        }
        SignUp::NewPassword { username, password } => {
            format!("Te he puesto una contraseña nueva.\n\n{}", credentials_html(public_url, username, password))
        }
        SignUp::AlreadyRegistered { username } => format!(
            "Ya tienes usuario: <code>{}</code>.\nSi necesitas una contraseña nueva, escribe /nuevaclave.",
            html_escape(username)
        ),
        SignUp::Disabled => "Tu usuario está desactivado. Habla con un admin del grupo.".into(),
        SignUp::NotRegistered => "Aún no tienes usuario. Escribe /peticiones para darte de alta.".into(),
    }
}

/// `Some(true)` = new password, `Some(false)` = sign-up, `None` = not for us.
fn command_of(text: &str) -> Option<bool> {
    let mut words = text.split_whitespace();
    let first = words.next()?;
    // Commands may arrive as /cmd@BotName.
    let cmd = first.split('@').next().unwrap_or(first).to_lowercase();
    match cmd.as_str() {
        "/peticiones" => Some(false),
        "/nuevaclave" => Some(true),
        "/start" => Some(false),
        _ => None,
    }
}

async fn handle_message(state: &AppState, bot: &Bot, msg: Message) -> Result<(), AppError> {
    if msg.chat.kind != "private" {
        return Ok(());
    }
    let (Some(from), Some(text)) = (msg.from, msg.text) else { return Ok(()) };
    if from.is_bot {
        return Ok(());
    }
    let Some(new_password) = command_of(&text) else {
        return bot
            .send_html(msg.chat.id, "Escribe /peticiones para darte de alta o /nuevaclave para cambiar tu contraseña.")
            .await;
    };
    if !bot.is_group_member(from.id).await? {
        return bot
            .send_html(msg.chat.id, "Solo los miembros del grupo de BoxTeam pueden usar Peticiones.")
            .await;
    }
    let require_approval = state.config.require_approval;
    let outcome = state
        .db
        .call(move |c| sign_up(c, &from, new_password, require_approval))
        .await?;
    if let SignUp::Created { username, .. } | SignUp::NewPassword { username, .. } = &outcome {
        println!("[bot] credentials sent to {username}");
    }
    bot.send_html(msg.chat.id, &reply_text(&outcome, &state.config.public_url)).await
}

async fn handle_member(state: &AppState, bot: &Bot, upd: ChatMemberUpdated) -> Result<(), AppError> {
    if upd.chat.id != bot.group_id {
        return Ok(());
    }
    let m = upd.new_chat_member;
    if is_member_status(&m.status, m.is_member) {
        return Ok(());
    }
    let tg_id = m.user.id;
    let gone = state
        .db
        .call(move |c| {
            let Some(u) = db::user_by_telegram(c, tg_id)? else { return Ok(None) };
            if u.role != "user" || !u.is_active {
                return Ok(None);
            }
            db::set_active(c, u.id, Some("left_group"))?;
            Ok(Some(u.username))
        })
        .await?;
    if let Some(name) = gone {
        println!("[bot] {name} left the group: deactivated");
    }
    Ok(())
}

/// Long-polls Telegram forever. Errors are logged and retried after a pause.
pub async fn run(state: AppState, bot: Bot) {
    let mut offset: i64 = state
        .db
        .call(|c| db::kv_get(c, "telegram_offset"))
        .await
        .ok()
        .flatten()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    println!("[bot] polling Telegram (group {})", bot.group_id);
    loop {
        let updates = match bot.updates(offset).await {
            Ok(u) => u,
            Err(e) => {
                eprintln!("[bot] getUpdates failed: {}", e.message);
                tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                continue;
            }
        };
        for upd in updates {
            offset = offset.max(upd.update_id + 1);
            let result = if let Some(msg) = upd.message {
                handle_message(&state, &bot, msg).await
            } else if let Some(member) = upd.chat_member {
                handle_member(&state, &bot, member).await
            } else {
                Ok(())
            };
            if let Err(e) = result {
                eprintln!("[bot] update {} failed: {}", upd.update_id, e.message);
            }
        }
        let saved = offset.to_string();
        if let Err(e) = state.db.call(move |c| db::kv_set(c, "telegram_offset", &saved)).await {
            eprintln!("[bot] could not save offset: {}", e.message);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    fn tg(id: i64, username: Option<&str>) -> TgUser {
        TgUser { id, is_bot: false, username: username.map(str::to_string) }
    }

    #[test]
    fn commands() {
        assert_eq!(command_of("/peticiones"), Some(false));
        assert_eq!(command_of("/peticiones@BoxTeamBot"), Some(false));
        assert_eq!(command_of("/start peticiones"), Some(false));
        assert_eq!(command_of("/NuevaClave"), Some(true));
        assert_eq!(command_of("hola"), None);
    }

    #[test]
    fn membership_statuses() {
        assert!(is_member_status("member", None));
        assert!(is_member_status("creator", None));
        assert!(is_member_status("restricted", Some(true)));
        assert!(!is_member_status("restricted", Some(false)));
        assert!(!is_member_status("left", None));
        assert!(!is_member_status("kicked", None));
    }

    #[test]
    fn username_from_telegram() {
        assert_eq!(base_username(&tg(5, Some("Ocf_99"))), "ocf_99");
        assert_eq!(base_username(&tg(5, None)), "tg5");
        assert_eq!(base_username(&tg(5, Some("a"))), "tg5");
    }

    #[test]
    fn sign_up_flow() {
        let db = Db::open_in_memory().expect("db");
        db.with(|c| {
            db::insert_user(c, "ocf", "x", "user", true, None)?;
            // Username clash gets a suffix.
            let SignUp::Created { username, password, active } = sign_up(c, &tg(42, Some("ocf")), false, false)? else {
                panic!("expected created")
            };
            assert_eq!(username, "ocf_2");
            assert!(active);
            let (_, hash) = db::user_with_hash(c, "ocf_2")?.expect("user");
            assert!(auth::verify_password(&password, &hash));

            assert_eq!(
                sign_up(c, &tg(42, Some("ocf")), false, false)?,
                SignUp::AlreadyRegistered { username: "ocf_2".into() }
            );
            let SignUp::NewPassword { password: p2, .. } = sign_up(c, &tg(42, None), true, false)? else {
                panic!("expected new password")
            };
            let (_, hash) = db::user_with_hash(c, "ocf_2")?.expect("user");
            assert!(auth::verify_password(&p2, &hash));
            assert!(!auth::verify_password(&password, &hash));

            assert_eq!(sign_up(c, &tg(7, None), true, false)?, SignUp::NotRegistered);
            Ok(())
        })
        .expect("ok");
    }

    #[test]
    fn approval_and_group_exit() {
        let db = Db::open_in_memory().expect("db");
        db.with(|c| {
            let SignUp::Created { active, .. } = sign_up(c, &tg(9, Some("bea")), false, true)? else { panic!() };
            assert!(!active);
            assert_eq!(sign_up(c, &tg(9, Some("bea")), false, true)?, SignUp::PendingApproval);

            let u = db::user_by_telegram(c, 9)?.expect("user");
            db::set_active(c, u.id, None)?;
            db::set_active(c, u.id, Some("left_group"))?;
            // Coming back without approval mode reactivates with a new password.
            assert!(matches!(sign_up(c, &tg(9, None), false, false)?, SignUp::NewPassword { .. }));
            assert!(db::user_by_telegram(c, 9)?.expect("user").is_active);

            db::set_active(c, u.id, Some("admin"))?;
            assert_eq!(sign_up(c, &tg(9, None), false, false)?, SignUp::Disabled);
            Ok(())
        })
        .expect("ok");
    }

    #[test]
    fn reply_escapes_html() {
        let text = reply_text(
            &SignUp::Created { username: "a<b".into(), password: "p&q".into(), active: true },
            "https://x.example/",
        );
        assert!(text.contains("a&lt;b"));
        assert!(text.contains("p&amp;q"));
    }
}
