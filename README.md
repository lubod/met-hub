# Met-Hub: Meteorological Dashboard

> The server is moving from Node to Rust and the frontend to React 19. Both versions live here side by side until the
> move is finished, see [The move to Rust](#9-the-move-to-rust).

Met-Hub is a real-time meteorological data collection, storage, and visualization platform. It supports ingestion from various weather station hardware models, real-time telemetry streaming via Server-Sent Events (SSE), and a modern single-page dashboard.

## 1. System Architecture

```mermaid
graph TD
  WS1[GoGen Me 3900] -- HTTP POST --> App[Express main.ts]
  WS2[Garni 1025 Arcus] -- HTTP GET --> App
  App -- Write Raw Stream --> Redis[(Redis Raw Data)]
  Agg[Aggregator] -- Poll Minute Buffers --> Redis
  Agg -- Zero Seconds / First Sample Wins --> StoreTask[Store store.ts]
  StoreTask -- Save Decoded Metrics --> PG[(PostgreSQL DB)]
  App -- SSE Broadcast --> client[React SPA Frontend]
```

- **Frontend**: Single Page Application built with React, styled using Tailwind CSS, and managed by MobX controllers.
- **Backend (Express API)**: Coordinates user authentication, meteorological configuration registries, and serves raw/aggregated telemetry.
- **Aggregator**: Aggregates raw minute streams into 1-minute clean database rows.
- **Store Consumer**: Parses incoming messages from Redis stream queues and writes them into PostgreSQL tables.
- **Database (PostgreSQL)**: Stores historical telemetry as well as users, stations, shared access ACLs, settings, and MQTT credentials.
- **Cache (Redis)**: Caches MET.no forecasts, astronomical sunrise/sunset data, maintains active raw minute streams, and broadcasts config/settings pub/sub notifications.

## 2. Environment Configurations

Create a `met-hub.env` file in the root directory. Below are the key environment variables:

| Variable                     | Description                                                                          | Example                       |
| ---------------------------- | ------------------------------------------------------------------------------------ | ----------------------------- |
| `PG_HOST`                    | PostgreSQL Database host                                                             | `localhost`                   |
| `PG_PORT`                    | PostgreSQL Database port                                                             | `5432`                        |
| `PG_DB`                      | Database name                                                                        | `postgres`                    |
| `PG_USER`                    | Database username                                                                    | `postgres`                    |
| `PG_PASSWORD`                | Database password                                                                    | `postgres`                    |
| `REDIS_URL`                  | Redis URL                                                                            | `redis://localhost:6379`      |
| `MY_JWT_SECRET`              | Secret key for JWT sign/verification                                                 | `your-secret-hex-key`         |
| `CLIENT_ID`                  | Google OAuth Client ID                                                               | `your-google-oauth-client-id` |
| `REACT_APP_GOOGLE_CLIENT_ID` | Frontend Client ID reference                                                         | `your-google-oauth-client-id` |
| `DOM_PASSKEY`                | Passkey for home automation ingestion (**required in prod** — boot fails without it) | `your-dom-passkey`            |
| `ENV`                        | Environment mode (`dev` or `prod`)                                                   | `dev`                         |
| `CORS_ORIGIN`                | Allowed browser origin (**required in prod** — boot fails without it)                | `https://www.met-hub.com`     |
| `PORT`                       | HTTP listen port (default `8089`)                                                    | `8089`                        |
| `LISTEN_HOST`                | Comma-separated bind addresses (default `0.0.0.0`)                                   | `127.0.0.1,172.30.0.1`        |
| `DOM_ACCESS_EMAIL`           | Optional extra account email granted access to the built-in `dom` station            | `owner@example.com`           |
| `INGEST_RATE_LIMIT`          | Ingest requests per 10 min per IP (default `600`)                                    | `600`                         |

## 3. Local Development

### Prerequisites

- Node.js >= 24
- Docker & Docker Compose

### Step 1: Install Dependencies

```bash
npm install --legacy-peer-deps
```

### Step 2: Build the Application

```bash
npm run build
```

### Step 3: Start Services via Docker Compose

To spin up Redis, PostgreSQL, and local Node services:

```bash
docker compose -f docker-compose-local.yml up -d --build
```

The dashboard will be available at `http://localhost:8089`. Services
restart automatically (`unless-stopped`) and wait for Redis readiness.
Station config changes made through the UI reach `met-hub-store` over the Redis channel
`STATIONS_CFG_CHANGED`. After a change made by a script, restart the Node `met-hub` too, it does not listen to the channel
(the Rust one does).

### Step 4: Ingest Test Data

Either one-off telemetry:

```bash
node scripts/scratch_send_test_data.js
```

or a continuous three-station simulation (GoGen every ~16 s, Garni
every ~30 s, Dom every ~20 s, with realistic day curves):

```bash
node scripts/simulate_local_stations.mjs
```

## 4. Ingestion Authentication

Every data-ingestion endpoint requires a station passkey:

| Endpoint                                       | Protocol                | Passkey location                             | Notes                                                                                                                                                         |
| ---------------------------------------------- | ----------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/ingest/:stationID`                  | JSON                    | `x-passkey` header (or `PASSKEY` body field) | Exact match required                                                                                                                                          |
| `POST /setData/:stationID`                     | Ecowitt-style (WS View) | `PASSKEY` body field                         | Exact match required; stations provisioned with the legacy `"dummy"` sentinel accept any value — re-provision them with a real ≥12-char passkey when possible |
| `POST /setData`, `POST /data/report`           | WU/Ecowitt body upload  | `PASSKEY` body field                         | Station looked up by passkey                                                                                                                                  |
| `GET /weatherstation/updateweatherstation.php` | Weather Underground     | `ID` query parameter                         | The device's `ID` must equal the station passkey                                                                                                              |
| `POST /setDomData`                             | Smart-home JSON         | `PASSKEY` query/body/header                  | Must equal `DOM_PASSKEY`                                                                                                                                      |

Passkeys are user-supplied at station creation, must be at least 12 characters, and cannot be the reserved value `"dummy"`. Samples dated more than 5 minutes in the future or more than 1 hour in the past are rejected.

## 5. Station Management

Admin-configurable runtime settings (MQTT broker, data retention, cloud
bridge capture/relay) live on the **Settings** page (header menu, admins
only). They persist in PostgreSQL, apply without restarts, and fall back
to the environment variables below until first saved.

Signed-in users can add stations via the header menu (**Add new
station**). Rules enforced by `POST /api/addStation`:

- passkey: required for all station types, at least 12 characters, `"dummy"` reserved
- max 3 stations per user
- station IDs are random 8-char hex; the PostgreSQL table is created
  automatically and the config is hot-reloaded into the store service

New stations appear in the selector immediately after creation. Station
owners (and admins) can rename stations, toggle public/private visibility,
manage shared-access email ACLs (live/history permissions), and delete
stations from the **Settings** page (historical telemetry tables remain
preserved in PostgreSQL).

The Dom (smart-home) station is built in: it appears in the selector
only for the account matching `DOM_ACCESS_EMAIL` in
`server/router.ts`.

## 6. Verification & Testing

- **Linting**:
  ```bash
  npm run lint:check   # check only (used in CI)
  npm run lint         # auto-fix
  ```
- **TypeScript Typechecking**:
  ```bash
  npx tsc --noEmit
  ```
- **Unit & API Test Suites**:
  ```bash
  npm test
  ```
- **Integration Tests**:
  ```bash
  npm run test:integration
  ```
- **E2E Tests** (expects the app on `:8089`, or set it loose in
  `playwright.config.ts`; browsers via `npx playwright install`):
  ```bash
  npm run test:e2e
  ```
  On networks where the Playwright CDN is unreachable, point a local
  config at system Chrome with `channel: "chrome"`.

## 7. Deployment

Releases are prepared on the development machine and sent to the prod
host over SSH, where they wait for the maintainer's approval. GitHub
Actions are turned off and `ghcr.io` gets no new images.

```bash
release met-hub              # bundle, lint, types, tests, build, send
release met-hub --build      # everything up to the build, the host is not contacted
release met-hub --status     # what is live and what is waiting
```

Only changed image layers travel. After the approval (`approve met-hub`
on the prod host, `--rollback` returns to the previous version) the
services restart one by one, and the previous version comes back when
one of them does not get healthy. `release` publishes the working folder
including uncommitted files, so commit and push first.

Notes for the prod host:

- `DOM_PASSKEY` and `CORS_ORIGIN` must be set, or the API container
  refuses to boot.
- Set `LISTEN_HOST=127.0.0.1,172.30.0.1` when running behind Traefik on the
  Docker bridge so port `8089` is not bound to the public interface.
- After upgrading, clients fetch the new bundle on first reload
  (service worker cache version is bumped in `public/sw.js`, the build in `web/` does it by itself).

## 8. Development Notes

- **Tailwind palette is overridden** in `tailwind.config.js` — the
  default palette (`slate-*`, `blue-*`, …) does not exist. Use the
  custom names (`light`, `dark`, `blue`, `cyan`, …) or arbitrary
  values like `bg-[#e2e8f0]`; standard-palette classes silently
  compile to nothing.
- Station config, users, shared-access ACLs, settings, and MQTT credentials
  live in PostgreSQL (`public.stations`, `public.users`, `public.station_access`,
  `public.settings`, `public.mqtt_credentials`). The web and store processes
  load config at boot and hot-reload on the Redis `STATIONS_CFG_CHANGED`
  pub/sub channel.
- Raw samples are aggregated once per minute; the raw window is
  consumed atomically (Lua), aggregated minutes flow through the
  `toStore` stream into PostgreSQL, and failures land in
  `toStore:DLQ`.

## 9. The move to Rust

| Old | New | |
| --- | --- | --- |
| `server/`, `common/` | `backend/` | One Rust program with the roles `web`, `store` and `all`. The API, the keys in Redis and the PostgreSQL schema are the same, so both servers can take turns on the same data. It has no MQTT broker. |
| `client/` | `web/` | Vite, React 19, Recharts 3, Tailwind 4. Looks the same and works with both servers. |
| `test/` | `contract/`, tests inside `backend/` and `web/` | `contract/` tests a running server from outside, the same way for Node and Rust. |

```bash
cd backend && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
cd web && npm ci && npm run check && npm test && npm run build     # `npm run dev` uses a server on :8089, or $BACKEND
```

`cargo test` also writes the types of the API to `web/src/api/`, commit them together with the change. `contract/README.md`
describes the tests against both servers. `web/visual/compare.ts` takes pictures of the old and the new frontend and compares
them pixel by pixel.

The images (`Dockerfile`) take finished builds: `web/dist` and a static `dist/met-hub`, made like this:

```bash
docker run --rm -v "$PWD:/src" -w /src/backend rust:1.92-alpine sh -ec 'cargo build --release --locked && cp target/release/met-hub ../dist/'
```

| Target | What runs |
| --- | --- |
| `met-hub`, `met-hub-store` | Node with the old frontend, Node store |
| `met-hub-new-web` | Node with the new frontend |
| `rust-web`, `rust-store` | the same two services in Rust |
| `rust` | everything in one process |

### Shadow mode

The new server can run next to the live one and prove that it computes the same:

- The live Node server gets `SHADOW_URL=http://host:port` and sends there a copy of every sample after it has answered the station.
  It never waits for the shadow, and a shadow that is down changes nothing.
- The shadow runs the image `rust` with `SHADOW=1`, the same PostgreSQL and **its own Redis database** (`redis://host:6379/5`,
  it refuses to start on number 0). It writes only to the PostgreSQL schema `shadow` and reads history from the live tables.
  It deletes nothing, sends nothing on, and refuses changes of stations and settings.
- Every hour it compares its minutes with the live ones and logs the result, a line with `parity`. The results are also in the table
  `shadow.parity`. `met-hub parity 24` compares the last 24 hours at once.

Two aggregators never work on the same data: the one that takes the key `aggregator:tick:<minute>` in Redis has that minute.
