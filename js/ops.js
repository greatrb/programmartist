// Page operations for live collaboration.
//
// Pure, with no DOM: the studio and the server share the same diff and merge,
// and tests.html exercises it directly. Ops are small:
//   { k: "set", p: "screens/s/nodes/n/rect/x", v: 24, s: { l, a } }
//   { k: "ins", p: "layers", id: "l1", o: 1.5, v: { … }, s: { l, a } }
//   { k: "del", p: "layers/l1", s: { l, a } }
//
// Every leaf is a last-writer-wins register ordered by (l, a). Arrays of objects
// carrying an id are ordered maps keyed by id; strokes and images are atomic
// values so one stroke is inserted, moved or edited as a whole.

const ATOMIC_ARRAYS = new Set(["strokes", "images"]);
const MAX_OPS = 5000;
const MAX_PATH = 500;
const docStates = new WeakMap();
let clock = 0;

// A path segment that names part of the prototype chain would let a remote op
// write to Object.prototype (in every browser in the room, and in the server that
// applies the same ops). These names are refused outright, and every write below
// also checks own-properties only, so a novel name cannot reach a prototype.
const UNSAFE_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

function isSafeSegment(segment) {
  return typeof segment === "string" && !UNSAFE_SEGMENTS.has(segment);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/** Assign an own data property, never a setter and never the prototype chain. */
function setOwn(object, key, value) {
  Object.defineProperty(object, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/**
 * Rebuild a value from a remote op with safe own keys only.
 *
 * Validating the path is not enough on its own: the *value* can carry a
 * `__proto__` key, and `JSON.parse` keeps that as an own property, which a later
 * merge would turn into a real prototype. Depth and size are bounded and the
 * excess throws, because returning a partial value would silently lose data.
 */
const MAX_VALUE_DEPTH = 60;
// A batch is capped at 768 KiB and a page at 4 MiB, so this is a pure CPU guard
// for a pathological value, set well above anything those caps can express.
const MAX_VALUE_NODES = 1_500_000;

function sanitizeValue(value, depth = 0, counter = { n: 0 }) {
  if (depth > MAX_VALUE_DEPTH) throw new Error("An op value is nested too deeply.");
  counter.n += 1;
  if (counter.n > MAX_VALUE_NODES) throw new Error("An op value is too large.");
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol") return null;
    return value;
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) out.push(sanitizeValue(item, depth + 1, counter));
    return out;
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (!isSafeSegment(key)) continue;
    setOwn(out, key, sanitizeValue(value[key], depth + 1, counter));
  }
  return out;
}

function clone(value) {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch (error) {
      // Fall back to JSON below.
    }
  }
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasIds(array) {
  return Array.isArray(array) && array.every((item) => item && typeof item === "object" && typeof item.id === "string" && item.id);
}

function stateFor(doc, base) {
  let state = docStates.get(doc);
  if (state) return state;
  const inherited = base ? docStates.get(base) : null;
  state = {
    stamps: inherited ? new Map(inherited.stamps) : new Map(),
    tombstones: inherited ? new Map(inherited.tombstones) : new Map(),
  };
  if (doc && typeof doc === "object") docStates.set(doc, state);
  return state;
}

export function nextLamport() {
  clock = Math.max(clock + 1, Date.now());
  return clock;
}

export function compareStamp(left, right) {
  const a = left && Number.isFinite(Number(left.l)) ? Number(left.l) : 0;
  const b = right && Number.isFinite(Number(right.l)) ? Number(right.l) : 0;
  if (a !== b) return a - b;
  const aa = left && typeof left.a === "string" ? left.a : "";
  const bb = right && typeof right.a === "string" ? right.a : "";
  if (aa === bb) return 0;
  return aa < bb ? -1 : 1;
}

function stampNewer(incoming, current) {
  return !current || compareStamp(incoming, current) > 0;
}

function segments(path) {
  return String(path)
    .split("/")
    .filter(Boolean);
}

function pathJoin(...parts) {
  return parts.filter((part) => part !== "").join("/");
}

function encodePathSegment(value) {
  return String(value);
}

function fractionalKey(left, right) {
  const a = Number.isFinite(left) ? left : 0;
  const b = Number.isFinite(right) ? right : a + 2;
  return (a + b) / 2;
}

/**
 * Validate and normalize an op array. Throws an Error with a short message on
 * anything malformed; callers turn that into 400.
 */
export function validateOps(input) {
  if (!Array.isArray(input)) throw new Error("ops must be an array.");
  if (input.length > MAX_OPS) throw new Error(`A batch can hold at most ${MAX_OPS} ops.`);
  const out = [];
  for (const raw of input) {
    if (!isPlainObject(raw)) throw new Error("Each op must be an object.");
    const k = raw.k;
    if (k !== "set" && k !== "ins" && k !== "del") throw new Error("An op kind must be set, ins or del.");
    if (typeof raw.p !== "string" || !raw.p || raw.p.length > MAX_PATH) throw new Error("An op needs a short path.");
    const parts = raw.p.split("/");
    if (parts.some((part) => !part || part === "." || part === ".." || /\s/.test(part))) {
      throw new Error("An op path has an invalid segment.");
    }
    if (!parts.every(isSafeSegment)) {
      throw new Error("An op path may not reach the prototype chain.");
    }
    const s = raw.s;
    if (!isPlainObject(s) || !Number.isFinite(Number(s.l)) || typeof s.a !== "string" || !s.a) {
      throw new Error("An op needs a stamp { l, a }.");
    }
    const op = { k, p: raw.p, s: { l: Number(s.l), a: s.a.slice(0, 80) } };
    if (k === "ins") {
      if (typeof raw.id !== "string" || !raw.id || raw.id.length > 120) throw new Error("An insert needs an id.");
      if (raw.o != null && typeof raw.o !== "string" && !Number.isFinite(Number(raw.o))) {
        throw new Error("An insert order must be a number or string.");
      }
      op.id = raw.id;
      if (raw.o != null) op.o = raw.o;
      if (raw.v === undefined) throw new Error("An insert needs a value.");
      // Cleaned here so an op that passes validation is already safe to apply
      // in every browser that receives it, not only on the server.
      op.v = sanitizeValue(raw.v);
    } else if (k === "set") {
      if (raw.v === undefined) throw new Error("A set needs a value.");
      op.v = sanitizeValue(raw.v);
    }
    out.push(op);
  }
  return out;
}

function getParent(root, pathParts) {
  let current = root;
  for (let index = 0; index < pathParts.length; index += 1) {
    const segment = pathParts[index];
    if (!current || typeof current !== "object") return null;
    if (Array.isArray(current)) {
      const found = current.find((item) => item && item.id === segment);
      if (!found) return null;
      current = found;
    } else {
      if (!isSafeSegment(segment) || !hasOwn(current, segment)) return null;
      current = current[segment];
    }
  }
  return current;
}

function assignPath(root, pathParts, value, state, stamp, create) {
  if (!pathParts.length) return null;
  if (!pathParts.every(isSafeSegment)) return null;
  let current = root;
  for (let index = 0; index < pathParts.length - 1; index += 1) {
    const segment = pathParts[index];
    if (Array.isArray(current)) {
      const found = current.find((item) => item && item.id === segment);
      if (!found) {
        if (!create) return null;
        const made = { id: segment };
        current.push(made);
        current = made;
      } else {
        current = found;
      }
    } else {
      if (!isPlainObject(current[segment])) {
        if (!create) return null;
        setOwn(current, segment, /^\d+$/.test(pathParts[index + 1]) ? [] : {});
      }
      current = current[segment];
    }
  }
  const key = pathParts[pathParts.length - 1];
  const pathKey = pathParts.join("/");
  if (!stampNewer(stamp, state.stamps.get(pathKey))) return null;
  state.stamps.set(pathKey, stamp);
  if (Array.isArray(current)) {
    const found = current.find((item) => item && item.id === key);
    if (found) found.value = value;
    else current.push({ id: key, value });
  } else {
    if (value === null && key.startsWith("~")) delete current[key.slice(1)];
    else setOwn(current, key, value);
  }
  return value;
}

function insertIndex(array, order) {
  const numeric = Number(order);
  if (!Number.isFinite(numeric)) return array.length;
  let index = 0;
  while (index < array.length && index < numeric) index += 1;
  return index;
}

function applySet(doc, op, state) {
  const parts = segments(op.p);
  if (!parts.length) return;
  if (!parts.every(isSafeSegment)) return;
  const parent = getParent(doc, parts.slice(0, -1));
  if (!parent) return;
  const key = parts[parts.length - 1];
  const pathKey = parts.join("/");
  if (!stampNewer(op.s, state.stamps.get(pathKey))) return;
  state.stamps.set(pathKey, op.s);
  if (Array.isArray(parent)) {
    const found = parent.find((item) => item && item.id === key);
    if (found) {
      // Merge only own, safe keys into an existing element.
      const patch = sanitizeValue(isPlainObject(op.v) ? op.v : { value: op.v });
      for (const patchKey of Object.keys(patch)) {
        if (!isSafeSegment(patchKey)) continue;
        setOwn(found, patchKey, patch[patchKey]);
      }
    } else {
      parent.push(sanitizeValue(op.v));
    }
  } else if (isPlainObject(parent)) {
    if (op.v === null) delete parent[key];
    else setOwn(parent, key, sanitizeValue(op.v));
  }
}

function applyInsert(doc, op, state) {
  const parts = segments(op.p);
  if (!parts.every(isSafeSegment)) return;
  const parent = getParent(doc, parts);
  if (!Array.isArray(parent)) return;
  const tombKey = pathJoin(op.p, op.id);
  const tomb = state.tombstones.get(tombKey);
  if (tomb && !stampNewer(op.s, tomb)) return;
  const existing = parent.findIndex((item) => item && item.id === op.id);
  if (existing >= 0) return;
  const cleaned = sanitizeValue(op.v);
  const value = cleaned && typeof cleaned === "object" ? cleaned : { value: cleaned };
  if (!value.id) setOwn(value, "id", op.id);
  const index = insertIndex(parent, op.o);
  parent.splice(index, 0, value);
  state.stamps.set(tombKey, op.s);
}

function applyDelete(doc, op, state) {
  const parts = segments(op.p);
  if (!parts.length) return;
  if (!parts.every(isSafeSegment)) return;
  const pathKey = parts.join("/");
  const tomb = state.tombstones.get(pathKey);
  if (tomb && !stampNewer(op.s, tomb)) return;
  state.tombstones.set(pathKey, op.s);
  state.stamps.set(pathKey, op.s);
  const parent = getParent(doc, parts.slice(0, -1));
  if (!parent) return;
  const key = parts[parts.length - 1];
  if (Array.isArray(parent)) {
    const index = parent.findIndex((item) => item && item.id === key);
    if (index >= 0) parent.splice(index, 1);
  } else if (isPlainObject(parent)) {
    delete parent[key];
  }
}

/**
 * Apply ops to a copy of doc. Remote applications never touch the caller's
 * document object, and never add an undo entry by themselves.
 */
export function applyOps(doc, ops, options = {}) {
  const base = doc && typeof doc === "object" ? doc : {};
  const next = clone(base);
  const state = stateFor(next, base);
  const list = Array.isArray(ops) ? ops : [];
  for (const op of list) {
    if (!op || typeof op !== "object") continue;
    // One malformed op from the network must not abort the batch that the rest
    // of the page depends on: it is skipped, and the others still land.
    try {
      if (op.k === "set") applySet(next, op, state);
      else if (op.k === "ins") applyInsert(next, op, state);
      else if (op.k === "del") applyDelete(next, op, state);
    } catch (error) {
      continue;
    }
  }
  return next;
}

function diffObject(prev, next, path, ops, stamp) {
  const prevObj = isPlainObject(prev) ? prev : {};
  const nextObj = isPlainObject(next) ? next : {};
  const keys = new Set([...Object.keys(prevObj), ...Object.keys(nextObj)]);
  for (const key of keys) {
    const childPath = pathJoin(path, key);
    const a = prevObj[key];
    const b = nextObj[key];
    if (a === undefined && b !== undefined) {
      ops.push({ k: "set", p: childPath, v: clone(b), s: stamp });
    } else if (b === undefined) {
      ops.push({ k: "del", p: childPath, s: stamp });
    } else if (Array.isArray(a) && Array.isArray(b) && hasIds(a) && hasIds(b)) {
      diffArray(a, b, childPath, key, ops, stamp);
    } else if (isPlainObject(a) && isPlainObject(b)) {
      diffObject(a, b, childPath, ops, stamp);
    } else if (JSON.stringify(a) !== JSON.stringify(b)) {
      ops.push({ k: "set", p: childPath, v: clone(b), s: stamp });
    }
  }
}

function diffArray(prev, next, path, key, ops, stamp) {
  const prevMap = new Map(prev.map((item) => [item.id, item]));
  const nextMap = new Map(next.map((item) => [item.id, item]));
  const atomic = ATOMIC_ARRAYS.has(key);
  for (const item of next) {
    const old = prevMap.get(item.id);
    const childPath = pathJoin(path, item.id);
    if (!old) {
      const index = next.findIndex((entry) => entry.id === item.id);
      const before = index > 0 ? prev.findIndex((entry) => entry.id === next[index - 1].id) : -1;
      const after = index < next.length - 1 ? prev.findIndex((entry) => entry.id === next[index + 1].id) : prev.length;
      const left = before >= 0 ? before : -1;
      const right = after >= 0 ? after : prev.length;
      const order = fractionalKey(left, right);
      ops.push({ k: "ins", p: path, id: item.id, o: order, v: clone(item), s: stamp });
      continue;
    }
    if (atomic) {
      if (JSON.stringify(old) !== JSON.stringify(item)) {
        ops.push({ k: "set", p: childPath, v: clone(item), s: stamp });
      }
    } else if (isPlainObject(old) && isPlainObject(item)) {
      diffObject(old, item, childPath, ops, stamp);
    } else if (JSON.stringify(old) !== JSON.stringify(item)) {
      ops.push({ k: "set", p: childPath, v: clone(item), s: stamp });
    }
  }
  for (const item of prev) {
    if (nextMap.has(item.id)) continue;
    ops.push({ k: "del", p: pathJoin(path, item.id), s: stamp });
  }
}

/**
 * Difference between two committed page documents, as ops. The caller chooses
 * the stamp clock and actor; a new Lamport value is used when l is omitted.
 */
export function diffPage(prev, next, options = {}) {
  if (JSON.stringify(prev) === JSON.stringify(next)) return [];
  const actor = typeof options.actor === "string" && options.actor ? options.actor : "local";
  const l = Number.isFinite(Number(options.l)) ? Number(options.l) : nextLamport();
  const stamp = { l, a: actor };
  const ops = [];
  if (isPlainObject(prev) && isPlainObject(next)) {
    diffObject(prev, next, "", ops, stamp);
  } else if (Array.isArray(prev) && Array.isArray(next) && hasIds(prev) && hasIds(next)) {
    diffArray(prev, next, "", "root", ops, stamp);
  } else if (JSON.stringify(prev) !== JSON.stringify(next)) {
    ops.push({ k: "set", p: "doc", v: clone(next), s: stamp });
  }
  return ops;
}

export function opPath(op) {
  return op && typeof op.p === "string" ? op.p : "";
}
