//! Passwords, session tokens and the `AppUser` extractor.
//!
//! Tokens are 32 random bytes from `OsRng`, sent to the client hex-encoded and
//! stored only as a SHA-256 hash, so a leaked database can't be replayed.

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use rand::rngs::OsRng;
use rand::RngCore;

use crate::db::{self, User};
use crate::error::AppError;
use crate::AppState;

/// Pinned bcrypt cost (docs/SECURITY.md §6).
pub const BCRYPT_COST: u32 = 13;
/// App sessions last 90 days; the app keeps the token, not the password.
pub const APP_SESSION_TTL: i64 = 90 * 24 * 3600;

pub fn hash_password(password: &str) -> Result<String, AppError> {
    bcrypt::hash(password, BCRYPT_COST).map_err(|e| AppError::internal(format!("bcrypt: {e}")))
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    bcrypt::verify(password, hash).unwrap_or(false)
}

/// Spend the same bcrypt time when the user doesn't exist, so response time
/// doesn't reveal which usernames are real.
pub fn burn_verify(password: &str) {
    static DUMMY: once_cell::sync::Lazy<Option<String>> =
        once_cell::sync::Lazy::new(|| bcrypt::hash(new_token(), BCRYPT_COST).ok());
    if let Some(hash) = DUMMY.as_deref() {
        let _ = bcrypt::verify(password, hash);
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn new_token() -> String {
    let mut buf = [0u8; 32];
    OsRng.fill_bytes(&mut buf);
    hex(&buf)
}

pub fn hash_token(token: &str) -> String {
    use sha2::{Digest, Sha256};
    hex(&Sha256::digest(token.as_bytes()))
}

/// Readable generated password for Telegram sign-ups: 4 groups of 4 from an
/// alphabet without look-alikes (0/O, 1/l/I).
pub fn generate_password() -> String {
    const ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut out = String::with_capacity(19);
    let mut buf = [0u8; 1];
    for i in 0..16 {
        if i > 0 && i % 4 == 0 {
            out.push('-');
        }
        // Rejection sampling keeps the distribution uniform.
        loop {
            OsRng.fill_bytes(&mut buf);
            let limit = 256 - (256 % ALPHABET.len());
            if (buf[0] as usize) < limit {
                out.push(ALPHABET[buf[0] as usize % ALPHABET.len()] as char);
                break;
            }
        }
    }
    out
}

fn bearer(parts: &Parts) -> Option<String> {
    let value = parts.headers.get(axum::http::header::AUTHORIZATION)?.to_str().ok()?;
    let token = value.strip_prefix("Bearer ")?.trim();
    (token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())).then(|| token.to_ascii_lowercase())
}

/// A signed-in app user (any role) with an `app` session.
pub struct AppUser {
    pub user: User,
    pub token_hash: String,
}

impl FromRequestParts<AppState> for AppUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let token = bearer(parts).ok_or_else(AppError::unauthorized)?;
        let token_hash = hash_token(&token);
        let lookup = token_hash.clone();
        let user = state
            .db
            .call(move |c| db::session_user(c, &lookup, "app"))
            .await?
            .ok_or_else(AppError::unauthorized)?;
        Ok(Self { user, token_hash })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_known_vectors() {
        assert_eq!(hash_token(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(hash_token("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn tokens_are_64_hex_chars_and_unique() {
        let a = new_token();
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(a, new_token());
    }

    #[test]
    fn generated_password_shape() {
        let p = generate_password();
        assert_eq!(p.len(), 19);
        assert_eq!(p.matches('-').count(), 3);
        assert!(!p.contains(['0', 'O', '1', 'l', 'I']));
    }
}
