// Paint — Presentation mode.
//
// A view-only, full-screen viewer over the studio. The page canvas is fitted in
// the centre with the painted layers and the chosen visible UI screen composited
// on it; navigating screens never changes the document, the active screen or the
// undo stack.

import { ensureImages, renderDocument } from "./renderer.js";
import { drawUiPageOnCanvas } from "./ui-underlay.js";
import { paintDocFor } from "./page.js";
import { layoutScreen } from "./ui-model.js";
import { modalFocusables } from "./ui-focus.js";

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;
const SWIPE_MIN = 40;
const SWIPE_RATIO = 1.2;

export function initPresentation({ store, onUserViewport = null }) {
  const root = document.getElementById("presentation");
  const stage = document.getElementById("presentation-stage");
  const canvas = document.getElementById("presentation-canvas");
  const nameEl = document.getElementById("presentation-screen-name");
  const counterEl = document.getElementById("presentation-counter");
  const pill = document.getElementById("presentation-pill");
  const backButton = document.getElementById("presentation-back");
  const prevButton = document.getElementById("presentation-prev");
  const nextButton = document.getElementById("presentation-next");
  const closeButton = document.getElementById("presentation-close");
  const linkTargets = document.getElementById("presentation-link-targets");
  const linkHint = document.getElementById("presentation-link-hint");
  const zoomFitButton = document.getElementById("presentation-zoom-fit");
  const zoomActualButton = document.getElementById("presentation-zoom-actual");
  const zoomDoubleButton = document.getElementById("presentation-zoom-double");

  if (!root || !stage || !canvas) {
    return {
      open() {},
      close() {},
      refresh() {},
      next() {
        return false;
      },
      prev() {
        return false;
      },
      back() {
        return false;
      },
      setLocked() {},
      isLocked: () => false,
      isOpen: () => false,
      getIndex: () => 0,
      getScreenId: () => null,
    };
  }

  let shown = false;
  let index = 0;
  let swipe = null;
  let resizeFrame = 0;
  let lastFocus = null;
  let zoomMode = "fit";
  let zoomLevel = 1;
  let pinch = null;
  let locked = false;
  const linkHistory = [];
  const pointers = new Map();
  let linkTargetCache = [];
  let hoveredLinkNodeId = "";
  let hoveredLinkScreenId = "";
  let linkHintScreenId = "";
  // The person moved this viewer themselves (a swipe, a zoom, a tap on a link
  // or the pill): a live room uses this to stop following their viewport.
  const notifyUserViewport = typeof onUserViewport === "function" ? onUserViewport : () => {};

  const visibleScreens = () =>
    Array.isArray(store.doc.screens) ? store.doc.screens.filter((screen) => screen.visible !== false) : [];

  function currentScreens() {
    const screens = visibleScreens();
    if (index < 0) index = 0;
    if (index >= screens.length) index = Math.max(0, screens.length - 1);
    return screens;
  }

  function currentPaintDoc() {
    const screens = currentScreens();
    const screen = screens[index] || null;
    return screen ? paintDocFor(store.doc, screen.id) : store.doc;
  }

  function fitScale(paintDoc) {
    const stageRect = stage.getBoundingClientRect();
    const availW = Math.max(32, stageRect.width - 24);
    const availH = Math.max(32, stageRect.height - 20);
    return Math.min(availW / paintDoc.canvas.width, availH / paintDoc.canvas.height);
  }

  function viewScale(paintDoc) {
    if (zoomMode === "actual") return 1;
    if (zoomMode === "double") return 2;
    if (zoomMode === "custom") return zoomLevel;
    return fitScale(paintDoc);
  }

  function zoomBounds(paintDoc) {
    const fit = fitScale(paintDoc);
    return { low: Math.min(MIN_ZOOM, fit), high: Math.max(MAX_ZOOM, fit * 4) };
  }

  function zoomButtons() {
    const setPressed = (button, on) => {
      if (!button) return;
      button.classList.toggle("is-on", on);
      button.setAttribute("aria-pressed", String(on));
    };
    setPressed(zoomFitButton, zoomMode === "fit");
    setPressed(zoomActualButton, zoomMode === "actual");
    setPressed(zoomDoubleButton, zoomMode === "double");
  }

  function setZoomMode(mode) {
    zoomMode = mode === "actual" || mode === "double" ? mode : "fit";
    if (shown) render();
    notifyUserViewport();
    return true;
  }

  function zoomBy(factor) {
    if (!shown) return false;
    const paintDoc = currentPaintDoc();
    const current = viewScale(paintDoc);
    const bounds = zoomBounds(paintDoc);
    const next = clamp(current * factor, bounds.low, bounds.high);
    if (Math.abs(next - current) < 0.0001) return false;
    zoomMode = "custom";
    zoomLevel = next;
    render();
    notifyUserViewport();
    return true;
  }

  function setLocked(value) {
    locked = value === true;
    if (closeButton) closeButton.hidden = locked;
    if (locked && closeButton === document.activeElement) {
      const fallback = zoomFitButton || backButton || prevButton || nextButton;
      if (fallback) fallback.focus({ preventScroll: true });
    }
  }

  function backTarget() {
    const screens = currentScreens();
    const currentId = screens[index] ? screens[index].id : null;
    for (let i = linkHistory.length - 1; i >= 0; i -= 1) {
      const id = linkHistory[i];
      if (!id || id === currentId) continue;
      const targetIndex = screens.findIndex((screen) => screen.id === id);
      if (targetIndex >= 0) return { index: targetIndex, stackIndex: i };
    }
    return null;
  }

  function goBack() {
    if (!shown) return false;
    const target = backTarget();
    if (!target) {
      const hadEntries = linkHistory.length > 0;
      linkHistory.length = 0;
      if (hadEntries) render();
      return false;
    }
    linkHistory.length = target.stackIndex;
    index = target.index;
    render();
    notifyUserViewport();
    return true;
  }

  function editingField(target) {
    const nodes = [];
    if (target instanceof HTMLElement) nodes.push(target);
    if (document.activeElement instanceof HTMLElement) nodes.push(document.activeElement);
    return nodes.some(
      (node) =>
        node.isContentEditable ||
        (typeof node.matches === "function" && node.matches("input, textarea, select")),
    );
  }

  function linkedTargetsFor(screen, paintDoc) {
    const layout = layoutScreen(paintDoc, screen);
    const targets = [];
    const visit = (nodes) => {
      if (!Array.isArray(nodes)) return;
      for (const node of nodes) {
        if (!node || node.visible === false) continue;
        if ((node.type === "frame" || node.type === "button") && node.linkScreenId) {
          const box = layout.get(node.id);
          if (box && box.w > 0 && box.h > 0) targets.push({ node, box });
        }
        if (Array.isArray(node.children)) visit(node.children);
      }
    };
    visit(screen.nodes || []);
    return targets;
  }

  function followLinkNode(screen, node) {
    if (!node || !node.linkScreenId) return false;
    const screens = currentScreens();
    const current = screens[index];
    if (!screen || !current || screen.id !== current.id) return false;
    const targetIndex = screens.findIndex((item) => item.id === node.linkScreenId && item.visible !== false);
    if (targetIndex < 0) return false;
    if (targetIndex !== index) {
      if (current.id) linkHistory.push(current.id);
      index = targetIndex;
      render();
      notifyUserViewport();
    }
    return true;
  }

  function linkTargetGeometry(screen, paintDoc, box, canvasRect, stageRect) {
    const screenScale = Math.min(paintDoc.canvas.width / screen.width, paintDoc.canvas.height / screen.height);
    if (
      !(screenScale > 0) ||
      !(canvasRect.width > 0) ||
      !(canvasRect.height > 0) ||
      !(stageRect.width > 0) ||
      !(stageRect.height > 0)
    ) {
      return null;
    }
    const ox = (paintDoc.canvas.width - screen.width * screenScale) / 2;
    const oy = (paintDoc.canvas.height - screen.height * screenScale) / 2;
    const xRatio = canvasRect.width / paintDoc.canvas.width;
    const yRatio = canvasRect.height / paintDoc.canvas.height;
    const width = box.w * screenScale * xRatio;
    const height = box.h * screenScale * yRatio;
    if (!(width > 0) || !(height > 0)) return null;
    return {
      left: canvasRect.left - stageRect.left + (ox + box.x * screenScale) * xRatio,
      top: canvasRect.top - stageRect.top + (oy + box.y * screenScale) * yRatio,
      width,
      height,
    };
  }

  function hideLinkHint() {
    if (!linkHint) return;
    linkHint.hidden = true;
    if (linkHint.textContent) linkHint.textContent = "";
  }

  function showLinkHint(text, geometry) {
    if (!linkHint) return;
    if (linkHint.textContent !== text) linkHint.textContent = text;
    linkHint.hidden = false;
    const stageRect = stage.getBoundingClientRect();
    const rect = linkHint.getBoundingClientRect();
    const margin = 6;
    const maxLeft = Math.max(margin, stageRect.width - rect.width - margin);
    const maxTop = Math.max(margin, stageRect.height - rect.height - margin);
    let left = clamp(geometry.left + geometry.width / 2 - rect.width / 2, margin, maxLeft);
    let top = geometry.top - rect.height - margin;
    if (top < margin) top = geometry.top + geometry.height + margin;
    top = clamp(top, margin, maxTop);
    linkHint.style.left = `${left}px`;
    linkHint.style.top = `${top}px`;
  }

  function updateLinkHint() {
    if (!linkHint) return;
    if (!shown) {
      hideLinkHint();
      return;
    }
    const screens = currentScreens();
    const screen = screens[index] || null;
    if (!screen) {
      hideLinkHint();
      return;
    }
    const active = document.activeElement;
    let entry = null;
    if (
      active instanceof HTMLElement &&
      linkTargets &&
      linkTargets.contains(active) &&
      active.classList.contains("presentation-link-target")
    ) {
      const nodeId = active.dataset.nodeId || "";
      entry = linkTargetCache.find((item) => item.node.id === nodeId) || null;
    } else if (hoveredLinkNodeId && hoveredLinkScreenId === screen.id) {
      entry = linkTargetCache.find((item) => item.node.id === hoveredLinkNodeId) || null;
    }
    if (!entry) {
      hideLinkHint();
      return;
    }
    const target = (store.doc.screens || []).find((item) => item.id === entry.node.linkScreenId) || null;
    if (!target) {
      hideLinkHint();
      return;
    }
    showLinkHint(target.visible === false ? "Hidden" : target.name || "Screen", entry.geometry);
  }

  function clearHoveredLink() {
    if (!hoveredLinkNodeId && !hoveredLinkScreenId) return;
    hoveredLinkNodeId = "";
    hoveredLinkScreenId = "";
    updateLinkHint();
  }

  function updateHoverLink(clientX, clientY) {
    if (!shown) return;
    const screens = currentScreens();
    const screen = screens[index] || null;
    if (!screen) {
      clearHoveredLink();
      return;
    }
    const stageRect = stage.getBoundingClientRect();
    const x = clientX - stageRect.left;
    const y = clientY - stageRect.top;
    if (x < 0 || y < 0 || x > stageRect.width || y > stageRect.height) {
      clearHoveredLink();
      return;
    }
    for (let i = linkTargetCache.length - 1; i >= 0; i -= 1) {
      const entry = linkTargetCache[i];
      const geometry = entry.geometry;
      if (x >= geometry.left && x <= geometry.left + geometry.width && y >= geometry.top && y <= geometry.top + geometry.height) {
        if (hoveredLinkNodeId === entry.node.id && hoveredLinkScreenId === screen.id) return;
        hoveredLinkNodeId = entry.node.id;
        hoveredLinkScreenId = screen.id;
        updateLinkHint();
        return;
      }
    }
    clearHoveredLink();
  }

  function renderLinkTargets(screen, paintDoc, focusedLinkId) {
    if (!linkTargets) return;
    linkTargets.replaceChildren();
    linkTargetCache = [];
    const screenId = screen ? screen.id : "";
    if (screenId !== linkHintScreenId) {
      hoveredLinkNodeId = "";
      hoveredLinkScreenId = "";
      linkHintScreenId = screenId;
    }
    if (!screen) {
      hideLinkHint();
      if (focusedLinkId && closeButton && document.activeElement !== closeButton) {
        closeButton.focus({ preventScroll: true });
      }
      return;
    }
    const targets = linkedTargetsFor(screen, paintDoc);
    const canvasRect = canvas.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    let restore = null;
    for (const { node, box } of targets) {
      const geometry = linkTargetGeometry(screen, paintDoc, box, canvasRect, stageRect);
      if (!geometry) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "presentation-link-target";
      button.dataset.nodeId = node.id;
      button.dataset.screenId = screen.id;
      button.dataset.linkScreenId = node.linkScreenId;
      const target = (store.doc.screens || []).find((item) => item.id === node.linkScreenId);
      const name = node.name || (node.type === "button" ? "Button" : "Frame");
      button.setAttribute(
        "aria-label",
        `Open ${name} link${target ? ` to ${target.name || "Screen"}` : ""}`,
      );
      button.style.left = `${geometry.left}px`;
      button.style.top = `${geometry.top}px`;
      button.style.width = `${geometry.width}px`;
      button.style.height = `${geometry.height}px`;
      button.addEventListener("click", () => followLinkNode(screen, node));
      linkTargets.append(button);
      linkTargetCache.push({ node, geometry });
      if (node.id === focusedLinkId) restore = button;
    }
    if (focusedLinkId) {
      const fallback = restore || linkTargets.querySelector(".presentation-link-target") || closeButton;
      if (fallback && document.activeElement !== fallback) fallback.focus({ preventScroll: true });
    }
    updateLinkHint();
  }

  function refreshImages(doc) {
    ensureImages(doc)
      .then(() => {
        for (const page of doc.paintPages || []) ensureImages({ ...doc, images: page.images || [] }).catch(() => {});
        if (shown && store.doc === doc) render();
      })
      .catch(() => {});
  }

  function render() {
    if (!shown) return;
    const active = document.activeElement;
    const focusedLinkId =
      linkTargets && active instanceof HTMLElement && linkTargets.contains(active)
        ? active.dataset.nodeId || ""
        : "";
    const doc = store.doc;
    const screens = currentScreens();
    const screen = screens[index] || null;
    const paintDoc = screen ? paintDocFor(doc, screen.id) : doc;

    if (nameEl) nameEl.textContent = screen ? screen.name || "Screen" : doc.name || "Untitled";
    if (counterEl) counterEl.textContent = screens.length ? `${index + 1} of ${screens.length}` : "";
    if (pill) pill.hidden = screens.length === 0;
    zoomButtons();
    if (backButton) backButton.disabled = !backTarget();
    if (prevButton) prevButton.disabled = index <= 0 || screens.length === 0;
    if (nextButton) nextButton.disabled = index >= screens.length - 1 || screens.length === 0;

    const scale = viewScale(paintDoc);
    const cssWidth = Math.max(1, paintDoc.canvas.width * scale);
    const cssHeight = Math.max(1, paintDoc.canvas.height * scale);
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const maxDim = Math.max(paintDoc.canvas.width, paintDoc.canvas.height);
    const pixelScale = Math.max(0.02, Math.min(2400 / maxDim, scale * dpr));
    canvas.width = Math.max(1, Math.round(paintDoc.canvas.width * pixelScale));
    canvas.height = Math.max(1, Math.round(paintDoc.canvas.height * pixelScale));

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const drawScale = canvas.width / paintDoc.canvas.width;
    renderDocument(paintDoc, ctx, { s: drawScale, ox: 0, oy: 0 });
    if (screen) {
      ctx.save();
      ctx.setTransform(drawScale, 0, 0, drawScale, 0, 0);
      drawUiPageOnCanvas(ctx, paintDoc, { screenId: screen.id, paintImages: true });
      ctx.restore();
    }
    renderLinkTargets(screen, paintDoc, focusedLinkId);
  }

  function linkTargetAt(screen, paintDoc, clientX, clientY) {
    if (!canvas) return null;
    const stageRect = stage.getBoundingClientRect();
    if (clientX < stageRect.left || clientX > stageRect.right || clientY < stageRect.top || clientY > stageRect.bottom) {
      return null;
    }
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
    const canvasX = ((clientX - rect.left) / rect.width) * paintDoc.canvas.width;
    const canvasY = ((clientY - rect.top) / rect.height) * paintDoc.canvas.height;
    const screenScale = Math.min(paintDoc.canvas.width / screen.width, paintDoc.canvas.height / screen.height);
    if (!(screenScale > 0)) return null;
    const ox = (paintDoc.canvas.width - screen.width * screenScale) / 2;
    const oy = (paintDoc.canvas.height - screen.height * screenScale) / 2;
    const sx = (canvasX - ox) / screenScale;
    const sy = (canvasY - oy) / screenScale;
    if (sx < 0 || sy < 0 || sx > screen.width || sy > screen.height) return null;
    const layout = layoutScreen(paintDoc, screen);
    const visit = (nodes) => {
      if (!Array.isArray(nodes)) return null;
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const node = nodes[i];
        if (!node || node.visible === false) continue;
        if (Array.isArray(node.children)) {
          const child = visit(node.children);
          if (child) return child;
        }
        if (node.type !== "frame" && node.type !== "button") continue;
        if (!node.linkScreenId) continue;
        const box = layout.get(node.id);
        if (!box) continue;
        if (sx >= box.x && sx <= box.x + box.w && sy >= box.y && sy <= box.y + box.h) return node;
      }
      return null;
    };
    return visit(screen.nodes || []);
  }

  function followLinkAt(clientX, clientY) {
    const screens = currentScreens();
    const screen = screens[index];
    if (!screen) return false;
    const paintDoc = paintDocFor(store.doc, screen.id);
    const linked = linkTargetAt(screen, paintDoc, clientX, clientY);
    if (!linked) return false;
    return followLinkNode(screen, linked);
  }

  function step(delta) {
    if (!shown) return false;
    const screens = currentScreens();
    if (!screens.length) return false;
    const nextIndex = clamp(index + delta, 0, screens.length - 1);
    if (nextIndex === index) return false;
    linkHistory.length = 0;
    index = nextIndex;
    render();
    notifyUserViewport();
    return true;
  }

  /**
   * Following a painter: show the screen they are on. Only visible screens are
   * candidates (a hidden or missing screen is ignored, as with links), and a
   * move here is never a person's move, so it does not end the following.
   */
  function applyFollowScreen(screenId) {
    if (!shown || !screenId) return false;
    const screens = currentScreens();
    const target = screens.findIndex((screen) => screen.id === screenId);
    if (target < 0 || target === index) return false;
    index = target;
    render();
    return true;
  }

  function open() {
    if (!root) return;
    linkHistory.length = 0;
    zoomMode = "fit";
    zoomLevel = 1;
    pinch = null;
    pointers.clear();
    hoveredLinkNodeId = "";
    hoveredLinkScreenId = "";
    linkHintScreenId = "";
    hideLinkHint();
    const screens = visibleScreens();
    const found = screens.findIndex((screen) => screen.id === store.activeScreenId);
    index = found >= 0 ? found : 0;
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    shown = true;
    swipe = null;
    root.hidden = false;
    root.setAttribute("aria-hidden", "false");
    document.body.classList.add("presentation-open");
    render();
    refreshImages(store.doc);
    notifyUserViewport();
    requestAnimationFrame(() => {
      const target = locked ? zoomFitButton || backButton || prevButton || nextButton : closeButton;
      target?.focus({ preventScroll: true });
    });
  }

  function close(force = false) {
    if (!shown || (locked && !force)) return;
    shown = false;
    linkHistory.length = 0;
    locked = false;
    if (closeButton) closeButton.hidden = false;
    zoomMode = "fit";
    zoomLevel = 1;
    pinch = null;
    pointers.clear();
    hoveredLinkNodeId = "";
    hoveredLinkScreenId = "";
    linkHintScreenId = "";
    hideLinkHint();
    swipe = null;
    root.hidden = true;
    root.setAttribute("aria-hidden", "true");
    document.body.classList.remove("presentation-open");
    notifyUserViewport();
    const restore = lastFocus;
    lastFocus = null;
    if (restore && document.contains(restore) && typeof restore.focus === "function" && !restore.disabled) {
      restore.focus({ preventScroll: true });
    }
  }

  function refresh() {
    if (shown) render();
  }

  function onKeyDown(event) {
    if (!shown) return;
    if (event.key === "Tab") {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const items = modalFocusables(root);
      event.preventDefault();
      if (!items.length) return;
      const current = items.indexOf(document.activeElement);
      const step = event.shiftKey ? -1 : 1;
      const next = current < 0 ? (event.shiftKey ? items.length - 1 : 0) : (current + step + items.length) % items.length;
      items[next].focus({ preventScroll: true });
      return;
    }
    if (
      (event.key === "Enter" || event.key === " " || event.key === "Spacebar") &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        linkTargets &&
        linkTargets.contains(active) &&
        active.classList.contains("presentation-link-target")
      ) {
        event.preventDefault();
        active.click();
        return;
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (!locked) close();
      return;
    }
    if (event.key === "Backspace") {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (editingField(event.target)) return;
      event.preventDefault();
      goBack();
      return;
    }
    if (event.key === "+" || event.key === "-" || (event.key === "=" && event.shiftKey)) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (editingField(event.target)) return;
      event.preventDefault();
      zoomBy(event.key === "-" ? 0.8 : 1.25);
      return;
    }
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      step(1);
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      step(-1);
    }
  }

  function pointerDistance(first, second) {
    return Math.hypot(first.x - second.x, first.y - second.y);
  }

  function onPointerDown(event) {
    if (!shown) return;
    if (event.target && typeof event.target.closest === "function" && event.target.closest("button")) return;
    if (event.pointerType === "touch") clearHoveredLink();
    const inStage = Boolean(stage && event.target instanceof Node && stage.contains(event.target));
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 1) {
      swipe = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, inStage };
      pinch = null;
      return;
    }
    if (pointers.size === 2) {
      const [first, second] = [...pointers.values()];
      const paintDoc = currentPaintDoc();
      const bounds = zoomBounds(paintDoc);
      const startScale = viewScale(paintDoc);
      pinch = {
        startDistance: Math.max(1, pointerDistance(first, second)),
        startScale,
        lastScale: startScale,
        low: bounds.low,
        high: bounds.high,
      };
      swipe = null;
    }
  }

  function onPointerMove(event) {
    if (event.pointerType !== "touch" && pointers.size === 0) {
      updateHoverLink(event.clientX, event.clientY);
    }
    const point = pointers.get(event.pointerId);
    if (!point) return;
    point.x = event.clientX;
    point.y = event.clientY;
    if (!pinch || pointers.size < 2) return;
    const [first, second] = [...pointers.values()];
    const distance = pointerDistance(first, second);
    if (!(pinch.startDistance > 0) || !(distance > 0)) return;
    const next = clamp(pinch.startScale * (distance / pinch.startDistance), pinch.low, pinch.high);
    if (Math.abs(next - pinch.lastScale) < 0.0001) return;
    pinch.lastScale = next;
    zoomMode = "custom";
    zoomLevel = next;
    render();
  }

  function onPointerUp(event) {
    if (!pointers.has(event.pointerId)) return;
    const wasPinching = Boolean(pinch);
    const pinchChanged = wasPinching && pinch && pinch.lastScale !== pinch.startScale;
    pointers.delete(event.pointerId);
    if (wasPinching) {
      if (pointers.size < 2) {
        pinch = null;
        swipe = null;
      }
      if (pinchChanged) notifyUserViewport();
      return;
    }
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    const startedInStage = swipe.inStage;
    swipe = null;
    if (!shown) return;
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
      followLinkAt(event.clientX, event.clientY);
      return;
    }
    if (Math.abs(dx) >= SWIPE_MIN && Math.abs(dx) > Math.abs(dy) * SWIPE_RATIO) {
      step(dx < 0 ? 1 : -1);
      return;
    }
    if (startedInStage && dy >= SWIPE_MIN && dy > Math.abs(dx) * SWIPE_RATIO) {
      close();
    }
  }

  function onPointerCancel(event) {
    pointers.delete(event.pointerId);
    if (pinch) {
      pinch = null;
      swipe = null;
      return;
    }
    if (swipe && swipe.pointerId === event.pointerId) swipe = null;
  }

  function onResize() {
    if (!shown) return;
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      if (shown) render();
    });
  }

  root.hidden = true;
  root.setAttribute("aria-hidden", "true");
  root.addEventListener("pointerdown", onPointerDown);
  root.addEventListener("pointerup", onPointerUp);
  root.addEventListener("pointercancel", onPointerCancel);
  root.addEventListener("pointerleave", clearHoveredLink);
  stage.addEventListener("pointerleave", clearHoveredLink);
  root.addEventListener("focusin", updateLinkHint);
  root.addEventListener("focusout", () => {
    setTimeout(updateLinkHint, 0);
  });
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerCancel);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", onResize);
  closeButton?.addEventListener("click", () => close());
  backButton?.addEventListener("click", () => goBack());
  prevButton?.addEventListener("click", () => step(-1));
  nextButton?.addEventListener("click", () => step(1));
  zoomFitButton?.addEventListener("click", () => setZoomMode("fit"));
  zoomActualButton?.addEventListener("click", () => setZoomMode("actual"));
  zoomDoubleButton?.addEventListener("click", () => setZoomMode("double"));
  store.on(() => {
    if (!shown) return;
    render();
    refreshImages(store.doc);
  });

  return {
    open,
    close: () => close(true),
    refresh,
    next: () => step(1),
    prev: () => step(-1),
    back: () => goBack(),
    applyFollowScreen,
    setLocked,
    isLocked: () => locked,
    isOpen: () => shown,
    getIndex: () => index,
    getScreenId: () => {
      const screens = currentScreens();
      return screens[index] ? screens[index].id : null;
    },
  };
}
