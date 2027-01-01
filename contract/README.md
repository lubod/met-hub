# Contract tests

They start a real server with its own database and talk to it only from outside: HTTP, Redis and PostgreSQL.
The same tests run against the Node server (`server/`) and the Rust one (`backend/`).

```bash
docker run -d --rm --name methub-contract-pg -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=postgres postgres:16-alpine
docker run -d --rm --name methub-contract-redis -p 127.0.0.1:56379:6379 redis:7-alpine
npm install

(cd .. && npm run build) && npm run test:node
(cd ../backend && cargo build) && npm run test:rust
npm run parity        # both servers side by side with random samples, and the shadow mode
(cd ../web && npm run build) && npm run browser   # the new frontend in Chromium, on both servers
```

`PARITY_SEED=7 PARITY_ROUNDS=2500 npm run parity` tries another random series. Three files wait for a full minute,
because the aggregator works once a minute.

The browser comes from `npx playwright install chromium`. `CHROMIUM=/path/to/chrome` uses another one.
