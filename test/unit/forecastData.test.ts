import { describe, it, expect } from "vitest";
import ForecastData from "../../client/forecast/forecastData";

describe("ForecastData safety and precipitation aggregation", () => {
  it("ignores null or malformed astronomical and forecast payloads without throwing", () => {
    const fd = new ForecastData();
    expect(() => fd.setAstronomicalData(null)).not.toThrow();
    expect(() => fd.setAstronomicalData({})).not.toThrow();
    expect(() => fd.setForecast(null)).not.toThrow();
    expect(() => fd.setForecast({ properties: {} })).not.toThrow();
    expect(fd.sunrise).toBeNull();
    expect(fd.rows).toEqual([]);
  });

  it("does not double-count day-0 precipitation when timeseries starts at 00/06/12/18 UTC", () => {
    const fd = new ForecastData();
    const timeseries = [];
    for (let h = 0; h < 24; h += 1) {
      const hour = String(h).padStart(2, "0");
      timeseries.push({
        time: `2026-12-26T${hour}:00:00Z`,
        data: {
          instant: {
            details: {
              air_pressure_at_sea_level: 1013,
              air_temperature: 10,
              cloud_area_fraction: 50,
              relative_humidity: 60,
              wind_from_direction: 180,
              wind_speed: 3,
            },
          },
          next_1_hours: {
            summary: { symbol_code: "cloudy" },
            details: { precipitation_amount: 1.0 },
          },
          next_6_hours: {
            summary: { symbol_code: "rain" },
            details: {
              precipitation_amount: 6.0,
              air_temperature_min: 8,
              air_temperature_max: 12,
            },
          },
          next_12_hours: {
            summary: { symbol_code: "rain" },
          },
        },
      });
    }

    fd.setForecast({ properties: { timeseries } });
    const day0 = [...fd.days.values()][0];
    // Four 6-hour blocks * 6.0 mm = 24.0 mm (must NOT add extra 6.0 mm uptoFirst6)
    expect(day0.precipitation_amount).toBe(24.0);
    expect(fd.forecast_6h[0].precipitation_amount).toBe(6.0);
  });
});
