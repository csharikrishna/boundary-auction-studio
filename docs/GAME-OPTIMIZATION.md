# Runtime optimization and auction experience
Baseline: main 5dd075ae4bb53f58a3e07d77c1e8679f2c856239.

## Hot paths
- Audit admission checks test-room settings directly instead of cloning a full persistence snapshot on every audit event.
- Redis coordinator pre-read uses a version comparison against the same authoritative JSON value in Lua. An unchanged/stale snapshot returns nil rather than transferring and parsing the entire payload in Node. This trades server-side JSON decoding for reduced network bytes and client allocations; the distributed lock, pending-trade barrier and snapshot fence remain intact. It is not a guarantee of lower Redis CPU usage.
- Redis writes reuse the encoded payload for local fallback storage. Existing ordinary snapshot and durable checkpoint writes remain; duplicate-writer elimination is deliberately deferred until persistence/failure profiling and a coherent fencing protocol are validated.
- Audit FIFO removes consumed references immediately and has amortized O(1) dequeue rather than repeatedly shifting the array.
- Room stats consult historical transfers/swaps only if original auction provenance is absent.
- Public-state sanitization hashes each distinct participant once per projection; private credentials remain masked.
- Auction-order pool queries retain only page-size match objects (maximum 24), while explicit non-order sorts retain and sort their matches. One category mask per eligible player replaces repeated classification. The scan still visits all room players to keep totals exact.
- Pool responses have bounded LRU caches keyed by structured filters and revision. Server-side shortlist pagination fixes the old page-local filter. The set metadata increases pool response size; the benchmark reports this tradeoff.
- Ledger uniqueness validation scans without intermediate arrays, and ranking computes each player's existing score once before sorting. No change to auction rules, financial formulas or ranking policy.
- Historical dashboard's top purchase and totals use one pass instead of sorting the whole purchase list.

## Pool and audio
The authoritative auction order is unchanged, including Quick/Mini/Mega selection. Exact source set labels, progress, upcoming different set, domestic/overseas origin and role filters are shown. The current seed does not contain verified U19 eligibility or birth dates; no inferred U19 labels are introduced. Future verified sets can be added through the existing catalogue workflow. No AI/ML integration.
Browser Web Audio uses locally synthesized effects: bid, own bid, sold, unsold, countdown, welcome, set transition, trade/swap completed and negotiation notifications. Autoplay restrictions require user interaction; initial/reconnect snapshots establish a silent event baseline. Hidden tabs do not play sounds; preference and original sound controls are retained. Trade alert sounds are throttled and oscillator nodes disconnect after playback. Rapid coalesced events favor significant outcomes rather than playing every cue.
Current franchise-manager names are rendered in pool, inspector, arena and trade history. Historical records use recorded manager identity where present.

## Verification
CI compares pool execution against the exact PR base with the base rules, reporting medians of repeated warmed runs and response sizes, not enforcing a noisy absolute performance threshold. Redis integration tests unchanged/newer/missing snapshots, version fencing and two-coordinator bidding. Runtime regression tests check all page boundaries, group progress, sorting, shortlist and FIFO semantics. Browser tests cover the set browser on spectator desktop/mobile and audio control; deterministic event tests cover cue selection. Existing trade and export regressions remain.
## Remaining gates
Before merging, review final CI and visual QA. Profile real Render and Redis CPU, network transfer, event-loop delay, memory and high-concurrency workloads in isolated staging; CI is not a production benchmark. No migration or live deployment is included. Never use live game rooms for performance testing. Actual speaker audibility and iOS/Safari autoplay behavior require device checks.
