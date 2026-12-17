# One page — the unified document

ProgrammArtist's Paint and Screens modes edit one page. A page is a single JSON document that holds
both halves of what the two modes work on, so both modes share one document,
one undo stack and one autosave.

```
{
  "format": "page",
  "version": 1,
  "name": "Untitled",

  "canvas": { "width": 390, "height": 844, "background": "#f8f5ef" },
  "layers": [ … ],
  "strokes": [ … ],
  "images": [ … ],
  "paintPages": [
    { "id": "paint-…", "name": "Detail painting", "canvas": { … }, "layers": [ … ], "strokes": [ … ], "images": [ … ] }
  ],
  "sizing": { "linked": true, "scale": true },

  "comments": [
    { "id": "comment-…", "x": 120, "y": 340, "text": "Wider hero?", "author": "Rae", "at": "…", "resolved": false }
  ],

  "tokens": { … },
  "components": [ … ],
  "screens": [ { "id": "screen-welcome", "paintPageId": "paint-…", … } ]
}
```

The painting fields (`canvas`, `layers`, `strokes`, `images`) are the same as a
`.paint` document (v2) — see [`format.md`](format.md). The UI fields (`tokens`,
`components`, `screens`) are the same as a `.ui` document (v1) — see
[`ui-format.md`](ui-format.md). `name` is shared by both halves.

## Paint pages for screens

A page has one **shared painting** in its root `canvas`, `layers`, `strokes` and
`images`, plus an optional `paintPages` array of extra paint pages, each a full
paint half with its own `id` and `name`. A screen’s `paintPageId` chooses what
it paints on:

- missing or `"shared"` reuses the shared painting (the default for every new
  and legacy screen);
- an id in `paintPages` uses that paint page;
- several screens naming the same id reuse that paint page together, so a
  stroke painted for one appears on all of them;
- an unknown id falls back to the shared painting when a page is repaired.

**Screens → Document → Paint page for this screen** picks the active screen’s
paint page. **Give this screen its own paint page** creates a new page as a copy
of the painting it currently shows, **Start a blank paint page** creates a new
empty one, and the picker reuses the shared painting or any existing paint page.
A locked screen refuses these changes.

In Paint mode the studio paints the active screen’s paint page: strokes, layers,
locks, guides, symmetry, image fills and **Paint here** all work on that page.
Layer sizes stay together in Linked mode (resizing the page resizes every paint
page), while in Flexible mode the Paint size fields edit the active screen’s
page. Screens previews, the Presentation viewer, page snapshots, every combined
export (PNG, JPEG, Print, SVG, PDF, HTML/CSS, SwiftUI and the Page bundle) and
painted image fills resolve each screen’s paint page, so two screens with
different paint pages show different paintings. Paint pages and their screen
bindings round-trip in the one page JSON, undo stack, sync and recents.

## Comment pins

A page may carry a `comments` array of **pinned comments**. Each comment is
`{ id, x, y, text, author, at, resolved }` plus, for a pin dropped on a screen,
`screenId` with `x`/`y` in that screen's pixel space; a pin on the paper stores
page coordinates and may carry the `paintPageId` it was dropped on. `author` is
the painter's room name and `at` the time it was written; `resolved` (with
`resolvedBy`/`resolvedAt`) marks a handled pin.

Comments are **overlays**: the pin is drawn over the page — in Paint on the
paper (a screen pin sits on the active screen's fitted rect), in Screens as a
small numbered DOM pin inside that screen's board shell, with the author's name
on hover — and they are listed in the **Comments** sheet of either mode, where
anyone in the room can resolve, reopen or delete a pin. Adding, resolving and
deleting are ordinary undoable page changes, so the existing live ops, tab sync
and autosave carry them; a view-only link sees pins but cannot change them.
Nothing that renders or exports the page (PNG, JPEG, Print, SVG, PDF, Screens
PDF, Screens PNGs, HTML/CSS, SwiftUI, the Page bundle) reads `comments`, so
pins never appear in an export.

## Page size

`sizing` says how the paper and the UI screens relate in pixels:

- **Linked** (`"linked": true`, the default for a new page) keeps Paint's
  `canvas` and every screen at exactly one width and height. Changing the page
  size to 300 × 300 changes the painting and every screen to 300 × 300. A new
  screen created from a device preset resizes the whole linked page, and
  `uiAgent.screen` / `updateScreen` follow the same rule.
- **Flexible** (`"linked": false`) lets the Paint canvas (64–8192 px) and each
  screen (120–2400 px) have their own size. The painting is fitted (contained)
  into a differently sized screen for previews and exports.
- **Scale contents** (`"scale": true`) scales strokes, image rects, layer clips
  and UI node rects/type with the frame when it is resized. **Keep 1:1**
  (`"scale": false`) leaves them where they are, cropping or extending the
  frame instead.

**Page size…** is in the Document menu of both Paint and Screens. The sheet can
switch between Linked and Flexible, set the shared page size, set Paint and the
active screen independently, match one to the other in Flexible mode, and pick
Scale contents or Keep 1:1 for subsequent resizes. A locked screen refuses
resizes that would move it, including linking to a different size. Pages saved
before `sizing` existed open as Linked when Paint and all screens already match,
and as Flexible otherwise (so mismatched legacy pages keep their layout).

## How the two halves show together

- **In Paint mode** the active Screens layout is drawn on the paper **under the
  strokes**: the screen is fitted (contained) inside the canvas, its background
  is not painted (the painting is the page), and its nodes keep their tokens.
  **Document → UI layout under the strokes** toggles it on and off, and the
  quick eye button over the stage toggles the same setting.
- **Quick visibility in both modes.** The eye button over the stage hides or
  shows the UI layout in Paint and the painted layers beneath the screens in
  Screens; its label shows `UI` or `Paint`, its pressed state follows the
  visible setting, and in Paint it stays in sync with the Document menu toggle.
- **Presentation mode.** **Document → Present…** in either mode opens a
  full-screen ink-black viewer over the studio. The page canvas is fitted in the
  centre with the active visible screen (or the first visible one) composited
  over the painted layers; the header carries the ProgrammArtist seal, wordmark and
  screen name at top left and a Close button at top right, and the bottom pill
  holds Previous, Next and an `n of m` counter. Arrow keys, the pill buttons and
  a horizontal swipe move through visible screens only, without changing the
  document, active screen, undo stack or mode; **Esc** or **Close** returns to
  the mode it came from. No editor chrome, handles, guides or selection outlines
  show while presenting.
- **In Screens mode** the painted layers are drawn **under the frames** of every
  screen, fitted (contained) into the screen with no page background, so a
  painted illustration shows inside the screen you are building while the UI
  nodes sit above it.
- **One history.** A stroke and a node change push onto the same undo stack:
  undo in either mode takes back the last change from either mode.
- **One autosave.** The page is saved under a single shelf key (`page`, with a
  localStorage fallback `paint.page`).
- **Clipped layers.** A layer may carry a `clip` rect on the paper
  (`layer.clip = { x, y, w, h }`). The renderer clips that layer's strokes to
  the rect; "Paint here" uses one for the temporary layer of an image node.
- **One lock model.** Painted layers, UI screens and UI frames share `visible`
  and `locked`. Locked paint layers are protected from the Screens side and
  from agents; locked UI frames and screens are protected from editing and
  keep paint strokes out of their mapped page rects in Paint and in PNG, JPEG,
  Print, SVG and PDF exports (`lockedUiRects`). One unified Layers panel shows
  painted layers and UI screens/frames together with owner, visibility and lock
  controls, and it updates from the shared store across modes and tabs.

## Files and extensions

The extension does not choose the mode. Opening a file checks its JSON:

| `format` in the file | What opens |
| --- | --- |
| `"page"` | the page, both halves as saved |
| `"paint"` (older `.paint`) | its painting half, with a fresh default UI half (tokens, starter components, welcome screen) |
| `"ui"` (older `.ui`) | its UI half, with a blank default painting half |

Openers accept `.page`, `.paint` and `.ui` (and `.json`) alike. Saving from
either mode writes the whole page as `format: "page"`, whichever extension the
file carries — `.paint` from Paint, `.ui` from Screens. Reopening either restores
both halves.

On a device that has the older separate documents on its shelf (keys `current`
for the painting and `ui` for Screens), the first run folds them into one page
and saves it under the new key; the old keys are left untouched.

## Exports

Every export includes both halves of the page, using each screen's own paint
page when it has one:

- **PNG, JPEG, Print** — the chosen screen's painted layers first, then that UI
  screen above them, fitted into its paint page canvas the same way the Paint
  underlay fits it.
- **SVG** — the chosen screen's painted layers stay vector paths (masked by
  locked UI frames that share its paint page), then the UI screen is added as
  vector `<text>`, `<rect>` and `<path>` nodes in a `<g class="ui-overlay">`;
  only painted-layer image fills use embedded rasters.
- **PDF** — vector paint paths and vector UI content (text with standard
  Helvetica/Times fonts, rounded rectangles, embedded raster only for painted
  image fills) in the same order, with locked areas clipped out of the paint.
- **Screens PDF** — one PDF with a page per visible screen in board order,
  sized to that screen's `width × height` (`MediaBox` in points), with the
  screen background filling the page, its own paint page fitted behind (locked
  UI areas clipped out), and its vector UI drawn at 1:1 above. Hidden screens
  are skipped and the file is named after the page.
- **Screens PNGs** — one `.zip` (this page's zero-dependency writer) with a
  2× PNG for every visible screen in board order: the screen background fills
  the bitmap, the screen's paint page is fitted behind (lock clipping kept) and
  the UI screen is drawn above. Each file is named after the screen
  (`<screen-name>.png`, then a numeric suffix when two names clash), hidden
  screens are skipped, and the zip is named after the page.
- **HTML/CSS** — the UI screens as sections, with each screen's paint page
  embedded as a base64 PNG behind it (`.screen-paint`, matched by
  `data-paint="<paintPageId>"` when screens use different pages). The handoff
  sheet's **Whole page / UI only** toggle adds or omits the painting.
- **SwiftUI** — the screen views with each screen's paint page embedded as a
  base64 PNG behind the UI (`Image(paintBase64:)`, scaled to fit); **UI only**
  omits it.
- **Page bundle** — one `.zip` built in plain JS (stored entries, no
  dependencies) containing `index.html`, `styles.css`, the painted layers of
  the visible screens as `painted-layers.png` (and `painted-layers-2.png`, … when
  screens use more than one paint page), `<slug>.swift`, `<slug>.ui` and a short
  `README.md`. **Whole page** includes the painted PNG files; **UI only** omits
  them, the `.screen-paint` styles and the SwiftUI painted background. The
  single-file HTML and SwiftUI exports keep their embedded stylesheet and base64
  painting.
- **`.ui` and `.paint`** saves write the whole page JSON, including
  `paintPages` and screen paint page bindings, so reopening keeps both halves.

## Start screen and recent pages

When no page is open (a fresh device with no saved page and no legacy document),
the studio opens on a full-screen start screen instead of a page. The **New**
button in either mode’s top bar opens the same screen over the current page, and
**Continue** closes it again.

The start screen has two tabs above Recent pages:

- **Page sizes** — five blank page templates: Blank paper (1500 × 2000),
  Phone screen (390 × 844), Desktop page (1440 × 900), Poster (1200 × 1800) and
  Sketchbook (1600 × 1600). Every one creates a blank page: a clean painting
  half and one empty screen with the builder’s default tokens, linked so Paint
  and the screen share its size.
- **Template designs** — ready-made screen designs for a page: **Welcome
  screen** (390 × 844, the starter phone screen filled from tokens and
  components) and **Desktop landing** (1440 × 900, a desktop layout built from
  the same tokens and component kit). Choosing one creates a linked page of
  that size with its screen filled with editable nodes.

Opening the start screen starts on **Page sizes**; switching tabs leaves Recent
pages below. Choosing any card closes the start screen.

Recent pages are kept on the device shelf under the `recent` key (localStorage
fallback `paint.recent`). Each entry is `{ id, name, width, height, at, doc }`
where `doc` is the whole page; up to six are stored newest first and the start
screen shows the newest three with name, dimensions and edited time. The
current page is updated in Recent pages as it autosaves; choosing another page
or template keeps the page being left in the list. **Import a page…** reads a
`.page`, `.paint` or `.ui` file and opens it as the current page.

## History

**History** (in either mode's Document menu) keeps named snapshots of the whole
page on the device shelf, under the `snapshots` key (localStorage fallback
`paint.snapshots`). Each entry is `{ id, name, at, thumbnail, doc }`, where
`doc` is the complete page JSON and `thumbnail` is a small combined JPEG of the
painting and the active visible screen. Up to ten are kept, newest first; saving
an eleventh drops the oldest.

Capturing a snapshot only clones the page — it never changes the document or
its undo stack. Restoring one normalizes the saved page and replaces the
current page with `setDocument(doc, { record: true })`, so a single undo brings
back the page from just before the restore. Snapshots can be renamed or deleted
from the History sheet.

## Tabs on the same page

Several tabs on the same device can edit the page at once (for example Paint in
one tab and Screens in another). Each tab gets an origin id and talks over a
`BroadcastChannel` named `paint.page.sync`; when BroadcastChannel is missing it
falls back to a storage-event message under the key
`paint.page.sync.message`.

- **Document changes** are sent only when committed: live drags and the stroke
  under the finger stay local until the gesture commits, then go out as one
  message `{ type: "doc", origin, rev: { time, origin }, doc }`. A receiving tab
  ignores its own origin and any revision that is not newer than its own; the
  newest change wins (ties broken by origin), so two tabs that commit at once
  settle on the same page.
- **Presence** is a `hello` on join, a `presence` heartbeat every couple of
  seconds and a `bye` on unload. A tab with a peer shows a small top-bar line
  such as `2 tabs on this page`.
- **Selection** messages `{ type: "selection", selection: { screenId, nodeId } | null }`
  draw the other tab's selection as a read-only Prussian-blue dashed outline, in
  Screens and on the Paint underlay; clearing it sends `null`.
- **Undo stays local.** A remote document is applied with `record: false`, so it
  never enters this tab's undo stack; a tab's undo and redo still work on its own
  history and the resulting page is synced like any other change.
- The receiving tab shows a short "Updated from another tab." toast and the
  page is still autosaved under the one shelf key.
