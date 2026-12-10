//! In-memory login lockout per (username, client IP): 5 failures in 5 min
//! lock the pair for 15 min. A restart clears it, which is fine for stopping
//! password spraying.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;

const MAX_FAILURES: u32 = 5;
const WINDOW: Duration = Duration::from_secs(5 * 60);
const LOCKOUT: Duration = Duration::from_secs(15 * 60);

struct Record {
    count: u32,
    first: Instant,
    locked_until: Option<Instant>,
}

static FAILURES: Lazy<Mutex<HashMap<(String, IpAddr), Record>>> = Lazy::new(|| Mutex::new(HashMap::new()));

fn key(subject: &str, ip: IpAddr) -> (String, IpAddr) {
    (subject.to_lowercase(), ip)
}

/// `Err(wait)` while the pair is locked out.
pub fn check(subject: &str, ip: IpAddr) -> Result<(), Duration> {
    let mut map = FAILURES.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    if let Some(until) = map.get(&key(subject, ip)).and_then(|r| r.locked_until) {
        if now < until {
            return Err(until - now);
        }
    }
    map.retain(|_, r| r.locked_until.is_some_and(|u| now < u) || now.duration_since(r.first) < WINDOW);
    Ok(())
}

pub fn record_failure(subject: &str, ip: IpAddr) {
    let mut map = FAILURES.lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    let rec = map.entry(key(subject, ip)).or_insert(Record { count: 0, first: now, locked_until: None });
    if now.duration_since(rec.first) > WINDOW {
        *rec = Record { count: 0, first: now, locked_until: None };
    }
    rec.count += 1;
    if rec.count >= MAX_FAILURES {
        rec.locked_until = Some(now + LOCKOUT);
    }
}

pub fn clear(subject: &str, ip: IpAddr) {
    FAILURES.lock().unwrap_or_else(|e| e.into_inner()).remove(&key(subject, ip));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_after_five_failures() {
        let ip: IpAddr = "192.0.2.77".parse().expect("ip");
        for _ in 0..4 {
            record_failure("Lockme", ip);
            assert!(check("lockme", ip).is_ok());
        }
        record_failure("lockme", ip);
        assert!(check("LOCKME", ip).is_err());
        clear("lockme", ip);
        assert!(check("lockme", ip).is_ok());
    }
}
