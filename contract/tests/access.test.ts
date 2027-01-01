import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server, token, USERS, UserKey } from "../harness";
import { send } from "../payloads";

let s: Server;
beforeAll(async () => {
  s = await Server.start();
  const d = new Date();
  await Promise.all([s.request(...send.gogen(d)), s.request(...send.garni("now")), s.request(...send.dom(d))]);
});
afterAll(async () => { await s?.stop(); });

const EVERYONE: Array<UserKey | undefined> = [undefined, "admin", "owner", "other", "viewer", "dom"];

describe("who may read what", () => {
  const live = (id: string) => (id === "dom" ? "/api/getLastData/dom" : `/api/getLastData/station/${id}`);
  const trend = (id: string) => (id === "dom" ? "/api/getTrendData/dom" : `/api/getTrendData/station/${id}`);
  const range = () => `start=${new Date(Date.now() - 3_600_000).toISOString()}&end=${new Date().toISOString()}`;
  const history = (id: string) => `/api/loadData?stationID=${id}&measurement=${id === "dom" ? "tarif" : "temp"}&${range()}`;
  const allowed: Record<string, { view: Array<UserKey | undefined>; history: UserKey[] }> = {
    gogen001: { view: EVERYONE, history: ["admin", "owner"] },
    garni001: { view: ["admin", "owner", "viewer"], history: ["admin", "owner", "viewer"] },
    wu000001: { view: ["admin", "other"], history: ["admin", "other"] },
    dom: { view: ["admin", "dom"], history: ["admin", "dom"] },
  };
  for (const [id, rule] of Object.entries(allowed)) {
    it(id, async () => {
      for (const as of EVERYONE) {
        const view = rule.view.includes(as) ? 200 : 403;
        const hist = as && rule.history.includes(as) ? 200 : 403;
        expect([as, (await s.get(live(id), { as })).status]).toEqual([as, view]);
        expect([as, (await s.get(trend(id), { as })).status]).toEqual([as, view]);
        expect([as, (await s.get(history(id), { as })).status]).toEqual([as, hist]);
        const extra = id === "dom" ? "/api/loadHeatingData/dom" : `/api/loadRainData/station/${id}`;
        expect([as, (await s.get(extra, { as })).status]).toEqual([as, hist]);
      }
    });
  }

  it("an unknown station is a bad request, not a leak", async () => {
    for (const url of [live("nobody"), trend("nobody"), history("nobody"), "/api/getDailyET0/station/nobody"]) {
      const r = await s.get(url, { as: "admin" });
      expect([url, r.status, r.json]).toEqual([url, 400, { code: 400, msg: "Invalid params" }]);
    }
    expect((await s.get(live("wu000001"))).json).toEqual({ code: 403, msg: "Access issue" });
    expect((await s.get("/api/loadRainData/station/dom", { as: "dom" })).status).toBe(400);
  });

  it("a station without data answers null", async () => {
    for (const url of [live("wu000001"), trend("wu000001")]) {
      const r = await s.get(url, { as: "other" });
      expect([r.status, r.text]).toEqual([200, "null"]);
    }
  });
});

describe("session", () => {
  it("profile of a valid token, without the admin id", async () => {
    const r = await s.get("/api/getUserProfile", { as: "owner" });
    expect(r.json).toMatchObject({ isAdmin: false, user: { id: "u-owner", given_name: "Olga", family_name: "Wner", email: USERS.owner.email } });
    expect(r.json.user.expiresAt - r.json.user.createdAt).toBe(3_600_000);
    expect(r.text).not.toContain("u-admin");
    expect((await s.get("/api/getUserProfile", { as: "admin" })).json.isAdmin).toBe(true);
  });

  it("no, expired, foreign, unsigned tokens and deleted users are anonymous", async () => {
    const cookies = ["", "jwt=garbage", `jwt=${token("u-owner", { exp: 1 })}`, `jwt=${token("u-owner", { secret: "x" })}`, `jwt=${token("u-gone")}`,
      `jwt=${token("u-owner", { exp: Math.floor(Date.now() / 1000) - 2 })}`, `jwt=${token("u-owner", { alg: "none" }).split(".").slice(0, 2).join(".")}.`];
    for (const cookie of cookies) {
      const r = await s.get("/api/getUserProfile", { headers: { cookie } });
      expect([cookie, r.status, r.text]).toEqual([cookie, 200, "null"]);
      expect((await s.get("/api/stations/manage", { headers: { cookie } })).json).toEqual({ code: 401, msg: "Auth issue" });
    }
  });

  it("logout clears the cookie", async () => {
    const r = await s.request("/api/logout", { method: "POST" });
    expect([r.status, r.json]).toEqual([200, {}]);
    expect(r.headers["set-cookie"]).toEqual(["jwt=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax"]);
    expect((await s.get("/api/logout")).status).toBe(404);
  });

  it("login refuses missing and invalid Google tokens", async () => {
    expect((await s.request("/api/googleLogin", { json: {} })).json).toEqual({ code: 400, msg: "Missing token" });
    expect((await s.request("/api/googleLogin", { json: { token: "  " } })).status).toBe(400);
    expect((await s.request("/api/googleLogin", { json: { token: "a.b.c" } })).json).toEqual({ code: 401, msg: "Invalid Google token" });
  });

  it("public configuration", async () => {
    expect((await s.get("/api/config")).json).toEqual({ googleClientId: "contract-client-id" });
  });
});

describe("GET /api/getAllStationsCfg", () => {
  const ids = async (as?: UserKey) => (await s.get("/api/getAllStationsCfg", { as })).json.map((x: any) => `${x.id}${x.canViewHistory ? "+" : ""}`);
  it("shows each account its own selection", async () => {
    expect(await ids()).toEqual(["gogen001"]);
    expect(await ids("owner")).toEqual(["gogen001+", "garni001+"]);
    expect(await ids("other")).toEqual(["wu000001+", "ecowitt1+", "json0001+", "gogen001"]);
    expect(await ids("viewer")).toEqual(["garni001+", "gogen001"]);
    expect(await ids("dom")).toEqual(["gogen001", "dom+"]);
    expect(await ids("admin")).toEqual(["gogen001+", "garni001+", "wu000001+", "ecowitt1+", "json0001+", "dummy001+"]);
  });

  it("never sends passkeys, and owners only to the owner and the admin", async () => {
    for (const as of EVERYONE) {
      const r = await s.get("/api/getAllStationsCfg", { as });
      expect(r.text).not.toMatch(/PASSKEY|measurement/);
      for (const st of r.json.filter((x: any) => x.id !== "dom")) expect([as, "owner" in st]).toEqual([as, as === "admin" || (as === "owner" && st.owner === USERS.owner.id) || (as === "other" && st.owner === USERS.other.id)]);
    }
    expect((await s.get("/api/getAllStationsCfg")).json[0]).toEqual({
      id: "gogen001", lat: 48.15, lon: 17.11, place: "GoGen garden", type: "GoGen Me 3900", public: true, canViewHistory: false,
    });
  });
});

describe("live updates", () => {
  it("answers ordinary requests with a message", async () => {
    expect((await s.get("/events")).json).toEqual({ message: "Ok" });
  });

  it("sends a station only to those who may see it", async () => {
    const streams = Object.fromEntries(await Promise.all(EVERYONE.map(async (as) => [as ?? "anonymous", await s.sse(as)] as const)));
    await s.request(...send.garni("now"));
    await s.request(...send.dom(new Date()));
    await s.request(...send.gogen(new Date()));
    for (const st of Object.values(streams)) expect(await st.waitFor("gogen001:raw")).toBe(true);
    const got = Object.fromEntries(Object.entries(streams).map(([k, v]) => [k, v.lines.filter((l) => !l.startsWith("gogen001")).sort()]));
    expect(got).toEqual({
      anonymous: [], other: [], admin: ["dom:raw", "garni001:raw"], owner: ["garni001:raw"], viewer: ["garni001:raw"], dom: ["dom:raw"],
    });
    for (const st of Object.values(streams)) st.close();
  });

  it("closes the oldest stream above 100 connections", async () => {
    const first = await s.sse();
    const rest = [];
    for (let i = 0; i < 100; i += 1) rest.push(await s.sse());
    expect(await first.waitFor("disconnected:max_connections")).toBe(true);
    for (const st of rest) st.close();
  });
});
