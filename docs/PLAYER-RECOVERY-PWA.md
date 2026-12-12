# Player recovery & PWA

Base: main 01a62c07. Separate from experimental player-intelligence PR #24. Adds a pre-issued session credential protocol for explicit joins and rotation; no database migration, lifecycle, financial or ranking policy changes.

The browser remains a client of the authoritative auction. Offline does not imply paused. No offline bidding, background sync of mutations, local private room snapshots or credential recovery by manager name. A local resume hint contains only a room code and is not proof of membership. Server checks remain mandatory. Known expired credentials, cleared site data, another browser profile and explicit sign-out cannot be treated as the same session. Private spectators may need to re-enter their passcode after closing the browser.

## Acceptance matrix

Source review / implemented paths below are not executed physical device tests. Exact-head CI and device acceptance required.

| Case | Required behavior | Verification target |
| --- | --- | --- |
| 1 refresh while waiting | Same seat, latest state | existing + browser |
| 2 refresh mid-lot | Same seat, current lot/price/deadline | existing + browser |
| 3 close and reopen browser | Resume shortcut, server verifies credential | new unit + browser |
| 4 close one of two tabs | Other tab retains presence | existing distributed lease tests |
| 5 all tabs close | Existing room lifecycle rules apply | existing lifecycle tests |
| 6 Android app background | Revalidate after long suspension | new wake helper + device |
| 7 iOS app lock/unlock | Revalidate on visibility return | new wake helper + device |
| 8 back-forward cache | Persisted pageshow triggers recovery | new helper + browser |
| 9 Wi-Fi lost before action | No mutation sent | new transport test |
| 10 network lost mid-bid | Ambiguous result, no automatic replay | existing + browser |
| 11 network lost mid-trade | Reconcile ownership before retry | existing transaction tests |
| 12 network lost mid-chat | No automatic replay; confirmation warning | new client path + browser |
| 13 Wi-Fi to cellular | Reconnect and resync | device |
| 14 airplane mode | Offline state, no reconnect storm | new listeners + device |
| 15 reconnect after missed lots | Latest snapshot not old events | existing + browser |
| 16 socket down but HTTP up | Read fallback; no false live status | existing integration |
| 17 HTTP and socket down | Backoff and recover on network restoration | existing + browser |
| 18 offline cold open / reload | Generic offline page, no private cache | new SW test |
| 19 403/404/410 navigation | Do not replace server errors with offline shell | new SW test |
| 20 private access expires | Clear displayed room, request passcode | new client path + browser |
| 21 host revokes while away | No authority from cached seat | existing auth tests |
| 22 explicit sign-out | Release seat per existing policy; remove resume hint | new unit + existing auth |
| 23 completed while away | Existing archive route; remove active hint | existing + browser |
| 24 room disbanded while away | Terminal notice, remove hint | existing + browser |
| 25 installed app launched | Manifest, icons, explicit resume navigation | device |
| 26 browser denies installation | Normal browser continues | device |
| 27 voice after reconnect | Existing explicit mic consent; no auto-unmute | existing voice tests |
| 28 expired/cleared/different-device credential | Cannot reclaim by name alone | existing auth + manual |
| 29 rotation or explicit room join ACK lost after server commit | Pre-issued credential retained before commit; read-only server membership confirmation promotes it | new integration + browser |
| 30 storage blocked, private/incognito or separate iOS app storage | No guarantee of cross-context identity; avoid claiming account recovery | OPEN device validation |

Browser offline detection is a hint, not proof of server health. HTTP 403/404/410 and actual server responses take precedence. Offline is not an authorization mechanism. The service worker never stores game documents, RSC, or private API responses, and has no background sync queue. Do not automatically reload live auctions on SW update. Installability varies by browser and must be checked on HTTPS, real Chrome/Edge, Android and iOS Safari; app launch may use separate storage.

## Outstanding gates

Explicit join/rotation uses a signed unclaimed credential delivered and saved before the mutation. Only server-confirmed membership promotes it. Web Locks serialize supporting browsers; older browsers have tab-local locking, not a cross-tab atomic guarantee. Lost initial room-creation or automatic matchmaking ACK (before a known room code) remains a separate release limitation. No cross-device recovery, account system, push notifications, offline auctions, or automatic takeover of reserved seats is introduced. Run all CI and physical-device network tests before merging. Retain existing migration and operational acceptance gates.

## Continuous installation and release lifecycle

Every workspace web build generates an untracked unique release stamp (`public/boundary-release.json`); Next inlines that same value into the client. The public JSON response is no-store at Next and Vercel. Five-minute visible checks and wake/online checks (at most once per minute) are independent of service-worker bytes, with one in-flight request and a five-second timeout. The worker uses updateViaCache none and retains its bounded public image cache. No auto-reload on controllerchange. Only a pristine visible homepage auto-refreshes; a sessionStorage per-version guard prevents reload loops. In rooms and other workflows, an explicit notice permits a user-chosen reload. No automatic reload of active bids/trades or drafts. Browser installation remains opt-in, with platform-specific instructions if no native prompt is available. No deployment was performed; verify version freshness on the production domain.

## Ownership continuity

Leave room (keep franchise) is ordinary navigation, not logout. Permanent release requires server authorization. The host's normal roster release waits 60 seconds from server-marked disconnect; reconnect clears the grace timestamp. Existing moderation and vote-kick remain distinct authorized operations. Cold recovery starts a fresh grace if absent. A released franchise retains its purse, players, history, lineup and current bid obligations; stale pending trade agreements are invalidated by existing release logic. An optional snapshot field remembers prior human management, avoiding recalibration of previously managed empty franchises. Legacy already-released empty seats without this marker cannot be distinguished from untouched seats. A takeover claims only an actually free seat; no anonymous takeover by name.

Additional scenarios for acceptance: (31) install prompt accepted, denied or unavailable; (32) same-commit redeploy; (33) update while room open; (34) update while creating room; (35) repeated old release response/rollback; (36) offline during version check; (37) two tabs see new release; (38) browser closes without logout; (39) explicit permanent release; (40) normal roster release targets connected manager; (41) reconnect during release grace; (42) two spectators claim one free franchise; (43) previous manager returns after takeover; (44) empty previously owned franchise with high purse; (45) squad/lineup/active bid inherited; (46) open trade agreements invalidated on release; (47) host departure and host continuity; (48) cold server recovery with disconnected manager; (49) browser denies storage; (50) completed room stays read-only. Exact-head tests and physical devices remain release gates.

### Regression coverage added in this follow-up

Unit checks cover fresh/invalid version stamps and safe auto-reload policy; a server engine regression covers immediate/late release, reconnect cancelling release and previously managed empty-team purse preservation. The HTTP suite tests strict away-release before first connect and explicit spectator identity. The release browser script now checks manifest/icons, real no-store build stamp, homepage resume in a fresh tab, simulated new release inside a room without auto-reload, and pristine-home refresh loop guard. These are automated Chromium checks, not native OS installation or production rollout certification.

The browser suite also exercises a real ownership succession after trading: a manager explicitly releases a populated franchise, a separate browser claims it, and the old credential is rejected. The replacement's purse, player list and host identity are checked against the authoritative pre-release snapshot. The UI discloses inherited assets and any outstanding leading bid before the claim.

## Paired performance follow-up

The same load-test blob was present in main, 7c9d66e and b8c4954. Latest two runtime-identical backend checkpoints nevertheless reported 4.8/9.4 and 7.4/13.6 ms p95; the latter also had slower room creation and lifecycle soak. Separate runners cannot establish causality. CI now runs alternating three-pair baseline/head comparisons for 30/100 clients, recording resources and exact acceptance; use the prior known-good 7c9d66e checkout locally for additional attribution. Removed the redundant full public room projection before socket binding; final snapshot and authorization remain unchanged. No claim of measured improvement before paired results.

### Controlled result and attribution

3511b22 passed both workflows. On the same runner, median p95 main/PR was 4.1/4.1 ms (30 clients) and 8.3/7.8 ms (100 clients), with all 1,080 bid attempts accepted across both versions. No sustained doubling was reproduced. The bid path stages only mutable fields, exports a full compact snapshot (deep clone), confirms the cache write before publishing compact deltas, and releases the lock before ACK. The memory fixture parses the cached snapshot even at an unchanged version; real Redis uses version-conditional reads but currently decodes JSON on the Redis side and separately fences writes. Authorization is checked before and under the lock; retain the second check for revocation safety. The new opt-in profile script attributes per-bid elapsed wall time across phases without changing production code or the comparison fixture. No claim about production Redis, WAN, browser rendering or late-auction history sizes can be made from this test alone.

## Admission and access follow-up (PR #26)
Private room passcode hashes and signed access grants are now generated only after the final room code reservation succeeds, including generated-code collision retries. Automatic matchmaking tries another room only for explicit full/unavailable/disbanded rejections; uncertain storage outcomes stop admission instead of potentially claiming multiple franchises. This does not yet recover a lost initial create/autojoin response across a page reload or network change; that requires a durable, pre-issued admission capability and is not silently retried. Non-expiring r1 spectator grants are retired: spectators must re-enter the passcode to obtain an expiring r2 grant; existing p1 manager credentials remain supported for rotation. Authorized archive exports also reject redirects.
