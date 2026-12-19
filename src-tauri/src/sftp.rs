//! SFTP side of [`crate::ftp`]: the same operations for servers that speak
//! SSH instead of FTP. Callers keep using `crate::ftp`, which comes here when
//! [`FtpEndpoint::sftp`] is set.
//!
//! The server is recognised by its host key: the one seen when the connection
//! was set up is stored with the account, and any other is refused before the
//! password is sent.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{DateTime, Utc};
use russh::client::KeyboardInteractiveAuthResponse as Interactive;
use russh_sftp::client::error::Error as SftpError;
use russh_sftp::client::fs::{File, Metadata};
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::{OpenFlags, StatusCode};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

use crate::ftp::{
    self, with_timeout, FtpEndpoint, FtpFile, FtpPermissions, UploadControl, COMMAND_TIMEOUT, CONNECT_TIMEOUT,
    UPLOAD_CHUNK, UPLOAD_PAUSED,
};

pub const HOST_KEY_CHANGED: &str = "La identidad del servidor SFTP no es la guardada. Si lo has cambiado tú, \
     escribe otra vez la contraseña en la cuenta FTP y conecta en modo automático";
const NO_HOST_KEY: &str = "Falta comprobar la identidad del servidor SFTP: abre la cuenta FTP en Ajustes y conéctala otra vez";

/// Longest wait for the reply to one request. Writes queue up behind each
/// other, so a slow uplink needs more than the crate's 10 s.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(90);

struct Client {
    /// `None` accepts any key: only while setting the connection up.
    expected: Option<String>,
    seen: Arc<Mutex<String>>,
}

impl russh::client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &russh::keys::PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        let shown = key.public_key().fingerprint(russh::keys::HashAlg::Sha256).to_string();
        let ok = self.expected.as_ref().is_none_or(|e| *e == shown);
        *self.seen.lock().unwrap_or_else(|e| e.into_inner()) = shown;
        Ok(ok)
    }
}

/// A signed-in SFTP session.
pub struct Conn {
    ssh: russh::client::Handle<Client>,
    sftp: SftpSession,
}

/// Our text for an SFTP failure. Lost connections and silence use the words
/// `ftp::is_transient_ftp_error` looks for.
fn describe(e: &SftpError) -> String {
    match e {
        SftpError::Status(s) => match s.status_code {
            StatusCode::NoSuchFile => "no existe en el servidor".into(),
            StatusCode::PermissionDenied => "el servidor no da permiso".into(),
            StatusCode::NoConnection | StatusCode::ConnectionLost => "connection closed".into(),
            _ => format!("el servidor rechazó la operación ({})", s.error_message),
        },
        SftpError::Timeout => "timed out".into(),
        other => format!("connection closed ({other})"),
    }
}

/// [`describe`] for what reading or writing a remote file returns.
fn describe_io(e: std::io::Error) -> String {
    match e.get_ref().and_then(|inner| inner.downcast_ref::<SftpError>()) {
        Some(inner) => describe(inner),
        None => format!("el servidor rechazó la operación ({e})"),
    }
}

async fn request<T>(
    what: &str,
    fut: impl std::future::Future<Output = Result<T, SftpError>>,
) -> Result<T, String> {
    with_timeout(COMMAND_TIMEOUT, what, async { fut.await.map_err(|e| format!("{what}: {}", describe(&e))) }).await
}

async fn sign_in(ssh: &mut russh::client::Handle<Client>, user: &str, pass: &str) -> Result<bool, russh::Error> {
    let remaining = match ssh.authenticate_password(user, pass).await? {
        russh::client::AuthResult::Success => return Ok(true),
        russh::client::AuthResult::Failure { remaining_methods, .. } => remaining_methods,
    };
    if !remaining.contains(&russh::MethodKind::KeyboardInteractive) {
        return Ok(false);
    }
    // Some servers only ask for the password as a question.
    let mut answer = ssh.authenticate_keyboard_interactive_start(user, None).await?;
    let mut given = false;
    for _ in 0..4 {
        let replies = match answer {
            Interactive::Success => return Ok(true),
            Interactive::Failure { .. } => return Ok(false),
            Interactive::InfoRequest { prompts, .. } => match prompts.as_slice() {
                [] => vec![],
                [p] if !p.echo && !given => {
                    given = true;
                    vec![pass.to_string()]
                }
                // A code or anything else we can't answer.
                _ => return Ok(false),
            },
        };
        answer = ssh.authenticate_keyboard_interactive_respond(replies).await?;
    }
    Ok(false)
}

async fn open(ep: &FtpEndpoint, expected: Option<String>) -> Result<(Conn, String), String> {
    let host = ep.host.trim();
    with_timeout(CONNECT_TIMEOUT, &format!("Connect to {host}:{}", ep.port), async {
        let refused = |e: String| format!("Cannot connect to {host}:{}: {e}", ep.port);
        let tcp = tokio::net::TcpStream::connect(format!("{host}:{}", ep.port))
            .await
            .map_err(|e| refused(e.to_string()))?;
        tcp.set_nodelay(true).ok();
        ftp::apply_keepalive(&tcp);
        let config = russh::client::Config {
            // A server that stops answering ends the session instead of
            // leaving a transfer waiting.
            keepalive_interval: Some(Duration::from_secs(30)),
            ..Default::default()
        };
        let seen = Arc::new(Mutex::new(String::new()));
        let handler = Client { expected, seen: seen.clone() };
        let mut ssh = russh::client::connect_stream(Arc::new(config), tcp, handler).await.map_err(|e| match e {
            russh::Error::UnknownKey => HOST_KEY_CHANGED.to_string(),
            e => refused(format!("SFTP: {e}")),
        })?;
        match sign_in(&mut ssh, &ep.user, &ep.pass).await {
            Ok(true) => {}
            Ok(false) => return Err("530 SFTP: usuario o contraseña incorrectos".to_string()),
            Err(e) => return Err(format!("connection closed (SSH: {e})")),
        }
        let no_sftp = |e: String| format!("El servidor no ofrece SFTP con este usuario ({e})");
        let channel = ssh.channel_open_session().await.map_err(|e| no_sftp(e.to_string()))?;
        channel.request_subsystem(true, "sftp").await.map_err(|e| no_sftp(e.to_string()))?;
        let config = russh_sftp::client::Config {
            request_timeout_secs: REQUEST_TIMEOUT.as_secs(),
            ..Default::default()
        };
        let sftp = SftpSession::new_with_config(channel.into_stream(), config)
            .await
            .map_err(|e| no_sftp(e.to_string()))?;
        let shown = seen.lock().unwrap_or_else(|e| e.into_inner()).clone();
        Ok((Conn { ssh, sftp }, shown))
    })
    .await
}

pub async fn connect(ep: &FtpEndpoint) -> Result<Conn, String> {
    if ep.host_key.is_empty() {
        return Err(NO_HOST_KEY.into());
    }
    Ok(open(ep, Some(ep.host_key.clone())).await?.0)
}

/// Connects to a server being set up and lists `root`. Returns its host key,
/// to store, and the folder to use: servers that show the whole disk start at
/// the user's home instead of at "/".
pub async fn first_contact(ep: &FtpEndpoint, root: &str) -> Result<(String, String), String> {
    let expected = Some(ep.host_key.clone()).filter(|k| !k.is_empty());
    let (mut conn, key) = open(ep, expected).await?;
    let mut root = root.trim().to_string();
    if root.is_empty() || root == "/" {
        let home = request("home", conn.sftp.canonicalize(".")).await.ok();
        root = home.and_then(|h| h.into_string().ok()).filter(|h| h.starts_with('/')).unwrap_or_else(|| "/".into());
    }
    let listed = conn.entries(&root).await;
    conn.close().await;
    listed.map(|_| (key, root))
}

struct Entry {
    name: String,
    is_dir: bool,
    size: u64,
    modified: Option<DateTime<Utc>>,
}

impl Conn {
    pub async fn close(self) {
        let bye = async {
            self.sftp.close().await.ok();
            self.ssh.disconnect(russh::Disconnect::ByApplication, "", "").await.ok();
        };
        tokio::time::timeout(Duration::from_secs(5), bye).await.ok();
    }

    async fn entries(&mut self, dir: &str) -> Result<Vec<Entry>, String> {
        let raw = request(&format!("CWD {dir}"), self.sftp.read_dir(dir)).await?;
        let mut entries = Vec::new();
        for e in raw {
            let name = e.file_name().to_string_lossy().into_owned();
            // Same rule as for FTP; a "/" could only point somewhere else.
            if name.contains(['\r', '\n', '\0', '/']) {
                continue;
            }
            let mut meta = e.metadata();
            let mut is_dir = meta.is_dir();
            if !is_dir && !meta.is_regular() {
                // A link, or a server that doesn't say what it is. Links to
                // folders stay out: they could go round in circles.
                let link = meta.is_symlink();
                let Ok(target) = request("stat", self.sftp.metadata(ftp::join(dir, &name))).await else { continue };
                if link && target.is_dir() {
                    continue;
                }
                is_dir = target.is_dir();
                meta = target;
            }
            entries.push(Entry { name, is_dir, size: size_of(&meta), modified: modified(&meta) });
        }
        Ok(entries)
    }

    /// Subfolders and media files of `dir`, with their full paths.
    pub async fn list_dir(&mut self, dir: &str) -> Result<(Vec<String>, Vec<FtpFile>), String> {
        let (mut dirs, mut files) = (vec![], vec![]);
        for e in self.entries(dir).await? {
            let path = ftp::join(dir, &e.name);
            if e.is_dir {
                dirs.push(path);
            } else if ftp::is_media(&e.name) {
                let modified_at = e.modified.map(|d| d.to_rfc3339());
                files.push(FtpFile { path, size: e.size, filename: e.name, modified_at });
            }
        }
        Ok((dirs, files))
    }
}

fn size_of(meta: &Metadata) -> u64 {
    meta.size.unwrap_or(0)
}

fn modified(meta: &Metadata) -> Option<DateTime<Utc>> {
    meta.modified().ok().map(DateTime::<Utc>::from)
}

/// The entries of `path` written like the lines of an FTP LIST, which is what
/// the callers of `ftp::list_raw` read.
pub async fn list_raw(ep: &FtpEndpoint, path: &str) -> Result<Vec<String>, String> {
    let mut conn = connect(ep).await?;
    let entries = conn.entries(path).await;
    conn.close().await;
    Ok(entries?
        .into_iter()
        .map(|e| {
            let date = e.modified.unwrap_or_default().format("%b %d %Y");
            format!("{}rwxr-xr-x 1 ftp ftp {} {date} {}", if e.is_dir { 'd' } else { '-' }, e.size, e.name)
        })
        .collect())
}

pub async fn delete_file(ep: &FtpEndpoint, path: &str) -> Result<(), String> {
    let conn = connect(ep).await?;
    let done = request(&format!("DELE {path}"), conn.sftp.remove_file(path)).await;
    conn.close().await;
    done
}

pub async fn rename_dir(ep: &FtpEndpoint, parent: &str, from: &str, to: &str) -> Result<(), String> {
    let mut conn = connect(ep).await?;
    let done = async {
        let names: Vec<String> =
            conn.entries(parent).await?.into_iter().filter(|e| e.is_dir).map(|e| e.name).collect();
        if !ftp::rename_needed(&names, parent, from, to)? {
            return Ok(());
        }
        request(
            &format!("No se pudo renombrar «{from}»"),
            conn.sftp.rename(ftp::join(parent, from), ftp::join(parent, to)),
        )
        .await
    }
    .await;
    conn.close().await;
    done
}

/// See `ftp::download_file`.
pub async fn download_file(
    ep: &FtpEndpoint,
    remote_path: &str,
    local_path: &str,
    replace_existing: bool,
    known_size: u64,
    on_progress: impl Fn(u64, u64) -> bool,
) -> Result<(), String> {
    let conn = connect(ep).await?;
    let done = async {
        let size = size_of(&request("SIZE", conn.sftp.metadata(remote_path)).await?);
        let part_path = crate::downloads::partial_path(local_path);
        let plan = ftp::plan_download(&part_path, local_path, size, replace_existing, known_size, &on_progress).await?;
        let Some(from) = plan else { return Ok(()) };
        let mut remote = request("RETR", conn.sftp.open(remote_path)).await?;
        if from > 0 {
            remote.seek(std::io::SeekFrom::Start(from)).await.map_err(describe_io)?;
        }
        let got = ftp::receive(&mut remote, &part_path, from, size, describe_io, &on_progress).await?;
        ftp::finish_download(got, None, size, &part_path, local_path).await
    }
    .await;
    conn.close().await;
    done
}

/// Creates every folder of `path` that is missing.
async fn ensure_dir(sftp: &SftpSession, path: &str) -> Result<(), String> {
    if request("stat", sftp.metadata(path)).await.is_ok_and(|m| m.is_dir()) {
        return Ok(());
    }
    let mut current = String::new();
    for segment in path.split('/').filter(|s| !s.is_empty()) {
        current = format!("{current}/{segment}");
        // Fails when it already exists; the check below has the last word.
        request("MKD", sftp.create_dir(current.as_str())).await.ok();
    }
    request(&format!("CWD {path}"), sftp.metadata(path)).await.map(|_| ())
}

/// See `ftp::upload_file`.
pub async fn upload_file(
    ep: &FtpEndpoint,
    remote_dir: &str,
    filename: &str,
    local_path: &str,
    resume_hint: u64,
    on_progress: impl Fn(u64, u64) -> UploadControl,
) -> Result<(), String> {
    let mut local = tokio::fs::File::open(local_path).await.map_err(|e| format!("Cannot open local file: {e}"))?;
    let file_size = local.metadata().await.map(|m| m.len()).map_err(|e| format!("Cannot open local file: {e}"))?;
    let path = ftp::join(remote_dir, filename);
    let conn = connect(ep).await?;
    let done = async {
        ensure_dir(&conn.sftp, remote_dir).await?;
        let mut from = 0;
        if resume_hint > 0 {
            if let Ok(meta) = request("SIZE", conn.sftp.metadata(path.as_str())).await {
                from = ftp::resume_offset(size_of(&meta), resume_hint.saturating_add(UPLOAD_CHUNK as u64), file_size);
            }
        }
        let flags = if from > 0 {
            OpenFlags::WRITE
        } else {
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE
        };
        let mut remote: File =
            request(&format!("Cannot start upload for {path}"), conn.sftp.open_with_flags(path.as_str(), flags)).await?;
        if from > 0 {
            local.seek(std::io::SeekFrom::Start(from)).await.map_err(|e| format!("Read error: {e}"))?;
            remote.seek(std::io::SeekFrom::Start(from)).await.map_err(describe_io)?;
        }
        let stop = ftp::send(&mut remote, local, from, file_size, &path, describe_io, &on_progress).await?;
        // Waits until the server has confirmed every write.
        let closed = remote.shutdown().await;
        match stop {
            UploadControl::Continue => {}
            UploadControl::Pause => return Err(UPLOAD_PAUSED.to_string()),
            UploadControl::Cancel => {
                request("DELE", conn.sftp.remove_file(path.as_str())).await.ok();
                return Err("Cancelled".to_string());
            }
        }
        closed.map_err(|e| format!("Upload failed for {path}: {}", describe_io(e)))?;
        let stored = size_of(&request("SIZE", conn.sftp.metadata(path.as_str())).await?);
        if stored != file_size {
            eprintln!("[upload] {path}: server has {stored} of {file_size} bytes");
            return Err("Upload incomplete: remote size does not match".to_string());
        }
        Ok(())
    }
    .await;
    conn.close().await;
    done
}

/// See `ftp::probe_permissions`; fills in `p`.
pub async fn probe_permissions(ep: &FtpEndpoint, root: &str, p: &mut FtpPermissions) {
    const PAYLOAD: &[u8] = b"boxteam permcheck";
    let mut conn = match connect(ep).await {
        Ok(c) => c,
        Err(e) => {
            p.error = Some(ftp::humanize_ftp_error(&e));
            return;
        }
    };
    p.connected = true;
    p.can_list = conn.entries(root).await.is_ok();
    let nonce = Utc::now().timestamp_millis();
    let dir = ftp::join(root, &format!(".boxteam-permcheck-{nonce}"));
    p.can_create_dirs = request("MKD", conn.sftp.create_dir(dir.as_str())).await.is_ok();
    let file = ftp::join(if p.can_create_dirs { &dir } else { root }, &format!(".boxteam-permcheck-{nonce}.tmp"));
    if let Ok(mut up) = request("STOR", conn.sftp.create(file.as_str())).await {
        p.can_upload = up.write_all(PAYLOAD).await.is_ok() && up.shutdown().await.is_ok();
        if p.can_upload {
            p.can_download = Some(request("RETR", conn.sftp.read(file.as_str())).await.is_ok_and(|b| b == PAYLOAD));
        }
        let deleted = request("DELE", conn.sftp.remove_file(file.as_str())).await.is_ok();
        p.can_delete = p.can_upload.then_some(deleted);
    }
    if p.can_create_dirs {
        request("RMD", conn.sftp.remove_dir(dir.as_str())).await.ok();
    }
    if p.can_download.is_none() && p.can_list {
        p.can_download = conn.can_read_existing(root).await;
    }
    conn.close().await;
}

impl Conn {
    /// Reads one byte of the first file found under `root`, at most 6 folders
    /// down. `None` when there is no file to try.
    async fn can_read_existing(&mut self, root: &str) -> Option<bool> {
        let mut folder = root.to_string();
        for _ in 0..6 {
            let entries = self.entries(&folder).await.ok()?;
            if let Some(f) = entries.iter().find(|e| !e.is_dir && e.size > 0) {
                let path = ftp::join(&folder, &f.name);
                return Some(match request("RETR", self.sftp.open(path)).await {
                    Ok(mut file) => file.read(&mut [0u8; 1]).await.is_ok_and(|n| n == 1),
                    Err(_) => false,
                });
            }
            folder = ftp::join(&folder, &entries.iter().find(|e| e.is_dir)?.name);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    use crate::ftp::{self, FtpEndpoint, UploadControl};
    use crate::test_ftp::{Behaviour, FakeFtp};
    use crate::test_sftp::FakeSftp;

    fn bytes(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i * 31 % 251) as u8).collect()
    }

    /// A folder on our side, removed at the end.
    struct Local(std::path::PathBuf);
    impl Local {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("boxteam-sftp-local-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).expect("local");
            Self(dir)
        }
        fn path(&self, name: &str) -> String {
            self.0.join(name).to_string_lossy().into_owned()
        }
    }
    impl Drop for Local {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }

    #[tokio::test]
    async fn detects_sftp_and_starts_at_the_users_home() {
        let Some(s) = FakeSftp::start("detect").await else { return };
        let unknown = FtpEndpoint { sftp: false, host_key: String::new(), ..s.endpoint.clone() };
        let found = ftp::detect(&unknown, "/", false).await.expect("detect");
        assert!(found.sftp && !found.tls);
        assert_eq!(found.sftp_host_key, s.endpoint.host_key);
        assert_eq!(found.root, s.root());
        ftp::test_connection(&s.endpoint).await.expect("test");
        // A folder that isn't there says so instead of passing.
        assert!(ftp::detect(&unknown, "/no-such-folder", false).await.is_err());
    }

    #[tokio::test]
    async fn detects_plain_ftp_when_there_is_no_tls() {
        let s = FakeFtp::start(Behaviour::default()).await;
        s.put("/Series/a.mkv", vec![1]);
        let found = ftp::detect(&s.endpoint, "/", false).await.expect("detect");
        assert!(!found.sftp && !found.tls && !found.tls_accept_invalid_certs);
        assert_eq!(found.root, "/");
        assert!(s.log().iter().any(|l| l.starts_with("AUTH TLS")), "FTPS goes first: {:?}", s.log());
        assert!(ftp::detect(&s.endpoint, "/", true).await.unwrap_err().contains("SFTP"));
        // Nor does one that used to be SFTP: that would send its password in clear.
        let known = FtpEndpoint { host_key: "SHA256:old".into(), ..s.endpoint.clone() };
        assert!(ftp::detect(&known, "/", false).await.unwrap_err().contains("SFTP"));
    }

    #[tokio::test]
    async fn another_identity_never_gets_the_password() {
        let Some(s) = FakeSftp::start("identity").await else { return };
        let other = FtpEndpoint { host_key: "SHA256:otra".into(), ..s.endpoint.clone() };
        assert_eq!(ftp::test_connection(&other).await.unwrap_err(), super::HOST_KEY_CHANGED);
        assert!(ftp::detect(&other, "/", false).await.is_err());
        let unset = FtpEndpoint { host_key: String::new(), ..s.endpoint.clone() };
        assert!(ftp::list_raw(&unset, "/").await.is_err());
        assert_eq!(s.passwords.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_wrong_password_is_not_retried() {
        let Some(s) = FakeSftp::start("password").await else { return };
        let wrong = FtpEndpoint { pass: "otra".into(), ..s.endpoint.clone() };
        let e = ftp::list_raw(&wrong, "/").await.unwrap_err();
        assert!(!ftp::is_transient_ftp_error(&e), "{e}");
        assert_eq!(ftp::humanize_ftp_error(&e), "Credenciales FTP rechazadas por el servidor");
    }

    #[tokio::test]
    async fn crawls_the_library() {
        let Some(s) = FakeSftp::start("crawl").await else { return };
        s.put("Películas/Uno  (2020)/uno.mkv", &bytes(10));
        s.put("Series/Dos/S01/dos.s01e01.mp4", &bytes(20));
        s.put("Series/Dos/S01/leeme.txt", b"no");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(s.home.join("Series/Dos/S01/dos.s01e01.mp4"), s.home.join("enlace.mkv")).unwrap();
            // Would go round forever if links to folders were followed.
            std::os::unix::fs::symlink(&s.home, s.home.join("Series/vuelta")).unwrap();
        }
        let stamp = ftp::ConfigStamp::now(987_654);
        let found = ftp::list_files(&s.endpoint, &s.root(), stamp, Arc::new(|_| {})).await.expect("crawl");
        assert!(found.failed_dirs.is_empty());
        let mut files: Vec<_> = found.files.iter().map(|f| (f.path.replace(&s.root(), ""), f.size)).collect();
        files.sort();
        let mut expected = vec![
            ("/Películas/Uno  (2020)/uno.mkv".to_string(), 10),
            ("/Series/Dos/S01/dos.s01e01.mp4".to_string(), 20),
        ];
        if cfg!(unix) {
            expected.push(("/enlace.mkv".to_string(), 20));
        }
        expected.sort();
        // macOS may hand accents back decomposed; compare what doesn't vary.
        assert_eq!(files.len(), expected.len(), "{files:?}");
        assert_eq!(files.iter().map(|f| f.1).collect::<Vec<_>>(), expected.iter().map(|f| f.1).collect::<Vec<_>>());
        assert!(files.iter().any(|f| f.0.ends_with("Uno  (2020)/uno.mkv")));
        assert!(found.files.iter().all(|f| f.modified_at.is_some()));

        let dirs = crate::commands::parse_dir_names(ftp::list_raw(&s.endpoint, &s.root()).await.expect("list"));
        assert!(dirs.contains(&"Series".to_string()) && dirs.len() == 2, "{dirs:?}");
        let missing = ftp::list_raw(&s.endpoint, &format!("{}/nada", s.root())).await.unwrap_err();
        assert!(missing.starts_with("CWD "), "{missing}");
    }

    #[tokio::test]
    async fn downloads_and_resumes() {
        let Some(s) = FakeSftp::start("download").await else { return };
        let content = bytes(3_000_000);
        s.put("Cine/peli.mkv", &content);
        let remote = format!("{}/Cine/peli.mkv", s.root());
        let local = Local::new("download");
        let target = local.path("peli.mkv");
        let part = crate::downloads::partial_path(&target);

        let cancel = ftp::download_file(&s.endpoint, &remote, &target, false, 0, |done, _| done < 1_000_000).await;
        assert_eq!(cancel.unwrap_err(), "Cancelled");
        let kept = std::fs::metadata(&part).expect("part").len();
        assert!((1_000_000..3_000_000).contains(&kept));

        let first = AtomicU64::new(u64::MAX);
        ftp::download_file(&s.endpoint, &remote, &target, false, 3_000_000, |done, _| {
            first.fetch_min(done, Ordering::SeqCst);
            true
        })
        .await
        .expect("resume");
        assert_eq!(first.load(Ordering::SeqCst), kept, "goes on from where it was");
        assert!(std::fs::read(&target).expect("file") == content);
        assert!(!std::path::Path::new(&part).exists());
    }

    #[tokio::test]
    async fn a_dropped_download_can_be_retried() {
        let Some(s) = FakeSftp::start_cutting("cut", Some(1_500_000)).await else { return };
        let content = bytes(2_000_000);
        s.put("peli.mkv", &content);
        let remote = format!("{}/peli.mkv", s.root());
        let local = Local::new("cut");
        let target = local.path("peli.mkv");
        let e = ftp::download_file(&s.endpoint, &remote, &target, false, 0, |_, _| true).await.unwrap_err();
        assert!(ftp::is_transient_download_error(&e), "{e}");
        assert!(!std::path::Path::new(&target).exists());
        ftp::download_file(&s.endpoint, &remote, &target, false, 0, |_, _| true).await.expect("retry");
        assert!(std::fs::read(&target).expect("file") == content);
    }

    #[tokio::test]
    async fn uploads_pauses_resumes_and_cancels() {
        let Some(s) = FakeSftp::start("upload").await else { return };
        let content = bytes(7_000_000);
        let local = Local::new("upload");
        let source = local.path("sube.mkv");
        std::fs::write(&source, &content).expect("source");
        let dir = format!("{}/Series/Nueva/S01", s.root());

        let sent = AtomicU64::new(0);
        let paused = ftp::upload_file(&s.endpoint, &dir, "sube.mkv", &source, 0, |done, _| {
            sent.store(done, Ordering::SeqCst);
            if done > 3_000_000 { UploadControl::Pause } else { UploadControl::Continue }
        })
        .await;
        assert_eq!(paused.unwrap_err(), ftp::UPLOAD_PAUSED);
        let sent = sent.load(Ordering::SeqCst);
        assert_eq!(s.read("Series/Nueva/S01/sube.mkv").expect("partial").len() as u64, sent);

        let first = AtomicU64::new(u64::MAX);
        ftp::upload_file(&s.endpoint, &dir, "sube.mkv", &source, sent, |done, _| {
            first.fetch_min(done, Ordering::SeqCst);
            UploadControl::Continue
        })
        .await
        .expect("resume");
        assert_eq!(first.load(Ordering::SeqCst), sent);
        assert!(s.read("Series/Nueva/S01/sube.mkv").expect("file") == content);

        let cancelled =
            ftp::upload_file(&s.endpoint, &dir, "otra.mkv", &source, 0, |_, _| UploadControl::Cancel).await;
        assert_eq!(cancelled.unwrap_err(), "Cancelled");
        assert!(s.read("Series/Nueva/S01/otra.mkv").is_none());

        // Over an existing, longer file: nothing of the old one stays.
        s.put("Series/Nueva/S01/vieja.mkv", &bytes(9_000_000));
        ftp::upload_file(&s.endpoint, &dir, "vieja.mkv", &source, 0, |_, _| UploadControl::Continue).await.expect("replace");
        assert!(s.read("Series/Nueva/S01/vieja.mkv").expect("file") == content);
    }

    #[tokio::test]
    async fn renames_deletes_and_probes() {
        let Some(s) = FakeSftp::start("rename").await else { return };
        s.put("Series/Vieja  S1/a.mkv", b"a");
        let parent = format!("{}/Series", s.root());
        ftp::rename_dir(&s.endpoint, &parent, "Vieja  S1", "Nueva").await.expect("rename");
        ftp::rename_dir(&s.endpoint, &parent, "Vieja  S1", "Nueva").await.expect("a retry is fine");
        s.put("Series/Otra/b.mkv", b"b");
        assert!(ftp::rename_dir(&s.endpoint, &parent, "Otra", "Nueva").await.unwrap_err().contains("Ya existe"));
        ftp::delete_file(&s.endpoint, &format!("{parent}/Nueva"), "a.mkv").await.expect("delete");
        assert!(s.read("Series/Nueva/a.mkv").is_none());
        assert!(ftp::delete_file(&s.endpoint, &parent, "nada.mkv").await.is_err());

        let p = ftp::probe_permissions(&s.endpoint, &s.root()).await;
        assert!(p.connected && p.sftp && !p.tls && p.can_list && p.can_create_dirs && p.can_upload, "{p:?}");
        assert_eq!((p.can_download, p.can_delete), (Some(true), Some(true)));
        assert_eq!(std::fs::read_dir(&s.home).expect("home").count(), 1, "the probe leaves nothing behind");
    }
}
