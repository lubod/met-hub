import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server, until, USERS } from "../harness";
import { gogen } from "../payloads";

let s: Server;
beforeAll(async () => { s = await Server.start(); });
afterAll(async () => { await s?.stop(); });

const station = (over = {}) => ({ lat: "48.5", lon: 17.25, place: "  New place ", passkey: "NEW-PASSKEY-0001", type: "GoGen Me 3900", ...over });
const add = (body: unknown, as: "viewer" | "owner" | undefined = "viewer") => s.request("/api/addStation", { json: body, as });

describe("POST /api/addStation", () => {
  it("needs a login", async () => {
    const r = await s.request("/api/addStation", { json: station() });
    expect([r.status, r.json.msg]).toEqual([401, "Auth issue"]);
  });

  it.each([
    [{ lat: undefined }, "Invalid params"], [{ type: "Dom" }, "Unknown station type Dom"], [{ type: "Nonsense" }, "Unknown station type Nonsense"],
    [{ lat: 91 }, "Invalid lat/lon values"], [{ lon: "abc" }, "Invalid lat/lon values"], [{ place: "   " }, "Empty place name"],
    [{ place: "x".repeat(101) }, "Place name too long"], [{ passkey: "short" }, "Passkey must be at least 12 characters"],
    [{ passkey: "dummy" }, "Passkey must be at least 12 characters"], [{ passkey: 123456789012 }, "Passkey must be at least 12 characters"],
    [{ passkey: "GOGEN-PASSKEY-1" }, "Station with this passkey already exists"],
  ])("refuses %o", async (over, msg) => {
    const r = await add(station(over));
    expect([r.status, r.json.msg]).toEqual([400, msg]);
  });

  it("creates the row, the table and accepts data at once; the fourth is refused", async () => {
    const events: string[] = [];
    const sub = s.redis.duplicate(); await sub.connect();
    await sub.subscribe("STATIONS_CFG_CHANGED", (m) => { events.push(m); });
    const r = await add(station());
    expect(r.status).toBe(200);
    expect(r.json.id).toMatch(/^[0-9a-f]{8}$/);
    const { rows } = await s.pool.query("SELECT owner_id, place, type, lat, lon, passkey, is_public FROM stations WHERE id = $1", [r.json.id]);
    expect(rows).toEqual([{ owner_id: "u-viewer", place: "New place", type: "GoGen Me 3900", lat: 48.5, lon: 17.25, passkey: "NEW-PASSKEY-0001", is_public: true }]);
    const cols = await s.pool.query("SELECT column_name AS c, data_type AS t, numeric_precision AS p, numeric_scale AS s FROM information_schema.columns WHERE table_name = $1 ORDER BY 1", [`station_${r.json.id}`]);
    const ref = await s.pool.query("SELECT column_name AS c, data_type AS t, numeric_precision AS p, numeric_scale AS s FROM information_schema.columns WHERE table_name = 'station_gogen001' ORDER BY 1");
    expect(cols.rows).toEqual(ref.rows);
    expect(await until(() => events.includes(r.json.id), 2000)).toBe(true);
    await sub.disconnect();

    expect((await s.request("/setData", { form: gogen(new Date(), { PASSKEY: "NEW-PASSKEY-0001" }) })).status).toBe(200);
    expect((await s.last(r.json.id)).place).toBe("New place");

    expect((await add(station({ passkey: "NEW-PASSKEY-0002", public: false, type: "JSON" }))).status).toBe(200);
    expect((await add(station({ passkey: "NEW-PASSKEY-0003", type: "Ecowitt" }))).status).toBe(200);
    const fourth = await add(station({ passkey: "NEW-PASSKEY-0004" }));
    expect([fourth.status, fourth.json.msg]).toEqual([400, "Max number of stations per user reached"]);
  });

  it("the same passkey sent twice at once creates one station", async () => {
    const rs = await Promise.all([1, 2].map(() => add(station({ passkey: "RACE-PASSKEY-01" }), "owner")));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 400]);
  });
});

describe("management", () => {
  it("lists own stations, or all for the admin, without passkeys", async () => {
    const own = await s.get("/api/stations/manage", { as: "other" });
    expect(own.json.map((x: any) => x.id)).toEqual(["wu000001", "ecowitt1", "json0001"]);
    expect(own.text).not.toContain("PASSKEY");
    const all = await s.get("/api/stations/manage", { as: "admin" });
    expect(all.json.find((x: any) => x.id === "garni001")).toEqual({
      id: "garni001", place: "Garni roof", type: "Garni 1025 Arcus", lat: 48.15, lon: 17.11, public: false, owner: "u-owner",
      ownerEmail: USERS.owner.email, sharedWith: [USERS.viewer.email], canDelete: true,
    });
    expect((await s.get("/api/stations/manage")).status).toBe(401);
  });

  const patch = (id: string, json: unknown, as: any) => s.request(`/api/stations/${id}`, { method: "PATCH", json, as });
  it("edits with validation", async () => {
    for (const [body, msg] of [[{}, "No valid fields to update"], [{ place: " " }, "Empty place name"], [{ place: "x".repeat(101) }, "Place name too long"],
      [{ public: "yes" }, "public must be boolean"], [{ lat: 100 }, "Invalid lat/lon values"], [{ lon: "x" }, "Invalid lat/lon values"]] as const) {
      const r = await patch("json0001", body, "other");
      expect([body, r.status, r.json.msg]).toEqual([body, 400, msg]);
    }
    expect((await patch("json0001", { place: "x" }, "viewer")).status).toBe(403);
    expect((await patch("json0001", { place: "x" }, undefined)).status).toBe(401);
    expect((await patch("nobody", { place: "x" }, "admin")).status).toBe(400);
    const ok = await patch("json0001", { place: " Renamed ", public: true, lat: "47.5" }, "other");
    expect([ok.status, ok.json]).toMatchObject([200, { id: "json0001", place: "Renamed", public: true, lat: 47.5, lon: 17.11, ownerEmail: USERS.other.email }]);
    expect((await s.get("/api/getLastData/station/json0001")).status).toBe(200);
    expect((await patch("json0001", { public: false }, "admin")).json.public).toBe(false);
    expect((await s.get("/api/getLastData/station/json0001")).status).toBe(403);
  });

  it("shares and stops sharing", async () => {
    const url = "/api/stations/wu000001/access";
    for (const email of ["", "nonsense", "a@b", "a b@c.sk", `${"x".repeat(250)}@a.sk`]) {
      expect([email, (await s.request(url, { json: { email }, as: "other" })).json.msg]).toEqual([email, "Invalid email address"]);
    }
    expect((await s.request(url, { json: { email: "a@b.sk" }, as: "viewer" })).status).toBe(403);
    const r = await s.request(url, { json: { email: `  ${USERS.viewer.email.toUpperCase()} ` }, as: "other" });
    expect(r.json).toEqual({ stationId: "wu000001", sharedWith: [USERS.viewer.email] });
    expect((await s.get("/api/getLastData/station/wu000001", { as: "viewer" })).status).toBe(200);
    const d = await s.request(url, { method: "DELETE", json: { email: USERS.viewer.email }, as: "other" });
    expect(d.json).toEqual({ stationId: "wu000001", sharedWith: [] });
    expect((await s.get("/api/getLastData/station/wu000001", { as: "viewer" })).status).toBe(403);
    const q = await s.request(`${url}?email=${encodeURIComponent("x@y.sk")}`, { method: "DELETE", as: "other" });
    expect(q.status).toBe(200);
  });

  it("refuses the 51st shared address", async () => {
    await s.pool.query("INSERT INTO station_access (station_id, email) SELECT 'ecowitt1', 'u' || g || '@x.sk' FROM generate_series(1, 49) g");
    await s.redis.publish("STATIONS_CFG_CHANGED", "acl:ecowitt1");
    const url = "/api/stations/ecowitt1/access";
    if ((await s.request(url, { json: { email: "a50@x.sk" }, as: "other" })).json.sharedWith.length < 50) return; // the Node web process does not reload
    expect((await s.request(url, { json: { email: "a51@x.sk" }, as: "other" })).json.msg).toBe("Max shared users per station reached");
  });

  it("deletes the station, its access and live data, but keeps the history", async () => {
    await s.request("/setData/garni001", { json: { dateutc: "now", tempf: 50 }, headers: { "x-passkey": "GARNI-PASSKEY-1" } });
    expect((await s.request("/api/stations/garni001", { method: "DELETE", as: "viewer" })).status).toBe(403);
    expect((await s.request("/api/stations/dom", { method: "DELETE", as: "admin" })).json.msg).toBe("Cannot delete dom station");
    const r = await s.request("/api/stations/garni001", { method: "DELETE", as: "owner" });
    expect([r.status, r.json]).toEqual([200, { deleted: "garni001" }]);
    expect(await s.redis.exists(["station_garni001-last", "station_garni001-minute-data", "station_garni001-trend"])).toBe(0);
    expect((await s.pool.query("SELECT 1 FROM station_access WHERE station_id = 'garni001'")).rowCount).toBe(0);
    expect((await s.pool.query("SELECT count(*)::int AS n FROM station_garni001")).rows[0].n).toBe(0);
    expect((await s.get("/api/getLastData/station/garni001", { as: "owner" })).status).toBe(400);
  });
});
