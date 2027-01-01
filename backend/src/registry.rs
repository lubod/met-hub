//! Stations, their owners and the people they are shared with. PostgreSQL is the source of truth,
//! every process keeps a copy in memory and hears about changes through Redis pub/sub.

use crate::station::StationType;
use indexmap::IndexMap;
use sqlx::PgPool;
use sqlx::Row;
use sqlx::postgres::PgRow;
use std::collections::{BTreeSet, HashMap};

pub const CHANGED: &str = "STATIONS_CFG_CHANGED";

#[derive(Clone, Debug, PartialEq)]
pub struct Station {
    pub id: String,
    pub owner: String,
    pub place: String,
    pub kind: StationType,
    pub lat: f64,
    pub lon: f64,
    pub passkey: String,
    pub public: bool,
}

/// Redis keys of one station. Both servers and both processes use the same names.
pub fn last_key(id: &str) -> String {
    if id == crate::dom::ID { "dom-last".into() } else { format!("station_{id}-last") }
}
pub fn raw_key(id: &str) -> String {
    if id == crate::dom::ID { "dom-minute-data".into() } else { format!("station_{id}-minute-data") }
}
pub fn trend_key(id: &str) -> String {
    if id == crate::dom::ID { "dom-trend".into() } else { format!("station_{id}-trend") }
}

/// IDs become table names, nothing else may get there.
pub fn is_valid_id(id: &str) -> bool {
    let mut chars = id.chars();
    id.len() <= 64 && chars.next().is_some_and(|c| c.is_ascii_alphanumeric()) && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn normalize(email: &str) -> String {
    email.trim().to_lowercase()
}

#[derive(Default)]
pub struct Registry {
    stations: IndexMap<String, Station>,
    access: HashMap<String, BTreeSet<String>>,
}

impl Registry {
    pub fn get(&self, id: &str) -> Option<&Station> {
        self.stations.get(id)
    }

    pub fn by_passkey(&self, passkey: &str) -> Option<&Station> {
        if passkey.is_empty() { None } else { self.stations.values().rev().find(|s| s.passkey == passkey) }
    }

    pub fn iter(&self) -> impl Iterator<Item = &Station> {
        self.stations.values()
    }

    pub fn owned_by<'a>(&'a self, user: &'a str) -> impl Iterator<Item = &'a Station> {
        self.iter().filter(move |s| !user.is_empty() && s.owner == user)
    }

    pub fn is_public(&self, id: &str) -> bool {
        self.get(id).is_some_and(|s| s.public)
    }

    pub fn is_shared_with(&self, id: &str, email: &str) -> bool {
        self.access.get(id).is_some_and(|a| a.contains(&normalize(email)))
    }

    pub fn shared_emails(&self, id: &str) -> Vec<String> {
        self.access.get(id).map(|a| a.iter().cloned().collect()).unwrap_or_default()
    }

    pub fn set(&mut self, station: Station) {
        self.stations.insert(station.id.clone(), station);
    }

    pub fn set_access(&mut self, id: &str, emails: impl IntoIterator<Item = String>) {
        self.access.insert(id.to_owned(), emails.into_iter().map(|e| normalize(&e)).filter(|e| !e.is_empty()).collect());
    }

    pub fn grant(&mut self, id: &str, email: &str) {
        self.access.entry(id.to_owned()).or_default().insert(normalize(email));
    }

    pub fn revoke(&mut self, id: &str, email: &str) {
        if let Some(a) = self.access.get_mut(id) {
            a.remove(&normalize(email));
        }
    }

    pub fn remove(&mut self, id: &str) {
        self.stations.shift_remove(id);
        self.access.remove(id);
    }

    /// The home station is always processed, even when it has no row in the configuration.
    pub fn ids_with_dom(&self) -> Vec<String> {
        let mut ids: Vec<String> = self.stations.keys().cloned().collect();
        if !self.stations.contains_key(crate::dom::ID) {
            ids.push(crate::dom::ID.into());
        }
        ids
    }
}

const COLUMNS: &str = "id, owner_id, place, type, lat, lon, passkey, is_public";

fn from_row(row: &PgRow) -> Result<Option<Station>, sqlx::Error> {
    let (id, kind): (String, String) = (row.try_get("id")?, row.try_get("type")?);
    let Some(kind) = StationType::parse(&kind) else {
        tracing::error!("unknown type {kind} of station {id}, skipping");
        return Ok(None);
    };
    Ok(Some(Station {
        id,
        kind,
        owner: row.try_get("owner_id")?,
        place: row.try_get("place")?,
        lat: row.try_get("lat")?,
        lon: row.try_get("lon")?,
        passkey: row.try_get("passkey")?,
        public: row.try_get("is_public")?,
    }))
}

pub async fn load_all(pg: &PgPool) -> Result<Registry, sqlx::Error> {
    let mut registry = Registry::default();
    for row in sqlx::query(&format!("SELECT {COLUMNS} FROM public.stations ORDER BY created_at ASC, id ASC")).fetch_all(pg).await? {
        if let Some(s) = from_row(&row)? {
            registry.set(s);
        }
    }
    for (id, email) in sqlx::query_as::<_, (String, String)>("SELECT station_id, email FROM public.station_access").fetch_all(pg).await? {
        registry.grant(&id, &email);
    }
    Ok(registry)
}

pub async fn load_station(pg: &PgPool, id: &str) -> Result<Option<Station>, sqlx::Error> {
    let row = sqlx::query(&format!("SELECT {COLUMNS} FROM public.stations WHERE id = $1")).bind(id).fetch_optional(pg).await?;
    row.as_ref().map_or(Ok(None), from_row)
}

pub async fn load_access(pg: &PgPool, id: &str) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT email FROM public.station_access WHERE station_id = $1").bind(id).fetch_all(pg).await
}

/// Creates the station together with its table, or neither of them.
pub async fn insert(pg: &PgPool, s: &Station) -> Result<(), sqlx::Error> {
    if !is_valid_id(&s.id) {
        return Err(sqlx::Error::Protocol(format!("Invalid station ID: {}", s.id)));
    }
    let table = format!("public.\"station_{}\"", s.id);
    let mut tx = pg.begin().await?;
    sqlx::query(&format!(
        r#"CREATE TABLE {table} (
            "timestamp" timestamp with time zone NOT NULL, tempin numeric(4,1), humidityin numeric(3,0), pressurerel numeric(6,1),
            pressureabs numeric(6,1), temp numeric(4,1), humidity numeric(3,0), winddir numeric(3,0), windspeed numeric(4,1),
            windgust numeric(4,1), rainrate numeric(5,1), solarradiation numeric(6,1), uv numeric(2,0), eventrain numeric(5,1),
            hourlyrain numeric(5,1), dailyrain numeric(5,1), weeklyrain numeric(5,1), monthlyrain numeric(5,1),
            feelslike numeric(4,1), dewpt numeric(4,1), CONSTRAINT "station_{}_pkey" PRIMARY KEY ("timestamp"))"#,
        s.id
    ))
    .execute(&mut *tx)
    .await?;
    sqlx::query(&format!("ALTER TABLE {table} OWNER TO postgres")).execute(&mut *tx).await?;
    sqlx::query(&format!("INSERT INTO public.stations ({COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"))
        .bind(&s.id)
        .bind(&s.owner)
        .bind(&s.place)
        .bind(s.kind.name())
        .bind(s.lat)
        .bind(s.lon)
        .bind(&s.passkey)
        .bind(s.public)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

#[derive(Default)]
pub struct Patch {
    pub place: Option<String>,
    pub public: Option<bool>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
}

impl Patch {
    pub fn is_empty(&self) -> bool {
        self.place.is_none() && self.public.is_none() && self.lat.is_none() && self.lon.is_none()
    }
}

pub async fn update(pg: &PgPool, id: &str, p: &Patch) -> Result<Option<Station>, sqlx::Error> {
    let row = sqlx::query(&format!(
        "UPDATE public.stations SET place = coalesce($2, place), is_public = coalesce($3, is_public),
           lat = coalesce($4, lat), lon = coalesce($5, lon), updated_at = now() WHERE id = $1 RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(&p.place)
    .bind(p.public)
    .bind(p.lat)
    .bind(p.lon)
    .fetch_optional(pg)
    .await?;
    row.as_ref().map_or(Ok(None), from_row)
}

pub async fn delete(pg: &PgPool, id: &str) -> Result<bool, sqlx::Error> {
    Ok(sqlx::query("DELETE FROM public.stations WHERE id = $1").bind(id).execute(pg).await?.rows_affected() > 0)
}

pub async fn grant(pg: &PgPool, id: &str, email: &str, by: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO public.station_access (station_id, email, role, granted_by) VALUES ($1, $2, 'viewer', $3)
         ON CONFLICT (station_id, email) DO UPDATE SET role = EXCLUDED.role, granted_by = EXCLUDED.granted_by",
    )
    .bind(id)
    .bind(normalize(email))
    .bind(by)
    .execute(pg)
    .await
    .map(|_| ())
}

pub async fn revoke(pg: &PgPool, id: &str, email: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM public.station_access WHERE station_id = $1 AND email = $2").bind(id).bind(normalize(email)).execute(pg).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn station(id: &str, owner: &str, passkey: &str, public: bool) -> Station {
        Station { id: id.into(), owner: owner.into(), place: id.into(), kind: StationType::Wu, lat: 0.0, lon: 0.0, passkey: passkey.into(), public }
    }

    #[test]
    fn lookups_follow_changes() {
        let mut r = Registry::default();
        r.set(station("a", "u1", "key-a", true));
        r.set(station("b", "u1", "key-b", false));
        r.set(station("a", "u2", "key-c", false));
        assert!(r.by_passkey("key-a").is_none() && r.by_passkey("").is_none());
        assert_eq!(r.by_passkey("key-c").map(|s| s.id.as_str()), Some("a"));
        assert_eq!(r.owned_by("u1").count(), 1);
        assert_eq!(r.owned_by("").count(), 0);
        assert!(!r.is_public("a"));
        r.grant("b", " Vera@Example.test ");
        assert!(r.is_shared_with("b", "vera@example.TEST") && !r.is_shared_with("a", "vera@example.test"));
        assert_eq!(r.ids_with_dom(), ["a", "b", "dom"]);
        r.remove("b");
        assert!(!r.is_shared_with("b", "vera@example.test") && r.get("b").is_none());
    }

    #[test]
    fn ids_are_safe_table_names() {
        assert!(is_valid_id("dom") && is_valid_id("a1_b-2"));
        for bad in ["", "-a", "a\"b", "a b", "a;b", "á"] {
            assert!(!is_valid_id(bad), "{bad}");
        }
        assert!(!is_valid_id(&"a".repeat(65)));
    }
}
