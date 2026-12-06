# UI system — Boundary Auction Studio

## Product direction

Boundary uses a premium sports-operations aesthetic: restrained surfaces, high information density, clear hierarchy, crisp tables and strong action states. It deliberately avoids copying the reference product's brand assets or exact composition.

## Themes

The app-shell exposes `data-theme="dark"` or `data-theme="light"`. Shared CSS custom properties ensure cards, borders, text and status colours switch together.

| Token | Dark | Light | Usage |
|---|---|---|---|
| `--bg` | `#0d1210` | `#f1f4ef` | Main app canvas |
| `--surface` | `#131a17` | `#ffffff` | Cards, sidebar, panels |
| `--surface-2` | `#18211d` | `#f7faf6` | Secondary controls |
| `--surface-3` | `#202a25` | `#edf2eb` | Insets and icon wells |
| `--text` | `#f0f5f1` | `#18221c` | Primary text |
| `--muted` | `#93a49a` | `#64746a` | Secondary text |
| `--accent` | `#b3f47b` | `#8bcf52` | Primary action and active states |
| `--warm` | `#d5a85b` | `#a97729` | Caution/attention accents |
| `--danger` | `#f07068` | `#cf5b53` | Errors and rejected states |

## Typography

- Manrope: display headings and high-emphasis figures.
- DM Sans: interface copy and controls.
- DM Mono: room codes, labels, and compact numeric metadata.
- System sans-serif fallbacks remain in place when Google Fonts are unavailable.

## Interaction states

- **Live:** accent dot and explicit `LIVE` label.
- **Connected:** green/positive indicator plus text.
- **Connecting/offline:** warm or danger indicator plus text; never rely on colour alone.
- **Timer warning:** warning treatment when the remaining seconds are low.
- **Sold:** success state with team and final price.
- **Unsold:** neutral result state, visually distinct from an error.
- **Disabled bid:** explainable through purse, squad capacity or overseas-slot constraints.

## Layout guidance

- Desktop: persistent navigation rail, top toolbar, four KPI cards, auction/player column plus team command panel, then analytics/feed sections.
- Tablet: collapse the navigation rail and stack the auction/team panels.
- Mobile: keep player, bid value, countdown and bid action in the first viewport; stack squad and analytics content below.
- Keep tables horizontally safe; allow controlled overflow rather than compressing monetary data until unreadable.

## Implementation rules

1. Prefer existing theme tokens over hard-coded component colours.
2. Keep light and dark contrast equally intentional; do not implement light mode as a simple inversion.
3. Use text labels alongside status colour.
4. Preserve visible keyboard focus and minimum 40px touch targets for primary actions.
5. Add reduced-motion handling before introducing animated auction transitions.
6. Use the reference screenshots for behaviour and information hierarchy, not for copying logos, illustrations or proprietary styling.


## Player image gallery

The active player spotlight includes a portrait stage with five selectable thumbnail slots. The image manifest is keyed by canonical player ID, not display name. The gallery surfaces reusable-licensed assets or operator-downloaded local assets, shows source/rights status, lazy-loads thumbnails and falls back to player initials when no suitable image exists. Missing photos are a supported data state, not a UI error. See `PLAYER-IMAGES.md` and `PLAYER-IMAGE-UX.md`.
