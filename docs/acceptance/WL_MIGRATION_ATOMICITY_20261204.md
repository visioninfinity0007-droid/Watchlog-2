# Migration atomicity acceptance - 4 December 2026

Disposable PG17.6 CLI test passed: existing LF/CRLF, drift, rehash and force contract; held advisory lock refuses competing writer, status succeeds read-only, deliberately rejected ledger insertion rolls back associated SQL. Fixture stopped cleanly. Seven pure integrity tests passed. SQL and checksum use the same in-memory bytes. This protects transactional migrations and cooperating runners, not explicit transaction control, old runners or out-of-band SQL. No production migration was run.

Preceding backend revision 6b5598e7 completed 106/106 selected offline CI command groups (1125s); subsequent portal workload feature at a7a0ac20 passed separate 42 model tests, build and browser acceptance. This is not a full production acceptance or exact final frozen artifact receipt.
