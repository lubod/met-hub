import crypto from "crypto";
import http from "http";
import type { AddressInfo } from "net";
import { EventEmitter } from "events";
import WebSocket from "ws";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import type { Client, PublishPacket, Subscription } from "aedes";

import {
  initMqttBroker,
  shutdownMqttBroker,
  republishAll,
  publishLast,
  publishMinute,
  publishAvailability,
  disconnectUserClients,
  refreshConnectedClientAcls,
} from "../../server/mqttBroker";

const brokerHolder = vi.hoisted(() => ({
  instance: null as {
    authenticate: (
      client: Client,
      username: Readonly<string>,
      password: Readonly<Buffer>,
      done: (err: Error | null, ok: boolean | null) => void,
    ) => void;
    authorizeSubscribe: (
      client: Client,
      sub: Subscription,
      done: (err: Error | null, sub?: Subscription | null) => void,
    ) => void;
    authorizePublish: (
      client: Client,
      packet: PublishPacket,
      cb: (err?: Error | null) => void,
    ) => void;
    publish: (packet: PublishPacket, cb?: (err?: Error) => void) => void;
    emit: (event: string, ...args: any[]) => boolean;
  } | null,
  published: [] as Array<{ topic: string; payload: string; retain: boolean }>,
}));

const mqttSettings = vi.hoisted(() => ({
  enabled: true,
  haDiscovery: true,
  topicBase: "methub",
}));

const redisMock = vi.hoisted(() => ({
  get: vi.fn().mockResolvedValue(null),
  hGet: vi.fn().mockResolvedValue(null),
  hGetAll: vi.fn().mockResolvedValue({}),
  duplicate: vi.fn(() => ({
    on: vi.fn(),
    connect: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
  })),
}));

const configStoreMock = vi.hoisted(() => ({
  getUserById: vi.fn(async (_id: string): Promise<any> => null),
  getAdminId: vi.fn(async (): Promise<string | null> => null),
  getMqttCredHash: vi.fn(async (_id: string): Promise<string | null> => null),
}));

const stationsMap = vi.hoisted(
  () =>
    new Map([
      [
        "pub1",
        {
          id: "pub1",
          place: "Public Station",
          owner: "owner-pub",
          public: true,
          measurement: { getRedisLastDataKey: () => "station_pub1-last" },
        },
      ],
      [
        "priv1",
        {
          id: "priv1",
          place: "Private Station",
          owner: "user1",
          public: false,
          measurement: { getRedisLastDataKey: () => "station_priv1-last" },
        },
      ],
    ]),
);

vi.mock("aedes", async (importOriginal) => {
  const mod = await importOriginal<typeof import("aedes")>();
  return {
    ...mod,
    Aedes: {
      createBroker: async (opts?: unknown) => {
        const inst = await mod.Aedes.createBroker(opts as never);
        const typed = inst as unknown as NonNullable<typeof brokerHolder.instance>;
        brokerHolder.instance = typed;
        const origPublish = typed.publish.bind(typed);
        typed.publish = (packet: PublishPacket, cb?: (err?: Error) => void) => {
          brokerHolder.published.push({
            topic: packet.topic,
            payload: Buffer.isBuffer(packet.payload)
              ? packet.payload.toString("utf8")
              : String(packet.payload),
            retain: Boolean(packet.retain),
          });
          return origPublish(packet, cb);
        };
        return inst;
      },
    },
  };
});

vi.mock("../../server/redisClient", () => ({ default: redisMock }));
vi.mock("../../server/configStore", () => configStoreMock);

vi.mock("../../server/settings", () => ({
  SETTINGS_CHANGED: "SETTINGS_CHANGED",
  getSettings: () => ({ mqtt: mqttSettings }),
}));

const sharedEmailMock = vi.hoisted(() =>
  vi.fn((_email: string): Set<string> | undefined => undefined),
);
const hasEmailAccessMock = vi.hoisted(() =>
  vi.fn((_sid: string, _email: string) => false),
);

vi.mock("../../server/state", () => ({
  allStationsCfg: {
    getStations: () => stationsMap,
    getStationByID: (id: string) => stationsMap.get(id),
    getStationsByUser: (uid: string) =>
      uid === "user1" ? new Set(["priv1"]) : new Set<string>(),
    getPublicStations: () => new Set(["pub1"]),
    getStationsSharedWithEmail: sharedEmailMock,
    hasEmailAccess: hasEmailAccessMock,
  },
}));

function sha256(v: string): string {
  return crypto.createHash("sha256").update(v).digest("hex");
}

describe("MQTT broker (mqttBroker.ts)", () => {
  beforeAll(async () => {
    await initMqttBroker(new EventEmitter() as never);
  });

  beforeEach(() => {
    brokerHolder.published.length = 0;
    mqttSettings.enabled = true;
    mqttSettings.haDiscovery = true;
    mqttSettings.topicBase = "methub";
    redisMock.get.mockReset().mockResolvedValue(null);
    redisMock.hGet.mockReset().mockResolvedValue(null);
    redisMock.hGetAll.mockReset().mockResolvedValue({});
    configStoreMock.getUserById.mockReset().mockResolvedValue(null);
    configStoreMock.getAdminId.mockReset().mockResolvedValue(null);
    configStoreMock.getMqttCredHash.mockReset().mockResolvedValue(null);
    sharedEmailMock.mockReset().mockReturnValue(undefined);
    hasEmailAccessMock.mockReset().mockReturnValue(false);
  });

  it("authenticates valid credentials, builds ACLs including dom, and denies client publish", async () => {
    const broker = brokerHolder.instance!;
    expect(broker).not.toBeNull();

    const secret = "secret-token";
    configStoreMock.getMqttCredHash.mockImplementation(async (uid: string) =>
      uid === "user1" ? sha256(secret) : null,
    );
    configStoreMock.getAdminId.mockResolvedValue("user1");
    configStoreMock.getUserById.mockResolvedValue({
      id: "user1",
      email: "admin@example.com",
      given_name: "Admin",
      family_name: "User",
      isAdmin: true,
    });

    // 1. Empty creds rejected
    const emptyOk = await new Promise<boolean | null>((resolve) => {
      broker.authenticate({} as Client, "", Buffer.from(""), (_err, ok) =>
        resolve(ok),
      );
    });
    expect(emptyOk).toBe(false);

    // 2. Wrong password rejected
    const badOk = await new Promise<boolean | null>((resolve) => {
      broker.authenticate({} as Client, "user1", Buffer.from("wrong"), (_err, ok) =>
        resolve(ok),
      );
    });
    expect(badOk).toBe(false);

    // 3. Valid token authenticates and populates ACL for clientRef
    const clientRef = {} as Client;
    const goodOk = await new Promise<boolean | null>((resolve) => {
      broker.authenticate(
        clientRef,
        "user1",
        Buffer.from(secret),
        (_err, ok) => resolve(ok),
      );
    });
    expect(goodOk).toBe(true);

    // 4. authorizeSubscribe checks allowed topics vs forbidden topics
    const checkSub = (topic: string) =>
      new Promise<Subscription | null | undefined>((resolve) => {
        broker.authorizeSubscribe(
          clientRef,
          { topic, qos: 0 } as Subscription,
          (_err, sub) => resolve(sub),
        );
      });

    expect((await checkSub("methub/pub1/state"))?.topic).toBe("methub/pub1/state");
    expect((await checkSub("methub/priv1/state"))?.topic).toBe("methub/priv1/state");
    expect((await checkSub("methub/dom/state"))?.topic).toBe("methub/dom/state");
    expect((await checkSub("methub/discovery/user1/#"))?.topic).toBe(
      "methub/discovery/user1/#",
    );
    expect(await checkSub("methub/other/state")).toBeNull();
    expect(await checkSub("#")).toBeNull();

    // 5. authorizePublish rejects client writes
    const pubErr = await new Promise<Error | null | undefined>((resolve) => {
      broker.authorizePublish(clientRef, {} as PublishPacket, (err) =>
        resolve(err),
      );
    });
    expect(pubErr?.message).toBe("MQTT access is read-only");
  });

  it("denies dom topic subscription for non-dom user, and allows shared private station via email ACL", async () => {
    const broker = brokerHolder.instance!;
    const secret = "regular-secret";
    configStoreMock.getMqttCredHash.mockImplementation(async (uid: string) =>
      uid === "user2" ? sha256(secret) : null,
    );
    configStoreMock.getAdminId.mockResolvedValue("admin-id");
    configStoreMock.getUserById.mockResolvedValue({
      id: "user2",
      email: "other@example.com",
      given_name: "Other",
      family_name: "User",
      isAdmin: false,
    });
    sharedEmailMock.mockImplementation((email: string) =>
      email === "other@example.com" ? new Set(["priv1"]) : undefined,
    );

    const client2 = {} as Client;
    const ok = await new Promise<boolean | null>((resolve) => {
      broker.authenticate(
        client2,
        "user2",
        Buffer.from(secret),
        (_err, res) => resolve(res),
      );
    });
    expect(ok).toBe(true);

    const checkSub2 = (topic: string) =>
      new Promise<Subscription | null | undefined>((resolve) => {
        broker.authorizeSubscribe(
          client2,
          { topic, qos: 0 } as Subscription,
          (_err, sub) => resolve(sub),
        );
      });

    expect(await checkSub2("methub/dom/state")).toBeNull();
    expect((await checkSub2("methub/priv1/state"))?.topic).toBe("methub/priv1/state");
  });

  it("publishes discovery configs when haDiscovery=true and clears them when haDiscovery=false", async () => {
    configStoreMock.getAdminId.mockResolvedValue("user1");
    redisMock.get.mockImplementation(async (key: string) => {
      if (key === "station_pub1-last") return JSON.stringify({ temp: 12.3 });
      if (key === "dom-last") return JSON.stringify({ temp: 21.0 });
      return null;
    });

    // haDiscovery = true
    mqttSettings.haDiscovery = true;
    await republishAll();

    const domDiscovery = brokerHolder.published.find(
      (p) =>
        p.topic ===
        "methub/discovery/user1/homeassistant/sensor/methub_dom_living_room_air/config",
    );
    expect(domDiscovery).toBeDefined();
    expect(domDiscovery?.retain).toBe(true);
    expect(domDiscovery?.payload).not.toBe("");
    expect(JSON.parse(domDiscovery!.payload)).toMatchObject({
      unique_id: "methub_dom_living_room_air",
      state_topic: "methub/dom/state",
    });

    const domState = brokerHolder.published.find(
      (p) => p.topic === "methub/dom/state",
    );
    expect(domState?.payload).toBe(JSON.stringify({ temp: 21.0 }));
    expect(domState?.retain).toBe(true);

    // haDiscovery = false -> clears discovery with empty retained payload
    brokerHolder.published.length = 0;
    mqttSettings.haDiscovery = false;
    await republishAll();

    const clearedDiscovery = brokerHolder.published.filter((p) =>
      p.topic.includes("/homeassistant/sensor/"),
    );
    expect(clearedDiscovery.length).toBeGreaterThan(0);
    expect(clearedDiscovery.every((p) => p.payload === "" && p.retain)).toBe(true);
  });

  it("publishes last, minute, and availability payloads when enabled", () => {
    publishLast("pub1", { temp: 10 });
    publishMinute("pub1", { temp: 10.5 });
    publishAvailability("pub1", true);
    publishAvailability("pub1", false);

    expect(brokerHolder.published).toEqual(
      expect.arrayContaining([
        { topic: "methub/pub1/state", payload: JSON.stringify({ temp: 10 }), retain: true },
        { topic: "methub/pub1/minute", payload: JSON.stringify({ temp: 10.5 }), retain: false },
        { topic: "methub/pub1/availability", payload: "online", retain: true },
        { topic: "methub/pub1/availability", payload: "stale", retain: true },
      ]),
    );
  });

  it("enforces MAX_PER_USER, disconnects revoked clients on ACL refresh, and supports disconnectUserClients", async () => {
    const broker = brokerHolder.instance!;
    const secret = "limit-token";
    configStoreMock.getMqttCredHash.mockImplementation(async (uid: string) =>
      uid === "user-lim" ? sha256(secret) : null,
    );
    configStoreMock.getUserById.mockResolvedValue({
      id: "user-lim",
      email: "lim@example.com",
      given_name: "Lim",
      family_name: "It",
      isAdmin: false,
    });
    sharedEmailMock.mockImplementation((email: string) =>
      email === "lim@example.com" ? new Set(["priv1"]) : undefined,
    );

    const makeClient = () => ({ close: vi.fn() }) as unknown as Client & { close: ReturnType<typeof vi.fn> };
    const auth = (c: Client) =>
      new Promise<boolean | null>((resolve) => {
        broker.authenticate(c, "user-lim", Buffer.from(secret), (_err, ok) =>
          resolve(ok),
        );
      });

    const c1 = makeClient();
    const c2 = makeClient();
    const c3 = makeClient();
    const c4 = makeClient();

    for (const c of [c1, c2, c3]) {
      // eslint-disable-next-line no-await-in-loop
      expect(await auth(c)).toBe(true);
      broker.emit("client", c);
    }
    expect(await auth(c4)).toBe(false);

    // Subscribe c1 to priv1, then revoke shared email access
    await new Promise<Subscription | null | undefined>((resolve) => {
      broker.authorizeSubscribe(
        c1,
        { topic: "methub/priv1/state", qos: 0 } as Subscription,
        (_err, sub) => resolve(sub),
      );
    });
    sharedEmailMock.mockReturnValue(undefined);
    await refreshConnectedClientAcls();
    expect(c1.close).toHaveBeenCalledTimes(1);

    // disconnectUserClients closes remaining sessions for the user
    disconnectUserClients("user-lim");
    expect(c2.close).toHaveBeenCalledTimes(1);
    expect(c3.close).toHaveBeenCalledTimes(1);

    for (const c of [c1, c2, c3]) {
      broker.emit("clientDisconnect", c);
    }
  });

  it("republishAll reports online for recent readings and stale for old ones", async () => {
    const freshTs = new Date().toISOString();
    const oldTs = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    redisMock.get.mockImplementation(async (key: string) => {
      if (key === "station_pub1-last") return JSON.stringify({ timestamp: freshTs, temp: 12 });
      if (key === "station_priv1-last") return JSON.stringify({ timestamp: oldTs, temp: 10 });
      return null;
    });

    await republishAll();

    expect(brokerHolder.published).toEqual(
      expect.arrayContaining([
        { topic: "methub/pub1/availability", payload: "online", retain: true },
        { topic: "methub/priv1/availability", payload: "stale", retain: true },
      ]),
    );
  });

  it("supports multiple HTTP servers for upgrade handling and streams /mqtt via ws", async () => {
    await shutdownMqttBroker();
    const s1 = new EventEmitter();
    const s2 = new EventEmitter();
    try {
      await initMqttBroker([s1 as never, s2 as never]);
      expect(s1.listenerCount("upgrade")).toBe(1);
      expect(s2.listenerCount("upgrade")).toBe(1);

      for (const srv of [s1, s2]) {
        const nonMqttSocket = { destroy: vi.fn() };
        mqttSettings.enabled = false;
        srv.emit("upgrade", { url: "/other" }, nonMqttSocket, Buffer.alloc(0));
        expect(nonMqttSocket.destroy).not.toHaveBeenCalled();

        const mqttSocket = { destroy: vi.fn() };
        srv.emit("upgrade", { url: "/mqtt" }, mqttSocket, Buffer.alloc(0));
        expect(mqttSocket.destroy).toHaveBeenCalledTimes(1);
      }
    } finally {
      await shutdownMqttBroker();
      mqttSettings.enabled = true;
    }

    const secret = "loopback-secret";
    configStoreMock.getMqttCredHash.mockResolvedValue(sha256(secret));
    const httpSrv = http.createServer();
    try {
      await initMqttBroker(httpSrv);
      await new Promise<void>((resolve) => {
        httpSrv.listen(0, "127.0.0.1", () => resolve());
      });
      const { port } = httpSrv.address() as AddressInfo;

      // Send a minimal MQTT v3.1.1 CONNECT packet over WebSocket to exercise
      // createWebSocketStream(ws) -> aedes.handle(...) end-to-end.
      const ws = new WebSocket(`ws://127.0.0.1:${port}/mqtt`);
      try {
        const connack = await new Promise<Buffer>((resolve, reject) => {
          const chunks: Buffer[] = [];
          let total = 0;
          const timer = setTimeout(() => reject(new Error("CONNACK timeout")), 5000);
          ws.once("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
          ws.once("open", () => {
            const clientId = Buffer.from("t1");
            const user = Buffer.from("u1");
            const pass = Buffer.from(secret);
            const varHeader = Buffer.from([
              0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, // "MQTT"
              0x04, // protocol level 3.1.1
              0xc2, // username + password + clean session
              0x00, 0x3c, // keepalive 60s
            ]);
            const encodeStr = (b: Buffer) => Buffer.concat([Buffer.from([0x00, b.length]), b]);
            const body = Buffer.concat([varHeader, encodeStr(clientId), encodeStr(user), encodeStr(pass)]);
            ws.send(Buffer.concat([Buffer.from([0x10, body.length]), body]));
          });
          ws.on("message", (data) => {
            const buf = Buffer.from(data as Buffer);
            chunks.push(buf);
            total += buf.length;
            if (total >= 4) {
              clearTimeout(timer);
              resolve(Buffer.concat(chunks));
            }
          });
        });

        // CONNACK packet: type 0x20, remaining len 0x02, flags 0x00, return code 0x00 (accepted)
        expect(connack).toEqual(Buffer.from([0x20, 0x02, 0x00, 0x00]));
      } finally {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          await new Promise<void>((resolve) => {
            ws.once("close", () => resolve());
            ws.close();
          });
        }
      }
    } finally {
      if (httpSrv.listening) {
        await new Promise<void>((resolve) => httpSrv.close(() => resolve()));
      }
      await shutdownMqttBroker();
    }
  });
});
