//! Requests of the web application.

use crate::app::{App, Shared};
use crate::auth::{self, Admin, SignedIn, User, Visitor, is_admin};
use crate::error::{AppResult, fail};
use crate::registry::{self, Patch, Station, last_key, trend_key};
use crate::station::{self, StationType};
use crate::web::{Input, is_dom_user, json, random_id};
use crate::{dom, history, ingest, js, settings, sse, store};
use axum::body::Body;
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use chrono::{TimeDelta, Utc};
use http::{HeaderMap, header};
use redis::AsyncCommands;
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::LazyLock;
use ts_rs::TS;

#[derive(Clone, Copy, PartialEq)]
enum Level {
    /// The current values.
    View,
    /// Charts of the past.
    History,
    /// Changes of the station.
    Owner,
}

async fn check_access(app: &App, user: Option<&User>, id: &str, level: Level) -> AppResult<()> {
    if id != dom::ID && app.registry().get(id).is_none() {
        return fail(400, "Invalid params");
    }
    let admin = is_admin(app, user).await?;
    let r = app.registry();
    let allowed = admin
        || user.is_some_and(|u| r.owned_by(&u.id).any(|s| s.id == id) || (level != Level::Owner && is_shared(app, &r, id, u)))
        || (level == Level::View && r.is_public(id));
    if allowed { Ok(()) } else { fail(403, "Access issue") }
}

fn is_shared(app: &App, r: &registry::Registry, id: &str, user: &User) -> bool {
    r.is_shared_with(id, &user.email) || (id == dom::ID && is_dom_user(app, &user.email))
}

/// `dom` without a row in the configuration has only its own addresses.
fn must_exist(app: &App, id: &str) -> AppResult<Station> {
    app.registry().get(id).cloned().map_or_else(|| fail(400, "Invalid params"), Ok)
}

// Live data

pub async fn events(State(app): State<Shared>, Visitor(user): Visitor, headers: HeaderMap) -> AppResult<Response> {
    if headers.get(header::ACCEPT).is_none_or(|a| a != "text/event-stream") {
        return Ok(json(&serde_json::json!({ "message": "Ok" })));
    }
    let admin = is_admin(&app, user.as_ref()).await?;
    let stream = app.sse.connect(sse::Viewer { user: user.map(|u| (u.id, u.email)), admin });
    let headers = [(header::CONTENT_TYPE, "text/event-stream"), (header::CACHE_CONTROL, "no-cache")];
    Ok((headers, Body::from_stream(stream)).into_response())
}

async fn last_of(app: &App, id: &str) -> AppResult<Response> {
    let text: Option<String> = app.redis.clone().get(last_key(id)).await?;
    Ok(json(&text.and_then(|t| serde_json::from_str::<Value>(&t).ok())))
}

pub async fn last(State(app): State<Shared>, Visitor(user): Visitor, Path(id): Path<String>) -> AppResult<Response> {
    check_access(&app, user.as_ref(), &id, Level::View).await?;
    must_exist(&app, &id)?;
    last_of(&app, &id).await
}

pub async fn last_dom(State(app): State<Shared>, Visitor(user): Visitor) -> AppResult<Response> {
    check_access(&app, user.as_ref(), dom::ID, Level::View).await?;
    last_of(&app, dom::ID).await
}

async fn trend_of(app: &App, id: &str, kind: StationType) -> AppResult<Response> {
    let now = Utc::now().timestamp_millis();
    let items: Vec<String> = app.redis.clone().zrangebyscore(trend_key(id), now - 3_600_000, now).await?;
    Ok(json(&match kind {
        _ if items.is_empty() => Value::Null,
        StationType::Dom => dom::trend(&items),
        _ => station::trend(&items),
    }))
}

pub async fn trend(State(app): State<Shared>, Visitor(user): Visitor, Path(id): Path<String>) -> AppResult<Response> {
    check_access(&app, user.as_ref(), &id, Level::View).await?;
    let kind = must_exist(&app, &id)?.kind;
    trend_of(&app, &id, kind).await
}

pub async fn trend_dom(State(app): State<Shared>, Visitor(user): Visitor) -> AppResult<Response> {
    check_access(&app, user.as_ref(), dom::ID, Level::View).await?;
    trend_of(&app, dom::ID, StationType::Dom).await
}

pub async fn daily_water(State(app): State<Shared>, Visitor(user): Visitor, Path(id): Path<String>) -> AppResult<Response> {
    check_access(&app, user.as_ref(), &id, Level::View).await?;
    let lat = must_exist(&app, &id)?.lat;
    let key = format!("ET0_DAILY_CACHE_{id}");
    let mut redis = app.redis.clone();
    let cached: Option<String> = redis.get(&key).await?;
    if let Some(v) = cached.and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
        return Ok(json(&v));
    }
    let fresh = history::daily_water(&app.pg, &id, lat, Utc::now()).await?;
    let () = redis.set_ex(key, fresh.to_string(), 60).await?;
    Ok(json(&fresh))
}

// History

pub async fn load(State(app): State<Shared>, Visitor(user): Visitor, input: Input) -> AppResult<Response> {
    let get = |name: &str| input.query.get(name).and_then(Value::as_str);
    let Some(id) = get("stationID").filter(|id| !id.is_empty()) else { return fail(400, "Invalid params") };
    check_access(&app, user.as_ref(), id, Level::History).await?;
    let (Some(start), Some(end), Some(measurement)) = (get("start"), get("end"), get("measurement")) else { return fail(400, "Invalid params") };
    let (Some(start), Some(end)) = (js::date_from_str(start), js::date_from_str(end)) else { return fail(400, "Invalid date params") };
    if start >= end {
        return fail(400, "start must be before end");
    }
    if end - start > TimeDelta::days(366) {
        return fail(400, "Date range too large (max 366 days)");
    }
    let lat = app.registry().get(id).map(|s| s.lat);
    Ok(json(&history::load(&app.pg, id, lat, start, end, measurement).await?))
}

pub async fn rain(State(app): State<Shared>, Visitor(user): Visitor, Path(id): Path<String>) -> AppResult<Response> {
    check_access(&app, user.as_ref(), &id, Level::History).await?;
    if id == dom::ID {
        return fail(400, "Rain data not supported for dom");
    }
    Ok(json(&history::rain(&app.pg, &id).await?))
}

pub async fn heating(State(app): State<Shared>, Visitor(user): Visitor, input: Input) -> AppResult<Response> {
    check_access(&app, user.as_ref(), dom::ID, Level::History).await?;
    let powers: HashMap<String, f64> =
        dom::rooms().filter_map(|room| Some((room.to_owned(), js::parse_float(input.query.get(room)?.as_str()?)))).filter(|(_, power)| power.is_finite()).collect();
    Ok(json(&history::heating(&app.pg, &powers).await))
}

// Forecast

fn coordinates(input: &Input) -> AppResult<(f64, f64)> {
    let (Some(lat), Some(lon)) = (input.query.get("lat"), input.query.get("lon")) else { return fail(400, "Invalid params") };
    let (lat, lon) = (js::parse_float_value(lat), js::parse_float_value(lon));
    if is_latitude(lat) && is_longitude(lon) { Ok((lat, lon)) } else { fail(400, "Invalid lat/lon") }
}

fn is_latitude(x: f64) -> bool {
    (-90.0..=90.0).contains(&x)
}

fn is_longitude(x: f64) -> bool {
    (-180.0..=180.0).contains(&x)
}

pub async fn forecast(State(app): State<Shared>, input: Input) -> AppResult<Response> {
    let (lat, lon) = coordinates(&input)?;
    Ok(json(&crate::forecast::forecast(&app, lat, lon).await))
}

pub async fn astronomy(State(app): State<Shared>, input: Input) -> AppResult<Response> {
    let Some(date) = input.query.get("date") else { return fail(400, "Invalid params") };
    let (lat, lon) = coordinates(&input)?;
    let Some(date) = js::date_from_value(date) else { return fail(400, "Invalid date") };
    Ok(json(&crate::forecast::astronomy(&app, lat, lon, date).await))
}

// Login

pub async fn logout(State(app): State<Shared>) -> Response {
    ([(header::SET_COOKIE, auth::clear_cookie(&app))], json(&serde_json::json!({}))).into_response()
}

pub async fn login(State(app): State<Shared>, input: Input) -> AppResult<Response> {
    let Some(token) = input.body.get("token").and_then(Value::as_str).filter(|t| !t.trim().is_empty()) else { return fail(400, "Missing token") };
    let (user, cookie) = auth::login(&app, token).await?;
    Ok(([(header::SET_COOKIE, cookie)], json(&user)).into_response())
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct Profile {
    user: User,
    #[serde(rename = "isAdmin")]
    is_admin: bool,
}

pub async fn profile(State(app): State<Shared>, Visitor(user): Visitor) -> AppResult<Response> {
    let is_admin = is_admin(&app, user.as_ref()).await?;
    Ok(json(&user.map(|user| Profile { user, is_admin })))
}

pub async fn config(State(app): State<Shared>) -> Response {
    json(&serde_json::json!({ "googleClientId": app.cfg.client_id }))
}

// Stations

#[derive(Serialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct StationSummary {
    id: String,
    #[serde(serialize_with = "js::ser_num")]
    lat: f64,
    #[serde(serialize_with = "js::ser_num")]
    lon: f64,
    place: String,
    #[serde(rename = "type")]
    kind: StationType,
    public: bool,
    can_view_history: bool,
    /// Only for the owner and the administrator.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    owner: Option<String>,
}

/// Stations the visitor may see: all for the administrator, otherwise own, shared and public ones.
pub async fn stations(State(app): State<Shared>, Visitor(user): Visitor) -> AppResult<Response> {
    let admin = is_admin(&app, user.as_ref()).await?;
    let r = app.registry();
    let owns = |s: &Station| user.as_ref().is_some_and(|u| !u.id.is_empty() && u.id == s.owner);
    let shared = |s: &Station| user.as_ref().is_some_and(|u| is_shared(&app, &r, &s.id, u));
    let mut list: Vec<(u8, StationSummary)> = r
        .iter()
        .filter_map(|s| {
            let (owns, shared) = (owns(s), shared(s));
            let order = if admin {
                0
            } else if owns {
                1
            } else if shared {
                2
            } else if s.public {
                3
            } else {
                return None;
            };
            let item = StationSummary {
                id: s.id.clone(),
                lat: s.lat,
                lon: s.lon,
                place: s.place.clone(),
                kind: s.kind,
                public: s.public,
                can_view_history: admin || owns || shared,
                owner: (owns || admin).then(|| s.owner.clone()),
            };
            Some((order, item))
        })
        .collect();
    list.sort_by_key(|(order, _)| *order);
    if let Some(u) = user.as_ref().filter(|u| is_dom_user(&app, &u.email) && r.get(dom::ID).is_none()) {
        let dom = StationSummary {
            id: dom::ID.into(),
            lat: 0.0,
            lon: 0.0,
            place: "Dom".into(),
            kind: StationType::Dom,
            public: false,
            can_view_history: true,
            owner: Some(u.id.clone()),
        };
        list.push((4, dom));
    }
    Ok(json(&list.into_iter().map(|(_, s)| s).collect::<Vec<_>>()))
}

/// A station on the settings page.
#[derive(Serialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ManagedStation {
    id: String,
    place: String,
    #[serde(rename = "type")]
    kind: StationType,
    #[serde(serialize_with = "js::ser_num")]
    lat: f64,
    #[serde(serialize_with = "js::ser_num")]
    lon: f64,
    public: bool,
    owner: String,
    owner_email: String,
    shared_with: Vec<String>,
    can_delete: bool,
}

async fn manage(app: &App, stations: Vec<Station>) -> AppResult<Vec<ManagedStation>> {
    let owners: Vec<String> = stations.iter().map(|s| s.owner.clone()).collect();
    let emails: HashMap<String, String> =
        sqlx::query_as::<_, (String, String)>("SELECT id, email FROM public.users WHERE id = ANY($1)").bind(owners).fetch_all(&app.pg).await?.into_iter().collect();
    let r = app.registry();
    Ok(stations
        .into_iter()
        .map(|s| ManagedStation {
            owner_email: emails.get(&s.owner).cloned().unwrap_or_default(),
            shared_with: r.shared_emails(&s.id),
            can_delete: s.id != dom::ID,
            id: s.id,
            place: s.place,
            kind: s.kind,
            lat: s.lat,
            lon: s.lon,
            public: s.public,
            owner: s.owner,
        })
        .collect())
}

pub async fn managed(State(app): State<Shared>, SignedIn(user): SignedIn) -> AppResult<Response> {
    let admin = is_admin(&app, Some(&user)).await?;
    let list: Vec<Station> = app.registry().iter().filter(|s| admin || s.owner == user.id).cloned().collect();
    Ok(json(&manage(&app, list).await?))
}

fn place_name(v: &Value) -> AppResult<String> {
    let name = js::string(v).trim().to_owned();
    if name.is_empty() {
        return fail(400, "Empty place name");
    }
    if name.encode_utf16().count() > 100 {
        return fail(400, "Place name too long");
    }
    Ok(name)
}

pub async fn add_station(State(app): State<Shared>, SignedIn(user): SignedIn, input: Input) -> AppResult<Response> {
    let get = |name: &str| input.body.get(name).filter(|v| !v.is_null());
    let (Some(lat), Some(lon), Some(place), Some(kind)) = (get("lat"), get("lon"), get("place"), get("type")) else { return fail(400, "Invalid params") };
    let allowed = [StationType::GoGenMe3900, StationType::Wu, StationType::Ecowitt, StationType::Json];
    let Some(kind) = kind.as_str().and_then(StationType::parse).filter(|k| allowed.contains(k)) else {
        return fail(400, format!("Unknown station type {}", js::string(kind)));
    };
    let (lat, lon) = (js::parse_float_value(lat), js::parse_float_value(lon));
    if !is_latitude(lat) || !is_longitude(lon) {
        return fail(400, "Invalid lat/lon values");
    }
    let place = place_name(place)?;
    let passkey = get("passkey").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
    if passkey.encode_utf16().count() < 12 {
        return fail(400, "Passkey must be at least 12 characters");
    }
    let public = get("public").and_then(Value::as_bool).unwrap_or(true);

    let _one_at_a_time = app.provisioning.lock().await;
    if app.registry().by_passkey(&passkey).is_some() {
        return fail(400, "Station with this passkey already exists");
    }
    if app.registry().owned_by(&user.id).count() >= 3 {
        return fail(400, "Max number of stations per user reached");
    }
    let id = random_id();
    ingest::add(&app, Station { id: id.clone(), owner: user.id, place, kind, lat, lon, passkey, public }).await?;
    tracing::info!("new station {id}");
    Ok(json(&serde_json::json!({ "id": id })))
}

pub async fn edit_station(State(app): State<Shared>, SignedIn(user): SignedIn, Path(id): Path<String>, input: Input) -> AppResult<Response> {
    check_access(&app, Some(&user), &id, Level::Owner).await?;
    let mut patch = Patch::default();
    if let Some(v) = input.body.get("place") {
        patch.place = Some(place_name(v)?);
    }
    if let Some(v) = input.body.get("public") {
        let Some(public) = v.as_bool() else { return fail(400, "public must be boolean") };
        if id == dom::ID && public {
            return fail(400, "Cannot make dom station public");
        }
        patch.public = Some(public);
    }
    for (name, valid, field) in [("lat", is_latitude as fn(f64) -> bool, &mut patch.lat), ("lon", is_longitude, &mut patch.lon)] {
        if let Some(v) = input.body.get(name) {
            let number = js::parse_float_value(v);
            if !valid(number) {
                return fail(400, "Invalid lat/lon values");
            }
            *field = Some(number);
        }
    }
    if patch.is_empty() {
        return fail(400, "No valid fields to update");
    }
    let Some(station) = registry::update(&app.pg, &id, &patch).await? else { return fail(404, "Station not found") };
    app.registry_mut().set(station.clone());
    app.publish(registry::CHANGED, &id).await?;
    Ok(json(&manage(&app, vec![station]).await?.pop()))
}

/// Removes the station and its live data. The table with history stays.
pub async fn delete_station(State(app): State<Shared>, SignedIn(user): SignedIn, Path(id): Path<String>) -> AppResult<Response> {
    check_access(&app, Some(&user), &id, Level::Owner).await?;
    if id == dom::ID {
        return fail(400, "Cannot delete dom station");
    }
    if !registry::delete(&app.pg, &id).await? {
        return fail(404, "Station not found");
    }
    app.registry_mut().remove(&id);
    let keys = [last_key(&id), trend_key(&id), registry::raw_key(&id)];
    if let Err(e) = app.redis.clone().del::<_, ()>(&keys).await {
        tracing::warn!("live data of the deleted station {id}: {e}");
    }
    app.publish(registry::CHANGED, &format!("deleted:{id}")).await?;
    Ok(json(&serde_json::json!({ "deleted": id })))
}

fn access_reply(app: &App, id: &str) -> Response {
    json(&serde_json::json!({ "stationId": id, "sharedWith": app.registry().shared_emails(id) }))
}

pub async fn share(State(app): State<Shared>, SignedIn(user): SignedIn, Path(id): Path<String>, input: Input) -> AppResult<Response> {
    static EMAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[^\s@]+@[^\s@]+\.[^\s@]+$").unwrap());
    check_access(&app, Some(&user), &id, Level::Owner).await?;
    let email = input.body.get("email").filter(|v| !v.is_null()).map(js::string).unwrap_or_default().trim().to_lowercase();
    if email.len() > 254 || !EMAIL.is_match(&email) {
        return fail(400, "Invalid email address");
    }
    let current = app.registry().shared_emails(&id);
    if !current.contains(&email) && current.len() >= 50 {
        return fail(400, "Max shared users per station reached");
    }
    registry::grant(&app.pg, &id, &email, &user.email).await?;
    app.registry_mut().grant(&id, &email);
    app.publish(registry::CHANGED, &format!("acl:{id}")).await?;
    Ok(access_reply(&app, &id))
}

pub async fn unshare(State(app): State<Shared>, SignedIn(user): SignedIn, Path(id): Path<String>, input: Input) -> AppResult<Response> {
    check_access(&app, Some(&user), &id, Level::Owner).await?;
    let given = [&input.body, &input.query].into_iter().find_map(|v| v.get("email").filter(|e| !e.is_null()));
    let email = given.map(js::string).unwrap_or_default().trim().to_lowercase();
    if email.is_empty() {
        return fail(400, "Invalid email address");
    }
    registry::revoke(&app.pg, &id, &email).await?;
    app.registry_mut().revoke(&id, &email);
    app.publish(registry::CHANGED, &format!("acl:{id}")).await?;
    Ok(access_reply(&app, &id))
}

// Settings

#[derive(Serialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    retention_last_run: Option<String>,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct SettingsReply {
    settings: settings::Settings,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    runtime: Option<Runtime>,
}

pub async fn settings(State(app): State<Shared>, Admin(_): Admin) -> AppResult<Response> {
    let retention_last_run = app.redis.clone().get(store::LAST_RUN).await?;
    Ok(json(&SettingsReply { settings: app.settings(), runtime: Some(Runtime { retention_last_run }) }))
}

pub async fn save_settings(State(app): State<Shared>, Admin(user): Admin, Path(section): Path<String>, input: Input) -> AppResult<Response> {
    let mut next = app.settings();
    let value = next.apply(&section, &input.body)?;
    settings::save(&app.pg, &section, &value, &user.email).await?;
    app.set_settings(next.clone());
    app.publish(settings::CHANGED, &section).await?;
    Ok(json(&SettingsReply { settings: next, runtime: None }))
}

pub async fn run_retention(State(app): State<Shared>, Admin(_): Admin) -> AppResult<Response> {
    Ok(json(&store::delete_old(&app).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_of_coordinates() {
        assert!(is_latitude(-90.0) && !is_latitude(90.1) && !is_latitude(f64::NAN) && is_longitude(180.0) && !is_longitude(-181.0));
    }
}
