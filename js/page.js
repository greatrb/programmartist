// One page for both painters.
//
// Paint and Screens used to be two documents with two stores, two undo stacks
// and two autosaves. A page is one document that holds both halves: the painted
// layers, strokes and images, and the Screens tokens, components and screens.
// Both modes edit it through one PageStore, so one undo takes back the last
// change from either mode and one save keeps everything.
//
// A saved file is a `page` JSON document whatever extension it carries
// (.page, .paint or .ui). Files written by older versions — `format: "paint"`
// or `format: "ui"` — still open: normalizePage fills the missing half with a
// clean default.

import { cloneDoc, createDocument, createLayer, normalizeDocument, uid } from "./document.js";
import { createUiDocument, defaultTokens, normalizeUiDocument, starterComponents } from "./ui-model.js";

export const PAGE_FORMAT = "page";
export const PAGE_VERSION = 1;
export const SHARED_PAINT_PAGE_ID = "shared";
export const SHARED_PAINT_PAGE_NAME = "Shared painting";

/** Bounds a comment pin may sit at: paper coords up to the paint canvas cap. */
const MAX_COMMENT_COORD = 8192;
const MAX_COMMENT_TEXT = 280;
const MAX_COMMENT_NAME = 40;

/** Extensions that all mean "a page": the mode-agnostic mapping. */
export const PAGE_EXTENSIONS = ["page", "paint", "ui"];
export const PAGE_ACCEPT = ".page,.paint,.ui,application/json,.json";

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round2 = (value) => Math.round(value * 100) / 100;
const num = (value, fallback) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const str = (value, fallback) =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

export function isPageDocument(input) {
  return Boolean(
    input &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      (input.format === PAGE_FORMAT || input.format === "paint" || input.format === "ui"),
  );
}

/* ---------------------------------------------------------------- comments */

/**
 * A comment pin: a point on the paper (`screenId` absent) or on one screen
 * (`screenId` set, `x`/`y` in that screen's pixel space), a short note, the
 * author name and the time it was written. Comments are overlays — they never
 * render in any export — and live on the page document like everything else,
 * so sync, undo and autosave carry them for free.
 */
export function normalizeComment(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("A comment must be an object.");
  }
  const x = num(raw.x, NaN);
  const y = num(raw.y, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error("A comment needs a numeric x and y.");
  }
  const comment = {
    id: str(raw.id, uid("comment")).slice(0, 120),
    x: round2(clamp(x, 0, MAX_COMMENT_COORD)),
    y: round2(clamp(y, 0, MAX_COMMENT_COORD)),
    text: String(raw.text ?? "").slice(0, MAX_COMMENT_TEXT),
    author: str(raw.author, "Painter").slice(0, MAX_COMMENT_NAME),
    at: str(raw.at, new Date().toISOString()),
    resolved: raw.resolved === true,
  };
  const screenId = typeof raw.screenId === "string" ? raw.screenId.trim().slice(0, 120) : "";
  if (screenId) comment.screenId = screenId;
  const paintPageId = typeof raw.paintPageId === "string" ? raw.paintPageId.trim().slice(0, 120) : "";
  if (paintPageId) comment.paintPageId = paintPageId;
  if (comment.resolved) {
    const resolvedBy = typeof raw.resolvedBy === "string" ? raw.resolvedBy.trim().slice(0, MAX_COMMENT_NAME) : "";
    const resolvedAt = str(raw.resolvedAt, "");
    if (resolvedBy) comment.resolvedBy = resolvedBy;
    if (resolvedAt) comment.resolvedAt = resolvedAt;
  }
  return comment;
}

/** Every comment of a page document, dropping the ones that cannot be read. */
export function normalizeComments(raw, repair = true) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  raw.forEach((item, index) => {
    try {
      const comment = normalizeComment(item);
      if (seen.has(comment.id)) {
        if (!repair) throw new Error(`Two comments share the id ${JSON.stringify(comment.id)}.`);
        comment.id = uid("comment");
      }
      seen.add(comment.id);
      out.push(comment);
    } catch (error) {
      if (!repair) throw new Error(`comments[${index}]: ${error.message}`);
      console.warn("Paint dropped a comment:", error.message);
    }
  });
  return out;
}

/** The default UI half: a blank screen, or the starter kit's welcome screen. */
export function defaultUiDocument(name = "Untitled", options = {}) {
  if (options.starter === false) {
    return normalizeUiDocument(
      {
        format: "ui",
        version: 1,
        name,
        tokens: defaultTokens(),
        components: starterComponents(),
        screens: [
          {
            id: "screen-1",
            name: "Screen 1",
            width: 390,
            height: 844,
            background: "$color.canvas",
            nodes: [],
          },
        ],
      },
      { repair: false },
    );
  }
  return createUiDocument({ name });
}

export function defaultPaintDocument(name = "Untitled") {
  return createDocument({ name });
}

/** Join a paint half and a UI half into one page document. */
export function mergeHalves(paintDoc, uiDoc, name, sizing, paintPages = [], comments = []) {
  const screens = uiDoc.screens || [];
  const sameSize =
    screens.length > 0 &&
    screens.every((screen) => screen.width === paintDoc.canvas.width && screen.height === paintDoc.canvas.height);
  let resolved;
  if (sizing && typeof sizing === "object") {
    resolved = { linked: sizing.linked !== false, scale: sizing.scale !== false };
  } else {
    resolved = { linked: sameSize, scale: true };
  }
  // Linked means Paint and every screen share exactly one pixel size.
  if (resolved.linked && !sameSize) resolved = { linked: false, scale: resolved.scale };
  return {
    format: PAGE_FORMAT,
    version: PAGE_VERSION,
    name: String(name || paintDoc.name || uiDoc.name || "Untitled").slice(0, 80),
    canvas: cloneDoc(paintDoc.canvas),
    layers: cloneDoc(paintDoc.layers),
    strokes: cloneDoc(paintDoc.strokes),
    images: cloneDoc(paintDoc.images),
    paintPages: cloneDoc(Array.isArray(paintPages) ? paintPages : []),
    comments: cloneDoc(Array.isArray(comments) ? comments : []),
    sizing: resolved,
    tokens: cloneDoc(uiDoc.tokens),
    components: cloneDoc(uiDoc.components),
    screens: cloneDoc(screens),
  };
}

/** A shared paint page is a live view over the page's root painting fields. */
function sharedPaintPage(doc) {
  return {
    id: SHARED_PAINT_PAGE_ID,
    name: SHARED_PAINT_PAGE_NAME,
    shared: true,
    get canvas() {
      return doc.canvas;
    },
    set canvas(value) {
      doc.canvas = value;
    },
    get layers() {
      return doc.layers;
    },
    set layers(value) {
      doc.layers = value;
    },
    get strokes() {
      return doc.strokes;
    },
    set strokes(value) {
      doc.strokes = value;
    },
    get images() {
      return doc.images;
    },
    set images(value) {
      doc.images = value;
    },
  };
}

/** The paint page a screen uses: "shared" or one of the page's own paint pages. */
export function resolvedPaintPageId(doc, screen) {
  if (!doc || !screen || typeof screen.paintPageId !== "string") return SHARED_PAINT_PAGE_ID;
  const id = screen.paintPageId.trim();
  if (!id || id === SHARED_PAINT_PAGE_ID) return SHARED_PAINT_PAGE_ID;
  return (doc.paintPages || []).some((page) => page.id === id) ? id : SHARED_PAINT_PAGE_ID;
}

/** Every paint page of a page document, the shared one first. */
export function paintPagesOf(doc) {
  if (!doc) return [];
  const shared = sharedPaintPage(doc);
  const extra = Array.isArray(doc.paintPages) ? doc.paintPages : [];
  return [{ ...shared, id: shared.id, name: shared.name, shared: true }, ...extra.map((page) => ({ ...page, shared: false }))];
}

/** The resolved paint page for a screen (or screen id); plain paint docs are returned as they are. */
export function paintPageFor(doc, screenOrId) {
  if (!doc) return doc;
  if (doc.format !== PAGE_FORMAT) return doc;
  const screen =
    screenOrId && typeof screenOrId === "object"
      ? screenOrId
      : (doc.screens || []).find((item) => item.id === screenOrId);
  const pageId = resolvedPaintPageId(doc, screen);
  if (pageId !== SHARED_PAINT_PAGE_ID) {
    const page = (doc.paintPages || []).find((item) => item.id === pageId);
    if (page) return page;
  }
  return sharedPaintPage(doc);
}

/** One named paint page by id; unknown ids resolve to the shared paint page. */
export function paintPageById(doc, pageId) {
  if (!doc) return doc;
  if (doc.format !== PAGE_FORMAT) return doc;
  if (pageId && pageId !== SHARED_PAINT_PAGE_ID) {
    const page = (doc.paintPages || []).find((item) => item.id === pageId);
    if (page) return page;
  }
  return sharedPaintPage(doc);
}

export function paintPageName(doc, screenOrId) {
  const page = paintPageFor(doc, screenOrId);
  return page && page.name ? page.name : SHARED_PAINT_PAGE_NAME;
}

/**
 * A page document with one screen's paint half resolved into canvas/layers/
 * strokes/images, so renderers and exporters can draw that screen's painting.
 * Its screens list holds the screens that share that paint page, which is what
 * the lock rectangles need. A plain paint document is returned unchanged.
 */
export function paintDocFor(doc, screenOrId) {
  if (!doc) return doc;
  if (doc.format !== PAGE_FORMAT) return doc;
  const screen =
    screenOrId && typeof screenOrId === "object"
      ? screenOrId
      : (doc.screens || []).find((item) => item.id === screenOrId);
  const pageId = screen ? resolvedPaintPageId(doc, screen) : SHARED_PAINT_PAGE_ID;
  const page = pageId === SHARED_PAINT_PAGE_ID ? null : (doc.paintPages || []).find((item) => item.id === pageId);
  const shared = sharedPaintPage(doc);
  return {
    ...doc,
    canvas: page ? page.canvas : shared.canvas,
    layers: page ? page.layers : shared.layers,
    strokes: page ? page.strokes : shared.strokes,
    images: page ? page.images : shared.images,
    screens: (doc.screens || []).filter((item) => resolvedPaintPageId(doc, item) === pageId),
  };
}

function uniquePaintName(doc, base) {
  const names = new Set((doc.paintPages || []).map((page) => page.name));
  let candidate = String(base || "Painting").slice(0, 60);
  if (!names.has(candidate)) return candidate;
  let index = 2;
  while (names.has(`${candidate} ${index}`)) index += 1;
  return `${candidate} ${index}`.slice(0, 60);
}

/**
 * Give a screen a new, unique paint page, copied from the one it uses now (or
 * blank when options.blank is true), and assign it. Returns the new page.
 */
export function createPaintPageForScreen(doc, screenId, options = {}) {
  if (!doc || !Array.isArray(doc.screens)) return null;
  const screen = doc.screens.find((item) => item.id === screenId);
  if (!screen) return null;
  const source = paintPageFor(doc, screen.id);
  if (!source || !source.canvas) return null;
  if (!Array.isArray(doc.paintPages)) doc.paintPages = [];
  let id = uid("paint");
  while (doc.paintPages.some((page) => page.id === id)) id = uid("paint");
  const name = uniquePaintName(doc, options.name || `${screen.name || "Screen"} painting`);
  const blank = options.blank === true ? createDocument({
    width: source.canvas.width,
    height: source.canvas.height,
    background: source.canvas.background,
    name,
  }) : null;
  const page = {
    id,
    name,
    canvas: blank ? cloneDoc(blank.canvas) : cloneDoc(source.canvas),
    layers: blank ? cloneDoc(blank.layers) : cloneDoc(source.layers),
    strokes: blank ? [] : cloneDoc(source.strokes),
    images: blank ? [] : cloneDoc(source.images),
  };
  doc.paintPages.push(page);
  screen.paintPageId = id;
  return page;
}

/** Point a screen at the shared painting or one of the page's paint pages. */
export function assignPaintPage(doc, screenId, pageId) {
  if (!doc || !Array.isArray(doc.screens)) return null;
  const screen = doc.screens.find((item) => item.id === screenId);
  if (!screen) return null;
  if (!pageId || pageId === SHARED_PAINT_PAGE_ID || !(doc.paintPages || []).some((page) => page.id === pageId)) {
    delete screen.paintPageId;
  } else {
    screen.paintPageId = pageId;
  }
  return screen;
}

function normalizePaintPages(rawPages, sharedCanvas, repair) {
  if (!Array.isArray(rawPages) || !rawPages.length) return [];
  const seen = new Set();
  const out = [];
  rawPages.forEach((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      if (!repair) throw new Error(`paintPages[${index}] must be an object.`);
      return;
    }
    const paint = normalizeDocument(
      {
        format: "paint",
        version: 2,
        name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 60) : `Painting ${index + 1}`,
        canvas: raw.canvas || sharedCanvas,
        layers: raw.layers,
        strokes: raw.strokes,
        images: raw.images,
      },
      { repair },
    );
    let id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 80) : uid("paint");
    if (id === SHARED_PAINT_PAGE_ID) {
      if (!repair) throw new Error(`paintPages[${index}] cannot use the reserved id "shared".`);
      id = uid("paint");
    }
    while (seen.has(id)) {
      if (!repair) throw new Error(`Two paint pages share the id ${JSON.stringify(id)}.`);
      id = uid("paint");
    }
    seen.add(id);
    out.push({
      id,
      name: paint.name,
      canvas: paint.canvas,
      layers: paint.layers,
      strokes: paint.strokes,
      images: paint.images,
    });
  });
  return out;
}

function reconcilePaintPageRefs(doc, repair) {
  const ids = new Set((doc.paintPages || []).map((page) => page.id));
  for (const screen of doc.screens || []) {
    if (typeof screen.paintPageId !== "string" || !screen.paintPageId.trim()) continue;
    if (screen.paintPageId === SHARED_PAINT_PAGE_ID) continue;
    if (!ids.has(screen.paintPageId)) {
      if (!repair) throw new Error(`Screen ${JSON.stringify(screen.name || screen.id)} uses an unknown paint page ${JSON.stringify(screen.paintPageId)}.`);
      delete screen.paintPageId;
    }
  }
}

/** The sizing setting of a page (linked keeps Paint and every screen the same size). */
export function sizingOf(doc) {
  if (doc && doc.sizing && typeof doc.sizing === "object") {
    return { linked: doc.sizing.linked !== false, scale: doc.sizing.scale !== false };
  }
  const screens = doc && Array.isArray(doc.screens) ? doc.screens : [];
  const linked =
    screens.length > 0 &&
    screens.every((screen) => screen.width === doc.canvas.width && screen.height === doc.canvas.height);
  return { linked, scale: true };
}

/** Scale or crop the painted half into a new canvas size (mutates the draft). */
export function resizePaintCanvasGeometry(doc, width, height, scale = true) {
  if (!doc || !doc.canvas) return false;
  const oldW = doc.canvas.width;
  const oldH = doc.canvas.height;
  const w = Math.round(clamp(num(width, oldW), 64, 8192));
  const h = Math.round(clamp(num(height, oldH), 64, 8192));
  if (w === oldW && h === oldH) return false;
  const sx = w / oldW;
  const sy = h / oldH;
  const avg = Math.sqrt(sx * sy);
  for (const stroke of doc.strokes || []) {
    for (const point of stroke.points || []) {
      point.x = round2(clamp((scale ? point.x * sx : point.x), 0, w));
      point.y = round2(clamp((scale ? point.y * sy : point.y), 0, h));
    }
    if (scale && stroke.width > 0) stroke.width = round2(clamp(stroke.width * avg, 0, 400));
  }
  for (const image of doc.images || []) {
    const rect = image.rect;
    if (!rect) continue;
    if (scale) {
      rect.x = rect.x * sx;
      rect.y = rect.y * sy;
      rect.w = rect.w * sx;
      rect.h = rect.h * sy;
    }
    rect.w = round2(clamp(rect.w, 1, w));
    rect.h = round2(clamp(rect.h, 1, h));
    rect.x = round2(clamp(rect.x, 0, Math.max(0, w - rect.w)));
    rect.y = round2(clamp(rect.y, 0, Math.max(0, h - rect.h)));
  }
  for (const layer of doc.layers || []) {
    if (!layer.clip) continue;
    const clip = layer.clip;
    let x = clip.x;
    let y = clip.y;
    let cw = clip.w;
    let ch = clip.h;
    if (scale) {
      x *= sx;
      y *= sy;
      cw *= sx;
      ch *= sy;
    }
    const x1 = clamp(x, 0, w);
    const y1 = clamp(y, 0, h);
    const x2 = clamp(x + cw, 0, w);
    const y2 = clamp(y + ch, 0, h);
    if (x2 - x1 < 1 || y2 - y1 < 1) delete layer.clip;
    else layer.clip = { x: round2(x1), y: round2(y1), w: round2(x2 - x1), h: round2(y2 - y1) };
  }
  doc.canvas.width = w;
  doc.canvas.height = h;
  return true;
}

/** Scale or crop one UI screen into a new pixel size (mutates the draft). */
export function resizeScreenGeometry(screen, width, height, scale = true) {
  if (!screen) return false;
  const oldW = screen.width;
  const oldH = screen.height;
  const w = Math.round(clamp(num(width, oldW), 120, 2400));
  const h = Math.round(clamp(num(height, oldH), 120, 2400));
  if (w === oldW && h === oldH) return false;
  const sx = w / oldW;
  const sy = h / oldH;
  const avg = Math.sqrt(sx * sy);
  if (scale) {
    const scaleNode = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.rect) {
        node.rect.x = round2(node.rect.x * sx);
        node.rect.y = round2(node.rect.y * sy);
        node.rect.w = round2(clamp(node.rect.w * sx, 1, 4000));
        node.rect.h = round2(clamp(node.rect.h * sy, 1, 4000));
      }
      if (node.style) {
        for (const key of ["fontSize", "radius", "padding", "gap"]) {
          if (typeof node.style[key] === "number") {
            node.style[key] = round2(clamp(node.style[key] * avg, 0, 4000));
          }
        }
        if (node.style.border && typeof node.style.border.width === "number") {
          node.style.border.width = round2(clamp(node.style.border.width * avg, 0, 24));
        }
      }
      if (Array.isArray(node.children)) node.children.forEach(scaleNode);
    };
    (screen.nodes || []).forEach(scaleNode);
  }
  screen.width = w;
  screen.height = h;
  return true;
}

/** Resize the shared painting and every unique paint page (mutates the draft). */
function resizeAllPaintPages(doc, width, height, scale) {
  resizePaintCanvasGeometry(doc, width, height, scale);
  for (const page of doc.paintPages || []) {
    resizePaintCanvasGeometry(page, width, height, scale);
  }
}

/** Resize the page canvas, and every screen too when linked. */
export function setPageSize(doc, width, height, options = {}) {
  if (!doc || !doc.canvas) return null;
  const sizing = sizingOf(doc);
  const linked = options.linked !== undefined ? options.linked !== false : sizing.linked;
  const scale = options.scale !== undefined ? options.scale !== false : sizing.scale;
  const low = linked ? 120 : 64;
  const high = linked ? 2400 : 8192;
  const w = Math.round(clamp(num(width, doc.canvas.width), low, high));
  const h = Math.round(clamp(num(height, doc.canvas.height), low, high));
  resizeAllPaintPages(doc, w, h, scale);
  if (linked) {
    for (const screen of doc.screens || []) resizeScreenGeometry(screen, w, h, scale);
  }
  return { width: doc.canvas.width, height: doc.canvas.height };
}

/** Resize one screen; when linked this resizes the page and every screen. */
export function setScreenSize(doc, screenId, width, height, options = {}) {
  if (!doc) return null;
  const screen = (doc.screens || []).find((item) => item.id === screenId);
  if (!screen) return null;
  const sizing = sizingOf(doc);
  const scale = options.scale !== undefined ? options.scale !== false : sizing.scale;
  if (sizing.linked) {
    setPageSize(doc, width, height, { linked: true, scale });
    return screen;
  }
  resizeScreenGeometry(screen, width, height, scale);
  return screen;
}

/** Turn linked sizing on or off. Turning it on fits everything to the chosen screen. */
export function setLinkedMode(doc, linked, options = {}) {
  if (!doc) return null;
  const sizing = sizingOf(doc);
  const scale = options.scale !== undefined ? options.scale !== false : sizing.scale;
  if (linked) {
    const screens = doc.screens || [];
    const target =
      (options.screenId && screens.find((screen) => screen.id === options.screenId)) || screens[0] || null;
    if (target) {
      const w = Math.round(clamp(target.width, 120, 2400));
      const h = Math.round(clamp(target.height, 120, 2400));
      resizeAllPaintPages(doc, w, h, scale);
      for (const screen of screens) resizeScreenGeometry(screen, w, h, scale);
    }
    doc.sizing = { linked: true, scale };
  } else {
    doc.sizing = { linked: false, scale };
  }
  return sizingOf(doc);
}

/** Flexible mode: fit the Paint canvas to one screen's size. */
export function matchPaintToScreen(doc, screenId, scale) {
  if (!doc) return false;
  const sizing = sizingOf(doc);
  const useScale = scale !== undefined ? scale !== false : sizing.scale;
  const screen = (doc.screens || []).find((item) => item.id === screenId);
  if (!screen) return false;
  if (sizing.linked) {
    setLinkedMode(doc, true, { screenId, scale: useScale });
    return true;
  }
  return resizePaintCanvasGeometry(paintPageFor(doc, screenId), screen.width, screen.height, useScale);
}

/** Flexible mode: fit one screen to the Paint canvas size. */
export function matchScreenToPaint(doc, screenId, scale) {
  if (!doc) return false;
  const sizing = sizingOf(doc);
  const useScale = scale !== undefined ? scale !== false : sizing.scale;
  const screen = (doc.screens || []).find((item) => item.id === screenId);
  if (!screen) return false;
  const paint = paintPageFor(doc, screenId);
  const paintWidth = paint && paint.canvas ? paint.canvas.width : doc.canvas.width;
  const paintHeight = paint && paint.canvas ? paint.canvas.height : doc.canvas.height;
  if (sizing.linked) {
    for (const item of doc.screens || []) {
      resizeScreenGeometry(item, paintWidth, paintHeight, useScale);
    }
    return true;
  }
  return resizeScreenGeometry(screen, paintWidth, paintHeight, useScale);
}

/** A new page: a blank paper and its UI half, linked to the same pixel size by default. */
export function createPageDocument(options = {}) {
  const starter = options.starter !== false;
  const linked = options.linked !== false;
  const scale = options.scale !== false;
  const width = options.width != null ? options.width : starter ? 390 : 1500;
  const height = options.height != null ? options.height : starter ? 844 : 2000;
  const paintDoc = createDocument({
    width,
    height,
    name: options.name,
    background: options.background,
  });
  const uiDoc = options.uiDoc
    ? normalizeUiDocument(options.uiDoc, { repair: false })
    : defaultUiDocument(paintDoc.name, { starter });
  if (linked) {
    for (const screen of uiDoc.screens || []) {
      resizeScreenGeometry(screen, paintDoc.canvas.width, paintDoc.canvas.height, scale);
    }
  }
  return mergeHalves(paintDoc, uiDoc, paintDoc.name, { linked, scale });
}

/** A page built around an existing painting, with a fresh UI half. */
export function pageFromPaint(paintDoc, options = {}) {
  const paint = normalizeDocument(paintDoc, { repair: options.repair !== false });
  const uiDoc = options.uiDoc
    ? normalizeUiDocument(options.uiDoc, { repair: options.repair !== false })
    : defaultUiDocument(paint.name, { starter: options.starterUi !== false });
  return mergeHalves(paint, uiDoc, paint.name);
}

/** The same page with a replaced painting half and the UI half kept. */
export function withPaintHalf(pageDoc, paintDoc, screenId) {
  const paint = normalizeDocument(paintDoc, { repair: false });
  if (screenId !== undefined) {
    const page = paintPageFor(pageDoc, screenId);
    if (page && page.id !== SHARED_PAINT_PAGE_ID) {
      const copy = cloneDoc(pageDoc);
      const target = (copy.paintPages || []).find((item) => item.id === page.id);
      if (target) {
        target.canvas = cloneDoc(paint.canvas);
        target.layers = cloneDoc(paint.layers);
        target.strokes = cloneDoc(paint.strokes);
        target.images = cloneDoc(paint.images);
        return copy;
      }
    }
  }
  const uiDoc = {
    tokens: pageDoc.tokens,
    components: pageDoc.components,
    screens: pageDoc.screens,
  };
  return mergeHalves(paint, uiDoc, paint.name, pageDoc.sizing, pageDoc.paintPages || [], pageDoc.comments || []);
}

/** Join two halves read from the shelf; either may be missing. */
export function pageFromHalves(paintDoc, uiDoc, name) {
  const ui = uiDoc ? normalizeUiDocument(uiDoc, { repair: true }) : null;
  const paint = paintDoc
    ? normalizeDocument(paintDoc, { repair: true })
    : defaultPaintDocument(name || (ui && ui.name) || "Untitled");
  const resolvedUi = ui || defaultUiDocument(paint.name);
  return mergeHalves(paint, resolvedUi, name || paint.name || resolvedUi.name);
}

/**
 * Turn anything that claims to be a page — the current `page` format or an
 * older `.paint` / `.ui` file — into a clean page document.
 */
export function normalizePage(input, options = {}) {
  const repair = options.repair !== false;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A page document must be a JSON object.");
  }
  const format = input.format;

  if (format === PAGE_FORMAT) {
    const version = typeof input.version === "number" && Number.isFinite(input.version) ? input.version : 0;
    if (!version) throw new Error("This page has no version number.");
    if (version > PAGE_VERSION) {
      throw new Error(`This page was made with Page v${version}; this build reads v${PAGE_VERSION}.`);
    }
    const paintDoc = normalizeDocument({ ...input, format: "paint", version: 2 }, { repair });
    const uiDoc = normalizeUiDocument({ ...input, format: "ui", version: 1 }, { repair });
    const paintPages = normalizePaintPages(input.paintPages, paintDoc.canvas, repair);
    const doc = mergeHalves(paintDoc, uiDoc, input.name, input.sizing, paintPages);
    doc.comments = normalizeComments(input.comments, repair);
    reconcilePaintPageRefs(doc, repair);
    return doc;
  }

  if (format === "paint") {
    const paintDoc = normalizeDocument(input, { repair });
    const uiDoc = defaultUiDocument(paintDoc.name, { starter: options.starterUi !== false });
    return mergeHalves(paintDoc, uiDoc, paintDoc.name, options.sizing);
  }

  if (format === "ui") {
    const uiDoc = normalizeUiDocument(input, { repair });
    const paintDoc = defaultPaintDocument(uiDoc.name);
    return mergeHalves(paintDoc, uiDoc, uiDoc.name, options.sizing);
  }

  throw new Error(
    `Not a page, .paint or .ui document (format is ${JSON.stringify(input.format ?? null)}).`,
  );
}

/* ------------------------------------------------------------------ store */

/**
 * One undo stack, one set of listeners and one document for both modes. The
 * methods are PaintStore's and UiStore's together, so every existing caller in
 * either mode works against the same page.
 */
export class PageStore {
  constructor(doc) {
    this.doc = doc;
    this.undoStack = [];
    this.redoStack = [];
    this.maxHistory = 80;
    this.listeners = new Set();
    this.previewing = false;
    this.readOnly = false;
    this.activeScreenId = doc.screens && doc.screens[0] ? doc.screens[0].id : null;
    const firstPage = paintPageFor(doc, this.activeScreenId);
    this.activeLayerId = firstPage && firstPage.layers && firstPage.layers[0] ? firstPage.layers[0].id : null;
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
        console.error("Page listener failed:", error);
      }
    }
  }

  layerById(id) {
    const page = paintPageFor(this.doc, this.activeScreenId);
    return ((page && page.layers) || []).find((layer) => layer.id === id) || null;
  }

  get activeLayer() {
    return this.layerById(this.activeLayerId);
  }

  setActiveLayer(id) {
    if (!this.layerById(id) || id === this.activeLayerId) return;
    this.activeLayerId = id;
    this.emit({ type: "active" });
  }

  setActiveScreen(id) {
    if (!id || id === this.activeScreenId) return;
    if (!(this.doc.screens || []).some((screen) => screen.id === id)) return;
    this.activeScreenId = id;
    this.fixSelectors();
    this.emit({ type: "active-screen" });
  }

  /** The paint page the active screen paints on. */
  paintPage(screenId = this.activeScreenId) {
    return paintPageFor(this.doc, screenId);
  }

  /** The resolved page document (paint half + UI half) for one screen. */
  paintDoc(screenId = this.activeScreenId) {
    return paintDocFor(this.doc, screenId);
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  fixSelectors() {
    if (!(this.doc.screens || []).some((screen) => screen.id === this.activeScreenId)) {
      this.activeScreenId = this.doc.screens && this.doc.screens[0] ? this.doc.screens[0].id : null;
    }
    const page = paintPageFor(this.doc, this.activeScreenId);
    const layers = (page && page.layers) || [];
    if (!layers.some((layer) => layer.id === this.activeLayerId)) {
      this.activeLayerId = layers[0] ? layers[0].id : null;
    }
  }

  setReadOnly(value) {
    this.readOnly = value === true;
  }

  /** Make a change on a draft of the page; if the mutator throws, nothing moves. */
  change(mutator, hint = {}) {
    if (this.readOnly) {
      throw new Error("This collaboration link is view-only; the page cannot change.");
    }
    if (this.previewing) {
      throw new Error("A script is being previewed. Keep or discard it before changing the drawing.");
    }
    const draft = cloneDoc(this.doc);
    const result = mutator(draft);
    this.undoStack.push(this.doc);
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack.length = 0;
    this.doc = draft;
    this.fixSelectors();
    this.emit({ type: "change", hint, result });
    return result;
  }

  /** A change shown at once but added to the undo stack only when committed. */
  applyLive(mutator) {
    if (this.readOnly) {
      throw new Error("This collaboration link is view-only; the page cannot change.");
    }
    const draft = cloneDoc(this.doc);
    mutator(draft);
    this.doc = draft;
    this.emit({ type: "change", hint: { live: true } });
  }

  commitLive(before, hint = {}) {
    if (this.readOnly || this.doc === before) return false;
    this.undoStack.push(before);
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack.length = 0;
    this.emit({ type: "change", hint });
    return true;
  }

  undo() {
    if (this.readOnly || this.previewing || !this.canUndo) return false;
    this.redoStack.push(this.doc);
    this.doc = this.undoStack.pop();
    this.fixSelectors();
    this.emit({ type: "change", hint: { all: true }, undo: true });
    return true;
  }

  redo() {
    if (this.readOnly || this.previewing || !this.canRedo) return false;
    this.undoStack.push(this.doc);
    this.doc = this.redoStack.pop();
    this.fixSelectors();
    this.emit({ type: "change", hint: { all: true }, redo: true });
    return true;
  }

  /** Swap in a whole page, from a file, the shelf or a script. */
  setDocument(doc, options = {}) {
    const record = options.record === true;
    const previous = this.doc;
    this.doc = doc;
    if (record) {
      this.undoStack.push(previous);
      if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
      this.redoStack.length = 0;
    }
    this.fixSelectors();
    this.emit({ type: "change", hint: { all: true }, external: true });
  }

  /** The layer a human brush may paint on, creating a fresh one if every layer is shut. */
  ensurePaintLayer() {
    if (this.readOnly) return null;
    const screenId = this.activeScreenId;
    const page = this.paintPage(screenId);
    const layers = (page && page.layers) || [];
    const active = layers.find((layer) => layer.id === this.activeLayerId);
    if (active && active.type === "vector" && active.visible && !active.locked) {
      return active.id;
    }
    const open = layers.find((layer) => layer.type === "vector" && layer.visible && !layer.locked);
    if (open) {
      this.activeLayerId = open.id;
      this.emit({ type: "active" });
      return open.id;
    }
    const created = this.change((doc) => {
      const target = paintPageFor(doc, screenId);
      const layer = createLayer({ name: "Ink", owner: "human" });
      target.layers.push(layer);
      return layer;
    }, { structure: true });
    this.activeLayerId = created.id;
    this.emit({ type: "active" });
    return created.id;
  }
}
