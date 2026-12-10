# voice

<!-- boundary-docs:begin -->
## Module ownership

Browser audio transport.

client.ts owns signaling and media lifecycle; mesh.ts owns direct peer links. Stop microphone capture and release connections on leave, mute or revoked access. No paid provider fallback.

See [repository architecture](../../../../docs/ARCHITECTURE.md) and [agent instructions](../../../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- client.ts
- mesh.ts
- micWave.ts
- stats.ts
- types.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
