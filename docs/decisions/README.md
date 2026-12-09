<!-- boundary-docs:begin -->
# Architecture decision records

These records summarize current architecture and trade-offs; they are not independent experimental proof.

| Decision | Rationale and consequences |
| --- | --- |
| Server-owned auction state | Prevent conflicting client authority; all bids must be validated. |
| Versioned deltas | Minimize bandwidth; clients must resync after gaps. |
| Redis coordination and durable Supabase | Separate hot state from durable storage; fail closed on shared authority loss. |
| Atomic trade settlement | Avoid duplicated money or players; preserve staging and recovery. |
| Free-tier resource budgets | Bounded caches and queues; measure before increasing limits. |
| Separate voice control/media | Keep game and voice lifecycles isolated. Direct P2P avoids server RTP but has NAT and moderation limits. |
| Generic AI with domain adapter | Reuse strategy across auction games; never infer cricket ability from auction prices. |
| Evidence-first player evaluation | Missing data remains unknown; preserve source provenance and cutoff. |
| Cohesive modules and scoped docs | Refactor by ownership, keep public paths stable, validate documentation in CI. |

Related: [architecture](../ARCHITECTURE.md), [AI](../ADAPTIVE-AUCTION-INTELLIGENCE.md), [voice](../VOICE-ENGINE.md), [trading](../TRADING-SYSTEM.md), [security](../SECURITY.md).


## Direct module inventory

<!-- module-inventory:begin -->

<!-- module-inventory:end -->
<!-- boundary-docs:end -->
