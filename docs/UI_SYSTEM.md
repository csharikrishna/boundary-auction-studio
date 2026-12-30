# UI system — Boundary Auction Studio

## Product direction

Boundary uses a bright, intuitive broadcast sports aesthetic inspired by the IPL Royal Blue Light Theme (default) and Obsidian Dark Mode. Controls follow the **3-Second Rule**: a child or first-time non-technical user should immediately see what is happening, which single action to click next, and what each button means without reading lengthy instructions.

## Semantic Button Color System (Color Psychology)

| Role | CSS Token | Light | Dark | Usage |
|---|---|---|---|---|
| **Action Gold** | `--btn-action` | `#f5b82e` (ink `#0b172a`) | `#facc15` (ink `#09111f`) | **One main action per screen:** `Raise Paddle`, `Create Auction Room`, `Start Auction`, `Play Another Auction`, `Find Me a Room` |
| **Focus Blue** | `--btn-focus` | `#1d4ed8` (ink `#ffffff`) | `#3b82f6` (ink `#ffffff`) | **All active tabs & safe navigation:** Top nav pills, Chat filters, Trade mode tabs, Inspector sub-tabs, `Join`, `Share Results` |
| **Go Green** | `--btn-go` | `#15803d` (`#ecfdf5` soft) | `#22c55e` (`rgba(34,197,94,.15)` soft) | **Positive / live / leading:** `Accept & confirm`, `You're Leading ✓`, `● Live · Return to arena`, `Resume` |
| **Neutral Slate** | `--btn-neutral` | `#f1f5f9` (border `#cbd5e1`) | `#1e293b` (border `#334155`) | **Secondary / helper:** `Downloads ▾`, `My Auctions`, `Cancel`, filters, settings icons |
| **Stop Red** | `--btn-stop` | `#dc2626` (`#fef2f2` soft) | `#ef4444` (`rgba(239,68,68,.16)` soft) | **Destructive / decline / careful:** `End Auction & Rank`, `Permanently release franchise`, `Decline`, `Vote Kick`, `Release seat` |
| **Waiting Gray** | `--btn-disabled` | `#e2e8f0` (ink `#64748b`) | `#1e293b` (ink `#64748b`) | **Disabled state** with a short plain-language reason where helpful |

## Themes

The app-shell exposes `data-theme="light"` (default) or `data-theme="dark"`.

| Token | Light | Dark | Usage |
|---|---|---|---|
| `--bg` | `#f5f8ff` | `#070b14` | Main app canvas |
| `--surface` | `#ffffff` | `#0e1628` | Cards, panels, modals |
| `--surface-2` | `#edf2fb` | `#152038` | Secondary controls and insets |
| `--surface-3` | `#dce6f7` | `#1e2d4f` | Tracks and subtle wells |
| `--text` | `#0b1e4b` | `#f1f5f9` | Primary text |
| `--muted` | `#4b5d82` | `#94a3b8` | Secondary text |
| `--accent` | `#1d4ed8` | `#3b82f6` | Focus accent and active indicators |
| `--warm` | `#c26a08` | `#fbbf24` | Caution/attention accents |
| `--danger` | `#dc2626` | `#f87171` | Errors and rejected states |

## Typography

- Manrope: display headings, CTAs, and high-emphasis figures.
- DM Sans: interface copy and controls.
- DM Mono: room codes, currency figures, and compact numeric metadata.
- System sans-serif fallbacks remain in place when Google Fonts are unavailable.

## Interaction & Layout Rules

1. **One Gold CTA per screen** — never place two competing Action Gold buttons side by side.
2. **One active tab color everywhere** — `--btn-focus` is used across Header, Chat, Trade Desk, and Inspector tabs.
3. **Destructive actions separated** — `End Auction` and `Permanently release franchise` live inside the Controls sheet (`⋯` / gear) in Stop Red, protected by confirmation dialogs.
4. **Plain language over jargon** — use `Max Safe Bid`, `Need <role>`, `Stats`, and `You're Leading ✓`; show text labels alongside status color.
5. **Progressive disclosure** — hide empty-state search bars (Cash Market when 0 listings) and group completed-auction downloads under `Downloads ▾`.
6. **Touch targets & reduced motion** — `>=40px` desktop / `>=44px` mobile primary targets, visible `:focus-visible` outlines, and `prefers-reduced-motion` support across all animations.

## Player image gallery

The active player spotlight uses canonical player IDs from the image manifest, lazy-loads thumbnails, shows source/rights attribution, and falls back to initials or the stock placeholder when no suitable image exists. See `PLAYER-IMAGES.md` and `PLAYER-IMAGE-UX.md`.
