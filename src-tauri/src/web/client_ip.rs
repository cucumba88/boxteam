//! Real client-IP extraction, behind a reverse proxy.
//!
//! Direct `peer_addr` is `127.0.0.1` (or the proxy's IP) whenever there's an
//! nginx/Caddy/Traefik in front. For audit logging and IP-based rate limiting
//! we need the actual originating client.
//!
//! Trust model: `X-Forwarded-For` / `X-Real-IP` are only honoured when the
//! immediate peer is listed in `BOXTEAM_TRUSTED_PROXIES` (comma-separated env
//! var, defaults to `127.0.0.1,::1`). Otherwise we trust the peer address.
//! This prevents a directly-connecting attacker from spoofing their IP by
//! injecting `X-Forwarded-For` into their own request.

use std::collections::HashSet;
use std::net::IpAddr;

use axum::http::HeaderMap;

fn trusted_proxies() -> HashSet<IpAddr> {
    let raw = crate::env_compat::var("TRUSTED_PROXIES")
        .unwrap_or_else(|_| "127.0.0.1,::1".to_string());
    raw.split(',')
        .filter_map(|s| s.trim().parse().ok())
        .collect()
}

/// Addresses of inner hops, which are never the client's.
fn is_internal(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unique_local() || v6.is_unicast_link_local(),
    }
}

/// Returns the originating client IP, trusting `X-Forwarded-For` /
/// `X-Real-IP` only when the immediate peer is a configured trusted proxy.
pub fn client_ip(headers: &HeaderMap, peer: IpAddr) -> IpAddr {
    let trusted = trusted_proxies();
    if !trusted.contains(&peer) {
        return peer;
    }

    // Each proxy adds the address it sees at the end, after whatever the
    // client sent: only the last one from outside can be believed. Taking the
    // first let anyone dodge the login lockout with a made-up address.
    let forwarded: Vec<IpAddr> = headers
        .get_all("x-forwarded-for")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .filter_map(|v| v.trim().parse().ok())
        .filter(|ip| !trusted.contains(ip))
        .collect();
    // All of them internal: the client is in the same network as the proxy.
    if let Some(ip) = forwarded.iter().rev().find(|ip| !is_internal(**ip)).or(forwarded.last()) {
        return *ip;
    }

    if let Some(real) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        if let Ok(ip) = real.trim().parse::<IpAddr>() {
            return ip;
        }
    }

    peer
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    // Uses the default trusted proxies (127.0.0.1, ::1); the env var is not
    // set in tests.
    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.insert(*k, HeaderValue::from_str(v).expect("header"));
        }
        h
    }

    #[test]
    fn untrusted_peer_cannot_spoof_its_ip() {
        let peer: IpAddr = "203.0.113.9".parse().expect("ip");
        let h = headers(&[("x-forwarded-for", "1.2.3.4"), ("x-real-ip", "5.6.7.8")]);
        assert_eq!(client_ip(&h, peer), peer);
    }

    #[test]
    fn trusted_proxy_forwards_the_client_ip() {
        let proxy: IpAddr = "127.0.0.1".parse().expect("ip");
        let h = headers(&[("x-forwarded-for", "1.2.3.4, 198.51.100.7, 10.0.0.1")]);
        assert_eq!(client_ip(&h, proxy), "198.51.100.7".parse::<IpAddr>().expect("ip"));
        let h = headers(&[("x-forwarded-for", "192.168.1.20")]);
        assert_eq!(client_ip(&h, proxy), "192.168.1.20".parse::<IpAddr>().expect("ip"));
        let h = headers(&[("x-real-ip", " 198.51.100.8 ")]);
        assert_eq!(client_ip(&h, proxy), "198.51.100.8".parse::<IpAddr>().expect("ip"));
        let v6: IpAddr = "::1".parse().expect("ip");
        assert_eq!(client_ip(&h, v6), "198.51.100.8".parse::<IpAddr>().expect("ip"));
    }

    #[test]
    fn garbage_headers_fall_back_to_the_peer() {
        let proxy: IpAddr = "127.0.0.1".parse().expect("ip");
        let h = headers(&[("x-forwarded-for", "not-an-ip"), ("x-real-ip", "nope")]);
        assert_eq!(client_ip(&h, proxy), proxy);
        assert_eq!(client_ip(&HeaderMap::new(), proxy), proxy);
    }
}
