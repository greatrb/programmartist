// Screens — the builder's chrome.
//
// Human side of the .ui document: screens on a stage, selection, drag and
// resize, an inspector, tokens, a component library, code handoff and exports.
// Every control here is the hand's version of a window.uiAgent command.

import {
  ALIGN,
  JUSTIFY,
  SCREEN_DEVICES,
  createNode,
  findNodePath,
  findComponent,
  findVariant,
  flattenNodes,
  makeComponentFromNode,
  nodeLockInfo,
  resolveNode,
  resolveNumber,
  screenById,
  uid,
} from "./ui-model.js";
import { normalizePage, setPageSize, sizingOf, SHARED_PAINT_PAGE_ID, assignPaintPage, createPaintPageForScreen, paintPageFor, resolvedPaintPageId } from "./page.js";
import { buildComponentPreview, buildScreenBoard } from "./ui-preview.js";
import { componentHasImage } from "./ui-paint-source.js";
import { exportCss, exportHtml, exportSwiftUI, exportUiDocument } from "./ui-export.js";
import { UiAgent, applyUiCommand, applyUiScript, normalizeUiScript } from "./ui-agent.js";
import { snapNodeRect } from "./snap.js";
import { saveBlob, fileName } from "./export.js";

const $ = (id) => document.getElementById(id);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round2 = (value) => Math.round(value * 100) / 100;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const ICONS = {
  text: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6V4.5h14V6"/><path d="M12 4.5v15"/><path d="M9 19.5h6"/></svg>',
  button:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="7.5" width="17" height="9" rx="4.5"/><path d="M8 12h8"/></svg>',
  stack:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="4" rx="1.2"/><rect x="4" y="10" width="16" height="4" rx="1.2"/><rect x="4" y="16" width="10" height="4" rx="1.2"/></svg>',
  frame:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9.5h16M9.5 4v16"/></svg>',
  rect: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4.5" y="6.5" width="15" height="11" rx="2"/></svg>',
  image:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.4"/><path d="m5 17 4.5-4.5 3.5 3.5 2.5-2.5L19 17"/></svg>',
  components:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 3 3-3 3-3-3 3-3Z"/><path d="m18 9.5 3 3-3 3-3-3 3-3Z"/><path d="m6 9.5 3 3-3 3-3-3 3-3Z"/><path d="m12 15.5 3 3-3 3-3-3 3-3Z"/></svg>',
  tokens:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="8" r="3.5"/><circle cx="16" cy="16" r="3.5"/><path d="M11.5 11.5 12.5 12.5"/></svg>',
  ai: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="m18.5 15.5.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1Z"/></svg>',
  layers:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 8.5 4.6L12 12.2 3.5 7.6 12 3Z"/><path d="m4 12.4 8 4.3 8-4.3"/><path d="m4 16.7 8 4.3 8-4.3"/></svg>',
};

const ADD_ITEMS = [
  { type: "text", label: "Text" },
  { type: "button", label: "Button" },
  { type: "stack", label: "Stack" },
  { type: "frame", label: "Frame" },
  { type: "rect", label: "Rect" },
  { type: "image", label: "Image" },
];

const UI_EXPORT_ROWS = [
  { format: "html", group: "Code and screens", badge: "HTML", title: "HTML + CSS", note: "One file · token variables · UI and painted layers" },
  { format: "swiftui", group: "Code and screens", badge: "SWIFT", title: "SwiftUI", note: "Tokens, components, screens and the painting, with previews" },
  { format: "pdf", group: "Code and screens", badge: "PDF", title: "Screens PDF", note: "One PDF · a page per visible screen, sized to the screen · painted layers under the vector UI" },
  { format: "bundle", group: "Code and screens", badge: "ZIP", title: "Page bundle", note: "One zip · index.html, styles.css, painted PNG, SwiftUI, .ui and README" },
  { format: "ui", group: "Document", badge: "UI", title: ".ui", note: "This page · screens, tokens and painting" },
];

export function initUiBuilder({
  store,
  sync = null,
  onPaintHere = null,
  onOpenLayers = null,
  onOpenHistory = null,
  onOpenSize = null,
  onNewPage = null,
  onOpenDocument = null,
  onVisibilityChange = null,
  onPresent = null,
}) {
  const root = $("builder");
  const stage = $("builder-stage");
  const boardEl = $("builder-board");
  const scrim = $("ui-scrim");

  let selectedNodeId = null;
  let openSheetId = null;
  let lastSheetFocus = null;
  let scrollToActive = false;
  let drag = null;
  let toastTimer = 0;
  let resizeQueued = false;
  const libraryVariant = new Map();
  const state = { codeTab: "html", codeScope: "page", aiTab: "agent", paintVisible: true };

  function setActiveScreen(id) {
    if (id && store.activeScreenId !== id) store.setActiveScreen(id);
  }

  function setPaintVisible(visible) {
    const next = visible !== false;
    if (state.paintVisible === next) {
      if (typeof onVisibilityChange === "function") onVisibilityChange();
      return;
    }
    state.paintVisible = next;
    if (!root.hidden) renderScreens();
    if (typeof onVisibilityChange === "function") onVisibilityChange();
  }

  function togglePaintVisible() {
    setPaintVisible(!state.paintVisible);
  }

  function currentSelectionLock() {
    if (!selectedNodeId) return { locked: false, path: null };
    const path = findNodePath(store.doc, selectedNodeId, store.activeScreenId);
    if (!path) return { locked: false, path: null };
    return { ...nodeLockInfo(path.screen, selectedNodeId), path };
  }

  const agent = new UiAgent({
    store,
    notify: (event) => {
      if (event && event.type === "log" && openSheetId === "sheet-ui-ai") renderLog();
    },
  });

  /* ----------------------------------------------------------- utilities */

  function toast(message) {
    const el = $("toast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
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

  function activeScreen() {
    return screenById(store.doc, store.activeScreenId);
  }

  /* -------------------------------------------------------------- sheets */

  function openSheet(id) {
    if (openSheetId && openSheetId !== id) closeSheet();
    const sheet = $(id);
    if (!sheet) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== sheet) {
      lastSheetFocus = document.activeElement;
    }
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    if (!sheet.hasAttribute("tabindex")) sheet.tabIndex = -1;
    openSheetId = id;
    if (id === "sheet-ui-menu") renderMenu();
    if (id === "sheet-ui-inspector") renderInspector();
    if (id === "sheet-ui-library") renderLibrary();
    if (id === "sheet-ui-tokens") renderTokens();
    if (id === "sheet-ui-export") {
      syncCodeScope();
      renderExports();
    }
    if (id === "sheet-ui-code") {
      syncCodeTabs();
      syncCodeScope();
      renderCode(state.codeTab);
    }
    if (id === "sheet-ui-ai") {
      renderAgent();
      selectAiTab(state.aiTab);
    }
    sheet.classList.add("open");
    sheet.setAttribute("aria-hidden", "false");
    scrim.hidden = false;
    requestAnimationFrame(() => {
      scrim.classList.add("open");
      if (sheet.classList.contains("open")) sheet.focus({ preventScroll: true });
    });
  }

  function closeSheet() {
    if (!openSheetId) return;
    const sheet = $(openSheetId);
    if (sheet) {
      sheet.classList.remove("open");
      sheet.setAttribute("aria-hidden", "true");
    }
    openSheetId = null;
    scrim.classList.remove("open");
    const restore = lastSheetFocus;
    lastSheetFocus = null;
    if (restore && document.contains(restore) && typeof restore.focus === "function" && !restore.disabled) {
      restore.focus({ preventScroll: true });
    }
    setTimeout(() => {
      if (!openSheetId) scrim.hidden = true;
    }, 280);
  }

  scrim.addEventListener("click", closeSheet);
  document.querySelectorAll(".ui-sheet [data-close]").forEach((button) => {
    if (!button.dataset.uiCloseBound) {
      button.dataset.uiCloseBound = "1";
      button.addEventListener("click", closeSheet);
    }
  });

  /* -------------------------------------------------------------- render */

  function renderScreens() {
    if (root.hidden) return;
    const doc = store.doc;
    if (!doc.screens.some((screen) => screen.id === store.activeScreenId)) {
      store.activeScreenId = doc.screens[0] ? doc.screens[0].id : null;
    }
    if (selectedNodeId) {
      const path = findNodePath(doc, selectedNodeId, store.activeScreenId);
      if (!path || path.screen.id !== store.activeScreenId) selectedNodeId = null;
    }
    const selectedLocked = selectedNodeId
      ? nodeLockInfo(screenById(doc, store.activeScreenId), selectedNodeId).locked
      : false;
    const availW = Math.max(140, stage.clientWidth - 32);
    const availH = Math.max(140, stage.clientHeight - 64);
    const remoteSelections = sync ? sync.getRemoteSelections() : [];
    boardEl.innerHTML = "";
    let activeBoard = null;
    for (const screen of doc.screens) {
      if (screen.visible === false) continue;
      const scale = clamp(Math.min(availH / screen.height, availW / screen.width, 1), 0.1, 1);
      const board = buildScreenBoard(doc, screen, {
        scale,
        active: screen.id === store.activeScreenId,
        selectedId: screen.id === store.activeScreenId ? selectedNodeId : null,
        selectedLocked: screen.id === store.activeScreenId ? selectedLocked : false,
        remoteSelections,
        guides: drag && drag.screenId === screen.id ? drag.guides || [] : [],
        paint: state.paintVisible !== false,
      });
      board.dataset.scale = String(scale);
      boardEl.append(board);
      if (screen.id === store.activeScreenId) activeBoard = board;
    }
    syncChrome();
    if (sync) {
      sync.setSelection(
        selectedNodeId
          ? { mode: "builder", screenId: store.activeScreenId, nodeId: selectedNodeId }
          : null,
      );
    }
    if (scrollToActive && activeBoard) {
      scrollToActive = false;
      activeBoard.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
    }
  }

  function queueRender() {
    if (resizeQueued || root.hidden) return;
    resizeQueued = true;
    requestAnimationFrame(() => {
      resizeQueued = false;
      renderScreens();
    });
  }

  window.addEventListener("resize", queueRender);

  /* ------------------------------------------------------------- chrome */

  function syncChrome() {
    const doc = store.doc;
    const nameEl = $("ui-doc-name");
    if (nameEl) {
      nameEl.textContent = doc.name || "Untitled";
      nameEl.title = doc.name || "Untitled";
    }
    const screen = activeScreen();
    const meta = $("ui-doc-meta");
    if (meta && screen) {
      meta.textContent = `${screen.name} · ${screen.width} × ${screen.height} · ${screen.nodes.length} layers`;
    }
    const undoBtn = $("ui-btn-undo");
    const redoBtn = $("ui-btn-redo");
    if (undoBtn) undoBtn.disabled = !store.canUndo;
    if (redoBtn) redoBtn.disabled = !store.canRedo;
    const sizeNote = $("ui-size-note");
    if (sizeNote) {
      const sizing = sizingOf(doc);
      sizeNote.textContent = `${doc.canvas.width} × ${doc.canvas.height} · ${sizing.linked ? "linked" : "flexible"}`;
    }
    const bar = $("builder-selbar");
    const selName = $("ui-sel-name");
    const path = selectedNodeId ? findNodePath(doc, selectedNodeId, store.activeScreenId) : null;
    if (bar) bar.hidden = !path;
    if (path && selName) selName.textContent = `${path.node.name} · ${path.node.type}`;
  }

  /* --------------------------------------------------------- stage input */

  stage.addEventListener("pointerdown", onPointerDown);

  function onPointerDown(event) {
    if (event.button != null && event.button !== 0) return;
    const handle = event.target.closest(".ui-select-handle");
    const board = event.target.closest(".ui-board");
    if (!board) return;
    const screenId = board.dataset.screenId;
    const scale = Number(board.dataset.scale) || 1;

    if (handle) {
      if (!selectedNodeId) return;
      const path = findNodePath(store.doc, selectedNodeId, screenId);
      if (!path) return;
      if (nodeLockInfo(path.screen, selectedNodeId).locked) {
        toast(`"${path.node.name || "Layer"}" is locked. Unlock it in Layers to resize it.`);
        return;
      }
      event.preventDefault();
      drag = {
        mode: "resize",
        id: selectedNodeId,
        screenId,
        scale,
        startX: event.clientX,
        startY: event.clientY,
        before: store.doc,
        moved: false,
        orig: { ...path.node.rect },
        guides: [],
      };
      try {
        stage.setPointerCapture(event.pointerId);
      } catch (error) {
        // Some browsers refuse capture for synthetic events; dragging still works.
      }
      return;
    }

    const nodeEl = event.target.closest("[data-node-id]");
    if (nodeEl) {
      const id = nodeEl.dataset.nodeId;
      if (store.activeScreenId !== screenId || selectedNodeId !== id) {
        selectedNodeId = id;
        setActiveScreen(screenId);
        renderScreens();
      }
      const path = findNodePath(store.doc, id, screenId);
      if (!path) return;
      const parentType = path.parent ? path.parent.type : null;
      event.preventDefault();
      if (nodeLockInfo(path.screen, id).locked) {
        drag = null;
        toast(`"${path.node.name || "Layer"}" is locked. Unlock it in Layers to move it.`);
        return;
      }
      if (parentType === "stack") {
        // Stack children follow the stack; only the corner handle resizes them.
        drag = null;
        return;
      }
      drag = {
        mode: "move",
        id,
        screenId,
        scale,
        startX: event.clientX,
        startY: event.clientY,
        before: store.doc,
        moved: false,
        orig: { ...path.node.rect },
        guides: [],
      };
      try {
        stage.setPointerCapture(event.pointerId);
      } catch (error) {
        // Ignore capture refusal.
      }
      return;
    }

    // Empty area of a screen: pick that screen and clear the selection.
    if (store.activeScreenId !== screenId || selectedNodeId) {
      selectedNodeId = null;
      setActiveScreen(screenId);
      renderScreens();
    }
  }

  stage.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const dx = (event.clientX - drag.startX) / drag.scale;
    const dy = (event.clientY - drag.startY) / drag.scale;
    if (!drag.moved && Math.abs(dx) < 0.6 && Math.abs(dy) < 0.6) return;
    drag.moved = true;
    const screen = screenById(store.doc, drag.screenId);
    const maxW = screen ? screen.width : 4000;
    const maxH = screen ? screen.height : 4000;
    if (drag.mode === "move") {
      const x = round2(clamp(drag.orig.x + dx, 0, Math.max(0, maxW - drag.orig.w)));
      const y = round2(clamp(drag.orig.y + dy, 0, Math.max(0, maxH - drag.orig.h)));
      const candidate = { x, y, w: drag.orig.w, h: drag.orig.h };
      const snapped = screen ? snapNodeRect(store.doc, screen, drag.id, candidate, { mode: "move" }) : null;
      const rect = snapped ? snapped.rect : candidate;
      drag.guides = snapped ? snapped.guides : [];
      store.applyLive((draft) => {
        const path = findNodePath(draft, drag.id, drag.screenId);
        if (path) {
          path.node.rect.x = rect.x;
          path.node.rect.y = rect.y;
        }
      });
    } else {
      const w = round2(clamp(drag.orig.w + dx, 8, Math.max(8, maxW - drag.orig.x)));
      const h = round2(clamp(drag.orig.h + dy, 8, Math.max(8, maxH - drag.orig.y)));
      const candidate = { x: drag.orig.x, y: drag.orig.y, w, h };
      const snapped = screen ? snapNodeRect(store.doc, screen, drag.id, candidate, { mode: "resize" }) : null;
      const rect = snapped ? snapped.rect : candidate;
      drag.guides = snapped ? snapped.guides : [];
      store.applyLive((draft) => {
        const path = findNodePath(draft, drag.id, drag.screenId);
        if (path) {
          path.node.rect.w = rect.w;
          path.node.rect.h = rect.h;
        }
      });
    }
  });

  function endDrag() {
    if (!drag) return;
    const finished = drag;
    drag = null;
    if (finished.moved) {
      store.commitLive(finished.before, { drag: true });
      renderScreens();
      if (openSheetId === "sheet-ui-inspector") renderInspector();
    }
  }

  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);

  /* ----------------------------------------------------------- dock */

  function buildDock() {
    const row = $("node-row");
    if (!row) return;
    row.innerHTML = "";
    for (const item of ADD_ITEMS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "node-btn";
      button.dataset.add = item.type;
      button.innerHTML = `${ICONS[item.type]}<span>${item.label}</span>`;
      button.addEventListener("click", () => addNode(item.type));
      row.append(button);
    }
    const library = document.createElement("button");
    library.type = "button";
    library.className = "node-btn";
    library.innerHTML = `${ICONS.components}<span>Components</span>`;
    library.addEventListener("click", () => openSheet("sheet-ui-library"));
    const tokens = document.createElement("button");
    tokens.type = "button";
    tokens.className = "node-btn";
    tokens.innerHTML = `${ICONS.tokens}<span>Tokens</span>`;
    tokens.addEventListener("click", () => openSheet("sheet-ui-tokens"));
    const layers = document.createElement("button");
    layers.type = "button";
    layers.className = "node-btn";
    layers.innerHTML = `${ICONS.layers}<span>Layers</span>`;
    layers.addEventListener("click", () => {
      if (typeof onOpenLayers === "function") onOpenLayers();
    });
    const ai = document.createElement("button");
    ai.type = "button";
    ai.className = "node-btn accent";
    ai.id = "ui-btn-ai";
    ai.innerHTML = `${ICONS.ai}<span>AI</span>`;
    ai.addEventListener("click", () => openSheet("sheet-ui-ai"));
    row.append(library, tokens, layers, ai);
  }

  function addNode(type) {
    const doc = store.doc;
    const screen = activeScreen();
    if (!screen) return;
    if (screen.locked === true) {
      toast(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
      return;
    }
    let parentNode = null;
    if (selectedNodeId) {
      const path = findNodePath(doc, selectedNodeId, screen.id);
      if (path) {
        if (path.node.type === "frame" || path.node.type === "stack") parentNode = path.node;
        else if (path.parent && (path.parent.type === "frame" || path.parent.type === "stack")) {
          parentNode = path.parent;
        }
      }
    }
    if (parentNode && nodeLockInfo(screen, parentNode.id).locked) {
      toast(`"${parentNode.name || "Layer"}" is locked. Unlock it in Layers first.`);
      return;
    }
    const list = parentNode ? parentNode.children || [] : screen.nodes || [];
    const offset = list.length % 6;
    const node = createNode(type, {
      rect: {
        x: parentNode && parentNode.type === "stack" ? 12 : Math.round(screen.width * 0.08) + offset * 14,
        y: parentNode && parentNode.type === "stack" ? 12 : Math.round(screen.height * 0.12) + offset * 18,
        w: undefined,
        h: undefined,
      },
    });
    const createdId = store.change((draft) => {
      const scratch = screenById(draft, screen.id);
      let targetList = scratch.nodes;
      if (parentNode) {
        const path = findNodePath(draft, parentNode.id, screen.id);
        if (path) targetList = path.node.children;
      }
      targetList.push(node);
      return node.id;
    }, { add: true });
    selectedNodeId = createdId;
    renderScreens();
    if (type === "text" || type === "button" || type === "image") {
      openSheet("sheet-ui-inspector");
    } else {
      toast(`${type[0].toUpperCase()}${type.slice(1)} added — drag it, or Edit to style it.`);
    }
  }

  /* ---------------------------------------------------------- selection */

  $("ui-sel-edit").addEventListener("click", () => openSheet("sheet-ui-inspector"));
  $("ui-sel-dupe").addEventListener("click", duplicateSelected);
  $("ui-sel-delete").addEventListener("click", deleteSelected);

  function duplicateSelected() {
    if (!selectedNodeId) return;
    const lock = currentSelectionLock();
    if (lock.path && lock.locked) {
      toast(`"${lock.path.node.name || "Layer"}" is locked. Unlock it in Layers first.`);
      return;
    }
    try {
      const result = store.change(
        (draft) => applyUiCommand(draft, { op: "duplicate", id: selectedNodeId }),
        { duplicate: true },
      );
      selectedNodeId = result.id;
      renderScreens();
      toast("Duplicated. Drag the copy where it belongs.");
    } catch (error) {
      toast(error.message);
    }
  }

  function deleteSelected() {
    if (!selectedNodeId) return;
    const lock = currentSelectionLock();
    if (lock.path && lock.locked) {
      toast(`"${lock.path.node.name || "Layer"}" is locked. Unlock it in Layers first.`);
      return;
    }
    const id = selectedNodeId;
    try {
      store.change((draft) => applyUiCommand(draft, { op: "remove", id }), { remove: true });
      selectedNodeId = null;
      closeSheet();
      renderScreens();
      toast("Deleted. Undo brings it back.");
    } catch (error) {
      toast(error.message);
    }
  }

  function nudgeSelected(dx, dy) {
    if (!selectedNodeId) return false;
    const path = findNodePath(store.doc, selectedNodeId, store.activeScreenId);
    if (!path) return false;
    if (path.parent && path.parent.type === "stack") return false;
    if (nodeLockInfo(path.screen, selectedNodeId).locked) {
      toast(`"${path.node.name || "Layer"}" is locked. Unlock it in Layers to move it.`);
      return false;
    }
    const screen = path.screen;
    const node = path.node;
    const x = round2(clamp(node.rect.x + dx, 0, Math.max(0, screen.width - node.rect.w)));
    const y = round2(clamp(node.rect.y + dy, 0, Math.max(0, screen.height - node.rect.h)));
    if (x === node.rect.x && y === node.rect.y) return false;
    store.change((draft) => {
      const found = findNodePath(draft, selectedNodeId, store.activeScreenId);
      if (!found) return;
      found.node.rect.x = x;
      found.node.rect.y = y;
    }, { field: true });
    renderScreens();
    if (openSheetId === "sheet-ui-inspector") renderInspector();
    return true;
  }

  /* ----------------------------------------------------------- top bar */

  $("ui-btn-menu").addEventListener("click", () => openSheet("sheet-ui-menu"));
  $("ui-btn-export").addEventListener("click", () => openSheet("sheet-ui-export"));
  $("ui-btn-undo").addEventListener("click", () => {
    if (!store.undo()) toast("Nothing to undo.");
    else renderScreens();
  });
  $("ui-btn-redo").addEventListener("click", () => {
    if (!store.redo()) toast("Nothing to redo.");
    else renderScreens();
  });

  /* -------------------------------------------------------------- menu */

  $("ui-doc-name-input").addEventListener("change", (event) => {
    const name = event.target.value.trim().slice(0, 80) || "Untitled";
    if (name === store.doc.name) return;
    store.change((draft) => {
      draft.name = name;
    });
    syncChrome();
  });

  document.querySelectorAll("#ui-new-screen [data-device]").forEach((button) => {
    button.addEventListener("click", () => {
      const device = SCREEN_DEVICES[button.dataset.device];
      if (!device) return;
      const linked = sizingOf(store.doc).linked;
      let created = null;
      try {
        created = store.change((draft) => {
          const sizing = sizingOf(draft);
          if (sizing.linked) {
            if ((draft.screens || []).some((screen) => screen.locked === true)) {
              throw new Error("A screen is locked. Unlock it in Layers before resizing the linked page.");
            }
            setPageSize(draft, device.width, device.height, { linked: true, scale: sizing.scale });
          }
          let id = uid("screen");
          while (draft.screens.some((screen) => screen.id === id)) id = uid("screen");
          const screen = {
            id,
            name: `Screen ${draft.screens.length + 1}`,
            width: device.width,
            height: device.height,
            background: "$color.canvas",
            nodes: [],
          };
          draft.screens.push(screen);
          return screen;
        }, { screen: true });
      } catch (error) {
        toast(error.message || "That screen could not be added.");
        return;
      }
      setActiveScreen(created.id);
      selectedNodeId = null;
      scrollToActive = true;
      closeSheet();
      renderScreens();
      toast(
        linked
          ? `A ${device.name} page — Paint and every screen are ${device.width} × ${device.height}.`
          : `A ${device.name} screen, ${device.width} × ${device.height}.`,
      );
    });
  });

  function renderPaintPageField() {
    const select = $("ui-paint-page-select");
    const note = $("ui-paint-page-note");
    const button = $("ui-paint-page-new");
    const blankButton = $("ui-paint-page-blank");
    const screen = activeScreen();
    if (!select || !screen) return;
    const doc = store.doc;
    select.innerHTML = "";
    const using = (pageId) => doc.screens.filter((item) => resolvedPaintPageId(doc, item) === pageId).length;
    const sharedCount = using(SHARED_PAINT_PAGE_ID);
    const sharedOption = document.createElement("option");
    sharedOption.value = SHARED_PAINT_PAGE_ID;
    sharedOption.textContent = `Shared painting${sharedCount > 1 ? ` · ${sharedCount} screens` : ""}`;
    select.append(sharedOption);
    for (const page of doc.paintPages || []) {
      const count = using(page.id);
      const option = document.createElement("option");
      option.value = page.id;
      option.textContent = `${page.name}${count > 1 ? ` · shared by ${count} screens` : " · unique"}`;
      select.append(option);
    }
    const current = resolvedPaintPageId(doc, screen);
    select.value = current;
    const locked = screen.locked === true;
    select.disabled = locked;
    if (button) {
      button.disabled = locked;
      button.textContent =
        current === SHARED_PAINT_PAGE_ID ? "Give this screen its own paint page" : "Make a new paint page from this one";
    }
    if (blankButton) {
      blankButton.disabled = locked;
    }
    if (note) {
      if (current === SHARED_PAINT_PAGE_ID) {
        note.textContent = `This screen is painting on the shared page${sharedCount > 1 ? ` with ${sharedCount - 1} other screen${sharedCount > 2 ? "s" : ""}` : ""}. A new paint page starts as a copy of it.`;
      } else {
        const page = paintPageFor(doc, screen.id);
        const count = using(current);
        note.textContent = `This screen has its own paint page “${page.name}”${count > 1 ? `, shared with ${count - 1} other screen${count > 2 ? "s" : ""}` : ""}. Pick Shared painting or another page to reuse it.`;
      }
    }
  }

  function renderMenu() {
    const input = $("ui-doc-name-input");
    if (input) input.value = store.doc.name || "Untitled";
    renderPaintPageField();
    const screenList = $("ui-screen-list");
    if (!screenList) return;
    screenList.innerHTML = "";
    for (const screen of store.doc.screens) {
      const row = document.createElement("div");
      row.className = `ui-tree-row${screen.id === store.activeScreenId ? " is-active" : ""}`;
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "ui-tree-pick";
      pick.innerHTML = `<span class="ui-tree-name">${escapeHtml(screen.name)}</span><span class="ui-tree-kind">${screen.width} × ${screen.height}</span>`;
      pick.addEventListener("click", () => {
        selectedNodeId = null;
        setActiveScreen(screen.id);
        closeSheet();
        renderScreens();
      });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "ui-tree-del";
      del.setAttribute("aria-label", `Delete ${screen.name}`);
      del.textContent = "×";
      del.addEventListener("click", (event) => {
        event.stopPropagation();
        deleteScreen(screen.id);
      });
      row.append(pick, del);
      screenList.append(row);
    }

    const tree = $("ui-layer-tree");
    if (!tree) return;
    tree.innerHTML = "";
    const screen = activeScreen();
    const rows = screen ? flattenNodes(screen.nodes) : [];
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "log-empty";
      empty.textContent = "No layers yet. Add one from the dock.";
      tree.append(empty);
      return;
    }
    for (const entry of rows) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = `ui-tree-row ui-tree-pick${entry.node.id === selectedNodeId ? " is-active" : ""}`;
      row.style.paddingLeft = `${4 + entry.depth * 14}px`;
      row.innerHTML = `<span class="ui-tree-name">${escapeHtml(entry.node.name)}</span><span class="ui-tree-kind">${entry.node.type}</span>`;
      row.addEventListener("click", () => {
        selectedNodeId = entry.node.id;
        if (screen) setActiveScreen(screen.id);
        closeSheet();
        renderScreens();
      });
      tree.append(row);
    }
  }

  function deleteScreen(id) {
    const screen = store.doc.screens.find((item) => item.id === id);
    if (!screen) return;
    if (screen.locked === true) {
      toast(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
      return;
    }
    if (store.doc.screens.length <= 1) {
      toast("The last screen stays — clear its layers instead.");
      return;
    }
    store.change((draft) => {
      draft.screens = draft.screens.filter((item) => item.id !== id);
    }, { screen: true });
    if (store.activeScreenId === id) {
      setActiveScreen(store.doc.screens[0].id);
      selectedNodeId = null;
    }
    renderMenu();
    renderScreens();
    toast(`Deleted ${screen.name}. Undo brings it back.`);
  }

  $("ui-btn-open-doc").addEventListener("click", () => $("ui-file-open").click());
  $("ui-file-open").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const doc = normalizePage(JSON.parse(text), { repair: false });
      if (typeof onOpenDocument === "function") {
        onOpenDocument(doc);
      } else {
        store.setDocument(doc, { record: true });
      }
      selectedNodeId = null;
      setActiveScreen(doc.screens[0].id);
      closeSheet();
      renderScreens();
      toast(`Opened ${doc.name}.`);
    } catch (error) {
      toast(error.message || "That file could not be read.");
    }
  });

  async function saveUiFile() {
    try {
      const result = await exportUiDocument(store.doc, "ui");
      const name = fileName(store.doc, result.extension);
      await saveBlob(result.blob, name);
      closeSheet();
      toast(`Saved ${name}`);
    } catch (error) {
      toast(error.message || "That save failed.");
    }
  }
  $("ui-btn-save-doc").addEventListener("click", saveUiFile);
  $("ui-btn-menu-tokens").addEventListener("click", () => openSheet("sheet-ui-tokens"));
  $("ui-btn-menu-code").addEventListener("click", () => openSheet("sheet-ui-code"));

  $("ui-paint-page-select").addEventListener("change", (event) => {
    const screen = activeScreen();
    if (!screen) return;
    if (screen.locked === true) {
      toast(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
      renderPaintPageField();
      return;
    }
    const pageId = event.target.value;
    store.change((draft) => assignPaintPage(draft, screen.id, pageId), { paintPage: true });
    renderMenu();
    renderScreens();
    const page = paintPageFor(store.doc, screen.id);
    toast(
      page.id === SHARED_PAINT_PAGE_ID
        ? `${screen.name} reuses the shared painting.`
        : `${screen.name} uses “${page.name}”.`,
    );
  });

  $("ui-paint-page-new").addEventListener("click", () => {
    const screen = activeScreen();
    if (!screen) return;
    if (screen.locked === true) {
      toast(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
      return;
    }
    const created = store.change((draft) => createPaintPageForScreen(draft, screen.id), { paintPage: true });
    if (!created) {
      toast("That screen could not get its own paint page.");
      return;
    }
    renderMenu();
    renderScreens();
    toast(`“${screen.name}” now has its own paint page “${created.name}”.`);
  });

  $("ui-paint-page-blank").addEventListener("click", () => {
    const screen = activeScreen();
    if (!screen) return;
    if (screen.locked === true) {
      toast(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
      return;
    }
    const created = store.change((draft) => createPaintPageForScreen(draft, screen.id, { blank: true }), {
      paintPage: true,
    });
    if (!created) {
      toast("That screen could not get a blank paint page.");
      return;
    }
    renderMenu();
    renderScreens();
    toast(`“${screen.name}” now paints on the blank paint page “${created.name}”.`);
  });
  $("ui-btn-menu-history").addEventListener("click", () => {
    closeSheet();
    if (typeof onOpenHistory === "function") onOpenHistory();
  });
  $("ui-btn-menu-size").addEventListener("click", () => {
    closeSheet();
    if (typeof onOpenSize === "function") onOpenSize();
  });
  $("ui-btn-new-page")?.addEventListener("click", () => {
    closeSheet();
    if (typeof onNewPage === "function") onNewPage();
  });
  $("ui-btn-present")?.addEventListener("click", () => {
    closeSheet();
    if (typeof onPresent === "function") onPresent();
  });

  /* --------------------------------------------------------- inspector */

  function labeled(text, control) {
    const label = document.createElement("label");
    label.className = "field";
    const span = document.createElement("span");
    span.className = "field-label";
    span.textContent = text;
    label.append(span, control);
    return label;
  }

  function makeText({ value, multiline = false, live = false, placeholder = "", type = "text", apply }) {
    const el = document.createElement(multiline ? "textarea" : "input");
    if (!multiline) el.type = type;
    if (multiline) el.rows = 3;
    el.className = "text-input";
    el.value = value ?? "";
    if (placeholder) el.placeholder = placeholder;
    el.autocomplete = "off";
    el.spellcheck = false;
    if (live) {
      let before = null;
      el.addEventListener("focus", () => {
        before = store.doc;
      });
      el.addEventListener("input", () => {
        if (!before) before = store.doc;
        store.applyLive((draft) => apply(draft, el.value));
      });
      const finish = () => {
        if (before) {
          const held = before;
          before = null;
          store.commitLive(held);
        }
      };
      el.addEventListener("blur", finish);
      if (!multiline) {
        el.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            el.blur();
          }
        });
      }
    } else {
      el.addEventListener("change", () => {
        store.change((draft) => apply(draft, el.value), { field: true });
      });
    }
    return el;
  }

  function makeNumber({ value, apply, min = -4000, max = 4000, step = 1 }) {
    const el = document.createElement("input");
    el.type = "number";
    el.className = "text-input";
    el.value = String(round2(value));
    el.min = String(min);
    el.max = String(max);
    el.step = String(step);
    el.inputMode = "decimal";
    el.addEventListener("change", () => {
      const n = Number.parseFloat(el.value);
      if (!Number.isFinite(n)) return;
      store.change((draft) => apply(draft, clamp(n, min, max)), { field: true });
    });
    return el;
  }

  function makeSelect(options, value, onChange, className = "select") {
    const el = document.createElement("select");
    el.className = className;
    for (const option of options) {
      const node = document.createElement("option");
      node.value = option.value;
      node.textContent = option.label;
      el.append(node);
    }
    el.value = value;
    if (el.value !== value && options.length) el.value = options[0].value;
    el.addEventListener("change", () => onChange(el.value));
    return el;
  }

  function makeColorField({ value, allowNone = true, onChange }) {
    const wrap = document.createElement("div");
    wrap.className = "ui-color-row";
    const colorNames = Object.keys(store.doc.tokens.color || {});
    const options = colorNames.map((name) => ({ value: `$color.${name}`, label: `color.${name}` }));
    options.push({ value: "__custom", label: "Custom…" });
    if (allowNone) options.push({ value: "__none", label: "None" });
    const isToken = typeof value === "string" && options.some((option) => option.value === value);
    const isNone = value == null || value === "" || value === "transparent";
    const select = document.createElement("select");
    select.className = "select";
    for (const option of options) {
      const node = document.createElement("option");
      node.value = option.value;
      node.textContent = option.label;
      select.append(node);
    }
    select.value = isToken ? value : isNone && allowNone ? "__none" : "__custom";
    const swatch = document.createElement("input");
    swatch.type = "color";
    swatch.value = /^#[0-9a-f]{6}$/i.test(value || "") ? value : "#000000";
    swatch.style.display = select.value === "__custom" ? "" : "none";
    select.addEventListener("change", () => {
      if (select.value === "__custom") {
        swatch.style.display = "";
        onChange(swatch.value);
      } else if (select.value === "__none") {
        swatch.style.display = "none";
        onChange(null);
      } else {
        swatch.style.display = "none";
        onChange(select.value);
      }
    });
    swatch.addEventListener("change", () => onChange(swatch.value));
    wrap.append(select, swatch);
    return wrap;
  }

  function templatePropKeys(component, variant) {
    const keys = new Set();
    const visit = (node) => {
      if (!node) return;
      if (typeof node.text === "string") {
        const re = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;
        let match;
        while ((match = re.exec(node.text))) keys.add(match[1]);
      }
      if (Array.isArray(node.children)) node.children.forEach(visit);
    };
    visit(component.root);
    for (const key of Object.keys(variant.props || {})) keys.add(key);
    return [...keys];
  }

  function renderInspector() {
    const body = $("ui-inspector-body");
    if (!body) return;
    body.innerHTML = "";
    const nodeId = selectedNodeId;
    if (!nodeId) {
      body.innerHTML = '<div class="log-empty">Select a node on a screen first.</div>';
      return;
    }
    const path = findNodePath(store.doc, nodeId, store.activeScreenId);
    if (!path) {
      body.innerHTML = '<div class="log-empty">That node is gone.</div>';
      return;
    }
    const node = path.node;
    if (nodeLockInfo(path.screen, nodeId).locked) {
      const lockedHead = document.createElement("div");
      lockedHead.className = "ui-section-label";
      lockedHead.textContent = "Locked";
      body.append(lockedHead);
      const lockedNote = document.createElement("p");
      lockedNote.className = "hint";
      lockedNote.textContent = `"${node.name || node.type}" is locked. Unlock it in Layers to edit it.`;
      body.append(lockedNote);
      return;
    }
    const tokens = store.doc.tokens;

    const withNode = (mutator) => (draft, ...args) => {
      const found = findNodePath(draft, nodeId);
      if (found) mutator(found.node, ...args);
    };
    const setStyle = (key) => (value) => {
      store.change((draft) => {
        const found = findNodePath(draft, nodeId);
        if (!found) return;
        if (value == null) delete found.node.style[key];
        else found.node.style[key] = value;
      }, { field: true });
    };
    const styleField = (key) => (draft, value) => {
      const found = findNodePath(draft, nodeId);
      if (!found) return;
      if (value == null) delete found.node.style[key];
      else found.node.style[key] = value;
    };

    const paintLayerChoices = (currentId) => {
      const activePaint = paintPageFor(store.doc, store.activeScreenId);
      const layers = Array.isArray(activePaint.layers) ? activePaint.layers : [];
      const options = layers.map((layer) => ({
        value: layer.id,
        label: `${layer.name}${layer.owner === "ai" ? " · AI" : ""}`,
      }));
      if (currentId && !options.some((option) => option.value === currentId)) {
        options.push({ value: currentId, label: "Missing layer" });
      }
      return options;
    };

    const appendImageSection = (targetNode) => {
      const head = document.createElement("div");
      head.className = "ui-section-label";
      head.textContent = "Image";
      body.append(head);

      const sourceLayer = (() => {
        const resolved = targetNode.type === "instance" ? resolveNode(store.doc, targetNode) : targetNode;
        const visit = (item) => {
          if (!item) return null;
          if (item.type === "image" && item.paintLayerId) {
            const activePaint = paintPageFor(store.doc, store.activeScreenId);
            const layer = (Array.isArray(activePaint.layers) ? activePaint.layers : []).find(
              (candidate) => candidate.id === item.paintLayerId,
            );
            if (layer && layer.locked === true) return layer;
          }
          if (Array.isArray(item.children)) {
            for (const child of item.children) {
              const found = visit(child);
              if (found) return found;
            }
          }
          return null;
        };
        return visit(resolved);
      })();
      const sourceLocked = Boolean(sourceLayer);
      const source = targetNode.paintLayerId ? "paint" : "url";
      const sourceField = document.createElement("div");
      sourceField.className = "field";
      const sourceLabel = document.createElement("span");
      sourceLabel.className = "field-label";
      sourceLabel.textContent = "Source";
      const seg = document.createElement("div");
      seg.className = "seg";
      const urlButton = document.createElement("button");
      urlButton.type = "button";
      urlButton.textContent = "URL";
      urlButton.classList.toggle("is-on", source === "url");
      const paintButton = document.createElement("button");
      paintButton.type = "button";
      paintButton.textContent = "Paint layer";
      paintButton.classList.toggle("is-on", source === "paint");
      if (sourceLocked) {
        urlButton.disabled = true;
        paintButton.disabled = true;
        urlButton.title = "The paint layer is locked";
        paintButton.title = "The paint layer is locked";
      }
      urlButton.addEventListener("click", () => {
        if (sourceLocked) return;
        store.change((draft) => {
          const found = findNodePath(draft, nodeId);
          if (!found) return;
          delete found.node.paintLayerId;
          if (found.node.type === "image" && typeof found.node.src !== "string") found.node.src = "";
        }, { field: true });
        renderInspector();
        renderScreens();
      });
      paintButton.addEventListener("click", () => {
        if (sourceLocked) return;
        store.change((draft) => {
          const found = findNodePath(draft, nodeId);
          if (!found) return;
          const activePaint = paintPageFor(draft, store.activeScreenId);
          const layers = Array.isArray(activePaint.layers) ? activePaint.layers : [];
          const existing =
            found.node.paintLayerId && layers.some((layer) => layer.id === found.node.paintLayerId)
              ? found.node.paintLayerId
              : layers[0]
                ? layers[0].id
                : "";
          found.node.paintLayerId = existing;
          if (found.node.type === "image") found.node.src = "";
          else if (found.node.type === "instance") delete found.node.src;
        }, { field: true });
        renderInspector();
        renderScreens();
      });
      seg.append(urlButton, paintButton);
      sourceField.append(sourceLabel, seg);
      body.append(sourceField);

      if (source === "paint") {
        const layerSelect = makeSelect(
          paintLayerChoices(targetNode.paintLayerId),
          targetNode.paintLayerId || "",
          (value) => {
            if (sourceLocked) return;
            store.change((draft) => {
              const found = findNodePath(draft, nodeId);
              if (found) found.node.paintLayerId = value;
            }, { field: true });
            renderInspector();
            renderScreens();
          },
        );
        if (sourceLocked) layerSelect.disabled = true;
        body.append(labeled("Paint layer", layerSelect));
      } else if (targetNode.type === "image") {
        body.append(
          labeled(
            "Image URL",
            makeText({
              value: targetNode.src || "",
              placeholder: "https://…",
              apply: withNode((target, value) => {
                target.src = value.trim();
              }),
            }),
          ),
        );
      } else {
        body.append(
          labeled(
            "Image URL",
            makeText({
              value: targetNode.src || "",
              placeholder: "Component image URL",
              apply: withNode((target, value) => {
                const next = value.trim();
                if (next) target.src = next;
                else delete target.src;
              }),
            }),
          ),
        );
      }

      const note = document.createElement("p");
      note.className = "hint tight";
      note.textContent = sourceLocked
        ? `Paint layer “${sourceLayer.name}” is locked — unlock it in Layers to replace or hide this image's source.`
        : "A paint layer uses that layer's strokes, clipped to this node and fitted with its fit setting. Repainting the layer updates it live.";
      body.append(note);

      if (targetNode.type === "image" && typeof onPaintHere === "function" && !sourceLocked) {
        const paintHereButton = document.createElement("button");
        paintHereButton.type = "button";
        paintHereButton.className = "btn wide";
        paintHereButton.id = "ui-paint-here";
        paintHereButton.textContent = "Paint here — paint into this node";
        paintHereButton.addEventListener("click", () => {
          closeSheet();
          onPaintHere({ nodeId, screenId: store.activeScreenId });
        });
        body.append(paintHereButton);
      }
    };

    // Content -------------------------------------------------------------
    const contentHead = document.createElement("div");
    contentHead.className = "ui-section-label";
    contentHead.textContent = "Content";
    body.append(contentHead);

    body.append(
      labeled(
        "Name",
        makeText({
          value: node.name,
          apply: withNode((target, value) => {
            if (value.trim()) target.name = value.trim().slice(0, 60);
          }),
        }),
      ),
    );

    if (node.type === "text" || node.type === "button") {
      body.append(
        labeled(
          "Text",
          makeText({
            value: node.text || "",
            multiline: true,
            live: true,
            placeholder: "Type the words",
            apply: withNode((target, value) => {
              target.text = value;
            }),
          }),
        ),
      );
    }

    if (node.type === "image") {
      appendImageSection(node);
    }

    if (node.type === "instance") {
      const component = findComponent(store.doc, node.componentId);
      if (component) {
        const variant = findVariant(component, node.variantId);
        body.append(
          labeled(
            "Variant",
            makeSelect(
              component.variants.map((item) => ({ value: item.id, label: item.name })),
              variant ? variant.id : "",
              (value) => {
                store.change((draft) => {
                  const found = findNodePath(draft, nodeId);
                  if (!found) return;
                  const picked = findVariant(component, value);
                  found.node.variantId = picked ? picked.id : value;
                  if (picked) {
                    found.node.props = { ...(picked.props || {}) };
                  }
                }, { variant: true });
                renderInspector();
                renderScreens();
              },
            ),
          ),
        );
        if (variant) {
          for (const key of templatePropKeys(component, variant)) {
            const current = node.props && node.props[key] != null ? node.props[key] : (variant.props && variant.props[key]) || "";
            body.append(
              labeled(
                `Prop · ${key}`,
                makeText({
                  value: current,
                  live: true,
                  apply: withNode((target, value) => {
                    if (!target.props) target.props = {};
                    target.props[key] = value;
                  }),
                }),
              ),
            );
          }
        }
        if (componentHasImage(component)) appendImageSection(node);
      }
    }

    // Geometry ------------------------------------------------------------
    const geoHead = document.createElement("div");
    geoHead.className = "ui-section-label";
    geoHead.textContent = "Position & size";
    body.append(geoHead);
    const geo = document.createElement("div");
    geo.className = "ui-number-row";
    const makeGeo = (label, key, value, min, max) => {
      const cell = document.createElement("label");
      cell.className = "ui-geo-cell";
      const span = document.createElement("span");
      span.className = "field-label";
      span.textContent = label;
      const input = makeNumber({
        value,
        min,
        max,
        apply: withNode((target, n) => {
          target.rect[key] = round2(n);
        }),
      });
      cell.append(span, input);
      return cell;
    };
    geo.append(
      makeGeo("X", "x", node.rect.x, -4000, 8000),
      makeGeo("Y", "y", node.rect.y, -4000, 8000),
      makeGeo("W", "w", node.rect.w, 1, 4000),
      makeGeo("H", "h", node.rect.h, 1, 4000),
    );
    body.append(geo);

    // Appearance ----------------------------------------------------------
    const lookHead = document.createElement("div");
    lookHead.className = "ui-section-label";
    lookHead.textContent = "Appearance";
    body.append(lookHead);

    body.append(labeled("Fill", makeColorField({ value: node.style.fill, onChange: setStyle("fill") })));
    if (node.type === "text" || node.type === "button") {
      body.append(
        labeled("Text colour", makeColorField({ value: node.style.color, onChange: setStyle("color") })),
      );
    }

    const lookGrid = document.createElement("div");
    lookGrid.className = "ui-grid";
    lookGrid.append(
      labeled(
        "Radius",
        makeNumber({
          value: resolveNumber(tokens, node.style.radius, 0),
          min: 0,
          max: 4000,
          apply: styleField("radius"),
        }),
      ),
      labeled(
        "Opacity %",
        makeNumber({
          value: (node.style.opacity != null ? node.style.opacity : 1) * 100,
          min: 0,
          max: 100,
          apply: withNode((target, n) => {
            target.style.opacity = round2(n / 100);
          }),
        }),
      ),
    );
    body.append(lookGrid);

    if (node.type !== "text" && node.type !== "button" && node.type !== "image") {
      const borderGrid = document.createElement("div");
      borderGrid.className = "ui-grid";
      borderGrid.append(
        labeled(
          "Border width",
          makeNumber({
            value: node.style.border ? node.style.border.width : 0,
            min: 0,
            max: 24,
            apply: withNode((target, n) => {
              if (n <= 0) {
                delete target.style.border;
              } else {
                target.style.border = {
                  width: n,
                  color: (target.style.border && target.style.border.color) || "$color.line",
                };
              }
            }),
          }),
        ),
        labeled(
          "Border colour",
          makeColorField({
            value: node.style.border ? node.style.border.color : "$color.line",
            allowNone: false,
            onChange: (value) => {
              store.change((draft) => {
                const found = findNodePath(draft, nodeId);
                if (!found) return;
                found.node.style.border = {
                  width: (found.node.style.border && found.node.style.border.width) || 1,
                  color: value || "$color.line",
                };
              }, { field: true });
            },
          }),
        ),
      );
      body.append(borderGrid);
    }

    // Layout (stacks) -----------------------------------------------------
    if (node.type === "stack") {
      const layoutHead = document.createElement("div");
      layoutHead.className = "ui-section-label";
      layoutHead.textContent = "Layout";
      body.append(layoutHead);

      const dirWrap = document.createElement("div");
      dirWrap.className = "field";
      const dirLabel = document.createElement("span");
      dirLabel.className = "field-label";
      dirLabel.textContent = "Direction";
      const seg = document.createElement("div");
      seg.className = "seg";
      for (const dir of ["column", "row"]) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = dir === "row" ? "Row" : "Column";
        button.classList.toggle("is-on", (node.style.direction || "column") === dir);
        button.addEventListener("click", () => {
          store.change((draft) => {
            const found = findNodePath(draft, nodeId);
            if (found) found.node.style.direction = dir;
          }, { field: true });
          renderInspector();
        });
        seg.append(button);
      }
      dirWrap.append(dirLabel, seg);
      body.append(dirWrap);

      const layoutGrid = document.createElement("div");
      layoutGrid.className = "ui-grid";
      layoutGrid.append(
        labeled(
          "Gap",
          makeNumber({
            value: resolveNumber(tokens, node.style.gap, 0),
            min: 0,
            max: 400,
            apply: styleField("gap"),
          }),
        ),
        labeled(
          "Padding",
          makeNumber({
            value: resolveNumber(tokens, node.style.padding, 0),
            min: 0,
            max: 400,
            apply: styleField("padding"),
          }),
        ),
      );
      body.append(layoutGrid);

      const alignGrid = document.createElement("div");
      alignGrid.className = "ui-grid";
      alignGrid.append(
        labeled(
          "Align",
          makeSelect(
            ALIGN.map((value) => ({ value, label: value })),
            node.style.align || "start",
            (value) => {
              store.change((draft) => {
                const found = findNodePath(draft, nodeId);
                if (found) found.node.style.align = value;
              }, { field: true });
            },
          ),
        ),
        labeled(
          "Justify",
          makeSelect(
            JUSTIFY.map((value) => ({ value, label: value })),
            node.style.justify || "start",
            (value) => {
              store.change((draft) => {
                const found = findNodePath(draft, nodeId);
                if (found) found.node.style.justify = value;
              }, { field: true });
            },
          ),
        ),
      );
      body.append(alignGrid);
    }

    // Type ----------------------------------------------------------------
    if (node.type === "text" || node.type === "button") {
      const typeHead = document.createElement("div");
      typeHead.className = "ui-section-label";
      typeHead.textContent = "Type";
      body.append(typeHead);

      const typeGrid = document.createElement("div");
      typeGrid.className = "ui-grid";
      typeGrid.append(
        labeled(
          "Size",
          makeNumber({
            value: resolveNumber(tokens, node.style.fontSize, 16),
            min: 6,
            max: 400,
            apply: styleField("fontSize"),
          }),
        ),
        labeled(
          "Weight",
          makeSelect(
            [
              { value: "400", label: "Regular" },
              { value: "500", label: "Medium" },
              { value: "600", label: "Semibold" },
              { value: "700", label: "Bold" },
            ],
            String(node.style.fontWeight || "400"),
            (value) => {
              store.change((draft) => {
                const found = findNodePath(draft, nodeId);
                if (found) found.node.style.fontWeight = value;
              }, { field: true });
            },
          ),
        ),
      );
      body.append(typeGrid);

      const familyOptions = Object.keys(tokens.font || {}).map((name) => ({
        value: `$font.${name}`,
        label: name,
      }));
      if (node.style.fontFamily && !familyOptions.some((option) => option.value === node.style.fontFamily)) {
        familyOptions.push({ value: node.style.fontFamily, label: "Custom" });
      }
      body.append(
        labeled(
          "Family",
          makeSelect(familyOptions, node.style.fontFamily || "$font.body", (value) => {
            store.change((draft) => {
              const found = findNodePath(draft, nodeId);
              if (found) found.node.style.fontFamily = value;
            }, { field: true });
          }),
        ),
      );
      if (node.type === "text") {
        body.append(
          labeled(
            "Alignment",
            makeSelect(
              [
                { value: "start", label: "Left" },
                { value: "center", label: "Centre" },
                { value: "end", label: "Right" },
              ],
              node.style.align || "start",
              (value) => {
                store.change((draft) => {
                  const found = findNodePath(draft, nodeId);
                  if (found) found.node.style.align = value;
                }, { field: true });
              },
            ),
          ),
        );
      }
    }

    // Actions -------------------------------------------------------------
    const actions = document.createElement("div");
    actions.className = "button-row ui-inspector-actions";

    if (node.type !== "instance") {
      const makeBtn = document.createElement("button");
      makeBtn.type = "button";
      makeBtn.className = "btn ghost";
      makeBtn.textContent = "Make component";
      makeBtn.addEventListener("click", () => {
        const suggested = node.name || "Component";
        const name = window.prompt("Name the component", suggested);
        if (!name) return;
        try {
          const result = store.change((draft) => makeComponentFromNode(draft, nodeId, { name }), {
            component: true,
          });
          selectedNodeId = result.instance.id;
          closeSheet();
          renderScreens();
          toast(`Made ${result.component.name}. Find it under Components.`);
        } catch (error) {
          toast(error.message);
        }
      });
      actions.append(makeBtn);
    }

    const dupeBtn = document.createElement("button");
    dupeBtn.type = "button";
    dupeBtn.className = "btn ghost";
    dupeBtn.textContent = "Duplicate";
    dupeBtn.addEventListener("click", () => {
      closeSheet();
      duplicateSelected();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn ghost danger";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", deleteSelected);

    actions.append(dupeBtn, delBtn);
    body.append(actions);
  }

  /* ------------------------------------------------------------ library */

  function renderLibrary() {
    const list = $("ui-library-list");
    if (!list) return;
    list.innerHTML = "";
    if (!store.doc.components.length) {
      list.innerHTML = '<div class="log-empty">No components yet. Select a frame and tap Make component.</div>';
      return;
    }
    for (const component of store.doc.components) {
      const variantId = libraryVariant.get(component.id);
      const variant = variantId ? component.variants.find((item) => item.id === variantId) : component.variants[0];
      const chosen = variant || component.variants[0];

      const card = document.createElement("div");
      card.className = "ui-lib-card";
      card.dataset.componentId = component.id;

      const head = document.createElement("div");
      head.className = "ui-lib-head";
      head.innerHTML = `<span class="ui-lib-name">${escapeHtml(component.name)}</span><span class="ui-lib-desc">${escapeHtml(component.description || "")}</span>`;
      card.append(head);

      const preview = document.createElement("div");
      preview.className = "ui-lib-preview";
      const previewWrap = document.createElement("div");
      previewWrap.className = "ui-lib-preview-inner";
      previewWrap.append(buildComponentPreview(store.doc, component, chosen.id, 290, 84));
      preview.append(previewWrap);
      card.append(preview);

      const chips = document.createElement("div");
      chips.className = "ui-lib-variants";
      for (const item of component.variants) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "ui-lib-chip";
        chip.classList.toggle("is-on", item.id === chosen.id);
        chip.textContent = item.name;
        chip.addEventListener("click", () => {
          libraryVariant.set(component.id, item.id);
          renderLibrary();
        });
        chips.append(chip);
      }
      card.append(chips);

      const buttons = document.createElement("div");
      buttons.className = "button-row";
      const insert = document.createElement("button");
      insert.type = "button";
      insert.className = "btn small accent";
      insert.textContent = "Insert";
      insert.addEventListener("click", () => insertInstance(component, chosen));
      const newVariant = document.createElement("button");
      newVariant.type = "button";
      newVariant.className = "btn small ghost";
      newVariant.textContent = "New variant";
      newVariant.addEventListener("click", () => {
        const name = window.prompt("Name the variant", `Variant ${component.variants.length + 1}`);
        if (!name) return;
        try {
          const result = store.change(
            (draft) =>
              applyUiCommand(draft, {
                op: "variant",
                componentId: component.id,
                name,
                from: chosen.id,
              }),
            { variant: true },
          );
          libraryVariant.set(component.id, result.variantId);
          renderLibrary();
          toast(`Added variant ${result.variant}.`);
        } catch (error) {
          toast(error.message);
        }
      });
      buttons.append(insert, newVariant);
      card.append(buttons);
      list.append(card);
    }
  }

  function insertInstance(component, variant) {
    const screen = activeScreen();
    if (!screen) return;
    if (screen.locked === true) {
      toast(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
      return;
    }
    const offset = screen.nodes.length % 6;
    const rect = {
      x: Math.round(screen.width * 0.08) + offset * 10,
      y: Math.round(screen.height * 0.12) + offset * 14,
      w: component.root.rect.w,
      h: component.root.rect.h,
    };
    try {
      const result = store.change(
        (draft) =>
          applyUiCommand(draft, {
            op: "insert",
            componentId: component.id,
            variantId: variant.id,
            rect,
            screenId: screen.id,
          }),
        { insert: true },
      );
      selectedNodeId = result.id;
      closeSheet();
      renderScreens();
      toast(`Inserted ${component.name}. Edit its variant and props here.`);
      openSheet("sheet-ui-inspector");
    } catch (error) {
      toast(error.message);
    }
  }

  /* -------------------------------------------------------------- tokens */

  function renderTokens() {
    const body = $("ui-tokens-body");
    if (!body) return;
    body.innerHTML = "";
    for (const [group, entries] of Object.entries(store.doc.tokens)) {
      const section = document.createElement("div");
      section.className = "ui-token-group";
      const title = document.createElement("div");
      title.className = "field-label";
      title.textContent = group;
      section.append(title);
      for (const [name, value] of Object.entries(entries)) {
        const row = document.createElement("div");
        row.className = "ui-token-row";
        const label = document.createElement("span");
        label.className = "mono ui-token-name";
        label.textContent = `${group}.${name}`;
        let input;
        if (group === "color") {
          input = document.createElement("input");
          input.type = "color";
          input.value = /^#[0-9a-f]{6}$/i.test(value) ? value : "#000000";
          input.addEventListener("change", () => {
            store.change((draft) => {
              if (draft.tokens.color) draft.tokens.color[name] = input.value;
            }, { token: true });
          });
        } else if (typeof value === "number") {
          input = makeNumber({
            value,
            min: 0,
            max: 2000,
            apply: (draft, n) => {
              if (draft.tokens[group]) draft.tokens[group][name] = n;
            },
          });
          input.classList.add("ui-token-input");
        } else {
          input = document.createElement("input");
          input.type = "text";
          input.className = "text-input ui-token-input";
          input.value = value;
          input.autocomplete = "off";
          input.spellcheck = false;
          input.addEventListener("change", () => {
            const next = input.value.trim();
            if (!next) return;
            store.change((draft) => {
              if (draft.tokens[group]) draft.tokens[group][name] = next;
            }, { token: true });
          });
        }
        row.append(label, input);
        section.append(row);
      }
      body.append(section);
    }
  }

  /* -------------------------------------------------------------- export */

  function renderExports() {
    const list = $("ui-export-list");
    if (!list) return;
    list.innerHTML = "";
    let currentGroup = null;
    for (const item of UI_EXPORT_ROWS) {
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
        <span class="export-badge">${item.badge}</span>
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
      list.append(row);
    }
  }

  async function runExport(format, button) {
    button.disabled = true;
    const label = format === "ui" ? ".ui" : format === "bundle" ? "page bundle" : format.toUpperCase();
    toast(`Preparing ${label}…`);
    try {
      const result = await exportUiDocument(store.doc, format, {
        screenId: store.activeScreenId,
        uiOnly: state.codeScope === "ui",
      });
      const name = fileName(store.doc, result.extension);
      await saveBlob(result.blob, name);
      closeSheet();
      toast(`Saved ${name}`);
    } catch (error) {
      toast(error.message || "That export failed.");
    } finally {
      button.disabled = false;
    }
  }

  /* -------------------------------------------------------------- code */

  document.querySelectorAll("#ui-code-tabs [data-code]").forEach((button) => {
    button.addEventListener("click", () => {
      state.codeTab = button.dataset.code;
      syncCodeTabs();
      renderCode(state.codeTab);
    });
  });

  document.querySelectorAll("#ui-code-scope [data-scope], #ui-export-scope [data-scope]").forEach((button) => {
    button.addEventListener("click", () => {
      state.codeScope = button.dataset.scope === "ui" ? "ui" : "page";
      syncCodeScope();
      renderCode(state.codeTab);
    });
  });

  function syncCodeTabs() {
    document.querySelectorAll("#ui-code-tabs [data-code]").forEach((button) => {
      button.classList.toggle("is-on", button.dataset.code === state.codeTab);
    });
  }

  function syncCodeScope() {
    document.querySelectorAll("#ui-code-scope [data-scope], #ui-export-scope [data-scope]").forEach((button) => {
      const on = button.dataset.scope === state.codeScope;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-pressed", String(on));
    });
  }

  function currentCode(tab) {
    const screenId = store.activeScreenId;
    const uiOnly = state.codeScope === "ui";
    if (tab === "css") return exportCss(store.doc, { uiOnly });
    if (tab === "swiftui") return exportSwiftUI(store.doc, { screenId, uiOnly });
    return exportHtml(store.doc, { screenId, uiOnly });
  }

  function renderCode(tab) {
    const pre = $("ui-code-text");
    if (!pre) return;
    pre.textContent = currentCode(tab);
    pre.dataset.tab = tab;
  }

  $("ui-code-copy").addEventListener("click", () => {
    const label = state.codeTab === "css" ? "CSS" : state.codeTab === "swiftui" ? "SwiftUI" : "HTML";
    copyText(currentCode(state.codeTab), label);
  });
  $("ui-code-export").addEventListener("click", () => openSheet("sheet-ui-export"));

  /* ----------------------------------------------------------------- AI */

  document.querySelectorAll("#ui-ai-tabs [data-uitab]").forEach((button) => {
    button.addEventListener("click", () => selectAiTab(button.dataset.uitab));
  });

  function selectAiTab(name) {
    state.aiTab = name;
    document.querySelectorAll("#ui-ai-tabs [data-uitab]").forEach((button) => {
      const on = button.dataset.uitab === name;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-selected", String(on));
    });
    const agentPanel = $("ui-panel-agent");
    const scriptPanel = $("ui-panel-script");
    if (agentPanel) agentPanel.hidden = name !== "agent";
    if (scriptPanel) scriptPanel.hidden = name !== "script";
    if (name === "agent") renderAgent();
  }

  function renderAgent() {
    const pre = $("ui-api-reference");
    if (pre) pre.textContent = agent.describe();
    renderLog();
  }

  function renderLog() {
    const list = $("ui-log-list");
    if (!list) return;
    if (!agent.entries.length) {
      list.innerHTML =
        '<div class="log-empty">No commands yet. Add a node here, or run uiAgent.add({…}) in the console.</div>';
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

  $("ui-btn-copy-api").addEventListener("click", () => copyText(agent.describe(), "The API description"));
  $("ui-btn-copy-starter").addEventListener("click", () => copyText(agent.starterScript(), "The starter script"));
  $("ui-btn-clear-log").addEventListener("click", () => {
    agent.entries.length = 0;
    renderLog();
    toast("Log cleared.");
  });

  $("ui-script-run").addEventListener("click", () => {
    const raw = ($("ui-script-text").value || "").trim();
    const status = $("ui-script-status");
    if (!raw) {
      status.textContent = "Paste a script first: { \"commands\": [ … ] }.";
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      status.textContent = "That is not JSON. A script is { \"commands\": [ … ] }.";
      return;
    }
    let commands;
    try {
      commands = normalizeUiScript(parsed);
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    try {
      const outcome = store.change((draft) => applyUiScript(draft, commands), { script: true });
      const okCount = outcome.results.length;
      const errorCount = outcome.errors.length;
      if (errorCount) {
        status.textContent = `Ran ${okCount} of ${commands.length} commands. First skipped: ${outcome.errors[0].message}`;
        agent.record("script", false, `${okCount} ran, ${errorCount} skipped`, outcome.errors[0].message);
      } else {
        status.textContent = `Ran ${okCount} commands. Undo puts the whole script away.`;
        agent.record("script", true, `${okCount} commands`);
      }
      renderLog();
      renderScreens();
    } catch (error) {
      status.textContent = error.message || "That script failed.";
    }
  });

  /* ------------------------------------------------------------ repaint */

  // The page is saved once, by the studio's autosave, whichever mode changed it.
  store.on((event) => {
    if (event && event.hint && event.hint.live) {
      // A drag or live typing: repaint only, the save waits for the commit.
      if (!root.hidden) renderScreens();
      return;
    }
    if (!root.hidden) renderScreens();
    if (openSheetId === "sheet-ui-menu") renderMenu();
  });

  /* ---------------------------------------------------------- keyboard */

  window.addEventListener("keydown", (event) => {
    if (document.body.dataset.mode !== "builder") return;
    if (document.body.classList.contains("presentation-open")) return;
    if (document.body.classList.contains("start-open")) return;
    const active = document.activeElement;
    const tag = active ? active.tagName : "";
    if (/input|textarea|select/i.test(tag) || (active && active.isContentEditable)) return;
    const meta = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (meta && key === "z") {
      event.preventDefault();
      if (event.shiftKey) store.redo();
      else store.undo();
      renderScreens();
      return;
    }
    if (meta && key === "s") {
      event.preventDefault();
      saveUiFile();
      return;
    }
    if (meta) return;
    const arrows = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const delta = arrows[event.key];
    const sheetOpen = Boolean(openSheetId || document.querySelector(".sheet.open"));
    if (delta && selectedNodeId && !sheetOpen) {
      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      nudgeSelected(delta[0] * step, delta[1] * step);
      return;
    }
    if ((key === "backspace" || key === "delete") && selectedNodeId) {
      event.preventDefault();
      deleteSelected();
      return;
    }
    if (key === "escape" && openSheetId) closeSheet();
  });

  /* ------------------------------------------------------------- init */

  buildDock();
  syncChrome();

  if (sync) {
    sync.onSelectionsChanged(() => {
      if (!root.hidden) renderScreens();
    });
  }

  return {
    store,
    agent,
    show() {
      root.hidden = false;
      renderScreens();
    },
    hide() {
      root.hidden = true;
      if (sync) sync.setSelection(null);
      closeSheet();
    },
    refresh() {
      if (!root.hidden) renderScreens();
    },
    getPaintVisible() {
      return state.paintVisible !== false;
    },
    setPaintVisible,
    togglePaintVisible,
    get openSheetId() {
      return openSheetId;
    },
  };
}
