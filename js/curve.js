// Paint — the curve pen's geometry.
//
// The pen keeps anchors, each with an optional symmetric pair of Bézier
// handles. Tapping adds a smooth Catmull-Rom anchor; dragging pulls explicit
// handles out of it. Before the stroke is committed the curve is sampled into
// ordinary pressure-carrying points, so the renderer, exports, locks and image
// fills need no special case for it.

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round2 = (value) => Math.round(value * 100) / 100;

function finitePoint(value) {
  return value && Number.isFinite(value.x) && Number.isFinite(value.y)
    ? { x: value.x, y: value.y }
    : null;
}

function pressureOf(anchor) {
  return Number.isFinite(anchor && anchor.p) ? clamp(anchor.p, 0, 1) : 0.65;
}

function defaultTangent(anchors, index, closed) {
  const count = anchors.length;
  const anchor = anchors[index];
  if (count < 2) return { x: 0, y: 0 };
  const prev = closed ? anchors[(index - 1 + count) % count] : anchors[index - 1] || anchor;
  const next = closed ? anchors[(index + 1) % count] : anchors[index + 1] || anchor;
  return { x: (next.x - prev.x) / 6, y: (next.y - prev.y) / 6 };
}

/** The incoming and outgoing Bézier handles of one anchor. */
export function curveHandlesAt(anchors, index, closed = false) {
  const anchor = anchors[index];
  if (!anchor) return null;
  const tangent = defaultTangent(anchors, index, closed);
  const explicitOut = finitePoint(anchor.out);
  const explicitIn = finitePoint(anchor.in);
  return {
    in: explicitIn || { x: anchor.x - tangent.x, y: anchor.y - tangent.y },
    out: explicitOut || { x: anchor.x + tangent.x, y: anchor.y + tangent.y },
    explicit: Boolean(explicitOut || explicitIn),
  };
}

function cubicAt(p0, c1, c2, p3, t) {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y,
  };
}

/**
 * Sample an open or closed curve of anchors into ordinary stroke points.
 * Options: { width, height, step, minSteps, maxSteps }.
 */
export function sampleCurve(anchors, closed = false, options = {}) {
  const list = Array.isArray(anchors)
    ? anchors.filter((anchor) => anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y))
    : [];
  if (!list.length) return [];
  const width = Number.isFinite(options.width) ? options.width : null;
  const height = Number.isFinite(options.height) ? options.height : null;
  const step = Number.isFinite(options.step) && options.step > 0 ? options.step : 4;
  const minSteps = Number.isFinite(options.minSteps) ? Math.max(1, options.minSteps) : 6;
  const maxSteps = Number.isFinite(options.maxSteps) ? Math.max(1, options.maxSteps) : 160;
  const clampX = (x) => (width != null ? clamp(x, 0, width) : x);
  const clampY = (y) => (height != null ? clamp(y, 0, height) : y);
  const makePoint = (x, y, p) => ({
    x: round2(clampX(x)),
    y: round2(clampY(y)),
    p: round2(clamp(p, 0, 1)),
  });
  if (list.length === 1) {
    return [makePoint(list[0].x, list[0].y, pressureOf(list[0]))];
  }

  const result = [];
  const pushPoint = (point, force = false) => {
    const last = result[result.length - 1];
    if (!force && last && Math.hypot(last.x - point.x, last.y - point.y) < 0.01) {
      last.p = point.p;
      return;
    }
    result.push(point);
  };
  const count = list.length;
  const segments = closed ? count : count - 1;
  for (let segment = 0; segment < segments; segment += 1) {
    const i = segment;
    const j = (segment + 1) % count;
    const a = list[i];
    const b = list[j];
    const p0 = { x: a.x, y: a.y };
    const p3 = { x: b.x, y: b.y };
    const c1 = curveHandlesAt(list, i, closed).out;
    const c2 = curveHandlesAt(list, j, closed).in;
    const length =
      Math.hypot(c1.x - p0.x, c1.y - p0.y) +
      Math.hypot(c2.x - c1.x, c2.y - c1.y) +
      Math.hypot(p3.x - c2.x, p3.y - c2.y);
    const steps = Math.max(1, Math.min(maxSteps, Math.max(minSteps, Math.ceil(length / step))));
    const firstStep = segment === 0 ? 0 : 1;
    for (let k = firstStep; k <= steps; k += 1) {
      const t = k / steps;
      const point = cubicAt(p0, c1, c2, p3, t);
      const pressure = pressureOf(a) + (pressureOf(b) - pressureOf(a)) * t;
      const force = closed && segment === segments - 1 && k === steps;
      pushPoint(makePoint(point.x, point.y, pressure), force);
    }
  }
  return result;
}
