// Paint — the chrome.
//
// Two painters, one set of controls: every button here is the hand's version
// of something window.paintAgent can do too, and every layer shows who made it.

import { BLENDS, TOOLS, TOOL_LABELS, createDocument, createLayer, normalizeDocument } from "./document.js";
import { ScriptPlayer } from "./agent.js";
import { PROVIDERS, generateImage, loadKey, providerById, saveKey } from "./ai.js";
import { saveBlob, exportDocument, fileName } from "./export.js";
import { DEMO_NAME, demoPaper, demoScript } from "./demo.js";

const $ = (id) => document.getElementById(id);

const ICONS = {
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4.6 19.6 20"/><path d="M9.6 6.2A9.6 9.6 0 0 1 12 5.8c6 0 9.5 6.2 9.5 6.2a17 17 0 0 1-2.8 3.4"/><path d="M6.4 8.3A16.6 16.6 0 0 0 2.5 12S6 18.2 12 18.2a9.4 9.4 0 0 0 3.4-.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2.4"/><path d="M8.2 10.5V7.6a3.8 3.8 0 0 1 7.6 0v2.9"/></svg>',
  unlock:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="10.5" width="15" height="10" rx="2.4"/><path d="M8.2 10.5V7.6a3.8 3.8 0 0 1 7.3-1.6"/></svg>',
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
  eraser:
    '<path d="m7.4 16.8 8.2-8.2a2.4 2.4 0 0 1 3.4 0l1.4 1.4a2.4 2.4 0 0 1 0 3.4l-6.2 6.2H8.4l-1-1a2.4 2.4 0 0 1 0-1.8Z"/><path d="M6 21h14"/>',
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
    badge: "PNG",
    title: "PNG",
    note: "Raster · lossless · 1×, 2× or 3×",
  },
  {
    format: "jpeg",
    badge: "JPG",
    title: "JPEG",
    note: "Raster · small file · quality you choose",
  },
  {
    format: "print",
    badge: "PRINT",
    title: "Print",
    note: "PNG · 300 dpi · the paper on a white page",
  },
  {
    format: "svg",
    badge: "SVG",
    title: "SVG",
    note: "Vector · one path per stroke",
  },
  {
    format: "pdf",
    badge: "PDF",
    title: "PDF",
    note: "Vector page · readable at any size",
  },
  {
    format: "paint",
    badge: "PAINT",
    title: ".paint",
    note: "This document · strokes and layers",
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
    .replace(/"/g, "&quot;");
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
    sizes: { pen: 8, marker: 26, pencil: 5, chalk: 16, watercolor: 60, airbrush: 48, eraser: 28 },
    opacities: { pen: 1, marker: 0.9, pencil: 0.95, chalk: 0.85, watercolor: 0.7, airbrush: 0.85, eraser: 1 },
    pressures: { pen: 1, marker: 1, pencil: 1, chalk: 1, watercolor: 1, airbrush: 1, eraser: 1 },
  };
  try {
    const raw = JSON.parse(localStorage.getItem("paint.brush") || "null");
    if (!raw || typeof raw !== "object") return fallback;
    const merged = {
      tool: TOOLS.includes(raw.tool) ? raw.tool : fallback.tool,
      color: typeof raw.color === "string" ? raw.color : fallback.color,
      sizes: { ...fallback.sizes },
      opacities: { ...fallback.opacities },
      pressures: { ...fallback.pressures },
    };
    for (const tool of TOOLS) {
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

export function initUI({ store, view }) {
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
    if (id === "sheet-menu") {
      $("doc-name-input").value = store.doc.name || "Untitled";
    }
    if (id === "sheet-layers") renderLayers();
    if (id === "sheet-export") buildExports();
    if (id === "sheet-ai") {
      syncAgent();
      syncProvider();
    }
    if (id === "sheet-color") syncPalette();
    if (id === "sheet-guides") syncGuides();
    openSheetId = id;
    sheet.classList.add("open");
    sheet.setAttribute("aria-hidden", "false");
    scrim.hidden = false;
    requestAnimationFrame(() => scrim.classList.add("open"));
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
    setTimeout(() => {
      if (!openSheetId) scrim.hidden = true;
    }, 280);
  }

  scrim.addEventListener("click", () => closeSheets());
  document.querySelectorAll("[data-close]").forEach((button) => {
    button.addEventListener("click", () => closeSheets());
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && openSheetId) closeSheets();
  });

  /* --------------------------------------------------------------- brushes */

  const brushRow = $("brush-row");
  for (const tool of TOOLS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "brush";
    button.dataset.tool = tool;
    button.setAttribute("aria-label", TOOL_LABELS[tool]);
    button.setAttribute("title", TOOL_LABELS[tool]);
    button.setAttribute("aria-pressed", "false");
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${TOOL_ICONS[tool]}</svg><span class="brush-label">${TOOL_LABELS[tool]}</span>`;
    button.addEventListener("click", () => setTool(tool));
    brushRow.append(button);
  }

  function setTool(tool) {
    brush.tool = tool;
    syncBrush(true);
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

  $("btn-color").addEventListener("click", () => openSheet("sheet-color"));

  /* ---------------------------------------------------------------- colour */

  const paletteEl = $("palette");
  for (const color of PALETTE) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "swatch-option";
    button.style.background = color;
    button.dataset.color = color;
    button.setAttribute("aria-label", `Colour ${color}`);
    button.addEventListener("click", () => {
      brush.color = color;
      syncBrush(true);
      syncPalette();
      closeSheets();
    });
    paletteEl.append(button);
  }

  function syncPalette() {
    $("custom-color").value = /^#[0-9a-f]{6}$/i.test(brush.color) ? brush.color : "#1b1a18";
    document.querySelectorAll(".swatch-option").forEach((button) => {
      button.classList.toggle("is-on", button.dataset.color === brush.color);
    });
  }

  $("custom-color").addEventListener("input", (event) => {
    brush.color = event.target.value;
    syncBrush(true);
    syncPalette();
  });

  /* ---------------------------------------------------------------- guides */

  function syncGuides() {
    document.querySelectorAll("#guide-grid [data-grid]").forEach((button) => {
      button.classList.toggle("is-on", view.guides.grid === button.dataset.grid);
    });
    document.querySelectorAll("#guide-align [data-align]").forEach((button) => {
      button.classList.toggle("is-on", view.guides[button.dataset.align] === true);
    });
    document.querySelectorAll("#guide-symmetry [data-symmetry]").forEach((button) => {
      button.classList.toggle("is-on", view.guides.symmetry === button.dataset.symmetry);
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

  /* ------------------------------------------------------------ top bar */

  $("btn-menu").addEventListener("click", () => openSheet("sheet-menu"));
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
      const hasDrawing = store.doc.strokes.length + store.doc.images.length > 0;
      if (hasDrawing && !window.confirm("Start a new paper? This drawing is replaced — save it first to keep it.")) {
        return;
      }
      const [width, height] = button.dataset.paper.split("x").map(Number);
      store.setDocument(createDocument({ width, height }), { record: true });
      view.fit();
      closeSheets();
      toast(`A ${width} × ${height} paper.`);
    });
  });

  $("btn-open-doc").addEventListener("click", () => $("file-open-doc").click());
  $("file-open-doc").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const doc = normalizeDocument(JSON.parse(text), { repair: false });
      store.setDocument(doc, { record: true });
      view.fit();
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

  /* ------------------------------------------------------------------ demo */

  // A demo nobody has to draw: the script paints itself on the paper, then the
  // result stays as an ordinary drawing — one undo away from an empty page.
  $("btn-demo").addEventListener("click", () => paintTheDemo());

  function paintTheDemo() {
    const hasDrawing = store.doc.strokes.length + store.doc.images.length > 0;
    // The example opens by itself on a first run; asking to replace the example
    // with the example is a needless prompt, but anything the person did is not.
    const untouchedExample = store.doc.name === DEMO_NAME && !store.canUndo;
    if (hasDrawing && !untouchedExample && !window.confirm("Paint the example? This drawing is replaced — save it first to keep it.")) {
      return;
    }
    stopScript();
    if (state.player) discardImport();
    closeSheets();
    store.setDocument(demoPaper(), { record: false });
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
      const created = createLayer({ name: `Layer ${doc.layers.length + 1}`, owner: "human" });
      doc.layers.push(created);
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
      const target = doc.layers.find((item) => item.id === layer.id);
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
      const target = doc.layers.find((item) => item.id === layer.id);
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
      const target = doc.layers.find((item) => item.id === layer.id);
      if (target && BLENDS.includes(blend)) target.blend = blend;
    });
  });

  $("layer-lock").addEventListener("click", () => {
    const layer = store.activeLayer;
    if (!layer) return;
    store.change((doc) => {
      const target = doc.layers.find((item) => item.id === layer.id);
      if (target) target.locked = !target.locked;
    });
  });

  $("layer-delete").addEventListener("click", () => {
    const layer = store.activeLayer;
    if (!layer) return;
    if (layer.locked) {
      toast(`"${layer.name}" is locked. Unlock it first.`);
      return;
    }
    if (store.doc.layers.length <= 1) {
      toast("The last layer stays — clear it instead.");
      return;
    }
    store.change((doc) => {
      doc.layers = doc.layers.filter((item) => item.id !== layer.id);
      doc.strokes = doc.strokes.filter((stroke) => stroke.layerId !== layer.id);
      doc.images = doc.images.filter((image) => image.layerId !== layer.id);
    });
    toast(`Deleted ${layer.name}.`);
    renderLayers();
  });

  function renderLayers() {
    const list = $("layer-list");
    const doc = store.doc;
    list.innerHTML = "";
    [...doc.layers].reverse().forEach((layer) => {
      const row = document.createElement("div");
      row.className = `layer-row${layer.id === store.activeLayerId ? " is-active" : ""}`;
      row.tabIndex = 0;
      row.setAttribute("role", "button");
      row.setAttribute("aria-pressed", String(layer.id === store.activeLayerId));
      row.innerHTML = `
        <button class="layer-eye${layer.visible ? " on" : ""}" type="button" aria-label="${layer.visible ? "Hide" : "Show"} ${escapeHtml(layer.name)}">${layer.visible ? ICONS.eye : ICONS.eyeOff}</button>
        <span class="layer-main">
          <span class="layer-name">${escapeHtml(layer.name)}</span>
          <span class="layer-sub">${layer.type} · ${layer.blend}</span>
        </span>
        <span class="owner ${layer.owner}">${layer.owner === "ai" ? "AI" : "Human"}</span>
        <button class="layer-lock${layer.locked ? " on" : ""}" type="button" aria-label="${layer.locked ? "Unlock" : "Lock"} ${escapeHtml(layer.name)}">${layer.locked ? ICONS.lock : ICONS.unlock}</button>
      `;
      row.querySelector(".layer-eye").addEventListener("click", (event) => {
        event.stopPropagation();
        store.change((draft) => {
          const target = draft.layers.find((item) => item.id === layer.id);
          if (target) target.visible = !target.visible;
        });
      });
      row.querySelector(".layer-lock").addEventListener("click", (event) => {
        event.stopPropagation();
        store.change((draft) => {
          const target = draft.layers.find((item) => item.id === layer.id);
          if (target) target.locked = !target.locked;
        });
      });
      row.addEventListener("click", (event) => {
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
      list.append(row);
    });
    syncLayerEditor();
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

  /* ------------------------------------------------------------ export sheet */

  function buildExports() {
    const list = $("export-list");
    list.innerHTML = "";
    for (const item of EXPORT_ROWS) {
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
  }

  $("ai-provider").addEventListener("change", syncProvider);

  $("ai-key-save").addEventListener("click", () => {
    const provider = providerById($("ai-provider").value);
    const key = $("ai-key").value.trim();
    saveKey(provider.id, key);
    syncProvider();
    toast(key ? `Key saved for ${provider.name}.` : "Key removed.");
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
    if (parsed && parsed.format === "paint") {
      try {
        // Strict, like the menu's Open: a damaged file says what is wrong
        // instead of quietly losing strokes.
        const doc = normalizeDocument(parsed, { repair: false });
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
    const tools = { b: "pen", m: "marker", p: "pencil", a: "airbrush", e: "eraser" };
    if (tools[key]) setTool(tools[key]);
  });

  /* --------------------------------------------------------------- sync */

  function syncStore() {
    $("doc-name").textContent = store.doc.name || "Untitled";
    $("btn-undo").disabled = !store.canUndo;
    $("btn-redo").disabled = !store.canRedo;
    $("layer-count").textContent = String(store.doc.layers.length);
    updateMeta();
    if (openSheetId === "sheet-layers") renderLayers();
  }

  function updateMeta() {
    const doc = store.doc;
    const zoom = Math.round((view.zoom || 1) * 100);
    $("doc-meta").textContent = `${doc.canvas.width} × ${doc.canvas.height} · ${zoom}%`;
  }

  store.on(() => syncStore());
  syncStore();
  syncBrush(false);

  return {
    toast,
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
  };
}
