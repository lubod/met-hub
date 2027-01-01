import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DOM_PASSKEY, Server } from "../harness";
import { dom, ecowitt, garni, gogen, json, send } from "../payloads";

let s: Server;
beforeAll(async () => { s = await Server.start(); });
afterAll(async () => { await s?.stop(); });

const now = () => new Date(Math.floor(Date.now() / 1000) * 1000);

describe("decoding of every station type", () => {
  it("GoGen Me 3900: form body, found by PASSKEY, imperial units", async () => {
    const d = now();
    const r = await s.request(...send.gogen(d));
    expect([r.status, r.text]).toEqual([200, "OK"]);
    expect(await s.last("gogen001")).toEqual({
      timestamp: d.toISOString(), place: "GoGen garden", tempin: 23.4, humidityin: 62, pressurerel: 1022.3, pressureabs: 997,
      temp: 21.9, humidity: 72, winddir: 69, windspeed: 0.6, windgust: 1.8, maxdailygust: 5.5, rainrate: 0, eventrain: 0,
      hourlyrain: 0, dailyrain: 3, weeklyrain: 5.1, monthlyrain: 5.1, totalrain: 5.1, solarradiation: 19, uv: 0,
      minuterain: null, dewpt: 16.6, feelslike: 24,
    });
  });

  it("Garni 1025 Arcus: GET, dateutc=now, negative temperatures and wind chill", async () => {
    const before = Date.now();
    const r = await s.request(...send.garni("now"));
    expect([r.status, r.text]).toEqual([200, "OK"]);
    const last = await s.last("garni001");
    expect(Date.parse(last.timestamp)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(last.timestamp)).toBeLessThanOrEqual(Date.now());
    expect(last).toMatchObject({
      place: "Garni roof", temp: -4.7, dewpt: -8.1, humidity: 71, windspeed: 16.1, windgust: 22.9, winddir: 306, rainrate: 0,
      dailyrain: 1, solarradiation: 0, uv: 0, tempin: 22.7, humidityin: 69, pressureabs: 1013.9, pressurerel: null,
      eventrain: null, totalrain: null, maxdailygust: null, feelslike: -10.4,
    });
  });

  it("Weather Underground: GET with a UTC date", async () => {
    const d = now();
    const q = new URLSearchParams(garni(d.toISOString().slice(0, 19).replace("T", " "), { ID: "WU-PASSKEY-0001", baromin: "", baromabsin: "28.5" }));
    expect((await s.get(`/weatherstation/updateweatherstation.php?${q}`)).status).toBe(200);
    expect(await s.last("wu000001")).toMatchObject({ timestamp: d.toISOString(), pressureabs: 965.1, temp: -4.7 });
  });

  it("Ecowitt: form body with metric fields, negative halves round towards zero", async () => {
    const d = now();
    expect((await s.request(...send.ecowitt(d))).status).toBe(200);
    expect(await s.last("ecowitt1")).toMatchObject({
      timestamp: d.toISOString(), temp: -2.2, tempin: 21.3, humidity: 88, pressurerel: 1013.3, pressureabs: 989.2, windspeed: 12.7,
      windgust: 20.2, maxdailygust: 33.3, rainrate: 0.4, eventrain: 1.3, hourlyrain: 0.5, dailyrain: 2.6, weeklyrain: 7.2,
      monthlyrain: 20.1, totalrain: 320.5, solarradiation: 121, uv: 1, winddir: 181, dewpt: -3.9, feelslike: -6.6,
    });
  });

  it("Ecowitt: imperial fields are converted when metric ones are missing", async () => {
    const d = now();
    const body = gogen(d, { PASSKEY: "ECOWITT-PASSKEY" });
    expect((await s.request("/data/report", { form: body })).status).toBe(200);
    expect(await s.last("ecowitt1")).toMatchObject({ temp: 21.9, pressurerel: 1022.3, windgust: 1.8, dailyrain: 3, maxdailygust: 5.5 });
  });

  it("JSON: computed heat index and dew point", async () => {
    const d = now();
    expect((await s.request(...send.json(d))).status).toBe(200);
    expect(await s.last("json0001")).toMatchObject({
      timestamp: d.toISOString(), place: "JSON balcony", temp: 28.4, humidity: 61, windgust: 8.9, dewpt: 20.2, feelslike: 30.2,
      weeklyrain: null, minuterain: null,
    });
  });

  it("JSON: values given by the device win, strings are numbers, garbage is null", async () => {
    const body = json(now(), { temp: "5.05", dewpt: 1.26, feelslike: "-0.25", humidity: "abc", uv: "", winddir: null, windspeed: " 7 " });
    expect((await s.request("/api/ingest/json0001", { json: { ...body, PASSKEY: "JSON-PASSKEY-01" } })).status).toBe(200);
    expect(await s.last("json0001")).toMatchObject({ temp: 5.1, dewpt: 1.3, feelslike: -0.2, humidity: null, uv: null, winddir: null, windspeed: 7 });
  });

  it("Dom: nested rooms, missing rooms are left out", async () => {
    const d = now();
    const r = await s.request(...send.dom(d));
    expect([r.status, r.text]).toEqual([200, "OK"]);
    const last = await s.last("dom");
    expect(last).toMatchObject({
      timestamp: d.toISOString(), place: "Dom", temp: -3.4, humidity: 81.5, rain: false, tarif: 1, living_room_air: 22.4,
      living_room_floor: 26.1, living_room_reqall: 22.5, living_room_heat: true, living_room_off: false, guest_room_heat: false,
      bath_down_air: 24.6, bath_down_floor: 24.6, bath_down_heat: true, wardrobe_floor: 19.9, hall_up_heat: null,
    });
    expect(last).not.toHaveProperty("hall_up_air");
  });

  it("Dom: missing outdoor sensor and unknown tariff are null", async () => {
    const body = dom(now(), { vonku: null, tarif: { tarif: 0 }, obyvacka_vzduch: undefined });
    expect((await s.request(`/setDomData?PASSKEY=${DOM_PASSKEY}`, { json: body })).status).toBe(200);
    expect(await s.last("dom")).toMatchObject({ temp: null, humidity: null, rain: null, tarif: null, living_room_air: null });
  });
});

describe("storing", () => {
  it("adds the sample to the raw set with its time as the score", async () => {
    const d = new Date(now().getTime() - 20 * 60_000);
    await s.request(...send.gogen(d, { tempf: "50" }));
    const rows = await s.redis.zRangeByScoreWithScores("station_gogen001-minute-data", d.getTime(), d.getTime());
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0].value)).toMatchObject({ temp: 10, timestamp: d.toISOString() });
  });
});

describe("passkeys", () => {
  const fresh = () => gogen(now());
  it.each([
    ["unknown PASSKEY on /setData", "/setData", () => ({ form: { ...fresh(), PASSKEY: "NOBODY-KNOWS-IT" } }), 400, "Unknown PASSKEY or ID"],
    ["no PASSKEY on /setData", "/setData", () => ({ form: { dateutc: "now" } }), 400, "Invalid PASSKEY or ID"],
    ["empty body on /data/report", "/data/report", () => ({ body: "", headers: { "content-type": "application/x-www-form-urlencoded" } }), 400, "Invalid PASSKEY or ID"],
    ["unknown station on /setData/:id", "/setData/nobody", () => ({ form: fresh() }), 400, "Unknown PASSKEY or ID"],
    ["wrong PASSKEY on /setData/:id", "/setData/gogen001", () => ({ form: { ...fresh(), PASSKEY: "wrong" } }), 401, "Unauthorized: Invalid passkey"],
    ["no PASSKEY on /setData/:id", "/setData/garni001", () => ({ json: { dateutc: "now" } }), 401, "Unauthorized: Invalid passkey"],
    ["unknown ID on the WU address", "/weatherstation/updateweatherstation.php?ID=nobody&dateutc=now", () => ({ method: "GET" }), 400, "Unknown PASSKEY or ID"],
    ["no ID on the WU address", "/weatherstation/updateweatherstation.php?dateutc=now", () => ({ method: "GET" }), 400, "Invalid PASSKEY or ID"],
    ["missing passkey on /api/ingest", "/api/ingest/json0001", () => ({ json: json(now()) }), 401, "Invalid passkey header/param"],
    ["wrong passkey on /api/ingest", "/api/ingest/json0001", () => ({ json: json(now()), headers: { "x-passkey": "nope" } }), 401, "Unauthorized: Invalid passkey"],
    ["unknown station on /api/ingest", "/api/ingest/nobody", () => ({ json: json(now()), headers: { "x-passkey": "nope" } }), 400, "Unknown station ID"],
    ["dummy station does not open /api/ingest", "/api/ingest/dummy001", () => ({ json: json(now()), headers: { "x-passkey": "other" } }), 401, "Unauthorized: Invalid passkey"],
    ["wrong DOM_PASSKEY", "/setDomData", () => ({ json: dom(now()), headers: { "x-passkey": "nope" } }), 401, "Unauthorized: Invalid DOM_PASSKEY"],
    ["missing DOM_PASSKEY", "/setDomData", () => ({ json: dom(now()) }), 401, "Unauthorized: Invalid DOM_PASSKEY"],
  ] as const)("%s", async (_name, url, req, code, msg) => {
    const r = await s.request(url, req() as never);
    expect(r.status).toBe(code);
    expect(r.json).toEqual({ code, msg });
  });

  it("accepts the x-passkey header on /setData/:id", async () => {
    const r = await s.request("/setData/garni001", { json: { dateutc: "now", tempf: "50" }, headers: { "x-passkey": "GARNI-PASSKEY-1" } });
    expect(r.status).toBe(200);
  });

  it("a legacy 'dummy' station accepts any passkey on /setData/:id", async () => {
    expect((await s.request("/setData/dummy001", { form: { ...fresh(), PASSKEY: "HARDWARE-KEY" } })).status).toBe(200);
    expect((await s.request("/setData/dummy001", { form: { dateutc: "now", tempf: "41" } })).status).toBe(200);
    expect(await s.last("dummy001")).toMatchObject({ temp: 5 });
  });
});

describe("time of the sample", () => {
  const at = async (dateutc: string) => s.request("/setData/gogen001", { form: { PASSKEY: "GOGEN-PASSKEY-1", dateutc, tempf: "50" } });

  it("rejects an hour old and future samples with the date in the message", async () => {
    const old = new Date(now().getTime() - 3_600_000);
    const r = await at(old.toISOString().slice(0, 19).replace("T", " "));
    expect(r.status).toBe(400);
    expect(r.json.msg).toMatch(/^Old data [A-Z][a-z]{2} [A-Z][a-z]{2} \d\d \d{4} \d\d:\d\d:\d\d GMT\+0000 \(Coordinated Universal Time\)$/);
    const f = await at(new Date(Date.now() + 6 * 60_000).toISOString());
    expect([f.status, f.json.msg.slice(0, 12)]).toEqual([400, "Future data "]);
    expect((await at(new Date(Date.now() + 4 * 60_000).toISOString())).status).toBe(200);
    expect((await at(new Date(Date.now() - 59 * 60_000).toISOString())).status).toBe(200);
  });

  it("accepts the formats seen in the wild", async () => {
    const d = now(); const iso = d.toISOString(); const plain = iso.slice(0, 19).replace("T", " ");
    const loose = `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()} ${d.getUTCHours()}:${d.getUTCMinutes()}:${d.getUTCSeconds()}`;
    for (const f of [plain, loose, iso, `${plain}Z`, `${plain} UTC`, plain.replace(/-/g, "/"), ` ${plain} `, `${iso.slice(0, 19)}+00:00`, `${plain}+0000`, d.toUTCString()]) {
      const r = await at(f);
      expect([f, r.status]).toEqual([f, 200]);
      expect([f, (await s.last("gogen001")).timestamp]).toEqual([f, iso]);
    }
    expect((await at("")).status).toBe(200);
  });

  it.each(["garbage", "2026-13-01 10:00:00", "1735689600", "2026-01-01T10:00:00"])("rejects %s", async (f) => {
    const r = await at(f);
    expect([r.status, r.json.msg]).toEqual([400, "Invalid data timestamp"]);
  });

  it("Dom without a readable timestamp is rejected", async () => {
    const r = await s.request(...send.dom(now(), { timestamp: "nonsense" }));
    expect([r.status, r.json.msg]).toEqual([400, "Invalid data timestamp"]);
    const m = await s.request(...send.dom(now(), { timestamp: Date.now() }));
    expect(m.status).toBe(200);
  });
});

it("ecowitt payload builder stays metric", () => { expect(ecowitt(now())).not.toHaveProperty("tempf"); });
