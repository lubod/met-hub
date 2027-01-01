import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Req, Server, UserKey, utc } from "../harness";
import { dom, ecowitt, garni, gogen, json } from "../payloads";

// The same requests go to the Node and the Rust server at the same moment and both must leave
// the same data and give the same answers. Payloads are random but reproducible: PARITY_SEED=5.
const SEED = Number(process.env.PARITY_SEED || 1);
const ROUNDS = Number(process.env.PARITY_ROUNDS || 400);
let state = SEED;
const rnd = () => { state = (state * 1664525 + 1013904223) % 4294967296; return state / 4294967296; };
const pick = <T,>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];

let node: Server;
let rust: Server;
const end = new Date(Math.floor(Date.now() / 60_000) * 60_000);
const seed = async (pool: Server["pool"]) => {
  // setseed makes random() the same in both databases
  const c = await pool.connect();
  await c.query("SELECT setseed(0.42)");
  await c.query(`INSERT INTO station_gogen001 (timestamp, temp, humidity, tempin, pressurerel, pressureabs, windspeed, windgust, winddir, solarradiation, uv, rainrate, hourlyrain, dailyrain, feelslike, dewpt)
    SELECT t, CASE WHEN random() < 0.05 THEN NULL ELSE -5 + random() * 20 END, 30 + random() * 70, 20 + random(), 1000 + random() * 20, 980, random() * 30, random() * 50, random() * 359, random() * 800, random() * 9,
      CASE WHEN random() < 0.1 THEN random() * 5 ELSE 0 END, random() * 2, extract(hour FROM t) + random(), 1, 1
    FROM generate_series($1::timestamptz, $2::timestamptz, '7 minutes') t WHERE random() < 0.9`, [new Date(end.getTime() - 40 * 86_400_000), end]);
  await c.query(`INSERT INTO station_garni001 (timestamp, temp, humidity, dailyrain) SELECT t, -5 + random() * 20, 50, 1 FROM generate_series($1::timestamptz, $2::timestamptz, '20 minutes') t`,
    [new Date(end.getTime() - 5 * 86_400_000), end]);
  await c.query(`INSERT INTO station_dom (timestamp, temp, tarif, living_room_air, living_room_heat, bath_up_heat, hall_up_floor)
    SELECT t, random() * 9, 1 + (random() * 1)::int, 20 + random() * 4, random() < 0.3, random() < 0.5, 25 + random() FROM generate_series($1::timestamptz, $2::timestamptz, '13 minutes') t`,
  [new Date(end.getTime() - 40 * 86_400_000), end]);
  c.release();
};
beforeAll(async () => {
  [node, rust] = await Promise.all([Server.start({ kind: "node", seed, env: { INGEST_RATE_LIMIT: "100000" } }), Server.start({ kind: "rust", seed, env: { INGEST_RATE_LIMIT: "100000" } })]);
});
afterAll(async () => { await Promise.all([node?.stop(), rust?.stop()]); });

const both = async (url: string, r: Req) => {
  const ip = `172.16.${Math.floor(rnd() * 255)}.${Math.floor(rnd() * 255)}`;
  return Promise.all([node, rust].map((s) => s.request(url, { ...r, ip })));
};

const numbers = ["", " ", "0", "-0", "-0.05", "0.25", "-2.5", "2.5", "1e2", "0x1F", "abc", "NaN", "Infinity", "-9999", "12,5", " 7 ", "1.005", "99.95", "null", "+3", "5.", ".5", "1_000"];
const value = () => (rnd() < 0.25 ? pick(numbers) : (rnd() * 200 - 50).toFixed(Math.floor(rnd() * 6)));
const jsonValue = () => pick([value(), Number(value()) || 0, rnd() * 100 - 30, null, true, false, [], [5], ["7"], [1, 2], {}, -0.25, 1e-7, 22, 22.0]);
const date = (at: Date) => pick([
  utc(at), utc(at), utc(at), at.toISOString(), `${utc(at)} UTC`, `${utc(at)}+0000`, at.toUTCString(), utc(at).replace(/-0/g, "-"), utc(at).replace(/-/g, "/"), "now", "",
  utc(at).slice(0, 16), at.toISOString().slice(0, 19), String(at.getTime()), "garbage", "2026-02-30 10:00:00", `${utc(at)}.25`, `${utc(at)} +0100`, utc(at).slice(0, 10),
]);

/** Some fields get another value, some disappear, some appear under a name of another station type. */
function mutate<T>(base: Record<string, T>, any: () => T): Record<string, T> {
  const out = { ...base };
  const names = ["tempf", "tempc", "humidity", "windspeedmph", "windspeedkmh", "windgustmph", "winddir", "uv", "UV", "rainratein", "rainin", "rainrate", "dailyrainin", "dailyrain", "totalrainin",
    "indoortempf", "tempinf", "baromin", "baromrelhpa", "dewptf", "feelslike", "dewpt", "temp", "maxdailygust", "maxdailygustmph", "solarradiation"];
  for (const key of Object.keys(out)) if (!/PASSKEY|^ID$|dateutc|timestamp/.test(key)) { const r = rnd(); if (r < 0.35) out[key] = any(); else if (r < 0.45) delete out[key]; }
  for (let i = 0; i < 4; i += 1) out[pick(names)] = any();
  return out;
}

const roomSensor = () => pick<any>([{}, null, undefined, { temp: rnd() * 30 }, { temp: 22.0, kuri: 1, leto: 0, low: true }, { temp: "21.55", kuri: "0", reqall: 21 }, { temp: null, kuri: null, reqall: null }, 5, "x", { kuri: false, low: "" }]);
function domPayload(at: Date): any {
  const d: any = dom(at);
  for (const k of Object.keys(d)) if (k !== "timestamp" && rnd() < 0.5) d[k] = roomSensor();
  for (const k of ["kupelna_dole", "kupelna_hore", "satna_vzduch", "satna_podlaha", "chodba_vzduch", "chodba_podlaha", "zadverie_vzduch", "zadverie_podlaha"]) if (rnd() < 0.5) d[k] = roomSensor();
  d.tarif = pick<any>([{ tarif: 1 }, { tarif: "2" }, 3, "1", 0, null, {}, [], "", { tarif: null }, -1, "x"]);
  d.vonku = pick<any>([{ temp: -0.05, humidity: 80, rain: 1 }, { temp: "3", rain: "0" }, null, {}, { temp: "", humidity: "x", rain: 0 }, { rain: null }]);
  if (rnd() < 0.3) { d.temp = jsonValue(); d.rain = jsonValue(); d.humidity = jsonValue(); }
  d.timestamp = pick<any>([at.toISOString(), at.toISOString(), at.toISOString(), at.getTime(), at.toISOString().slice(0, 19), utc(at), null, undefined, "x", {}, true]);
  return d;
}

describe("samples", () => {
  it(`${ROUNDS} random samples give the same answer and the same stored data`, async () => {
    let accepted = 0;
    for (let i = 0; i < ROUNDS; i += 1) {
      const at = new Date(Date.now() - Math.floor(rnd() * 3_000_000));
      const kind = pick(["gogen", "garni", "ecowitt", "json", "dom"] as const);
      let id = "";
      let call: [string, Req];
      if (kind === "gogen") { id = "gogen001"; call = ["/setData", { form: { ...mutate(gogen(at), value), dateutc: date(at) } }]; }
      else if (kind === "garni") { id = "garni001"; call = [`/weatherstation/updateweatherstation.php?${new URLSearchParams({ ...mutate(garni("now"), value), dateutc: date(at) })}`, { method: "GET" }]; }
      else if (kind === "ecowitt") { id = "ecowitt1"; call = ["/data/report/", { form: { ...mutate(ecowitt(at), value), dateutc: date(at) } }]; }
      else if (kind === "json") { id = "json0001"; call = ["/api/ingest/json0001", { json: { ...mutate<unknown>(json(at), jsonValue), dateutc: date(at) }, headers: { "x-passkey": "JSON-PASSKEY-01" } }]; }
      else { id = "dom"; call = ["/setDomData", { json: domPayload(at), headers: { "x-passkey": "contract-dom-passkey" } }]; }
      const [a, b] = await both(...call);
      const shown = JSON.stringify(call[1].json ?? call[1].form ?? call[0]);
      expect([shown, b.status, b.text]).toEqual([shown, a.status, a.text]);
      if (a.status !== 200) continue;
      accepted += 1;
      const [x, y] = await Promise.all([node.last(id), rust.last(id)]);
      // "now" is the time of arrival, which is not the same millisecond
      if (Math.abs(Date.parse(x.timestamp) - Date.parse(y.timestamp)) < 1000) y.timestamp = x.timestamp;
      expect([shown, y]).toEqual([shown, x]);
      expect([shown, Object.keys(y).sort()]).toEqual([shown, Object.keys(x).sort()]);
    }
    expect(accepted).toBeGreaterThan(ROUNDS / 4);
  }, 120_000);
});

describe("requests for data", () => {
  const same = async (url: string, r: Req = {}, clean: (v: any) => any = (v) => v) => {
    const [a, b] = await both(url, r);
    const label = `${r.method ?? "GET"} ${url} ${r.as ?? ""}`;
    expect([label, b.status]).toEqual([label, a.status]);
    if (a.status !== 404) expect([label, b.json === undefined ? b.text : clean(b.json)]).toEqual([label, a.json === undefined ? a.text : clean(a.json)]);
    return a;
  };
  const range = (days: number, back = 0) => `start=${new Date(end.getTime() - (days + back) * 86_400_000).toISOString()}&end=${new Date(end.getTime() - back * 86_400_000).toISOString()}`;

  it("charts of every sensor and length", async () => {
    const station = ["temp", "humidity", "temp:humidity", "windspeed:windgust", "pressurerel", "rainrate:hourlyrain", "uv", "winddir", "et0", "temp:et0", "eventrain", "dailyrain:temp", "temp:", "x", "et0:temp"];
    for (const m of station) for (const r of [range(0.04), range(1), range(7), range(35), range(3, 45), range(365)]) await same(`/api/loadData?stationID=gogen001&measurement=${m}&${r}`, { as: "admin" });
    for (const m of ["temp", "et0", "dailyrain"]) for (const r of [range(1), range(4)]) await same(`/api/loadData?stationID=garni001&measurement=${m}&${r}`, { as: "viewer" });
    for (const m of ["tarif", "living_room_air", "living_room_air:living_room_heat", "living_room_heat", "hall_up_floor:bath_up_heat", "bath_up_reqall", "temp", "rain"]) {
      for (const r of [range(0.5), range(9)]) await same(`/api/loadData?stationID=dom&measurement=${m}&${r}`, { as: "dom" });
    }
    for (const q of ["start=2026-01-01&end=2026-01-05", "start=2026-01-01T10:00&end=2026-01-02%2010:00", "start=&end=", "", "start=2026-01-01"]) await same(`/api/loadData?stationID=gogen001&measurement=temp&${q}`, { as: "admin" });
  }, 120_000);

  it("rain, water and heating", async () => {
    const close = (v: any) => JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === "string" && /^\d+\.\d+$/.test(x) ? Number(Number(x).toPrecision(9)) : x));
    for (const id of ["gogen001", "garni001", "wu000001", "dom", "nobody"]) { await same(`/api/loadRainData/station/${id}`, { as: "admin" }, close); await same(`/api/getDailyET0/station/${id}`, { as: "admin" }); }
    for (const q of ["", "?living_room=3", "?living_room=-1&bath_up=abc&hall_up=1e1x", "?bed_room=", "?bed_room=1&bed_room=2"]) await same(`/api/loadHeatingData/dom${q}`, { as: "admin" });
  });

  it("every address for every account", async () => {
    const urls = ["/api/getAllStationsCfg", "/api/getUserProfile", "/api/config", "/api/stations/manage", "/api/getLastData/dom", "/api/getTrendData/dom", "/api/getLastData/station/dom", "/api/getTrendData/station/gogen001",
      "/api/loadHeatingData/dom", "/api/getLastData/station/json0001", "/api/getLastData/station/json0001/", "/API/getlastdata/Station/json0001", "/api/getLastData/station/JSON0001", "/events", "/nothing", "/api/nothing", "/health/", "/api/getLastData",
      "/api/getForecast", "/api/getAstronomicalData?lat=1&lon=2", "/api/mqtt/other"];
    const profile = (v: any) => (v?.user ? { ...v, user: { ...v.user, createdAt: 0, expiresAt: 0 } } : v);
    // Known difference: Node sends an empty `passkey` with the home station.
    const clean = (v: any) => (Array.isArray(v) ? v.map(({ passkey: _, ...rest }) => rest) : profile(v));
    for (const as of [undefined, "admin", "owner", "other", "viewer", "dom"] as (UserKey | undefined)[]) for (const u of urls) await same(u, { as }, clean);
  });

  it("wrong methods and bodies", async () => {
    const bodies: Req[] = [{ body: "", headers: { "content-type": "application/json" } }, { body: " ", headers: { "content-type": "application/json" } }, { json: [1] }, { json: [] }, { body: "null", headers: { "content-type": "application/json" } },
      { form: {} }, { body: "PASSKEY=a&PASSKEY=b", headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" } }, { body: "%%%=1&=&a", headers: { "content-type": "application/x-www-form-urlencoded" } },
      { body: "\ufeff{}", headers: { "content-type": "application/json; charset=utf-8" } }, { json: { PASSKEY: { a: 1 } } }, { json: { PASSKEY: "" } }, { json: { PASSKEY: "dummy", dateutc: "x" } }];
    for (const url of ["/setData", "/setData/gogen001", "/setData/dummy001", "/setData/nobody", "/data/report", "/api/ingest/json0001", "/api/ingest/nobody", "/setDomData", "/setDomData?PASSKEY=contract-dom-passkey", "/api/addStation", "/api/googleLogin"]) {
      for (const b of bodies) await same(url, { method: "POST", ...b, as: "owner" });
    }
    for (const m of ["PUT", "DELETE", "PATCH", "HEAD"]) for (const url of ["/setData", "/api/config", "/api/loadData", "/events"]) await same(url, { method: m });
  });

  it("changes with odd values", async () => {
    const odd = ["", " ", "x", null, 5, true, [], {}, "12.5abc", "-90", 90.0001, "1e2", ["7"]];
    for (const v of odd) for (const field of ["place", "public", "lat", "lon", "other"]) await same("/api/stations/gogen001", { method: "PATCH", json: { [field]: v }, as: "owner" });
    for (const v of odd) await same("/api/stations/garni001/access", { method: "POST", json: { email: v }, as: "owner" });
    for (const v of odd) await same("/api/stations/garni001/access", { method: "DELETE", json: { email: v }, as: "owner" });
    for (const v of odd) for (const field of ["enabled", "days", "hour"]) await same("/api/settings/retention", { method: "PUT", json: { enabled: true, days: 500, hour: 3, [field]: v }, as: "admin" }, () => null);
    for (const v of odd) for (const field of ["lat", "lon", "place", "type", "passkey"]) await same("/api/addStation", { method: "POST", json: { lat: 1, lon: 2, place: "p", type: "JSON", passkey: "short", [field]: v }, as: "viewer" });
    await same("/api/stations/manage", { as: "admin" });
  });
});
