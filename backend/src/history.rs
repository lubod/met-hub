//! Charts and sums read from PostgreSQL.
//!
//! The browser gets `numeric` and `bigint` as text ("21.5") and `float8` and `int4` as numbers,
//! because that is what the PostgreSQL client for Node returns.

use crate::error::is_missing_table;
use crate::js::{self, fixed, math_round, round};
use crate::registry::is_valid_id;
use crate::station::STORED_SENSORS;
use crate::weather::{DEFAULT_LAT, Sample, hargreaves, penman_monteith};
use crate::{dom, error::AppResult};
use anyhow::{Context, bail};
use chrono::{DateTime, Datelike, TimeDelta, Utc};
use futures_util::TryStreamExt;
use serde_json::{Map, Value, json};
use sqlx::postgres::{PgRow, PgValueRef};
use sqlx::{Column, PgPool, Row, TypeInfo, ValueRef};
use std::collections::{BTreeMap, HashMap};

fn js_value(v: &PgValueRef<'_>) -> anyhow::Result<Value> {
    if v.is_null() {
        return Ok(Value::Null);
    }
    let kind = v.type_info().name().to_owned();
    let text = v.as_str().map_err(|e| anyhow::anyhow!("{e}"))?;
    Ok(match kind.as_str() {
        "FLOAT8" | "FLOAT4" | "INT4" | "INT2" => js::num(text.parse()?),
        "BOOL" => (text == "t").into(),
        _ => text.into(),
    })
}

fn js_row(row: &PgRow) -> anyhow::Result<Value> {
    let mut out = Map::new();
    for (i, column) in row.columns().iter().enumerate() {
        out.insert(column.name().to_owned(), js_value(&row.try_get_raw(i)?)?);
    }
    Ok(out.into())
}

/// Runs a query in the text protocol, which is the only one that keeps numbers as PostgreSQL
/// prints them. It has no parameters: only validated names, numbers and dates may go into `sql`.
async fn rows(pg: &PgPool, sql: &str) -> AppResult<Vec<PgRow>> {
    Ok(sqlx::raw_sql(sql).fetch(pg).try_collect().await?)
}

/// Whole seconds in UTC, the precision charts always used.
fn literal(d: DateTime<Utc>) -> String {
    format!("'{}+00'::timestamptz", d.format("%Y-%m-%d %H:%M:%S"))
}

fn is_boolean(id: &str, column: &str) -> bool {
    dom::is_boolean(column) && (column != "rain" || id == dom::ID)
}

fn is_sensor(id: &str, column: &str) -> bool {
    if id == dom::ID { dom::is_sensor(column) } else { STORED_SENSORS.contains(&column) }
}

fn no_data() -> Value {
    json!({ "stats": { "min": null, "max": null, "avg": null, "first": null, "last": null }, "data": [] })
}

/// About 500 points of one sensor, optionally with a second one: `temp` or `temp:humidity`.
pub async fn load(pg: &PgPool, id: &str, lat: Option<f64>, start: DateTime<Utc>, end: DateTime<Utc>, measurement: &str) -> AppResult<Value> {
    if !is_valid_id(id) {
        return Err(anyhow::anyhow!("Invalid stationID: {id}").into());
    }
    if measurement.is_empty() || measurement.len() > 64 || !measurement.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b':') {
        return Err(anyhow::anyhow!("Invalid measurement: {measurement}").into());
    }
    let mut parts = measurement.split(':');
    let column = parts.next().unwrap_or_default();
    let extra = parts.next().filter(|e| !e.is_empty());
    if !is_sensor(id, column) || extra.is_some_and(|e| !is_sensor(id, e)) {
        tracing::info!("no sensor {measurement} on station {id}");
        return Ok(Value::Null);
    }
    let minutes = ((end - start).num_milliseconds() as f64 / 60_000.0 / 500.0).ceil() as i64;
    let result = if column == "et0" {
        evapotranspiration(pg, id, lat.unwrap_or(DEFAULT_LAT), start, end, minutes).await
    } else {
        buckets(pg, id, start, end, minutes, column, extra).await
    };
    or_if_missing(result, no_data)
}

/// A station without a table, or with an old one, has no data. That is not an error.
fn or_if_missing(result: AppResult<Value>, default: impl FnOnce() -> Value) -> AppResult<Value> {
    match result {
        Err(crate::error::AppError::Internal(e)) if e.downcast_ref::<sqlx::Error>().is_some_and(is_missing_table) => Ok(default()),
        other => other,
    }
}

async fn buckets(pg: &PgPool, id: &str, start: DateTime<Utc>, end: DateTime<Utc>, minutes: i64, column: &str, extra: Option<&str>) -> AppResult<Value> {
    let (start, end, step) = (literal(start), literal(end), format!("'{minutes} minutes'::interval"));
    let table = format!("public.\"station_{id}\"");
    let expression = |c: &str| if is_boolean(id, c) { format!("(\"{c}\"::int)") } else { format!("\"{c}\"") };
    let value = expression(column);
    let (inner, outer) = match extra {
        None => (String::new(), String::new()),
        Some(e) if is_boolean(id, e) => (format!(", s.\"{e}\""), format!(", max({}) AS \"{e}\"", expression(e))),
        Some(e) => (format!(", s.\"{e}\""), format!(", round(avg(\"{e}\")::numeric, 1)::float AS \"{e}\"")),
    };
    let data = format!(
        r#"WITH intervals AS (
             SELECT gs AS start, gs + {step} AS end, ROW_NUMBER() OVER () AS grp FROM generate_series({start}, {end}, {step}) gs
           ), create_grp AS (
             SELECT i.grp, i.start, i.end, s."{column}"{inner}, s.timestamp FROM {table} s
             RIGHT JOIN intervals i ON s.timestamp >= i.start AND s.timestamp < i.end AND s.timestamp >= {start} AND s.timestamp < ({end} + {step})
           )
           SELECT grp, EXTRACT(EPOCH FROM start) * 1000 AS timestamp, min({value}) AS min, max({value}) AS max{outer}
           FROM create_grp GROUP BY grp, start ORDER BY grp"#
    );
    let range = format!("timestamp >= {start} AND timestamp < {end}");
    let edge = |order: &str| format!("(SELECT {value} FROM {table} WHERE {range} AND {value} IS NOT NULL ORDER BY timestamp {order} LIMIT 1)");
    let stats =
        format!("SELECT min({value}) AS min, max({value}) AS max, avg({value}) AS avg, {} AS first, {} AS last FROM {table} WHERE {range}", edge("ASC"), edge("DESC"));
    let (data, stats) = tokio::try_join!(rows(pg, &data), rows(pg, &stats))?;
    Ok(json!({
        "stats": js_row(stats.first().context("no statistics")?)?,
        "data": data.iter().map(js_row).collect::<anyhow::Result<Vec<_>>>()?,
    }))
}

struct Reading {
    time: DateTime<Utc>,
    sample: Sample,
    daily_rain: Option<f64>,
}

async fn readings(pg: &PgPool, id: &str, start: DateTime<Utc>, end: DateTime<Utc>) -> AppResult<Vec<Reading>> {
    if !is_valid_id(id) {
        return Err(anyhow::anyhow!("Invalid stationID: {id}").into());
    }
    let sql = format!(
        "SELECT timestamp, temp::float8, humidity::float8, windspeed::float8, solarradiation::float8, pressurerel::float8, pressureabs::float8, dailyrain::float8
         FROM public.\"station_{id}\" WHERE timestamp >= {} AND timestamp < {} ORDER BY timestamp ASC",
        literal(start),
        literal(end)
    );
    type Columns = (DateTime<Utc>, Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>, Option<f64>);
    let rows: Vec<Columns> = sqlx::query_as(&sql).fetch_all(pg).await?;
    Ok(rows
        .into_iter()
        .map(|(time, temp, humidity, wind_kmh, solar, relative, absolute, daily_rain)| Reading {
            time,
            sample: Sample { temp, humidity, wind_kmh, solar, pressure: relative.or(absolute) },
            daily_rain,
        })
        .collect())
}

/// Evapotranspiration and rain that belong to each reading, both in mm.
fn water_series(readings: &[Reading], lat: f64) -> (Vec<f64>, Vec<f64>) {
    let mut et0 = vec![0.0; readings.len()];
    let mut rain = vec![0.0; readings.len()];

    // `dailyrain` only grows during a day. A lower value or a new day starts from zero.
    let mut previous: Option<(f64, i32)> = None;
    for (i, r) in readings.iter().enumerate() {
        if let Some(now) = r.daily_rain {
            let day = r.time.num_days_from_ce();
            rain[i] = match previous {
                Some((before, d)) if d == day && now >= before => now - before,
                _ => now.max(0.0),
            };
            previous = Some((now, day));
        }
    }

    // How long a reading counts: the gap since the previous one, an hour at most.
    let duration = |i: usize| {
        let days = if i == 0 { 0.0 } else { (readings[i].time - readings[i - 1].time).num_milliseconds() as f64 / 86_400_000.0 };
        if days <= 0.0 { 1.0 / 288.0 } else { days.min(1.0 / 24.0) }
    };
    let mut days: BTreeMap<i32, Vec<usize>> = BTreeMap::new();
    for (i, r) in readings.iter().enumerate() {
        days.entry(r.time.num_days_from_ce()).or_default().push(i);
    }
    for indexes in days.values() {
        let of_day = || indexes.iter().map(|i| &readings[*i].sample);
        let ordinal = readings[indexes[0]].time.ordinal();
        if of_day().filter(|s| s.solar.is_some() && s.wind_kmh.is_some()).count() >= 5 {
            for &i in indexes {
                if let Some(rate) = penman_monteith(&readings[i].sample, lat, ordinal) {
                    et0[i] = rate * duration(i);
                }
            }
        } else if of_day().filter(|s| s.temp.is_some()).count() >= 2 {
            // Without sunshine and wind only the daily minimum and maximum are left.
            let (min, max) = of_day().filter_map(|s| s.temp).fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), t| (a.min(t), b.max(t)));
            let daily = hargreaves(min, max, lat, ordinal);
            let total: f64 = indexes.iter().map(|&i| duration(i)).sum();
            for &i in indexes {
                et0[i] = daily * (duration(i) / total);
            }
        }
    }
    (et0, rain)
}

async fn evapotranspiration(pg: &PgPool, id: &str, lat: f64, start: DateTime<Utc>, end: DateTime<Utc>, minutes: i64) -> AppResult<Value> {
    let readings = readings(pg, id, start, end).await?;
    let (et0, rain) = water_series(&readings, lat);
    let step = minutes * 60_000;
    let (from, to) = (start.timestamp_millis(), end.timestamp_millis());
    let count = usize::try_from((to - from + step - 1) / step).unwrap_or(0);
    let mut sums = vec![(0.0, 0.0, false); count];
    for (i, r) in readings.iter().enumerate() {
        let bucket = (r.time.timestamp_millis() - from).div_euclid(step);
        if let Some(b) = usize::try_from(bucket).ok().and_then(|b| sums.get_mut(b)) {
            *b = (b.0 + et0[i], b.1 + rain[i], true);
        }
    }
    let filled: Vec<f64> = sums.iter().filter(|b| b.2).map(|b| fixed(b.0, 2)).collect();
    let total = filled.iter().fold(0.0, |a, b| a + b);
    let value = |b: Option<&(f64, f64, bool)>| js::num(b.map_or(0.0, |b| fixed(b.0, 2)));
    let data: Vec<Value> = sums
        .iter()
        .zip(0_i64..)
        .map(|(b, i)| json!({ "grp": i + 1, "timestamp": from + i * step, "min": value(Some(b)), "max": value(Some(b)), "rain": js::num(fixed(b.1, 1)) }))
        .collect();
    Ok(json!({
        "stats": {
            "min": js::num(filled.iter().copied().reduce(f64::min).unwrap_or(0.0)),
            "max": js::num(filled.iter().copied().reduce(f64::max).unwrap_or(0.0)),
            "avg": js::num(if filled.is_empty() { 0.0 } else { fixed(total / filled.len() as f64, 2) }),
            "sum": js::num(fixed(total, 1)),
            "rain": js::num(fixed(sums.iter().fold(0.0, |a, b| a + b.1), 1)),
            "first": value(sums.first()),
            "last": value(sums.last()),
        },
        "data": data,
    }))
}

/// Water lost and gained in the last 24 hours, a hint for watering the grass.
pub async fn daily_water(pg: &PgPool, id: &str, lat: f64, now: DateTime<Utc>) -> AppResult<Value> {
    let result = async {
        let readings = readings(pg, id, now - TimeDelta::hours(24), now).await?;
        let (et0, rain) = water_series(&readings, lat);
        let sum = |v: &[f64]| js::num(round(v.iter().fold(0.0, |a, b| a + b), 1));
        Ok(json!({ "et0": sum(&et0), "rain": sum(&rain) }))
    };
    or_if_missing(result.await, || json!({ "et0": 0, "rain": 0 }))
}

/// Rain of the last hours, days and weeks. Minutes are computed from the hourly counter.
pub async fn rain(pg: &PgPool, id: &str) -> AppResult<Value> {
    const PERIODS: [(&str, &str); 8] = [
        ("1hour", "1 hour"),
        ("3hour", "3 hours"),
        ("6hour", "6 hours"),
        ("12hour", "12 hours"),
        ("1day", "1 day"),
        ("3day", "3 days"),
        ("1week", "1 week"),
        ("4week", "4 weeks"),
    ];
    if !is_valid_id(id) {
        return Err(anyhow::anyhow!("Invalid stationID: {id}").into());
    }
    let sums: Vec<String> = PERIODS
        .iter()
        .map(|(name, interval)| format!("coalesce(SUM(CASE WHEN timestamp > current_timestamp - '{interval}'::interval THEN rain END), 0) AS \"{name}\""))
        .collect();
    let sql = format!(
        r#"WITH hour_coef AS (
             SELECT DATE_TRUNC('hour', timestamp) AS hour, max(hourlyrain) / NULLIF(sum(rainrate), 0) AS coef FROM public."station_{id}"
             WHERE timestamp > current_timestamp - '4 weeks'::interval GROUP BY DATE_TRUNC('hour', timestamp)
           ), minuterain AS (
             SELECT s.timestamp, s.rainrate * h.coef AS rain FROM public."station_{id}" s JOIN hour_coef h ON DATE_TRUNC('hour', s.timestamp) = h.hour
             WHERE s.rainrate > 0 AND s.timestamp > current_timestamp - '4 weeks'::interval
           ) SELECT {} FROM minuterain"#,
        sums.join(", ")
    );
    let list = |sum: &dyn Fn(&str) -> Value| PERIODS.iter().map(|(name, _)| json!({ "interval": name, "sum": sum(name) })).collect::<Vec<_>>().into();
    let result = async {
        let row = js_row(rows(pg, &sql).await?.first().context("no sums")?)?;
        Ok(list(&|name| row[name].clone()))
    };
    or_if_missing(result.await, || list(&|_| 0.into()))
}

/// Heated rooms with the power of their heating in kW.
const HEATING: [(&str, f64); 10] = [
    ("living_room", 2.254),
    ("guest_room", 0.665),
    ("bed_room", 0.577),
    ("boys_room", 0.984),
    ("petra_room", 0.672),
    ("entry_hall", 0.329),
    ("bath_down", 0.506),
    ("bath_up", 0.541),
    ("wardrobe", 0.132),
    ("hall_up", 0.247),
];

/// How long every room was heated and how much energy it took. One row is one minute.
pub async fn heating(pg: &PgPool, powers: &HashMap<String, f64>) -> Value {
    let today = "date_trunc('day', NOW() AT TIME ZONE 'Europe/Bratislava') AT TIME ZONE 'Europe/Bratislava'";
    let yesterday = "(date_trunc('day', NOW() AT TIME ZONE 'Europe/Bratislava') - INTERVAL '1 day') AT TIME ZONE 'Europe/Bratislava'";
    let periods = [
        ("today", format!("timestamp >= {today}")),
        ("yesterday", format!("timestamp >= {yesterday} AND timestamp < {today}")),
        ("last24h", "timestamp >= NOW() - INTERVAL '24 hours'".into()),
        ("last7d", "timestamp >= NOW() - INTERVAL '7 days'".into()),
        ("last30d", "timestamp >= NOW() - INTERVAL '30 days'".into()),
    ];
    let count = async |rooms: &[(&str, f64)]| -> Result<Vec<i64>, sqlx::Error> {
        let counts: Vec<String> =
            periods.iter().flat_map(|(_, filter)| rooms.iter().map(move |(room, _)| format!("COUNT(*) FILTER (WHERE {filter} AND {room}_heat)"))).collect();
        let sql = format!("SELECT ARRAY[{}] FROM public.station_dom WHERE timestamp >= NOW() - INTERVAL '30 days'", counts.join(", "));
        sqlx::query_scalar(&sql).fetch_one(pg).await
    };
    let mut rooms = &HEATING[..];
    let mut counts = count(rooms).await;
    if counts.as_ref().is_err_and(is_missing_table) {
        // An old table knows only the first five rooms.
        let few = count(&HEATING[..5]).await;
        if few.is_ok() {
            rooms = &HEATING[..5];
            counts = few;
        }
    }
    let counts = counts.unwrap_or_else(|e| {
        tracing::error!("heating: {e}");
        vec![0; periods.len() * rooms.len()]
    });
    let mut out = Map::new();
    for ((name, _), minutes) in periods.iter().zip(counts.chunks(rooms.len())) {
        let (mut energy, mut runtime, mut by_room) = (0.0, 0, Map::new());
        for ((room, default), minutes) in rooms.iter().zip(minutes) {
            let power = powers.get(*room).copied().unwrap_or(*default);
            let kwh = math_round(*minutes as f64 / 60.0 * power * 1000.0) / 1000.0;
            energy += kwh;
            runtime += minutes;
            by_room.insert((*room).into(), json!({ "runtimeMinutes": minutes, "kwh": js::num(kwh), "powerKw": js::num(power) }));
        }
        out.insert((*name).into(), json!({ "totalKWh": js::num(math_round(energy * 100.0) / 100.0), "totalRuntimeMinutes": runtime, "rooms": by_room }));
    }
    out.into()
}

/// Writes one minute. Values that are missing do not overwrite what is already stored.
pub async fn store(pg: &PgPool, schema: &str, id: &str, data: &Value) -> anyhow::Result<()> {
    if !is_valid_id(id) {
        bail!("Invalid stationID: {id}");
    }
    let columns: Vec<&str> = data
        .as_object()
        .context("Invalid JSON payload")?
        .iter()
        .filter(|(name, v)| !v.is_null() && !matches!(name.as_str(), "place" | "maxdailygust" | "totalrain"))
        .map(|(name, _)| name.as_str())
        .collect();
    if let Some(bad) = columns.iter().find(|c| c.is_empty() || c.len() > 63 || !c.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')) {
        bail!("Invalid sensor column name: {bad}");
    }
    let quoted: Vec<String> = columns.iter().map(|c| format!("\"{c}\"")).collect();
    let updates: Vec<String> = columns.iter().filter(|c| **c != "timestamp").map(|c| format!("\"{c}\" = EXCLUDED.\"{c}\"")).collect();
    let conflict = if updates.is_empty() { "NOTHING".into() } else { format!("UPDATE SET {}", updates.join(", ")) };
    let (table, list) = (format!("{schema}.\"station_{id}\""), quoted.join(", "));
    sqlx::query(&format!("INSERT INTO {table} ({list}) SELECT {list} FROM jsonb_populate_record(NULL::{table}, $1) ON CONFLICT (timestamp) DO {conflict}"))
        .bind(data)
        .execute(pg)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reading(minute: i64, temp: Option<f64>, solar: Option<f64>, daily_rain: Option<f64>) -> Reading {
        let time = "2026-07-01T10:00:00Z".parse::<DateTime<Utc>>().unwrap() + TimeDelta::minutes(minute);
        Reading { time, sample: Sample { temp, humidity: Some(50.0), wind_kmh: solar.map(|_| 5.0), solar, pressure: None }, daily_rain }
    }

    #[test]
    fn rain_is_the_growth_of_the_daily_counter() {
        let day = 24 * 60;
        let list = [
            reading(0, None, None, Some(1.0)),
            reading(1, None, None, None),
            reading(2, None, None, Some(1.5)),
            reading(3, None, None, Some(0.2)),
            reading(day, None, None, Some(0.7)),
        ];
        assert_eq!(water_series(&list, 48.0).1, [1.0, 0.0, 0.5, 0.2, 0.7]);
    }

    #[test]
    fn evapotranspiration_needs_sun_or_two_temperatures() {
        let sunny: Vec<Reading> = (0..10).map(|m| reading(m, Some(25.0), Some(700.0), None)).collect();
        assert!(water_series(&sunny, 48.0).0.iter().all(|e| *e > 0.0));
        let plain = [reading(0, Some(10.0), None, None), reading(5, Some(25.0), None, None)];
        let (et0, _) = water_series(&plain, 48.0);
        assert!((et0[0] + et0[1] - hargreaves(10.0, 25.0, 48.0, 182)).abs() < 1e-9);
        assert_eq!(water_series(&plain[..1], 48.0).0, [0.0]);
    }
}
