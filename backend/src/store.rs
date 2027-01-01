//! Moves minutes from the Redis stream `toStore` into PostgreSQL and deletes old history.

use crate::app::{App, Shared};
use crate::{dom, error, history, js, shadow};
use anyhow::Result;
use chrono::{DateTime, TimeDelta, Timelike, Utc};
use redis::AsyncCommands;
use redis::streams::{StreamId, StreamReadOptions, StreamReadReply};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

pub const QUEUE: &str = "toStore";
const FAILED: &str = "toStore:DLQ";

/// The database is down or restarting. The sample waits in the queue instead of being given up.
fn is_transient(e: &anyhow::Error) -> bool {
    match e.downcast_ref::<sqlx::Error>() {
        Some(e @ sqlx::Error::Database(_)) => {
            matches!(error::pg_code(e).as_deref(), Some("08000" | "08001" | "08003" | "08006" | "57P01" | "57P02" | "57P03" | "53300"))
        }
        Some(sqlx::Error::Io(_) | sqlx::Error::Tls(_) | sqlx::Error::PoolTimedOut | sqlx::Error::PoolClosed | sqlx::Error::WorkerCrashed) => true,
        _ => false,
    }
}

/// Touched whenever the loop makes progress, read by `met-hub health store`.
pub const HEARTBEAT: &str = "/tmp/met-hub-store.alive";

pub async fn run(app: &Shared) {
    let mut delay = Duration::from_secs(1);
    while !app.is_stopping() {
        match consume(app, &mut delay).await {
            Ok(()) => return,
            Err(e) => {
                tracing::error!("store: {e:#}, trying again in {} s", delay.as_secs());
                tokio::select! {
                    () = tokio::time::sleep(delay) => delay = (delay * 2).min(Duration::from_secs(60)),
                    () = app.stopped() => return,
                }
            }
        }
    }
}

async fn consume(app: &App, delay: &mut Duration) -> Result<()> {
    // Waiting for new entries blocks the connection, so it cannot be the shared one.
    let config = redis::AsyncConnectionConfig::new().set_response_timeout(Some(Duration::from_secs(40))).set_connection_timeout(Some(Duration::from_secs(5)));
    let mut queue = app.redis_client.get_multiplexed_async_connection_with_config(&config).await?;
    let options = StreamReadOptions::default().count(100).block(20_000);
    loop {
        // Finished entries are deleted, so the queue is always read from its beginning.
        // The call returns at once when something is there and waits when it is empty.
        let reply: Option<StreamReadReply> = tokio::select! {
            r = queue.xread_options(&[QUEUE], &["0"], &options) => r?,
            () = app.stopped() => return Ok(()),
        };
        let entries: Vec<StreamId> = reply.into_iter().flat_map(|r| r.keys).flat_map(|k| k.ids).collect();
        let _ = std::fs::write(HEARTBEAT, "");
        for entry in entries {
            process(app, &entry).await?;
            let () = app.redis.clone().xdel(QUEUE, &[&entry.id]).await?;
            *delay = Duration::from_secs(1);
        }
        if app.is_stopping() {
            return Ok(());
        }
    }
}

/// An error means that the same entry has to be tried again later.
async fn process(app: &App, entry: &StreamId) -> Result<()> {
    let id: String = entry.get("id").unwrap_or_default();
    let message: String = entry.get("m").unwrap_or_default();
    if id != dom::ID && app.registry().get(&id).is_none() {
        // The notification about a new station may come later than its first minute.
        app.reload_station(&id).await?;
        if app.registry().get(&id).is_none() {
            tracing::warn!("store: unknown station {id}, skipping");
            return Ok(());
        }
    }
    let result = match parse(&message) {
        Ok(data) if app.cfg.shadow => shadow::store(app, &id, &data).await,
        Ok(data) => history::store(&app.pg, app.cfg.write_schema, &id, &data).await,
        Err(e) => Err(e),
    };
    match result {
        Err(e) if is_transient(&e) => Err(e),
        Err(e) => {
            tracing::error!("store: entry {} of station {id} failed: {e:#}", entry.id);
            let failed = [("originalId", entry.id.clone()), ("m", message), ("id", id), ("error", format!("{e:#}")), ("failedAt", js::iso(&Utc::now()))];
            let () = app.redis.clone().xadd(FAILED, "*", &failed).await?;
            Ok(())
        }
        Ok(()) => Ok(()),
    }
}

fn parse(message: &str) -> Result<Value> {
    let mut data: Value = serde_json::from_str(message)?;
    let time = data.get("timestamp").and_then(js::date_from_value);
    match (data.as_object_mut(), time) {
        (Some(o), Some(time)) => o.insert("timestamp".into(), js::iso(&time).into()),
        (Some(_), None) => anyhow::bail!("Invalid timestamp"),
        (None, _) => anyhow::bail!("Invalid JSON payload"),
    };
    Ok(data)
}

// Retention

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    started_at: String,
    pub finished_at: String,
    tables: Vec<Value>,
    total_deleted: u64,
    partial: bool,
    duration_ms: u64,
}

const BATCH: u64 = 5000;
const LONGEST_RUN: Duration = Duration::from_secs(30 * 60);
pub const LAST_RUN: &str = "RETENTION_LAST_RUN";

/// Deletes history older than the configured number of days, in small batches.
pub async fn delete_old(app: &App) -> Result<Report> {
    static RUNNING: Mutex<()> = Mutex::const_new(());
    let _one_at_a_time = RUNNING.lock().await;
    anyhow::ensure!(!app.cfg.shadow, "a shadow server never deletes");
    let (started, begin) = (Utc::now(), Instant::now());
    let days = app.settings().retention.days;
    anyhow::ensure!(days >= 1.0, "retention window is not set");
    let cutoff = started - TimeDelta::milliseconds((days * 86_400_000.0) as i64);
    let mut report = Report { started_at: js::iso(&started), finished_at: String::new(), tables: Vec::new(), total_deleted: 0, partial: false, duration_ms: 0 };
    let ids: BTreeSet<String> = app.registry().ids_with_dom().into_iter().collect();
    for id in ids {
        let table = format!("station_{id}");
        match delete_table(app, &table, cutoff, begin).await {
            Ok((deleted, partial)) => {
                report.tables.push(json!({ "table": table, "deleted": deleted }));
                report.total_deleted += deleted;
                report.partial |= partial;
            }
            Err(e) if error::is_missing_table(&e) => report.tables.push(json!({ "table": table, "deleted": 0, "skipped": error::pg_code(&e) })),
            Err(e) => return Err(e.into()),
        }
    }
    let oldest = (Utc::now() - TimeDelta::days(30)).timestamp_millis();
    if let Err(e) = redis::cmd("XTRIM").arg(FAILED).arg("MINID").arg(oldest).query_async::<()>(&mut app.redis.clone()).await {
        tracing::error!("retention: trimming {FAILED} failed: {e}");
    }
    report.finished_at = js::iso(&Utc::now());
    report.duration_ms = u64::try_from(begin.elapsed().as_millis()).unwrap_or(u64::MAX);
    let () = app.redis.clone().set(LAST_RUN, &report.finished_at).await?;
    Ok(report)
}

async fn delete_table(app: &App, table: &str, cutoff: DateTime<Utc>, begin: Instant) -> Result<(u64, bool), sqlx::Error> {
    let sql = format!(
        r#"DELETE FROM public."{table}" WHERE "timestamp" IN (
             SELECT "timestamp" FROM public."{table}" WHERE "timestamp" < $1 ORDER BY "timestamp" LIMIT {BATCH})"#
    );
    let mut deleted = 0;
    loop {
        if begin.elapsed() > LONGEST_RUN {
            return Ok((deleted, true));
        }
        let rows = sqlx::query(&sql).bind(cutoff).execute(&app.pg).await?.rows_affected();
        deleted += rows;
        if rows < BATCH {
            return Ok((deleted, false));
        }
    }
}

/// Once a day in the configured hour, and only when it is turned on.
pub async fn retention_timer(app: &App) {
    let mut done = String::new();
    loop {
        tokio::time::sleep(Duration::from_secs(600)).await;
        let (now, settings) = (Utc::now(), app.settings().retention);
        let today = now.format("%F").to_string();
        if app.cfg.shadow || !settings.enabled || f64::from(now.hour()) != settings.hour || done == today {
            continue;
        }
        match delete_old(app).await {
            Ok(report) => {
                done = today;
                tracing::info!("retention: {}", serde_json::to_string(&report).unwrap_or_default());
            }
            Err(e) => tracing::error!("retention failed: {e:#}"),
        }
    }
}
