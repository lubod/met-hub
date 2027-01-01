import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server, freePort, until } from "../harness";
import { dom, gogen, send } from "../payloads";

// The live Node server with its store, and the Rust server as its shadow on the same PostgreSQL.
let live: Server;
let shadow: Server;
beforeAll(async () => {
  const port = await freePort();
  live = await Server.start({ kind: "node", store: true, env: { SHADOW_URL: `http://127.0.0.1:${port}` } });
  // Left by the first version of the shadow: a copy of a view has no key.
  await live.pool.query("CREATE SCHEMA shadow");
  await live.pool.query("CREATE TABLE shadow.station_ecowitt1 (LIKE public.station_ecowitt1)");
  shadow = await Server.start({ kind: "rust", role: "all", port, shadowOf: live });
});
afterAll(async () => { await shadow?.stop(); await live?.stop(); });

const settings = (json: unknown) => live.request("/api/settings/bridge", { method: "PUT", as: "admin", json });

describe("shadow", () => {
  it("gets every sample and ends with the same minutes", async () => {
    const minute = Math.floor(Date.now() / 60_000) * 60_000;
    const at = (min: number, sec: number) => new Date(minute - min * 60_000 + sec * 1000);
    let n = 0;
    for (let min = 12; min > 2; min -= 1) {
      for (const sec of [3, 20, 41]) {
        n += 1;
        const odd = { tempf: String(20 + n * 1.37), humidity: String(40 + n), windspeedmph: String(n % 7), winddir: String((n * 77) % 360), windgustmph: n % 5 ? "3.3" : "" };
        expect((await live.request(...send.gogen(at(min, sec), odd))).status).toBe(200);
        expect((await live.request(...send.ecowitt(at(min, sec), { tempc: String(-5.55 + n / 7) }))).status).toBe(200);
        expect((await live.request(...send.json(at(min, sec), { temp: -3.25 + n / 9 }))).status).toBe(200);
        expect((await live.request(...send.dom(at(min, sec), { tarif: { tarif: 1 + (n % 2) } }))).status).toBe(200);
      }
    }
    expect((await live.request(...send.garni("now"))).status).toBe(200);
    expect(await until(async () => (await shadow.last("garni001")) != null, 3000)).toBe(true);
    const [a, b] = [await live.last("garni001"), await shadow.last("garni001")];
    expect(Math.abs(Date.parse(a.timestamp) - Date.parse(b.timestamp))).toBeLessThan(50);
    expect({ ...b, timestamp: 0 }).toEqual({ ...a, timestamp: 0 });

    const rows = async (schema: string, id: string) => (await live.pool.query(`SELECT * FROM ${schema}."station_${id}" ORDER BY timestamp`).catch(() => ({ rows: [] }))).rows;
    expect(await until(async () => (await rows("public", "json0001")).length >= 10 && (await rows("shadow", "json0001")).length >= 10 && (await rows("shadow", "dom")).length >= 10, 75_000, 250)).toBe(true);
    for (const id of ["gogen001", "ecowitt1", "json0001", "dom"]) {
      expect(await rows("shadow", id)).toEqual(await rows("public", id));
    }
    expect(live.output).not.toMatch(/shadow: /);

    await live.pool.query("UPDATE shadow.station_gogen001 SET temp = 99 WHERE timestamp = $1", [at(5, 0)]);
    shadow.spawn("parity", {}, ["1"]);
    expect(await until(() => /\d+ of \d+ minutes are the same/.test(shadow.output), 5000)).toBe(true);
    const [, same, all] = shadow.output.match(/(\d+) of (\d+) minutes are the same/)!;
    expect([Number(all) >= 40, Number(all) - Number(same)]).toEqual([true, 1]);
    const { rows: [found] } = await live.pool.query("SELECT live, shadow, same, differences FROM shadow.parity WHERE station = 'gogen001'");
    expect(found).toMatchObject({ live: 10, shadow: 10, same: 9, differences: [{ temp: [expect.any(Number), 99] }] });
  }, 100_000);

  it("reads the history of the live server and changes nothing", async () => {
    const session = await shadow.get("/api/getUserProfile", { as: "owner" });
    expect(session.json.user.id).toBe("u-owner");
    for (const [url, method] of [["/api/addStation", "POST"], ["/api/stations/gogen001", "PATCH"], ["/api/stations/gogen001", "DELETE"], ["/api/settings/retention", "PUT"], ["/api/settings/retention/run", "POST"]]) {
      const r = await shadow.request(url, { method, json: {}, as: "admin" });
      expect([url, r.status, r.json]).toEqual([url, 503, { code: 503, msg: "Read-only preview" }]);
    }
    expect((await shadow.request("/api/logout", { method: "POST" })).status).toBe(200);
    await live.pool.query("INSERT INTO station_gogen001 (timestamp, temp) VALUES (now() - interval '3 days', 5)");
    const range = `start=${new Date(Date.now() - 4 * 86_400_000).toISOString()}&end=${new Date().toISOString()}`;
    const [a, b] = await Promise.all([live, shadow].map((s) => s.get(`/api/loadData?stationID=gogen001&measurement=temp&${range}`, { as: "owner" })));
    expect(b.json.stats).toEqual(a.json.stats);
  });

  it("learns about new stations from the live server and never creates its own", async () => {
    expect((await settings({ autoClaim: true, autoClaimMaxPerDay: 5, forwardUpstream: false, upstreamWuUrl: "https://example.com", upstreamEcowittUrl: "https://example.com" })).status).toBe(200);
    const device = () => live.request("/setData", { form: gogen(new Date(), { PASSKEY: "BRAND-NEW-DEVICE" }) });
    expect((await device()).status).toBe(200);
    const { rows } = await live.pool.query("SELECT id FROM stations WHERE passkey = 'BRAND-NEW-DEVICE'");
    expect(rows).toHaveLength(1);
    expect(await until(async () => { await device(); return (await shadow.last(rows[0].id)) != null; }, 5000, 200)).toBe(true);
    expect((await live.pool.query("SELECT 1 FROM stations WHERE passkey = 'BRAND-NEW-DEVICE'")).rowCount).toBe(1);
  });

  it("the live server does not notice that the shadow is gone", async () => {
    await shadow.stopProcesses();
    const r = await live.request("/setDomData", { json: dom(new Date()), headers: { "x-passkey": "contract-dom-passkey" } });
    expect([r.status, r.text]).toEqual([200, "OK"]);
    expect(await until(() => live.output.includes("shadow: copy failed"), 4000)).toBe(true);
    expect(live.output).not.toMatch(/PASSKEY|contract-dom-passkey/);
    expect((await live.get("/health")).status).toBe(200);
  });

  it("does not start on the Redis database of the live server", async () => {
    const wrong = shadow.spawn("all", { REDIS_URL: "redis://127.0.0.1:56379/0" });
    const code = await new Promise((resolve) => { wrong.once("exit", resolve); });
    expect(code).toBe(1);
    expect(shadow.output).toContain("SHADOW needs its own Redis database");
  });
});
