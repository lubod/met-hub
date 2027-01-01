//! The built-in smart-home station "dom": room temperatures, heating and the electricity tariff.

use crate::js;
use chrono::{DateTime, Utc};
use serde_json::{Map, Value};

pub const ID: &str = "dom";

/// Rooms with the names of their air and floor sensor in the payload. The first five always have
/// all keys, the others leave out what the controller did not send.
const ROOMS: [(&str, &str, &str, bool); 10] = [
    ("living_room", "obyvacka_vzduch", "obyvacka_podlaha", true),
    ("guest_room", "pracovna_vzduch", "pracovna_podlaha", true),
    ("bed_room", "spalna_vzduch", "spalna_podlaha", true),
    ("boys_room", "chalani_vzduch", "chalani_podlaha", true),
    ("petra_room", "petra_vzduch", "petra_podlaha", true),
    ("entry_hall", "zadverie_vzduch", "zadverie_podlaha", false),
    ("bath_down", "kupelna_dole", "kupelna_dole", false),
    ("bath_up", "kupelna_hore", "kupelna_hore", false),
    ("wardrobe", "satna_vzduch", "satna_podlaha", false),
    ("hall_up", "chodba_vzduch", "chodba_podlaha", false),
];

pub fn rooms() -> impl Iterator<Item = &'static str> {
    ROOMS.iter().map(|r| r.0)
}

/// Columns that charts may ask for.
pub fn is_sensor(column: &str) -> bool {
    column == "tarif" || rooms().any(|r| column.strip_prefix(r).is_some_and(|s| matches!(s, "_air" | "_floor" | "_reqall" | "_heat")))
}

pub fn is_boolean(column: &str) -> bool {
    column == "rain" || column.ends_with("_heat") || column.ends_with("_off") || column.ends_with("_low")
}

/// `data?.a?.b`, where null and missing are told apart.
fn path<'a>(data: &'a Value, outer: &str, inner: &str) -> Option<&'a Value> {
    data.get(outer)?.get(inner)
}

fn flag(v: Option<&Value>) -> Value {
    v.filter(|v| !v.is_null()).map_or(Value::Null, |v| js::truthy(v).into())
}

fn outdoor<'a>(data: &'a Value, name: &str) -> Option<&'a Value> {
    path(data, "vonku", name).filter(|v| !v.is_null()).or_else(|| data.get(name)).filter(|v| !v.is_null())
}

fn outdoor_number(data: &Value, name: &str) -> Value {
    outdoor(data, name).map(js::number).filter(|n| !n.is_nan()).map_or(Value::Null, js::num)
}

/// `None` means that the time of the reading cannot be understood.
pub fn decode(data: &Value) -> Option<(DateTime<Utc>, Value)> {
    let time = js::date_from_value(data.get("timestamp")?)?;
    let mut out = Map::new();
    let tariff = path(data, "tarif", "tarif").filter(|v| !v.is_null()).or_else(|| data.get("tarif"));
    let tariff = tariff.filter(|v| !v.is_null() && !v.is_object() && !v.is_array() && v.as_str() != Some("")).map(js::number).filter(|n| *n > 0.0);
    out.insert("timestamp".into(), js::iso(&time).into());
    out.insert("temp".into(), outdoor_number(data, "temp"));
    out.insert("humidity".into(), outdoor_number(data, "humidity"));
    out.insert("rain".into(), flag(outdoor(data, "rain")));
    out.insert("tarif".into(), tariff.map_or(Value::Null, js::num));
    for (room, air, floor, always) in ROOMS {
        let mut put = |suffix: &str, v: Option<&Value>| {
            if let Some(v) = v.or(always.then_some(&Value::Null)) {
                out.insert(format!("{room}_{suffix}"), normal(v));
            }
        };
        put("air", path(data, air, "temp"));
        put("floor", path(data, floor, "temp"));
        let wanted = path(data, air, "reqall");
        put("reqall", if always { wanted } else { wanted.filter(|v| !v.is_null()).or_else(|| path(data, floor, "reqall")) });
        for (suffix, name) in [("heat", "kuri"), ("off", "leto"), ("low", "low")] {
            out.insert(format!("{room}_{suffix}"), flag(path(data, floor, name)));
        }
    }
    out.insert("place".into(), "Dom".into());
    Some((time, Value::Object(out)))
}

/// 22.0 and 22 are the same number in JavaScript and are written as 22.
fn normal(v: &Value) -> Value {
    if v.is_f64() { v.as_f64().map_or(Value::Null, js::num) } else { v.clone() }
}

/// The first sample of the minute is taken as it is. Averages would break states and the tariff.
pub fn aggregate(minute: DateTime<Utc>, samples: &[Value]) -> Option<Value> {
    let mut first = samples.first()?.clone();
    first.as_object_mut()?.insert("timestamp".into(), js::iso(&minute).into());
    Some(first)
}

/// Turns stored minutes into one array for every sensor.
pub fn trend(items: &[String]) -> Value {
    let items: Vec<Map<String, Value>> = items.iter().filter_map(|i| serde_json::from_str(i).ok()).collect();
    let mut out = Map::new();
    let mut column = |name: &str, map: fn(&Value) -> Value| {
        let values = items.iter().map(|i| i.get(name).filter(|v| !v.is_null()).map_or(Value::Null, map)).collect();
        out.insert(name.to_owned(), Value::Array(values));
    };
    for name in ["timestamp", "temp", "humidity"] {
        column(name, Value::clone);
    }
    column("rain", |v| js::truthy(v).into());
    column("tarif", |v| if js::number(v) > 0.0 { v.clone() } else { Value::Null });
    for room in rooms() {
        column(&format!("{room}_air"), Value::clone);
        column(&format!("{room}_floor"), Value::clone);
        column(&format!("{room}_heat"), |v| js::truthy(v).into());
    }
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn missing_values() {
        let (_, d) = decode(&json!({"timestamp": "2026-01-01T10:00:00Z", "vonku": null, "temp": "3.5", "tarif": 2, "kupelna_dole": {"temp": null, "kuri": 1}})).unwrap();
        assert_eq!((&d["temp"], &d["humidity"], &d["rain"], &d["tarif"]), (&json!(3.5), &Value::Null, &Value::Null, &json!(2)));
        assert_eq!(d["living_room_air"], Value::Null);
        assert_eq!(d["bath_down_air"], Value::Null);
        assert_eq!(d["bath_down_heat"], json!(true));
        assert!(d.get("bath_down_reqall").is_none() && d.get("hall_up_air").is_none());
        assert!(d.get("living_room_reqall").is_some());
        assert!(decode(&json!({"timestamp": "x"})).is_none() && decode(&json!({})).is_none() && decode(&json!([])).is_none());
    }

    #[test]
    fn sensors() {
        for ok in ["tarif", "living_room_air", "hall_up_heat", "bath_up_reqall"] {
            assert!(is_sensor(ok), "{ok}");
        }
        for no in ["temp", "rain", "living_room", "living_room_off", "garage_air", ""] {
            assert!(!is_sensor(no), "{no}");
        }
    }

    #[test]
    fn first_sample_wins() {
        let minute = "2026-01-01T10:00:00Z".parse().unwrap();
        let m = aggregate(minute, &[json!({"timestamp": "2026-01-01T10:00:07.000Z", "tarif": 1}), json!({"tarif": 2})]).unwrap();
        assert_eq!(m, json!({"timestamp": "2026-01-01T10:00:00.000Z", "tarif": 1}));
    }
}
