import pool from "./pgPool";
import redisClient from "./redisClient";
import { StationType } from "../common/stationType";

export interface StoredUser {
  id: string;
  email: string;
  given_name: string;
  family_name: string;
  isAdmin: boolean;
}

export interface StoredStation {
  id: string;
  owner: string;
  place: string;
  type: StationType;
  lat: number;
  lon: number;
  passkey: string;
  public: boolean;
}

export interface StationAccessEntry {
  stationId: string;
  email: string;
  role: string;
  grantedBy: string;
  createdAt: string;
}

let adminIdPromise: Promise<string | null> | null = null;
let adminCacheExpiry = 0;

export function clearAdminCache(): void {
  adminIdPromise = null;
  adminCacheExpiry = 0;
}

function mapUserRow(row: {
  id: string;
  email: string;
  given_name: string;
  family_name: string;
  is_admin: boolean;
}): StoredUser {
  return {
    id: row.id,
    email: row.email ?? "",
    given_name: row.given_name ?? "",
    family_name: row.family_name ?? "",
    isAdmin: Boolean(row.is_admin),
  };
}

function mapStationRow(row: {
  id: string;
  owner_id: string;
  place: string;
  type: string;
  lat: number;
  lon: number;
  passkey: string;
  is_public: boolean;
}): StoredStation {
  return {
    id: row.id,
    owner: row.owner_id ?? "",
    place: row.place,
    type: row.type as StationType,
    lat: Number(row.lat) || 0,
    lon: Number(row.lon) || 0,
    passkey: row.passkey ?? "",
    public: Boolean(row.is_public),
  };
}

async function runDdl(sql: string): Promise<void> {
  try {
    await pool.query(sql);
  } catch (err: unknown) {
    // Concurrent CREATE TABLE IF NOT EXISTS between met-hub and met-hub-store
    // can raise PostgreSQL unique_violation (23505) on pg_type_typname_nsp_index.
    const pgErr = err as { code?: string };
    if (pgErr?.code !== "23505") {
      throw err;
    }
  }
}

export async function ensureConfigTables(): Promise<void> {
  await runDdl(
    `CREATE TABLE IF NOT EXISTS public.users (
       id            text PRIMARY KEY,
       email         text NOT NULL DEFAULT '',
       given_name    text NOT NULL DEFAULT '',
       family_name   text NOT NULL DEFAULT '',
       is_admin      boolean NOT NULL DEFAULT false,
       created_at    timestamptz NOT NULL DEFAULT now(),
       last_login_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
  await runDdl(
    `CREATE INDEX IF NOT EXISTS users_email_lower_idx ON public.users (lower(email))`,
  );

  await runDdl(
    `CREATE TABLE IF NOT EXISTS public.stations (
       id         text PRIMARY KEY,
       owner_id   text NOT NULL DEFAULT '',
       place      text NOT NULL,
       type       text NOT NULL,
       lat        double precision NOT NULL DEFAULT 0,
       lon        double precision NOT NULL DEFAULT 0,
       passkey    text NOT NULL DEFAULT '',
       is_public  boolean NOT NULL DEFAULT false,
       created_at timestamptz NOT NULL DEFAULT now(),
       updated_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
  await runDdl(
    `CREATE INDEX IF NOT EXISTS stations_passkey_idx ON public.stations (passkey)`,
  );

  await runDdl(
    `CREATE TABLE IF NOT EXISTS public.station_access (
       station_id text NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
       email      text NOT NULL,
       role       text NOT NULL DEFAULT 'viewer',
       granted_by text NOT NULL DEFAULT '',
       created_at timestamptz NOT NULL DEFAULT now(),
       PRIMARY KEY (station_id, email)
     )`,
  );
  await runDdl(
    `CREATE INDEX IF NOT EXISTS station_access_email_idx ON public.station_access (email)`,
  );

  await runDdl(
    `CREATE TABLE IF NOT EXISTS public.mqtt_credentials (
       user_id    text PRIMARY KEY,
       token_hash text NOT NULL,
       email      text NOT NULL DEFAULT '',
       created_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
}

export async function migrateFromRedisIfNeeded(): Promise<void> {
  const userCountRes = await pool.query(
    "SELECT count(*)::int AS cnt FROM public.users",
  );
  if ((userCountRes.rows[0]?.cnt ?? 0) === 0) {
    const rawUsers = await redisClient.hGetAll("USERS");
    const adminId = rawUsers.admin ?? null;
    await Promise.all(
      Object.entries(rawUsers).map(async ([uid, raw]) => {
        if (uid === "admin") return;
        let parsed: {
          email?: string;
          given_name?: string;
          family_name?: string;
        } | null = null;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          console.error(
            "configStore: failed to parse Redis user entry, skipping:",
            uid,
            err,
          );
          return;
        }
        if (!parsed || typeof parsed !== "object") return;
        await pool.query(
          `INSERT INTO public.users (id, email, given_name, family_name, is_admin)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (id) DO NOTHING`,
          [
            uid,
            String(parsed.email ?? ""),
            String(parsed.given_name ?? ""),
            String(parsed.family_name ?? ""),
            uid === adminId,
          ],
        );
      }),
    );
  }

  const stationCountRes = await pool.query(
    "SELECT count(*)::int AS cnt FROM public.stations",
  );
  if ((stationCountRes.rows[0]?.cnt ?? 0) === 0) {
    const rawStations = await redisClient.hGetAll("ALL_STATIONS_CFG");
    await Promise.all(
      Object.entries(rawStations).map(async ([key, raw]) => {
        let parsed: Partial<StoredStation> | null = null;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          console.error(
            "configStore: failed to parse Redis station entry, skipping:",
            key,
            err,
          );
          return;
        }
        if (!parsed || !parsed.id || !parsed.type) return;
        await pool.query(
          `INSERT INTO public.stations (id, owner_id, place, type, lat, lon, passkey, is_public)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (id) DO NOTHING`,
          [
            String(parsed.id),
            String(parsed.owner ?? ""),
            String(parsed.place ?? parsed.id),
            String(parsed.type),
            Number(parsed.lat) || 0,
            Number(parsed.lon) || 0,
            String(parsed.passkey ?? ""),
            Boolean(parsed.public),
          ],
        );
      }),
    );
  }

  const rawDomEmail = process.env.DOM_ACCESS_EMAIL?.trim().toLowerCase();
  if (rawDomEmail) {
    const domRes = await pool.query(
      "SELECT owner_id FROM public.stations WHERE id = 'dom'",
    );
    if (domRes.rows.length > 0) {
      const ownerId = String(domRes.rows[0].owner_id ?? "");
      let ownerMatches = false;
      if (ownerId) {
        const ownerRes = await pool.query(
          "SELECT email FROM public.users WHERE id = $1",
          [ownerId],
        );
        const ownerEmail = String(ownerRes.rows[0]?.email ?? "")
          .trim()
          .toLowerCase();
        ownerMatches = ownerEmail === rawDomEmail;
      }
      if (!ownerMatches) {
        await pool.query(
          `INSERT INTO public.station_access (station_id, email, role, granted_by)
           VALUES ('dom', $1, 'viewer', 'migration')
           ON CONFLICT (station_id, email) DO NOTHING`,
          [rawDomEmail],
        );
      }
    }
  }

  const mqttCountRes = await pool.query(
    "SELECT count(*)::int AS cnt FROM public.mqtt_credentials",
  );
  if ((mqttCountRes.rows[0]?.cnt ?? 0) === 0) {
    const rawCreds = await redisClient.hGetAll("MQTT_CREDS");
    const rawInfo = await redisClient.hGetAll("MQTT_CREDS_INFO");
    await Promise.all(
      Object.entries(rawCreds).map(async ([uid, tokenHash]) => {
        let email = "";
        let createdAt = new Date();
        if (rawInfo[uid]) {
          try {
            const parsed = JSON.parse(rawInfo[uid]) as {
              email?: string;
              created?: number;
            };
            if (parsed.email) email = String(parsed.email);
            if (
              typeof parsed.created === "number" &&
              Number.isFinite(parsed.created)
            ) {
              createdAt = new Date(parsed.created);
            }
          } catch {}
        }
        await pool.query(
          `INSERT INTO public.mqtt_credentials (user_id, token_hash, email, created_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id) DO NOTHING`,
          [uid, tokenHash, email, createdAt],
        );
      }),
    );
  }
}

export async function initConfigStore(): Promise<void> {
  await ensureConfigTables();
  await migrateFromRedisIfNeeded();
}

// ── Users CRUD ──

export async function getUserById(id: string): Promise<StoredUser | null> {
  const res = await pool.query(
    "SELECT id, email, given_name, family_name, is_admin FROM public.users WHERE id = $1",
    [id],
  );
  if (res.rows.length === 0) return null;
  return mapUserRow(res.rows[0]);
}

function queryAdminId(): Promise<string | null> {
  return pool
    .query(
      "SELECT id FROM public.users WHERE is_admin = true ORDER BY created_at ASC, id ASC LIMIT 1",
    )
    .then((res) => (res.rows[0]?.id ? String(res.rows[0].id) : null));
}

export function getAdminId(): Promise<string | null> {
  if (process.env.NODE_ENV === "test") {
    return queryAdminId();
  }
  const now = Date.now();
  if (adminIdPromise !== null && now < adminCacheExpiry) {
    return adminIdPromise;
  }
  adminCacheExpiry = now + 60_000;
  adminIdPromise = queryAdminId()
    .then((val) => {
      if (val == null) adminCacheExpiry = now + 5_000;
      return val;
    })
    .catch((err) => {
      clearAdminCache();
      throw err;
    });
  return adminIdPromise;
}

export async function upsertUser(u: {
  id: string;
  email: string;
  given_name: string;
  family_name: string;
}): Promise<StoredUser> {
  const res = await pool.query(
    `INSERT INTO public.users (id, email, given_name, family_name)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET
       email = EXCLUDED.email,
       given_name = EXCLUDED.given_name,
       family_name = EXCLUDED.family_name,
       last_login_at = now()
     RETURNING id, email, given_name, family_name, is_admin`,
    [u.id, u.email, u.given_name, u.family_name],
  );
  return mapUserRow(res.rows[0]);
}

export async function getAllUsersMap(): Promise<Map<string, StoredUser>> {
  const res = await pool.query(
    "SELECT id, email, given_name, family_name, is_admin FROM public.users",
  );
  const out = new Map<string, StoredUser>();
  for (const row of res.rows) {
    const user = mapUserRow(row);
    out.set(user.id, user);
  }
  return out;
}

// ── Stations CRUD ──

export async function listStations(): Promise<StoredStation[]> {
  const res = await pool.query(
    `SELECT id, owner_id, place, type, lat, lon, passkey, is_public
     FROM public.stations
     ORDER BY created_at ASC, id ASC`,
  );
  return res.rows.map(mapStationRow);
}

export async function getStationRow(id: string): Promise<StoredStation | null> {
  const res = await pool.query(
    `SELECT id, owner_id, place, type, lat, lon, passkey, is_public
     FROM public.stations
     WHERE id = $1`,
    [id],
  );
  if (res.rows.length === 0) return null;
  return mapStationRow(res.rows[0]);
}

export async function insertStation(station: StoredStation): Promise<void> {
  await pool.query(
    `INSERT INTO public.stations (id, owner_id, place, type, lat, lon, passkey, is_public)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      station.id,
      station.owner,
      station.place,
      station.type,
      station.lat,
      station.lon,
      station.passkey,
      station.public,
    ],
  );
}

export async function updateStation(
  id: string,
  patch: { place?: string; public?: boolean; lat?: number; lon?: number },
): Promise<StoredStation | null> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  let idx = 1;

  if (patch.place !== undefined) {
    sets.push(`place = $${idx}`);
    vals.push(patch.place);
    idx += 1;
  }
  if (patch.public !== undefined) {
    sets.push(`is_public = $${idx}`);
    vals.push(patch.public);
    idx += 1;
  }
  if (patch.lat !== undefined) {
    sets.push(`lat = $${idx}`);
    vals.push(patch.lat);
    idx += 1;
  }
  if (patch.lon !== undefined) {
    sets.push(`lon = $${idx}`);
    vals.push(patch.lon);
    idx += 1;
  }
  if (sets.length === 0) {
    return getStationRow(id);
  }
  sets.push("updated_at = now()");
  vals.push(id);

  const res = await pool.query(
    `UPDATE public.stations
     SET ${sets.join(", ")}
     WHERE id = $${idx}
     RETURNING id, owner_id, place, type, lat, lon, passkey, is_public`,
    vals,
  );
  if (res.rows.length === 0) return null;
  return mapStationRow(res.rows[0]);
}

export async function deleteStation(id: string): Promise<boolean> {
  const res = await pool.query("DELETE FROM public.stations WHERE id = $1", [
    id,
  ]);
  return (res.rowCount ?? 0) > 0;
}

// ── Station Access CRUD ──

export async function listAllStationAccess(): Promise<
  Map<string, Set<string>>
> {
  const res = await pool.query(
    "SELECT station_id, email FROM public.station_access ORDER BY email ASC",
  );
  const map = new Map<string, Set<string>>();
  for (const row of res.rows) {
    const sid = String(row.station_id);
    const email = String(row.email).trim().toLowerCase();
    let set = map.get(sid);
    if (!set) {
      set = new Set<string>();
      map.set(sid, set);
    }
    set.add(email);
  }
  return map;
}

export async function listStationAccess(
  stationId: string,
): Promise<StationAccessEntry[]> {
  const res = await pool.query(
    `SELECT station_id, email, role, granted_by, created_at
     FROM public.station_access
     WHERE station_id = $1
     ORDER BY email ASC`,
    [stationId],
  );
  return res.rows.map((row) => ({
    stationId: String(row.station_id),
    email: String(row.email).trim().toLowerCase(),
    role: String(row.role),
    grantedBy: String(row.granted_by),
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  }));
}

export async function grantStationAccess(
  stationId: string,
  email: string,
  grantedBy: string,
  role: string = "viewer",
): Promise<void> {
  const normalized = email.trim().toLowerCase();
  await pool.query(
    `INSERT INTO public.station_access (station_id, email, role, granted_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (station_id, email) DO UPDATE SET
       role = EXCLUDED.role,
       granted_by = EXCLUDED.granted_by`,
    [stationId, normalized, role, grantedBy],
  );
}

export async function revokeStationAccess(
  stationId: string,
  email: string,
): Promise<boolean> {
  const normalized = email.trim().toLowerCase();
  const res = await pool.query(
    "DELETE FROM public.station_access WHERE station_id = $1 AND email = $2",
    [stationId, normalized],
  );
  return (res.rowCount ?? 0) > 0;
}

// ── MQTT Credentials CRUD ──

export async function getMqttCredHash(userId: string): Promise<string | null> {
  const res = await pool.query(
    "SELECT token_hash FROM public.mqtt_credentials WHERE user_id = $1",
    [userId],
  );
  if (res.rows.length === 0) return null;
  return String(res.rows[0].token_hash);
}

export async function setMqttCred(
  userId: string,
  tokenHash: string,
  email: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO public.mqtt_credentials (user_id, token_hash, email)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET
       token_hash = EXCLUDED.token_hash,
       email = EXCLUDED.email,
       created_at = now()`,
    [userId, tokenHash, email],
  );
}

export async function deleteMqttCred(userId: string): Promise<void> {
  await pool.query(
    "DELETE FROM public.mqtt_credentials WHERE user_id = $1",
    [userId],
  );
}
