import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Server, until } from "../harness";
import { send } from "../payloads";

// A sample travels: HTTP -> raw set in Redis -> minute aggregation -> toStore stream -> PostgreSQL.
// The aggregator works five seconds after every full minute, so this file waits for one.
let s: Server;
beforeAll(async () => { s = await Server.start({ store: true }); });
afterAll(async () => { await s?.stop(); });

const row = async (id: string, minute: Date) =>
  (await s.pool.query(`SELECT * FROM "station_${id}" WHERE timestamp = $1`, [minute])).rows[0];

describe("one tick of the aggregator", () => {
  const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 10 * 60_000);
  const at = (sec: number, min = 0) => new Date(minute.getTime() + min * 60_000 + sec * 1000);

  it("averages stations, keeps the first Dom sample, stores both and tells the browsers", async () => {
    const live = await s.sse("admin");
    await s.request(...send.gogen(at(5), { tempf: "31.1", humidity: "70", windspeedmph: "2", windgustmph: "5", winddir: "350", dailyrainin: "0.1" }));
    await s.request(...send.gogen(at(21), { tempf: "31.3", humidity: "71", windspeedmph: "4", windgustmph: "9", winddir: "20", dailyrainin: "0.2" }));
    await s.request(...send.gogen(at(37), { tempf: "", humidity: "71", windspeedmph: "0", windgustmph: "1", winddir: "180", dailyrainin: "" }));
    await s.request(...send.gogen(at(3, 1), { tempf: "50" }));
    await s.request(...send.ecowitt(at(10)));
    await s.request(...send.json(at(10)));
    await s.request(...send.dom(at(10)));
    await s.request(...send.dom(at(40), { tarif: { tarif: 2 } }));
    await s.redis.zAdd("station_gogen001-minute-data", { score: at(50).getTime(), value: "not json" });

    expect(await until(async () => (await row("gogen001", at(0, 1))) != null && (await row("dom", minute)) != null, 75_000, 250)).toBe(true);
    expect(await until(async () => (await row("ecowitt1", minute)) != null && (await row("json0001", minute)) != null, 3000)).toBe(true);

    expect(await row("gogen001", minute)).toEqual({
      timestamp: minute, temp: "-0.4", tempin: "23.4", humidity: "71", humidityin: "62", pressurerel: "1022.3", pressureabs: "997.0",
      winddir: "10", windspeed: "3.2", windgust: "14.5", rainrate: "0.0", solarradiation: "19.0", uv: "0", eventrain: "0.0", hourlyrain: "0.0",
      dailyrain: "5.1", weeklyrain: "5.1", monthlyrain: "5.1", feelslike: "-3.2", dewpt: "-5.1",
    });
    expect(await row("gogen001", at(0, 1))).toMatchObject({ temp: "10.0" });
    expect(await row("ecowitt1", minute)).toMatchObject({ temp: "-2.2", windgust: "20.2" });
    expect(await row("json0001", minute)).toMatchObject({ temp: "28.4", weeklyrain: null });
    expect(await row("dom", minute)).toMatchObject({ tarif: "1", living_room_air: "22.4", living_room_heat: true, bath_up_heat: false, hall_up_air: null });

    expect(await live.waitFor("gogen001:minute")).toBe(true);
    expect(await live.waitFor("dom:minute")).toBe(true);
    live.close();
    expect(await s.redis.zCard("station_gogen001-minute-data")).toBe(0);
    expect(await until(async () => (await s.redis.xLen("toStore")) === 0, 3000)).toBe(true);
    expect(await s.redis.xLen("toStore:DLQ")).toBe(0);

    const trend = (await s.get("/api/getTrendData/station/gogen001")).json;
    expect(trend.timestamp).toEqual([minute.toISOString(), at(0, 1).toISOString()]);
    expect(trend.temp).toEqual([-0.4, 10]);
    expect(trend.maxdailygust).toEqual([5.5, 5.5]);
    expect(Object.keys(trend)).toHaveLength(22);
    const domTrend = (await s.get("/api/getTrendData/dom", { as: "admin" })).json;
    expect(domTrend).toMatchObject({ timestamp: [minute.toISOString()], tarif: [1], living_room_heat: [true], hall_up_air: [null], rain: [false] });
    expect(Object.keys(domTrend)).toHaveLength(35);
  }, 100_000);
});
