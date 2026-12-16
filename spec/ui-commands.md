# Screens — the `uiAgent` command protocol

`window.uiAgent` is the agent's door into the `.ui` document. Every call is a
command: it lands on the person's undo stack, repaints the stage and is written
into the command log in the AI sheet. The person can undo it, edit it or delete
it from the inspector.

A script is JSON — `{ "format": "ui-commands", "commands": [ … ] }` or a bare
array — run as one undo step from the Script tab. Commands that fail are
skipped and reported; the others still apply.

## Commands

| `op` | Fields | Result |
| --- | --- | --- |
| `screen` | `id?`, `name?`, `width?` (120…2400), `height?` (120…2400), `background?` | Adds an empty screen. |
| `updateScreen` | `screenId`, `name?`, `width?`, `height?`, `background?` | Changes a screen's properties. |
| `deleteScreen` | `screenId` | Removes a screen; the last screen stays. |
| `node` | `type`, `screenId?`, `parentId?`, `rect?`, `name?`, `text?`, `src?`, `style?`, `width?`, `height?`, `componentId?`, `variantId?`, `props?`, `id?` | Adds a node to the screen (or to a `frame`/`stack` parent) and returns its id and rect. |
| `update` | `id`, `name?`, `text?`, `src?`, `rect?`, `width?`, `height?`, `style?`, `props?`, `variantId?`, `componentId?` | Changes fields of a node. `style` is patched; `border: null` removes a border. |
| `move` | `id`, `x?`, `y?` or `dx?`, `dy?` | Moves a node. |
| `resize` | `id`, `w`, `h` | Resizes a node (minimum 1). |
| `remove` | `id` | Removes a node and its children. |
| `duplicate` | `id` | Clones a node (fresh ids) offset by 16, 16. |
| `token` | `group`, `name`, `value` | Sets a token; numeric groups (`space`, `radius`, `size`) need a number, `color` needs a CSS colour or token. |
| `component` | `nodeId`, `name?`, `description?`, `id?` | Moves the node into a new component template (default variant) and replaces it with an instance keeping its id and rect. |
| `variant` | `componentId`, `name?`, `from?`, `style?`, `textStyle?`, `props?`, `id?` | Adds a variant cloned from `from` (or the first variant) with patches applied. |
| `insert` | `componentId`, `variantId?`, `props?`, `rect?`, `screenId?`, `parentId?`, `name?`, `id?` | Adds an instance of a component variant. |
| `detach` | `id` | Replaces a component instance with a resolved `frame` at the same position and size, its children, text and styles baked in; the component and its variants stay unchanged. A locked instance is refused. |

Node types are `frame`, `stack`, `text`, `button`, `rect`, `image`, `instance`.
`type` is also accepted as an alias for `op` when no `op` is given; `add` is an
alias for `node` and `delete` for `remove`.

### Style values

Any style value may be a literal or a token reference:

```
fill: "$color.accent"           color: "$color.accent-ink"
padding: "$space.md"            gap: "$space.sm"
fontSize: "$size.title"         fontFamily: "$font.heading"
radius: "$radius.pill"          border: { width: 1, color: "$color.line" }
```

`style` in `update` is merged into the existing style; `null` deletes the key.
Defaults for a fresh node come from the node type (text is ink, 16 px, regular;
button is accent, pill, 600; stacks are columns with 8 px gap and 16 px padding).

## JavaScript API

```
window.uiAgent
  .screen({ name?, width?, height?, background?, id? })
  .updateScreen({ screenId, name?, width?, height?, background? })
  .deleteScreen(screenId)
  .add({ type, screenId?, parentId?, rect?, name?, text?, src?, style?, width?, height? })
  .update({ id, name?, text?, src?, rect?, style?, props?, variantId?, componentId? })
  .move({ id, x?, y?, dx?, dy? })
  .resize({ id, w, h })
  .remove(id)
  .duplicate(id)
  .token({ group, name, value })
  .component({ nodeId, name?, description?, id? })
  .variant({ componentId, name?, from?, style?, textStyle?, props? })
  .insert({ componentId, variantId?, props?, rect?, screenId?, parentId? })
  .detach(id)
  .undo() .redo()
  .document() → the .ui JSON
  .load(documentJson)
  .describe() .schema() .starterScript() .log()
```

Every API method returns the command's result object (`{ op, … }`) or throws
with a readable message; a failed call is recorded in the log with `ok: false`.
`document()` returns a deep copy, so mutating it does not change the drawing.

## Example

```js
const a = window.uiAgent;

// A new phone screen
const { screenId } = a.screen({ name: "Detail", width: 390, height: 844 });

// Add a text node
const title = a.add({
  type: "text",
  screenId,
  text: "Koi pond",
  rect: { x: 24, y: 80, w: 342, h: 48 },
  style: { fontSize: "$size.display", fontFamily: "$font.heading", color: "$color.ink" }
});

// Insert a component variant with a prop override
a.insert({
  componentId: "cmp-button",
  variantId: "primary",
  props: { label: "Book a visit" },
  rect: { x: 24, y: 160, w: 180, h: 48 },
  screenId
});

// Change a token: every reference in the document and both exports follow
a.token({ group: "color", name: "accent", value: "#2f6f8f" });

// Turn a frame you added into a reusable component
a.component({ nodeId: "some-frame-id", name: "Booking row" });
```

## Notes

- Coordinates are screen pixels: `(0, 0)` is the top-left of the screen. Adding a
  node without a `rect` places it near the upper-left with a small stagger.
- Children of a stack are laid out by the stack; changing their `rect.x/y` has
  no visible effect (their size does).
- `component` refuses a node that is already an instance; insert the existing
  component instead.
- The agent cannot bypass the document model: every change goes through the
  same normalizer a `.ui` file does, and every change is undoable in one step.
