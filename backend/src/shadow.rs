//! Running next to the live Node server on copies of its data.
//!
//! The shadow has its own Redis database and its own schema for minutes. Once an hour it compares
//! them with what the live server stored and writes the result to the log and to `shadow.parity`.
//! It never changes anything that belongs to the live server.

use crate::app::App;
use crate::config::SHADOW_SCHEMA;
use crate::error::{self, AppResult, fail};
use crate::history;
use crate::registry::is_valid_id;
use anyhow::{Result, ensure};
use chrono::{DateTime, DurationRound, TimeDelta, Utc};
use serde_json::Value;
use sqlx::PgPool;
use std::time::Duration;

pub fn refuse<T>() -> AppResult<T> {
    fail(503, "Read-only preview")
}

/// Tables of the shadow are created when the first minute of a station comes. The live one may be a view over an older table,
/// that has no key to copy, so the key is always made here.
pub async fn store(app: &App, id: &str, data: &Value) -> Result<()> {
    let first = history::store(&app.pg, SHADOW_SCHEMA, id, data).await;
    let Err(e) = &first else { return first };
    ensure!(is_valid_id(id), "Invalid stationID: {id}");
    let table = format!("{SHADOW_SCHEMA}.\"station_{id}\"");
    let sql = match e.downcast_ref::<sqlx::Error>().and_then(error::pg_code).as_deref() {
        // no such table
        Some("42P01") => format!("CREATE TABLE IF NOT EXISTS {table} (LIKE public.\"station_{id}\" INCLUDING ALL EXCLUDING INDEXES, PRIMARY KEY (\"timestamp\"))"),
        // no key, the first version of the shadow made such tables
        Some("42P10") => format!("ALTER TABLE {table} ADD PRIMARY KEY (\"timestamp\")"),
        _ => return first,
    };
    sqlx::query(&sql).execute(&app.pg).await?;
    history::store(&app.pg, SHADOW_SCHEMA, id, data).await
}

pub async fn prepare(pg: &PgPool) -> Result<()> {
    // Web and store of the shadow may start together.
    for sql in [
        format!("CREATE SCHEMA IF NOT EXISTS {SHADOW_SCHEMA}"),
        format!(
            "CREATE TABLE IF NOT EXISTS {SHADOW_SCHEMA}.parity (hour timestamptz NOT NULL, station text NOT NULL, live int NOT NULL, shadow int NOT NULL,
               same int NOT NULL, differences jsonb NOT NULL, PRIMARY KEY (hour, station))"
        ),
    ] {
        match sqlx::query(&sql).execute(pg).await {
            Err(e) if !matches!(error::pg_code(&e).as_deref(), Some("23505" | "42P06" | "42P07")) => return Err(e.into()),
            _ => {}
        }
    }
    Ok(())
}

/// Compares every full hour ten minutes after its end. The hour of the start is incomplete, so it is left out.
pub async fn compare_forever(app: &App) {
    let hour = TimeDelta::hours(1);
    let Ok(mut next) = (Utc::now() + hour).duration_trunc(hour) else { return };
    loop {
        let due = next + hour + TimeDelta::minutes(10);
        tokio::time::sleep((due - Utc::now()).to_std().unwrap_or(Duration::ZERO)).await;
        match compare(app, next, next + hour).await {
            Ok((same, all)) => tracing::info!("parity {}: {same} of {all} minutes are the same", next.format("%F %H:%M")),
            Err(e) => tracing::error!("parity {}: {e:#}", next.format("%F %H:%M")),
        }
        next += hour;
    }
}

/// Returns how many minutes are the same and how many there are on either side.
pub async fn compare(app: &App, from: DateTime<Utc>, to: DateTime<Utc>) -> Result<(i64, i64)> {
    let (mut same_total, mut all_total) = (0, 0);
    let ids = app.registry().ids_with_dom();
    for id in ids {
        if !is_valid_id(&id) {
            continue;
        }
        // to_jsonb of a whole row compares every column, also those added later.
        let sql = format!(
            r#"SELECT count(l.timestamp), count(s.timestamp), count(*) FILTER (WHERE to_jsonb(l) = to_jsonb(s)), count(*),
                 coalesce((jsonb_agg(jsonb_build_object('minute', coalesce(l.timestamp, s.timestamp), 'live', to_jsonb(l), 'shadow', to_jsonb(s)))
                   FILTER (WHERE to_jsonb(l) IS DISTINCT FROM to_jsonb(s))), '[]')
               FROM (SELECT * FROM public."station_{id}" WHERE timestamp >= $1 AND timestamp < $2) l
               FULL JOIN (SELECT * FROM {SHADOW_SCHEMA}."station_{id}" WHERE timestamp >= $1 AND timestamp < $2) s ON l.timestamp = s.timestamp"#
        );
        let row: Result<(i64, i64, i64, i64, Value), sqlx::Error> = sqlx::query_as(&sql).bind(from).bind(to).fetch_one(&app.pg).await;
        let (live, shadow, same, all, pairs) = match row {
            Ok(r) => r,
            Err(e) if error::is_missing_table(&e) => continue,
            Err(e) => return Err(e.into()),
        };
        if all == 0 {
            continue;
        }
        (same_total, all_total) = (same_total + same, all_total + all);
        let differences: Vec<Value> = pairs.as_array().into_iter().flatten().map(difference).collect();
        if !differences.is_empty() {
            let few = Value::from(differences.iter().take(3).cloned().collect::<Vec<_>>());
            tracing::warn!("parity {} station {id}: live {live}, shadow {shadow}, same {same}, for example {few}", from.format("%F %H:%M"));
        }
        sqlx::query(&format!(
            "INSERT INTO {SHADOW_SCHEMA}.parity (hour, station, live, shadow, same, differences) VALUES ($1, $2, $3::int8::int, $4::int8::int, $5::int8::int, $6)
             ON CONFLICT (hour, station) DO UPDATE SET live = EXCLUDED.live, shadow = EXCLUDED.shadow, same = EXCLUDED.same, differences = EXCLUDED.differences"
        ))
        .bind(from)
        .bind(&id)
        .bind(live)
        .bind(shadow)
        .bind(same)
        .bind(Value::from(differences))
        .execute(&app.pg)
        .await?;
    }
    Ok((same_total, all_total))
}

/// Only the columns that differ: `{"minute": ..., "temp": [live, shadow]}`.
fn difference(pair: &Value) -> Value {
    let mut out = serde_json::Map::from_iter([("minute".to_owned(), pair["minute"].clone())]);
    match (pair["live"].as_object(), pair["shadow"].as_object()) {
        (Some(live), Some(shadow)) => {
            for (name, l) in live {
                let s = shadow.get(name).unwrap_or(&Value::Null);
                if l != s {
                    out.insert(name.clone(), vec![l.clone(), s.clone()].into());
                }
            }
        }
        (live, _) => {
            out.insert("missing".into(), if live.is_some() { "shadow" } else { "live" }.into());
        }
    }
    out.into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shows_only_what_differs() {
        assert_eq!(difference(&json!({"minute": "m", "live": {"a": 1, "b": 2}, "shadow": {"a": 1, "b": 3}})), json!({"minute": "m", "b": [2, 3]}));
        assert_eq!(difference(&json!({"minute": "m", "live": {"a": 1}, "shadow": null})), json!({"minute": "m", "missing": "shadow"}));
        assert_eq!(difference(&json!({"minute": "m", "live": null, "shadow": {"a": 1}})), json!({"minute": "m", "missing": "live"}));
    }
}
