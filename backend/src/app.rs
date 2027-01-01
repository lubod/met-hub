//! Connections and memory shared by all parts of one process.

use crate::config::Config;
use crate::registry::{self, Registry};
use crate::settings::{self, Settings};
use crate::{dom, sse};
use anyhow::{Context, Result};
use futures_util::StreamExt;
use redis::AsyncCommands;
use redis::aio::{ConnectionManager, ConnectionManagerConfig};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use std::sync::{Arc, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, watch};

pub struct App {
    pub cfg: Config,
    pub pg: PgPool,
    pub redis: ConnectionManager,
    pub redis_client: redis::Client,
    pub http: reqwest::Client,
    pub sse: sse::Hub,
    /// Adding a station is check-then-write, one at a time.
    pub provisioning: Mutex<()>,
    registry: RwLock<Registry>,
    settings: RwLock<Settings>,
    admin: Mutex<Option<(Option<String>, Instant)>>,
    stop: watch::Sender<bool>,
}

pub type Shared = Arc<App>;

impl App {
    pub async fn connect(cfg: Config) -> Result<Shared> {
        let redis_client = redis::Client::open(cfg.redis_url.as_str()).context("REDIS_URL")?;
        let manager = ConnectionManagerConfig::new().set_response_timeout(Some(Duration::from_secs(10))).set_connection_timeout(Some(Duration::from_secs(5)));
        let pg = PgPoolOptions::new().max_connections(25).acquire_timeout(Duration::from_secs(5)).idle_timeout(Duration::from_secs(30)).connect_lazy_with(cfg.pg.clone());
        Ok(Arc::new(Self {
            redis: redis_client.get_connection_manager_with_config(manager).await.context("Redis")?,
            redis_client,
            pg,
            http: reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(10)).user_agent("met-hub.com").build()?,
            sse: sse::Hub::default(),
            provisioning: Mutex::new(()),
            registry: RwLock::default(),
            settings: RwLock::default(),
            admin: Mutex::new(None),
            stop: watch::channel(false).0,
            cfg,
        }))
    }

    pub fn registry(&self) -> RwLockReadGuard<'_, Registry> {
        self.registry.read().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn registry_mut(&self) -> RwLockWriteGuard<'_, Registry> {
        self.registry.write().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn settings(&self) -> Settings {
        self.settings.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    pub fn set_settings(&self, s: Settings) {
        *self.settings.write().unwrap_or_else(std::sync::PoisonError::into_inner) = s;
    }

    pub async fn load_registry(&self) -> Result<(), sqlx::Error> {
        let fresh = registry::load_all(&self.pg).await?;
        *self.registry_mut() = fresh;
        Ok(())
    }

    pub async fn reload_station(&self, id: &str) -> Result<(), sqlx::Error> {
        let station = registry::load_station(&self.pg, id).await?;
        let access = registry::load_access(&self.pg, id).await?;
        let mut r = self.registry_mut();
        match station {
            Some(s) => {
                r.set(s);
                r.set_access(id, access);
            }
            None => r.remove(id),
        }
        Ok(())
    }

    /// The oldest administrator. Cached, because most requests ask.
    pub async fn admin_id(&self) -> Result<Option<String>, sqlx::Error> {
        let mut cache = self.admin.lock().await;
        if let Some((id, until)) = cache.as_ref().filter(|(_, until)| *until > Instant::now()) {
            let _ = until;
            return Ok(id.clone());
        }
        let id: Option<String> =
            sqlx::query_scalar("SELECT id FROM public.users WHERE is_admin ORDER BY created_at ASC, id ASC LIMIT 1").fetch_optional(&self.pg).await?;
        *cache = Some((id.clone(), Instant::now() + Duration::from_secs(if id.is_some() { 60 } else { 5 })));
        Ok(id)
    }

    pub async fn publish(&self, channel: &str, message: &str) -> redis::RedisResult<()> {
        self.redis.clone().publish(channel, message).await
    }

    pub fn stop(&self) {
        self.stop.send_replace(true);
    }

    pub async fn stopped(&self) {
        let _ = self.stop.subscribe().wait_for(|stop| *stop).await;
    }

    pub fn is_stopping(&self) -> bool {
        *self.stop.borrow()
    }

    /// Creates missing tables and reads the configuration. A shadow server only reads.
    pub async fn prepare(&self) -> Result<()> {
        if !self.cfg.shadow {
            self.create_tables().await.context("creating configuration tables")?;
        }
        self.load_registry().await.context("reading stations")?;
        match settings::load(&self.pg).await {
            Ok(s) => self.set_settings(s),
            Err(e) => tracing::error!("settings cannot be read, using defaults: {e}"),
        }
        Ok(())
    }

    async fn create_tables(&self) -> Result<(), sqlx::Error> {
        for ddl in TABLES {
            if let Err(e) = sqlx::query(ddl).execute(&self.pg).await {
                // The web and the store process start together, and CREATE IF NOT EXISTS can collide.
                if !matches!(crate::error::pg_code(&e).as_deref(), Some("23505" | "42P07")) {
                    return Err(e);
                }
            }
        }
        if !self.cfg.dom_email.is_empty() {
            sqlx::query(
                "INSERT INTO public.station_access (station_id, email, role, granted_by)
                 SELECT s.id, $1, 'viewer', 'migration' FROM public.stations s LEFT JOIN public.users u ON u.id = s.owner_id
                 WHERE s.id = 'dom' AND lower(trim(coalesce(u.email, ''))) <> $1 ON CONFLICT DO NOTHING",
            )
            .bind(&self.cfg.dom_email)
            .execute(&self.pg)
            .await?;
        }
        let columns: Vec<String> = ["entry_hall", "bath_down", "bath_up", "wardrobe", "hall_up"]
            .iter()
            .flat_map(|room| {
                [("air", "numeric(4,1)"), ("floor", "numeric(4,1)"), ("reqall", "numeric(4,1)"), ("heat", "boolean"), ("off", "boolean"), ("low", "boolean")]
                    .map(|(suffix, kind)| format!("ADD COLUMN IF NOT EXISTS {room}_{suffix} {kind}"))
            })
            .collect();
        if let Err(e) = sqlx::query(&format!("ALTER TABLE public.station_{} {}", dom::ID, columns.join(", "))).execute(&self.pg).await {
            tracing::warn!("columns of the home station: {e}");
        }
        Ok(())
    }

    /// Follows changes made by the other process. After every reconnect everything is read again,
    /// because messages sent in the meantime are lost.
    pub async fn watch_changes(&self) {
        loop {
            if let Err(e) = self.follow().await {
                tracing::error!("change notifications: {e}, trying again");
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    async fn follow(&self) -> Result<()> {
        let mut pubsub = self.redis_client.get_async_pubsub().await?;
        pubsub.subscribe(&[registry::CHANGED, settings::CHANGED]).await?;
        self.load_registry().await?;
        self.reload_settings().await;
        let mut messages = pubsub.into_on_message();
        let mut poll = tokio::time::interval(Duration::from_secs(60));
        loop {
            tokio::select! {
                _ = poll.tick() => self.reload_settings().await,
                message = messages.next() => {
                    let message = message.context("connection closed")?;
                    let payload: String = message.get_payload()?;
                    if message.get_channel_name() == settings::CHANGED {
                        self.reload_settings().await;
                    } else {
                        // `id`, `deleted:id` or `acl:id`. The message is only a hint, it may even come from
                        // a server with another database, so what happened is always read from PostgreSQL.
                        let id = payload.rsplit(':').next().unwrap_or_default();
                        if let Err(e) = self.reload_station(id).await {
                            tracing::error!("reloading station {id} failed: {e}");
                        }
                    }
                }
            }
        }
    }

    async fn reload_settings(&self) {
        match settings::load(&self.pg).await {
            Ok(s) => self.set_settings(s),
            Err(e) => tracing::error!("settings: reload failed, keeping previous values: {e}"),
        }
    }
}

const TABLES: [&str; 7] = [
    "CREATE TABLE IF NOT EXISTS public.users (id text PRIMARY KEY, email text NOT NULL DEFAULT '', given_name text NOT NULL DEFAULT '',
       family_name text NOT NULL DEFAULT '', is_admin boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
       last_login_at timestamptz NOT NULL DEFAULT now())",
    "CREATE INDEX IF NOT EXISTS users_email_lower_idx ON public.users (lower(email))",
    "CREATE TABLE IF NOT EXISTS public.stations (id text PRIMARY KEY, owner_id text NOT NULL DEFAULT '', place text NOT NULL, type text NOT NULL,
       lat double precision NOT NULL DEFAULT 0, lon double precision NOT NULL DEFAULT 0, passkey text NOT NULL DEFAULT '',
       is_public boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())",
    "CREATE INDEX IF NOT EXISTS stations_passkey_idx ON public.stations (passkey)",
    "CREATE TABLE IF NOT EXISTS public.station_access (station_id text NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE, email text NOT NULL,
       role text NOT NULL DEFAULT 'viewer', granted_by text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(),
       PRIMARY KEY (station_id, email))",
    "CREATE INDEX IF NOT EXISTS station_access_email_idx ON public.station_access (email)",
    "CREATE TABLE IF NOT EXISTS public.settings (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
       updated_by text NOT NULL)",
];
