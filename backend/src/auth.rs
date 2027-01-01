//! Login with a Google account and our own session cookie.

use crate::app::{App, Shared};
use crate::error::{AppError, AppResult, fail};
use crate::shadow;
use axum::extract::FromRequestParts;
use chrono::Utc;
use http::request::Parts;
use http::{HeaderMap, header};
use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation, decode, decode_header, encode};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use ts_rs::TS;

const SESSION_SECONDS: i64 = 60 * 60 * 24 * 7;

#[derive(Serialize, Deserialize)]
struct Claims {
    id: String,
    exp: i64,
    #[serde(default)]
    iat: i64,
}

#[derive(Clone, Debug, Serialize, TS)]
#[ts(export)]
pub struct User {
    pub id: String,
    pub given_name: String,
    pub family_name: String,
    pub email: String,
    /// Start and end of the session in milliseconds.
    #[serde(rename = "createdAt")]
    #[ts(type = "number")]
    pub created_at: i64,
    #[serde(rename = "expiresAt")]
    #[ts(type = "number")]
    pub expires_at: i64,
}

/// The signed-in user of a request, if any.
pub struct Visitor(pub Option<User>);

/// A request that makes no sense without a login.
pub struct SignedIn(pub User);

/// Only the administrator.
pub struct Admin(pub User);

impl FromRequestParts<Shared> for Visitor {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, app: &Shared) -> AppResult<Self> {
        Ok(Self(session(app, &parts.headers).await?))
    }
}

impl FromRequestParts<Shared> for SignedIn {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, app: &Shared) -> AppResult<Self> {
        session(app, &parts.headers).await?.map_or_else(|| fail(401, "Auth issue"), |u| Ok(Self(u)))
    }
}

impl FromRequestParts<Shared> for Admin {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, app: &Shared) -> AppResult<Self> {
        let SignedIn(user) = SignedIn::from_request_parts(parts, app).await?;
        if is_admin(app, Some(&user)).await? { Ok(Self(user)) } else { fail(403, "Admins only") }
    }
}

pub async fn is_admin(app: &App, user: Option<&User>) -> AppResult<bool> {
    Ok(match user {
        Some(u) => app.admin_id().await?.is_some_and(|a| a == u.id),
        None => false,
    })
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get_all(header::COOKIE).iter().filter_map(|h| h.to_str().ok()).flat_map(|h| h.split(';')).find_map(|c| c.trim().strip_prefix(name)?.strip_prefix('='))
}

async fn session(app: &App, headers: &HeaderMap) -> AppResult<Option<User>> {
    let Some(claims) = cookie(headers, "jwt").and_then(|t| verify(t, &app.cfg.jwt_secret)) else { return Ok(None) };
    let row: Option<(String, String, String, String)> =
        sqlx::query_as("SELECT id, given_name, family_name, email FROM public.users WHERE id = $1").bind(&claims.id).fetch_optional(&app.pg).await?;
    Ok(row.map(|(id, given_name, family_name, email)| User { id, given_name, family_name, email, created_at: claims.iat * 1000, expires_at: claims.exp * 1000 }))
}

fn verify(token: &str, secret: &str) -> Option<Claims> {
    let mut rules = Validation::new(Algorithm::HS256);
    rules.leeway = 0;
    decode::<Claims>(token, &DecodingKey::from_secret(secret.as_bytes()).ok()?, &rules).ok().map(|d| d.claims)
}

pub fn clear_cookie(app: &App) -> String {
    format!("jwt=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly{}; SameSite=Lax", secure(app))
}

fn secure(app: &App) -> &'static str {
    if app.cfg.secure_cookies { "; Secure" } else { "" }
}

#[derive(Deserialize)]
struct GoogleClaims {
    sub: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    email_verified: bool,
    #[serde(default)]
    given_name: String,
    #[serde(default)]
    family_name: String,
}

/// Checks a Google token, remembers the user and returns the profile with a session cookie.
pub async fn login(app: &App, google_token: &str) -> AppResult<(User, String)> {
    let Some(g) = google_claims(app, google_token).await else { return fail(401, "Invalid Google token") };
    if !g.email_verified {
        return fail(401, "Email not verified");
    }
    if app.cfg.shadow {
        let known: Option<String> = sqlx::query_scalar("SELECT id FROM public.users WHERE id = $1").bind(&g.sub).fetch_optional(&app.pg).await?;
        if known.is_none() {
            return shadow::refuse();
        }
    } else {
        remember(&app.pg, &g).await?;
    }
    let now = Utc::now();
    let claims = Claims { id: g.sub.clone(), exp: now.timestamp() + SESSION_SECONDS, iat: now.timestamp() };
    let token = encode(&Header::new(Algorithm::HS256), &claims, &EncodingKey::from_secret(app.cfg.jwt_secret.as_bytes())?)?;
    let end = now + chrono::TimeDelta::seconds(SESSION_SECONDS);
    let cookie = format!("jwt={token}; Path=/; Expires={}; HttpOnly{}; SameSite=Lax", end.format("%a, %d %b %Y %H:%M:%S GMT"), secure(app));
    let user =
        User { id: g.sub, given_name: g.given_name, family_name: g.family_name, email: g.email, created_at: now.timestamp_millis(), expires_at: end.timestamp_millis() };
    Ok((user, cookie))
}

async fn remember(pg: &PgPool, g: &GoogleClaims) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO public.users (id, email, given_name, family_name) VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, given_name = EXCLUDED.given_name, family_name = EXCLUDED.family_name, last_login_at = now()",
    )
    .bind(&g.sub)
    .bind(&g.email)
    .bind(&g.given_name)
    .bind(&g.family_name)
    .execute(pg)
    .await
    .map(|_| ())
}

async fn google_claims(app: &App, token: &str) -> Option<GoogleClaims> {
    let head = decode_header(token).ok().filter(|h| h.alg == Algorithm::RS256 && !app.cfg.client_id.is_empty())?;
    let key = google_key(app, &head.kid?).await?;
    let mut rules = Validation::new(Algorithm::RS256);
    rules.leeway = 300;
    rules.set_audience(&[&app.cfg.client_id]);
    rules.set_issuer(&["accounts.google.com", "https://accounts.google.com"]);
    rules.set_required_spec_claims(&["exp", "aud", "iss", "sub"]);
    decode::<GoogleClaims>(token, &key, &rules).inspect_err(|e| tracing::info!("Google token refused: {e}")).ok().map(|d| d.claims)
}

/// Google changes its keys every few days. They are read again after an hour, and an unknown key
/// can cause at most one download a minute.
async fn google_key(app: &App, kid: &str) -> Option<DecodingKey> {
    static KEYS: Mutex<Option<(HashMap<String, DecodingKey>, Instant)>> = Mutex::const_new(None);
    let mut cache = KEYS.lock().await;
    let age = cache.as_ref().map_or(Duration::MAX, |(_, at)| at.elapsed());
    let known = cache.as_ref().and_then(|(keys, _)| keys.get(kid)).cloned();
    if age < Duration::from_secs(if known.is_some() { 3600 } else { 60 }) {
        return known;
    }
    let fresh = async { app.http.get(&app.cfg.google_certs_url).send().await?.error_for_status()?.json::<JwkSet>().await };
    match fresh.await {
        Ok(set) => {
            let keys: HashMap<String, DecodingKey> = set.keys.iter().filter_map(|k| Some((k.common.key_id.clone()?, DecodingKey::from_jwk(k).ok()?))).collect();
            let key = keys.get(kid).cloned();
            *cache = Some((keys, Instant::now()));
            key
        }
        Err(e) => {
            tracing::error!("Google keys: {e}");
            known
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cookies() {
        let mut h = HeaderMap::new();
        h.append(header::COOKIE, "a=1; jwt=x.y.z; jwtx=2".parse().unwrap());
        assert_eq!((cookie(&h, "jwt"), cookie(&h, "b")), (Some("x.y.z"), None));
    }

    #[test]
    fn sessions() {
        let sign = |alg, exp, secret: &str| {
            let claims = Claims { id: "u".into(), exp: Utc::now().timestamp() + exp, iat: 0 };
            encode(&Header::new(alg), &claims, &EncodingKey::from_secret(secret.as_bytes()).unwrap()).unwrap()
        };
        assert_eq!(verify(&sign(Algorithm::HS256, 10, "s"), "s").map(|c| c.id).as_deref(), Some("u"));
        assert!(verify(&sign(Algorithm::HS256, -2, "s"), "s").is_none());
        assert!(verify(&sign(Algorithm::HS256, 10, "other"), "s").is_none());
        assert!(verify(&sign(Algorithm::HS512, 10, "s"), "s").is_none());
        assert!(verify("garbage", "s").is_none());
    }
}
