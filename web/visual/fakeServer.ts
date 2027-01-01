// Serves a built frontend with made-up answers that are the same every time.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

export const NOW = Date.parse("2026-06-15T10:23:30Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The server sends about this many points of history. */
const POINTS = 480;

const wave = (i: number, mid: number, size: number, period: number, digits = 1) =>
  Number((mid + size * Math.sin((2 * Math.PI * i) / period) + size * 0.2 * Math.sin(i * 1.7)).toFixed(digits));

const STATIONS = [
  { id: "garden01", lat: 48.15, lon: 17.11, place: "Garden", type: "GoGen Me 3900", public: true, canViewHistory: true, owner: "u1" },
  { id: "roof0001", lat: 49.2, lon: 18.7, place: "Roof", type: "Garni 1025 Arcus", public: false, canViewHistory: true, owner: "u1" },
  { id: "dom", lat: 48.15, lon: 17.11, place: "Home", type: "Dom", public: false, canViewHistory: true, owner: "u1" },
];
const USER = { id: "u1", given_name: "Ada", family_name: "Min", email: "ada@example.test", createdAt: NOW - HOUR, expiresAt: NOW + 24 * HOUR };
const ROOMS = ["living_room", "guest_room", "bed_room", "boys_room", "petra_room", "entry_hall", "bath_down", "bath_up", "wardrobe", "hall_up"];

const station = (place: string) => ({
  timestamp: new Date(NOW - 20_000).toISOString(), place, tempin: 23.4, humidityin: 47, temp: 21.7, humidity: 58, pressurerel: 1018.2,
  pressureabs: 1001.4, windgust: 14.8, windspeed: 7.6, winddir: 245, maxdailygust: 27.4, solarradiation: 612.3, uv: 6, rainrate: 0.4,
  eventrain: 1.2, hourlyrain: 0.3, dailyrain: 1.2, weeklyrain: 8.9, monthlyrain: 34.1, totalrain: 512.6, minuterain: 0, dewpt: 13.1, feelslike: 21.9,
});

function stationTrend() {
  const line = (mid: number, size: number, digits = 1) => Array.from({ length: 60 }, (_, i) => wave(i, mid, size, 45, digits));
  const out: Record<string, unknown[]> = { timestamp: Array.from({ length: 60 }, (_, i) => new Date(NOW - (60 - i) * MINUTE).toISOString()) };
  const mids: Record<string, [number, number, number?]> = {
    tempin: [23.4, 0.2], humidityin: [47, 1, 0], temp: [21.5, 0.6], humidity: [58, 3, 0], pressurerel: [1018, 0.3], pressureabs: [1001, 0.3],
    windgust: [14, 6], windspeed: [7, 3], winddir: [240, 40, 0], solarradiation: [600, 90], uv: [6, 1, 0], rainrate: [0.3, 0.3], feelslike: [21.7, 0.5], dewpt: [13, 0.3],
  };
  for (const key of ["minuterain", "maxdailygust", "eventrain", "hourlyrain", "dailyrain", "weeklyrain", "monthlyrain", "totalrain"]) mids[key] = [5, 1];
  for (const [key, [mid, size, digits]] of Object.entries(mids)) out[key] = line(mid, size, digits);
  // a station that was silent for a while
  out.temp.splice(20, 6, null, null, null, null, null, null);
  return out;
}

function home() {
  const out: Record<string, unknown> = { timestamp: new Date(NOW - 15_000).toISOString(), place: "Home", temp: 21.7, humidity: 58, rain: false, tarif: 1 };
  ROOMS.forEach((room, i) => {
    Object.assign(out, {
      [`${room}_air`]: 21 + i * 0.3, [`${room}_floor`]: 23 + i * 0.4, [`${room}_reqall`]: 21.5, [`${room}_heat`]: i % 3 === 0, [`${room}_off`]: i === 4, [`${room}_low`]: i === 5,
    });
  });
  return out;
}

function homeTrend() {
  const out: Record<string, unknown[]> = {
    timestamp: Array.from({ length: 60 }, (_, i) => new Date(NOW - (60 - i) * MINUTE).toISOString()),
    temp: Array.from({ length: 60 }, (_, i) => wave(i, 21, 0.5, 40)), humidity: Array.from({ length: 60 }, (_, i) => wave(i, 58, 2, 50, 0)),
    rain: Array.from({ length: 60 }, () => false), tarif: Array.from({ length: 60 }, () => 1),
  };
  ROOMS.forEach((room, r) => {
    out[`${room}_air`] = Array.from({ length: 60 }, (_, i) => wave(i, 21 + r * 0.3, 0.2, 50));
    out[`${room}_floor`] = Array.from({ length: 60 }, (_, i) => wave(i, 23 + r * 0.4, 0.5, 35));
    out[`${room}_heat`] = Array.from({ length: 60 }, (_, i) => (i + r * 7) % 30 < 12);
  });
  return out;
}

function heating() {
  const one = (k: number) => ({
    totalKWh: 12.4 * k, totalRuntimeMinutes: 640 * k,
    rooms: Object.fromEntries(ROOMS.map((room, i) => [room, { runtimeMinutes: (40 + i * 11) * k, kwh: Number(((0.4 + i * 0.2) * k).toFixed(2)), powerKw: 0.5 }])),
  });
  return { today: one(1), yesterday: one(2), last24h: one(1.5), last7d: one(9), last30d: one(33) };
}

function history(url: URL) {
  const [first, second] = (url.searchParams.get("measurement") ?? "").split(":");
  const start = Date.parse(url.searchParams.get("start")!);
  const end = Date.parse(url.searchParams.get("end")!);
  const step = (end - start) / POINTS;
  const bool = first.endsWith("_heat");
  const [mid, size] = first === "winddir" ? [180, 150] : first.startsWith("pressure") ? [1010, 6] : first.includes("rain") || first === "et0" ? [3, 2] : first === "temp" ? [3, 9] : [22, 4];
  const data = Array.from({ length: POINTS }, (_, i) => {
    const v = bool ? Number(i % 60 < 25) : wave(i, mid, size, 320);
    const gap = i >= 200 && i < 212;
    const row: Record<string, unknown> = { timestamp: start + i * step, min: gap ? null : v, max: gap ? null : bool ? v : Number((v + 0.6).toFixed(1)) };
    if (first === "et0") row.rain = i % 40 < 3 ? 1.4 : 0;
    // numbers that come right from the database are text
    if (first !== "et0" && !gap) Object.assign(row, { min: bool ? row.min : (row.min as number).toFixed(1), max: bool ? row.max : (row.max as number).toFixed(1) });
    if (first !== "et0") row.timestamp = String(row.timestamp);
    if (second) row[second] = second.endsWith("_heat") ? Number(i % 60 < 25) : wave(i, mid + 1, size / 2, 230);
    return row;
  });
  const values = data.flatMap((d) => [d.min, d.max]).filter((v) => v != null).map(Number);
  return { data, stats: { min: Math.min(...values), max: Math.max(...values), avg: 4.2, first: values[0], last: values.at(-1) } };
}

function forecast() {
  const codes = ["clearsky_day", "partlycloudy_day", "cloudy", "lightrain", "rain", "heavyrain", "fog", "lightsnow"];
  const from = Date.parse("2026-06-15T10:00:00Z");
  const timeseries: unknown[] = [];
  for (let h = 0; h < 216; h += h < 60 ? 1 : 6) {
    const temp = wave(h, 4, 9, 24);
    const rain = h % 17 < 5 ? Number(((h % 17) * 0.8).toFixed(1)) : 0;
    const code = codes[Math.floor(h / 5) % codes.length];
    timeseries.push({
      time: new Date(from + h * HOUR).toISOString(),
      data: {
        instant: { details: { air_pressure_at_sea_level: 1015, air_temperature: temp, cloud_area_fraction: Math.abs(wave(h, 50, 40, 30)), relative_humidity: 60, wind_from_direction: (h * 13) % 360, wind_speed: Math.abs(wave(h, 5, 4, 36)) } },
        ...(h < 60 ? { next_1_hours: { summary: { symbol_code: code }, details: { precipitation_amount: rain } } } : {}),
        next_6_hours: { summary: { symbol_code: code }, details: { precipitation_amount: rain * 2, air_temperature_min: temp - 2, air_temperature_max: temp + 2 } },
        next_12_hours: { summary: { symbol_code: code }, details: {} },
      },
    });
  }
  return { properties: { timeseries } };
}

function answer(url: URL, signedIn: boolean): unknown {
  const p = url.pathname;
  const own = signedIn ? STATIONS : STATIONS.filter((s) => s.public).map((s) => ({ ...s, owner: undefined, canViewHistory: false }));
  if (p === "/api/config") return { googleClientId: "" };
  if (p === "/api/getUserProfile") return signedIn ? { user: USER, isAdmin: true } : {};
  if (p === "/api/getAllStationsCfg") return own;
  if (p === "/api/getLastData/dom") return home();
  if (p === "/api/getTrendData/dom") return homeTrend();
  if (p === "/api/loadHeatingData/dom") return heating();
  if (p.startsWith("/api/getLastData/station/")) return station(own.find((s) => p.endsWith(s.id))?.place ?? "");
  if (p.startsWith("/api/getTrendData/station/")) return stationTrend();
  if (p.startsWith("/api/getDailyET0/")) return { et0: 4.8, rain: 1.2 };
  if (p.startsWith("/api/loadRainData/")) return [0.3, 0.9, 1.2, 1.2, 1.2, 4.4, 8.9, 34.1].map((sum, i) => ({ interval: String(i), sum }));
  if (p === "/api/loadData") return history(url);
  if (p === "/api/getForecast") return forecast();
  if (p === "/api/getAstronomicalData") return { properties: { sunrise: { time: "2026-06-15T02:52+00:00" }, sunset: { time: "2026-06-15T18:54+00:00" } } };
  if (p === "/api/settings") {
    return {
      settings: {
        mqtt: { enabled: false, haDiscovery: true, topicBase: "methub" }, retention: { enabled: true, days: 730, hour: 3 },
        bridge: { autoClaim: true, autoClaimMaxPerDay: 5, forwardUpstream: false, upstreamWuUrl: "https://wu.example.test", upstreamEcowittUrl: "" },
      },
      runtime: { mqttClients: 0, retentionLastRun: null },
    };
  }
  if (p === "/api/stations/manage") {
    return STATIONS.map((s, i) => ({ ...s, ownerEmail: "ada@example.test", sharedWith: i === 1 ? ["vera@example.test"] : [], canDelete: s.id !== "dom" }));
  }
  return undefined;
}

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg" };

/** Files are looked up in the given folders in their order. */
export async function serve(folders: string[], signedIn: boolean): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://localhost");
    if (url.pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream" }).write(": open\n\n");
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      const body = answer(url, signedIn);
      res.writeHead(body === undefined ? 404 : 200, { "content-type": "application/json" }).end(JSON.stringify(body ?? {}));
      return;
    }
    const name = url.pathname === "/" || url.pathname === "/settings" ? "index.html" : url.pathname.slice(1);
    const file = folders.map((dir) => path.join(dir, name)).find((f) => fs.existsSync(f));
    if (!file || name === "sw.js") { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(fs.readFileSync(file));
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
