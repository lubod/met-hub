import redisClient from "./redisClient";

function formatDate(date: Date): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Bratislava",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  }
}

function getBratislavaOffset(date: Date): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Bratislava",
      timeZoneName: "longOffset",
    }).formatToParts(date);
    const tz = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    const m = tz.match(/GMT([+-]\d{2}:\d{2})/);
    if (m) return m[1];
  } catch {}
  return "+01:00";
}

export async function getForecast(lat: string, lon: string) {
  // ~1.1 km grid: bounds the Redis cache-key space so unauthenticated
  // high-precision requests cannot flood keys or hammer upstream met.no.
  const qlat = parseFloat(lat).toFixed(2);
  const qlon = parseFloat(lon).toFixed(2);
  const cacheKey = `FORECAST_CACHE_${qlat}_${qlon}`;
  const reply = await redisClient.get(cacheKey);
  if (reply != null) {
    try {
      const json = JSON.parse(reply);
      if (Object.keys(json).length > 0) {
        console.info(cacheKey, json.properties.meta.updated_at);
        return json;
      }
    } catch {
      // corrupt cache entry – fall through to fetch
    }
  }
  const url =
    `https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${qlat}&lon=${qlon}`;
  console.info(`GET ${url}`);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "met-hub.com",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`An error has occured: ${response.status}`);
    }
    const json = await response.json();
    if (!json?.properties?.timeseries) {
      throw new Error("Unexpected forecast response structure");
    }
    await redisClient.set(cacheKey, JSON.stringify(json), { EX: 3600 });
    return json;
  } catch (e) {
    console.error(e);
    return null;
  }
}

export async function getAstronomicalData(lat: string, lon: string, date: Date) {
  const qlat = parseFloat(lat).toFixed(2);
  const qlon = parseFloat(lon).toFixed(2);
  const dateStr = formatDate(date);
  const cacheKey = `ASTRONOMICAL_DATA_CACHE_${qlat}_${qlon}_${dateStr}`;
  const reply = await redisClient.get(cacheKey);
  if (reply != null) {
    try {
      const json = JSON.parse(reply);
      if (Object.keys(json).length > 0) {
        console.info(cacheKey);
        return json;
      }
    } catch {
      // corrupt cache entry – fall through to fetch
    }
  }
  const offset = encodeURIComponent(getBratislavaOffset(date));
  const url = `https://api.met.no/weatherapi/sunrise/3.0/sun?lat=${qlat}&lon=${qlon}&date=${dateStr}&offset=${offset}`;
  console.info(`GET ${url}`);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "met-hub.com",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`An error has occured: ${response.status}`);
    }
    const json = await response.json();
    if (!json?.properties) {
      throw new Error("Unexpected astronomical data response structure");
    }
    await redisClient.set(cacheKey, JSON.stringify(json), { EX: 3600 });
    return json;
  } catch (e) {
    console.error(e);
    return null;
  }
}
