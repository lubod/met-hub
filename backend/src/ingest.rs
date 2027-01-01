//! Requests of weather stations and of the home controller.

use crate::app::{App, Shared};
use crate::error::{AppResult, fail};
use crate::registry::{Station, insert, last_key, raw_key};
use crate::station::{self, StationType};
use crate::web::{self, Input, announce};
use crate::{dom, js, registry};
use axum::extract::{Path, State};
use axum::response::Response;
use chrono::{DateTime, TimeDelta, Utc};
use redis::AsyncCommands;
use serde_json::Value;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

/// Clocks of the devices may be this much ahead.
const AHEAD: TimeDelta = TimeDelta::minutes(5);
const OLDEST: TimeDelta = TimeDelta::hours(1);

/// Takes the same time for every wrong passkey.
fn same(a: &str, b: &str) -> bool {
    Sha256::digest(a).ct_eq(&Sha256::digest(b)).into()
}

fn check_time(time: Option<DateTime<Utc>>, now: DateTime<Utc>) -> AppResult<DateTime<Utc>> {
    let Some(time) = time else { return fail(400, "Invalid data timestamp") };
    if now - time >= OLDEST {
        return fail(400, format!("Old data {}", js::date_string(&time)));
    }
    if time - now > AHEAD {
        return fail(400, format!("Future data {}", js::date_string(&time)));
    }
    Ok(time)
}

async fn save(app: &App, id: &str, time: DateTime<Utc>, sample: &str) -> AppResult<()> {
    let () = redis::pipe().atomic().set(last_key(id), sample).zadd(raw_key(id), sample, time.timestamp_millis()).query_async(&mut app.redis.clone()).await?;
    announce(app, id, "raw");
    Ok(())
}

async fn save_station(app: &App, station: Option<Station>, data: &Value, now: DateTime<Utc>) -> AppResult<()> {
    let Some(station) = station else { return fail(400, "Unknown PASSKEY or ID") };
    if station.id == dom::ID {
        return save_dom(app, data, now).await;
    }
    let decoded = station::decode(station.kind, data, &station.place, now);
    let time = check_time(decoded.as_ref().map(|d| d.timestamp), now)?;
    save(app, &station.id, time, &serde_json::to_string(&decoded)?).await
}

async fn save_dom(app: &App, data: &Value, now: DateTime<Utc>) -> AppResult<()> {
    let decoded = dom::decode(data);
    let time = check_time(decoded.as_ref().map(|d| d.0), now)?;
    save(app, dom::ID, time, &decoded.map(|d| d.1).unwrap_or_default().to_string()).await
}

/// Stations that identify themselves only by a passkey in the data.
async fn by_passkey(app: &App, input: &Input, data: &Value, passkey: Option<&str>) -> AppResult<Response> {
    let Some(passkey) = passkey else { return fail(400, "Invalid PASSKEY or ID") };
    let find = || app.registry().by_passkey(passkey).cloned();
    let mut station = find();
    if station.is_none() && claim(app, passkey, data, &input.ip).await? {
        station = find();
    }
    save_station(app, station, data, input.now).await?;
    relay(app, input);
    Ok(web::ok())
}

/// `GET /weatherstation/updateweatherstation.php`
pub async fn weather_underground(State(app): State<Shared>, input: Input) -> AppResult<Response> {
    by_passkey(&app, &input, &input.query, input.query["ID"].as_str()).await
}

/// `POST /setData` and `POST /data/report`
pub async fn report(State(app): State<Shared>, input: Input) -> AppResult<Response> {
    by_passkey(&app, &input, &input.body, input.body.get("PASSKEY").and_then(Value::as_str)).await
}

/// `POST /setData/{id}`
pub async fn set_data(State(app): State<Shared>, Path(id): Path<String>, input: Input) -> AppResult<Response> {
    let station = app.registry().get(&id).cloned();
    let Some(station) = station else { return fail(400, "Unknown PASSKEY or ID") };
    let given = input.body.get("PASSKEY").and_then(Value::as_str).or(input.passkey.as_deref());
    // Old stations with the passkey "dummy" send the serial number of the device instead.
    if station.passkey != "dummy" && !given.is_some_and(|g| same(g, &station.passkey)) {
        return fail(401, "Unauthorized: Invalid passkey");
    }
    save_station(&app, Some(station), &input.body, input.now).await?;
    Ok(web::ok())
}

/// `POST /api/ingest/{id}`
pub async fn ingest(State(app): State<Shared>, Path(id): Path<String>, input: Input) -> AppResult<Response> {
    let given = input.passkey.as_deref().filter(|p| !p.is_empty()).or_else(|| input.body.get("PASSKEY").and_then(Value::as_str));
    let Some(given) = given else { return fail(401, "Invalid passkey header/param") };
    let station = app.registry().get(&id).cloned();
    let Some(station) = station else { return fail(400, "Unknown station ID") };
    if !same(given, &station.passkey) {
        return fail(401, "Unauthorized: Invalid passkey");
    }
    save_station(&app, Some(station), &input.body, input.now).await?;
    Ok(web::ok())
}

/// `POST /setDomData`
pub async fn set_dom(State(app): State<Shared>, input: Input) -> AppResult<Response> {
    let given = [input.query.get("PASSKEY"), input.body.get("PASSKEY")].into_iter().flatten().find(|v| js::truthy(v));
    let given = given.map_or(input.passkey.as_deref(), Value::as_str);
    if !given.is_some_and(|g| same(g, &app.cfg.dom_passkey)) {
        return fail(401, "Unauthorized: Invalid DOM_PASSKEY");
    }
    save_dom(&app, &input.body, input.now).await?;
    Ok(web::ok())
}

/// Stations taken over from unknown devices, all together.
const MAX_CLAIMED: i64 = 50;

/// An unknown device gets its own private station, when the administrator allowed it.
async fn claim(app: &App, passkey: &str, data: &Value, ip: &str) -> AppResult<bool> {
    let bridge = app.settings().bridge;
    if app.cfg.shadow || !bridge.auto_claim || !(12..=64).contains(&passkey.encode_utf16().count()) {
        return Ok(false);
    }
    let _one_at_a_time = app.provisioning.lock().await;
    if app.registry().by_passkey(passkey).is_some() {
        return Ok(true);
    }
    let mut redis = app.redis.clone();
    let today = format!("bridge:cap:{ip}:{}", Utc::now().format("%F"));
    let (count, _): (f64, bool) = redis::pipe().atomic().incr(&today, 1).expire(&today, 172_800).query_async(&mut redis).await?;
    if count > bridge.auto_claim_max_per_day {
        return Ok(false);
    }
    const TOTAL: &str = "bridge:claimed:total";
    if redis.get::<_, Option<i64>>(TOTAL).await?.unwrap_or(0) >= MAX_CLAIMED {
        return Ok(false);
    }
    let owner = if bridge.owner_id.is_empty() { app.admin_id().await?.unwrap_or_default() } else { bridge.owner_id };
    let short: String = passkey.chars().take(12).collect();
    let station = Station {
        id: web::random_id(),
        owner,
        place: format!("Intercepted {short}"),
        kind: guess_type(data),
        lat: 0.0,
        lon: 0.0,
        passkey: passkey.into(),
        public: false,
    };
    add(app, station.clone()).await?;
    let () = redis.incr(TOTAL, 1).await?;
    tracing::info!("bridge: new station {} for an unknown device", station.id);
    Ok(true)
}

/// Saves a new station and tells the store process. Call it with `provisioning` locked.
pub async fn add(app: &App, station: Station) -> AppResult<()> {
    insert(&app.pg, &station).await?;
    let id = station.id.clone();
    app.registry_mut().set(station);
    app.publish(registry::CHANGED, &id).await?;
    Ok(())
}

/// Ecowitt is the only one with metric names.
fn guess_type(data: &Value) -> StationType {
    const METRIC: [&str; 13] = [
        "tempc",
        "tempinc",
        "windspeedkmh",
        "windgustkmh",
        "baromrelhpa",
        "baromabshpa",
        "rainratemm",
        "eventrainmm",
        "hourlyrainmm",
        "dailyrainmm",
        "weeklyrainmm",
        "monthlyrainmm",
        "totalrainmm",
    ];
    if METRIC.iter().any(|name| data.get(name).is_some()) { StationType::Ecowitt } else { StationType::Wu }
}

/// Sends the same data on to the cloud of the manufacturer. The station does not wait for it.
fn relay(app: &App, input: &Input) {
    let bridge = app.settings().bridge;
    if app.cfg.shadow || !bridge.forward_upstream {
        return;
    }
    let request = if input.path == "/weatherstation/updateweatherstation.php" {
        app.http.get(format!("{}?{}", bridge.upstream_wu_url, web::to_form(&input.query)))
    } else {
        let (kind, body) = if input.json { ("application/json", input.body.to_string()) } else { ("application/x-www-form-urlencoded", web::to_form(&input.body)) };
        app.http.post(bridge.upstream_ecowitt_url).header("content-type", kind).body(body)
    };
    tokio::spawn(async move {
        match request.send().await {
            Ok(r) if !r.status().is_success() => tracing::warn!("bridge: upstream answered {}", r.status()),
            Ok(_) => {}
            // The address holds the passkey of the station, it must not get into the log.
            Err(e) => tracing::warn!("bridge: relay failed: {}", e.without_url()),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn time_limits() {
        let now = Utc::now();
        assert!(check_time(Some(now - TimeDelta::minutes(59)), now).is_ok() && check_time(Some(now + TimeDelta::minutes(5)), now).is_ok());
        assert!(check_time(Some(now - TimeDelta::hours(1)), now).is_err() && check_time(Some(now + TimeDelta::seconds(301)), now).is_err());
        assert!(check_time(None, now).is_err());
    }

    #[test]
    fn metric_names_mean_ecowitt() {
        assert_eq!(guess_type(&json!({"tempc": "1"})), StationType::Ecowitt);
        assert_eq!(guess_type(&json!({"tempf": "1"})), StationType::Wu);
    }
}
