//! Formulas. `libm` instead of the standard library, because it is the same family of
//! implementations as the one in V8 and gives the same result on every system.

use crate::js::round;
use libm::{acos, atan2, cos, exp, log, pow, sin, sqrt, tan};
use std::f64::consts::PI;

pub const DEFAULT_LAT: f64 = 50.08;

pub fn deg2rad(degrees: f64) -> f64 {
    degrees * (PI / 180.0)
}

fn rad2deg(radians: f64) -> f64 {
    radians * (180.0 / PI)
}

/// Average direction weighted by speed; with no wind at all every sample counts the same.
pub fn average_wind(samples: &[(f64, f64)]) -> f64 {
    let windy = samples.iter().any(|(_, speed)| *speed > 0.0);
    let (mut sin_sum, mut cos_sum, mut weight) = (0.0, 0.0, 0.0);
    for (direction, speed) in samples {
        let speed = if windy { speed.max(0.0) } else { 1.0 };
        sin_sum += sin(deg2rad(*direction)) * speed;
        cos_sum += cos(deg2rad(*direction)) * speed;
        weight += speed;
    }
    if weight == 0.0 { 0.0 } else { round((rad2deg(atan2(sin_sum, cos_sum)) + 360.0) % 360.0, 0) }
}

pub fn dew_point(temp: Option<f64>, humidity: Option<f64>) -> Option<f64> {
    let (temp, humidity) = (temp?, humidity?);
    if humidity <= 0.0 || humidity > 100.0 {
        return None;
    }
    let (b, c) = (17.67, 243.5);
    let lambda = log(humidity / 100.0) + (b * temp) / (c + temp);
    Some(round((c * lambda) / (b - lambda), 1))
}

/// Wind chill when it is cold, heat index when it is hot, apparent temperature between them.
pub fn feels_like(temp: Option<f64>, humidity: Option<f64>, wind: Option<f64>) -> Option<f64> {
    let temp = temp?;
    if let Some(wind) = wind.filter(|w| temp <= 10.0 && *w > 4.8) {
        return Some(round(13.12 + 0.6215 * temp - 11.37 * pow(wind, 0.16) + 0.3965 * temp * pow(wind, 0.16), 1));
    }
    if let Some(r) = humidity.filter(|h| temp >= 26.7 && *h >= 40.0) {
        let t = temp * 1.8 + 32.0;
        let mut hi = 0.5 * (t + 61.0 + (t - 68.0) * 1.2 + r * 0.094);
        if hi >= 80.0 {
            hi = -42.379 + 2.04901523 * t + 10.14333127 * r - 0.22475541 * t * r - 0.00683783 * t * t - 0.05481717 * r * r
                + 0.00122874 * t * t * r
                + 0.00085282 * t * r * r
                - 0.00000199 * t * t * r * r;
            if r > 85.0 && (80.0..=87.0).contains(&t) {
                hi += ((r - 85.0) / 10.0) * ((87.0 - t) / 5.0);
            }
        }
        return Some(round((hi - 32.0) / 1.8, 1));
    }
    let Some(humidity) = humidity else { return Some(temp) };
    let v = wind.unwrap_or(0.0) / 3.6;
    let e = (humidity / 100.0) * 6.105 * exp((17.27 * temp) / (237.7 + temp));
    Some(round(temp + 0.33 * e - 0.7 * v - 4.0, 1))
}

/// Extraterrestrial radiation, MJ/m² a day.
fn radiation(latitude: f64, day: u32) -> f64 {
    let day = f64::from(day);
    let phi = deg2rad(latitude);
    let dr = 1.0 + 0.033 * cos((2.0 * PI * day) / 365.0);
    let delta = 0.409 * sin(((2.0 * PI * day) / 365.0) - 1.39);
    let omega = -tan(phi) * tan(delta);
    let omega = if omega <= -1.0 {
        PI
    } else if omega >= 1.0 {
        0.0
    } else {
        acos(omega)
    };
    37.586 * dr * (omega * sin(phi) * sin(delta) + cos(phi) * cos(delta) * sin(omega))
}

pub struct Sample {
    pub temp: Option<f64>,
    pub humidity: Option<f64>,
    pub wind_kmh: Option<f64>,
    pub solar: Option<f64>,
    pub pressure: Option<f64>,
}

/// Evapotranspiration of grass by Penman-Monteith, mm a day.
pub fn penman_monteith(s: &Sample, latitude: f64, day: u32) -> Option<f64> {
    let (t, humidity) = (s.temp?, s.humidity?);
    let u2 = s.wind_kmh.map_or(2.0, |w| w / 3.6);
    let rs = s.solar.map_or(0.0, |r| r * 0.0864);
    let es = 0.6108 * exp((17.27 * t) / (t + 237.3));
    let ea = (es * humidity) / 100.0;
    let delta = (4098.0 * es) / pow(t + 237.3, 2.0);
    let p = s.pressure.unwrap_or(1013.25) / 10.0;
    let gamma = 0.000665 * p;
    let rso = 0.75 * radiation(latitude, day);
    let cloud = if rs > 0.0 && rso > 0.0 { (rs / rso).min(1.0) } else { 0.5 };
    let rnl = 4.903e-9 * pow(t + 273.15, 4.0) * (0.34 - 0.14 * sqrt(ea)) * (1.35 * cloud - 0.35);
    let rn = (1.0 - 0.23) * rs - rnl;
    let numerator = 0.408 * delta * (rn - 0.0) + gamma * (900.0 / (t + 273.15)) * u2 * (es - ea);
    let denominator = delta + gamma * (1.0 + 0.34 * u2);
    Some(round((numerator / denominator).max(0.0), 3))
}

/// Evapotranspiration from the lowest and highest temperature of a day, mm.
pub fn hargreaves(tmin: f64, tmax: f64, latitude: f64, day: u32) -> f64 {
    let mean = (tmax + tmin) / 2.0;
    let ra = 0.408 * radiation(latitude, day);
    round((0.0023 * ra * (mean + 17.8) * sqrt((tmax - tmin).max(0.0))).max(0.0), 3)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winds() {
        assert_eq!(average_wind(&[(350.0, 1.0), (10.0, 1.0)]), 0.0);
        assert_eq!(average_wind(&[(90.0, 0.0), (180.0, 0.0)]), 135.0);
        assert_eq!(average_wind(&[(90.0, 10.0), (270.0, 0.0)]), 90.0);
    }

    #[test]
    fn temperatures() {
        assert_eq!(dew_point(Some(20.0), Some(50.0)), Some(9.3));
        assert_eq!(dew_point(Some(20.0), Some(0.0)), None);
        assert_eq!(dew_point(None, Some(50.0)), None);
        assert_eq!(feels_like(Some(-4.7), Some(71.0), Some(16.1)), Some(-10.4));
        assert_eq!(feels_like(Some(28.4), Some(61.0), Some(3.2)), Some(30.2));
        assert_eq!(feels_like(Some(21.9), Some(72.0), Some(0.6)), Some(24.0));
        assert_eq!(feels_like(Some(15.0), None, None), Some(15.0));
        assert_eq!(feels_like(None, Some(50.0), None), None);
    }
}
