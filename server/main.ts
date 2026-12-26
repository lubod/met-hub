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

const httpServer = http.createServer(app);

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
    await initMqttBroker(httpServer);
    await new Promise<void>((resolve) => {
      httpServer.listen(8089, "0.0.0.0", () => {
        const addr = httpServer.address() as AddressInfo;
        console.log("Listening at ", addr);
        resolve();
      });
    });
  })
  .catch((err) => {
    console.error("Failed to start station services:", err);
    process.exit(1);
  });

async function gracefulShutdown(signal: string) {
  console.info(`Received ${signal}. Starting graceful shutdown...`);

  if (httpServer.listening) {
    await new Promise<void>((resolve) => {
      httpServer.close(() => {
        console.info("HTTP server closed.");
        resolve();
      });
    });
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
