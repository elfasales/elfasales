# Isolated neutral stability lab

This standalone test-only snapshot uses fixed stationery fixtures, an in-memory SQLite database, and simulated responses. It has no production endpoints, Telegram tokens, or real data. Run `node --test stability.test.mjs` with Node.js 22.16.0 (SQLite experimental). Nine tests cover repeated records and simulated catalog errors. Actual PostgreSQL concurrency, browser behavior, integration, and real network timeouts have not been tested. Do not merge this snapshot into main or deploy it. Existing production fixes remain in their separate security branch.

## HTTP integration checks

Run `node --test http-integration.test.mjs` with Node.js 22.16.0. Seven tests passed locally on 2026-12-05, including parallel HTTP requests, deliberately lost responses, a persistent local SQLite database reopened after restart, simulated HTTP 503 responses, and rejection of unknown fixtures. The test only binds to 127.0.0.1 and does not connect to Telegram, Railway or production. The verified Git blob is `391c4281753e5791f286a169c1a3f50c944c9447`. This does not establish a fix for the existing application; PostgreSQL and browser integration remain untested.
