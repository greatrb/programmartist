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
import { exportDocument, fileName, saveBlob } from "./export.js";
import { api as roomApi, initRoom, keyHeaders } from "./room.js";
import { initLive } from "./live.js";
import { initFollow } from "./follow.js";
import { initComments } from "./comments.js";

const byId = (id) => document.getElementById(id);

const store = new PageStore(createPageDocument({ starter: false }));

let ui = null;
let builder = null;
let startScreen = null;
let presentation = null;
let room = null;
let live = null;
let follow = null;
let liveBaselineDoc = null;
let pendingRoom = null;
let readOnlyRoom = false;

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
  onUserViewport: () => onLocalViewportMove(),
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
let editRevision = 0;
let savedRevision = 0;
let saveToken = 0;
let saveState = "saved";
let lastSavedAt = null;
let lastSavedDoc = null;
let saveQueue = Promise.resolve(true);

function saveStatusText() {
  if (!pageOpen) return "";
  if (saveState === "error") return "Not saved";
  if (saveState === "saving" || savedRevision < editRevision) return "Saving…";
  let text = "Saved on this device";
  if (lastSavedAt) {
    const date = new Date(lastSavedAt);
    const time = Number.isNaN(date.getTime())
      ? ""
      : date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    if (time) text = `Saved on this device · ${time}`;
  }
  return text;
}

function updateSaveStatus() {
  const text = saveStatusText();
  for (const id of ["paint-save-status", "ui-save-status"]) {
    const button = byId(id);
    if (!button) continue;
    button.textContent = text;
    button.hidden = !pageOpen;
    button.dataset.state = saveState;
    button.title = saveState === "error" ? "Open Document → Save status to retry or download a copy" : "Autosave on this device";
  }
  for (const id of ["save-status-note", "ui-save-status-note"]) {
    const note = byId(id);
    if (note) note.textContent = saveState === "error" ? "Not saved — retry or download" : text;
  }
  for (const id of ["btn-save-retry", "ui-btn-save-retry"]) {
    const retry = byId(id);
    if (retry) retry.hidden = saveState !== "error";
  }
  if (saveState !== "error") {
    const warning = byId("save-warning");
    if (warning) warning.hidden = true;
    pendingLeave = null;
  }
}

async function downloadLatestPage() {
  const doc = lastSavedDoc || store.doc;
  try {
    const result = await exportDocument(doc, "paint");
    const name = fileName(doc, "page");
    await saveBlob(result.blob, name);
    ui.toast(`Downloaded ${name}`);
  } catch (error) {
    ui.toast(error.message || "That download failed.");
  }
}

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  // Never keep a rehearsal: while a script is previewed the page on screen is
  // not the real page, and writing it would lose the real one on reload.
  if (store.previewing || !pageOpen) return Promise.resolve(false);
  const snapshot = store.doc;
  const revision = editRevision;
  const token = saveToken;
  saveState = "saving";
  updateSaveStatus();
  const run = async () => {
    let ok = false;
    try {
      ok = await savePageDocument(snapshot);
    } catch (error) {
      ok = false;
    }
    // An older write must never clear a newer edit, another page or a newer failure.
    if (token !== saveToken) return ok;
    if (ok) {
      lastSavedDoc = snapshot;
      lastSavedAt = new Date().toISOString();
      if (revision >= savedRevision) savedRevision = revision;
    }
    if (revision === editRevision) {
      saveState = ok ? "saved" : "error";
      if (ok && recentDirty) {
        recentDirty = false;
        rememberCurrent();
      }
      updateSaveStatus();
    } else if (ok) {
      saveState = "saving";
      updateSaveStatus();
    }
    return ok;
  };
  saveQueue = saveQueue.then(run, run);
  return saveQueue;
}

let pendingLeave = null;

function showSaveWarning(action) {
  pendingLeave = action || null;
  const warning = byId("save-warning");
  if (!warning) return;
  warning.hidden = false;
  byId("save-warning-keep")?.focus({ preventScroll: true });
}

function hideSaveWarning() {
  const warning = byId("save-warning");
  if (warning) warning.hidden = true;
  pendingLeave = null;
}

function confirmLeaveIfUnsaved(action) {
  if (saveState !== "error") return true;
  showSaveWarning(action);
  return false;
}

byId("save-warning-download")?.addEventListener("click", () => {
  downloadLatestPage();
});
byId("save-warning-keep")?.addEventListener("click", hideSaveWarning);
byId("save-warning-leave")?.addEventListener("click", () => {
  const action = pendingLeave;
  const warning = byId("save-warning");
  if (warning) warning.hidden = true;
  pendingLeave = null;
  if (action) action();
});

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

function setReadOnlyRoom(value) {
  const next = value === true;
  if (readOnlyRoom === next) return;
  readOnlyRoom = next;
  if (store && typeof store.setReadOnly === "function") store.setReadOnly(next);
  if (next) document.body.dataset.readOnly = "true";
  else delete document.body.dataset.readOnly;
  document.body.classList.toggle("read-only-room", next);
  if (presentation) presentation.setLocked(next);
}

function applyRoomState(record) {
  liveBaselineDoc = store.doc;
  if (!record || !record.id) {
    pendingRoom = null;
    if (live && typeof live.disconnect === "function") live.disconnect();
    if (presentation && presentation.isOpen()) presentation.close();
    setReadOnlyRoom(false);
    return true;
  }
  if (!live) {
    pendingRoom = record;
    return false;
  }
  pendingRoom = null;
  const readOnly = record.readOnly === true;
  if (typeof live.connect === "function") {
    live.connect(record.id, { seq: record.seq, name: record.name || "Painter", readOnly });
    if (!live.isActive()) {
      ui.toast("Could not connect to the live page.");
      setReadOnlyRoom(false);
      return false;
    }
  }
  setReadOnlyRoom(readOnly);
  if (readOnly && presentation) presentation.open();
  return true;
}

/** Open a page as the current one, keeping the page being left in Recent. */
function adoptPage(doc, options = {}) {
  if (!doc || typeof doc !== "object") return false;
  if (
    pageOpen &&
    options.force !== true &&
    !confirmLeaveIfUnsaved(() => adoptPage(doc, { ...options, force: true, leaveWithoutSaving: true }))
  ) {
    return false;
  }
  if (view && typeof view.cancelCurve === "function") view.cancelCurve();
  const record = pageOpen ? options.record !== false : false;
  if (pageOpen) {
    rememberCurrent();
    if (options.leaveWithoutSaving !== true) saveNow();
  }
  pageOpen = true;
  currentRecentId = options.recentId || uid("recent");
  saveToken += 1;
  editRevision += 1;
  savedRevision = 0;
  lastSavedAt = null;
  lastSavedDoc = null;
  saveState = "saving";
  store.setDocument(doc, { record });
  applyRoomState(options.room || null);
  clearTimeout(saveTimer);
  saveTimer = 0;
  recentDirty = false;
  rememberCurrent();
  updateSaveStatus();
  saveNow();
  const activePaint = paintDocFor(store.doc, store.activeScreenId);
  lastCanvasSize = `${activePaint.canvas.width}x${activePaint.canvas.height}`;
  view.fit();
  view.requestRender();
  if (startScreen) startScreen.close();
  return true;
}

function openStartScreen(options = {}) {
  if (
    options.force !== true &&
    !confirmLeaveIfUnsaved(() => openStartScreen({ force: true, leaveWithoutSaving: true }))
  ) {
    return false;
  }
  if (saveTimer && options.leaveWithoutSaving !== true) saveNow();
  if (startScreen) startScreen.open();
  return true;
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
  const external = Boolean(event && event.external);
  if (external) {
    liveBaselineDoc = store.doc;
    return;
  } else if (live && live.isActive() && liveBaselineDoc && liveBaselineDoc !== store.doc) {
    live.publishLocal(liveBaselineDoc, store.doc);
    liveBaselineDoc = store.doc;
  } else {
    liveBaselineDoc = store.doc;
  }
  recentDirty = true;
  editRevision += 1;
  saveState = "saving";
  updateSaveStatus();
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
  lastSavedDoc = page;
  saveState = "saved";
  updateSaveStatus();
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
      if (adoptPage(doc) === false) return;
      ui.toast(`${template.name} — ${template.width} × ${template.height}.`);
    } catch (error) {
      ui.toast(error.message || "That template could not be created.");
    }
  },
  onRecent: (entry) => {
    try {
      const doc = normalizePage(entry.doc, { repair: true });
      if (adoptPage(doc, { recentId: entry.id }) === false) return;
      ui.toast(`Opened ${doc.name}.`);
    } catch (error) {
      ui.toast(error.message || "That page could not be opened.");
    }
  },
  onImport: (doc) => {
    if (adoptPage(doc) === false) return;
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
      if (adoptPage(doc) === false) return;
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
      if (follow) follow.userMoved();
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
  onViewportChanged: () => onLocalViewportMove(),
});
presentation = initPresentation({
  store,
  onUserViewport: () => onLocalViewportMove(),
});
window.paint.presentation = presentation;
window.uiAgent = builder.agent.api;
window.screens = { store, agent: builder.agent, builder };

/* -------------------------------------------------------------- comments */

const commentsApi = initComments({
  store,
  view,
  notify: (text) => ui.toast(text),
  openSheet: () => {
    if (document.body.dataset.mode === "builder" && builder) builder.openComments();
    else if (ui) ui.openComments();
  },
  closeSheet: () => {
    if (document.body.dataset.mode === "builder" && builder) builder.closeSheet();
    else if (ui) ui.closeSheets();
  },
  liveName: () => (live && live.isActive() ? live.name || "Painter" : "Painter"),
});
window.paintComments = commentsApi;
view.commentsApi = commentsApi;
window.paint.comments = commentsApi;


/* ------------------------------------------------------- room and live */

function closeOpenSheets() {
  if (ui) ui.closeSheets();
  if (builder && typeof builder.closeSheet === "function") builder.closeSheet();
  if (room && typeof room.close === "function") room.close();
}

/**
 * What this browser is looking at right now, published with presence so
 * another painter can follow it: the mode, the active screen and either the
 * paint canvas' document-space centre with its zoom, or the Screens board's
 * scroll fractions with its zoom (null when the board is fitted).
 */
function readLocalViewport() {
  if (!pageOpen) return null;
  // While Presentation is open it is this browser's viewport: what it shows is
  // the screen being presented, and there is no pan of its own to publish.
  if (presentation && presentation.isOpen()) {
    const shown =
      typeof presentation.getScreenId === "function" ? presentation.getScreenId() : store.activeScreenId;
    return { mode: "paint", screenId: shown || store.activeScreenId };
  }
  if (document.body.dataset.mode === "builder" && builder && typeof builder.getBoardViewport === "function") {
    return builder.getBoardViewport();
  }
  if (!(view.cssWidth > 1) || !(view.cssHeight > 1) || !(view.zoom > 0)) return null;
  return {
    mode: "paint",
    screenId: store.activeScreenId,
    zoom: Math.round(view.zoom * 100) / 100,
    x: Math.round(((view.cssWidth / 2 - view.panX) / view.zoom) * 100) / 100,
    y: Math.round(((view.cssHeight / 2 - view.panY) / view.zoom) * 100) / 100,
  };
}

/**
 * The person moved this browser's viewport themselves: following that painter
 * ends at once, and the new view is published for whoever follows this one.
 */
function onLocalViewportMove() {
  if (follow && follow.isFollowing()) follow.userMoved();
  if (live && live.isActive() && typeof live.viewportChanged === "function") live.viewportChanged();
}

/**
 * Put this viewport where a followed painter is: their mode, active screen and
 * pan position. Presentation tracks the screen they are on; the studio tracks
 * everything. Only view state moves — the page, the followed side's active
 * screen and both undo stacks stay exactly as they are.
 */
function applyFollowViewport(viewport) {
  if (!viewport || typeof viewport !== "object" || !pageOpen) return;
  if (presentation && presentation.isOpen() && typeof presentation.applyFollowScreen === "function") {
    presentation.applyFollowScreen(viewport.screenId);
    return;
  }
  if (viewport.mode === "builder") {
    if (document.body.dataset.mode !== "builder") setMode("builder");
    requestAnimationFrame(() => {
      if (builder && typeof builder.applyBoardViewport === "function") builder.applyBoardViewport(viewport);
    });
    return;
  }
  if (document.body.dataset.mode !== "paint") setMode("paint");
  requestAnimationFrame(() => {
    // setMode("paint") fits the canvas one frame out; the followed view wins.
    if (viewport.screenId && store.activeScreenId !== viewport.screenId) {
      if ((store.doc.screens || []).some((screen) => screen.id === viewport.screenId)) {
        store.setActiveScreen(viewport.screenId);
      }
    }
    const zoom = Number(viewport.zoom);
    const x = Number(viewport.x);
    const y = Number(viewport.y);
    if (!Number.isFinite(zoom) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const fitted = Math.min(12, Math.max(0.03, zoom));
    view.autoFit = false;
    view.zoom = fitted;
    view.panX = view.cssWidth / 2 - x * fitted;
    view.panY = view.cssHeight / 2 - y * fitted;
    view.render();
    if (ui) ui.setZoom();
  });
}

live = initLive({
  api: (path, options) => roomApi(path, options),
  getStore: () => store,
  notify: (text) => ui.toast(text),
  roomHeaders: (roomId) => keyHeaders(roomId),
  getViewport: readLocalViewport,
  onRemoteOps: (ops, next, meta) => {
    if (!pageOpen) return;
    store.setDocument(next, { record: false });
    liveBaselineDoc = store.doc;
    if (builder) builder.refresh();
    view.requestRender();
  },
  onRemoteDoc: (doc, meta) => {
    if (!pageOpen) return;
    let normalized = doc;
    try {
      normalized = normalizePage(doc, { repair: true });
    } catch (error) {
      return;
    }
    store.setDocument(normalized, { record: false });
    liveBaselineDoc = store.doc;
    if (builder) builder.refresh();
    view.requestRender();
    ui.toast("Caught up with the page from another painter.");
  },
  onPresence: () => {
    updatePresence();
    syncRemoteSelections();
    if (follow) follow.syncPresence(live.getPresence());
  },
  onConnection: (connected) => {
    if (!connected && live && live.isActive()) {
      ui.toast("Live connection lost; edits will replay when it returns.");
    }
  },
  onRoomGone: (message) => {
    if (room) room.ended(message);
    else ui.toast(message || "That collaboration link is no longer live.");
  },
  onKeyRefused: () => {
    if (room && typeof room.askForKey === "function") room.askForKey();
    else ui.toast("This room's passphrase changed; rejoin it to keep the live page.");
  },
});

follow = initFollow({
  getPresence: () => (live && live.isActive() ? live.getPresence() : []),
  applyViewport: applyFollowViewport,
  notify: (text) => ui.toast(text),
});
window.paint.follow = follow;

room = initRoom({
  api: roomApi,
  getActor: () => (live ? live.actor : ""),
  notify: (text) => ui.toast(text),
  closeSheets: closeOpenSheets,
  getCurrentPage: () => (pageOpen ? store.doc : null),
  onJoined: (record) => {
    if (record.adopt && record.doc) {
      let shared = record.doc;
      try {
        shared = normalizePage(shared, { repair: true });
      } catch (error) {
        ui.toast(error.message || "That shared page could not be opened.");
        return false;
      }
      if (adoptPage(shared, { room: record, force: true, leaveWithoutSaving: true }) === false) return false;
      if (record.id && live && !live.isActive()) {
        ui.toast("Could not connect to the live page.");
        return false;
      }
      return true;
    }
    return applyRoomState(record);
  },
  onLeave: (backup) => {
    if (follow) follow.roomEnded();
    live.disconnect();
    if (presentation && presentation.isOpen()) presentation.close();
    setReadOnlyRoom(false);
    if (backup) adoptPage(backup, { force: true, leaveWithoutSaving: true });
  },
  onKeyUpdated: () => {
    if (live && typeof live.reconnect === "function") live.reconnect();
  },
});

window.paint.room = room;
window.paint.live = live;
window.paint.isReadOnly = () => readOnlyRoom;
if (pendingRoom) {
  const waiting = pendingRoom;
  pendingRoom = null;
  applyRoomState(waiting);
}
liveBaselineDoc = store.doc;

function openFindOnBoard() {
  if (ui) ui.closeSheets();
  if (document.body.dataset.mode !== "builder") setMode("builder");
  builder.openFind();
}
byId("btn-find")?.addEventListener("click", openFindOnBoard);
byId("ui-btn-find")?.addEventListener("click", () => builder.openFind());

const OFFLINE_KEY = "paint.offlineReady";

function setOfflineNote(text) {
  for (const id of ["offline-note", "ui-offline-note"]) {
    const note = byId(id);
    if (note) note.textContent = text;
  }
}

function syncOfflineNote() {
  try {
    if (localStorage.getItem(OFFLINE_KEY) === "1" && navigator.serviceWorker && navigator.serviceWorker.controller) {
      setOfflineNote("Offline ready on this device");
    }
  } catch (error) {
    // Private browsing can refuse storage; the default note stands.
  }
}

async function prepareOffline() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    setOfflineNote("Offline needs a supported secure browser");
    ui.toast("This browser cannot keep ProgrammArtist offline.");
    return;
  }
  setOfflineNote("Preparing the studio…");
  ui.toast("Caching this studio for offline use…");
  try {
    const reg = await navigator.serviceWorker.register("./sw.js");
    const pending = reg.installing || reg.waiting;
    if (!reg.active && pending && pending.state !== "activated") {
      await new Promise((resolve, reject) => {
        const done = () => {
          if (pending.state === "activated") {
            pending.removeEventListener("statechange", done);
            resolve();
          } else if (pending.state === "redundant") {
            pending.removeEventListener("statechange", done);
            reject(new Error("The offline cache could not be prepared."));
          }
        };
        pending.addEventListener("statechange", done);
        done();
      });
    }
    await navigator.serviceWorker.ready;
    try {
      localStorage.setItem(OFFLINE_KEY, "1");
    } catch (error) {
      // The cache still works this visit even if the flag cannot be kept.
    }
    setOfflineNote("Offline ready on this device");
    ui.toast("Offline ready — reopen this page without a network.");
  } catch (error) {
    setOfflineNote("Offline preparation failed. Try again while online.");
    ui.toast(error.message || "Offline preparation failed.");
  }
}

byId("btn-offline")?.addEventListener("click", prepareOffline);
byId("ui-btn-offline")?.addEventListener("click", prepareOffline);
syncOfflineNote();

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

function syncRemoteSelections() {
  const list = [...sync.getRemoteSelections(), ...(live && live.isActive() ? live.getRemoteSelections() : [])];
  view.remoteSelections = list;
  view.requestRender();
}

function updatePresence() {
  const count = sync.presenceCount();
  const liveText = live && live.isActive() ? live.presenceText() : "";
  const text = liveText || (count > 1 ? `${count} tabs on this page` : "");
  const show = Boolean(text);
  document.querySelectorAll(".presence-line").forEach((el) => {
    el.hidden = !show;
    el.textContent = text;
  });
}

sync.onPeersChanged(updatePresence);
sync.onSelectionsChanged(syncRemoteSelections);
syncRemoteSelections();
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
  if (live && live.isActive()) live.setLocalMode(next);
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

for (const id of ["paint-save-status", "ui-save-status"]) {
  byId(id)?.addEventListener("click", () => {
    if (document.body.dataset.mode === "builder") byId("ui-btn-menu")?.click();
    else byId("btn-menu")?.click();
  });
}
for (const id of ["btn-save-retry", "ui-btn-save-retry"]) {
  byId(id)?.addEventListener("click", () => {
    if (pageOpen) {
      editRevision = Math.max(editRevision, savedRevision + 1);
      saveNow();
    }
  });
}
for (const id of ["btn-save-download", "ui-btn-save-download"]) {
  byId(id)?.addEventListener("click", () => downloadLatestPage());
}
for (const id of ["btn-save-status", "ui-btn-save-status"]) {
  byId(id)?.addEventListener("click", () => {
    if (!pageOpen) return;
    if (saveState === "error") saveNow();
    else ui.toast(lastSavedAt ? saveStatusText() : "Saved on this device.");
  });
}

setMode(initialMode);
const initialHash = location.hash.replace(/^#/, "");
const initialRoomId = initialHash ? String(new URLSearchParams(initialHash).get("room") || "").trim() : "";
if (!pageOpen && !initialRoomId) startScreen.open();
window.paintReady = true;
