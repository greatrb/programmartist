// One page — painted layers as image fills.
//
// An image node (or a component instance) may name a painted layer instead of a
// URL. The node then shows that layer's strokes, fitted into its rect (contain,
// cover or fill) and clipped to the rect, in the Screens preview, on the Paint
// underlay and in the HTML/CSS and SwiftUI exports.
//
// A layer may carry a clip rect on the paper. A "Paint here" layer is clipped
// to the image node's rect mapped onto the page, so what the person paints in
// Paint is exactly what the node shows.

import { layoutScreen } from "./ui-model.js";
import { renderDocument } from "./renderer.js";
import { paintDocFor } from "./page.js";

function validRect(value) {
  if (!value || typeof value !== "object") return null;
  const { x, y, w, h } = value;
  if (![x, y, w, h].every((number) => typeof number === "number" && Number.isFinite(number))) return null;
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

/** The paint layer a node names, or null. */
export function paintLayerFor(doc, node) {
  if (!doc || !node || !node.paintLayerId || !Array.isArray(doc.layers)) return null;
  const layer = doc.layers.find((item) => item.id === node.paintLayerId);
  return layer || null;
}

/** The region of the paper the layer draws: its clip rect, or the whole canvas. */
export function layerSourceRegion(doc, layer) {
  const clip = layer && validRect(layer.clip);
  if (clip) return clip;
  if (!doc || !doc.canvas) return null;
  return { x: 0, y: 0, w: doc.canvas.width, h: doc.canvas.height };
}

function fitOf(node) {
  const fit = node && node.style ? node.style.fit : null;
  return fit === "contain" || fit === "fill" ? fit : "cover";
}

/**
 * Draw the node's painted layer into a 2D context of outW × outH pixels.
 * Returns false when the node has no usable painted layer.
 */
export function drawPaintSource(ctx, doc, node, outW, outH, options = {}) {
  if (!ctx || !doc || !node) return false;
  const layer = paintLayerFor(doc, node);
  if (!layer) return false;
  const region = layerSourceRegion(doc, layer);
  if (!region || region.w <= 0 || region.h <= 0) return false;
  const fit = fitOf(node);
  let dx = 0;
  let dy = 0;
  let dw = outW;
  let dh = outH;
  if (fit !== "fill") {
    const scale = fit === "contain" ? Math.min(outW / region.w, outH / region.h) : Math.max(outW / region.w, outH / region.h);
    dw = region.w * scale;
    dh = region.h * scale;
    dx = (outW - dw) / 2;
    dy = (outH - dh) / 2;
  }
  const maxDim = Math.max(128, options.maxDim || 900);
  const tempScale = Math.max(
    0.02,
    Math.min(2, Math.max(outW / region.w, outH / region.h), maxDim / Math.max(region.w, region.h)),
  );
  const temp = document.createElement("canvas");
  temp.width = Math.max(1, Math.round(region.w * tempScale));
  temp.height = Math.max(1, Math.round(region.h * tempScale));
  const tempCtx = temp.getContext("2d");
  if (!tempCtx) return false;
  renderDocument(
    doc,
    tempCtx,
    { s: tempScale, ox: -region.x * tempScale, oy: -region.y * tempScale },
    { background: false, onlyLayerId: layer.id },
  );
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, outW, outH);
  ctx.clip();
  ctx.drawImage(temp, 0, 0, temp.width, temp.height, dx, dy, dw, dh);
  ctx.restore();
  return true;
}

/** A canvas showing the node's painted layer at width × height (times pixelRatio). */
export function renderPaintSourceCanvas(doc, node, width, height, options = {}) {
  if (typeof document === "undefined" || !doc || !node) return null;
  if (!paintLayerFor(doc, node)) return null;
  const pixelRatio = Math.max(1, Math.min(2, options.pixelRatio || 1));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * pixelRatio));
  canvas.height = Math.max(1, Math.round(height * pixelRatio));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  if (!drawPaintSource(ctx, doc, node, canvas.width, canvas.height, options)) return null;
  return canvas;
}

export function paintSourceBase64(doc, node, width, height, options = {}) {
  const canvas = renderPaintSourceCanvas(doc, node, width, height, options);
  if (!canvas) return null;
  try {
    return canvas.toDataURL("image/png").split(",")[1] || null;
  } catch (error) {
    return null;
  }
}

export function paintSourceDataUrl(doc, node, width, height, options = {}) {
  const base64 = paintSourceBase64(doc, node, width, height, options);
  return base64 ? `data:image/png;base64,${base64}` : null;
}

/** The node's rect in page-canvas coordinates, using the Paint underlay's fit. */
export function nodePageRect(doc, screen, nodeId) {
  if (!doc || !doc.canvas || !screen || !(screen.width > 0) || !(screen.height > 0)) return null;
  const paintDoc = paintDocFor(doc, screen.id);
  const layout = layoutScreen(paintDoc, screen);
  const rect = layout.get(nodeId);
  if (!rect) return null;
  const scale = Math.min(paintDoc.canvas.width / screen.width, paintDoc.canvas.height / screen.height);
  if (!(scale > 0)) return null;
  const ox = (paintDoc.canvas.width - screen.width * scale) / 2;
  const oy = (paintDoc.canvas.height - screen.height * scale) / 2;
  return {
    x: Math.round((ox + rect.x * scale) * 100) / 100,
    y: Math.round((oy + rect.y * scale) * 100) / 100,
    w: Math.round(rect.w * scale * 100) / 100,
    h: Math.round(rect.h * scale * 100) / 100,
  };
}

/** Does a component template contain an image node (so an instance can source it)? */
export function componentHasImage(component) {
  if (!component || !component.root) return false;
  const visit = (node) => {
    if (!node) return false;
    if (node.type === "image") return true;
    return Array.isArray(node.children) && node.children.some(visit);
  };
  return visit(component.root);
}
