// One page — the UI layout as canvas paint.
//
// Paint mode shows the active Screens layout under the strokes. The DOM
// preview cannot be drawn beneath a 2D canvas, so this replays the same nodes
// (positions from layoutScreen, colours and sizes from the tokens) with canvas
// primitives. The same drawing is used above the painted layers when a page is
// exported as PNG, JPEG or Print.

import { layoutScreen, resolveNode, resolveNumber, resolveValue } from "./ui-model.js";
import { renderPaintSourceCanvas } from "./ui-paint-source.js";
import { paintDocFor } from "./page.js";

function colorFor(tokens, value, fallback) {
  if (value == null) return fallback;
  const resolved = resolveValue(tokens, value);
  return typeof resolved === "string" && resolved.trim() ? resolved : fallback;
}

function roundedRect(ctx, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, Math.min(w, h) / 2));
  ctx.beginPath();
  if (r <= 0.01) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawText(ctx, tokens, node, box, color, centered) {
  const style = node.style || {};
  const size = Math.max(1, resolveNumber(tokens, style.fontSize, 16));
  const weight = /^[1-9]00$/.test(String(style.fontWeight || "")) ? String(style.fontWeight) : "400";
  let family = style.fontFamily != null ? resolveValue(tokens, style.fontFamily) : resolveValue(tokens, "$font.body");
  if (typeof family !== "string" || !family.trim()) family = "sans-serif";
  ctx.font = `${weight} ${size}px ${family}`;
  ctx.fillStyle = color;
  ctx.textBaseline = "top";
  const lines = String(node.text || "").split("\n");
  const lineHeight = size * 1.25;
  const align = centered ? "center" : style.align === "center" ? "center" : style.align === "end" ? "end" : "start";
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.x, box.y, box.w, box.h);
  ctx.clip();
  ctx.textAlign = align === "center" ? "center" : align === "end" ? "right" : "left";
  const tx = align === "center" ? box.x + box.w / 2 : align === "end" ? box.x + box.w : box.x;
  let ty = centered ? box.y + (box.h - lines.length * lineHeight) / 2 : box.y;
  for (const line of lines) {
    ctx.fillText(line, tx, ty);
    ty += lineHeight;
  }
  ctx.restore();
}

function drawNode(ctx, doc, node, layout, inheritedColor, options = {}) {
  if (node.visible === false) return;
  const box = layout.get(node.id);
  if (!box) return;
  const tokens = doc.tokens || {};
  const style = node.style || {};
  const opacity = style.opacity != null ? Math.max(0, Math.min(1, style.opacity)) : 1;
  if (opacity <= 0) return;
  const color = style.color != null ? colorFor(tokens, style.color, inheritedColor) : inheritedColor;
  const radius = resolveNumber(tokens, style.radius, 0);
  const fill =
    style.fill != null && style.fill !== "transparent" ? colorFor(tokens, style.fill, null) : null;

  ctx.save();
  ctx.globalAlpha *= opacity;

  if (fill) {
    roundedRect(ctx, box.x, box.y, box.w, box.h, radius);
    ctx.fillStyle = fill;
    ctx.fill();
  }

  if (node.type === "image") {
    let drewPicture = false;
    if (options.paintImages && node.paintLayerId) {
      const picture = renderPaintSourceCanvas(doc, node, Math.max(1, box.w), Math.max(1, box.h), {
        pixelRatio: 2,
        maxDim: 1000,
      });
      if (picture) {
        ctx.save();
        roundedRect(ctx, box.x, box.y, box.w, box.h, radius);
        ctx.clip();
        ctx.drawImage(picture, box.x, box.y, box.w, box.h);
        ctx.restore();
        drewPicture = true;
      }
    }
    if (!drewPicture && !fill) {
      ctx.save();
      ctx.globalAlpha *= 0.5;
      roundedRect(ctx, box.x, box.y, box.w, box.h, radius);
      ctx.fillStyle = colorFor(tokens, "$color.line", "#e2dacb");
      ctx.fill();
      ctx.restore();
    }
  }

  if (style.border && style.border.width > 0) {
    roundedRect(ctx, box.x, box.y, box.w, box.h, radius);
    ctx.lineWidth = Math.max(0.5, style.border.width);
    ctx.strokeStyle = colorFor(tokens, style.border.color, "#8a8378");
    ctx.stroke();
  }

  if (node.type === "text") {
    drawText(ctx, tokens, node, box, color, false);
  } else if (node.type === "button") {
    drawText(ctx, tokens, node, box, color, true);
  }

  if (Array.isArray(node.children)) {
    for (const child of node.children) drawNode(ctx, doc, child, layout, color, options);
  }
  ctx.restore();
}

/**
 * Draw one screen into a canvas of canvasWidth × canvasHeight, fitted
 * (contained) and centred. The screen's own background is not painted; the
 * painter layer and page background show through.
 */
export function drawUiScreenCanvas(ctx, doc, screen, canvasWidth, canvasHeight, options = {}) {
  if (!doc || !screen || screen.visible === false) return false;
  if (!(screen.width > 0) || !(screen.height > 0)) return false;
  const sourceDoc = paintDocFor(doc, screen.id);
  const scale = Math.min(canvasWidth / screen.width, canvasHeight / screen.height);
  if (!(scale > 0)) return false;
  const ox = (canvasWidth - screen.width * scale) / 2;
  const oy = (canvasHeight - screen.height * scale) / 2;
  const layout = layoutScreen(sourceDoc, screen);
  const nodes = (screen.nodes || []).map((node) => resolveNode(sourceDoc, node));
  const ink = colorFor(sourceDoc.tokens, "$color.ink", "#1b1a18");

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.rect(0, 0, screen.width, screen.height);
  ctx.clip();
  for (const node of nodes) drawNode(ctx, sourceDoc, node, layout, ink, options);

  // Another tab's selection, drawn read-only in the agent's Prussian blue.
  for (const remote of options.selections || []) {
    const selection = remote && remote.selection ? remote.selection : remote;
    if (!selection || !selection.nodeId) continue;
    if (selection.screenId && selection.screenId !== screen.id) continue;
    const rect = layout.get(selection.nodeId);
    if (!rect) continue;
    ctx.save();
    ctx.strokeStyle = "#4a6fa5";
    ctx.lineWidth = Math.max(1, 2 / scale);
    ctx.setLineDash([6 / scale, 4 / scale]);
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    ctx.setLineDash([]);
    ctx.fillStyle = "#4a6fa5";
    ctx.font = `600 ${Math.max(4, 12 / scale)}px sans-serif`;
    ctx.textBaseline = "bottom";
    ctx.fillText("Other tab", rect.x, rect.y - 2 / scale);
    ctx.restore();
  }
  ctx.restore();
  return true;
}

/** The visible screen an export uses: the named one, or the first visible one. */
export function chooseExportScreen(doc, screenId) {
  const screens = doc && Array.isArray(doc.screens) ? doc.screens.filter((screen) => screen.visible !== false) : [];
  if (screenId) return screens.find((screen) => screen.id === screenId) || null;
  return screens[0] || null;
}

/** Draw the chosen UI screen on a page-canvas-sized context (used by exports). */
export function drawUiPageOnCanvas(ctx, doc, options = {}) {
  if (!doc || !doc.canvas) return false;
  const screen = chooseExportScreen(doc, options.screenId);
  if (!screen) return false;
  const paintDoc = paintDocFor(doc, screen.id);
  return drawUiScreenCanvas(ctx, paintDoc, screen, paintDoc.canvas.width, paintDoc.canvas.height, options);
}

/**
 * Draw the active Screens layout onto a 2D context in document coordinates.
 * The screen is fitted (contained) in the paper so both modes show the whole
 * page; the screen's own background is not painted here — the painting is the
 * page.
 */
export function drawUiUnderlay(ctx, doc, activeScreenId, options = {}) {
  if (!doc || !doc.canvas || !Array.isArray(doc.screens) || !doc.screens.length) return;
  const screen =
    (activeScreenId && doc.screens.find((item) => item.id === activeScreenId)) || doc.screens[0];
  if (!screen || screen.visible === false) return;
  const paintDoc = paintDocFor(doc, screen.id);
  drawUiScreenCanvas(ctx, paintDoc, screen, paintDoc.canvas.width, paintDoc.canvas.height, {
    selections: options.selections,
    paintImages: false,
  });
}
