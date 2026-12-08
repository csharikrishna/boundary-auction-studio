# Trading system — release candidate
## Contract
Cash listings: open → offer/counter or direct agreement → both managers confirm the immutable agreement ID and exact price → sold. Withdrawn/cancelled entries cannot settle. An edited price invalidates pending negotiation. Direct swaps: review both players and signed cash compensation → submit consent → recipient independently accepts the exact revision → accepted, or reject/cancel. Legacy proposals without recorded consent must be replaced. A repeated completed confirmation with matching identity and original terms does not move money again.

All monetary values are integer lakh; cash price must be 20–50000 lakh, signed swap compensation either zero or absolute 20–50000 lakh. Positive swap delta means proposer pays recipient; negative means recipient pays proposer. Purse changes are equal and opposite, trade cash-flow ledger reflects receipts minus payments, and original auction provenance is separate from negotiated cash. Only an active leading bid reserves money/slots. Both squads and purchase ledger are updated together, outgoing Playing XI selections cleared, competing proposals invalidated and pool cache invalidated on settlement. No performance ratings or speculative player valuations.

## Architecture
Trade route and socket → shared input schema and seat authorization → room coordinator lock → isolated synchronous engine mutation → durable trade RPC (where Supabase is configured) → fenced Redis snapshot → publish committed state. In test/memory mode there is no database durability. Unknown storage outcome blocks subsequent mutations on that coordinator; operators must reconcile persisted snapshot and cache before resuming. A verified DB commit is recoverable, but distributed partition/failover and stale ordinary-snapshot writers require dedicated staging verification before multi-instance rollout. Ordinary auction writes still use the existing persistence path.

Completed archive/analytics consume actual cash flows, not a swap valuation. Original prices missing in historical records may remain unknown; historical data already removed by older versions cannot be reconstructed. Listings/swaps remain in room history, capped by explicit admission at 2000 each and 200 offers per listing rather than silently evicting active or completed entries. Archive retention policy still applies.

## UI
Cash and swap tabs, reviewed terms, explicit payer/receiver and purse impact, responsive native confirmation dialogs, stale revision errors and transaction history. Market activity retains existing room-wide visibility; this is not a new private-negotiation system.

## Rollout
Apply additive migration 005_trade_commit.sql before new backend traffic. Do not deploy over running games or mix old and new clients on the changed confirmation contract. Back up and test migration, inspect existing rooms and wait for a safe maintenance window. Keep this PR unmerged until review and staging gates pass. Existing legacy cash agreements can be reviewed by updated clients; legacy swaps require re-proposal. No production migration has been run by this PR.

## Verification
Run Boundary CI and Final release integration for the exact candidate SHA. Domain tests cover cash negotiation, swaps, bounds, reservations, duplicate confirmation, provenance, competing proposals and cache refresh. Storage failure injection uses a mock Supabase store; SQL integration uses disposable PostgreSQL, Redis integration uses a real Redis test service. These do not establish cross-instance exactly-once durability across partitions. Full responsive/dark-mode visual review, expanded 10–15 manager trade load and live rollout remain separate release gates unless explicitly evidenced in PR results.
