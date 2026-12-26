const { createClient } = require("redis");
const { Pool } = require("pg");

async function main() {
  const station = {
    id: "station_ecowitt",
    lat: 48.15,
    lon: 17.12,
    place: "Test Ecowitt Ingest",
    type: "Ecowitt",
    passkey: "ecowittpasskey",
    public: true,
    owner: "local",
  };

  const pool = new Pool({
    host: process.env.PG_HOST || "localhost",
    port: parseInt(process.env.PG_PORT || "", 10) || 15432,
    database: process.env.PG_DB || "postgres",
    user: process.env.PG_USER || "postgres",
    password: process.env.PG_PASSWORD || "postgres",
  });

  await pool.query(
    `INSERT INTO public.stations (id, owner_id, place, type, lat, lon, passkey, is_public)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET
       owner_id = EXCLUDED.owner_id,
       place = EXCLUDED.place,
       type = EXCLUDED.type,
       lat = EXCLUDED.lat,
       lon = EXCLUDED.lon,
       passkey = EXCLUDED.passkey,
       is_public = EXCLUDED.is_public,
       updated_at = now()`,
    [station.id, station.owner, station.place, station.type, station.lat, station.lon, station.passkey, station.public],
  );
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public."station_${station.id}" (
      "timestamp" timestamp with time zone NOT NULL PRIMARY KEY,
      tempin numeric(4,1), humidityin numeric(3,0), pressurerel numeric(6,1), pressureabs numeric(6,1),
      temp numeric(4,1), humidity numeric(3,0), winddir numeric(3,0), windspeed numeric(4,1),
      windgust numeric(4,1), rainrate numeric(5,1), solarradiation numeric(6,1), uv numeric(2,0),
      eventrain numeric(5,1), hourlyrain numeric(5,1), dailyrain numeric(5,1),
      weeklyrain numeric(5,1), monthlyrain numeric(5,1), feelslike numeric(4,1), dewpt numeric(4,1)
    )
  `);
  await pool.end();

  const client = createClient({ url: process.env.REDIS_URL || "redis://localhost:6380" });
  await client.connect();
  await client.publish("STATIONS_CFG_CHANGED", station.id);
  await client.disconnect();

  console.log("Registered station_ecowitt in PostgreSQL and notified STATIONS_CFG_CHANGED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
