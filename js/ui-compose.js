// One page — combined exports.
//
// The page has two halves: painted layers and UI screens. The combined exports
// keep both: raster formats draw the painted layers and then the UI screen
// above them; SVG and PDF add the UI as vector nodes (text, rectangles, paths)
// and embed only painted rasters where a node uses a painted layer or the page
// painting is embedded in HTML/CSS and SwiftUI.

import { layoutScreen, resolveNode, resolveNumber, resolveValue } from "./ui-model.js";
import { paintSourceDataUrl, renderPaintSourceCanvas } from "./ui-paint-source.js";
import { renderDocument } from "./renderer.js";
import { chooseExportScreen, drawUiScreenCanvas } from "./ui-underlay.js";
import { paintDocFor } from "./page.js";

const fmt = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? String(Math.round(number * 100) / 100) : "0";
};

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(value) {
  return escapeXml(value).replace(/'/g, "&#39;");
}

function colorText(tokens, value, fallback) {
  if (value == null) return fallback;
  const resolved = resolveValue(tokens, value);
  return typeof resolved === "string" && resolved.trim() ? resolved : fallback;
}

function fitTransform(canvasW, canvasH, screen) {
  if (!(canvasW > 0) || !(canvasH > 0) || !screen || !(screen.width > 0) || !(screen.height > 0)) return null;
  const scale = Math.min(canvasW / screen.width, canvasH / screen.height);
  if (!(scale > 0)) return null;
  return {
    scale,
    ox: (canvasW - screen.width * scale) / 2,
    oy: (canvasH - screen.height * scale) / 2,
  };
}

export function uiScreenTransform(doc, screen) {
  if (!doc || !doc.canvas) return null;
  return fitTransform(doc.canvas.width, doc.canvas.height, screen);
}

/**
 * The painted layers alone as a base64 PNG (transparent background), for
 * embedding in HTML/CSS and SwiftUI behind the UI screen.
 */
export function paintLayersBase64(doc, options = {}) {
  if (!doc || !doc.canvas || !Array.isArray(doc.layers)) return null;
  if (!Array.isArray(doc.strokes) || !Array.isArray(doc.images)) return null;
  if (!doc.strokes.length && !doc.images.length) return null;
  if (typeof document === "undefined") return null;
  const maxDim = Math.max(128, options.maxDim || 1200);
  const scale = Math.min(1, maxDim / Math.max(doc.canvas.width, doc.canvas.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(doc.canvas.width * scale));
  canvas.height = Math.max(1, Math.round(doc.canvas.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  renderDocument(
    doc,
    ctx,
    { s: canvas.width / doc.canvas.width, ox: 0, oy: 0 },
    { background: false, skipClipped: true },
  );
  try {
    return canvas.toDataURL("image/png").split(",")[1] || null;
  } catch (error) {
    return null;
  }
}

/**
 * One screen as a PNG canvas in its own pixels: the screen background fills the
 * bitmap, the screen's paint page is fitted behind it and the vector UI is
 * drawn above, at 2× the screen size by default. Hidden screens return null.
 */
export function renderScreenPNGCanvas(doc, screen, options = {}) {
  if (!doc || !screen || screen.visible === false) return null;
  if (typeof document === "undefined") return null;
  if (!(screen.width > 0) || !(screen.height > 0)) return null;
  const scale = options.scale && options.scale > 0 ? options.scale : 2;
  const paintDoc = paintDocFor(doc, screen.id);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(screen.width * scale));
  canvas.height = Math.max(1, Math.round(screen.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";

  const background = colorText(paintDoc.tokens || {}, screen.background, "#ffffff");
  if (background.toLowerCase() !== "transparent") {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  const paintWidth = paintDoc.canvas.width;
  const paintHeight = paintDoc.canvas.height;
  const fit = Math.min(canvas.width / paintWidth, canvas.height / paintHeight);
  if (fit > 0) {
    const ox = (canvas.width - paintWidth * fit) / 2;
    const oy = (canvas.height - paintHeight * fit) / 2;
    renderDocument(paintDoc, ctx, { s: fit, ox, oy }, { background: false });
  }

  ctx.save();
  ctx.setTransform(canvas.width / screen.width, 0, 0, canvas.height / screen.height, 0, 0);
  drawUiScreenCanvas(ctx, paintDoc, screen, screen.width, screen.height, { paintImages: true });
  ctx.restore();
  return canvas;
}

/* ------------------------------------------------------------------- SVG */

function svgText(node, box, color, tokens, centered, ctx) {
  const style = node.style || {};
  const size = Math.max(1, resolveNumber(tokens, style.fontSize, 16));
  const weight = /^[1-9]00$/.test(String(style.fontWeight || "")) ? String(style.fontWeight) : "400";
  const resolvedFamily =
    style.fontFamily != null ? resolveValue(tokens, style.fontFamily) : resolveValue(tokens, "$font.body");
  const family = typeof resolvedFamily === "string" && resolvedFamily.trim() ? resolvedFamily : "sans-serif";
  const align = centered ? "center" : style.align === "center" ? "center" : style.align === "end" ? "end" : "start";
  const lines = String(node.text || "").split("\n");
  const lineHeight = size * 1.25;
  const total = lines.length * lineHeight;
  const startY = centered ? box.y + (box.h - total) / 2 : box.y;
  const x = align === "center" ? box.x + box.w / 2 : align === "end" ? box.x + box.w : box.x;
  const anchor = align === "center" ? "middle" : align === "end" ? "end" : "start";
  const tspans = lines
    .map(
      (line, index) =>
        `<tspan x="${fmt(x)}" y="${fmt(startY + index * lineHeight + size * 0.8)}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  const clipId = `ui-text-${ctx.next++}`;
  ctx.defs.push(
    `<clipPath id="${clipId}"><rect x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.w)}" height="${fmt(box.h)}"/></clipPath>`,
  );
  return (
    `<g clip-path="url(#${clipId})"><text font-family="${escapeAttr(family)}" font-size="${fmt(size)}" ` +
    `font-weight="${weight}" fill="${escapeAttr(color)}" text-anchor="${anchor}">${tspans}</text></g>`
  );
}

function svgNode(node, ctx, inheritedColor) {
  if (node.visible === false) return "";
  const box = ctx.layout.get(node.id);
  if (!box) return "";
  const tokens = ctx.tokens;
  const style = node.style || {};
  const opacity = style.opacity != null ? Math.max(0, Math.min(1, style.opacity)) : 1;
  if (opacity <= 0) return "";
  const color = style.color != null ? colorText(tokens, style.color, inheritedColor) : inheritedColor;
  const fill =
    style.fill != null && style.fill !== "transparent" ? colorText(tokens, style.fill, null) : null;
  const radius = Math.max(
    0,
    Math.min(resolveNumber(tokens, style.radius, 0), Math.min(box.w, box.h) / 2),
  );
  const rx = radius > 0 ? ` rx="${fmt(radius)}" ry="${fmt(radius)}"` : "";
  const parts = [];

  if (fill) {
    parts.push(
      `<rect x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.w)}" height="${fmt(box.h)}"${rx} fill="${escapeAttr(fill)}"/>`,
    );
  }

  if (node.type === "image") {
    let href = null;
    let aspect = "none";
    if (node.paintLayerId) {
      const data = paintSourceDataUrl(ctx.doc, node, box.w, box.h, { pixelRatio: 2 });
      if (data) href = data;
    } else if (node.src) {
      href = node.src;
      aspect = style.fit === "contain" ? "xMidYMid meet" : style.fit === "fill" ? "none" : "xMidYMid slice";
    }
    if (href) {
      let clip = "";
      if (radius > 0) {
        const clipId = `ui-img-${ctx.next++}`;
        ctx.defs.push(
          `<clipPath id="${clipId}"><rect x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.w)}" height="${fmt(box.h)}"${rx}/></clipPath>`,
        );
        clip = ` clip-path="url(#${clipId})"`;
      }
      parts.push(
        `<image x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.w)}" height="${fmt(box.h)}" ` +
          `preserveAspectRatio="${aspect}" xlink:href="${escapeAttr(href)}" href="${escapeAttr(href)}"${clip}/>`,
      );
    } else {
      const line = colorText(tokens, "$color.line", "#e2dacb");
      parts.push(
        `<rect x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.w)}" height="${fmt(box.h)}"${rx} fill="${escapeAttr(line)}" fill-opacity="0.5"/>`,
      );
    }
  } else {
    if (style.border && style.border.width > 0) {
      parts.push(
        `<rect x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.w)}" height="${fmt(box.h)}"${rx} fill="none" ` +
          `stroke="${escapeAttr(colorText(tokens, style.border.color, "#8a8378"))}" stroke-width="${fmt(style.border.width)}"/>`,
      );
    }
    if (node.type === "text") parts.push(svgText(node, box, color, tokens, false, ctx));
    else if (node.type === "button") parts.push(svgText(node, box, color, tokens, true, ctx));
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        const out = svgNode(child, ctx, color);
        if (out) parts.push(out);
      }
    }
  }

  const joined = parts.join("");
  if (!joined) return "";
  return opacity < 1 ? `<g opacity="${fmt(opacity)}">${joined}</g>` : joined;
}

/** The chosen UI screen as an SVG group in page-canvas coordinates. */
export function svgUiOverlay(doc, options = {}) {
  if (!doc || !doc.canvas || !Array.isArray(doc.screens)) return "";
  const screen = chooseExportScreen(doc, options.screenId);
  if (!screen) return "";
  const transform = uiScreenTransform(doc, screen);
  if (!transform) return "";
  const tokens = doc.tokens || {};
  const layout = layoutScreen(doc, screen);
  const nodes = (screen.nodes || []).map((node) => resolveNode(doc, node));
  const ctx = { doc, tokens, layout, defs: [], next: 1 };
  const ink = colorText(tokens, "$color.ink", "#1b1a18");
  const parts = nodes.map((node) => svgNode(node, ctx, ink)).join("");
  if (!parts) return "";
  const defs = [
    `<clipPath id="ui-screen-clip"><rect x="0" y="0" width="${fmt(screen.width)}" height="${fmt(screen.height)}"/></clipPath>`,
    ...ctx.defs,
  ].join("");
  return (
    `<g class="ui-overlay" transform="translate(${fmt(transform.ox)} ${fmt(transform.oy)}) scale(${fmt(transform.scale)})">` +
    `<defs>${defs}</defs><g clip-path="url(#ui-screen-clip)">${parts}</g></g>`
  );
}

/* ------------------------------------------------------------------- PDF */

let colorProbe = null;

function parseColorString(text, fallback) {
  const value = String(text || "").trim();
  if (value.startsWith("#")) {
    const hex = value.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const expanded = hex
        .slice(0, 3)
        .split("")
        .map((character) => character + character)
        .join("");
      return [
        parseInt(expanded.slice(0, 2), 16) / 255,
        parseInt(expanded.slice(2, 4), 16) / 255,
        parseInt(expanded.slice(4, 6), 16) / 255,
      ];
    }
    if (hex.length >= 6) {
      return [
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
      ];
    }
  }
  const match = value.match(/rgba?\(([^)]+)\)/i);
  if (match) {
    const parts = match[1].split(",").map((part) => Number.parseFloat(part));
    if (parts.length >= 3) return [(parts[0] || 0) / 255, (parts[1] || 0) / 255, (parts[2] || 0) / 255];
  }
  if (value === "white") return [1, 1, 1];
  if (value === "black") return [0, 0, 0];
  return fallback || [0, 0, 0];
}

function rgbOf(tokens, value, fallback) {
  const resolved = resolveValue(tokens, value);
  const text = typeof resolved === "string" && resolved.trim() ? resolved : fallback || "#000000";
  if (typeof document !== "undefined") {
    try {
      if (!colorProbe) {
        colorProbe = document.createElement("canvas");
        colorProbe.width = 1;
        colorProbe.height = 1;
      }
      const ctx = colorProbe.getContext("2d");
      ctx.fillStyle = "#010203";
      ctx.fillStyle = text;
      return parseColorString(ctx.fillStyle, [0, 0, 0]);
    } catch (error) {
      // Fall through to parsing.
    }
  }
  return parseColorString(text, [0, 0, 0]);
}

function escapePdfText(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function pdfRoundedPath(lines, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (r <= 0.2) {
    lines.push(`${fmt(x)} ${fmt(y)} ${fmt(w)} ${fmt(h)} re`);
    return;
  }
  const c = r * 0.5522847498;
  lines.push(`${fmt(x + r)} ${fmt(y)} m`);
  lines.push(`${fmt(x + w - r)} ${fmt(y)} l`);
  lines.push(
    `${fmt(x + w - r + c)} ${fmt(y)} ${fmt(x + w)} ${fmt(y + r - c)} ${fmt(x + w)} ${fmt(y + r)} c`,
  );
  lines.push(`${fmt(x + w)} ${fmt(y + h - r)} l`);
  lines.push(
    `${fmt(x + w)} ${fmt(y + h - r + c)} ${fmt(x + w - r + c)} ${fmt(y + h)} ${fmt(x + w - r)} ${fmt(y + h)} c`,
  );
  lines.push(`${fmt(x + r)} ${fmt(y + h)} l`);
  lines.push(`${fmt(x + r - c)} ${fmt(y + h)} ${fmt(x)} ${fmt(y + h - r + c)} ${fmt(x)} ${fmt(y + h - r)} c`);
  lines.push(`${fmt(x)} ${fmt(y + r)} l`);
  lines.push(`${fmt(x)} ${fmt(y + r - c)} ${fmt(x + r - c)} ${fmt(y)} ${fmt(x + r)} ${fmt(y)} c`);
  lines.push("h");
}

function pdfText(node, box, color, tokens, centered, ctx) {
  const style = node.style || {};
  const size = Math.max(1, resolveNumber(tokens, style.fontSize, 16));
  const weight = /^[1-9]00$/.test(String(style.fontWeight || "")) ? Number.parseInt(style.fontWeight, 10) : 400;
  const resolvedFamily = String(
    style.fontFamily != null ? resolveValue(tokens, style.fontFamily) : resolveValue(tokens, "$font.body") || "",
  ).toLowerCase();
  const heading =
    resolvedFamily.includes("new york") || resolvedFamily.includes("georgia") || resolvedFamily.includes("times");
  const font = heading ? (weight >= 600 ? "F4" : "F3") : weight >= 600 ? "F2" : "F1";
  const lines = String(node.text || "").split("\n");
  const lineHeight = size * 1.25;
  const align = centered ? "center" : style.align === "center" ? "center" : style.align === "end" ? "end" : "start";
  const top = centered ? box.y + (box.h - lines.length * lineHeight) / 2 : box.y;
  const rgb = rgbOf(tokens, color, "#1b1a18");
  const sizePdf = size * ctx.unit;
  ctx.lines.push("q");
  ctx.lines.push(
    `${fmt(ctx.toX(box.x))} ${fmt(ctx.toY(box.y + box.h))} ${fmt(box.w * ctx.unit)} ${fmt(box.h * ctx.unit)} re W n`,
  );
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;
    const y = ctx.toY(top + index * lineHeight + size * 0.8);
    let x = ctx.toX(align === "center" ? box.x + box.w / 2 : align === "end" ? box.x + box.w : box.x);
    const approximate = line.length * sizePdf * 0.52;
    if (align === "center") x -= approximate / 2;
    else if (align === "end") x -= approximate;
    ctx.lines.push(
      `BT /${font} ${fmt(sizePdf)} Tf ${fmt(rgb[0])} ${fmt(rgb[1])} ${fmt(rgb[2])} rg 1 0 0 1 ${fmt(x)} ${fmt(y)} Tm (${escapePdfText(line)}) Tj ET`,
    );
  }
  ctx.lines.push("Q");
}

function pdfNode(node, ctx, inheritedColor) {
  if (node.visible === false) return;
  const box = ctx.layout.get(node.id);
  if (!box) return;
  const tokens = ctx.tokens;
  const style = node.style || {};
  const opacity = style.opacity != null ? Math.max(0, Math.min(1, style.opacity)) : 1;
  if (opacity <= 0) return;
  const color = style.color != null ? colorText(tokens, style.color, inheritedColor) : inheritedColor;
  const fillRaw =
    style.fill != null && style.fill !== "transparent" ? colorText(tokens, style.fill, null) : null;
  const radius = Math.max(0, resolveNumber(tokens, style.radius, 0));
  const x = ctx.toX(box.x);
  const y = ctx.toY(box.y + box.h);
  const w = box.w * ctx.unit;
  const h = box.h * ctx.unit;
  const r = Math.min(radius * ctx.unit, w / 2, h / 2);

  ctx.lines.push("q");
  if (opacity < 1 && typeof ctx.stateFor === "function") {
    const state = ctx.stateFor(opacity);
    if (state) ctx.lines.push(`/${state} gs`);
  }

  if (fillRaw) {
    const rgb = rgbOf(tokens, fillRaw, "#ffffff");
    ctx.lines.push(`${fmt(rgb[0])} ${fmt(rgb[1])} ${fmt(rgb[2])} rg`);
    pdfRoundedPath(ctx.lines, x, y, w, h, r);
    ctx.lines.push("f");
  }

  if (node.type === "image") {
    let drew = false;
    if (node.paintLayerId && typeof ctx.addImage === "function") {
      const canvas = renderPaintSourceCanvas(ctx.doc, node, Math.max(1, box.w), Math.max(1, box.h), {
        pixelRatio: 2,
        maxDim: 1000,
      });
      if (canvas) {
        const picture = ctx.addImage(canvas);
        if (picture) {
          ctx.lines.push(`q ${fmt(w)} 0 0 ${fmt(h)} ${fmt(x)} ${fmt(y)} cm /${picture.name} Do Q`);
          drew = true;
        }
      }
    }
    if (!drew && !fillRaw) {
      const line = rgbOf(tokens, "$color.line", "#e2dacb");
      ctx.lines.push(`${fmt(line[0])} ${fmt(line[1])} ${fmt(line[2])} rg`);
      pdfRoundedPath(ctx.lines, x, y, w, h, r);
      ctx.lines.push("f");
    }
  } else {
    if (style.border && style.border.width > 0) {
      const border = rgbOf(tokens, style.border.color, "#8a8378");
      ctx.lines.push(
        `${fmt(border[0])} ${fmt(border[1])} ${fmt(border[2])} RG ${fmt(style.border.width * ctx.unit)} w`,
      );
      pdfRoundedPath(ctx.lines, x, y, w, h, r);
      ctx.lines.push("S");
    }
    if (node.type === "text") pdfText(node, box, color, tokens, false, ctx);
    else if (node.type === "button") pdfText(node, box, color, tokens, true, ctx);
    if (Array.isArray(node.children)) {
      for (const child of node.children) pdfNode(child, ctx, color);
    }
  }
  ctx.lines.push("Q");
}

/**
 * Content-stream lines for the chosen UI screen above the painted layers in
 * the PDF page. options: { screenId, factor, left, bottom, addImage, stateFor,
 * canvasWidth, canvasHeight }. canvasWidth/canvasHeight override the fitted
 * page size (the Screens PDF uses the screen's own size).
 */
export function pdfUiOverlay(doc, options = {}) {
  if (!doc || !doc.canvas || !Array.isArray(doc.screens)) return [];
  const screen = chooseExportScreen(doc, options.screenId);
  if (!screen) return [];
  const canvasWidth = options.canvasWidth > 0 ? options.canvasWidth : doc.canvas.width;
  const canvasHeight = options.canvasHeight > 0 ? options.canvasHeight : doc.canvas.height;
  const transform = fitTransform(canvasWidth, canvasHeight, screen);
  if (!transform) return [];
  const canvasH = canvasHeight;
  const factor = options.factor;
  const left = options.left;
  const bottom = options.bottom;
  const scale = transform.scale;
  const ox = transform.ox;
  const oy = transform.oy;
  const unit = scale * factor;
  const ctx = {
    doc,
    tokens: doc.tokens || {},
    layout: layoutScreen(doc, screen),
    lines: [],
    unit,
    addImage: options.addImage,
    stateFor: options.stateFor,
    toX: (sx) => left + (ox + sx * scale) * factor,
    toY: (sy) => bottom + (canvasH - (oy + sy * scale)) * factor,
  };
  const clipX = left + ox * factor;
  const clipY = bottom + (canvasH - (oy + screen.height * scale)) * factor;
  ctx.lines.push("q");
  ctx.lines.push(
    `${fmt(clipX)} ${fmt(clipY)} ${fmt(screen.width * unit)} ${fmt(screen.height * unit)} re W n`,
  );
  const ink = colorText(ctx.tokens, "$color.ink", "#1b1a18");
  const nodes = (screen.nodes || []).map((node) => resolveNode(doc, node));
  for (const node of nodes) pdfNode(node, ctx, ink);
  ctx.lines.push("Q");
  return ctx.lines;
}
