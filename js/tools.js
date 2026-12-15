// Paint — the hand.
//
// Pointer events in, strokes out. One finger or the Apple Pencil draws; two
// fingers pan and zoom, and a palm that lands while the pencil is down is
// ignored. The stroke under the finger is replayed through the same renderer as
// the paper, inside its own layer, so a translucent brush and the eraser look
// right before it is lifted.

import { newSeed, nextZ, uid } from "./document.js";
import { renderDocument } from "./renderer.js";

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round2 = (value) => Math.round(value * 100) / 100;

/** Where a point lands when a drawing is mirrored across one or both axes. */
export function mirrorPoint(point, mode, width, height) {
  if (mode === "vertical") return { x: width - point.x, y: point.y, p: point.p };
  if (mode === "horizontal") return { x: point.x, y: height - point.y, p: point.p };
  if (mode === "both") return { x: width - point.x, y: height - point.y, p: point.p };
  return { x: point.x, y: point.y, p: point.p };
}

export class PaintView {
  constructor({ main, overlay, stage, store, onViewChange }) {
    this.main = main;
    this.overlay = overlay;
    this.stage = stage;
    this.store = store;
    this.onViewChange = onViewChange || (() => {});

    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    this.cssWidth = 1;
    this.cssHeight = 1;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;

    this.style = { tool: "pen", color: "#1b1a18", size: 8, opacity: 1, pressure: 1 };
    this.guides = { grid: "off", thirds: false, center: false, symmetry: "none" };

    this.stroke = null;
    this.twinStrokes = [];
    this.mirrorModes = [];
    this.docWidth = 1;
    this.docHeight = 1;
    this.strokePointerId = null;
    this.strokeType = null;
    this.smoothed = { x: 0, y: 0, p: 0.65 };
    this.pointers = new Map();
    this.gesture = null;

    this.frame = 0;
    this.ready = false;
    this.autoFit = true;

    this.bindPointer();
    this.bindWheel();
    this.observe();
  }

  /* ------------------------------------------------------------- measuring */

  observe() {
    if (typeof ResizeObserver === "function") {
      this.observer = new ResizeObserver(() => this.resize());
      this.observer.observe(this.stage);
    } else {
      window.addEventListener("resize", () => this.resize());
    }
    this.resize();
  }

  resize() {
    const rect = this.stage.getBoundingClientRect();
    this.cssWidth = Math.max(1, rect.width);
    this.cssHeight = Math.max(1, rect.height);
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    const width = Math.round(this.cssWidth * this.dpr);
    const height = Math.round(this.cssHeight * this.dpr);
    for (const canvas of [this.main, this.overlay]) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    }
    if (!this.ready) {
      this.ready = true;
      this.fit();
    } else if (this.autoFit) {
      // The first measure can be 0 while a browser lays the page out; the
      // real size arrives here, and the paper must be fitted again.
      this.fit();
    } else {
      this.render();
    }
  }

  viewTransform() {
    return { s: this.dpr * this.zoom, ox: this.dpr * this.panX, oy: this.dpr * this.panY };
  }

  /* ------------------------------------------------------------ view state */

  fit() {
    const doc = this.store.doc;
    this.autoFit = true;
    const padding = 18;
    const zoom = Math.min(
      (this.cssWidth - padding * 2) / doc.canvas.width,
      (this.cssHeight - padding * 2) / doc.canvas.height,
    );
    this.zoom = clamp(zoom, 0.02, 12);
    this.panX = (this.cssWidth - doc.canvas.width * this.zoom) / 2;
    this.panY = (this.cssHeight - doc.canvas.height * this.zoom) / 2;
    this.render();
    this.onViewChange({ zoom: this.zoom });
  }

  zoomAt(cssX, cssY, factor) {
    const zoom = clamp(this.zoom * factor, 0.03, 12);
    const docX = (cssX - this.panX) / this.zoom;
    const docY = (cssY - this.panY) / this.zoom;
    this.autoFit = false;
    this.zoom = zoom;
    this.panX = cssX - docX * zoom;
    this.panY = cssY - docY * zoom;
    this.render();
    this.onViewChange({ zoom: this.zoom });
  }

  /* --------------------------------------------------------------- drawing */

  render() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }

  /** What the store, the image loader and the UI ask for. */
  requestRender() {
    this.render();
  }

  paint() {
    const doc = this.store.doc;
    // The stroke under the finger is replayed inside its own layer, so an
    // eraser takes away only that layer and a translucent brush looks right.
    const extra = this.stroke ? [this.stroke, ...this.twinStrokes] : [];
    renderDocument(doc, this.main.getContext("2d"), this.viewTransform(), {
      stage: true,
      extra,
    });
    this.clearOverlay();
    this.drawGuides();
  }

  clearOverlay() {
    const ctx = this.overlay.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
  }

  drawPreview() {
    this.render();
  }

  drawGuides() {
    const { grid, thirds, center, symmetry } = this.guides;
    const hasSymmetry = symmetry !== "none";
    if (grid === "off" && !thirds && !center && !hasSymmetry) return;

    const doc = this.store.doc;
    const ctx = this.overlay.getContext("2d");
    const view = this.viewTransform();
    const width = doc.canvas.width;
    const height = doc.canvas.height;

    ctx.save();
    ctx.setTransform(view.s, 0, 0, view.s, view.ox, view.oy);
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    ctx.lineWidth = 1 / view.s;

    if (grid !== "off") {
      const step = Math.min(width, height) / (grid === "fine" ? 20 : 10);
      ctx.strokeStyle = "rgba(20, 20, 20, 0.12)";
      ctx.beginPath();
      for (let x = step; x < width; x += step) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
      for (let y = step; y < height; y += step) {
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = "rgba(243, 180, 85, 0.55)";
    ctx.lineWidth = 1.2 / view.s;
    if (thirds) {
      ctx.beginPath();
      for (const x of [width / 3, (width * 2) / 3]) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
      for (const y of [height / 3, (height * 2) / 3]) {
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();
    }
    if (center) {
      ctx.beginPath();
      ctx.moveTo(width / 2, 0);
      ctx.lineTo(width / 2, height);
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();
    }

    if (hasSymmetry) {
      ctx.strokeStyle = "rgba(169, 182, 255, 0.7)";
      ctx.lineWidth = 1.4 / view.s;
      ctx.beginPath();
      if (symmetry === "vertical" || symmetry === "both") {
        ctx.moveTo(width / 2, 0);
        ctx.lineTo(width / 2, height);
      }
      if (symmetry === "horizontal" || symmetry === "both") {
        ctx.moveTo(0, height / 2);
        ctx.lineTo(width, height / 2);
      }
      ctx.stroke();
    }

    ctx.restore();
  }

  /* --------------------------------------------------------------- pointer */

  bindPointer() {
    const target = this.overlay;
    target.addEventListener("pointerdown", (event) => this.onPointerDown(event));
    target.addEventListener("pointermove", (event) => this.onPointerMove(event));
    target.addEventListener("pointerup", (event) => this.onPointerUp(event));
    target.addEventListener("pointercancel", (event) => this.onPointerUp(event));
    target.addEventListener("contextmenu", (event) => event.preventDefault());
    target.addEventListener("lostpointercapture", (event) => this.onPointerUp(event));
  }

  pointerPoint(event) {
    const rect = this.overlay.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  docPoint(event) {
    const point = this.pointerPoint(event);
    return {
      x: (point.x - this.panX) / this.zoom,
      y: (point.y - this.panY) / this.zoom,
    };
  }

  pressureOf(event) {
    if (event.pointerType === "pen") {
      return clamp(Number.isFinite(event.pressure) && event.pressure > 0 ? event.pressure : 0.5, 0.02, 1);
    }
    return 0.65;
  }

  onPointerDown(event) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // A palm that lands while the Pencil is drawing must not become a gesture.
    // It is not rejected by its contact size: a finger is often as wide as a
    // palm in Safari, so a size test here stops the person painting.
    if (this.stroke && this.strokeType === "pen" && event.pointerType === "touch") return;

    const point = this.pointerPoint(event);
    this.pointers.set(event.pointerId, {
      id: event.pointerId,
      x: point.x,
      y: point.y,
      type: event.pointerType,
    });

    try {
      this.overlay.setPointerCapture(event.pointerId);
    } catch (error) {
      // Capture is a nicety, not a requirement.
    }

    if (this.pointers.size >= 2) {
      if (this.stroke) this.cancelStroke();
      this.startGesture();
      return;
    }
    if (this.gesture) return;
    this.startStroke(event);
  }

  onPointerMove(event) {
    const entry = this.pointers.get(event.pointerId);
    if (entry) {
      const point = this.pointerPoint(event);
      entry.x = point.x;
      entry.y = point.y;
    }
    if (this.gesture) {
      this.updateGesture();
      return;
    }
    if (this.stroke && event.pointerId === this.strokePointerId) {
      this.extendStroke(event);
    }
  }

  onPointerUp(event) {
    if (this.stroke && event.pointerId === this.strokePointerId) {
      this.finishStroke();
    }
    this.pointers.delete(event.pointerId);
    if (this.gesture && this.pointers.size < 2) {
      this.gesture = null;
    }
  }

  startStroke(event) {
    // A rehearsal of an imported script is not a drawing to paint into.
    if (this.store.previewing) return;
    const doc = this.store.doc;
    const point = this.docPoint(event);
    if (Number.isNaN(point.x) || Number.isNaN(point.y)) return;
    const start = {
      x: clamp(point.x, 0, doc.canvas.width),
      y: clamp(point.y, 0, doc.canvas.height),
    };
    this.autoFit = false;
    const layerId = this.store.ensurePaintLayer();
    const pressure = this.pressureOf(event);
    const baseZ = nextZ(doc);
    this.docWidth = doc.canvas.width;
    this.docHeight = doc.canvas.height;
    this.mirrorModes =
      this.guides.symmetry === "both"
        ? ["vertical", "horizontal", "both"]
        : this.guides.symmetry === "none"
          ? []
          : [this.guides.symmetry];
    this.stroke = {
      id: uid("stroke"),
      layerId,
      tool: this.style.tool,
      color: this.style.color,
      width: this.style.size,
      opacity: this.style.opacity,
      pressure: this.style.pressure ?? 1,
      points: [{ x: round2(start.x), y: round2(start.y), p: round2(pressure) }],
      closed: false,
      fill: null,
      seed: newSeed(),
      author: "human",
      at: new Date().toISOString(),
      z: baseZ,
    };
    this.twinStrokes = this.mirrorModes.map((mode, index) => {
      const mirrored = mirrorPoint(
        { x: start.x, y: start.y, p: pressure },
        mode,
        this.docWidth,
        this.docHeight,
      );
      return {
        ...this.stroke,
        id: uid("stroke"),
        seed: newSeed(),
        z: baseZ + index + 1,
        points: [{ x: round2(mirrored.x), y: round2(mirrored.y), p: round2(mirrored.p) }],
      };
    });
    this.smoothed = { x: start.x, y: start.y, p: pressure };
    this.strokePointerId = event.pointerId;
    this.strokeType = event.pointerType;
    this.drawPreview();
  }

  extendStroke(event) {
    if (!this.stroke) return;
    const events =
      typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
    const batch = events.length ? events : [event];
    for (const item of batch) this.pushPoint(item);
    this.drawPreview();
  }

  pushPoint(event) {
    const doc = this.store.doc;
    const point = this.docPoint(event);
    const pressure = this.pressureOf(event);
    const easing = 0.55;

    this.smoothed.x += (clamp(point.x, 0, doc.canvas.width) - this.smoothed.x) * easing;
    this.smoothed.y += (clamp(point.y, 0, doc.canvas.height) - this.smoothed.y) * easing;
    this.smoothed.p += (pressure - this.smoothed.p) * 0.4;

    const points = this.stroke.points;
    const last = points[points.length - 1];
    const distance = Math.hypot(this.smoothed.x - last.x, this.smoothed.y - last.y);
    if (distance < Math.max(0.4, 0.9 / this.zoom)) {
      last.p = round2(this.smoothed.p);
      for (const twin of this.twinStrokes) {
        const tail = twin.points[twin.points.length - 1];
        if (tail) tail.p = last.p;
      }
      return;
    }
    const next = {
      x: round2(this.smoothed.x),
      y: round2(this.smoothed.y),
      p: round2(this.smoothed.p),
    };
    points.push(next);
    this.twinStrokes.forEach((twin, index) => {
      const mirrored = mirrorPoint(next, this.mirrorModes[index], this.docWidth, this.docHeight);
      twin.points.push({ x: round2(mirrored.x), y: round2(mirrored.y), p: round2(mirrored.p) });
    });
  }

  finishStroke() {
    const stroke = this.stroke;
    const twins = this.twinStrokes;
    this.stroke = null;
    this.twinStrokes = [];
    this.mirrorModes = [];
    this.strokePointerId = null;
    this.strokeType = null;
    this.clearOverlay();
    if (!stroke || !stroke.points.length) {
      this.render();
      return;
    }
    this.store.change((doc) => {
      doc.strokes.push(stroke);
      for (const twin of twins) {
        if (twin.points.length) doc.strokes.push(twin);
      }
    }, { layers: [stroke.layerId] });
    // Paint the main canvas now, so the stroke does not blink away for a frame.
    this.paint();
  }

  cancelStroke() {
    this.stroke = null;
    this.twinStrokes = [];
    this.mirrorModes = [];
    this.strokePointerId = null;
    this.strokeType = null;
    this.clearOverlay();
    this.render();
  }

  /* --------------------------------------------------------------- gesture */

  startGesture() {
    const pointers = [...this.pointers.values()];
    if (pointers.length < 2) return;
    this.autoFit = false;
    const [first, second] = pointers;
    this.gesture = {
      first: first.id,
      second: second.id,
      startDistance: Math.hypot(first.x - second.x, first.y - second.y) || 1,
      startMid: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
      startZoom: this.zoom,
      startPanX: this.panX,
      startPanY: this.panY,
    };
  }

  updateGesture() {
    const gesture = this.gesture;
    if (!gesture) return;
    const first = this.pointers.get(gesture.first);
    const second = this.pointers.get(gesture.second);
    if (!first || !second) return;

    const distance = Math.hypot(first.x - second.x, first.y - second.y) || 1;
    const mid = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
    const zoom = clamp(gesture.startZoom * (distance / gesture.startDistance), 0.03, 12);
    const docMidX = (gesture.startMid.x - gesture.startPanX) / gesture.startZoom;
    const docMidY = (gesture.startMid.y - gesture.startPanY) / gesture.startZoom;

    this.zoom = zoom;
    this.panX = mid.x - docMidX * zoom;
    this.panY = mid.y - docMidY * zoom;
    this.render();
    this.onViewChange({ zoom: this.zoom });
  }

  bindWheel() {
    this.overlay.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        if (event.ctrlKey || event.metaKey) {
          const point = this.pointerPoint(event);
          this.zoomAt(point.x, point.y, Math.exp(-event.deltaY * 0.01));
        } else {
          this.autoFit = false;
          this.panX -= event.deltaX;
          this.panY -= event.deltaY;
          this.render();
        }
      },
      { passive: false },
    );
  }
}
