//! Once a minute joins the raw samples of every station into one and hands it to the store.

use crate::app::App;
use crate::registry::{raw_key, trend_key};
use crate::station::{self, StationData};
use crate::store::QUEUE;
use crate::{dom, js, web};
use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use redis::AsyncCommands;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::LazyLock;
use std::time::Duration;

/// Reading and removing in one step. A sample that arrives between two commands would get lost.
static POP: LazyLock<redis::Script> = LazyLock::new(|| {
    redis::Script::new(
        "local members = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
         for i = 1, #members do redis.call('ZREM', KEYS[1], members[i]) end
         return members",
    )
});

pub async fn run(app: &App) {
    loop {
        // Five seconds after the full minute, so that late samples still get in.
        let into = u64::try_from(Utc::now().timestamp_millis().rem_euclid(60_000)).unwrap_or(0);
        tokio::select! {
            () = tokio::time::sleep(Duration::from_millis(65_000 - into)) => {}
            () = app.stopped() => return,
        }
        let end = Utc::now().timestamp_millis().div_euclid(60_000) * 60_000;
        match claim(app, end).await {
            Ok(true) => tick(app, end - 1).await,
            Ok(false) => tracing::error!("another aggregator works on the same Redis, skipping this minute"),
            Err(e) => tracing::error!("aggregator: {e:#}"),
        }
    }
}

/// Two aggregators over the same data would each get only a part of a minute.
async fn claim(app: &App, minute: i64) -> Result<bool> {
    let options = redis::SetOptions::default().conditional_set(redis::ExistenceCheck::NX).with_expiration(redis::SetExpiry::EX(120));
    let set: Option<String> = app.redis.clone().set_options(format!("aggregator:tick:{minute}"), 1, options).await?;
    Ok(set.is_some())
}

async fn tick(app: &App, to: i64) {
    let ids = app.registry().ids_with_dom();
    futures_util::future::join_all(ids.iter().map(async |id| {
        if let Err(e) = station(app, id, to).await {
            tracing::error!("aggregator: station {id}: {e:#}");
        }
    }))
    .await;
}

async fn station(app: &App, id: &str, to: i64) -> Result<()> {
    let mut redis = app.redis.clone();
    let samples: Vec<String> = POP.key(raw_key(id)).arg(to).invoke_async(&mut redis).await.context("reading samples")?;
    if samples.is_empty() {
        return Ok(());
    }
    for (minute, text) in minutes(id, &samples) {
        let time = minute.timestamp_millis();
        let () = redis.xadd(QUEUE, "*", &[("m", text.as_str()), ("id", id)]).await?;
        let () = redis::pipe()
            .atomic()
            .zadd(trend_key(id), &text, time)
            .ignore()
            .zrembyscore(trend_key(id), 0, Utc::now().timestamp_millis() - 3_600_000)
            .ignore()
            .query_async(&mut redis)
            .await?;
    }
    web::announce(app, id, "minute");
    Ok(())
}

/// Groups samples by minute and joins each group. Broken samples are skipped.
fn minutes(id: &str, samples: &[String]) -> Vec<(DateTime<Utc>, String)> {
    fn group<T>(samples: &[String], parse: impl Fn(&str) -> Option<(DateTime<Utc>, T)>) -> BTreeMap<i64, Vec<T>> {
        let mut groups: BTreeMap<i64, Vec<T>> = BTreeMap::new();
        for s in samples {
            match parse(s) {
                Some((time, data)) => groups.entry(time.timestamp_millis().div_euclid(60_000)).or_default().push(data),
                None => tracing::error!("aggregator: skipping a broken sample {}", s.chars().take(100).collect::<String>()),
            }
        }
        groups
    }
    let start = |minute: i64| DateTime::from_timestamp_millis(minute * 60_000).unwrap_or_default();
    if id == dom::ID {
        group(samples, |s| {
            let v: Value = serde_json::from_str(s).ok()?;
            Some((js::date_from_value(v.get("timestamp").filter(|t| js::truthy(t))?)?, v))
        })
        .into_iter()
        .filter_map(|(m, list)| Some((start(m), dom::aggregate(start(m), &list)?.to_string())))
        .collect()
    } else {
        group(samples, |s| serde_json::from_str::<StationData>(s).ok().map(|d| (d.timestamp, d)))
            .into_iter()
            .filter_map(|(m, list)| Some((start(m), serde_json::to_string(&station::aggregate(start(m), &list)?).ok()?)))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_by_minute_and_skips_broken_samples() {
        let s = |t: &str, temp: f64| format!(r#"{{"timestamp":"{t}","place":"x","temp":{temp}}}"#);
        let list = [s("2026-01-01T10:01:59.999Z", 2.0), s("2026-01-01T10:00:00.000Z", 1.0), "{".into(), s("2026-01-01T10:01:00.000Z", 3.0), r#"{"temp":1}"#.into()];
        let result = minutes("a", &list);
        assert_eq!(result.len(), 2);
        assert!(result[0].1.contains(r#""timestamp":"2026-01-01T10:00:00.000Z""#) && result[0].1.contains(r#""temp":1,"#));
        assert!(result[1].1.contains(r#""temp":2.5,"#));
    }
}
