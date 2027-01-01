//! Weather forecast and sunrise from met.no, kept in Redis for an hour.

use crate::app::App;
use crate::js::to_fixed;
use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Offset, Utc};
use chrono_tz::Europe::Bratislava;
use redis::AsyncCommands;
use serde_json::Value;

/// Coordinates are rounded to about a kilometre, which also limits how many keys anybody can create.
fn place(lat: f64, lon: f64) -> (String, String) {
    (to_fixed(lat, 2), to_fixed(lon, 2))
}

pub async fn forecast(app: &App, lat: f64, lon: f64) -> Value {
    let (lat, lon) = place(lat, lon);
    let url = format!("https://api.met.no/weatherapi/locationforecast/2.0/complete?lat={lat}&lon={lon}");
    cached(app, &format!("FORECAST_CACHE_{lat}_{lon}"), &url, |v| v["properties"]["timeseries"].is_array()).await
}

pub async fn astronomy(app: &App, lat: f64, lon: f64, date: DateTime<Utc>) -> Value {
    let (lat, lon) = place(lat, lon);
    let local = date.with_timezone(&Bratislava);
    let (day, offset) = (local.format("%Y-%m-%d"), local.offset().fix().to_string().replace('+', "%2B").replace(':', "%3A"));
    let url = format!("https://api.met.no/weatherapi/sunrise/3.0/sun?lat={lat}&lon={lon}&date={day}&offset={offset}");
    cached(app, &format!("ASTRONOMICAL_DATA_CACHE_{lat}_{lon}_{day}"), &url, |v| v["properties"].is_object()).await
}

/// The page works without a forecast, so a failure is only logged and the answer is null.
async fn cached(app: &App, key: &str, url: &str, valid: fn(&Value) -> bool) -> Value {
    load(app, key, url, valid).await.unwrap_or_else(|e| {
        tracing::error!("{key}: {e:#}");
        Value::Null
    })
}

async fn load(app: &App, key: &str, url: &str, valid: fn(&Value) -> bool) -> Result<Value> {
    let mut redis = app.redis.clone();
    let stored: Option<String> = redis.get(key).await?;
    if let Some(v) = stored.and_then(|s| serde_json::from_str::<Value>(&s).ok()).filter(|v| v.as_object().is_some_and(|o| !o.is_empty())) {
        return Ok(v);
    }
    tracing::info!("GET {url}");
    let fresh: Value = app.http.get(url).header("accept", "application/json").send().await?.error_for_status()?.json().await.context("not JSON")?;
    ensure!(valid(&fresh), "unexpected answer");
    let () = redis.set_ex(key, fresh.to_string(), 3600).await?;
    Ok(fresh)
}
