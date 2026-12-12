# lib

<!-- boundary-docs:begin -->
## Module ownership

Typed clients, presentation helpers and pure utilities.

api.ts preserves the public REST facade; apiTransport.ts owns requests, immutable per-request authorization, header-scoped deduplication, ETags, credential-scoped caching and allowlisted public edge fallback; interactionFeedback.ts owns confirmed-event haptic patterns; apiUrls.ts owns API/socket/CDN URL and image resolution; types.ts mirrors public contracts; roomBootstrap handles initialization; scopedPoolCache.ts owns the bounded pool cache and request generation; analytics, squad, orbital, audio, trade and ZIP helpers stay focused.

See [repository architecture](../../../docs/ARCHITECTURE.md) and [agent instructions](../../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- api.ts
- apiTransport.ts
- apiUrls.ts
- auctionAnalytics.ts
- auctionAudioEvents.ts
- interactionFeedback.ts
- orbitalLayout.ts
- pwaUpdate.ts
- roomBootstrap.ts
- roomRecovery.ts
- scopedPoolCache.ts
- sound.ts
- squadCard.ts
- squadUtils.ts
- teams.ts
- tradePresentation.ts
- types.ts
- voice/
- zipClient.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
