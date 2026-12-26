import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import {
  TEST_USER_ID,
  TEST_ADMIN_ID,
  userPayload,
  adminPayload,
} from "./_mocks";
import { allStationsCfg } from "../../server/state";

// ── Imports after mocks ──────────────────────────────────────────────────────

import app from "../../server/app";

// ── Hoisted mock objects (available inside vi.mock factories) ────────────────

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

const configStoreMock = vi.hoisted(() => ({
  getUserById: vi.fn(async (_id: string): Promise<any> => null),
  getAdminId: vi.fn(async (): Promise<string | null> => null),
  upsertUser: vi.fn(async (u: any) => ({ ...u, isAdmin: false })),
  getAllUsersMap: vi.fn(async () => new Map()),
  getMqttCredHash: vi.fn(async () => null),
  setMqttCred: vi.fn(async () => undefined),
  deleteMqttCred: vi.fn(async () => undefined),
}));

const mockVerifyToken = vi.hoisted(() => vi.fn(() => null as any));

// ── Module mocks ─────────────────────────────────────────────────────────────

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
      getStations: vi.fn(() => new Map()),
      getStationByID: vi.fn(() => undefined),
      getStationByPasskey: vi.fn(() => undefined),
      getStationsByUser: vi.fn(() => undefined),
      getPublicStations: vi.fn(() => new Set<string>()),
      getStationsSharedWithEmail: vi.fn(() => undefined),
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

// ── Tests ────────────────────────────────────────────────────────────────────

describe("GET /api/getUserProfile", () => {
  beforeEach(() => {
    mockVerifyToken.mockReturnValue(null);
    configStoreMock.getUserById.mockResolvedValue(null);
    configStoreMock.getAdminId.mockResolvedValue(null);
  });

  it("returns null when no JWT cookie is present", async () => {
    const res = await request(app).get("/api/getUserProfile");
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  it("returns null when JWT is invalid", async () => {
    mockVerifyToken.mockReturnValue(null);
    const res = await request(app)
      .get("/api/getUserProfile")
      .set("Cookie", "jwt=bad-token");
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  it("returns user profile when JWT is valid and user exists in configStore", async () => {
    mockVerifyToken.mockReturnValue(userPayload());
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === TEST_USER_ID
        ? { id, email: "jan@example.com", given_name: "Jan", family_name: "Novak", isAdmin: false }
        : null,
    );

    const res = await request(app)
      .get("/api/getUserProfile")
      .set("Cookie", "jwt=valid-token");

    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(TEST_USER_ID);
    expect(res.body.user.given_name).toBe("Jan");
  });

  it("reports isAdmin=true (boolean) when logged-in user is admin, without leaking the admin id", async () => {
    mockVerifyToken.mockReturnValue(adminPayload());
    configStoreMock.getAdminId.mockResolvedValue(TEST_ADMIN_ID);
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === TEST_ADMIN_ID
        ? { id, email: "admin@example.com", given_name: "Admin", family_name: "User", isAdmin: true }
        : null,
    );

    const res = await request(app)
      .get("/api/getUserProfile")
      .set("Cookie", "jwt=admin-token");

    expect(res.status).toBe(200);
    expect(res.body.isAdmin).toBe(true);
    expect(res.body.user.id).toBe(TEST_ADMIN_ID);
    expect(res.body.admin).toBeUndefined();
  });

  it("reports isAdmin=false for a regular user", async () => {
    mockVerifyToken.mockReturnValue(userPayload());
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === TEST_USER_ID
        ? { id, email: "jan@example.com", given_name: "Regular", family_name: "User", isAdmin: false }
        : null,
    );

    const res = await request(app)
      .get("/api/getUserProfile")
      .set("Cookie", "jwt=user-token");

    expect(res.status).toBe(200);
    expect(res.body.isAdmin).toBe(false);
  });

  it("returns null when JWT is valid but user is not found in configStore (deleted)", async () => {
    mockVerifyToken.mockReturnValue(userPayload());
    configStoreMock.getUserById.mockResolvedValue(null);

    const res = await request(app)
      .get("/api/getUserProfile")
      .set("Cookie", "jwt=valid-token");

    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });
});

describe("POST /api/logout", () => {
  it("clears the JWT cookie with matching attributes and returns 200", async () => {
    const res = await request(app)
      .post("/api/logout")
      .set("Cookie", "jwt=some-token");

    expect(res.status).toBe(200);
    const setCookie = res.headers["set-cookie"] as string[] | string | undefined;
    const cookieStr = Array.isArray(setCookie) ? setCookie.join(";") : (setCookie ?? "");
    expect(cookieStr).toMatch(/jwt/);
    expect(cookieStr).toMatch(/HttpOnly/i);
    expect(cookieStr).toMatch(/SameSite=Lax/i);
    expect(cookieStr).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/i);
  });

  it("rejects GET /api/logout", async () => {
    const res = await request(app)
      .get("/api/logout")
      .set("Cookie", "jwt=some-token");
    expect(res.status).toBe(404);
  });
});

describe("GET /api/getAllStationsCfg", () => {
  beforeEach(() => {
    mockVerifyToken.mockReturnValue(null);
    configStoreMock.getUserById.mockResolvedValue(null);
    configStoreMock.getAdminId.mockResolvedValue(null);
    vi.mocked(allStationsCfg.getStations).mockReturnValue(new Map());
    vi.mocked(allStationsCfg.getPublicStations).mockReturnValue(new Set<string>());
    vi.mocked(allStationsCfg.getStationByID).mockReturnValue(undefined);
    vi.mocked(allStationsCfg.getStationsByUser).mockReturnValue(undefined);
    vi.mocked(allStationsCfg.getStationsSharedWithEmail).mockReturnValue(undefined);
    vi.mocked(allStationsCfg.hasEmailAccess).mockReturnValue(false);
  });

  it("returns empty array when no public stations and not authenticated", async () => {
    const res = await request(app).get("/api/getAllStationsCfg");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it("does not return owner and sets canViewHistory=false for public stations when not authenticated", async () => {
    vi.mocked(allStationsCfg.getPublicStations).mockReturnValue(new Set(["station1"]));
    vi.mocked(allStationsCfg.getStationByID).mockReturnValue({
      id: "station1",
      lat: 50.08,
      lon: 14.43,
      place: "Test Station",
      type: "GoGen Me 3900",
      public: true,
      owner: "some-owner-id",
    } as any);

    const res = await request(app).get("/api/getAllStationsCfg");
    expect(res.status).toBe(200);
    expect(res.body[0].owner).toBeUndefined();
    expect(res.body[0].canViewHistory).toBe(false);
    expect(res.body[0].id).toBe("station1");
  });

  it("does not return owner and sets canViewHistory=false for public stations when authenticated as a non-owner", async () => {
    mockVerifyToken.mockReturnValue(userPayload()); // user ID is TEST_USER_ID
    configStoreMock.getUserById.mockResolvedValue({
      id: TEST_USER_ID,
      email: "jan@example.com",
      given_name: "Jan",
      family_name: "Novak",
      isAdmin: false,
    });

    vi.mocked(allStationsCfg.getPublicStations).mockReturnValue(new Set(["station1"]));
    vi.mocked(allStationsCfg.getStationByID).mockReturnValue({
      id: "station1",
      lat: 50.08,
      lon: 14.43,
      place: "Test Station",
      type: "GoGen Me 3900",
      public: true,
      owner: "different-owner-id",
    } as any);

    const res = await request(app)
      .get("/api/getAllStationsCfg")
      .set("Cookie", "jwt=valid-token");

    expect(res.status).toBe(200);
    expect(res.body[0].owner).toBeUndefined();
    expect(res.body[0].canViewHistory).toBe(false);
  });

  it("returns owner and canViewHistory=true for public stations when authenticated as the owner", async () => {
    mockVerifyToken.mockReturnValue(userPayload()); // user ID is TEST_USER_ID
    configStoreMock.getUserById.mockResolvedValue({
      id: TEST_USER_ID,
      email: "jan@example.com",
      given_name: "Jan",
      family_name: "Novak",
      isAdmin: false,
    });

    vi.mocked(allStationsCfg.getPublicStations).mockReturnValue(new Set(["station1"]));
    vi.mocked(allStationsCfg.getStationByID).mockReturnValue({
      id: "station1",
      lat: 50.08,
      lon: 14.43,
      place: "Test Station",
      type: "GoGen Me 3900",
      public: true,
      owner: TEST_USER_ID,
    } as any);

    const res = await request(app)
      .get("/api/getAllStationsCfg")
      .set("Cookie", "jwt=valid-token");

    expect(res.status).toBe(200);
    expect(res.body[0].owner).toBe(TEST_USER_ID);
    expect(res.body[0].canViewHistory).toBe(true);
  });

  it("returns owner for public stations and includes private stations when authenticated as admin", async () => {
    mockVerifyToken.mockReturnValue(adminPayload()); // user ID is TEST_ADMIN_ID
    configStoreMock.getAdminId.mockResolvedValue(TEST_ADMIN_ID);
    configStoreMock.getUserById.mockResolvedValue({
      id: TEST_ADMIN_ID,
      email: "lubo.drobny@gmail.com",
      given_name: "Admin",
      family_name: "User",
      isAdmin: true,
    });

    const pubStation = {
      id: "station1",
      lat: 50.08,
      lon: 14.43,
      place: "Test Station",
      type: "GoGen Me 3900",
      public: true,
      owner: "some-owner-id",
    } as any;
    const privStation = {
      id: "priv1",
      lat: 48.1,
      lon: 17.1,
      place: "Private Station",
      type: "GoGen Me 3900",
      public: false,
      owner: "other-user",
    } as any;
    const domStation = {
      id: "dom",
      lat: 48.25,
      lon: 17.06,
      place: "Marianka - dom",
      type: "Dom",
      public: false,
      owner: TEST_ADMIN_ID,
    } as any;

    vi.mocked(allStationsCfg.getStations).mockReturnValue(
      new Map([
        ["station1", pubStation],
        ["priv1", privStation],
        ["dom", domStation],
      ]),
    );
    vi.mocked(allStationsCfg.getPublicStations).mockReturnValue(new Set(["station1"]));
    vi.mocked(allStationsCfg.getStationByID).mockImplementation((id: string) =>
      id === "station1"
        ? pubStation
        : id === "priv1"
        ? privStation
        : id === "dom"
        ? domStation
        : undefined,
    );

    const res = await request(app)
      .get("/api/getAllStationsCfg")
      .set("Cookie", "jwt=admin-token");

    expect(res.status).toBe(200);
    expect(res.body.map((s: any) => s.id)).toEqual(["station1", "priv1", "dom"]);
    expect(res.body[0].owner).toBe("some-owner-id");
    expect(res.body.every((s: any) => s.canViewHistory === true)).toBe(true);
    // dom appears once with its configured place, not duplicated
    expect(res.body.filter((s: any) => s.id === "dom")).toHaveLength(1);
    expect(res.body[2].place).toBe("Marianka - dom");
  });

  it("includes private stations shared via email in /api/getAllStationsCfg with canViewHistory=true", async () => {
    mockVerifyToken.mockReturnValue(userPayload());
    configStoreMock.getUserById.mockResolvedValue({
      id: TEST_USER_ID,
      email: "guest@example.com",
      given_name: "Guest",
      family_name: "User",
      isAdmin: false,
    });
    vi.mocked(allStationsCfg.getStationsSharedWithEmail).mockImplementation((email: string) =>
      email === "guest@example.com" ? new Set(["shared-priv"]) : undefined,
    );
    vi.mocked(allStationsCfg.hasEmailAccess).mockImplementation(
      (sid: string, email: string) =>
        sid === "shared-priv" && email === "guest@example.com",
    );
    vi.mocked(allStationsCfg.getStationByID).mockImplementation((id: string) =>
      id === "shared-priv"
        ? ({
            id: "shared-priv",
            lat: 48.2,
            lon: 17.0,
            place: "Family Station",
            type: "GoGen Me 3900",
            public: false,
            owner: "other-owner",
          } as any)
        : undefined,
    );

    const res = await request(app)
      .get("/api/getAllStationsCfg")
      .set("Cookie", "jwt=valid-token");

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].id).toBe("shared-priv");
    expect(res.body[0].owner).toBeUndefined();
    expect(res.body[0].canViewHistory).toBe(true);
  });

  it("sets canViewHistory=true on public station when user has shared email ACL", async () => {
    mockVerifyToken.mockReturnValue(userPayload());
    configStoreMock.getUserById.mockResolvedValue({
      id: TEST_USER_ID,
      email: "guest@example.com",
      given_name: "Guest",
      family_name: "User",
      isAdmin: false,
    });
    vi.mocked(allStationsCfg.getPublicStations).mockReturnValue(new Set(["station1"]));
    vi.mocked(allStationsCfg.hasEmailAccess).mockImplementation(
      (sid: string, email: string) => sid === "station1" && email === "guest@example.com",
    );
    vi.mocked(allStationsCfg.getStationByID).mockReturnValue({
      id: "station1",
      lat: 50.08,
      lon: 14.43,
      place: "Test Station",
      type: "GoGen Me 3900",
      public: true,
      owner: "other-owner",
    } as any);

    const res = await request(app)
      .get("/api/getAllStationsCfg")
      .set("Cookie", "jwt=valid-token");

    expect(res.status).toBe(200);
    expect(res.body[0].canViewHistory).toBe(true);
    expect(res.body[0].owner).toBeUndefined();
  });
});
