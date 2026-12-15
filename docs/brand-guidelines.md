# ProgrammArtist — brand guidelines

ProgrammArtist is one product with two modes: **Paint** for drawing and **Screens** for building interfaces on the same page. The identity is a printmaker's table: ink-black chrome, a warm sheet, letterpress labels, seal red for the hand and Prussian blue for the agent.

## Name and voice

- **Product:** ProgrammArtist, one word with a capital P and a capital A. **Modes:** Paint and Screens, both capitalised.
- **Tagline:** *One paper for two painters.*
- **Descriptor:** One page, two tools — draw in Paint, then build the screens in Screens.
- **Voice:** quiet, precise, craft-first. Short sentences; plain verbs; print-room words like sheet, paper, ink, seal, plate and proof. No hype, no exclamation marks, no emoji.
- **Labels:** sentence case for actions ("Add a layer", "Save snapshot"); Title Case for sheet and section titles ("Code handoff", "Page size").

## Mark and lockup

- **Seal:** a small square in seal red carrying the cream serif letter **P**. It is the product mark in the top bar, start screen, Presentation and app icon.
- **Wordmark:** ProgrammArtist set in the serif face (New York on Apple devices; Georgia fallback).
- **Lockup:** seal followed by wordmark, 8–12px apart, optically centred. Never use an "S" seal or a "Screens" wordmark as a separate brand: Screens is a labelled mode of ProgrammArtist.
- **Clear space:** at least the height of the seal's letter on every side.
- **Minimum size:** seal 24px; seal + wordmark 160px wide.
- **On busy images:** place the lockup on ink or paper, never directly on a drawing.

## Colour

| Role | Token | Value | Use |
| --- | --- | --- | --- |
| Studio ink | `--ink` | `#12110f` | Main chrome, top bar, Presentation |
| Raised ink | `--ink-2` | `#191714` | Docks, sheets, cards |
| Soft ink | `--ink-3` | `#221f1a` | Hover surfaces, inputs on cards |
| Paper | `--paper` | `#f4eee1` | Selected tabs, export badges, seal letter, focus ring |
| Primary text | `--text` | `#ede6d8` | Titles and labels |
| Secondary text | `--text-soft` | `#d4ccbd` | Body, controls |
| Muted text | `--muted` | `#a79e90` | Hints, metadata, field labels (AA on ink) |
| Seal red | `--seal` | `#b33a2b` | Primary action, hand, active borders |
| Seal text | `--seal-text` | `#e69583` | Links and small red text on dark (AA) |
| Prussian blue | `--prussian` | `#4a6fa5` | Agent presence, AI controls, remote selection |
| Prussian text | `--prussian-text` | `#c2d2ea` | Agent labels on dark |
| Danger | `--danger-text` | `#f29a84` | Destructive text and errors on dark |
| Line | `--line` | `rgba(237, 230, 216, 0.14)` | Dividers and control borders |

Keep the drawing or screen as the only saturated colour on screen. No gradients, no glass, no rainbow of format badges. Each export format is a paper badge in the serif face.

## Typography

- **Serif (New York, Georgia fallback):** wordmark, sheet titles, section titles, start screen names, export badges.
- **Sans (SF Pro / system sans):** labels, buttons, fields, data, code-adjacent UI.
- **Scale:** body 15–16px; inputs 16px on mobile; control labels 12–14px; never below 11px for readable UI text; line height 1.4–1.55.
- **Numbers:** tabular figures for sizes, counters, opacity and metadata.

## Icons and controls

- One outline family: 1.75px stroke, round caps and joins; 16px inside compact controls, 20px in sheets and toolbars.
- Decorative icons are `aria-hidden`; icon-only controls carry a visible or accessible name and expose state with `aria-pressed` / `aria-selected`.
- Touch targets are at least 44×44px, with at least 8px between separate controls where possible.
- Pressed feedback is a small scale or surface change within 150ms; focus is a 2px paper ring with 2px offset.
- Sheets are dialogs: sticky title bar, 44px close button, focus moves into the sheet, Escape closes and focus returns to the opener.

## Motion

- Shared tokens: `--dur-fast` 140ms, `--dur` 200ms, `--dur-slow` 300ms, `--ease` standard, `--ease-out` for arriving sheets.
- Sheets slide up from the bottom and fade the scrim; Presentation fades in; pressed controls scale to 0.96–0.98.
- Never animate layout properties; respect `prefers-reduced-motion`.

## Assets and files

- `favicon.png` and `apple-touch-icon.png` are the installed raster marks; `icon.svg` is the flat vector source.
- `docs/cover.svg` and `docs/architecture.svg` use the same palette and type.
- `manifest.webmanifest` and `index.html` metadata describe ProgrammArtist and both modes.
- Core tokens live at the top of `css/styles.css`; update this document first when the palette, type or lockup changes.

## Legacy technical names

The repository and preview URLs (`greatrb/paint`, `paint-17lh.freemilk.app`), the `.paint` file extension, storage keys (`paint.*`) and script handles (`paintAgent`, `window.paint`, `PaintStore`, `PaintView`) keep the word "paint" so existing pages, scripts and clients continue to open and work unchanged. They are technical identifiers, not the product name: user-facing copy and artwork always say ProgrammArtist.
