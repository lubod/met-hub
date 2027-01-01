import { afterAll, beforeAll, expect, it } from "vitest";
import { Server, until } from "../harness";
import { send } from "../payloads";

let s: Server;
beforeAll(async () => { s = await Server.start(); });
afterAll(async () => { await s?.stop(); });

it("leaves the samples alone when another aggregator already took the minute", async () => {
  const next = (Math.floor(Date.now() / 60_000) + 1) * 60_000;
  for (const minute of [next, next + 60_000]) await s.redis.set(`aggregator:tick:${minute}`, "other");
  expect((await s.request(...send.gogen(new Date(next - 120_000)))).status).toBe(200);
  const refused = await until(() => /nother aggregator works on the same Redis/.test(s.output), 70_000, 200);
  expect(refused, `exit code ${s.procs[0]?.exitCode}, its output:\n${s.output.slice(-3000)}`).toBe(true);
  expect(await s.redis.zCard("station_gogen001-minute-data")).toBe(1);
  expect(await s.redis.xLen("toStore")).toBe(0);
}, 90_000);
