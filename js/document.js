// Paint — the document model.
//
// A .paint file is not pixels: it is layers of strokes and placed images, with
// the order, colour, width and pressure of every stroke. The renderer replays
// it, so the same file can be screen-glue or a 4600-pixel PNG, an SVG of one
// path per stroke, or a vector PDF page without losing a line.
//
// spec/format.md is the written contract; spec/schema.json is the same in JSON
// Schema. Keep the three in step.

export const FORMAT = "paint";
export const VERSION = 2;

export const TOOLS = ["pen", "marker", "pencil", "chalk", "watercolor", "airbrush", "eraser"];
export const TOOL_LABELS = {
  pen: "Pen",
  marker: "Marker",
  pencil: "Pencil",
  chalk: "Chalk",
  watercolor: "Watercolour",
  airbrush: "Airbrush",
  eraser: "Eraser",
};

export const BLENDS = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
];

export const AUTHORS = ["human", "ai"];

export const DEFAULT_BACKGROUND = "#f8f5ef";
export const DEFAULT_INK = "#1b1a18";

const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\)|[a-z]{3,20})$/i;
const MAX_HISTORY = 80;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round2 = (value) => Math.round(value * 100) / 100;

function num(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function str(value, fallback) {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export function isColor(value) {
  return typeof value === "string" && COLOR_RE.test(value.trim());
}

export function uid(prefix = "id") {
  const time = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${time}-${rand}`;
}

export function newSeed() {
  return Math.floor(Math.random() * 2147483647);
}

function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function seedFromId(id) {
  return typeof id === "string" && id ? hashString(id) : newSeed();
}

function normalizeClip(raw) {
  if (!raw || typeof raw !== "object") return null;
  const x = num(raw.x, NaN);
  const y = num(raw.y, NaN);
  const w = num(raw.w, NaN);
  const h = num(raw.h, NaN);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  return { x: round2(x), y: round2(y), w: round2(w), h: round2(h) };
}

export function createLayer(options = {}) {
  const layer = {
    id: str(options.id, uid("layer")),
    name: str(options.name, "Layer").slice(0, 40),
    type: options.type === "raster" ? "raster" : "vector",
    owner: AUTHORS.includes(options.owner) ? options.owner : "human",
    opacity: clamp(num(options.opacity, 1), 0, 1),
    blend: BLENDS.includes(options.blend) ? options.blend : "normal",
    visible: options.visible !== false,
    locked: options.locked === true,
  };
  // A layer may be clipped to a rectangle of the paper (the temporary layer
  // behind "Paint here" is clipped to the image node's rect).
  const clip = normalizeClip(options.clip);
  if (clip) layer.clip = clip;
  return layer;
}

export function createDocument(options = {}) {
  const width = Math.round(clamp(num(options.width, 1500), 64, 8192));
  const height = Math.round(clamp(num(options.height, 2000), 64, 8192));
  return {
    format: FORMAT,
    version: VERSION,
    name: str(options.name, "Untitled").slice(0, 80),
    canvas: {
      width,
      height,
      background: isColor(options.background) ? options.background : DEFAULT_BACKGROUND,
    },
    layers: [createLayer({ name: "Ink", owner: "human", type: "vector" })],
    strokes: [],
    images: [],
  };
}

export function cloneDoc(doc) {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(doc);
    } catch (error) {
      // Falls through to JSON for older engines.
    }
  }
  return JSON.parse(JSON.stringify(doc));
}

export function nextZ(doc) {
  let z = 0;
  for (const stroke of doc.strokes) z = Math.max(z, num(stroke.z, 0));
  for (const image of doc.images) z = Math.max(z, num(image.z, 0));
  return z + 1;
}

function normalizePoint(raw, width, height) {
  let x;
  let y;
  let pressure = 0.65;
  if (Array.isArray(raw)) {
    x = num(raw[0], NaN);
    y = num(raw[1], NaN);
    pressure = num(raw[2], 0.65);
  } else if (raw && typeof raw === "object") {
    x = num(raw.x, NaN);
    y = num(raw.y, NaN);
    pressure = num(raw.p ?? raw.pressure, 0.65);
  } else {
    throw new Error("Each point must be { x, y, p } or [x, y, p].");
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error("Each point needs a numeric x and y.");
  }
  return {
    x: round2(clamp(x, 0, width)),
    y: round2(clamp(y, 0, height)),
    p: round2(clamp(pressure, 0, 1)),
  };
}

export function normalizeStroke(raw, options = {}) {
  const doc = options.doc;
  if (!doc || !doc.canvas) throw new Error("normalizeStroke needs a document.");
  if (!raw || typeof raw !== "object") throw new Error("A stroke must be an object.");

  let tool = "pen";
  if (raw.tool != null) {
    if (!TOOLS.includes(raw.tool)) {
      throw new Error(`Unknown tool ${JSON.stringify(raw.tool)}. Use ${TOOLS.join(", ")}.`);
    }
    tool = raw.tool;
  }

  const rawPoints = Array.isArray(raw.points) ? raw.points : [];
  if (!rawPoints.length) throw new Error("A stroke needs at least one point.");
  const points = rawPoints.map((point) => normalizePoint(point, doc.canvas.width, doc.canvas.height));

  const color = str(raw.color, DEFAULT_INK);
  if (!isColor(color)) throw new Error(`Not a colour: ${JSON.stringify(raw.color)}.`);

  const layerIds = options.layerIds || new Set(doc.layers.map((layer) => layer.id));
  let layerId = str(raw.layerId, options.fallbackLayer || doc.layers[0].id);
  if (!layerIds.has(layerId)) {
    throw new Error(`Unknown layerId ${JSON.stringify(raw.layerId)}.`);
  }

  const fill = isColor(raw.fill) ? raw.fill.trim() : null;
  const id = str(raw.id, uid("stroke"));

  return {
    id,
    layerId,
    tool,
    color,
    width: round2(clamp(num(raw.width, tool === "marker" ? 24 : 8), 0, 400)),
    opacity: round2(clamp(num(raw.opacity, 1), 0.02, 1)),
    points,
    closed: raw.closed === true,
    fill,
    seed: Math.round(clamp(num(raw.seed, seedFromId(id)), 0, 2147483646)),
    author: AUTHORS.includes(raw.author) ? raw.author : options.author || "human",
    at: str(raw.at, new Date().toISOString()),
    z: round2(num(raw.z, num(options.z, 0))),
    pressure: round2(clamp(num(raw.pressure, 1), 0.4, 3)),
  };
}

export function normalizeImage(raw, options = {}) {
  const doc = options.doc;
  if (!doc || !doc.canvas) throw new Error("normalizeImage needs a document.");
  if (!raw || typeof raw !== "object") throw new Error("An image must be an object.");

  const png = typeof raw.png === "string" ? raw.png.trim() : "";
  if (!png.startsWith("data:image/")) {
    throw new Error('An image needs png as a data URL, such as "data:image/png;base64,…".');
  }

  const layerIds = options.layerIds || new Set(doc.layers.map((layer) => layer.id));
  const layerId = str(raw.layerId, options.fallbackLayer || doc.layers[0].id);
  if (!layerIds.has(layerId)) throw new Error(`Unknown layerId ${JSON.stringify(raw.layerId)}.`);

  const rawRect = raw.rect && typeof raw.rect === "object" ? raw.rect : {};
  const width = clamp(num(rawRect.w, doc.canvas.width), 1, doc.canvas.width);
  const height = clamp(num(rawRect.h, doc.canvas.height), 1, doc.canvas.height);
  const x = clamp(num(rawRect.x, 0), 0, doc.canvas.width - width);
  const y = clamp(num(rawRect.y, 0), 0, doc.canvas.height - height);

  return {
    id: str(raw.id, uid("image")),
    layerId,
    png,
    rect: { x: round2(x), y: round2(y), w: round2(width), h: round2(height) },
    author: AUTHORS.includes(raw.author) ? raw.author : options.author || "human",
    at: str(raw.at, new Date().toISOString()),
    z: round2(num(raw.z, num(options.z, 0))),
  };
}

/**
 * Turn anything that claims to be a document into a clean one.
 * With repair: true (the default) a broken stroke is dropped and the rest is
 * kept; with repair: false the first problem throws, which is what the agent
 * API and the files opened by hand want.
 */
export function normalizeDocument(input, options = {}) {
  const repair = options.repair !== false;
  const fail = (message) => {
    throw new Error(message);
  };

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("A .paint document must be a JSON object.");
  }
  if (input.format !== FORMAT) {
    fail(`Not a .paint document (format is ${JSON.stringify(input.format ?? null)}).`);
  }
  const version = num(input.version, 0);
  if (!version) fail("This document has no version number.");
  if (version > VERSION) {
    fail(`This document was made with Paint v${version}; this build reads v${VERSION}.`);
  }
  // v1 → v2: every stroke gains a pressure curve, and two brushes are new.
  // The defaults below fill both, so a v1 file opens exactly as it was drawn.

  const rawCanvas = input.canvas && typeof input.canvas === "object" ? input.canvas : {};
  const doc = {
    format: FORMAT,
    version: VERSION,
    name: str(input.name, "Untitled").slice(0, 80),
    canvas: {
      width: Math.round(clamp(num(rawCanvas.width, 1500), 64, 8192)),
      height: Math.round(clamp(num(rawCanvas.height, 2000), 64, 8192)),
      background: isColor(rawCanvas.background) ? rawCanvas.background.trim() : DEFAULT_BACKGROUND,
    },
    layers: [],
    strokes: [],
    images: [],
  };

  const rawLayers = Array.isArray(input.layers) ? input.layers : [];
  const seen = new Set();
  rawLayers.forEach((raw, index) => {
    if (!raw || typeof raw !== "object") {
      if (!repair) fail(`layers[${index}] is not an object.`);
      return;
    }
    let id = str(raw.id, uid("layer"));
    if (seen.has(id)) {
      if (!repair) fail(`Two layers share the id ${JSON.stringify(id)}.`);
      id = uid("layer");
    }
    seen.add(id);
    doc.layers.push(
      createLayer({
        id,
        name: str(raw.name, `Layer ${index + 1}`),
        type: raw.type,
        owner: raw.owner,
        opacity: num(raw.opacity, 1),
        blend: raw.blend,
        visible: raw.visible,
        locked: raw.locked,
        clip: raw.clip,
      }),
    );
  });
  if (!doc.layers.length) {
    if (!repair) fail("A document needs at least one layer.");
    doc.layers.push(createLayer({ name: "Ink", owner: "human" }));
  }

  const layerIds = new Set(doc.layers.map((layer) => layer.id));
  const fallbackLayer = (doc.layers.find((layer) => layer.type === "vector") || doc.layers[0]).id;

  let zCursor = 0;
  const rawStrokes = Array.isArray(input.strokes) ? input.strokes : [];
  const rawImages = Array.isArray(input.images) ? input.images : [];
  for (const raw of [...rawStrokes, ...rawImages]) {
    if (raw && Number.isFinite(raw.z)) zCursor = Math.max(zCursor, raw.z);
  }
  zCursor += 1;
  const takeZ = (raw) => (raw && Number.isFinite(raw.z) ? raw.z : zCursor++);

  rawStrokes.forEach((raw, index) => {
    try {
      doc.strokes.push(
        normalizeStroke(raw, {
          doc,
          layerIds,
          fallbackLayer,
          z: takeZ(raw),
        }),
      );
    } catch (error) {
      if (!repair) fail(`strokes[${index}]: ${error.message}`);
      console.warn("Paint dropped a stroke:", error.message);
    }
  });

  rawImages.forEach((raw, index) => {
    try {
      doc.images.push(
        normalizeImage(raw, {
          doc,
          layerIds,
          fallbackLayer,
          z: takeZ(raw),
        }),
      );
    } catch (error) {
      if (!repair) fail(`images[${index}]: ${error.message}`);
      console.warn("Paint dropped an image:", error.message);
    }
  });

  return doc;
}

/**
 * The document plus the undo history that belongs to it. Every change is made
 * on a copy, so an undo is a pointer swap and never a broken half-state.
 */
export class PaintStore {
  constructor(doc) {
    this.doc = doc;
    this.undoStack = [];
    this.redoStack = [];
    this.maxHistory = MAX_HISTORY;
    this.listeners = new Set();
    this.activeLayerId = doc.layers[0] ? doc.layers[0].id : null;
    // True while a script is being previewed: the document on screen is a
    // rehearsal, so nothing else may paint into it and lose its work.
    this.previewing = false;
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event) {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error("Paint listener failed:", error);
      }
    }
  }

  layerById(id) {
    return this.doc.layers.find((layer) => layer.id === id) || null;
  }

  get activeLayer() {
    return this.layerById(this.activeLayerId);
  }

  setActiveLayer(id) {
    if (!this.layerById(id) || id === this.activeLayerId) return;
    this.activeLayerId = id;
    this.emit({ type: "active" });
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  /** Make a change on a draft of the document; if the mutator throws, nothing moves. */
  change(mutator, hint = {}) {
    if (this.previewing) {
      throw new Error("A script is being previewed. Keep or discard it before changing the drawing.");
    }
    const draft = cloneDoc(this.doc);
    const result = mutator(draft);
    this.undoStack.push(this.doc);
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack.length = 0;
    this.doc = draft;
    if (!this.layerById(this.activeLayerId)) {
      this.activeLayerId = draft.layers[0] ? draft.layers[0].id : null;
    }
    this.emit({ type: "change", hint, result });
    return result;
  }

  undo() {
    if (this.previewing || !this.canUndo) return false;
    this.redoStack.push(this.doc);
    this.doc = this.undoStack.pop();
    if (!this.layerById(this.activeLayerId)) {
      this.activeLayerId = this.doc.layers[0] ? this.doc.layers[0].id : null;
    }
    this.emit({ type: "change", hint: { all: true }, undo: true });
    return true;
  }

  redo() {
    if (this.previewing || !this.canRedo) return false;
    this.undoStack.push(this.doc);
    this.doc = this.redoStack.pop();
    if (!this.layerById(this.activeLayerId)) {
      this.activeLayerId = this.doc.layers[0] ? this.doc.layers[0].id : null;
    }
    this.emit({ type: "change", hint: { all: true }, redo: true });
    return true;
  }

  /** Swap in a whole document, from a file, a script or the autosave. */
  setDocument(doc, options = {}) {
    const record = options.record === true;
    const previous = this.doc;
    this.doc = doc;
    if (record) {
      this.undoStack.push(previous);
      if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
      this.redoStack.length = 0;
    }
    if (!this.layerById(this.activeLayerId)) {
      this.activeLayerId = doc.layers[0] ? doc.layers[0].id : null;
    }
    this.emit({ type: "change", hint: { all: true }, external: true });
  }

  /** The layer a human brush may paint on, creating a fresh one if every layer is shut. */
  ensurePaintLayer() {
    const active = this.activeLayer;
    if (active && active.type === "vector" && active.visible && !active.locked) {
      return active.id;
    }
    const open = this.doc.layers.find((layer) => layer.type === "vector" && layer.visible && !layer.locked);
    if (open) {
      this.activeLayerId = open.id;
      this.emit({ type: "active" });
      return open.id;
    }
    const created = this.change((doc) => {
      const layer = createLayer({ name: "Ink", owner: "human" });
      doc.layers.push(layer);
      return layer;
    }, { structure: true });
    this.activeLayerId = created.id;
    this.emit({ type: "active" });
    return created.id;
  }
}
