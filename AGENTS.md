# AGENTS.md

Met-Hub collects data from weather stations, stores it and shows it live. `README.md` has the architecture, environment variables and ingestion rules.

| Folder | What it is |
|---|---|
| `client/` | React app with MobX |
| `server/` | Express API, ingestion, MQTT broker, aggregator and the store service |
| `common/` | Code shared by both |
| `test/unit`, `test/api` | Vitest, no services needed. `tests/` is Playwright |

## Checks

```bash
npm install --legacy-peer-deps
npm run lint:check && npx tsc --noEmit && npm test
```

The maintainer's `git push` runs the same tests on the pushed commit (`githooks/pre-push`). Turn it on once per clone: `git config core.hooksPath githooks`.

## Rules

- Real stations send data all the time. Do not change ingestion endpoints, passkey checks or payload formats without a test for every station type.
- Samples pass through Redis streams into PostgreSQL, failures end in `toStore:DLQ`. Keep both the web and the store process working when one of them restarts.
- The default Tailwind palette is replaced in `tailwind.config.js`, classes like `slate-*` silently do nothing.
- Raise `CACHE_NAME` in `public/sw.js` when browsers must drop old files.
- This repository is public: no passwords, passkeys, private addresses or station owners' data.

## Commit and release

- Short commit messages in the style of `git log`, no AI co-author lines. Commit when the work is done and the checks pass.
- **Release only when the maintainer asks**, see "Deployment" in `README.md`.
