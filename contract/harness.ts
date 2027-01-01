// Starts a real met-hub server (the Node or the Rust one) on its own database
// and lets the tests talk to it only from outside: HTTP, Redis, PostgreSQL.
//
// It needs a throw-away PostgreSQL and Redis:
//   PG_HOST, PG_PORT, PG_USER, PG_PASSWORD   (default 127.0.0.1:55432 postgres/postgres)
//   REDIS_URL                                (default redis://127.0.0.1:56379)
import { ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createClient } from "redis";

export type Kind = "node" | "rust";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUST_BIN = process.env.RUST_BIN || path.join(ROOT, "backend/target/debug/met-hub");
const PG = {
  host: process.env.PG_HOST || "127.0.0.1",
  port: Number(process.env.PG_PORT || 55432),
  user: process.env.PG_USER || "postgres",
  password: process.env.PG_PASSWORD || "postgres",
};
const REDIS_BASE = (process.env.REDIS_URL || "redis://127.0.0.1:56379").replace(/\/\d*$/, "");

export const JWT_SECRET = "contract-jwt-secret";
export const DOM_PASSKEY = "contract-dom-passkey";
export const CORS_ORIGIN = "https://www.example.test";
export const DOM_EMAIL = "dom@example.test";

export const USERS = {
  admin: { id: "u-admin", email: "admin@example.test", given: "Ada", family: "Min", admin: true },
  owner: { id: "u-owner", email: "owner@example.test", given: "Olga", family: "Wner", admin: false },
  other: { id: "u-other", email: "other@example.test", given: "Otto", family: "Ther", admin: false },
  viewer: { id: "u-viewer", email: "viewer@example.test", given: "Vera", family: "Iewer", admin: false },
  dom: { id: "u-dom", email: DOM_EMAIL, given: "Dom", family: "User", admin: false },
} as const;
export type UserKey = keyof typeof USERS;

export const STATIONS = [
  { id: "gogen001", type: "GoGen Me 3900", passkey: "GOGEN-PASSKEY-1", pub: true, owner: "u-owner", place: "GoGen garden" },
  { id: "garni001", type: "Garni 1025 Arcus", passkey: "GARNI-PASSKEY-1", pub: false, owner: "u-owner", place: "Garni roof" },
  { id: "wu000001", type: "Weather Underground", passkey: "WU-PASSKEY-0001", pub: false, owner: "u-other", place: "WU field" },
  { id: "ecowitt1", type: "Ecowitt", passkey: "ECOWITT-PASSKEY", pub: false, owner: "u-other", place: "Ecowitt yard" },
  { id: "json0001", type: "JSON", passkey: "JSON-PASSKEY-01", pub: false, owner: "u-other", place: "JSON balcony" },
  { id: "dummy001", type: "GoGen Me 3900", passkey: "dummy", pub: false, owner: "u-admin", place: "Legacy dummy" },
] as const;

export const TELEMETRY_COLUMNS = `"timestamp" timestamptz NOT NULL PRIMARY KEY,
  tempin numeric(4,1), humidityin numeric(3,0), pressurerel numeric(6,1), pressureabs numeric(6,1),
  temp numeric(4,1), humidity numeric(3,0), winddir numeric(3,0), windspeed numeric(4,1),
  windgust numeric(4,1), rainrate numeric(5,1), solarradiation numeric(6,1), uv numeric(2,0),
  eventrain numeric(5,1), hourlyrain numeric(5,1), dailyrain numeric(5,1), weeklyrain numeric(5,1),
  monthlyrain numeric(5,1), feelslike numeric(4,1), dewpt numeric(4,1)`;

function domSchema(): string {
  const sql = fs.readFileSync(path.join(ROOT, "pg-schema.sql"), "utf8");
  return sql.match(/CREATE TABLE public\.station_dom \([\s\S]*?\);/)![0];
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

function assembleHtml(dir: string, built?: string) {
  const html = path.join(dir, "html");
  if (built) {
    fs.cpSync(built, html, { recursive: true });
    return html;
  }
  fs.mkdirSync(path.join(html, "icons"), { recursive: true });
  fs.writeFileSync(path.join(html, "index.html"), "<!doctype html><title>contract</title>");
  fs.writeFileSync(path.join(html, "index.js"), "console.log('contract')");
  fs.writeFileSync(path.join(html, "sw.js"), "// sw");
  fs.writeFileSync(path.join(html, "robots.txt"), "User-agent: *\n");
  return html;
}

export interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: any;
}
export interface Req {
  method?: string;
  as?: UserKey;
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
  body?: string;
  ip?: string;
}

export function token(user: string, opts: { exp?: number; secret?: string; alg?: string } = {}): string {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: opts.alg ?? "HS256", typ: "JWT" })}.${b64({ id: user, exp: opts.exp ?? now + 3600, iat: now })}`;
  return `${body}.${crypto.createHmac("sha256", opts.secret ?? JWT_SECRET).update(body).digest("base64url")}`;
}

export class SseStream {
  lines: string[] = [];

  closed = false;

  constructor(private readonly req: http.ClientRequest, res: http.IncomingMessage) {
    res.setEncoding("utf8");
    res.on("data", (chunk: string) => {
      this.lines.push(...chunk.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)));
    });
    const done = () => { this.closed = true; };
    res.on("end", done); res.on("close", done); res.on("error", done);
  }

  async waitFor(line: string, ms = 5000): Promise<boolean> { return until(() => this.lines.includes(line), ms); }

  close() { this.req.destroy(); }
}

export async function until(check: () => boolean | Promise<boolean>, ms: number, step = 50): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => { setTimeout(r, step); });
  }
  return false;
}

let ipCounter = 0;

export class Server {
  output = "";

  procs: ChildProcess[] = [];

  private constructor(
    readonly kind: Kind,
    readonly port: number,
    readonly pool: pg.Pool,
    readonly redis: ReturnType<typeof createClient>,
    private readonly db: string,
    private readonly env: Record<string, string>,
    private readonly dir: string,
    private readonly ownsDb: boolean,
  ) {}

  static async start(opts: {
    kind?: Kind; env?: Record<string, string>; store?: boolean; web?: boolean; role?: string; port?: number;
    /** Runs next to this live server: the same PostgreSQL database, its own Redis database. */
    shadowOf?: Server;
    /** Folder of a built frontend. Without it the server has only a few stub files. */
    html?: string;
    seed?: (pool: pg.Pool) => Promise<void>;
  } = {}): Promise<Server> {
    const kind = opts.kind ?? ((process.env.CONTRACT_TARGET as Kind) || "node");
    const unique = `${process.pid}_${crypto.randomBytes(3).toString("hex")}`;
    const db = opts.shadowOf?.db ?? `contract_${kind}_${unique}`;
    if (!opts.shadowOf) {
      const admin = new pg.Client({ ...PG, database: "postgres" });
      await admin.connect();
      await admin.query(`CREATE DATABASE "${db}"`);
      await admin.end();
    }
    const pool = new pg.Pool({ ...PG, database: db, max: 4 });
    pool.on("error", () => {});

    // Logical Redis databases are claimed atomically so parallel files never share one.
    const claims = createClient({ url: `${REDIS_BASE}/0` });
    await claims.connect();
    let index = 0;
    for (let i = 1; i < 16 && index === 0; i += 1) {
      if (await claims.set(`contract:claim:${i}`, unique, { NX: true, EX: 240 })) index = i;
    }
    await claims.disconnect();
    if (index === 0) throw new Error("no free logical Redis database");
    const redisUrl = `${REDIS_BASE}/${index}`;
    const redis = createClient({ url: redisUrl });
    redis.on("error", () => {});
    await redis.connect();
    await redis.flushDb();

    if (!opts.shadowOf) await seedBase(pool);
    if (opts.seed) await opts.seed(pool);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contract-"));
    const html = assembleHtml(dir, opts.html);
    // The number of the Redis database belongs to this server only, a port picked at random may not.
    const port = opts.port ?? 21_000 + index;
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "", HOME: dir, TZ: "UTC",
      PG_HOST: PG.host, PG_PORT: String(PG.port), PG_USER: PG.user, PG_PASSWORD: PG.password, PG_DB: db,
      REDIS_URL: redisUrl, MY_JWT_SECRET: JWT_SECRET, CLIENT_ID: "contract-client-id",
      DOM_PASSKEY, CORS_ORIGIN, DOM_ACCESS_EMAIL: DOM_EMAIL, ENV: "prod",
      PORT: String(port), LISTEN_HOST: "127.0.0.1", HTML_DIR: html, ...(opts.shadowOf ? { SHADOW: "1" } : {}), ...opts.env,
    };
    const server = new Server(kind, port, pool, redis, db, env, dir, opts.shadowOf == null);
    if (kind === "node") {
      for (const f of ["main.js", "store.js"]) fs.copyFileSync(path.join(ROOT, "esdist/be", f), path.join(dir, f));
    }
    if (opts.web !== false) server.spawn(opts.role ?? "web");
    if (opts.web !== false) {
      // Its own words first: on a port that is taken a different server would answer.
      const up = await until(async () => /listening (at|on) /i.test(server.output) && (await server.get("/health").catch(() => null))?.status === 200, 20_000);
      if (!up) { const log = server.output; await server.stop(); throw new Error(`${kind} server did not start:\n${log}`); }
    }
    // After the web: on an empty database both processes of Node would create the same tables and one of them fails.
    if (opts.store) server.spawn("store");
    return server;
  }

  spawn(role: string, env: Record<string, string> = {}, args: string[] = []): ChildProcess {
    const [cmd, first] = this.kind === "node"
      ? [process.execPath, [path.join(this.dir, role === "store" ? "store.js" : "main.js")]]
      : [RUST_BIN, [role]];
    const proc = spawn(cmd as string, [...first, ...args], { env: { ...this.env, ...env }, cwd: this.dir });
    const collect = (d: Buffer) => { this.output = (this.output + d.toString()).slice(-200_000); };
    proc.stdout!.on("data", collect); proc.stderr!.on("data", collect);
    this.procs.push(proc);
    return proc;
  }

  async stopProcesses() {
    await Promise.all(this.procs.map((p) => new Promise<void>((resolve) => {
      if (p.exitCode != null || p.signalCode != null) { resolve(); return; }
      const kill = setTimeout(() => p.kill("SIGKILL"), 3000);
      p.once("exit", () => { clearTimeout(kill); resolve(); });
      p.kill("SIGTERM");
    })));
    this.procs = [];
  }

  async stop() {
    await this.stopProcesses();
    const index = new URL(this.env.REDIS_URL).pathname.slice(1);
    await this.redis.flushDb(); await this.redis.select(0);
    await this.redis.del(`contract:claim:${index}`); await this.redis.disconnect();
    await this.pool.end();
    if (this.ownsDb) {
      const admin = new pg.Client({ ...PG, database: "postgres" });
      await admin.connect();
      await admin.query(`DROP DATABASE IF EXISTS "${this.db}" WITH (FORCE)`);
      await admin.end();
    }
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  request(url: string, r: Req = {}): Promise<Res> {
    const headers: Record<string, string> = { ...r.headers };
    let payload = r.body;
    if (r.json !== undefined) { payload = JSON.stringify(r.json); headers["content-type"] ??= "application/json"; }
    if (r.form) { payload = new URLSearchParams(r.form).toString(); headers["content-type"] ??= "application/x-www-form-urlencoded"; }
    if (r.as) headers.cookie = `jwt=${token(USERS[r.as].id)}`;
    // A new client address for every request keeps the rate limiter out of unrelated tests.
    ipCounter += 1;
    headers["x-forwarded-for"] ??= r.ip ?? `10.${(process.pid >> 8) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
    if (payload !== undefined) headers["content-length"] = String(Buffer.byteLength(payload));
    return new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: this.port, path: url, method: r.method ?? (payload !== undefined ? "POST" : "GET"), headers, agent: false }, (res) => {
        let text = ""; res.setEncoding("utf8");
        res.on("data", (d) => { text += d; });
        res.on("end", () => {
          let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
          resolve({ status: res.statusCode!, headers: res.headers, text, json });
        });
      });
      req.on("error", reject);
      req.end(payload);
    });
  }

  get(url: string, r: Req = {}) { return this.request(url, { ...r, method: "GET" }); }

  sse(as?: UserKey): Promise<SseStream> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { accept: "text/event-stream" };
      if (as) headers.cookie = `jwt=${token(USERS[as].id)}`;
      const req = http.request({ host: "127.0.0.1", port: this.port, path: "/events", headers, agent: false }, (res) => resolve(new SseStream(req, res)));
      req.on("error", reject); req.end();
    });
  }

  async last(id: string): Promise<any> {
    const raw = await this.redis.get(id === "dom" ? "dom-last" : `station_${id}-last`);
    return raw == null ? null : JSON.parse(raw);
  }
}

export async function seedBase(pool: pg.Pool) {
  await pool.query(domSchema());
  await pool.query("ALTER TABLE public.station_dom ADD PRIMARY KEY (\"timestamp\")");
  await pool.query(`CREATE TABLE public.users (id text PRIMARY KEY, email text NOT NULL DEFAULT '', given_name text NOT NULL DEFAULT '',
    family_name text NOT NULL DEFAULT '', is_admin boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), last_login_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE public.stations (id text PRIMARY KEY, owner_id text NOT NULL DEFAULT '', place text NOT NULL, type text NOT NULL,
    lat double precision NOT NULL DEFAULT 0, lon double precision NOT NULL DEFAULT 0, passkey text NOT NULL DEFAULT '', is_public boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE public.station_access (station_id text NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE, email text NOT NULL,
    role text NOT NULL DEFAULT 'viewer', granted_by text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (station_id, email))`);
  for (const u of Object.values(USERS)) {
    await pool.query("INSERT INTO users (id, email, given_name, family_name, is_admin) VALUES ($1,$2,$3,$4,$5)", [u.id, u.email, u.given, u.family, u.admin]);
  }
  let i = 0;
  for (const s of STATIONS) {
    if (s.id === "gogen001") {
      // The oldest stations in production are views over tables from before the identifiers were quoted.
      await pool.query(`CREATE TABLE public.old_gogen (${TELEMETRY_COLUMNS})`);
      await pool.query(`CREATE VIEW public."station_${s.id}" AS SELECT * FROM public.old_gogen`);
    } else {
      await pool.query(`CREATE TABLE public."station_${s.id}" (${TELEMETRY_COLUMNS})`);
    }
    await pool.query(
      `INSERT INTO stations (id, owner_id, place, type, lat, lon, passkey, is_public, created_at) VALUES ($1,$2,$3,$4,48.15,17.11,$5,$6, now() + $7 * interval '1 second')`,
      [s.id, s.owner, s.place, s.type, s.passkey, s.pub, i - 100],
    );
    i += 1;
  }
  await pool.query("INSERT INTO station_access (station_id, email, granted_by) VALUES ('garni001', $1, 'seed')", [USERS.viewer.email]);
}

export const utc = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
