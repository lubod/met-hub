import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import http from "http";

// ── Imports after mocks ───────────────────────────────────────────────────────
import { Response } from "express";
import app from "../../server/app";
import { clients, writeEvent, MAX_SSE_CONNECTIONS } from "../../server/router";
import { allStationsCfg } from "../../server/state";
import { TEST_USER_ID, userPayload } from "./_mocks";

// ── Hoisted mocks ─────────────────────────────────────────────────────────────
const mockVerifyToken = vi.hoisted(() =>
  vi.fn((_token?: string): unknown => null),
);
const configStoreMock = vi.hoisted(() => ({
  getUserById: vi.fn(async (_id: string): Promise<any> => null),
  getAdminId: vi.fn(async (): Promise<string | null> => null),
  upsertUser: vi.fn(async (u: any) => ({ ...u, isAdmin: false })),
  getAllUsersMap: vi.fn(async () => new Map()),
  getMqttCredHash: vi.fn(async () => null),
  setMqttCred: vi.fn(async () => undefined),
  deleteMqttCred: vi.fn(async () => undefined),
}));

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
  verifyToken: mockVerifyToken,
  createToken: vi.fn(() => ({ token: "t", createdAt: 0, expiresAt: 0 })),
}));

vi.mock("../../server/redisClient", () => ({ default: redisMock }));
vi.mock("../../server/configStore", () => configStoreMock);

vi.mock("../../server/state", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../../server/state")>();
  return {
    AppError: mod.AppError,
    allStationsCfg: {
      getStationByID: vi.fn(() => undefined),
      getStationByPasskey: vi.fn(() => undefined),
      getStationsByUser: vi.fn(() => undefined),
      getPublicStations: vi.fn(() => new Set<string>()),
      hasEmailAccess: vi.fn(() => false),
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

describe("SSE Client Map and writeEvent (router.ts)", () => {
  beforeEach(() => {
    clients.clear();
    mockVerifyToken.mockReset().mockReturnValue(null);
  });

  it("GET /events returns 200 message Ok when Accept header is not text/event-stream", async () => {
    const res = await request(app).get("/events");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: "Ok" });
  });

  it("writeEvent handles successful and failing writes", () => {
    // 1. Setup a successful mock response
    const mockResSuccess = {
      writable: true,
      destroyed: false,
      write: vi.fn((data: string, cb?: (err?: Error) => void) => {
        if (cb) cb();
        return true;
      }),
      end: vi.fn(),
    } as unknown as Response;

    // 2. Setup a failing mock response (simulate write callback error)
    const mockResFailCallback = {
      writable: true,
      destroyed: false,
      write: vi.fn((data: string, cb?: (err?: Error) => void) => {
        if (cb) cb(new Error("Write error"));
        return true;
      }),
      end: vi.fn(),
    } as unknown as Response;

    // 3. Setup a mock response that synchronous throws
    const mockResSyncThrow = {
      writable: true,
      destroyed: false,
      write: vi.fn(() => {
        throw new Error("Sync throw");
      }),
      end: vi.fn(),
    } as unknown as Response;

    // 4. Setup a mock response that is not writable
    const mockResNotWritable = {
      writable: false,
      destroyed: false,
      write: vi.fn(),
      end: vi.fn(),
    } as unknown as Response;

    clients.set(1, mockResSuccess);
    clients.set(2, mockResFailCallback);
    clients.set(3, mockResSyncThrow);
    clients.set(4, mockResNotWritable);

    expect(clients.size).toBe(4);

    // Run writeEvent (use raw type so lastEventTime restriction doesn't apply to ping)
    writeEvent("testData", "raw");

    // Success client remains, others are removed
    expect(clients.has(1)).toBe(true);
    expect(clients.has(2)).toBe(false);
    expect(clients.has(3)).toBe(false);
    expect(clients.has(4)).toBe(false);
    expect(clients.size).toBe(1);
  });

  it("evicts the oldest client when connection count exceeds max connections cap", async () => {
    // Start server on a random port
    const server = app.listen(0);
    const {port} = (server.address() as any);

    // Fill clients map to maximum cap
    const evictedMockEnd = vi.fn();
    const oldestRes = {
      writable: true,
      destroyed: false,
      write: vi.fn(),
      end: evictedMockEnd,
    } as unknown as Response;

    clients.set(10000, oldestRes);

    for (let i = 10001; i < 10000 + MAX_SSE_CONNECTIONS; i++) {
      clients.set(i, {
        writable: true,
        destroyed: false,
        write: vi.fn(),
        end: vi.fn(),
      } as unknown as Response);
    }

    expect(clients.size).toBe(MAX_SSE_CONNECTIONS);

    // Make the request using http.get to trigger eventHandler
    const clientReq = http.get(`http://localhost:${port}/events`, {
      headers: { accept: "text/event-stream" }
    });
    clientReq.on("error", () => {
      // Swallowed to prevent uncaught exception on connection close
    });

    // Wait for the connection to register and the oldest client to be evicted
    await vi.waitFor(() => expect(evictedMockEnd).toHaveBeenCalled());

    // Check that clients map eviction worked
    expect(clients.size).toBe(MAX_SSE_CONNECTIONS); // Should remain at max limit after evicting the oldest and adding the new one
    expect(clients.has(10000)).toBe(false); // Oldest client should be evicted
    expect(evictedMockEnd).toHaveBeenCalled();

    // Clean up
    clientReq.destroy();
    clients.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("filters SSE station events so unauthenticated clients do not receive private/dom updates while authorized users do", async () => {
    vi.mocked(allStationsCfg.getPublicStations).mockReturnValue(new Set(["pub1"]));
    vi.mocked(allStationsCfg.getStationsByUser).mockImplementation((uid: string) =>
      uid === TEST_USER_ID ? new Set(["priv1"]) : undefined,
    );
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === TEST_USER_ID
        ? { id, email: "owner@example.com", given_name: "Owner", family_name: "User", isAdmin: false }
        : null,
    );

    const server = app.listen(0);
    const { port } = server.address() as any;

    const anonChunks: string[] = [];
    const ownerChunks: string[] = [];

    mockVerifyToken.mockImplementation((token?: string) =>
      token === "valid-token" ? userPayload() : null,
    );
    const anonReq = http.get(`http://localhost:${port}/events`, {
      headers: { accept: "text/event-stream" },
    });
    const anonConnected = new Promise<void>((resolve) => {
      anonReq.on("response", (res) => {
        res.on("data", (chunk) => anonChunks.push(chunk.toString()));
        resolve();
      });
    });
    anonReq.on("error", () => {});
    await anonConnected;

    const ownerReq = http.get(`http://localhost:${port}/events`, {
      headers: { accept: "text/event-stream", Cookie: "jwt=valid-token" },
    });
    const ownerConnected = new Promise<void>((resolve) => {
      ownerReq.on("response", (res) => {
        res.on("data", (chunk) => ownerChunks.push(chunk.toString()));
        resolve();
      });
    });
    ownerReq.on("error", () => {});
    await ownerConnected;

    writeEvent("dom", "raw");
    writeEvent("priv1", "raw");
    writeEvent("pub1", "raw");

    await vi.waitFor(() => {
      expect(anonChunks.join("")).toContain("data: pub1:raw");
      expect(ownerChunks.join("")).toContain("data: pub1:raw");
    });

    const anonText = anonChunks.join("");
    const ownerText = ownerChunks.join("");
    expect(anonText).not.toContain("data: dom:raw");
    expect(anonText).not.toContain("data: priv1:raw");
    expect(ownerText).toContain("data: priv1:raw");
    expect(ownerText).not.toContain("data: dom:raw");

    anonReq.destroy();
    ownerReq.destroy();
    clients.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("does not suppress keepalive pings to anonymous clients when private dom events fire", async () => {
    const server = app.listen(0);
    const { port } = server.address() as any;

    const anonChunks: string[] = [];
    const anonReq = http.get(`http://localhost:${port}/events`, {
      headers: { accept: "text/event-stream" },
    });
    const anonConnected = new Promise<void>((resolve) => {
      anonReq.on("response", (res) => {
        res.on("data", (chunk) => anonChunks.push(chunk.toString()));
        resolve();
      });
    });
    anonReq.on("error", () => {});
    await anonConnected;

    // Advance time past the 20s per-client ping interval
    const nowSpy = vi.spyOn(Date, "now");
    const t0 = Date.now();
    nowSpy.mockReturnValue(t0 + 25_000);

    // Private dom event updates no anonymous client's lastWriteTime
    writeEvent("dom", "raw");
    writeEvent("-", "ping");

    await vi.waitFor(() => {
      expect(anonChunks.join("")).toContain("data: -:ping");
    });
    expect(anonChunks.join("")).not.toContain("data: dom:raw");

    nowSpy.mockRestore();
    anonReq.destroy();
    clients.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
