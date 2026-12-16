# Screens — the `.ui` format (version 1)

> A `.ui` file can now be part of a **page**, the one document ProgrammArtist's Paint and
> Screens modes share. New saves from either mode write a `page` wrapper holding this
> UI half and the paint half together; older `format: "ui"` files still open
> and are filled in with a blank painting half. See [`page.md`](page.md).

A `.ui` file is a JSON document describing screens of interface nodes, design
tokens and reusable components with variants. Nothing in it is a screenshot:
the preview, the HTML/CSS export and the SwiftUI export all replay the same
document, so one change lands everywhere.

```
{
  "format": "ui",
  "version": 1,
  "name": "Untitled",
  "tokens": { … },
  "components": [ … ],
  "screens": [ … ]
}
```

`format` is always `"ui"`. `version` is `1`; a document claiming a higher
version is refused. Readers clean what they read: with `repair: true` (files
opened from the shelf) a broken node or screen is dropped and the rest is kept;
with `repair: false` (files opened by hand, `uiAgent.load`) the first problem
throws with a message naming the path, such as `screens[0]: nodes[2]: …`.

## Tokens

`tokens` holds named values. A style value is either a literal or a token
reference `"$group.name"` (for example `"$color.accent"`, `"$space.md"`,
`"$size.title"`, `"$font.heading"`). The defaults are:

| Group | Default names | Units |
| --- | --- | --- |
| `color` | `ink` `canvas` `paper` `muted` `line` `accent` `accent-ink` `tint` `ai` `ai-tint` `danger` | CSS colour |
| `space` | `none` `xs` `sm` `md` `lg` `xl` `xxl` `huge` | px (number) |
| `radius` | `none` `sm` `md` `lg` `pill` | px (number) |
| `size` | `caption` `label` `body` `title` `display` | px (number) |
| `font` | `body` `heading` | CSS font stack |

Numbers in `space`, `radius` and `size` are pixels. Extra groups and names may
be added; names use letters, digits and `-`.

## Nodes

A node is `{ id, type, name, rect, style, … }`. `rect` is
`{ x, y, w, h }` in screen pixels. `id` is unique among the screen trees.
A node may also carry `visible: false` (not rendered in the preview or exports)
and `locked: true` (cannot be edited, moved, resized or removed from Screens;
its children, and anything painted under it, are protected).

| Type | Extra fields | Notes |
| --- | --- | --- |
| `frame` | `children[]`, `linkScreenId?` | A box; children use x/y inside it. |
| `stack` | `children[]` | Lays children out by `direction`, `gap`, `padding`, `align`, `justify`. |
| `text` | `text` | Newlines are kept; `align` is left/centre/right. |
| `button` | `text`, `linkScreenId?` | A centred label in a filled box. |
| `rect` | – | A filled box. |
| `image` | `src`, `altText?`, `paintLayerId?` | A URL or a painted layer; an empty source shows a placeholder. `altText` absent means unspecified, `""` marks it decorative, and text up to 250 characters is its description. |
| `instance` | `componentId`, `variantId`, `props`, `paintLayerId?`, `src?` | Resolves a component variant; `paintLayerId` / `src` override any image node in the template. |

`style` keys: `fill`, `color`, `radius`, `padding`, `gap`, `direction`
(`row`|`column`), `align` (`start`|`center`|`end`|`stretch`), `justify`
(`start`|`center`|`end`|`between`), `fontSize`, `fontWeight` (`400`…`700`),
`fontFamily`, `border` (`{ width, color }`), `opacity` (0…1), `fit`
(`cover`|`contain`|`fill`). Any dimension accepts a number, a numeric string or
a numeric token; any colour accepts a CSS colour or a colour token.

### Smart guides

While a top-level node or a frame child is dragged or resized in Screens, its
edges and centre lines snap within 6 px to other visible nodes, its parent frame
and the screen edges. Equal-spacing hints appear when the gap to a sibling
matches an existing sibling gap or when both sides of the node have the same
gap; those spacing matches also snap within 6 px. Locked nodes are snap targets
but are never moved. Children of a stack are left to the stack's layout and do
not snap. Guides and spacing hints are preview-only and disappear on release;
the whole gesture commits as one undo step.

### Screen links

A `frame` or `button` may carry `linkScreenId` naming another screen in the
document. The Screens inspector's **Link** control sets it to any other screen,
including hidden ones, or clears it with **No link**; setting or clearing is one
undo step, and a link whose screen is missing is kept but ignored. On the board
a linked node shows a small chain badge in its top-right corner, and exports
render it unchanged (no badge, no link metadata). In Presentation, tapping a
linked frame or button (pointer movement under 8 px) jumps to the target when it
is in the current visible screens list; hidden or missing targets do nothing,
and swipes, arrows and the Previous/Next pill work as before.

### Image descriptions

On an ordinary `image` node, `altText` is optional: absent means unspecified
(keeping legacy silent export behavior), `""` marks the image decorative, and
other text (trimmed, at most 250 characters) is its description. The inspector
edits it as one undoable change and offers **Decorative image**. HTML/CSS and
Page bundle exports put descriptions in `alt`, mark decorative images
`aria-hidden`, and SwiftUI emits `.accessibilityLabel` or
`.accessibilityHidden(true)`. Visual output never changes. Instances keep the
template image's description; there is no per-instance alt override.

### Row order

In the unified Layers panel, painted-layer rows can be dragged to reorder the
`layers` array (first is bottom, last is top): this changes paint stacking and
export order. Screen rows can be dragged to reorder the `screens` array, which
changes their order on the Screens board and in exported sections. The same
rows also offer **Move up** and **Move down** buttons, disabled at their
boundaries and on locked rows; both paths use the same reorder commit. Frame
rows are not reordered, a drop indicator shows the target slot, and each
completed reorder is one undoable `store.change`.

### Stack layout

For a stack, the content box is `rect` minus `padding` on every side.
Children keep their `rect.w`/`rect.h`; with `align: "stretch"` the cross-axis
size becomes the content box. Children are placed along the main axis
(`row` → x, `column` → y) separated by `gap`, then the leftover space follows
`justify`; on the cross axis they follow `align`. The preview and selection
geometry use these computed positions; the HTML export expresses the same rules
with flexbox.

## Painted image sources

An image node (or a component instance whose template holds an image node) can
name a paint layer in `paintLayerId` instead of a URL. The layer's strokes are
rendered as the node's image: clipped to the node rect and fitted by `style.fit`
(`cover` by default, `contain` or `fill`), with no page background. A layer may
carry a `clip` rect on the paper; a clipped layer draws only inside that rect
and, when used as an image source, that rect is the source region fitted into
the node.

If `paintLayerId` names a missing layer the node falls back to `src`, then to a
placeholder. On an instance, `paintLayerId` (or `src`) overrides the image
source of every image node in the resolved component template. Both HTML/CSS and
SwiftUI exports embed the painted source as a PNG data URL (`n-paint-image` in
HTML; `Image(paintBase64:)` in SwiftUI). In the inspector's Image section the
source picker switches between URL and Paint layer; **Paint here** on an image
node creates (or reuses) a temporary layer clipped to the node's rect mapped
onto the page, switches to Paint focused on that rect, and offers a Return to
Screens bar while it is active.

## Components

```
{
  "id": "cmp-button",
  "name": "Button",
  "description": "Primary action.",
  "root": { …a node template… },
  "variants": [
    { "id": "primary", "name": "Primary", "props": { "label": "Continue" }, "style": {}, "textStyle": {} },
    { "id": "quiet", "name": "Quiet", "props": { "label": "Cancel" },
      "style": { "fill": "transparent", "color": "$color.ink", "border": { "width": 1, "color": "$color.line" } } }
  ]
}
```

The root is a normal node template with its `x`/`y` at 0. Text in the template
may contain `{prop}` placeholders (`{label}`, `{title}`, `{body}`). A variant
patches the root style with `style` and every text node with `textStyle`; a
`null` value removes that style key. `props` are the variant's default prop
values.

Resolving an instance clones the template, gives the root the instance's
`rect`, applies the variant patches and the instance's own `style` overrides (if
any), merges `{ ...variant.props, ...instance.props }`, and substitutes each
`{key}` in text. Template child ids are scoped as `<instanceId>/<childId>` so
resolved trees stay unique. Detaching an instance replaces it in place with that
resolved tree as an ordinary `frame` (same id, position, size and visibility),
baking the variant patches, props and style overrides into the nodes; the
component and its variants are left unchanged. A locked instance refuses to
detach. A `.ui` document may contain components that are
not used yet; the starter document ships `Button` (Primary, Quiet, Danger),
`Card` (Paper, Ink) and `Badge` (Accent, AI).

## Screens

```
{ "id": "screen-welcome", "name": "Welcome", "width": 390, "height": 844,
  "background": "$color.canvas", "visible": true, "locked": false,
  "paintPageId": "shared", "nodes": [ … ] }
```

`width` and `height` are clamped to 120…2400. A document always has at least
one screen. `visible: false` hides the screen from the preview and exports;
`locked: true` locks every node on the screen. On a page, `paintPageId`
optionally names the paint page the screen paints on (`"shared"` or an id from
the page's `paintPages`; missing means shared) — see [`page.md`](page.md).

## Locks

A page has one lock model shared by Paint and Screens:

- **A locked paint layer** cannot be painted on, edited, hidden or deleted by
  the agent, and Screens will not replace or hide its content: an image node
  using that layer as its source cannot switch source, swap to a URL, hide or
  be removed until the layer is unlocked. The Layers panel refuses to hide a
  locked layer. Only the person can unlock it in Layers.
- **A locked UI frame** (or a locked screen) cannot be edited, moved, resized,
  removed or added to from Screens, and an agent command cannot unlock it. Its
  rectangle, mapped onto the page, is kept free of paint strokes: the Paint
  canvas and the paint exports (PNG, JPEG, Print, SVG, PDF) clip paint out of
  the composited area.
- **Visibility**: `visible: false` on a screen or frame hides it from the
  Screens preview, the Paint underlay, the Screens PDF and the HTML/CSS and
  SwiftUI exports. Locked items cannot be hidden until they are unlocked.

The unified Layers panel (in the Paint Layers button and the Screens dock's
Layers button) lists the painted layers and the UI screens and frames together,
each with its owner (Human, AI or UI), a visibility eye and a lock. It re-renders
from the shared store, so changes from either mode, an agent, or another synced
tab appear in it.

## What the exports do

- **HTML/CSS** — one self-contained page. Tokens become `:root` custom
  properties (`--color-accent`), each screen becomes a `<section class="screen">`,
  each node a `<div>`/`<button>`/`<img>` with `n-<type>` classes and inline
  declarations generated by the same function the preview uses. Stacks are
  flex containers; children of frames/screens are absolutely positioned. When
  the page carries painted layers they are embedded behind each screen as a
  base64 PNG background (`.screen-paint`, with `data-paint="<paintPageId>"` when
  screens use different paint pages); `uiOnly: true` leaves them out.
- **SwiftUI** — one file: `import Foundation`, `import SwiftUI`, a
  `Color(hex:)` helper, an `Image(paintBase64:)` helper for painted layers, an
  `enum UITokens` holding the token values and font helpers, one `struct` per
  component variant (`UIButtonPrimary`, `UICardPaper`, …) with one `var` per
  prop plus `width`/`height`, one `struct` per screen (`WelcomeScreen`), and a
  `#Preview` for each included screen. Instances call their component view with
  their props and size. Frames place children with `.offset` inside a
  `ZStack(alignment: .topLeading)`; stacks use `VStack`/`HStack`. When the page
  has painted layers they are embedded as a base64 PNG scaled to fit behind the
  screen content; `uiOnly: true` leaves them out.
- **Screens PDF** — one PDF with a page per visible screen in board order. Each
  page is the screen's own size in points (`[0 0 width height]`), filled with
  the screen background, with that screen's painted layers fitted behind (locked
  UI areas clipped out) and its vector UI — text with the same standard
  Helvetica/Times fonts, rounded rectangles, embedded rasters only for painted
  image fills — drawn at 1:1 above. Hidden screens are skipped.
- **Screens PNGs** — one `.zip` (stored entries, no dependencies) with a 2× PNG
  per visible screen in board order, rendered at `screen.width × 2` by
  `screen.height × 2`: the screen background fills the picture, the screen's
  paint page is fitted behind with locked UI areas clipped out, and the UI
  screen is drawn above. Files are named after the screen (`<slug>.png`, then
  `-2`, `-3` … when names clash); hidden screens are skipped and the zip is
  named after the page.
- **Page bundle** — one `.zip` built in plain JS (stored entries, no
  dependencies): `index.html` linking `styles.css`, `painted-layers.png`
  referenced by the HTML and CSS when the page has painted layers and the scope
  is whole page, `<slug>.swift`, `<slug>.ui` and `README.md`. `uiOnly: true`
  omits `painted-layers.png`, the `.screen-paint` styles and the SwiftUI painted
  background. The single-file HTML and SwiftUI exports keep their embedded
  stylesheet and base64 painting.
- **`.ui`** — the document itself, JSON. Reopening it passes through the same
  normalizer.
