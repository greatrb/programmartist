// Paint — the shape tools' geometry.
//
// A drag defines a line, a rectangle or an ellipse. Each is sampled into
// ordinary points carrying pressure, so once committed it is just a pen stroke:
// lines stay open, rectangles and ellipses are closed loops, and the renderer,
// exports, locks and image fills need no special case.

export const SHAPE_KINDS = ["line", "rectangle", "ellipse"];

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const round2 = (value) => Math.round(value * 100) / 100;

function pointOf(raw) {
  return {
    x: Number.isFinite(raw && raw.x) ? raw.x : 0,
    y: Number.isFinite(raw && raw.y) ? raw.y : 0,
    p: clamp(Number.isFinite(raw && raw.p) ? raw.p : 0.65, 0, 1),
  };
}

function pressureAlong(p0, p1, t, loop) {
  if (!loop) return p0 + (p1 - p0) * t;
  // A closed shape starts at p0, reaches p1 halfway round, and returns to p0.
  const wave = 0.5 - 0.5 * Math.cos(Math.PI * 2 * t);
  return p0 + (p1 - p0) * wave;
}

export function sampleShape(kind, fromRaw, toRaw, options = {}) {
  const width = Number.isFinite(options.width) ? options.width : null;
  const height = Number.isFinite(options.height) ? options.height : null;
  const step = Number.isFinite(options.step) && options.step > 0 ? options.step : 4;
  const maxSteps = Number.isFinite(options.maxSteps) ? Math.max(2, options.maxSteps) : 400;
  const clampX = (x) => (width != null ? clamp(x, 0, width) : x);
  const clampY = (y) => (height != null ? clamp(y, 0, height) : y);
  const rawFrom = pointOf(fromRaw);
  const rawTo = pointOf(toRaw);
  const from = { x: clampX(rawFrom.x), y: clampY(rawFrom.y), p: rawFrom.p };
  const to = { x: clampX(rawTo.x), y: clampY(rawTo.y), p: rawTo.p };
  const make = (x, y, p) => ({
    x: round2(clampX(x)),
    y: round2(clampY(y)),
    p: round2(clamp(p, 0, 1)),
  });
  const out = [];
  const push = (point, force = false) => {
    const last = out[out.length - 1];
    if (!force && last && Math.hypot(last.x - point.x, last.y - point.y) < 0.01) {
      last.p = point.p;
      return;
    }
    out.push(point);
  };

  if (kind === "line") {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    if (length < 0.01) return [];
    const steps = Math.max(2, Math.min(maxSteps, Math.ceil(length / step)));
    for (let k = 0; k <= steps; k += 1) {
      const t = k / steps;
      push(
        make(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, pressureAlong(from.p, to.p, t, false)),
        k === steps,
      );
    }
    return out;
  }

  const x0 = Math.min(from.x, to.x);
  const x1 = Math.max(from.x, to.x);
  const y0 = Math.min(from.y, to.y);
  const y1 = Math.max(from.y, to.y);
  const boxW = x1 - x0;
  const boxH = y1 - y0;
  if (boxW < 0.01 || boxH < 0.01) return [];

  if (kind === "rectangle") {
    const corners = [
      { x: from.x, y: from.y },
      { x: to.x, y: from.y },
      { x: to.x, y: to.y },
      { x: from.x, y: to.y },
    ];
    const edges = [];
    let total = 0;
    for (let index = 0; index < 4; index += 1) {
      const a = corners[index];
      const b = corners[(index + 1) % 4];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      edges.push({ a, b, length });
      total += length;
    }
    if (total < 0.01) return [];
    let walked = 0;
    for (let edgeIndex = 0; edgeIndex < 4; edgeIndex += 1) {
      const edge = edges[edgeIndex];
      const steps = Math.max(1, Math.min(maxSteps, Math.ceil(edge.length / step)));
      for (let k = edgeIndex === 0 ? 0 : 1; k <= steps; k += 1) {
        const t = k / steps;
        const along = (walked + edge.length * t) / total;
        push(
          make(
            edge.a.x + (edge.b.x - edge.a.x) * t,
            edge.a.y + (edge.b.y - edge.a.y) * t,
            pressureAlong(from.p, to.p, along, true),
          ),
          edgeIndex === 3 && k === steps,
        );
      }
      walked += edge.length;
    }
    return out;
  }

  if (kind === "ellipse") {
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const rx = boxW / 2;
    const ry = boxH / 2;
    const circumference =
      Math.PI * (3 * (rx + ry) - Math.sqrt(Math.max(0, (3 * rx + ry) * (rx + 3 * ry))));
    if (circumference < 0.01) return [];
    const steps = Math.max(8, Math.min(maxSteps, Math.ceil(circumference / step)));
    for (let k = 0; k <= steps; k += 1) {
      const t = k / steps;
      const angle = -Math.PI / 2 + t * Math.PI * 2;
      push(
        make(cx + rx * Math.cos(angle), cy + ry * Math.sin(angle), pressureAlong(from.p, to.p, t, true)),
        k === steps,
      );
    }
    return out;
  }

  return [];
}
