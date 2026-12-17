// Screens — the preview renderer.
//
// One mapping from a node to CSS, shared by the stage preview and the HTML/CSS
// export: the preview sets the token variables on each screen and uses the very
// same declarations the exported file gets, so what you see is what you copy.

import { layoutScreen, resolveNode, isTokenRef } from "./ui-model.js";
import { renderDocument } from "./renderer.js";
import { renderPaintSourceCanvas } from "./ui-paint-source.js";
import { paintDocFor } from "./page.js";

const round = (value) => Math.round(value * 100) / 100;

function guideText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  return String(Math.round(number * 10) / 10);
}

function buildGuidesLayer(screen, guides) {
  if (!Array.isArray(guides) || !guides.length) return null;
  const layer = document.createElement("div");
  layer.className = "ui-guides";
  layer.setAttribute("aria-hidden", "true");
  for (const guide of guides) {
    if (!guide || typeof guide !== "object") continue;
    if (guide.kind === "alignment") {
      const horizontal = guide.orientation === "h";
      const line = document.createElement("div");
      line.className = `ui-guide ui-guide-align ui-guide-align-${horizontal ? "h" : "v"}`;
      line.dataset.guide = "alignment";
      line.dataset.orientation = horizontal ? "h" : "v";
      line.dataset.position = String(round(guide.position));
      line.style.cssText = horizontal
        ? `left: 0; top: ${round(guide.position)}px; width: ${round(screen.width)}px; height: 0;`
        : `left: ${round(guide.position)}px; top: 0; width: 0; height: ${round(screen.height)}px;`;
      layer.append(line);
    } else if (guide.kind === "spacing") {
      const horizontal = guide.orientation !== "y";
      const from = round(Math.min(guide.from, guide.to));
      const to = round(Math.max(guide.from, guide.to));
      const length = Math.max(0, round(to - from));
      const bar = document.createElement("div");
      bar.className = `ui-guide ui-guide-spacing ui-guide-spacing-${horizontal ? "x" : "y"}`;
      bar.dataset.guide = "spacing";
      bar.dataset.orientation = horizontal ? "x" : "y";
      bar.dataset.gap = String(round(guide.value));
      bar.style.cssText = horizontal
        ? `left: ${from}px; top: ${round(guide.at)}px; width: ${length}px; height: 0;`
        : `left: ${round(guide.at)}px; top: ${from}px; width: 0; height: ${length}px;`;
      const label = document.createElement("span");
      label.className = "ui-guide-label";
      label.textContent = guideText(guide.value);
      bar.title = `${guideText(guide.value)} px`;
      bar.append(label);
      layer.append(bar);
    }
  }
  return layer.childElementCount ? layer : null;
}

export function tokenVar(ref) {
  return `var(--${String(ref).trim().slice(1).replace(/\./g, "-")})`;
}

// A token value reaches a CSS declaration in the editor and in every HTML
// export. A value carrying `}`, `;`, a comment marker, url() or @import would end
// the declaration and write its own rule, so a value shaped like that is dropped
// rather than patched: half a broken colour is worse than none.
function cssValue(value) {
  if (typeof value === "number") return Number.isFinite(value) ? `${value}px` : "";
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (/[;{}<>\\]|\/\*|\*\/|url\s*\(|expression\s*\(|@import|javascript:|data:text\/html/i.test(text)) {
    return "";
  }
  return text.slice(0, 200);
}

export function tokenVars(tokens) {
  const parts = [];
  for (const [group, entries] of Object.entries(tokens || {})) {
    if (!entries || typeof entries !== "object") continue;
    if (!/^[a-z0-9-]+$/i.test(group)) continue;
    for (const [name, value] of Object.entries(entries)) {
      if (!/^[a-z0-9-]+$/i.test(name)) continue;
      const safe = cssValue(value);
      if (!safe) continue;
      parts.push(`--${group}-${name}: ${safe}`);
    }
  }
  return parts.join("; ");
}

export function colorCss(value) {
  if (value === null || value === undefined) return "";
  if (isTokenRef(value)) return tokenVar(value);
  // A colour reaches a declaration in the editor and in every export. Anything
  // that is not a plain colour is dropped rather than written through, so a
  // shared page cannot put its own `url()` or `}` into the stylesheet.
  const text = String(value).trim();
  if (!text || /[;{}<>\\]|\/\*|\*\/|url\s*\(|expression\s*\(|@import|javascript:/i.test(text)) return "";
  return text.slice(0, 120);
}

export function dimCss(value) {
  if (value === null || value === undefined) return "";
  if (isTokenRef(value)) return tokenVar(value);
  if (typeof value === "number" && Number.isFinite(value)) return `${round(value)}px`;
  if (typeof value === "string") {
    const text = value.trim();
    if (/^-?\d/.test(text)) return `${round(Number.parseFloat(text))}px`;
    if (/[;{}<>\\]|\/\*|\*\/|url\s*\(|expression\s*\(|@import|javascript:/i.test(text)) return "";
    return text.slice(0, 80);
  }
  return "";
}

const ALIGN_ITEMS = { start: "flex-start", center: "center", end: "flex-end", stretch: "stretch" };
const JUSTIFY_CONTENT = { start: "flex-start", center: "center", end: "flex-end", between: "space-between" };
const TEXT_ALIGN = { start: "left", center: "center", end: "right", stretch: "left" };

/**
 * The declarations that give a node its look. With flex: true (export), a stack
 * becomes a flex container; the preview positions its children itself instead.
 */
export function visualCss(node, options = {}) {
  const style = node.style || {};
  const out = [];
  if (style.fill != null) out.push(`background-color: ${colorCss(style.fill)}`);
  if (style.color != null) out.push(`color: ${colorCss(style.color)}`);
  if (style.radius != null) out.push(`border-radius: ${dimCss(style.radius)}`);
  if (style.opacity != null) out.push(`opacity: ${style.opacity}`);
  if (style.border) {
    out.push(`border: ${round(style.border.width)}px solid ${colorCss(style.border.color)}`);
  }
  if (node.type === "stack") {
    if (options.flex) {
      out.push("display: flex");
      out.push(`flex-direction: ${style.direction === "row" ? "row" : "column"}`);
      out.push(`gap: ${dimCss(style.gap ?? 0)}`);
      out.push(`align-items: ${ALIGN_ITEMS[style.align] || "flex-start"}`);
      out.push(`justify-content: ${JUSTIFY_CONTENT[style.justify] || "flex-start"}`);
      if (style.padding != null) out.push(`padding: ${dimCss(style.padding)}`);
    }
  }
  if (node.type === "text") {
    if (style.fontSize != null) out.push(`font-size: ${dimCss(style.fontSize)}`);
    if (style.fontWeight != null) out.push(`font-weight: ${style.fontWeight}`);
    if (style.fontFamily != null) out.push(`font-family: ${colorCss(style.fontFamily)}`);
    if (style.align != null) out.push(`text-align: ${TEXT_ALIGN[style.align] || "left"}`);
    out.push("line-height: 1.25");
    out.push("white-space: pre-line");
    out.push("overflow: hidden");
    if (style.padding != null) out.push(`padding: ${dimCss(style.padding)}`);
  }
  if (node.type === "button") {
    if (style.fontSize != null) out.push(`font-size: ${dimCss(style.fontSize)}`);
    if (style.fontWeight != null) out.push(`font-weight: ${style.fontWeight}`);
    if (style.fontFamily != null) out.push(`font-family: ${colorCss(style.fontFamily)}`);
    out.push("display: flex");
    out.push("align-items: center");
    out.push("justify-content: center");
    out.push("text-align: center");
    out.push("line-height: 1.2");
    out.push("padding: 0");
    out.push("margin: 0");
  }
  if (node.type === "image") {
    out.push(`object-fit: ${style.fit || "cover"}`);
    out.push("display: block");
  }
  return out.join("; ");
}

/**
 * The painted half of the page, fitted (contained) into a screen, with no page
 * background: only the strokes and placed images, so the screen's own tokens
 * still show through and the UI frames sit above the illustration.
 */
function buildPaintBackdrop(doc, screen) {
  if (!doc || !doc.canvas || !Array.isArray(doc.layers)) return null;
  if (!Array.isArray(doc.strokes) || !Array.isArray(doc.images)) return null;
  if (!doc.strokes.length && !doc.images.length) return null;
  if (!(screen.width > 0) || !(screen.height > 0)) return null;
  const canvas = document.createElement("canvas");
  canvas.className = "ui-paint-backdrop";
  canvas.width = Math.max(1, Math.round(screen.width));
  canvas.height = Math.max(1, Math.round(screen.height));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const fit = Math.min(canvas.width / doc.canvas.width, canvas.height / doc.canvas.height);
  if (!(fit > 0)) return null;
  const ox = (canvas.width - doc.canvas.width * fit) / 2;
  const oy = (canvas.height - doc.canvas.height * fit) / 2;
  renderDocument(doc, ctx, { s: fit, ox, oy }, { background: false, skipClipped: true });
  canvas.style.cssText =
    `position: absolute; left: 0; top: 0; width: ${screen.width}px; height: ${screen.height}px; ` +
    "pointer-events: none;";
  return canvas;
}

function layersCss(screen, doc) {
  const resolved = (screen.nodes || []).map((node) => resolveNode(doc, node));
  return { resolved, layout: layoutScreen(doc, screen) };
}

function buildElement(doc, node, layout, parentAbs) {
  if (node.visible === false) return null;
  const abs = layout.get(node.id) || {
    x: parentAbs.x + node.rect.x,
    y: parentAbs.y + node.rect.y,
    w: node.rect.w,
    h: node.rect.h,
  };
  let el;
  let paintedImage = false;
  let emptyImage = false;
  if (node.type === "image") {
    const paintCanvas = node.paintLayerId
      ? renderPaintSourceCanvas(doc, node, abs.w, abs.h, { pixelRatio: 2 })
      : null;
    if (paintCanvas) {
      el = paintCanvas;
      paintedImage = true;
      el.draggable = false;
    } else if (node.src) {
      el = document.createElement("img");
      el.alt = "";
      el.src = node.src;
      el.draggable = false;
    } else {
      el = document.createElement("div");
      el.textContent = "Image";
      emptyImage = true;
    }
  } else if (node.type === "button") {
    el = document.createElement("button");
    el.type = "button";
    el.textContent = node.text || "";
  } else if (node.type === "text") {
    el = document.createElement("div");
    el.textContent = node.text || "";
  } else {
    el = document.createElement("div");
  }
  el.className = paintedImage
    ? "ui-node ui-image ui-paint-image"
    : `ui-node ui-${node.type}${emptyImage ? " ui-image-empty" : ""}`;
  if (!String(node.id).includes("/")) el.dataset.nodeId = node.id;
  el.style.cssText =
    `position: absolute; left: ${round(abs.x - parentAbs.x)}px; top: ${round(abs.y - parentAbs.y)}px; ` +
    `width: ${round(abs.w)}px; height: ${round(abs.h)}px; ${visualCss(node, { flex: false })}`;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const childEl = buildElement(doc, child, layout, abs);
      if (childEl) el.append(childEl);
    }
  }
  if ((node.type === "frame" || node.type === "button") && node.linkScreenId) {
    const badge = document.createElement("span");
    badge.className = "ui-link-badge";
    badge.dataset.linkScreenId = node.linkScreenId;
    badge.title = "Linked screen";
    badge.setAttribute("aria-hidden", "true");
    badge.innerHTML =
      '<svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2"/><path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2"/></svg>';
    el.append(badge);
  }
  return el;
}

/**
 * One screen as a scaled artboard: the .ui-board takes the scaled footprint and
 * holds the screen element at logical size under a transform.
 */
export function buildScreenBoard(doc, screen, options = {}) {
  const scale = options.scale || 1;
  const paintDoc = paintDocFor(doc, screen.id);
  const { resolved, layout } = layersCss(screen, paintDoc);
  const board = document.createElement("div");
  board.className = `ui-board${options.active ? " is-active" : ""}`;
  board.dataset.screenId = screen.id;
  board.style.width = `${round(screen.width * scale)}px`;
  board.style.height = `${round(screen.height * scale)}px`;

  const name = document.createElement("div");
  name.className = "ui-board-name";
  name.textContent = `${screen.name} · ${screen.width} × ${screen.height}`;
  board.append(name);

  const screenEl = document.createElement("div");
  screenEl.className = "ui-screen";
  screenEl.dataset.screenId = screen.id;
  screenEl.style.cssText =
    `${tokenVars(doc.tokens)}; width: ${screen.width}px; height: ${screen.height}px; ` +
    `transform: scale(${scale}); background-color: ${colorCss(screen.background)}; color: ${colorCss("$color.ink")}`;
  if (options.paint !== false) {
    const backdrop = buildPaintBackdrop(paintDoc, screen);
    if (backdrop) screenEl.append(backdrop);
  }
  for (const node of resolved) {
    const el = buildElement(paintDoc, node, layout, { x: 0, y: 0 });
    if (el) screenEl.append(el);
  }

  const guides = buildGuidesLayer(screen, options.guides);
  if (guides) screenEl.append(guides);

  if (options.selectedId && layout.has(options.selectedId)) {
    const rect = layout.get(options.selectedId);
    const overlay = document.createElement("div");
    overlay.className = `ui-select${options.selectedLocked ? " is-locked" : ""}`;
    overlay.style.cssText =
      `left: ${round(rect.x)}px; top: ${round(rect.y)}px; width: ${round(rect.w)}px; height: ${round(rect.h)}px;`;
    if (!options.selectedLocked) {
      const handle = document.createElement("span");
      handle.className = "ui-select-handle";
      handle.dataset.handle = "resize";
      handle.setAttribute("aria-label", "Resize");
      overlay.append(handle);
    }
    screenEl.append(overlay);
  }

  // Another tab's selection: a read-only outline in Prussian blue, never a handle.
  for (const remote of options.remoteSelections || []) {
    const selection = remote && remote.selection;
    if (!selection || !selection.nodeId) continue;
    if (selection.screenId && selection.screenId !== screen.id) continue;
    const rect = layout.get(selection.nodeId);
    if (!rect) continue;
    const marker = document.createElement("div");
    marker.className = "ui-remote-select";
    marker.dataset.origin = remote.origin || "";
    marker.title = "Another tab is editing this";
    marker.style.cssText =
      `left: ${round(rect.x)}px; top: ${round(rect.y)}px; width: ${round(rect.w)}px; height: ${round(rect.h)}px;`;
    screenEl.append(marker);
  }

  board.append(screenEl);
  return board;
}

/** A small live preview of one component variant, for the library sheet. */
export function buildComponentPreview(doc, component, variantId, maxWidth = 280, maxHeight = 88) {
  const root = component.root;
  const scale = Math.min(1, maxWidth / root.rect.w, maxHeight / root.rect.h);
  const synthetic = {
    id: "preview-instance",
    type: "instance",
    name: "Preview",
    rect: { x: 0, y: 0, w: root.rect.w, h: root.rect.h },
    style: {},
    componentId: component.id,
    variantId: variantId || component.variants[0].id,
    props: {},
  };
  const pseudo = {
    id: "preview-screen",
    name: "Preview",
    width: root.rect.w,
    height: root.rect.h,
    background: "transparent",
    nodes: [synthetic],
  };
  const board = buildScreenBoard(doc, pseudo, { scale, paint: false });
  board.classList.add("ui-board-preview");
  board.querySelector(".ui-board-name")?.remove();
  return board;
}
