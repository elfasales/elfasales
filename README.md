# Isolated neutral stability lab

This standalone test-only snapshot uses fixed stationery fixtures, an in-memory SQLite database, and simulated responses. It has no production endpoints, Telegram tokens, or real data. Run `node --test stability.test.mjs` with Node.js 22.16.0 (SQLite experimental). Nine tests cover repeated records and simulated catalog errors. Actual PostgreSQL concurrency, browser behavior, integration, and real network timeouts have not been tested. Do not merge this snapshot into main or deploy it. Existing production fixes remain in their separate security branch.

## HTTP integration checks

Run `node --test http-integration.test.mjs` with Node.js 22.16.0. Seven tests passed locally on 2026-12-05, including parallel HTTP requests, deliberately lost responses, a persistent local SQLite database reopened after restart, simulated HTTP 503 responses, and rejection of unknown fixtures. The test only binds to 127.0.0.1 and does not connect to Telegram, Railway or production. The verified Git blob is `391c4281753e5791f286a169c1a3f50c944c9447`. This does not establish a fix for the existing application; PostgreSQL and browser integration remain untested.

## UI fixture

`node --test ui-lab/ui-logic.test.mjs` passed all three tests on Node.js 22.16.0. Tests execute the actual fixture script with mocked DOM and HTTP responses; this is not browser integration. The browser attempt was blocked by the local environment policy, and PostgreSQL executables were unavailable. No production service or database was changed. Do not deploy or merge the lab.
