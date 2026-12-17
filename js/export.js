// Paint — leaving the app.
//
// Five formats, one source of truth:
//   PNG / JPEG  a render of the document at 1×, 2× or 3×
//   SVG         one <path> per stroke, so it stays sharp and stays editable
//   PDF         a vector page, a path per stroke, images embedded beside them
//   .paint      the document itself, reopenable stroke for stroke
//
// Layers that hold an eraser are flattened to a picture in SVG and PDF, because
// an eraser erases pixels and a path cannot say what it removed.

import { BLENDS } from "./document.js";
import { ensureImages, getLoadedImage, itemsOfLayer, pressureScale, renderDocument, renderLayerToCanvas, renderToCanvas } from "./renderer.js";
import { layoutScreen, lockedUiRects, resolveValue } from "./ui-model.js";
import { chooseExportScreen, drawUiPageOnCanvas } from "./ui-underlay.js";
import { pdfUiOverlay, svgUiOverlay } from "./ui-compose.js";
import { paintDocFor } from "./page.js";

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const fmt = (value) => String(Math.round(value * 100) / 100);

const FORMATS = {
  png: { extension: "png", mime: "image/png" },
  jpeg: { extension: "jpg", mime: "image/jpeg" },
  print: { extension: "png", mime: "image/png" },
  svg: { extension: "svg", mime: "image/svg+xml" },
  pdf: { extension: "pdf", mime: "application/pdf" },
  paint: { extension: "paint", mime: "application/json" },
};

export const EXPORT_FORMATS = Object.keys(FORMATS);

/* ---------------------------------------------------------------- helpers */

/** Resolve the paint page used by the exported screen, if the page has several. */
function paintForExport(doc, screenId) {
  if (!doc || doc.format !== "page") return { doc, screenId: screenId || null };
  const screen = chooseExportScreen(doc, screenId);
  if (!screen) return { doc, screenId: screenId || null };
  return { doc: paintDocFor(doc, screen.id), screenId: screen.id };
}

function meanPressure(points) {
  if (!points.length) return 0.65;
  let total = 0;
  for (const point of points) total += Number.isFinite(point.p) ? point.p : 0.65;
  return total / points.length;
}

function exportWidth(stroke) {
  const pressure = pressureScale(meanPressure(stroke.points), stroke.pressure ?? 1);
  if (stroke.tool === "marker" || stroke.tool === "airbrush" || stroke.tool === "watercolor" || stroke.tool === "eraser") {
    return stroke.width;
  }
  if (stroke.tool === "pencil") return stroke.width * 0.7 * (0.55 + 0.45 * pressure);
  if (stroke.tool === "chalk") return stroke.width * 0.9 * pressure;
  return stroke.width * pressure;
}

function exportAlpha(stroke) {
  if (stroke.tool === "watercolor") return stroke.opacity * 0.55;
  if (stroke.tool === "chalk") return stroke.opacity * 0.8;
  if (stroke.tool === "marker") return stroke.opacity * 0.62;
  if (stroke.tool === "pencil") return stroke.opacity * 0.9;
  if (stroke.tool === "airbrush") return stroke.opacity * 0.85;
  return stroke.opacity;
}

function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function flattenScale(doc, maxPixels) {
  const area = doc.canvas.width * doc.canvas.height;
  return clamp(Math.sqrt(maxPixels / area), 0.4, 2);
}

function toBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== "function") {
      try {
        const data = canvas.toDataURL(type, quality);
        const base64 = data.split(",")[1] || "";
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        resolve(new Blob([bytes], { type }));
      } catch (error) {
        reject(error);
      }
      return;
    }
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("The browser could not encode this picture."));
      },
      type,
      quality,
    );
  });
}

let colorProbe = null;
function parseColor(color) {
  if (!colorProbe) {
    colorProbe = document.createElement("canvas");
    colorProbe.width = 1;
    colorProbe.height = 1;
  }
  const ctx = colorProbe.getContext("2d");
  ctx.fillStyle = "#010203";
  ctx.fillStyle = color;
  const value = ctx.fillStyle;
  if (value.startsWith("#")) {
    return [
      parseInt(value.slice(1, 3), 16) / 255,
      parseInt(value.slice(3, 5), 16) / 255,
      parseInt(value.slice(5, 7), 16) / 255,
      value.length === 9 ? parseInt(value.slice(7, 9), 16) / 255 : 1,
    ];
  }
  const match = value.match(/rgba?\(([^)]+)\)/);
  if (match) {
    const parts = match[1].split(",").map((part) => Number.parseFloat(part));
    return [
      (parts[0] || 0) / 255,
      (parts[1] || 0) / 255,
      (parts[2] || 0) / 255,
      Number.isFinite(parts[3]) ? parts[3] : 1,
    ];
  }
  return [0, 0, 0, 1];
}

/* ------------------------------------------------------------------- PNG */

export async function exportPNG(doc, options = {}) {
  const resolved = paintForExport(doc, options.screenId);
  doc = resolved.doc;
  await ensureImages(doc);
  const { canvas, scale } = renderToCanvas(doc, options.scale || 2);
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  drawUiPageOnCanvas(ctx, doc, { screenId: resolved.screenId, paintImages: true });
  ctx.restore();
  const blob = await toBlob(canvas, "image/png");
  return { blob, width: canvas.width, height: canvas.height, extension: "png", mime: "image/png" };
}

export async function exportJPEG(doc, options = {}) {
  const resolved = paintForExport(doc, options.screenId);
  doc = resolved.doc;
  await ensureImages(doc);
  const { canvas, scale } = renderToCanvas(doc, options.scale || 2);
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  drawUiPageOnCanvas(ctx, doc, { screenId: resolved.screenId, paintImages: true });
  ctx.restore();
  const blob = await toBlob(canvas, "image/jpeg", clamp(options.quality ?? 0.92, 0.3, 1));
  return { blob, width: canvas.width, height: canvas.height, extension: "jpg", mime: "image/jpeg" };
}

/* ----------------------------------------------------------------- print */

const PAGES = {
  a4: { name: "A4", width: 210, height: 297 },
  a5: { name: "A5", width: 148, height: 210 },
  letter: { name: "Letter", width: 215.9, height: 279.4 },
};

export const PAGE_SIZES = ["a4", "a5", "letter"];

/** A print: the paper on a white 300 dpi page, A4 by default. */
export async function exportPrint(doc, options = {}) {
  const resolved = paintForExport(doc, options.screenId);
  doc = resolved.doc;
  await ensureImages(doc);
  const page = PAGES[options.page] || PAGES.a4;
  const dpi = clamp(options.dpi ?? 300, 72, 600);
  let width = Math.round((page.width / 25.4) * dpi);
  let height = Math.round((page.height / 25.4) * dpi);
  const maxPixels = 16e6;
  if (width * height > maxPixels) {
    const scale = Math.sqrt(maxPixels / (width * height));
    width = Math.floor(width * scale);
    height = Math.floor(height * scale);
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  const margin = 0.06;
  const fit = Math.min(
    (width * (1 - margin * 2)) / doc.canvas.width,
    (height * (1 - margin * 2)) / doc.canvas.height,
  );
  const ox = (width - doc.canvas.width * fit) / 2;
  const oy = (height - doc.canvas.height * fit) / 2;
  renderDocument(doc, ctx, { s: fit, ox, oy }, { clear: false });
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.translate(ox, oy);
  ctx.scale(fit, fit);
  drawUiPageOnCanvas(ctx, doc, { screenId: resolved.screenId, paintImages: true });
  ctx.restore();

  const blob = await toBlob(canvas, "image/png");
  return { blob, width, height, extension: "png", mime: "image/png", page: page.name };
}

/* ------------------------------------------------------------------- SVG */

function pathData(points, closed) {
  const n = points.length;
  if (!n) return "";
  if (n === 1) return `M ${fmt(points[0].x)} ${fmt(points[0].y)} l 0.01 0`;
  let d = `M ${fmt(points[0].x)} ${fmt(points[0].y)}`;
  if (n === 2) {
    d += ` L ${fmt(points[1].x)} ${fmt(points[1].y)}`;
  } else {
    for (let i = 1; i < n - 1; i += 1) {
      const end = midpoint(points[i], points[i + 1]);
      d += ` Q ${fmt(points[i].x)} ${fmt(points[i].y)} ${fmt(end.x)} ${fmt(end.y)}`;
    }
    d += ` L ${fmt(points[n - 1].x)} ${fmt(points[n - 1].y)}`;
  }
  if (closed) d += " Z";
  return d;
}

function strokeToSvg(stroke, filters) {
  const points = stroke.points;
  if (points.length === 1) {
    const radius = Math.max(0.4, exportWidth(stroke) / 2);
    return `<circle cx="${fmt(points[0].x)}" cy="${fmt(points[0].y)}" r="${fmt(radius)}" fill="${escapeXml(stroke.color)}" fill-opacity="${fmt(exportAlpha(stroke))}"/>`;
  }
  const width = exportWidth(stroke);
  const alpha = exportAlpha(stroke);
  if (width <= 0.05 && stroke.fill) {
    return `<path d="${pathData(points, true)}" fill="${escapeXml(stroke.fill)}" fill-opacity="${fmt(stroke.opacity)}"/>`;
  }
  let filter = "";
  if (stroke.tool === "airbrush" || stroke.tool === "watercolor") {
    const bucket = Math.max(4, Math.round(width / 4) * 4);
    if (!filters.has(bucket)) {
      filters.set(bucket, `soft-${bucket}`);
    }
    filter = ` filter="url(#${filters.get(bucket)})"`;
  }
  const fill = stroke.fill
    ? ` fill="${escapeXml(stroke.fill)}" fill-opacity="${fmt(stroke.opacity)}"`
    : ` fill="none"`;
  return `<path d="${pathData(points, stroke.closed)}"${fill} stroke="${escapeXml(stroke.color)}" stroke-width="${fmt(Math.max(0.3, width))}" stroke-opacity="${fmt(alpha)}" stroke-linecap="round" stroke-linejoin="round"${filter}/>`;
}

export async function exportSVG(doc, options = {}) {
  const resolved = paintForExport(doc, options.screenId);
  doc = resolved.doc;
  await ensureImages(doc);
  const width = doc.canvas.width;
  const height = doc.canvas.height;
  const filters = new Map();
  const layers = [];

  for (const layer of doc.layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const items = itemsOfLayer(doc, layer.id);
    if (!items.length) continue;

    const style =
      layer.opacity < 1 || layer.blend !== "normal"
        ? ` style="opacity:${fmt(layer.opacity)}${
            // A remote op can write any string into a layer's blend, so only a
            // known blend name may reach the style attribute: an unknown value
            // is dropped rather than written through, where a `;` would let it
            // add its own declarations to the exported file.
            BLENDS.includes(layer.blend) && layer.blend !== "normal"
              ? `;mix-blend-mode:${escapeXml(layer.blend)}`
              : ""
          }"`
        : "";
    const flatten = items.some((item) => item.kind !== "image" && item.tool === "eraser");

    if (flatten) {
      const canvas = renderLayerToCanvas(doc, layer, flattenScale(doc, 8e6));
      const data = canvas.toDataURL("image/png");
      layers.push(
        `<g${style}><image x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="none" xlink:href="${escapeXml(data)}"/></g>`,
      );
      continue;
    }

    const parts = [`<g${style}>`];
    for (const item of items) {
      if (item.kind === "image") {
        const rect = item.rect;
        parts.push(
          `<image x="${fmt(rect.x)}" y="${fmt(rect.y)}" width="${fmt(rect.w)}" height="${fmt(rect.h)}" xlink:href="${escapeXml(item.png)}"/>`,
        );
      } else {
        parts.push(strokeToSvg(item, filters));
      }
    }
    parts.push("</g>");
    layers.push(parts.join("\n"));
  }

  const defs = [...filters.values()]
    .map(
      (id) =>
        `<filter id="${id}" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="${fmt(Number(id.split("-")[1]) * 0.16)}"/></filter>`,
    )
    .join("");
  const lockRects = lockedUiRects(doc);
  const lockMask = lockRects.length
    ? `<mask id="ui-lock-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">` +
      `<rect width="${width}" height="${height}" fill="white"/>` +
      lockRects
        .map(
          (rect) =>
            `<rect x="${fmt(rect.x)}" y="${fmt(rect.y)}" width="${fmt(rect.w)}" height="${fmt(rect.h)}" fill="black"/>`,
        )
        .join("") +
      "</mask>"
    : "";
  const layerBody = lockRects.length
    ? [`<g mask="url(#ui-lock-mask)">`, ...layers, "</g>"].join("\n")
    : layers.join("\n");
  const uiOverlay = svgUiOverlay(doc, { screenId: resolved.screenId });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<title>${escapeXml(doc.name || "Untitled")}</title>`,
    defs || lockMask ? `<defs>${defs}${lockMask}</defs>` : "",
    `<rect width="${width}" height="${height}" fill="${escapeXml(doc.canvas.background)}"/>`,
    layerBody,
    uiOverlay,
    "</svg>",
    "",
  ]
    .filter(Boolean)
    .join("\n");
}

/* ------------------------------------------------------------------- PDF */

async function deflateBytes(bytes) {
  if (typeof CompressionStream !== "function") return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
    const buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  } catch (error) {
    return null;
  }
}

function pdfBlend(blend) {
  const names = {
    normal: "Normal",
    multiply: "Multiply",
    screen: "Screen",
    overlay: "Overlay",
    darken: "Darken",
    lighten: "Lighten",
    "color-dodge": "ColorDodge",
    "color-burn": "ColorBurn",
    "hard-light": "HardLight",
    "soft-light": "SoftLight",
    difference: "Difference",
    exclusion: "Exclusion",
    hue: "Hue",
    saturation: "Saturation",
    color: "Color",
    luminosity: "Luminosity",
  };
  return names[blend] || "Normal";
}

function imageCanvasFor(item) {
  const img = getLoadedImage(item.png);
  if (!img) return null;
  const naturalWidth = img.naturalWidth || 1024;
  const naturalHeight = img.naturalHeight || 1024;
  const scale = Math.min(1, 1600 / Math.max(naturalWidth, naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function imageBytes(canvas) {
  const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
  const count = canvas.width * canvas.height;
  const rgb = new Uint8Array(count * 3);
  const alpha = new Uint8Array(count);
  let hasAlpha = false;
  for (let i = 0, p = 0, q = 0; i < count; i += 1, p += 4, q += 3) {
    rgb[q] = data[p];
    rgb[q + 1] = data[p + 1];
    rgb[q + 2] = data[p + 2];
    alpha[i] = data[p + 3];
    if (data[p + 3] < 250) hasAlpha = true;
  }
  return { width: canvas.width, height: canvas.height, rgb, alpha, hasAlpha };
}

function createPdfStreams() {
  const states = new Map();
  const images = [];
  const stateFor = (opacity, blend) => {
    const rounded = Math.round(clamp(opacity, 0, 1) * 100) / 100;
    const mode = blend || "normal";
    if (rounded >= 1 && mode === "normal") return null;
    const key = `${rounded}|${mode}`;
    let state = states.get(key);
    if (!state) {
      state = { key, opacity: rounded, blend: mode, name: `GS${states.size + 1}` };
      states.set(key, state);
    }
    return state;
  };
  const addImage = (canvas) => {
    if (!canvas) return null;
    const record = { name: `Im${images.length + 1}`, ...imageBytes(canvas) };
    images.push(record);
    return record;
  };
  return { states, images, stateFor, addImage };
}

/** Per-page resource tracking: only the states and images a page uses. */
function pageResources(streams) {
  const usedStates = new Set();
  const usedImages = new Set();
  return {
    usedStates,
    usedImages,
    stateFor(opacity, blend) {
      const state = streams.stateFor(opacity, blend);
      if (state) usedStates.add(state);
      return state ? state.name : null;
    },
    addImage(canvas) {
      const image = streams.addImage(canvas);
      if (image) usedImages.add(image);
      return image;
    },
  };
}

/** Append one screen's painted layers to a PDF content stream. */
function appendPaintLayers(content, doc, resources, geometry, options = {}) {
  const { pageHeight, factor, left, bottom } = geometry;
  const toX = (x) => left + x * factor;
  const toY = (y) => pageHeight - bottom - y * factor;
  const drawWidth = doc.canvas.width * factor;
  const drawHeight = doc.canvas.height * factor;

  const pdfPath = (points, closed) => {
    const n = points.length;
    const at = (point) => `${fmt(toX(point.x))} ${fmt(toY(point.y))}`;
    if (!n) return "";
    if (n === 1) return `${at(points[0])} m ${fmt(toX(points[0].x) + 0.2)} ${fmt(toY(points[0].y))} l`;
    let out = `${at(points[0])} m`;
    if (n === 2) {
      out += ` ${at(points[1])} l`;
    } else {
      let start = points[0];
      for (let i = 1; i < n - 1; i += 1) {
        const control = points[i];
        const end = midpoint(points[i], points[i + 1]);
        const c1 = {
          x: start.x + (control.x - start.x) * (2 / 3),
          y: start.y + (control.y - start.y) * (2 / 3),
        };
        const c2 = {
          x: end.x + (control.x - end.x) * (2 / 3),
          y: end.y + (control.y - end.y) * (2 / 3),
        };
        out += ` ${fmt(toX(c1.x))} ${fmt(toY(c1.y))} ${fmt(toX(c2.x))} ${fmt(toY(c2.y))} ${fmt(toX(end.x))} ${fmt(toY(end.y))} c`;
        start = end;
      }
      out += ` ${at(points[n - 1])} l`;
    }
    if (closed) out += " h";
    return out;
  };

  if (options.background) {
    const background = options.background;
    content.push(`${fmt(background[0])} ${fmt(background[1])} ${fmt(background[2])} rg`);
    content.push(`${fmt(left)} ${fmt(bottom)} ${fmt(drawWidth)} ${fmt(drawHeight)} re f`);
  }

  const lockRects = lockedUiRects(doc);
  if (lockRects.length) {
    // Even-odd clip: the page minus the areas under locked UI frames.
    const clipParts = [`${fmt(left)} ${fmt(bottom)} ${fmt(drawWidth)} ${fmt(drawHeight)} re`];
    for (const rect of lockRects) {
      clipParts.push(
        `${fmt(toX(rect.x))} ${fmt(toY(rect.y + rect.h))} ${fmt(rect.w * factor)} ${fmt(rect.h * factor)} re`,
      );
    }
    content.push("q");
    content.push(`${clipParts.join(" ")} W* n`);
  }

  for (const layer of doc.layers) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const items = itemsOfLayer(doc, layer.id);
    if (!items.length) continue;
    const flatten = items.some((item) => item.kind !== "image" && item.tool === "eraser");
    const layerState = resources.stateFor(layer.opacity, layer.blend);

    content.push("q");
    if (layerState) content.push(`/${layerState} gs`);

    if (flatten) {
      const picture = resources.addImage(renderLayerToCanvas(doc, layer, flattenScale(doc, 4e6)));
      if (picture) {
        content.push(`q ${fmt(drawWidth)} 0 0 ${fmt(drawHeight)} ${fmt(left)} ${fmt(bottom)} cm /${picture.name} Do Q`);
      }
    } else {
      for (const item of items) {
        if (item.kind === "image") {
          const picture = resources.addImage(imageCanvasFor(item));
          if (!picture) continue;
          const rect = item.rect;
          const x = toX(rect.x);
          const y = toY(rect.y + rect.h);
          content.push(
            `q ${fmt(rect.w * factor)} 0 0 ${fmt(rect.h * factor)} ${fmt(x)} ${fmt(y)} cm /${picture.name} Do Q`,
          );
          continue;
        }
        const stroke = item;
        const alpha = exportAlpha(stroke);
        const state = resources.stateFor(alpha, "normal");
        const color = parseColor(stroke.color);
        content.push("q");
        if (state) content.push(`/${state} gs`);
        if (stroke.fill && stroke.points.length > 2) {
          content.push(`${fmt(color[0])} ${fmt(color[1])} ${fmt(color[2])} rg`);
          content.push(`${pdfPath(stroke.points, true)} f`);
        }
        if (stroke.width <= 0 && stroke.fill) {
          content.push("Q");
          continue;
        }
        const width = Math.max(0.2, exportWidth(stroke) * factor);
        content.push(`${fmt(color[0])} ${fmt(color[1])} ${fmt(color[2])} RG`);
        content.push(`${fmt(width)} w 1 J 1 j`);
        content.push(`${pdfPath(stroke.points, stroke.closed)} S`);
        content.push("Q");
      }
    }
    content.push("Q");
  }
  if (lockRects.length) content.push("Q");
}

export async function exportPDF(doc, options = {}) {
  const resolved = paintForExport(doc, options.screenId);
  doc = resolved.doc;
  await ensureImages(doc);

  const portrait = doc.canvas.height >= doc.canvas.width;
  const sizes = {
    a4: [595.28, 841.89],
    a5: [419.53, 595.28],
    letter: [612, 792],
  };
  const chosen = sizes[options.page] || sizes.a4;
  const pageWidth = portrait ? chosen[0] : chosen[1];
  const pageHeight = portrait ? chosen[1] : chosen[0];
  const factor = Math.min(pageWidth / doc.canvas.width, pageHeight / doc.canvas.height);
  const drawWidth = doc.canvas.width * factor;
  const drawHeight = doc.canvas.height * factor;
  const left = (pageWidth - drawWidth) / 2;
  const bottom = (pageHeight - drawHeight) / 2;

  const streams = createPdfStreams();
  const resources = pageResources(streams);
  const content = ["q"];
  appendPaintLayers(content, doc, resources, { pageHeight, factor, left, bottom }, {
    background: parseColor(doc.canvas.background),
  });
  const uiLines = pdfUiOverlay(doc, {
    screenId: resolved.screenId,
    factor,
    left,
    bottom,
    addImage: resources.addImage,
    stateFor: resources.stateFor,
  });
  const usesFonts = uiLines.length > 0;
  if (usesFonts) content.push(...uiLines);
  content.push("Q");
  return writePdf(streams, [
    {
      width: pageWidth,
      height: pageHeight,
      contentStream: content.join("\n") + "\n",
      usesFonts,
      resources,
    },
  ]);
}

/**
 * One PDF with a page per visible screen, in board order. Each page is the
 * screen's own size, with its painted layers fitted behind and its vector UI
 * above them; the screen background fills the page. Linked frames and buttons
 * get internal GoTo annotations when their target screen is visible.
 */
function pdfLinkRect(rect, pageWidth, pageHeight) {
  if (!rect || !(rect.w > 0) || !(rect.h > 0)) return null;
  const x1 = Math.max(0, Math.min(pageWidth, rect.x));
  const y1 = Math.max(0, Math.min(pageHeight, rect.y));
  const x2 = Math.max(0, Math.min(pageWidth, rect.x + rect.w));
  const y2 = Math.max(0, Math.min(pageHeight, rect.y + rect.h));
  if (x2 <= x1 || y2 <= y1) return null;
  return [x1, pageHeight - y2, x2, pageHeight - y1];
}

function pdfScreenLinks(doc, screen, visibleScreenIds) {
  const layout = layoutScreen(doc, screen);
  const links = [];
  const visit = (nodes) => {
    for (const node of nodes || []) {
      if (!node || node.visible === false) continue;
      if (
        (node.type === "frame" || node.type === "button") &&
        node.linkScreenId &&
        visibleScreenIds.has(node.linkScreenId)
      ) {
        const rect = layout.get(node.id);
        const pdfRect = rect ? pdfLinkRect(rect, screen.width, screen.height) : null;
        if (pdfRect) links.push({ rect: pdfRect, targetScreenId: node.linkScreenId });
      }
      if (Array.isArray(node.children)) visit(node.children);
    }
  };
  visit(screen.nodes);
  return links;
}

export async function exportScreensPDF(doc) {
  if (!doc || !Array.isArray(doc.screens)) throw new Error("There are no screens to export.");
  const screens = doc.screens.filter(
    (screen) => screen && screen.visible !== false && screen.width > 0 && screen.height > 0,
  );
  if (!screens.length) throw new Error("There are no visible screens to export.");
  const visibleScreenIds = new Set(screens.map((screen) => screen.id));

  const streams = createPdfStreams();
  const pages = [];
  for (const screen of screens) {
    const paintDoc = paintDocFor(doc, screen.id);
    if (paintDoc && Array.isArray(paintDoc.images)) await ensureImages(paintDoc);

    const pageWidth = screen.width;
    const pageHeight = screen.height;
    const resources = pageResources(streams);
    const content = ["q"];

    const resolvedBackground = resolveValue(paintDoc.tokens || {}, screen.background);
    const backgroundText = typeof resolvedBackground === "string" ? resolvedBackground.trim() : "";
    if (backgroundText && backgroundText.toLowerCase() !== "transparent") {
      const background = parseColor(backgroundText);
      if (background[3] > 0) {
        if (background[3] < 1) {
          const state = resources.stateFor(background[3], "normal");
          if (state) content.push(`/${state} gs`);
        }
        content.push(`${fmt(background[0])} ${fmt(background[1])} ${fmt(background[2])} rg`);
        content.push(`0 0 ${fmt(pageWidth)} ${fmt(pageHeight)} re f`);
      }
    }

    const paintWidth = paintDoc.canvas.width;
    const paintHeight = paintDoc.canvas.height;
    const factor = Math.min(pageWidth / paintWidth, pageHeight / paintHeight);
    const left = (pageWidth - paintWidth * factor) / 2;
    const bottom = (pageHeight - paintHeight * factor) / 2;
    appendPaintLayers(content, paintDoc, resources, { pageHeight, factor, left, bottom }, {});

    const uiLines = pdfUiOverlay(paintDoc, {
      screenId: screen.id,
      canvasWidth: pageWidth,
      canvasHeight: pageHeight,
      factor: 1,
      left: 0,
      bottom: 0,
      addImage: resources.addImage,
      stateFor: resources.stateFor,
    });
    const usesFonts = uiLines.length > 0;
    if (usesFonts) content.push(...uiLines);
    content.push("Q");

    pages.push({
      width: pageWidth,
      height: pageHeight,
      contentStream: content.join("\n") + "\n",
      usesFonts,
      resources,
      screenId: screen.id,
      links: pdfScreenLinks(doc, screen, visibleScreenIds),
    });
  }
  return writePdf(streams, pages);
}

async function writePdf(streams, pages) {
  const { states, images } = streams;
  for (const image of images) {
    const compressed = await deflateBytes(image.rgb);
    if (compressed) {
      image.rgb = compressed;
      image.rgbCompressed = true;
    }
    if (image.hasAlpha) {
      const compressedAlpha = await deflateBytes(image.alpha);
      if (compressedAlpha) {
        image.alpha = compressedAlpha;
        image.alphaCompressed = true;
      }
    }
  }

  const encoder = new TextEncoder();
  const pageCount = pages.length;
  const pageIds = pages.map((_, index) => 3 + index);
  const contentIds = pages.map((_, index) => 3 + pageCount + index);
  let nextId = 3 + pageCount * 2;
  const stateIds = new Map();
  for (const state of states.values()) {
    stateIds.set(state.key, nextId);
    nextId += 1;
  }
  const imageIds = [];
  for (const image of images) {
    imageIds.push({ image: nextId, smask: image.hasAlpha ? nextId + 1 : null });
    nextId += image.hasAlpha ? 2 : 1;
  }
  const pageIndexByScreen = new Map();
  pages.forEach((page, index) => {
    if (page.screenId) pageIndexByScreen.set(page.screenId, index);
  });
  const annotationsByPage = pages.map(() => []);
  for (let index = 0; index < pages.length; index += 1) {
    for (const link of pages[index].links || []) {
      const targetIndex = pageIndexByScreen.get(link.targetScreenId);
      if (targetIndex == null) continue;
      annotationsByPage[index].push({
        id: nextId,
        targetPageId: pageIds[targetIndex],
        rect: link.rect,
      });
      nextId += 1;
    }
  }
  const total = nextId - 1;

  const chunks = [];
  let length = 0;
  const offsets = new Array(total + 1).fill(0);
  const write = (text) => {
    const bytes = encoder.encode(text);
    chunks.push(bytes);
    length += bytes.length;
  };
  const writeBytes = (bytes) => {
    chunks.push(bytes);
    length += bytes.length;
  };
  const begin = (id) => {
    offsets[id] = length;
    write(`${id} 0 obj\n`);
  };
  const end = () => write("\nendobj\n");

  write("%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n");

  begin(1);
  write("<< /Type /Catalog /Pages 2 0 R >>");
  end();

  begin(2);
  write(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`);
  end();

  const fontResources =
    " /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> " +
    "/F2 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> " +
    "/F3 << /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >> " +
    "/F4 << /Type /Font /Subtype /Type1 /BaseFont /Times-Bold >> >>";

  pages.forEach((page, index) => {
    const gsResources = [...stateIds.entries()]
      .filter(([key]) => page.resources.usedStates.has(states.get(key)))
      .map(([key, id]) => `/${states.get(key).name} ${id} 0 R`)
      .join(" ");
    const imageResources = imageIds
      .map((ids, imageIndex) =>
        page.resources.usedImages.has(images[imageIndex])
          ? `/${images[imageIndex].name} ${ids.image} 0 R`
          : "",
      )
      .filter(Boolean)
      .join(" ");
    begin(pageIds[index]);
    const annots = annotationsByPage[index];
    const annotsResource = annots.length
      ? ` /Annots [${annots.map((annot) => `${annot.id} 0 R`).join(" ")}]`
      : "";
    write(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(page.width)} ${fmt(page.height)}] ` +
        `/Resources << /ProcSet [/PDF /ImageC${page.usesFonts ? " /Text" : ""}] /ExtGState << ${gsResources} >> /XObject << ${imageResources} >>${
          page.usesFonts ? fontResources : ""
        } >> ` +
        `/Contents ${contentIds[index]} 0 R${annotsResource} >>`,
    );
    end();
  });

  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index];
    const contentBytes = encoder.encode(page.contentStream);
    const compressedContent = await deflateBytes(contentBytes);
    const contentBody = compressedContent || contentBytes;
    begin(contentIds[index]);
    write(
      `<< /Length ${contentBody.length}${compressedContent ? " /Filter /FlateDecode" : ""} >>\nstream\n`,
    );
    writeBytes(contentBody);
    write("\nendstream");
    end();
  }

  for (const state of states.values()) {
    const id = stateIds.get(state.key);
    begin(id);
    write(
      `<< /Type /ExtGState /ca ${fmt(state.opacity)} /CA ${fmt(state.opacity)} /BM /${pdfBlend(state.blend)} >>`,
    );
    end();
  }

  images.forEach((image, index) => {
    const ids = imageIds[index];
    begin(ids.image);
    write(
      `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8${image.hasAlpha ? ` /SMask ${ids.smask} 0 R` : ""}` +
        `${image.rgbCompressed ? " /Filter /FlateDecode" : ""} /Length ${image.rgb.length} >>\nstream\n`,
    );
    writeBytes(image.rgb);
    write("\nendstream");
    end();

    if (image.hasAlpha) {
      begin(ids.smask);
      write(
        `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
          `/ColorSpace /DeviceGray /BitsPerComponent 8` +
          `${image.alphaCompressed ? " /Filter /FlateDecode" : ""} /Length ${image.alpha.length} >>\nstream\n`,
      );
      writeBytes(image.alpha);
      write("\nendstream");
      end();
    }
  });

  for (const pageAnnots of annotationsByPage) {
    for (const annot of pageAnnots) {
      begin(annot.id);
      write(
        `<< /Type /Annot /Subtype /Link /Rect [${annot.rect.map((value) => fmt(value)).join(" ")}] ` +
          `/Border [0 0 0] /A << /S /GoTo /D [${annot.targetPageId} 0 R /Fit] >> >>`,
      );
      end();
    }
  }

  const xref = length;
  write(`xref\n0 ${total + 1}\n`);
  write("0000000000 65535 f \n");
  for (let id = 1; id <= total; id += 1) {
    write(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  }
  write(`trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  return new Blob(chunks, { type: "application/pdf" });
}

/* ---------------------------------------------------------------- dispatch */

export async function exportDocument(doc, format, options = {}) {
  switch (format) {
    case "png":
      return exportPNG(doc, options);
    case "jpeg":
      return exportJPEG(doc, options);
    case "print":
      return exportPrint(doc, options);
    case "svg": {
      const svg = await exportSVG(doc, options);
      return { blob: new Blob([svg], { type: "image/svg+xml" }), extension: "svg", mime: "image/svg+xml" };
    }
    case "pdf": {
      const blob = await exportPDF(doc, options);
      return { blob, extension: "pdf", mime: "application/pdf" };
    }
    case "paint":
      return {
        blob: new Blob([JSON.stringify(doc)], { type: "application/json" }),
        extension: "paint",
        mime: "application/json",
      };
    default:
      throw new Error(`Unknown export format ${JSON.stringify(format)}.`);
  }
}

export function fileName(doc, extension) {
  const slug =
    String(doc.name || "untitled")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "untitled";
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  return `${slug}-${stamp}.${extension}`;
}

function isIOSDevice() {
  if (/iPad|iPhone|iPod/.test(navigator.userAgent)) return true;
  return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}

/**
 * Save a file where the device saves files: the share sheet on iPhone and iPad
 * (Save to Files, AirDrop), a download everywhere else.
 */
export async function saveBlob(blob, name) {
  if (isIOSDevice() && typeof navigator.canShare === "function" && typeof navigator.share === "function") {
    try {
      const file = new File([blob], name, { type: blob.type || "application/octet-stream" });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: name });
        return;
      }
    } catch (error) {
      if (error && error.name === "AbortError") return;
      // The share sheet said no; a download still works.
    }
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 20000);
}

export function formatInfo(format) {
  return FORMATS[format] || null;
}
