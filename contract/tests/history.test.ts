import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server } from "../harness";

// Two days of minute data: day curves with a cold night, rain in one hour, one gap and one sensor outage.
let s: Server;
const end = new Date(Math.floor(Date.now() / 60_000) * 60_000);
const start = new Date(end.getTime() - 2 * 86_400_000);
beforeAll(async () => {
  s = await Server.start({
    seed: async (pool) => {
      await pool.query(`INSERT INTO station_gogen001 (timestamp, temp, humidity, tempin, pressurerel, pressureabs, windspeed, windgust, winddir, solarradiation, uv, rainrate, hourlyrain, dailyrain, feelslike, dewpt)
        SELECT t, CASE WHEN n BETWEEN 300 AND 320 THEN NULL ELSE round((-1.5 + 9 * sin(n / 229.0))::numeric, 1) END, 60 + (n % 30), 21.5, 1013.2, 990.4, (n % 17) * 0.7, (n % 23), (n * 7) % 360,
          greatest(0, 500 * sin(n / 229.0))::int, 1, CASE WHEN n BETWEEN 2700 AND 2730 THEN 1.2 ELSE 0 END, CASE WHEN n >= 2700 THEN least((n - 2699) * 0.1, 3) ELSE 0 END, CASE WHEN n >= 2700 THEN least((n - 2699) * 0.1, 3) ELSE 0 END, 1.5, -2.5
        FROM (SELECT t, (row_number() OVER (ORDER BY t))::int AS n FROM generate_series($1::timestamptz, $2::timestamptz, '1 minute') t) q WHERE n NOT BETWEEN 1000 AND 1100`, [start, new Date(end.getTime() - 60_000)]);
      await pool.query(`INSERT INTO station_dom (timestamp, temp, tarif, living_room_air, living_room_floor, living_room_heat, bath_up_heat)
        SELECT t, 1.5, 1, 22.5, 25.1, extract(minute FROM t) < 15, extract(minute FROM t) < 30 FROM generate_series($1::timestamptz, $2::timestamptz, '1 minute') t`, [start, new Date(end.getTime() - 60_000)]);
    },
  });
});
afterAll(async () => { await s?.stop(); });

const load = (id: string, m: string, from = start, to = end, as: any = "admin") =>
  s.get(`/api/loadData?stationID=${id}&measurement=${encodeURIComponent(m)}&start=${from.toISOString()}&end=${to.toISOString()}`, { as });

describe("GET /api/loadData", () => {
  it.each([["start=x&end=2026-01-02", "Invalid date params"], ["start=2026-01-02&end=2026-01-01", "start must be before end"],
    ["start=2024-01-01&end=2025-06-01", "Date range too large (max 366 days)"], ["start=2026-01-01", "Invalid params"]])("refuses %s", async (q, msg) => {
    const r = await s.get(`/api/loadData?stationID=gogen001&measurement=temp&${q}`, { as: "admin" });
    expect([r.status, r.json.msg]).toEqual([400, msg]);
  });

  it("buckets a range into about 500 points, database numbers stay text", async () => {
    const r = await load("gogen001", "temp:humidity");
    expect(r.status).toBe(200);
    expect(r.json.data).toHaveLength(481);
    expect(r.json.data[0]).toMatchObject({ grp: "1", min: expect.stringMatching(/^-?\d+\.\d$/), max: expect.any(String), humidity: expect.any(Number) });
    expect(Number(r.json.data[0].timestamp)).toBe(start.getTime());
    expect(r.json.data.find((x: any) => x.humidity === null)).toMatchObject({ min: null, max: null }); // the gap
    expect(r.json.data.find((x: any) => x.min === null && x.humidity !== null)).toBeDefined(); // the sensor outage
    expect(r.json.stats).toMatchObject({ min: expect.stringMatching(/^-10\.\d$/), max: "7.5", first: expect.any(String), last: expect.any(String) });
    expect(Number(r.json.stats.avg)).not.toBeNaN();
  });

  it("short ranges use minutes", async () => {
    const r = await load("gogen001", "tempin", new Date(end.getTime() - 3_600_000), end);
    expect(r.json.data).toHaveLength(61);
    expect(r.json.stats).toMatchObject({ min: "21.5", max: "21.5", first: "21.5", last: "21.5" });
  });

  it("booleans of the heating become 0 and 1", async () => {
    const r = await load("dom", "living_room_floor:living_room_heat");
    expect(r.json.data[0]).toMatchObject({ min: "25.1", living_room_heat: expect.any(Number) });
    const h = await load("dom", "living_room_heat", new Date(end.getTime() - 3_600_000), end);
    expect(h.json.stats).toMatchObject({ min: 0, max: 1 });
    expect(Number(h.json.stats.avg)).toBeCloseTo(0.25, 5);
  });

  it("evapotranspiration is computed from the raw rows", async () => {
    const r = await load("gogen001", "et0");
    expect(r.json.data).toHaveLength(480);
    expect(r.json.data[0]).toEqual({ grp: 1, timestamp: start.getTime(), min: expect.any(Number), max: expect.any(Number), rain: 0 });
    expect(r.json.stats.sum).toBeGreaterThan(1);
    expect(r.json.stats.rain).toBe(3);
  });

  it("unknown columns answer null and never reach the database", async () => {
    for (const m of ["nonsense", "maxdailygust", "temp:nonsense", ":temp", "tarif"]) expect([m, (await load("gogen001", m)).text]).toEqual([m, "null"]);
    expect((await load("dom", "temp")).text).toBe("null");
    const bad = await load("gogen001", "temp\";drop");
    expect([bad.status, bad.json]).toEqual([500, { code: 500, msg: "Internal Server Error" }]);
  });

  it("a station without a table has no data", async () => {
    await s.pool.query("DROP TABLE station_json0001");
    const empty = { stats: { min: null, max: null, avg: null, first: null, last: null }, data: [] };
    expect((await load("json0001", "temp")).json).toEqual(empty);
    expect((await load("json0001", "et0")).json).toEqual(empty);
    expect((await s.get("/api/loadRainData/station/json0001", { as: "admin" })).json[7]).toEqual({ interval: "4week", sum: 0 });
    expect((await s.get("/api/getDailyET0/station/json0001", { as: "admin" })).json).toEqual({ et0: 0, rain: 0 });
  });
});

it("GET /api/loadRainData sums the rain of eight periods", async () => {
  const r = await s.get("/api/loadRainData/station/gogen001", { as: "owner" });
  expect(r.json.map((x: any) => x.interval)).toEqual(["1hour", "3hour", "6hour", "12hour", "1day", "3day", "1week", "4week"]);
  expect(Number(r.json[7].sum)).toBeGreaterThan(2);
  const none = await s.get("/api/loadRainData/station/wu000001", { as: "admin" });
  expect(none.json.every((x: any) => Number(x.sum) === 0)).toBe(true);
});

it("GET /api/getDailyET0 is computed once a minute and cached", async () => {
  const r = await s.get("/api/getDailyET0/station/gogen001");
  expect(r.json).toEqual({ et0: expect.any(Number), rain: 3 });
  expect(JSON.parse((await s.redis.get("ET0_DAILY_CACHE_gogen001"))!)).toEqual(r.json);
  expect(await s.redis.ttl("ET0_DAILY_CACHE_gogen001")).toBeGreaterThan(50);
  await s.redis.set("ET0_DAILY_CACHE_gogen001", JSON.stringify({ et0: 9, rain: 9 }));
  expect((await s.get("/api/getDailyET0/station/gogen001")).json).toEqual({ et0: 9, rain: 9 });
});

it("GET /api/loadHeatingData/dom counts minutes and energy, powers can be changed", async () => {
  const r = await s.get("/api/loadHeatingData/dom?bath_up=2&living_room=abc", { as: "dom" });
  expect(Object.keys(r.json)).toEqual(["today", "yesterday", "last24h", "last7d", "last30d"]);
  expect(r.json.last24h.rooms.living_room).toEqual({ runtimeMinutes: expect.any(Number), kwh: expect.any(Number), powerKw: 2.254 });
  expect(Math.abs(r.json.last24h.rooms.living_room.runtimeMinutes - 360)).toBeLessThanOrEqual(2);
  expect(r.json.last7d.rooms.bath_up).toEqual({ runtimeMinutes: 1440, kwh: 48, powerKw: 2 });
  expect(Object.keys(r.json.today.rooms)).toHaveLength(10);
});

it("cached forecasts are served, bad coordinates refused", async () => {
  await s.redis.set("FORECAST_CACHE_48.15_17.11", JSON.stringify({ properties: { meta: { updated_at: "x" }, timeseries: [1] } }));
  expect((await s.get("/api/getForecast?lat=48.1481&lon=17.1067")).json.properties.timeseries).toEqual([1]);
  await s.redis.set("ASTRONOMICAL_DATA_CACHE_48.15_17.11_2026-07-02", JSON.stringify({ properties: { sunrise: 1 } }));
  expect((await s.get("/api/getAstronomicalData?lat=48.1481&lon=17.1067&date=2026-07-01T22:30:00Z")).json.properties).toEqual({ sunrise: 1 });
  for (const q of ["", "?lat=1", "?lat=91&lon=1", "?lat=a&lon=1", "?lat=1&lon=181"]) expect([q, (await s.get(`/api/getForecast${q}`)).status]).toEqual([q, 400]);
  for (const q of ["?lat=1&lon=1", "?lat=1&lon=1&date=x", "?lat=-91&lon=1&date=2026-01-01"]) expect([q, (await s.get(`/api/getAstronomicalData${q}`)).status]).toEqual([q, 400]);
});
