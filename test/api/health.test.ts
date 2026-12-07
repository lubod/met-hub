import { describe, it, expect, vi } from "vitest";
import request from "supertest";

// ── Imports after mocks ───────────────────────────────────────────────────────

import app, { setStaticCacheHeaders } from "../../server/app";

// ── Hoisted mocks ─────────────────────────────────────────────────────────────

const redisMock = vi.hoisted(() => ({
  connect: vi.fn(),
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue("OK"),
  hGet: vi.fn().mockResolvedValue(null),
  hSet: vi.fn().mockResolvedValue(1),
  hGetAll: vi.fn().mockResolvedValue({}),
  zAdd: vi.fn().mockResolvedValue(1),
  zRangeByScore: vi.fn().mockResolvedValue([]),
  multi: vi.fn(() => ({
    set: vi.fn().mockReturnThis(),
    zAdd: vi.fn().mockReturnThis(),
    exec: vi.fn().mockResolvedValue(["OK", 1]),
  })),
  on: vi.fn(),
}));

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock("../../server/utils", () => ({
  verifyToken: vi.fn(() => null),
  createToken: vi.fn(() => ({ token: "t", createdAt: 0, expiresAt: 0 })),
}));

vi.mock("../../server/redisClient", () => ({ default: redisMock }));
vi.mock("../../server/configStore", () => ({
  getUserById: vi.fn(async () => null),
  getAdminId: vi.fn(async () => null),
  upsertUser: vi.fn(),
  getAllUsersMap: vi.fn(async () => new Map()),
  getMqttCredHash: vi.fn(async () => null),
  setMqttCred: vi.fn(),
  deleteMqttCred: vi.fn(),
}));

vi.mock("../../server/state", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../../server/state")>();
  return {
    AppError: mod.AppError,
    allStationsCfg: {
      getStationByID: vi.fn(() => undefined),
      getStationByPasskey: vi.fn(() => undefined),
      getStationsByUser: vi.fn(() => undefined),
      getPublicStations: vi.fn(() => new Set<string>()),
      addStation: vi.fn(),
    },
  };
});

vi.mock("../../server/db", () => ({
  loadData: vi.fn().mockResolvedValue([]),
  loadRainData: vi.fn().mockResolvedValue([]),
  create: vi.fn(),
}));

vi.mock("../../server/forecast", () => ({
  getForecast: vi.fn().mockResolvedValue({}),
  getAstronomicalData: vi.fn().mockResolvedValue({}),
}));

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("GET /health", () => {
  it("returns 200 with status ok", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("responds consistently to repeated requests", async () => {
    const res1 = await request(app).get("/health");
    const res2 = await request(app).get("/health");
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
  });
});

describe("setStaticCacheHeaders", () => {
  it.each(["index.html", "sw.js", "index.js", "index.css", "tailwind.css"])(
    "sets Cache-Control: no-cache for %s",
    (fileName) => {
      const setHeader = vi.fn();
      setStaticCacheHeaders({ setHeader } as any, `/app/html/${fileName}`);
      expect(setHeader).toHaveBeenCalledWith("Cache-Control", "no-cache");
    },
  );

  it.each(["icon-192.png", "station-setup.jpg"])(
    "does not set Cache-Control: no-cache for %s",
    (fileName) => {
      const setHeader = vi.fn();
      setStaticCacheHeaders({ setHeader } as any, `/app/html/${fileName}`);
      expect(setHeader).not.toHaveBeenCalled();
    },
  );
});
