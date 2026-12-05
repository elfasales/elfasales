# PostgreSQL HTTP fixture

This isolated test application connects the neutral stationery interface to Node HTTP and a disposable PostgreSQL database. The test server binds only to localhost, accepts only the local `lab` database, and has two fixed synthetic catalog items. No production endpoints, tokens, orders or personal data. Not for deployment or merging into the legacy application. GitHub Actions executes the tests against PostgreSQL 18. Browser behavior of the earlier simulated stand was tested separately; the DOM in this integration test is mocked.
