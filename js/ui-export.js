// Screens — leaving the app.
//
// Six formats, one document:
//   HTML/CSS     a self-contained page: token variables, one section per screen
//   SwiftUI      a Swift file: token constants, a view per component variant, a
//                view per screen, and a preview
//   PDF          one PDF with a page per visible screen, sized to the screen
//   Screens PNGs one zip with a 2× PNG per visible screen, named after it
//   .ui          the document itself, reopenable and editable
//   Page bundle  one zip: index.html, styles.css, painted-layers.png, SwiftUI,
//                the .ui page JSON and a README
//
// The preview and the HTML export share visualCss, so what is on the stage is
// what lands in the stylesheet.

import {
  applyStylePatch,
  cloneDoc,
  findComponent,
  findVariant,
  isTokenRef,
  parseColorValue,
  resolveNode,
  resolveNumber,
  resolveValue,
} from "./ui-model.js";
import { colorCss, dimCss, tokenVars, visualCss } from "./ui-preview.js";
import { paintSourceBase64, paintSourceDataUrl } from "./ui-paint-source.js";
import { paintLayersBase64, renderScreenPNGCanvas } from "./ui-compose.js";
import { exportScreensPDF } from "./export.js";
import { createZip } from "./zip.js";
import { ensureImages } from "./renderer.js";
import { paintDocFor, resolvedPaintPageId, SHARED_PAINT_PAGE_ID } from "./page.js";

const round = (value) => Math.round(value * 100) / 100;
const fmt = (value) => String(round(Number.isFinite(value) ? value : 0));
const sp = (n) => "    ".repeat(n);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(value) {
  return escapeHtml(value);
}

function htmlAlt(node) {
  if (typeof node.altText !== "string") return ' alt=""';
  if (!node.altText) return ' alt="" aria-hidden="true"';
  return ` alt="${escapeAttr(node.altText)}"`;
}

function slug(value) {
  return (
    String(value || "screen")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "screen"
  );
}

// A URL in a CSS url("…") or style attribute must not carry a quote, a
// backslash or a line break: an HTML entity is decoded before CSS sees it.
function safeUrl(value) {
  return String(value ?? "").replace(/["'\\\r\n\u2028\u2029]/g, "");
}

// A page name reaches CSS and Swift comments. A name holding `*/` or a newline
// would end the comment early and inject real code into the export, so the text
// is flattened before it is written.
function commentSafe(value) {
  return String(value ?? "")
    .replace(/\*\//g, "* /")
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .slice(0, 200);
}

/* ------------------------------------------------------------ HTML + CSS */

function baseCss(doc) {
  return [
    `:root { ${tokenVars(doc.tokens)} }`,
    "* { box-sizing: border-box; }",
    "body {",
    "  margin: 0;",
    "  padding: 32px;",
    "  display: flex;",
    "  flex-wrap: wrap;",
    "  gap: 32px;",
    "  justify-content: center;",
    "  align-items: flex-start;",
    "  background: #1a1815;",
    "}",
    ".screen {",
    "  position: relative;",
    "  overflow: hidden;",
    "  flex: 0 0 auto;",
    "  color: var(--color-ink);",
    "}",
    ".n { position: absolute; }",
    ".n-stack { display: flex; }",
    ".n-stack > .n { position: relative; }",
    ".n-text { line-height: 1.25; white-space: pre-line; overflow: hidden; }",
    ".n-button {",
    "  display: flex;",
    "  align-items: center;",
    "  justify-content: center;",
    "  text-align: center;",
    "  line-height: 1.2;",
    "  padding: 0;",
    "  margin: 0;",
    "  border: 0;",
    "  appearance: none;",
    "  font: inherit;",
    "  cursor: pointer;",
    "}",
    ".n-image { display: block; object-fit: cover; }",
    ".n-image-empty { background: var(--color-line); }",
  ].join("\n");
}

function htmlNodeStyle(node, context) {
  const out = [];
  if (!context.inStack) out.push(`left: ${fmt(node.rect.x)}px`, `top: ${fmt(node.rect.y)}px`);
  const row = context.parentRow === true;
  const stretch = context.inStack && context.parentAlign === "stretch";
  if (!(stretch && !row)) out.push(`width: ${fmt(node.rect.w)}px`);
  if (!(stretch && row)) out.push(`height: ${fmt(node.rect.h)}px`);
  out.push(visualCss(node, { flex: true }));
  return out.filter(Boolean).join("; ");
}

function htmlNode(doc, node, context) {
  if (node.visible === false) return "";
  const style = escapeAttr(htmlNodeStyle(node, context));
  const cls = `n n-${node.type}`;
  const linkAttr =
    context.prototype === true && node.linkScreenId
      ? ` data-link-screen-id="${escapeAttr(node.linkScreenId)}"`
      : "";
  if (node.type === "image") {
    const paintSrc = node.paintLayerId
      ? paintSourceDataUrl(doc, node, node.rect.w, node.rect.h, { pixelRatio: 2 })
      : null;
    if (paintSrc) {
      return `<img class="${cls} n-paint-image" style="${style}" src="${escapeAttr(paintSrc)}"${htmlAlt(node)}>`;
    }
    if (node.src) {
      return `<img class="${cls}" style="${style}" src="${escapeAttr(node.src)}"${htmlAlt(node)}>`;
    }
    if (typeof node.altText === "string" && node.altText) {
      return `<div class="${cls} n-image-empty" style="${style}" role="img" aria-label="${escapeAttr(node.altText)}"></div>`;
    }
    if (node.altText === "") {
      return `<div class="${cls} n-image-empty" style="${style}" aria-hidden="true"></div>`;
    }
    return `<div class="${cls} n-image-empty" style="${style}"></div>`;
  }
  if (node.type === "button") {
    return `<button type="button" class="${cls}"${linkAttr} style="${style}">${escapeHtml(node.text)}</button>`;
  }
  if (node.type === "text") {
    return `<div class="${cls}" style="${style}">${escapeHtml(node.text)}</div>`;
  }
  const childContext = {
    inStack: node.type === "stack",
    parentAlign: node.style ? node.style.align : "start",
    parentRow: node.style ? node.style.direction === "row" : false,
    prototype: context.prototype === true,
  };
  const children = (node.children || []).map((child) => htmlNode(doc, child, childContext)).join("\n");
  return `<div class="${cls}"${linkAttr} style="${style}">${children ? `\n${children}\n` : ""}</div>`;
}

function externalPaintUrl(options, pageId) {
  if (!options || options.uiOnly === true) return null;
  if (options.paintUrls && typeof options.paintUrls === "object") {
    const value = options.paintUrls[pageId];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  if (typeof options.paintUrl === "string" && options.paintUrl.trim()) return options.paintUrl.trim();
  return null;
}

function pageIdOfScreen(doc, screen) {
  if (!doc || doc.format !== "page" || !screen) return SHARED_PAINT_PAGE_ID;
  return resolvedPaintPageId(doc, screen);
}

function base64OfScreen(doc, screen) {
  if (!doc || doc.format !== "page" || !screen) return paintLayersBase64(doc);
  return paintLayersBase64(paintDocFor(doc, screen.id));
}

/**
 * The painted layers behind one screen: an external URL when the caller gave
 * one, otherwise this screen's paint page as base64.
 */
function paintForScreen(doc, screen, options = {}) {
  if (options.uiOnly === true) return null;
  const pageId = pageIdOfScreen(doc, screen);
  const url = externalPaintUrl(options, pageId);
  if (url) return { pageId, url };
  if (options.paintBase64 !== undefined) {
    return options.paintBase64 ? { pageId, base64: options.paintBase64 } : null;
  }
  const base64 = base64OfScreen(doc, screen);
  return base64 ? { pageId, base64 } : null;
}

function paintCssRules(doc, options = {}) {
  if (!doc || options.uiOnly === true) return "";
  const pages = new Map();
  const screens = Array.isArray(doc.screens)
    ? doc.screens.filter(
        (screen) => screen.visible !== false && (!options.screenId || screen.id === options.screenId),
      )
    : [];
  if (doc.format === "page") {
    for (const screen of screens) {
      const pageId = pageIdOfScreen(doc, screen);
      if (pages.has(pageId)) continue;
      const paint = paintForScreen(doc, screen, options);
      if (paint) pages.set(pageId, paint);
    }
  } else {
    const paint = paintForScreen(doc, null, options);
    if (paint) pages.set("", paint);
  }
  if (!pages.size) return "";
  // A URL or a page id is author-controlled text going into a CSS string and an
  // attribute selector: a quote or a newline would end the rule early.
  const imageUrl = (paint) => {
    const raw = paint.url ? paint.url : `data:image/png;base64,${paint.base64}`;
    return String(raw).replace(/["'\\\r\n\u2028\u2029]/g, "");
  };
  const attrSafe = (value) => String(value).replace(/["'\\\]\r\n\u2028\u2029]/g, "");
  const base =
    "  position: absolute;\n" +
    "  inset: 0;\n" +
    "  background-repeat: no-repeat;\n" +
    "  background-position: center;\n" +
    "  background-size: contain;\n" +
    "  pointer-events: none;\n";
  if (pages.size === 1) {
    const [, paint] = [...pages.entries()][0];
    return `.screen-paint {\n${base}  background-image: url("${imageUrl(paint)}");\n}`;
  }
  const rules = [`.screen-paint {\n${base}}`];
  for (const [pageId, paint] of pages) {
    rules.push(`.screen-paint[data-paint="${attrSafe(pageId)}"] {\n  background-image: url("${imageUrl(paint)}");\n}`);
  }
  return rules.join("\n");
}

export function exportCss(doc, options = {}) {
  const rules = [baseCss(doc)];
  const paintRules = paintCssRules(doc, options);
  if (paintRules) rules.push(paintRules);
  return `/* Screens — ${commentSafe(doc.name || "Untitled")} */\n${rules.join("\n")}\n`;
}

/* ---------------------------------------------------------- design tokens */

const TOKEN_GROUPS = ["color", "space", "radius", "size", "font"];

function tokenFontFamilies(value) {
  const out = [];
  let current = "";
  let quote = "";
  for (const char of String(value || "")) {
    if (quote) {
      if (char === quote) quote = "";
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ",") {
      if (current.trim()) out.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

function dtcgColor(value) {
  const color = parseColorValue(value);
  if (!color) return null;
  const channel = (n) => Math.round((Math.min(255, Math.max(0, n)) / 255) * 100000) / 100000;
  return {
    colorSpace: "srgb",
    components: [channel(color.r), channel(color.g), channel(color.b)],
    alpha: Math.round(Math.min(1, Math.max(0, color.a)) * 100000) / 100000,
  };
}

/** A deterministic DTCG 2025.10 literal subset; skipped paths never invent values. */
export function exportDesignTokensData(doc) {
  const tokens = doc && doc.tokens ? doc.tokens : {};
  const out = {};
  const skipped = [];
  let count = 0;
  for (const group of Object.keys(tokens)) {
    if (!TOKEN_GROUPS.includes(group)) {
      skipped.push(group);
      continue;
    }
    const entries = tokens[group];
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) continue;
    const converted = {};
    for (const name of Object.keys(entries).sort()) {
      const path = `${group}.${name}`;
      const raw = entries[name];
      if (isTokenRef(raw)) {
        skipped.push(path);
        continue;
      }
      if (group === "color") {
        const value = dtcgColor(raw);
        if (!value) {
          skipped.push(path);
          continue;
        }
        converted[name] = { $type: "color", $value: value };
      } else if (group === "font") {
        if (typeof raw !== "string") {
          skipped.push(path);
          continue;
        }
        const families = tokenFontFamilies(raw);
        if (!families.length) {
          skipped.push(path);
          continue;
        }
        converted[name] = {
          $type: "fontFamily",
          $value: families.length === 1 ? families[0] : families,
        };
      } else {
        if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
          skipped.push(path);
          continue;
        }
        converted[name] = { $type: "dimension", $value: { value: round(raw), unit: "px" } };
      }
      count += 1;
    }
    if (Object.keys(converted).length) out[group] = converted;
  }
  const json = `${JSON.stringify(out, null, 2)}\n`;
  return { json, skipped, count };
}

export function exportDesignTokensJSON(doc) {
  const result = exportDesignTokensData(doc);
  if (!result.count) {
    throw new Error("No design tokens can be converted to DTCG JSON.");
  }
  return result.json;
}

export function exportHtml(doc, options = {}) {
  const uiOnly = options.uiOnly === true;
  const candidates = options.screenId
    ? doc.screens.filter((screen) => screen.id === options.screenId)
    : doc.screens;
  const chosen = candidates.filter((screen) => screen.visible !== false);
  const sections = chosen
    .map((screen) => {
      const nodes = (screen.nodes || [])
        .map((node) => htmlNode(paintDocFor(doc, screen.id), resolveNode(doc, node), { inStack: false }))
        .filter(Boolean)
        .join("\n");
      const paint = paintForScreen(doc, screen, options);
      let layer = "";
      if (paint) {
        if (paint.url) {
          layer = `<div class="screen-paint" data-paint="${escapeAttr(paint.pageId)}" aria-hidden="true" style="background-image: url('${escapeAttr(safeUrl(paint.url))}')"></div>\n`;
        } else {
          layer = `<div class="screen-paint" data-paint="${escapeAttr(paint.pageId)}" aria-hidden="true"></div>\n`;
        }
      }
      return (
        `<section class="screen screen-${slug(screen.name)}" data-screen="${escapeAttr(screen.id)}" ` +
        `style="width: ${screen.width}px; height: ${screen.height}px; background-color: ${escapeAttr(colorCss(screen.background))};">\n` +
        `${layer}${nodes}\n</section>`
      );
    })
    .join("\n\n");
  const stylesheetUrl =
    typeof options.stylesheetUrl === "string" && options.stylesheetUrl.trim() ? options.stylesheetUrl.trim() : null;
  const headStyles = stylesheetUrl
    ? `<link rel="stylesheet" href="${escapeAttr(stylesheetUrl)}">`
    : [
        "<style>",
        exportCss(doc, {
          uiOnly,
          screenId: options.screenId,
          paintBase64: options.paintBase64,
          paintUrl: options.paintUrl,
          paintUrls: options.paintUrls,
        }).trimEnd(),
        "</style>",
      ].join("\n");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(doc.name || "Screens")}</title>`,
    headStyles,
    "</head>",
    "<body>",
    sections,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/**
 * One self-contained, clickable HTML prototype: visible screens in board
 * order, only one shown at a time, linked nodes navigate, and a corner Back
 * button walks the visited-screen history. No external scripts or styles.
 */
export function exportInteractiveHtml(doc) {
  const visible = (doc.screens || []).filter((screen) => screen.visible !== false);
  if (!visible.length) throw new Error("There are no visible screens to export.");
  const sections = visible
    .map((screen, index) => {
      const nodes = (screen.nodes || [])
        .map((node) =>
          htmlNode(paintDocFor(doc, screen.id), resolveNode(doc, node), {
            inStack: false,
            prototype: true,
          }),
        )
        .filter(Boolean)
        .join("\n");
      const paint = paintForScreen(doc, screen, {});
      let layer = "";
      if (paint) {
        if (paint.url) {
          layer = `<div class="screen-paint" data-paint="${escapeAttr(paint.pageId)}" aria-hidden="true" style="background-image: url('${escapeAttr(safeUrl(paint.url))}')"></div>\n`;
        } else {
          layer = `<div class="screen-paint" data-paint="${escapeAttr(paint.pageId)}" aria-hidden="true"></div>\n`;
        }
      }
      const active = index === 0;
      return (
        `<section class="screen screen-${slug(screen.name)} prototype-screen" ` +
        `data-screen="${escapeAttr(screen.id)}" data-prototype-screen="1" ` +
        `aria-label="${escapeAttr(screen.name || "Screen")}" ` +
        `${active ? 'aria-hidden="false"' : 'hidden aria-hidden="true"'} ` +
        `style="width: ${screen.width}px; height: ${screen.height}px; background-color: ${escapeAttr(colorCss(screen.background))};">\n` +
        `${layer}${nodes}\n</section>`
      );
    })
    .join("\n\n");
  const prototypeCss = [
    ".prototype-screen[hidden] { display: none !important; }",
    "[data-link-screen-id] { cursor: pointer; }",
    ".prototype-back {",
    "  position: fixed;",
    "  top: 12px;",
    "  left: 12px;",
    "  z-index: 20;",
    "  min-height: 36px;",
    "  padding: 0 12px;",
    "  border: 1px solid rgba(255, 255, 255, 0.18);",
    "  border-radius: 10px;",
    "  background: rgba(18, 17, 15, 0.9);",
    "  color: #f4eee1;",
    "  font: 600 12px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;",
    "  cursor: pointer;",
    "}",
    ".prototype-back:disabled { opacity: 0.45; cursor: default; }",
  ].join("\n");
  const runtime = [
    "(function () {",
    "  var screens = Array.prototype.slice.call(document.querySelectorAll('[data-prototype-screen]'));",
    "  if (!screens.length) return;",
    "  var byId = new Map();",
    "  screens.forEach(function (screen) { byId.set(screen.dataset.screen, screen); });",
    "  var current = screens[0];",
    "  var visited = [];",
    "  var back = document.getElementById('prototype-back');",
    "  function show(screen) {",
    "    current = screen;",
    "    screens.forEach(function (item) {",
    "      var on = item === screen;",
    "      item.hidden = !on;",
    "      item.setAttribute('aria-hidden', String(!on));",
    "    });",
    "    if (back) back.disabled = visited.length === 0;",
    "  }",
    "  function go(id) {",
    "    var target = byId.get(id);",
    "    if (!target || target === current) return;",
    "    visited.push(current.dataset.screen);",
    "    show(target);",
    "  }",
    "  function goBack() {",
    "    var id = visited.pop();",
    "    var target = id ? byId.get(id) : null;",
    "    if (!target) { if (back) back.disabled = true; return; }",
    "    show(target);",
    "  }",
    "  document.addEventListener('click', function (event) {",
    "    var target = event.target;",
    "    var link = target && target.closest ? target.closest('[data-link-screen-id]') : null;",
    "    if (!link) return;",
    "    event.preventDefault();",
    "    go(link.getAttribute('data-link-screen-id'));",
    "  });",
    "  if (back) back.addEventListener('click', goBack);",
    "  show(current);",
    "})();",
  ].join("\n");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(doc.name || "Screens")}</title>`,
    "<style>",
    exportCss(doc).trimEnd(),
    prototypeCss,
    "</style>",
    "</head>",
    "<body>",
    '<button class="prototype-back" id="prototype-back" type="button" aria-label="Back to the previous screen" disabled>Back</button>',
    sections,
    "<script>",
    runtime,
    "</script>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/* --------------------------------------------------------------- SwiftUI */

const SWIFT_RESERVED = new Set([
  "width",
  "height",
  "body",
  "self",
  "init",
  "type",
  "var",
  "let",
  "for",
  "in",
  "default",
  "case",
  "switch",
  "struct",
  "class",
  "func",
  "return",
  "if",
  "else",
  "true",
  "false",
  "nil",
]);

function pascal(value) {
  const parts = String(value || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);
  let out = parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
  if (!out) out = "Item";
  if (/^[0-9]/.test(out)) out = `N${out}`;
  return out;
}

function camel(value) {
  const p = pascal(value);
  return p.charAt(0).toLowerCase() + p.slice(1);
}

function propIdent(key) {
  const base = camel(key);
  const safe = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(base) ? base : `prop${pascal(key)}`;
  return SWIFT_RESERVED.has(safe) ? `${safe}Value` : safe;
}

function swiftString(text) {
  // Swift's own escapes plus the ones that would end the literal early: a `$`
  // before a parenthesis starts an interpolation, so it is escaped too, and
  // control characters cannot smuggle a newline.
  const body = String(text ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/\u0000/g, "")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "")
    .replace(/\t/g, "\\t")
    .replace(/\u2028/g, "\\u{2028}")
    .replace(/\u2029/g, "\\u{2029}")
    .replace(/[\u0001-\u001f\u007f-\u009f]/g, "");
  return `"${body}"`;
}

function swiftLiteralColor(text) {
  if (typeof text !== "string") return "Color.black";
  const value = text.trim();
  const lower = value.toLowerCase();
  if (lower === "transparent") return "Color.clear";
  if (lower === "white") return "Color.white";
  if (lower === "black") return "Color.black";
  if (lower.startsWith("#")) {
    const hex = lower.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const full = hex
        .slice(0, 3)
        .split("")
        .map((c) => c + c)
        .join("");
      const alpha = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      const code = `0x${full.toUpperCase()}`;
      return alpha < 1 ? `Color(hex: ${code}, alpha: ${round(alpha)})` : `Color(hex: ${code})`;
    }
    if (hex.length === 6) return `Color(hex: 0x${hex.toUpperCase()})`;
    if (hex.length === 8) {
      const alpha = parseInt(hex.slice(0, 2), 16) / 255;
      const code = `0x${hex.slice(2).toUpperCase()}`;
      return `Color(hex: ${code}, alpha: ${round(alpha)})`;
    }
  }
  const fn = lower.match(/^rgba?\(([^)]+)\)$/);
  if (fn) {
    const parts = fn[1].split(/[,\s/]+/).map((part) => Number.parseFloat(part)).filter(Number.isFinite);
    if (parts.length >= 3) {
      return `Color(red: ${round(parts[0] / 255)}, green: ${round(parts[1] / 255)}, blue: ${round(
        parts[2] / 255,
      )}, opacity: ${round(parts.length === 4 ? parts[3] : 1)})`;
    }
  }
  return "Color.black";
}

function swiftColorExpr(value, tokens) {
  if (value === null || value === undefined) return "Color.clear";
  if (isTokenRef(value)) {
    const [group, name] = value.trim().slice(1).split(".");
    if (group === "color") return `UITokens.color${pascal(name)}`;
  }
  return swiftLiteralColor(resolveValue(tokens, value));
}

function swiftMetric(value, tokens, group) {
  if (isTokenRef(value)) {
    const [g, name] = value.trim().slice(1).split(".");
    if (["space", "radius", "size"].includes(g)) return `UITokens.${g}${pascal(name)}`;
  }
  const number = resolveNumber(tokens, value, 0);
  return fmt(number);
}

function swiftWeight(value) {
  const map = { "400": ".regular", "500": ".medium", "600": ".semibold", "700": ".bold" };
  return map[String(value || "400")] || ".regular";
}

function swiftFont(style, tokens) {
  const size = style.fontSize != null ? swiftMetric(style.fontSize, tokens, "size") : "UITokens.sizeBody";
  const family = style.fontFamily === "$font.heading" ? "heading" : "body";
  return `UITokens.${family}(${size}, ${swiftWeight(style.fontWeight)})`;
}

function swiftDim(node, key, ctx, tokens) {
  if (key === "w" && ctx.widthExpr) return ctx.widthExpr;
  if (key === "h" && ctx.heightExpr) return ctx.heightExpr;
  if (key === "w" && ctx.widthLiteral != null) return fmt(ctx.widthLiteral);
  if (key === "h" && ctx.heightLiteral != null) return fmt(ctx.heightLiteral);
  return fmt(node.rect[key]);
}

function swiftFrameAlign(align) {
  if (align === "center") return ".top";
  if (align === "end") return ".topTrailing";
  return ".topLeading";
}

function swiftMultiAlign(align) {
  if (align === "center") return ".center";
  if (align === "end") return ".trailing";
  return ".leading";
}

function swiftStackAlignment(align, row) {
  if (row) return align === "center" ? ".center" : align === "end" ? ".bottom" : ".top";
  return align === "center" ? ".center" : align === "end" ? ".trailing" : ".leading";
}

function swiftStackFrameAlign(align, justify, row) {
  const h = row
    ? justify === "end"
      ? "trailing"
      : justify === "center"
        ? "center"
        : "leading"
    : align === "end"
      ? "trailing"
      : align === "center"
        ? "center"
        : "leading";
  const v = row
    ? align === "end"
      ? "bottom"
      : align === "center"
        ? "center"
        : "top"
    : justify === "end"
      ? "bottom"
      : justify === "center"
        ? "center"
        : "top";
  const table = {
    "leading,top": ".topLeading",
    "center,top": ".top",
    "trailing,top": ".topTrailing",
    "leading,center": ".leading",
    "center,center": ".center",
    "trailing,center": ".trailing",
    "leading,bottom": ".bottomLeading",
    "center,bottom": ".bottom",
    "trailing,bottom": ".bottomTrailing",
  };
  return table[`${h},${v}`] || ".topLeading";
}

function borderOverlay(style, tokens, indent) {
  if (!style.border) return null;
  const radius = style.radius != null ? swiftMetric(style.radius, tokens, "radius") : "0";
  return `${sp(indent)}.overlay(RoundedRectangle(cornerRadius: ${radius}).stroke(${swiftColorExpr(
    style.border.color,
    tokens,
  )}, lineWidth: ${fmt(style.border.width)}))`;
}

/** {label} becomes the variable label; mixed text becomes a Swift interpolation. */
function swiftTextExpr(text, props) {
  const raw = String(text ?? "");
  if (props && Object.keys(props).length) {
    const exact = raw.match(/^\{([a-zA-Z_][a-zA-Z0-9_]*)\}$/);
    if (exact && props[exact[1]]) return props[exact[1]];
    if (/\{[a-zA-Z_][a-zA-Z0-9_]*\}/.test(raw)) {
      const escaped = raw
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        // A literal `$(` would start a Swift interpolation of its own.
        .replace(/\$/g, "\\$")
        .replace(/\n/g, "\\n")
        .replace(/\r/g, "")
        .replace(/\u2028/g, "\\u{2028}")
        .replace(/\u2029/g, "\\u{2029}")
        .replace(/[\u0001-\u001f\u007f-\u009f]/g, "");
      const built = escaped.replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (match, key) =>
        props[key] ? `\\(${props[key]})` : match,
      );
      return `"${built}"`;
    }
  }
  return swiftString(raw);
}

function collectTemplateKeys(root, out = new Set()) {
  const visit = (node) => {
    if (!node) return;
    if (typeof node.text === "string") {
      const re = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;
      let match;
      while ((match = re.exec(node.text))) out.add(match[1]);
    }
    if (Array.isArray(node.children)) node.children.forEach(visit);
  };
  visit(root);
  return out;
}

function propKeysFor(component, variant) {
  const keys = [];
  for (const key of collectTemplateKeys(component.root)) keys.push(key);
  for (const key of Object.keys(variant.props || {})) {
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

function applyVariantToTemplate(component, variant) {
  const template = cloneDoc(component.root);
  template.style = applyStylePatch(template.style || {}, variant.style || {});
  const visit = (node) => {
    if (node.type === "text") node.style = applyStylePatch(node.style || {}, variant.textStyle || {});
    if (Array.isArray(node.children)) node.children.forEach(visit);
  };
  visit(template);
  return template;
}

function buildSwiftRegistry(doc) {
  const used = new Set();
  const unique = (name) => {
    let candidate = name;
    let index = 2;
    while (used.has(candidate)) {
      candidate = `${name}${index}`;
      index += 1;
    }
    used.add(candidate);
    return candidate;
  };
  const components = new Map();
  for (const component of doc.components || []) {
    const base = unique(`UI${pascal(component.name)}`);
    const variants = new Map();
    for (const variant of component.variants || []) {
      variants.set(variant.id, unique(`${base}${pascal(variant.name)}`));
    }
    components.set(component.id, { base, variants });
  }
  const screens = new Map();
  for (const screen of doc.screens || []) {
    screens.set(screen.id, unique(`${pascal(screen.name)}Screen`));
  }
  return { components, screens };
}

function swiftImageAccessibility(node, pad) {
  if (typeof node.altText !== "string") return [];
  if (!node.altText) return [`${pad}.accessibilityHidden(true)`];
  return [`${pad}.accessibilityLabel(${swiftString(node.altText)})`];
}

function swiftNode(doc, node, ctx, indent) {
  const tokens = doc.tokens;
  const style = node.style || {};
  const pad = sp(indent);
  if (node.visible === false) return `${pad}EmptyView()`;
  const mod = (line) => `${sp(indent + 1)}${line}`;
  const wExpr = swiftDim(node, "w", ctx, tokens);
  const hExpr = swiftDim(node, "h", ctx, tokens);

  if (node.type === "text") {
    const lines = [`${pad}Text(${swiftTextExpr(node.text, ctx.props)})`];
    lines.push(mod(`.font(${swiftFont(style, tokens)})`));
    if (style.color != null) lines.push(mod(`.foregroundColor(${swiftColorExpr(style.color, tokens)})`));
    if (style.align) lines.push(mod(`.multilineTextAlignment(${swiftMultiAlign(style.align)})`));
    lines.push(mod(`.frame(width: ${wExpr}, height: ${hExpr}, alignment: ${swiftFrameAlign(style.align)})`));
    if (style.opacity != null) lines.push(mod(`.opacity(${round(style.opacity)})`));
    return lines.join("\n");
  }

  if (node.type === "button") {
    const lines = [`${pad}Button(action: {}) {`, `${sp(indent + 1)}Text(${swiftTextExpr(node.text, ctx.props)})`];
    lines.push(`${sp(indent + 2)}.font(${swiftFont(style, tokens)})`);
    if (style.color != null) {
      lines.push(`${sp(indent + 2)}.foregroundColor(${swiftColorExpr(style.color, tokens)})`);
    }
    lines.push(`${sp(indent + 1)}}`);
    lines.push(mod(".buttonStyle(.plain)"));
    lines.push(mod(`.frame(width: ${wExpr}, height: ${hExpr})`));
    if (style.fill != null) lines.push(mod(`.background(${swiftColorExpr(style.fill, tokens)})`));
    if (style.radius != null) lines.push(mod(`.cornerRadius(${swiftMetric(style.radius, tokens, "radius")})`));
    const border = borderOverlay(style, tokens, indent + 1);
    if (border) lines.push(border);
    if (style.opacity != null) lines.push(mod(`.opacity(${round(style.opacity)})`));
    return lines.join("\n");
  }

  if (node.type === "rect") {
    const radius = style.radius != null ? swiftMetric(style.radius, tokens, "radius") : "0";
    const fill = style.fill != null ? swiftColorExpr(style.fill, tokens) : "Color.clear";
    const lines = [
      `${pad}RoundedRectangle(cornerRadius: ${radius})`,
      mod(`.fill(${fill})`),
      mod(`.frame(width: ${wExpr}, height: ${hExpr})`),
    ];
    const border = borderOverlay(style, tokens, indent + 1);
    if (border) lines.push(border);
    if (style.opacity != null) lines.push(mod(`.opacity(${round(style.opacity)})`));
    return lines.join("\n");
  }

  if (node.type === "image") {
    const radius = style.radius != null ? swiftMetric(style.radius, tokens, "radius") : "0";
    const paint = node.paintLayerId
      ? paintSourceBase64(doc, node, node.rect.w, node.rect.h, { pixelRatio: 2 })
      : null;
    if (paint) {
      const fit = style.fit === "contain" ? "contain" : style.fit === "fill" ? "fill" : "cover";
      const lines = [
        `${pad}if let painted = Image(paintBase64: ${swiftString(paint)}) {`,
        `${sp(indent + 1)}painted`,
        `${sp(indent + 2)}.resizable()`,
      ];
      if (fit === "contain") lines.push(`${sp(indent + 2)}.scaledToFit()`);
      else if (fit === "cover") lines.push(`${sp(indent + 2)}.scaledToFill()`);
      lines.push(`${sp(indent + 2)}.frame(width: ${wExpr}, height: ${hExpr})`);
      if (fit === "cover" || fit === "fill") lines.push(`${sp(indent + 2)}.clipped()`);
      lines.push(`${sp(indent + 2)}.clipShape(RoundedRectangle(cornerRadius: ${radius}))`);
      lines.push(...swiftImageAccessibility(node, sp(indent + 2)));
      lines.push(`${pad}} else {`);
      lines.push(
        `${sp(indent + 1)}RoundedRectangle(cornerRadius: ${radius}).fill(UITokens.colorLine).frame(width: ${wExpr}, height: ${hExpr})`,
      );
      lines.push(`${pad}}`);
      return lines.join("\n");
    }
    if (!node.src) {
      return [
        `${pad}RoundedRectangle(cornerRadius: ${radius})`,
        `${sp(indent + 1)}.fill(UITokens.colorLine)`,
        `${sp(indent + 1)}.frame(width: ${wExpr}, height: ${hExpr})`,
        ...swiftImageAccessibility(node, sp(indent + 1)),
      ].join("\n");
    }
    return [
      `${pad}AsyncImage(url: URL(string: ${swiftString(node.src)})) { image in`,
      `${sp(indent + 1)}image.resizable().scaledToFill()`,
      `${pad}} placeholder: {`,
      `${sp(indent + 1)}Color.gray.opacity(0.2)`,
      `${pad}}`,
      mod(`.frame(width: ${wExpr}, height: ${hExpr})`),
      mod(`.clipShape(RoundedRectangle(cornerRadius: ${radius}))`),
      ...swiftImageAccessibility(node, sp(indent + 1)),
    ].join("\n");
  }

  if (node.type === "instance") {
    if (node.paintLayerId || node.src) {
      // A source override on the instance: expand the resolved template so the
      // painted layer (or URL) shows in the generated SwiftUI.
      const resolved = resolveNode(doc, node);
      return swiftNode(doc, resolved, { ...ctx, props: null, widthExpr: null, heightExpr: null }, indent);
    }
    const component = findComponent(doc, node.componentId);
    if (!component) return `${pad}EmptyView()`;
    const variant = findVariant(component, node.variantId);
    const registry = ctx.registry;
    const entry = registry.components.get(component.id);
    const structName = entry && variant ? entry.variants.get(variant.id) : null;
    if (!structName || !variant) return `${pad}EmptyView()`;
    const props = { ...(variant.props || {}), ...(node.props || {}) };
    const args = [];
    for (const key of propKeysFor(component, variant)) {
      args.push(`${propIdent(key)}: ${swiftString(props[key] ?? "")}`);
    }
    args.push(`width: ${fmt(node.rect.w)}`, `height: ${fmt(node.rect.h)}`);
    return `${pad}${structName}(${args.join(", ")})`;
  }

  if (node.type === "stack") {
    const row = style.direction === "row";
    const container = row ? "HStack" : "VStack";
    const spacing = style.gap != null ? swiftMetric(style.gap, tokens, "space") : "0";
    const alignment = swiftStackAlignment(style.align, row);
    const lines = [`${pad}${container}(alignment: ${alignment}, spacing: ${spacing}) {`];
    for (const child of node.children || []) {
      if (child.visible !== false) lines.push(swiftNode(doc, child, ctx, indent + 1));
    }
    lines.push(`${pad}}`);
    if (style.padding != null) lines.push(mod(`.padding(${swiftMetric(style.padding, tokens, "space")})`));
    lines.push(
      mod(
        `.frame(width: ${wExpr}, height: ${hExpr}, alignment: ${swiftStackFrameAlign(
          style.align,
          style.justify,
          row,
        )})`,
      ),
    );
    if (style.color != null) lines.push(mod(`.foregroundColor(${swiftColorExpr(style.color, tokens)})`));
    if (style.fill != null) lines.push(mod(`.background(${swiftColorExpr(style.fill, tokens)})`));
    if (style.radius != null) lines.push(mod(`.cornerRadius(${swiftMetric(style.radius, tokens, "radius")})`));
    const border = borderOverlay(style, tokens, indent + 1);
    if (border) lines.push(border);
    if (style.opacity != null) lines.push(mod(`.opacity(${round(style.opacity)})`));
    return lines.join("\n");
  }

  // frame (and any unknown container): children placed at their offsets
  const lines = [`${pad}ZStack(alignment: .topLeading) {`];
  for (const child of node.children || []) {
    if (child.visible === false) continue;
    const childView = swiftNode(doc, child, ctx, indent + 1);
    lines.push(`${childView}\n${sp(indent + 2)}.offset(x: ${fmt(child.rect.x)}, y: ${fmt(child.rect.y)})`);
  }
  lines.push(`${pad}}`);
  lines.push(mod(`.frame(width: ${wExpr}, height: ${hExpr}, alignment: .topLeading)`));
  if (style.color != null) lines.push(mod(`.foregroundColor(${swiftColorExpr(style.color, tokens)})`));
  if (style.fill != null) lines.push(mod(`.background(${swiftColorExpr(style.fill, tokens)})`));
  if (style.radius != null) lines.push(mod(`.cornerRadius(${swiftMetric(style.radius, tokens, "radius")})`));
  const border = borderOverlay(style, tokens, indent + 1);
  if (border) lines.push(border);
  if (style.opacity != null) lines.push(mod(`.opacity(${round(style.opacity)})`));
  return lines.join("\n");
}

function swiftComponentStruct(doc, component, variant, structName, registry) {
  const template = applyVariantToTemplate(component, variant);
  const keys = propKeysFor(component, variant);
  const props = {};
  for (const key of keys) props[key] = propIdent(key);
  const tokens = doc.tokens;
  const lines = [`struct ${structName}: View {`];
  for (const key of keys) {
    lines.push(
      `${sp(1)}var ${propIdent(key)}: String = ${swiftString((variant.props && variant.props[key]) ?? "")}`,
    );
  }
  lines.push(`${sp(1)}var width: CGFloat = ${fmt(component.root.rect.w)}`);
  lines.push(`${sp(1)}var height: CGFloat = ${fmt(component.root.rect.h)}`);
  lines.push("");
  lines.push(`${sp(1)}var body: some View {`);
  lines.push(
    swiftNode(
      doc,
      template,
      { tokens, props, registry, widthExpr: "width", heightExpr: "height", widthLiteral: null, heightLiteral: null },
      2,
    ),
  );
  lines.push(`${sp(1)}}`);
  lines.push("}");
  return lines.join("\n");
}

function swiftScreenStruct(doc, screen, structName, registry, options = {}) {
  const tokens = doc.tokens;
  const lines = [`struct ${structName}: View {`, `${sp(1)}var body: some View {`, `${sp(2)}ZStack(alignment: .topLeading) {`];
  if (options.paintBase64) {
    lines.push(`${sp(3)}if let painted = Image(paintBase64: ${swiftString(options.paintBase64)}) {`);
    lines.push(
      `${sp(4)}painted.resizable().scaledToFit().frame(width: ${fmt(screen.width)}, height: ${fmt(screen.height)})`,
    );
    lines.push(`${sp(3)}}`);
  }
  for (const node of screen.nodes || []) {
    if (node.visible === false) continue;
    const view = swiftNode(
      doc,
      node,
      { tokens, props: null, registry, widthExpr: null, heightExpr: null, widthLiteral: null, heightLiteral: null },
      3,
    );
    lines.push(view);
    lines.push(`${sp(4)}.offset(x: ${fmt(node.rect.x)}, y: ${fmt(node.rect.y)})`);
  }
  lines.push(`${sp(2)}}`);
  lines.push(`${sp(3)}.frame(width: ${fmt(screen.width)}, height: ${fmt(screen.height)}, alignment: .topLeading)`);
  lines.push(`${sp(3)}.background(${swiftColorExpr(screen.background, tokens)})`);
  lines.push(`${sp(3)}.clipped()`);
  lines.push(`${sp(1)}}`);
  lines.push("}");
  return lines.join("\n");
}

function swiftTokens(doc) {
  const tokens = doc.tokens;
  const lines = ["enum UITokens {"];
  const colors = Object.entries(tokens.color || {});
  if (colors.length) {
    lines.push(`${sp(1)}// Colours`);
    for (const [name, value] of colors) {
      lines.push(`${sp(1)}static let color${pascal(name)} = ${swiftLiteralColor(value)}`);
    }
  }
  for (const group of ["space", "radius", "size"]) {
    const entries = Object.entries(tokens[group] || {});
    if (!entries.length) continue;
    lines.push("");
    lines.push(`${sp(1)}// ${group === "size" ? "Type sizes" : group === "space" ? "Spacing" : "Radius"}`);
    for (const [name, value] of entries) {
      lines.push(`${sp(1)}static let ${group}${pascal(name)}: CGFloat = ${fmt(Number(value))}`);
    }
  }
  lines.push("");
  lines.push(`${sp(1)}static func heading(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {`);
  lines.push(`${sp(2)}.system(size: size, weight: weight, design: .serif)`);
  lines.push(`${sp(1)}}`);
  lines.push(`${sp(1)}static func body(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {`);
  lines.push(`${sp(2)}.system(size: size, weight: weight, design: .default)`);
  lines.push(`${sp(1)}}`);
  lines.push("}");
  return lines.join("\n");
}

export function exportSwiftUI(doc, options = {}) {
  const registry = buildSwiftRegistry(doc);
  const candidates = options.screenId
    ? doc.screens.filter((screen) => screen.id === options.screenId)
    : doc.screens;
  const chosenScreens = candidates.filter((screen) => screen.visible !== false);
  const paintFor = (screen) => {
    if (options.uiOnly === true) return null;
    if (options.paintBase64 !== undefined) return options.paintBase64;
    return paintLayersBase64(paintDocFor(doc, screen.id));
  };

  const parts = [];
  parts.push(`// Screens — ${commentSafe(doc.name || "Untitled")}`);
  parts.push("// Generated by Screens (.ui): tokens, components and screens.");
  parts.push("import Foundation");
  parts.push("import SwiftUI");
  parts.push("#if canImport(UIKit)");
  parts.push("import UIKit");
  parts.push("#elseif canImport(AppKit)");
  parts.push("import AppKit");
  parts.push("#endif");
  parts.push("");
  parts.push("extension Color {");
  parts.push(`${sp(1)}init(hex: UInt, alpha: Double = 1) {`);
  parts.push(`${sp(2)}self.init(`);
  parts.push(`${sp(3)}.sRGB,`);
  parts.push(`${sp(3)}red: Double((hex >> 16) & 0xff) / 255,`);
  parts.push(`${sp(3)}green: Double((hex >> 8) & 0xff) / 255,`);
  parts.push(`${sp(3)}blue: Double(hex & 0xff) / 255,`);
  parts.push(`${sp(3)}opacity: alpha`);
  parts.push(`${sp(2)})`);
  parts.push(`${sp(1)}}`);
  parts.push("}");
  parts.push("");
  parts.push("// A painted layer embedded as a base64 PNG (a UI image using a paint layer).");
  parts.push("extension Image {");
  parts.push(`${sp(1)}init?(paintBase64 base64: String) {`);
  parts.push(`${sp(2)}guard let data = Data(base64Encoded: base64) else { return nil }`);
  parts.push(`${sp(2)}#if canImport(UIKit)`);
  parts.push(`${sp(2)}guard let picture = UIImage(data: data) else { return nil }`);
  parts.push(`${sp(2)}self.init(uiImage: picture)`);
  parts.push(`${sp(2)}#elseif canImport(AppKit)`);
  parts.push(`${sp(2)}guard let picture = NSImage(data: data) else { return nil }`);
  parts.push(`${sp(2)}self.init(nsImage: picture)`);
  parts.push(`${sp(2)}#else`);
  parts.push(`${sp(2)}return nil`);
  parts.push(`${sp(2)}#endif`);
  parts.push(`${sp(1)}}`);
  parts.push("}");
  parts.push("");
  parts.push(swiftTokens(doc));

  const componentParts = [];
  for (const component of doc.components || []) {
    const entry = registry.components.get(component.id);
    if (!entry) continue;
    for (const variant of component.variants || []) {
      const structName = entry.variants.get(variant.id);
      componentParts.push(swiftComponentStruct(doc, component, variant, structName, registry));
    }
  }
  if (componentParts.length) {
    parts.push("");
    parts.push("// MARK: - Components");
    parts.push("");
    parts.push(componentParts.join("\n\n"));
  }

  const screenParts = chosenScreens.map((screen) =>
    swiftScreenStruct(paintDocFor(doc, screen.id), screen, registry.screens.get(screen.id), registry, {
      paintBase64: paintFor(screen),
    }),
  );
  parts.push("");
  parts.push("// MARK: - Screens");
  parts.push("");
  parts.push(screenParts.join("\n\n"));

  for (const screen of chosenScreens) {
    parts.push("");
    parts.push("#Preview {");
    parts.push(`${sp(1)}${registry.screens.get(screen.id)}()`);
    parts.push("}");
  }
  parts.push("");
  return parts.join("\n");
}

/* ----------------------------------------------------------- page bundle */

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function bundleReadme({ doc, swiftName, uiName, uiOnly, hasPaint, paintFiles = [] }) {
  const name = String(doc.name || "Untitled");
  const paintList = paintFiles.length ? paintFiles : ["painted-layers.png"];
  const paintNames = paintList.join("`, `");
  const scope = uiOnly
    ? "UI only — the painted page layers are left out."
    : hasPaint
      ? `Whole page — the painted page layers are in \`${paintNames}\` behind the screens.`
      : "Whole page — this page has no painted layers yet.";
  const lines = [
    `# ${name} — Paint page bundle`,
    "",
    "One page, two tools: UI screens and painted layers from Paint.",
    "",
    `Scope: ${scope}`,
    "",
    "## Files",
    "",
    "- `index.html` — the screens as HTML. Open it in a browser; it links `styles.css`" +
      (hasPaint ? ` and \`${paintNames}\`.` : "."),
    "- `styles.css` — token variables, screen layout and painted-layer styles.",
  ];
  if (hasPaint) lines.push(`- \`${paintNames}\` — the painted page layers behind the screens.`);
  lines.push(
    `- \`${swiftName}\` — SwiftUI tokens, component views and screen views${
      hasPaint && !uiOnly ? " (the painting is embedded)" : ""
    }.`,
    `- \`${uiName}\` — the Paint page document (tokens, components, screens and painting).`,
    "",
    "Drop this folder into a project, or open `index.html` to see the screens in a browser.",
    "",
  );
  return lines.join("\n");
}

/**
 * Build the files of a Page bundle:
 * index.html, styles.css, painted-layers.png (whole page with painting; one PNG
 * per paint page when screens have their own), <slug>.swift, <slug>.ui and
 * README.md.
 */
export function buildPageBundle(doc, options = {}) {
  if (!doc || typeof doc !== "object") throw new Error("There is no page to bundle.");
  const uiOnly = options.uiOnly === true;
  const screens = (options.screenId ? (doc.screens || []).filter((screen) => screen.id === options.screenId) : doc.screens || []).filter(
    (screen) => screen.visible !== false,
  );
  const paintByPage = new Map();
  if (!uiOnly) {
    for (const screen of screens) {
      const pageId = pageIdOfScreen(doc, screen);
      if (paintByPage.has(pageId)) continue;
      const base64 = doc.format === "page" ? paintLayersBase64(paintDocFor(doc, screen.id)) : paintLayersBase64(doc);
      if (base64) paintByPage.set(pageId, base64);
    }
    if (!screens.length && doc.format === "page") {
      const base64 = paintLayersBase64(doc);
      if (base64) paintByPage.set(SHARED_PAINT_PAGE_ID, base64);
    }
  }
  const paintFiles = new Map();
  for (const [pageId, base64] of paintByPage) {
    const filename = paintFiles.size === 0 ? "painted-layers.png" : `painted-layers-${paintFiles.size + 1}.png`;
    paintFiles.set(pageId, { filename, base64 });
  }
  const hasPaint = paintFiles.size > 0;
  const paintUrls = {};
  for (const [pageId, entry] of paintFiles) paintUrls[pageId] = entry.filename;
  const paintOptions = hasPaint ? { paintUrls, screenId: options.screenId } : { uiOnly, paintBase64: null };
  const base = slug(doc.name || "page");
  const swiftName = `${base}.swift`;
  const uiName = `${base}.ui`;
  const css = exportCss(doc, paintOptions);
  const html = exportHtml(doc, {
    screenId: options.screenId,
    uiOnly,
    stylesheetUrl: "styles.css",
    ...paintOptions,
  });
  const swift = exportSwiftUI(doc, { screenId: options.screenId, uiOnly });
  const uiDocument = `${JSON.stringify(doc, null, 2)}\n`;
  const files = [
    { name: "index.html", data: html },
    { name: "styles.css", data: css },
  ];
  for (const entry of paintFiles.values()) {
    files.push({ name: entry.filename, data: base64ToBytes(entry.base64) });
  }
  files.push({ name: swiftName, data: swift });
  files.push({ name: uiName, data: uiDocument });
  files.push({
    name: "README.md",
    data: bundleReadme({
      doc,
      swiftName,
      uiName,
      uiOnly,
      hasPaint,
      paintFiles: [...paintFiles.values()].map((entry) => entry.filename),
    }),
  });
  return { files, base, swiftName, uiName, uiOnly, hasPaint };
}

export async function exportPageBundle(doc, options = {}) {
  const bundle = buildPageBundle(doc, options);
  const bytes = createZip(bundle.files);
  return {
    blob: new Blob([bytes], { type: "application/zip" }),
    extension: "zip",
    mime: "application/zip",
    files: bundle.files,
  };
}

/* --------------------------------------------------------------- screens PNGs */

function pngBaseName(screen, index) {
  return slug(screen && (screen.name || screen.id)) || `screen-${index + 1}`.slice(0, 40);
}

function pngFileName(doc, screen, index, used) {
  const base = pngBaseName(screen, index);
  let name = `${base}.png`;
  let suffix = 2;
  while (used.has(name)) {
    name = `${base}-${suffix}.png`;
    suffix += 1;
  }
  used.add(name);
  return name;
}

function canvasToPngBytes(canvas) {
  const data = canvas.toDataURL("image/png");
  const base64 = data.split(",")[1] || "";
  return base64ToBytes(base64);
}

function screensForZip(doc) {
  if (!doc || !Array.isArray(doc.screens)) throw new Error("There are no screens to export.");
  return doc.screens.filter(
    (screen) => screen && screen.visible !== false && screen.width > 0 && screen.height > 0,
  );
}

/**
 * Every visible screen as its own 2× PNG, zipped in board order. Each file is
 * named after the screen (a numeric suffix when two names clash), the screen
 * background fills the bitmap, its paint page is fitted behind, and painted
 * layers keep their lock clipping.
 */
export async function exportScreensZip(doc, options = {}) {
  const screens = screensForZip(doc);
  if (!screens.length) throw new Error("There are no visible screens to export.");
  for (const screen of screens) {
    const paintDoc = paintDocFor(doc, screen.id);
    if (paintDoc && Array.isArray(paintDoc.images)) await ensureImages(paintDoc);
  }
  const used = new Set();
  const files = [];
  for (let index = 0; index < screens.length; index += 1) {
    const screen = screens[index];
    const canvas = renderScreenPNGCanvas(doc, screen, { scale: 2 });
    if (!canvas) continue;
    files.push({ name: pngFileName(doc, screen, index, used), data: canvasToPngBytes(canvas) });
  }
  if (!files.length) throw new Error("There are no visible screens to export.");
  const bytes = createZip(files);
  return {
    blob: new Blob([bytes], { type: "application/zip" }),
    extension: "zip",
    mime: "application/zip",
    files,
  };
}

/* --------------------------------------------------------------- dispatch */

export const UI_EXPORT_FORMATS = ["html", "prototype", "swiftui", "pdf", "pngs", "tokens", "ui", "bundle"];

export async function exportUiDocument(doc, format, options = {}) {
  switch (format) {
    case "html":
      return {
        blob: new Blob([exportHtml(doc, options)], { type: "text/html" }),
        extension: "html",
        mime: "text/html",
      };
    case "prototype":
      return {
        blob: new Blob([exportInteractiveHtml(doc)], { type: "text/html" }),
        extension: "html",
        mime: "text/html",
      };
    case "swiftui":
      return {
        blob: new Blob([exportSwiftUI(doc, options)], { type: "text/plain" }),
        extension: "swift",
        mime: "text/plain",
      };
    case "pdf": {
      const blob = await exportScreensPDF(doc);
      return { blob, extension: "pdf", mime: "application/pdf" };
    }
    case "pngs":
      return exportScreensZip(doc, options);
    case "tokens":
      return {
        blob: new Blob([exportDesignTokensJSON(doc)], { type: "application/json" }),
        extension: "tokens.json",
        mime: "application/json",
      };
    case "ui":
      return {
        blob: new Blob([JSON.stringify(doc)], { type: "application/json" }),
        extension: "ui",
        mime: "application/json",
      };
    case "bundle":
      return exportPageBundle(doc, options);
    default:
      throw new Error(`Unknown export format ${JSON.stringify(format)}.`);
  }
}
