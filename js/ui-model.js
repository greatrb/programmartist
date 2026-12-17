// Screens — the .ui document model.
//
// A .ui file is not a screenshot: it is screens of nodes (frames, stacks, text,
// buttons, images), design tokens and reusable components with variants. The
// preview, the HTML/CSS export and the SwiftUI export all read this one
// document, so a change lands everywhere.
//
// spec/ui-format.md is the written contract; keep the two in step.

export const UI_FORMAT = "ui";
export const UI_VERSION = 1;

export const UI_NODE_TYPES = ["frame", "stack", "text", "button", "rect", "image", "instance"];
export const ALIGN = ["start", "center", "end", "stretch"];
export const JUSTIFY = ["start", "center", "end", "between"];
export const FONT_WEIGHTS = ["400", "500", "600", "700"];

export const DEFAULT_TOKENS = {
  color: {
    ink: "#1b1a18",
    canvas: "#f4eee1",
    paper: "#ffffff",
    muted: "#78716a",
    line: "#e2dacb",
    accent: "#b33a2b",
    "accent-ink": "#fffaf2",
    tint: "#f7e3dc",
    ai: "#4a6fa5",
    "ai-tint": "#e7edf6",
    danger: "#a8342a",
  },
  space: { none: 0, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 40, huge: 56 },
  radius: { none: 0, sm: 6, md: 10, lg: 16, pill: 999 },
  size: { caption: 12, label: 14, body: 16, title: 24, display: 40 },
  font: {
    body: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    heading: '"New York", ui-serif, Georgia, "Times New Roman", serif',
  },
};

/** Screen size presets shared by the Screens builder and the page templates. */
export const SCREEN_DEVICES = {
  phone: { width: 390, height: 844, name: "Phone" },
  tablet: { width: 820, height: 1180, name: "Tablet" },
  desktop: { width: 1440, height: 900, name: "Desktop" },
};

const NUMERIC_GROUPS = new Set(["space", "radius", "size"]);
const MAX_NODE_DEPTH = 64;
const TOKEN_PART_RE = /^[a-z0-9-]+$/i;
const UNSAFE_TOKEN_KEYS = new Set([...Object.getOwnPropertyNames(Object.prototype), "prototype"]);

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round2 = (value) => Math.round(value * 100) / 100;

function isTokenPart(value) {
  return typeof value === "string" && TOKEN_PART_RE.test(value) && !UNSAFE_TOKEN_KEYS.has(value);
}

function setOwn(object, key, value) {
  Object.defineProperty(object, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function num(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function str(value, fallback) {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

export function uid(prefix = "id") {
  const time = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${time}-${rand}`;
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

/* ----------------------------------------------------------------- tokens */

export function isTokenRef(value) {
  return typeof value === "string" && /^\$[a-z][a-z0-9-]*\.[a-z0-9-]+$/i.test(value.trim());
}

export function defaultTokens() {
  return cloneDoc(DEFAULT_TOKENS);
}

export function normalizeTokens(raw) {
  const tokens = defaultTokens();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return tokens;
  for (const [group, entries] of Object.entries(raw)) {
    if (!isTokenPart(group)) continue;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) continue;
    if (!Object.prototype.hasOwnProperty.call(tokens, group)) setOwn(tokens, group, {});
    const bucket = tokens[group];
    if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) continue;
    const numeric = NUMERIC_GROUPS.has(group);
    for (const [name, value] of Object.entries(entries)) {
      if (!isTokenPart(name)) continue;
      if (numeric) {
        const number = num(value, typeof value === "string" ? Number.parseFloat(value) : NaN);
        if (Number.isFinite(number)) setOwn(bucket, name, round2(clamp(number, 0, 2000)));
      } else if (typeof value === "string" && value.trim()) {
        setOwn(bucket, name, value.trim());
      }
    }
  }
  return tokens;
}

/** The value behind a token reference ("$color.accent"), or the literal given. */
export function resolveValue(tokens, value) {
  if (isTokenRef(value)) {
    const [group, name] = value.trim().slice(1).split(".");
    if (!isTokenPart(group) || !isTokenPart(name)) return value;
    if (!tokens || typeof tokens !== "object" || !Object.prototype.hasOwnProperty.call(tokens, group)) {
      return value;
    }
    const bucket = tokens[group];
    if (!bucket || typeof bucket !== "object" || !Object.prototype.hasOwnProperty.call(bucket, name)) {
      return value;
    }
    const found = bucket[name];
    return found === undefined ? value : found;
  }
  return value;
}

/* --------------------------------------------------------------- contrast */

export function parseColorValue(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return null;
  if (text === "transparent" || text === "none") return { r: 0, g: 0, b: 0, a: 0 };
  if (text === "white") return { r: 255, g: 255, b: 255, a: 1 };
  if (text === "black") return { r: 0, g: 0, b: 0, a: 1 };
  if (text === "gray" || text === "grey") return { r: 128, g: 128, b: 128, a: 1 };
  if (text.startsWith("#")) {
    const hex = text.slice(1);
    if (!/^[0-9a-f]+$/.test(hex) || ![3, 4, 6, 8].includes(hex.length)) return null;
    const full = hex.length <= 4 ? hex.split("").map((part) => part + part).join("") : hex;
    const alpha = full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1;
    return {
      r: parseInt(full.slice(0, 2), 16),
      g: parseInt(full.slice(2, 4), 16),
      b: parseInt(full.slice(4, 6), 16),
      a: clamp(alpha, 0, 1),
    };
  }
  const fn = text.match(/^rgba?\((.+)\)$/);
  if (fn) {
    const parts = fn[1].replace(/\//g, " ").split(/[,\s]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const channel = (part) => (part.endsWith("%") ? (Number.parseFloat(part) / 100) * 255 : Number.parseFloat(part));
    const r = clamp(channel(parts[0]), 0, 255);
    const g = clamp(channel(parts[1]), 0, 255);
    const b = clamp(channel(parts[2]), 0, 255);
    let a = 1;
    if (parts[3] != null) {
      a = parts[3].endsWith("%") ? Number.parseFloat(parts[3]) / 100 : Number.parseFloat(parts[3]);
    }
    if (![r, g, b, a].every(Number.isFinite)) return null;
    return { r, g, b, a: clamp(a, 0, 1) };
  }
  return null;
}

function resolveColorValue(tokens, value) {
  let raw = value;
  for (let index = 0; index < 4 && typeof raw === "string" && isTokenRef(raw); index += 1) {
    raw = resolveValue(tokens, raw);
  }
  return parseColorValue(raw);
}

function compositeColor(foreground, background) {
  const alpha = foreground.a + background.a * (1 - foreground.a);
  if (alpha <= 0) return { r: 255, g: 255, b: 255, a: 1 };
  return {
    r: (foreground.r * foreground.a + background.r * background.a * (1 - foreground.a)) / alpha,
    g: (foreground.g * foreground.a + background.g * background.a * (1 - foreground.a)) / alpha,
    b: (foreground.b * foreground.a + background.b * background.a * (1 - foreground.a)) / alpha,
    a: alpha,
  };
}

function colorChannel(value) {
  const channel = clamp(value, 0, 255) / 255;
  return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
}

function colorLuminance(color) {
  return 0.2126 * colorChannel(color.r) + 0.7152 * colorChannel(color.g) + 0.0722 * colorChannel(color.b);
}

function contrastBetween(foreground, background) {
  const a = colorLuminance(foreground);
  const b = colorLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function colorToHex(color) {
  const byte = (value) => Math.round(clamp(value, 0, 255)).toString(16).padStart(2, "0");
  return `#${byte(color.r)}${byte(color.g)}${byte(color.b)}`;
}

/** WCAG contrast ratio between two CSS colours (or token references). */
export function contrastRatio(foreground, background, tokens = {}) {
  const fg = resolveColorValue(tokens, foreground);
  const bg = resolveColorValue(tokens, background);
  if (!fg || !bg) return null;
  const opaqueBg = bg.a >= 0.999 ? bg : compositeColor(bg, { r: 255, g: 255, b: 255, a: 1 });
  const text = fg.a >= 0.999 ? fg : compositeColor(fg, opaqueBg);
  return contrastBetween(text, opaqueBg);
}

function findNodeChain(nodes, nodeId, trail = []) {
  for (const node of nodes || []) {
    const next = [...trail, node];
    if (node.id === nodeId) return next;
    if (Array.isArray(node.children)) {
      const found = findNodeChain(node.children, nodeId, next);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Contrast readout for a text or button node: its resolved text colour against
 * the nearest opaque fill behind it, walking up through frames and stacks to
 * the screen background. Returns null for any other node. Never mutates doc.
 */
export function contrastForNode(doc, screenOrId, nodeId) {
  if (!doc) return null;
  const screen =
    screenOrId && typeof screenOrId === "object"
      ? screenOrId
      : screenById(doc, typeof screenOrId === "string" ? screenOrId : null);
  if (!screen) return null;
  const chain = findNodeChain(screen.nodes || [], nodeId);
  if (!chain) return null;
  const node = chain[chain.length - 1];
  if (!node || (node.type !== "text" && node.type !== "button")) return null;
  const tokens = doc.tokens || {};

  let foreground = null;
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const style = chain[index].style || {};
    if (style.color == null) continue;
    const parsed = resolveColorValue(tokens, style.color);
    if (parsed) {
      foreground = parsed;
      break;
    }
  }
  if (!foreground) foreground = resolveColorValue(tokens, "$color.ink") || { r: 27, g: 26, b: 24, a: 1 };

  let background = null;
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const style = chain[index].style || {};
    const fill = style.fill;
    if (fill == null || fill === "transparent" || fill === "none") continue;
    const parsed = resolveColorValue(tokens, fill);
    if (parsed && parsed.a >= 0.999) {
      background = parsed;
      break;
    }
  }
  if (!background) {
    const screenBackground = resolveColorValue(tokens, screen.background);
    if (screenBackground && screenBackground.a >= 0.999) background = screenBackground;
    else if (screenBackground && screenBackground.a > 0) {
      background = compositeColor(screenBackground, { r: 255, g: 255, b: 255, a: 1 });
    } else {
      background = { r: 255, g: 255, b: 255, a: 1 };
    }
  }

  const textColor = foreground.a >= 0.999 ? foreground : compositeColor(foreground, background);
  const ratio = contrastBetween(textColor, background);
  return {
    ratio,
    aaNormal: ratio >= 4.5,
    aaLarge: ratio >= 3,
    aaaNormal: ratio >= 7,
    aaaLarge: ratio >= 4.5,
    foreground: colorToHex(textColor),
    background: colorToHex(background),
    nodeId: node.id,
    type: node.type,
  };
}

/** A token or number as pixels: 16, "16", "$space.md". */
export function resolveNumber(tokens, value, fallback = 0) {
  const resolved = resolveValue(tokens, value);
  if (typeof resolved === "number" && Number.isFinite(resolved)) return resolved;
  if (typeof resolved === "string") {
    const number = Number.parseFloat(resolved);
    if (Number.isFinite(number)) return number;
  }
  return fallback;
}

/* ------------------------------------------------------------------ style */

function styleDimension(value, patch) {
  if (value === null || value === undefined) return patch && value === null ? null : undefined;
  if (typeof value === "number" && Number.isFinite(value)) return round2(clamp(value, 0, 4000));
  if (isTokenRef(value)) return value.trim();
  if (typeof value === "string" && value.trim()) {
    const text = value.trim();
    if (/^-?\d+(\.\d+)?(px)?$/i.test(text)) return round2(clamp(Number.parseFloat(text), 0, 4000));
    if (/^\$/.test(text)) return text;
  }
  return undefined;
}

function styleColor(value, patch) {
  if (value === null || value === undefined) return patch && value === null ? null : undefined;
  if (typeof value === "string" && value.trim()) return value.trim();
  return undefined;
}

/** Clean a node style. With patch: true a null value means "remove this key". */
export function normalizeStyle(raw, options = {}) {
  const patch = options.patch === true;
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const put = (key, value) => {
    if (value === undefined) return;
    if (value === null) {
      if (patch) out[key] = null;
      return;
    }
    out[key] = value;
  };
  if ("fill" in raw) put("fill", styleColor(raw.fill, patch));
  if ("color" in raw) put("color", styleColor(raw.color, patch));
  if ("radius" in raw) put("radius", styleDimension(raw.radius, patch));
  if ("padding" in raw) put("padding", styleDimension(raw.padding, patch));
  if ("gap" in raw) put("gap", styleDimension(raw.gap, patch));
  if ("fontSize" in raw) put("fontSize", styleDimension(raw.fontSize, patch));
  if ("fontFamily" in raw) put("fontFamily", styleColor(raw.fontFamily, patch));
  if ("fontWeight" in raw) {
    const value = raw.fontWeight;
    if (value === null) {
      if (patch) out.fontWeight = null;
    } else if (typeof value === "number" || typeof value === "string") {
      const text = String(value).trim();
      if (isTokenRef(text) || /^[1-9]00$/.test(text)) out.fontWeight = text;
    }
  }
  if ("direction" in raw) {
    const value = String(raw.direction || "").toLowerCase();
    if (value === "row" || value === "column") out.direction = value;
  }
  if ("align" in raw) {
    const value = String(raw.align || "").toLowerCase();
    if (ALIGN.includes(value)) out.align = value;
  }
  if ("justify" in raw) {
    const value = String(raw.justify || "").toLowerCase();
    if (JUSTIFY.includes(value)) out.justify = value;
  }
  if ("opacity" in raw) {
    const value = raw.opacity === null ? null : typeof raw.opacity === "number" ? clamp(raw.opacity, 0, 1) : undefined;
    if (value === null) {
      if (patch) out.opacity = null;
    } else if (value !== undefined) out.opacity = round2(value);
  }
  if ("fit" in raw) {
    const value = String(raw.fit || "").toLowerCase();
    if (["cover", "contain", "fill"].includes(value)) out.fit = value;
  }
  if ("border" in raw) {
    const value = raw.border;
    if (value === null) {
      if (patch) out.border = null;
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      const width = round2(clamp(num(value.width, 1), 0, 24));
      const color = styleColor(value.color, false) || "$color.line";
      if (width <= 0) {
        if (patch) out.border = null;
      } else {
        out.border = { width, color };
      }
    }
  }
  return out;
}

export function applyStylePatch(base, patch) {
  const out = { ...(base || {}) };
  if (!patch || typeof patch !== "object") return out;
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else if (value !== undefined) out[key] = value;
  }
  return out;
}

/* ------------------------------------------------------------------ nodes */

export const NODE_DEFAULTS = {
  frame: {
    w: 220,
    h: 140,
    name: "Frame",
    style: { fill: "$color.paper", radius: "$radius.lg" },
  },
  stack: {
    w: 240,
    h: 160,
    name: "Stack",
    style: {
      fill: "transparent",
      direction: "column",
      gap: "$space.sm",
      padding: "$space.lg",
      align: "stretch",
      justify: "start",
    },
  },
  text: {
    w: 200,
    h: 28,
    name: "Text",
    text: "Text",
    style: { color: "$color.ink", fontSize: "$size.body", fontWeight: "400", fontFamily: "$font.body" },
  },
  button: {
    w: 160,
    h: 48,
    name: "Button",
    text: "Button",
    style: {
      fill: "$color.accent",
      color: "$color.accent-ink",
      radius: "$radius.pill",
      fontSize: "$size.body",
      fontWeight: "600",
      fontFamily: "$font.body",
    },
  },
  rect: {
    w: 120,
    h: 80,
    name: "Rect",
    style: { fill: "$color.ink", radius: "$radius.sm" },
  },
  image: {
    w: 200,
    h: 140,
    name: "Image",
    src: "",
    style: { radius: "$radius.md", fit: "cover" },
  },
  instance: {
    w: 168,
    h: 48,
    name: "Instance",
    style: {},
  },
};

const CONTAINERS = new Set(["frame", "stack"]);

/** A fresh, valid node with sensible defaults — what the dock and the agent add. */
export function createNode(type, options = {}) {
  const kind = UI_NODE_TYPES.includes(type) ? type : "text";
  const defaults = NODE_DEFAULTS[kind];
  const rawRect = options.rect || {};
  const style = applyStylePatch(defaults.style || {}, normalizeStyle(options.style || {}));
  const node = {
    id: str(options.id, uid(kind)),
    type: kind,
    name: str(options.name, defaults.name),
    rect: {
      x: round2(num(rawRect.x, 0)),
      y: round2(num(rawRect.y, 0)),
      w: round2(clamp(num(rawRect.w, defaults.w), 1, 4000)),
      h: round2(clamp(num(rawRect.h, defaults.h), 1, 4000)),
    },
    style,
  };
  if (kind === "text" || kind === "button") {
    node.text = typeof options.text === "string" ? options.text : defaults.text;
  }
  if (kind === "image") {
    node.src = typeof options.src === "string" ? options.src.trim() : "";
    if (typeof options.altText === "string") node.altText = options.altText.trim().slice(0, 250);
    if (typeof options.paintLayerId === "string" && options.paintLayerId.trim()) {
      node.paintLayerId = options.paintLayerId.trim();
    }
  }
  if (CONTAINERS.has(kind)) node.children = [];
  if (kind === "frame" || kind === "button") {
    if (typeof options.linkScreenId === "string" && options.linkScreenId.trim()) {
      node.linkScreenId = options.linkScreenId.trim().slice(0, 80);
    }
  }
  if (kind === "instance") {
    node.componentId = str(options.componentId, "");
    node.variantId = str(options.variantId, "");
    node.props = normalizeProps(options.props);
    if (typeof options.paintLayerId === "string" && options.paintLayerId.trim()) {
      node.paintLayerId = options.paintLayerId.trim();
    }
    if (typeof options.src === "string" && options.src.trim()) node.src = options.src.trim();
  }
  if (options.visible === false) node.visible = false;
  if (options.locked === true) node.locked = true;
  return node;
}

function normalizeProps(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (!/^[a-z][a-zA-Z0-9_]*$/.test(key)) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      out[key] = String(value);
    }
  }
  return out;
}

function normalizeId(raw, prefix, seen, fail, strictIds) {
  let id = str(raw, uid(prefix));
  if (seen.has(id)) {
    if (strictIds) fail(`Two nodes share the id ${JSON.stringify(id)}.`);
    id = uid(prefix);
  }
  seen.add(id);
  return id;
}

/**
 * Clean one node. options.components is a Map of components by id so an
 * instance can be checked; options.seen collects ids to keep them unique.
 */
export function normalizeNode(input, options = {}) {
  const fail = options.fail || ((message) => {
    throw new Error(message);
  });
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("A node must be an object.");
  const depth = Number.isFinite(options.depth) ? options.depth : 0;
  if (depth > MAX_NODE_DEPTH) fail("Nodes are nested too deeply.");
  const type = String(input.type || "").toLowerCase();
  if (!UI_NODE_TYPES.includes(type)) {
    fail(`Unknown node type ${JSON.stringify(input.type ?? null)}. Use ${UI_NODE_TYPES.join(", ")}.`);
  }
  const defaults = NODE_DEFAULTS[type];
  const seen = options.seen || new Set();
  const id = normalizeId(input.id, type, seen, fail, options.strictIds === true);
  const rawRect = input.rect && typeof input.rect === "object" ? input.rect : {};
  const rect = {
    x: round2(clamp(num(rawRect.x, 0), -4000, 8000)),
    y: round2(clamp(num(rawRect.y, 0), -4000, 8000)),
    w: round2(clamp(num(rawRect.w, defaults.w), 1, 4000)),
    h: round2(clamp(num(rawRect.h, defaults.h), 1, 4000)),
  };
  const node = {
    id,
    type,
    name: str(input.name, defaults.name).slice(0, 60),
    rect,
    style: normalizeStyle(input.style || {}),
  };
  if (input.visible === false) node.visible = false;
  if (input.locked === true) node.locked = true;
  if ((type === "frame" || type === "button") && typeof input.linkScreenId === "string" && input.linkScreenId.trim()) {
    node.linkScreenId = input.linkScreenId.trim().slice(0, 80);
  }
  if (type === "text" || type === "button") {
    node.text = typeof input.text === "string" ? input.text : defaults.text || "";
  }
  if (type === "image") {
    node.src = typeof input.src === "string" ? input.src.trim() : "";
    if (typeof input.altText === "string") node.altText = input.altText.trim().slice(0, 250);
    if (typeof input.paintLayerId === "string" && input.paintLayerId.trim()) {
      node.paintLayerId = input.paintLayerId.trim();
    }
  }
  if (CONTAINERS.has(type)) {
    node.children = [];
    const rawChildren = Array.isArray(input.children) ? input.children : [];
    rawChildren.forEach((rawChild, index) => {
      try {
        node.children.push(normalizeNode(rawChild, { ...options, seen, depth: depth + 1 }));
      } catch (error) {
        if (options.strict) fail(`children[${index}]: ${error.message}`);
        console.warn("Screens dropped a node:", error.message);
      }
    });
  }
  if (type === "instance") {
    const components = options.components;
    const componentId = str(input.componentId, "");
    if (!componentId) fail("An instance needs a componentId.");
    const component = components && components.get ? components.get(componentId) : null;
    if (components && !component) {
      fail(`Unknown componentId ${JSON.stringify(componentId)}. Components: ${[...components.keys()].join(", ")}.`);
    }
    node.componentId = componentId;
    const wanted = str(input.variantId, "");
    const variants = component ? component.variants : [];
    const match = variants.find((variant) => variant.id === wanted);
    node.variantId = match ? match.id : variants[0] ? variants[0].id : wanted || "default";
    node.props = normalizeProps(input.props);
    if (typeof input.paintLayerId === "string" && input.paintLayerId.trim()) {
      node.paintLayerId = input.paintLayerId.trim();
    }
    if (typeof input.src === "string" && input.src.trim()) node.src = input.src.trim();
  }
  return node;
}

/* ------------------------------------------------------------- components */

export function normalizeVariant(raw, index, seen) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("A variant must be an object.");
  }
  let id = str(raw.id, `variant-${index + 1}`);
  if (seen.has(id)) id = uid("variant");
  seen.add(id);
  return {
    id,
    name: str(raw.name, `Variant ${index + 1}`).slice(0, 40),
    props: normalizeProps(raw.props),
    style: normalizeStyle(raw.style || {}, { patch: true }),
    textStyle: normalizeStyle(raw.textStyle || {}, { patch: true }),
  };
}

export function normalizeComponent(input, options = {}) {
  const fail = options.fail || ((message) => {
    throw new Error(message);
  });
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("A component must be an object.");
  const id = str(input.id, uid("cmp"));
  if (!input.root || typeof input.root !== "object") fail("A component needs a root node.");
  const templateSeen = new Set();
  const root = normalizeNode(input.root, {
    ...options,
    seen: templateSeen,
    strictIds: true,
    strict: true,
  });
  root.rect.x = 0;
  root.rect.y = 0;
  const seenVariants = new Set();
  const variants = [];
  const rawVariants = Array.isArray(input.variants) ? input.variants : [];
  rawVariants.forEach((raw, index) => {
    try {
      variants.push(normalizeVariant(raw, index, seenVariants));
    } catch (error) {
      fail(`variants[${index}]: ${error.message}`);
    }
  });
  if (!variants.length) {
    variants.push({ id: "default", name: "Default", props: {}, style: {}, textStyle: {} });
  }
  return {
    id,
    name: str(input.name, "Component").slice(0, 60),
    description: str(input.description, "").slice(0, 140),
    root,
    variants,
  };
}

/* --------------------------------------------------------------- document */

function normalizeScreen(raw, options) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("A screen must be an object.");
  }
  const fail = options.fail;
  let id = str(raw.id, uid("screen"));
  if (options.seenScreens.has(id)) {
    if (options.strict) fail(`Two screens share the id ${JSON.stringify(id)}.`);
    id = uid("screen");
  }
  options.seenScreens.add(id);
  const width = Math.round(clamp(num(raw.width, 390), 120, 2400));
  const height = Math.round(clamp(num(raw.height, 844), 120, 2400));
  const background = str(raw.background, "$color.canvas");
  const nodes = [];
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  rawNodes.forEach((rawNode, index) => {
    try {
      nodes.push(
        normalizeNode(rawNode, {
          seen: options.seenNodes,
          components: options.components,
          strict: options.strict,
          fail,
        }),
      );
    } catch (error) {
      if (options.strict) fail(`nodes[${index}]: ${error.message}`);
      console.warn("Screens dropped a node:", error.message);
    }
  });
  const screen = {
    id,
    name: str(raw.name, "Screen").slice(0, 60),
    width,
    height,
    background,
    nodes,
  };
  if (raw.visible === false) screen.visible = false;
  if (raw.locked === true) screen.locked = true;
  if (typeof raw.paintPageId === "string" && raw.paintPageId.trim()) {
    screen.paintPageId = raw.paintPageId.trim().slice(0, 80);
  }
  return screen;
}

export function normalizeUiDocument(input, options = {}) {
  const repair = options.repair !== false;
  const fail = (message) => {
    throw new Error(message);
  };
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("A .ui document must be a JSON object.");
  }
  if (input.format !== UI_FORMAT) {
    fail(`Not a .ui document (format is ${JSON.stringify(input.format ?? null)}).`);
  }
  const version = num(input.version, 0);
  if (!version) fail("This document has no version number.");
  if (version > UI_VERSION) {
    fail(`This .ui document was made with Screens v${version}; this build reads v${UI_VERSION}.`);
  }
  const doc = {
    format: UI_FORMAT,
    version: UI_VERSION,
    name: str(input.name, "Untitled").slice(0, 80),
    tokens: normalizeTokens(input.tokens),
    components: [],
    screens: [],
  };

  const componentsById = new Map();
  const rawComponents = Array.isArray(input.components) ? input.components : [];
  rawComponents.forEach((raw, index) => {
    try {
      const component = normalizeComponent(raw, { components: componentsById, fail });
      if (componentsById.has(component.id)) {
        throw new Error(`Two components share the id ${JSON.stringify(component.id)}.`);
      }
      componentsById.set(component.id, component);
      doc.components.push(component);
    } catch (error) {
      if (!repair) fail(`components[${index}]: ${error.message}`);
      console.warn("Screens dropped a component:", error.message);
    }
  });

  const seenScreens = new Set();
  const seenNodes = new Set();
  const rawScreens = Array.isArray(input.screens) ? input.screens : [];
  rawScreens.forEach((raw, index) => {
    try {
      doc.screens.push(
        normalizeScreen(raw, {
          seenScreens,
          seenNodes,
          components: componentsById,
          strict: !repair,
          fail,
        }),
      );
    } catch (error) {
      if (!repair) fail(`screens[${index}]: ${error.message}`);
      console.warn("Screens dropped a screen:", error.message);
    }
  });

  if (!doc.screens.length) {
    if (!repair) fail("A document needs at least one screen.");
    doc.screens.push(
      normalizeScreen(
        { id: "screen-1", name: "Screen 1", width: 390, height: 844, nodes: [] },
        { seenScreens, seenNodes, components: componentsById, strict: false, fail },
      ),
    );
  }
  return doc;
}

/* --------------------------------------------------------------- starters */

export function starterComponents() {
  const labelTemplate = (id, w, h, extra = {}) => ({
    id,
    type: "text",
    name: "Label",
    rect: { x: 0, y: 0, w, h },
    text: "{label}",
    style: {
      fontSize: "$size.body",
      fontWeight: "600",
      fontFamily: "$font.body",
      align: "center",
      ...extra,
    },
  });

  const button = {
    id: "cmp-button",
    name: "Button",
    description: "Primary action. Label prop, three variants.",
    root: {
      id: "btn-root",
      type: "stack",
      name: "Button",
      rect: { x: 0, y: 0, w: 168, h: 48 },
      style: {
        fill: "$color.accent",
        color: "$color.accent-ink",
        radius: "$radius.pill",
        padding: "$space.md",
        gap: "$space.sm",
        direction: "row",
        align: "center",
        justify: "center",
      },
      children: [labelTemplate("btn-label", 120, 22)],
    },
    variants: [
      { id: "primary", name: "Primary", props: { label: "Continue" }, style: {} },
      {
        id: "quiet",
        name: "Quiet",
        props: { label: "Cancel" },
        style: { fill: "transparent", color: "$color.ink", border: { width: 1, color: "$color.line" } },
      },
      {
        id: "danger",
        name: "Danger",
        props: { label: "Delete" },
        style: { fill: "$color.danger", color: "$color.accent-ink" },
      },
    ],
  };

  const card = {
    id: "cmp-card",
    name: "Card",
    description: "A titled card. Title and body props, paper or ink.",
    root: {
      id: "card-root",
      type: "stack",
      name: "Card",
      rect: { x: 0, y: 0, w: 342, h: 170 },
      style: {
        fill: "$color.paper",
        color: "$color.ink",
        radius: "$radius.lg",
        padding: "$space.xl",
        gap: "$space.sm",
        direction: "column",
        align: "start",
        justify: "center",
        border: { width: 1, color: "$color.line" },
      },
      children: [
        {
          id: "card-title",
          type: "text",
          name: "Title",
          rect: { x: 0, y: 0, w: 294, h: 30 },
          text: "{title}",
          style: {
            fontSize: "$size.title",
            fontWeight: "600",
            fontFamily: "$font.heading",
            color: "$color.ink",
          },
        },
        {
          id: "card-body",
          type: "text",
          name: "Body",
          rect: { x: 0, y: 0, w: 294, h: 64 },
          text: "{body}",
          style: {
            fontSize: "$size.body",
            fontWeight: "400",
            fontFamily: "$font.body",
            color: "$color.muted",
          },
        },
      ],
    },
    variants: [
      {
        id: "paper",
        name: "Paper",
        props: { title: "Card title", body: "Supporting copy goes here." },
        style: {},
      },
      {
        id: "ink",
        name: "Ink",
        props: { title: "Card title", body: "Supporting copy goes here." },
        style: { fill: "$color.ink", border: null },
        textStyle: { color: "$color.canvas" },
      },
    ],
  };

  const badge = {
    id: "cmp-badge",
    name: "Badge",
    description: "A small pill label. Label prop, accent or AI.",
    root: {
      id: "badge-root",
      type: "stack",
      name: "Badge",
      rect: { x: 0, y: 0, w: 96, h: 26 },
      style: {
        fill: "$color.tint",
        radius: "$radius.pill",
        padding: "$space.xs",
        direction: "row",
        align: "center",
        justify: "center",
      },
      children: [
        {
          id: "badge-label",
          type: "text",
          name: "Label",
          rect: { x: 0, y: 0, w: 84, h: 16 },
          text: "{label}",
          style: {
            fontSize: "$size.caption",
            fontWeight: "600",
            fontFamily: "$font.body",
            color: "$color.accent",
            align: "center",
          },
        },
      ],
    },
    variants: [
      { id: "accent", name: "Accent", props: { label: "New" }, style: {} },
      {
        id: "ai",
        name: "AI",
        props: { label: "AI-ready" },
        style: { fill: "$color.ai-tint" },
        textStyle: { color: "$color.ai" },
      },
    ],
  };

  return [button, card, badge];
}

export function starterDesktopScreen() {
  return {
    id: "screen-desktop",
    name: "Desktop landing",
    width: SCREEN_DEVICES.desktop.width,
    height: SCREEN_DEVICES.desktop.height,
    background: "$color.canvas",
    nodes: [
      {
        id: "desk-brand",
        type: "text",
        name: "Brand",
        rect: { x: 64, y: 40, w: 220, h: 34 },
        text: "Paint",
        style: {
          fontSize: "$size.title",
          fontWeight: "600",
          fontFamily: "$font.heading",
          color: "$color.ink",
        },
      },
      {
        id: "desk-nav",
        type: "text",
        name: "Navigation",
        rect: { x: 960, y: 46, w: 416, h: 24 },
        text: "Screens   Tokens   Export",
        style: {
          fontSize: "$size.label",
          fontWeight: "500",
          fontFamily: "$font.body",
          color: "$color.muted",
          align: "end",
        },
      },
      {
        id: "desk-kicker",
        type: "text",
        name: "Kicker",
        rect: { x: 64, y: 170, w: 320, h: 20 },
        text: "DESKTOP TEMPLATE",
        style: {
          fontSize: "$size.caption",
          fontWeight: "600",
          fontFamily: "$font.body",
          color: "$color.accent",
        },
      },
      {
        id: "desk-title",
        type: "text",
        name: "Title",
        rect: { x: 64, y: 200, w: 620, h: 170 },
        text: "Design in frames.\nShip in code.",
        style: {
          fontSize: "$size.display",
          fontWeight: "600",
          fontFamily: "$font.heading",
          color: "$color.ink",
        },
      },
      {
        id: "desk-body",
        type: "text",
        name: "Intro",
        rect: { x: 64, y: 390, w: 560, h: 72 },
        text: "A desktop starter built from the same tokens and components as every other screen, ready to edit and export.",
        style: {
          fontSize: "$size.body",
          fontWeight: "400",
          fontFamily: "$font.body",
          color: "$color.muted",
        },
      },
      {
        id: "desk-cta",
        type: "instance",
        name: "Primary button",
        rect: { x: 64, y: 486, w: 190, h: 48 },
        style: {},
        componentId: "cmp-button",
        variantId: "primary",
        props: { label: "Start a screen" },
      },
      {
        id: "desk-quiet",
        type: "instance",
        name: "Quiet button",
        rect: { x: 270, y: 486, w: 180, h: 48 },
        style: {},
        componentId: "cmp-button",
        variantId: "quiet",
        props: { label: "Browse the kit" },
      },
      {
        id: "desk-foot",
        type: "text",
        name: "Footer",
        rect: { x: 64, y: 820, w: 600, h: 18 },
        text: "One document · two painters · four exports",
        style: {
          fontSize: "$size.caption",
          fontWeight: "500",
          fontFamily: "$font.body",
          color: "$color.muted",
        },
      },
      {
        id: "desk-panel",
        type: "frame",
        name: "Preview panel",
        rect: { x: 760, y: 150, w: 616, h: 520 },
        style: {
          fill: "$color.paper",
          radius: "$radius.lg",
          border: { width: 1, color: "$color.line" },
        },
        children: [
          {
            id: "desk-panel-kicker",
            type: "text",
            name: "Panel kicker",
            rect: { x: 32, y: 32, w: 300, h: 18 },
            text: "TEMPLATE DESIGN",
            style: {
              fontSize: "$size.caption",
              fontWeight: "600",
              fontFamily: "$font.body",
              color: "$color.accent",
            },
          },
          {
            id: "desk-panel-title",
            type: "text",
            name: "Panel title",
            rect: { x: 32, y: 62, w: 520, h: 56 },
            text: "Desktop landing",
            style: {
              fontSize: "$size.display",
              fontWeight: "600",
              fontFamily: "$font.heading",
              color: "$color.ink",
            },
          },
          {
            id: "desk-panel-body",
            type: "text",
            name: "Panel copy",
            rect: { x: 32, y: 136, w: 520, h: 64 },
            text: "Resize, restyle or replace anything. Every color, space and type size comes from tokens.",
            style: {
              fontSize: "$size.body",
              fontWeight: "400",
              fontFamily: "$font.body",
              color: "$color.muted",
            },
          },
          {
            id: "desk-panel-card-tokens",
            type: "instance",
            name: "Tokens card",
            rect: { x: 32, y: 236, w: 264, h: 170 },
            style: {},
            componentId: "cmp-card",
            variantId: "paper",
            props: {
              title: "Tokens",
              body: "Change a value once and every screen follows.",
            },
          },
          {
            id: "desk-panel-card-handoff",
            type: "instance",
            name: "Handoff card",
            rect: { x: 320, y: 236, w: 264, h: 170 },
            style: {},
            componentId: "cmp-card",
            variantId: "paper",
            props: {
              title: "Handoff",
              body: "Copy HTML, CSS or SwiftUI for any screen.",
            },
          },
          {
            id: "desk-panel-btn",
            type: "instance",
            name: "Panel button",
            rect: { x: 32, y: 432, w: 190, h: 48 },
            style: {},
            componentId: "cmp-button",
            variantId: "primary",
            props: { label: "Start a screen" },
          },
        ],
      },
    ],
  };
}

export function starterScreen() {
  return {
    id: "screen-welcome",
    name: "Welcome",
    width: 390,
    height: 844,
    background: "$color.canvas",
    nodes: [
      {
        id: "scr-kicker",
        type: "text",
        name: "Kicker",
        rect: { x: 24, y: 56, w: 280, h: 18 },
        text: "STUDIO · SCREEN BUILDER",
        style: {
          fontSize: "$size.caption",
          fontWeight: "600",
          fontFamily: "$font.body",
          color: "$color.accent",
        },
      },
      {
        id: "scr-title",
        type: "text",
        name: "Title",
        rect: { x: 24, y: 82, w: 342, h: 140 },
        text: "Design in frames.\nShip in code.",
        style: {
          fontSize: "$size.display",
          fontWeight: "600",
          fontFamily: "$font.heading",
          color: "$color.ink",
        },
      },
      {
        id: "scr-body",
        type: "text",
        name: "Intro",
        rect: { x: 24, y: 238, w: 342, h: 72 },
        text: "A screen builder for humans and agents. Tokens, components and variants, exported as HTML/CSS and SwiftUI.",
        style: {
          fontSize: "$size.body",
          fontWeight: "400",
          fontFamily: "$font.body",
          color: "$color.muted",
        },
      },
      {
        id: "scr-cta",
        type: "instance",
        name: "Primary button",
        rect: { x: 24, y: 332, w: 170, h: 48 },
        style: {},
        componentId: "cmp-button",
        variantId: "primary",
        props: { label: "Start a screen" },
      },
      {
        id: "scr-quiet",
        type: "instance",
        name: "Quiet button",
        rect: { x: 204, y: 332, w: 162, h: 48 },
        style: {},
        componentId: "cmp-button",
        variantId: "quiet",
        props: { label: "Browse the kit" },
      },
      {
        id: "scr-card-tokens",
        type: "instance",
        name: "Tokens card",
        rect: { x: 24, y: 420, w: 342, h: 170 },
        style: {},
        componentId: "cmp-card",
        variantId: "paper",
        props: {
          title: "Tokens",
          body: "Change a value once; every screen, preview and export follows.",
        },
      },
      {
        id: "scr-card-handoff",
        type: "instance",
        name: "Handoff card",
        rect: { x: 24, y: 606, w: 342, h: 170 },
        style: {},
        componentId: "cmp-card",
        variantId: "paper",
        props: {
          title: "Handoff",
          body: "Copy HTML, CSS or SwiftUI for any screen, straight from the document.",
        },
      },
      {
        id: "scr-foot",
        type: "text",
        name: "Footer",
        rect: { x: 24, y: 800, w: 342, h: 18 },
        text: "One document · two painters · four exports",
        style: {
          fontSize: "$size.caption",
          fontWeight: "500",
          fontFamily: "$font.body",
          color: "$color.muted",
        },
      },
    ],
  };
}

export function createUiDocument(options = {}) {
  const raw = {
    format: UI_FORMAT,
    version: UI_VERSION,
    name: str(options.name, "Untitled"),
    tokens: options.tokens || defaultTokens(),
    components: Array.isArray(options.components) ? options.components : starterComponents(),
    screens: Array.isArray(options.screens) ? options.screens : [starterScreen()],
  };
  return normalizeUiDocument(raw, { repair: false });
}

/* ------------------------------------------------------------ resolution */

export function findComponent(doc, id) {
  return (doc.components || []).find((component) => component.id === id) || null;
}

export function findVariant(component, id) {
  if (!component) return null;
  return component.variants.find((variant) => variant.id === id) || component.variants[0] || null;
}

function substitute(text, props) {
  return String(text ?? "").replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (match, key) => {
    if (!Object.prototype.hasOwnProperty.call(props, key)) return match;
    return String(props[key]);
  });
}

export function resolveInstance(doc, node) {
  const component = findComponent(doc, node.componentId);
  if (!component) {
    return {
      id: node.id,
      type: "frame",
      name: node.name || "Missing component",
      rect: { ...node.rect },
      style: { fill: "$color.line", radius: "$radius.md" },
      children: [],
    };
  }
  const variant = findVariant(component, node.variantId);
  const root = cloneDoc(component.root);
  root.id = node.id;
  root.name = node.name || component.name;
  root.rect = { x: node.rect.x, y: node.rect.y, w: node.rect.w, h: node.rect.h };
  root.style = applyStylePatch(applyStylePatch(root.style || {}, variant ? variant.style : {}), node.style || {});
  const props = { ...(variant ? variant.props : {}), ...(node.props || {}) };
  const rewrite = (item, isRoot) => {
    if (!isRoot) item.id = `${node.id}/${item.id}`;
    if (item.type === "image") {
      // An instance may name a painted layer (or URL) for the image slots in
      // its component template, instead of the template's own source.
      if (node.paintLayerId) {
        item.paintLayerId = node.paintLayerId;
        item.src = "";
      } else if (node.src) {
        item.src = node.src;
        delete item.paintLayerId;
      }
    }
    if (item.type === "text" || item.type === "button") {
      item.text = substitute(item.text, props);
    }
    if (item.type === "text" && variant && variant.textStyle) {
      item.style = applyStylePatch(item.style || {}, variant.textStyle);
    }
    if (Array.isArray(item.children)) item.children = item.children.map((child) => rewrite(child, false));
    return item;
  };
  return rewrite(root, true);
}

export function resolveNode(doc, node) {
  if (node.type === "instance") return resolveInstance(doc, node);
  const out = cloneDoc(node);
  if (Array.isArray(node.children)) out.children = node.children.map((child) => resolveNode(doc, child));
  return out;
}

/**
 * Replace an instance with the resolved frame it shows: same position and
 * size, its variant patches, props and style overrides baked into ordinary
 * nodes. Returns the new frame's id; throws when it is not an instance or is
 * locked.
 */
export function detachInstance(doc, nodeId) {
  const path = findNodePath(doc, nodeId);
  if (!path) throw new Error(`Unknown node id ${JSON.stringify(nodeId)}.`);
  if (path.node.type !== "instance") {
    throw new Error("Only a component instance can be detached.");
  }
  if (nodeLockInfo(path.screen, nodeId).locked) {
    throw new Error(`"${path.node.name || "Instance"}" is locked. Unlock it in Layers first.`);
  }
  const original = path.node;
  const resolved = resolveNode(doc, original);
  const detached = {
    ...resolved,
    id: original.id,
    type: "frame",
    name: original.name || resolved.name || "Detached",
    rect: { x: original.rect.x, y: original.rect.y, w: original.rect.w, h: original.rect.h },
    style: cloneDoc(resolved.style || {}),
    children: Array.isArray(resolved.children) ? resolved.children : [],
  };
  if (original.locked === true) detached.locked = true;
  else delete detached.locked;
  if (original.visible === false) detached.visible = false;
  else delete detached.visible;
  if (original.type === "instance") {
    delete detached.componentId;
    delete detached.variantId;
    delete detached.props;
    delete detached.src;
    delete detached.paintLayerId;
  }
  path.list[path.index] = detached;
  return { op: "detach", id: detached.id, name: detached.name, screenId: path.screen.id };
}

/* --------------------------------------------------------------- layout */

function placeChildren(node, tokens) {
  const children = Array.isArray(node.children) ? node.children : [];
  if (node.type !== "stack") {
    return children.map((child) => ({
      node: child,
      x: child.rect.x,
      y: child.rect.y,
      w: child.rect.w,
      h: child.rect.h,
    }));
  }
  const style = node.style || {};
  const padding = resolveNumber(tokens, style.padding, 0);
  const gap = resolveNumber(tokens, style.gap, 0);
  const row = style.direction === "row";
  const align = ALIGN.includes(style.align) ? style.align : "start";
  const justify = JUSTIFY.includes(style.justify) ? style.justify : "start";
  const innerW = Math.max(0, node.rect.w - padding * 2);
  const innerH = Math.max(0, node.rect.h - padding * 2);
  const sizes = children.map((child) => ({ w: child.rect.w, h: child.rect.h }));
  if (align === "stretch") {
    for (const size of sizes) {
      if (row) size.h = innerH;
      else size.w = innerW;
    }
  }
  const mainKey = row ? "w" : "h";
  const crossKey = row ? "h" : "w";
  const innerMain = row ? innerW : innerH;
  const innerCross = row ? innerH : innerW;
  const total =
    sizes.reduce((sum, size) => sum + size[mainKey], 0) + gap * Math.max(0, children.length - 1);
  let cursor = 0;
  let extraGap = gap;
  if (justify === "center") cursor = (innerMain - total) / 2;
  else if (justify === "end") cursor = innerMain - total;
  else if (justify === "between" && children.length > 1) {
    extraGap = gap + Math.max(0, (innerMain - total) / (children.length - 1));
  }
  return children.map((child, index) => {
    const size = sizes[index];
    const free = innerCross - size[crossKey];
    let cross = 0;
    if (align === "center") cross = free / 2;
    else if (align === "end") cross = free;
    const main = cursor;
    cursor += size[mainKey] + extraGap;
    return {
      node: child,
      x: padding + (row ? main : cross),
      y: padding + (row ? cross : main),
      w: size.w,
      h: size.h,
    };
  });
}

/** Every resolved node of a screen, by id, with its position in screen pixels. */
export function layoutScreen(doc, screen) {
  const map = new Map();
  const root = {
    id: screen.id,
    type: "frame",
    rect: { x: 0, y: 0, w: screen.width, h: screen.height },
    style: {},
    children: (screen.nodes || []).map((node) => resolveNode(doc, node)),
  };
  const walk = (node, x, y, w, h) => {
    map.set(node.id, { x: round2(x), y: round2(y), w: round2(w), h: round2(h) });
    const shaped = { ...node, rect: { x: node.rect.x, y: node.rect.y, w, h } };
    for (const placed of placeChildren(shaped, doc.tokens)) {
      walk(placed.node, x + placed.x, y + placed.y, placed.w, placed.h);
    }
  };
  walk(root, 0, 0, screen.width, screen.height);
  return map;
}

/** Is a node locked (itself, an ancestor frame, or its screen)? */
export function nodeLockInfo(screen, nodeId) {
  if (!screen) return { found: false, locked: false, inherited: false, self: false, screen: false };
  const visit = (nodes, inherited) => {
    for (const node of nodes || []) {
      if (node.id === nodeId) {
        const screenLocked = screen.locked === true;
        const inheritedLock = inherited || screenLocked;
        return {
          found: true,
          locked: inheritedLock || node.locked === true,
          inherited: inheritedLock,
          self: node.locked === true,
          screen: screenLocked,
        };
      }
      if (Array.isArray(node.children)) {
        const found = visit(node.children, inherited || screen.locked === true || node.locked === true);
        if (found) return found;
      }
    }
    return null;
  };
  return visit(screen.nodes, false) || { found: false, locked: false, inherited: false, self: false, screen: false };
}

/**
 * The areas of the painted page covered by locked, visible UI frames (and
 * locked screens). Paint strokes are kept out of these rects in Paint and in
 * every paint export.
 */
export function lockedUiRects(doc) {
  if (!doc || !doc.canvas || !Array.isArray(doc.screens)) return [];
  const rects = [];
  const canvasW = doc.canvas.width;
  const canvasH = doc.canvas.height;
  for (const screen of doc.screens) {
    if (screen.visible === false) continue;
    if (!(screen.width > 0) || !(screen.height > 0)) continue;
    const scale = Math.min(canvasW / screen.width, canvasH / screen.height);
    if (!(scale > 0)) continue;
    const ox = (canvasW - screen.width * scale) / 2;
    const oy = (canvasH - screen.height * scale) / 2;
    const mapRect = (rect) => ({
      x: round2(ox + rect.x * scale),
      y: round2(oy + rect.y * scale),
      w: round2(rect.w * scale),
      h: round2(rect.h * scale),
    });
    if (screen.locked === true) {
      rects.push(mapRect({ x: 0, y: 0, w: screen.width, h: screen.height }));
      continue;
    }
    const layout = layoutScreen(doc, screen);
    const visit = (nodes) => {
      for (const node of nodes || []) {
        if (node.locked === true && node.type === "frame") {
          if (node.visible !== false) rects.push(mapRect(layout.get(node.id) || node.rect));
          continue;
        }
        if (node.visible === false) continue;
        if (Array.isArray(node.children)) visit(node.children);
      }
    };
    visit(screen.nodes);
  }
  return rects;
}

/* --------------------------------------------------------------- lookup */

export function screenById(doc, id) {
  return (doc.screens || []).find((screen) => screen.id === id) || doc.screens[0] || null;
}

export function findNodePath(doc, id, preferredScreenId) {
  const screens = preferredScreenId
    ? [
        ...doc.screens.filter((screen) => screen.id === preferredScreenId),
        ...doc.screens.filter((screen) => screen.id !== preferredScreenId),
      ]
    : doc.screens;
  for (const screen of screens) {
    const found = searchNodes(screen.nodes, null, screen, id);
    if (found) return found;
  }
  return null;
}

function searchNodes(list, parent, screen, id) {
  for (let index = 0; index < list.length; index += 1) {
    const node = list[index];
    if (node.id === id) return { screen, parent, node, index, list };
    if (Array.isArray(node.children)) {
      const found = searchNodes(node.children, node, screen, id);
      if (found) return found;
    }
  }
  return null;
}

export function flattenNodes(nodes, depth = 0, out = []) {
  for (const node of nodes || []) {
    out.push({ node, depth });
    if (Array.isArray(node.children)) flattenNodes(node.children, depth + 1, out);
  }
  return out;
}

export function makeComponentFromNode(doc, nodeId, options = {}) {
  const path = findNodePath(doc, nodeId);
  if (!path) throw new Error(`Unknown node ${JSON.stringify(nodeId)}.`);
  if (path.node.type === "instance") {
    throw new Error("An instance cannot become a component. Select a frame, stack or other node.");
  }
  const componentId = str(options.id, uid("cmp"));
  if ((doc.components || []).some((component) => component.id === componentId)) {
    throw new Error(`A component with the id ${JSON.stringify(componentId)} already exists.`);
  }
  const name = str(options.name, path.node.name || "Component").slice(0, 60);
  const template = cloneDoc(path.node);
  template.rect.x = 0;
  template.rect.y = 0;
  const reId = (node, isRoot) => {
    node.id = isRoot ? `${componentId}-root` : uid("tpl");
    if (Array.isArray(node.children)) node.children.forEach((child) => reId(child, false));
  };
  reId(template, true);
  const componentsById = new Map((doc.components || []).map((component) => [component.id, component]));
  const component = normalizeComponent(
    {
      id: componentId,
      name,
      description: str(options.description, "Made from a selection."),
      root: template,
      variants: [{ id: "default", name: "Default", props: {}, style: {} }],
    },
    { components: componentsById },
  );
  doc.components.push(component);
  const original = path.node;
  const instance = {
    id: original.id,
    type: "instance",
    name,
    rect: { ...original.rect },
    style: {},
    componentId,
    variantId: "default",
    props: {},
  };
  path.list[path.index] = instance;
  return { component, instance };
}

/* ---------------------------------------------------------------- store */

export class UiStore {
  constructor(doc) {
    this.doc = doc;
    this.undoStack = [];
    this.redoStack = [];
    this.maxHistory = 80;
    this.listeners = new Set();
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
        console.error("Screens listener failed:", error);
      }
    }
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  change(mutator, hint = {}) {
    const draft = cloneDoc(this.doc);
    const result = mutator(draft);
    this.undoStack.push(this.doc);
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack.length = 0;
    this.doc = draft;
    this.emit({ type: "change", hint, result });
    return result;
  }

  /** A change that is shown at once but joins the undo stack only when committed. */
  applyLive(mutator) {
    const draft = cloneDoc(this.doc);
    mutator(draft);
    this.doc = draft;
    this.emit({ type: "change", hint: { live: true } });
  }

  commitLive(before, hint = {}) {
    if (this.doc === before) return false;
    this.undoStack.push(before);
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack.length = 0;
    this.emit({ type: "change", hint });
    return true;
  }

  undo() {
    if (!this.canUndo) return false;
    this.redoStack.push(this.doc);
    this.doc = this.undoStack.pop();
    this.emit({ type: "change", hint: { all: true }, undo: true });
    return true;
  }

  redo() {
    if (!this.canRedo) return false;
    this.undoStack.push(this.doc);
    this.doc = this.redoStack.pop();
    this.emit({ type: "change", hint: { all: true }, redo: true });
    return true;
  }

  setDocument(doc, options = {}) {
    const record = options.record === true;
    const previous = this.doc;
    this.doc = doc;
    if (record) {
      this.undoStack.push(previous);
      if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
      this.redoStack.length = 0;
    }
    this.emit({ type: "change", hint: { all: true }, external: true });
  }
}
