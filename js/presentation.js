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

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export function initPresentation({ store }) {
  const root = document.getElementById("presentation");
  const stage = document.getElementById("presentation-stage");
  const canvas = document.getElementById("presentation-canvas");
  const nameEl = document.getElementById("presentation-screen-name");
  const counterEl = document.getElementById("presentation-counter");
  const pill = document.getElementById("presentation-pill");
  const prevButton = document.getElementById("presentation-prev");
  const nextButton = document.getElementById("presentation-next");
  const closeButton = document.getElementById("presentation-close");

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

  const visibleScreens = () =>
    Array.isArray(store.doc.screens) ? store.doc.screens.filter((screen) => screen.visible !== false) : [];

  function currentScreens() {
    const screens = visibleScreens();
    if (index < 0) index = 0;
    if (index >= screens.length) index = Math.max(0, screens.length - 1);
    return screens;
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
    const doc = store.doc;
    const screens = currentScreens();
    const screen = screens[index] || null;
    const paintDoc = screen ? paintDocFor(doc, screen.id) : doc;

    if (nameEl) nameEl.textContent = screen ? screen.name || "Screen" : doc.name || "Untitled";
    if (counterEl) counterEl.textContent = screens.length ? `${index + 1} of ${screens.length}` : "";
    if (pill) pill.hidden = screens.length === 0;
    if (prevButton) prevButton.disabled = index <= 0 || screens.length === 0;
    if (nextButton) nextButton.disabled = index >= screens.length - 1 || screens.length === 0;

    const stageRect = stage.getBoundingClientRect();
    const availW = Math.max(32, stageRect.width - 24);
    const availH = Math.max(32, stageRect.height - 20);
    const fit = Math.min(availW / paintDoc.canvas.width, availH / paintDoc.canvas.height);
    const cssWidth = Math.max(1, paintDoc.canvas.width * fit);
    const cssHeight = Math.max(1, paintDoc.canvas.height * fit);
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const maxDim = Math.max(paintDoc.canvas.width, paintDoc.canvas.height);
    const pixelScale = Math.max(0.02, Math.min(2400 / maxDim, fit * dpr));
    canvas.width = Math.max(1, Math.round(paintDoc.canvas.width * pixelScale));
    canvas.height = Math.max(1, Math.round(paintDoc.canvas.height * pixelScale));

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const scale = canvas.width / paintDoc.canvas.width;
    renderDocument(paintDoc, ctx, { s: scale, ox: 0, oy: 0 });
    if (screen) {
      ctx.save();
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      drawUiPageOnCanvas(ctx, paintDoc, { screenId: screen.id, paintImages: true });
      ctx.restore();
    }
  }

  function linkTargetAt(screen, paintDoc, clientX, clientY) {
    if (!canvas) return null;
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
    const targetIndex = screens.findIndex((item) => item.id === linked.linkScreenId && item.visible !== false);
    if (targetIndex < 0) return false;
    if (targetIndex !== index) {
      index = targetIndex;
      render();
    }
    return true;
  }

  function step(delta) {
    if (!shown) return false;
    const screens = currentScreens();
    if (!screens.length) return false;
    const nextIndex = clamp(index + delta, 0, screens.length - 1);
    if (nextIndex === index) return false;
    index = nextIndex;
    render();
    return true;
  }

  function open() {
    if (!root) return;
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
    requestAnimationFrame(() => closeButton?.focus({ preventScroll: true }));
  }

  function close() {
    if (!shown) return;
    shown = false;
    swipe = null;
    root.hidden = true;
    root.setAttribute("aria-hidden", "true");
    document.body.classList.remove("presentation-open");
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
    if (event.key === "Escape") {
      event.preventDefault();
      close();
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

  function onPointerDown(event) {
    if (!shown) return;
    if (event.target && typeof event.target.closest === "function" && event.target.closest("button")) return;
    swipe = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  }

  function onPointerUp(event) {
    if (!swipe || event.pointerId !== swipe.pointerId) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    swipe = null;
    if (!shown) return;
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
      followLinkAt(event.clientX, event.clientY);
      return;
    }
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      step(dx < 0 ? 1 : -1);
    }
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
  root.addEventListener("pointercancel", () => {
    swipe = null;
  });
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", () => {
    swipe = null;
  });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", onResize);
  closeButton?.addEventListener("click", close);
  prevButton?.addEventListener("click", () => step(-1));
  nextButton?.addEventListener("click", () => step(1));
  store.on(() => {
    if (!shown) return;
    render();
    refreshImages(store.doc);
  });

  return {
    open,
    close,
    refresh,
    next: () => step(1),
    prev: () => step(-1),
    isOpen: () => shown,
    getIndex: () => index,
    getScreenId: () => {
      const screens = currentScreens();
      return screens[index] ? screens[index].id : null;
    },
  };
}
