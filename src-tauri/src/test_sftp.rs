//! SSH server for the SFTP tests. The SSH part runs in this process; the SFTP
//! part is OpenSSH's own `sftp-server`, so the client is checked against what
//! real servers run. `start` returns `None` where that program isn't installed.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use russh::server::{Auth, ChannelOpenHandle, Msg, Session};
use russh::{Channel, ChannelId};

use crate::ftp::FtpEndpoint;

const SFTP_SERVERS: &[&str] = &[
    "/usr/libexec/sftp-server",
    "/usr/lib/openssh/sftp-server",
    "/usr/lib/ssh/sftp-server",
    "/usr/libexec/openssh/sftp-server",
];

pub struct FakeSftp {
    /// What the user sees as home.
    pub home: PathBuf,
    /// Set up like an account that was already connected once.
    pub endpoint: FtpEndpoint,
    /// Passwords received.
    pub passwords: Arc<AtomicUsize>,
}

impl Drop for FakeSftp {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.home).ok();
    }
}

struct Ssh {
    program: &'static str,
    home: PathBuf,
    channels: HashMap<ChannelId, Channel<Msg>>,
    passwords: Arc<AtomicUsize>,
    /// Ends the connection after this many bytes to the client.
    cut_after: Option<u64>,
}

impl russh::server::Handler for Ssh {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, pass: &str) -> Result<Auth, Self::Error> {
        self.passwords.fetch_add(1, Ordering::SeqCst);
        Ok(if (user, pass) == ("user", "pass") { Auth::Accept } else { Auth::reject() })
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        self.channels.insert(channel.id(), channel);
        reply.accept().await;
        Ok(())
    }

    async fn subsystem_request(&mut self, id: ChannelId, name: &str, session: &mut Session) -> Result<(), Self::Error> {
        let Some(channel) = self.channels.remove(&id).filter(|_| name == "sftp") else {
            return session.channel_failure(id);
        };
        session.channel_success(id)?;
        let child = tokio::process::Command::new(self.program)
            .current_dir(&self.home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let cut_after = self.cut_after;
        tokio::spawn(async move {
            // The whole of it, or it would be killed on return.
            let mut child = child;
            let (mut input, mut output) = (child.stdin.take().expect("stdin"), child.stdout.take().expect("stdout"));
            let (mut from_client, mut to_client) = tokio::io::split(channel.into_stream());
            let answers = async {
                let mut limited = tokio::io::AsyncReadExt::take(&mut output, cut_after.unwrap_or(u64::MAX));
                tokio::io::copy(&mut limited, &mut to_client).await.ok();
            };
            tokio::select! {
                _ = tokio::io::copy(&mut from_client, &mut input) => {}
                _ = answers => {}
            }
            tokio::io::AsyncWriteExt::shutdown(&mut to_client).await.ok();
        });
        Ok(())
    }
}

impl FakeSftp {
    pub async fn start(name: &str) -> Option<Self> {
        Self::start_cutting(name, None).await
    }

    pub async fn start_cutting(name: &str, cut_after: Option<u64>) -> Option<Self> {
        use russh::keys::{Algorithm, HashAlg, PrivateKey};
        let Some(program) = SFTP_SERVERS.iter().copied().find(|p| std::path::Path::new(p).exists()) else {
            eprintln!("no sftp-server installed: SFTP test skipped");
            return None;
        };
        let home = std::env::temp_dir().join(format!("boxteam-sftp-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&home).ok();
        std::fs::create_dir_all(&home).expect("home");
        let home = home.canonicalize().expect("home");

        let key = PrivateKey::random(&mut russh::keys::key::safe_rng(), Algorithm::Ed25519).expect("key");
        let host_key = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let config = Arc::new(russh::server::Config {
            keys: vec![key],
            auth_rejection_time: Duration::from_millis(1),
            ..Default::default()
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let passwords = Arc::new(AtomicUsize::new(0));
        let (shared, seen) = (home.clone(), passwords.clone());
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let handler = Ssh {
                    program,
                    home: shared.clone(),
                    channels: HashMap::new(),
                    passwords: seen.clone(),
                    cut_after,
                };
                let config = config.clone();
                tokio::spawn(async move {
                    if let Ok(session) = russh::server::run_stream(config, socket, handler).await {
                        session.await.ok();
                    }
                });
            }
        });
        let endpoint = FtpEndpoint {
            host: "127.0.0.1".into(),
            port,
            user: "user".into(),
            pass: "pass".into(),
            tls: false,
            tls_accept_invalid_certs: false,
            sftp: true,
            host_key,
        };
        Some(Self { home, endpoint, passwords })
    }

    pub fn root(&self) -> String {
        self.home.to_string_lossy().into_owned()
    }

    pub fn put(&self, path: &str, content: &[u8]) {
        let full = self.home.join(path);
        std::fs::create_dir_all(full.parent().expect("parent")).expect("folders");
        std::fs::write(full, content).expect("write");
    }

    pub fn read(&self, path: &str) -> Option<Vec<u8>> {
        std::fs::read(self.home.join(path)).ok()
    }
}
