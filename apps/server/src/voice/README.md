# voice

<!-- boundary-docs:begin -->
## Module ownership

Isolated voice signaling and optional media-provider integration.

gateway.ts owns room permissions and voice lifecycle; mesh.ts authorizes direct P2P grants; provider.ts supports optional SFU. No audio through Render in P2P mode; free STUN does not guarantee universal NAT connectivity. Never log credentials or expose private channels.

See [repository architecture](../../../../docs/ARCHITECTURE.md) and [agent instructions](../../../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- gateway.ts
- mesh.ts
- provider.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
