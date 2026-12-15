// Screens — smart guides and snapping.
//
// Pure geometry for the builder's drag and resize gestures: given a candidate
// rectangle in its parent's coordinates, snap its edges or centre within 6 px
// to another node, its parent frame or the screen edges, and find equal-spacing
// matches among siblings. Locked nodes are ordinary snap targets (nothing here
// moves a target), and children of stacks are left untouched so the stack's
// layout keeps them where they belong.

import { findNodePath, layoutScreen } from "./ui-model.js";

export const SNAP_THRESHOLD = 6;

const GUIDE_EPS = 0.06;
const MIN_SIZE = 8;
const round = (value) => Math.round(value * 100) / 100;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function overlap(a, b, axis) {
  if (axis === "y") return Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
}

function collectSubtree(node, ids) {
  if (!node) return;
  ids.add(node.id);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectSubtree(child, ids);
  }
}

function visibleTargets(screen, layout, excluded) {
  const targets = [];
  const visit = (nodes) => {
    for (const node of nodes || []) {
      if (!node || node.visible === false) continue;
      if (!excluded.has(node.id)) {
        const rect = layout.get(node.id);
        if (rect) targets.push({ id: node.id, rect, locked: node.locked === true });
      }
      if (Array.isArray(node.children)) visit(node.children);
    }
  };
  visit(screen.nodes);
  return targets;
}

function siblingRects(path, layout) {
  const out = [];
  for (const node of path.list || []) {
    if (!node || node.id === path.node.id || node.visible === false) continue;
    const rect = layout.get(node.id);
    if (rect) out.push({ id: node.id, rect, locked: node.locked === true });
  }
  return out;
}

function targetsFor(screen, path, parentRect, targets) {
  const vertical = [
    { value: 0, source: "screen" },
    { value: screen.width, source: "screen" },
  ];
  const horizontal = [
    { value: 0, source: "screen" },
    { value: screen.height, source: "screen" },
  ];
  if (path.parent && parentRect) {
    vertical.push(
      { value: parentRect.x, source: "parent" },
      { value: parentRect.x + parentRect.w / 2, source: "parent" },
      { value: parentRect.x + parentRect.w, source: "parent" },
    );
    horizontal.push(
      { value: parentRect.y, source: "parent" },
      { value: parentRect.y + parentRect.h / 2, source: "parent" },
      { value: parentRect.y + parentRect.h, source: "parent" },
    );
  }
  for (const target of targets) {
    const rect = target.rect;
    vertical.push(
      { value: rect.x, source: "node" },
      { value: rect.x + rect.w / 2, source: "node" },
      { value: rect.x + rect.w, source: "node" },
    );
    horizontal.push(
      { value: rect.y, source: "node" },
      { value: rect.y + rect.h / 2, source: "node" },
      { value: rect.y + rect.h, source: "node" },
    );
  }
  return { vertical, horizontal };
}

function bestAlignment(lines, values, threshold) {
  let best = null;
  for (const value of values) {
    for (const line of lines) {
      const delta = line.value - value;
      const distance = Math.abs(delta);
      if (distance <= threshold + 1e-9 && (!best || distance < best.distance - 1e-9)) {
        best = { delta, distance };
      }
    }
  }
  return best;
}

function bestResizeAlignment(lines, rect, axis, threshold) {
  const fixed = axis === "x" ? rect.x : rect.y;
  const size = axis === "x" ? rect.w : rect.h;
  const edge = fixed + size;
  const centre = fixed + size / 2;
  let best = null;
  const consider = (delta, distance) => {
    if (!Number.isFinite(delta) || distance > threshold + 1e-9) return;
    if (!best || distance < best.distance - 1e-9) best = { delta, distance };
  };
  for (const line of lines) {
    const edgeDelta = line.value - edge;
    consider(edgeDelta, Math.abs(edgeDelta));
    const centreDelta = line.value - centre;
    consider(centreDelta * 2, Math.abs(centreDelta));
  }
  return best;
}

function referenceGaps(siblings, axis) {
  const cross = axis === "x" ? "y" : "x";
  const gaps = [];
  for (let i = 0; i < siblings.length; i += 1) {
    const a = siblings[i].rect;
    for (let j = 0; j < siblings.length; j += 1) {
      if (i === j) continue;
      const b = siblings[j].rect;
      if (overlap(a, b, cross) <= 0.5) continue;
      const gap = axis === "x" ? b.x - (a.x + a.w) : b.y - (a.y + a.h);
      if (gap >= -0.01) gaps.push(Math.max(0, gap));
    }
  }
  return gaps;
}

function nearestNeighbors(rect, siblings, axis) {
  const cross = axis === "x" ? "y" : "x";
  const start = axis === "x" ? rect.x : rect.y;
  const size = axis === "x" ? rect.w : rect.h;
  const end = start + size;
  let before = null;
  let after = null;
  for (const sibling of siblings) {
    const other = sibling.rect;
    if (overlap(rect, other, cross) <= 0.5) continue;
    const otherStart = axis === "x" ? other.x : other.y;
    const otherSize = axis === "x" ? other.w : other.h;
    const otherEnd = otherStart + otherSize;
    if (otherEnd <= start + 0.5) {
      if (!before || otherEnd > before.end) before = { rect: other, end: otherEnd };
    } else if (otherStart >= end - 0.5) {
      if (!after || otherStart < after.start) after = { rect: other, start: otherStart };
    }
  }
  return { before, after };
}

function spacingMoveSnap(rect, siblings, axis, threshold) {
  const { before, after } = nearestNeighbors(rect, siblings, axis);
  const refs = referenceGaps(siblings, axis);
  const start = axis === "x" ? rect.x : rect.y;
  const size = axis === "x" ? rect.w : rect.h;
  let best = null;
  const consider = (delta) => {
    const distance = Math.abs(delta);
    if (!Number.isFinite(delta) || distance > threshold + 1e-9) return;
    if (!best || distance < best.distance - 1e-9) best = { delta, distance };
  };
  if (before) {
    for (const gap of refs) consider(before.end + gap - start);
  }
  if (after) {
    for (const gap of refs) consider(after.start - gap - size - start);
  }
  if (before && after) {
    const desired = (after.start + before.end - size) / 2;
    if (desired - before.end >= -0.01) consider(desired - start);
  }
  return best;
}

function spacingResizeSnap(rect, siblings, axis, threshold) {
  const { before, after } = nearestNeighbors(rect, siblings, axis);
  if (!after) return null;
  const refs = referenceGaps(siblings, axis);
  const start = axis === "x" ? rect.x : rect.y;
  const size = axis === "x" ? rect.w : rect.h;
  let best = null;
  const consider = (delta) => {
    const distance = Math.abs(delta);
    if (!Number.isFinite(delta) || distance > threshold + 1e-9) return;
    if (size + delta < MIN_SIZE - 1e-9) return;
    if (!best || distance < best.distance - 1e-9) best = { delta, distance };
  };
  for (const gap of refs) consider(after.start - gap - start - size);
  if (before) {
    const leftGap = start - before.end;
    if (leftGap >= -0.01) consider(after.start - start - leftGap - size);
  }
  return best;
}

function alignmentGuides(rect, vertical, horizontal) {
  const out = [];
  const seen = new Set();
  const add = (orientation, position) => {
    const value = round(position);
    const key = `${orientation}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind: "alignment", orientation, position: value });
  };
  const push = (orientation, values, lines) => {
    for (const value of values) {
      for (const line of lines) {
        if (Math.abs(line.value - value) <= GUIDE_EPS) add(orientation, line.value);
      }
    }
  };
  push("v", [rect.x, rect.x + rect.w / 2, rect.x + rect.w], vertical);
  push("h", [rect.y, rect.y + rect.h / 2, rect.y + rect.h], horizontal);
  return out;
}

function spacingGuides(rect, siblings) {
  const out = [];
  const addAxis = (axis) => {
    const { before, after } = nearestNeighbors(rect, siblings, axis);
    const refs = referenceGaps(siblings, axis);
    const start = axis === "x" ? rect.x : rect.y;
    const size = axis === "x" ? rect.w : rect.h;
    const end = start + size;
    const gapBefore = before ? start - before.end : null;
    const gapAfter = after ? after.start - end : null;
    const matchesRef = (gap) =>
      gap != null && gap >= -0.01 && refs.some((reference) => Math.abs(reference - gap) <= GUIDE_EPS);
    const at = axis === "x" ? rect.y + rect.h / 2 : rect.x + rect.w / 2;
    const pushGap = (from, to, value) => {
      out.push({
        kind: "spacing",
        orientation: axis,
        from: round(Math.min(from, to)),
        to: round(Math.max(from, to)),
        at: round(at),
        value: round(Math.max(0, value)),
      });
    };
    if (
      before &&
      after &&
      gapBefore != null &&
      gapAfter != null &&
      gapBefore >= -0.01 &&
      gapAfter >= -0.01 &&
      Math.abs(gapBefore - gapAfter) <= GUIDE_EPS
    ) {
      pushGap(before.end, start, gapBefore);
      pushGap(end, after.start, gapAfter);
      return;
    }
    if (before && matchesRef(gapBefore)) pushGap(before.end, start, gapBefore);
    if (after && matchesRef(gapAfter)) pushGap(end, after.start, gapAfter);
  };
  addAxis("x");
  addAxis("y");
  return out;
}

/**
 * Snap a candidate node rect (in parent coordinates) for a drag or resize.
 * Returns { rect, guides } where guides use screen coordinates:
 *   { kind: "alignment", orientation: "v" | "h", position }
 *   { kind: "spacing", orientation: "x" | "y", from, to, at, value }
 */
export function snapNodeRect(doc, screen, nodeId, candidate, options = {}) {
  const input = {
    x: Number(candidate && candidate.x) || 0,
    y: Number(candidate && candidate.y) || 0,
    w: Math.max(0, Number(candidate && candidate.w) || 0),
    h: Math.max(0, Number(candidate && candidate.h) || 0),
  };
  const unchanged = { rect: { ...input }, guides: [] };
  if (!doc || !screen || !nodeId) return unchanged;
  const path = findNodePath(doc, nodeId, screen.id);
  if (!path || path.screen.id !== screen.id) return unchanged;
  if (path.parent && path.parent.type === "stack") return unchanged;
  const mode = options.mode === "resize" ? "resize" : "move";
  const threshold = Number.isFinite(options.threshold) ? Math.max(0, options.threshold) : SNAP_THRESHOLD;
  const layout = layoutScreen(doc, screen);
  const parentRect = path.parent ? layout.get(path.parent.id) : null;
  const originX = parentRect ? parentRect.x : 0;
  const originY = parentRect ? parentRect.y : 0;
  const excluded = new Set();
  collectSubtree(path.node, excluded);
  const targets = visibleTargets(screen, layout, excluded);
  const siblings = siblingRects(path, layout);
  const { vertical, horizontal } = targetsFor(screen, path, parentRect, targets);
  const startScreen = { x: input.x + originX, y: input.y + originY, w: input.w, h: input.h };
  const maxW = options.bounds && Number.isFinite(options.bounds.width) ? options.bounds.width : screen.width;
  const maxH = options.bounds && Number.isFinite(options.bounds.height) ? options.bounds.height : screen.height;
  const pick = (align, space) => {
    if (!align) return space ? space.delta : 0;
    if (!space) return align.delta;
    return Math.abs(space.delta) < Math.abs(align.delta) - 1e-9 ? space.delta : align.delta;
  };
  let next;
  if (mode === "move") {
    const alignX = bestAlignment(
      vertical,
      [startScreen.x, startScreen.x + startScreen.w / 2, startScreen.x + startScreen.w],
      threshold,
    );
    const alignY = bestAlignment(
      horizontal,
      [startScreen.y, startScreen.y + startScreen.h / 2, startScreen.y + startScreen.h],
      threshold,
    );
    const spaceX = spacingMoveSnap(startScreen, siblings, "x", threshold);
    const spaceY = spacingMoveSnap(startScreen, siblings, "y", threshold);
    const dx = pick(alignX, spaceX);
    const dy = pick(alignY, spaceY);
    next = {
      x: round(clamp(input.x + dx, 0, Math.max(0, maxW - input.w))),
      y: round(clamp(input.y + dy, 0, Math.max(0, maxH - input.h))),
      w: input.w,
      h: input.h,
    };
  } else {
    const alignW = bestResizeAlignment(vertical, startScreen, "x", threshold);
    const alignH = bestResizeAlignment(horizontal, startScreen, "y", threshold);
    const spaceW = spacingResizeSnap(startScreen, siblings, "x", threshold);
    const spaceH = spacingResizeSnap(startScreen, siblings, "y", threshold);
    const dw = pick(alignW, spaceW);
    const dh = pick(alignH, spaceH);
    next = {
      x: input.x,
      y: input.y,
      w: round(clamp(input.w + dw, MIN_SIZE, Math.max(MIN_SIZE, maxW - input.x))),
      h: round(clamp(input.h + dh, MIN_SIZE, Math.max(MIN_SIZE, maxH - input.y))),
    };
  }
  const finalScreen = { x: next.x + originX, y: next.y + originY, w: next.w, h: next.h };
  const guides = [...alignmentGuides(finalScreen, vertical, horizontal), ...spacingGuides(finalScreen, siblings)];
  return { rect: next, guides };
}
