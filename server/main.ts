import http from "http";
import { AddressInfo } from "net";
import app from "./app";
import Aggregator from "./aggregator";
import { allStationsCfg } from "./state";
import { dom } from "./dom";
import redisClient from "./redisClient";
import { initSettings, shutdownSettings } from "./settings";
import { initConfigStore } from "./configStore";
import { initMqttBroker, shutdownMqttBroker } from "./mqttBroker";
import { ensureDomTableColumns } from "./db";
import { setRetentionTables } from "./retention";
import pool from "./pgPool";

let aggregator: Aggregator | null = null;

setRetentionTables(() => {
  const tables = new Set<string>(["station_dom"]);
  for (const m of allStationsCfg.getMeasurements()) {
    for (const t of m.getTables()) tables.add(t);
  }
  return tables;
});

const listenPort = parseInt(process.env.PORT || "", 10) || 8089;
const parsedHosts = (process.env.LISTEN_HOST || "0.0.0.0")
  .split(",")
  .map((h) => h.trim())
  .filter(Boolean);
const listenHosts = parsedHosts.length > 0 ? parsedHosts : ["0.0.0.0"];
const httpServers = listenHosts.map(() => http.createServer(app));

redisClient
  .connect()
  .then(() => initSettings())
  .then(() => initConfigStore())
  .then(() => ensureDomTableColumns())
  .then(() => allStationsCfg.readCfg())
  .then(async () => {
    const measurements = allStationsCfg.getMeasurements();
    if (allStationsCfg.getStationByID(dom.getStationID()) == null) {
      measurements.push(dom);
    }
    aggregator = new Aggregator(measurements);
    aggregator.start();
    await initMqttBroker(httpServers);
    await Promise.all(
      httpServers.map(
        (srv, idx) =>
          new Promise<void>((resolve, reject) => {
            srv.once("error", reject);
            srv.listen(listenPort, listenHosts[idx], () => {
              srv.off("error", reject);
              const addr = srv.address() as AddressInfo;
              console.log("Listening at ", addr);
              resolve();
            });
          }),
      ),
    );
  })
  .catch((err) => {
    console.error("Failed to start station services:", err);
    process.exit(1);
  });

async function gracefulShutdown(signal: string) {
  console.info(`Received ${signal}. Starting graceful shutdown...`);

  const listeningServers = httpServers.filter((s) => s.listening);
  if (listeningServers.length > 0) {
    await Promise.all(
      listeningServers.map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          }),
      ),
    );
    console.info("HTTP server closed.");
  }

  if (aggregator) {
    try {
      await aggregator.shutdown();
    } catch (err) {
      console.error("Error shutting down aggregator:", err);
    }
  }

  try {
    await shutdownMqttBroker();
    console.info("MQTT broker stopped.");
  } catch (err) {
    console.error("Error shutting down MQTT broker:", err);
  }

  try {
    await shutdownSettings();
    console.info("Settings watcher stopped.");
  } catch (err) {
    console.error("Error shutting down settings watcher:", err);
  }

  try {
    await redisClient.disconnect();
    console.info("Redis client disconnected.");
  } catch (err) {
    console.error("Error disconnecting Redis:", err);
  }

  try {
    await pool.end();
    console.info("PostgreSQL pool closed.");
  } catch (err) {
    console.error("Error closing PostgreSQL pool:", err);
  }

  console.info("Graceful shutdown finished. Exiting process.");
  process.exit(0);
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
