# Pending Work & Post-Live-Game Checklist

**Status:** Production `main` (`fcc593c`) is frozen while a live auction is in progress. All release stabilization work is ready on branch `fix/final-release-stabilization` (PR #4).

---

## 1. Production Release Rollout (Blocked Until Live Game Completes)

1. **Confirm no active auctions:** Verify no rooms in Supabase `auction_rooms` have `status IN ('active', 'ready')` (currently `BTMTVV` is active).
2. **Database backup:** Take a Supabase backup / `pg_dump` snapshot and verify recoverability before running migrations.
3. **Apply migration 004:** Run `supabase/migrations/004_auction_archive.sql` on Supabase (`auction_rooms` archive columns, `auction_room_codes` tombstone reservation, immutable archive trigger, 4-arg `save_auction_snapshot` overload, `cleanup_auction_archives` RPC).
4. **Merge PR #4 into `main`:** Merge `fix/final-release-stabilization` -> `main` (triggers automatic Render backend + Vercel frontend deploys).
5. **Post-deploy verification:**
   - Verify `https://boundary-auction-api.onrender.com/health` (`cacheMode: "redis"`, `supabaseEnabled: true`).
   - Verify room creation, live bidding, `/archive`, and PDF/XLSX export downloads.
   - Keep `ENABLE_ARCHIVE_CLEANUP=false` until retention behavior is verified on production, then enable if desired.
6. **Repository closure:** Create stable release tag (e.g., `v0.3.0`) on `main` and delete obsolete feature branches (`fix/auction-snappy-ux`, `fix/final-release-stabilization`).

---

## 2. Audio / Sound System Autoplay & Unlock Fix (After Live Game)

**Observed issue:** Until a user taps/interacts on the website, the Web Audio API `AudioContext` in `apps/web/lib/sound.ts` remains `suspended` (due to browser autoplay policies), so auction sounds (`bid`, `myBid`, `sold`, `unsold`, `tick`, `select`) do not play.

**Root causes in `apps/web/lib/sound.ts`:**
- `attachAudioUnlockListeners()` only attaches `pointerdown` and `keydown` (missing `touchstart`/`click` fallback on stricter mobile browsers).
- `handler()` checks `audioCtx.state === "running"` synchronously right after `void ctx.resume()` (which resolves asynchronously), rather than awaiting `resume()` or listening to `statechange`.
- There is no clear UI state/indicator or one-tap "Enable Sound" prompt when `AudioContext.state === "suspended"` (especially for spectators or passive viewers who haven't clicked yet).

**Planned fix (after current live game finishes):**
1. Update `apps/web/lib/sound.ts`:
   - Attach `touchstart`, `pointerdown`, `click`, and `keydown` unlock listeners and await `ctx.resume()` before detaching.
   - Play a silent 1-sample buffer / short zero-gain oscillator pulse on first gesture where needed for iOS Safari / strict mobile browsers.
   - Export an `isAudioUnlocked()` / `subscribeAudioState()` helper so the UI knows whether audio is blocked (`suspended`) or active (`running`).
2. Update room header / sound toggle (`apps/web/components/auction/RoomHeader.tsx`):
   - Show a subtle "Tap to enable sound" / unmuted status indicator when sound is enabled but `AudioContext` is still `suspended`, unlocking immediately on tap.
3. Verify locally via TypeScript check, unit tests, and production build (no visual QA needed by agent; user will test visually).

---

## 3. Notes for Next Session

- **Visual QA policy:** Do **not** spend time running manual visual/browser screenshot QA; validate everything thoroughly in code, TypeScript, unit/integration tests, and production builds.
- **Experimental research:** PR #2 (`feature/ipl-player-intelligence`) is closed and archived separately under Git tag `archive/ipl-player-intelligence` (`1cd62f1`). Keep it completely separate from `main`.
