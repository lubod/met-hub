import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import type { IStation } from "../../common/allStationsCfg";
import { StationType } from "../../common/stationType";
import {
  TEST_USER_ID,
  TEST_ADMIN_ID,
  userPayload,
  adminPayload,
  makeTestStation,
} from "./_mocks";

import app from "../../server/app";

const redisMock = vi.hoisted(() => ({
  connect: vi.fn(),
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue("OK"),
  del: vi.fn().mockResolvedValue(1),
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
  publish: vi.fn().mockResolvedValue(1),
  on: vi.fn(),
}));

const mockVerifyToken = vi.hoisted(() => vi.fn((): unknown => null));

const stationStore = vi.hoisted(() => ({
  stations: new Map<string, IStation>(),
  access: new Map<string, Set<string>>(),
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

vi.mock("../../server/utils", () => ({
  verifyToken: mockVerifyToken,
  createToken: vi.fn(() => ({ token: "t", createdAt: 0, expiresAt: 0 })),
}));

vi.mock("../../server/redisClient", () => ({ default: redisMock }));
vi.mock("../../server/configStore", () => configStoreMock);

vi.mock("../../server/db", () => ({
  loadData: vi.fn().mockResolvedValue([]),
  loadRainData: vi.fn().mockResolvedValue([]),
  create: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../server/forecast", () => ({
  getForecast: vi.fn().mockResolvedValue({}),
  getAstronomicalData: vi.fn().mockResolvedValue({}),
}));

vi.mock("../../server/state", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../../server/state")>();
  return {
    AppError: mod.AppError,
    allStationsCfg: {
      getStations: () => stationStore.stations,
      getStationByID: (id: string) => stationStore.stations.get(id),
      getStationByPasskey: () => undefined,
      getStationsByUser: (uid: string) => {
        const out = new Set<string>();
        for (const st of stationStore.stations.values()) {
          if (st.owner === uid) out.add(st.id);
        }
        return out;
      },
      getPublicStations: () => {
        const out = new Set<string>();
        for (const st of stationStore.stations.values()) {
          if (st.public) out.add(st.id);
        }
        return out;
      },
      getStationAccessEmails: (sid: string) =>
        [...(stationStore.access.get(sid) ?? [])].sort(),
      hasEmailAccess: (sid: string, email: string) =>
        stationStore.access.get(sid)?.has(email.trim().toLowerCase()) ?? false,
      updateStation: vi.fn(async (id: string, patch: any) => {
        const cur = stationStore.stations.get(id);
        if (!cur) return null;
        const next = { ...cur, ...patch };
        stationStore.stations.set(id, next);
        return next;
      }),
      deleteStation: vi.fn(async (id: string) => stationStore.stations.delete(id)),
      grantAccess: vi.fn(async (sid: string, email: string) => {
        const set = stationStore.access.get(sid) ?? new Set<string>();
        set.add(email.trim().toLowerCase());
        stationStore.access.set(sid, set);
        return [...set].sort();
      }),
      revokeAccess: vi.fn(async (sid: string, email: string) => {
        const set = stationStore.access.get(sid) ?? new Set<string>();
        set.delete(email.trim().toLowerCase());
        stationStore.access.set(sid, set);
        return [...set].sort();
      }),
      addStation: vi.fn(),
    },
  };
});

describe("Station & Access Management API", () => {
  beforeEach(() => {
    stationStore.stations.clear();
    stationStore.access.clear();

    stationStore.stations.set(
      "st-user",
      makeTestStation({
        id: "st-user",
        owner: TEST_USER_ID,
        place: "User Station",
        public: false,
        passkey: "super-secret-passkey-1",
      }),
    );
    stationStore.stations.set(
      "st-other",
      makeTestStation({
        id: "st-other",
        owner: "other-owner",
        place: "Other Station",
        public: false,
        passkey: "super-secret-passkey-2",
      }),
    );
    stationStore.stations.set(
      "dom",
      makeTestStation({
        id: "dom",
        owner: TEST_ADMIN_ID,
        place: "Marianka - dom",
        type: StationType.Dom,
        public: false,
        passkey: "dummy",
      }),
    );

    mockVerifyToken.mockReturnValue(null);
    configStoreMock.getAdminId.mockResolvedValue(TEST_ADMIN_ID);
    configStoreMock.getUserById.mockImplementation(async (id: string) => {
      if (id === TEST_USER_ID) {
        return {
          id,
          email: "owner@example.com",
          given_name: "Owner",
          family_name: "User",
          isAdmin: false,
        };
      }
      if (id === TEST_ADMIN_ID) {
        return {
          id,
          email: "admin@example.com",
          given_name: "Admin",
          family_name: "User",
          isAdmin: true,
        };
      }
      if (id === "viewer-id") {
        return {
          id,
          email: "viewer@example.com",
          given_name: "Viewer",
          family_name: "User",
          isAdmin: false,
        };
      }
      return null;
    });
    configStoreMock.getAllUsersMap.mockResolvedValue(
      new Map([
        [
          TEST_USER_ID,
          {
            id: TEST_USER_ID,
            email: "owner@example.com",
            given_name: "Owner",
            family_name: "User",
            isAdmin: false,
          },
        ],
        [
          "other-owner",
          {
            id: "other-owner",
            email: "other@example.com",
            given_name: "Other",
            family_name: "Owner",
            isAdmin: false,
          },
        ],
        [
          TEST_ADMIN_ID,
          {
            id: TEST_ADMIN_ID,
            email: "admin@example.com",
            given_name: "Admin",
            family_name: "User",
            isAdmin: true,
          },
        ],
      ]),
    );
  });

  describe("GET /api/stations/manage", () => {
    it("returns 401 when unauthenticated", async () => {
      const res = await request(app).get("/api/stations/manage");
      expect(res.status).toBe(401);
    });

    it("returns only owned stations without passkey for a regular user", async () => {
      mockVerifyToken.mockReturnValue(userPayload());
      const res = await request(app)
        .get("/api/stations/manage")
        .set("Cookie", "jwt=user-token");

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].id).toBe("st-user");
      expect(res.body[0].passkey).toBeUndefined();
      expect(res.body[0].canDelete).toBe(true);
    });

    it("returns all stations with ownerEmail and marks dom non-deletable for admin", async () => {
      mockVerifyToken.mockReturnValue(adminPayload());
      const res = await request(app)
        .get("/api/stations/manage")
        .set("Cookie", "jwt=admin-token");

      expect(res.status).toBe(200);
      expect(res.body.map((s: any) => s.id)).toEqual(["st-user", "st-other", "dom"]);
      expect(res.body[1].ownerEmail).toBe("other@example.com");
      expect(res.body[2].canDelete).toBe(false);
      expect(res.body.every((s: any) => s.passkey === undefined)).toBe(true);
    });
  });

  describe("PATCH /api/stations/:stationID", () => {
    it("allows owner to rename and toggle public visibility", async () => {
      mockVerifyToken.mockReturnValue(userPayload());
      const res = await request(app)
        .patch("/api/stations/st-user")
        .set("Cookie", "jwt=user-token")
        .send({ place: "Updated Garden", public: true });

      expect(res.status).toBe(200);
      expect(res.body.place).toBe("Updated Garden");
      expect(res.body.public).toBe(true);
    });

    it("allows admin to edit another user's station", async () => {
      mockVerifyToken.mockReturnValue(adminPayload());
      const res = await request(app)
        .patch("/api/stations/st-other")
        .set("Cookie", "jwt=admin-token")
        .send({ public: true });

      expect(res.status).toBe(200);
      expect(res.body.public).toBe(true);
    });

    it("denies shared viewer (403) because edit requires ownership", async () => {
      stationStore.access.set("st-user", new Set(["viewer@example.com"]));
      mockVerifyToken.mockReturnValue(userPayload("viewer-id"));
      const res = await request(app)
        .patch("/api/stations/st-user")
        .set("Cookie", "jwt=viewer-token")
        .send({ place: "Hacked" });

      expect(res.status).toBe(403);
    });

    it("rejects empty or invalid update payloads with 400", async () => {
      mockVerifyToken.mockReturnValue(userPayload());

      const emptyRes = await request(app)
        .patch("/api/stations/st-user")
        .set("Cookie", "jwt=user-token")
        .send({});
      expect(emptyRes.status).toBe(400);

      const blankRes = await request(app)
        .patch("/api/stations/st-user")
        .set("Cookie", "jwt=user-token")
        .send({ place: "   " });
      expect(blankRes.status).toBe(400);

      const badLatRes = await request(app)
        .patch("/api/stations/st-user")
        .set("Cookie", "jwt=user-token")
        .send({ lat: 95 });
      expect(badLatRes.status).toBe(400);
    });

    it("forbids making dom station public (400) even as admin", async () => {
      mockVerifyToken.mockReturnValue(adminPayload());
      const res = await request(app)
        .patch("/api/stations/dom")
        .set("Cookie", "jwt=admin-token")
        .send({ public: true });

      expect(res.status).toBe(400);
    });
  });

  describe("POST & DELETE /api/stations/:stationID/access", () => {
    it("grants normalized email access and revokes it cleanly", async () => {
      mockVerifyToken.mockReturnValue(userPayload());

      const addRes = await request(app)
        .post("/api/stations/st-user/access")
        .set("Cookie", "jwt=user-token")
        .send({ email: "  Friend@Example.COM " });

      expect(addRes.status).toBe(200);
      expect(addRes.body.sharedWith).toEqual(["friend@example.com"]);

      const delRes = await request(app)
        .delete("/api/stations/st-user/access")
        .set("Cookie", "jwt=user-token")
        .send({ email: "FRIEND@example.com" });

      expect(delRes.status).toBe(200);
      expect(delRes.body.sharedWith).toEqual([]);
    });

    it("rejects invalid email and enforces 50-email limit", async () => {
      mockVerifyToken.mockReturnValue(userPayload());

      const invalidRes = await request(app)
        .post("/api/stations/st-user/access")
        .set("Cookie", "jwt=user-token")
        .send({ email: "not-an-email" });
      expect(invalidRes.status).toBe(400);

      const fullSet = new Set<string>();
      for (let i = 0; i < 50; i += 1) {
        fullSet.add(`u${i}@example.com`);
      }
      stationStore.access.set("st-user", fullSet);

      const capRes = await request(app)
        .post("/api/stations/st-user/access")
        .set("Cookie", "jwt=user-token")
        .send({ email: "one.too.many@example.com" });
      expect(capRes.status).toBe(400);
    });

    it("denies non-owner from modifying access (403)", async () => {
      mockVerifyToken.mockReturnValue(userPayload("viewer-id"));
      const res = await request(app)
        .post("/api/stations/st-user/access")
        .set("Cookie", "jwt=viewer-token")
        .send({ email: "friend@example.com" });
      expect(res.status).toBe(403);
    });
  });

  describe("DELETE /api/stations/:stationID", () => {
    it("allows owner to delete their non-dom station", async () => {
      mockVerifyToken.mockReturnValue(userPayload());
      const res = await request(app)
        .delete("/api/stations/st-user")
        .set("Cookie", "jwt=user-token");

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ deleted: "st-user" });
      expect(stationStore.stations.has("st-user")).toBe(false);
    });

    it("forbids deleting dom station (400) even as admin", async () => {
      mockVerifyToken.mockReturnValue(adminPayload());
      const res = await request(app)
        .delete("/api/stations/dom")
        .set("Cookie", "jwt=admin-token");
      expect(res.status).toBe(400);
    });

    it("denies non-owner deleting another user's station (403)", async () => {
      mockVerifyToken.mockReturnValue(userPayload());
      const res = await request(app)
        .delete("/api/stations/st-other")
        .set("Cookie", "jwt=user-token");
      expect(res.status).toBe(403);
    });
  });
});
