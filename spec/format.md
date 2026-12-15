# The `.paint` document — version 2

> A `.paint` file can now be part of a **page**, the one document ProgrammArtist's Paint and
> Screens modes share. New saves from either mode write a `page` wrapper holding this
> paint half and the UI half together; older `format: "paint"` files still open
> and are filled in with a default UI half. See [`page.md`](page.md).

A `.paint` file is a drawing, not a screenshot. It holds layers of strokes and
placed pictures with their geometry, colour, pressure and order, and a renderer
replays it. That is why the same file is an honest 1× PNG, a 3× PNG, a print on
a 300 dpi page, an SVG of one path per stroke and a vector PDF page, and why an
agent can paint into it and the person can undo, hide or lock every mark it made.

`spec/schema.json` is the same contract as JSON Schema, and the code is
`js/document.js`.

## The document

```json
{
  "format": "paint",
  "version": 2,
  "name": "Untitled",
  "canvas": { "width": 1500, "height": 2000, "background": "#f8f5ef" },
  "layers": [],
  "strokes": [],
  "images": []
}
```

| Field     | Rule                                                          |
| --------- | ------------------------------------------------------------- |
| `format`  | exactly `"paint"`; anything else is not this format             |
| `version` | the format version, this document is `2`                         |
| `name`    | 0–80 characters, shown in the top bar and used in file names    |
| `canvas`  | the paper: integer width and height, 64–8192, and its background |
| `layers`  | at least one, in paint order                                    |
| `strokes` | every brush mark; `z` decides the order within a layer           |
| `images`  | every placed picture; `z` decides the order within a layer       |

Unknown fields are ignored, so a reader that knows more than it needs may write
them; a reader must never need them.

A version higher than the reader's is refused with a clear message. Version 1
opens as version 2: every stroke gains `pressure: 1` (a natural curve), and the two
new brushes are simply absent. A v1 reader that meets a v2 file does not know
`chalk` or `watercolor`; it drops those strokes when it tries to repair, which is
why writers bump the version.

## A layer

```json
{
  "id": "layer-ink",
  "name": "Ink",
  "type": "vector",
  "owner": "human",
  "opacity": 1,
  "blend": "normal",
  "visible": true,
  "locked": false
}
```

- `type`: `vector` (strokes) or `raster` (imported and AI-generated pictures).
- `owner`: `human` or `ai`. It is a label, not a permission: it says who made
  the layer, and both painters can hide, lock and delete it.
- `opacity`: 0–1, applied to the whole layer when it is composited.
- `blend`: `normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`,
  `color-dodge`, `color-burn`, `hard-light`, `soft-light`, `difference`,
  `exclusion`, `hue`, `saturation`, `color` or `luminosity`.
- `visible`: a hidden layer is not drawn and is not exported.
- `locked`: a locked layer cannot be painted on, cleared, changed or deleted by an
  agent until the person unlocks it in the Layers sheet. The lock protects a
  drawing from an agent as much as from a finger.

## A stroke

```json
{
  "id": "stroke-1",
  "layerId": "layer-ink",
  "tool": "pen",
  "color": "#1b1a18",
  "width": 8,
  "opacity": 1,
  "pressure": 1,
  "points": [{ "x": 120, "y": 240, "p": 0.62 }, { "x": 180, "y": 260, "p": 0.7 }],
  "closed": false,
  "fill": null,
  "seed": 123456789,
  "author": "human",
  "at": "2026-12-14T11:08:13.000Z",
  "z": 1
}
```

- `tool`: `pen`, `marker`, `pencil`, `chalk`, `watercolor`, `airbrush` or
  `eraser`.
- `points`: one or more. `x` and `y` are document pixels — `(0, 0)` is the
  top-left of the paper, `x` grows right, `y` grows down. They are clamped to
  the paper when read. `p` is pressure, 0–1, and is optional; a mouse draws at
  0.65.
- `color`: a CSS colour (`#rgb`, `#rrggbb`, `rgb(…)`, `hsl(…)` or a name).
- `width`: 0–400 document pixels. `0` draws only the fill of a closed shape.
- `opacity`: 0.02–1 for the stroke as a whole, on top of the brush's own look.
- `pressure`: how the brush answers pressure, 0.4–3, and it belongs to the
  stroke so a reopened drawing and an export look exactly as it did. `1` is
  Natural, `1.5` is Soft (light pressure is much thinner) and `0.65` is Firm.
- `closed`: close the outline; with `fill`, paint the inside first.
- `fill`: a CSS colour, or `null`. A filled stroke needs three or more points.
- `seed`: an integer that makes grain, jitter and spray identical on every
  render, so a pencil stroke is the same pencil stroke in the preview, the PNG
  and a reopened file.
- `author`: `human` or `ai`, for the badges in the layer sheet.
- `at`: when it was drawn, as an ISO 8601 date-time.
- `z`: paint order within its layer, ascending; what is later is on top. Missing
  values are given increasing integers when a document is read.

### How brushes replay

- **pen** — smoothed segments with round caps. When it is opaque the width
  follows `p` (`width × (0.35 + 0.9 p^pressure)`), so the Apple Pencil tapers.
  When it is translucent the whole path is drawn once at the mean pressure, so no
  two segments overlap and darken at a seam.
- **marker** — one path at a constant width, at 62% of the stroke's opacity.
- **pencil** — three jittered passes seeded by `seed`, at decreasing width and
  opacity, so the line has tooth.
- **chalk** — two jittered passes plus a dust of small soft dots, seeded by
  `seed`; width and darkness follow pressure.
- **watercolor** — a spray of soft stamps with a darker, pooled rim, spaced along
  the path and seeded by `seed`; pigment builds where the path is dense, and
  pressure opens the dab.
- **airbrush** — a spray of soft stamps along the path, spaced by width, seeded
  by `seed`, building up colour where the path is dense.
- **eraser** — `destination-out` against its own layer only, so it never eats
  another layer or the paper.

The Paint dock's **Curve** pen is an input tool, not a file-level brush: it
samples its smooth Bézier path into ordinary pressure points and saves it as a
`pen` stroke (`closed: true` when closed by Done or by tapping the first
anchor), so the renderer, SVG, PDF, locks and image fills need no special case.
The **Line**, **Rectangle** and **Ellipse** tools work the same way: their drag
is sampled into pressure points and saved as a `pen` stroke, open for a line and
closed for a rectangle or ellipse.

## A placed picture

```json
{
  "id": "image-1",
  "layerId": "layer-ai-image",
  "png": "data:image/png;base64,….png bytes…",
  "rect": { "x": 80, "y": 120, "w": 1200, "h": 1500 },
  "author": "ai",
  "at": "2026-12-14T11:09:00.000Z",
  "z": 2
}
```

`png` must be a `data:image/…` URL. `rect` is where it sits on the paper, in
document pixels; it is clamped to fit inside the paper. Pictures are drawn in the
same order as strokes, by `z`, so a stroke may sit above or below a picture.

## Rendering

1. Fill the paper with `canvas.background`.
2. For each layer in array order, if `visible` and `opacity > 0`: replay its
   strokes and images sorted by `z` into an offscreen canvas of the same size,
   clipped to the paper, then composite it with the layer's `opacity` and `blend`.
3. The screen, every export and the AI snapshot all use this same function, so a
   stroke looks the same under the finger and at 3×.

Strokes are built from smoothed points (a quadratic through each point between
the midpoints), not straight segments, so a slow hand makes a calm line.

Guides (grid, thirds, centre and the symmetry axes) are drawn over the paper on
the screen only. They are a way of looking, not part of the drawing, and no export
contains them. Symmetry is a drawing aid: when it is on, a stroke and its mirrored
copies are ordinary strokes on the same layer, and one undo puts them all away.
Radial symmetry rotates each stroke around the page centre at 4, 6 or 8 repeats
(including the original) and commits the rotated copies as ordinary strokes on
the original's layer, so locks, exports and image fills treat them like any other
stroke. Its axes are guide lines on the overlay only.

## Exports

| Format   | What it is                                                             |
| -------- | ---------------------------------------------------------------------- |
| PNG      | a render at 1×, 2× or 3×, lossless                                        |
| JPEG     | a render at 1×, 2× or 3×, quality you choose                               |
| Print    | the paper centred on a white A4, A5 or Letter page at 300 dpi               |
| SVG      | one `<path>` per stroke, one `<image>` per picture, in the layer's group   |
| PDF      | an A4, A5 or Letter page, a path per stroke (`m`, `c`, `S`), pictures too |
| `.paint` | this document, unchanged                                                  |

A layer that holds an eraser (or a picture, in PDF) is flattened to a picture at
2× in SVG and at about 1× in PDF, because an eraser removes pixels and a path
cannot say what it removed. Everything else stays a path.

Pressure is flattened to one width per stroke in SVG and PDF, because a path has
one width. Watercolour becomes a soft blurred path in SVG, and a wide, faint
stroke in PDF; chalk becomes a solid path at 80% opacity.

## Rules a reader must keep

- Accept `points` as objects `{x, y, p}` or arrays `[x, y]` / `[x, y, p]`.
- Clamp points into `[0, width] × [0, height]`, widths into `0…400`, opacity
  into `0.02…1`, pressure into `0.4…3` and a point's pressure into `0…1`.
- Drop a stroke whose layer is unknown, whose points are empty, or whose numbers
  are missing — and say so — when repairing; refuse the whole document when not.
- Give a missing `id`, `seed`, `author`, `at`, `pressure` and `z` sensible
  values rather than refusing a whole drawing for a missing label.
- Never edit a `.paint` file to change how it looks: change the strokes. A file
  that is right is right in every format.
