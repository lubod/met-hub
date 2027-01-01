//! Weather stations: what the devices send, one minute of it, and the last hour for the small charts.

use crate::js::{self, round};
use crate::weather::{average_wind, dew_point, feels_like};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum StationType {
    Dom,
    #[serde(rename = "Garni 1025 Arcus")]
    Garni1025Arcus,
    #[serde(rename = "GoGen Me 3900")]
    GoGenMe3900,
    #[serde(rename = "Weather Underground")]
    Wu,
    Ecowitt,
    #[serde(rename = "JSON")]
    Json,
}

impl StationType {
    pub fn parse(s: &str) -> Option<Self> {
        serde_json::from_value(Value::from(s)).ok()
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Dom => "Dom",
            Self::Garni1025Arcus => "Garni 1025 Arcus",
            Self::GoGenMe3900 => "GoGen Me 3900",
            Self::Wu => "Weather Underground",
            Self::Ecowitt => "Ecowitt",
            Self::Json => "JSON",
        }
    }
}

macro_rules! station_data {
    ($($field:ident),+ $(,)?) => {
        /// One reading of a weather station in metric units. This is also the format in Redis.
        #[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
        #[ts(export)]
        pub struct StationData {
            #[serde(with = "js::iso_date")]
            #[ts(type = "string")]
            pub timestamp: DateTime<Utc>,
            #[serde(default)]
            pub place: String,
            $(#[serde(default, serialize_with = "js::ser_opt_num", deserialize_with = "js::de_opt_num")]
            pub $field: Option<f64>,)+
        }

        impl StationData {
            fn empty(timestamp: DateTime<Utc>, place: &str) -> Self {
                Self { timestamp, place: place.to_owned(), $($field: None,)+ }
            }

            fn fields(&self) -> [(&'static str, Option<f64>); [$(stringify!($field)),+].len()] {
                [$((stringify!($field), self.$field)),+]
            }
        }
    };
}
station_data!(
    tempin,
    humidityin,
    temp,
    humidity,
    pressurerel,
    pressureabs,
    windgust,
    windspeed,
    winddir,
    maxdailygust,
    solarradiation,
    uv,
    rainrate,
    eventrain,
    hourlyrain,
    dailyrain,
    weeklyrain,
    monthlyrain,
    totalrain,
    minuterain,
    dewpt,
    feelslike,
);

/// Columns that charts may ask for. `maxdailygust` and `totalrain` are only live values, they are not stored.
pub const STORED_SENSORS: [&str; 20] = [
    "et0",
    "feelslike",
    "dewpt",
    "winddir",
    "windspeed",
    "windgust",
    "temp",
    "humidity",
    "pressureabs",
    "pressurerel",
    "solarradiation",
    "uv",
    "rainrate",
    "eventrain",
    "hourlyrain",
    "dailyrain",
    "weeklyrain",
    "monthlyrain",
    "tempin",
    "humidityin",
];

pub const TO_KM: f64 = 1.609344;
pub const TO_MM: f64 = 25.4;
pub const TO_HPA: f64 = 33.8639;

/// The first of the names that holds a number.
fn number(data: &Value, names: &[&str]) -> Option<f64> {
    names.iter().find_map(|name| {
        let v = data.get(name).filter(|v| !v.is_null() && v.as_str() != Some(""))?;
        Some(js::number(v)).filter(|n| n.is_finite())
    })
}

fn celsius(fahrenheit: f64) -> f64 {
    round((5.0 / 9.0) * (fahrenheit - 32.0), 1)
}

/// `None` means that the time of the reading cannot be understood.
pub fn decode(kind: StationType, data: &Value, place: &str, now: DateTime<Utc>) -> Option<StationData> {
    match kind {
        StationType::Ecowitt => decode_ecowitt(data, place, now),
        StationType::Json => decode_json(data, place, now),
        StationType::Dom | StationType::Garni1025Arcus | StationType::GoGenMe3900 | StationType::Wu => decode_wu(data, place, now),
    }
}

/// Weather Underground names and imperial units, also used by GoGen and Garni.
fn decode_wu(data: &Value, place: &str, now: DateTime<Utc>) -> Option<StationData> {
    let get = |names: &[&str], factor: f64, precision: i32| number(data, names).map(|v| round(v * factor, precision));
    let mut d = StationData::empty(js::device_date(data.get("dateutc"), now)?, place);
    d.temp = number(data, &["tempf"]).map(celsius);
    d.tempin = number(data, &["tempinf", "indoortempf"]).map(celsius);
    d.humidity = get(&["humidity"], 1.0, 0);
    d.humidityin = get(&["humidityin", "indoorhumidity"], 1.0, 0);
    d.pressurerel = get(&["baromrelin"], TO_HPA, 1);
    d.pressureabs = get(&["baromabsin", "baromin"], TO_HPA, 1);
    d.windspeed = get(&["windspeedmph"], TO_KM, 1);
    d.windgust = get(&["windgustmph"], TO_KM, 1);
    d.maxdailygust = get(&["maxdailygust", "maxdailygustmph"], TO_KM, 1);
    d.winddir = get(&["winddir"], 1.0, 0);
    d.rainrate = get(&["rainratein", "rainin"], TO_MM, 1);
    d.eventrain = get(&["eventrainin"], TO_MM, 1);
    d.hourlyrain = get(&["hourlyrainin"], TO_MM, 1);
    d.dailyrain = get(&["dailyrainin"], TO_MM, 1);
    d.weeklyrain = get(&["weeklyrainin"], TO_MM, 1);
    d.monthlyrain = get(&["monthlyrainin"], TO_MM, 1);
    d.totalrain = get(&["totalrainin"], TO_MM, 1);
    d.solarradiation = get(&["solarradiation"], 1.0, 0);
    d.uv = get(&["uv", "UV"], 1.0, 0);
    d.dewpt = number(data, &["dewptf"]).map(celsius).or_else(|| dew_point(d.temp, d.humidity));
    d.feelslike = feels_like(d.temp, d.humidity, d.windspeed);
    Some(d)
}

/// Ecowitt: metric names when the device has them, otherwise imperial ones.
fn decode_ecowitt(data: &Value, place: &str, now: DateTime<Utc>) -> Option<StationData> {
    let get =
        |metric: &[&str], imperial: &str, factor: f64| number(data, metric).map(|v| round(v, 1)).or_else(|| number(data, &[imperial]).map(|v| round(v * factor, 1)));
    let whole = |names: &[&str]| number(data, names).map(|v| round(v, 0));
    let temperature = |metric: &str, imperial: &str| number(data, &[metric]).map(|v| round(v, 1)).or_else(|| number(data, &[imperial]).map(celsius));
    let mut d = StationData::empty(js::device_date(data.get("dateutc"), now)?, place);
    d.temp = temperature("tempc", "tempf");
    d.tempin = temperature("tempinc", "tempinf");
    d.humidity = whole(&["humidity"]);
    d.humidityin = whole(&["humidityin"]);
    d.pressurerel = get(&["baromrelhpa"], "baromrelin", TO_HPA);
    d.pressureabs = get(&["baromabshpa"], "baromabsin", TO_HPA);
    d.windspeed = get(&["windspeedkmh"], "windspeedmph", TO_KM);
    d.windgust = get(&["windgustkmh"], "windgustmph", TO_KM);
    d.maxdailygust = get(&["maxdailygustkmh"], "maxdailygust", TO_KM);
    d.winddir = whole(&["winddir"]);
    d.rainrate = get(&["rainratemm", "rainrate"], "rainratein", TO_MM);
    d.eventrain = get(&["eventrainmm", "eventrain"], "eventrainin", TO_MM);
    d.hourlyrain = get(&["hourlyrainmm", "hourlyrain"], "hourlyrainin", TO_MM);
    d.dailyrain = get(&["dailyrainmm", "dailyrain"], "dailyrainin", TO_MM);
    d.weeklyrain = get(&["weeklyrainmm", "weeklyrain"], "weeklyrainin", TO_MM);
    d.monthlyrain = get(&["monthlyrainmm", "monthlyrain"], "monthlyrainin", TO_MM);
    d.totalrain = get(&["totalrainmm", "totalrain"], "totalrainin", TO_MM);
    d.solarradiation = whole(&["solarradiation"]);
    d.uv = whole(&["uv", "UV"]);
    d.dewpt = dew_point(d.temp, d.humidity);
    d.feelslike = feels_like(d.temp, d.humidity, d.windspeed);
    Some(d)
}

/// Our own JSON format, already metric.
fn decode_json(data: &Value, place: &str, now: DateTime<Utc>) -> Option<StationData> {
    let get = |name: &str, precision: i32| number(data, &[name]).map(|v| round(v, precision));
    let time = data.get("dateutc").filter(|v| js::truthy(v)).or_else(|| data.get("timestamp"));
    let mut d = StationData::empty(js::device_date(time, now)?, place);
    d.temp = get("temp", 1);
    d.tempin = get("tempin", 1);
    d.humidity = get("humidity", 0);
    d.humidityin = get("humidityin", 0);
    d.pressurerel = get("pressurerel", 1);
    d.pressureabs = get("pressureabs", 1);
    d.windspeed = get("windspeed", 1);
    d.windgust = get("windgust", 1);
    d.maxdailygust = get("maxdailygust", 1);
    d.winddir = get("winddir", 0);
    d.rainrate = get("rainrate", 1);
    d.eventrain = get("eventrain", 1);
    d.hourlyrain = get("hourlyrain", 1);
    d.dailyrain = get("dailyrain", 1);
    d.weeklyrain = get("weeklyrain", 1);
    d.monthlyrain = get("monthlyrain", 1);
    d.totalrain = get("totalrain", 1);
    d.solarradiation = get("solarradiation", 0);
    d.uv = get("uv", 0);
    d.dewpt = get("dewpt", 1).or_else(|| dew_point(d.temp, d.humidity));
    d.feelslike = get("feelslike", 1).or_else(|| feels_like(d.temp, d.humidity, d.windspeed));
    Some(d)
}

/// Joins the samples of one minute: averages, the strongest gust, the last rain counters.
pub fn aggregate(minute: DateTime<Utc>, samples: &[StationData]) -> Option<StationData> {
    let last = samples.last()?;
    let average = |get: fn(&StationData) -> Option<f64>, precision: i32| {
        let values: Vec<f64> = samples.iter().filter_map(get).collect();
        (!values.is_empty()).then(|| round(values.iter().sum::<f64>() / values.len() as f64, precision))
    };
    let latest = |get: fn(&StationData) -> Option<f64>| samples.iter().rev().find_map(get);
    let wind: Vec<(f64, f64)> = samples.iter().filter_map(|s| Some((s.winddir?, s.windspeed?))).collect();
    Some(StationData {
        timestamp: minute,
        place: last.place.clone(),
        tempin: average(|s| s.tempin, 1),
        temp: average(|s| s.temp, 1),
        feelslike: average(|s| s.feelslike, 1),
        dewpt: average(|s| s.dewpt, 1),
        pressurerel: average(|s| s.pressurerel, 1),
        pressureabs: average(|s| s.pressureabs, 1),
        windspeed: average(|s| s.windspeed, 1),
        rainrate: average(|s| s.rainrate, 1),
        solarradiation: average(|s| s.solarradiation, 0),
        uv: average(|s| s.uv, 0),
        humidityin: average(|s| s.humidityin, 0),
        humidity: average(|s| s.humidity, 0),
        windgust: samples.iter().filter_map(|s| s.windgust).reduce(f64::max).map(|g| round(g, 1)),
        winddir: (!wind.is_empty()).then(|| average_wind(&wind)),
        maxdailygust: latest(|s| s.maxdailygust),
        eventrain: latest(|s| s.eventrain),
        hourlyrain: latest(|s| s.hourlyrain),
        dailyrain: latest(|s| s.dailyrain),
        weeklyrain: latest(|s| s.weeklyrain),
        monthlyrain: latest(|s| s.monthlyrain),
        totalrain: latest(|s| s.totalrain),
        minuterain: None,
    })
}

/// Turns stored minutes into one array for every sensor.
pub fn trend(items: &[String]) -> Value {
    let mut out = Map::new();
    out.insert("timestamp".into(), Value::Array(Vec::new()));
    for (name, _) in StationData::empty(DateTime::UNIX_EPOCH, "").fields().iter().filter(|(n, _)| *n != "minuterain") {
        out.insert((*name).into(), Value::Array(Vec::new()));
    }
    let mut push = |name: &str, v: Value| {
        if let Some(Value::Array(a)) = out.get_mut(name) {
            a.push(v);
        }
    };
    let mut previous = 0;
    for data in items.iter().filter_map(|i| serde_json::from_str::<StationData>(i).ok()) {
        let time = data.timestamp.timestamp_millis();
        if time - previous < 60_000 {
            continue;
        }
        previous = time;
        push("timestamp", js::iso(&data.timestamp).into());
        for (name, v) in data.fields() {
            push(name, v.map_or(Value::Null, js::num));
        }
    }
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn at(s: &str) -> DateTime<Utc> {
        s.parse().unwrap()
    }

    #[test]
    fn names_round_trip() {
        for t in [StationType::Dom, StationType::Garni1025Arcus, StationType::GoGenMe3900, StationType::Wu, StationType::Ecowitt, StationType::Json] {
            assert_eq!(StationType::parse(t.name()), Some(t));
            assert_eq!(serde_json::to_value(t).unwrap(), json!(t.name()));
        }
        assert_eq!(StationType::parse("Nonsense"), None);
    }

    #[test]
    fn minute_uses_every_sensor_its_own_way() {
        let t = at("2026-01-01T10:00:00Z");
        let mut a = StationData::empty(t, "A");
        (a.temp, a.windgust, a.winddir, a.windspeed, a.dailyrain) = (Some(-0.5), Some(5.0), Some(350.0), Some(1.0), Some(1.0));
        let mut b = StationData::empty(t, "B");
        (b.temp, b.windgust, b.winddir, b.windspeed) = (Some(-0.4), Some(9.0), Some(10.0), Some(1.0));
        let m = aggregate(t, &[a, b, StationData::empty(t, "C")]).unwrap();
        assert_eq!((m.temp, m.windgust, m.winddir, m.dailyrain, m.humidity), (Some(-0.4), Some(9.0), Some(0.0), Some(1.0), None));
        assert_eq!(m.place, "C");
        assert!(aggregate(t, &[]).is_none());
    }

    #[test]
    fn stored_format_has_whole_numbers_and_nulls() {
        let mut d = StationData::empty(at("2026-01-01T10:00:00Z"), "X");
        (d.temp, d.humidity) = (Some(5.0), Some(70.5));
        let text = serde_json::to_string(&d).unwrap();
        assert!(text.starts_with(r#"{"timestamp":"2026-01-01T10:00:00.000Z","place":"X","tempin":null"#), "{text}");
        assert!(text.contains(r#""temp":5,"humidity":70.5"#), "{text}");
        assert_eq!(serde_json::from_str::<StationData>(&text).unwrap(), d);
    }

    #[test]
    fn trend_keeps_one_value_a_minute() {
        let item = |s: &str, t: f64| json!({"timestamp": s, "temp": t}).to_string();
        let t = trend(&[item("2026-01-01T10:00:00Z", 1.0), item("2026-01-01T10:00:30Z", 2.0), "broken".into(), item("2026-01-01T10:01:00Z", 3.5)]);
        assert_eq!(t["temp"], json!([1, 3.5]));
        assert_eq!(t["uv"], json!([null, null]));
        assert!(t.get("minuterain").is_none());
    }
}
