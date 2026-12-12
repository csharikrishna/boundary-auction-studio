<!-- boundary-docs:begin -->
# Environment configuration

The checked-in [root example](../.env.example) and [web example](../apps/web/.env.example) are the setup starting points. They are not secret stores. Actual runtime reads can also occur in feature modules and deployment configuration.

- API configuration: port, allowed frontend origins, admin credential and trusted proxy configuration. Only allow expected origins; never enable local-only bypass remotely.
- Storage: Redis coordination and optional Supabase durable storage; service role keys, Redis URLs and stable participant session secrets are server-only.
- Browser: NEXT_PUBLIC values are public build-time configuration. Set API/socket/CDN endpoints for the actual deployment.
- Voice: server ENABLE_BOUNDARY_VOICE, VOICE_SINGLE_INSTANCE and VOICE_MODE; frontend NEXT_PUBLIC_ENABLE_BOUNDARY_VOICE. Default off; p2p uses no SFU or TURN secrets. Optional sfu requires separate provider configuration. See [voice guide](VOICE-ENGINE.md).
- Resource budgets and archive/checkpoint flags: use documented safe defaults and check [operations](OPERATIONS.md) before enabling cleanup or checkpoint storage.
- WebSocket compression: `WS_COMPRESSION_CONCURRENCY` defaults to 4; supported overrides are 8, 16 and 32 (invalid values use 4). Compression threshold, negotiation and security controls are unchanged. In synthetic Redis burst tests 32 reduced tail latency without increasing observed socket egress, but fresh memory and REST results were mixed. Enable only after deployment-specific CPU, RAM, REST, bid and bandwidth qualification; rollback to 4. No automatic tuning or production rollout.
- Image-enrichment credentials are optional offline maintenance configuration, not dependencies of the AI rival engine.

## Example key inventories

The following lists track declared keys, not all environment variables read by Node or hosting platforms. No values or credentials are copied. CI additionally checks static process.env reads in the central server settings and web URL resolver against the corresponding examples. Feature-specific or dynamically read keys still require review.

<!-- root-env:begin -->
- ALLOW_LOCAL_ADMIN_BYPASS
- AUCTION_ARCHIVE_RETENTION_DAYS
- AUDIT_QUEUE_MAX_BYTES
- CDN_BASE_URL
- CF_SFU_APP_ID
- CF_SFU_APP_SECRET
- CF_TURN_KEY_ID
- CF_TURN_KEY_SECRET
- CORS_ALLOW_VERCEL_PREVIEWS
- DATABASE_URL
- ENABLE_ARCHIVE_CLEANUP
- ENABLE_BOUNDARY_VOICE
- ENABLE_COMPACT_BID_CHECKPOINTS
- FRONTEND_ORIGIN
- IMAGE_ALLOW_UNVERIFIED_DOWNLOAD
- IMAGE_SCRAPER_CONTACT
- IMPORT_ADMIN_KEY
- LOCAL_CACHE_MAX_BYTES
- NEXT_PUBLIC_API_URL
- NEXT_PUBLIC_CDN_URL
- NEXT_PUBLIC_ENABLE_BOUNDARY_VOICE
- NEXT_PUBLIC_SOCKET_URL
- NODE_ENV
- PARTICIPANT_SESSION_SECRET
- PORT
- REDIS_URL
- RENDER_OUTBOUND_MONTHLY_GB
- SERPAPI_KEY
- SUPABASE_SERVICE_ROLE_KEY
- SUPABASE_URL
- THESPORTSDB_KEY
- TRUST_PROXY_HOPS
- VOICE_MAX_MONTHLY_JOINS
- VOICE_MODE
- VOICE_SINGLE_INSTANCE
- WS_COMPRESSION_CONCURRENCY
<!-- root-env:end -->

<!-- web-env:begin -->
- NEXT_PUBLIC_API_URL
- NEXT_PUBLIC_CDN_URL
- NEXT_PUBLIC_SOCKET_URL
<!-- web-env:end -->
<!-- boundary-docs:end -->
