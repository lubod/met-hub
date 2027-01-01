//! The HTTP side: headers, limits, files, request bodies and the list of addresses.

use crate::app::{App, Shared};
use crate::error::{AppError, AppResult};
use crate::limit::Limiter;
use crate::{api, dom, ingest, js, shadow, sse};
use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::{ConnectInfo, FromRequest, Request, State};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use chrono::{DateTime, Utc};
use http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri, header};
use serde_json::{Map, Value};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tower::ServiceExt;
use tower_http::services::ServeDir;

const MAX_BODY: usize = 32 * 1024;

#[derive(Clone)]
struct Web {
    app: Shared,
    routes: Router,
    files: ServeDir,
    ingest: Arc<Limiter>,
    general: Arc<Limiter>,
}

/// Every address of the server. Devices write them in different letter case and with a slash at
/// the end, so the fixed part is compared without case. Parameters stay as they are.
const PATHS: [&str; 26] = [
    "/health",
    "/events",
    "/setData",
    "/setDomData",
    "/data/report",
    "/weatherstation/updateweatherstation.php",
    "/api/ingest",
    "/api/getLastData/station",
    "/api/getLastData/dom",
    "/api/getTrendData/station",
    "/api/getTrendData/dom",
    "/api/getDailyET0/station",
    "/api/logout",
    "/api/googleLogin",
    "/api/getUserProfile",
    "/api/config",
    "/api/getAllStationsCfg",
    "/api/loadData",
    "/api/loadRainData/station",
    "/api/loadHeatingData/dom",
    "/api/getForecast",
    "/api/getAstronomicalData",
    "/api/addStation",
    "/api/stations/manage",
    "/api/stations",
    "/api/settings",
];
const INGEST_PATHS: [&str; 5] = ["/setData", "/setDomData", "/data/report", "/weatherstation/updateweatherstation.php", "/api/ingest"];

pub fn router(app: Shared) -> Router {
    let routes = Router::new()
        .route("/weatherstation/updateweatherstation.php", get(ingest::weather_underground))
        .route("/setData", post(ingest::report))
        .route("/data/report", post(ingest::report))
        .route("/setData/{id}", post(ingest::set_data))
        .route("/api/ingest/{id}", post(ingest::ingest))
        .route("/setDomData", post(ingest::set_dom))
        .route("/events", get(api::events))
        .route("/api/getLastData/station/{id}", get(api::last))
        .route("/api/getLastData/dom", get(api::last_dom))
        .route("/api/getTrendData/station/{id}", get(api::trend))
        .route("/api/getTrendData/dom", get(api::trend_dom))
        .route("/api/getDailyET0/station/{id}", get(api::daily_water))
        .route("/api/logout", post(api::logout))
        .route("/api/googleLogin", post(api::login))
        .route("/api/getUserProfile", get(api::profile))
        .route("/api/config", get(api::config))
        .route("/api/getAllStationsCfg", get(api::stations))
        .route("/api/loadData", get(api::load))
        .route("/api/loadRainData/station/{id}", get(api::rain))
        .route("/api/loadHeatingData/dom", get(api::heating))
        .route("/api/getForecast", get(api::forecast))
        .route("/api/getAstronomicalData", get(api::astronomy))
        .route("/api/addStation", post(api::add_station))
        .route("/api/stations/manage", get(api::managed))
        .route("/api/stations/{id}", patch(api::edit_station))
        .route("/api/stations/{id}", delete(api::delete_station))
        .route("/api/stations/{id}/access", post(api::share))
        .route("/api/stations/{id}/access", delete(api::unshare))
        .route("/api/settings", get(api::settings))
        .route("/api/settings/{section}", put(api::save_settings))
        .route("/api/settings/retention/run", post(api::run_retention))
        .method_not_allowed_fallback(not_found)
        .fallback(not_found)
        .with_state(app.clone());
    let web = Web { files: ServeDir::new(&app.cfg.html_dir), ingest: Arc::new(Limiter::new(app.cfg.ingest_limit)), general: Arc::new(Limiter::new(1000)), routes, app };
    Router::new().fallback(entry).with_state(web)
}

async fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "Not Found").into_response()
}

/// Everything goes through here.
async fn entry(State(web): State<Web>, ConnectInfo(peer): ConnectInfo<SocketAddr>, req: Request) -> Response {
    let preflight = (req.method() == Method::OPTIONS).then(|| req.headers().get(header::ACCESS_CONTROL_REQUEST_HEADERS).cloned());
    let mut res = match &preflight {
        Some(_) => StatusCode::NO_CONTENT.into_response(),
        None => answer(&web, peer, req).await,
    };
    let headers = res.headers_mut();
    for (name, value) in SECURITY_HEADERS {
        headers.insert(HeaderName::from_static(name), HeaderValue::from_static(value));
    }
    if let Ok(origin) = HeaderValue::from_str(&web.app.cfg.cors_origin) {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    if let Some(asked) = preflight {
        headers.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET,HEAD,PUT,PATCH,POST,DELETE"));
        if let Some(asked) = asked {
            headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, asked);
        }
    }
    res
}

async fn answer(web: &Web, peer: SocketAddr, mut req: Request) -> Response {
    let Some(path) = canonical(req.uri().path()) else {
        if let Some(file) = file(web, req.method(), req.uri().path(), req.headers()).await {
            return file;
        }
        let (headers, allowed) = web.general.hit(&client_ip(req.headers(), peer), Instant::now());
        return with(headers, if allowed { not_found().await } else { too_many(false) });
    };
    if path == "/health" {
        return json(&serde_json::json!({ "status": "ok" }));
    }
    let ip = client_ip(req.headers(), peer);
    let is_ingest = INGEST_PATHS.iter().any(|p| is_under(&path, p));
    let (mut headers, mut allowed) = (HeaderMap::new(), true);
    if is_ingest {
        (headers, allowed) = web.ingest.hit(&ip, Instant::now());
    }
    if allowed {
        let (general, ok) = web.general.hit(&ip, Instant::now());
        headers.extend(general);
        if !ok {
            return with(headers, too_many(false));
        }
    } else {
        return with(headers, too_many(true));
    }
    if web.app.cfg.shadow && !is_ingest && !matches!(*req.method(), Method::GET | Method::HEAD) && !matches!(path.as_str(), "/api/googleLogin" | "/api/logout") {
        return with(headers, shadow::refuse::<Response>().into_response());
    }
    let query = req.uri().query().map(|q| format!("?{q}")).unwrap_or_default();
    if let Ok(uri) = Uri::try_from(format!("{path}{query}")) {
        *req.uri_mut() = uri;
    }
    req.extensions_mut().insert(ClientIp(ip));
    let res = web.routes.clone().oneshot(req).await.unwrap_or_else(|e| match e {});
    with(headers, res)
}

fn with(headers: HeaderMap, mut res: Response) -> Response {
    res.headers_mut().extend(headers);
    res
}

fn too_many(ingest: bool) -> Response {
    let mut res = if ingest {
        json(&serde_json::json!({ "code": 429, "msg": "Too many ingestion requests from this IP" }))
    } else {
        "Too many requests, please try again later.".into_response()
    };
    *res.status_mut() = StatusCode::TOO_MANY_REQUESTS;
    res
}

fn is_under(path: &str, prefix: &str) -> bool {
    path.strip_prefix(prefix).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// The address as the routes know it, or nothing when it is not one of ours.
fn canonical(path: &str) -> Option<String> {
    let trimmed = path.strip_suffix('/').unwrap_or(path);
    PATHS.iter().find_map(|known| {
        let (start, rest) = trimmed.split_at_checked(known.len())?;
        (start.eq_ignore_ascii_case(known) && (rest.is_empty() || rest.starts_with('/'))).then(|| format!("{known}{rest}"))
    })
}

/// The reverse proxy adds the address it saw to the end of the header, the rest may be made up.
fn client_ip(headers: &HeaderMap, peer: SocketAddr) -> String {
    let forwarded = headers.get_all("x-forwarded-for").iter().next_back().and_then(|h| h.to_str().ok());
    forwarded.and_then(|h| h.rsplit(',').next()).map(str::trim).filter(|ip| !ip.is_empty()).map_or_else(|| peer.ip().to_canonical().to_string(), Into::into)
}

/// Files of the web application. `/settings` is a page inside it.
async fn file(web: &Web, method: &Method, path: &str, headers: &HeaderMap) -> Option<Response> {
    if !matches!(*method, Method::GET | Method::HEAD) {
        return None;
    }
    let path = if path.trim_end_matches('/') == "/settings" { "/index.html" } else { path };
    if path.split('/').any(|part| part.starts_with('.')) {
        return None;
    }
    let mut ask = Request::builder().method(method).uri(path).body(Body::empty()).ok()?;
    *ask.headers_mut() = headers.clone();
    let mut res = web.files.clone().oneshot(ask).await.ok()?.map(Body::new);
    if matches!(res.status(), StatusCode::NOT_FOUND | StatusCode::BAD_REQUEST | StatusCode::METHOD_NOT_ALLOWED) {
        return None;
    }
    // The browser asks every time whether a file has changed. These must not even be shown before that.
    let name = path.rsplit('/').next().unwrap_or_default();
    let strict = matches!(name, "" | "index.html" | "sw.js" | "index.js" | "index.css" | "tailwind.css");
    let immutable = path.starts_with("/assets/");
    let cache = if strict {
        "no-cache"
    } else if immutable {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=0"
    };
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    let kind = res.headers().get(header::CONTENT_TYPE).and_then(|k| k.to_str().ok()).unwrap_or_default().to_owned();
    if (kind.starts_with("text/") || kind.ends_with("javascript") || kind.ends_with("json"))
        && !kind.contains("charset")
        && let Ok(kind) = HeaderValue::from_str(&format!("{kind}; charset=utf-8"))
    {
        res.headers_mut().insert(header::CONTENT_TYPE, kind);
    }
    Some(res)
}

#[derive(Clone)]
struct ClientIp(String);

/// A request with its query and body read the way the devices need it: whatever cannot be
/// understood is an empty object, and only broken or too long data is refused.
pub struct Input {
    pub path: String,
    pub query: Value,
    pub body: Value,
    pub json: bool,
    /// The `x-passkey` header.
    pub passkey: Option<String>,
    pub ip: String,
    /// When the request came. A shadow server gets the time from the live one.
    pub now: DateTime<Utc>,
}

impl FromRequest<Shared> for Input {
    type Rejection = AppError;

    async fn from_request(req: Request, app: &Shared) -> AppResult<Self> {
        let (parts, body) = req.into_parts();
        let header = |name: &str| parts.headers.get(name).and_then(|v| v.to_str().ok());
        let kind = header("content-type").and_then(|k| k.split(';').next()).unwrap_or_default().trim().to_ascii_lowercase();
        let (is_json, is_form) = (kind == "application/json", kind == "application/x-www-form-urlencoded");
        let body = if is_json || is_form {
            if header("content-encoding").is_some_and(|e| !e.eq_ignore_ascii_case("identity")) {
                return Err(AppError::Body(415));
            }
            let read = tokio::time::timeout(Duration::from_secs(30), to_bytes(body, MAX_BODY)).await;
            let bytes = read.map_err(|_| AppError::Body(408))?.map_err(|_| AppError::Body(413))?;
            let text = String::from_utf8_lossy(&bytes);
            if is_form { form(&text, 1000)? } else { json_body(text.trim_start_matches('\u{feff}'))? }
        } else {
            Value::Object(Map::new())
        };
        let received = header("x-shadow-received-at").filter(|_| app.cfg.shadow).and_then(|t| DateTime::from_timestamp_millis(t.parse().ok()?));
        Ok(Self {
            path: parts.uri.path().to_owned(),
            query: form(parts.uri.query().unwrap_or_default(), usize::MAX)?,
            body,
            json: is_json,
            passkey: header("x-passkey").map(Into::into),
            ip: parts.extensions.get::<ClientIp>().map(|ip| ip.0.clone()).unwrap_or_default(),
            now: received.unwrap_or_else(Utc::now),
        })
    }
}

fn json_body(text: &str) -> AppResult<Value> {
    if text.is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    serde_json::from_str(text).ok().filter(|v: &Value| v.is_object() || v.is_array()).ok_or(AppError::Body(400))
}

/// `a=1&b=2`; a name that repeats becomes a list.
fn form(text: &str, limit: usize) -> AppResult<Value> {
    let mut out = Map::new();
    for (i, (name, value)) in form_urlencoded::parse(text.as_bytes()).enumerate() {
        if i >= limit {
            return Err(AppError::Body(413));
        }
        let value = Value::String(value.into_owned());
        match out.get_mut(name.as_ref()) {
            None => {
                out.insert(name.into_owned(), value);
            }
            Some(Value::Array(list)) => list.push(value),
            Some(first) => *first = Value::Array(vec![first.take(), value]),
        }
    }
    Ok(out.into())
}

pub fn to_form(data: &Value) -> String {
    let mut out = form_urlencoded::Serializer::new(String::new());
    for (name, value) in data.as_object().into_iter().flatten() {
        out.append_pair(name, &js::string(value));
    }
    out.finish()
}

pub fn json(data: &impl serde::Serialize) -> Response {
    match serde_json::to_string(data) {
        Ok(text) => ([(header::CONTENT_TYPE, "application/json; charset=utf-8")], text).into_response(),
        Err(e) => AppError::from(e).into_response(),
    }
}

pub fn ok() -> Response {
    "OK".into_response()
}

pub fn random_id() -> String {
    hex::encode(rand::random::<[u8; 4]>())
}

/// Tells open pages about new data, but only those that may see the station.
pub fn announce(app: &App, id: &str, event: &str) {
    let registry = app.registry();
    app.sse.send(id, event, |v: &sse::Viewer| {
        v.admin
            || registry.is_public(id)
            || v.user.as_ref().is_some_and(|(user, email)| {
                registry.owned_by(user).any(|s| s.id == id) || registry.is_shared_with(id, email) || (id == dom::ID && is_dom_user(app, email))
            })
    });
}

pub fn is_dom_user(app: &App, email: &str) -> bool {
    !app.cfg.dom_email.is_empty() && email.trim().to_lowercase() == app.cfg.dom_email
}

const SECURITY_HEADERS: [(&str, &str); 14] = [
    (
        "content-security-policy",
        "default-src 'self';base-uri 'self';font-src 'self' https: data:;form-action 'self';frame-ancestors 'self' chatademian.com *.chatademian.com;\
         img-src 'self' *.openstreetmap.org unpkg.com data:;object-src 'none';script-src 'self' *.google.com *.chatademian.com;script-src-attr 'none';\
         style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests;frame-src 'self' *.google.com *.chatademian.com;\
         connect-src 'self' *.google.com;worker-src 'self' blob:",
    ),
    ("cross-origin-opener-policy", "same-origin-allow-popups"),
    ("cross-origin-resource-policy", "same-origin"),
    ("origin-agent-cluster", "?1"),
    ("referrer-policy", "no-referrer"),
    ("strict-transport-security", "max-age=31536000; includeSubDomains"),
    ("x-content-type-options", "nosniff"),
    ("x-dns-prefetch-control", "off"),
    ("x-download-options", "noopen"),
    ("x-frame-options", "SAMEORIGIN"),
    ("x-permitted-cross-domain-policies", "none"),
    ("x-xss-protection", "0"),
    ("access-control-allow-credentials", "true"),
    ("vary", "Origin"),
];

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn addresses_as_devices_write_them() {
        for (given, want) in [
            ("/data/report/", "/data/report"),
            ("/DATA/Report", "/data/report"),
            ("/setdata/AbC", "/setData/AbC"),
            ("/setDomData", "/setDomData"),
            ("/api/stations/manage", "/api/stations/manage"),
            ("/api/stations/x/access/", "/api/stations/x/access"),
            ("/HEALTH", "/health"),
        ] {
            assert_eq!(canonical(given).as_deref(), Some(want), "{given}");
        }
        for other in ["/", "/index.js", "/setDataX", "/settings", "/healthy", "/áéí"] {
            assert_eq!(canonical(other), None, "{other}");
        }
    }

    #[test]
    fn client_address_is_the_one_added_by_the_proxy() {
        let peer = "[::ffff:10.0.0.1]:5".parse().unwrap();
        let mut h = HeaderMap::new();
        assert_eq!(client_ip(&h, peer), "10.0.0.1");
        h.append("x-forwarded-for", "1.1.1.1, 2.2.2.2".parse().unwrap());
        assert_eq!(client_ip(&h, peer), "2.2.2.2");
    }

    #[test]
    fn forms() {
        assert_eq!(form("a=1+2&b=%C3%A1&a=3&c", 10).unwrap(), json!({"a": ["1 2", "3"], "b": "á", "c": ""}));
        assert!(form("a=1&b=2", 1).is_err());
        assert_eq!(to_form(&json!({"a": "1 2", "b": 5.0, "c": true})), "a=1+2&b=5&c=true");
    }
}
