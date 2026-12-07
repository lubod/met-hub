import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import * as configStore from "../../server/configStore";
import { StationType } from "../../common/stationType";

const pgQueryMock = vi.hoisted(() => vi.fn());
const redisHGetAllMock = vi.hoisted(() => vi.fn());

vi.mock("../../server/pgPool", () => ({
  default: { query: pgQueryMock },
}));

vi.mock("../../server/redisClient", () => ({
  default: { hGetAll: redisHGetAllMock },
}));

describe("configStore", () => {
  const prevDomEmail = process.env.DOM_ACCESS_EMAIL;

  beforeEach(() => {
    pgQueryMock.mockReset();
    redisHGetAllMock.mockReset();
    configStore.clearAdminCache();
  });

  afterEach(() => {
    if (prevDomEmail === undefined) {
      delete process.env.DOM_ACCESS_EMAIL;
    } else {
      process.env.DOM_ACCESS_EMAIL = prevDomEmail;
    }
  });

  it("ensureConfigTables creates all config tables and indexes idempotently", async () => {
    pgQueryMock.mockResolvedValue({ rows: [] });
    await configStore.ensureConfigTables();

    const sqlCalls = pgQueryMock.mock.calls.map((c) => String(c[0]));
    expect(sqlCalls.some((s) => s.includes("CREATE TABLE IF NOT EXISTS public.users"))).toBe(true);
    expect(sqlCalls.some((s) => s.includes("CREATE TABLE IF NOT EXISTS public.stations"))).toBe(true);
    expect(sqlCalls.some((s) => s.includes("CREATE TABLE IF NOT EXISTS public.station_access"))).toBe(true);
    expect(sqlCalls.some((s) => s.includes("CREATE TABLE IF NOT EXISTS public.mqtt_credentials"))).toBe(true);
  });

  it("migrateFromRedisIfNeeded migrates users, legacy numbered stations, DOM_ACCESS_EMAIL, and mqtt_credentials", async () => {
    process.env.DOM_ACCESS_EMAIL = "Family.Member@Example.com";

    redisHGetAllMock.mockImplementation(async (hash: string) => {
      if (hash === "USERS") {
        return {
          admin: "u1",
          u1: JSON.stringify({
            email: "lubo.drobny@gmail.com",
            given_name: "Lubo",
            family_name: "Drobny",
          }),
          bad: "{not-json",
        };
      }
      if (hash === "ALL_STATIONS_CFG") {
        return {
          "1": JSON.stringify({
            id: "gJr6xKyg",
            owner: "u1",
            place: "Marianka",
            type: StationType.GoGenMe3900,
            lat: 48.2482,
            lon: 17.0589,
            passkey: "pk1",
            public: true,
          }),
          "3": JSON.stringify({
            id: "dom",
            owner: "u1",
            place: "Marianka - dom",
            type: StationType.Dom,
            lat: 48.2482,
            lon: 17.0589,
            passkey: "dummy",
            public: false,
          }),
        };
      }
      if (hash === "MQTT_CREDS") {
        return { u1: "hash-abc" };
      }
      if (hash === "MQTT_CREDS_INFO") {
        return { u1: JSON.stringify({ email: "lubo.drobny@gmail.com", created: 1700000000000 }) };
      }
      return {};
    });

    pgQueryMock.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT count(*)::int AS cnt FROM public.users")) {
        return { rows: [{ cnt: 0 }] };
      }
      if (sql.includes("SELECT count(*)::int AS cnt FROM public.stations")) {
        return { rows: [{ cnt: 0 }] };
      }
      if (sql.includes("SELECT owner_id FROM public.stations WHERE id = 'dom'")) {
        return { rows: [{ owner_id: "u1" }] };
      }
      if (sql.includes("SELECT email FROM public.users WHERE id = $1")) {
        return { rows: [{ email: "lubo.drobny@gmail.com" }] };
      }
      if (sql.includes("SELECT count(*)::int AS cnt FROM public.mqtt_credentials")) {
        return { rows: [{ cnt: 0 }] };
      }
      return { rows: [], rowCount: 1, params };
    });

    await configStore.migrateFromRedisIfNeeded();

    const userInsert = pgQueryMock.mock.calls.find(([s]) =>
      String(s).includes("INSERT INTO public.users"),
    );
    expect(userInsert?.[1]).toEqual(["u1", "lubo.drobny@gmail.com", "Lubo", "Drobny", true]);

    const stationInserts = pgQueryMock.mock.calls.filter(([s]) =>
      String(s).includes("INSERT INTO public.stations"),
    );
    expect(stationInserts).toHaveLength(2);
    expect(stationInserts.map((c) => c[1]?.[0]).sort()).toEqual(["dom", "gJr6xKyg"]);

    const aclInsert = pgQueryMock.mock.calls.find(([s]) =>
      String(s).includes("INSERT INTO public.station_access"),
    );
    expect(aclInsert?.[1]).toEqual(["family.member@example.com"]);

    const mqttInsert = pgQueryMock.mock.calls.find(([s]) =>
      String(s).includes("INSERT INTO public.mqtt_credentials"),
    );
    expect(mqttInsert?.[1]?.slice(0, 3)).toEqual(["u1", "hash-abc", "lubo.drobny@gmail.com"]);
  });

  it("migrateFromRedisIfNeeded skips Redis reads when PG tables already contain rows", async () => {
    delete process.env.DOM_ACCESS_EMAIL;
    pgQueryMock.mockResolvedValue({ rows: [{ cnt: 3 }] });

    await configStore.migrateFromRedisIfNeeded();
    expect(redisHGetAllMock).not.toHaveBeenCalled();
  });

  it("upsertUser preserves is_admin on conflict and getAdminId / getUserById map rows", async () => {
    pgQueryMock.mockResolvedValueOnce({
      rows: [
        {
          id: "u1",
          email: "admin@example.com",
          given_name: "Admin",
          family_name: "User",
          is_admin: true,
        },
      ],
    });

    const user = await configStore.upsertUser({
      id: "u1",
      email: "admin@example.com",
      given_name: "Admin",
      family_name: "User",
    });
    expect(user.isAdmin).toBe(true);
    const upsertSql = String(pgQueryMock.mock.calls[0][0]);
    expect(upsertSql).toContain("ON CONFLICT (id) DO UPDATE SET");
    expect(upsertSql).not.toContain("is_admin = EXCLUDED");

    pgQueryMock.mockResolvedValueOnce({ rows: [{ id: "u1" }] });
    expect(await configStore.getAdminId()).toBe("u1");

    pgQueryMock.mockResolvedValueOnce({
      rows: [
        {
          id: "u1",
          email: "admin@example.com",
          given_name: "Admin",
          family_name: "User",
          is_admin: true,
        },
      ],
    });
    const fetched = await configStore.getUserById("u1");
    expect(fetched?.email).toBe("admin@example.com");
  });

  it("handles station CRUD and normalized email ACL operations", async () => {
    pgQueryMock.mockResolvedValueOnce({ rows: [] });
    await configStore.insertStation({
      id: "st1",
      owner: "u1",
      place: "Garden",
      type: StationType.GoGenMe3900,
      lat: 48.1,
      lon: 17.1,
      passkey: "secret-passkey",
      public: false,
    });
    expect(pgQueryMock.mock.calls[0][1]).toEqual([
      "st1",
      "u1",
      "Garden",
      StationType.GoGenMe3900,
      48.1,
      17.1,
      "secret-passkey",
      false,
    ]);

    pgQueryMock.mockResolvedValueOnce({
      rows: [
        {
          id: "st1",
          owner_id: "u1",
          place: "Backyard",
          type: StationType.GoGenMe3900,
          lat: 48.1,
          lon: 17.1,
          passkey: "secret-passkey",
          is_public: true,
        },
      ],
    });
    const updated = await configStore.updateStation("st1", {
      place: "Backyard",
      public: true,
    });
    expect(updated?.place).toBe("Backyard");
    expect(updated?.public).toBe(true);

    pgQueryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    await configStore.grantStationAccess("st1", "  Guest@Example.COM ", "u1");
    expect(pgQueryMock.mock.calls[2][1]).toEqual([
      "st1",
      "guest@example.com",
      "viewer",
      "u1",
    ]);

    pgQueryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    expect(await configStore.revokeStationAccess("st1", " GUEST@example.com ")).toBe(true);
    expect(pgQueryMock.mock.calls[3][1]).toEqual(["st1", "guest@example.com"]);

    pgQueryMock.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    expect(await configStore.deleteStation("st1")).toBe(true);

    pgQueryMock.mockResolvedValueOnce({ rows: [{ token_hash: "abc" }] });
    expect(await configStore.getMqttCredHash("u1")).toBe("abc");

    pgQueryMock.mockResolvedValueOnce({ rows: [] });
    await configStore.setMqttCred("u1", "xyz", "u1@example.com");
    expect(pgQueryMock.mock.calls[6][1]).toEqual(["u1", "xyz", "u1@example.com"]);

    pgQueryMock.mockResolvedValueOnce({ rows: [] });
    await configStore.deleteMqttCred("u1");
    expect(pgQueryMock.mock.calls[7][1]).toEqual(["u1"]);
  });
});
