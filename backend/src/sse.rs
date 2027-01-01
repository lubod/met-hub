//! Live updates: every open page holds one stream and is told which station has new data.

use bytes::Bytes;
use futures_util::Stream;
use std::collections::BTreeMap;
use std::convert::Infallible;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

pub const MAX_CONNECTIONS: usize = 100;

/// Who listens. What they may see is decided for every event again, access can change meanwhile.
pub struct Viewer {
    pub user: Option<(String, String)>,
    pub admin: bool,
}

struct Client {
    viewer: Viewer,
    out: mpsc::Sender<Bytes>,
    last_write: Instant,
}

#[derive(Default)]
pub struct Hub {
    clients: Mutex<(u64, BTreeMap<u64, Client>)>,
}

impl Hub {
    pub fn connect(&self, viewer: Viewer) -> impl Stream<Item = Result<Bytes, Infallible>> + use<> {
        let (out, input) = mpsc::channel(64);
        let mut guard = self.clients.lock().unwrap_or_else(PoisonError::into_inner);
        let (next, clients) = &mut *guard;
        clients.retain(|_, c| !c.out.is_closed());
        if clients.len() >= MAX_CONNECTIONS
            && let Some((id, oldest)) = clients.pop_first()
        {
            tracing::info!("{MAX_CONNECTIONS} live connections reached, closing the oldest one {id}");
            let _ = oldest.out.try_send(Bytes::from_static(b"data: disconnected:max_connections\n\n"));
        }
        *next += 1;
        clients.insert(*next, Client { viewer, out, last_write: Instant::now() });
        futures_util::stream::unfold(input, |mut input| async move { input.recv().await.map(|b| (Ok(b), input)) })
    }

    pub fn send(&self, station: &str, event: &str, may_see: impl Fn(&Viewer) -> bool) {
        let message = Bytes::from(format!("data: {station}:{event}\n\n"));
        self.write(&message, |c| may_see(&c.viewer));
    }

    /// Keeps proxies from closing a quiet connection.
    pub fn ping(&self) {
        self.write(&Bytes::from_static(b"data: -:ping\n\n"), |c| c.last_write.elapsed() >= Duration::from_secs(20));
    }

    /// A client that closed the page or cannot keep up is dropped, the browser connects again.
    fn write(&self, message: &Bytes, wanted: impl Fn(&Client) -> bool) {
        let mut guard = self.clients.lock().unwrap_or_else(PoisonError::into_inner);
        guard.1.retain(|_, c| {
            if !wanted(c) {
                return !c.out.is_closed();
            }
            c.last_write = Instant::now();
            c.out.try_send(message.clone()).is_ok()
        });
    }

    pub fn close_all(&self) {
        self.clients.lock().unwrap_or_else(PoisonError::into_inner).1.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::{FutureExt, StreamExt};

    fn viewer(admin: bool) -> Viewer {
        Viewer { user: None, admin }
    }

    #[test]
    fn filters_and_forgets_closed_streams() {
        let hub = Hub::default();
        let mut admin = Box::pin(hub.connect(viewer(true)));
        let mut guest = Box::pin(hub.connect(viewer(false)));
        hub.send("a", "raw", |v| v.admin);
        assert_eq!(admin.next().now_or_never().flatten().unwrap().unwrap(), "data: a:raw\n\n");
        assert!(guest.next().now_or_never().is_none());
        drop(admin);
        hub.ping();
        assert_eq!(hub.clients.lock().unwrap().1.len(), 1);
        hub.close_all();
        assert!(guest.next().now_or_never().unwrap().is_none());
    }

    #[test]
    fn a_stuck_client_is_dropped() {
        let hub = Hub::default();
        let _stream = Box::pin(hub.connect(viewer(true)));
        for _ in 0..65 {
            hub.send("a", "raw", |_| true);
        }
        assert!(hub.clients.lock().unwrap().1.is_empty());
    }
}
