//! Settings an administrator can change at run time, kept in the `settings` table.
//! Environment variables are only the defaults before the first save.

use crate::error::{AppResult, fail};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgPool;
use std::env;
use ts_rs::TS;
use url::{Host, Url};

pub const CHANGED: &str = "SETTINGS_CHANGED";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(default)]
pub struct Retention {
    pub enabled: bool,
    #[serde(serialize_with = "js::ser_num", deserialize_with = "number")]
    pub days: f64,
    #[serde(serialize_with = "js::ser_num", deserialize_with = "number")]
    pub hour: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(default, rename_all = "camelCase")]
pub struct Bridge {
    pub auto_claim: bool,
    #[serde(serialize_with = "js::ser_num", deserialize_with = "number")]
    pub auto_claim_max_per_day: f64,
    pub forward_upstream: bool,
    pub upstream_wu_url: String,
    pub upstream_ecowitt_url: String,
    #[serde(deserialize_with = "text")]
    pub owner_id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, TS)]
#[ts(export)]
pub struct Settings {
    pub retention: Retention,
    pub bridge: Bridge,
}

/// The Node server stored numbers as they came from the browser, sometimes as text.
fn number<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
    let n = js::number(&Value::deserialize(d)?);
    if n.is_finite() { Ok(n) } else { Err(serde::de::Error::custom("not a number")) }
}

fn text<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(Option::deserialize(d)?.unwrap_or_default())
}

impl Default for Retention {
    fn default() -> Self {
        let days = env::var("RETENTION_DAYS").map_or(f64::NAN, |v| js::parse_float(&v).trunc());
        Self { enabled: false, days: if days.is_finite() { days } else { 730.0 }, hour: 3.0 }
    }
}

impl Default for Bridge {
    fn default() -> Self {
        Self {
            auto_claim: env::var("BRIDGE_AUTOCLAIM").is_ok_and(|v| v == "true"),
            auto_claim_max_per_day: 5.0,
            forward_upstream: false,
            upstream_wu_url: "https://weatherstation.wunderground.com/weatherstation/updateweatherstation.php".into(),
            upstream_ecowitt_url: "https://api.ecowitt.net/api/v3/realtime".into(),
            owner_id: env::var("BRIDGE_OWNER_ID").unwrap_or_default(),
        }
    }
}

/// `{...current, ...patch}`
fn merged<T: Serialize + serde::de::DeserializeOwned>(current: &T, patch: &Value) -> serde_json::Result<T> {
    let mut value = serde_json::to_value(current)?;
    if let (Some(base), Some(patch)) = (value.as_object_mut(), patch.as_object()) {
        base.extend(patch.clone());
    }
    serde_json::from_value(value)
}

impl Settings {
    /// Applies a validated patch and returns the whole new section for the database.
    pub fn apply(&mut self, section: &str, patch: &Value) -> AppResult<Value> {
        validate(section, patch)?;
        Ok(match section {
            "retention" => {
                self.retention = merged(&self.retention, patch)?;
                serde_json::to_value(&self.retention)?
            }
            _ => {
                self.bridge = merged(&self.bridge, patch)?;
                serde_json::to_value(&self.bridge)?
            }
        })
    }
}

pub async fn load(pg: &PgPool) -> Result<Settings, sqlx::Error> {
    let mut s = Settings::default();
    for (key, value) in sqlx::query_as::<_, (String, Value)>("SELECT key, value FROM public.settings").fetch_all(pg).await? {
        let done = match key.as_str() {
            "retention" => merged(&s.retention, &value).map(|v| s.retention = v),
            "bridge" => merged(&s.bridge, &value).map(|v| s.bridge = v),
            _ => Ok(()),
        };
        if let Err(e) = done {
            // A broken section stays on its defaults, and the defaults delete and send nothing.
            tracing::error!("settings: section {key} cannot be read, using defaults: {e}");
        }
    }
    Ok(s)
}

pub async fn save(pg: &PgPool, section: &str, value: &Value, by: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO public.settings (key, value, updated_by) VALUES ($1, $2, $3)
         ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now(), updated_by = $3",
    )
    .bind(section)
    .bind(value)
    .bind(by)
    .execute(pg)
    .await
    .map(|_| ())
}

fn validate(section: &str, v: &Value) -> AppResult<()> {
    let boolean = |name: &str| v.get(name).is_some_and(Value::is_boolean);
    let in_range = |name: &str, min: f64, max: f64| {
        let n = v.get(name).map_or(f64::NAN, js::number);
        (min..=max).contains(&n)
    };
    match section {
        "retention" => {
            if v.get("enabled").is_some() && !boolean("enabled") {
                return fail(400, "retention.enabled must be boolean");
            }
            if v.get("enabled") == Some(&Value::Bool(true)) {
                // Charts show up to 366 days, never delete less than that.
                if !in_range("days", 400.0, 3650.0) {
                    return fail(400, "retention.days must be between 400 and 3650");
                }
                if !in_range("hour", 0.0, 23.0) {
                    return fail(400, "retention.hour must be 0-23");
                }
            }
        }
        "bridge" => {
            if !boolean("autoClaim") {
                return fail(400, "bridge.autoClaim must be boolean");
            }
            if !in_range("autoClaimMaxPerDay", 0.0, 1000.0) {
                return fail(400, "bridge.autoClaimMaxPerDay must be 0-1000");
            }
            if !boolean("forwardUpstream") {
                return fail(400, "bridge.forwardUpstream must be boolean");
            }
            for name in ["upstreamWuUrl", "upstreamEcowittUrl"] {
                validate_url(v.get(name), name)?;
            }
            if v.get("ownerId").is_some_and(|o| !o.is_null() && !o.is_string()) {
                return fail(400, "bridge.ownerId must be a string");
            }
        }
        _ => return fail(400, "Unknown settings section"),
    }
    Ok(())
}

fn validate_url(raw: Option<&Value>, name: &str) -> AppResult<()> {
    let Some(url) = raw.and_then(Value::as_str).and_then(|s| Url::parse(s).ok()).filter(|u| u.scheme() == "https") else {
        return fail(400, format!("{name} must be an https URL"));
    };
    if !url.username().is_empty() || url.password().is_some() {
        return fail(400, format!("{name} must not contain credentials"));
    }
    if url.host().is_none_or(|h| is_private(&h)) {
        return fail(400, format!("{name} must target a public https host"));
    }
    Ok(())
}

/// Addresses inside our own network that the server must not be talked into calling.
fn is_private(host: &Host<&str>) -> bool {
    match host {
        Host::Domain(d) => {
            let d = d.trim_end_matches('.').to_lowercase();
            d.is_empty() || d == "localhost" || [".localhost", ".local", ".internal"].iter().any(|s| d.ends_with(s))
        }
        Host::Ipv4(ip) => {
            let [a, b, ..] = ip.octets();
            matches!((a, b), (0 | 10 | 127, _) | (169, 254) | (172, 16..=31) | (192, 168) | (100, 64..=127))
        }
        Host::Ipv6(ip) => {
            let first = ip.segments()[0];
            ip.is_loopback() || ip.is_unspecified() || ip.to_ipv4_mapped().is_some() || (first & 0xffc0) == 0xfe80 || (first & 0xfe00) == 0xfc00
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_patch_keeps_the_other_values() {
        let mut s = Settings::default();
        let saved = s.apply("retention", &json!({"enabled": true, "days": "500", "hour": 4, "extra": 1})).unwrap();
        assert_eq!(saved, json!({"enabled": true, "days": 500, "hour": 4}));
        s.apply("retention", &json!({"enabled": false})).unwrap();
        assert_eq!((s.retention.enabled, s.retention.days), (false, 500.0));
        assert!(s.apply("mqtt", &json!({"enabled": true})).is_err());
    }

    #[test]
    fn bridge_uses_the_names_of_the_browser() {
        let b = serde_json::to_value(Bridge::default()).unwrap();
        assert_eq!(
            b.as_object().unwrap().keys().collect::<Vec<_>>(),
            ["autoClaim", "autoClaimMaxPerDay", "forwardUpstream", "upstreamWuUrl", "upstreamEcowittUrl", "ownerId"]
        );
        assert_eq!(merged(&Bridge::default(), &json!({"ownerId": null})).unwrap().owner_id, "");
    }

    #[test]
    fn private_hosts() {
        for bad in ["https://localhost./x", "https://LOCALHOST", "https://0x7f.1/", "https://[fe80::1]/", "https://127.0.0.1:8443/"] {
            assert!(validate_url(Some(&json!(bad)), "u").is_err(), "{bad}");
        }
        for ok in ["https://example.com/x?y=1", "https://8.8.8.8/", "https://[2001:db8::1]/"] {
            assert!(validate_url(Some(&json!(ok)), "u").is_ok(), "{ok}");
        }
    }
}
