# Boundary Auction Studio — UX decisions and recommendations

This document records the intentional interface choices in starter 0.2.1 and the next improvements to prioritize. The reference screenshots supplied by the project owner are preserved in `docs/reference/` and are used as behavioural references, not copied as a pixel-perfect clone.

## Implemented in 0.2.1

### Auction focus
- Keep the active player, role/country tags, base price, current bid and countdown in one primary visual region.
- Place the player photo gallery directly in the active-player spotlight so the photo changes with the auction queue.
- Use five stable thumbnail slots; selecting a thumbnail changes only the photo, never the auction state.
- Display the current bid and time remaining as the most visually prominent live values.
- Keep the franchise purse, squad slots and overseas slots in a separate persistent team panel.

### Image experience
- Use portrait crops with face-friendly object positioning and a local cache when a rights-cleared file is available.
- Show image count, source link, attribution and a clear licensing status.
- Prefer reusable-license candidates when the scraper chooses the five image slots.
- Keep unknown-rights candidates in the review manifest rather than silently presenting them as cleared assets.
- Show a branded initials fallback for pending, missing, invalid or failed photos.
- Use 720-pixel source thumbnails and a 1.5 MB per-file download ceiling to keep the initial cache bounded.
- Lazy-load non-active thumbnails, decode asynchronously and avoid sending referrer headers to remote image hosts.

### Accessibility and responsiveness
- Thumbnail controls are real buttons with labels and `aria-pressed` state.
- Left/right arrows cycle through available images while keyboard focus is inside the gallery.
- The selected-photo counter is announced politely to assistive technology.
- Focus-visible styling is provided and hover motion is disabled for reduced-motion users.
- The gallery narrows on mobile while preserving all five selectable slots.

### Visual system
- User-selectable light and dark themes are persisted locally.
- Use semantic theme tokens for surfaces, borders, text, positive bid, warning timer and error states.
- Reserve the strongest green for valid bidding/positive budget states; use amber for timer warnings and red for invalid/unsold states.
- Keep dense data labels in a consistent mono typeface, with readable body typography for player and team names.

## Recommended next UX work

These items are documented, not represented as finished features in this starter:

1. **Player detail drawer:** expandable player profile with all available images, role, auction set, base price, previous team, and sourced career statistics when the statistics dataset is added.
2. **Admin image review:** approve/reject candidates, compare duplicates, filter by license, edit attribution, and export a rights/attribution report before a public deployment.
3. **Room lobby and host settings screens:** dedicated screens for room creation, joining, team selection, readiness, bid timer, purse, increments and squad constraints.
4. **Squad analysis:** role balance, batting slots, pace/spin mix, overseas allocation and remaining budget visualizations.
5. **Reconnect experience:** explicit reconnecting state, last-synced timestamp, and a safe resume path after browser/network interruptions.
6. **Auction replay:** event timeline with bid history and a player-by-player replay for completed auctions.
7. **Mobile auction ergonomics:** sticky bid action, larger tap targets, condensed activity drawer and a user-selectable reduced-motion setting.
8. **Image prefetch:** preload the next player’s first cached image shortly before the current lot closes, with a bandwidth-aware opt-out.

## UX acceptance checklist

- [ ] Every player card remains usable when no image is available.
- [ ] No unverified photo is described as licensed or rights-cleared.
- [ ] Image changes do not alter bid state, timer state or the current player.
- [ ] Keyboard users can reach and change every available image.
- [ ] Reduced-motion preference is respected.
- [ ] The bid action remains visible and usable at narrow viewport widths.
- [ ] A lost socket connection is visibly distinguished from a completed auction.
- [ ] Team budget and squad limits are visible before a bid is submitted.
