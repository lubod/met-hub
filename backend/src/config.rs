use anyhow::{Context, Result, bail};
use std::env;

fn var(name: &str) -> Option<String> {
    env::var(name).ok().filter(|v| !v.is_empty())
}

fn number<T: std::str::FromStr>(name: &str, default: T) -> T {
    var(name).and_then(|v| v.trim().parse().ok()).unwrap_or(default)
}

/// The same environment variables as the Node server, see README.md.
#[derive(Clone)]
pub struct Config {
    pub redis_url: String,
    pub pg: sqlx::postgres::PgConnectOptions,
    pub port: u16,
    pub hosts: Vec<String>,
    pub html_dir: String,
    pub jwt_secret: String,
    pub client_id: String,
    pub google_certs_url: String,
    pub dom_passkey: String,
    pub dom_email: String,
    pub cors_origin: String,
    pub secure_cookies: bool,
    pub ingest_limit: u32,
    /// Schema for readings. `public`, or `shadow` when this server only runs next to the live one.
    pub write_schema: &'static str,
    pub shadow: bool,
}

pub const SHADOW_SCHEMA: &str = "shadow";

impl Config {
    pub fn from_env(web: bool) -> Result<Self> {
        let env_name = var("ENV").unwrap_or_default();
        let required = |name: &str| if web { var(name).with_context(|| format!("{name} environment variable is not set")) } else { Ok(var(name).unwrap_or_default()) };
        let shadow = var("SHADOW").is_some_and(|v| v == "1" || v == "true");
        let redis_url = var("REDIS_URL").unwrap_or_else(|| "redis://localhost:6379".into());
        if shadow && !is_separate_redis(&redis_url) {
            bail!("SHADOW needs its own Redis database, for example redis://localhost:6379/1. Database 0 belongs to the live server.");
        }
        let hosts: Vec<String> = var("LISTEN_HOST").unwrap_or_default().split(',').map(str::trim).filter(|h| !h.is_empty()).map(Into::into).collect();
        Ok(Self {
            redis_url,
            pg: sqlx::postgres::PgConnectOptions::new_without_pgpass()
                .host(&var("PG_HOST").unwrap_or_else(|| "localhost".into()))
                .port(number("PG_PORT", 5432))
                .username(&var("PG_USER").unwrap_or_else(|| "postgres".into()))
                .password(&var("PG_PASSWORD").unwrap_or_else(|| "postgres".into()))
                .database(&var("PG_DB").unwrap_or_else(|| "postgres".into()))
                .ssl_mode(sqlx::postgres::PgSslMode::Disable),
            port: number("PORT", 8089),
            hosts: if hosts.is_empty() { vec!["0.0.0.0".into()] } else { hosts },
            html_dir: var("HTML_DIR").unwrap_or_else(|| "/app/html".into()),
            jwt_secret: required("MY_JWT_SECRET")?,
            client_id: var("CLIENT_ID").unwrap_or_default(),
            // Tests sign their own tokens. In production only Google's keys count.
            google_certs_url: var("GOOGLE_CERTS_URL").filter(|_| env_name == "dev").unwrap_or_else(|| "https://www.googleapis.com/oauth2/v3/certs".into()),
            dom_passkey: if env_name == "prod" { required("DOM_PASSKEY")? } else { var("DOM_PASSKEY").unwrap_or_else(|| "dev-dom-passkey".into()) },
            dom_email: var("DOM_ACCESS_EMAIL").unwrap_or_default().trim().to_lowercase(),
            cors_origin: if env_name == "dev" { var("CORS_ORIGIN").unwrap_or_else(|| "http://localhost:8089".into()) } else { required("CORS_ORIGIN")? },
            secure_cookies: env_name != "dev",
            ingest_limit: number("INGEST_RATE_LIMIT", 600),
            write_schema: if shadow { SHADOW_SCHEMA } else { "public" },
            shadow,
        })
    }
}

fn is_separate_redis(url: &str) -> bool {
    url::Url::parse(url).ok().and_then(|u| u.path().trim_start_matches('/').parse::<u32>().ok()).is_some_and(|db| db > 0)
}

#[cfg(test)]
mod tests {
    use super::is_separate_redis;

    #[test]
    fn shadow_never_uses_the_live_redis_database() {
        assert!(is_separate_redis("redis://127.0.0.1:6379/1"));
        for live in ["redis://127.0.0.1:6379", "redis://127.0.0.1:6379/", "redis://127.0.0.1:6379/0", "nonsense"] {
            assert!(!is_separate_redis(live), "{live}");
        }
    }
}
