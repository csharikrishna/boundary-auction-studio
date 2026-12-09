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
| AUD-03 | Partial | Explicit purseAdjustmentLakh; ranking and export accounting updated. Verify all UI/analytics surfaces and randomized accounting invariants. |
| AUD-04 | Implemented | Bounded deterministic XI dynamic programming; reports role shortages. Ranking tests. |
| AUD-05 | Partial | Versioned chat with room and pool revision; client gap handling. Mixed system-chat/gameplay event sequence contract tests outstanding. |
| AUD-06 | Implemented | Lot and bid deltas carry/apply lifecycle and activity fields. Full snapshot-vs-delta equivalence tests outstanding. |
| AUD-07 | Implemented | Presence deltas carry/apply disconnect, disband and lobby timer fields. Contract coverage needs expansion. |
| AUD-08 | Partial | Failed socket and REST resync schedules retry and resumes polling. Explicit stale-state action gating and outage tests outstanding. |
| AUD-09 | Partial | Definite negative DB result releases pending barrier; regression test. Crash between rejection and cleanup still needs durable outcome reconciliation; unknown outcomes remain fail-closed. |
| AUD-10 | Implemented | Explicit coordinated read avoids asynchronous staged mutation violation and backlog admission; socket resync regression coverage. |
| AUD-11 | Implemented | Collect recovery events before hydration; synchronous replay, evict failed recoveries, single in-flight restore. Crash/concurrency testing outstanding. |
| AUD-12 | Partial | Reject unreplayed revisions instead of silently skipping. Complete replay coverage and newer checkpoint availability need proof. |
| AUD-13 | Open | Cold restore transformations need coordinated, monotonic revision semantics without allowing competing writers. |
| AUD-14 | Partial | Redis tombstone acknowledgement and atomic write exclusion; unknown lookup fails closed. Durable DB-to-Redis disband interruption/reconciliation still needs injection tests. |
| AUD-15 | Open | Participant removal and credential revocation still require one recoverable durable transaction/outbox. |
| AUD-16 | Implemented | Checked full snapshot RPC mandatory independently of compact checkpoint optimization. Migration 007 required before rollout. |
| AUD-17 | Implemented | Completion persistence obeys test-room exclusion. |
| AUD-18 | Implemented, verification pending | Forward migration 010 locks durable room-code row before snapshot insert/update; SQL regression rejects delayed higher-version snapshots after disband. Concurrent interleavings and lock-order retry testing outstanding. |
| AUD-19 | Implemented | Lobby countdown remains stable on repeated joins. |
| AUD-20 | Implemented | Connected eligible managers drive lobby start; lifecycle regression coverage. |
| AUD-21 | Partial | Cold abandoned open-room deadlines initialized; coordinated revision semantics still needed (AUD-13). |
| AUD-22 | Partial | Bounded asynchronous presence retries with exhaustion logging. Cross-instance reconciliation after exhaustion outstanding. |
| AUD-23 | Implemented | Restore host after genuine disconnect without giving initial guest host ownership; lifecycle and private-room tests. |
| AUD-24 | Open | Non-expiring legacy credentials and finite revocation retention need versioned credential/rotation rollout and migration compatibility. |
| AUD-25 | Partial | Remove ordinary wall-clock-driven bidder quality degradation. Explicit zero-budget fallback remains; deterministic operation budget and CPU contention/soak evidence outstanding. |
| AUD-26 | Open | Restore or deterministically reconstruct AI step/due timestamps across snapshot replacement and process restart. |
| AUD-27 | Open | Bind compact default queues to immutable catalogue/version or verified fingerprint with legacy migration and recovery path. |
| AUD-28 | Implemented | Provisional intrinsic-quality proxy excludes purchase price and bid count; spending remains separate efficiency dimension. Ranking regression tests. Verified performance evidence belongs to PR #17. |
| AUD-29 | Implemented | Service worker respects explicit public origin freshness and zero-age restrictions; regression coverage. |
| AUD-30 | Implemented | Browser/shared cache freshness separated, including Age; edge regression coverage. |
| AUD-31 | Implemented | Malformed JSON rejected before entering shared cache; regression coverage. |
| AUD-32 | Implemented | Shorter image freshness and upstream Age respected; edge regression coverage. |
| AUD-33 | Partial | Export trade capacity aligned to permitted 4000 combined histories. Worst-case PDF/XLSX memory and time measurements outstanding. |
| AUD-34 | Open | Bound process-lifetime revocation/disband/ambiguous-trade structures without allowing credential reuse or unsafe transaction recovery. |
| AUD-35 | Implemented | Production HTTP passcode operations use asynchronous scrypt with four-work admission cap; compatibility helpers retained. Saturation benchmark outstanding. |
| AUD-36 | Open | Read-only resync bypasses mutation admission; fair per-room persistence backpressure and reserved recovery capacity still required. |

## Verification checkpoint

Commit 01952e6e37253d1915060c34bcf5b97a03b97180:
- Boundary CI run 48353095733: success; 129 server tests and 39 script tests passed.
- Final release integration run 48353095546: success.
- Reported load sample: 5 rooms, 30 clients, 60 bids, p50 5.2 ms, p95 7.7 ms.
  This is a CI sample, not a controlled comparison against baseline or a live production capacity measurement.
- Dependency audit reported zero vulnerabilities.
- Migration 010 and this register are subsequent changes; verify their exact-head CI separately.

## Release gates

Keep draft. Require all open/partial issue dispositions, adversarial property and
failure-injection evidence, exact-head CI, forward migration validation and
deployment order (007 and 010 before new backend). No production migration,
paid services, credential rotation, or live stress test was performed. Do not
clear uncertain trade barriers or shorten revocation protection just to make a
test pass. The follow-up player-evidence PR must not bypass core integrity gates.
