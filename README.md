# ProgrammArtist

![ProgrammArtist — one paper for two painters](docs/cover.svg)

**One paper for two painters, and a screen builder beside it.** Draw with a finger
or the Apple Pencil, drive the same drawing from an agent, and export it as PNG,
JPEG, Print, SVG, PDF or the `.paint` file itself — which reopens every stroke, not
a picture of them. Switch to **Screens** in the top bar to build interfaces from
frames, stacks, text, buttons, images and tokens, with reusable components and
variants, exported as HTML/CSS, SwiftUI, Screens PDF or a page bundle.

**Repo:** [ProgrammArtist on GitHub](https://github.com/greatrb/paint) ·
**Live:** [ProgrammArtist](https://paint-17lh.freemilk.app/)
**Promo:** [30-second film, 16:9](docs/promo/programmartist-promo-30s-16x9.mp4) ·
[vertical cut, 9:16](docs/promo/programmartist-promo-30s-9x16.mp4)

## What it is

ProgrammArtist is a drawing app for a person and an agent, built around one decision: **a
drawing is not pixels. It is strokes and layers**, each with a colour, a width, a
pressure curve, an author and a place in the order.

That decision pays for itself everywhere. The same file is an honest 1× PNG, a
300 dpi print, an SVG with one path per stroke, a vector PDF page, and a `.paint`
file you can open tomorrow and keep drawing. An agent paints with the same
commands a finger does, and every mark it makes is one undo step in the same
drawing — never an image pasted over the top of it.

This is step one: a zero-build web app that runs in the preview on iPhone and Mac.
The format, the commands and the schema in [`spec/`](spec/) are the contract a
native SwiftUI port will read next.

## The example drawing

A fresh device opens on the start screen; choose a template or a recent page to
begin. The example is always there: **Mist Mountains**, a landscape drawn
entirely as commands — washes, ranges, mist, pines, a boat, birds and a red
seal. Nothing on it is a picture — every mark is a stroke you can undo,
recolour, hide or lock.

- **Draw.** One finger on the paper, or the Pencil. Two fingers pan and zoom.
  Pick watercolour from the dock and drag once; then press harder with the Pencil.
- **Paint the example.** **Document menu → Paint the example** replays the whole
  landscape stroke by stroke and leaves it as an ordinary drawing (one undo).
- **Let the agent paint.** **AI → Agent**, then `paintAgent.stroke({…})` in the
  console, or copy the starter script. The stroke lands on an AI layer, the
  command log shows it, undo takes it back.
- **Export.** PNG, JPEG, Print at 300 dpi, SVG with one path per stroke, a vector
  PDF, and the `.paint` file itself. Open the `.paint` again: every stroke is
  still there.

The example is written as a command script in `js/demo.js`, so the same picture
is what a script, an agent and a person can all paint. The tests replay it to
prove that.

## Security

The project is public, so its threat model is written down rather than assumed.
Two rules explain the shape of it.

**A collaboration link is a password.** `#room=<id>` is 128 random bits and is
the only thing standing between a stranger and a page. It is not an account, it
can be revoked from the Share sheet or ends when the room expires, and anyone
holding it can edit unless it is the separate view-only link, which can watch
live but cannot change the page. The Share sheet can also put a room passphrase
on top: the server then checks it on every request, and the passphrase itself is
kept nowhere — not in the page, the link or this browser. Everything that follows
from that is in [Accepted limitations](#accepted-limitations): no per-person
permissions, no moderation beyond the caps.

**Page content is untrusted input.** Once a link is shared, someone else authors
the text that your editor renders and your exports contain. So:

- Ops may not name `__proto__`, `constructor` or `prototype`, in a path segment
  or inside a value, and every write is an own data property. Token groups and
  names on the prototype chain are dropped on load and refused by the agent;
  without that, one participant could poison `Object.prototype` for every other
  participant and for the server, which applies the same ops.
- A page name, token value, node text, colour, image data or screen background
  is escaped or neutralised at every boundary it crosses: CSS declarations, CSS
  and Swift comments, Swift string literals, HTML text and attributes, SVG
  attributes, and the `<script>` of the exported prototype. A shared page whose
  nodes are nested past the depth cap is repaired instead of overflowing a
  stack, and the room document is normalised before it is adopted.
- The server serves an **allowlist**, not the repository: `index.html`, the
  studio's own files and the specs. `server/`, `tools/`, `promo/`, dotfiles,
  `package.json` and the `Dockerfile` answer `404`, so a stray key or note cannot
  be read from the web. The check runs on the decoded, resolved and real path
  after encoded slashes and dot segments are stripped, and symlinks may not
  step outside it.

What is deliberately **not** defended against, since it would be a false
promise: a compromised device or browser, someone who is given the link, and
volume-based denial of service from many machines at once. The caps bound what a
single address can consume; they are not a CDN.

### Repository settings only the owner can turn on

These are GitHub settings, not files, so they must be switched on in the
repository's own settings. Each one is a real protection against someone else
taking over the code:

1. **Settings → Code security → Secret scanning** and **Push protection** — on.
   A key pasted into a commit is refused before it is pushed, and any that lands
   is reported privately.
2. **Settings → Code security → Dependabot alerts** and **Dependabot security
   updates** — on. [`dependabot.yml`](.github/dependabot.yml) then keeps
   `playwright`, the pinned Docker digest and the pinned action SHAs current.
3. **Settings → Rules → New branch ruleset** for `main`: require a pull request,
   require the `tests` and `codeql` checks to pass, block force pushes and block
   deletion. This is what stops a compromised token from rewriting `main`.
4. **Settings → Code security → CodeQL** — the workflow in
   [`.github/workflows/codeql.yml`](.github/workflows/codeql.yml) runs it, and
   the ruleset above should require it.
5. **Settings → General → Pull requests** — squash or rebase only, and delete
   branches after merge.
6. **Settings → Access** — two-factor authentication on the account, no
   long-lived personal access tokens with write scope; prefer a fine-grained
   token that expires.
7. **Advisories** — private vulnerability reporting is on, so
   [`SECURITY.md`](SECURITY.md)'s link works.

What is already enforced in the repository itself: actions pinned to commit SHAs
(a tag can be moved to different code), `permissions: contents: read` at the top
of every workflow with write granted only to the one step that commits the promo
film, `persist-credentials: false` so a checked-out token is not left in the
working tree, `npm ci --ignore-scripts` so a dependency's install hook cannot
run, the container base image pinned by digest and running as the unprivileged
`node` user, and `.gitignore`/`.dockerignore` refusing the usual secret shapes
before they can be committed or copied into an image.

## What it does

| | |
| --- | --- |
| **Brushes** | Pen, marker, pencil, chalk, watercolour and airbrush, plus an eraser that only takes away its own layer's pixels. Size, opacity and a pressure curve (Soft, Natural, Firm) are per brush. |
| **Curve pen** | Curve in the dock places anchors by tapping and pulls symmetric Bézier handles by dragging from a point, with a live smooth preview. Tap the first point or press **Done** to close it, double-tap to finish it open, or press **Escape** / **Cancel** to discard it. The finished curve is stored as an ordinary sampled pen stroke — one undo step, same locks, exports and image fills — with the curve brush's size, opacity, colour and pressure curve. |
| **Eyedropper** | Eyedropper in the dock picks the colour under a tap from the rendered paper — painted layers and the visible UI layout together — and sets it as the current brush colour, updating the custom colour field and showing the picked hex in a short toast. Picking changes no strokes and adds no undo step, and tapping blank paper picks the paper colour. |
| **Recent colours** | The Brush sheet shows a Recent row of the last eight colours used to paint, selected from the palette or custom picker, or picked with the Eyedropper — newest first without duplicates. Tapping a recent swatch makes it the current colour, and the row persists across reloads on the device. |
| **Shape tools** | Line, Rectangle and Ellipse sit beside Curve in the dock. Drag on the paper for a live brush-matched preview; release to commit one undoable sampled pen stroke — lines open, rectangles and ellipses closed — with locks, symmetry, exports and image fills applying as to any other stroke. |
| **A finger or the Pencil** | One finger draws, two fingers pan and zoom, the Pencil varies width with pressure, and a palm that lands while the Pencil is down is ignored. The live stroke is rehearsed over a copy of the paper, so a translucent brush and the eraser look right before you lift. |
| **Layers** | Add, hide, lock, fade, blend, duplicate and delete. Each layer says who made it: Human or AI. A locked layer refuses the agent. Duplicating a layer copies its properties, strokes and pictures directly above it as one undo step. |
| **Guides** | A grid, thirds and the centre for alignment, and symmetry (vertical, horizontal, both, or Radial with 4, 6 or 8 repeats around the page centre) that mirrors or rotates every stroke as it is drawn. Radial copies are ordinary strokes on the same layer, undo with the original, and flow through locks, exports and image fills; the axes are guide lines on the overlay and are never exported. |
| **Undo and redo** | Every mark, from either painter, is one step back. |
| **Exports** | PNG at 1×, 2× or 3×; JPEG at the quality you choose; a 300 dpi print on A4, A5 or Letter; SVG with one `<path>` per stroke; a vector PDF page; the `.paint` file itself. |

## The format

A `.paint` file is a JSON document of layers, strokes and placed pictures — in
version 2, with a migration from version 1. The whole contract is in
[`spec/format.md`](spec/format.md), the same shape in
[`spec/schema.json`](spec/schema.json), and the command protocol in
[`spec/commands.md`](spec/commands.md).

One rule explains most of the exports: an **eraser removes pixels**, and a path
cannot say what it removed. A layer that holds an eraser is therefore flattened
to a picture in SVG and PDF; everything else stays a path. Everything is drawn
in `z` order inside its layer, so a stroke may sit above or below a picture.

## The agent channel

Open **AI → Agent**. There are three ways in, all writing the same commands:

1. **This chat's agent.** The console has `window.paintAgent`; **copy starter
   script** puts a first drawing on the clipboard. Every call lands on the undo
   stack and in the visible command log, and the paper repaints at once.
2. **Ask AI.** Your own picture-model key, kept in this browser only (never in
   the drawing). The picture lands on an AI raster layer, so you can hide, lock or
   undo it. If you never add a key, the other two ways still work.
3. **Import.** Choose or paste a `{ "commands": [ … ] }` script and replay it
   stroke by stroke with a scrubber, then Keep or Discard. A `.paint` file opens
   as a drawing instead.

```js
paintAgent.createLayer({ name: "Study", owner: "ai" });
paintAgent.stroke({
  points: [[270, 1400], [750, 560], [1230, 1440]],
  color: "#c73e1d", width: 18, tool: "watercolor", pressure: 1.2
});
paintAgent.shape({ kind: "ellipse", rect: { x: 390, y: 360, w: 720, h: 800 }, fill: "#f3b455" });
```

`paintAgent.describe()` is the whole contract, and the **Agent** panel copies it.

## One page, two modes

The Paint and Screens modes share one page document: the painted layers, strokes and placed
images live beside the Screens tokens, components and screens in the same JSON.
Switching modes no longer swaps documents — every stroke and every node change
is part of the same page, one undo stack and one autosave.

- **Start screen and templates.** On a fresh device (or with no page open) a
  full-screen start screen opens over the studio with the ProgrammArtist seal, the line
  “One page, two tools” and two tabs. **Page sizes** offers five blank page
  templates — Blank paper, Phone screen, Desktop page, Poster and Sketchbook —
  each creating an empty linked page at that size; **Template designs** offers
  ready-made screens — Welcome screen (phone) and Desktop landing — built from
  the same tokens and component kit and ready to edit. Below them are the three
  most recent pages; phone shows one scrollable column and tablet two columns.
  Each card has a miniature preview, name and size. The **New** button in either
  top bar opens the start screen again, with **Import a page…** and **Continue**
  in the footer; choosing a card creates that page, and choosing a recent page
  opens it with the page being left kept in Recent pages.
- **In Paint mode** the active Screens layout is drawn under the strokes, fitted
  to the paper; **Document → UI layout under the strokes** shows or hides it.
- **Quick visibility.** The eye button over the stage hides or shows the UI
  layout in Paint and, in Screens, hides or shows the painted layers underneath;
  the button's icon, label and pressed state follow the active mode and stay in
  step with the Document menu toggle.
- **In Screens mode** the painted layers show beneath every screen's frames, so a
  painted illustration sits inside the interface you are building.
- **Per-screen paint pages.** Each screen can paint on the shared page every
  screen starts with, reuse another screen's paint page, or have its own unique
  paint page — a copy of the painting it shows, or a blank page — chosen from
  **Screens → Document → Paint page for this screen**. Paint mode edits the
  active screen's paint page; the Screens board, Presentation, image fills and
  every PNG, JPEG, Print, SVG, PDF, Screens PDF, HTML/CSS, SwiftUI and Page bundle export
  composite each screen over its own painting. Switching a screen back to
  **Shared painting** leaves its old paint page available for reuse, and every
  painting and screen binding stays in the one page document and undo stack.
- **One history**: undo in either mode takes back the last change from either
  mode, and one save keeps both halves.
- **Mode-agnostic files**: opening accepts `.page`, `.paint` and `.ui` alike and
  reads the format from the JSON. Older `.paint` and `.ui` files still open,
  with the missing half filled in; saving from either mode writes the whole page
  (see [`spec/page.md`](spec/page.md)).
- **One page size**: Paint and Screens share the same pixel width and height by
  default (Linked) — set the page to 300 × 300 in either mode and both the
  painting and every screen are 300 × 300, in the same orientation.
  **Document → Page size…** switches to Flexible for independent Paint/screen
  sizes, matches one to the other, and chooses **Scale contents** or
  **Keep 1:1** for what happens to strokes and nodes when a frame is resized.
  Legacy pages with mismatched halves open as Flexible.
- **Tabs stay in sync**: open the page in two tabs and committed changes appear
  in the other without a reload (BroadcastChannel, with a storage-event
  fallback). A small top-bar presence line counts the tabs on the page, the
  other tab's selection shows as a read-only dashed outline, and undo stays
  local to each tab ([`spec/page.md`](spec/page.md)).

## Screens — the builder mode

The same studio has a second mode, switched from the two-icon control in the top
bar. Paint mode stays a drawing app; **Screens** is a screen builder for web and app
interfaces that follows the same decision: a design is a document, not a
screenshot.

A `.ui` file holds design **tokens** (colour, spacing, radius, type size, font),
**screens** of nodes (`frame`, `stack`, `text`, `button`, `rect`, `image`,
`instance`) and **components** with variants. Nodes reference tokens as
`"$color.accent"`, `"$space.md"` or `"$size.title"`; change a token and every
screen, preview and export follows.

- **Draw the layout.** Tap a node on the stage to select it, drag to move, drag
  the corner handle to resize. With a node selected, arrow keys nudge it by one
  pixel (ten with Shift), while stack children stay put and locked nodes and
  their descendants refuse. The dock adds Text, Button, Stack, Frame, Rect and
  Image; the inspector edits content, geometry, appearance, stack layout and type.
- **Smart guides.** While dragging or resizing a top-level node or a frame child,
  seal-red alignment guides appear and the node snaps within 6 px when its edges
  or centre line up with another node, its parent frame or the screen edges.
  Equal-spacing hints mark gaps that match existing gaps or sit equally on both
  sides. Locked nodes are snap targets but never move, stack children are left to
  their stack, guides disappear on release, and the gesture commits as one undo
  step.
- **Components and variants.** The starter kit ships Button (Primary, Quiet,
  Danger), Card (Paper, Ink) and Badge (Accent, AI). Select any frame or stack and
  **Make component** to turn it into a reusable template; insert instances from
  **Components**, switch their variant and edit their props in the inspector, or
  add a new variant cloned from the current one. **Detach** on an instance
  replaces it with a resolved frame at the same position and size, its text and
  styles baked in, so it can be edited freely without touching the component.
- **Contrast checks.** Selecting a text or button node shows its contrast ratio
  in the inspector against the nearest opaque background behind it, walking up
  through frames and stacks to the screen background, with AA and AAA pass/fail
  labels for normal and large text. The readout updates live when tokens or
  styles change and never modifies the page. **Document → Contrast check…**
  audits every visible screen's visible text and button nodes, lists the AA
  failures grouped by screen with colour swatches, ratio and a red **Fails AA**
  badge, updates live, and opens the selected node's inspector when a row is
  tapped; when everything passes it shows the seal and **No contrast issues**.
- **Screen links.** Selecting a frame or button shows a **Link** control in the
  inspector that points it at any other screen (hidden ones are labelled
  `(hidden)`), or **No link** to clear it. Linked nodes carry a small chain
  badge on the board, and setting or clearing a link is one undo step. In
  Presentation, tapping a linked frame or button jumps to its target screen
  when the target is visible; links to hidden or missing screens are ignored.
  The bottom pill's compact **Back** button — and **Backspace** while the
  viewer has focus — steps back through the screens visited by links, skipping
  targets that later become hidden, missing or current, and stays disabled
  until a link is followed. **Previous**, **Next**, arrow keys, a horizontal
  swipe and closing and reopening clear that history. Back never changes the
  document, active screen or undo stack, and exports render exactly as before.
- **Trustworthy autosave.** The top bar shows **Saving…**, **Saved on this
  device** with the last confirmed time, or **Not saved**. Document → **Save
  status** offers Retry and Download a copy on failure; leaving an unsaved page
  opens a bar with Download a copy, Keep editing and Leave without saving.
  Saves are serialized against page and revision, and storage keeps a
  versioned record that prefers the newest valid save when IndexedDB and the
  fallback both hold data (older raw documents still open).
- **Keyboard-friendly sheets.** Open Paint and Screens sheets are modal dialogs:
  Tab and Shift+Tab stay inside, Escape closes only that sheet, background
  controls are inert, and focus returns to the opener. The start screen and
  Presentation keep their own focus rules.
- **Reorder without dragging.** Paint-layer and screen rows in Layers also have
  Move up and Move down buttons, disabled at boundaries and for locked rows.
  They use the same one-undo reorder commit as dragging and restore focus to
  the row.
- **Find on board.** Document → **Find on board…** searches visible screen and
  node names, groups results by screen with type, ancestor path and lock
  markers, and selects a screen or node without changing the document or undo.
- **Board zoom.** Fit, Actual size and −/+ controls by the Screens stage step
  through 25%, 50%, 75%, 100%, 150% and 200%; drag and smart-guide math follow
  the chosen scale, Fit restores per-screen fit, and the active board is
  centered.
- **Duplicate a screen.** Each screen row has Duplicate: a locked screen
  refuses, the copy is inserted after its source with fresh node ids and keeps
  its dimensions, visibility, background, locks, component references and
  links; the copy shares the same painting, and Undo removes only the copy.
- **Pencil drawing only.** Paint → Guides offers a device-local **Pencil
  drawing only** switch (off by default). One finger leaves no marks or curve
  anchors, two fingers still pan/zoom, and Pencil, mouse and the eyedropper
  still work.
- **Brush presets.** The Brush sheet saves up to eight named presets for Pen,
  Marker, Pencil, Chalk, Watercolour and Airbrush (tool, colour, size, opacity
  and pressure); apply, rename or delete them, with inline guidance instead of
  silent eviction.
- **Local image import.** An ordinary image node's inspector can embed a PNG or
  JPEG (up to 12 MiB and 40 megapixels, resized to 1600 px, encoded under
  2 MiB) as a bounded data URL that travels with the page, Presentation and
  exports; no upload is involved.
- **Image descriptions.** Ordinary image nodes get an Image description field
  and Decorative image switch. HTML/CSS and Page bundle exports use `alt` or
  skip decorative images for assistive technology, SwiftUI emits the matching
  accessibility modifier, and visual output is unchanged.
- **Design tokens JSON.** Screens Export downloads `<page>.tokens.json` in a
  deterministic DTCG 2025.10 literal subset for colour, space, radius, size and
  font tokens; aliases and unconvertible values are skipped and reported.
- **Large boards stay smooth.** The Screens board keeps every screen's
  footprint but mounts its painted backdrop only when active or within one
  stage viewport (via IntersectionObserver, falling back to eager mounting),
  and live drags redraw only the active board.
- **Offline studio.** Document → **Make available offline** registers a
  same-scope service worker that precaches the app's HTML, CSS, modules and
  icons after one online visit. Return visits can open, edit, save and export
  without a network; API calls, remote images, non-GET requests, promo files
  and downloads are never intercepted, and updates wait for open tabs to
  close.
- **Code handoff.** **Document → Code handoff** shows the generated HTML, CSS and
  SwiftUI for the active screen, ready to copy.
- **Exports.** HTML/CSS as one self-contained page (tokens as CSS custom
  properties, stacks as flexbox), **Interactive HTML prototype** as one
  self-contained clickable file with one section per visible screen in board
  order, linked frames and buttons navigating between visible screens and a
  corner Back control, SwiftUI as one Swift file (token constants,
  a view per component variant, a view per screen, `#Preview`), **Screens PDF**
  — one PDF with a page per visible screen in board order, each page sized to
  that screen with its painted layers fitted behind the vector UI, and internal
  GoTo links over linked frames and buttons whose target screen is visible;
  hidden or missing targets are ignored — **Screens
  PNGs** — one zip with a 2× PNG per visible screen, named after the screen and
  built from the screen background, its painted layers and its UI — the `.ui`
  document itself, and **Page bundle** — one zip with `index.html`,
  `styles.css`, the painted layers as `painted-layers.png` (and one PNG per
  paint page when screens have their own) referenced by the HTML, the SwiftUI
  file, the `.ui` page JSON and a short README, built in plain JS with no
  dependencies. The export sheet and handoff share a
  **Whole page / UI only** toggle; UI only leaves the painted PNG and painting
  styles out. Every export includes both halves of the page: PNG, JPEG,
  Print, PDF and SVG render the painted layers with the UI screen above them
  (SVG and PDF keep UI text and shapes vector, embedding only painted rasters),
  HTML/CSS and SwiftUI embed the painted layers as a base64 PNG behind the UI,
  and the handoff sheet has a **Whole page / UI only** toggle. `.paint` and
  `.ui` saves keep the whole page.
- **Painted image fills.** An image node — or a component instance whose
  template holds an image — can use a painted layer as its source instead of a
  URL: the inspector's Image section has a URL / Paint layer picker, the node
  renders that layer's strokes clipped to its rect and fitted by its fit
  setting, and both HTML/CSS and SwiftUI exports embed the painted image.
  **Paint here** on an image node creates a temporary layer clipped to the
  node's mapped rect, switches to Paint focused on it, and offers a Return to
  Screens bar; repainting the layer updates the node live.
- **One layers and lock model.** A single **Layers** panel (from Paint's Layers
  button or the Layers button in the Screens dock) lists the painted layers and
  the UI screens and frames together, each tagged Human, AI or UI with a
  visibility eye and a lock. Locked paint layers cannot be painted, hidden,
  deleted or replaced by Screens or agents; locked UI frames and screens cannot
  be edited by Screens or agents and keep paint strokes out of their mapped
  area in Paint and in the paint exports. Hidden screens and frames drop out of
  the preview and both exports, and the panel follows the shared store across
  modes and tabs.
- **Reorder by dragging.** In that same Layers panel, drag painted-layer rows
  among themselves to change paint and export stacking order, or drag screen
  rows among themselves to change their order on the Screens board and in
  exported sections. A seal-red drop line shows where the row will land, locked
  rows refuse to move, and each reorder is one undo step that stays in sync
  across modes and tabs.
- **Present.** **Document → Present…** in either mode opens a full-screen
  ink-black viewer over the studio: the page canvas fitted in the centre with
  the active visible screen composited over the painted layers, the ProgrammArtist seal,
  wordmark and screen name at top left, a Close button at top right, and
  compact pills at the bottom with Back, Previous, Next and an `n of m` counter,
  plus Fit, 100% and 2× zoom controls.
  Arrow keys, the pill buttons and a horizontal swipe move through visible
  screens without changing the document, active screen or undo stack; tapping a
  frame or button with a screen link jumps to its target, while taps on
  unlinked nodes do nothing, and **Back** (or **Backspace**) retraces those
  link jumps until the history is empty. Pinching two touch pointers or
  pressing **+**/**−** zooms without changing the current screen, link history,
  document, active screen or undo stack, and closing Presentation resets the
  view to Fit. A vertical swipe down on the stage closes the viewer and returns
  to the mode it came from, clearing the link history exactly like **Close**,
  while horizontal swipes still move between screens and button taps still
  click. **Tab** and **Shift+Tab** move between the linked frames and
  buttons on the current screen, drawing a visible focus ring over the page
  canvas, and **Enter** or **Space** follows the focused link; focus stays
  inside the viewer without changing the document, active screen or undo stack.
  Hovering a linked frame or button, or moving keyboard focus to it, shows a
  small overlay naming the destination screen; hidden targets are labelled
  **Hidden**, missing targets show no label, and the label never changes the
  document, active screen or undo stack. **Esc** or
  **Close** returns to the mode it came from, with no editor chrome, handles,
  guides or selection outlines showing.
- **History.** Either Document menu has **History…**: save a named snapshot of
  the whole page (painting and UI) with a timestamp and a small combined
  thumbnail; up to ten are kept newest first on the device. Restore replaces
  the current page in one undoable step, and snapshots can be renamed or
  deleted. Saving a snapshot never touches the undo stack, and snapshots
  survive reloads.
- **AI.** `window.uiAgent` mirrors `paintAgent`: `add`, `update`, `move`,
  `resize`, `remove`, `duplicate`, `screen`, `token`, `component`, `variant`,
  `insert`, `undo`, `redo`, `document`, `load`, `describe`, `schema`. Every call
  is one undo step and appears in the command log. The Script tab runs a
  `{ "commands": [ … ] }` script as one undo step and reports skipped commands.

The contract is in [`spec/ui-format.md`](spec/ui-format.md) and
[`spec/ui-commands.md`](spec/ui-commands.md). The `.ui` document is stored under
its own key on the same device shelf as the painting.

## How it's built

![How a mark becomes a file](docs/architecture.svg)

- **One renderer.** The screen, the live stroke, every export and the AI
  snapshot all replay the document through `js/renderer.js`. A stroke looks the
  same under the finger as at 3×.
- **One model.** `js/document.js` validates everything (from a file, a command,
  or the agent), migrates version 1, and makes every change on a draft. If a
  change throws, nothing moves; undo is a pointer swap.
- **One protocol.** `js/agent.js` turns agent calls into commands, validates
  them, records them in the log and runs them through the same `PaintStore` that
  a human stroke uses. A script is just a list of those commands.
- **No build.** The app is plain HTML, CSS and ES modules. The only dependency
  is Playwright, and only for the checks. `js/ai.js` calls a picture model
  directly from the browser with the person's own key.
- **A shelf, not a cloud.** The last drawing is kept in IndexedDB (with a
  localStorage fallback). There are no accounts and no uploads unless you share
  a live collaboration link.


## What was hard

- **The eraser.** A path cannot say what it erased. Flattening only the layers
  that hold an eraser keeps everything else vector, in SVG and PDF both, and the
  renderer replays the eraser inside its own layer so it never eats another.
- **The lock.** Early on an agent could unlock or delete a layer the person had
  locked. A locked layer now refuses every agent command; only the Layers sheet
  unlocks it. The command log says which one was refused, and why.
- **The preview.** A script preview used to steal the drawing: painting, undo and
  autosave all wrote into the rehearsal. The store now marks a preview, and
  nothing may change the document until it is kept or discarded.
- **The palm.** A contact-size test rejected real fingers: Safari reports a
  fingertip as wide as a palm. The test went; a palm is now ignored only while
  the Pencil is already down, and a headless check paints with a 50 px finger so
  it cannot come back quietly.
- **The host.** A static app still needs a shelf and a check. `npm run syntax`
  parses every module without a browser, because a syntax error takes the whole
  app down — including the tests page that would report it.

## Design

The studio is a printmaker's table: ink-black chrome, a warm sheet, letterpress
labels. Seal red is the hand; Prussian blue is the agent. ProgrammArtist is the product
mark — **Paint** and **Screens** are labelled modes on the same page. The
selected brush is the one place the chrome turns to paper — a paper tab in a
tray of ink — so the drawing and the screens stay the only colour on screen.

The type is two families with two jobs: New York for the title, the sheets and
the wordmark; SF for labels, data and controls. Controls use a 4/8 spacing
rhythm, a shared radius and elevation scale, and 44px touch targets. No
gradients, no glass, no rainbow of format badges. The cover, the architecture
and the app icon are drawn as SVG in the same palette, from the same direction.
The full brand rules — lockup, palette roles, type, icons, motion, voice and
assets — live in [`docs/brand-guidelines.md`](docs/brand-guidelines.md).

## Collaboration links (optional server)

Local-only editing stays the default: the local shelf (IndexedDB → localStorage)
is the always-on source of truth and offline editing works as before. The
repository also has a small Node server (`server/index.mjs`, `Dockerfile`, no
dependencies) for **collaboration links**. There are no accounts, no passwords,
no email, no database and no sign-up.

- **Share this page.** In Paint or Screens, **Share this page** opens a Share
  sheet with **Who can use the link**: **Anyone with the link can edit** or
  **Anyone with the link can view**. Creating an edit link asks the server for
  an in-memory room, puts `#room=<id>` in the studio address and shows the
  full link with **Copy link**. Opening the sheet again reuses the room already
  in the address.
- **Expiry and revoke.** The Share sheet shows when the collaboration link
  will expire — 12 hours after the last activity, refreshed when the sheet
  opens. **Revoke link** asks for confirmation, then deletes the room on the
  server, closes every open stream at once with a final `gone` event, clears
  the address hash and keeps the local page on screen. A view-only capability
  is refused with `403` on revoke. Revoked or expired links answer `404` for
  reads, ops, presence and events, and local pages on every device are left
  untouched.
- **View-only links.** Choosing **Anyone with the link can view** creates a
  room with a separate view-only capability. The owner stays connected with
  the edit capability and can still paint; the address hash keeps the edit id
  while the Share sheet offers the view link. Opening the view link joins
  read-only: live updates and presence still arrive, but the server refuses
  the viewer's ops with `403` and the viewer's browser blocks local changes.
  The page opens in the full-screen Presentation viewer, locked open with the
  close button hidden and Escape ignored; the edit controls and mode switch
  are hidden, and leaving the room or `window.paint.presentation.close()` ends
  the view.
- **Passphrase-protected rooms.** The Share sheet takes an optional room
  passphrase when the link is created. The server keeps only a salted scrypt
  digest — the text itself is stored nowhere — and checks the passphrase
  (`x-room-key` header) on every request that touches the room: joining, ops
  in and out, presence, the live stream and revoke. A request without it is
  answered `403` with `passphraseRequired`, a wrong one with a clear refusal,
  and a room's wrong-guess budget is checked before hashing: after 20 wrong
  text attempts a minute it answers `429` with `Retry-After` without running
  scrypt again, and the budget resets on the right passphrase or the next
  minute. A missing passphrase is never counted as a guess. The join prompt asks for
  the passphrase before the room shows anything, and each browser keeps it in
  memory for the session only — never in the page, the link or storage — so a
  reload asks for it again. Rooms created without a passphrase behave exactly
  as before.
- **QR code.** A **QR code** button beside **Copy link** draws the offered link
  (edit or view-only, whichever the sheet is showing) on a canvas with a quiet
  zone, computed entirely in the browser: no dependency, no network call. The
  passphrase is never part of the link, so the code cannot leak it, and a
  regenerated link redraws the code live.
- **Join from a link.** Opening `#room=<id>` asks for a name, remembers it in
  `localStorage` as `paint.painterName` (trimmed, 24 characters, default
  Painter), shows the room's page name and how many are already there, then
  fetches the room and adopts its page through the existing page path. Cancel
  leaves the local page with the link still in the address.
- **Owner.** The browser that created the link records its id under
  `paint.roomOwned`; returning to the link names it `owner` and skips the name
  dialog. The name is a label, not an identity — two people can type the same
  name. A share link is a capability, so anyone holding an edit link can edit;
  a view-only link can watch live updates and presence without changing the
  page.
- **Leave.** **Leave** in the Share sheet stops the stream, clears the hash and
  returns to the local page.
- **Live collaboration.** The same field-level ops (`js/ops.js`: last-writer-wins
  stamps ordered by `(l, a)`, fractional inserts, atomic strokes) travel over
  `POST /api/rooms/:id/ops` and an SSE stream using `Last-Event-ID`; presence
  is heartbeated every 5 s and stale after 15 s. Remote ops apply without a
  local undo entry; offline edits queue and replay once; a same-path clash
  shows the existing “Updated <field> from another painter” toast.
- **Hardening.** Security headers (CSP with `script-src 'self'` and an explicit
  `connect-src` for the three picture providers Ask AI calls, HSTS, `nosniff`,
  `frame-ancestors 'none'`, Permissions-Policy, `worker-src 'self'`), same-origin
  checks on every write, request body limits, request and header timeouts, and
  caps with clear errors: 200 rooms per process, 20 rooms per address, room
  creation 10 per minute per address (`429` with `Retry-After`), 4 MiB per
  document and 96 MiB of documents in total (`413`/`503`), 2000 ops and 768 KiB
  per batch (`413`), 40 streams per room and 200 in total, ops rate 240 per
  minute per room, presence capped at 40 per room, wrong passphrases limited
  before scrypt runs, and `404` for an unknown, revoked or expired room. An
  event stream verifies its passphrase once when it opens and the room closes it
  on a rekey or revoke; a stream that stops reading is dropped instead of
  buffered.
- **Untrusted page content.** A shared link means someone else authors text that
  lands in your editor and in every export, so page content is treated as input:
  ops may not name `__proto__`, `constructor` or `prototype` in a path segment or
  a value key (which would poison `Object.prototype` in every browser in the room
  and in the server that applies the same ops), a page name cannot close a CSS
  or Swift comment, a Swift string escapes `$` so a value cannot open an
  interpolation, a token value cannot end its CSS declaration, and every
  exported file escapes text at the boundary.

### Accepted limitations

- Rooms live **in server memory only**: a restart or redeploy ends every open
  link and the design goes with the container. Save a copy if it matters.
- Because two containers would hold two different rooms, the service must run a
  **single instance** (`max-instances=1`); that is a real ceiling on how many
  people a link can serve, alongside the 512 MiB container cap. This is why the
  memory caps above are measured in total, not only per room.
- Anyone holding a link can open it: an edit link lets them edit and a
  view-only link lets them watch live updates and presence without changing the
  page. There are no per-person permissions. There is no moderation beyond
  the room cap and rate limits, so treat a shared link as public. A link is a
  capability — like a password — and it is in the address, so it reaches any
  service the page is served from and anyone the link is forwarded to.
- The name is only a label; two people can use the same one.
- A room with no activity for 12 hours is dropped; the Share sheet shows that
  expiry time, and **Revoke link** ends the room at once and closes every open
  stream. Either way, local pages on every device are untouched.
- `x-forwarded-for` and `x-forwarded-host` are ignored unless `TRUST_PROXY=1`
  is set, because the headers are client-controlled. Set `TRUST_PROXY=1` only
  behind a proxy that overwrites them, and set `APP_ORIGIN` to the public origin
  when the proxy rewrites `Host`, so same-origin writes still pass. Behind
  Cloud Run, whose proxy rewrites `Host` to a `*.run.app` address and keeps the
  public host in `X-Forwarded-Host`, that rewritten header is trusted for the
  same-origin check, so preview and public links can both write to the same
  container.
- Ask AI keeps its own provider key in this browser's `localStorage`; it is never
  sent to the studio. See [`SECURITY.md`](SECURITY.md) for the risk that carries
  and how to limit it.

## Run it

The app needs no build:

```sh
open index.html          # or tap Run in the app
```

The optional collaboration server:

```sh
npm ci
npm start                 # node server/index.mjs on 0.0.0.0:8080
```

The checks:

```sh
npm run syntax            # every module parses, no browser needed
npm ci
npx playwright install chromium
npm test                  # the parser, tests.html, and the studio itself
npm run api-test          # against a started collaboration server
```

`npm test` runs `npm run syntax` first, then loads `tests.html` in headless
Chromium, then drives the studio: an agent stroke must repaint the paper and be
autosaved, a 50 px finger must paint, and a PDF must come out whole. It then
switches to Screens, adds a node through `window.uiAgent`, checks that the stage
repaints, that the `.ui` document is autosaved under its own key, and that the
HTML/CSS, SwiftUI and Screens PDF exports come out of the live document.

`tests.html` covers the format (v2 and the v1 migration), undo, the command
protocol, the lock, pressure, the replay, watercolour and chalk, print, SVG, PDF,
PNG, symmetry, render determinism and the example script — plus the `.ui` model,
tokens, variants and instances, stack layout, every `uiAgent` command, script
replay, the Screens exports (including Screens PDF and the Screens PNGs zip), smart guides and snapping, rearranging layers and
screens, the curve pen's sampling and gestures, the shape tools, radial symmetry
repeats and rotated petal copies, per-screen paint pages and their reuse, the
start screen page sizes and template designs, the eyedropper and recent
colours, duplicating layers, nudging nodes with the arrow keys, colour contrast
readouts, screen links, clickable Presentation navigation, the Page bundle zip and Presentation mode's viewer, navigation, Fit/100%/2× zoom controls with pinch and ± keys, keyboard link focus with its ring and Enter/Space follow, swipe-down close, and the hover/focus link target label with hidden and missing targets. The headless run also checks
the ProgrammArtist mark and labeled mode switch, 44px chrome targets, AA contrast tokens,
the docked view toggle, focused sheet dialogs, the contrast readout's live
updates and the start screen's back action. Its collaboration checks also join
an edit link as Rae, then create a view-only link and join it in a third
browser: the view-only viewer receives live ops and presence inside the locked
Presentation viewer, shows no edit controls, and refuses local changes. It then
checks the expiry line and **Revoke link** in the Share sheet: cancelling the
confirmation keeps the room, accepting deletes it and closes the open stream,
returns the view-only viewer to an unlocked local page, and leaves both local
pages unchanged. A fourth browser then joins a passphrase-protected room: the
join prompt asks for the passphrase, a wrong one is refused in place, the right
one joins live, and the secret never reaches the link or storage. The QR
button beside Copy link draws the offered link on a canvas with a quiet zone,
redraws when the link is regenerated and toggles away. The API job
starts the in-memory collaboration server and
checks room creation, the separate view-only capability (read-only reads,
viewer presence, live events and `403` on ops), op replay in order, duplicate
client batches, unknown room `404`s, link expiry reporting and revocation
(including immediate stream close, `403` for a view-only revoke and `404` after
revoke), oversized `413`s, presence expiry, the room-creation `429` with
`Retry-After`, that a prototype-polluting op path is refused with `400`, that
an op which would grow a page past its cap is refused, that a
passphrase-protected room checks its key on every request (gated reads, ops,
presence, stream and revoke, `429` after repeated wrong attempts, and the
passphrase itself never echoed), that plain rooms are unchanged, and that
`server/`, `tools/`, `package.json` and the `Dockerfile` are not served.
`tests.html` additionally proves that a remote op cannot reach the prototype
chain — by path or inside a value — that page text and token values cannot
break out of a CSS declaration, a CSS or Swift comment, a Swift string literal,
or the exported prototype's single `<script>`, and that the QR writer sizes a
link to the smallest matrix that holds it while keeping the finder rings, the
timing lines and the dark module in place.

[`.github/workflows/tests.yml`](.github/workflows/tests.yml) runs the checks on
every push. The live site above is the FreeMilk public site: tap **Publish** in
Project Details to put it there; **Run** opens the private preview, which only
the person who published it can see.

## Where things are

| Path | What it is |
| --- | --- |
| `index.html`, `css/styles.css` | the studio: top bar, paper, brush tray, sheets |
| `docs/brand-guidelines.md` | ProgrammArtist's brand rules: lockup, palette, type, icons, motion, voice and assets |
| `css/builder.css`, `css/start.css`, `css/presentation.css` | Screens, start screen and Presentation styles |
| `js/document.js` | the `.paint` model (v2), validation, migration, undo and redo |
| `js/page.js` | the one-page model, shared and per-screen paint pages, legacy merge, `PageStore` for both modes |
| `js/start-screen.js`, `js/templates.js`, `js/recents.js`, `css/start.css` | the start screen, page templates and recent pages |
| `js/ui-underlay.js` | draws the active Screens layout under the paint strokes |
| `js/sync.js` | cross-tab page sync, presence and remote selection |
| `js/renderer.js` | the one replay used by the screen and every export |
| `js/tools.js` | pointer events, brushes, curve pen, guides, symmetry, pan and zoom |
| `js/curve.js` | the curve pen's handles and Bézier sampling into ordinary stroke points |
| `js/shapes.js` | Line, Rectangle and Ellipse sampling into open or closed stroke points |
| `js/export.js` | PNG, JPEG, Print, SVG, PDF and Screens PDF |
| `js/agent.js` | `window.paintAgent`, the command log, the import replay |
| `js/demo.js` | the example drawing, as a command script |
| `js/ai.js` | the Ask AI panel and the picture providers |
| `js/storage.js` | the last drawing, in IndexedDB (localStorage fallback) |
| `js/ui.js`, `js/main.js` | the chrome, the mode switch and the opening chord |
| `js/ui-model.js` | the `.ui` model, tokens, components/variants, stack layout, `UiStore` |
| `js/ui-preview.js` | the builder preview and smart-guide layer: the same CSS mapping the HTML export uses |
| `js/snap.js` | smart guides and snapping geometry for dragging and resizing nodes |
| `js/ui-export.js` | HTML/CSS, SwiftUI, Screens PDF, Screens PNGs, DTCG tokens JSON, `.ui` and Page bundle exports |
| `js/ui-focus.js` | modal sheet focus trapping, inertness and focus restore |
| `js/room.js` | collaboration links: edit and view-only share links, join dialog, owner and leave |
| `js/ops.js` | pure field ops: diffPage, applyOps, validation and stamps |
| `js/live.js` | SSE collaboration transport, offline queue, presence and selections |
| `server/` | optional in-memory collaboration server (no database) |
| `Dockerfile`, `.dockerignore` | the server image (Node 22 slim, no runtime dependencies) |
| `sw.js` | the offline app-shell service worker |
| `js/zip.js` | the dependency-free ZIP writer for the Page bundle |
| `js/ui-agent.js` | `window.uiAgent` and the `.ui` command protocol |
| `js/ui-main.js` | the Screens chrome: stage, selection, inspector, library, tokens, code handoff |
| `js/presentation.js`, `css/presentation.css` | the full-screen Presentation viewer, its navigation and styles |
| `css/builder.css` | the Screens mode styles, beside the printmaker's table |
| `spec/ui-format.md`, `spec/ui-commands.md`, `spec/page.md` | the `.ui` contract, the `uiAgent` protocol and the one-page wrapper |
| `spec/` | the format, the commands, the same schema in JSON Schema |
| `docs/` | the cover, the architecture, and a LinkedIn draft |
| `tests.html` | the in-browser checks |
| `tools/` | the headless runner (`npm test`) and the parser check (`npm run syntax`) |
| `.github/workflows/` | the checks on every push |

## Status

**Step one** is this web app: the format, the renderer, the command protocol,
the five exports and the checks.

**Step two** is a SwiftUI project for iOS and macOS with one shared `ProgrammArtistCore`
package, porting the model, the renderer and the protocol from `spec/` — after
this prototype has proven the format.

There are no accounts: local editing needs no server and works offline.
Opening a collaboration link joins a live in-memory room by typing a name; the
browser that created the link is called **owner**. Ask AI uses a picture model
key kept in the browser; the other two channels work without one.
