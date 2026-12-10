//! Real client IP behind a reverse proxy (same trust model as BoxTeam's web
//! mode): `X-Forwarded-For` / `X-Real-IP` count only when the direct peer is
//! listed in `PETICIONES_TRUSTED_PROXIES` (default `127.0.0.1,::1`).

use std::collections::HashSet;
use std::net::IpAddr;

use axum::http::HeaderMap;

fn trusted_proxies() -> HashSet<IpAddr> {
    std::env::var("PETICIONES_TRUSTED_PROXIES")
        .unwrap_or_else(|_| "127.0.0.1,::1".to_string())
        .split(',')
        .filter_map(|s| s.trim().parse().ok())
        .collect()
}

pub fn client_ip(headers: &HeaderMap, peer: IpAddr) -> IpAddr {
    if !trusted_proxies().contains(&peer) {
        return peer;
    }
    let header_ip = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').next())
            .and_then(|v| v.trim().parse::<IpAddr>().ok())
    };
    header_ip("x-forwarded-for").or_else(|| header_ip("x-real-ip")).unwrap_or(peer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn forwarded_header_only_trusted_from_proxy() {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-for", HeaderValue::from_static("203.0.113.9, 10.0.0.1"));
        let proxy: IpAddr = "127.0.0.1".parse().expect("ip");
        let direct: IpAddr = "198.51.100.4".parse().expect("ip");
        assert_eq!(client_ip(&h, proxy), "203.0.113.9".parse::<IpAddr>().expect("ip"));
        assert_eq!(client_ip(&h, direct), direct);
    }
}
