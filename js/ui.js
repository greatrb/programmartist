// Paint — the chrome.
//
// Two painters, one set of controls: every button here is the hand's version
// of something window.paintAgent can do too, and every layer shows who made it.

import { BLENDS, TOOLS, TOOL_LABELS, createLayer, newSeed, uid } from "./document.js";
import {
  SHARED_PAINT_PAGE_ID,
  createPageDocument,
  matchPaintToScreen,
  matchScreenToPaint,
  normalizePage,
  paintDocFor,
  paintPageFor,
  resizePaintCanvasGeometry,
  resizeScreenGeometry,
  setLinkedMode,
  setPageSize,
  sizingOf,
  withPaintHalf,
} from "./page.js";
import { findNodePath } from "./ui-model.js";
import { ScriptPlayer } from "./agent.js";
import { closeSheetFocus, openSheetFocus, trapSheetTab } from "./ui-focus.js";
import { PROVIDERS, clearAllKeys, generateImage, loadKey, providerById, saveKey, storedKeyCount } from "./ai.js";
import { saveBlob, exportDocument, fileName } from "./export.js";
import { DEMO_NAME, demoPaper, demoScript } from "./demo.js";
import {
  MAX_SNAPSHOTS,
  createSnapshot,
  deleteSnapshot as deleteSnapshotRecord,
  listSnapshots,
  renameSnapshot as renameSnapshotRecord,
} from "./snapshots.js";

const $ = (id) => document.getElementById(id);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

const ICONS = {
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4.6 19.6 20"/><path d="M9.6 6.2A9.6 9.6 0 0 1 12 5.8c6 0 9.5 6.2 9.5 6.2a17 17 0 0 1-2.8 3.4"/><path d="M6.4 8.3A16.6 16.6 0 0 0 2.5 12S6 18.2 12 18.2a9.4 9.4 0 0 0 3.4-.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2.4"/><path d="M8.2 10.5V7.6a3.8 3.8 0 0 1 7.6 0v2.9"/></svg>',
  unlock:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2.4"/><path d="M8.2 10.5V7.6a3.8 3.8 0 0 1 7.3-1.6"/></svg>',
  grip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h8M8 12h8M8 18h8"/></svg>',
};

const TOOL_ICONS = {
  pen: '<path d="M12 3.2v8.6"/><path d="M8.2 21c0-3.2 1.7-6.4 3.8-9.2 2.1 2.8 3.8 6 3.8 9.2a3.8 3.8 0 0 1-7.6 0Z"/>',
  marker: '<path d="M14.6 3.4 20.6 9.4 11 19H5v-6l9.6-9.6Z"/><path d="M5 21h14"/>',
  pencil: '<path d="m4 20 1-4L17.3 3.7a2 2 0 0 1 2.8 0l.2.2a2 2 0 0 1 0 2.8L8 19l-4 1Z"/><path d="m14.8 6.2 3 3"/>',
  chalk: '<path d="M7.4 4h6.2l4.4 4.4-8.8 14H4l-1.2-3.4L7.4 4Z"/><path d="M3 21h17"/>',
  watercolor:
    '<path d="M12 3.4c3.2 4.4 5.4 7.6 5.4 10.3a5.4 5.4 0 0 1-10.8 0c0-2.7 2.2-5.9 5.4-10.3Z"/><path d="M9.6 14.4a2.8 2.8 0 0 0 2.6 3"/>',
  airbrush:
    '<path d="M9 9h6v12H9z"/><path d="M11 9V5.4h2V9"/><circle cx="19" cy="6" r=".9"/><circle cx="21" cy="10" r=".9"/><circle cx="19" cy="14" r=".9"/>',
  curve:
    '<path d="M4 18C7.5 7 13.5 4 20 11"/><circle cx="4" cy="18" r="1.5"/><circle cx="20" cy="11" r="1.5"/><path d="M13 7.5 16 3.5M15 13.5l4-1.5"/>',
  line: '<path d="M4 20 20 4"/><circle cx="4" cy="20" r="1.5"/><circle cx="20" cy="4" r="1.5"/>',
  rectangle: '<rect x="4" y="5.5" width="16" height="13" rx="1.5"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>',
  eraser:
    '<path d="m7.4 16.8 8.2-8.2a2.4 2.4 0 0 1 3.4 0l1.4 1.4a2.4 2.4 0 0 1 0 3.4l-6.2 6.2H8.4l-1-1a2.4 2.4 0 0 1 0-1.8Z"/><path d="M6 21h14"/>',
  eyedropper:
    '<path d="m4 20 1-4.2 8.8-8.8 3.2 3.2L8.2 19 4 20Z"/><path d="m13.2 6.4 2.2-2.2a1.8 1.8 0 0 1 2.6 0l1.8 1.8a1.8 1.8 0 0 1 0 2.6l-2.2 2.2"/><path d="m11.2 8.4 4.4 4.4"/>',
};

const CURVE_TOOL = "curve";
const EYEDROPPER_TOOL = "eyedropper";
const SHAPE_TOOLS = ["line", "rectangle", "ellipse"];
const DOCK_TOOLS = [
  ...TOOLS.flatMap((tool) => (tool === "eraser" ? [...SHAPE_TOOLS, CURVE_TOOL, tool] : [tool])),
  EYEDROPPER_TOOL,
];
const TOOL_NAMES = {
  ...TOOL_LABELS,
  [CURVE_TOOL]: "Curve",
  [EYEDROPPER_TOOL]: "Eyedropper",
  line: "Line",
  rectangle: "Rectangle",
  ellipse: "Ellipse",
};

const PALETTE = [
  "#1b1a18",
  "#f8f5ef",
  "#c73e1d",
  "#f26b3a",
  "#f3b455",
  "#f5e1a4",
  "#4f6d4a",
  "#6fbf73",
  "#2f6f8f",
  "#8fd0d8",
  "#3d4a8f",
  "#8d9bf0",
  "#7b3f9e",
  "#c77dd6",
  "#b02a4d",
  "#f2a6c0",
  "#6b6862",
  "#a8a29a",
  "#d9d3c8",
  "#2b2b30",
  "#7a5c3a",
  "#d9a441",
  "#1f4d5e",
  "#e8e2d4",
];

const SUGGESTIONS = [
  "A koi pond at dusk, loose ink and warm washes",
  "Three mountains in ink, mist between them",
  "A Bauhaus poster, ochre and oxblood shapes",
  "Botanical study, fine pencil and a wash of green",
];

const EXPORT_ROWS = [
  {
    format: "png",
    group: "Image",
    badge: "PNG",
    title: "PNG",
    note: "Raster · lossless · 1×, 2× or 3×",
  },
  {
    format: "jpeg",
    group: "Image",
    badge: "JPG",
    title: "JPEG",
    note: "Raster · small file · quality you choose",
  },
  {
    format: "print",
    group: "Print and vector",
    badge: "PRINT",
    title: "Print",
    note: "PNG · 300 dpi · the paper on a white page",
  },
  {
    format: "svg",
    group: "Print and vector",
    badge: "SVG",
    title: "SVG",
    note: "Vector · one path per stroke",
  },
  {
    format: "pdf",
    group: "Print and vector",
    badge: "PDF",
    title: "PDF",
    note: "Vector page · readable at any size",
  },
  {
    format: "paint",
    group: "Document",
    badge: "PAINT",
    title: ".paint",
    note: "This page · strokes, layers and screens",
  },
];

const PAGES = ["a4", "a5", "letter"];
const PAGE_NAMES = { a4: "A4", a5: "A5", letter: "Letter" };

const PRESSURE_GAMMA = { soft: 1.5, natural: 1, firm: 0.65 };
const PRESSURE_NAMES = { 1.5: "Soft", 1: "Natural", 0.65: "Firm" };

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function paintRange(input) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const value = Number(input.value);
  const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
  input.style.setProperty("--p", `${percent}%`);
}

function loadBrush() {
  const fallback = {
    tool: "pen",
    color: "#1b1a18",
    sizes: {
      pen: 8,
      marker: 26,
      pencil: 5,
      chalk: 16,
      watercolor: 60,
      airbrush: 48,
      line: 8,
      rectangle: 8,
      ellipse: 8,
      curve: 8,
      eraser: 28,
      eyedropper: 8,
    },
    opacities: {
      pen: 1,
      marker: 0.9,
      pencil: 0.95,
      chalk: 0.85,
      watercolor: 0.7,
      airbrush: 0.85,
      line: 1,
      rectangle: 1,
      ellipse: 1,
      curve: 1,
      eraser: 1,
      eyedropper: 1,
    },
    pressures: {
      pen: 1,
      marker: 1,
      pencil: 1,
      chalk: 1,
      watercolor: 1,
      airbrush: 1,
      line: 1,
      rectangle: 1,
      ellipse: 1,
      curve: 1,
      eraser: 1,
      eyedropper: 1,
    },
  };
  try {
    const raw = JSON.parse(localStorage.getItem("paint.brush") || "null");
    if (!raw || typeof raw !== "object") return fallback;
    const merged = {
      tool: DOCK_TOOLS.includes(raw.tool) ? raw.tool : fallback.tool,
      color: typeof raw.color === "string" ? raw.color : fallback.color,
      sizes: { ...fallback.sizes },
      opacities: { ...fallback.opacities },
      pressures: { ...fallback.pressures },
    };
    for (const tool of DOCK_TOOLS) {
      const size = raw.sizes ? Number(raw.sizes[tool]) : NaN;
      if (Number.isFinite(size)) merged.sizes[tool] = Math.min(160, Math.max(1, size));
      const opacity = raw.opacities ? Number(raw.opacities[tool]) : NaN;
      if (Number.isFinite(opacity)) merged.opacities[tool] = Math.min(1, Math.max(0.05, opacity));
      const pressure = raw.pressures ? Number(raw.pressures[tool]) : NaN;
      if (Number.isFinite(pressure)) merged.pressures[tool] = Math.min(3, Math.max(0.4, pressure));
    }
    return merged;
  } catch (error) {
    return fallback;
  }
}

export function initUI({ store, view, onNewPage = null, onOpenDocument = null, onVisibilityChange = null, onPresent = null }) {
  const brush = loadBrush();
  const state = {
    pngScale: 2,
    jpegQuality: 92,
    page: "a4",
    player: null,
    playTimer: 0,
    demoRun: false,
  };
  let agent = null;
  let toastTimer = 0;
  let openSheetId = null;
  let lastSheetFocus = null;
  let rowDrag = null;

  const activePaintDoc = () => paintDocFor(store.doc, store.activeScreenId) || store.doc;
  const activePaintPage = () => paintPageFor(store.doc, store.activeScreenId);

  const scrim = $("scrim");
  const toastEl = $("toast");

  /* ----------------------------------------------------------- utilities */

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2800);
  }

  function saveBrush() {
    try {
      localStorage.setItem("paint.brush", JSON.stringify(brush));
    } catch (error) {
      // Private browsing can refuse; the brushes still work in this session.
    }
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} copied.`);
    } catch (error) {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.append(area);
        area.select();
        document.execCommand("copy");
        area.remove();
        toast(`${label} copied.`);
      } catch (fallbackError) {
        toast("This browser would not let the page copy.");
      }
    }
  }

  /* --------------------------------------------------------------- sheets */

  function openSheet(id) {
    if (openSheetId && openSheetId !== id) closeSheets();
    const sheet = $(id);
    if (!sheet) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== sheet) {
      lastSheetFocus = document.activeElement;
    }
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    if (!sheet.hasAttribute("tabindex")) sheet.tabIndex = -1;
    if (id === "sheet-menu") {
      $("doc-name-input").value = store.doc.name || "Untitled";
    }
    if (id === "sheet-layers") renderLayers();
    if (id === "sheet-size") syncSizeSheet(true);
    if (id === "sheet-history") renderHistory();
    if (id === "sheet-export") buildExports();
    if (id === "sheet-ai") {
      syncAgent();
      syncProvider();
    }
    if (id === "sheet-color") {
      syncPalette();
      renderRecentColors();
      renderBrushPresets();
    }
    if (id === "sheet-guides") syncGuides();
    if (id === "sheet-comments" && window.paintComments) window.paintComments.renderSheet();
    openSheetId = id;
    sheet.classList.add("open");
    sheet.setAttribute("aria-hidden", "false");
    scrim.hidden = false;
    openSheetFocus(sheet, scrim);
    requestAnimationFrame(() => {
      scrim.classList.add("open");
    });
  }

  function closeSheets(options = {}) {
    if (!openSheetId) return;
    if (openSheetId === "sheet-ai" && state.player && !options.keepImport) {
      discardImport();
      toast("The imported script was discarded.");
    }
    const sheet = $(openSheetId);
    if (sheet) {
      sheet.classList.remove("open");
      sheet.setAttribute("aria-hidden", "true");
    }
    openSheetId = null;
    scrim.classList.remove("open");
    closeSheetFocus();
    const restore = lastSheetFocus;
    lastSheetFocus = null;
    if (restore && document.contains(restore) && typeof restore.focus === "function" && !restore.disabled) {
      restore.focus({ preventScroll: true });
    }
    setTimeout(() => {
      if (!openSheetId) scrim.hidden = true;
    }, 280);
  }

  scrim.addEventListener("click", () => closeSheets());
  document.querySelectorAll("[data-close]").forEach((button) => {
    button.addEventListener("click", () => closeSheets());
  });
  window.addEventListener("keydown", (event) => {
    if (document.body.classList.contains("presentation-open")) return;
    if (openSheetId) {
      const sheet = $(openSheetId);
      if (event.key === "Tab") {
        trapSheetTab(event, sheet);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeSheets();
        return;
      }
    }
    if (event.key !== "Escape") return;
    if (view.style.tool === CURVE_TOOL && typeof view.cancelCurve === "function" && view.cancelCurve()) {
      event.preventDefault();
    }
  });

  /* --------------------------------------------------------------- brushes */

  const brushRow = $("brush-row");
  for (const tool of DOCK_TOOLS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "brush";
    button.dataset.tool = tool;
    button.setAttribute("aria-label", TOOL_NAMES[tool]);
    button.setAttribute("title", TOOL_NAMES[tool]);
    button.setAttribute("aria-pressed", "false");
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${TOOL_ICONS[tool]}</svg><span class="brush-label">${TOOL_NAMES[tool]}</span>`;
    button.addEventListener("click", () => setTool(tool));
    brushRow.append(button);
  }

  function setTool(tool) {
    if (brush.tool === CURVE_TOOL && tool !== CURVE_TOOL && typeof view.cancelCurve === "function") {
      view.cancelCurve();
    }
    brush.tool = tool;
    syncBrush(true);
  }

  function syncCurveBar() {
    const bar = $("curve-bar");
    if (!bar) return;
    const active = brush.tool === CURVE_TOOL;
    bar.hidden = !active;
    if (!active) return;
    const count = typeof view.curveAnchorCount === "function" ? view.curveAnchorCount() : 0;
    const hint = $("curve-hint");
    if (hint) {
      hint.textContent =
        count === 0
          ? "Tap to place points · drag from a point for handles"
          : `${count} anchor${count === 1 ? "" : "s"} · tap the first point to close · double-tap to finish`;
    }
    const done = $("curve-done");
    if (done) done.disabled = count === 0;
    const cancel = $("curve-cancel");
    if (cancel) cancel.disabled = count === 0;
  }

  function syncBrush(persist = false) {
    view.style = {
      tool: brush.tool,
      color: brush.color,
      size: brush.sizes[brush.tool],
      opacity: brush.opacities[brush.tool],
      pressure: brush.pressures[brush.tool],
    };
    document.querySelectorAll(".brush").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.tool === brush.tool));
    });
    const size = $("size-slider");
    size.value = String(brush.sizes[brush.tool]);
    $("size-value").textContent = String(Math.round(brush.sizes[brush.tool]));
    paintRange(size);
    const opacity = $("opacity-slider");
    opacity.value = String(Math.round(brush.opacities[brush.tool] * 100));
    $("opacity-value").textContent = `${Math.round(brush.opacities[brush.tool] * 100)}%`;
    paintRange(opacity);
    $("btn-color").style.background = brush.color;
    const gamma = brush.pressures[brush.tool];
    $("pressure-label").textContent = PRESSURE_NAMES[gamma] || "Natural";
    document.querySelectorAll("#pressure-seg [data-pressure]").forEach((button) => {
      button.classList.toggle("is-on", PRESSURE_GAMMA[button.dataset.pressure] === gamma);
    });
    if (persist) saveBrush();
    syncCurveBar();
  }

  $("size-slider").addEventListener("input", (event) => {
    const value = Number(event.target.value);
    brush.sizes[brush.tool] = value;
    view.style.size = value;
    $("size-value").textContent = String(Math.round(value));
    paintRange(event.target);
  });
  $("size-slider").addEventListener("change", () => saveBrush());

  $("opacity-slider").addEventListener("input", (event) => {
    const value = Number(event.target.value) / 100;
    brush.opacities[brush.tool] = value;
    view.style.opacity = value;
    $("opacity-value").textContent = `${Math.round(value * 100)}%`;
    paintRange(event.target);
  });
  $("opacity-slider").addEventListener("change", () => saveBrush());

  document.querySelectorAll("#pressure-seg [data-pressure]").forEach((button) => {
    button.addEventListener("click", () => {
      brush.pressures[brush.tool] = PRESSURE_GAMMA[button.dataset.pressure];
      syncBrush(true);
    });
  });

  $("curve-done")?.addEventListener("click", () => {
    if (typeof view.finishCurve === "function") view.finishCurve(true);
    syncCurveBar();
  });
  $("curve-cancel")?.addEventListener("click", () => {
    if (typeof view.cancelCurve === "function") view.cancelCurve();
    syncCurveBar();
  });

  $("btn-color").addEventListener("click", () => openSheet("sheet-color"));

  /* ---------------------------------------------------------------- colour */

  const RECENT_COLOR_LIMIT = 8;
  const RECENT_COLORS_KEY = "paint.recentColors";
  const normalizeHex = (value) => {
    if (typeof value !== "string") return null;
    let hex = value.trim().toLowerCase();
    if (/^#[0-9a-f]{3}$/.test(hex)) {
      hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
    }
    return /^#[0-9a-f]{6}$/.test(hex) ? hex : null;
  };
  function loadRecentColors() {
    try {
      const raw = JSON.parse(localStorage.getItem(RECENT_COLORS_KEY) || "[]");
      if (!Array.isArray(raw)) return [];
      const out = [];
      for (const item of raw) {
        const hex = normalizeHex(item);
        if (hex && !out.includes(hex)) out.push(hex);
        if (out.length >= RECENT_COLOR_LIMIT) break;
      }
      return out;
    } catch (error) {
      return [];
    }
  }
  let recentColors = loadRecentColors();
  const recentColorsEl = $("recent-colors");

  function saveRecentColors() {
    try {
      localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(recentColors));
    } catch (error) {
      // Private browsing can refuse; the recent row still works this session.
    }
  }

  function renderRecentColors() {
    if (!recentColorsEl) return;
    recentColorsEl.innerHTML = "";
    if (!recentColors.length) {
      const empty = document.createElement("p");
      empty.className = "hint tight recent-colors-empty";
      empty.textContent = "No recent colours yet.";
      recentColorsEl.append(empty);
      return;
    }
    const current = normalizeHex(brush.color);
    for (const color of recentColors) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "swatch-option recent-swatch";
      button.style.background = color;
      button.dataset.color = color;
      button.title = color;
      button.setAttribute("aria-label", `Recent colour ${color}`);
      button.classList.toggle("is-on", color === current);
      button.addEventListener("click", () => applyColor(color, { close: true }));
      recentColorsEl.append(button);
    }
  }

  function rememberRecentColor(value) {
    const hex = normalizeHex(value);
    if (!hex) return false;
    const next = [hex, ...recentColors.filter((item) => item !== hex)].slice(0, RECENT_COLOR_LIMIT);
    const changed = next.join("|") !== recentColors.join("|");
    recentColors = next;
    if (changed) saveRecentColors();
    renderRecentColors();
    return changed;
  }

  function applyColor(value, options = {}) {
    const hex = normalizeHex(value);
    if (!hex) return false;
    brush.color = hex;
    syncBrush(true);
    syncPalette();
    rememberRecentColor(hex);
    if (options.close === true) closeSheets();
    return true;
  }

  const paletteEl = $("palette");
  for (const color of PALETTE) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "swatch-option";
    button.style.background = color;
    button.dataset.color = color;
    button.setAttribute("aria-label", `Colour ${color}`);
    button.addEventListener("click", () => applyColor(color, { close: true }));
    paletteEl.append(button);
  }

  function syncPalette() {
    $("custom-color").value = /^#[0-9a-f]{6}$/i.test(brush.color) ? brush.color : "#1b1a18";
    const current = normalizeHex(brush.color);
    document.querySelectorAll(".swatch-option").forEach((button) => {
      button.classList.toggle("is-on", normalizeHex(button.dataset.color) === current);
    });
  }

  function setPickedColor(value) {
    const hex = normalizeHex(value);
    if (!hex) return false;
    applyColor(hex);
    toast(`Picked ${hex}`);
    return true;
  }

  const onCustomColor = (event) => applyColor(event.target.value);
  $("custom-color").addEventListener("input", onCustomColor);
  $("custom-color").addEventListener("change", onCustomColor);
  renderRecentColors();

  /* ---------------------------------------------------------- brush presets */

  const BRUSH_PRESET_TOOLS = ["pen", "marker", "pencil", "chalk", "watercolor", "airbrush"];
  const BRUSH_PRESET_KEY = "paint.brushPresets";
  const BRUSH_PRESET_LIMIT = 8;

  function loadBrushPresets() {
    try {
      const raw = JSON.parse(localStorage.getItem(BRUSH_PRESET_KEY) || "[]");
      if (!Array.isArray(raw)) return [];
      const out = [];
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        if (!BRUSH_PRESET_TOOLS.includes(item.tool)) continue;
        const name = typeof item.name === "string" ? item.name.trim().slice(0, 32) : "";
        const color = normalizeHex(item.color);
        const size = Number(item.size);
        const opacity = Number(item.opacity);
        const pressure = Number(item.pressure);
        if (!name || !color || !Number.isFinite(size) || !Number.isFinite(opacity) || !Number.isFinite(pressure)) continue;
        out.push({
          id: typeof item.id === "string" && item.id ? item.id : uid("preset"),
          name,
          tool: item.tool,
          color,
          size: Math.min(160, Math.max(1, size)),
          opacity: Math.min(1, Math.max(0.05, opacity)),
          pressure: Math.min(3, Math.max(0.4, pressure)),
        });
        if (out.length >= BRUSH_PRESET_LIMIT) break;
      }
      return out;
    } catch (error) {
      return [];
    }
  }

  let brushPresets = loadBrushPresets();
  const brushPresetsEl = $("brush-presets");
  const brushPresetNote = $("brush-preset-note");
  const brushPresetName = $("brush-preset-name");

  function saveBrushPresets() {
    try {
      localStorage.setItem(BRUSH_PRESET_KEY, JSON.stringify(brushPresets));
    } catch (error) {
      // Private browsing can refuse; presets still last this visit.
    }
  }

  function setPresetNote(text) {
    if (brushPresetNote) brushPresetNote.textContent = text;
  }

  function applyBrushPreset(preset) {
    const color = normalizeHex(preset.color);
    if (!color || !BRUSH_PRESET_TOOLS.includes(preset.tool)) return;
    brush.tool = preset.tool;
    brush.color = color;
    brush.sizes[preset.tool] = preset.size;
    brush.opacities[preset.tool] = preset.opacity;
    brush.pressures[preset.tool] = preset.pressure;
    syncBrush(true);
    syncPalette();
    toast(`Applied ${preset.name} · ${TOOL_NAMES[preset.tool]}.`);
  }

  function renderBrushPresets() {
    if (!brushPresetsEl) return;
    brushPresetsEl.innerHTML = "";
    if (!brushPresets.length) {
      const empty = document.createElement("p");
      empty.className = "hint tight brush-presets-empty";
      empty.textContent = "No presets yet. Set a brush, then save it here.";
      brushPresetsEl.append(empty);
      return;
    }
    for (const preset of brushPresets) {
      const row = document.createElement("div");
      row.className = "brush-preset-row";
      row.setAttribute("role", "listitem");
      const input = document.createElement("input");
      input.type = "text";
      input.className = "text-input brush-preset-name";
      input.maxLength = 32;
      input.value = preset.name;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.setAttribute("aria-label", `Rename preset ${preset.name}`);
      input.addEventListener("change", () => {
        const next = input.value.trim().slice(0, 32);
        if (!next) {
          input.value = preset.name;
          setPresetNote("A preset needs a name. Delete it if you no longer want it.");
          return;
        }
        preset.name = next;
        saveBrushPresets();
        setPresetNote(`Renamed to ${next}.`);
      });
      const apply = document.createElement("button");
      apply.type = "button";
      apply.className = "btn small";
      apply.textContent = `Apply ${TOOL_NAMES[preset.tool]}`;
      apply.setAttribute("aria-label", `Apply preset ${preset.name}`);
      apply.addEventListener("click", () => applyBrushPreset(preset));
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn small ghost danger";
      del.textContent = "Delete";
      del.setAttribute("aria-label", `Delete preset ${preset.name}`);
      del.addEventListener("click", () => {
        brushPresets = brushPresets.filter((item) => item.id !== preset.id);
        saveBrushPresets();
        renderBrushPresets();
        setPresetNote(`Deleted ${preset.name}.`);
      });
      row.append(input, apply, del);
      brushPresetsEl.append(row);
    }
  }

  $("brush-preset-save")?.addEventListener("click", () => {
    const name = (brushPresetName ? brushPresetName.value : "").trim().slice(0, 32);
    if (!name) {
      setPresetNote("Name this preset first.");
      if (brushPresetName) brushPresetName.focus();
      return;
    }
    if (!BRUSH_PRESET_TOOLS.includes(brush.tool)) {
      setPresetNote("Presets hold one of the six painting brushes. Choose Pen, Marker, Pencil, Chalk, Watercolour or Airbrush first.");
      return;
    }
    if (brushPresets.length >= BRUSH_PRESET_LIMIT) {
      setPresetNote("Eight presets is the limit — delete one below before saving another.");
      return;
    }
    const preset = {
      id: uid("preset"),
      name,
      tool: brush.tool,
      color: normalizeHex(brush.color) || "#1b1a18",
      size: Math.min(160, Math.max(1, brush.sizes[brush.tool])),
      opacity: Math.min(1, Math.max(0.05, brush.opacities[brush.tool])),
      pressure: Math.min(3, Math.max(0.4, brush.pressures[brush.tool])),
    };
    brushPresets.push(preset);
    saveBrushPresets();
    if (brushPresetName) brushPresetName.value = "";
    renderBrushPresets();
    setPresetNote(`Saved ${preset.name}.`);
  });
  renderBrushPresets();

  /* ---------------------------------------------------------------- guides */

  const PEN_ONLY_KEY = "paint.penOnly";
  let penOnly = false;
  try {
    penOnly = localStorage.getItem(PEN_ONLY_KEY) === "1";
  } catch (error) {
    penOnly = false;
  }
  view.penOnly = penOnly;

  function syncGuides() {
    const penOnlyToggle = $("guide-pen-only");
    if (penOnlyToggle) penOnlyToggle.checked = penOnly;
    document.querySelectorAll("#guide-grid [data-grid]").forEach((button) => {
      button.classList.toggle("is-on", view.guides.grid === button.dataset.grid);
    });
    document.querySelectorAll("#guide-align [data-align]").forEach((button) => {
      button.classList.toggle("is-on", view.guides[button.dataset.align] === true);
    });
    document.querySelectorAll("#guide-symmetry [data-symmetry]").forEach((button) => {
      button.classList.toggle("is-on", view.guides.symmetry === button.dataset.symmetry);
    });
    document.querySelectorAll("#guide-repeats [data-repeats]").forEach((button) => {
      button.classList.toggle("is-on", Number(view.guides.repeats) === Number(button.dataset.repeats));
    });
  }

  document.querySelectorAll("#guide-grid [data-grid]").forEach((button) => {
    button.addEventListener("click", () => {
      view.guides.grid = button.dataset.grid;
      syncGuides();
      view.render();
    });
  });
  document.querySelectorAll("#guide-align [data-align]").forEach((button) => {
    button.addEventListener("click", () => {
      view.guides[button.dataset.align] = !view.guides[button.dataset.align];
      syncGuides();
      view.render();
    });
  });
  document.querySelectorAll("#guide-symmetry [data-symmetry]").forEach((button) => {
    button.addEventListener("click", () => {
      view.guides.symmetry = button.dataset.symmetry;
      syncGuides();
      view.render();
    });
  });
  document.querySelectorAll("#guide-repeats [data-repeats]").forEach((button) => {
    button.addEventListener("click", () => {
      view.guides.repeats = Number(button.dataset.repeats);
      syncGuides();
      view.render();
    });
  });

  $("guide-pen-only")?.addEventListener("change", (event) => {
    penOnly = event.target.checked === true;
    view.penOnly = penOnly;
    try {
      localStorage.setItem(PEN_ONLY_KEY, penOnly ? "1" : "0");
    } catch (error) {
      // Private browsing can refuse; the preference still holds this visit.
    }
    syncGuides();
  });

  /* ------------------------------------------------------------ top bar */

  $("btn-menu").addEventListener("click", () => openSheet("sheet-menu"));
  $("btn-new-page")?.addEventListener("click", () => {
    closeSheets();
    if (typeof onNewPage === "function") onNewPage();
  });
  $("btn-layers").addEventListener("click", () => openSheet("sheet-layers"));
  $("btn-export").addEventListener("click", () => openSheet("sheet-export"));
  $("btn-ai").addEventListener("click", () => openSheet("sheet-ai"));
  $("btn-undo").addEventListener("click", () => {
    if (!store.undo()) toast("Nothing to undo.");
  });
  $("btn-redo").addEventListener("click", () => {
    if (!store.redo()) toast("Nothing to redo.");
  });

  /* ------------------------------------------------------------- menu sheet */

  $("doc-name-input").addEventListener("change", (event) => {
    const name = event.target.value.trim().slice(0, 80) || "Untitled";
    if (name === store.doc.name) return;
    store.change((doc) => {
      doc.name = name;
    });
    syncStore();
  });

  document.querySelectorAll("#new-paper [data-paper]").forEach((button) => {
    button.addEventListener("click", () => {
      const paint = activePaintDoc();
      const hasDrawing = paint.strokes.length + paint.images.length > 0;
      if (hasDrawing && !window.confirm("Start a new paper? This drawing is replaced — save it first to keep it.")) {
        return;
      }
      const [width, height] = button.dataset.paper.split("x").map(Number);
      const doc = createPageDocument({ width, height, starter: false });
      if (typeof onOpenDocument === "function") {
        if (onOpenDocument(doc) === false) return;
      } else {
        store.setDocument(doc, { record: true });
        view.fit();
      }
      closeSheets();
      toast(`A ${width} × ${height} page.`);
    });
  });

  $("btn-open-doc").addEventListener("click", () => $("file-open-doc").click());
  $("file-open-doc").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const doc = normalizePage(JSON.parse(text), { repair: false });
      if (typeof onOpenDocument === "function") {
        if (onOpenDocument(doc) === false) return;
      } else {
        store.setDocument(doc, { record: true });
        view.fit();
      }
      closeSheets();
      toast(`Opened ${doc.name}.`);
    } catch (error) {
      toast(error.message || "That file could not be read.");
    }
  });

  $("btn-save-doc").addEventListener("click", async () => {
    try {
      const result = await exportDocument(store.doc, "paint");
      await saveBlob(result.blob, fileName(store.doc, result.extension));
      closeSheets();
      toast(`Saved ${fileName(store.doc, result.extension)}`);
    } catch (error) {
      toast(error.message || "That save failed.");
    }
  });

  $("btn-fit").addEventListener("click", () => {
    view.fit();
    closeSheets();
  });

  $("btn-guides").addEventListener("click", () => openSheet("sheet-guides"));
  $("btn-present")?.addEventListener("click", () => {
    closeSheets();
    if (typeof onPresent === "function") onPresent();
  });

  // The UI layout of the page is drawn under the strokes. This toggles it.
  const uiOverlayBtn = $("btn-ui-overlay");

  function syncOverlayToggle() {
    const on = view.showUiLayout !== false;
    const stateEl = $("ui-overlay-state");
    if (stateEl) stateEl.textContent = on ? "shown" : "hidden";
    if (uiOverlayBtn) uiOverlayBtn.setAttribute("aria-pressed", String(on));
    if (typeof onVisibilityChange === "function") onVisibilityChange();
  }

  function setUiLayoutVisible(visible) {
    const next = visible !== false;
    if ((view.showUiLayout !== false) === next) {
      syncOverlayToggle();
      return;
    }
    view.showUiLayout = next;
    syncOverlayToggle();
    view.requestRender();
  }

  function toggleUiLayout() {
    setUiLayoutVisible(view.showUiLayout === false);
  }

  if (uiOverlayBtn) uiOverlayBtn.addEventListener("click", () => toggleUiLayout());
  syncOverlayToggle();

  /* ------------------------------------------------------------------ demo */

  // A demo nobody has to draw: the script paints itself on the paper, then the
  // result stays as an ordinary drawing — one undo away from an empty page.
  $("btn-demo").addEventListener("click", () => paintTheDemo());

  function paintTheDemo() {
    const activePaint = activePaintDoc();
    const hasDrawing = activePaint.strokes.length + activePaint.images.length > 0;
    // The example opens by itself on a first run; asking to replace the example
    // with the example is a needless prompt, but anything the person did is not.
    const untouchedExample = store.doc.name === DEMO_NAME && !store.canUndo;
    if (hasDrawing && !untouchedExample && !window.confirm("Paint the example? This drawing is replaced — save it first to keep it.")) {
      return;
    }
    stopScript();
    if (state.player) discardImport();
    closeSheets();
    // The demo replaces the painting half; the page's Screens half stays.
    store.setDocument(withPaintHalf(store.doc, demoPaper(), store.activeScreenId), { record: false });
    view.fit();
    const script = demoScript();
    $("import-text").value = JSON.stringify(script, null, 2);
    state.player = new ScriptPlayer(store, script);
    state.demoRun = true;
    $("scrubber").hidden = false;
    $("scrub-range").max = String(state.player.length);
    state.player.preview(0);
    updateScrubber();
    toast("The example paints itself — watch the paper.");
    playScript();
  }

  function finishDemo() {
    state.demoRun = false;
    keepImport();
    toast("A command script drew that. Every stroke is still editable — undo puts it away.");
  }

  /* ------------------------------------------------------------ layers */

  $("layer-add").addEventListener("click", () => {
    const layer = store.change((doc) => {
      const page = paintPageFor(doc, store.activeScreenId);
      const created = createLayer({ name: `Layer ${(page.layers || []).length + 1}`, owner: "human" });
      page.layers.push(created);
      return created;
    });
    store.setActiveLayer(layer.id);
    renderLayers();
    toast(`Added ${layer.name}.`);
  });

  $("layer-name").addEventListener("change", (event) => {
    const layer = store.activeLayer;
    const name = event.target.value.trim().slice(0, 40);
    if (!layer || !name) return;
    store.change((doc) => {
      const page = paintPageFor(doc, store.activeScreenId);
      const target = (page.layers || []).find((item) => item.id === layer.id);
      if (target) target.name = name;
    });
  });

  $("layer-opacity").addEventListener("input", (event) => {
    $("layer-opacity-value").textContent = `${event.target.value}%`;
    paintRange(event.target);
  });
  $("layer-opacity").addEventListener("change", (event) => {
    const layer = store.activeLayer;
    if (!layer) return;
    const opacity = Number(event.target.value) / 100;
    store.change((doc) => {
      const page = paintPageFor(doc, store.activeScreenId);
      const target = (page.layers || []).find((item) => item.id === layer.id);
      if (target) target.opacity = opacity;
    });
  });

  for (const blend of BLENDS) {
    const option = document.createElement("option");
    option.value = blend;
    option.textContent = blend;
    $("layer-blend").append(option);
  }
  $("layer-blend").addEventListener("change", (event) => {
    const layer = store.activeLayer;
    if (!layer) return;
    const blend = event.target.value;
    store.change((doc) => {
      const page = paintPageFor(doc, store.activeScreenId);
      const target = (page.layers || []).find((item) => item.id === layer.id);
      if (target && BLENDS.includes(blend)) target.blend = blend;
    });
  });

  $("layer-lock").addEventListener("click", () => {
    const layer = store.activeLayer;
    if (!layer) return;
    store.change((doc) => {
      const page = paintPageFor(doc, store.activeScreenId);
      const target = (page.layers || []).find((item) => item.id === layer.id);
      if (target) target.locked = !target.locked;
    });
  });

  $("layer-duplicate").addEventListener("click", () => {
    const layer = store.activeLayer;
    if (!layer) return;
    if (layer.locked) {
      toast(`"${layer.name}" is locked. Unlock it first.`);
      return;
    }
    const copy = store.change((doc) => {
      const page = paintPageFor(doc, store.activeScreenId);
      const layers = page.layers || [];
      const index = layers.findIndex((item) => item.id === layer.id);
      if (index < 0) return null;
      const source = layers[index];
      const duplicated = createLayer({
        name: `${source.name.slice(0, 35)} copy`,
        type: source.type,
        owner: source.owner,
        opacity: source.opacity,
        blend: source.blend,
        visible: source.visible,
        clip: source.clip,
      });
      layers.splice(index + 1, 0, duplicated);
      const strokes = (page.strokes || [])
        .filter((stroke) => stroke.layerId === source.id)
        .map((stroke) => ({
          ...stroke,
          id: uid("stroke"),
          layerId: duplicated.id,
          seed: newSeed(),
          points: (stroke.points || []).map((point) => ({ ...point })),
        }));
      const images = (page.images || [])
        .filter((image) => image.layerId === source.id)
        .map((image) => ({
          ...image,
          id: uid("image"),
          layerId: duplicated.id,
          rect: image.rect ? { ...image.rect } : image.rect,
        }));
      if (strokes.length) page.strokes.push(...strokes);
      if (images.length) page.images.push(...images);
      return duplicated;
    }, { duplicate: true });
    if (!copy) return;
    store.setActiveLayer(copy.id);
    renderLayers();
    toast(`Duplicated ${layer.name}.`);
  });

  $("layer-delete").addEventListener("click", () => {
    const layer = store.activeLayer;
    if (!layer) return;
    if (layer.locked) {
      toast(`"${layer.name}" is locked. Unlock it first.`);
      return;
    }
    if ((activePaintDoc().layers || []).length <= 1) {
      toast("The last layer stays — clear it instead.");
      return;
    }
    store.change((doc) => {
      const page = paintPageFor(doc, store.activeScreenId);
      page.layers = (page.layers || []).filter((item) => item.id !== layer.id);
      page.strokes = (page.strokes || []).filter((stroke) => stroke.layerId !== layer.id);
      page.images = (page.images || []).filter((image) => image.layerId !== layer.id);
    });
    toast(`Deleted ${layer.name}.`);
    renderLayers();
  });

  function renderLayers() {
    if (rowDrag) cleanupRowDrag();
    const list = $("layer-list");
    const doc = activePaintDoc();
    list.innerHTML = "";
    const noteEl = $("layer-page-note");
    if (noteEl) {
      const page = activePaintPage();
      const label = page && page.id !== SHARED_PAINT_PAGE_ID ? page.name || "Paint page" : "Shared painting";
      noteEl.textContent = `${label} · Human and AI`;
    }
    [...doc.layers].reverse().forEach((layer, displayIndex, displayLayers) => {
      const row = document.createElement("div");
      row.className = `layer-row${layer.id === store.activeLayerId ? " is-active" : ""}${layer.locked ? " is-locked" : ""}`;
      row.dataset.layerId = layer.id;
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      row.setAttribute("aria-pressed", String(layer.id === store.activeLayerId));
      row.innerHTML = `
        <span class="layer-grip${layer.locked ? " is-locked" : ""}" aria-hidden="true">${ICONS.grip}</span>
        <button class="layer-eye${layer.visible ? " on" : ""}" type="button" aria-label="${layer.visible ? "Hide" : "Show"} ${escapeHtml(layer.name)}">${layer.visible ? ICONS.eye : ICONS.eyeOff}</button>
        <span class="layer-main">
          <span class="layer-name">${escapeHtml(layer.name)}</span>
          <span class="layer-sub">${escapeHtml(layer.type)} · ${escapeHtml(layer.blend)}</span>
        </span>
        <span class="owner ${escapeHtml(layer.owner)}">${layer.owner === "ai" ? "AI" : "Human"}</span>
        <span class="layer-moves">
          <button class="layer-move" type="button" data-move="up" aria-label="Move ${escapeHtml(layer.name)} up" ${displayIndex === 0 || layer.locked ? "disabled" : ""}>↑</button>
          <button class="layer-move" type="button" data-move="down" aria-label="Move ${escapeHtml(layer.name)} down" ${displayIndex === displayLayers.length - 1 || layer.locked ? "disabled" : ""}>↓</button>
        </span>
        <button class="layer-lock${layer.locked ? " on" : ""}" type="button" aria-label="${layer.locked ? "Unlock" : "Lock"} ${escapeHtml(layer.name)}">${layer.locked ? ICONS.lock : ICONS.unlock}</button>
      `;
      row.querySelector('[data-move="up"]').addEventListener("click", (event) => {
        event.stopPropagation();
        moveRowByButton("layer", layer.id, -1);
      });
      row.querySelector('[data-move="down"]').addEventListener("click", (event) => {
        event.stopPropagation();
        moveRowByButton("layer", layer.id, 1);
      });
      row.querySelector(".layer-eye").addEventListener("click", (event) => {
        event.stopPropagation();
        if (layer.locked) {
          toast(`"${layer.name}" is locked. Unlock it first.`);
          return;
        }
        store.change((draft) => {
          const page = paintPageFor(draft, store.activeScreenId);
          const target = (page.layers || []).find((item) => item.id === layer.id);
          if (target) target.visible = !target.visible;
        });
      });
      row.querySelector(".layer-lock").addEventListener("click", (event) => {
        event.stopPropagation();
        store.change((draft) => {
          const page = paintPageFor(draft, store.activeScreenId);
          const target = (page.layers || []).find((item) => item.id === layer.id);
          if (target) target.locked = !target.locked;
        });
      });
      row.addEventListener("click", (event) => {
        if (row.dataset.justDragged === "1") {
          delete row.dataset.justDragged;
          return;
        }
        if (event.target.closest("button")) return;
        store.setActiveLayer(layer.id);
        renderLayers();
      });
      row.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        store.setActiveLayer(layer.id);
        renderLayers();
      });
      attachReorder(row, { list, kind: "layer", id: layer.id, locked: layer.locked === true });
      list.append(row);
    });
    syncLayerEditor();
    renderPageLayers();
  }

  /** Screens and frames of the same page, beside the painted layers. */
  function renderPageLayers() {
    const list = $("page-layer-list");
    if (!list) return;
    list.innerHTML = "";
    const screens = Array.isArray(store.doc.screens) ? store.doc.screens : [];
    if (!screens.length) {
      const empty = document.createElement("div");
      empty.className = "log-empty";
      empty.textContent = "No screens yet.";
      list.append(empty);
      return;
    }

    const appendRow = ({ kind, id, name, sub, visible, locked, inheritedLocked, depth }) => {
      const row = document.createElement("div");
      row.className = `layer-row page-layer-row${locked ? " is-locked" : ""}`;
      row.style.paddingLeft = `${4 + depth * 14}px`;
      row.dataset.kind = kind;
      row.dataset.uiLayer = id;
      const eye = document.createElement("button");
      eye.type = "button";
      eye.className = `layer-eye${visible ? " on" : ""}`;
      eye.setAttribute("aria-label", `${visible ? "Hide" : "Show"} ${name}`);
      eye.innerHTML = visible ? ICONS.eye : ICONS.eyeOff;
      eye.addEventListener("click", (event) => {
        event.stopPropagation();
        if (locked) {
          toast(`"${name}" is locked. Unlock it in Layers first.`);
          return;
        }
        store.change((draft) => {
          if (kind === "screen") {
            const target = draft.screens.find((item) => item.id === id);
            if (!target) return;
            if (visible) target.visible = false;
            else delete target.visible;
          } else {
            const found = findNodePath(draft, id);
            if (!found) return;
            if (visible) found.node.visible = false;
            else delete found.node.visible;
          }
        }, { visible: true });
      });
      const main = document.createElement("span");
      main.className = "layer-main";
      const nameEl = document.createElement("span");
      nameEl.className = "layer-name";
      nameEl.textContent = name;
      const subEl = document.createElement("span");
      subEl.className = "layer-sub";
      subEl.textContent = sub;
      main.append(nameEl, subEl);
      const owner = document.createElement("span");
      owner.className = "owner ui";
      owner.textContent = "UI";
      const lock = document.createElement("button");
      lock.type = "button";
      lock.className = `layer-lock${locked ? " on" : ""}`;
      lock.setAttribute("aria-label", `${locked ? "Unlock" : "Lock"} ${name}`);
      lock.innerHTML = locked ? ICONS.lock : ICONS.unlock;
      lock.addEventListener("click", (event) => {
        event.stopPropagation();
        if (inheritedLocked) {
          toast(`"${name}" is locked by its screen or frame.`);
          return;
        }
        store.change((draft) => {
          if (kind === "screen") {
            const target = draft.screens.find((item) => item.id === id);
            if (!target) return;
            if (target.locked === true) delete target.locked;
            else target.locked = true;
          } else {
            const found = findNodePath(draft, id);
            if (!found) return;
            if (found.node.locked === true) delete found.node.locked;
            else found.node.locked = true;
          }
        }, { lock: true });
      });
      const grip = document.createElement("span");
      grip.setAttribute("aria-hidden", "true");
      if (kind === "screen") {
        grip.className = `layer-grip${locked ? " is-locked" : ""}`;
        grip.innerHTML = ICONS.grip;
      } else {
        grip.className = "layer-grip-spacer";
      }
      let moves = null;
      if (kind === "screen") {
        const screenIds = screens.map((item) => item.id);
        const index = screenIds.indexOf(id);
        moves = document.createElement("span");
        moves.className = "layer-moves";
        const up = document.createElement("button");
        up.type = "button";
        up.className = "layer-move";
        up.dataset.move = "up";
        up.textContent = "↑";
        up.setAttribute("aria-label", `Move ${name} up`);
        up.disabled = locked || index === 0;
        up.addEventListener("click", (event) => {
          event.stopPropagation();
          moveRowByButton("screen", id, -1);
        });
        const down = document.createElement("button");
        down.type = "button";
        down.className = "layer-move";
        down.dataset.move = "down";
        down.textContent = "↓";
        down.setAttribute("aria-label", `Move ${name} down`);
        down.disabled = locked || index === screenIds.length - 1;
        down.addEventListener("click", (event) => {
          event.stopPropagation();
          moveRowByButton("screen", id, 1);
        });
        moves.append(up, down);
      }
      row.append(grip, eye, main, owner, lock);
      if (moves) row.append(moves);
      if (kind === "screen") attachReorder(row, { list, kind: "screen", id, locked });
      list.append(row);
    };

    for (const screen of screens) {
      const screenLocked = screen.locked === true;
      appendRow({
        kind: "screen",
        id: screen.id,
        name: screen.name,
        sub: `Screen · ${screen.width} × ${screen.height}`,
        visible: screen.visible !== false,
        locked: screenLocked,
        inheritedLocked: false,
        depth: 0,
      });
      const visit = (nodes, depth, ancestorLocked) => {
        for (const node of nodes || []) {
          if (node.type === "frame") {
            const inherited = screenLocked || ancestorLocked;
            const effectiveLocked = inherited || node.locked === true;
            appendRow({
              kind: "node",
              id: node.id,
              name: node.name || "Frame",
              sub: "Frame",
              visible: node.visible !== false,
              locked: effectiveLocked,
              inheritedLocked: inherited,
              depth,
            });
            if (Array.isArray(node.children)) {
              visit(node.children, depth + 1, inherited || node.locked === true);
            }
          } else if (Array.isArray(node.children)) {
            visit(node.children, depth, ancestorLocked);
          }
        }
      };
      visit(screen.nodes, 1, false);
    }
  }

  /* ---------------------------------------------------------- row reorder */

  function isRowLocked(kind, id) {
    const doc = store.doc;
    if (kind === "screen") {
      const screen = (doc.screens || []).find((item) => item.id === id);
      return !screen || screen.locked === true;
    }
    const layer = (activePaintDoc().layers || []).find((item) => item.id === id);
    return !layer || layer.locked === true;
  }

  function screenBlockBottom(row, list) {
    const screens = [...list.querySelectorAll('.page-layer-row[data-kind="screen"]')];
    const next = screens[screens.indexOf(row) + 1];
    if (next) return next.getBoundingClientRect().top;
    const all = [...list.querySelectorAll(".page-layer-row")];
    const last = all[all.length - 1];
    return last ? last.getBoundingClientRect().bottom : row.getBoundingClientRect().bottom;
  }

  function updateRowDragIndicator(event) {
    const drag = rowDrag;
    if (!drag || !drag.started || !drag.indicator) return;
    const list = drag.list;
    const listRect = list.getBoundingClientRect();
    const selector =
      drag.kind === "screen" ? '.page-layer-row[data-kind="screen"]' : ".layer-row[data-layer-id]";
    const allRows = [...list.querySelectorAll(selector)];
    const rows = allRows.filter((row) => row !== drag.row);
    if (!rows.length) {
      drag.indicator.hidden = true;
      drag.targetIds = null;
      drag.slot = null;
      return;
    }
    const ids = allRows
      .map((row) => (drag.kind === "screen" ? row.dataset.uiLayer : row.dataset.layerId))
      .filter(Boolean);
    const targetIds = ids.filter((value) => value !== drag.id);
    let slot = 0;
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (event.clientY > rect.top + rect.height / 2) slot += 1;
      else break;
    }
    drag.targetIds = targetIds;
    drag.slot = slot;
    let top;
    if (slot < rows.length) {
      top = rows[slot].getBoundingClientRect().top - listRect.top;
    } else if (drag.kind === "screen") {
      top = screenBlockBottom(rows[rows.length - 1], list) - listRect.top;
    } else {
      top = rows[rows.length - 1].getBoundingClientRect().bottom - listRect.top;
    }
    drag.indicator.hidden = false;
    drag.indicator.style.top = `${Math.max(0, Math.min(listRect.height, top))}px`;
  }

  function cleanupRowDrag() {
    const drag = rowDrag;
    if (!drag) return;
    rowDrag = null;
    if (drag.onMove) window.removeEventListener("pointermove", drag.onMove);
    if (drag.onUp) window.removeEventListener("pointerup", drag.onUp);
    if (drag.onCancel) window.removeEventListener("pointercancel", drag.onCancel);
    if (drag.row) {
      drag.row.classList.remove("is-dragging");
      drag.row.removeAttribute("aria-grabbed");
      try {
        if (typeof drag.row.hasPointerCapture === "function" && drag.row.hasPointerCapture(drag.pointerId)) {
          drag.row.releasePointerCapture(drag.pointerId);
        }
      } catch (error) {
        // Synthetic pointers may not support capture.
      }
    }
    if (drag.list) drag.list.classList.remove("is-reordering");
    if (drag.indicator && drag.indicator.parentNode) drag.indicator.remove();
    document.body.classList.remove("is-reordering-row");
  }

  function handleRowDragMove(event) {
    const drag = rowDrag;
    if (!drag) return;
    if (!drag.row.isConnected) {
      cleanupRowDrag();
      return;
    }
    if (!drag.started) {
      const dx = Math.abs(event.clientX - drag.startX);
      const dy = Math.abs(event.clientY - drag.startY);
      if (dy < 4 && dx < 4) return;
      if (dx > dy * 1.5) return;
      if (isRowLocked(drag.kind, drag.id)) {
        cleanupRowDrag();
        return;
      }
      drag.started = true;
      drag.row.classList.add("is-dragging");
      drag.row.setAttribute("aria-grabbed", "true");
      drag.list.classList.add("is-reordering");
      const indicator = document.createElement("div");
      indicator.className = "layer-drop-indicator drop-indicator";
      indicator.setAttribute("aria-hidden", "true");
      indicator.hidden = true;
      drag.list.append(indicator);
      drag.indicator = indicator;
      document.body.classList.add("is-reordering-row");
    }
    event.preventDefault();
    updateRowDragIndicator(event);
  }

  function moveRowByButton(kind, id, delta) {
    if (isRowLocked(kind, id)) {
      toast("That row is locked. Unlock it in Layers first.");
      return;
    }
    const displayIds =
      kind === "screen"
        ? (store.doc.screens || []).map((screen) => screen.id)
        : (activePaintDoc().layers || []).map((layer) => layer.id).reverse();
    const index = displayIds.indexOf(id);
    const next = index + delta;
    if (index < 0 || next < 0 || next >= displayIds.length) return;
    [displayIds[index], displayIds[next]] = [displayIds[next], displayIds[index]];
    applyRowReorder(kind, displayIds);
    renderLayers();
    requestAnimationFrame(() => {
      const selector =
        kind === "screen"
          ? `.page-layer-row[data-kind="screen"][data-ui-layer="${id}"]`
          : `.layer-row[data-layer-id="${id}"]`;
      const row = document.querySelector(selector);
      const button = row && row.querySelector('[data-move="up"], [data-move="down"]');
      if (button && !button.disabled) button.focus();
      else if (row && typeof row.focus === "function") row.focus();
    });
  }

  function applyRowReorder(kind, finalIds) {
    const doc = store.doc;
    if (kind === "screen") {
      const current = (doc.screens || []).map((screen) => screen.id);
      if (finalIds.join("|") === current.join("|")) return;
      store.change((draft) => {
        const map = new Map((draft.screens || []).map((screen) => [screen.id, screen]));
        const next = finalIds.map((id) => map.get(id)).filter(Boolean);
        if (next.length === (draft.screens || []).length) draft.screens = next;
      }, { reorder: true });
      toast("Screens reordered.");
      return;
    }
    const currentDisplay = (activePaintDoc().layers || []).map((layer) => layer.id).reverse();
    if (finalIds.join("|") === currentDisplay.join("|")) return;
    store.change((draft) => {
      const page = paintPageFor(draft, store.activeScreenId);
      const map = new Map((page.layers || []).map((layer) => [layer.id, layer]));
      const next = finalIds.map((id) => map.get(id)).filter(Boolean);
      if (next.length === (page.layers || []).length) page.layers = next.reverse();
    }, { reorder: true });
    toast("Layers reordered.");
  }

  function handleRowDragUp(event) {
    const drag = rowDrag;
    if (!drag) return;
    if (!drag.started) {
      cleanupRowDrag();
      return;
    }
    event.preventDefault();
    const { kind, id, targetIds, slot, row } = drag;
    const locked = isRowLocked(kind, id);
    let finalIds = null;
    if (!locked && Array.isArray(targetIds) && Number.isFinite(slot)) {
      finalIds = [...targetIds];
      finalIds.splice(Math.min(finalIds.length, Math.max(0, slot)), 0, id);
    }
    cleanupRowDrag();
    row.dataset.justDragged = "1";
    setTimeout(() => {
      try {
        delete row.dataset.justDragged;
      } catch (error) {
        // The row may have been re-rendered.
      }
    }, 0);
    if (locked) {
      toast("That row is locked. Unlock it in Layers first.");
      return;
    }
    if (finalIds) applyRowReorder(kind, finalIds);
  }

  function attachReorder(row, { list, kind, id, locked }) {
    row.dataset.reorderable = String(!locked);
    if (locked) return;
    const onDown = (event) => {
      if (event.button != null && event.button !== 0) return;
      if (event.target.closest("button")) return;
      if (isRowLocked(kind, id)) return;
      if (rowDrag) cleanupRowDrag();
      const move = (moveEvent) => {
        if (!rowDrag || moveEvent.pointerId !== rowDrag.pointerId) return;
        handleRowDragMove(moveEvent);
      };
      const up = (upEvent) => {
        if (!rowDrag || upEvent.pointerId !== rowDrag.pointerId) return;
        handleRowDragUp(upEvent);
      };
      const cancel = (cancelEvent) => {
        if (!rowDrag || cancelEvent.pointerId !== rowDrag.pointerId) return;
        cleanupRowDrag();
      };
      rowDrag = {
        row,
        list,
        kind,
        id,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        started: false,
        indicator: null,
        targetIds: null,
        slot: null,
        onMove: move,
        onUp: up,
        onCancel: cancel,
      };
      window.addEventListener("pointermove", move, { passive: false });
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      try {
        row.setPointerCapture(event.pointerId);
      } catch (error) {
        // Synthetic pointers may not support capture.
      }
    };
    row.addEventListener("pointerdown", onDown);
  }

  function syncLayerEditor() {
    const layer = store.activeLayer;
    const editor = $("layer-editor");
    if (!layer) {
      editor.hidden = true;
      return;
    }
    editor.hidden = false;
    $("layer-name").value = layer.name;
    $("layer-opacity").value = String(Math.round(layer.opacity * 100));
    $("layer-opacity-value").textContent = `${Math.round(layer.opacity * 100)}%`;
    paintRange($("layer-opacity"));
    $("layer-blend").value = layer.blend;
    $("layer-lock").textContent = layer.locked ? "Unlock" : "Lock";
  }

  /* ------------------------------------------------------------- history */

  function formatSnapshotTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value || "");
    try {
      return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch (error) {
      return date.toLocaleString();
    }
  }

  async function renderHistory() {
    const listEl = $("history-list");
    if (!listEl) return;
    const snapshots = await listSnapshots().catch(() => []);
    const countEl = $("history-count");
    if (countEl) countEl.textContent = `${snapshots.length} of ${MAX_SNAPSHOTS} snapshots`;
    listEl.innerHTML = "";
    if (!snapshots.length) {
      const empty = document.createElement("div");
      empty.className = "log-empty";
      empty.textContent = "No snapshots yet. Save one before a big change.";
      listEl.append(empty);
      return;
    }
    for (const snapshot of snapshots) {
      const row = document.createElement("div");
      row.className = "history-row";
      row.dataset.snapshotId = snapshot.id;
      if (snapshot.thumbnail) {
        const image = document.createElement("img");
        image.className = "history-thumb";
        image.src = snapshot.thumbnail;
        image.alt = "";
        row.append(image);
      } else {
        const placeholder = document.createElement("div");
        placeholder.className = "history-thumb history-thumb-empty";
        placeholder.textContent = "No preview";
        row.append(placeholder);
      }
      const main = document.createElement("div");
      main.className = "history-main";
      const nameEl = document.createElement("span");
      nameEl.className = "history-name";
      nameEl.textContent = snapshot.name;
      nameEl.title = snapshot.name;
      const timeEl = document.createElement("span");
      timeEl.className = "history-time";
      timeEl.textContent = formatSnapshotTime(snapshot.at);
      const actions = document.createElement("div");
      actions.className = "history-actions";
      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "btn small accent";
      restoreBtn.textContent = "Restore";
      restoreBtn.addEventListener("click", () => restoreSnapshot(snapshot));
      const renameBtn = document.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "btn small ghost";
      renameBtn.textContent = "Rename";
      renameBtn.addEventListener("click", () => renameSnapshotEntry(snapshot));
      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "btn small ghost danger";
      deleteBtn.textContent = "Delete";
      deleteBtn.addEventListener("click", () => removeSnapshotEntry(snapshot));
      actions.append(restoreBtn, renameBtn, deleteBtn);
      main.append(nameEl, timeEl, actions);
      row.append(main);
      listEl.append(row);
    }
  }

  async function restoreSnapshot(snapshot) {
    if (store.previewing) {
      toast("Finish or discard the script preview first.");
      return;
    }
    if (!window.confirm(`Restore "${snapshot.name}"? The current page is replaced — undo puts it back.`)) return;
    try {
      const doc = normalizePage(snapshot.doc, { repair: true });
      store.setDocument(doc, { record: true });
      closeSheets();
      view.fit();
      view.render();
      toast(`Restored "${snapshot.name}". Undo goes back to the page before.`);
    } catch (error) {
      toast(error.message || "That snapshot could not be restored.");
    }
  }

  async function renameSnapshotEntry(snapshot) {
    const next = window.prompt("Rename snapshot", snapshot.name);
    if (next == null) return;
    const name = next.trim().slice(0, 80);
    if (!name) {
      toast("A snapshot needs a name.");
      return;
    }
    await renameSnapshotRecord(snapshot.id, name);
    await renderHistory();
    toast("Snapshot renamed.");
  }

  async function removeSnapshotEntry(snapshot) {
    if (!window.confirm(`Delete snapshot "${snapshot.name}"?`)) return;
    await deleteSnapshotRecord(snapshot.id);
    await renderHistory();
    toast("Snapshot deleted.");
  }

  const snapshotSave = $("snapshot-save");
  if (snapshotSave) {
    snapshotSave.addEventListener("click", async () => {
      if (store.previewing) {
        toast("Finish or discard the script preview first.");
        return;
      }
      const input = $("snapshot-name");
      const typed = input ? input.value.trim() : "";
      const fallback = `${store.doc.name || "Untitled"} ${new Date().toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
      })}`;
      snapshotSave.disabled = true;
      try {
        const result = await createSnapshot({
          doc: store.doc,
          name: typed || fallback,
          screenId: store.activeScreenId,
        });
        if (input) input.value = "";
        await renderHistory();
        if (!result.saved) toast("Snapshot could not be saved — storage may be full.");
        else if (result.dropped) toast(`Saved "${result.snapshot.name}". Kept the newest ${MAX_SNAPSHOTS}.`);
        else toast(`Saved "${result.snapshot.name}".`);
      } catch (error) {
        toast(error.message || "That snapshot could not be saved.");
      } finally {
        snapshotSave.disabled = false;
      }
    });
  }
  const historyButton = $("btn-history");
  if (historyButton) historyButton.addEventListener("click", () => openSheet("sheet-history"));

  /* -------------------------------------------------------------- page size */

  function sizeActiveScreen() {
    const screens = Array.isArray(store.doc.screens) ? store.doc.screens : [];
    return screens.find((screen) => screen.id === store.activeScreenId) || screens[0] || null;
  }

  function sizeFieldValue(input) {
    return input ? Number.parseFloat(input.value) : NaN;
  }

  function syncSizeSheet(force = false) {
    const doc = store.doc;
    if (!doc || !doc.canvas) return;
    const sizing = sizingOf(doc);
    const screen = sizeActiveScreen();
    const activePaint = paintPageFor(doc, store.activeScreenId);
    const paintCanvas = activePaint && activePaint.canvas ? activePaint.canvas : doc.canvas;
    const summary = $("size-summary");
    if (summary) {
      summary.textContent = sizing.linked
        ? `Linked — Paint and every screen are ${paintCanvas.width} × ${paintCanvas.height} px.`
        : `Flexible — Paint is ${paintCanvas.width} × ${paintCanvas.height} px · ${
            screen ? `${screen.name} is ${screen.width} × ${screen.height} px` : "no screen"
          }.`;
    }
    document.querySelectorAll("#size-mode [data-size-mode]").forEach((button) => {
      const on = button.dataset.sizeMode === (sizing.linked ? "linked" : "flexible");
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-pressed", String(on));
    });
    document.querySelectorAll("#size-scale [data-scale]").forEach((button) => {
      const on = button.dataset.scale === (sizing.scale ? "scale" : "crop");
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-pressed", String(on));
    });
    const linkedFields = $("size-linked-fields");
    const flexibleFields = $("size-flexible-fields");
    if (linkedFields) linkedFields.hidden = !sizing.linked;
    if (flexibleFields) flexibleFields.hidden = sizing.linked;
    const setValue = (id, value) => {
      const input = $(id);
      if (input && (force || document.activeElement !== input)) input.value = String(value);
    };
    if (sizing.linked) {
      setValue("size-width", paintCanvas.width);
      setValue("size-height", paintCanvas.height);
    } else {
      setValue("size-paint-width", paintCanvas.width);
      setValue("size-paint-height", paintCanvas.height);
      const label = $("size-screen-label");
      if (label) label.textContent = screen ? `Active screen · ${screen.name}` : "Active screen";
      if (screen) {
        setValue("size-screen-width", screen.width);
        setValue("size-screen-height", screen.height);
      }
      const screenLocked = Boolean(screen && screen.locked === true);
      for (const id of ["size-screen-width", "size-screen-height", "size-match-screen"]) {
        const element = $(id);
        if (!element) continue;
        element.disabled = screenLocked;
        element.title = screenLocked ? "The screen is locked" : "";
      }
      const matchPaint = $("size-match-paint");
      if (matchPaint) matchPaint.disabled = !screen;
    }
  }

  function applyDocSizeChange(work) {
    try {
      store.change((draft) => {
        work(draft);
      }, { size: true });
      view.fit();
      view.render();
      syncSizeSheet(true);
      return true;
    } catch (error) {
      toast(error.message || "That size could not be applied.");
      syncSizeSheet(true);
      return false;
    }
  }

  document.querySelectorAll("#size-mode [data-size-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      const mode = button.dataset.sizeMode;
      const sizing = sizingOf(store.doc);
      if (mode === "linked") {
        if (sizing.linked) return;
        const screen = sizeActiveScreen();
        if (!screen) return;
        const targetW = screen.width;
        const targetH = screen.height;
        const needsResize =
          store.doc.canvas.width !== targetW ||
          store.doc.canvas.height !== targetH ||
          (store.doc.paintPages || []).some(
            (page) => page.canvas.width !== targetW || page.canvas.height !== targetH,
          ) ||
          (store.doc.screens || []).some((item) => item.width !== targetW || item.height !== targetH);
        if (needsResize && (store.doc.screens || []).some((item) => item.locked === true && (item.width !== targetW || item.height !== targetH))) {
          toast("A screen is locked in Layers. Unlock it before linking sizes.");
          return;
        }
        const applied = applyDocSizeChange((draft) => {
          setLinkedMode(draft, true, { screenId: store.activeScreenId, scale: sizingOf(draft).scale });
        });
        if (applied) {
          toast(`Linked — Paint and every screen are ${store.doc.canvas.width} × ${store.doc.canvas.height}.`);
        }
      } else {
        if (!sizing.linked) return;
        const applied = applyDocSizeChange((draft) => {
          setLinkedMode(draft, false, {});
        });
        if (applied) toast("Flexible — Paint and screens can now have their own sizes.");
      }
    });
  });

  document.querySelectorAll("#size-scale [data-scale]").forEach((button) => {
    button.addEventListener("click", () => {
      const next = button.dataset.scale !== "crop";
      store.change((draft) => {
        const sizing = sizingOf(draft);
        draft.sizing = { linked: sizing.linked, scale: next };
      }, { size: true });
      syncSizeSheet(false);
    });
  });

  function applyLinkedSize() {
    const width = sizeFieldValue($("size-width"));
    const height = sizeFieldValue($("size-height"));
    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      syncSizeSheet(true);
      return;
    }
    const targetW = Math.round(clamp(width, 120, 2400));
    const targetH = Math.round(clamp(height, 120, 2400));
    const doc = store.doc;
    const needsResize =
      doc.canvas.width !== targetW ||
      doc.canvas.height !== targetH ||
      (doc.paintPages || []).some((page) => page.canvas.width !== targetW || page.canvas.height !== targetH);
    if (
      needsResize &&
      (doc.screens || []).some(
        (screen) => screen.locked === true && (screen.width !== targetW || screen.height !== targetH),
      )
    ) {
      toast("A screen is locked in Layers. Unlock it before resizing the page.");
      syncSizeSheet(true);
      return;
    }
    const applied = applyDocSizeChange((draft) => {
      setPageSize(draft, targetW, targetH, { linked: true, scale: sizingOf(draft).scale });
    });
    if (applied) toast(`Page size — ${store.doc.canvas.width} × ${store.doc.canvas.height}.`);
  }
  $("size-width")?.addEventListener("change", applyLinkedSize);
  $("size-height")?.addEventListener("change", applyLinkedSize);

  function applyPaintSize() {
    const width = sizeFieldValue($("size-paint-width"));
    const height = sizeFieldValue($("size-paint-height"));
    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      syncSizeSheet(true);
      return;
    }
    const targetW = Math.round(clamp(width, 64, 8192));
    const targetH = Math.round(clamp(height, 64, 8192));
    const screenId = store.activeScreenId;
    applyDocSizeChange((draft) => {
      resizePaintCanvasGeometry(paintPageFor(draft, screenId), targetW, targetH, sizingOf(draft).scale);
    });
  }
  $("size-paint-width")?.addEventListener("change", applyPaintSize);
  $("size-paint-height")?.addEventListener("change", applyPaintSize);

  function applyScreenSize() {
    const screen = sizeActiveScreen();
    if (!screen) return;
    if (screen.locked === true) {
      toast(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
      syncSizeSheet(true);
      return;
    }
    const width = sizeFieldValue($("size-screen-width"));
    const height = sizeFieldValue($("size-screen-height"));
    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      syncSizeSheet(true);
      return;
    }
    const targetW = Math.round(clamp(width, 120, 2400));
    const targetH = Math.round(clamp(height, 120, 2400));
    applyDocSizeChange((draft) => {
      const target = (draft.screens || []).find((item) => item.id === screen.id);
      if (target) resizeScreenGeometry(target, targetW, targetH, sizingOf(draft).scale);
    });
  }
  $("size-screen-width")?.addEventListener("change", applyScreenSize);
  $("size-screen-height")?.addEventListener("change", applyScreenSize);

  $("size-match-paint")?.addEventListener("click", () => {
    const screen = sizeActiveScreen();
    if (!screen) return;
    const applied = applyDocSizeChange((draft) => {
      matchPaintToScreen(draft, screen.id, sizingOf(draft).scale);
    });
    if (applied) toast(`Paint canvas matched ${screen.name}.`);
  });

  $("size-match-screen")?.addEventListener("click", () => {
    const screen = sizeActiveScreen();
    if (!screen) return;
    if (screen.locked === true) {
      toast(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
      return;
    }
    const applied = applyDocSizeChange((draft) => {
      matchScreenToPaint(draft, screen.id, sizingOf(draft).scale);
    });
    if (applied) toast(`${screen.name} matched the Paint canvas.`);
  });

  const pageSizeButton = $("btn-page-size");
  if (pageSizeButton) pageSizeButton.addEventListener("click", () => openSheet("sheet-size"));

  /* ------------------------------------------------------------ export sheet */

  function buildExports() {
    const list = $("export-list");
    list.innerHTML = "";
    let currentGroup = null;
    for (const item of EXPORT_ROWS) {
      if (item.group && item.group !== currentGroup) {
        currentGroup = item.group;
        const label = document.createElement("div");
        label.className = "export-group-label";
        label.textContent = item.group;
        list.append(label);
      }
      const row = document.createElement("div");
      row.className = "export-row";
      const head = document.createElement("div");
      head.className = "export-head";
      head.innerHTML = `
        <span class="export-badge ${item.format}">${item.badge}</span>
        <span class="export-text">
          <span class="export-title">${item.title}</span>
          <span class="export-note">${item.note}</span>
        </span>
      `;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn small";
      button.textContent = "Export";
      button.addEventListener("click", () => runExport(item.format, button));
      head.append(button);
      row.append(head);

      if (item.format === "png") {
        const extra = document.createElement("div");
        extra.className = "export-extra";
        const seg = document.createElement("div");
        seg.className = "seg";
        [1, 2, 3].forEach((scale) => {
          const option = document.createElement("button");
          option.type = "button";
          option.textContent = `${scale}×`;
          option.dataset.scale = String(scale);
          option.classList.toggle("is-on", state.pngScale === scale);
          option.addEventListener("click", () => {
            state.pngScale = scale;
            seg.querySelectorAll("button").forEach((other) => {
              other.classList.toggle("is-on", Number(other.dataset.scale) === scale);
            });
          });
          seg.append(option);
        });
        extra.append(seg);
        row.append(extra);
      }

      if (item.format === "jpeg") {
        const extra = document.createElement("div");
        extra.className = "export-extra";
        extra.innerHTML = `
          <div class="quality">
            <input class="range" type="range" id="jpeg-quality" min="40" max="100" step="1" aria-label="JPEG quality">
            <output class="pill-value" id="jpeg-quality-value">${state.jpegQuality}</output>
          </div>
        `;
        const range = extra.querySelector("#jpeg-quality");
        const value = extra.querySelector("#jpeg-quality-value");
        range.value = String(state.jpegQuality);
        paintRange(range);
        range.addEventListener("input", (event) => {
          state.jpegQuality = Number(event.target.value);
          value.textContent = String(state.jpegQuality);
          paintRange(event.target);
        });
        row.append(extra);
      }

      if (item.format === "print" || item.format === "pdf") {
        const extra = document.createElement("div");
        extra.className = "export-extra";
        const label = document.createElement("span");
        label.className = "field-label";
        label.textContent = "Page";
        const seg = document.createElement("div");
        seg.className = "seg";
        for (const page of PAGES) {
          const option = document.createElement("button");
          option.type = "button";
          option.textContent = PAGE_NAMES[page];
          option.dataset.page = page;
          option.classList.toggle("is-on", state.page === page);
          option.addEventListener("click", () => {
            state.page = page;
            buildExports();
          });
          seg.append(option);
        }
        extra.append(label, seg);
        row.append(extra);
      }

      list.append(row);
    }
  }

  async function runExport(format, button) {
    button.disabled = true;
    toast(`Preparing ${format.toUpperCase()}…`);
    try {
      const result = await exportDocument(store.doc, format, {
        scale: state.pngScale,
        quality: state.jpegQuality / 100,
        page: state.page,
        dpi: 300,
        screenId: store.activeScreenId,
      });
      const name = fileName(store.doc, result.extension);
      await saveBlob(result.blob, name);
      closeSheets();
      toast(`Saved ${name}`);
    } catch (error) {
      toast(error.message || "That export failed.");
    } finally {
      button.disabled = false;
    }
  }

  /* ---------------------------------------------------------------- AI sheet */

  document.querySelectorAll("#ai-tabs [data-tab]").forEach((button) => {
    button.addEventListener("click", () => selectTab(button.dataset.tab));
  });

  function selectTab(name) {
    document.querySelectorAll("#ai-tabs [data-tab]").forEach((button) => {
      const on = button.dataset.tab === name;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-selected", String(on));
    });
    $("panel-ask").hidden = name !== "ask";
    $("panel-agent").hidden = name !== "agent";
    $("panel-import").hidden = name !== "import";
    if (name === "agent") syncAgent();
  }

  for (const provider of PROVIDERS) {
    const option = document.createElement("option");
    option.value = provider.id;
    option.textContent = provider.browser === false
      ? `${provider.name} · ${provider.model} · cannot paint in a web page`
      : `${provider.name} · ${provider.model}`;
    option.disabled = provider.browser === false;
    $("ai-provider").append(option);
  }

  function syncKeyStorage() {
    const count = storedKeyCount();
    $("ai-keys-state").textContent = count
      ? `${count} provider ${count === 1 ? "key" : "keys"} stored in this browser's localStorage.`
      : "No provider keys stored.";
    $("ai-key-clear").disabled = count === 0;
  }

  function syncProvider() {
    const provider = providerById($("ai-provider").value);
    $("ai-model").textContent = provider.model;
    $("ai-key-link").href = provider.keyUrl;
    const key = loadKey(provider.id);
    $("ai-key").value = key;
    const blocked = provider.browser === false;
    $("ai-generate").disabled = blocked;
    $("ai-key").disabled = blocked;
    $("ai-key-save").disabled = blocked;
    if (blocked) {
      $("ai-key-state").textContent = `${provider.name} refuses requests from a web page, so it cannot paint here. Choose Google, or paint from the Agent channel.`;
    } else {
      $("ai-key-state").textContent = key
        ? `A key is saved for ${provider.name} in this browser.`
        : `No key yet. It stays in this browser, never in the drawing.`;
    }
    syncKeyStorage();
  }

  $("ai-provider").addEventListener("change", syncProvider);

  $("ai-key-save").addEventListener("click", () => {
    const provider = providerById($("ai-provider").value);
    const key = $("ai-key").value.trim();
    saveKey(provider.id, key);
    syncProvider();
    toast(key ? `Key saved for ${provider.name}.` : "Key removed.");
  });

  $("ai-key-clear").addEventListener("click", () => {
    const removed = clearAllKeys();
    $("ai-key").value = "";
    syncProvider();
    toast(
      removed === 1
        ? "Cleared 1 provider key."
        : `Cleared ${removed} provider keys.`,
    );
  });

  const suggestionRow = $("ai-suggestions");
  for (const suggestion of SUGGESTIONS) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip-suggestion";
    chip.textContent = suggestion;
    chip.addEventListener("click", () => {
      $("ai-prompt").value = suggestion;
      $("ai-prompt").focus();
    });
    suggestionRow.append(chip);
  }

  function setAiStatus(message) {
    $("ai-status").textContent = message;
  }

  $("ai-generate").addEventListener("click", async () => {
    const provider = providerById($("ai-provider").value);
    const key = loadKey(provider.id);
    if (!key) {
      setAiStatus(`Add your ${provider.name} key first — it stays in this browser.`);
      return;
    }
    if (!agent) {
      setAiStatus("The AI channel is still opening; try again in a moment.");
      return;
    }
    const prompt = $("ai-prompt").value.trim();
    if (!prompt) {
      setAiStatus("Describe the picture first.");
      return;
    }
    const button = $("ai-generate");
    button.disabled = true;
    button.textContent = "Painting…";
    setAiStatus(`Asking ${provider.name}…`);
    try {
      const result = await generateImage({ provider: provider.id, key, prompt });
      setAiStatus("Placing the picture on an AI layer…");
      await agent.api.image({ png: result.png });
      setAiStatus(`Painted with ${result.model}. It can be hidden, locked or undone.`);
      toast("The AI painted a picture.");
      closeSheets();
    } catch (error) {
      setAiStatus(error.message || "That did not work.");
    } finally {
      button.disabled = provider.browser === false;
      button.textContent = "Paint it";
    }
  });

  $("btn-copy-api").addEventListener("click", () => {
    if (!agent) return;
    copyText(agent.describe(), "The API description");
  });

  $("btn-copy-starter").addEventListener("click", () => {
    if (!agent) return;
    copyText(agent.starterScript(), "The starter script");
  });

  $("btn-clear-log").addEventListener("click", () => {
    if (agent) agent.entries.length = 0;
    renderLog();
    toast("Log cleared.");
  });

  function syncAgent() {
    if (!agent) {
      $("api-reference").textContent = "The AI channel is still opening…";
      return;
    }
    $("api-reference").textContent = agent.describe();
    renderLog();
  }

  function renderLog() {
    const list = $("log-list");
    if (!agent) {
      list.innerHTML = '<div class="log-empty">The AI channel is still opening…</div>';
      return;
    }
    if (!agent.entries.length) {
      list.innerHTML =
        '<div class="log-empty">No commands yet. Draw here, or run paintAgent.stroke({…}) in the console.</div>';
      return;
    }
    list.innerHTML = agent.entries
      .slice(0, 40)
      .map(
        (entry) => `
        <div class="log-row${entry.ok ? "" : " failed"}">
          <span class="log-time">${escapeHtml(entry.at.slice(11, 19))}</span>
          <span class="log-op">${escapeHtml(entry.op)}</span>
          <span class="log-text" title="${escapeHtml(entry.ok ? entry.summary : entry.error)}">${escapeHtml(
            entry.ok ? entry.summary : entry.error,
          )}</span>
        </div>`,
      )
      .join("");
  }

  /* -------------------------------------------------------------- import */

  $("btn-choose-script").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      $("import-text").value = text;
      handleImport(text);
    } catch (error) {
      $("import-status").textContent = "That file could not be read.";
    }
  });

  $("btn-import-load").addEventListener("click", () => handleImport($("import-text").value));

  function setImportStatus(message) {
    $("import-status").textContent = message;
  }

  function handleImport(text) {
    const raw = String(text || "").trim();
    if (!raw) {
      setImportStatus("Paste a script or choose a file first.");
      return;
    }
    // A second script replaces the first: put the drawing back before reading it,
    // so the new script previews over the real drawing and not over a rehearsal.
    if (state.player) discardImport();
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      setImportStatus("That is not JSON. A script is { \"commands\": [ … ] }.");
      return;
    }
    if (parsed && (parsed.format === "paint" || parsed.format === "ui" || parsed.format === "page")) {
      try {
        // Strict, like the menu's Open: a damaged file says what is wrong
        // instead of quietly losing strokes or screens.
        const doc = normalizePage(parsed, { repair: false });
        store.setDocument(doc, { record: true });
        view.fit();
        closeSheets();
        toast(`Opened ${doc.name}.`);
      } catch (error) {
        setImportStatus(error.message || "That document could not be opened.");
      }
      return;
    }
    try {
      state.player = new ScriptPlayer(store, parsed);
    } catch (error) {
      setImportStatus(error.message || "That script could not be read.");
      return;
    }
    const player = state.player;
    $("scrubber").hidden = false;
    const range = $("scrub-range");
    range.max = String(player.length);
    range.value = "0";
    player.preview(0);
    updateScrubber();
    setImportStatus(`Loaded ${player.length} commands. Scrub through them, then Keep or Discard.`);
  }

  $("scrub-range").addEventListener("input", (event) => {
    if (!state.player) return;
    stopScript();
    state.player.preview(Number(event.target.value));
    updateScrubber();
  });

  $("scrub-play").addEventListener("click", playScript);
  $("scrub-keep").addEventListener("click", keepImport);
  $("scrub-discard").addEventListener("click", () => {
    discardImport();
    toast("Discarded.");
  });

  function updateScrubber() {
    const player = state.player;
    if (!player) return;
    $("scrub-label").textContent = `${player.index} / ${player.length}`;
    $("scrub-note").textContent = player.errors.length
      ? `${player.errors.length} skipped`
      : player.index >= player.length
        ? "ready"
        : "";
    view.requestRender();
  }

  function playScript() {
    const player = state.player;
    if (!player) return;
    if (state.playTimer) {
      stopScript();
      return;
    }
    if (player.index >= player.length) player.preview(0);
    $("scrub-play").textContent = "Pause";
    const step = Math.max(1, Math.ceil(player.length / 120));
    state.playTimer = setInterval(() => {
      player.preview(player.index + step);
      $("scrub-range").value = String(player.index);
      updateScrubber();
      if (player.index >= player.length) {
        stopScript();
        if (state.demoRun) finishDemo();
      }
    }, 55);
  }

  function stopScript() {
    if (state.playTimer) {
      clearInterval(state.playTimer);
      state.playTimer = 0;
    }
    $("scrub-play").textContent = "Play";
  }

  function keepImport() {
    if (!state.player) return;
    stopScript();
    state.demoRun = false;
    state.player.keep();
    state.player = null;
    $("scrubber").hidden = true;
    $("import-status").textContent = "Kept. Undo puts it back.";
    closeSheets({ keepImport: true });
    toast("Kept. Undo puts it back.");
  }

  function discardImport() {
    stopScript();
    state.demoRun = false;
    if (state.player) state.player.discard();
    state.player = null;
    $("scrubber").hidden = true;
    $("scrub-range").max = "0";
    $("scrub-range").value = "0";
    $("scrub-label").textContent = "0 / 0";
    $("scrub-note").textContent = "";
    $("import-status").textContent = "";
  }

  /* ------------------------------------------------------------ shortcuts */

  window.addEventListener("keydown", (event) => {
    if (document.body.dataset.mode === "builder") return;
    if (document.body.classList.contains("presentation-open")) return;
    if (document.body.classList.contains("start-open")) return;
    if (openSheetId) return;
    const tag = document.activeElement ? document.activeElement.tagName : "";
    if (/input|textarea|select/i.test(tag)) return;
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (meta && key === "z") {
      event.preventDefault();
      if (event.shiftKey) store.redo();
      else store.undo();
      return;
    }
    if (meta && key === "s") {
      event.preventDefault();
      store.doc && exportDocument(store.doc, "paint").then(async (result) => {
        await saveBlob(result.blob, fileName(store.doc, result.extension));
        toast("Saved .paint");
      }).catch((error) => toast(error.message || "That save failed."));
      return;
    }
    if (meta && event.key === "0") {
      event.preventDefault();
      view.fit();
      return;
    }
    if (meta) return;
    const tools = {
      b: "pen",
      m: "marker",
      p: "pencil",
      a: "airbrush",
      e: "eraser",
      c: CURVE_TOOL,
      l: "line",
      r: "rectangle",
      o: "ellipse",
    };
    if (tools[key]) setTool(tools[key]);
  });

  /* --------------------------------------------------------------- sync */

  function syncStore() {
    $("doc-name").textContent = store.doc.name || "Untitled";
    $("doc-name").title = store.doc.name || "Untitled";
    $("btn-undo").disabled = !store.canUndo;
    $("btn-redo").disabled = !store.canRedo;
    $("layer-count").textContent = String((activePaintDoc().layers || []).length);
    updateMeta();
    if (openSheetId === "sheet-layers") renderLayers();
    if (openSheetId === "sheet-size") syncSizeSheet(false);
  }

  function updateMeta() {
    const doc = activePaintDoc();
    const zoom = Math.round((view.zoom || 1) * 100);
    $("doc-meta").textContent = `${doc.canvas.width} × ${doc.canvas.height} · ${zoom}%`;
    const note = $("page-size-note");
    if (note) {
      const sizing = sizingOf(store.doc);
      note.textContent = `${store.doc.canvas.width} × ${store.doc.canvas.height} · ${sizing.linked ? "linked" : "flexible"}`;
    }
  }

  store.on(() => syncStore());
  syncStore();
  syncBrush(false);

  return {
    toast,
    closeSheets: () => closeSheets(),
    setAgent(instance) {
      agent = instance;
      syncAgent();
    },
    onAgentEvent(event) {
      if (!event || event.type !== "log") return;
      if (openSheetId === "sheet-ai") renderLog();
      const button = $("btn-ai");
      button.classList.remove("pulse");
      void button.offsetWidth;
      button.classList.add("pulse");
    },
    setZoom() {
      updateMeta();
    },
    openLayers() {
      openSheet("sheet-layers");
    },
    openHistory() {
      openSheet("sheet-history");
    },
    openComments() {
      openSheet("sheet-comments");
    },
    openSize() {
      openSheet("sheet-size");
    },
    isUiLayoutVisible() {
      return view.showUiLayout !== false;
    },
    setUiLayoutVisible,
    toggleUiLayout,
    syncCurveBar,
    setPickedColor,
    rememberRecentColor,
  };
}
