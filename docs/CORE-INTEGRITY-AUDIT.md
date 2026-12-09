# Core integrity audit register — PR #16

Baseline: main bfd0f4ce6f0a1e897cd9a9b6cc792b2bb37234d6 (after PR #15).
This is a draft engineering checkpoint, not a release certification. All IDs refer
to the original adversarial review. "Implemented" means code changed; it does
not mean exhaustive fault-injection or production acceptance. Partial and open
items are merge blockers until assessed and resolved or explicitly accepted.

| ID | Disposition | Implementation / outstanding evidence |
| --- | --- | --- |
| AUD-01 | Implemented | Pause blocks automatic ready advance and explicit next/skip; resume restores countdown. Lifecycle regression coverage. |
| AUD-02 | Implemented | Reserve highest bid during human takeover; settlement checks purse, ownership and squad constraints. Engine regression coverage. |
| AUD-03 | Partial | Adjusted purse accounting now appears in ranking, exports and analytics; randomized accounting and full UI surface checks remain. |
| AUD-04 | Implemented | Bounded deterministic XI dynamic programming; reports role shortages. Ranking tests. |
| AUD-05 | Partial | Versioned chat, terminal replay checkpoints and system-chat snapshot publication; mixed client event-order tests remain. |
| AUD-06 | Implemented | Lot and bid deltas carry/apply lifecycle and activity fields. Full snapshot-vs-delta equivalence tests outstanding. |
| AUD-07 | Implemented | Presence deltas carry/apply disconnect, disband and lobby timer fields. Contract coverage needs expansion. |
| AUD-08 | Partial | Stale state action guard plus retry and polling recovery; outage and reconnect browser tests remain. |
| AUD-09 | Implemented | Pending recovery retries only the reserved snapshot, recognizes definite rejection and clears the barrier; crash interleavings still require broader integration testing. |
| AUD-10 | Implemented | Explicit coordinated read avoids asynchronous staged mutation violation and backlog admission; socket resync regression coverage. |
| AUD-11 | Implemented | Collect recovery events before hydration; synchronous replay, evict failed recoveries, single in-flight restore. Crash/concurrency testing outstanding. |
| AUD-12 | Partial | Non-replayable transitions get terminal checkpoints; bid and chat replay improved. Full transition/replay equivalence and legacy evidence remain. |
| AUD-13 | Partial | Cold recovery stages isolated candidate, advances revision once and installs only after shared confirmation; equal-version conflict and multi-writer fault testing remain. |
| AUD-14 | Partial | Fenced tombstone commit and durable pending disband recovery implemented; DB/Redis failure-injection interleavings remain. |
| AUD-15 | Implemented | Migration 011 atomically commits participant removal and revocation; pending recovery retries the same candidate. Injected cache-acknowledgement failure regression passed. |
| AUD-16 | Implemented | Checked full snapshot RPC mandatory independently of compact checkpoint optimization. Migration 007 required before rollout. |
| AUD-17 | Implemented | Completion persistence obeys test-room exclusion. |
| AUD-18 | Implemented | Migration 010 locks room-code row before writes; SQL regression passed on earlier integration checkpoint; concurrent interleaving evidence remains. |
| AUD-19 | Implemented | Lobby countdown remains stable on repeated joins. |
| AUD-20 | Implemented | Connected eligible managers drive lobby start; lifecycle regression coverage. |
| AUD-21 | Partial | Cold lobby reconciliation initializes deadlines in isolated recovery candidate; multi-worker cold recovery testing remains. |
| AUD-22 | Partial | Bounded asynchronous presence retries with exhaustion logging. Cross-instance reconciliation after exhaustion outstanding. |
| AUD-23 | Implemented | Restore host after genuine disconnect without giving initial guest host ownership; lifecycle and private-room tests. |
| AUD-24 | Partial | Credential reuse and socket/REST access require current seat membership, and revocation TTL cannot shorten. Expiring credentials and safe rotation of existing seats remain. |
| AUD-25 | Implemented | Deterministic estimated work budget and all-bidder fallback; production CPU contention and soak evidence remain. |
| AUD-26 | Implemented | Reconstruct AI reaction step from authoritative lot deadline and timer; stable legacy seed. Restart timing equivalence testing remains. |
| AUD-27 | Partial | Compact snapshot binds default queue fingerprint; mismatch fails closed. Legacy compact snapshots need migration and catalogue version retention. |
| AUD-28 | Implemented | Provisional intrinsic-quality proxy excludes purchase price and bid count; spending remains separate efficiency dimension. Ranking regression tests. Verified performance evidence belongs to PR #17. |
| AUD-29 | Implemented | Service worker respects explicit public origin freshness and zero-age restrictions; regression coverage. |
| AUD-30 | Implemented | Browser/shared cache freshness separated, including Age; edge regression coverage. |
| AUD-31 | Implemented | Malformed JSON rejected before entering shared cache; regression coverage. |
| AUD-32 | Implemented | Shorter image freshness and upstream Age respected; edge regression coverage. |
| AUD-33 | Partial | 4000-trade PDF/XLSX regression passed (319 ms combined; 836740 and 159164 bytes); worst-case worker memory/timeout under concurrent exports remains. |
| AUD-34 | Partial | Positive local revocation TTL cannot shorten, pending actions are recoverable; bounded coordinator revocation and disband tracking still required. |
| AUD-35 | Implemented | Production HTTP passcode operations use asynchronous scrypt with four-work admission cap; compatibility helpers retained. Saturation benchmark outstanding. |
| AUD-36 | Implemented | Per-room audit FIFO with round-robin retries, admission accounting and reserved read/recovery capacity; multi-room storage outage load test remains. |

## Verification checkpoint

Code checkpoint caf7afe03c033aaf2429870fa3be16bafbe1af30:
- Boundary CI run 48365633708: success; 135 server tests and 39 script tests passed; dependency audit zero vulnerabilities.
- Synthetic 4000-trade render: 319 ms combined, PDF 836740 bytes, XLSX 159164 bytes. Not a concurrent worker memory benchmark.
- CI sample: 5 rooms, 30 clients, 60 bids, p50 4.5 ms, p95 6.3 ms. Not a controlled baseline comparison or production capacity measurement.
- Final release integration run 48365633883 was in progress when this register was updated. Earlier code checkpoint 62fa24872b4288ad54f1cd901caf646e4a4393c6 passed both workflows.

## Release gates

Keep draft. Cross-instance participant presence leases/reconciliation (AUD-22), safe expiring credential rotation (AUD-24), bounded tracking (AUD-34), legacy catalogue migration and remaining adversarial validation are unresolved. Partial items are not closed. Verify exact-head CI, migration 007/010/011 rollout ordering and rollback, database/Redis failure injection, and production-like device and load acceptance. No production deployment or migration was performed. PR #17 remains separate and must not bypass these gates.
