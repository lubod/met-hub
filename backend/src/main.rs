//! Met-Hub server. One program with three roles: `web` takes data from stations and serves the
//! pages, `store` writes minutes to PostgreSQL, `all` does both.

mod aggregator;
mod api;
mod app;
mod auth;
mod config;
mod dom;
mod error;
mod forecast;
mod history;
mod ingest;
mod js;
mod limit;
mod registry;
mod settings;
mod shadow;
mod sse;
mod station;
mod store;
mod weather;
mod web;

use anyhow::{Context, Result, bail, ensure};
use app::{App, Shared};
use chrono::{TimeDelta, Utc};
use config::Config;
use std::net::SocketAddr;
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::signal::unix::{SignalKind, signal};
use tokio::task::JoinSet;

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let role = args.first().map_or("all", String::as_str);
    if role == "health" {
        return health(args.get(1).map_or("web", String::as_str)).await;
    }
    tracing_subscriber::fmt().with_target(false).with_ansi(false).init();
    let (is_web, is_store) = match role {
        "web" => (true, false),
        "store" => (false, true),
        "all" => (true, true),
        "parity" => return parity(args.get(1).and_then(|h| h.parse().ok()).unwrap_or(24)).await,
        other => bail!("unknown role {other}, use web, store, all, parity or health"),
    };

    let app = App::connect(Config::from_env(is_web)?).await?;
    app.prepare().await?;
    if app.cfg.shadow {
        shadow::prepare(&app.pg).await.context("shadow schema")?;
        tracing::info!("shadow mode: nothing of the live server will be changed");
    }

    // None of these may end while the server runs. When one does, the container restarts.
    let mut tasks = JoinSet::new();
    spawn(&mut tasks, &app, async |app| app.watch_changes().await);
    if is_store {
        spawn(&mut tasks, &app, async |app| store::run(&app).await);
        spawn(&mut tasks, &app, async |app| store::retention_timer(&app).await);
    }
    if is_web {
        for host in &app.cfg.hosts {
            let listener = TcpListener::bind((host.as_str(), app.cfg.port)).await.with_context(|| format!("port {} on {host}", app.cfg.port))?;
            tracing::info!("listening on {}", listener.local_addr()?);
            let (router, stopping) = (web::router(app.clone()), app.clone());
            tasks.spawn(async move {
                let service = router.into_make_service_with_connect_info::<SocketAddr>();
                if let Err(e) = axum::serve(listener, service).with_graceful_shutdown(async move { stopping.stopped().await }).await {
                    tracing::error!("web server: {e}");
                }
            });
        }
        spawn(&mut tasks, &app, async |app| aggregator::run(&app).await);
        spawn(&mut tasks, &app, async |app| ping(&app).await);
        if app.cfg.shadow {
            spawn(&mut tasks, &app, async |app| shadow::compare_forever(&app).await);
        }
    }

    let (mut terminate, mut interrupt) = (signal(SignalKind::terminate())?, signal(SignalKind::interrupt())?);
    let failed = tokio::select! {
        _ = terminate.recv() => false,
        _ = interrupt.recv() => false,
        _ = tasks.join_next() => true,
    };
    tracing::info!("stopping");
    app.stop();
    app.sse.close_all();
    // Requests, the running aggregation and the minute being stored get a few seconds to finish.
    let _ = tokio::time::timeout(Duration::from_secs(5), async { while tasks.join_next().await.is_some() {} }).await;
    ensure!(!failed, "a part of the server ended unexpectedly");
    Ok(())
}

fn spawn<F: Future<Output = ()> + Send + 'static>(tasks: &mut JoinSet<()>, app: &Shared, run: impl FnOnce(Shared) -> F) {
    tasks.spawn(run(app.clone()));
}

async fn ping(app: &App) {
    loop {
        tokio::time::sleep(Duration::from_secs(25)).await;
        app.sse.ping();
    }
}

/// Compares the shadow with the live server on demand, for the given number of hours back.
async fn parity(hours: i64) -> Result<()> {
    let app = App::connect(Config::from_env(false)?).await?;
    ensure!(app.cfg.shadow, "only for a server with SHADOW=1");
    app.load_registry().await?;
    // The last minutes may still be on their way.
    let end = Utc::now() - TimeDelta::minutes(2);
    let (same, all) = shadow::compare(&app, end - TimeDelta::hours(hours), end).await?;
    println!("{same} of {all} minutes are the same");
    Ok(())
}

/// For the health check of the container, which has no other programs.
async fn health(role: &str) -> Result<()> {
    if role == "store" {
        let age = std::fs::metadata(store::HEARTBEAT)?.modified()?.elapsed().unwrap_or_default();
        ensure!(age < Duration::from_secs(90), "no progress for {} s", age.as_secs());
        return Ok(());
    }
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8089);
    let host = std::env::var("LISTEN_HOST").ok().and_then(|h| h.split(',').next().map(|h| h.trim().to_owned())).filter(|h| !h.is_empty() && h != "0.0.0.0");
    let mut stream = TcpStream::connect((host.as_deref().unwrap_or("127.0.0.1"), port)).await?;
    stream.write_all(b"GET /health HTTP/1.0\r\n\r\n").await?;
    let mut answer = String::new();
    stream.take(1000).read_to_string(&mut answer).await?;
    ensure!(answer.split_whitespace().nth(1) == Some("200"), "unhealthy");
    Ok(())
}
