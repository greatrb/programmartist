# Paint

![Paint — one paper for two painters](docs/cover.svg)

**One paper for two painters.** Draw with a finger or the Apple Pencil, drive the
same drawing from an agent, and export it as PNG, JPEG, Print, SVG, PDF or the
`.paint` file itself — which reopens every stroke, not a picture of them.

**Repo:** [vindeezies-ai-fromclaude/paint](https://github.com/vindeezies-ai-fromclaude/paint) ·
**Live preview:** [paint-17lh--preview.freemilk.app](https://paint-17lh--preview.freemilk.app/)

## What it is

Paint is a drawing app for a person and an agent, built around one decision: **a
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

A fresh paper opens onto **Mist Mountains**, a landscape drawn entirely as
commands: washes, ranges, mist, pines, a boat, birds and a red seal. Nothing on
it is a picture — every mark is a stroke you can undo, recolour, hide or lock.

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

## What it does

| | |
| --- | --- |
| **Brushes** | Pen, marker, pencil, chalk, watercolour and airbrush, plus an eraser that only takes away its own layer's pixels. Size, opacity and a pressure curve (Soft, Natural, Firm) are per brush. |
| **A finger or the Pencil** | One finger draws, two fingers pan and zoom, the Pencil varies width with pressure, and a palm that lands while the Pencil is down is ignored. The live stroke is rehearsed over a copy of the paper, so a translucent brush and the eraser look right before you lift. |
| **Layers** | Add, hide, lock, fade, blend and delete. Each layer says who made it: Human or AI. A locked layer refuses the agent. |
| **Guides** | A grid, thirds and the centre for alignment, and symmetry (vertical, horizontal or both) that mirrors every stroke as it is drawn. Guides are for looking and are never exported. |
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
  localStorage fallback). There are no accounts, no server and no uploads.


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
labels. Seal red is the hand; Prussian blue is the agent. The selected brush is
the one place the chrome turns to paper — a paper tab in a tray of ink — so the
drawing stays the only colour on screen.

The type is two families with two jobs: New York for the title, the sheets and
the wordmark; SF for labels, data and controls. No gradients, no glass, no
rainbow of format badges. The cover and the architecture above are drawn as SVG
in the same palette, from the same direction.

## Run it

The app needs no build:

```sh
open index.html          # or tap Run in the app
```

The checks:

```sh
npm run syntax            # every module parses, no browser needed
npm install
npx playwright install chromium
npm test                  # the parser, tests.html, and the studio itself
```

`npm test` runs `npm run syntax` first, then loads `tests.html` in headless
Chromium, then drives the studio: an agent stroke must repaint the paper and be
autosaved, a 50 px finger must paint, and a PDF must come out whole.

`tests.html` covers the format (v2 and the v1 migration), undo, the command
protocol, the lock, pressure, the replay, watercolour and chalk, print, SVG, PDF,
PNG, symmetry, render determinism and the example script.

[`.github/workflows/tests.yml`](.github/workflows/tests.yml) runs the checks on
every push. The live preview above is served by FreeMilk. GitHub Pages is
optional: under the account that owns the repo, **Settings → Pages → Deploy from
a branch → `main` / `(root)`** serves the same app at
`https://vindeezies-ai-fromclaude.github.io/paint/`. A GitHub App cannot create
a Pages site, which is why the deploy workflow was removed.

## Where things are

| Path | What it is |
| --- | --- |
| `index.html`, `css/styles.css` | the studio: top bar, paper, brush tray, sheets |
| `js/document.js` | the `.paint` model (v2), validation, migration, undo and redo |
| `js/renderer.js` | the one replay used by the screen and every export |
| `js/tools.js` | pointer events, brushes, guides, symmetry, pan and zoom |
| `js/export.js` | PNG, JPEG, Print, SVG, PDF, `.paint` |
| `js/agent.js` | `window.paintAgent`, the command log, the import replay |
| `js/demo.js` | the example drawing, as a command script |
| `js/ai.js` | the Ask AI panel and the picture providers |
| `js/storage.js` | the last drawing, in IndexedDB (localStorage fallback) |
| `js/ui.js`, `js/main.js` | the chrome and the opening chord |
| `spec/` | the format, the commands, the same schema in JSON Schema |
| `docs/` | the cover, the architecture, and a LinkedIn draft |
| `tests.html` | the in-browser checks |
| `tools/` | the headless runner (`npm test`) and the parser check (`npm run syntax`) |
| `.github/workflows/` | the checks on every push |
| `.nojekyll` | Pages serves the files exactly as they are |

## Status

**Step one** is this web app: the format, the renderer, the command protocol,
the five exports and the checks.

**Step two** is a SwiftUI project for iOS and macOS with one shared `PaintCore`
package, porting the model, the renderer and the protocol from `spec/` — after
this prototype has proven the format.

There are no accounts, no cloud sync and no server. Ask AI uses a picture model
key kept in the browser; the other two channels work without one.
