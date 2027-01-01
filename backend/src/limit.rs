//! Fixed-window request limits for every client address.

use http::{HeaderMap, HeaderValue};
use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

const WINDOW: Duration = Duration::from_secs(600);

pub struct Limiter {
    limit: u32,
    clients: Mutex<HashMap<String, (u32, Instant)>>,
}

impl Limiter {
    pub fn new(limit: u32) -> Self {
        Self { limit, clients: Mutex::default() }
    }

    /// Counts a request. Returns the headers to send and whether the client is still allowed.
    pub fn hit(&self, client: &str, now: Instant) -> (HeaderMap, bool) {
        let mut clients = self.clients.lock().unwrap_or_else(PoisonError::into_inner);
        if clients.len() > 10_000 {
            clients.retain(|_, (_, end)| *end > now);
        }
        let entry = clients.entry(client.to_owned()).or_insert((0, now + WINDOW));
        if entry.1 <= now {
            *entry = (0, now + WINDOW);
        }
        entry.0 = entry.0.saturating_add(1);
        let reset = (entry.1 - now).as_secs_f64().ceil() as u64;
        let allowed = entry.0 <= self.limit;
        let mut headers = HeaderMap::new();
        let mut put = |name: &'static str, v: String| {
            if let Ok(v) = HeaderValue::from_str(&v) {
                headers.insert(name, v);
            }
        };
        put("ratelimit-policy", format!("{};w={}", self.limit, WINDOW.as_secs()));
        put("ratelimit-limit", self.limit.to_string());
        put("ratelimit-remaining", self.limit.saturating_sub(entry.0).to_string());
        put("ratelimit-reset", reset.to_string());
        if !allowed {
            put("retry-after", reset.to_string());
        }
        (headers, allowed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_each_client_and_starts_again() {
        let (l, t) = (Limiter::new(2), Instant::now());
        assert!(l.hit("a", t).1 && l.hit("a", t).1);
        let (headers, allowed) = l.hit("a", t);
        assert!(!allowed);
        assert_eq!((&headers["retry-after"], &headers["ratelimit-remaining"]), (&HeaderValue::from_static("600"), &HeaderValue::from_static("0")));
        assert!(l.hit("b", t).1);
        assert!(l.hit("a", t + WINDOW).1);
    }
}
