// Paint — the renderer.
//
// One function replays a document into any 2D context at any scale. The screen
// canvas, the preview under the finger and every export all come through here,
// so a stroke looks the same at 40% and at 400%.

import { lockedUiRects } from "./ui-model.js";

const imageCache = new Map();
const stampCache = new Map();

let imageListener = null;
let compositeScratch = null;

export function setImageListener(listener) {
  imageListener = listener;
}

/* ------------------------------------------------------------------ maths */

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function meanPressure(points) {
  if (!points.length) return 0.65;
  let total = 0;
  for (const point of points) total += Number.isFinite(point.p) ? point.p : 0.65;
  return total / points.length;
}

/** How wide a stroke of this brush is at a given pressure, relative to its width. */
export function pressureScale(pressure, gamma = 1) {
  const value = clamp(pressure, 0, 1);
  const shaped = gamma === 1 ? value : Math.pow(value, clamp(gamma, 0.4, 3));
  return 0.35 + 0.9 * shaped;
}

export function blendOp(blend) {
  return !blend || blend === "normal" ? "source-over" : blend;
}

/* ----------------------------------------------------------------- images */

function entryFor(src) {
  let entry = imageCache.get(src);
  if (entry) return entry;
  entry = { img: null, ready: false, failed: false };
  imageCache.set(src, entry);
  const img = new Image();
  img.decoding = "async";
  img.onload = () => {
    entry.ready = true;
    if (imageListener) imageListener();
  };
  img.onerror = () => {
    entry.failed = true;
    if (imageListener) imageListener();
  };
  img.src = src;
  entry.img = img;
  return entry;
}

export function ensureImages(doc) {
  const pending = [];
  for (const item of doc.images) {
    const entry = entryFor(item.png);
    if (entry.ready || entry.failed) continue;
    pending.push(
      new Promise((resolve) => {
        const done = () => resolve();
        entry.img.addEventListener("load", done, { once: true });
        entry.img.addEventListener("error", done, { once: true });
      }),
    );
  }
  return Promise.all(pending);
}

/** The decoded picture for a data URL, or null while it is still loading. */
export function getLoadedImage(src) {
  const entry = imageCache.get(src);
  return entry && entry.ready && entry.img ? entry.img : null;
}

/* ------------------------------------------------------------ stroke path */

function tracePath(ctx, points) {
  const n = points.length;
  ctx.beginPath();
  if (n === 1) {
    const radius = 0.01;
    ctx.arc(points[0].x, points[0].y, radius, 0, Math.PI * 2);
    return;
  }
  if (n === 2) {
    ctx.moveTo(points[0].x, points[0].y);
    ctx.lineTo(points[1].x, points[1].y);
    return;
  }
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < n - 1; i += 1) {
    const mid = midpoint(points[i], points[i + 1]);
    ctx.quadraticCurveTo(points[i].x, points[i].y, mid.x, mid.y);
  }
  ctx.lineTo(points[n - 1].x, points[n - 1].y);
}

function traceClosedPath(ctx, points) {
  const n = points.length;
  ctx.beginPath();
  if (n < 3) {
    tracePath(ctx, points);
    return;
  }
  const first = midpoint(points[n - 1], points[0]);
  ctx.moveTo(first.x, first.y);
  for (let i = 0; i < n; i += 1) {
    const next = points[(i + 1) % n];
    const end = midpoint(points[i], next);
    ctx.quadraticCurveTo(points[i].x, points[i].y, end.x, end.y);
  }
  ctx.closePath();
}

/** Segmented stroke whose width follows pressure, for an opaque pen. */
function variableStroke(ctx, points, widthAt) {
  const n = points.length;
  if (n === 1) {
    const radius = Math.max(0.35, widthAt(points[0].p) / 2);
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, radius, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  if (n === 2) {
    ctx.lineWidth = Math.max(0.35, widthAt((points[0].p + points[1].p) / 2));
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    ctx.lineTo(points[1].x, points[1].y);
    ctx.stroke();
    return;
  }
  for (let i = 1; i < n - 1; i += 1) {
    const point = points[i];
    const next = points[i + 1];
    const end = midpoint(point, next);
    const start = i === 1 ? points[0] : midpoint(points[i - 1], point);
    ctx.lineWidth = Math.max(0.35, widthAt((points[i - 1].p + next.p) / 2));
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.quadraticCurveTo(point.x, point.y, end.x, end.y);
    ctx.stroke();
  }
  const last = points[n - 1];
  const tail = midpoint(points[n - 2], last);
  ctx.lineWidth = Math.max(0.35, widthAt(last.p));
  ctx.beginPath();
  ctx.moveTo(tail.x, tail.y);
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

/* ----------------------------------------------------------------- stamps */

function sprayStamp(color) {
  let stamp = stampCache.get(color);
  if (stamp) return stamp;
  stamp = document.createElement("canvas");
  stamp.width = 64;
  stamp.height = 64;
  const ctx = stamp.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 64, 64);
  ctx.globalCompositeOperation = "destination-in";
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, "rgba(0,0,0,0.92)");
  gradient.addColorStop(0.45, "rgba(0,0,0,0.34)");
  gradient.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  stampCache.set(color, stamp);
  return stamp;
}

/* ------------------------------------------------------------------ brush */

function drawPen(ctx, stroke) {
  const points = stroke.points;
  const width = stroke.width;
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = stroke.opacity;
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const widthAt = (pressure) => width * pressureScale(pressure, stroke.pressure);

  if (points.length === 1) {
    const radius = Math.max(0.4, widthAt(points[0].p) / 2);
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, radius, 0, Math.PI * 2);
    ctx.fill();
  } else if (stroke.opacity >= 0.99) {
    variableStroke(ctx, points, widthAt);
  } else {
    ctx.lineWidth = Math.max(0.4, widthAt(meanPressure(points)));
    tracePath(ctx, points);
    ctx.stroke();
  }
  ctx.restore();
}

function drawMarker(ctx, stroke) {
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = stroke.opacity * 0.62;
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = stroke.width;
  if (stroke.points.length === 1) {
    ctx.beginPath();
    ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.width / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    tracePath(ctx, stroke.points);
    ctx.stroke();
  }
  ctx.restore();
}

function drawPencil(ctx, stroke) {
  const random = mulberry32(stroke.seed || 1);
  const points = stroke.points;
  const grain = 0.45 + 0.55 * pressureScale(meanPressure(points), stroke.pressure);
  const width = stroke.width * grain;
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (points.length === 1) {
    ctx.globalAlpha = stroke.opacity * 0.55;
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, Math.max(0.4, width * 0.4), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  const passes = [
    { alpha: 0.5, width: 0.72, jitter: 0.26 },
    { alpha: 0.3, width: 0.44, jitter: 0.5 },
    { alpha: 0.22, width: 0.2, jitter: 0.72 },
  ];
  for (const pass of passes) {
    const spread = Math.max(0.35, width * pass.jitter);
    const jittered = points.map((point) => ({
      x: point.x + (random() - 0.5) * spread,
      y: point.y + (random() - 0.5) * spread,
      p: point.p,
    }));
    ctx.globalAlpha = stroke.opacity * pass.alpha;
    ctx.lineWidth = Math.max(0.35, width * pass.width);
    tracePath(ctx, jittered);
    ctx.stroke();
  }
  ctx.restore();
}

function drawAirbrush(ctx, stroke) {
  const points = stroke.points;
  const radius = Math.max(0.8, stroke.width * 0.5);
  const step = Math.max(1.1, radius * 0.26);
  const stamp = sprayStamp(stroke.color);
  const random = mulberry32(stroke.seed || 1);

  const walk = [];
  if (points.length === 1) {
    walk.push(points[0]);
  } else {
    for (let i = 0; i < points.length - 1; i += 1) {
      const a = points[i];
      const b = points[i + 1];
      const distance = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.round(distance / step));
      for (let s = 0; s < steps; s += 1) {
        const t = s / steps;
        walk.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          p: a.p + (b.p - a.p) * t,
        });
      }
    }
    walk.push(points[points.length - 1]);
  }

  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  for (const point of walk) {
    const spread = radius * 0.4;
    const x = point.x + (random() - 0.5) * spread * 2;
    const y = point.y + (random() - 0.5) * spread * 2;
    const r = radius * (0.65 + random() * 0.55) * (0.72 + 0.4 * pressureScale(point.p, stroke.pressure));
    const dab = 0.06 * (0.55 + 0.45 * clamp(point.p, 0, 1));
    ctx.globalAlpha = Math.min(1, stroke.opacity * dab);
    ctx.drawImage(stamp, x - r, y - r, r * 2, r * 2);
  }
  ctx.restore();
}

function drawEraser(ctx, stroke) {
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.globalAlpha = stroke.opacity;
  ctx.strokeStyle = "#000";
  ctx.fillStyle = "#000";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = stroke.width;
  if (stroke.points.length === 1) {
    ctx.beginPath();
    ctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.width / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    tracePath(ctx, stroke.points);
    ctx.stroke();
  }
  ctx.restore();
}

function drawChalk(ctx, stroke) {
  const random = mulberry32(stroke.seed || 1);
  const points = stroke.points;
  const factor = pressureScale(meanPressure(points), stroke.pressure);
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (points.length === 1) {
    ctx.globalAlpha = stroke.opacity * 0.6;
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, Math.max(0.6, stroke.width * 0.5 * factor), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  const passes = [
    { alpha: 0.5, width: 1, jitter: 0.5 },
    { alpha: 0.3, width: 0.55, jitter: 0.85 },
  ];
  for (const pass of passes) {
    const spread = Math.max(0.4, stroke.width * pass.jitter);
    const jittered = points.map((point) => ({
      x: point.x + (random() - 0.5) * spread,
      y: point.y + (random() - 0.5) * spread,
      p: point.p,
    }));
    ctx.globalAlpha = stroke.opacity * pass.alpha;
    ctx.lineWidth = Math.max(0.4, stroke.width * pass.width * factor);
    tracePath(ctx, jittered);
    ctx.stroke();
  }

  ctx.globalAlpha = stroke.opacity * 0.25;
  const dust = Math.min(180, Math.ceil(points.length * 1.5));
  for (let i = 0; i < dust; i += 1) {
    const point = points[Math.floor(random() * points.length)];
    const spread = stroke.width * 0.7;
    const x = point.x + (random() - 0.5) * spread * 2;
    const y = point.y + (random() - 0.5) * spread * 2;
    const r = Math.max(0.3, stroke.width * 0.14 * random());
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** A wash: soft pigment with a slightly darker, pooled rim, like wet paper. */
function watercolorStamp(color) {
  const key = `watercolor|${color}`;
  let stamp = stampCache.get(key);
  if (stamp) return stamp;
  stamp = document.createElement("canvas");
  stamp.width = 64;
  stamp.height = 64;
  const ctx = stamp.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 64, 64);
  ctx.globalCompositeOperation = "destination-in";
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, "rgba(0,0,0,0.5)");
  gradient.addColorStop(0.55, "rgba(0,0,0,0.27)");
  gradient.addColorStop(0.86, "rgba(0,0,0,0.2)");
  gradient.addColorStop(0.94, "rgba(0,0,0,0.42)");
  gradient.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  stampCache.set(key, stamp);
  return stamp;
}

function drawWatercolor(ctx, stroke) {
  const points = stroke.points;
  const radius = Math.max(1.5, stroke.width * 0.5);
  const step = Math.max(1.4, radius * 0.2);
  const stamp = watercolorStamp(stroke.color);
  const random = mulberry32(stroke.seed || 1);

  const walk = [];
  if (points.length === 1) {
    walk.push(points[0]);
  } else {
    for (let i = 0; i < points.length - 1; i += 1) {
      const a = points[i];
      const b = points[i + 1];
      const distance = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.round(distance / step));
      for (let s = 0; s < steps; s += 1) {
        const t = s / steps;
        walk.push({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          p: a.p + (b.p - a.p) * t,
        });
      }
    }
    walk.push(points[points.length - 1]);
  }

  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  for (const point of walk) {
    const spread = radius * 0.55;
    const x = point.x + (random() - 0.5) * spread * 2;
    const y = point.y + (random() - 0.5) * spread * 2;
    const r =
      radius *
      (0.8 + random() * 0.45) *
      (0.75 + 0.35 * pressureScale(point.p, stroke.pressure));
    const dab = 0.075 * (0.5 + 0.5 * clamp(point.p, 0, 1));
    ctx.globalAlpha = Math.min(1, stroke.opacity * dab);
    ctx.drawImage(stamp, x - r, y - r, r * 2, r * 2);
  }
  ctx.restore();
}

export function drawStroke(ctx, stroke) {
  if (!stroke || !stroke.points || !stroke.points.length) return;

  if (stroke.fill && stroke.points.length > 2) {
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = stroke.opacity;
    ctx.fillStyle = stroke.fill;
    traceClosedPath(ctx, stroke.points);
    ctx.fill();
    ctx.restore();
  }
  if (stroke.width <= 0) return;

  switch (stroke.tool) {
    case "eraser":
      drawEraser(ctx, stroke);
      break;
    case "marker":
      drawMarker(ctx, stroke);
      break;
    case "pencil":
      drawPencil(ctx, stroke);
      break;
    case "chalk":
      drawChalk(ctx, stroke);
      break;
    case "watercolor":
      drawWatercolor(ctx, stroke);
      break;
    case "airbrush":
      drawAirbrush(ctx, stroke);
      break;
    default:
      drawPen(ctx, stroke);
      break;
  }
}

/* ------------------------------------------------------------------ items */

export function itemsOfLayer(doc, layerId) {
  const items = [];
  for (const stroke of doc.strokes) {
    if (stroke.layerId === layerId) items.push(stroke);
  }
  for (const image of doc.images) {
    if (image.layerId === layerId) items.push({ ...image, kind: "image" });
  }
  items.sort((a, b) => (a.z || 0) - (b.z || 0));
  return items;
}

let groupsCache = null;

/**
 * The items of each layer, in z order. Every change replaces the whole document
 * object (the store clones), so caching on it is safe and saves a sort, a map
 * and an object per picture on every frame of a stroke.
 */
function groupItems(doc) {
  if (groupsCache && groupsCache.doc === doc) return groupsCache.groups;
  const groups = new Map();
  for (const layer of doc.layers) groups.set(layer.id, []);
  for (const stroke of doc.strokes) {
    const bucket = groups.get(stroke.layerId);
    if (bucket) bucket.push(stroke);
  }
  for (const image of doc.images) {
    const bucket = groups.get(image.layerId);
    if (bucket) bucket.push({ ...image, kind: "image" });
  }
  for (const bucket of groups.values()) bucket.sort((a, b) => (a.z || 0) - (b.z || 0));
  groupsCache = { doc, groups };
  return groups;
}

function drawImageItem(ctx, item) {
  const entry = entryFor(item.png);
  if (!entry.ready || !entry.img) return;
  const { x, y, w, h } = item.rect;
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(entry.img, x, y, w, h);
  ctx.restore();
}

function drawItem(ctx, item) {
  if (item.kind === "image") drawImageItem(ctx, item);
  else drawStroke(ctx, item);
}

/* ---------------------------------------------------------------- culling */

function strokeBounds(stroke, cache) {
  let bounds = cache.get(stroke);
  if (bounds) return bounds;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of stroke.points) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  const pad = stroke.width * 1.6 + 8;
  bounds = { x0: minX - pad, y0: minY - pad, x1: maxX + pad, y1: maxY + pad };
  cache.set(stroke, bounds);
  return bounds;
}

function itemVisible(item, view, boundsCache) {
  if (item.kind === "image") {
    const { x, y, w, h } = item.rect;
    return x < view.x1 && x + w > view.x0 && y < view.y1 && y + h > view.y0;
  }
  const bounds = strokeBounds(item, boundsCache);
  return bounds.x0 < view.x1 && bounds.x1 > view.x0 && bounds.y0 < view.y1 && bounds.y1 > view.y0;
}

/* ------------------------------------------------------------- rendering */

function scratchFor(width, height) {
  if (!compositeScratch) {
    compositeScratch = document.createElement("canvas");
  }
  if (compositeScratch.width !== width || compositeScratch.height !== height) {
    compositeScratch.width = width;
    compositeScratch.height = height;
  }
  return compositeScratch;
}

function paperShadow(ctx, doc, view) {
  const px = view.ox;
  const py = view.oy;
  const pw = doc.canvas.width * view.s;
  const ph = doc.canvas.height * view.s;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.shadowColor = "rgba(0,0,0,0.55)";
  ctx.shadowBlur = 44;
  ctx.shadowOffsetY = 16;
  ctx.fillStyle = doc.canvas.background;
  ctx.beginPath();
  const radius = Math.max(0, Math.min(3, pw / 40));
  ctx.moveTo(px + radius, py);
  ctx.arcTo(px + pw, py, px + pw, py + ph, radius);
  ctx.arcTo(px + pw, py + ph, px, py + ph, radius);
  ctx.arcTo(px, py + ph, px, py, radius);
  ctx.arcTo(px, py, px + pw, py, radius);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/**
 * Replay a document into a canvas context.
 * view: { s, ox, oy } — document pixels multiplied by s, shifted by ox/oy, both
 * in device pixels of the target canvas. opts.stage adds the paper shadow and
 * edge, which an export never wants.
 */
export function renderDocument(doc, ctx, view, opts = {}) {
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  if (opts.clear !== false) ctx.clearRect(0, 0, width, height);

  if (opts.stage) paperShadow(ctx, doc, view);

  ctx.save();
  ctx.setTransform(view.s, 0, 0, view.s, view.ox, view.oy);
  ctx.beginPath();
  ctx.rect(0, 0, doc.canvas.width, doc.canvas.height);
  ctx.clip();
  if (opts.background !== false) {
    ctx.fillStyle = doc.canvas.background;
    ctx.fillRect(0, 0, doc.canvas.width, doc.canvas.height);
  }
  ctx.restore();

  // A page may carry a UI layout under its paint: the studio passes a function
  // that draws the active screen here, beneath every stroke and layer.
  if (typeof opts.underlay === "function") {
    ctx.save();
    ctx.setTransform(view.s, 0, 0, view.s, view.ox, view.oy);
    ctx.beginPath();
    ctx.rect(0, 0, doc.canvas.width, doc.canvas.height);
    ctx.clip();
    try {
      opts.underlay(ctx, doc);
    } catch (error) {
      console.warn("ProgrammArtist could not draw the UI layout:", error.message);
    }
    ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  const bounds = {
    x0: -view.ox / view.s,
    y0: -view.oy / view.s,
    x1: (width - view.ox) / view.s,
    y1: (height - view.oy) / view.s,
  };

  // A stroke that has not been committed yet — the one under the finger — is
  // replayed inside its own layer, so it looks exactly as it will once it is
  // kept, eraser and translucent brushes included.
  const extraByLayer = new Map();
  for (const item of opts.extra || []) {
    if (!item || !item.layerId || !item.points || !item.points.length) continue;
    const bucket = extraByLayer.get(item.layerId);
    if (bucket) bucket.push(item);
    else extraByLayer.set(item.layerId, [item]);
  }

  const groups = groupItems(doc);
  const boundsCache = new WeakMap();
  const scratch = scratchFor(width, height);
  const layerCtx = scratch.getContext("2d");
  const lockRects =
    opts.lockedRects !== undefined
      ? opts.lockedRects
      : opts.applyUiLocks === false || opts.onlyLayerId
        ? []
        : lockedUiRects(doc);

  for (const layer of doc.layers) {
    if (opts.skipClipped && layer.clip) continue;
    if (opts.onlyLayerId) {
      // One layer alone (a UI image using a painted layer as its source):
      // it still draws when the layer is hidden in Paint, as long as it has opacity.
      if (layer.id !== opts.onlyLayerId || layer.opacity <= 0) continue;
    } else if (!layer.visible || layer.opacity <= 0) {
      continue;
    }
    const extra = extraByLayer.get(layer.id) || [];
    const items = (groups.get(layer.id) || []).concat(extra);
    if (!items.length) continue;

    layerCtx.setTransform(1, 0, 0, 1, 0, 0);
    layerCtx.globalAlpha = 1;
    layerCtx.globalCompositeOperation = "source-over";
    layerCtx.clearRect(0, 0, width, height);
    layerCtx.save();
    layerCtx.setTransform(view.s, 0, 0, view.s, view.ox, view.oy);
    layerCtx.beginPath();
    layerCtx.rect(0, 0, doc.canvas.width, doc.canvas.height);
    layerCtx.clip();
    if (layer.clip) {
      layerCtx.beginPath();
      layerCtx.rect(layer.clip.x, layer.clip.y, layer.clip.w, layer.clip.h);
      layerCtx.clip();
    }
    for (const item of items) {
      if (!itemVisible(item, bounds, boundsCache)) continue;
      drawItem(layerCtx, item);
    }
    layerCtx.restore();

    if (lockRects.length) {
      // A locked UI frame keeps paint strokes out of its composited area.
      layerCtx.save();
      layerCtx.setTransform(1, 0, 0, 1, 0, 0);
      layerCtx.globalCompositeOperation = "destination-out";
      for (const rect of lockRects) {
        layerCtx.fillRect(
          view.ox + rect.x * view.s,
          view.oy + rect.y * view.s,
          rect.w * view.s,
          rect.h * view.s,
        );
      }
      layerCtx.restore();
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = layer.opacity;
    ctx.globalCompositeOperation = blendOp(layer.blend);
    ctx.drawImage(scratch, 0, 0);
  }

  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";

  if (opts.stage) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.strokeStyle = "rgba(0,0,0,0.18)";
    ctx.lineWidth = 1;
    ctx.strokeRect(view.ox + 0.5, view.oy + 0.5, doc.canvas.width * view.s - 1, doc.canvas.height * view.s - 1);
    ctx.restore();
  }
}

/** One layer alone, on transparent pixels — used to flatten a layer for SVG or PDF. */
export function renderLayerToCanvas(doc, layer, scale = 2) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(doc.canvas.width * scale));
  canvas.height = Math.max(1, Math.round(doc.canvas.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.beginPath();
  ctx.rect(0, 0, doc.canvas.width, doc.canvas.height);
  ctx.clip();
  if (layer.clip) {
    ctx.beginPath();
    ctx.rect(layer.clip.x, layer.clip.y, layer.clip.w, layer.clip.h);
    ctx.clip();
  }
  for (const item of itemsOfLayer(doc, layer.id)) drawItem(ctx, item);
  const lockRects = lockedUiRects(doc);
  if (lockRects.length) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "destination-out";
    for (const rect of lockRects) {
      ctx.fillRect(rect.x * scale, rect.y * scale, rect.w * scale, rect.h * scale);
    }
    ctx.restore();
  }
  return canvas;
}

/** The whole document as a fresh canvas, capped so iOS never refuses the bitmap. */
export function renderToCanvas(doc, scale = 2, maxPixels = 16e6) {
  let factor = scale;
  const area = doc.canvas.width * doc.canvas.height;
  if (area * factor * factor > maxPixels) factor = Math.sqrt(maxPixels / area);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(doc.canvas.width * factor));
  canvas.height = Math.max(1, Math.round(doc.canvas.height * factor));
  const ctx = canvas.getContext("2d");
  renderDocument(doc, ctx, { s: canvas.width / doc.canvas.width, ox: 0, oy: 0 });
  return { canvas, scale: canvas.width / doc.canvas.width };
}
