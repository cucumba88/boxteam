//! FTP accounts. The library can index several FTP servers at once.
//!
//! Account [`MAIN_ACCOUNT`] always exists. Its connection is the one kept in
//! `app_config` (`ftp_host`, `ftp_user`…), the same keys the app has always
//! used, so the setup wizard, Settings and existing installs keep working.
//! Every other account keeps its connection in its own `ftp_accounts` row.
//! [`crate::db::Db::load_config_for`] hides the difference: it returns the
//! app settings with the FTP part of the account asked for.

use serde::{Deserialize, Serialize};

/// The account that comes from the app settings. It can't be removed.
pub const MAIN_ACCOUNT: i64 = 1;

/// Most accounts one install can have, so a mistaken client can't grow the
/// list without end.
pub const MAX_ACCOUNTS: usize = 10;

/// Palette keys the interface knows how to draw.
pub const COLORS: [&str; 6] = ["violet", "teal", "orange", "blue", "green", "red"];

pub fn main_account() -> i64 {
    MAIN_ACCOUNT
}

fn yes() -> bool {
    true
}

/// One account with its connection. For [`MAIN_ACCOUNT`] the connection
/// fields mirror the app settings, and saving them here updates those.
#[derive(Clone, Serialize, Deserialize)]
pub struct FtpAccount {
    /// 0 = not saved yet.
    #[serde(default)]
    pub id: i64,
    pub name: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub pass: String,
    #[serde(default)]
    pub root: String,
    #[serde(default)]
    pub tls: bool,
    #[serde(default)]
    pub tls_accept_invalid_certs: bool,
    /// Same JSON as `AppConfig::folder_types`.
    #[serde(default)]
    pub folder_types: String,
    /// Titles of this account count as uploaded for Peticiones: on its own
    /// request server when it has one, else on the main account's.
    #[serde(default)]
    pub count_peticiones: bool,
    /// Uploads to this account are announced in a Telegram channel.
    #[serde(default)]
    pub notify_telegram: bool,
    /// Request server ("Cuenta BoxTeam") of this account, "" = none. For
    /// [`MAIN_ACCOUNT`] this and the channel mirror the app settings, and are
    /// only changed there.
    #[serde(default)]
    pub peticiones_url: String,
    /// Own announcement channel; "" = the main account's. The bot may be the
    /// main one's too (empty token).
    #[serde(default)]
    pub telegram_bot_token: String,
    #[serde(default)]
    pub telegram_chat_id: String,
    /// Offered as a destination in the upload form.
    #[serde(default = "yes")]
    pub allow_uploads: bool,
    /// Uploads go here unless another account is picked.
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub last_indexed_at: Option<String>,
    /// Why the last index of this account failed; `None` when it went well.
    #[serde(default)]
    pub last_error: Option<String>,
}

impl std::fmt::Debug for FtpAccount {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FtpAccount")
            .field("id", &self.id)
            .field("name", &self.name)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("user", &self.user)
            .field("pass", &"***")
            .finish_non_exhaustive()
    }
}

/// The stored password a connection test may use when the form sends it
/// redacted. `editing` is the account open in an admin's editor: its password
/// also works on another port of the same host. Otherwise only the exact
/// server, port and user of a stored account match.
pub fn stored_password(
    accounts: &[FtpAccount],
    editing: Option<i64>,
    host: &str,
    port: u16,
    user: &str,
) -> Option<String> {
    accounts
        .iter()
        .find(|a| Some(a.id) == editing && a.same_login(host, user))
        .or_else(|| accounts.iter().find(|a| a.same_endpoint(host, port, user)))
        .map(|a| a.pass.clone())
}

/// What any signed-in user may know about an account: enough for the filter
/// and the labels, nothing about the server behind it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct FtpAccountSummary {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub allow_uploads: bool,
    pub is_default: bool,
}

impl From<&FtpAccount> for FtpAccountSummary {
    fn from(a: &FtpAccount) -> Self {
        Self {
            id: a.id,
            name: a.name.clone(),
            color: a.color.clone(),
            allow_uploads: a.allow_uploads,
            is_default: a.is_default,
        }
    }
}

impl FtpAccount {
    /// Same server, port and user.
    pub fn same_endpoint(&self, host: &str, port: u16, user: &str) -> bool {
        self.port == port && self.same_login(host, user)
    }

    /// Same server and user, on any port. When an admin edits an account, its
    /// stored password may follow a port change but never go to another host.
    pub fn same_login(&self, host: &str, user: &str) -> bool {
        self.host == host && self.user == user
    }

    /// Trims and checks what came from a form.
    pub fn validated(mut self) -> Result<Self, String> {
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            return Err("Ponle un nombre a la cuenta.".into());
        }
        if self.name.chars().count() > 40 {
            return Err("El nombre de la cuenta es demasiado largo (máximo 40 caracteres).".into());
        }
        if !COLORS.contains(&self.color.as_str()) {
            self.color = COLORS[0].to_string();
        }
        self.host = self.host.trim().to_string();
        self.root = self.root.trim().to_string();
        if self.root.is_empty() {
            self.root = "/".into();
        }
        if self.host.is_empty() || self.user.trim().is_empty() {
            return Err("Faltan el servidor o el usuario FTP.".into());
        }
        if self.port == 0 {
            return Err("El puerto FTP no es válido.".into());
        }
        let has_control = |v: &str| v.chars().any(|c| matches!(c, '\r' | '\n' | '\0'));
        if [&self.host, &self.user, &self.pass, &self.root].into_iter().any(|v| has_control(v)) {
            return Err("Los datos de conexión contienen caracteres no válidos.".into());
        }
        self.peticiones_url = crate::peticiones::normalize_url(&self.peticiones_url)?;
        self.telegram_bot_token = self.telegram_bot_token.trim().to_string();
        self.telegram_chat_id = self.telegram_chat_id.trim().to_string();
        if self.folder_types.trim().is_empty() {
            self.folder_types = "{}".into();
        }
        serde_json::from_str::<std::collections::HashMap<String, String>>(&self.folder_types)
            .map_err(|_| "Los tipos de carpeta no son válidos.".to_string())?;
        Ok(self)
    }
}

/// Bot token and chat where uploads to `account_id` are announced, if
/// anywhere. An account without a channel of its own uses the main one's.
pub fn telegram_channel(accounts: &[FtpAccount], account_id: i64) -> Option<(String, String)> {
    let a = accounts.iter().find(|a| a.id == account_id && a.notify_telegram)?;
    let main = accounts.iter().find(|a| a.id == MAIN_ACCOUNT)?;
    let chat = if a.telegram_chat_id.is_empty() { &main.telegram_chat_id } else { &a.telegram_chat_id };
    // A bot of its own only goes with a chat of its own.
    let token = if a.telegram_chat_id.is_empty() || a.telegram_bot_token.is_empty() {
        &main.telegram_bot_token
    } else {
        &a.telegram_bot_token
    };
    (!token.is_empty() && !chat.is_empty()).then(|| (token.clone(), chat.clone()))
}

/// Request server → the accounts whose titles it is told about.
pub fn report_targets(accounts: &[FtpAccount]) -> std::collections::BTreeMap<String, Vec<i64>> {
    let main_url = accounts.iter().find(|a| a.id == MAIN_ACCOUNT).map_or("", |a| &a.peticiones_url);
    let mut out = std::collections::BTreeMap::<String, Vec<i64>>::new();
    for a in accounts {
        let url = match (a.id, a.peticiones_url.as_str()) {
            (MAIN_ACCOUNT, _) | (_, "") if a.count_peticiones => main_url,
            (MAIN_ACCOUNT, _) | (_, "") => continue,
            (_, own) => own,
        };
        if !url.is_empty() {
            out.entry(url.to_string()).or_default().push(a.id);
        }
    }
    out
}

pub fn summaries(db: &crate::db::Db) -> Result<Vec<FtpAccountSummary>, String> {
    Ok(db.ftp_accounts()?.iter().map(FtpAccountSummary::from).collect())
}

/// Removes an account: its transfers are cancelled and its titles leave the
/// library. Files on the server and finished downloads stay.
pub fn remove(
    db: &crate::db::Db,
    downloads: &crate::downloads::SharedQueue,
    app: &tauri::AppHandle,
    id: i64,
) -> Result<usize, String> {
    use crate::{downloads::DownloadStatus as D, uploads::UploadStatus as U};
    use tauri::Manager;

    if id == MAIN_ACCOUNT {
        return Err("La cuenta principal no se puede quitar.".into());
    }
    // A pass writes in one long transaction; wait for it to end.
    let _guard = crate::commands::IndexingGuard::try_acquire()
        .ok_or("Hay una indexación en curso. Espera a que termine e inténtalo de nuevo.")?;

    // Before the account goes: cancelling an upload uses its connection to
    // delete the half-sent file.
    let pending: Vec<u64> = downloads
        .lock()
        .map_err(|e| e.to_string())?
        .items
        .iter()
        .filter(|i| i.account_id == id && matches!(i.status, D::Queued | D::Downloading | D::Paused))
        .map(|i| i.id)
        .collect();
    let window = app.get_webview_window("main");
    for download in pending {
        crate::commands::cancel_download_item(db, downloads, window.as_ref(), download);
    }
    let uploads = app.state::<crate::uploads::SharedUploadQueue>();
    let pending: Vec<u64> = uploads
        .lock()
        .map_err(|e| e.to_string())?
        .items
        .iter()
        .filter(|i| i.account_id == id && matches!(i.status, U::Queued | U::Uploading | U::Paused))
        .map(|i| i.id)
        .collect();
    let events = crate::commands::upload_events(app);
    for upload in pending {
        crate::commands::uploads_cancel(db, uploads.inner(), &events, upload);
    }
    db.delete_ftp_account(id)
}

// ── Tauri commands (the web twins are in web/handlers.rs) ───────────────────

#[tauri::command]
pub fn list_ftp_accounts(db: tauri::State<'_, crate::db::Db>) -> Result<Vec<FtpAccountSummary>, String> {
    summaries(db.inner())
}

#[tauri::command]
pub fn get_ftp_accounts(db: tauri::State<'_, crate::db::Db>) -> Result<Vec<FtpAccount>, String> {
    db.ftp_accounts()
}

#[tauri::command]
pub fn save_ftp_account(account: FtpAccount, db: tauri::State<'_, crate::db::Db>) -> Result<i64, String> {
    db.save_ftp_account(account)
}

#[tauri::command]
pub async fn delete_ftp_account(
    id: i64,
    db: tauri::State<'_, crate::db::Db>,
    downloads: tauri::State<'_, crate::downloads::SharedQueue>,
    app: tauri::AppHandle,
) -> Result<usize, String> {
    let sessions = db.peticiones_sessions_of(id)?;
    let removed = remove(db.inner(), downloads.inner(), &app, id)?;
    crate::peticiones::end_sessions(sessions);
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account() -> FtpAccount {
        serde_json::from_value(serde_json::json!({
            "name": " Amigo ", "color": "teal", "host": " ftp.example.test ", "port": 21,
            "user": "u", "pass": "secret"
        }))
        .expect("account json")
    }

    #[test]
    fn validation_trims_and_fills_the_root() {
        let a = account().validated().expect("valid");
        assert_eq!((a.name.as_str(), a.host.as_str(), a.root.as_str()), ("Amigo", "ftp.example.test", "/"));
        assert_eq!(a.folder_types, "{}");
        // Off unless asked for: a private server must not close requests of
        // the group or be announced in its channel.
        assert!(!a.count_peticiones && !a.notify_telegram);
    }

    #[test]
    fn validation_refuses_incomplete_or_unsafe_accounts() {
        assert!(FtpAccount { name: "  ".into(), ..account() }.validated().is_err());
        assert!(FtpAccount { host: "".into(), ..account() }.validated().is_err());
        assert!(FtpAccount { port: 0, ..account() }.validated().is_err());
        assert!(FtpAccount { user: "a\r\nDELE x".into(), ..account() }.validated().is_err());
        assert!(FtpAccount { folder_types: "[1]".into(), ..account() }.validated().is_err());
    }

    #[test]
    fn a_stored_password_follows_the_port_but_not_the_host_or_user() {
        let acc = |id, port, pass: &str| FtpAccount {
            id, port, host: "ftp.example.test".into(), pass: pass.into(), ..account()
        };
        let all = [acc(1, 21, "one"), acc(2, 2121, "two")];
        let find = |editing, host: &str, port, user: &str| stored_password(&all, editing, host, port, user);
        // Editing an account: its own password, whatever the port.
        assert_eq!(find(Some(1), "ftp.example.test", 990, "u").as_deref(), Some("one"));
        assert_eq!(find(Some(1), "ftp.example.test", 2121, "u").as_deref(), Some("one"));
        // Another host or user never gets it.
        assert_eq!(find(Some(1), "evil.example.test", 21, "u"), None);
        assert_eq!(find(Some(1), "ftp.example.test", 21, "other"), None);
        // Not editing (any signed-in user can test): exact match only.
        assert_eq!(find(None, "ftp.example.test", 2121, "u").as_deref(), Some("two"));
        assert_eq!(find(None, "ftp.example.test", 990, "u"), None);
        assert_eq!(find(Some(0), "ftp.example.test", 990, "u"), None);
    }

    #[test]
    fn each_account_has_its_channel_and_its_request_server() {
        let acc = |id, url: &str, token: &str, chat: &str, on| FtpAccount {
            id, peticiones_url: url.into(), telegram_bot_token: token.into(), telegram_chat_id: chat.into(),
            notify_telegram: on, count_peticiones: on, ..account()
        };
        let all = [
            acc(1, "https://a", "t1", "c1", true),
            acc(2, "https://b", "t2", "c2", true),
            acc(3, "", "", "c3", true),  // own chat, main bot
            acc(4, "", "t4", "", true),  // no chat: all from the main one
            acc(5, "", "t5", "c5", false),
            acc(6, "https://a", "", "", false), // same server as the main one
        ];
        let channel = |id| telegram_channel(&all, id);
        let is = |t: &str, c: &str| Some((t.to_string(), c.to_string()));
        assert_eq!([channel(1), channel(2), channel(3)], [is("t1", "c1"), is("t2", "c2"), is("t1", "c3")]);
        assert_eq!([channel(4), channel(5), channel(9)], [is("t1", "c1"), None, None]);
        let targets = report_targets(&all);
        assert_eq!(targets.into_iter().collect::<Vec<_>>(), [
            ("https://a".to_string(), vec![1, 3, 4, 6]),
            ("https://b".to_string(), vec![2]),
        ]);
    }

    #[test]
    fn the_password_never_reaches_logs_or_the_summary() {
        let a = account();
        assert!(!format!("{a:?}").contains("secret"));
        let summary = serde_json::to_string(&FtpAccountSummary::from(&a)).expect("json");
        assert!(!summary.contains("secret") && !summary.contains("example.test"));
    }
}
