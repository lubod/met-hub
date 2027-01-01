import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server } from "../harness";
import { ecowitt, garni, gogen } from "../payloads";

let s: Server;
beforeAll(async () => { s = await Server.start(); });
afterAll(async () => { await s?.stop(); });

const putAs = (as: any, section: string, json: unknown) => s.request(`/api/settings/${section}`, { method: "PUT", json, as });
const put = (section: string, json: unknown) => putAs("admin", section, json);
const bridge = (over = {}) => ({
  autoClaim: false, autoClaimMaxPerDay: 5, forwardUpstream: false, ownerId: "",
  upstreamWuUrl: "https://weatherstation.wunderground.com/weatherstation/updateweatherstation.php", upstreamEcowittUrl: "https://api.ecowitt.net/api/v3/realtime", ...over,
});

describe("settings", () => {
  it("are for the admin only", async () => {
    for (const [as, code] of [[undefined, 401], ["owner", 403]] as const) {
      expect((await s.get("/api/settings", { as })).status).toBe(code);
      expect((await putAs(as, "retention", {})).status).toBe(as ? 403 : 401);
      expect((await s.request("/api/settings/retention/run", { method: "POST", as })).status).toBe(code);
    }
    expect((await s.get("/api/settings", { as: "owner" })).json.msg).toBe("Admins only");
  });

  it("start with everything risky turned off", async () => {
    const r = await s.get("/api/settings", { as: "admin" });
    expect(r.json.settings.retention).toEqual({ enabled: false, days: 730, hour: 3 });
    expect(r.json.settings.bridge).toEqual(bridge());
    expect(r.json.runtime.retentionLastRun).toBeNull();
  });

  it("are saved in PostgreSQL and announced", async () => {
    const r = await put("retention", { enabled: true, days: 500, hour: 4 });
    expect([r.status, r.json.settings.retention]).toEqual([200, { enabled: true, days: 500, hour: 4 }]);
    const row = (await s.pool.query("SELECT value, updated_by FROM settings WHERE key = 'retention'")).rows[0];
    expect(row).toEqual({ value: { enabled: true, days: 500, hour: 4 }, updated_by: "admin@example.test" });
  });

  it.each([
    ["nonsense", {}, "Unknown settings section"], ["retention", { enabled: "x" }, "retention.enabled must be boolean"],
    ["retention", { enabled: true, days: 30, hour: 3 }, "retention.days must be between 400 and 3650"],
    ["retention", { enabled: true, days: 400, hour: 24 }, "retention.hour must be 0-23"],
    ["bridge", bridge({ autoClaim: 1 }), "bridge.autoClaim must be boolean"], ["bridge", bridge({ autoClaimMaxPerDay: 1001 }), "bridge.autoClaimMaxPerDay must be 0-1000"],
    ["bridge", bridge({ forwardUpstream: null }), "bridge.forwardUpstream must be boolean"], ["bridge", bridge({ ownerId: 5 }), "bridge.ownerId must be a string"],
    ["bridge", bridge({ upstreamWuUrl: "http://example.com" }), "upstreamWuUrl must be an https URL"], ["bridge", bridge({ upstreamWuUrl: 5 }), "upstreamWuUrl must be an https URL"],
    ["bridge", bridge({ upstreamEcowittUrl: "https://u:p@example.com" }), "upstreamEcowittUrl must not contain credentials"],
    ...["localhost", "a.local", "x.internal", "10.1.2.3", "127.0.0.1", "169.254.169.254", "172.20.0.1", "192.168.1.1", "100.99.99.99", "0.0.0.0", "[::1]", "[fd00::1]", "[::ffff:10.0.0.1]", "2130706433"]
      .map((h) => ["bridge", bridge({ upstreamWuUrl: `https://${h}/x` }), "upstreamWuUrl must target a public https host"] as const),
  ] as const)("refuse %s %o", async (section, body, msg) => {
    const r = await put(section, body);
    expect([r.status, r.json.msg]).toEqual([400, msg]);
  });

  it("retention deletes only rows older than the window", async () => {
    await s.pool.query("INSERT INTO station_gogen001 (timestamp, temp) VALUES (now() - interval '501 days', 1), (now() - interval '499 days', 2)");
    await s.pool.query("INSERT INTO station_dom (timestamp, temp) VALUES (now() - interval '600 days', 1)");
    const r = await s.request("/api/settings/retention/run", { method: "POST", as: "admin" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ totalDeleted: 2, partial: false, durationMs: expect.any(Number) });
    expect(r.json.tables.find((t: any) => t.table === "station_gogen001")).toEqual({ table: "station_gogen001", deleted: 1 });
    expect((await s.pool.query("SELECT temp FROM station_gogen001")).rows).toEqual([{ temp: "2.0" }]);
    expect((await s.get("/api/settings", { as: "admin" })).json.runtime.retentionLastRun).toBe(r.json.finishedAt);
  });
});

describe("taking over unknown stations", () => {
  const unknown = (key: string, ip: string) => s.request("/setData", { form: gogen(new Date(), { PASSKEY: key }), headers: { "x-forwarded-for": ip } });

  it("is off by default", async () => {
    expect((await unknown("UNKNOWN-DEVICE-0", "198.51.100.1")).status).toBe(400);
  });

  it("creates a private station of the admin, guesses the type and respects the daily limit per address", async () => {
    expect((await put("bridge", bridge({ autoClaim: true, autoClaimMaxPerDay: 2 }))).status).toBe(200);
    expect((await unknown("UNKNOWN-DEVICE-1", "198.51.100.2")).status).toBe(200);
    expect((await s.request("/data/report", { form: ecowitt(new Date(), { PASSKEY: "UNKNOWN-DEVICE-2" }), headers: { "x-forwarded-for": "198.51.100.2" } })).status).toBe(200);
    expect((await unknown("UNKNOWN-DEVICE-3", "198.51.100.2")).status).toBe(400);
    const q = new URLSearchParams(garni("now", { ID: "UNKNOWN-DEVICE-4" }));
    expect((await s.get(`/weatherstation/updateweatherstation.php?${q}`, { headers: { "x-forwarded-for": "198.51.100.3" } })).status).toBe(200);
    const { rows } = await s.pool.query("SELECT passkey, type, place, owner_id, is_public FROM stations WHERE passkey LIKE 'UNKNOWN%' ORDER BY passkey");
    expect(rows).toEqual([
      { passkey: "UNKNOWN-DEVICE-1", type: "Weather Underground", place: "Intercepted UNKNOWN-DEVI", owner_id: "u-admin", is_public: false },
      { passkey: "UNKNOWN-DEVICE-2", type: "Ecowitt", place: "Intercepted UNKNOWN-DEVI", owner_id: "u-admin", is_public: false },
      { passkey: "UNKNOWN-DEVICE-4", type: "Weather Underground", place: "Intercepted UNKNOWN-DEVI", owner_id: "u-admin", is_public: false },
    ]);
    expect(await s.redis.get("bridge:claimed:total")).toBe("3");
  });

  it("refuses short and very long keys, stops at 50 stations", async () => {
    expect((await unknown("SHORT", "198.51.100.4")).status).toBe(400);
    expect((await unknown("L".repeat(65), "198.51.100.4")).status).toBe(400);
    await s.redis.set("bridge:claimed:total", "50");
    expect((await unknown("UNKNOWN-DEVICE-5", "198.51.100.5")).status).toBe(400);
    expect(await s.redis.get("bridge:claimed:total")).toBe("50");
  });
});
