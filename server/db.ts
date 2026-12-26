import { AllStationsCfg } from "../common/allStationsCfg";
import { IDomDataRaw, IDomHeatingStats } from "../common/domModel";
import { IStationData } from "../common/stationModel";
import { dom } from "./dom";
import { IMeasurement } from "./measurement";
import pool from "./pgPool";
import {
  getDayOfYear,
  calculateHargreavesET0,
  calculatePenmanMonteithInstantaneousET0,
  round,
  DEFAULT_LAT,
} from "../common/units";

const pad2 = (n: number) => String(n).padStart(2, "0");

function dayKey(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function clampDt(dt: number): number {
  if (dt <= 0) return 1 / 288;
  if (dt > 1 / 24) return 1 / 24;
  return dt;
}

/**
 * Computes per-sample ET0 contribution (mm) and rain increment (mm) from raw
 * station rows. ET0 uses Penman-Monteith (falling back to Hargreaves when
 * solar/wind data is sparse), integrated over the time gap between samples.
 * Rain is derived as the delta of the cumulative `dailyrain` counter, which
 * resets at local midnight (negative deltas from counter resets are treated as
 * a new day). `rawRows` must be ordered by timestamp ASC.
 */
export function computeET0Series(
  rawRows: any[],
  lat: number,
): { et0: number[]; rain: number[] } {
  const n = rawRows.length;
  const et0 = new Array<number>(n).fill(0);
  const rain = new Array<number>(n).fill(0);

  // --- rain increments (cumulative dailyrain counter -> per-sample delta) ---
  let prevRain: number | null = null;
  let prevDay: string | null = null;
  for (let i = 0; i < n; i += 1) {
    const row = rawRows[i];
    const cur = row.dailyrain != null ? Number(row.dailyrain) : null;
    const key = dayKey(new Date(row.timestamp));
    if (cur != null) {
      let inc: number;
      if (prevRain == null || key !== prevDay || cur < prevRain) {
        inc = Math.max(0, cur);
      } else {
        inc = Math.max(0, cur - prevRain);
      }
      rain[i] = inc;
      prevRain = cur;
      prevDay = key;
    }
  }

  // --- ET0, grouped by local day (Hargreaves requires a full day's Tmax/Tmin) ---
  const dayGroups = new Map<string, number[]>();
  for (let i = 0; i < n; i += 1) {
    const key = dayKey(new Date(rawRows[i].timestamp));
    let list = dayGroups.get(key);
    if (!list) {
      list = [];
      dayGroups.set(key, list);
    }
    list.push(i);
  }

  for (const idxs of dayGroups.values()) {
    let validSolarWindCount = 0;
    const temps: number[] = [];
    for (const idx of idxs) {
      const row = rawRows[idx];
      const temp = row.temp != null ? Number(row.temp) : null;
      const solar = row.solarradiation != null ? Number(row.solarradiation) : null;
      const wind = row.windspeed != null ? Number(row.windspeed) : null;
      if (temp != null) temps.push(temp);
      if (solar != null && wind != null) validSolarWindCount += 1;
    }

    const dayOfYear = getDayOfYear(new Date(rawRows[idxs[0]].timestamp));

    if (validSolarWindCount < 5) {
      if (temps.length >= 2) {
        const tmax = Math.max(...temps);
        const tmin = Math.min(...temps);
        const dailyET0 = calculateHargreavesET0(tmin, tmax, lat, dayOfYear);

        let totalDt = 0;
        const dts: number[] = [];
        for (let k = 0; k < idxs.length; k += 1) {
          const idxCurr = idxs[k];
          const idxPrev = k > 0 ? idxs[k - 1] : idxs[k] > 0 ? idxs[k] - 1 : idxCurr;
          const dt = clampDt(
            (new Date(rawRows[idxCurr].timestamp).getTime()
              - new Date(rawRows[idxPrev].timestamp).getTime()) / 86400000,
          );
          dts.push(dt);
          totalDt += dt;
        }
        for (let k = 0; k < idxs.length; k += 1) {
          const share = totalDt > 0 ? dts[k] / totalDt : 1 / idxs.length;
          et0[idxs[k]] = dailyET0 * share;
        }
      }
    } else {
      for (let k = 0; k < idxs.length; k += 1) {
        const idxCurr = idxs[k];
        const idxPrev = k > 0 ? idxs[k - 1] : idxs[k] > 0 ? idxs[k] - 1 : idxCurr;
        const dt = clampDt(
          (new Date(rawRows[idxCurr].timestamp).getTime()
            - new Date(rawRows[idxPrev].timestamp).getTime()) / 86400000,
        );

        const row = rawRows[idxCurr];
        const temp = row.temp != null ? Number(row.temp) : null;
        const humidity = row.humidity != null ? Number(row.humidity) : null;
        const wind = row.windspeed != null ? Number(row.windspeed) : null;
        const solar = row.solarradiation != null ? Number(row.solarradiation) : null;
        const pressure = row.pressurerel != null
          ? Number(row.pressurerel)
          : row.pressureabs != null ? Number(row.pressureabs) : null;

        const sampleDayOfYear = getDayOfYear(new Date(row.timestamp));
        const et0Rate = calculatePenmanMonteithInstantaneousET0(
          temp,
          humidity,
          wind,
          solar,
          pressure,
          lat,
          sampleDayOfYear,
        );
        if (et0Rate != null) {
          et0[idxCurr] = et0Rate * dt;
        }
      }
    }
  }

  return { et0, rain };
}

function getMeasurement(
  stationID: string,
  allStationsCfg: AllStationsCfg,
): IMeasurement | null {
  if (stationID === "dom") {
    return dom;
  }
  const station = allStationsCfg.getStationByID(stationID);
  return station?.measurement ?? null;
}

// Validate that the requested table and columns are known for the given station
function checkInput(
  stationID: string,
  column: string,
  extraColumn: string,
  allStationsCfg: AllStationsCfg,
): boolean {
  const meas = getMeasurement(stationID, allStationsCfg);
  if (meas == null) return false;
  const sensors = meas.getSensors();
  const columns = sensors.map((s) => s.col);
  if (!columns.includes(column)) return false;
  if (extraColumn !== "" && !columns.includes(extraColumn)) return false;
  return true;
}

export async function loadData(
  stationID: string,
  start: Date,
  end: Date,
  measurement: string,
  allStationsCfg: AllStationsCfg,
) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(stationID) || stationID.length > 64) {
    throw new Error(`Invalid stationID: ${stationID}`);
  }
  if (!/^[a-z0-9_:]+$/i.test(measurement) || measurement.length > 64) {
    throw new Error(`Invalid measurement: ${measurement}`);
  }
  const diffMinutes = (end.getTime() - start.getTime()) / 1000 / 60;
  const interval = Math.ceil(diffMinutes / 500.0);
  const timestampStart = `${start.toISOString().slice(0, 19).replace("T", " ")}+00`;
  const timestampEnd = `${end.toISOString().slice(0, 19).replace("T", " ")}+00`;
  const client = await pool.connect();
  try {
    if (!measurement || measurement.startsWith(":")) {
      console.error("Invalid measurement format", measurement);
      return null;
    }
    const dbd = measurement.split(":");
    const column = dbd[0];
    const extraColumn = dbd.length >= 2 ? dbd[1] : "";

    if (!/^[a-z0-9_]+$/i.test(column) || column.length > 64) {
      throw new Error(`Invalid column: ${column}`);
    }
    if (extraColumn !== "" && (!/^[a-z0-9_]+$/i.test(extraColumn) || extraColumn.length > 64)) {
      throw new Error(`Invalid extraColumn: ${extraColumn}`);
    }

    if (!checkInput(stationID, column, extraColumn, allStationsCfg)) {
      console.error("Wrong input", stationID, column, extraColumn);
      return null;
    }

    const table = `station_${stationID}`;

    if (column === "et0") {
      const station = allStationsCfg.getStationByID(stationID);
      const lat = station ? station.lat : DEFAULT_LAT;

      const resRaw = await client.query(
        `SELECT timestamp, temp, humidity, windspeed, solarradiation, pressurerel, pressureabs, dailyrain
         FROM "${table}"
         WHERE timestamp >= $1 AND timestamp < $2
         ORDER BY timestamp ASC`,
        [timestampStart, timestampEnd],
      );

      const rawRows = resRaw.rows;
      const intervalMs = interval * 60 * 1000;
      const buckets: Array<{ timestamp: number; et0Sum: number; rainSum: number; count: number }> = [];
      let tBucket = start.getTime();
      while (tBucket < end.getTime()) {
        buckets.push({
          timestamp: tBucket,
          et0Sum: 0,
          rainSum: 0,
          count: 0,
        });
        tBucket += intervalMs;
      }

      const { et0: et0PerRow, rain: rainPerRow } = computeET0Series(rawRows, lat);

      rawRows.forEach((row: any, idx: number) => {
        const tRow = new Date(row.timestamp).getTime();
        const bucketIdx = Math.floor((tRow - start.getTime()) / intervalMs);
        if (bucketIdx >= 0 && bucketIdx < buckets.length) {
          buckets[bucketIdx].et0Sum += et0PerRow[idx];
          buckets[bucketIdx].rainSum += rainPerRow[idx];
          buckets[bucketIdx].count += 1;
        }
      });

      let statsMin: number | null = null;
      let statsMax: number | null = null;
      let statsSum = 0;
      let statsRain = 0;
      let validBuckets = 0;

      buckets.forEach((b) => {
        const et0Sum = Number(b.et0Sum.toFixed(2));
        statsRain += b.rainSum;
        if (b.count > 0) {
          if (statsMin === null || et0Sum < statsMin) statsMin = et0Sum;
          if (statsMax === null || et0Sum > statsMax) statsMax = et0Sum;
          statsSum += et0Sum;
          validBuckets += 1;
        }
      });

      const statsAvg = validBuckets > 0 ? statsSum / validBuckets : 0;

      const responseData = buckets.map((b, i) => {
        const et0Sum = Number(b.et0Sum.toFixed(2));
        return {
          grp: i + 1,
          timestamp: b.timestamp,
          min: et0Sum,
          max: et0Sum,
          rain: Number(b.rainSum.toFixed(1)),
        };
      });

      return {
        stats: {
          min: statsMin ?? 0,
          max: statsMax ?? 0,
          avg: Number(statsAvg.toFixed(2)),
          sum: Number(statsSum.toFixed(1)),
          rain: Number(statsRain.toFixed(1)),
          first: responseData[0]?.min ?? 0,
          last: responseData[responseData.length - 1]?.min ?? 0,
        },
        data: responseData,
      };
    }

    const isBoolCol = (col: string) =>
      (stationID === "dom" && col === "rain") ||
      col.endsWith("_heat") ||
      col.endsWith("_off") ||
      col.endsWith("_low");

    const colExpr = isBoolCol(column) ? `("${column}"::int)` : `"${column}"`;
    const extraInnerSelect = extraColumn !== "" ? `, s."${extraColumn}"` : "";
    const extraOuterSelect =
      extraColumn !== ""
        ? isBoolCol(extraColumn)
          ? `, max(("${extraColumn}"::int)) AS "${extraColumn}"`
          : `, round(avg("${extraColumn}")::numeric, 1)::float AS "${extraColumn}"`
        : "";

    const [resData, resStats] = await Promise.all([
      client.query(
        `WITH intervals AS (
          SELECT gs AS start, gs + $1::text::interval AS end, ROW_NUMBER() OVER () AS grp
          FROM generate_series ($2::timestamptz, $3::timestamptz, $1::text::interval) gs
        ), create_grp AS (
          SELECT i.grp, i.start, i.end, s."${column}"${extraInnerSelect}, s.timestamp
          FROM "${table}" s
          RIGHT JOIN intervals i
            ON s.timestamp >= i.start AND s.timestamp < i.end
            AND s.timestamp >= $2::timestamptz AND s.timestamp < ($3::timestamptz + $1::text::interval)
        )
        SELECT grp, EXTRACT(EPOCH FROM start) * 1000 AS timestamp, min(${colExpr}) AS min, max(${colExpr}) AS max${extraOuterSelect}
        FROM create_grp
        GROUP BY grp, start
        ORDER BY grp`,
        [`${interval} minutes`, timestampStart, timestampEnd],
      ),
      client.query(
        `SELECT
           min(${colExpr}) AS min,
           max(${colExpr}) AS max,
           avg(${colExpr}) AS avg,
           (SELECT ${colExpr} FROM "${table}" WHERE timestamp >= $1 AND timestamp < $2 AND ${colExpr} IS NOT NULL ORDER BY timestamp ASC  LIMIT 1) AS first,
           (SELECT ${colExpr} FROM "${table}" WHERE timestamp >= $1 AND timestamp < $2 AND ${colExpr} IS NOT NULL ORDER BY timestamp DESC LIMIT 1) AS last
         FROM "${table}"
         WHERE timestamp >= $1 AND timestamp < $2`,
        [timestampStart, timestampEnd],
      ),
    ]);

    const statsRow = resStats.rows[0];
    return {
      stats: {
        min: statsRow?.min ?? null,
        max: statsRow?.max ?? null,
        avg: statsRow?.avg ?? null,
        first: statsRow?.first ?? null,
        last: statsRow?.last ?? null,
      },
      data: resData.rows,
    };
  } catch (e: any) {
    // 42P01: table missing; 42703: legacy table lacking ET0 input columns —
    // both mean "no computable data", not a server error.
    if (e?.code === "42P01" || e?.code === "42703") {
      return {
        stats: { min: null, max: null, avg: null, first: null, last: null },
        data: [],
      };
    }
    console.error(e);
    throw e;
  } finally {
    client.release();
  }
}

export async function loadDailyET0(
  stationID: string,
  allStationsCfg: AllStationsCfg,
): Promise<{ et0: number; rain: number } | null> {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(stationID) || stationID.length > 64) {
    throw new Error(`Invalid stationID: ${stationID}`);
  }
  const station = allStationsCfg.getStationByID(stationID);
  if (station == null) return null;
  const {lat} = station;

  const end = new Date();
  const start = new Date(end.getTime() - 24 * 3600000);
  const timestampStart = `${start.toISOString().slice(0, 19).replace("T", " ")}+00`;
  const timestampEnd = `${end.toISOString().slice(0, 19).replace("T", " ")}+00`;

  const client = await pool.connect();
  try {
    const table = `station_${stationID}`;
    const resRaw = await client.query(
      `SELECT timestamp, temp, humidity, windspeed, solarradiation, pressurerel, pressureabs, dailyrain
       FROM "${table}"
       WHERE timestamp >= $1 AND timestamp < $2
       ORDER BY timestamp ASC`,
      [timestampStart, timestampEnd],
    );

    const { et0, rain } = computeET0Series(resRaw.rows, lat);
    const et0Sum = et0.reduce((acc, v) => acc + v, 0);
    const rainSum = rain.reduce((acc, v) => acc + v, 0);
    return { et0: round(et0Sum, 1), rain: round(rainSum, 1) };
  } catch (e: any) {
    if (e?.code === "42P01" || e?.code === "42703") {
      return { et0: 0, rain: 0 };
    }
    console.error(e);
    throw e;
  } finally {
    client.release();
  }
}

export async function loadRainData(stationID: string) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(stationID) || stationID.length > 64) {
    throw new Error(`Invalid stationID: ${stationID}`);
  }
  const client = await pool.connect();
  try {
    // Single query using conditional aggregation replaces 8 separate queries
    const table = `station_${stationID}`;
    const queryText = `
      WITH hour_coef AS (
        SELECT
          DATE_TRUNC('hour', timestamp) AS hour,
          max(hourlyrain) / NULLIF(sum(rainrate), 0) AS coef
        FROM "${table}"
        WHERE timestamp > current_timestamp - '4 weeks'::interval
        GROUP BY DATE_TRUNC('hour', timestamp)
      ),
      minuterain AS (
        SELECT s.timestamp, s.rainrate * h.coef AS rain
        FROM "${table}" s
        JOIN hour_coef h ON DATE_TRUNC('hour', s.timestamp) = h.hour
        WHERE s.rainrate > 0
          AND s.timestamp > current_timestamp - '4 weeks'::interval
      )
      SELECT
        coalesce(SUM(CASE WHEN timestamp > current_timestamp - '1 hour'::interval    THEN rain END), 0) AS "1hour",
        coalesce(SUM(CASE WHEN timestamp > current_timestamp - '3 hours'::interval   THEN rain END), 0) AS "3hour",
        coalesce(SUM(CASE WHEN timestamp > current_timestamp - '6 hours'::interval   THEN rain END), 0) AS "6hour",
        coalesce(SUM(CASE WHEN timestamp > current_timestamp - '12 hours'::interval  THEN rain END), 0) AS "12hour",
        coalesce(SUM(CASE WHEN timestamp > current_timestamp - '1 day'::interval     THEN rain END), 0) AS "1day",
        coalesce(SUM(CASE WHEN timestamp > current_timestamp - '3 days'::interval    THEN rain END), 0) AS "3day",
        coalesce(SUM(CASE WHEN timestamp > current_timestamp - '1 week'::interval    THEN rain END), 0) AS "1week",
        coalesce(SUM(rain), 0)                                                                          AS "4week"
      FROM minuterain`;

    const r = await client.query(queryText);
    if (r.rows.length === 0) return [];

    const row = r.rows[0];
    return [
      { interval: "1hour", sum: row["1hour"] },
      { interval: "3hour", sum: row["3hour"] },
      { interval: "6hour", sum: row["6hour"] },
      { interval: "12hour", sum: row["12hour"] },
      { interval: "1day", sum: row["1day"] },
      { interval: "3day", sum: row["3day"] },
      { interval: "1week", sum: row["1week"] },
      { interval: "4week", sum: row["4week"] },
    ];
  } catch (e: any) {
    // 42P01: table missing (station not provisioned yet);
    // 42703: legacy table lacking rain columns — treat as no data.
    if (e?.code === "42P01" || e?.code === "42703") {
      return [
        { interval: "1hour", sum: 0 },
        { interval: "3hour", sum: 0 },
        { interval: "6hour", sum: 0 },
        { interval: "12hour", sum: 0 },
        { interval: "1day", sum: 0 },
        { interval: "3day", sum: 0 },
        { interval: "1week", sum: 0 },
        { interval: "4week", sum: 0 },
      ];
    }
    console.error(e);
    throw e;
  } finally {
    client.release();
  }
}

export async function loadHeatingData(
  customPowers?: Record<string, number>,
): Promise<IDomHeatingStats | null> {
  const defaultPowers: Record<string, number> = {
    living_room: 2.254,
    guest_room: 0.665,
    entry_hall: 0.329,
    bath_down: 0.506,
    boys_room: 0.984,
    petra_room: 0.672,
    bed_room: 0.577,
    bath_up: 0.541,
    wardrobe: 0.132,
    hall_up: 0.247,
  };
  const powers = { ...defaultPowers, ...customPowers };

  const emptyStats = (): IDomHeatingStats => {
    const buildInterval = () => ({
      totalKWh: 0,
      totalRuntimeMinutes: 0,
      rooms: {
        living_room: { runtimeMinutes: 0, kwh: 0, powerKw: powers.living_room },
        guest_room: { runtimeMinutes: 0, kwh: 0, powerKw: powers.guest_room },
        entry_hall: { runtimeMinutes: 0, kwh: 0, powerKw: powers.entry_hall },
        bath_down: { runtimeMinutes: 0, kwh: 0, powerKw: powers.bath_down },
        boys_room: { runtimeMinutes: 0, kwh: 0, powerKw: powers.boys_room },
        petra_room: { runtimeMinutes: 0, kwh: 0, powerKw: powers.petra_room },
        bed_room: { runtimeMinutes: 0, kwh: 0, powerKw: powers.bed_room },
        bath_up: { runtimeMinutes: 0, kwh: 0, powerKw: powers.bath_up },
        wardrobe: { runtimeMinutes: 0, kwh: 0, powerKw: powers.wardrobe },
        hall_up: { runtimeMinutes: 0, kwh: 0, powerKw: powers.hall_up },
      },
    });
    return {
      today: buildInterval(),
      yesterday: buildInterval(),
      last24h: buildInterval(),
      last7d: buildInterval(),
      last30d: buildInterval(),
    };
  };

  const client = await pool.connect();
  try {
    const table = "station_dom";
    const todayStart = "date_trunc('day', NOW() AT TIME ZONE 'Europe/Bratislava') AT TIME ZONE 'Europe/Bratislava'";
    const yesterdayStart = "(date_trunc('day', NOW() AT TIME ZONE 'Europe/Bratislava') - INTERVAL '1 day') AT TIME ZONE 'Europe/Bratislava'";
    const buildQuery = (includeSecondary: boolean) => `
      SELECT
        -- Today
        COUNT(*) FILTER (WHERE timestamp >= ${todayStart} AND living_room_heat = true) AS living_today,
        COUNT(*) FILTER (WHERE timestamp >= ${todayStart} AND guest_room_heat = true) AS guest_today,
        COUNT(*) FILTER (WHERE timestamp >= ${todayStart} AND bed_room_heat = true) AS bed_today,
        COUNT(*) FILTER (WHERE timestamp >= ${todayStart} AND boys_room_heat = true) AS boys_today,
        COUNT(*) FILTER (WHERE timestamp >= ${todayStart} AND petra_room_heat = true) AS petra_today
        ${
          includeSecondary
            ? `,
        COUNT(*) FILTER (WHERE timestamp >= ${todayStart} AND entry_hall_heat = true) AS entry_today,
        COUNT(*) FILTER (WHERE timestamp >= ${todayStart} AND bath_down_heat = true) AS bath_down_today,
        COUNT(*) FILTER (WHERE timestamp >= ${todayStart} AND bath_up_heat = true) AS bath_up_today,
        COUNT(*) FILTER (WHERE timestamp >= ${todayStart} AND wardrobe_heat = true) AS wardrobe_today,
        COUNT(*) FILTER (WHERE timestamp >= ${todayStart} AND hall_up_heat = true) AS hall_up_today`
            : ""
        },

        -- Yesterday
        COUNT(*) FILTER (WHERE timestamp >= ${yesterdayStart} AND timestamp < ${todayStart} AND living_room_heat = true) AS living_yesterday,
        COUNT(*) FILTER (WHERE timestamp >= ${yesterdayStart} AND timestamp < ${todayStart} AND guest_room_heat = true) AS guest_yesterday,
        COUNT(*) FILTER (WHERE timestamp >= ${yesterdayStart} AND timestamp < ${todayStart} AND bed_room_heat = true) AS bed_yesterday,
        COUNT(*) FILTER (WHERE timestamp >= ${yesterdayStart} AND timestamp < ${todayStart} AND boys_room_heat = true) AS boys_yesterday,
        COUNT(*) FILTER (WHERE timestamp >= ${yesterdayStart} AND timestamp < ${todayStart} AND petra_room_heat = true) AS petra_yesterday
        ${
          includeSecondary
            ? `,
        COUNT(*) FILTER (WHERE timestamp >= ${yesterdayStart} AND timestamp < ${todayStart} AND entry_hall_heat = true) AS entry_yesterday,
        COUNT(*) FILTER (WHERE timestamp >= ${yesterdayStart} AND timestamp < ${todayStart} AND bath_down_heat = true) AS bath_down_yesterday,
        COUNT(*) FILTER (WHERE timestamp >= ${yesterdayStart} AND timestamp < ${todayStart} AND bath_up_heat = true) AS bath_up_yesterday,
        COUNT(*) FILTER (WHERE timestamp >= ${yesterdayStart} AND timestamp < ${todayStart} AND wardrobe_heat = true) AS wardrobe_yesterday,
        COUNT(*) FILTER (WHERE timestamp >= ${yesterdayStart} AND timestamp < ${todayStart} AND hall_up_heat = true) AS hall_up_yesterday`
            : ""
        },

        -- Last 24 Hours
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours' AND living_room_heat = true) AS living_24h,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours' AND guest_room_heat = true) AS guest_24h,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours' AND bed_room_heat = true) AS bed_24h,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours' AND boys_room_heat = true) AS boys_24h,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours' AND petra_room_heat = true) AS petra_24h
        ${
          includeSecondary
            ? `,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours' AND entry_hall_heat = true) AS entry_24h,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours' AND bath_down_heat = true) AS bath_down_24h,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours' AND bath_up_heat = true) AS bath_up_24h,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours' AND wardrobe_heat = true) AS wardrobe_24h,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '24 hours' AND hall_up_heat = true) AS hall_up_24h`
            : ""
        },

        -- Last 7 Days
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '7 days' AND living_room_heat = true) AS living_7d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '7 days' AND guest_room_heat = true) AS guest_7d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '7 days' AND bed_room_heat = true) AS bed_7d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '7 days' AND boys_room_heat = true) AS boys_7d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '7 days' AND petra_room_heat = true) AS petra_7d
        ${
          includeSecondary
            ? `,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '7 days' AND entry_hall_heat = true) AS entry_7d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '7 days' AND bath_down_heat = true) AS bath_down_7d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '7 days' AND bath_up_heat = true) AS bath_up_7d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '7 days' AND wardrobe_heat = true) AS wardrobe_7d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '7 days' AND hall_up_heat = true) AS hall_up_7d`
            : ""
        },

        -- Last 30 Days
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '30 days' AND living_room_heat = true) AS living_30d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '30 days' AND guest_room_heat = true) AS guest_30d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '30 days' AND bed_room_heat = true) AS bed_30d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '30 days' AND boys_room_heat = true) AS boys_30d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '30 days' AND petra_room_heat = true) AS petra_30d
        ${
          includeSecondary
            ? `,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '30 days' AND entry_hall_heat = true) AS entry_30d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '30 days' AND bath_down_heat = true) AS bath_down_30d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '30 days' AND bath_up_heat = true) AS bath_up_30d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '30 days' AND wardrobe_heat = true) AS wardrobe_30d,
        COUNT(*) FILTER (WHERE timestamp >= NOW() - INTERVAL '30 days' AND hall_up_heat = true) AS hall_up_30d`
            : ""
        }
      FROM "${table}"
      WHERE timestamp >= NOW() - INTERVAL '30 days'`;

    let r;
    let hasSecondary = true;
    try {
      r = await client.query(buildQuery(true));
    } catch (queryErr: any) {
      if (queryErr?.code === "42703") {
        hasSecondary = false;
        r = await client.query(buildQuery(false));
      } else {
        throw queryErr;
      }
    }

    if (r.rows.length === 0) return emptyStats();

    const row = r.rows[0];

    const parseInterval = (suffix: string) => {
      const roomKeys = [
        "living_room",
        "guest_room",
        "bed_room",
        "boys_room",
        "petra_room",
        ...(hasSecondary
          ? (["entry_hall", "bath_down", "bath_up", "wardrobe", "hall_up"] as const)
          : []),
      ] as const;

      const roomPrefixes: Record<string, string> = {
        living_room: "living",
        guest_room: "guest",
        bed_room: "bed",
        boys_room: "boys",
        petra_room: "petra",
        entry_hall: "entry",
        bath_down: "bath_down",
        bath_up: "bath_up",
        wardrobe: "wardrobe",
        hall_up: "hall_up",
      };

      const roomsResult: Record<string, { runtimeMinutes: number; kwh: number; powerKw: number }> = {};
      let totalKWh = 0;
      let totalRuntimeMinutes = 0;

      for (const k of roomKeys) {
        const col = `${roomPrefixes[k]}_${suffix}`;
        const count = parseInt(row[col] ?? "0", 10);
        // Each sample in station_dom represents a 1-minute aggregation bucket
        const runtimeMinutes = count;
        const pKw = powers[k as keyof typeof powers] ?? 1.0;
        const kwh = Math.round((runtimeMinutes / 60) * pKw * 1000) / 1000;
        roomsResult[k] = { runtimeMinutes, kwh, powerKw: pKw };
        totalKWh += kwh;
        totalRuntimeMinutes += runtimeMinutes;
      }

      return {
        totalKWh: Math.round(totalKWh * 100) / 100,
        totalRuntimeMinutes,
        rooms: roomsResult,
      };
    };

    return {
      today: parseInterval("today"),
      yesterday: parseInterval("yesterday"),
      last24h: parseInterval("24h"),
      last7d: parseInterval("7d"),
      last30d: parseInterval("30d"),
    };
  } catch (e: any) {
    if (e?.code === "42P01" || e?.code === "42703") {
      return emptyStats();
    }
    console.error("loadHeatingData error:", e);
    return emptyStats();
  } finally {
    client.release();
  }
}

export async function ensureDomTableColumns(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`
      ALTER TABLE public.station_dom
        ADD COLUMN IF NOT EXISTS entry_hall_air numeric(4,1),
        ADD COLUMN IF NOT EXISTS entry_hall_floor numeric(4,1),
        ADD COLUMN IF NOT EXISTS entry_hall_reqall numeric(4,1),
        ADD COLUMN IF NOT EXISTS entry_hall_heat boolean,
        ADD COLUMN IF NOT EXISTS entry_hall_off boolean,
        ADD COLUMN IF NOT EXISTS entry_hall_low boolean,
        ADD COLUMN IF NOT EXISTS bath_down_air numeric(4,1),
        ADD COLUMN IF NOT EXISTS bath_down_floor numeric(4,1),
        ADD COLUMN IF NOT EXISTS bath_down_reqall numeric(4,1),
        ADD COLUMN IF NOT EXISTS bath_down_heat boolean,
        ADD COLUMN IF NOT EXISTS bath_down_off boolean,
        ADD COLUMN IF NOT EXISTS bath_down_low boolean,
        ADD COLUMN IF NOT EXISTS bath_up_air numeric(4,1),
        ADD COLUMN IF NOT EXISTS bath_up_floor numeric(4,1),
        ADD COLUMN IF NOT EXISTS bath_up_reqall numeric(4,1),
        ADD COLUMN IF NOT EXISTS bath_up_heat boolean,
        ADD COLUMN IF NOT EXISTS bath_up_off boolean,
        ADD COLUMN IF NOT EXISTS bath_up_low boolean,
        ADD COLUMN IF NOT EXISTS wardrobe_air numeric(4,1),
        ADD COLUMN IF NOT EXISTS wardrobe_floor numeric(4,1),
        ADD COLUMN IF NOT EXISTS wardrobe_reqall numeric(4,1),
        ADD COLUMN IF NOT EXISTS wardrobe_heat boolean,
        ADD COLUMN IF NOT EXISTS wardrobe_off boolean,
        ADD COLUMN IF NOT EXISTS wardrobe_low boolean,
        ADD COLUMN IF NOT EXISTS hall_up_air numeric(4,1),
        ADD COLUMN IF NOT EXISTS hall_up_floor numeric(4,1),
        ADD COLUMN IF NOT EXISTS hall_up_reqall numeric(4,1),
        ADD COLUMN IF NOT EXISTS hall_up_heat boolean,
        ADD COLUMN IF NOT EXISTS hall_up_off boolean,
        ADD COLUMN IF NOT EXISTS hall_up_low boolean
    `);
  } catch (err: any) {
    if (err?.code !== "42P01") {
      console.warn("ensureDomTableColumns notice:", err?.message || err);
    }
  } finally {
    client.release();
  }
}

export function getQuery(id: string, entries: [string, any][]) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id) || id.length > 64) {
    throw new Error(`Invalid station ID: ${id}`);
  }
  let qtext = `insert into "station_${id}" (`;
  let qtextv = "";
  let qtextu = "";
  const qarr = [];
  let i = 1;
  for (const [sensor, value] of entries) {
    if (
      sensor !== "place" &&
      sensor !== "maxdailygust" &&
      sensor !== "totalrain"
    ) {
      if (value != null) {
        if (!/^[a-z0-9_]+$/i.test(sensor) || sensor.length > 64) {
          throw new Error(`Invalid sensor column name: ${sensor}`);
        }
        qtext += `"${sensor}",`;
        qtextv += `$${i},`;
        if (sensor !== "timestamp") {
          qtextu += `"${sensor}" = EXCLUDED."${sensor}",`;
        }
        i += 1;
        qarr.push(value);
      }
    }
  }
  if (qarr.length === 0) {
    throw new Error("No non-null fields to store");
  }
  qtext = qtext.slice(0, -1);
  qtextv = qtextv.slice(0, -1);
  if (qtextu === "") {
    qtext += `) values (${qtextv}) on conflict (timestamp) do nothing`;
  } else {
    qtextu = qtextu.slice(0, -1);
    qtext += `) values (${qtextv}) on conflict (timestamp) do update set ${qtextu}`;
  }
  return { qtext, qarr };
}

export async function store(
  measurement: IMeasurement,
  data: IDomDataRaw | IStationData,
) {
  const stationID = measurement.getStationID();
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(stationID) || stationID.length > 64) {
    throw new Error(`Invalid stationID: ${stationID}`);
  }
  const dbclient = await pool.connect();
  try {
    await dbclient.query("BEGIN");
    const entries = Object.entries(data);
    const { qtext, qarr } = getQuery(measurement.getStationID(), entries);
    await dbclient.query(qtext, qarr);
    await dbclient.query("COMMIT");
  } catch (e) {
    await dbclient.query("ROLLBACK");
    console.error(e);
    throw e;
  } finally {
    dbclient.release();
  }
}

export async function create(id: string) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id) || id.length > 64) {
    throw new Error(`Invalid station ID: ${id}`);
  }
  const dbclient = await pool.connect();
  try {
    await dbclient.query("BEGIN");
    await dbclient.query(`CREATE TABLE public."station_${id}" (
      "timestamp" timestamp with time zone NOT NULL,
      tempin numeric(4,1),
      humidityin numeric(3,0),
      pressurerel numeric(6,1),
      pressureabs numeric(6,1),
      temp numeric(4,1),
      humidity numeric(3,0),
      winddir numeric(3,0),
      windspeed numeric(4,1),
      windgust numeric(4,1),
      rainrate numeric(5,1),
      solarradiation numeric(6,1),
      uv numeric(2,0),
      eventrain numeric(5,1),
      hourlyrain numeric(5,1),
      dailyrain numeric(5,1),
      weeklyrain numeric(5,1),
      monthlyrain numeric(5,1),
      feelslike numeric(4,1),
      dewpt numeric(4,1)
    )`);
    await dbclient.query(`ALTER TABLE public."station_${id}" OWNER TO postgres`);
    await dbclient.query(
      `ALTER TABLE ONLY public."station_${id}" ADD CONSTRAINT "station_${id}_pkey" PRIMARY KEY ("timestamp")`,
    );
    await dbclient.query("COMMIT");
  } catch (e) {
    await dbclient.query("ROLLBACK");
    console.error(e);
    throw e;
  } finally {
    dbclient.release();
  }
}
