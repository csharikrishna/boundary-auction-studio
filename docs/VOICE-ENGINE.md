# Boundary Voice Engine

## Design and safety

Voice is an optional, audio-only feature. Browser WebRTC media travels directly to Cloudflare Realtime SFU (and Cloudflare TURN when required), not to the Render Socket.IO server. Render handles bounded, authenticated SDP signaling and provider control requests only. The separate /voice namespace never accepts audio packets, video, data channels, files or arbitrary forwarding. No recordings, transcription, AI, new Supabase tables, or persistent audio are introduced. Voice failure must not interrupt the game.

The application uses at most one publishing PeerConnection and one reusable receiving PeerConnection per participant. All received audio tracks share the receiving session; each still has independent playback, volume and local mute. A subscription is negotiated only for a currently authorized publication in the same room and channel. Muted listeners unsubscribe, and the client stops capture on mic-off, disconnect, channel change, or leave. Reconnecting never reopens the microphone automatically. The host may stop a manager's publication or remove their voice access, but cannot remotely activate a microphone. Private calls require an accepted, expiring invitation; switching channel stops previous media. Team channels follow verified team membership. Because the current game supports one manager per franchise, a team channel can contain only that manager until multi-manager teams are supported.

Voice is currently single-instance only. The in-memory membership, channel, moderation and track registries deliberately do not introduce another distributed state system. Do not enable this feature on multiple Render replicas or overlapping deployments until distributed voice ownership and provider cleanup have been validated. Moderation state is ephemeral and expires or resets on restart. A provider outage can delay forced track closure; channel switches and host mutes fail closed on unconfirmed closure, do not describe the system as end-to-end encrypted or guaranteed instantaneous moderation. Voice data is encrypted in transit by WebRTC but routed through a third-party SFU.

## Setup (staging first)

1. Create a Cloudflare Realtime SFU application and a TURN key in the Cloudflare dashboard. Review account activation, current allowance and overage pricing.
2. On Render, configure **server-only** environment variables:
   - ENABLE_BOUNDARY_VOICE=true
   - VOICE_SINGLE_INSTANCE=true (only for a verified single-replica deployment)
   - CF_SFU_APP_ID
   - CF_SFU_APP_SECRET
   - CF_TURN_KEY_ID and CF_TURN_KEY_SECRET (optional but recommended for restrictive networks)
   - VOICE_MAX_MONTHLY_JOINS=300 (range 1–400)
3. On Vercel configure NEXT_PUBLIC_ENABLE_BOUNDARY_VOICE=true and rebuild. Keep the existing API/socket origins. Never prefix provider secrets with NEXT_PUBLIC.
4. Use HTTPS except localhost, with microphone permission and supported WebRTC browser. TURN credentials are short-lived, explicitly revoked at departure when possible, and issued to authenticated managers only; spectators without relay support may be unable to connect on restricted networks.
5. To disable: switch ENABLE_BOUNDARY_VOICE=false and redeploy backend, then remove the Vercel public flag and redeploy. No migrations or changes to auction records are needed. The default configuration is off.

Provider documentation:
- https://developers.cloudflare.com/realtime/sfu/api/
- https://developers.cloudflare.com/realtime/sfu/platform/pricing/
- https://developers.cloudflare.com/realtime/turn/

## Bandwidth and limits

Initial limits: 16 voice members per room, 48 per process, 3 hours per connection, 90 signaling operations/minute per connection, 30 admission attempts/minute per IP. Monthly join allowance reserves a full session at admission; reconnects consume another admission. Production admission requires an atomic Redis quota and rejects requests when Redis is unavailable. Redis data loss can reset the quota; it is not a provider-enforced billing cap. With 300 admissions, a conservative model of 15 received audio tracks at 64 kbps each for 3 hours yields roughly 389 GB SFU egress, before atypical traffic or misuse. This is only an estimate, not a provider-enforced cap. Browser encoding requests 32 kbps mono audio and prefers Opus where supported; actual codec, overhead, silence behavior and relay usage vary. Cloudflare TURN/SFU share the first 1,000 GB of monthly egress under current published pricing; excess costs money. Confirm live provider billing controls and monitor the account, not just application counters. Render still carries SDP, roster messages, heartbeat and provider API traffic; logical signaling counters include roster and RPC acknowledgement payloads, and provider HTTP request-body bytes are recorded separately; TLS, framing and other traffic remain excluded. No claim of zero Render bandwidth or zero charges.

## Acceptance gate before merge/release

Automated tests cover audio-only validation, the adapter's HTTP request shapes (mocked), real Socket.IO namespace authorization and media-reference lifecycle (mocked provider). These do not prove live microphone transport.

Run npm ci, npm run typecheck, npm test, npm run build, and all existing integration CI. On isolated staging with actual SFU/TURN credentials:

- Two authenticated managers join on separate physical devices and networks. Confirm two-way intelligible audio; no capture before explicit permission.
- Test three or more managers, spectators, full room, microphone denial, hardware removal, mobile Chrome/Safari, background/foreground, speaker toggle and individual volume.
- Use a forced relay/restricted network scenario and verify TURN connectivity. Confirm output-device selection only where supported.
- Switch floor/team/private channels; verify no previous-channel audio and no uninvited third-party reception. Decline and expire invitations.
- Host-mute, allow, kick and reconnect. Verify actual received packets stop and microphone does not restart automatically.
- Test server/transport failure, provider timeouts, room completion, seat revocation and tab close; verify no orphan media and no auction mutation errors.
- Check developer tools: RTP is never carried over Render socket frames. Record Render egress and Cloudflare usage for a representative auction. Test a long 10-manager session and memory/CPU under load.
- Verify disabled flags hide controls and reject voice joins; validate mobile header and all legacy bidding/trade flows with voice enabled and disabled.

Keep PR draft until all merge-blocking gates pass. Do not apply production credentials, enable billing, or deploy without operator approval.

## Quality follow-up

- Publish negotiation and discoverability are separated: the browser waits for a connected PeerConnection before reporting readiness. Receiving connections have bounded connection waits, failed subscription backoff, and yield between signaling operations so controls are not queued behind every connection wait.
- Individual manager mute uses the stable seat identity across reconnects; quick mic/speaker buttons and deafen are available. Undeafen never re-enables capture.
- A narrow authoritative seat lookup avoids full room projection for every voice check. Redis shared quota is atomic across clients and has no memory fallback in production.
- CI browser matrix exercises the app with the public voice flag enabled and disabled, including graceful refusal from a disabled voice backend. These tests do not replace live media tests.
- The optimized receiver reconciles all desired publications through batched SFU operations, preserving independent playback by mapping each authorized publication to its receiving mid. Measure CPU, RAM and renegotiation latency under realistic churn before claiming optimal mobile performance.
- Opus DTX and actual wire bitrate are browser/provider-dependent; no guaranteed DTX savings or hard media bitrate enforcement is claimed. Inspect negotiated codecs and RTP stats in live staging.

- Production voice requires Redis. A renewable 30-second singleton ownership lease prevents two active signaling control planes from accepting new media actions during overlapping deployments; renewal failure disconnects voice users. This is not a distributed SFU membership implementation. Existing remote tracks may require provider cleanup or expiry during a network partition, so live rolling-deployment tests remain necessary.
- Unfinished publishing and subscribing SDP negotiations expire after 30 seconds (checked by the sweep). The application limits the cleanup backlog and refuses new admissions under provider cleanup pressure. No promise of instantaneous third-party cleanup is made.
- Voice control egress is counted alongside existing Render resource telemetry. It is an application-level logical payload estimate, not the provider bill. Monitor actual Cloudflare and Render account usage.

## Multi-track optimization and negotiation contract

- A publisher uses a distinct publication track name scoped to its SFU session. The receiver correlates track results by source identity, not response ordering.
- A receiving session is created lazily and reused across subsequent additions. Changes are coalesced in the browser, and obsolete mids are removed in one forced-close operation. Unchanged desired state sends no subscription RPC.
- The server validates every requested publication against the current room/channel and publication identity. A per-member negotiation token holds the receiver mutation boundary until the answer is accepted; stale tokens cannot complete another offer. Unknown or partial outcomes retire the session, inspect known allocations, and queue unconfirmed closures rather than repeating tracks/new. Session inspection cannot recover lost SDP; any allocation not visible in an uncertain response is reclaimed by endpoint shutdown/provider expiry.
- Closing a source publication stops its media forwarding. Its subscribers reconcile their own receiving sessions, avoiding cross-owner mutations during SDP exchanges. If source closure fails, affected voice connections are disconnected and cleanup is retried. Forced closure is not guaranteed during provider/network outages.
- The receiver is rotated after 28 cumulative allocations to bound inactive SDP sections; the audio-only SDP validator caps section count and bytes. Deafen or removal of the last desired track closes the receiving connection. Channel changes retire both publishing and receiving connections.
- Full-roster updates are serialized once for telemetry per channel and deduplicated; clients coalesce reconciliation and sample receiving stats once, skipping hidden-tab samples. The separate Socket.IO physical connection is retained intentionally for game/voice fault isolation. No new dependency, Supabase schema or media path through Render is introduced.

### Deterministic architectural comparison (not a production benchmark)

For ten managers with every microphone published and all nine remote tracks subscribed:
- Before: 10 PeerConnections per manager (100 total); nine independent receiving sessions per manager.
- After: 2 PeerConnections per manager (20 total), an 80% reduction in steady-state connections.
- Initial nine-track receiving batch: 3 SFU requests (create session, add tracks, answer) instead of 27, an 88.9% reduction in setup request count for a fully available initial roster. Incremental joins use the existing receiver with a separate batched negotiation if required. Actual traffic varies with join timing and churn.
- Audio track fan-out and media bitrate are not reduced merely by consolidating connections. Measure actual traffic, packet loss, CPU, memory and mobile battery usage in live staging.

Provider references: https://developers.cloudflare.com/realtime/sfu/api/ and https://developers.cloudflare.com/realtime/sfu/concepts/negotiation/ .
The new protocol replaces the previous draft-only single-track RPCs. Deploy the paired frontend/backend together before enabling flags.
