import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server, until } from "../harness";

let s: Server;
beforeAll(async () => { s = await Server.start({ store: true }); });
afterAll(async () => { await s?.stop(); });

const row = async (id: string, minute: Date) =>
  (await s.pool.query(`SELECT * FROM "station_${id}" WHERE timestamp = $1`, [minute])).rows[0];

describe("the store", () => {
  const push = (id: string, m: unknown) => s.redis.xAdd("toStore", "*", { id, m: typeof m === "string" ? m : JSON.stringify(m) });
  const ts = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 86_400_000);

  it("a minute stored twice is merged, newer values win", async () => {
    await push("gogen001", { timestamp: ts, temp: 1, humidity: 50, place: "x", totalrain: 5, maxdailygust: 9 });
    await push("gogen001", { timestamp: ts, temp: 2.25, uv: null });
    expect(await until(async () => (await row("gogen001", ts))?.temp === "2.3", 5000)).toBe(true);
    expect(await row("gogen001", ts)).toMatchObject({ humidity: "50", uv: null });
  });

  it("what cannot be stored ends in toStore:DLQ and the rest continues", async () => {
    await push("gogen001", "not json");
    await push("gogen001", { timestamp: ts, temp: 123456 });
    await push("gogen001", { timestamp: ts, unknown_column: 1 });
    await push("nobody", { timestamp: ts, temp: 1 });
    await push("gogen001", { timestamp: ts, temp: 3 });
    expect(await until(async () => (await row("gogen001", ts))?.temp === "3.0", 5000)).toBe(true);
    const dlq = await s.redis.xRange("toStore:DLQ", "-", "+");
    expect(dlq.map((x) => x.message.id)).toEqual(["gogen001", "gogen001", "gogen001"]);
    expect(Object.keys(dlq[0].message).sort()).toEqual(["error", "failedAt", "id", "m", "originalId"]);
    expect(await until(async () => (await s.redis.xLen("toStore")) === 0, 3000)).toBe(true);
  });

  it("learns about a new station without a restart", async () => {
    const r = await s.request("/api/addStation", { as: "viewer", json: { lat: 1, lon: 1, place: "Hot", passkey: "HOT-RELOAD-KEY-1", type: "JSON" } });
    await new Promise((res) => { setTimeout(res, 500); });
    await push(r.json.id, { timestamp: ts, temp: 4 });
    expect(await until(async () => (await row(r.json.id, ts))?.temp === "4.0", 5000)).toBe(true);
  });

  it("catches up after it was stopped", async () => {
    await s.stopProcesses();
    await push("gogen001", { timestamp: ts, temp: 7 });
    s.spawn("store");
    expect(await until(async () => (await row("gogen001", ts))?.temp === "7.0", 10_000)).toBe(true);
  });
});
