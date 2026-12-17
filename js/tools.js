// Paint — the hand.
//
// Pointer events in, strokes out. One finger or the Apple Pencil draws; two
// fingers pan and zoom, and a palm that lands while the pencil is down is
// ignored. The stroke under the finger is replayed through the same renderer as
// the paper, inside its own layer, so a translucent brush and the eraser look
// right before it is lifted.

import { newSeed, nextZ, uid } from "./document.js";
import { renderDocument } from "./renderer.js";
import { drawUiUnderlay } from "./ui-underlay.js";
import { lockedUiRects } from "./ui-model.js";
import { sampleCurve } from "./curve.js";
import { SHAPE_KINDS, sampleShape } from "./shapes.js";
import { paintDocFor, paintPageFor } from "./page.js";

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round2 = (value) => Math.round(value * 100) / 100;

function insideLocked(point, rects) {
  for (const rect of rects || []) {
    if (
      point.x >= rect.x &&
      point.x <= rect.x + rect.w &&
      point.y >= rect.y &&
      point.y <= rect.y + rect.h
    ) {
      return true;
    }
  }
  return false;
}

/** Where a point lands when a drawing is mirrored across one or both axes. */
export function mirrorPoint(point, mode, width, height) {
  if (mode === "vertical") return { x: width - point.x, y: point.y, p: point.p };
  if (mode === "horizontal") return { x: point.x, y: height - point.y, p: point.p };
  if (mode === "both") return { x: width - point.x, y: height - point.y, p: point.p };
  return { x: point.x, y: point.y, p: point.p };
}

export const RADIAL_REPEATS = [4, 6, 8];
export const RADIAL_DEFAULT_REPEATS = 6;

function radialCount(value) {
  const count = Number(value);
  return RADIAL_REPEATS.includes(count) ? count : RADIAL_DEFAULT_REPEATS;
}

/** Where a point lands when rotated around the page centre by a fraction of a turn. */
export function radialPoint(point, turns, width, height) {
  const angle = turns * Math.PI * 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cx = width / 2;
  const cy = height / 2;
  const dx = point.x - cx;
  const dy = point.y - cy;
  return {
    x: round2(cx + dx * cos - dy * sin),
    y: round2(cy + dx * sin + dy * cos),
    p: point.p,
  };
}

/** The twin transforms for a symmetry setting; the original stroke is kept once. */
export function symmetryOps(symmetry, repeats = RADIAL_DEFAULT_REPEATS) {
  if (symmetry === "both") return ["vertical", "horizontal", "both"];
  if (symmetry === "vertical" || symmetry === "horizontal") return [symmetry];
  if (symmetry === "radial") {
    const count = radialCount(repeats);
    const ops = [];
    for (let index = 1; index < count; index += 1) ops.push(`radial:${index}/${count}`);
    return ops;
  }
  return [];
}

/** Apply one symmetry transform (a mirror mode or a radial rotation) to a point. */
export function symmetryPoint(point, op, width, height) {
  if (typeof op === "string" && op.startsWith("radial:")) {
    const [index, count] = op.slice(7).split("/").map(Number);
    if (index > 0 && count > 0) return radialPoint(point, index / count, width, height);
    return { x: point.x, y: point.y, p: point.p };
  }
  return mirrorPoint(point, op, width, height);
}

export class PaintView {
  constructor({ main, overlay, stage, store, onViewChange, onCurveChange, onPickColor, onUseColor, onUserViewport }) {
    this.main = main;
    this.overlay = overlay;
    this.stage = stage;
    this.store = store;
    this.onViewChange = onViewChange || (() => {});
    this.onCurveChange = onCurveChange || (() => {});
    this.onPickColor = onPickColor || (() => {});
    this.onUseColor = onUseColor || (() => {});
    // The person moved the viewport themselves (a two-finger pan or zoom, a
    // wheel scroll): a live room uses this to stop following and to publish the
    // new view. Programmatic fits do not go through here.
    this.onUserViewport = onUserViewport || (() => {});

    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    this.cssWidth = 1;
    this.cssHeight = 1;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;

    this.style = { tool: "pen", color: "#1b1a18", size: 8, opacity: 1, pressure: 1 };
    this.guides = { grid: "off", thirds: false, center: false, symmetry: "none", repeats: RADIAL_DEFAULT_REPEATS };
    // The UI layout of the same page is drawn under the strokes; the menu can
    // hide it. Other tabs' selections are drawn read-only on top of the layout.
    this.showUiLayout = true;
    this.penOnly = false;
    this.remoteSelections = [];

    this.stroke = null;
    this.curve = null;
    this.shape = null;
    this.curveLastTap = { time: 0, x: 0, y: 0 };
    this.twinStrokes = [];
    this.symmetryOps = [];
    this.strokeLocks = [];
    this.paintScreenId = null;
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

  paintDoc() {
    return paintDocFor(this.store.doc, this.store.activeScreenId) || this.store.doc;
  }

  fit() {
    const doc = this.paintDoc();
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

  /** Fit a rect of the page (a "Paint here" node's bounds) in the stage. */
  focusRect(rect, options = {}) {
    if (!rect || !(rect.w > 0) || !(rect.h > 0)) return;
    const padding = options.padding != null ? options.padding : Math.max(24, Math.min(80, Math.min(this.cssWidth, this.cssHeight) * 0.08));
    const availW = Math.max(24, this.cssWidth - padding * 2);
    const availH = Math.max(24, this.cssHeight - padding * 2);
    const zoom = clamp(Math.min(availW / rect.w, availH / rect.h), 0.03, 12);
    this.autoFit = false;
    this.zoom = zoom;
    this.panX = (this.cssWidth - rect.w * zoom) / 2 - rect.x * zoom;
    this.panY = (this.cssHeight - rect.h * zoom) / 2 - rect.y * zoom;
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
    const doc = this.paintDoc();
    // The stroke under the finger is replayed inside its own layer, so an
    // eraser takes away only that layer and a translucent brush looks right.
    const extra = this.stroke ? [this.stroke, ...this.twinStrokes] : [];
    if (this.curve) extra.push(...this.curvePreviewStrokes());
    if (this.shape) extra.push(...this.shapePreviewStrokes());
    renderDocument(doc, this.main.getContext("2d"), this.viewTransform(), {
      stage: true,
      extra,
      underlay: this.showUiLayout
        ? (ctx, page) =>
            drawUiUnderlay(ctx, page, this.store.activeScreenId, { selections: this.remoteSelections })
        : null,
    });
    this.clearOverlay();
    this.drawGuides();
    this.drawCurveDraft();
    // Comment pins are overlays: drawn last, never part of the painting.
    if (this.commentsApi) this.commentsApi.drawPins(this);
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
    const { grid, thirds, center, symmetry, repeats } = this.guides;
    const hasSymmetry = symmetry !== "none";
    if (grid === "off" && !thirds && !center && !hasSymmetry) return;

    const doc = this.paintDoc();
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
      if (symmetry === "radial") {
        const count = radialCount(repeats);
        const cx = width / 2;
        const cy = height / 2;
        const radius = Math.hypot(width, height);
        for (let index = 0; index < count; index += 1) {
          const angle = (index * Math.PI * 2) / count;
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
        }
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

  /** Eyedropper: read the rendered paper pixel under the pointer (painting + visible UI layout). */
  pickColor(event) {
    if (this.store.previewing) return null;
    const doc = this.paintDoc();
    const point = this.docPoint(event);
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    if (point.x < 0 || point.y < 0 || point.x >= doc.canvas.width || point.y >= doc.canvas.height) {
      return null;
    }
    // Read the rendered canvas, not the document, so the picked colour is
    // exactly what the painting and the visible UI layout show together.
    this.paint();
    const ctx = this.main.getContext("2d");
    if (!ctx) return null;
    const scaleX = this.main.width / Math.max(1, this.cssWidth);
    const scaleY = this.main.height / Math.max(1, this.cssHeight);
    const px = Math.max(
      0,
      Math.min(this.main.width - 1, Math.floor((this.panX + point.x * this.zoom) * scaleX)),
    );
    const py = Math.max(
      0,
      Math.min(this.main.height - 1, Math.floor((this.panY + point.y * this.zoom) * scaleY)),
    );
    let data;
    try {
      data = ctx.getImageData(px, py, 1, 1).data;
    } catch (error) {
      return null;
    }
    const hex = `#${[data[0], data[1], data[2]]
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("")}`;
    this.onPickColor(hex);
    return hex;
  }

  pressureOf(event) {
    if (event.pointerType === "pen") {
      return clamp(Number.isFinite(event.pressure) && event.pressure > 0 ? event.pressure : 0.5, 0.02, 1);
    }
    return 0.65;
  }

  onPointerDown(event) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // A comment pin is being placed, or a pin was tapped to open its sheet.
    if (this.commentsApi && this.commentsApi.onPaperPointerDown(this, event)) return;
    if (this.style.tool === "eyedropper") {
      this.pickColor(event);
      return;
    }
    // A palm that lands while the Pencil is drawing must not become a gesture.
    // It is not rejected by its contact size: a finger is often as wide as a
    // palm in Safari, so a size test here stops the person painting.
    if (
      event.pointerType === "touch" &&
      ((this.stroke && this.strokeType === "pen") ||
        (this.curve && this.curve.pointerType === "pen") ||
        (this.shape && this.shape.pointerType === "pen"))
    ) {
      return;
    }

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
      if (this.curve) this.stopCurveDrag();
      if (this.shape) this.cancelShape();
      this.startGesture();
      return;
    }
    if (this.gesture) return;
    if (this.penOnly && event.pointerType === "touch") return;
    if (this.style.tool === "curve") {
      this.onCurvePointerDown(event);
      return;
    }
    if (SHAPE_KINDS.includes(this.style.tool)) {
      this.onShapePointerDown(event);
      return;
    }
    this.startStroke(event);
  }

  onPointerMove(event) {
    if (
      !this.gesture &&
      !this.stroke &&
      !this.curve &&
      !this.shape &&
      this.style.tool !== "eyedropper" &&
      this.commentsApi &&
      this.commentsApi.updateHover(this, event)
    ) {
      return;
    }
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
    if (this.style.tool === "curve" && this.curve && event.pointerId === this.curve.pointerId) {
      this.updateCurvePointer(event);
      return;
    }
    if (this.shape && event.pointerId === this.shape.pointerId) {
      this.updateShapePointer(event);
      return;
    }
    if (this.stroke && event.pointerId === this.strokePointerId) {
      this.extendStroke(event);
    }
  }

  onPointerUp(event) {
    if (this.style.tool === "curve" && this.curve && event.pointerId === this.curve.pointerId) {
      this.endCurvePointer(event);
    }
    if (this.shape && event.pointerId === this.shape.pointerId) {
      this.finishShapePointer(event);
    }
    if (this.stroke && event.pointerId === this.strokePointerId) {
      this.finishStroke();
    }
    this.pointers.delete(event.pointerId);
    if (this.gesture && this.pointers.size < 2) {
      this.gesture = null;
    }
  }

  symmetryOpsForGuides() {
    return symmetryOps(this.guides.symmetry, this.guides.repeats);
  }

  startStroke(event) {
    // A rehearsal of an imported script is not a drawing to paint into.
    if (this.store.previewing) return;
    const doc = this.paintDoc();
    const point = this.docPoint(event);
    if (Number.isNaN(point.x) || Number.isNaN(point.y)) return;
    const start = {
      x: clamp(point.x, 0, doc.canvas.width),
      y: clamp(point.y, 0, doc.canvas.height),
    };
    this.strokeLocks = lockedUiRects(doc);
    if (insideLocked(start, this.strokeLocks)) return;
    this.autoFit = false;
    const layerId = this.store.ensurePaintLayer();
    const pressure = this.pressureOf(event);
    const baseZ = nextZ(doc);
    this.docWidth = doc.canvas.width;
    this.docHeight = doc.canvas.height;
    this.symmetryOps = this.symmetryOpsForGuides();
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
    this.twinStrokes = this.symmetryOps.map((op, index) => {
      const mirrored = symmetryPoint(
        { x: start.x, y: start.y, p: pressure },
        op,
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
    this.paintScreenId = this.store.activeScreenId;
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
    const doc = this.paintDoc();
    const point = this.docPoint(event);
    if (insideLocked(point, this.strokeLocks)) return;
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
      const mirrored = symmetryPoint(next, this.symmetryOps[index], this.docWidth, this.docHeight);
      twin.points.push({ x: round2(mirrored.x), y: round2(mirrored.y), p: round2(mirrored.p) });
    });
  }

  finishStroke() {
    const stroke = this.stroke;
    const twins = this.twinStrokes;
    const screenId = this.paintScreenId;
    this.stroke = null;
    this.twinStrokes = [];
    this.symmetryOps = [];
    this.strokeLocks = [];
    this.paintScreenId = null;
    this.strokePointerId = null;
    this.strokeType = null;
    this.clearOverlay();
    if (!stroke || !stroke.points.length) {
      this.render();
      return;
    }
    this.store.change((doc) => {
      const page = paintPageFor(doc, screenId);
      page.strokes.push(stroke);
      for (const twin of twins) {
        if (twin.points.length) page.strokes.push(twin);
      }
    }, { layers: [stroke.layerId] });
    if (stroke.tool !== "eraser") this.onUseColor(stroke.color);
    // Paint the main canvas now, so the stroke does not blink away for a frame.
    this.paint();
  }

  cancelStroke() {
    this.stroke = null;
    this.twinStrokes = [];
    this.symmetryOps = [];
    this.strokeLocks = [];
    this.paintScreenId = null;
    this.strokePointerId = null;
    this.strokeType = null;
    this.clearOverlay();
    this.render();
  }

  /* -------------------------------------------------------------- curve pen */

  curveAnchorCount() {
    return this.curve ? this.curve.anchors.length : 0;
  }

  notifyCurveChange() {
    if (typeof this.onCurveChange === "function") this.onCurveChange();
  }

  curveScreenPoint(x, y) {
    return { x: this.panX + x * this.zoom, y: this.panY + y * this.zoom };
  }

  stopCurveDrag() {
    if (!this.curve) return;
    this.curve.draggingIndex = null;
    this.curve.pointerId = null;
    this.curve.pointerType = null;
  }

  onCurvePointerDown(event) {
    if (this.store.previewing) return;
    const doc = this.paintDoc();
    const css = this.pointerPoint(event);
    const raw = this.docPoint(event);
    if (Number.isNaN(raw.x) || Number.isNaN(raw.y)) return;
    const anchorPoint = {
      x: clamp(raw.x, 0, doc.canvas.width),
      y: clamp(raw.y, 0, doc.canvas.height),
    };
    const now = Date.now();

    // Tapping the first anchor closes the curve.
    if (this.curve && this.curve.anchors.length >= 2) {
      const first = this.curve.anchors[0];
      const screen = this.curveScreenPoint(first.x, first.y);
      if (Math.hypot(css.x - screen.x, css.y - screen.y) <= 16) {
        this.finishCurve(true);
        return;
      }
    }

    // A double tap finishes an open curve.
    if (this.curve && this.curve.anchors.length > 0) {
      const lastTap = this.curveLastTap;
      const delta = now - lastTap.time;
      const distance = Math.hypot(css.x - lastTap.x, css.y - lastTap.y);
      if (event.detail >= 2 || (delta >= 0 && delta <= 350 && distance <= 24)) {
        this.finishCurve(false);
        return;
      }
    }

    const locks = lockedUiRects(doc);
    if (!this.curve) {
      if (insideLocked(anchorPoint, locks)) return;
      this.autoFit = false;
      const layerId = this.store.ensurePaintLayer();
      this.docWidth = doc.canvas.width;
      this.docHeight = doc.canvas.height;
      this.curve = {
        layerId,
        screenId: this.store.activeScreenId,
        anchors: [],
        draggingIndex: null,
        pointerId: null,
        pointerType: null,
      };
    }
    const draft = this.curve;
    this.strokeLocks = locks;
    this.docWidth = doc.canvas.width;
    this.docHeight = doc.canvas.height;

    let index = draft.anchors.length;
    const lastAnchor = draft.anchors[draft.anchors.length - 1];
    if (lastAnchor) {
      const screen = this.curveScreenPoint(lastAnchor.x, lastAnchor.y);
      if (Math.hypot(css.x - screen.x, css.y - screen.y) <= 10) index = draft.anchors.length - 1;
    }
    if (index === draft.anchors.length) {
      if (insideLocked(anchorPoint, locks)) return;
      draft.anchors.push({
        x: round2(anchorPoint.x),
        y: round2(anchorPoint.y),
        p: round2(this.pressureOf(event)),
        in: null,
        out: null,
        dragged: false,
      });
      index = draft.anchors.length - 1;
    }
    draft.draggingIndex = index;
    draft.pointerId = event.pointerId;
    draft.pointerType = event.pointerType;
    this.curveLastTap = { time: now, x: css.x, y: css.y };
    this.notifyCurveChange();
    this.drawPreview();
  }

  updateCurvePointer(event) {
    const draft = this.curve;
    if (!draft) return;
    const index = draft.draggingIndex;
    if (index == null) return;
    const anchor = draft.anchors[index];
    if (!anchor) return;
    const point = this.docPoint(event);
    if (Number.isNaN(point.x) || Number.isNaN(point.y)) return;
    const screenDistance = Math.hypot((point.x - anchor.x) * this.zoom, (point.y - anchor.y) * this.zoom);
    if (!anchor.dragged && screenDistance < 3) return;
    anchor.out = { x: round2(point.x), y: round2(point.y) };
    anchor.in = { x: round2(2 * anchor.x - point.x), y: round2(2 * anchor.y - point.y) };
    anchor.dragged = true;
    this.drawPreview();
  }

  endCurvePointer() {
    if (!this.curve) return;
    this.stopCurveDrag();
    this.drawPreview();
  }

  curvePreviewStrokes() {
    const draft = this.curve;
    if (!draft || !draft.anchors.length) return [];
    const doc = this.paintDoc();
    const points = sampleCurve(draft.anchors, false, { width: doc.canvas.width, height: doc.canvas.height });
    if (!points.length) return [];
    const style = this.style;
    const preview = {
      id: "curve-preview",
      layerId: draft.layerId,
      tool: "pen",
      color: style.color,
      width: style.size,
      opacity: style.opacity,
      pressure: style.pressure ?? 1,
      points,
      closed: false,
      fill: null,
      seed: 1,
      author: "human",
      at: new Date().toISOString(),
      z: 0,
    };
    const strokes = [preview];
    this.symmetryOpsForGuides().forEach((op, index) => {
      strokes.push({
        ...preview,
        id: `curve-preview-${index}`,
        seed: index + 2,
        points: points.map((point) => {
          const mirrored = symmetryPoint(point, op, doc.canvas.width, doc.canvas.height);
          return { x: round2(mirrored.x), y: round2(mirrored.y), p: point.p };
        }),
      });
    });
    return strokes;
  }

  finishCurve(close = true) {
    const draft = this.curve;
    if (!draft) return false;
    const anchors = draft.anchors.slice();
    if (!anchors.length) {
      this.cancelCurve();
      return false;
    }
    const doc = this.paintDoc();
    const width = doc.canvas.width;
    const height = doc.canvas.height;
    const closed = close === true && anchors.length >= 2;
    const points = sampleCurve(anchors, closed, { width, height });
    if (!points.length) {
      this.cancelCurve();
      return false;
    }
    const page = paintPageFor(doc, draft.screenId);
    const layer = (page.layers || []).find((item) => item.id === draft.layerId);
    if (!layer || layer.locked) {
      this.cancelCurve();
      return false;
    }
    const style = this.style;
    const baseZ = nextZ(doc);
    const stroke = {
      id: uid("stroke"),
      layerId: layer.id,
      tool: "pen",
      color: style.color,
      width: style.size,
      opacity: style.opacity,
      pressure: style.pressure ?? 1,
      points,
      closed,
      fill: null,
      seed: newSeed(),
      author: "human",
      at: new Date().toISOString(),
      z: baseZ,
    };
    const twins = this.symmetryOpsForGuides().map((op, index) => ({
      ...stroke,
      id: uid("stroke"),
      seed: newSeed(),
      z: baseZ + index + 1,
      points: points.map((point) => {
        const mirrored = symmetryPoint(point, op, width, height);
        return { x: round2(mirrored.x), y: round2(mirrored.y), p: point.p };
      }),
    }));
    this.curve = null;
    this.strokeLocks = [];
    this.curveLastTap = { time: 0, x: 0, y: 0 };
    this.clearOverlay();
    this.notifyCurveChange();
    this.store.change((nextDoc) => {
      const targetPage = paintPageFor(nextDoc, draft.screenId);
      const target = (targetPage.layers || []).find((item) => item.id === stroke.layerId);
      if (!target || target.locked) return;
      targetPage.strokes.push(stroke);
      for (const twin of twins) targetPage.strokes.push(twin);
    }, { layers: [stroke.layerId] });
    this.onUseColor(stroke.color);
    this.paint();
    return true;
  }

  cancelCurve() {
    if (!this.curve) return false;
    this.curve = null;
    this.strokeLocks = [];
    this.curveLastTap = { time: 0, x: 0, y: 0 };
    this.clearOverlay();
    this.notifyCurveChange();
    this.render();
    return true;
  }

  drawCurveDraft() {
    const draft = this.curve;
    if (!draft || !draft.anchors.length) return;
    const ctx = this.overlay.getContext("2d");
    const view = this.viewTransform();
    const unit = 1 / view.s;
    const seal = "#b33a2b";
    const paper = "#f4eee1";
    ctx.save();
    ctx.setTransform(view.s, 0, 0, view.s, view.ox, view.oy);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    ctx.lineWidth = 1.2 * unit;
    ctx.strokeStyle = "rgba(179, 58, 43, 0.72)";
    ctx.fillStyle = paper;
    for (const anchor of draft.anchors) {
      if (!anchor.dragged || !anchor.in || !anchor.out) continue;
      ctx.beginPath();
      ctx.moveTo(anchor.in.x, anchor.in.y);
      ctx.lineTo(anchor.x, anchor.y);
      ctx.lineTo(anchor.out.x, anchor.out.y);
      ctx.stroke();
      for (const handle of [anchor.in, anchor.out]) {
        ctx.beginPath();
        ctx.arc(handle.x, handle.y, 3 * unit, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    for (let index = 0; index < draft.anchors.length; index += 1) {
      const anchor = draft.anchors[index];
      const active = index === draft.draggingIndex;
      const radius = (active ? 5 : 4) * unit;
      ctx.beginPath();
      ctx.arc(anchor.x, anchor.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = index === 0 || active ? seal : paper;
      ctx.fill();
      ctx.lineWidth = 1.4 * unit;
      ctx.strokeStyle = seal;
      ctx.stroke();
      if (index === 0 && draft.anchors.length >= 2) {
        ctx.beginPath();
        ctx.arc(anchor.x, anchor.y, radius + 3 * unit, 0, Math.PI * 2);
        ctx.lineWidth = 1 * unit;
        ctx.strokeStyle = "rgba(179, 58, 43, 0.45)";
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  /* --------------------------------------------------------------- shapes */

  shapePreviewStrokes() {
    const shape = this.shape;
    if (!shape) return [];
    const doc = this.paintDoc();
    const points = sampleShape(shape.kind, shape.start, shape.current, {
      width: doc.canvas.width,
      height: doc.canvas.height,
    });
    if (!points.length) return [];
    const style = this.style;
    const preview = {
      id: "shape-preview",
      layerId: shape.layerId,
      tool: "pen",
      color: style.color,
      width: style.size,
      opacity: style.opacity,
      pressure: style.pressure ?? 1,
      points,
      closed: shape.kind !== "line",
      fill: null,
      seed: 1,
      author: "human",
      at: new Date().toISOString(),
      z: 0,
    };
    const strokes = [preview];
    this.symmetryOpsForGuides().forEach((op, index) => {
      strokes.push({
        ...preview,
        id: `shape-preview-${index}`,
        seed: index + 2,
        points: points.map((point) => {
          const mirrored = symmetryPoint(point, op, doc.canvas.width, doc.canvas.height);
          return { x: round2(mirrored.x), y: round2(mirrored.y), p: point.p };
        }),
      });
    });
    return strokes;
  }

  onShapePointerDown(event) {
    if (this.store.previewing) return;
    const doc = this.paintDoc();
    const raw = this.docPoint(event);
    if (Number.isNaN(raw.x) || Number.isNaN(raw.y)) return;
    const start = {
      x: round2(clamp(raw.x, 0, doc.canvas.width)),
      y: round2(clamp(raw.y, 0, doc.canvas.height)),
      p: round2(this.pressureOf(event)),
    };
    this.strokeLocks = lockedUiRects(doc);
    if (insideLocked(start, this.strokeLocks)) return;
    this.autoFit = false;
    const layerId = this.store.ensurePaintLayer();
    this.docWidth = doc.canvas.width;
    this.docHeight = doc.canvas.height;
    this.shape = {
      kind: this.style.tool,
      screenId: this.store.activeScreenId,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      layerId,
      start,
      current: { ...start },
      startCss: this.pointerPoint(event),
      moved: false,
    };
    this.drawPreview();
  }

  updateShapePointer(event) {
    const shape = this.shape;
    if (!shape) return;
    const doc = this.paintDoc();
    const css = this.pointerPoint(event);
    const moved = Math.hypot(css.x - shape.startCss.x, css.y - shape.startCss.y);
    if (!shape.moved && moved < 2) return;
    const raw = this.docPoint(event);
    if (Number.isNaN(raw.x) || Number.isNaN(raw.y)) return;
    const pressure =
      event.pointerType === "pen" && !(Number.isFinite(event.pressure) && event.pressure > 0)
        ? shape.current.p
        : this.pressureOf(event);
    shape.moved = true;
    shape.current = {
      x: round2(clamp(raw.x, 0, doc.canvas.width)),
      y: round2(clamp(raw.y, 0, doc.canvas.height)),
      p: round2(pressure),
    };
    this.drawPreview();
  }

  finishShapePointer(event) {
    const shape = this.shape;
    if (!shape) return;
    if (event.type === "pointercancel") {
      this.cancelShape();
      return;
    }
    this.updateShapePointer(event);
    if (!this.shape || !this.shape.moved) {
      this.cancelShape();
      return;
    }
    this.commitShape();
  }

  commitShape() {
    const shape = this.shape;
    if (!shape) return false;
    const doc = this.paintDoc();
    const width = doc.canvas.width;
    const height = doc.canvas.height;
    const points = sampleShape(shape.kind, shape.start, shape.current, { width, height });
    if (!points.length) {
      this.cancelShape();
      return false;
    }
    const page = paintPageFor(doc, shape.screenId);
    const layer = (page.layers || []).find((item) => item.id === shape.layerId);
    if (!layer || layer.locked) {
      this.cancelShape();
      return false;
    }
    const style = this.style;
    const baseZ = nextZ(doc);
    const stroke = {
      id: uid("stroke"),
      layerId: layer.id,
      tool: "pen",
      color: style.color,
      width: style.size,
      opacity: style.opacity,
      pressure: style.pressure ?? 1,
      points,
      closed: shape.kind !== "line",
      fill: null,
      seed: newSeed(),
      author: "human",
      at: new Date().toISOString(),
      z: baseZ,
    };
    const twins = this.symmetryOpsForGuides().map((op, index) => ({
      ...stroke,
      id: uid("stroke"),
      seed: newSeed(),
      z: baseZ + index + 1,
      points: points.map((point) => {
        const mirrored = symmetryPoint(point, op, width, height);
        return { x: round2(mirrored.x), y: round2(mirrored.y), p: point.p };
      }),
    }));
    this.shape = null;
    this.strokeLocks = [];
    this.clearOverlay();
    this.store.change((nextDoc) => {
      const targetPage = paintPageFor(nextDoc, shape.screenId);
      const target = (targetPage.layers || []).find((item) => item.id === stroke.layerId);
      if (!target || target.locked) return;
      targetPage.strokes.push(stroke);
      for (const twin of twins) targetPage.strokes.push(twin);
    }, { layers: [stroke.layerId] });
    this.onUseColor(stroke.color);
    this.paint();
    return true;
  }

  cancelShape() {
    if (!this.shape) return false;
    this.shape = null;
    this.strokeLocks = [];
    this.clearOverlay();
    this.render();
    return true;
  }

  /* --------------------------------------------------------------- gesture */

  startGesture() {
    const pointers = [...this.pointers.values()];
    if (pointers.length < 2) return;
    this.autoFit = false;
    this.onUserViewport();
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
    this.onUserViewport();
  }

  bindWheel() {
    this.overlay.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        this.onUserViewport();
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
