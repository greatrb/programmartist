# The command protocol and the agent API

A `.paint` drawing can be edited by commands. Every command lands on a document,
is validated, becomes one undo step and is written into a log. The same commands
drive the in-app `paintAgent` API, an imported script and a third-party agent, so
there is one way to paint and one way to check it.

`js/agent.js` implements all of this; `spec/format.md` describes what a command
builds.

## A command

```json
{ "op": "stroke", "points": [[200, 300], [600, 500]], "color": "#c73e1d", "width": 12 }
```

- `op` (or `type` or `command`): one of `stroke`, `shape`, `image`,
  `createLayer`, `updateLayer`, `deleteLayer`, `clear`. Anything else is refused
  with the list of what is understood.
- `layerId`: optional. Without it, work lands on the AI layer, which is created
  when first needed. With it, the layer must exist, be unlocked and be visible.
- Everything else is the payload of the op.

A command that breaks a rule stops with an `Error` whose message says what to fix.
If a command is one of several in a change, none of the change is kept.

## The ops

### `stroke`

```json
{
  "op": "stroke",
  "layerId": "layer-ink",
  "points": [{ "x": 200, "y": 300, "p": 0.6 }, { "x": 600, "y": 500 }],
  "tool": "watercolor",
  "color": "#c73e1d",
  "width": 12,
  "opacity": 1,
  "pressure": 1,
  "closed": false,
  "fill": null,
  "seed": 42
}
```

`points` is required and may be objects or arrays; see the stroke in
`spec/format.md`. A new layer is created if no AI layer is there yet. The stroke
is `author: "ai"` unless `author: "human"` is passed.

`tool` is one of `pen`, `marker`, `pencil`, `chalk`, `watercolor`, `airbrush`
and `eraser`; `pressure` is the brush's answer to pressure, `1` natural, `1.5`
soft, `0.65` firm.

### `shape`

```json
{ "op": "shape", "kind": "rect", "rect": { "x": 200, "y": 300, "w": 900, "h": 600 }, "fill": "#f3b455", "layerId": "layer-ink" }
```

- `kind`: `rect`, `ellipse`, `line` or `polygon`.
- `rect` for `rect` and `ellipse`, or `x`, `y`, `w`, `h` directly; without one,
  a rect inset 10% inside the paper.
- a `line` takes `from` and `to` as `{x, y}` or `[x, y]`.
- a `polygon` takes three or more `points`.
- `fill`: `true` (the stroke's colour), a colour, or absent. With a fill and no
  `width`, the shape is filled and has no outline. Shapes become closed strokes
  (except a line), so they undo, erase, export and replay like a brush mark.

### `image`

```json
{ "op": "image", "png": "data:image/png;base64,…", "rect": { "x": 80, "y": 120, "w": 1200, "h": 1500 } }
```

`png` must be a `data:image/…` URL. `rect` defaults to the picture fitted inside
the paper at 86%, centred. Without a `layerId` it goes on an AI raster layer.
The picture is drawn at its place in the layer's `z` order, above or below
strokes as the order says.

### `createLayer`

```json
{ "op": "createLayer", "name": "Sky", "owner": "ai", "type": "vector", "opacity": 0.7, "blend": "multiply" }
```

`owner` defaults to `ai`; `type` to `vector`; `opacity` to 1; `blend` to
`normal`. The layer is appended on top of the stack.

`id` is optional and is how a script keeps hold of a layer it just made: give one
(a string of your own, such as `"layer-sky"`) and every later command can paint on
it with `"layerId": "layer-sky"`. A second layer with the same id is refused, so a
script cannot quietly paint onto the wrong layer. Without an `id`, ProgrammArtist makes a
fresh one.

### `updateLayer`

```json
{ "op": "updateLayer", "layerId": "layer-sky", "name": "Dusk", "opacity": 0.5, "blend": "screen", "visible": true, "locked": true }
```

Each field is optional; only what is given changes. This is how an agent works on
a layer without drawing: rename it, fade it, hide it, lock it. It cannot unlock
it: a locked layer refuses every agent command, and only the person unlocks it in
the Layers sheet.

### `deleteLayer`

```json
{ "op": "deleteLayer", "layerId": "layer-sky" }
```

The layer and everything on it go. The last layer of a document cannot be
deleted — clear it instead — and a locked layer is never deleted by an agent.

### `clear`

```json
{ "op": "clear", "layerId": "layer-sky" }
```

Removes every stroke and picture on the layer. Without a `layerId` it clears the
AI vector layer, or the top layer if there is none — and refuses if the layer it
would fall back to is locked, rather than clearing something the person locked.

## A script

A script is a list of commands; it is what the Import panel replays and what a
third-party agent can produce. It is not a document — a document is the result.

```json
{
  "format": "paint-commands",
  "version": 1,
  "commands": [
    { "op": "createLayer", "name": "Study", "owner": "ai" },
    { "op": "stroke", "points": [[180, 1400], [750, 560], [1230, 1440]], "color": "#c73e1d", "width": 18, "tool": "pen" },
    { "op": "shape", "kind": "ellipse", "rect": { "x": 390, "y": 360, "w": 720, "h": 800 }, "fill": "#f3b455", "opacity": 0.35 }
  ]
}
```

The Import panel takes a whole script, previews each step with a scrubber and
keeps it as one undo step. A `.paint` document dropped there is opened instead.
While a script is previewed the paper shows a rehearsal: painting, undo and the
autosave are all held back until the script is kept or discarded, so nothing
drawn by hand is lost to a scrub.

## The agent API

In the app, `window.paintAgent` is this. It is also available as
`window.paint` for the store, the view and the agent, for debugging only.

```js
paintAgent.version                    // 1

paintAgent.stroke({ points, layerId?, tool?, color?, width?, opacity?, pressure?, closed?, fill? }) → stroke
paintAgent.shape({ kind, rect?, from?, to?, points?, color?, width?, fill?, opacity?, pressure?, layerId? }) → stroke
paintAgent.image({ png, rect?, layerId? }) → image        // async, decodes the picture
paintAgent.createLayer({ name?, owner?, type?, opacity?, blend?, id? }) → layer
paintAgent.updateLayer({ layerId, name?, opacity?, blend?, visible?, locked? }) → layer
paintAgent.deleteLayer(layerId)
paintAgent.clear({ layerId? })

paintAgent.undo() → boolean
paintAgent.redo() → boolean
paintAgent.snapshot({ scale? } = {}) → Promise<data URL of the paper>
paintAgent.document() → the .paint JSON
paintAgent.load(documentJson) → the opened document
paintAgent.log() → the command log, newest first
paintAgent.describe() → this contract, as a string
paintAgent.schema() → the commands and their fields, as an object
paintAgent.starterScript() → a starter script for this document
```

Every call is validated, lands on the undo stack and is written into the
command log the person sees in the AI sheet. A call that breaks a rule throws an
`Error` with something worth reading, and changes nothing.

### Working geometry

Points are `{ x, y, p }` (or `[x, y]` / `[x, y, p]`) in document pixels:
`(0, 0)` is the top-left of the paper, `x` grows right, `y` grows down, `p` is
pressure 0–1. Points outside the paper are clamped to its edge. Default paper is
1500 × 2000.

A document is not opened by this API: the person's drawing is. Calls add to it.

### A first drawing

```js
const a = window.paintAgent;

a.createLayer({ name: "Study", owner: "ai", opacity: 0.9 });

a.stroke({
  points: [[270, 1400], [750, 560], [1230, 1440]],
  color: "#c73e1d",
  width: 18,
  tool: "pen",
});

a.shape({
  kind: "ellipse",
  rect: { x: 390, y: 360, w: 720, h: 800 },
  fill: "#f3b455",
  opacity: 0.35,
});

a.clear({ layerId: "layer-ai" });        // nothing to undo by hand
a.undo();                                 // the person's undo, one command
```

### A whole picture, generated elsewhere

```js
a.image({ png: pngDataUrl });                       // on an AI raster layer
a.image({ png: pngDataUrl, rect: { x: 0, y: 0, w: 1500, h: 2000 } });
```

### A drawing in progress, from another tool

A tool that cannot run in this browser can still paint: post a script, and the
Import panel replays it with a scrubber before the person keeps it. The format is
the same as above.

### What the person keeps control of

- **Undo** — every command is one step back.
- **Hide** — a hidden layer is not drawn.
- **Lock** — a locked layer refuses the API until it is unlocked.
- **Owner** — the layer sheet says whether a layer is the person's or the AI's.
- **The log** — every command, when it landed and whether it worked, in the AI
  sheet.

An agent is a collaborator with a hand, not a pen it can take away.
