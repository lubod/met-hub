import { createClient, commandOptions } from "redis";
import {
  AllStationsCfg,
  IStation,
  STATIONS_CFG_CHANGED,
} from "../common/allStationsCfg";
import { StationType } from "../common/stationType";
import { dom } from "./dom";
import { store, ensureDomTableColumns } from "./db";
import { runRetention, setRetentionTables } from "./retention";
import { initSettings, getSettings, shutdownSettings } from "./settings";
import { initConfigStore } from "./configStore";
import redisClient from "./redisClient";
import pool from "./pgPool";

const TRANSIENT_DB_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "08000",
  "08001",
  "08003",
  "08006",
  "57P01",
  "57P02",
  "57P03",
  "53300",
]);

const TRANSIENT_DB_MESSAGE_RE =
  /Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error|cannot acquire connection/i;

export function isTransientDbError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown };
  if (typeof e.code === "string" && TRANSIENT_DB_CODES.has(e.code)) {
    return true;
  }
  if (typeof e.message === "string" && TRANSIENT_DB_MESSAGE_RE.test(e.message)) {
    return true;
  }
  return false;
}

const client = createClient({
  url: process.env.REDIS_URL ?? "redis://localhost:6379",
});

client.on("error", (err) => console.error("Store Redis Client Error", err));

let isShuttingDown = false;
let configSub: ReturnType<typeof client.duplicate> | null = null;

async function gracefulShutdown(signal: string) {
  console.info(`Store service received ${signal}. Starting graceful shutdown...`);
  isShuttingDown = true;
  if (configSub) {
    try {
      await configSub.disconnect();
      console.info("Store config watcher disconnected.");
    } catch (err) {
      console.error("Error closing Store config watcher:", err);
    }
    configSub = null;
  }
  try {
    await client.quit();
    console.info("Store Redis client disconnected.");
  } catch (err) {
    console.error("Error closing Store Redis client:", err);
  }

  try {
    await shutdownSettings();
    console.info("Store settings watcher stopped.");
  } catch (err) {
    console.error("Error shutting down store settings watcher:", err);
  }

  try {
    await redisClient.disconnect();
    console.info("Store shared Redis client disconnected.");
  } catch (err) {
    console.error("Error disconnecting shared Redis:", err);
  }

  try {
    await pool.end();
    console.info("Store PostgreSQL pool closed.");
  } catch (err) {
    console.error("Error closing Store PostgreSQL pool:", err);
  }

  console.info("Store graceful shutdown finished. Exiting process.");
  process.exit(0);
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

async function main(stations: Map<string, IStation>) {
  await client.connect();

  let currentId = "0"; // Start at lowest possible stream ID
  let retryDelay = 1000; // Start at 1s, cap at 60s

  while (!isShuttingDown) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const response = await client.xRead(
        commandOptions({ isolated: true }),
        [{ key: "toStore", id: currentId }],
        { COUNT: 100, BLOCK: 60000 },
      );

      retryDelay = 1000; // reset on success

      if (response) {
        const toDel: string[] = [];
        for (const res of response) {
          for (const msg of res.messages) {
            const station = stations.get(msg.message.id);
            if (station == null) {
              console.warn(
                "store: unknown station ID",
                msg.message.id,
                "– skipping",
              );
              toDel.push(msg.id);
              continue;
            }
            let parsed: Record<string, unknown> & { timestamp?: string | number | Date };
            try {
              parsed = JSON.parse(msg.message.m);
              if (!parsed || typeof parsed !== "object") {
                throw new Error("Invalid JSON payload");
              }
              parsed.timestamp = new Date(parsed.timestamp as string | number);
            } catch (parseErr) {
              console.error(
                `store: failed to parse message ${msg.id} for station ${msg.message?.id || "unknown"}:`,
                parseErr,
              );
              try {
                // eslint-disable-next-line no-await-in-loop
                await client.xAdd("toStore:DLQ", "*", {
                  originalId: msg.id,
                  m: msg.message?.m || "",
                  id: msg.message?.id || "",
                  error:
                    parseErr instanceof Error ? parseErr.message : String(parseErr),
                  failedAt: new Date().toISOString(),
                });
              } catch (dlqErr) {
                console.error("store: failed to write to DLQ:", dlqErr);
              }
              toDel.push(msg.id);
              currentId = msg.id;
              continue;
            }
            try {
              // eslint-disable-next-line no-await-in-loop
              await store(station.measurement, parsed as never);
            } catch (err) {
              if (isTransientDbError(err)) {
                if (toDel.length > 0) {
                  // eslint-disable-next-line no-await-in-loop
                  await client.xDel("toStore", toDel);
                }
                throw err;
              }
              console.error(
                `store: failed to process message ${msg.id} for station ${msg.message?.id || "unknown"}:`,
                err,
              );
              try {
                // eslint-disable-next-line no-await-in-loop
                await client.xAdd("toStore:DLQ", "*", {
                  originalId: msg.id,
                  m: msg.message?.m || "",
                  id: msg.message?.id || "",
                  error: err instanceof Error ? err.message : String(err),
                  failedAt: new Date().toISOString(),
                });
              } catch (dlqErr) {
                console.error("store: failed to write to DLQ:", dlqErr);
              }
            }
            toDel.push(msg.id);
            currentId = msg.id;
          }
        }

        if (toDel.length > 0) {
          // eslint-disable-next-line no-await-in-loop
          await client.xDel("toStore", toDel);
        }
      }
    } catch (err) {
      if (isShuttingDown) {
        break;
      }
      console.error(`store loop error (retry in ${retryDelay}ms):`, err);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, retryDelay));
      retryDelay = Math.min(retryDelay * 2, 60000); // exponential backoff, cap at 60s
    }
  }
}

const allStationsCfg = new AllStationsCfg();

// Retention runs inside the store process — it already owns PostgreSQL
// writes. Tables resolve lazily so hot-reloaded stations are included.
setRetentionTables(() => {
  const tables = new Set<string>(["station_dom"]);
  for (const m of allStationsCfg.getMeasurements()) {
    for (const t of m.getTables()) tables.add(t);
  }
  return tables;
});

let lastRetentionDay = "";

export async function retentionTick(): Promise<void> {
  if (isShuttingDown) return;
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const { enabled, hour } = getSettings().retention;
  if (!enabled) return; // off = no deletion, ever
  if (now.getUTCHours() !== hour || lastRetentionDay === today) return;
  try {
    const report = await runRetention();
    lastRetentionDay = today;
    try {
      await redisClient.set("RETENTION_LAST_RUN", report.finishedAt);
    } catch (err) {
      console.error("store: failed to record RETENTION_LAST_RUN:", err);
    }
    console.info("store: retention report:", JSON.stringify(report));
  } catch (err) {
    console.error("store: retention failed:", err);
  }
}

setInterval(() => {
    retentionTick();
  }, 10 * 60 * 1000).unref();


// Hot-reload station/access changes notified by the web process without restart.
async function startConfigWatcher() {
  // Pub/sub requires a dedicated connection; the main stream client cannot
  // enter subscriber mode while doing xRead.
  const sub = client.duplicate();
  configSub = sub;
  sub.on?.("error", (err) => console.error("store: Redis pub/sub error:", err));
  await sub.connect();
  await sub.subscribe(STATIONS_CFG_CHANGED, (msg) => {
    allStationsCfg.reloadFromNotification(msg).catch((err) => {
      console.error("store: reload failed:", msg, err);
    });
  });
}

redisClient
  .connect()
  .then(() => initConfigStore())
  .then(() => allStationsCfg.readCfg())
  .then(async () => {
    // Settings (retention window) are an enhancement: boot must survive a
    // settings-table failure and keep consuming the toStore stream.
    try {
      await initSettings();
    } catch (err) {
      console.error("store: settings init failed (defaults in use):", err);
    }
    try {
      await ensureDomTableColumns();
    } catch (err) {
      console.error("store: dom columns check failed:", err);
    }
    // Hot-reload is an enhancement: if pub/sub cannot start, the store must
    // still consume the toStore stream.
    try {
      await startConfigWatcher();
    } catch (err) {
      console.error(
        "store: config watcher failed to start (no hot-reload):",
        err,
      );
    }
    const stations = allStationsCfg.getStations();
    if (!stations.has(dom.getStationID())) {
      stations.set(dom.getStationID(), {
        id: dom.getStationID(),
        lat: 0,
        lon: 0,
        type: StationType.Dom,
        place: "Dom",
        passkey: "",
        measurement: dom,
        public: false,
        owner: "",
      });
    }
    return main(stations);
  })
  .catch((err) => {
    console.error("store: failed to start", err);
    process.exit(1);
  });
