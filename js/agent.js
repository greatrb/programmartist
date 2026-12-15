// Paint — the AI channel.
//
// Everything an agent does is a command on the document: nothing is painted as
// pixels, every command lands on the undo stack, and every command is written
// into a log the person can read. A command script is just a list of them, so
// an imported drawing replays stroke by stroke with a scrubber.

import {
  BLENDS,
  DEFAULT_INK,
  VERSION,
  cloneDoc,
  createLayer,
  isColor,
  newSeed,
  nextZ,
  normalizeDocument,
  normalizeImage,
  normalizeStroke,
  uid,
} from "./document.js";
import { ensureImages, renderToCanvas } from "./renderer.js";
import { normalizePage, paintDocFor, paintPageFor } from "./page.js";

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const num = (value, fallback) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

export const COMMANDS = ["stroke", "shape", "image", "createLayer", "updateLayer", "deleteLayer", "clear"];

/* ------------------------------------------------------------- commands */

function opOf(command) {
  if (!command || typeof command !== "object" || Array.isArray(command)) {
    throw new Error('A command must be an object, like { "op": "stroke", "points": [...] }.');
  }
  const op = command.op || command.type || command.command;
  if (!op) throw new Error(`Every command needs an op. One of: ${COMMANDS.join(", ")}.`);
  return String(op);
}

function layerIdsOf(doc) {
  return new Set(doc.layers.map((layer) => layer.id));
}

function layerFor(doc, command, options = {}) {
  const wanted = typeof command.layerId === "string" ? command.layerId.trim() : "";
  if (wanted) {
    const layer = doc.layers.find((item) => item.id === wanted);
    if (!layer) {
      throw new Error(`Unknown layerId "${wanted}". Layers: ${doc.layers.map((item) => item.id).join(", ")}.`);
    }
    if (layer.locked) {
      throw new Error(`Layer "${layer.name}" is locked. Unlock it or pass another layerId.`);
    }
    if (layer.visible === false) {
      throw new Error(`Layer "${layer.name}" is hidden. Set visible: true on it, or pass another layerId.`);
    }
    return layer;
  }
  const type = options.raster ? "raster" : "vector";
  const existing = doc.layers.find(
    (layer) => layer.owner === "ai" && layer.type === type && !layer.locked,
  );
  if (existing) {
    if (existing.visible === false) {
      throw new Error(`Layer "${existing.name}" is hidden. Make it visible, or pass another layerId.`);
    }
    return existing;
  }
  const layer = createLayer({
    name: options.raster ? "AI Image" : "AI",
    owner: "ai",
    type,
  });
  doc.layers.push(layer);
  return layer;
}

function pointOf(value) {
  if (Array.isArray(value)) {
    const x = num(value[0], NaN);
    const y = num(value[1], NaN);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }
  if (value && typeof value === "object") {
    const x = num(value.x, NaN);
    const y = num(value.y, NaN);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }
  return null;
}

function rectOf(doc, command) {
  const raw = command.rect && typeof command.rect === "object" ? command.rect : command;
  const width = doc.canvas.width;
  const height = doc.canvas.height;
  const w = clamp(num(raw.w, width * 0.8), 1, width);
  const h = clamp(num(raw.h, height * 0.8), 1, height);
  const x = clamp(num(raw.x, (width - w) / 2), 0, width - w);
  const y = clamp(num(raw.y, (height - h) / 2), 0, height - h);
  return { x, y, w, h };
}

function shapePoints(doc, kind, command) {
  const width = doc.canvas.width;
  const height = doc.canvas.height;

  if (kind === "line") {
    const from = pointOf(command.from) || { x: width * 0.15, y: height * 0.15 };
    const to = pointOf(command.to) || { x: width * 0.85, y: height * 0.85 };
    return [from, to];
  }
  if (kind === "polygon") {
    const raw = Array.isArray(command.points) ? command.points : [];
    if (raw.length < 3) throw new Error("A polygon needs three or more points.");
    return raw;
  }
  const rect = rectOf(doc, command);
  if (kind === "rect") {
    return [
      { x: rect.x, y: rect.y },
      { x: rect.x + rect.w, y: rect.y },
      { x: rect.x + rect.w, y: rect.y + rect.h },
      { x: rect.x, y: rect.y + rect.h },
    ];
  }
  if (kind === "ellipse") {
    const steps = 72;
    const points = [];
    for (let i = 0; i < steps; i += 1) {
      const angle = (i / steps) * Math.PI * 2;
      points.push({
        x: rect.x + rect.w / 2 + (Math.cos(angle) * rect.w) / 2,
        y: rect.y + rect.h / 2 + (Math.sin(angle) * rect.h) / 2,
      });
    }
    return points;
  }
  throw new Error(`Unknown shape "${kind}". Use rect, ellipse, line or polygon.`);
}

function addStroke(doc, command) {
  const layer = layerFor(doc, command);
  const stroke = normalizeStroke(
    {
      id: command.id,
      layerId: layer.id,
      tool: command.tool,
      color: command.color,
      width: command.width,
      opacity: command.opacity,
      pressure: command.pressure,
      points: command.points,
      seed: command.seed,
      closed: command.closed,
      fill: command.fill,
      author: command.author,
      at: command.at,
      z: nextZ(doc),
    },
    {
      doc,
      layerIds: layerIdsOf(doc),
      fallbackLayer: layer.id,
      author: command.author === "human" ? "human" : "ai",
    },
  );
  doc.strokes.push(stroke);
  return {
    op: "stroke",
    id: stroke.id,
    layerId: stroke.layerId,
    layer: layer.name,
    points: stroke.points.length,
  };
}

function addShape(doc, command) {
  const layer = layerFor(doc, command);
  const kind = String(command.kind || command.shape || "rect").toLowerCase();
  const color = isColor(command.color) ? command.color.trim() : DEFAULT_INK;
  const fill = command.fill === true ? color : isColor(command.fill) ? command.fill.trim() : null;
  const width = command.width != null ? command.width : fill ? 0 : 6;
  const points = shapePoints(doc, kind, command);
  const stroke = normalizeStroke(
    {
      id: command.id,
      layerId: layer.id,
      tool: "pen",
      color,
      width,
      opacity: command.opacity,
      pressure: command.pressure,
      points,
      closed: kind !== "line",
      fill,
      seed: command.seed != null ? command.seed : newSeed(),
      author: command.author,
      at: command.at,
      z: nextZ(doc),
    },
    {
      doc,
      layerIds: layerIdsOf(doc),
      fallbackLayer: layer.id,
      author: command.author === "human" ? "human" : "ai",
    },
  );
  doc.strokes.push(stroke);
  return { op: "shape", id: stroke.id, kind, layerId: stroke.layerId, layer: layer.name };
}

function addImage(doc, command) {
  const layer = layerFor(doc, command, { raster: true });
  const image = normalizeImage(
    {
      id: command.id,
      layerId: layer.id,
      png: command.png,
      rect: command.rect,
      author: command.author,
      at: command.at,
      z: nextZ(doc),
    },
    {
      doc,
      layerIds: layerIdsOf(doc),
      fallbackLayer: layer.id,
      author: command.author === "human" ? "human" : "ai",
    },
  );
  doc.images.push(image);
  return { op: "image", id: image.id, layerId: image.layerId, layer: layer.name };
}

function createLayerCommand(doc, command) {
  const owner = command.owner === "human" ? "human" : "ai";
  const layer = createLayer({
    // A script may name its layer, which is how a whole drawing can be written
    // as commands and still land on the layers it says it does.
    id: command.id,
    name: command.name || (owner === "ai" ? "AI" : "Layer"),
    owner,
    type: command.type,
    opacity: command.opacity,
    blend: command.blend,
    visible: command.visible,
    locked: command.locked,
  });
  if (doc.layers.some((item) => item.id === layer.id)) {
    throw new Error(`A layer with the id ${JSON.stringify(layer.id)} is already in this drawing.`);
  }
  doc.layers.push(layer);
  return { op: "createLayer", layerId: layer.id, layer: layer.name };
}

function updateLayerCommand(doc, command) {
  const layer = doc.layers.find((item) => item.id === command.layerId);
  if (!layer) throw new Error(`Unknown layerId ${JSON.stringify(command.layerId)}.`);
  if (layer.locked) {
    throw new Error(`Layer "${layer.name}" is locked. Unlock it in the Layers sheet to change it.`);
  }
  if (typeof command.name === "string" && command.name.trim()) {
    layer.name = command.name.trim().slice(0, 40);
  }
  if (command.opacity != null) layer.opacity = clamp(num(command.opacity, layer.opacity), 0, 1);
  if (BLENDS.includes(command.blend)) layer.blend = command.blend;
  if (typeof command.visible === "boolean") layer.visible = command.visible;
  if (typeof command.locked === "boolean") layer.locked = command.locked;
  return { op: "updateLayer", layerId: layer.id, layer: layer.name };
}

function deleteLayerCommand(doc, command) {
  const layer = doc.layers.find((item) => item.id === command.layerId);
  if (!layer) throw new Error(`Unknown layerId ${JSON.stringify(command.layerId)}.`);
  if (layer.locked) {
    throw new Error(`Layer "${layer.name}" is locked. Unlock it in the Layers sheet to delete it.`);
  }
  if (doc.layers.length <= 1) throw new Error("A document needs at least one layer; clear it instead.");
  doc.layers = doc.layers.filter((item) => item.id !== layer.id);
  doc.strokes = doc.strokes.filter((stroke) => stroke.layerId !== layer.id);
  doc.images = doc.images.filter((image) => image.layerId !== layer.id);
  return { op: "deleteLayer", layerId: layer.id, layer: layer.name };
}

function clearCommand(doc, command) {
  let layer = null;
  if (command.layerId) {
    layer = doc.layers.find((item) => item.id === command.layerId) || null;
    if (!layer) throw new Error(`Unknown layerId ${JSON.stringify(command.layerId)}.`);
    if (layer.locked) throw new Error(`Layer "${layer.name}" is locked.`);
  } else {
    layer =
      doc.layers.find((item) => item.owner === "ai" && item.type === "vector" && !item.locked) ||
      doc.layers[doc.layers.length - 1];
    if (layer.locked) {
      throw new Error(
        `Layer "${layer.name}" is locked. Pass a layerId, or unlock it in the Layers sheet.`,
      );
    }
  }
  const before = doc.strokes.length + doc.images.length;
  doc.strokes = doc.strokes.filter((stroke) => stroke.layerId !== layer.id);
  doc.images = doc.images.filter((image) => image.layerId !== layer.id);
  const removed = before - (doc.strokes.length + doc.images.length);
  return { op: "clear", layerId: layer.id, layer: layer.name, removed };
}

export function applyCommand(doc, command) {
  const op = opOf(command);
  switch (op) {
    case "stroke":
      return addStroke(doc, command);
    case "shape":
      return addShape(doc, command);
    case "image":
      return addImage(doc, command);
    case "createLayer":
      return createLayerCommand(doc, command);
    case "updateLayer":
      return updateLayerCommand(doc, command);
    case "deleteLayer":
      return deleteLayerCommand(doc, command);
    case "clear":
      return clearCommand(doc, command);
    default:
      throw new Error(`Unknown command "${op}". Use one of: ${COMMANDS.join(", ")}.`);
  }
}

/* --------------------------------------------------------------- scripts */

export function normalizeScript(input) {
  if (!input || typeof input !== "object") {
    throw new Error('A script is JSON: { "format": "paint-commands", "commands": [ … ] }.');
  }
  const commands = Array.isArray(input) ? input : Array.isArray(input.commands) ? input.commands : null;
  if (!commands) throw new Error('A script needs a "commands" array.');
  if (!commands.length) throw new Error("This script has no commands.");
  commands.forEach((command, index) => {
    try {
      const op = opOf(command);
      if (!COMMANDS.includes(op)) {
        throw new Error(`Unknown command "${op}". Use one of: ${COMMANDS.join(", ")}.`);
      }
    } catch (error) {
      throw new Error(`commands[${index}]: ${error.message}`);
    }
  });
  return commands;
}

/** Replays a command script over a copy of the document, for the import scrubber. */
export class ScriptPlayer {
  constructor(store, script) {
    this.store = store;
    this.commands = normalizeScript(script);
    this.base = cloneDoc(store.doc);
    this.screenId = store.activeScreenId || null;
    this.index = 0;
    this.errors = [];
  }

  get length() {
    return this.commands.length;
  }

  paintTarget(doc) {
    return doc && doc.format === "page" ? paintPageFor(doc, this.screenId) : doc;
  }

  preview(index) {
    const target = clamp(Math.round(index), 0, this.commands.length);
    // Painting, scrubbing forward or painting the next stroke all continue from
    // the last rehearsal instead of replaying the whole script again: a hundred
    // commands would otherwise be a hundred full replays per second.
    const forward = this.cache && this.cacheIndex <= target;
    const doc = cloneDoc(forward ? this.cache : this.base);
    const paintTarget = this.paintTarget(doc);
    let i = forward ? this.cacheIndex : 0;
    if (!forward) this.errors = [];
    for (; i < target; i += 1) {
      try {
        applyCommand(paintTarget, this.commands[i]);
      } catch (error) {
        this.errors.push({ index: i, message: error.message });
      }
    }
    this.cache = doc;
    this.cacheIndex = target;
    this.index = target;
    this.store.previewing = true;
    this.store.setDocument(doc, { record: false });
    return { index: target, errors: this.errors };
  }

  keep() {
    const doc = cloneDoc(this.base);
    const paintTarget = this.paintTarget(doc);
    for (const command of this.commands) {
      try {
        applyCommand(paintTarget, command);
      } catch (error) {
        console.warn("Paint skipped a command on import:", error.message);
      }
    }
    // Back to where the import began, then forward in one step, so a single
    // undo puts the whole script away.
    this.store.previewing = false;
    this.store.setDocument(this.base, { record: false });
    this.store.setDocument(doc, { record: true });
    return doc;
  }

  discard() {
    this.store.previewing = false;
    this.store.setDocument(this.base, { record: false });
  }
}

/* ----------------------------------------------------------------- agent */

function imageSize(png) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 1024, height: img.naturalHeight || 1024 });
    img.onerror = () => reject(new Error("That picture could not be read."));
    img.src = png;
  });
}

export class PaintAgent {
  constructor({ store, notify }) {
    this.store = store;
    this.notify = notify || (() => {});
    this.entries = [];
    this.count = 0;
    this.api = this.createApi();
  }

  record(op, ok, summary, error) {
    this.count += 1;
    const entry = {
      n: this.count,
      at: new Date().toISOString(),
      op,
      ok,
      summary: summary || "",
      error: error || "",
    };
    this.entries.unshift(entry);
    if (this.entries.length > 200) this.entries.pop();
    this.notify({ type: "log", entry });
    return entry;
  }

  run(command) {
    let op = "command";
    try {
      op = opOf(command);
      const screenId = this.store.activeScreenId;
      const result = this.store.change((doc) => {
        const target = doc && doc.format === "page" ? paintPageFor(doc, screenId) : doc;
        return applyCommand(target, command);
      }, { agent: true });
      const summary = this.describeResult(result);
      this.record(op, true, summary);
      return result;
    } catch (error) {
      this.record(op, false, error.message, error.message);
      throw error;
    }
  }

  describeResult(result) {
    if (!result) return "";
    switch (result.op) {
      case "stroke":
        return `${result.points} points on ${result.layer}`;
      case "shape":
        return `${result.kind} on ${result.layer}`;
      case "image":
        return `picture on ${result.layer}`;
      case "createLayer":
        return `layer ${result.layer}`;
      case "updateLayer":
        return `layer ${result.layer}`;
      case "deleteLayer":
        return `removed ${result.layer}`;
      case "clear":
        return `${result.removed} items cleared from ${result.layer}`;
      default:
        return result.op || "";
    }
  }

  async imageCommand(options = {}) {
    const png = options.png;
    if (typeof png !== "string" || !png.startsWith("data:image/")) {
      const error = new Error('image() needs png as a data URL ("data:image/png;base64,…").');
      this.record("image", false, error.message, error.message);
      throw error;
    }
    let rect = options.rect;
    if (!rect) {
      const size = await imageSize(png);
      const doc = paintDocFor(this.store.doc, this.store.activeScreenId);
      const inset = 0.07;
      const maxWidth = doc.canvas.width * (1 - inset * 2);
      const maxHeight = doc.canvas.height * (1 - inset * 2);
      const scale = Math.min(maxWidth / size.width, maxHeight / size.height);
      const width = size.width * scale;
      const height = size.height * scale;
      rect = {
        x: (doc.canvas.width - width) / 2,
        y: (doc.canvas.height - height) / 2,
        w: width,
        h: height,
      };
    }
    return this.run({ op: "image", png, rect, layerId: options.layerId });
  }

  createApi() {
    const agent = this;
    return {
      version: 1,
      describe: () => agent.describe(),
      schema: () => agent.schema(),
      starterScript: () => agent.starterScript(),
      document: () => cloneDoc(agent.store.doc),
      log: () => agent.entries.map((entry) => ({ ...entry })),
      snapshot: async (options = {}) => {
        const doc = paintDocFor(agent.store.doc, agent.store.activeScreenId);
        await ensureImages(doc);
        const { canvas } = renderToCanvas(doc, num(options.scale, 1));
        return canvas.toDataURL("image/png");
      },
      stroke: (options = {}) => agent.run({ op: "stroke", ...options }),
      shape: (options = {}) => agent.run({ op: "shape", ...options }),
      image: (options = {}) => agent.imageCommand(options),
      createLayer: (options = {}) => agent.run({ op: "createLayer", ...options }),
      updateLayer: (options = {}) => agent.run({ op: "updateLayer", ...options }),
      deleteLayer: (layerId) => agent.run({ op: "deleteLayer", layerId }),
      clear: (options = {}) => agent.run({ op: "clear", ...options }),
      undo: () => {
        const done = agent.store.undo();
        agent.record("undo", done, done ? "" : "nothing to undo", done ? "" : "Nothing to undo.");
        return done;
      },
      redo: () => {
        const done = agent.store.redo();
        agent.record("redo", done, done ? "" : "nothing to redo", done ? "" : "Nothing to redo.");
        return done;
      },
      load: (input) => {
        try {
          // A page holds both halves; older .paint files open through the same door.
          const doc = normalizePage(input, { repair: false });
          agent.store.setDocument(doc, { record: true });
          agent.record("load", true, `document ${doc.name}`);
          return doc;
        } catch (error) {
          agent.record("load", false, error.message, error.message);
          throw error;
        }
      },
    };
  }

  describe() {
    return `# paintAgent — ProgrammArtist's AI channel

ProgrammArtist documents are strokes and layers, not pixels. Every call lands on the
person's undo stack and is written into the command log, so they can undo, hide
or lock anything you paint.

window.paintAgent
  .stroke({ points, layerId?, tool?, color?, width?, opacity?, pressure?, closed?, fill? }) → stroke
  .shape({ kind, rect?, from?, to?, points?, color?, width?, fill?, opacity?, pressure?, layerId? }) → stroke
  .image({ png, rect?, layerId? }) → image       (async: decodes the picture)
  .createLayer({ name?, owner?, type?, opacity?, blend?, id? }) → layer
  .updateLayer({ layerId, name?, opacity?, blend?, visible?, locked? }) → layer
  .deleteLayer(layerId)
  .clear({ layerId? })
  .undo() .redo()
  .snapshot({ scale? }) → Promise<data URL of the whole paper>
  .document() → the .paint JSON
  .load(documentJson)
  .describe() .schema() .starterScript() .log()

Geometry: points are { x, y, p } in document pixels — (0, 0) is the top-left of
the paper, x grows right, y grows down. p is pressure 0…1. [x, y] and [x, y, p]
are accepted too. Points outside the paper are clamped to its edge.

Brushes: pen (pressure taper), marker (wide, translucent), pencil (grainy),
chalk (soft dust), watercolor (a wet wash with a pooled rim), airbrush (soft
spray), eraser (erases what is under it in its own layer). Pressure is a
curve: pressure: 1 is natural, 1.5 is soft, 0.65 is firm.

A stroke with a fill and closed: true paints a shape; width: 0 draws only the fill.
Shapes: kind: "rect" | "ellipse" | "line" | "polygon"; rect { x, y, w, h } or
x/y/w/h; a line takes from/to; a polygon takes three or more points.

Without a layerId everything lands on the "AI" layer, created on first use.
Pass layerId to work on an existing one. Locked or hidden layers are refused,
and an agent cannot unlock or delete a layer the person locked.

Example
  paintAgent.stroke({
    points: [[400, 900], [700, 700], [1000, 980]],
    color: "#c73e1d", width: 14, tool: "pen"
  });

  paintAgent.shape({ kind: "ellipse", rect: { x: 300, y: 400, w: 900, h: 600 }, fill: "#f3b455" });

  paintAgent.createLayer({ name: "Sky", opacity: 0.7, blend: "multiply" });
  paintAgent.stroke({ layerId: "…", points: [...], color: "#2f6f8f", tool: "airbrush", width: 90 });

The person can undo all of it, hide it, or lock the layer against you.`;
  }

  schema() {
    return {
      format: "paint-commands",
      version: 1,
      commands: {
        stroke: { points: "Array<{x,y,p}> | Array<[x,y,p]>", layerId: "string?", tool: "pen|marker|pencil|chalk|watercolor|airbrush|eraser", color: "css colour", width: "0…400", opacity: "0…1", pressure: "0.4…3?", closed: "boolean?", fill: "css colour?" },
        shape: { kind: "rect|ellipse|line|polygon", rect: "{x,y,w,h}?", from: "{x,y}?", to: "{x,y}?", points: "Array?", color: "css colour", width: "number", fill: "css colour?", pressure: "0.4…3?", opacity: "0…1", layerId: "string?" },
        image: { png: "data:image/…;base64,…", rect: "{x,y,w,h}?", layerId: "string?" },
        createLayer: { id: "string?", name: "string?", owner: "human|ai?", type: "vector|raster?", opacity: "0…1", blend: BLENDS.join("|") },
        updateLayer: { layerId: "string", name: "string?", opacity: "0…1", blend: "string?", visible: "boolean?", locked: "boolean?" },
        deleteLayer: { layerId: "string" },
        clear: { layerId: "string?" },
      },
      document: { format: "paint", version: VERSION, canvas: "{width,height,background}", layers: "Array", strokes: "Array", images: "Array" },
    };
  }

  starterScript() {
    const doc = paintDocFor(this.store.doc, this.store.activeScreenId);
    const width = doc.canvas.width;
    const height = doc.canvas.height;
    return `// Paint me. Run this in the browser console of the Paint preview.
const a = window.paintAgent;

a.createLayer({ name: "Study", owner: "ai" });

a.stroke({
  points: [[${Math.round(width * 0.18)}, ${Math.round(height * 0.7)}],
           [${Math.round(width * 0.5)}, ${Math.round(height * 0.28)}],
           [${Math.round(width * 0.82)}, ${Math.round(height * 0.72)}]],
  color: "#c73e1d",
  width: ${Math.max(6, Math.round(width * 0.012))},
  tool: "pen"
});

a.shape({
  kind: "ellipse",
  rect: { x: ${Math.round(width * 0.26)}, y: ${Math.round(height * 0.18)},
          w: ${Math.round(width * 0.48)}, h: ${Math.round(height * 0.4)} },
  fill: "#f3b455",
  opacity: 0.35
});

await a.snapshot({ scale: 0.4 }); // a data URL of the result
`;
  }

  logText() {
    return this.entries
      .map((entry) => `${entry.at.slice(11, 19)} ${entry.ok ? "ok " : "err"} ${entry.op} ${entry.summary}`)
      .join("\n");
  }
}
