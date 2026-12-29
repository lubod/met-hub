import express, {
  Request,
  Response,
  NextFunction,
  RequestHandler,
} from "express";
import crypto from "crypto";
import { OAuth2Client } from "google-auth-library";
import { StationType } from "../common/stationType";
import { createToken, verifyToken } from "./utils";
import redisClient from "./redisClient";
import * as configStore from "./configStore";
import { allStationsCfg, AppError } from "./state";
import { dom } from "./dom";
import { IMeasurement } from "./measurement";
import { loadData, loadRainData, loadDailyET0, loadHeatingData } from "./db";
import { getForecast, getAstronomicalData } from "./forecast";
import * as settingsService from "./settings";
import { runRetention } from "./retention";
import { connectedClients, disconnectUserClients, publishLast } from "./mqttBroker";
import { IStation } from "../common/allStationsCfg";

const clientOAuth = new OAuth2Client(process.env.CLIENT_ID);

const DOM_PASSKEY = process.env.DOM_PASSKEY || (process.env.ENV !== "prod" ? "dev-dom-passkey" : undefined);
if (!DOM_PASSKEY) {
  throw new Error("DOM_PASSKEY environment variable is not set");
}

// Ingested samples may be at most this far in the future (device clock skew).
const FUTURE_SKEW_MS = 5 * 60 * 1000;

// Serializes the check-then-persist critical section of station provisioning
// within this process (single-writer assumption; config lives in Redis).
let addStationQueue: Promise<unknown> = Promise.resolve();
const router = express.Router();

interface IUser {
  id: string;
  given_name: string;
  family_name: string;
  email: string;
  createdAt: number;
  expiresAt: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: IUser | null;
    }
  }
}

const DOM_ACCESS_EMAIL = (process.env.DOM_ACCESS_EMAIL || "").trim().toLowerCase();

function isDomAccessEmail(email?: string | null): boolean {
  return (
    Boolean(DOM_ACCESS_EMAIL) &&
    Boolean(email) &&
    email!.trim().toLowerCase() === DOM_ACCESS_EMAIL
  );
}

async function checkAuth(
  req: Request,
  silent: boolean = false,
): Promise<IUser | null> {
  if (req.cookies.jwt) {
    const decoded = verifyToken(req.cookies.jwt);
    if (decoded != null && decoded.id != null) {
      const stored = await configStore.getUserById(decoded.id);
      if (stored != null) {
        return {
          id: stored.id,
          given_name: stored.given_name ?? "",
          family_name: stored.family_name ?? "",
          email: stored.email ?? "",
          createdAt: (decoded.iat ?? 0) * 1000,
          expiresAt: (decoded.exp ?? 0) * 1000,
        };
      }
    }
  }
  if (silent) {
    return null;
  }
  throw new AppError(401, "Auth issue");
}

type AccessLevel = "view" | "history" | "owner";

async function checkAccess(
  user: IUser | null,
  stationID: string,
  level: AccessLevel = "owner",
): Promise<void> {
  if (stationID !== "dom" && allStationsCfg.getStationByID(stationID) == null) {
    throw new AppError(400, "Invalid params");
  }
  if (user != null) {
    const admin = await configStore.getAdminId();
    if (admin != null && user.id === admin) {
      return;
    }
    const mys = allStationsCfg.getStationsByUser(user.id);
    if (mys != null && mys.has(stationID)) {
      return;
    }
    if (level !== "owner") {
      if (allStationsCfg.hasEmailAccess?.(stationID, user.email)) {
        return;
      }
      if (stationID === "dom" && isDomAccessEmail(user.email)) {
        return;
      }
    }
  }
  if (level === "view") {
    const publicStations = allStationsCfg.getPublicStations();
    if (publicStations != null && publicStations.has(stationID)) {
      return;
    }
  }
  throw new AppError(403, "Access issue");
}

type AsyncRouteHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => Promise<void>;

function catchAsync(fnc: AsyncRouteHandler): RequestHandler {
  return (req, res, next) => {
    fnc(req, res, next).catch(next);
  };
}

const authMiddleware: RequestHandler = catchAsync(async (req, res, next) => {
  const user = await checkAuth(req, true);
  req.user = user;
  next();
});

const requireAuthMiddleware: RequestHandler = catchAsync(async (req, res, next) => {
  const user = await checkAuth(req, false);
  req.user = user;
  next();
});

const requireAdmin: RequestHandler = catchAsync(async (req, _res, next) => {
  const user = await checkAuth(req);
  const admin = await configStore.getAdminId();
  if (user == null || admin == null || user.id !== admin) {
    throw new AppError(403, "Admins only");
  }
  req.user = user;
  next();
});

const accessMiddleware = (
  getStationID: (req: Request) => string | undefined,
  level: AccessLevel = "view",
): RequestHandler => catchAsync(async (req, res, next) => {
    const stationID = getStationID(req);
    if (!stationID) {
      throw new AppError(400, "Invalid params");
    }
    await checkAccess(req.user ?? null, stationID, level);
    next();
  });

function safeEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function safeJsonParse(raw: string | null): unknown {
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// SSE

interface SseClientMeta {
  user: IUser | null;
  isAdmin: boolean;
  lastWriteTime: number;
}

export const clients = new Map<number, Response>();
const clientMeta = new WeakMap<Response, SseClientMeta>();
const fallbackLastWrite = new WeakMap<Response, number>();
export const MAX_SSE_CONNECTIONS = 100;
let nextClientId = 1;

function canReceiveStationEvent(meta: SseClientMeta, stationID: string): boolean {
  if (meta.isAdmin) return true;
  if (allStationsCfg.getPublicStations()?.has(stationID)) return true;
  if (meta.user != null) {
    if (allStationsCfg.getStationsByUser(meta.user.id)?.has(stationID)) {
      return true;
    }
    if (allStationsCfg.hasEmailAccess?.(stationID, meta.user.email)) {
      return true;
    }
    if (stationID === "dom" && isDomAccessEmail(meta.user.email)) {
      return true;
    }
  }
  return false;
}

export const writeEvent = (data: string, type: "raw" | "ping" | "minute") => {
  const now = Date.now();
  for (const [id, res] of clients) {
    const meta = clientMeta.get(res);
    if (type === "ping") {
      const clientLastWrite = meta?.lastWriteTime ?? fallbackLastWrite.get(res) ?? 0;
      if (now - clientLastWrite < 20000) {
        continue;
      }
    } else if (meta && !canReceiveStationEvent(meta, data)) {
      continue;
    }
    try {
      if (!res.writable || res.destroyed) {
        console.info(`${id} SSE not writable, removing client`);
        clients.delete(id);
        try {
          res.end();
        } catch {}
        continue;
      }
      if (meta) {
        meta.lastWriteTime = now;
      } else {
        fallbackLastWrite.set(res, now);
      }
      const ok = res.write(`data: ${data}:${type}\n\n`, (err) => {
        if (err) {
          console.info(`${id} SSE write callback failed, removing client`);
          clients.delete(id);
          try {
            res.end();
          } catch {}
        }
      });
      if (!ok) {
        if (res.destroyed || !res.writable) {
          console.info(`${id} SSE write returned false and socket destroyed/not writable, removing client`);
          clients.delete(id);
          try {
            res.end();
          } catch {}
        }
      }
    } catch (err) {
      console.info(`${id} SSE write failed synchronously, removing client`, err);
      clients.delete(id);
      try {
        res.end();
      } catch {}
    }
  }
};

setInterval(() => writeEvent("-", "ping"), 25000).unref();

function eventHandler(req: Request, res: Response, meta: Omit<SseClientMeta, "lastWriteTime">) {
  if (clients.size >= MAX_SSE_CONNECTIONS) {
    const oldestId = clients.keys().next().value;
    if (oldestId !== undefined) {
      console.info(`Max SSE connections reached (${MAX_SSE_CONNECTIONS}). Evicting oldest client ${oldestId}`);
      const oldestRes = clients.get(oldestId);
      if (oldestRes) {
        try {
          oldestRes.write(`data: disconnected:max_connections\n\n`);
          oldestRes.end();
        } catch (e) {
          console.error(`Error ending evicted client ${oldestId}`, e);
        }
      }
      clients.delete(oldestId);
    }
  }

  res.writeHead(200, {
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "Content-Type": "text/event-stream",
  });
  res.flushHeaders();

  const clientId = nextClientId;
  nextClientId += 1;
  clientMeta.set(res, { ...meta, lastWriteTime: Date.now() });
  clients.set(clientId, res);
  console.info(`${clientId} Connection opened`);

  // Set socket idle timeout (e.g. 90 seconds)
  req.socket.setTimeout(90000);
  req.socket.on("timeout", () => {
    console.info(`${clientId} SSE connection idle timeout`);
    clients.delete(clientId);
    try {
      res.end();
    } catch {}
  });

  const cleanUp = () => {
    console.info(`${clientId} Connection closed/finished`);
    clients.delete(clientId);
  };

  req.on("close", cleanUp);
  res.on("close", cleanUp);
  res.on("finish", cleanUp);
  res.on("error", (err) => {
    console.warn(`${clientId} SSE response error`, err);
    cleanUp();
  });
}

router.get(
  "/events",
  authMiddleware,
  catchAsync(async (req: Request, res: Response) => {
    if (req.headers.accept === "text/event-stream") {
      const user = req.user ?? null;
      const admin = user != null ? await configStore.getAdminId() : null;
      const isAdmin = user != null && admin != null && user.id === admin;
      eventHandler(req, res, { user, isAdmin });
    } else {
      res.json({ message: "Ok" });
    }
  }),
);

// LAST DATA

router.get(
  "/api/getLastData/station/:stationID",
  authMiddleware,
  accessMiddleware((req) => req.params.stationID),
  catchAsync(async (req, res) => {
    const station = allStationsCfg.getStationByID(req.params.stationID);
    if (station != null) {
      const reply = await redisClient.get(station.measurement.getRedisLastDataKey());
      res.status(200).json(safeJsonParse(reply));
    } else {
      throw new AppError(400, "Invalid params");
    }
  }),
);

router.get(
  "/api/getLastData/dom",
  authMiddleware,
  accessMiddleware(() => "dom"),
  catchAsync(async (req, res) => {
    const reply = await redisClient.get(dom.getRedisLastDataKey());
    res.status(200).json(safeJsonParse(reply));
  }),
);

// TREND DATA

router.get(
  "/api/getTrendData/station/:stationID",
  authMiddleware,
  accessMiddleware((req) => req.params.stationID),
  catchAsync(async (req, res) => {
    const station = allStationsCfg.getStationByID(req.params.stationID);
    if (station != null) {
      const now = Date.now();
      const reply = await redisClient.zRangeByScore(
        station.measurement.getRedisTrendKey(),
        now - 3600000,
        now,
      );
      res
        .status(200)
        .json(
          reply.length > 0 ? station.measurement.transformTrendData(reply) : null,
        );
    } else {
      throw new AppError(400, "Invalid params");
    }
  }),
);

router.get(
  "/api/getTrendData/dom",
  authMiddleware,
  accessMiddleware(() => "dom"),
  catchAsync(async (req, res) => {
    const now = Date.now();
    const reply = await redisClient.zRangeByScore(
      dom.getRedisTrendKey(),
      now - 3600000,
      now,
    );
    res
      .status(200)
      .json(reply.length > 0 ? dom.transformTrendData(reply) : null);
  }),
);

// DAILY ET0 (grass watering hint)

router.get(
  "/api/getDailyET0/station/:stationID",
  authMiddleware,
  accessMiddleware((req) => req.params.stationID),
  catchAsync(async (req, res) => {
    const { stationID } = req.params;
    const station = allStationsCfg.getStationByID(stationID);
    if (station != null) {
      const cacheKey = `ET0_DAILY_CACHE_${stationID}`;
      const cached = await redisClient.get(cacheKey);
      if (cached != null) {
        try {
          res.status(200).json(JSON.parse(cached));
          return;
        } catch {
          // fall through on corrupt cache
        }
      }
      const data = await loadDailyET0(stationID, allStationsCfg);
      if (data != null) {
        await redisClient.set(cacheKey, JSON.stringify(data), { EX: 60 });
      }
      res.status(200).json(data);
    } else {
      throw new AppError(400, "Invalid params");
    }
  }),
);

// CFG & AUTH

router.post(
  "/api/logout",
  catchAsync(async (req, res) => {
    res
      .clearCookie("jwt", {
        secure: process.env.ENV !== "dev",
        httpOnly: true,
        sameSite: "lax",
      })
      .status(200)
      .json({});
  }),
);

router.post(
  "/api/googleLogin",
  catchAsync(async (req, res) => {
    const gtoken = req.body?.token;
    if (typeof gtoken !== "string" || gtoken.trim() === "") {
      throw new AppError(400, "Missing token");
    }
    let ticket;
    try {
      ticket = await clientOAuth.verifyIdToken({
        idToken: gtoken,
        audience: process.env.CLIENT_ID,
      });
    } catch {
      throw new AppError(401, "Invalid Google token");
    }
    const payload = ticket.getPayload();
    if (payload == null) {
      throw new AppError(401, "Invalid token payload");
    }
    if (!payload.email_verified) {
      throw new AppError(401, "Email not verified");
    }
    const { token, createdAt, expiresAt } = createToken(payload.sub);
    await configStore.upsertUser({
      id: payload.sub,
      given_name: payload.given_name ?? "",
      family_name: payload.family_name ?? "",
      email: payload.email ?? "",
    });
    res
      .cookie("jwt", token, {
        expires: new Date(expiresAt),
        secure: process.env.ENV !== "dev",
        httpOnly: true,
        sameSite: "lax",
      })
      .status(200)
      .json({
        id: payload.sub,
        given_name: payload.given_name,
        family_name: payload.family_name,
        email: payload.email ?? "",
        createdAt,
        expiresAt,
      } as IUser);
  }),
);

router.get(
  "/api/getUserProfile",
  authMiddleware,
  catchAsync(async (req, res) => {
    const user = req.user ?? null;
    if (user != null) {
      const admin = await configStore.getAdminId();
      // Boolean only: the raw admin account id must not leak to clients.
      res.status(200).json({ user, isAdmin: admin != null && user.id === admin });
    } else {
      res.status(200).json(null);
    }
  }),
);

router.get("/api/config", (_req: Request, res: Response) => {
  res.status(200).json({
    googleClientId:
      process.env.CLIENT_ID || process.env.REACT_APP_GOOGLE_CLIENT_ID || "",
  });
});

router.get(
  "/api/getAllStationsCfg",
  authMiddleware,
  catchAsync(async (req, res) => {
    const user = req.user ?? null;
    const result: Array<Partial<IStation>> = [];

    const rs = new Set<string>();
    const admin = user != null ? await configStore.getAdminId() : null;
    const isAdmin = user != null && admin != null && user.id === admin;

    if (isAdmin) {
      const allMap = allStationsCfg.getStations?.();
      if (allMap != null) {
        for (const sid of allMap.keys()) {
          rs.add(sid);
        }
      }
    }

    if (user != null) {
      const mys = allStationsCfg.getStationsByUser(user.id);
      if (mys != null) {
        for (const sid of mys) {
          rs.add(sid);
        }
      }
      const shared = allStationsCfg.getStationsSharedWithEmail?.(user.email);
      if (shared != null) {
        for (const sid of shared) {
          rs.add(sid);
        }
      }
    }

    const publicStationIDs = allStationsCfg.getPublicStations();
    if (publicStationIDs != null) {
      for (const sid of publicStationIDs) {
        rs.add(sid);
      }
    }

    if (
      user != null &&
      isDomAccessEmail(user.email) &&
      allStationsCfg.getStationByID("dom") != null
    ) {
      rs.add("dom");
    }

    for (const sid of rs) {
      const station = allStationsCfg.getStationByID(sid);
      if (station == null) continue;
      const isOwner = user != null && user.id === station.owner;
      const isShared =
        user != null &&
        (Boolean(allStationsCfg.hasEmailAccess?.(station.id, user.email)) ||
          (station.id === "dom" && isDomAccessEmail(user.email)));
      const canViewHistory = Boolean(isAdmin || isOwner || isShared);
      const item: Partial<IStation> = {
        id: station.id,
        lat: station.lat,
        lon: station.lon,
        place: station.place,
        type: station.type,
        public: station.public,
        canViewHistory,
      };
      if (isOwner || isAdmin) {
        item.owner = station.owner;
      }
      result.push(item);
    }

    if (!rs.has("dom") && user != null && isDomAccessEmail(user.email)) {
      result.push({
        id: "dom",
        lat: 0,
        lon: 0,
        type: StationType.Dom,
        place: "Dom",
        passkey: "",
        public: false,
        owner: user.id,
        canViewHistory: true,
      });
    }

    res.status(200).json(result);
  }),
);

// LOAD

router.get(
  "/api/loadData",
  authMiddleware,
  accessMiddleware((req) => req.query.stationID as string, "history"),
  catchAsync(async (req, res) => {
    if (
      req.query.stationID != null &&
      req.query.start != null &&
      req.query.end != null &&
      req.query.measurement != null
    ) {
      const start = new Date(req.query.start as string);
      const end = new Date(req.query.end as string);
      if (isNaN(start.getTime()) || isNaN(end.getTime())) {
        throw new AppError(400, "Invalid date params");
      }
      if (start >= end) {
        throw new AppError(400, "start must be before end");
      }
      const diffDays = (end.getTime() - start.getTime()) / 86_400_000;
      if (diffDays > 366) {
        throw new AppError(400, "Date range too large (max 366 days)");
      }
      const { measurement, stationID } = req.query as {
        measurement: string;
        stationID: string;
      };
      const data = await loadData(
        stationID,
        start,
        end,
        measurement,
        allStationsCfg,
      );
      res.status(200).json(data);
    } else {
      throw new AppError(400, "Invalid params");
    }
  }),
);

router.get(
  "/api/loadRainData/station/:stationID",
  authMiddleware,
  accessMiddleware((req) => req.params.stationID, "history"),
  catchAsync(async (req, res) => {
    const { stationID } = req.params;
    if (stationID === "dom") {
      throw new AppError(400, "Rain data not supported for dom");
    }
    const data = await loadRainData(stationID);
    res.status(200).json(data);
  }),
);

// HEATING & ELECTRICITY CONSUMPTION FOR DOM
router.get(
  "/api/loadHeatingData/dom",
  authMiddleware,
  accessMiddleware(() => "dom", "history"),
  catchAsync(async (req, res) => {
    const powers: Record<string, number> = {};
    const roomKeys = [
      "living_room",
      "guest_room",
      "entry_hall",
      "bath_down",
      "boys_room",
      "petra_room",
      "bed_room",
      "bath_up",
      "wardrobe",
      "hall_up",
    ] as const;
    for (const key of roomKeys) {
      if (typeof req.query[key] === "string") {
        const v = parseFloat(req.query[key] as string);
        if (!Number.isNaN(v)) powers[key] = v;
      }
    }

    const data = await loadHeatingData(powers);
    res.status(200).json(data);
  }),
);

// FORECAST

router.get(
  "/api/getForecast",
  catchAsync(async (req, res) => {
    if (req.query.lat != null && req.query.lon != null) {
      const lat = parseFloat(req.query.lat as string);
      const lon = parseFloat(req.query.lon as string);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < -90 ||
        lat > 90 ||
        lon < -180 ||
        lon > 180
      ) {
        throw new AppError(400, "Invalid lat/lon");
      }
      const data = await getForecast(String(lat), String(lon));
      res.status(200).json(data);
    } else {
      throw new AppError(400, "Invalid params");
    }
  }),
);

router.get(
  "/api/getAstronomicalData",
  catchAsync(async (req, res) => {
    if (
      req.query.lat != null &&
      req.query.lon != null &&
      req.query.date != null
    ) {
      const lat = parseFloat(req.query.lat as string);
      const lon = parseFloat(req.query.lon as string);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < -90 ||
        lat > 90 ||
        lon < -180 ||
        lon > 180
      ) {
        throw new AppError(400, "Invalid lat/lon");
      }
      const date = new Date(req.query.date as string);
      if (isNaN(date.getTime())) {
        throw new AppError(400, "Invalid date");
      }
      const data = await getAstronomicalData(String(lat), String(lon), date);
      res.status(200).json(data);
    } else {
      throw new AppError(400, "Invalid params");
    }
  }),
);

// SET DATA

async function setData(PASSKEY: string | null, id: string | null, data: any) {
  if (PASSKEY == null && id == null) {
    throw new AppError(400, "Invalid PASSKEY or ID");
  }
  let station: IStation | undefined;
  if (id != null) {
    station = allStationsCfg.getStationByID(id);
  } else if (PASSKEY != null) {
    station = allStationsCfg.getStationByPasskey(PASSKEY);
  }
  if (station == null) {
    throw new AppError(400, "Unknown PASSKEY or ID");
  }
  const { measurement } = station;
  const { date, decoded } = measurement.decodeData(data, station.place);
  const ts = date.getTime();
  if (Number.isNaN(ts)) {
    throw new AppError(400, "Invalid data timestamp");
  }
  const now = Date.now();
  const diff = now - ts;
  if (diff >= 3600000) {
    throw new AppError(400, `Old data ${date}`);
  }
  if (-diff > FUTURE_SKEW_MS) {
    throw new AppError(400, `Future data ${date}`);
  }
  await redisClient
    .multi()
    .set(measurement.getRedisLastDataKey(), JSON.stringify(decoded))
    .zAdd(measurement.getRedisRawDataKey(), {
      score: date.getTime(),
      value: JSON.stringify(decoded),
    })
    .exec();
  publishLast(station.id, decoded);
  writeEvent(station.id, "raw");
}

// ── Cloud bridge: auto-claim unknown devices and optional upstream relay ──

function sniffStationType(payload: Record<string, unknown>): StationType {
  const keys = new Set(Object.keys(payload));
  const metric = ["tempc", "tempinc", "windspeedkmh", "windgustkmh", "baromrelhpa",
    "baromabshpa", "rainratemm", "eventrainmm", "hourlyrainmm", "dailyrainmm",
    "weeklyrainmm", "monthlyrainmm", "totalrainmm"];
  if (metric.some((k) => keys.has(k))) return StationType.Ecowitt;
  return StationType.WU;
}

async function tryAutoClaim(identifier: string, req: Request): Promise<boolean> {
  const { bridge } = settingsService.getSettings();
  if (!bridge.autoClaim || !identifier) return false;
  if (identifier.length < 12 || identifier.length > 64) return false;

  const task = addStationQueue.then(async () => {
    if (allStationsCfg.getStationByPasskey(identifier) != null) {
      return true;
    }
    const day = new Date().toISOString().slice(0, 10);
    const ip = req.ip ?? "unknown";
    const capKey = `bridge:cap:${ip}:${day}`;
    const perIp = await redisClient.incr(capKey);
    if (perIp === 1) await redisClient.expire(capKey, 172_800);
    if (perIp > bridge.autoClaimMaxPerDay) return false;
    const currentTotal = Number((await redisClient.get("bridge:claimed:total")) ?? 0);
    if (currentTotal >= 50) return false;
    const total = await redisClient.incr("bridge:claimed:total");
    if (total > 50) {
      await redisClient.decr?.("bridge:claimed:total").catch(() => {});
      return false;
    }

    const id = crypto.randomBytes(4).toString("hex");
    const payload =
      req.method === "GET"
        ? (req.query as Record<string, unknown>)
        : ((req.body ?? {}) as Record<string, unknown>);
    try {
      await allStationsCfg.addStation({
        id,
        lat: 0,
        lon: 0,
        type: sniffStationType(payload),
        place: `Intercepted ${identifier.slice(0, 12)}`,
        passkey: identifier,
        public: false,
        owner: bridge.ownerId || (await configStore.getAdminId()) || "",
      });
    } catch (err) {
      await redisClient.decr?.("bridge:claimed:total").catch(() => {});
      throw err;
    }
    console.info("bridge: auto-claimed station", id, "for", identifier.slice(0, 8));
    return true;
  });
  addStationQueue = task.catch(() => {});
  return task;
}

function relayLater(url: string, init: RequestInit): void {
  fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) })
    .then(async (res) => {
      if (!res.ok) console.warn(`bridge: relay ${url} -> ${res.status}`);
    })
    .catch((err) =>
      console.warn(
        "bridge: relay failed:",
        err instanceof Error ? err.message : err,
      ),
    );
}

function relayUpstream(req: Request): void {
  const { bridge } = settingsService.getSettings();
  if (!bridge.forwardUpstream) return;
  if (req.path === "/weatherstation/updateweatherstation.php") {
    const query = new URLSearchParams(
      req.query as Record<string, string>,
    ).toString();
    relayLater(`${bridge.upstreamWuUrl}?${query}`, { method: "GET" });
    return;
  }
  const isJson = String(req.headers["content-type"] ?? "").includes("application/json");
  relayLater(bridge.upstreamEcowittUrl, {
    method: "POST",
    headers: {
      "Content-Type": isJson
        ? "application/json"
        : "application/x-www-form-urlencoded",
    },
    body: isJson ? JSON.stringify(req.body) : new URLSearchParams(req.body).toString(),
  });
}

router.get(
  "/weatherstation/updateweatherstation.php",
  catchAsync(async (req, res) => {
    const stationID = typeof req.query.ID === "string" ? req.query.ID : null;
    if (stationID != null && allStationsCfg.getStationByPasskey(stationID) == null) {
      await tryAutoClaim(stationID, req);
    }
    await setData(stationID, null, req.query);
    relayUpstream(req);
    res.sendStatus(200);
  }),
);

router.post(
  "/setData",
  catchAsync(async (req, res) => {
    const passkey = typeof req.body.PASSKEY === "string" ? req.body.PASSKEY : null;
    if (passkey != null && allStationsCfg.getStationByPasskey(passkey) == null) {
      await tryAutoClaim(passkey, req);
    }
    await setData(passkey, null, req.body);
    relayUpstream(req);
    res.sendStatus(200);
  }),
);

router.post(
  "/setData/:stationID",
  catchAsync(async (req, res) => {
    const station = allStationsCfg.getStationByID(req.params.stationID);
    if (station == null) {
      throw new AppError(400, "Unknown PASSKEY or ID");
    }
    // Transition: stations provisioned with the legacy "dummy" sentinel
    // (GoGen/WS View devices send their own hardware key) accept any value;
    // everything else requires an exact match.
    const provided =
      typeof req.body?.PASSKEY === "string"
        ? req.body.PASSKEY
        : req.headers["x-passkey"];
    if (
      station.passkey !== "dummy" &&
      (typeof provided !== "string" || !safeEqual(provided, station.passkey))
    ) {
      throw new AppError(401, "Unauthorized: Invalid passkey");
    }
    await setData(null, req.params.stationID, req.body);
    res.sendStatus(200);
  }),
);

router.post(
  "/data/report",
  catchAsync(async (req, res) => {
    const passkey = typeof req.body.PASSKEY === "string" ? req.body.PASSKEY : null;
    if (passkey != null && allStationsCfg.getStationByPasskey(passkey) == null) {
      await tryAutoClaim(passkey, req);
    }
    await setData(passkey, null, req.body);
    relayUpstream(req);
    res.sendStatus(200);
  }),
);

router.post(
  "/api/ingest/:stationID",
  catchAsync(async (req, res) => {
    const passkey = req.headers["x-passkey"] || req.body.PASSKEY;
    if (typeof passkey !== "string") {
      throw new AppError(401, "Invalid passkey header/param");
    }
    const station = allStationsCfg.getStationByID(req.params.stationID);
    if (station == null) {
      throw new AppError(400, "Unknown station ID");
    }
    if (!safeEqual(passkey, station.passkey)) {
      throw new AppError(401, "Unauthorized: Invalid passkey");
    }
    await setData(null, req.params.stationID, req.body);
    res.sendStatus(200);
  }),
);

router.post(
  "/setDomData",
  catchAsync(async (req, res) => {
    const passkey = req.query.PASSKEY || req.body.PASSKEY || req.headers["x-passkey"];
    if (typeof passkey !== "string" || !safeEqual(passkey, DOM_PASSKEY)) {
      throw new AppError(401, "Unauthorized: Invalid DOM_PASSKEY");
    }
    const data = req.body;
    const { date, decoded } = dom.decodeData(data, "Dom");
    const ts = date.getTime();
    if (Number.isNaN(ts)) {
      throw new AppError(400, "Invalid data timestamp");
    }
    const now = Date.now();
    const diff = now - ts;
    if (diff >= 3600000) {
      throw new AppError(400, `Old data ${date}`);
    }
    if (-diff > FUTURE_SKEW_MS) {
      throw new AppError(400, `Future data ${date}`);
    }
    await redisClient
      .multi()
      .set(dom.getRedisLastDataKey(), JSON.stringify(decoded))
      .zAdd(dom.getRedisRawDataKey(), {
        score: date.getTime(),
        value: JSON.stringify(decoded),
      })
      .exec();
  publishLast(dom.getStationID(), decoded);
    writeEvent(dom.getStationID(), "raw");
    res.sendStatus(200);
  }),
);

// add station
router.post(
  "/api/addStation",
  requireAuthMiddleware,
  catchAsync(async (req, res) => {
    if (
      req.body.lat != null &&
      req.body.lon != null &&
      req.body.place != null &&
      req.body.type != null
    ) {
      const user = req.user!;

      const { lat, lon, place, passkey, type } = req.body;

      if (
        type !== StationType.GoGenMe3900 &&
        type !== StationType.WU &&
        type !== StationType.Ecowitt &&
        type !== StationType.Json
      ) {
        throw new AppError(400, `Unknown station type ${type}`);
      }

      const latNum = parseFloat(lat);
      const lonNum = parseFloat(lon);
      if (
        !Number.isFinite(latNum) ||
        !Number.isFinite(lonNum) ||
        latNum < -90 ||
        latNum > 90 ||
        lonNum < -180 ||
        lonNum > 180
      ) {
        throw new AppError(400, "Invalid lat/lon values");
      }

      const trimPlace = String(place).trim();
      if (trimPlace === "") {
        throw new AppError(400, "Empty place name");
      }
      if (trimPlace.length > 100) {
        throw new AppError(400, "Place name too long");
      }

      const pk = typeof passkey === "string" ? passkey.trim() : "";
      if (pk.length < 12) {
        throw new AppError(400, "Passkey must be at least 12 characters");
      }
      if (pk === "dummy") {
        throw new AppError(400, "Passkey is reserved");
      }

      const owner = user.id;

      // Uniqueness / quota checks and persistence must not interleave with a
      // concurrent addStation in this process.
      const task = addStationQueue.then(async () => {
        const exists = allStationsCfg.getStationByPasskey(pk);
        if (exists) {
          throw new AppError(400, `Station with this passkey already exists`);
        }

        const userStations = allStationsCfg.getStationsByUser(owner);
        const count = userStations != null ? userStations.size : 0;
        if (count >= 3) {
          throw new AppError(400, `Max number of stations per user reached`);
        }

        const id = crypto.randomBytes(4).toString("hex");
        const isPublic =
          typeof req.body.public === "boolean" ? req.body.public : true;
        const station: Omit<IStation, "measurement"> = {
          id,
          lat: latNum,
          lon: lonNum,
          owner,
          passkey: pk,
          place: trimPlace,
          public: isPublic,
          type,
        };
        await allStationsCfg.addStation(station);
        console.info("ADD station", id);
        return id;
      });
      addStationQueue = task.catch(() => {});
      const id = await task;
      res.status(200).json({ id });
    } else {
      throw new AppError(400, "Invalid params");
    }
  }),
);

// ── Station & access management ──

function toManagedStation(
  station: IStation,
  usersMap: Map<string, configStore.StoredUser>,
) {
  return {
    id: station.id,
    place: station.place,
    type: station.type,
    lat: station.lat,
    lon: station.lon,
    public: station.public,
    owner: station.owner,
    ownerEmail: usersMap.get(station.owner)?.email ?? "",
    sharedWith: allStationsCfg.getStationAccessEmails?.(station.id) ?? [],
    canDelete: station.id !== "dom",
  };
}

router.get(
  "/api/stations/manage",
  requireAuthMiddleware,
  catchAsync(async (req, res) => {
    const user = req.user!;
    const [admin, usersMap] = await Promise.all([
      configStore.getAdminId(),
      configStore.getAllUsersMap(),
    ]);
    const isAdmin = admin != null && user.id === admin;

    const list: IStation[] = [];
    if (isAdmin) {
      const allMap = allStationsCfg.getStations?.();
      if (allMap != null) {
        for (const st of allMap.values()) {
          list.push(st);
        }
      }
    } else {
      const owned = allStationsCfg.getStationsByUser(user.id);
      if (owned != null) {
        for (const sid of owned) {
          const st = allStationsCfg.getStationByID(sid);
          if (st) list.push(st);
        }
      }
    }

    res.status(200).json(list.map((st) => toManagedStation(st, usersMap)));
  }),
);

router.patch(
  "/api/stations/:stationID",
  requireAuthMiddleware,
  accessMiddleware((req) => req.params.stationID, "owner"),
  catchAsync(async (req, res) => {
    const { stationID } = req.params;
    const body = req.body ?? {};
    const patch: {
      place?: string;
      public?: boolean;
      lat?: number;
      lon?: number;
    } = {};

    if (body.place !== undefined) {
      const trimmed = String(body.place).trim();
      if (!trimmed) throw new AppError(400, "Empty place name");
      if (trimmed.length > 100) throw new AppError(400, "Place name too long");
      patch.place = trimmed;
    }
    if (body.public !== undefined) {
      if (typeof body.public !== "boolean") {
        throw new AppError(400, "public must be boolean");
      }
      if (stationID === "dom" && body.public === true) {
        throw new AppError(400, "Cannot make dom station public");
      }
      patch.public = body.public;
    }
    if (body.lat !== undefined) {
      const latNum = parseFloat(body.lat);
      if (!Number.isFinite(latNum) || latNum < -90 || latNum > 90) {
        throw new AppError(400, "Invalid lat/lon values");
      }
      patch.lat = latNum;
    }
    if (body.lon !== undefined) {
      const lonNum = parseFloat(body.lon);
      if (!Number.isFinite(lonNum) || lonNum < -180 || lonNum > 180) {
        throw new AppError(400, "Invalid lat/lon values");
      }
      patch.lon = lonNum;
    }

    if (Object.keys(patch).length === 0) {
      throw new AppError(400, "No valid fields to update");
    }

    const updated = await allStationsCfg.updateStation(stationID, patch);
    if (!updated) {
      throw new AppError(404, "Station not found");
    }
    const usersMap = await configStore.getAllUsersMap();
    res.status(200).json(toManagedStation(updated, usersMap));
  }),
);

router.delete(
  "/api/stations/:stationID",
  requireAuthMiddleware,
  accessMiddleware((req) => req.params.stationID, "owner"),
  catchAsync(async (req, res) => {
    const { stationID } = req.params;
    if (stationID === "dom") {
      throw new AppError(400, "Cannot delete dom station");
    }
    const deleted = await allStationsCfg.deleteStation(stationID);
    if (!deleted) {
      throw new AppError(404, "Station not found");
    }
    res.status(200).json({ deleted: stationID });
  }),
);

router.post(
  "/api/stations/:stationID/access",
  requireAuthMiddleware,
  accessMiddleware((req) => req.params.stationID, "owner"),
  catchAsync(async (req, res) => {
    const { stationID } = req.params;
    const email = String(req.body?.email ?? "")
      .trim()
      .toLowerCase();
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AppError(400, "Invalid email address");
    }
    const current = allStationsCfg.getStationAccessEmails?.(stationID) ?? [];
    if (!current.includes(email) && current.length >= 50) {
      throw new AppError(400, "Max shared users per station reached");
    }
    const sharedWith = await allStationsCfg.grantAccess(
      stationID,
      email,
      req.user!.email,
    );
    res.status(200).json({ stationId: stationID, sharedWith });
  }),
);

router.delete(
  "/api/stations/:stationID/access",
  requireAuthMiddleware,
  accessMiddleware((req) => req.params.stationID, "owner"),
  catchAsync(async (req, res) => {
    const { stationID } = req.params;
    const email = String(req.body?.email ?? req.query?.email ?? "")
      .trim()
      .toLowerCase();
    if (!email) {
      throw new AppError(400, "Invalid email address");
    }
    const sharedWith = await allStationsCfg.revokeAccess(stationID, email);
    res.status(200).json({ stationId: stationID, sharedWith });
  }),
);

// ── Admin settings ──

router.get("/api/settings", requireAdmin, catchAsync(async (req, res) => {
  settingsService.assertInitialized();
  res.status(200).json({
    settings: settingsService.getSettings(),
    runtime: {
      mqttClients: connectedClients(),
      retentionLastRun: await redisClient.get("RETENTION_LAST_RUN"),
    },
  });
}));

router.put("/api/settings/:section", requireAdmin, catchAsync(async (req, res) => {
  settingsService.assertInitialized();
  const { section } = req.params;
  if (section !== "mqtt" && section !== "retention" && section !== "bridge") {
    throw new AppError(400, "Unknown settings section");
  }
  const updated = await settingsService.updateSection(
    section,
    req.body ?? {},
    req.user!.email,
  );
  res.status(200).json({ settings: updated });
}));

router.post("/api/settings/retention/run", requireAdmin, catchAsync(async (req, res) => {
  const report = await runRetention();
  await redisClient.set("RETENTION_LAST_RUN", report.finishedAt);
  res.status(200).json(report);
}));

// ── MQTT credentials (self-service) ──

function resolveBrokerHost(req: Request): string {
  const origin = process.env.CORS_ORIGIN;
  if (origin) {
    try {
      return new URL(origin).hostname;
    } catch {
      // fall through to req.hostname
    }
  }
  return req.hostname;
}

router.post("/api/mqtt/credentials", requireAuthMiddleware, catchAsync(async (req, res) => {
  settingsService.assertInitialized();
  const user = req.user!;
  const token = crypto.randomBytes(24).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  await configStore.setMqttCred(user.id, tokenHash, user.email);
  disconnectUserClients(user.id);
  res.status(200).json({
    username: user.id,
    password: token,
    brokerUrl: `wss://${resolveBrokerHost(req)}/mqtt`,
    discoveryPrefix: `methub/discovery/${user.id}/homeassistant`,
  });
}));

router.delete("/api/mqtt/credentials", requireAuthMiddleware, catchAsync(async (req, res) => {
  const user = req.user!;
  await configStore.deleteMqttCred(user.id);
  disconnectUserClients(user.id);
  res.status(200).json({});
}));

export default router;
