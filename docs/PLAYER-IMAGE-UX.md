# Player image UX decisions

## Implemented in the starter

- Five-position thumbnail rail under the active player's portrait.
- Clicking a thumbnail changes the hero image without changing auction state.
- Image metadata is fetched by canonical player ID, so names with punctuation or international characters do not affect identity matching.
- The chosen image shows a source link and a clear `LICENSED SOURCE` or `SOURCE REVIEW` marker.
- The active photo uses a portrait-oriented crop with face-friendly positioning; the UI does not modify the original cached asset.
- Pending, missing, and broken image states fall back to player initials rather than a broken-image icon.
- The layout collapses gracefully on mobile; five thumbnails remain available.
- `alt` text uses the player name, and non-selected thumbnails are lazy-loaded.
- Light and dark themes use the same image treatment, with theme-aware borders, placeholders, and text.

## Recommended next UI improvements

1. Add a player-detail drawer with career stats, auction set, base price, source links, and all five candidate photos.
2. Add keyboard support (left/right arrows) for image selection and bid shortcuts only when focus is not inside an input.
3. Add an admin image-review screen with approve/reject controls, duplicate detection, license filters, and attribution export.
4. Add image quality filters for minimum dimensions, face crop, portrait/full-body preference, and current/previous team jersey relevance.
5. Avoid showing a random web result as an authoritative identity match. Use the source/rights status and allow administrators to correct false matches.

## Deliberately not done

- The scraper does not use face recognition to identify a person. It ranks textual metadata and image properties only.
- The app does not generate synthetic player headshots.
- The app does not claim that five usable photographs exist for every player.

## Additional UX updates in 0.2.1

- Keyboard left/right arrows cycle through available photos while focus is inside the gallery.
- The selected thumbnail exposes `aria-pressed`, and the hero counter is announced politely to assistive technology.
- Left/right arrow keys cycle through available images; focus-visible styling and reduced-motion handling are included.
- Broken image URLs are de-duplicated in the failure state and the gallery falls back to the next available image.
- The image worker ranks a wider candidate pool, then prioritizes reusable-license candidates before filling remaining review slots. This avoids allowing an unverified preview to displace a usable rights-cleared photo merely because its text score is higher.
