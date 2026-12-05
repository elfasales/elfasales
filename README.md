# Isolated neutral stability lab

This standalone test-only snapshot uses fixed stationery fixtures, an in-memory SQLite database, and simulated responses. It has no production endpoints, Telegram tokens, or real data. Run `node --test stability.test.mjs` with Node.js 22.16.0 (SQLite experimental). Nine tests cover repeated records and simulated catalog errors. Actual PostgreSQL concurrency, browser behavior, integration, and real network timeouts have not been tested. Do not merge this snapshot into main or deploy it. Existing production fixes remain in their separate security branch.
