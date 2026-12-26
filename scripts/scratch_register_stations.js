const { createClient } = require("redis");
const { Pool } = require("pg");

async function run() {
  const stations = [
    {
      id: "station1",
      lat: 50.08,
      lon: 14.43,
      place: "Test Station",
      type: "GoGen Me 3900",
      passkey: "localpasskey",
      public: true,
      owner: "local",
    },
    {
      id: "station2",
      lat: 50.09,
      lon: 14.44,
      place: "Test Station 2",
      type: "Garni 1025 Arcus",
      passkey: "garnipasskey",
      public: true,
      owner: "local",
    },
  ];

  const pool = new Pool({
    host: process.env.PG_HOST || "localhost",
    port: parseInt(process.env.PG_PORT || "", 10) || 15432,
    database: process.env.PG_DB || "postgres",
    user: process.env.PG_USER || "postgres",
    password: process.env.PG_PASSWORD || "postgres",
  });

  const client = createClient({ url: process.env.REDIS_URL || "redis://localhost:6380" });
  await client.connect();

  for (const st of stations) {
    // eslint-disable-next-line no-await-in-loop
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
      [st.id, st.owner, st.place, st.type, st.lat, st.lon, st.passkey, st.public],
    );
    // eslint-disable-next-line no-await-in-loop
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public."station_${st.id}" (
        "timestamp" timestamp with time zone NOT NULL PRIMARY KEY,
        tempin numeric(4,1), humidityin numeric(3,0), pressurerel numeric(6,1), pressureabs numeric(6,1),
        temp numeric(4,1), humidity numeric(3,0), winddir numeric(3,0), windspeed numeric(4,1),
        windgust numeric(4,1), rainrate numeric(5,1), solarradiation numeric(6,1), uv numeric(2,0),
        eventrain numeric(5,1), hourlyrain numeric(5,1), dailyrain numeric(5,1),
        weeklyrain numeric(5,1), monthlyrain numeric(5,1), feelslike numeric(4,1), dewpt numeric(4,1)
      )
    `);
    // eslint-disable-next-line no-await-in-loop
    await client.publish("STATIONS_CFG_CHANGED", st.id);
  }

  await pool.end();
  await client.disconnect();
  console.log("Stations registered in PostgreSQL and notified STATIONS_CFG_CHANGED!");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
