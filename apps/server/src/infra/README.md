# infra

<!-- boundary-docs:begin -->
## Module ownership

Coordination, durable storage and service integrations.

roomCoordinator.ts serializes mutations and handles shared leases; redisCache.ts implements cache/lock contracts; supabaseStore.ts persists durable state; auditQueue.ts and bidCheckpoint.ts manage persistence paths; participantSession.ts owns credentials; env.ts, resourceMonitor.ts and webhookDelivery.ts own configuration, telemetry and delivery. Shared Redis failures must not silently split authority.

See [repository architecture](../../../../docs/ARCHITECTURE.md) and [agent instructions](../../../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- auditQueue.ts
- bidCheckpoint.ts
- env.ts
- participantSession.ts
- redisCache.ts
- resourceMonitor.ts
- roomCoordinator.ts
- supabaseStore.ts
- webhookDelivery.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
