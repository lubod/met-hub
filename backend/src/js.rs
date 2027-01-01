//! JavaScript semantics the stored data and the API depend on. The Node server wrote years of
//! data with `Math.round`, `Number()` and `new Date()`, so the same input must give the same value.

use chrono::{DateTime, Duration, NaiveDate, SecondsFormat, TimeZone, Utc};
use regex::Regex;
use serde::{Deserialize, Deserializer, Serializer};
use serde_json::{Number, Value};
use std::sync::LazyLock;

/// `Math.round`: halves go towards positive infinity, so -2.5 is -2 (Rust's `round` gives -3).
pub fn math_round(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 { floor + 1.0 } else { floor }
}

pub fn round(value: f64, precision: i32) -> f64 {
    let multiplier = 10f64.powi(precision);
    math_round(value * multiplier) / multiplier
}

/// `Number.prototype.toFixed`: exact ties go away from zero.
pub fn to_fixed(x: f64, digits: usize) -> String {
    if x < 0.0 {
        return format!("-{}", to_fixed(-x, digits));
    }
    let x = x.abs();
    let exact = format!("{x:.40}");
    let dot = exact.find('.').unwrap_or(exact.len() - 1);
    let tail = &exact[dot + 1 + digits..];
    let tie = tail.starts_with('5') && tail[1..].bytes().all(|b| b == b'0');
    if !tie {
        return format!("{x:.digits$}");
    }
    let mut out: Vec<u8> = exact.as_bytes()[..dot + 1 + digits].to_vec();
    let mut carry = true;
    for b in out.iter_mut().rev().filter(|b| **b != b'.') {
        if !carry {
            break;
        }
        carry = *b == b'9';
        *b = if carry { b'0' } else { *b + 1 };
    }
    if carry {
        out.insert(0, b'1');
    }
    String::from_utf8(out).unwrap_or_default().trim_end_matches('.').to_owned()
}

/// `Number(x.toFixed(digits))`
pub fn fixed(x: f64, digits: usize) -> f64 {
    to_fixed(x, digits).parse().unwrap_or(0.0)
}

/// `JSON.stringify` of a number: 5 and not 5.0, and null instead of NaN.
pub fn num(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 1e15 { Value::from(x as i64) } else { Number::from_f64(x).map_or(Value::Null, Value::Number) }
}

pub fn ser_num<S: Serializer>(x: &f64, s: S) -> Result<S::Ok, S::Error> {
    if x.fract() == 0.0 && x.abs() < 1e15 { s.serialize_i64(*x as i64) } else { s.serialize_f64(*x) }
}

pub fn ser_opt_num<S: Serializer>(x: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    match x {
        Some(v) if v.is_finite() => ser_num(v, s),
        _ => s.serialize_none(),
    }
}

/// Anything that is not a number is read as missing.
pub fn de_opt_num<'de, D: Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    Ok(Value::deserialize(d)?.as_f64())
}

/// `Number(string)`, NaN when it is not a number.
pub fn number_from_str(s: &str) -> f64 {
    let t = s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if t.is_empty() {
        return 0.0;
    }
    for (prefixes, radix) in [(["0x", "0X"], 16), (["0o", "0O"], 8), (["0b", "0B"], 2)] {
        if let Some(digits) = prefixes.iter().find_map(|p| t.strip_prefix(p)) {
            return if digits.starts_with(['+', '-']) { f64::NAN } else { u64::from_str_radix(digits, radix).map_or(f64::NAN, |v| v as f64) };
        }
    }
    match t {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if t.bytes().all(|b| matches!(b, b'0'..=b'9' | b'+' | b'-' | b'.' | b'e' | b'E')) => t.parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// `Number(value)`; a missing value is the caller's business.
pub fn number(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => number_from_str(s),
        Value::Array(a) if a.len() <= 1 => a.first().map_or(0.0, |x| if x.is_null() { 0.0 } else { number_from_str(&string(x)) }),
        Value::Array(_) | Value::Object(_) => f64::NAN,
    }
}

/// `parseFloat`: the longest numeric prefix.
pub fn parse_float(s: &str) -> f64 {
    static PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)").unwrap());
    PREFIX.captures(s).and_then(|c| c[1].parse().ok()).unwrap_or(f64::NAN)
}

pub fn parse_float_value(v: &Value) -> f64 {
    parse_float(&string(v))
}

/// `String(value)`
pub fn string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.as_f64().map_or_else(|| n.to_string(), |f| num(f).to_string()),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
        other => other.to_string(),
    }
}

pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `date.toISOString()`
pub fn iso(d: &DateTime<Utc>) -> String {
    d.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub mod iso_date {
    use super::{DateTime, Deserialize, Deserializer, Serializer, Utc, Value, date_from_value, iso};

    pub fn serialize<S: Serializer>(d: &DateTime<Utc>, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&iso(d))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<DateTime<Utc>, D::Error> {
        date_from_value(&Value::deserialize(d)?).ok_or_else(|| serde::de::Error::custom("Invalid timestamp"))
    }
}

/// `String(date)` in a container that runs in UTC.
pub fn date_string(d: &DateTime<Utc>) -> String {
    d.format("%a %b %d %Y %H:%M:%S GMT+0000 (Coordinated Universal Time)").to_string()
}

/// `new Date(string)` for the formats devices use. A date without a zone is UTC.
pub fn date_from_str(s: &str) -> Option<DateTime<Utc>> {
    static DATE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:(T|\s+)(\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d+))?)?)?\s*(?:(Z|GMT|UTC)?\s*([+-])(\d{2}):?(\d{2})|(Z|GMT|UTC))?$",
        )
        .unwrap()
    });
    let s = s.trim();
    let Some(c) = DATE.captures(s) else {
        // "Tue, 06 Apr 2021 08:42:00 GMT" and the result of String(date)
        return DateTime::parse_from_rfc2822(s).ok().map(|d| d.to_utc()).or_else(|| {
            let core = s.trim_end_matches("UTC").trim_end_matches("GMT").trim_end();
            chrono::NaiveDateTime::parse_from_str(core, "%a %b %d %Y %H:%M:%S").ok().map(|d| d.and_utc())
        });
    };
    let int = |i: usize| c.get(i).map_or(Some(0), |m| m.as_str().parse::<i64>().ok());
    let (month, day, hour, minute, second) = (int(2)?, int(3)?, int(5)?, int(6)?, int(7)?);
    let midnight = hour == 24 && minute == 0 && second == 0;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || (hour > 23 && !midnight) || minute > 59 || second > 59 {
        return None;
    }
    let millis = c.get(8).map_or(0, |m| format!("{:0<3}", m.as_str())[..3].parse::<i64>().unwrap_or(0));
    let zone = match (c.get(10), int(11)?, int(12)?) {
        (Some(sign), h, m) => (h * 60 + m) * if sign.as_str() == "-" { -1 } else { 1 },
        _ => 0,
    };
    // Counting days from the first of the month lets February 30 roll over like in V8.
    let first = NaiveDate::from_ymd_opt(int(1)? as i32, month as u32, 1)?.and_hms_opt(0, 0, 0)?.and_utc();
    Some(first + Duration::days(day - 1) + Duration::minutes(hour * 60 + minute - zone) + Duration::seconds(second) + Duration::milliseconds(millis))
}

/// `new Date(value)`
pub fn date_from_value(v: &Value) -> Option<DateTime<Utc>> {
    match v {
        Value::String(s) => date_from_str(s),
        Value::Null | Value::Bool(_) | Value::Number(_) => {
            let ms = number(v).trunc();
            (ms.abs() <= 8.64e15).then(|| Utc.timestamp_millis_opt(ms as i64).single()).flatten()
        }
        Value::Array(_) | Value::Object(_) => date_from_str(&string(v)),
    }
}

/// The `dateutc` field of a weather station: nothing or "now" is the moment of arrival.
pub fn device_date(v: Option<&Value>, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    static ZONED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$").unwrap());
    let Some(v) = v.filter(|v| truthy(v)) else { return Some(now) };
    let s = string(v);
    if s == "now" {
        return Some(now);
    }
    let t = s.trim();
    // "2026-01-01T10:00:00" without a zone was never accepted from devices.
    if !ZONED.is_match(t) && t.contains(['T', 't']) && t.starts_with(|c: char| c.is_ascii_digit()) {
        return None;
    }
    date_from_str(t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rounds_like_javascript() {
        for (x, p, want) in
            [(-2.5, 0, -2.0), (2.5, 0, 3.0), (-0.25, 1, -0.2), (0.25, 1, 0.3), (-2.25, 1, -2.2), (1.005, 2, 1.0), (0.499_999_999_999_999_94, 0, 0.0), (-3.6, 0, -4.0)]
        {
            assert_eq!(round(x, p), want, "{x} {p}");
        }
    }

    #[test]
    fn to_fixed_like_javascript() {
        for (x, d, want) in [
            (0.125, 2, "0.13"),
            (2.5, 0, "3"),
            (9.5, 0, "10"),
            (1.005, 2, "1.00"),
            (-1.5, 0, "-2"),
            (0.0, 1, "0.0"),
            (48.1481, 2, "48.15"),
            (99.995, 2, "100.00"),
            (-0.001, 2, "-0.00"),
            (999.5, 0, "1000"),
        ] {
            assert_eq!(to_fixed(x, d), want, "{x} {d}");
        }
    }

    #[test]
    fn numbers_like_javascript() {
        for (v, want) in [
            (json!("12.5"), 12.5),
            (json!(" 7 "), 7.0),
            (json!(""), 0.0),
            (json!("0x10"), 16.0),
            (json!("1e3"), 1000.0),
            (json!(".5"), 0.5),
            (json!("5."), 5.0),
            (json!(true), 1.0),
            (json!(["5"]), 5.0),
            (json!([]), 0.0),
        ] {
            assert_eq!(number(&v), want, "{v}");
        }
        for v in [json!("abc"), json!("inf"), json!("nan"), json!("1,5"), json!("12abc"), json!(["1", "2"]), json!({}), json!("1e"), json!("--5")] {
            assert!(number(&v).is_nan(), "{v}");
        }
        assert_eq!((parse_float("2.5kW"), parse_float("-.5"), parse_float("1e2x")), (2.5, -0.5, 100.0));
        assert!(parse_float("abc").is_nan());
        assert_eq!((num(5.0).to_string(), num(-0.0).to_string(), num(5.1).to_string(), num(f64::NAN).to_string()), ("5".into(), "0".into(), "5.1".into(), "null".into()));
    }

    /// The expected values were printed by Node 24 running the original `parseDate`.
    #[test]
    fn device_dates_like_node() {
        let now = Utc.timestamp_opt(1_800_000_000, 0).unwrap();
        for (s, want) in [
            ("2021-04-06 08:42:00", "2021-04-06T08:42:00.000Z"),
            ("2021-4-6 8:42:0", "2021-04-06T08:42:00.000Z"),
            ("2021-04-06T08:42:00Z", "2021-04-06T08:42:00.000Z"),
            ("2021-04-06 08:42:00Z", "2021-04-06T08:42:00.000Z"),
            ("2021-04-06T08:42:00+02:00", "2021-04-06T06:42:00.000Z"),
            ("2021-04-06 08:42:00+0200", "2021-04-06T06:42:00.000Z"),
            ("2021-04-06", "2021-04-06T00:00:00.000Z"),
            ("2021-04-06 08:42", "2021-04-06T08:42:00.000Z"),
            ("2021/04/06 08:42:00", "2021-04-06T08:42:00.000Z"),
            ("2021-04-06 08:42:00.123", "2021-04-06T08:42:00.123Z"),
            ("2021-04-06T08:42:00.123456Z", "2021-04-06T08:42:00.123Z"),
            ("2021-04-06T08:42:00.1Z", "2021-04-06T08:42:00.100Z"),
            ("Tue, 06 Apr 2021 08:42:00 GMT", "2021-04-06T08:42:00.000Z"),
            ("Tue Apr 06 2021 08:42:00", "2021-04-06T08:42:00.000Z"),
            ("2021-02-30 08:42:00", "2021-03-02T08:42:00.000Z"),
            ("2021-04-06 08:42:00 utc", "2021-04-06T08:42:00.000Z"),
            ("  2021-04-06 08:42:00 ", "2021-04-06T08:42:00.000Z"),
            ("2021-04-06 24:00:00", "2021-04-07T00:00:00.000Z"),
            ("2021-04-06  08:42:00", "2021-04-06T08:42:00.000Z"),
            ("2021-04-06 08:42:00 GMT+0200", "2021-04-06T06:42:00.000Z"),
            ("2021-04-06 08:42:00 -0200", "2021-04-06T10:42:00.000Z"),
        ] {
            assert_eq!(device_date(Some(&json!(s)), now).map(|d| iso(&d)).as_deref(), Some(want), "{s}");
        }
        for s in ["2021-04-06T08:42:00", "1617698520000", "garbage", "2021-13-06 08:42:00", "2021-04-06 25:00:00", "2021-04-06+08:42:00", "2021-04-06 08:42:60"] {
            assert_eq!(device_date(Some(&json!(s)), now), None, "{s}");
        }
        assert_eq!(device_date(Some(&json!(1_617_698_520)), now), None);
        for v in [None, Some(json!("now")), Some(json!("")), Some(Value::Null)] {
            assert_eq!(device_date(v.as_ref(), now), Some(now));
        }
        assert_eq!(date_string(&now), "Fri Jan 15 2027 08:00:00 GMT+0000 (Coordinated Universal Time)");
    }

    #[test]
    fn plain_dates() {
        assert_eq!(date_from_value(&json!(1_735_689_600_123_i64)).map(|d| iso(&d)).as_deref(), Some("2025-01-01T00:00:00.123Z"));
        assert_eq!(date_from_value(&json!("2021-04-06T08:42:00")).map(|d| iso(&d)).as_deref(), Some("2021-04-06T08:42:00.000Z"));
        assert_eq!(date_from_value(&Value::Null), Some(DateTime::UNIX_EPOCH));
        assert_eq!(date_from_value(&json!({})), None);
    }
}
