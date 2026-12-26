//! Small in-process FTP server for transfer tests. Keeps files in memory and
//! can misbehave on purpose: drop the connection mid-transfer, lack `APPE`,
//! `REST` or `SIZE`, or receive slowly so a test can pause or cancel while a
//! transfer is running.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

use crate::ftp::FtpEndpoint;

#[derive(Default)]
pub struct Behaviour {
    /// Reply 502 to `APPE`.
    pub no_appe: bool,
    /// Reply 502 to `REST`.
    pub no_rest: bool,
    /// Reply 502 to `SIZE`.
    pub no_size: bool,
    /// Cut the next N transfers after this many bytes (on uploads the server
    /// keeps what it got, like a dropped connection).
    pub cut_after: Option<usize>,
    pub cuts_left: usize,
    /// Pause this long after each 64 KiB received, so the client sees a
    /// transfer in progress for a while.
    pub slow: Option<Duration>,
    /// Refuse logins (530): a permanent error.
    pub refuse_login: bool,
}

#[derive(Default)]
pub struct State {
    pub files: HashMap<String, Vec<u8>>,
    /// Folders made with `MKD` (or by a test) and not removed.
    pub dirs: std::collections::BTreeSet<String>,
    /// Every command received, e.g. "APPE a.mkv", "REST 1234".
    pub log: Vec<String>,
    /// Full paths in the order their upload started (STOR/APPE).
    pub started: Vec<String>,
    /// Uploads receiving data right now.
    pub receiving: usize,
    pub behaviour: Behaviour,
}

#[derive(Clone)]
pub struct FakeFtp {
    pub state: Arc<Mutex<State>>,
    pub endpoint: FtpEndpoint,
}

impl FakeFtp {
    pub async fn start(behaviour: Behaviour) -> FakeFtp {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let state = Arc::new(Mutex::new(State { behaviour, ..State::default() }));
        let st = state.clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                tokio::spawn(session(socket, st.clone()));
            }
        });
        FakeFtp {
            state,
            endpoint: FtpEndpoint {
                host: "127.0.0.1".into(),
                port,
                user: "user".into(),
                pass: "pass".into(),
                tls: false,
                tls_accept_invalid_certs: false,
            },
        }
    }

    pub fn file(&self, path: &str) -> Option<Vec<u8>> {
        self.state.lock().unwrap().files.get(path).cloned()
    }

    pub fn put(&self, path: &str, content: Vec<u8>) {
        self.state.lock().unwrap().files.insert(path.to_string(), content);
    }

    pub fn mkdir(&self, path: &str) {
        self.state.lock().unwrap().dirs.insert(path.to_string());
    }

    pub fn dirs(&self) -> Vec<String> {
        self.state.lock().unwrap().dirs.iter().cloned().collect()
    }

    pub fn log(&self) -> Vec<String> {
        self.state.lock().unwrap().log.clone()
    }

    pub fn started(&self) -> Vec<String> {
        self.state.lock().unwrap().started.clone()
    }

    pub fn receiving(&self) -> usize {
        self.state.lock().unwrap().receiving
    }

    pub fn with_state<R>(&self, f: impl FnOnce(&State) -> R) -> R {
        f(&self.state.lock().unwrap())
    }

    pub fn with<R>(&self, f: impl FnOnce(&mut Behaviour) -> R) -> R {
        f(&mut self.state.lock().unwrap().behaviour)
    }
}

fn resolve(cwd: &str, arg: &str) -> String {
    if arg.starts_with('/') {
        arg.to_string()
    } else {
        format!("{}/{}", cwd.trim_end_matches('/'), arg)
    }
}

async fn session(socket: TcpStream, state: Arc<Mutex<State>>) {
    let (read, mut write) = socket.into_split();
    let mut lines = BufReader::new(read).lines();
    write.write_all(b"220 fake\r\n").await.ok();
    let mut data: Option<TcpListener> = None;
    let mut cwd = "/".to_string();
    let mut rest: usize = 0;
    let mut rename_from: Option<String> = None;
    while let Ok(Some(line)) = lines.next_line().await {
        let (cmd, arg) = line.split_once(' ').unwrap_or((line.as_str(), ""));
        let cmd = cmd.to_ascii_uppercase();
        let arg = arg.trim().to_string();
        let b = {
            let mut st = state.lock().unwrap();
            st.log.push(if cmd == "PASS" { "PASS ***".into() } else { line.clone() });
            (st.behaviour.no_appe, st.behaviour.no_rest, st.behaviour.no_size, st.behaviour.refuse_login)
        };
        let (no_appe, no_rest, no_size, refuse_login) = b;
        let reply: String = match cmd.as_str() {
            "USER" => "331 password\r\n".into(),
            "PASS" if refuse_login => "530 Login incorrect\r\n".into(),
            "PASS" => "230 ok\r\n".into(),
            "TYPE" | "NOOP" => "200 ok\r\n".into(),
            "MKD" => {
                state.lock().unwrap().dirs.insert(resolve(&cwd, &arg));
                "257 created\r\n".into()
            }
            "RMD" => {
                let dir = resolve(&cwd, &arg);
                let mut st = state.lock().unwrap();
                let inside = format!("{dir}/");
                if st.files.keys().any(|k| k.starts_with(&inside)) {
                    "550 not empty\r\n".into()
                } else if st.dirs.remove(&dir) {
                    "250 removed\r\n".into()
                } else {
                    "550 no such directory\r\n".into()
                }
            }
            "CWD" => {
                cwd = resolve(&cwd, &arg);
                "250 ok\r\n".into()
            }
            "PWD" => format!("257 \"{cwd}\"\r\n"),
            "SIZE" if no_size => "502 not implemented\r\n".into(),
            "SIZE" => match state.lock().unwrap().files.get(&resolve(&cwd, &arg)) {
                Some(f) => format!("213 {}\r\n", f.len()),
                None => "550 no such file\r\n".into(),
            },
            "REST" if no_rest => "502 not implemented\r\n".into(),
            "REST" => {
                rest = arg.parse().unwrap_or(0);
                "350 restarting\r\n".into()
            }
            "DELE" => match state.lock().unwrap().files.remove(&resolve(&cwd, &arg)) {
                Some(_) => "250 deleted\r\n".into(),
                None => "550 no such file\r\n".into(),
            },
            "PASV" => {
                let l = TcpListener::bind("127.0.0.1:0").await.expect("data bind");
                let p = l.local_addr().expect("addr").port();
                data = Some(l);
                format!("227 Entering Passive Mode (127,0,0,1,{},{})\r\n", p / 256, p % 256)
            }
            "APPE" if no_appe => {
                data = None;
                "502 not implemented\r\n".into()
            }
            "STOR" | "APPE" => {
                let Some(l) = data.take() else { break };
                let path = resolve(&cwd, &arg);
                let offset = std::mem::take(&mut rest);
                {
                    let mut st = state.lock().unwrap();
                    let file = st.files.entry(path.clone()).or_default();
                    if cmd == "STOR" {
                        file.truncate(offset);
                    }
                    st.started.push(path.clone());
                    st.receiving += 1;
                }
                write.write_all(b"150 ok\r\n").await.ok();
                let reply = receive(&l, &mut lines, &state, &path).await;
                state.lock().unwrap().receiving -= 1;
                reply
            }
            "RETR" => {
                let Some(l) = data.take() else { break };
                let offset = std::mem::take(&mut rest);
                let Some(content) = state.lock().unwrap().files.get(&resolve(&cwd, &arg)).cloned() else {
                    write.write_all(b"550 no such file\r\n").await.ok();
                    continue;
                };
                write.write_all(b"150 sending\r\n").await.ok();
                send(&l, &state, &content[offset.min(content.len())..]).await
            }
            "LIST" => {
                let Some(l) = data.take() else { break };
                let dir = if arg.is_empty() { cwd.clone() } else { resolve(&cwd, &arg) };
                let prefix = format!("{}/", dir.trim_end_matches('/'));
                let mut names: Vec<String> = {
                    let st = state.lock().unwrap();
                    let from_files = st.files.keys()
                        .filter_map(|k| k.strip_prefix(&prefix))
                        .filter_map(|rest| rest.split_once('/').map(|(d, _)| d.to_string()));
                    let made = st.dirs.iter()
                        .filter_map(|d| d.strip_prefix(&prefix))
                        .filter(|d| !d.is_empty() && !d.contains('/'))
                        .map(str::to_string);
                    from_files.chain(made).collect()
                };
                names.sort();
                names.dedup();
                let files: Vec<(String, usize)> = state.lock().unwrap().files.iter()
                    .filter_map(|(k, v)| Some((k.strip_prefix(&prefix)?.to_string(), v.len())))
                    .filter(|(name, _)| !name.contains('/'))
                    .collect();
                write.write_all(b"150 listing\r\n").await.ok();
                if let Ok(Ok((mut conn, _))) = tokio::time::timeout(Duration::from_secs(5), l.accept()).await {
                    for n in names {
                        let row = format!("drwxr-xr-x 1 user group 0 Jan 01 00:00 {n}\r\n");
                        conn.write_all(row.as_bytes()).await.ok();
                    }
                    for (n, size) in files {
                        let row = format!("-rw-r--r-- 1 user group {size} Jan 01 00:00 {n}\r\n");
                        conn.write_all(row.as_bytes()).await.ok();
                    }
                    conn.shutdown().await.ok();
                }
                "226 done\r\n".into()
            }
            "RNFR" => {
                rename_from = Some(resolve(&cwd, &arg));
                "350 ready\r\n".into()
            }
            "RNTO" => match rename_from.take() {
                Some(from) => {
                    let to = resolve(&cwd, &arg);
                    let mut st = state.lock().unwrap();
                    let old = format!("{from}/");
                    let moved: Vec<String> = st.files.keys().filter(|k| k.starts_with(&old)).cloned().collect();
                    if moved.is_empty() {
                        "550 no such directory\r\n".into()
                    } else {
                        for k in moved {
                            if let Some(v) = st.files.remove(&k) {
                                st.files.insert(format!("{to}/{}", &k[old.len()..]), v);
                            }
                        }
                        "250 renamed\r\n".into()
                    }
                }
                None => "503 RNFR first\r\n".into(),
            },
            "ABOR" => "226 nothing to abort\r\n".into(),
            "QUIT" => {
                write.write_all(b"221 bye\r\n").await.ok();
                break;
            }
            _ => "502 not implemented\r\n".into(),
        };
        if write.write_all(reply.as_bytes()).await.is_err() {
            break;
        }
    }
}

/// Send one download, honouring `cut_after` and `slow`. Returns the reply.
async fn send(listener: &TcpListener, state: &Arc<Mutex<State>>, content: &[u8]) -> String {
    let Ok(Ok((mut conn, _))) = tokio::time::timeout(Duration::from_secs(5), listener.accept()).await else {
        return "425 no data connection\r\n".into();
    };
    let (cut_at, slow) = {
        let mut st = state.lock().unwrap();
        let cut = match st.behaviour.cut_after {
            Some(n) if st.behaviour.cuts_left > 0 => {
                st.behaviour.cuts_left -= 1;
                Some(n)
            }
            _ => None,
        };
        (cut, st.behaviour.slow)
    };
    let end = cut_at.unwrap_or(content.len()).min(content.len());
    for chunk in content[..end].chunks(64 * 1024) {
        if conn.write_all(chunk).await.is_err() {
            return "426 Connection closed; transfer aborted.\r\n".into();
        }
        if let Some(d) = slow {
            tokio::time::sleep(d).await;
        }
    }
    conn.shutdown().await.ok();
    if cut_at.is_some() {
        "426 Connection closed; transfer aborted.\r\n".into()
    } else {
        "226 done\r\n".into()
    }
}

/// Receive one upload into `path`. Returns the reply(ies) to send.
async fn receive(
    listener: &TcpListener,
    lines: &mut tokio::io::Lines<BufReader<tokio::net::tcp::OwnedReadHalf>>,
    state: &Arc<Mutex<State>>,
    path: &str,
) -> String {
    let Ok(Ok((mut conn, _))) = tokio::time::timeout(Duration::from_secs(5), listener.accept()).await else {
        return "425 no data connection\r\n".into();
    };
    let mut buf = vec![0u8; 64 * 1024];
    let mut received = 0usize;
    let (cut_at, slow) = {
        let mut st = state.lock().unwrap();
        let cut = match st.behaviour.cut_after {
            Some(n) if st.behaviour.cuts_left > 0 => {
                st.behaviour.cuts_left -= 1;
                Some(n)
            }
            _ => None,
        };
        (cut, st.behaviour.slow)
    };
    let mut aborted = false;
    loop {
        tokio::select! {
            line = lines.next_line() => {
                match line {
                    Ok(Some(l)) if l.trim().eq_ignore_ascii_case("ABOR") => {
                        state.lock().unwrap().log.push("ABOR".into());
                        aborted = true;
                        // ABOR can win the race against data that was sent
                        // before it. Store the first block anyway, so a test
                        // that pauses always leaves a partial file.
                        if received == 0 && cut_at.is_none() {
                            if let Ok(Ok(n)) = tokio::time::timeout(Duration::from_secs(1), conn.read(&mut buf)).await {
                                state.lock().unwrap().files.entry(path.to_string()).or_default().extend_from_slice(&buf[..n]);
                            }
                        }
                        break;
                    }
                    Ok(Some(_)) => {}
                    _ => break,
                }
            }
            n = conn.read(&mut buf) => {
                let n = match n { Ok(n) => n, Err(_) => 0 };
                if n == 0 { break; }
                let take = match cut_at {
                    Some(c) => n.min(c.saturating_sub(received)),
                    None => n,
                };
                state.lock().unwrap().files.entry(path.to_string()).or_default().extend_from_slice(&buf[..take]);
                received += take;
                if cut_at.is_some_and(|c| received >= c) {
                    // Drop the data connection hard, as a network cut would.
                    if let Ok(std) = conn.into_std() {
                        let sock = socket2::Socket::from(std);
                        sock.set_linger(Some(Duration::ZERO)).ok();
                        drop(sock);
                    }
                    return "426 Connection closed; transfer aborted.\r\n".into();
                }
                if let Some(d) = slow {
                    tokio::time::sleep(d).await;
                }
            }
        }
    }
    if !aborted {
        // `abort()` sends ABOR before it closes the data stream: give it a
        // moment to arrive so the replies come in the right order.
        if let Ok(Ok(Some(l))) = tokio::time::timeout(Duration::from_millis(50), lines.next_line()).await {
            if l.trim().eq_ignore_ascii_case("ABOR") {
                state.lock().unwrap().log.push("ABOR".into());
                aborted = true;
            }
        }
    }
    if aborted {
        "426 transfer aborted\r\n226 abort ok\r\n".into()
    } else {
        "226 done\r\n".into()
    }
}
