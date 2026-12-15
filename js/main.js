// Paint — the opening chord.
//
// One page, one store, two modes. The painted layers and the Screens layout
// live in the same document and share one undo stack and one autosave, so a
// stroke in Paint and a change in Screens are the same page's history. Tabs on
// the same page sync through BroadcastChannel (with a storage fallback).
//
// A fresh device opens on the start screen: page templates and recent pages,
// with no page open until one is chosen. The New button brings it back from
// either mode without replacing the current page.

import { setImageListener } from "./renderer.js";
import { PaintView } from "./tools.js";
import { PaintAgent } from "./agent.js";
import { initUI } from "./ui.js";
import { initUiBuilder } from "./ui-main.js";
import { createPageSync } from "./sync.js";
import { loadDocument, loadPageDocument, loadUiDocument, savePageDocument } from "./storage.js";
import { PageStore, createPageDocument, normalizePage, pageFromHalves, paintDocFor, paintPageFor } from "./page.js";
import { createLayer } from "./document.js";
import { findNodePath, nodeLockInfo, screenById, uid } from "./ui-model.js";
import { nodePageRect } from "./ui-paint-source.js";
import { PAGE_TEMPLATES, createPageFromTemplate } from "./templates.js";
import { listRecentPages, recentEntry, saveRecentList, upsertRecentPage } from "./recents.js";
import { initStartScreen } from "./start-screen.js";
import { initPresentation } from "./presentation.js";

const byId = (id) => document.getElementById(id);

const store = new PageStore(createPageDocument({ starter: false }));

let ui = null;
let builder = null;
let startScreen = null;
let presentation = null;
const view = new PaintView({
  main: byId("paper"),
  overlay: byId("overlay"),
  stage: byId("stage"),
  store,
  onViewChange: () => {
    if (ui) ui.setZoom();
  },
  onCurveChange: () => {
    if (ui) ui.syncCurveBar();
  },
  onPickColor: (hex) => {
    if (ui) ui.setPickedColor(hex);
  },
  onUseColor: (hex) => {
    if (ui) ui.rememberRecentColor(hex);
  },
});

ui = initUI({
  store,
  view,
  onNewPage: () => openStartScreen(),
  onOpenDocument: (doc) => adoptPage(doc),
  onVisibilityChange: () => syncQuickVisibility(),
  onPresent: () => {
    if (presentation) presentation.open();
  },
});
setImageListener(() => view.requestRender());

const agent = new PaintAgent({
  store,
  notify: (event) => ui.onAgentEvent(event),
});
ui.setAgent(agent);

window.paintAgent = agent.api;
window.paint = { store, view, agent, ui };
window.paintReady = false;

/* --------------------------------------------------------------- autosave */

let saveTimer = 0;
let pageOpen = false;
let recentPages = [];
let currentRecentId = null;
let recentDirty = false;

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  // Never keep a rehearsal: while a script is previewed the page on screen is
  // not the real page, and writing it would lose the real one on reload.
  if (store.previewing || !pageOpen) return;
  savePageDocument(store.doc).catch(() => {});
  if (recentDirty) {
    recentDirty = false;
    rememberCurrent();
  }
}

function samePageContent(left, right) {
  if (!left || !right) return false;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch (error) {
    return false;
  }
}

function rememberCurrent(at = new Date().toISOString()) {
  if (!pageOpen || !currentRecentId) return;
  const entry = recentEntry(store.doc, currentRecentId, at);
  recentPages = upsertRecentPage(recentPages, entry);
  saveRecentList(recentPages).catch(() => {});
  if (startScreen && startScreen.isOpen()) startScreen.renderRecent(recentPages);
}

/** Open a page as the current one, keeping the page being left in Recent. */
function adoptPage(doc, options = {}) {
  if (!doc || typeof doc !== "object") return;
  if (view && typeof view.cancelCurve === "function") view.cancelCurve();
  const record = pageOpen ? options.record !== false : false;
  if (pageOpen) {
    rememberCurrent();
    savePageDocument(store.doc).catch(() => {});
  }
  pageOpen = true;
  currentRecentId = options.recentId || uid("recent");
  store.setDocument(doc, { record });
  clearTimeout(saveTimer);
  saveTimer = 0;
  recentDirty = false;
  rememberCurrent();
  savePageDocument(store.doc).catch(() => {});
  const activePaint = paintDocFor(store.doc, store.activeScreenId);
  lastCanvasSize = `${activePaint.canvas.width}x${activePaint.canvas.height}`;
  view.fit();
  view.requestRender();
  if (startScreen) startScreen.close();
}

function openStartScreen() {
  if (saveTimer) saveNow();
  if (startScreen) startScreen.open();
}

let lastCanvasSize = "";

store.on((event) => {
  const activePaint = paintDocFor(store.doc, store.activeScreenId);
  const sizeKey = `${activePaint.canvas.width}x${activePaint.canvas.height}`;
  if (sizeKey !== lastCanvasSize) {
    lastCanvasSize = sizeKey;
    requestAnimationFrame(() => {
      view.fit();
      view.render();
    });
  }
  view.requestRender();
  if (!pageOpen) return;
  if (event && event.hint && event.hint.live) return;
  if (event && (event.type === "active" || event.type === "active-screen")) return;
  recentDirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 700);
});

window.addEventListener("pagehide", saveNow);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveNow();
});

/* --------------------------------------------------------------- the shelf */

let page = null;
const savedPage = await loadPageDocument().catch(() => null);
if (savedPage) {
  try {
    page = normalizePage(savedPage, { repair: true });
  } catch (error) {
    console.warn("ProgrammArtist could not reopen the last page:", error.message);
  }
}

if (!page) {
  // First run after the update: fold the old separate painting and Screens
  // documents into one page and keep it under the new key.
  const [oldPaint, oldUi] = await Promise.all([
    loadDocument().catch(() => null),
    loadUiDocument().catch(() => null),
  ]);
  if (oldPaint || oldUi) {
    try {
      page = pageFromHalves(oldPaint, oldUi);
      savePageDocument(page).catch(() => {});
    } catch (error) {
      console.warn("ProgrammArtist could not combine the old documents:", error.message);
    }
  }
}

recentPages = await listRecentPages();
if (page) {
  store.setDocument(page, { record: false });
  pageOpen = true;
  const match = recentPages.find((entry) => entry.doc && samePageContent(entry.doc, page));
  if (match) {
    currentRecentId = match.id;
    recentPages = upsertRecentPage(recentPages, { ...match, doc: page });
  } else {
    currentRecentId = uid("recent");
    recentPages = upsertRecentPage(recentPages, recentEntry(page, currentRecentId));
  }
  saveRecentList(recentPages).catch(() => {});
}

startScreen = initStartScreen({
  getRecentPages: () => recentPages,
  getCurrentPageName: () => (pageOpen ? store.doc.name || "Untitled" : null),
  onTemplate: (template) => {
    try {
      const doc = createPageFromTemplate(template);
      adoptPage(doc);
      ui.toast(`${template.name} — ${template.width} × ${template.height}.`);
    } catch (error) {
      ui.toast(error.message || "That template could not be created.");
    }
  },
  onRecent: (entry) => {
    try {
      const doc = normalizePage(entry.doc, { repair: true });
      adoptPage(doc, { recentId: entry.id });
      ui.toast(`Opened ${doc.name}.`);
    } catch (error) {
      ui.toast(error.message || "That page could not be opened.");
    }
  },
  onImport: (doc) => {
    adoptPage(doc);
    ui.toast(`Opened ${doc.name}.`);
  },
  onContinue: () => {
    if (pageOpen) {
      startScreen.close();
      return;
    }
    const blank = PAGE_TEMPLATES[0];
    try {
      const doc = createPageFromTemplate(blank);
      adoptPage(doc);
      ui.toast(`${blank.name} — ${doc.canvas.width} × ${doc.canvas.height}.`);
    } catch (error) {
      ui.toast(error.message || "A blank page could not be created.");
    }
  },
  onError: (message) => ui.toast(message),
});

view.fit();
view.render();

let initialMode = "paint";
try {
  const savedMode = localStorage.getItem("paint.mode");
  if (savedMode === "builder") initialMode = "builder";
} catch (error) {
  // Keep the default.
}

/* ------------------------------------------------------------- Screens */

// Sync starts after the shelf has been read, so the first hello carries the
// real page, not the placeholder the store was created with.
const sync = createPageSync({
  store,
  mode: initialMode,
  notify: (text) => ui.toast(text),
});
window.pageSync = sync;

let paintHereState = null;

function setReturnBar(visible, text) {
  const bar = byId("return-bar");
  if (!bar) return;
  bar.hidden = !visible;
  const label = byId("return-text");
  if (label && text) label.textContent = text;
}

function handlePaintHere({ nodeId, screenId } = {}) {
  const doc = store.doc;
  const path = findNodePath(doc, nodeId, screenId || store.activeScreenId);
  if (!path || path.node.type !== "image") {
    ui.toast("Select an image node to paint into.");
    return;
  }
  const screen = screenById(store.doc, screenId || path.screen.id);
  if (!screen) return;
  if (nodeLockInfo(screen, nodeId).locked) {
    ui.toast(`"${path.node.name || "Image"}" is locked. Unlock it in Layers first.`);
    return;
  }
  const activePage = paintPageFor(store.doc, screen.id);
  const currentLayer = path.node.paintLayerId
    ? (activePage.layers || []).find((layer) => layer.id === path.node.paintLayerId)
    : null;
  if (currentLayer && currentLayer.locked === true) {
    ui.toast(`Paint layer "${currentLayer.name}" is locked. Unlock it in Layers first.`);
    return;
  }
  const clip = nodePageRect(store.doc, screen, nodeId);
  if (!clip) {
    ui.toast("That node could not be mapped onto the page.");
    return;
  }
  const tempId = `paint-here-${nodeId}`;
  const info = store.change((draft) => {
    const found = findNodePath(draft, nodeId, screen.id);
    if (!found) return null;
    const name = `Paint · ${found.node.name || "Image"}`.slice(0, 40);
    const page = paintPageFor(draft, screen.id);
    let layer = (page.layers || []).find((item) => item.id === tempId);
    if (!layer) {
      layer = createLayer({ id: tempId, name, owner: "human", type: "vector", clip });
      page.layers.push(layer);
    } else {
      layer.name = name;
      layer.clip = clip;
      layer.visible = true;
      layer.locked = false;
    }
    found.node.paintLayerId = layer.id;
    found.node.src = "";
    return { layerId: layer.id, name: found.node.name || "Image", nodeId: found.node.id, screenId: screen.id };
  }, { paintHere: true });
  if (!info) return;
  if (store.activeScreenId !== screen.id) store.setActiveScreen(screen.id);
  store.setActiveLayer(info.layerId);
  paintHereState = info;
  setMode("paint");
  setReturnBar(true, `Painting “${info.name}” — strokes land on its clipped layer`);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      view.focusRect(clip);
      view.requestRender();
    });
  });
  ui.toast("Paint inside this layer; Return to Screens when you are done.");
}

builder = initUiBuilder({
  store,
  sync,
  onPaintHere: handlePaintHere,
  onOpenLayers: () => ui.openLayers(),
  onOpenHistory: () => ui.openHistory(),
  onOpenSize: () => ui.openSize(),
  onNewPage: () => openStartScreen(),
  onOpenDocument: (doc) => adoptPage(doc),
  onVisibilityChange: () => syncQuickVisibility(),
  onPresent: () => {
    if (presentation) presentation.open();
  },
});
presentation = initPresentation({ store });
window.paint.presentation = presentation;
window.uiAgent = builder.agent.api;
window.screens = { store, agent: builder.agent, builder };

function syncQuickVisibility() {
  const button = byId("btn-quick-visibility");
  if (!button) return;
  const builderMode = document.body.dataset.mode === "builder";
  const slot = byId(builderMode ? "quick-slot-builder" : "quick-slot-paint");
  if (slot && button.parentElement !== slot) slot.append(button);
  const on = builderMode ? (builder ? builder.getPaintVisible() : true) : ui ? ui.isUiLayoutVisible() : view.showUiLayout !== false;
  button.setAttribute("aria-pressed", String(on));
  const label = byId("quick-visibility-label");
  if (label) label.textContent = builderMode ? "Paint" : "UI";
  if (builderMode) {
    button.setAttribute("aria-label", on ? "Hide painted layers" : "Show painted layers");
    button.title = on ? "Hide the painting in Screens" : "Show the painting in Screens";
  } else {
    button.setAttribute("aria-label", on ? "Hide UI layout" : "Show UI layout");
    button.title = on ? "Hide the UI layout in Paint" : "Show the UI layout in Paint";
  }
}

const quickVisibilityButton = byId("btn-quick-visibility");
if (quickVisibilityButton) {
  quickVisibilityButton.addEventListener("click", () => {
    if (document.body.dataset.mode === "builder" && builder) builder.togglePaintVisible();
    else if (ui) ui.toggleUiLayout();
  });
}
syncQuickVisibility();

function updatePresence() {
  const count = sync.presenceCount();
  const show = count > 1;
  const text = show ? `${count} tabs on this page` : "";
  document.querySelectorAll(".presence-line").forEach((el) => {
    el.hidden = !show;
    el.textContent = text;
  });
}

sync.onPeersChanged(updatePresence);
sync.onSelectionsChanged(() => {
  view.remoteSelections = sync.getRemoteSelections();
  view.requestRender();
});
view.remoteSelections = sync.getRemoteSelections();
updatePresence();

const modeButtons = document.querySelectorAll(".mode-switch [data-mode]");

function setMode(mode) {
  const next = mode === "builder" ? "builder" : "paint";
  document.body.dataset.mode = next;
  byId("pane-paint").hidden = next !== "paint";
  byId("pane-builder").hidden = next !== "builder";
  modeButtons.forEach((button) => {
    const on = button.dataset.mode === next;
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-selected", String(on));
  });
  sync.setLocalMode(next);
  syncQuickVisibility();
  if (next === "builder") {
    builder.show();
    setReturnBar(false);
    paintHereState = null;
  } else {
    builder.hide();
    requestAnimationFrame(() => {
      view.fit();
      view.render();
    });
  }
  try {
    localStorage.setItem("paint.mode", next);
  } catch (error) {
    // Private browsing can refuse; the mode still switches for this visit.
  }
}

modeButtons.forEach((button) => {
  button.addEventListener("click", () => setMode(button.dataset.mode));
});
window.setAppMode = setMode;

const returnButton = byId("btn-return-builder");
if (returnButton) {
  returnButton.addEventListener("click", () => {
    setReturnBar(false);
    paintHereState = null;
    setMode("builder");
  });
}
window.handlePaintHere = handlePaintHere;

function syncDocumentTitle() {
  const name = pageOpen ? String(store.doc.name || "Untitled").trim() : "";
  document.title = name && name !== "Untitled" ? `${name} — ProgrammArtist` : "ProgrammArtist — one paper for two painters";
}

store.on(syncDocumentTitle);
syncDocumentTitle();

setMode(initialMode);
if (!pageOpen) startScreen.open();
window.paintReady = true;
