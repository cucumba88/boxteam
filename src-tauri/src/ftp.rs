#[cfg(unix)]
use std::os::fd::AsFd as AsSock;
#[cfg(windows)]
use std::os::windows::io::AsSocket as AsSock;
use std::sync::{Arc, OnceLock};
use suppaftp::tokio::{AsyncRustlsConnector, AsyncRustlsFtpStream};
use suppaftp::types::FileType;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use chrono::{DateTime, Datelike, NaiveDate, NaiveDateTime, Utc};

/// suppaftp formats addresses with backtick+quote: `"host:port"` — strip that.
fn clean_ftp_error(e: impl std::fmt::Display) -> String {
    e.to_string().replace("`\"", "").replace("\"`", "")
}

/// Longest wait to open and log in to the FTP server.
pub(crate) const CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
/// Longest wait for one directory listing (CWD + LIST, data channel included)
/// or one MDTM. Without it a server that stops answering mid-listing (one
/// that was replaced by a new FTP, for instance) keeps the crawl, and with it
/// the indexing lock, waiting forever: every later index pass is skipped.
pub(crate) const COMMAND_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);

/// Longest silence accepted in the middle of a download before giving up on
/// the connection. The partial file stays, so a retry resumes from there.
const DOWNLOAD_IDLE_TIMEOUT: std::time::Duration =
    std::time::Duration::from_secs(if cfg!(test) { 3 } else { 90 });
/// Longest wait for the goodbyes after the last byte of a download: the
/// server closing the data channel, its 226 reply and the QUIT reply (each).
/// They may never come: on a long transfer a router can forget the idle
/// control connection. The size check, not the reply, says whether the file
/// is complete.
const DOWNLOAD_FINISH_TIMEOUT: std::time::Duration =
    std::time::Duration::from_secs(if cfg!(test) { 1 } else { 15 });
/// How often a silent download checks whether it was cancelled.
const CANCEL_POLL: std::time::Duration = std::time::Duration::from_secs(1);

/// Run `fut`, failing with "<what>: timed out after Ns" when it takes longer
/// than `limit`. The message contains "timed out" so
/// [`is_transient_ftp_error`] treats it as retryable.
pub(crate) async fn with_timeout<T>(
    limit: std::time::Duration,
    what: &str,
    fut: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    match tokio::time::timeout(limit, fut).await {
        Ok(result) => result,
        Err(_) => Err(format!("{what}: timed out after {}s", limit.as_secs())),
    }
}

/// Per account, bumped whenever its stored FTP connection changes (host,
/// port, user, password, root or TLS) or the account is removed. A crawl
/// remembers the value it started with and stops as soon as it differs, so a
/// pass that is still talking to the old server can't hold the indexing lock
/// or write its listing over the new server's library.
static FTP_CONFIG_GENERATION: std::sync::Mutex<std::collections::BTreeMap<i64, u64>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

pub fn ftp_config_generation(account_id: i64) -> u64 {
    let map = FTP_CONFIG_GENERATION.lock().unwrap_or_else(|e| e.into_inner());
    map.get(&account_id).copied().unwrap_or(0)
}

pub fn bump_ftp_config_generation(account_id: i64) {
    let mut map = FTP_CONFIG_GENERATION.lock().unwrap_or_else(|e| e.into_inner());
    *map.entry(account_id).or_insert(0) += 1;
}

/// The connection settings of an account as a crawl found them.
#[derive(Debug, Clone, Copy)]
pub struct ConfigStamp {
    account_id: i64,
    generation: u64,
}

impl ConfigStamp {
    /// Take it before loading the settings: a change saved after that point
    /// makes it stale.
    pub fn now(account_id: i64) -> Self {
        Self { account_id, generation: ftp_config_generation(account_id) }
    }

    pub fn is_current(self) -> bool {
        ftp_config_generation(self.account_id) == self.generation
    }
}

/// Error returned by a crawl stopped because the FTP settings changed.
pub const FTP_CONFIG_CHANGED_ERROR: &str =
    "Indexación cancelada: la configuración FTP cambió durante la pasada";

/// Classify an FTP error message as transient (worth retrying) vs. permanent.
///
/// We intentionally pattern-match on the human-readable error text rather than
/// the underlying `std::io::ErrorKind` because suppaftp surfaces most failures
/// as `FtpError::ConnectionError(io::Error)` whose Display is the only stable
/// surface across versions.  Matches are case-insensitive substrings.
pub fn is_transient_ftp_error(e: &str) -> bool {
    let s = e.to_lowercase();
    // Never retry an explicit cancellation.
    if s.contains("cancelled") { return false; }
    // Permission / auth — these will never recover by retrying.
    if s.contains("530") { return false; }
    // Local file read failure — disk problem on our side, retry is pointless.
    if s.contains("cannot open local file") { return false; }
    if s.contains("read error:") { return false; }
    // Server-side / network transients.
    const TRANSIENT_NEEDLES: &[&str] = &[
        "broken pipe",
        "connection reset",
        "connection aborted",
        "connection closed",
        "unexpected eof",
        "timed out",
        "timeout",
        "eof while reading",
        "421", // service not available / too many connections
        "425", // can't open data connection
        "426", // transfer aborted
        "450", // file unavailable
        "451", // local error
        "upload incomplete", // size check after 226 failed — resume and retry
    ];
    TRANSIENT_NEEDLES.iter().any(|n| s.contains(n))
}

/// Like [`is_transient_ftp_error`], for what [`download_file`] returns: also
/// covers our own messages and a server or network that is down for a while.
pub fn is_transient_download_error(e: &str) -> bool {
    // First our own texts: their byte counts may look like FTP reply codes.
    e.starts_with(DOWNLOAD_INCOMPLETE)
        || e.starts_with(DOWNLOAD_SILENT)
        || e.starts_with("Cannot connect to")
        // The server can't resume: the next attempt starts from zero.
        || e.starts_with(DOWNLOAD_NO_RESUME)
        || is_transient_ftp_error(e)
}

const DOWNLOAD_INCOMPLETE: &str = "Descarga incompleta";
const DOWNLOAD_NO_RESUME: &str = "Resume failed";
const DOWNLOAD_SILENT: &str = "El servidor dejó de enviar datos";

/// Translate a raw FTP/IO error string into a Spanish, user-facing message.
/// Falls back to the original string when no rule matches.
pub fn humanize_ftp_error(raw: &str) -> String {
    let s = raw.to_lowercase();
    let map: &[(&str, &str)] = &[
        // FTPS-specific — must come before the generic "530" rule.
        ("must use encryption", "El servidor exige FTPS: activa «Usar FTPS» en la configuración FTP"),
        ("invalid peer certificate", "Certificado TLS del servidor no válido (¿autofirmado?). Si confías en el servidor, activa «Aceptar certificados autofirmados»"),
        ("auth tls) failed", "El servidor no admite FTPS (AUTH TLS). Desactiva «Usar FTPS»"),
        ("broken pipe", "Conexión interrumpida durante la transferencia"),
        ("connection reset", "Conexión cerrada por el servidor"),
        ("connection aborted", "Conexión cerrada por el servidor"),
        ("connection closed", "Conexión cerrada por el servidor"),
        ("unexpected eof", "Conexión cerrada de forma inesperada"),
        ("eof while reading", "Conexión cerrada de forma inesperada"),
        ("timed out", "Tiempo de espera agotado"),
        ("timeout", "Tiempo de espera agotado"),
        ("421", "Servidor FTP saturado (demasiadas conexiones simultáneas)"),
        ("425", "No se pudo abrir el canal de datos FTP"),
        ("426", "Transferencia cancelada por el servidor"),
        ("530", "Credenciales FTP rechazadas por el servidor"),
        ("upload incomplete", "La subida terminó incompleta (el tamaño en el servidor no coincide)"),
        ("452", "El servidor no tiene espacio suficiente"),
        ("552", "Cuota o espacio del servidor agotado"),
        ("553", "El servidor no acepta ese nombre de archivo"),
        ("550", "El servidor rechazó la operación (permiso o ruta inválida)"),
        ("cannot open local file", "No se pudo leer el archivo local"),
    ];
    for (needle, msg) in map {
        if s.contains(needle) {
            return (*msg).to_string();
        }
    }
    raw.to_string()
}

/// Best-effort: enable TCP keepalive on a stream so a half-dead FTP connection
/// surfaces as an error promptly instead of hanging until the OS default
/// (~2 hours), and so routers don't drop the control connection, idle for as
/// long as a transfer lasts. Errors are silently ignored — a failed keepalive isn't
/// worth aborting the upload over.
pub(crate) fn apply_keepalive<S: AsSock>(stream: &S) {
    let ka = socket2::TcpKeepalive::new()
        .with_time(std::time::Duration::from_secs(30))
        .with_interval(std::time::Duration::from_secs(10));
    let _ = socket2::SockRef::from(stream).set_tcp_keepalive(&ka);
}

/// Like [`clean_ftp_error`] but also scrubs the FTP password from the message
/// in case a misbehaving server echoes it back in an error (e.g. "530 Login
/// incorrect: cucumba88:hunter2"). Only used at the login/connect boundary
/// where the password is in scope.
fn clean_ftp_error_redacted(e: impl std::fmt::Display, secret: &str) -> String {
    let s = clean_ftp_error(e);
    if secret.is_empty() {
        s
    } else {
        s.replace(secret, "***")
    }
}

/// The FTP stream type used everywhere. It is TLS-capable, but stays plain
/// FTP unless [`FtpEndpoint::tls`] is set, in which case `connect()` upgrades
/// it with `AUTH TLS` (explicit FTPS) before sending credentials.
type FtpConn = AsyncRustlsFtpStream;

/// Everything needed to open an authenticated FTP/FTPS session.
#[derive(Clone)]
pub struct FtpEndpoint {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub pass: String,
    /// Explicit FTPS (`AUTH TLS` + `PROT P`). `false` = plain FTP.
    pub tls: bool,
    /// Skip certificate verification (self-signed certificates). Only
    /// meaningful when `tls` is true. Encrypts but does not authenticate the
    /// server, so it is still vulnerable to an active MITM.
    pub tls_accept_invalid_certs: bool,
    /// SFTP (over SSH) instead of FTP: everything goes through `crate::sftp`.
    pub sftp: bool,
    /// SFTP only: fingerprint of the server's host key (`SHA256:…`).
    pub host_key: String,
}

impl std::fmt::Debug for FtpEndpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FtpEndpoint")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("user", &self.user)
            .field("pass", &"***")
            .field("tls", &self.tls)
            .field("tls_accept_invalid_certs", &self.tls_accept_invalid_certs)
            .field("sftp", &self.sftp)
            .finish()
    }
}

impl FtpEndpoint {
    pub fn from_config(c: &crate::db::AppConfig) -> Self {
        Self {
            host: c.ftp_host.clone(),
            port: c.ftp_port,
            user: c.ftp_user.clone(),
            pass: c.ftp_pass.clone(),
            tls: c.ftp_tls,
            tls_accept_invalid_certs: c.ftp_tls_accept_invalid_certs,
            sftp: c.ftp_sftp,
            host_key: c.ftp_sftp_host_key.clone(),
        }
    }
}

/// Certificate verifier that accepts any server certificate but still checks
/// the handshake signatures. Used only when the user explicitly opts in to
/// self-signed certificates.
#[derive(Debug)]
struct AcceptAnyServerCert(Arc<rustls::crypto::CryptoProvider>);

impl rustls::client::danger::ServerCertVerifier for AcceptAnyServerCert {
    fn verify_server_cert(
        &self,
        _end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

/// Shared rustls configs (one verifying, one permissive). Sharing them keeps
/// the TLS session cache alive across connections, which servers that require
/// session reuse on the data channel (vsftpd `require_ssl_reuse`) rely on.
fn tls_client_config(accept_invalid_certs: bool) -> Result<Arc<rustls::ClientConfig>, String> {
    static STRICT: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    static PERMISSIVE: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    let cell = if accept_invalid_certs { &PERMISSIVE } else { &STRICT };
    if let Some(cfg) = cell.get() {
        return Ok(cfg.clone());
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("TLS: {e}"))?;
    let cfg = if accept_invalid_certs {
        builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AcceptAnyServerCert(provider)))
            .with_no_client_auth()
    } else {
        let roots = rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        builder.with_root_certificates(roots).with_no_client_auth()
    };
    Ok(cell.get_or_init(|| Arc::new(cfg)).clone())
}

/// Reject any value that would be sent on the FTP control channel if it
/// contains CR, LF or NUL. suppaftp < 10 does not escape these, so a crafted
/// path, filename or credential could inject extra FTP commands
/// (RUSTSEC-2026-0271). Remove once suppaftp is upgraded to >= 10.0.2.
fn reject_control_chars(label: &str, value: &str) -> Result<(), String> {
    if value.contains(['\r', '\n', '\0']) {
        return Err(format!("{label} contiene caracteres de control no permitidos"));
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct FtpFile {
    pub path: String,
    pub size: u64,
    pub filename: String,
    pub modified_at: Option<String>,
}

const MEDIA_EXTENSIONS: &[&str] = &["mkv", "mp4", "avi", "m2ts", "mov", "ts"];

pub(crate) fn is_media(name: &str) -> bool {
    let ext = std::path::Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    MEDIA_EXTENSIONS.contains(&ext.as_str())
}

pub(crate) fn join(dir: &str, name: &str) -> String {
    format!("{}/{name}", dir.trim_end_matches('/'))
}

/// Open a TCP connection and, when FTPS is enabled, upgrade it with
/// `AUTH TLS` before anything sensitive is sent. Does not log in.
async fn open(ep: &FtpEndpoint) -> Result<FtpConn, String> {
    reject_control_chars("Usuario FTP", &ep.user)?;
    reject_control_chars("Contraseña FTP", &ep.pass)?;
    let host = ep.host.trim();
    let ftp = FtpConn::connect(format!("{host}:{}", ep.port))
        .await
        .map_err(|e| format!("Cannot connect to {host}:{}: {}", ep.port, clean_ftp_error_redacted(e, &ep.pass)))?;
    apply_keepalive(&*ftp.get_ref().await);
    if !ep.tls {
        return Ok(ftp);
    }
    let cfg = tls_client_config(ep.tls_accept_invalid_certs)?;
    let connector = AsyncRustlsConnector::from(tokio_rustls::TlsConnector::from(cfg));
    // IPv6 literals may arrive bracketed; rustls wants the bare address.
    let domain = host.trim_start_matches('[').trim_end_matches(']');
    ftp.into_secure(connector, domain)
        .await
        .map_err(|e| format!("FTPS (AUTH TLS) failed: {}", clean_ftp_error_redacted(e, &ep.pass)))
}

/// Open a fresh authenticated FTP/FTPS connection.
async fn connect(ep: &FtpEndpoint) -> Result<FtpConn, String> {
    let host = ep.host.trim().to_string();
    with_timeout(CONNECT_TIMEOUT, &format!("Connect to {host}:{}", ep.port), async {
        let mut ftp = open(ep).await?;
        ftp.login(ep.user.as_str(), ep.pass.as_str())
            .await
            .map_err(|e| clean_ftp_error_redacted(e, &ep.pass))?;
        Ok(ftp)
    })
    .await
}

/// Parse raw FTP LIST lines into (is_dir, name, size) tuples.
fn parse_entries(raw: &[String], parent_path: &str) -> (Vec<String>, Vec<FtpFile>) {
    let mut dirs = vec![];
    let mut files = vec![];
    for entry in raw {
        let entry = entry.trim().to_string();
        if entry.is_empty() { continue; }
        let parts: Vec<&str> = entry.split_whitespace().collect();
        let (is_dir, name_start, size, modified_at) = if parts.len() >= 9
            && (parts[0].starts_with('-') || parts[0].starts_with('d') || parts[0].starts_with('l'))
        {
            let is_dir = parts[0].starts_with('d');
            let size: u64 = parts[4].parse().unwrap_or(0);
            (
                is_dir,
                8usize,
                size,
                parse_unix_list_modified(&parts),
            )
        } else if parts.len() >= 4 && parts[0].contains('-') && parts[1].contains(':') {
            let is_dir = parts[2].eq_ignore_ascii_case("<DIR>");
            let size: u64 = if is_dir { 0 } else { parts[2].parse().unwrap_or(0) };
            (
                is_dir,
                3usize,
                size,
                parse_windows_list_modified(&parts),
            )
        } else {
            continue;
        };
        if name_start >= parts.len() { continue; }
        let name = parts[name_start..].join(" ");
        let name = name.trim().to_string();
        if name == "." || name == ".." || name.is_empty() { continue; }
        // A name with control characters would be echoed back on CWD/MDTM
        // and could smuggle extra FTP commands — skip it.
        if name.contains(['\r', '\n', '\0']) { continue; }
        let child_path = format!("{}/{}", parent_path.trim_end_matches('/'), name);
        if is_dir {
            dirs.push(child_path);
        } else {
            if is_media(&name) {
                files.push(FtpFile {
                    path: child_path,
                    size,
                    filename: name,
                    modified_at: modified_at.map(|value| value.to_rfc3339()),
                });
            }
        }
    }
    (dirs, files)
}

/// MDTM replies are UTC (RFC 3659); suppaftp hands them back as a civil time.
fn civil_to_utc(c: jiff::civil::DateTime) -> Option<DateTime<Utc>> {
    let naive = NaiveDate::from_ymd_opt(c.year() as i32, c.month() as u32, c.day() as u32)?
        .and_hms_opt(c.hour() as u32, c.minute() as u32, c.second() as u32)?;
    Some(DateTime::<Utc>::from_naive_utc_and_offset(naive, Utc))
}

fn normalize_ftp_modified(dt: DateTime<Utc>) -> DateTime<Utc> {
    let now = Utc::now();
    if dt > now + chrono::Duration::days(1) {
        if let Some(one_year_back) = dt.with_year(dt.year() - 1) {
            return one_year_back;
        }
        return dt - chrono::Duration::days(365);
    }
    dt
}

fn parse_unix_list_modified(parts: &[&str]) -> Option<DateTime<Utc>> {
    if parts.len() < 8 {
        return None;
    }

    let month = parts[5];
    let day = parts[6];
    let year_or_time = parts[7];
    let now = Utc::now();

    let naive = if year_or_time.contains(':') {
        NaiveDateTime::parse_from_str(
            &format!("{month} {day} {} {year_or_time}", now.year()),
            "%b %e %Y %H:%M",
        )
        .ok()
    } else {
        NaiveDate::parse_from_str(
            &format!("{month} {day} {year_or_time}"),
            "%b %e %Y",
        )
        .ok()
        .and_then(|date| date.and_hms_opt(0, 0, 0))
    }?;

    Some(normalize_ftp_modified(DateTime::<Utc>::from_naive_utc_and_offset(
        naive,
        Utc,
    )))
}

fn parse_windows_list_modified(parts: &[&str]) -> Option<DateTime<Utc>> {
    if parts.len() < 2 {
        return None;
    }

    let raw = format!("{} {}", parts[0], parts[1]);
    let naive = NaiveDateTime::parse_from_str(&raw, "%m-%d-%y %I:%M%p")
        .or_else(|_| NaiveDateTime::parse_from_str(&raw, "%m-%d-%Y %I:%M%p"))
        .or_else(|_| NaiveDateTime::parse_from_str(&raw, "%m-%d-%y %H:%M"))
        .or_else(|_| NaiveDateTime::parse_from_str(&raw, "%m-%d-%Y %H:%M"))
        .ok()?;

    Some(normalize_ftp_modified(DateTime::<Utc>::from_naive_utc_and_offset(
        naive,
        Utc,
    )))
}

pub async fn test_connection(ep: &FtpEndpoint) -> Result<(), String> {
    // Shown verbatim in the wizard / settings, so translate known failures
    // (FTPS required, bad certificate, wrong credentials…) into Spanish.
    if ep.sftp {
        crate::sftp::connect(ep).await.map_err(|e| humanize_ftp_error(&e))?.close().await;
        return Ok(());
    }
    let mut ftp = open(ep).await.map_err(|e| humanize_ftp_error(&e))?;
    ftp.login(ep.user.as_str(), ep.pass.as_str())
        .await
        .map_err(|e| humanize_ftp_error(&format!("Login failed: {}", clean_ftp_error_redacted(e, &ep.pass))))?;
    ftp.quit().await.ok();
    Ok(())
}

/// The safest way to talk to a server, found by [`detect`].
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Detected {
    pub tls: bool,
    pub tls_accept_invalid_certs: bool,
    pub sftp: bool,
    pub sftp_host_key: String,
    /// The given root, or the user's home when SFTP would start at "/".
    pub root: String,
}

/// Whether the server introduces itself as an SSH one.
async fn speaks_ssh(ep: &FtpEndpoint) -> Result<bool, String> {
    let address = format!("{}:{}", ep.host.trim(), ep.port);
    with_timeout(CONNECT_TIMEOUT, &format!("Connect to {address}"), async {
        let failed = |e: std::io::Error| format!("Cannot connect to {address}: {e}");
        let mut tcp = tokio::net::TcpStream::connect(&address).await.map_err(failed)?;
        let mut hello = [0u8; 4];
        tcp.read_exact(&mut hello).await.map_err(failed)?;
        Ok(&hello == b"SSH-")
    })
    .await
}

/// Finds out how to connect, signing in and listing `root` each time: SFTP if
/// that port speaks SSH, else FTPS, else FTPS with a certificate nobody
/// vouches for, and plain FTP only when the server has no working TLS.
/// `only_sftp`: the user picked SFTP, so an FTP server is an error.
pub async fn detect(ep: &FtpEndpoint, root: &str, only_sftp: bool) -> Result<Detected, String> {
    reject_control_chars("Ruta raíz", root)?;
    let human = |e: String| humanize_ftp_error(&e);
    if speaks_ssh(ep).await.map_err(human)? {
        let (sftp_host_key, root) = crate::sftp::first_contact(ep, root).await.map_err(human)?;
        return Ok(Detected { tls: false, tls_accept_invalid_certs: false, sftp: true, sftp_host_key, root });
    }
    // A known SFTP server that stops speaking it doesn't get the password in clear.
    if only_sftp || !ep.host_key.is_empty() {
        return Err("En ese puerto no hay un servidor SFTP. Suele estar en el 22.".into());
    }
    let mut ep = FtpEndpoint { sftp: false, host_key: String::new(), ..ep.clone() };
    (ep.tls, ep.tls_accept_invalid_certs) = (true, false);
    loop {
        let tried = async {
            let mut ftp = connect(&ep).await?;
            let listed = list_one_dir(&mut ftp, root).await;
            say_goodbye(&mut ftp).await;
            listed
        }
        .await;
        let error = match tried {
            Ok(_) => {
                return Ok(Detected {
                    tls: ep.tls,
                    tls_accept_invalid_certs: ep.tls_accept_invalid_certs,
                    sftp: false,
                    sftp_host_key: String::new(),
                    root: root.to_string(),
                })
            }
            Err(e) => e,
        };
        // Another mode won't fix a wrong password, folder or address.
        let same_anyway = error.starts_with("CWD ")
            || error.starts_with("Cannot connect to")
            || (error.contains("530") && !error.starts_with("FTPS") && !error.starts_with("LIST "));
        if !ep.tls || same_anyway {
            return Err(human(error));
        }
        let bad_certificate = error.to_lowercase().contains("invalid peer certificate");
        if bad_certificate && !ep.tls_accept_invalid_certs {
            ep.tls_accept_invalid_certs = true;
        } else {
            (ep.tls, ep.tls_accept_invalid_certs) = (false, false);
        }
    }
}

/// Delete a single file on the FTP server at `remote_dir/filename`.
pub async fn delete_file(
    ep: &FtpEndpoint,
    remote_dir: &str,
    filename: &str,
) -> Result<(), String> {
    reject_control_chars("Ruta remota", remote_dir)?;
    reject_control_chars("Nombre de archivo", filename)?;
    let full_path = join(remote_dir, filename);
    if ep.sftp {
        return crate::sftp::delete_file(ep, &full_path).await;
    }
    let mut ftp = connect(ep).await?;
    ftp.rm(&full_path)
        .await
        .map_err(|e| format!("DELE {full_path}: {}", clean_ftp_error(e)))?;
    ftp.quit().await.ok();
    Ok(())
}

/// Rename the folder `parent/from` to `parent/to`. Works from inside
/// `parent` with bare names, like [`list_raw_sub`], so accented names reach
/// the server as they are. Refuses when `to` already exists or `from` is gone,
/// instead of letting RNTO merge into or overwrite another folder. Ok without
/// doing anything when `from` is gone and `to` is there: already renamed.
pub async fn rename_dir(
    ep: &FtpEndpoint,
    parent: &str,
    from: &str,
    to: &str,
) -> Result<(), String> {
    reject_control_chars("Ruta remota", parent)?;
    reject_control_chars("Carpeta", from)?;
    reject_control_chars("Carpeta", to)?;
    if ep.sftp {
        return crate::sftp::rename_dir(ep, parent, from, to).await;
    }
    let mut ftp = connect(ep).await?;
    ftp.cwd(parent).await.map_err(|e| format!("CWD {parent}: {e}"))?;
    let names = crate::commands::parse_dir_names(
        ftp.list(None).await.map_err(|e| e.to_string())?,
    );
    match rename_needed(&names, parent, from, to) {
        Ok(true) => {}
        other => {
            ftp.quit().await.ok();
            return other.map(|_| ());
        }
    }
    ftp.rename(from, to)
        .await
        .map_err(|e| format!("No se pudo renombrar «{from}»: {}", clean_ftp_error(e)))?;
    ftp.quit().await.ok();
    Ok(())
}

/// Whether the folder `from` still has to become `to`, given the folders there
/// are in `parent`. False: a retry after the first try went through.
pub(crate) fn rename_needed(names: &[String], parent: &str, from: &str, to: &str) -> Result<bool, String> {
    let has = |wanted: &str| names.iter().any(|n| n == wanted);
    match (has(from), has(to)) {
        (false, true) => Ok(false),
        (false, false) => Err(format!("La carpeta «{from}» ya no está en {parent}.")),
        (true, true) => Err(format!("Ya existe una carpeta «{to}» en {parent}.")),
        (true, false) => Ok(true),
    }
}

pub async fn list_raw(
    ep: &FtpEndpoint,
    path: &str,
) -> Result<Vec<String>, String> {
    reject_control_chars("Ruta remota", path)?;
    if ep.sftp {
        return crate::sftp::list_raw(ep, path).await;
    }
    let mut ftp = connect(ep).await?;
    ftp.cwd(path).await.map_err(|e| format!("CWD {path}: {e}"))?;
    let entries = ftp.list(None).await.map_err(|e| e.to_string())?;
    ftp.quit().await.ok();
    Ok(entries)
}

/// List a subdirectory relative to a parent path without CWD-ing into the
/// subdirectory. This avoids FTP CWD failures when the subdir name contains
/// non-ASCII characters that may be mangled by the UTF-8 conversion of the
/// LIST response (e.g. Latin-1 "Temporadas en emisión" ó → replacement char).
///
/// Strategy: CWD to `parent_path` (parent is usually ASCII-safe), then send
/// `LIST subdir` as a relative path argument so the server uses its native
/// path without us re-encoding the accented characters.
pub async fn list_raw_sub(
    ep: &FtpEndpoint,
    parent_path: &str,
    subdir: &str,
) -> Result<Vec<String>, String> {
    reject_control_chars("Ruta remota", parent_path)?;
    reject_control_chars("Subcarpeta", subdir)?;
    if ep.sftp {
        return crate::sftp::list_raw(ep, &join(parent_path, subdir)).await;
    }
    let mut ftp = connect(ep).await?;
    ftp.cwd(parent_path).await.map_err(|e| format!("CWD {parent_path}: {e}"))?;
    // Pass subdir as the LIST argument — avoids a second CWD with a potentially
    // broken UTF-8 string derived from a Latin-1 FTP response.
    let entries = ftp.list(Some(subdir)).await.map_err(|e| e.to_string())?;
    ftp.quit().await.ok();
    Ok(entries)
}

/// Crawl `root` using a pool of N concurrent FTP connections draining a shared
/// work queue (breadth-first parallel scan).
///
/// Unlike the old approach (one connection per top-level branch, sequential
/// within), every discovered sub-directory is pushed back to the shared queue,
/// so all N workers stay busy at every depth level.  This gives an O(N× depth)
/// speed-up on wide server libraries.
/// Result of a full FTP crawl. `failed_dirs` lists the directories whose
/// listing failed (even after a reconnect) or that no worker could reach:
/// their contents are unknown, so callers must not treat media under them
/// as deleted from the server.
#[derive(Debug, Default)]
pub struct FtpCrawl {
    pub files: Vec<FtpFile>,
    pub failed_dirs: Vec<String>,
}

/// `stamp` is taken before `ep` is loaded from the settings: the crawl stops with [`FTP_CONFIG_CHANGED_ERROR`] once
/// the settings change.
pub async fn list_files(
    ep: &FtpEndpoint,
    root: &str,
    stamp: ConfigStamp,
    on_log: Arc<dyn Fn(String) + Send + Sync>,
) -> Result<FtpCrawl, String> {
    const MAX_WORKERS: usize = 8;
    reject_control_chars("Ruta raíz", root)?;

    // Seed: one shallow scan of root to populate the initial queue.
    on_log(format!("Connected — discovering root entries in {root}"));
    if !stamp.is_current() {
        return Err(FTP_CONFIG_CHANGED_ERROR.to_string());
    }
    let mut first = Lister::open(ep).await?;
    let (top_dirs, root_files) = first.list_dir(root).await?;
    first.close().await;

    on_log(format!(
        "Found {} top-level entries — launching {} workers",
        top_dirs.len(),
        MAX_WORKERS,
    ));

    // Shared state across workers.
    let queue: Arc<tokio::sync::Mutex<std::collections::VecDeque<String>>> =
        Arc::new(tokio::sync::Mutex::new(top_dirs.into()));
    let all_files: Arc<tokio::sync::Mutex<Vec<FtpFile>>> =
        Arc::new(tokio::sync::Mutex::new(root_files));
    let failed_dirs: Arc<tokio::sync::Mutex<Vec<String>>> =
        Arc::new(tokio::sync::Mutex::new(Vec::new()));
    // Number of workers currently holding an item from the queue.
    // When queue is empty AND busy == 0, the crawl is complete.
    let busy = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    // Wakes idle workers when new directories are queued or a busy worker
    // finishes (instead of polling the queue every few milliseconds).
    let wake = Arc::new(tokio::sync::Notify::new());
    // Set by the first worker that sees the FTP settings change.
    let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));

    let mut handles = vec![];

    for _ in 0..MAX_WORKERS {
        let queue = queue.clone();
        let all_files = all_files.clone();
        let failed_dirs = failed_dirs.clone();
        let busy = busy.clone();
        let wake = wake.clone();
        let cancelled = cancelled.clone();
        let log = on_log.clone();
        let ep = ep.clone();

        handles.push(tokio::spawn(async move {
            // Each worker opens and reuses its own FTP connection.
            let mut server = match Lister::open(&ep).await {
                Ok(s) => s,
                Err(e) => {
                    log(format!("⚠ Worker failed to connect: {e}"));
                    return;
                }
            };

            loop {
                // Register for a wake-up *before* inspecting the queue so a
                // notify that lands in between is not lost.
                let notified = wake.notified();
                tokio::pin!(notified);
                notified.as_mut().enable();

                // The FTP settings changed: stop listing the old server.
                if !stamp.is_current() {
                    cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
                    wake.notify_waiters();
                    break;
                }

                // Pop a directory from the queue, incrementing busy *before*
                // releasing the lock so the "done" check is race-free.
                let dir = {
                    let mut q = queue.lock().await;
                    let item = q.pop_front();
                    if item.is_some() {
                        busy.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    }
                    item
                };

                let dir = match dir {
                    Some(d) => d,
                    None => {
                        // Queue is empty. If no other worker is busy, all
                        // directories have been processed — we're done.
                        if busy.load(std::sync::atomic::Ordering::SeqCst) == 0 {
                            wake.notify_waiters();
                            break;
                        }
                        // Another worker is still active and may push more dirs.
                        notified.await;
                        continue;
                    }
                };

                // CWD + LIST this directory. If the control connection died
                // (server idle timeout, network blip), reconnect once and
                // retry: otherwise every later directory this worker pops
                // would fail too and its media would be missing from the scan.
                let mut listed = server.list_dir(&dir).await;
                if let Err(e) = &listed {
                    if is_transient_ftp_error(e) {
                        match Lister::open(&ep).await {
                            Ok(fresh) => {
                                log(format!("↻ Reconnected after: {e}"));
                                server = fresh;
                                listed = server.list_dir(&dir).await;
                            }
                            Err(ce) => log(format!("⚠ Reconnect failed: {ce}")),
                        }
                    }
                }

                match listed {
                    Ok((sub_dirs, mut files)) => {
                        server.fill_dates(&mut files).await;

                        if !files.is_empty() {
                            log(format!("🎬 {} file(s) in {}", files.len(), dir));
                        }

                        // Push subdirectories back to the shared queue.
                        if !sub_dirs.is_empty() {
                            let mut q = queue.lock().await;
                            for d in sub_dirs {
                                q.push_back(d);
                            }
                        }

                        all_files.lock().await.extend(files);
                    }
                    Err(e) => {
                        log(format!("⚠ {e}"));
                        failed_dirs.lock().await.push(dir);
                    }
                }

                busy.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                wake.notify_waiters();
            }

            server.close().await;
        }));
    }

    for handle in handles {
        handle.await.ok();
    }

    if cancelled.load(std::sync::atomic::Ordering::SeqCst) || !stamp.is_current() {
        return Err(FTP_CONFIG_CHANGED_ERROR.to_string());
    }

    let result = Arc::try_unwrap(all_files)
        .map_err(|_| "Internal error: Arc still shared after crawl".to_string())?
        .into_inner();
    let mut failed = Arc::try_unwrap(failed_dirs)
        .map_err(|_| "Internal error: Arc still shared after crawl".to_string())?
        .into_inner();
    // Directories still queued were never listed (e.g. every worker failed
    // to connect because the server caps simultaneous logins).
    failed.extend(queue.lock().await.drain(..));

    if result.is_empty() {
        if !failed.is_empty() {
            return Err(format!(
                "No se pudo listar {} carpeta(s) del FTP; revisa la conexión e inténtalo de nuevo.",
                failed.len()
            ));
        }
        return Err("FTP crawl returned 0 media files. Check your Root Path setting.".into());
    }

    if failed.is_empty() {
        on_log(format!("Crawl complete — {} media files found", result.len()));
    } else {
        on_log(format!(
            "⚠ Crawl incomplete — {} media files found, {} folder(s) could not be listed",
            result.len(),
            failed.len()
        ));
    }
    Ok(FtpCrawl { files: result, failed_dirs: failed })
}

/// What a crawl worker talks to: an FTP/FTPS connection or an SFTP one.
enum Lister {
    Ftp(Box<FtpConn>),
    Sftp(Box<crate::sftp::Conn>),
}

impl Lister {
    async fn open(ep: &FtpEndpoint) -> Result<Self, String> {
        Ok(if ep.sftp {
            Self::Sftp(Box::new(crate::sftp::connect(ep).await?))
        } else {
            Self::Ftp(Box::new(connect(ep).await?))
        })
    }

    /// (subdirectories, media files) of `path`.
    async fn list_dir(&mut self, path: &str) -> Result<(Vec<String>, Vec<FtpFile>), String> {
        match self {
            Self::Ftp(ftp) => list_one_dir(ftp, path).await,
            Self::Sftp(conn) => conn.list_dir(path).await,
        }
    }

    /// MDTM fallback for files whose date LIST couldn't parse. The connection
    /// is still CWD'd in the folder just listed, so the bare filename works.
    async fn fill_dates(&mut self, files: &mut [FtpFile]) {
        let Self::Ftp(ftp) = self else { return };
        for file in files.iter_mut().filter(|f| f.modified_at.is_none()) {
            if let Ok(Ok(civil)) = tokio::time::timeout(COMMAND_TIMEOUT, ftp.mdtm(&file.filename)).await {
                if let Some(dt) = civil_to_utc(civil) {
                    file.modified_at = Some(normalize_ftp_modified(dt).to_rfc3339());
                }
            }
        }
    }

    async fn close(self) {
        match self {
            Self::Ftp(mut ftp) => {
                let _ = tokio::time::timeout(CONNECT_TIMEOUT, ftp.quit()).await;
            }
            Self::Sftp(conn) => conn.close().await,
        }
    }
}

/// CWD into `path` then LIST it, returning (subdirectories, media files).
async fn list_one_dir(
    ftp: &mut FtpConn,
    path: &str,
) -> Result<(Vec<String>, Vec<FtpFile>), String> {
    let raw = with_timeout(COMMAND_TIMEOUT, &format!("LIST in {path}"), async {
        ftp.cwd(path).await.map_err(|e| format!("CWD {path}: {e}"))?;
        ftp.list(None).await.map_err(|e| format!("LIST in {path}: {e}"))
    })
    .await?;
    Ok(parse_entries(&raw, path))
}

/// Downloads `remote_path` to `local_path`.
///
/// The data goes to `<local_path>.part` and is renamed to `local_path` only
/// after the received size matches the server's, so an interrupted or short
/// transfer never sits under the final name (where it would look finished).
/// A `.part` left by an earlier attempt is resumed.
///
/// A file already at `local_path` with the server's size counts as done,
/// unless `replace_existing` is set. One with any other size is broken and is
/// replaced. Either way the old file stays until the new copy is complete.
///
/// `known_size` is the size the server gave on an earlier attempt (0 if none):
/// if the file has changed since, the partial one is thrown away instead of
/// glued to a different file.
///
/// `on_progress(bytes_done, bytes_total)` returns `false` to stop (error
/// `"Cancelled"`). The `.part` stays: the caller deletes it or resumes later.
/// While the server is silent it is called about once a second with the same
/// numbers.
pub async fn download_file(
    ep: &FtpEndpoint,
    remote_path: &str,
    local_path: &str,
    replace_existing: bool,
    known_size: u64,
    on_progress: impl Fn(u64, u64) -> bool,
) -> Result<(), String> {
    reject_control_chars("Ruta remota", remote_path)?;
    if ep.sftp {
        return crate::sftp::download_file(ep, remote_path, local_path, replace_existing, known_size, on_progress).await;
    }
    let mut ftp = connect(ep).await?;
    let size = with_timeout(COMMAND_TIMEOUT, "SIZE", async {
        ftp.transfer_type(FileType::Binary)
            .await
            .map_err(|e| e.to_string())?;
        Ok(ftp.size(remote_path).await.unwrap_or(0) as u64)
    })
    .await?;
    let part_path = crate::downloads::partial_path(local_path);

    let plan = plan_download(&part_path, local_path, size, replace_existing, known_size, &on_progress).await;
    let Some(existing_size) = plan? else {
        say_goodbye(&mut ftp).await;
        return Ok(());
    };

    if existing_size > 0 {
        // A server that doesn't answer keeps the partial file; one that
        // refuses to resume doesn't.
        let resumed = with_timeout(COMMAND_TIMEOUT, "REST", async {
            Ok(ftp.resume_transfer(existing_size as usize).await)
        })
        .await?;
        if resumed.is_err() {
            tokio::fs::remove_file(&part_path).await.ok();
            return Err(format!("{DOWNLOAD_NO_RESUME} and partial file was removed. Download will restart on retry."));
        }
    }

    let mut reader = with_timeout(COMMAND_TIMEOUT, "RETR", async {
        ftp.retr_as_stream(remote_path).await.map_err(|e| e.to_string())
    })
    .await?;
    let got = receive(&mut reader, &part_path, existing_size, size, |e| e.to_string(), &on_progress).await?;

    // Close the data channel and read the 226 reply. A dropped stream defers
    // that reply; quit() consumes it.
    let finish_err = if got.cancelled || !got.closed {
        drop(reader);
        None
    } else {
        with_timeout(DOWNLOAD_FINISH_TIMEOUT, "226", async {
            reader.finish().await.map_err(clean_ftp_error)
        })
        .await
        .err()
    };
    say_goodbye(&mut ftp).await;
    finish_download(got, finish_err, size, &part_path, local_path).await
}

/// Decides how to fetch a file of `size` bytes (0 = the server didn't say):
/// the offset to start from, or `None` when there is nothing left to download
/// (already reported and in place). See [`download_file`].
pub(crate) async fn plan_download(
    part_path: &str,
    local_path: &str,
    size: u64,
    replace_existing: bool,
    known_size: u64,
    on_progress: &impl Fn(u64, u64) -> bool,
) -> Result<Option<u64>, String> {
    if !replace_existing {
        let final_size = tokio::fs::metadata(local_path).await.map(|m| m.len()).ok();
        let already_complete = match final_size {
            Some(len) if size > 0 => len == size,
            // No SIZE reply: nothing to compare with, keep what is there.
            Some(len) => len > 0,
            None => false,
        };
        if already_complete {
            on_progress(size, size);
            return Ok(None);
        }
    }

    let existing_size = tokio::fs::metadata(part_path).await.map(|meta| meta.len()).unwrap_or(0);
    // Everything had arrived but the app closed before giving the file its
    // name: nothing left to download.
    let changed = known_size > 0 && size > 0 && known_size != size;
    if !changed && size > 0 && existing_size == size {
        on_progress(size, size);
        save_finished(part_path, local_path).await?;
        return Ok(None);
    }
    // The leftover can't be a prefix of this file: start over.
    if existing_size > 0 && (changed || (size > 0 && existing_size >= size)) {
        tokio::fs::remove_file(part_path).await.ok();
        return Ok(Some(0));
    }
    Ok(Some(existing_size))
}

/// How the data of a download ended.
pub(crate) struct Received {
    downloaded: u64,
    cancelled: bool,
    /// False when every byte arrived but the server left the channel open.
    closed: bool,
    flushed: std::io::Result<()>,
}

/// Copies `reader` to the `.part` file from `existing_size` on, until it ends,
/// `on_progress` says stop or the server goes silent.
pub(crate) async fn receive<R: tokio::io::AsyncRead + Unpin>(
    reader: &mut R,
    part_path: &str,
    existing_size: u64,
    size: u64,
    describe: fn(std::io::Error) -> String,
    on_progress: &impl Fn(u64, u64) -> bool,
) -> Result<Received, String> {
    let mut file = if existing_size > 0 {
        tokio::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(part_path)
            .await
            .map_err(|e| e.to_string())?
    } else {
        tokio::fs::File::create(part_path)
            .await
            .map_err(|e| e.to_string())?
    };
    let mut downloaded = existing_size;
    let mut buf = vec![0u8; 65536];
    let mut cancelled = false;
    // False when every byte arrived but the server left the channel open.
    let mut closed = true;
    let mut last_data = std::time::Instant::now();

    if downloaded > 0 && !on_progress(downloaded, size) {
        cancelled = true;
    }

    while !cancelled {
        let n = match tokio::time::timeout(CANCEL_POLL, reader.read(&mut buf)).await {
            Ok(read) => read.map_err(describe)?,
            Err(_) => {
                let silence = last_data.elapsed();
                if !on_progress(downloaded, size) {
                    cancelled = true;
                } else if size > 0 && downloaded >= size {
                    if silence >= DOWNLOAD_FINISH_TIMEOUT {
                        closed = false;
                        break;
                    }
                } else if silence >= DOWNLOAD_IDLE_TIMEOUT {
                    file.flush().await.ok();
                    return Err(format!(
                        "{DOWNLOAD_SILENT} durante {} s. Al reanudar sigue por donde iba.",
                        DOWNLOAD_IDLE_TIMEOUT.as_secs()
                    ));
                }
                continue;
            }
        };
        if n == 0 {
            break;
        }
        last_data = std::time::Instant::now();
        if let Err(e) = file.write_all(&buf[..n]).await {
            drop(file);
            tokio::fs::remove_file(part_path).await.ok();
            return Err(format!("Write error: {e}"));
        }
        downloaded += n as u64;
        if !on_progress(downloaded, size) {
            cancelled = true;
            break;
        }
    }
    let flushed = file.flush().await;
    drop(file);
    Ok(Received { downloaded, cancelled, closed, flushed })
}

/// Checks what [`receive`] left in the `.part` and gives it its final name.
pub(crate) async fn finish_download(
    got: Received,
    finish_err: Option<String>,
    size: u64,
    part_path: &str,
    local_path: &str,
) -> Result<(), String> {
    let Received { downloaded, cancelled, flushed, .. } = got;
    if cancelled {
        return Err("Cancelled".to_string());
    }
    if let Err(e) = flushed {
        tokio::fs::remove_file(part_path).await.ok();
        return Err(format!("Write error: {e}"));
    }

    // Without a SIZE reply the server's completion code is the only signal.
    if size == 0 {
        if let Some(e) = finish_err {
            return Err(format!("Download failed: {e}"));
        }
    }

    // What is on disk must be exactly what the server has. Fewer bytes means
    // the stream ended early; more means the file was resumed onto data that
    // wasn't a prefix of it. Either way the file is unusable.
    let on_disk = tokio::fs::metadata(part_path)
        .await
        .map(|meta| meta.len())
        .unwrap_or(0);
    if let Some(problem) = size_problem(size, downloaded, on_disk) {
        // Cut short but sound so far: a retry goes on from here.
        if downloaded < size && on_disk == downloaded {
            return Err(problem);
        }
        tokio::fs::remove_file(part_path).await.ok();
        return Err(problem);
    }

    save_finished(part_path, local_path).await
}

/// QUIT, without waiting long for a server that no longer answers.
async fn say_goodbye(ftp: &mut FtpConn) {
    tokio::time::timeout(DOWNLOAD_FINISH_TIMEOUT, ftp.quit()).await.ok();
}

/// Gives a complete `.part` its final name.
async fn save_finished(part_path: &str, local_path: &str) -> Result<(), String> {
    tokio::fs::rename(part_path, local_path)
        .await
        .map_err(|e| format!("No se pudo guardar el archivo descargado: {e}"))
}

/// Checks a finished transfer: `expected` is the server's SIZE (0 when the
/// server didn't say), `received` the bytes counted, `on_disk` the file's
/// length. Returns the error to show when they don't agree.
fn size_problem(expected: u64, received: u64, on_disk: u64) -> Option<String> {
    if expected > 0 && received < expected {
        return Some(format!(
            "{DOWNLOAD_INCOMPLETE}: llegaron {received} de {expected} bytes. Al reanudar sigue por donde iba."
        ));
    }
    if expected > 0 && on_disk != expected {
        return Some(format!(
            "El archivo descargado no cuadra con el del servidor ({on_disk} de {expected} bytes). Se ha descartado; vuelve a intentarlo."
        ));
    }
    if expected == 0 && on_disk != received {
        return Some(format!(
            "El archivo descargado no cuadra ({on_disk} bytes en disco, {received} recibidos). Se ha descartado; vuelve a intentarlo."
        ));
    }
    None
}

/// What an upload's progress callback tells `upload_file` to do next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UploadControl {
    Continue,
    /// Stop and delete the partial remote file.
    Cancel,
    /// Stop and keep the partial remote file to resume later.
    Pause,
}

/// Bytes `upload_file` writes per step (and per progress report).
pub(crate) const UPLOAD_CHUNK: usize = 2 * 1024 * 1024;

/// Error `upload_file` returns when it stopped for `UploadControl::Pause`.
pub const UPLOAD_PAUSED: &str = "Paused";

/// Upload a local file to the FTP server at `remote_dir/filename`.
///
/// `remote_dir` is created recursively if it does not exist.
/// `on_progress(bytes_done, bytes_total)` is called periodically and says
/// whether to go on: `Cancel` stops and removes the partial remote file
/// (error `"Cancelled"`), `Pause` stops and keeps it so a later call can
/// resume (error [`UPLOAD_PAUSED`]).
///
/// `resume_hint` is how many bytes an earlier attempt of the *same* job sent.
/// When it is non-zero and the remote file holds a prefix no longer than that
/// (servers may persist slightly less than was sent), the upload continues
/// from the remote size instead of starting over: `APPE`, or `REST` + `STOR`
/// on servers without `APPE`, or from zero if neither works. The hint guards
/// against appending to an unrelated file that merely shares the name;
/// `u64::MAX` trusts any prefix (an upload of ours the app quit during).
/// After the transfer the remote SIZE is compared with the local size.
pub async fn upload_file(
    ep: &FtpEndpoint,
    remote_dir: &str,
    filename: &str,
    local_path: &str,
    resume_hint: u64,
    on_progress: impl Fn(u64, u64) -> UploadControl,
) -> Result<(), String> {
    reject_control_chars("Ruta remota", remote_dir)?;
    reject_control_chars("Nombre de archivo", filename)?;
    if ep.sftp {
        return crate::sftp::upload_file(ep, remote_dir, filename, local_path, resume_hint, on_progress).await;
    }
    let file_size = tokio::fs::metadata(local_path)
        .await
        .map(|m| m.len())
        .unwrap_or(0);

    let mut ftp = connect(ep).await?;
    ftp.transfer_type(FileType::Binary).await.map_err(|e| clean_ftp_error(e))?;

    // Ensure remote directory exists (create each segment, ignore "already exists").
    ensure_remote_dir(&mut ftp, remote_dir).await?;

    // CWD into the target dir.
    ftp.cwd(remote_dir).await.map_err(|e| format!("CWD {remote_dir}: {}", clean_ftp_error(e)))?;

    // Open local file.
    let mut local_file = tokio::fs::File::open(local_path)
        .await
        .map_err(|e| format!("Cannot open local file: {e}"))?;

    let remote_full = format!("{}/{}", remote_dir.trim_end_matches('/'), filename);

    // Resume a previous attempt of this job when the server kept its prefix.
    let resume_from: u64 = if resume_hint > 0 {
        match ftp.size(filename).await {
            // A write can be cut mid-chunk after the server stored part of
            // it, so the server may hold up to one chunk more than the last
            // progress report the hint comes from.
            Ok(remote) => resume_offset(remote as u64, resume_hint.saturating_add(UPLOAD_CHUNK as u64), file_size),
            Err(_) => 0,
        }
    } else {
        0
    };
    if resume_from > 0 {
        use tokio::io::AsyncSeekExt;
        local_file
            .seek(std::io::SeekFrom::Start(resume_from))
            .await
            .map_err(|e| format!("Read error: {e}"))?;
    }

    // Open FTP data stream for writing — progress is reported as bytes are
    // actually written to the socket, so 100% only fires when the transfer is done.
    let mut resume_from = resume_from;
    let open = if resume_from > 0 {
        match ftp.append_with_stream(filename).await {
            Ok(stream) => Ok(stream),
            Err(appe_err) => {
                // No APPE: try REST + STOR, which writes from the offset.
                eprintln!("[upload] APPE refused for {remote_full} ({}), trying REST", clean_ftp_error(appe_err));
                ftp.resume_transfer(resume_from as usize).await.ok();
                match ftp.put_with_stream(filename).await {
                    Ok(stream) => Ok(stream),
                    Err(rest_err) => {
                        // Neither: start over from the first byte.
                        eprintln!("[upload] REST refused for {remote_full} ({}), starting over", clean_ftp_error(rest_err));
                        use tokio::io::AsyncSeekExt;
                        local_file
                            .seek(std::io::SeekFrom::Start(0))
                            .await
                            .map_err(|e| format!("Read error: {e}"))?;
                        resume_from = 0;
                        ftp.put_with_stream(filename).await
                    }
                }
            }
        }
    } else {
        ftp.put_with_stream(filename).await
    };
    let mut data_stream = open
        .map_err(|e| format!("Cannot start upload for {remote_full}: {}", clean_ftp_error(e)))?;

    // Disable Nagle's algorithm so each chunk goes out immediately without
    // waiting to coalesce with the next write.
    data_stream.get_ref().get_ref().set_nodelay(true).ok();
    // Keepalive on the data stream — long uploads of large files can otherwise
    // exceed the server's idle timeout on the data channel.
    apply_keepalive(data_stream.get_ref().get_ref());

    let stop = send(&mut data_stream, local_file, resume_from, file_size, &remote_full, |e| e.to_string(), &on_progress).await?;

    match stop {
        UploadControl::Continue => {}
        UploadControl::Pause => {
            // Keep the partial file: resuming appends to it.
            ftp.abort(data_stream).await.ok();
            ftp.quit().await.ok();
            return Err(UPLOAD_PAUSED.to_string());
        }
        UploadControl::Cancel => {
            ftp.abort(data_stream).await.ok();
            // Don't leave a truncated file behind: the indexer would list it as a
            // real (broken) release. Best effort — the control channel may be gone.
            ftp.rm(filename).await.ok();
            ftp.quit().await.ok();
            return Err("Cancelled".to_string());
        }
    }

    // Flush the data stream and wait for the server's 226 Transfer complete.
    data_stream
        .finish()
        .await
        .map_err(|e| format!("Upload failed for {remote_full}: {}", clean_ftp_error(e)))?;

    // A 226 doesn't prove every byte landed (quota hits and proxies can cut
    // the stream short). Compare sizes when the server supports SIZE.
    if let Ok(remote) = ftp.size(filename).await {
        if file_size > 0 && remote as u64 != file_size {
            ftp.quit().await.ok();
            // No byte counts in the error: the classifiers below look for FTP
            // reply codes ("530", "421"…) as substrings.
            eprintln!("[upload] {remote_full}: server has {remote} of {file_size} bytes");
            return Err("Upload incomplete: remote size does not match".to_string());
        }
    }

    ftp.quit().await.ok();
    Ok(())
}

/// Copies `local_file` to `writer` until its end or until `on_progress` says
/// otherwise, and returns the last thing it said.
pub(crate) async fn send<W: tokio::io::AsyncWrite + Unpin>(
    writer: &mut W,
    local_file: tokio::fs::File,
    resume_from: u64,
    file_size: u64,
    remote_full: &str,
    describe: fn(std::io::Error) -> String,
    on_progress: &impl Fn(u64, u64) -> UploadControl,
) -> Result<UploadControl, String> {
    // Double-buffer: while writing chunk N to the socket, read chunk N+1 from
    // disk in parallel.  This keeps both I/O paths busy and avoids idle time.
    const CHUNK: usize = UPLOAD_CHUNK;
    let mut buf_a = vec![0u8; CHUNK];
    let mut buf_b = vec![0u8; CHUNK];
    let mut reader = local_file;
    let mut uploaded: u64 = resume_from;
    let mut stop = UploadControl::Continue;
    if resume_from > 0 {
        stop = on_progress(uploaded, file_size);
    }

    // Prime the pump — read the first chunk before entering the loop.
    let mut n = if stop != UploadControl::Continue {
        0
    } else {
        reader
            .read(&mut buf_a)
            .await
            .map_err(|e| format!("Read error: {e}"))?
    };

    loop {
        if n == 0 {
            break;
        }

        // Send buf_a to FTP and simultaneously read the next chunk into buf_b.
        let (write_res, read_res) = tokio::join!(
            writer.write_all(&buf_a[..n]),
            reader.read(&mut buf_b)
        );

        write_res.map_err(|e| format!("Write error for {remote_full}: {}", describe(e)))?;
        uploaded += n as u64;

        stop = on_progress(uploaded, file_size);
        if stop != UploadControl::Continue {
            break;
        }

        n = read_res.map_err(|e| format!("Read error: {e}"))?;
        std::mem::swap(&mut buf_a, &mut buf_b);
    }
    Ok(stop)
}

/// Byte offset to resume an upload from, or 0 to start over. Only resumes
/// when the remote file is a strict, non-empty prefix no longer than what
/// this job already sent.
pub(crate) fn resume_offset(remote_size: u64, sent_before: u64, local_size: u64) -> u64 {
    if remote_size > 0 && remote_size <= sent_before && remote_size < local_size {
        remote_size
    } else {
        0
    }
}

/// Recursively ensure that all segments of `path` exist on the FTP server.
/// Ignores "550 directory already exists" type errors (FTP 550 is also returned
/// for other errors, so we attempt MKD and continue regardless).
async fn ensure_remote_dir(ftp: &mut FtpConn, path: &str) -> Result<(), String> {
    let mut current = String::new();
    for segment in path.split('/') {
        if segment.is_empty() {
            current.push('/');
            continue;
        }
        if current.is_empty() || current == "/" {
            current = format!("/{segment}");
        } else {
            current = format!("{current}/{segment}");
        }
        // Try MKD; ignore error (directory may already exist).
        ftp.mkdir(&current).await.ok();
    }
    Ok(())
}

/// What the configured FTP account can actually do in the library root,
/// measured with a throw-away directory and file (see [`probe_permissions`]).
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct FtpPermissions {
    /// Connected and logged in.
    pub connected: bool,
    /// Connection is FTPS (TLS).
    pub tls: bool,
    /// Connection is SFTP.
    #[serde(default)]
    pub sftp: bool,
    /// LIST of the root works.
    pub can_list: bool,
    /// MKD works (needed when an upload targets a new folder).
    pub can_create_dirs: bool,
    /// STOR works — this is what gates the Uploads tab.
    pub can_upload: bool,
    /// RETR works (download). `None` when there was nothing to try it on:
    /// the probe file could not be uploaded and no existing file was found.
    pub can_download: Option<bool>,
    /// DELE works (removing uploaded files). `None` when it could not be
    /// tried because the probe file could not be uploaded.
    pub can_delete: Option<bool>,
    /// Login / connection error, already humanised, when `connected` is false.
    pub error: Option<String>,
    /// RFC 3339 timestamp of the check.
    pub checked_at: String,
}

/// Probe the account's permissions in `root`: LIST, then MKD a temporary
/// `.boxteam-permcheck-<n>` folder, STOR a 16-byte file in it, RETR it back,
/// DELE it and RMD the folder. Everything it creates is removed (best effort).
/// Never fails: problems are reported in the returned struct.
pub async fn probe_permissions(ep: &FtpEndpoint, root: &str) -> FtpPermissions {
    let mut p = FtpPermissions {
        tls: ep.tls && !ep.sftp,
        sftp: ep.sftp,
        checked_at: Utc::now().to_rfc3339(),
        ..Default::default()
    };
    if let Err(e) = reject_control_chars("Ruta raíz", root) {
        p.error = Some(e);
        return p;
    }
    if ep.sftp {
        crate::sftp::probe_permissions(ep, root, &mut p).await;
        return p;
    }
    let mut ftp = match connect(ep).await {
        Ok(f) => f,
        Err(e) => {
            p.error = Some(humanize_ftp_error(&e));
            return p;
        }
    };
    p.connected = true;
    if ftp.transfer_type(FileType::Binary).await.is_err() {
        p.error = Some("El servidor rechazó el modo binario (TYPE I)".into());
    }

    p.can_list = ftp.cwd(root).await.is_ok() && ftp.list(None).await.is_ok();

    let nonce = Utc::now().timestamp_millis();
    let dir = format!("{}/.boxteam-permcheck-{nonce}", root.trim_end_matches('/'));
    p.can_create_dirs = ftp.mkdir(&dir).await.is_ok();
    // If MKD is refused, still try STOR straight into the root: some servers
    // allow uploading files but not creating folders.
    let target_dir = if p.can_create_dirs { dir.clone() } else { root.to_string() };
    let file = format!("{}/.boxteam-permcheck-{nonce}.tmp", target_dir.trim_end_matches('/'));
    const PAYLOAD: &[u8] = b"boxteam permcheck";

    if let Ok(mut up) = ftp.put_with_stream(&file).await {
        let wrote = up.write_all(PAYLOAD).await.is_ok();
        p.can_upload = wrote && up.finish().await.is_ok();
    }
    if p.can_upload {
        if let Ok(mut down) = ftp.retr_as_stream(&file).await {
            let mut buf = Vec::new();
            let read = down.read_to_end(&mut buf).await.is_ok();
            p.can_download = Some(read && down.finish().await.is_ok() && buf == PAYLOAD);
        } else {
            p.can_download = Some(false);
        }
        p.can_delete = Some(ftp.rm(&file).await.is_ok());
    }
    if p.can_create_dirs {
        ftp.rmdir(&dir).await.ok();
    }
    if p.can_download.is_none() && p.can_list {
        // Read-only account: try reading one byte of an existing file, then
        // abort the transfer. Done last because ABOR handling varies.
        p.can_download = probe_existing_download(&mut ftp, root).await;
    }
    ftp.quit().await.ok();
    p
}

/// RETR the first byte of an existing file found by walking down the first
/// subfolder of `root` (at most 6 levels, 15 entries per level). `None` if no
/// file was found to try.
async fn probe_existing_download(ftp: &mut FtpConn, root: &str) -> Option<bool> {
    let mut folder = root.trim_end_matches('/').to_string();
    for _depth in 0..6 {
        let names = ftp.nlst(Some(&folder)).await.ok()?;
        let mut first_sub: Option<String> = None;
        for name in names.iter().take(15) {
            let base = name.rsplit('/').next().unwrap_or(name);
            if base.is_empty() || base == "." || base == ".." {
                continue;
            }
            let path = format!("{folder}/{base}");
            if ftp.size(&path).await.is_err() {
                // Not a file (or SIZE unsupported).
                first_sub.get_or_insert(path);
                continue;
            }
            return Some(match ftp.retr_as_stream(&path).await {
                Ok(mut down) => {
                    let mut byte = [0u8; 1];
                    let ok = down.read(&mut byte).await.is_ok();
                    ftp.abort(down).await.ok();
                    ok
                }
                Err(_) => false,
            });
        }
        folder = first_sub?;
    }
    None
}

/// Whether the account can upload into `root` (STOR). Kept for the
/// `check_ftp_write_permission` command that gates the Uploads tab.
pub async fn check_write_permission(ep: &FtpEndpoint, root: &str) -> Result<bool, String> {
    let p = probe_permissions(ep, root).await;
    match (p.connected, p.error) {
        (false, Some(e)) => Err(e),
        _ => Ok(p.can_upload),
    }
}

#[cfg(test)]
mod control_char_tests {
    use super::*;

    #[test]
    fn humanizes_ftps_errors() {
        assert!(humanize_ftp_error("Login failed: Invalid response: [530] 530 Non-anonymous sessions must use encryption.").contains("exige FTPS"));
        assert!(humanize_ftp_error("FTPS (AUTH TLS) failed: Secure error: invalid peer certificate: UnknownIssuer").contains("autofirmado"));
        assert!(humanize_ftp_error("FTPS (AUTH TLS) failed: Invalid response: [530] 530 Please login with USER and PASS.").contains("no admite FTPS"));
        assert!(humanize_ftp_error("Login failed: [530] Login incorrect.").contains("Credenciales"));
    }

    #[test]
    fn finished_download_size_must_match_the_server() {
        assert_eq!(size_problem(100, 100, 100), None);
        assert!(size_problem(100, 60, 60).unwrap().contains("60 de 100"));
        // Resumed onto a leftover that wasn't a prefix: more on disk than the server has.
        assert!(size_problem(100, 100, 140).unwrap().contains("140 de 100"));
        // Server gave no SIZE: disk must at least hold what we received.
        assert_eq!(size_problem(0, 50, 50), None);
        assert!(size_problem(0, 50, 20).is_some());
    }

    #[test]
    fn resume_offset_only_for_our_own_prefix() {
        // Previous attempt sent 600 bytes, server kept 512 → resume at 512.
        assert_eq!(resume_offset(512, 600, 1000), 512);
        // Remote is bigger than what we sent → someone else's file: restart.
        assert_eq!(resume_offset(800, 600, 1000), 0);
        // Nothing sent before / nothing on the server / already complete.
        assert_eq!(resume_offset(512, 0, 1000), 0);
        assert_eq!(resume_offset(0, 600, 1000), 0);
        assert_eq!(resume_offset(1000, 1000, 1000), 0);
        // The app quit mid-upload (hint u64::MAX): any proper prefix is ours.
        assert_eq!(resume_offset(800, u64::MAX, 1000), 800);
        assert_eq!(resume_offset(1000, u64::MAX, 1000), 0);
    }

    #[test]
    fn classifies_upload_errors() {
        assert!(is_transient_ftp_error("Upload incomplete: remote size does not match"));
        assert!(humanize_ftp_error("Upload failed: [452] Insufficient storage space").contains("espacio"));
        assert!(humanize_ftp_error("[553] Could not create file.").contains("nombre"));
        assert!(!is_transient_ftp_error("[530] Login incorrect"));
    }

    #[test]
    fn rejects_crlf_and_nul() {
        assert!(reject_control_chars("x", "/media/Películas").is_ok());
        assert!(reject_control_chars("x", "a\r\nDELE b").is_err());
        assert!(reject_control_chars("x", "a\nb").is_err());
        assert!(reject_control_chars("x", "a\0b").is_err());
    }

    #[test]
    fn listing_skips_names_with_control_chars() {
        let raw = vec![
            "-rw-r--r-- 1 u g 100 Jan 01 2024 ok.mkv".to_string(),
            "-rw-r--r-- 1 u g 100 Jan 01 2024 bad\0.mkv".to_string(),
        ];
        let (_, files) = parse_entries(&raw, "/m");
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].filename, "ok.mkv");
    }

    #[tokio::test]
    async fn slow_ftp_command_times_out_as_a_retryable_error() {
        let result: Result<(), String> = with_timeout(
            std::time::Duration::from_millis(20),
            "LIST in /Peliculas",
            async {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                Ok(())
            },
        )
        .await;
        let err = result.expect_err("must time out");
        assert!(err.starts_with("LIST in /Peliculas: timed out"), "{err}");
        assert!(is_transient_ftp_error(&err));
    }

    #[tokio::test]
    async fn crawl_started_with_old_ftp_settings_stops_before_connecting() {
        // Another account's change doesn't matter to this crawl.
        let stale = ConfigStamp::now(901);
        bump_ftp_config_generation(902);
        assert!(stale.is_current());
        bump_ftp_config_generation(901);
        // Port 9 on a reserved test address: reaching connect() would hang
        // or fail with a different error.
        let ep = FtpEndpoint {
            host: "192.0.2.1".into(),
            port: 9,
            user: "u".into(),
            pass: "p".into(),
            tls: false,
            tls_accept_invalid_certs: false,
            sftp: false,
            host_key: String::new(),
        };
        let noop: Arc<dyn Fn(String) + Send + Sync> = Arc::new(|_| {});
        let err = list_files(&ep, "/", stale, noop).await.expect_err("must stop");
        assert_eq!(err, FTP_CONFIG_CHANGED_ERROR);
    }
}

/// `download_file` against a small in-process FTP server: what ends up on
/// disk for fresh, repeated, resumed and cut-short downloads.
#[cfg(test)]
mod download_file_tests {
    use super::{download_file, FtpEndpoint};
    use std::sync::Arc;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    /// Serves one file. `send_only` cuts the data stream short (the server
    /// still reports success), like a connection that drops mid-transfer.
    #[derive(Clone)]
    struct FakeFile {
        content: Arc<Vec<u8>>,
        send_only: Option<usize>,
        hang: Option<Hang>,
    }

    /// Where the server goes silent, connections still open.
    #[derive(Clone, Copy, PartialEq)]
    enum Hang {
        /// Every byte sent, data channel never closed.
        BeforeClose,
        /// Data channel closed, "226 done" never sent.
        BeforeReply,
        /// After this many bytes.
        MidFile(usize),
    }

    async fn serve(file: FakeFile) -> FtpEndpoint {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(control_session(socket, file.clone()));
            }
        });
        FtpEndpoint {
            host: "127.0.0.1".into(),
            port,
            user: "user".into(),
            pass: "pass".into(),
            tls: false,
            tls_accept_invalid_certs: false,
            sftp: false,
            host_key: String::new(),
        }
    }

    async fn control_session(socket: tokio::net::TcpStream, file: FakeFile) {
        let (read, mut write) = socket.into_split();
        let mut lines = BufReader::new(read).lines();
        write.write_all(b"220 fake\r\n").await.ok();
        let mut data: Option<TcpListener> = None;
        let mut offset = 0usize;
        while let Ok(Some(line)) = lines.next_line().await {
            let (cmd, arg) = line.split_once(' ').unwrap_or((line.as_str(), ""));
            let reply = match cmd.to_ascii_uppercase().as_str() {
                "USER" => "331 password\r\n".to_string(),
                "PASS" => "230 ok\r\n".to_string(),
                "TYPE" => "200 ok\r\n".to_string(),
                "SIZE" => format!("213 {}\r\n", file.content.len()),
                "REST" => {
                    offset = arg.trim().parse().unwrap_or(0);
                    "350 restarting\r\n".to_string()
                }
                "PASV" => {
                    let l = TcpListener::bind("127.0.0.1:0").await.expect("data bind");
                    let p = l.local_addr().unwrap().port();
                    data = Some(l);
                    format!("227 Entering Passive Mode (127,0,0,1,{},{})\r\n", p / 256, p % 256)
                }
                "RETR" => {
                    let Some(l) = data.take() else { break };
                    write.write_all(b"150 sending\r\n").await.ok();
                    let (mut conn, _) = l.accept().await.expect("data accept");
                    let mut end = file.send_only.unwrap_or(file.content.len()).min(file.content.len());
                    if let Some(Hang::MidFile(n)) = file.hang {
                        end = end.min(n);
                    }
                    let start = offset.min(end);
                    conn.write_all(&file.content[start..end]).await.ok();
                    if matches!(file.hang, Some(Hang::BeforeClose | Hang::MidFile(_))) {
                        std::future::pending::<()>().await;
                    }
                    conn.shutdown().await.ok();
                    drop(conn);
                    if file.hang == Some(Hang::BeforeReply) {
                        std::future::pending::<()>().await;
                    }
                    offset = 0;
                    "226 done\r\n".to_string()
                }
                "QUIT" => {
                    write.write_all(b"221 bye\r\n").await.ok();
                    break;
                }
                _ => "502 not implemented\r\n".to_string(),
            };
            write.write_all(reply.as_bytes()).await.ok();
        }
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("boxteam-ftp-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn episode() -> Vec<u8> {
        (0..200_000u32).map(|i| (i % 251) as u8).collect()
    }

    fn file(content: Vec<u8>) -> FakeFile {
        FakeFile { content: Arc::new(content), send_only: None, hang: None }
    }

    #[tokio::test]
    async fn fresh_download_is_renamed_only_when_complete() {
        let dir = scratch("fresh");
        let local = dir.join("Show S01E01.mkv");
        let local_s = local.to_string_lossy().to_string();
        let ep = serve(file(episode())).await;
        download_file(&ep, "/Show S01E01.mkv", &local_s, false, 0, |_, _| true).await.expect("download");
        assert_eq!(std::fs::read(&local).unwrap(), episode());
        assert!(!std::path::Path::new(&format!("{local_s}.part")).exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn corrupt_copy_of_the_right_size_is_replaced_only_when_asked() {
        let dir = scratch("replace");
        let local = dir.join("Show S01E01.mkv");
        let local_s = local.to_string_lossy().to_string();
        let corrupt = vec![0xEEu8; episode().len()];
        std::fs::write(&local, &corrupt).unwrap();
        let ep = serve(file(episode())).await;

        // Same size as the server: a normal download can't tell, keeps it.
        download_file(&ep, "/Show S01E01.mkv", &local_s, false, 0, |_, _| true).await.expect("skip");
        assert_eq!(std::fs::read(&local).unwrap(), corrupt);

        // "Volver a descargar" fetches it again and replaces it.
        download_file(&ep, "/Show S01E01.mkv", &local_s, true, 0, |_, _| true).await.expect("replace");
        assert_eq!(std::fs::read(&local).unwrap(), episode());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn local_copy_with_the_wrong_size_is_downloaded_again() {
        let dir = scratch("wrongsize");
        let local = dir.join("Show S01E02.mkv");
        let local_s = local.to_string_lossy().to_string();
        std::fs::write(&local, vec![1u8; 1234]).unwrap();
        let ep = serve(file(episode())).await;
        download_file(&ep, "/Show S01E02.mkv", &local_s, false, 0, |_, _| true).await.expect("download");
        assert_eq!(std::fs::read(&local).unwrap(), episode());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn cut_short_transfer_fails_and_keeps_the_old_file() {
        let dir = scratch("short");
        let local = dir.join("Show S01E03.mkv");
        let local_s = local.to_string_lossy().to_string();
        std::fs::write(&local, b"old copy").unwrap();
        let ep = serve(FakeFile { content: Arc::new(episode()), send_only: Some(50_000), hang: None }).await;
        let err = download_file(&ep, "/Show S01E03.mkv", &local_s, true, 0, |_, _| true)
            .await
            .expect_err("short transfer must fail");
        assert!(err.contains("50000 de 200000"), "{err}");
        assert_eq!(std::fs::read(&local).unwrap(), b"old copy", "old file untouched");
        assert_eq!(std::fs::metadata(format!("{local_s}.part")).unwrap().len(), 50_000, "kept to resume");
        assert!(super::is_transient_download_error(&err));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn leftover_partial_file_is_resumed() {
        let dir = scratch("resume");
        let local = dir.join("Show S01E04.mkv");
        let local_s = local.to_string_lossy().to_string();
        let content = episode();
        std::fs::write(format!("{local_s}.part"), &content[..80_000]).unwrap();
        let ep = serve(file(content.clone())).await;
        let first_progress = std::sync::Mutex::new(None);
        download_file(&ep, "/Show S01E04.mkv", &local_s, false, 0, |done, _| {
            first_progress.lock().unwrap().get_or_insert(done);
            true
        })
        .await
        .expect("resume");
        assert_eq!(*first_progress.lock().unwrap(), Some(80_000), "started from the partial file");
        assert_eq!(std::fs::read(&local).unwrap(), content);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Runs a download that must end by itself, whatever the server does.
    async fn must_end(
        ep: &FtpEndpoint,
        local: &str,
        on_progress: impl Fn(u64, u64) -> bool,
    ) -> Result<(), String> {
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            download_file(ep, "/Film.mkv", local, false, 0, on_progress),
        )
        .await
        .expect("the download hung")
    }

    #[tokio::test]
    async fn complete_file_is_saved_when_the_data_channel_never_closes() {
        let dir = scratch("noclose");
        let local = dir.join("Film.mkv");
        let ep = serve(FakeFile { hang: Some(Hang::BeforeClose), ..file(episode()) }).await;
        must_end(&ep, &local.to_string_lossy(), |_, _| true).await.expect("download");
        assert_eq!(std::fs::read(&local).unwrap(), episode());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn complete_file_is_saved_when_the_final_reply_never_comes() {
        let dir = scratch("noreply");
        let local = dir.join("Film.mkv");
        let ep = serve(FakeFile { hang: Some(Hang::BeforeReply), ..file(episode()) }).await;
        must_end(&ep, &local.to_string_lossy(), |_, _| true).await.expect("download");
        assert_eq!(std::fs::read(&local).unwrap(), episode());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn silence_mid_file_is_an_error_and_the_retry_resumes() {
        let dir = scratch("midfile");
        let local = dir.join("Film.mkv");
        let local_s = local.to_string_lossy().to_string();
        let ep = serve(FakeFile { hang: Some(Hang::MidFile(120_000)), ..file(episode()) }).await;
        must_end(&ep, &local_s, |_, _| true).await.expect_err("must not count as done");
        assert!(!local.exists());
        assert_eq!(std::fs::metadata(format!("{local_s}.part")).unwrap().len(), 120_000);

        let first = std::sync::Mutex::new(None);
        let ep = serve(file(episode())).await;
        must_end(&ep, &local_s, |done, _| {
            first.lock().unwrap().get_or_insert(done);
            true
        })
        .await
        .expect("retry");
        assert_eq!(*first.lock().unwrap(), Some(120_000));
        assert_eq!(std::fs::read(&local).unwrap(), episode());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn cancel_works_while_the_server_is_silent() {
        let dir = scratch("cancelsilent");
        let local_s = dir.join("Film.mkv").to_string_lossy().to_string();
        let ep = serve(FakeFile { hang: Some(Hang::MidFile(120_000)), ..file(episode()) }).await;
        // Cancelled only once the server has already gone quiet.
        let quiet_calls = std::sync::atomic::AtomicUsize::new(0);
        let err = must_end(&ep, &local_s, |done, _| {
            done < 120_000 || quiet_calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) < 1
        })
        .await
        .expect_err("cancelled");
        assert_eq!(err, "Cancelled");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn partial_of_a_file_that_changed_on_the_server_is_not_reused() {
        let dir = scratch("changed");
        let local = dir.join("Film.mkv");
        let local_s = local.to_string_lossy().to_string();
        std::fs::write(format!("{local_s}.part"), vec![9u8; 80_000]).unwrap();
        let ep = serve(file(episode())).await;
        download_file(&ep, "/Film.mkv", &local_s, false, 150_000, |_, _| true).await.expect("download");
        assert_eq!(std::fs::read(&local).unwrap(), episode());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn download_errors_worth_retrying() {
        use super::is_transient_download_error as transient;
        assert!(transient("Descarga incompleta: llegaron 5305 de 9999 bytes."));
        assert!(transient("Cannot connect to ftp.example:21: network unreachable"));
        assert!(transient("SIZE: timed out after 90s"));
        assert!(!transient("[530] Login incorrect"));
        assert!(!transient("[550] No such file"));
        assert!(!transient("Write error: No space left on device"));
        assert!(!transient("Cancelled"));
    }

    #[tokio::test]
    async fn complete_partial_file_is_kept_not_downloaded_again() {
        let dir = scratch("fullpart");
        let local = dir.join("Film.mkv");
        let local_s = local.to_string_lossy().to_string();
        std::fs::write(format!("{local_s}.part"), episode()).unwrap();
        // A server that sends nothing: only the partial file can provide it.
        let ep = serve(FakeFile { hang: Some(Hang::MidFile(0)), ..file(episode()) }).await;
        must_end(&ep, &local_s, |_, _| true).await.expect("finished from disk");
        assert_eq!(std::fs::read(&local).unwrap(), episode());
        assert!(!std::path::Path::new(&format!("{local_s}.part")).exists());
        std::fs::remove_dir_all(&dir).ok();
    }
}

/// `upload_file` against the in-process server in `test_ftp`: fresh
/// uploads, pause + resume from the byte it stopped at (APPE, REST + STOR or
/// from zero when the server has neither), cancel, and network cuts.
#[cfg(test)]
mod upload_file_tests {
    use super::{upload_file, UploadControl, UPLOAD_PAUSED};
    use crate::test_ftp::{Behaviour, FakeFtp};
    use std::sync::atomic::{AtomicU64, Ordering};

    const MB: usize = 1024 * 1024;

    fn content(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    fn local(name: &str, data: &[u8]) -> String {
        let dir = std::env::temp_dir().join(format!("boxteam-up-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("movie.mkv");
        std::fs::write(&path, data).unwrap();
        path.to_string_lossy().to_string()
    }

    const REMOTE: &str = "/Peliculas/movie.mkv";

    /// Upload, pausing once at least `pause_at` bytes went out. Returns what
    /// the progress callback last saw.
    async fn upload_pausing(ftp: &FakeFtp, path: &str, pause_at: u64) -> (Result<(), String>, u64) {
        let seen = AtomicU64::new(0);
        let r = upload_file(&ftp.endpoint, "/Peliculas", "movie.mkv", path, 0, |done, _| {
            seen.store(done, Ordering::SeqCst);
            if done >= pause_at { UploadControl::Pause } else { UploadControl::Continue }
        })
        .await;
        (r, seen.load(Ordering::SeqCst))
    }

    async fn resume(ftp: &FakeFtp, path: &str, hint: u64) -> (Result<(), String>, Option<u64>) {
        let first = std::sync::Mutex::new(None);
        let r = upload_file(&ftp.endpoint, "/Peliculas", "movie.mkv", path, hint, |done, _| {
            first.lock().unwrap().get_or_insert(done);
            UploadControl::Continue
        })
        .await;
        let first = *first.lock().unwrap();
        (r, first)
    }

    #[tokio::test]
    async fn fresh_upload_lands_complete() {
        let data = content(5 * MB);
        let path = local("fresh", &data);
        let ftp = FakeFtp::start(Behaviour::default()).await;
        upload_file(&ftp.endpoint, "/Peliculas", "movie.mkv", &path, 0, |_, _| UploadControl::Continue)
            .await
            .expect("upload");
        assert_eq!(ftp.file(REMOTE).unwrap(), data);
        assert!(ftp.log().iter().any(|l| l == "STOR movie.mkv"));
    }

    #[tokio::test]
    async fn pause_keeps_the_partial_file_and_resume_appends_from_there() {
        let data = content(9 * MB);
        let path = local("pause", &data);
        let ftp = FakeFtp::start(Behaviour::default()).await;
        let (r, sent) = upload_pausing(&ftp, &path, 3 * MB as u64).await;
        assert_eq!(r.unwrap_err(), UPLOAD_PAUSED);
        let kept = ftp.file(REMOTE).expect("partial file kept on pause").len() as u64;
        assert!(kept > 0 && kept <= sent && kept < data.len() as u64, "kept {kept}, sent {sent}");
        assert!(ftp.log().iter().any(|l| l == "ABOR"));

        let (r, first) = resume(&ftp, &path, sent).await;
        r.expect("resume");
        assert_eq!(first, Some(kept), "progress starts at the byte the server had");
        assert!(ftp.log().iter().any(|l| l == "APPE movie.mkv"));
        assert_eq!(ftp.file(REMOTE).unwrap(), data, "byte-exact after resume");
    }

    #[tokio::test]
    async fn server_without_appe_resumes_with_rest_and_stor() {
        let data = content(7 * MB);
        let path = local("rest", &data);
        let ftp = FakeFtp::start(Behaviour { no_appe: true, ..Behaviour::default() }).await;
        let (_, sent) = upload_pausing(&ftp, &path, 2 * MB as u64).await;
        let kept = ftp.file(REMOTE).unwrap().len();
        let (r, first) = resume(&ftp, &path, sent).await;
        r.expect("resume");
        assert_eq!(first, Some(kept as u64));
        assert!(ftp.log().iter().any(|l| l == &format!("REST {kept}")), "{:?}", ftp.log());
        assert_eq!(ftp.file(REMOTE).unwrap(), data);
    }

    #[tokio::test]
    async fn server_without_appe_or_rest_starts_over() {
        let data = content(6 * MB);
        let path = local("norest", &data);
        let ftp = FakeFtp::start(Behaviour { no_appe: true, no_rest: true, ..Behaviour::default() }).await;
        let (_, sent) = upload_pausing(&ftp, &path, 2 * MB as u64).await;
        let (r, first) = resume(&ftp, &path, sent).await;
        r.expect("restart");
        assert_ne!(first, Some(0), "first progress is after a chunk");
        assert!(first.unwrap() <= 2 * MB as u64, "started from zero");
        assert_eq!(ftp.file(REMOTE).unwrap(), data);
    }

    #[tokio::test]
    async fn server_without_size_starts_over_safely() {
        let data = content(5 * MB);
        let path = local("nosize", &data);
        let ftp = FakeFtp::start(Behaviour::default()).await;
        let (_, sent) = upload_pausing(&ftp, &path, MB as u64).await;
        ftp.with(|b| b.no_size = true);
        let (r, _) = resume(&ftp, &path, sent).await;
        r.expect("upload");
        assert!(!ftp.log().iter().any(|l| l.starts_with("APPE")));
        assert_eq!(ftp.file(REMOTE).unwrap(), data);
    }

    #[tokio::test]
    async fn unrelated_bigger_remote_file_is_overwritten_not_appended() {
        let data = content(8 * MB);
        let path = local("foreign", &data);
        let ftp = FakeFtp::start(Behaviour::default()).await;
        ftp.put(REMOTE, vec![9u8; 5 * MB]);
        // Our earlier attempt only reported 1 MB (at most one more 2 MB chunk
        // can have landed): the 5 MB file isn't ours.
        let (r, _) = resume(&ftp, &path, MB as u64).await;
        r.expect("upload");
        assert_eq!(ftp.file(REMOTE).unwrap(), data);
    }

    #[tokio::test]
    async fn after_an_app_restart_any_prefix_is_resumed() {
        let data = content(6 * MB);
        let path = local("restart", &data);
        let ftp = FakeFtp::start(Behaviour::default()).await;
        // The server got more than the last progress the app saved.
        ftp.put(REMOTE, data[..4 * MB].to_vec());
        let (r, first) = resume(&ftp, &path, u64::MAX).await;
        r.expect("resume");
        assert_eq!(first, Some(4 * MB as u64));
        assert_eq!(ftp.file(REMOTE).unwrap(), data);
    }

    #[tokio::test]
    async fn cancel_removes_the_partial_file() {
        let data = content(6 * MB);
        let path = local("cancel", &data);
        let ftp = FakeFtp::start(Behaviour::default()).await;
        let r = upload_file(&ftp.endpoint, "/Peliculas", "movie.mkv", &path, 0, |done, _| {
            if done >= 2 * MB as u64 { UploadControl::Cancel } else { UploadControl::Continue }
        })
        .await;
        assert_eq!(r.unwrap_err(), "Cancelled");
        assert!(ftp.file(REMOTE).is_none(), "no truncated file left for the indexer");
    }

    #[tokio::test]
    async fn network_cut_is_a_transient_error_and_the_retry_resumes() {
        let data = content(8 * MB);
        let path = local("cut", &data);
        let ftp = FakeFtp::start(Behaviour { cut_after: Some(3 * MB), cuts_left: 1, ..Behaviour::default() }).await;
        let sent = AtomicU64::new(0);
        let err = upload_file(&ftp.endpoint, "/Peliculas", "movie.mkv", &path, 0, |done, _| {
            sent.fetch_max(done, Ordering::SeqCst);
            UploadControl::Continue
        })
        .await
        .expect_err("connection dropped");
        assert!(super::is_transient_ftp_error(&err), "{err}");
        assert_eq!(ftp.file(REMOTE).unwrap().len(), 3 * MB);

        let (r, first) = resume(&ftp, &path, sent.load(Ordering::SeqCst)).await;
        r.expect("retry");
        assert_eq!(first, Some(3 * MB as u64));
        assert_eq!(ftp.file(REMOTE).unwrap(), data);
    }

    #[tokio::test]
    async fn refused_login_is_not_retried() {
        let data = content(1024);
        let path = local("login", &data);
        let ftp = FakeFtp::start(Behaviour { refuse_login: true, ..Behaviour::default() }).await;
        let err = upload_file(&ftp.endpoint, "/Peliculas", "movie.mkv", &path, 0, |_, _| UploadControl::Continue)
            .await
            .expect_err("530");
        assert!(!super::is_transient_ftp_error(&err), "{err}");
    }
}

#[cfg(test)]
mod rename_dir_tests {
    use super::rename_dir;
    use crate::test_ftp::{Behaviour, FakeFtp};

    const CAT: &str = "/Series HD 1080p/Temporadas en emisión";

    #[tokio::test]
    async fn renames_the_season_folder_with_its_episodes() {
        let ftp = FakeFtp::start(Behaviour::default()).await;
        ftp.put(&format!("{CAT}/Show (2023) S03 WEB DL 1080p/Show (2023) S03E01 WEB DL 1080p.mkv"), vec![1]);
        rename_dir(&ftp.endpoint, CAT, "Show (2023) S03 WEB DL 1080p", "Show (2023) S03 WEB-DL 1080p {tmdb-7}")
            .await
            .expect("rename");
        assert!(ftp.file(&format!("{CAT}/Show (2023) S03 WEB-DL 1080p {{tmdb-7}}/Show (2023) S03E01 WEB DL 1080p.mkv")).is_some());
        assert!(ftp.file(&format!("{CAT}/Show (2023) S03 WEB DL 1080p/Show (2023) S03E01 WEB DL 1080p.mkv")).is_none());
        // Bare names from inside the category folder.
        assert!(ftp.log().iter().any(|l| l == "RNFR Show (2023) S03 WEB DL 1080p"));
    }

    #[tokio::test]
    async fn never_renames_onto_an_existing_folder() {
        let ftp = FakeFtp::start(Behaviour::default()).await;
        ftp.put(&format!("{CAT}/Old S01/a.mkv"), vec![1]);
        ftp.put(&format!("{CAT}/New S01/b.mkv"), vec![2]);
        let err = rename_dir(&ftp.endpoint, CAT, "Old S01", "New S01").await.unwrap_err();
        assert!(err.contains("Ya existe"), "{err}");
        assert!(!ftp.log().iter().any(|l| l.starts_with("RNFR")));
        assert!(ftp.file(&format!("{CAT}/Old S01/a.mkv")).is_some());
    }

    #[tokio::test]
    async fn renaming_again_is_a_no_op() {
        let ftp = FakeFtp::start(Behaviour::default()).await;
        ftp.put(&format!("{CAT}/New S01/b.mkv"), vec![2]);
        rename_dir(&ftp.endpoint, CAT, "Old S01", "New S01").await.expect("already renamed");
        assert!(!ftp.log().iter().any(|l| l.starts_with("RNFR")));
    }

    #[tokio::test]
    async fn a_folder_that_is_gone_is_an_error() {
        let ftp = FakeFtp::start(Behaviour::default()).await;
        let err = rename_dir(&ftp.endpoint, CAT, "Old S01", "New S01").await.unwrap_err();
        assert!(err.contains("ya no está"), "{err}");
    }
}
