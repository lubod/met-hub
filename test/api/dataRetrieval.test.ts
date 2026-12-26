import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import {
  TEST_STATION_ID,
  TEST_PUBLIC_STATION_ID,
  TEST_USER_ID,
  TEST_ADMIN_ID,
  makeTestStation,
  makePublicStation,
  userPayload,
  adminPayload,
} from "./_mocks";
import { IStationData } from "../../common/stationModel";

// ── Imports after mocks ───────────────────────────────────────────────────────

import app from "../../server/app";

// ── Hoisted mock objects ──────────────────────────────────────────────────────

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

const mockVerifyToken = vi.hoisted(() => vi.fn(() => null as any));
const mockGetStationByID = vi.hoisted(() => vi.fn(() => undefined as any));
const mockGetStationsByUser = vi.hoisted(() =>
  vi.fn((_uid: string) => undefined as Set<string> | undefined),
);
const mockGetPublicStations = vi.hoisted(() => vi.fn(() => new Set<string>()));
const mockHasEmailAccess = vi.hoisted(() => vi.fn((_sid: string, _email: string) => false));
const configStoreMock = vi.hoisted(() => ({
  getUserById: vi.fn(async (_id: string): Promise<any> => null),
  getAdminId: vi.fn(async (): Promise<string | null> => null),
  upsertUser: vi.fn(async (u: any) => ({ ...u, isAdmin: false })),
  getAllUsersMap: vi.fn(async () => new Map()),
  getMqttCredHash: vi.fn(async () => null),
  setMqttCred: vi.fn(async () => undefined),
  deleteMqttCred: vi.fn(async () => undefined),
}));
const mockLoadData = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const mockLoadRainData = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const mockLoadDailyET0 = vi.hoisted(() => vi.fn().mockResolvedValue({ et0: 3.4 }));
const mockLoadHeatingData = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    today: { totalKWh: 12.5, totalRuntimeMinutes: 300, rooms: {} },
  }),
);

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
      getStationByID: mockGetStationByID,
      getStationByPasskey: vi.fn(() => undefined),
      getStationsByUser: mockGetStationsByUser,
      getPublicStations: mockGetPublicStations,
      hasEmailAccess: mockHasEmailAccess,
      addStation: vi.fn(),
    },
  };
});

vi.mock("../../server/db", () => ({
  loadData: mockLoadData,
  loadRainData: mockLoadRainData,
  loadHeatingData: mockLoadHeatingData,
  loadDailyET0: mockLoadDailyET0,
  create: vi.fn(),
}));

vi.mock("../../server/forecast", () => ({
  getForecast: vi.fn().mockResolvedValue({ timeseries: [] }),
  getAstronomicalData: vi.fn().mockResolvedValue({ sunrise: "06:00" }),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

function sampleStationData(): IStationData {
  return {
    timestamp: new Date(),
    place: "Test Garden",
    temp: 20.0,
    tempin: 22.0,
    humidity: 65,
    humidityin: 55,
    pressurerel: 1013.0,
    pressureabs: 1010.0,
    windspeed: 10.0,
    windgust: 15.0,
    winddir: 90,
    maxdailygust: 20.0,
    solarradiation: 300,
    uv: 2,
    rainrate: 0.0,
    eventrain: 0.0,
    hourlyrain: 0.0,
    dailyrain: 2.0,
    weeklyrain: 5.0,
    monthlyrain: 20.0,
    totalrain: 100.0,
    minuterain: null,
    dewpt: 12.0,
    feelslike: 20.0,
  };
}

// ── Tests: getLastData ────────────────────────────────────────────────────────

describe("GET /api/getLastData/station/:stationID", () => {
  beforeEach(() => {
    mockVerifyToken.mockReturnValue(null);
    configStoreMock.getUserById.mockResolvedValue(null);
    configStoreMock.getAdminId.mockResolvedValue(null);
    mockGetStationsByUser.mockReturnValue(undefined);
    mockGetPublicStations.mockReturnValue(new Set());
    mockHasEmailAccess.mockReturnValue(false);
  });

  it("returns 400 when station ID does not exist", async () => {
    mockGetStationByID.mockReturnValue(undefined);
    const res = await request(app).get("/api/getLastData/station/nonexistent");
    expect(res.status).toBe(400);
  });

  it("returns 403 for a private station when unauthenticated", async () => {
    mockGetStationByID.mockReturnValue(makeTestStation({ public: false }));
    const res = await request(app).get(`/api/getLastData/station/${TEST_STATION_ID}`);
    expect(res.status).toBe(403);
  });

  it("returns 200 and data for a public station with no auth", async () => {
    const station = makePublicStation();
    mockGetStationByID.mockReturnValue(station);
    // Public stations set must contain the measurement's stationID (used by checkAccess)
    mockGetPublicStations.mockReturnValue(new Set([TEST_PUBLIC_STATION_ID]));
    redisMock.get.mockResolvedValue(JSON.stringify(sampleStationData()));

    const res = await request(app).get(`/api/getLastData/station/${TEST_PUBLIC_STATION_ID}`);
    expect(res.status).toBe(200);
    expect(res.body.temp).toBe(20.0);
  });

  it("returns 200 with null body when station exists but has no data yet", async () => {
    const station = makePublicStation();
    mockGetStationByID.mockReturnValue(station);
    mockGetPublicStations.mockReturnValue(new Set([TEST_PUBLIC_STATION_ID]));
    redisMock.get.mockResolvedValue(null);

    const res = await request(app).get(`/api/getLastData/station/${TEST_PUBLIC_STATION_ID}`);
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  it("returns 200 for a private station when owner JWT is valid", async () => {
    mockGetStationByID.mockReturnValue(makeTestStation({ public: false }));
    mockGetStationsByUser.mockReturnValue(new Set([TEST_STATION_ID]));
    mockVerifyToken.mockReturnValue(userPayload());
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === TEST_USER_ID
        ? { id, email: "jan@example.com", given_name: "Jan", family_name: "Novak", isAdmin: false }
        : null,
    );
    redisMock.get.mockResolvedValue(JSON.stringify(sampleStationData()));

    const res = await request(app)
      .get(`/api/getLastData/station/${TEST_STATION_ID}`)
      .set("Cookie", "jwt=valid-token");

    expect(res.status).toBe(200);
  });

  it("returns 200 for a private station when user has shared email ACL access", async () => {
    mockGetStationByID.mockReturnValue(makeTestStation({ public: false }));
    mockGetStationsByUser.mockReturnValue(new Set());
    mockHasEmailAccess.mockImplementation(
      (sid: string, email: string) => sid === TEST_STATION_ID && email === "friend@example.com",
    );
    mockVerifyToken.mockReturnValue(userPayload("friend-id"));
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === "friend-id"
        ? { id, email: "friend@example.com", given_name: "Friend", family_name: "User", isAdmin: false }
        : null,
    );
    redisMock.get.mockResolvedValue(JSON.stringify(sampleStationData()));

    const res = await request(app)
      .get(`/api/getLastData/station/${TEST_STATION_ID}`)
      .set("Cookie", "jwt=friend-token");

    expect(res.status).toBe(200);
  });

  it("returns 403 for a private station when a different user's JWT is used", async () => {
    mockGetStationByID.mockReturnValue(makeTestStation({ public: false }));
    mockGetStationsByUser.mockReturnValue(new Set()); // other user has no stations
    mockVerifyToken.mockReturnValue(userPayload("other-user-id"));
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === "other-user-id"
        ? { id, email: "other@example.com", given_name: "Other", family_name: "User", isAdmin: false }
        : null,
    );

    const res = await request(app)
      .get(`/api/getLastData/station/${TEST_STATION_ID}`)
      .set("Cookie", "jwt=other-token");

    expect(res.status).toBe(403);
  });
  it("returns 200 and trend data for a public station without auth (iframe support)", async () => {
    const station = makePublicStation();
    mockGetStationByID.mockReturnValue(station);
    mockGetPublicStations.mockReturnValue(new Set([TEST_PUBLIC_STATION_ID]));
    redisMock.zRangeByScore.mockResolvedValue([]);

    const res = await request(app).get(
      `/api/getTrendData/station/${TEST_PUBLIC_STATION_ID}`,
    );
    expect(res.status).toBe(200);
  });
});

// ── Tests: loadData ───────────────────────────────────────────────────────────

describe("GET /api/loadData", () => {
  beforeEach(() => {
    mockVerifyToken.mockReturnValue(null);
    configStoreMock.getUserById.mockResolvedValue(null);
    configStoreMock.getAdminId.mockResolvedValue(null);
    mockGetStationByID.mockReturnValue(makePublicStation());
    mockGetPublicStations.mockReturnValue(new Set([TEST_STATION_ID]));
    mockGetStationsByUser.mockReturnValue(undefined);
    mockHasEmailAccess.mockReturnValue(false);
    mockLoadData.mockResolvedValue([]);
  });

  function asOwner() {
    mockVerifyToken.mockReturnValue(userPayload());
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === TEST_USER_ID
        ? { id, email: "owner@example.com", given_name: "Owner", family_name: "User", isAdmin: false }
        : null,
    );
    mockGetStationsByUser.mockImplementation((uid: string) =>
      uid === TEST_USER_ID ? new Set([TEST_STATION_ID]) : undefined,
    );
  }

  it("returns 400 when required query params are missing", async () => {
    const res = await request(app).get("/api/loadData");
    expect(res.status).toBe(400);
  });

  it("returns 403 for a public station when unauthenticated", async () => {
    const res = await request(app).get(
      `/api/loadData?stationID=${TEST_STATION_ID}&start=2024-06-01&end=2024-06-15&measurement=temp`,
    );
    expect(res.status).toBe(403);
  });

  it("returns 403 for a public station when authenticated as a non-owner without shared access", async () => {
    mockVerifyToken.mockReturnValue(userPayload("other-user-id"));
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === "other-user-id"
        ? { id, email: "other@example.com", given_name: "Other", family_name: "User", isAdmin: false }
        : null,
    );

    const res = await request(app)
      .get(`/api/loadData?stationID=${TEST_STATION_ID}&start=2024-06-01&end=2024-06-15&measurement=temp`)
      .set("Cookie", "jwt=other-token");
    expect(res.status).toBe(403);
  });

  it("returns 400 when start date is invalid", async () => {
    asOwner();
    const res = await request(app)
      .get(`/api/loadData?stationID=${TEST_STATION_ID}&start=not-a-date&end=2024-06-15&measurement=temp`)
      .set("Cookie", "jwt=valid-token");
    expect(res.status).toBe(400);
  });

  it("returns 400 when start >= end", async () => {
    asOwner();
    const res = await request(app)
      .get(`/api/loadData?stationID=${TEST_STATION_ID}&start=2024-06-15&end=2024-06-01&measurement=temp`)
      .set("Cookie", "jwt=valid-token");
    expect(res.status).toBe(400);
  });

  it("returns 400 when date range exceeds 366 days", async () => {
    asOwner();
    const res = await request(app)
      .get(`/api/loadData?stationID=${TEST_STATION_ID}&start=2023-01-01&end=2024-06-01&measurement=temp`)
      .set("Cookie", "jwt=valid-token");
    expect(res.status).toBe(400);
  });

  it("returns 200 with data for station owner", async () => {
    asOwner();
    mockLoadData.mockResolvedValue([{ timestamp: new Date("2024-06-15T12:00:00Z"), temp: 22.5 }]);

    const res = await request(app)
      .get(`/api/loadData?stationID=${TEST_STATION_ID}&start=2024-06-01&end=2024-06-15&measurement=temp`)
      .set("Cookie", "jwt=valid-token");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it("returns 200 with data for shared email ACL on a public or private station", async () => {
    mockGetPublicStations.mockReturnValue(new Set());
    mockGetStationByID.mockReturnValue(makeTestStation({ public: false }));
    mockVerifyToken.mockReturnValue(userPayload("friend-id"));
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === "friend-id"
        ? { id, email: "friend@example.com", given_name: "Friend", family_name: "User", isAdmin: false }
        : null,
    );
    mockHasEmailAccess.mockImplementation(
      (sid: string, email: string) => sid === TEST_STATION_ID && email === "friend@example.com",
    );
    mockLoadData.mockResolvedValue([{ timestamp: new Date("2024-06-15T12:00:00Z"), temp: 22.5 }]);

    const res = await request(app)
      .get(`/api/loadData?stationID=${TEST_STATION_ID}&start=2024-06-01&end=2024-06-15&measurement=temp`)
      .set("Cookie", "jwt=friend-token");
    expect(res.status).toBe(200);
  });

  it("returns 200 with data for admin", async () => {
    mockVerifyToken.mockReturnValue(adminPayload());
    configStoreMock.getAdminId.mockResolvedValue(TEST_ADMIN_ID);
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === TEST_ADMIN_ID
        ? { id, email: "admin@example.com", given_name: "Admin", family_name: "User", isAdmin: true }
        : null,
    );
    mockLoadData.mockResolvedValue([]);

    const res = await request(app)
      .get(`/api/loadData?stationID=${TEST_STATION_ID}&start=2024-06-01&end=2024-06-15&measurement=temp`)
      .set("Cookie", "jwt=admin-token");
    expect(res.status).toBe(200);
  });
});

// ── Tests: loadRainData ───────────────────────────────────────────────────────

describe("GET /api/loadRainData/station/:stationID", () => {
  beforeEach(() => {
    mockVerifyToken.mockReturnValue(null);
    configStoreMock.getUserById.mockResolvedValue(null);
    configStoreMock.getAdminId.mockResolvedValue(null);
    mockGetStationByID.mockReturnValue(makePublicStation());
    mockGetPublicStations.mockReturnValue(new Set([TEST_PUBLIC_STATION_ID]));
    mockGetStationsByUser.mockReturnValue(undefined);
    mockHasEmailAccess.mockReturnValue(false);
    mockLoadRainData.mockReset().mockResolvedValue([{ interval: "1h", sum: 0.4 }]);
  });

  it("returns 403 for a public station when unauthenticated or non-owner", async () => {
    const anonRes = await request(app).get(
      `/api/loadRainData/station/${TEST_PUBLIC_STATION_ID}`,
    );
    expect(anonRes.status).toBe(403);

    mockVerifyToken.mockReturnValue(userPayload("other-id"));
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === "other-id"
        ? { id, email: "other@example.com", given_name: "Other", family_name: "User", isAdmin: false }
        : null,
    );
    const otherRes = await request(app)
      .get(`/api/loadRainData/station/${TEST_PUBLIC_STATION_ID}`)
      .set("Cookie", "jwt=other-token");
    expect(otherRes.status).toBe(403);
  });

  it("returns 200 for station owner and shared email ACL", async () => {
    mockVerifyToken.mockReturnValue(userPayload());
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === TEST_USER_ID
        ? { id, email: "owner@example.com", given_name: "Owner", family_name: "User", isAdmin: false }
        : null,
    );
    mockGetStationsByUser.mockImplementation((uid: string) =>
      uid === TEST_USER_ID ? new Set([TEST_PUBLIC_STATION_ID]) : undefined,
    );
    const ownerRes = await request(app)
      .get(`/api/loadRainData/station/${TEST_PUBLIC_STATION_ID}`)
      .set("Cookie", "jwt=owner-token");
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body).toEqual([{ interval: "1h", sum: 0.4 }]);

    mockVerifyToken.mockReturnValue(userPayload("friend-id"));
    configStoreMock.getUserById.mockImplementation(async (id: string) =>
      id === "friend-id"
        ? { id, email: "friend@example.com", given_name: "Friend", family_name: "User", isAdmin: false }
        : null,
    );
    mockGetStationsByUser.mockReturnValue(undefined);
    mockHasEmailAccess.mockImplementation(
      (sid: string, email: string) =>
        sid === TEST_PUBLIC_STATION_ID && email === "friend@example.com",
    );
    const sharedRes = await request(app)
      .get(`/api/loadRainData/station/${TEST_PUBLIC_STATION_ID}`)
      .set("Cookie", "jwt=friend-token");
    expect(sharedRes.status).toBe(200);
  });
});

// ── Tests: loadHeatingData ───────────────────────────────────────────────────

describe("GET /api/loadHeatingData/dom", () => {
  beforeEach(() => {
    mockVerifyToken.mockReturnValue(null);
    redisMock.hGet.mockResolvedValue(null);
    mockGetPublicStations.mockReturnValue(new Set(["dom"]));
    mockGetStationsByUser.mockReturnValue(undefined);
    mockHasEmailAccess.mockReturnValue(false);
    mockLoadHeatingData.mockClear();
  });

  it("denies unauthenticated access even if dom appears in publicStations (history ACL required)", async () => {
    const res = await request(app).get("/api/loadHeatingData/dom");
    expect(res.status).toBe(403);
  });

  it("returns 200 and heating stats for authorized user with dom access", async () => {
    mockVerifyToken.mockReturnValue(userPayload());
    configStoreMock.getUserById.mockResolvedValue({
      id: TEST_USER_ID,
      email: "friend@example.com",
      given_name: "Friend",
      family_name: "User",
      isAdmin: false,
    });
    mockHasEmailAccess.mockImplementation(
      (sid: string, email: string) => sid === "dom" && email === "friend@example.com",
    );

    const res = await request(app)
      .get("/api/loadHeatingData/dom")
      .set("Cookie", "jwt=valid-token");
    expect(res.status).toBe(200);
    expect(res.body.today.totalKWh).toBe(12.5);
    expect(mockLoadHeatingData).toHaveBeenCalledWith({});
  });

  it("passes parsed custom powers from query parameters", async () => {
    mockVerifyToken.mockReturnValue(userPayload());
    configStoreMock.getUserById.mockResolvedValue({
      id: TEST_USER_ID,
      email: "friend@example.com",
      given_name: "Friend",
      family_name: "User",
      isAdmin: false,
    });
    mockHasEmailAccess.mockImplementation(
      (sid: string, email: string) => sid === "dom" && email === "friend@example.com",
    );

    const res = await request(app)
      .get("/api/loadHeatingData/dom?living_room=4.5&guest_room=1.5")
      .set("Cookie", "jwt=valid-token");
    expect(res.status).toBe(200);
    expect(mockLoadHeatingData).toHaveBeenCalledWith({
      living_room: 4.5,
      guest_room: 1.5,
    });
  });

  it("returns 403 when dom station is private and request is unauthenticated", async () => {
    mockGetPublicStations.mockReturnValue(new Set()); // dom is not public
    mockGetStationByID.mockReturnValue(makeTestStation({ id: "dom", public: false }));

    const res = await request(app).get("/api/loadHeatingData/dom");
    expect(res.status).toBe(403);
  });
});

// ── Tests: getForecast ────────────────────────────────────────────────────────

describe("GET /api/getForecast", () => {
  it("returns 400 when lat/lon are missing", async () => {
    const res = await request(app).get("/api/getForecast");
    expect(res.status).toBe(400);
  });

  it("returns 400 when lat is out of bounds (> 90)", async () => {
    const res = await request(app).get("/api/getForecast?lat=95&lon=17");
    expect(res.status).toBe(400);
  });

  it("returns 400 when lon is out of bounds (> 180)", async () => {
    const res = await request(app).get("/api/getForecast?lat=48&lon=200");
    expect(res.status).toBe(400);
  });

  it("returns 400 when lat/lon are non-numeric", async () => {
    const res = await request(app).get("/api/getForecast?lat=abc&lon=xyz");
    expect(res.status).toBe(400);
  });

  it("returns 200 for valid lat/lon", async () => {
    const res = await request(app).get("/api/getForecast?lat=48.1&lon=17.1");
    expect(res.status).toBe(200);
  });
});

// ── Tests: getAstronomicalData ────────────────────────────────────────────────

describe("GET /api/getAstronomicalData", () => {
  it("returns 400 when params are missing", async () => {
    const res = await request(app).get("/api/getAstronomicalData");
    expect(res.status).toBe(400);
  });

  it("returns 400 when date is invalid", async () => {
    const res = await request(app).get(
      "/api/getAstronomicalData?lat=48&lon=17&date=not-a-date",
    );
    expect(res.status).toBe(400);
  });

  it("returns 200 for valid params", async () => {
    const res = await request(app).get(
      "/api/getAstronomicalData?lat=48.1&lon=17.1&date=2024-06-15",
    );
    expect(res.status).toBe(200);
  });
});

// ── Tests: getDailyET0 & config ──────────────────────────────────────────────

describe("GET /api/getDailyET0/station/:stationID", () => {
  beforeEach(() => {
    mockVerifyToken.mockReturnValue(null);
    mockGetStationByID.mockReturnValue(makePublicStation());
    mockGetPublicStations.mockReturnValue(new Set([TEST_PUBLIC_STATION_ID]));
    redisMock.get.mockReset().mockResolvedValue(null);
    redisMock.set.mockReset().mockResolvedValue("OK");
    mockLoadDailyET0.mockClear();
  });

  it("returns cached ET0 from Redis without hitting DB", async () => {
    redisMock.get.mockResolvedValueOnce(JSON.stringify({ et0: 2.8 }));

    const res = await request(app).get(
      `/api/getDailyET0/station/${TEST_PUBLIC_STATION_ID}`,
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ et0: 2.8 });
    expect(redisMock.get).toHaveBeenCalledWith(
      `ET0_DAILY_CACHE_${TEST_PUBLIC_STATION_ID}`,
    );
    expect(mockLoadDailyET0).not.toHaveBeenCalled();
  });

  it("loads ET0 from DB on cache miss and stores it in Redis for 60s", async () => {
    const res = await request(app).get(
      `/api/getDailyET0/station/${TEST_PUBLIC_STATION_ID}`,
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ et0: 3.4 });
    expect(mockLoadDailyET0).toHaveBeenCalledTimes(1);
    expect(redisMock.set).toHaveBeenCalledWith(
      `ET0_DAILY_CACHE_${TEST_PUBLIC_STATION_ID}`,
      JSON.stringify({ et0: 3.4 }),
      { EX: 60 },
    );
  });
});

describe("GET /api/config", () => {
  it("returns public runtime googleClientId", async () => {
    const res = await request(app).get("/api/config");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      googleClientId: process.env.CLIENT_ID,
    });
  });
});
