// Screens — the AI channel.
//
// Everything an agent does is a command on the .ui document: it lands on the
// undo stack and in a log the person can read. window.uiAgent mirrors
// window.paintAgent, so the same kind of agent can paint a picture or build a
// screen.

import {
  ALIGN,
  JUSTIFY,
  UI_FORMAT,
  UI_NODE_TYPES,
  UI_VERSION,
  applyStylePatch,
  cloneDoc,
  createNode,
  defaultTokens,
  detachInstance,
  findComponent,
  findNodePath,
  nodeLockInfo,
  normalizeComponent,
  normalizeStyle,
  normalizeUiDocument,
  screenById,
  uid,
} from "./ui-model.js";
import { normalizePage, paintPageFor, resizeScreenGeometry, setPageSize, sizingOf } from "./page.js";

const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\)|[a-z]{3,20})$/i;

function isColorValue(value) {
  return typeof value === "string" && COLOR_RE.test(value.trim());
}

export const UI_COMMANDS = [
  "screen",
  "updateScreen",
  "deleteScreen",
  "node",
  "update",
  "move",
  "resize",
  "remove",
  "duplicate",
  "token",
  "component",
  "variant",
  "insert",
  "detach",
];

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const num = (value, fallback) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const round2 = (value) => Math.round(value * 100) / 100;
const UNSAFE_TOKEN_KEYS = new Set([...Object.getOwnPropertyNames(Object.prototype), "prototype"]);

function setOwn(object, key, value) {
  Object.defineProperty(object, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function opOf(command) {
  if (!command || typeof command !== "object" || Array.isArray(command)) {
    throw new Error('A command must be an object, like { "op": "node", "type": "text", "text": "Hello" }.');
  }
  const op = command.op || command.type || command.command;
  if (!op) throw new Error(`Every command needs an op. One of: ${UI_COMMANDS.join(", ")}.`);
  if (op === "add") return "node";
  if (op === "delete") return "remove";
  return String(op);
}

function componentsMap(doc) {
  return new Map((doc.components || []).map((component) => [component.id, component]));
}

function seenNodeIds(doc) {
  const seen = new Set();
  const visit = (nodes) => {
    for (const node of nodes || []) {
      seen.add(node.id);
      if (Array.isArray(node.children)) visit(node.children);
    }
  };
  for (const screen of doc.screens || []) visit(screen.nodes);
  return seen;
}

function requirePath(doc, id) {
  const wanted = typeof id === "string" ? id.trim() : "";
  if (!wanted) throw new Error("This command needs a node id.");
  const path = findNodePath(doc, wanted);
  if (!path) throw new Error(`Unknown node id ${JSON.stringify(id)}.`);
  return path;
}

function requireScreen(doc, id) {
  const screen = id ? screenById(doc, id) : doc.screens[0];
  if (!screen) throw new Error("This document has no screen.");
  if (id && screen.id !== id) throw new Error(`Unknown screenId ${JSON.stringify(id)}.`);
  return screen;
}

function insertionList(doc, command) {
  if (command.parentId) {
    const parent = requirePath(doc, command.parentId);
    if (parent.node.type !== "frame" && parent.node.type !== "stack") {
      throw new Error(`parentId "${command.parentId}" is a ${parent.node.type}; children need a frame or stack.`);
    }
    const lock = nodeLockInfo(parent.screen, parent.node.id);
    if (lock.locked) {
      throw new Error(`"${parent.node.name}" is locked. Unlock it in Layers first.`);
    }
    if (!Array.isArray(parent.node.children)) parent.node.children = [];
    return { list: parent.node.children, screen: parent.screen, parentId: parent.node.id };
  }
  const screen = requireScreen(doc, command.screenId || command.screen);
  if (screen.locked === true) {
    throw new Error(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
  }
  return { list: screen.nodes, screen, parentId: null };
}

function requireNodeUnlocked(path) {
  const lock = nodeLockInfo(path.screen, path.node.id);
  if (lock.locked) {
    throw new Error(`"${path.node.name || path.node.id}" is locked. Unlock it in Layers first.`);
  }
  return lock;
}

function lockedPaintSource(doc, node, screenId) {
  if (!node || !node.paintLayerId) return null;
  const page = doc && doc.format === "page" ? paintPageFor(doc, screenId) : doc;
  if (!page || !Array.isArray(page.layers)) return null;
  const layer = page.layers.find((item) => item.id === node.paintLayerId);
  return layer && layer.locked === true ? layer : null;
}

function defaultRect(command, type, screen, list, defaults) {
  const raw = command.rect && typeof command.rect === "object" ? command.rect : {};
  const w = num(raw.w, num(command.w, defaults.w));
  const h = num(raw.h, num(command.h, defaults.h));
  const offset = list.length % 6;
  const x = num(raw.x, Math.round(screen.width * 0.08) + offset * 14);
  const y = num(raw.y, Math.round(screen.height * 0.12) + offset * 18);
  return { x: round2(x), y: round2(y), w: round2(w), h: round2(h) };
}

/* ------------------------------------------------------------- commands */

function screenCommand(doc, command) {
  let id = typeof command.id === "string" && command.id.trim() ? command.id.trim() : uid("screen");
  if (doc.screens.some((screen) => screen.id === id)) {
    if (command.id) throw new Error(`A screen with the id ${JSON.stringify(id)} already exists.`);
    id = uid("screen");
  }
  const sizing = sizingOf(doc);
  let width;
  let height;
  if (sizing.linked) {
    width = Math.round(clamp(num(command.width, doc.canvas.width), 120, 2400));
    height = Math.round(clamp(num(command.height, doc.canvas.height), 120, 2400));
    const needsResize =
      doc.canvas.width !== width ||
      doc.canvas.height !== height ||
      (doc.screens || []).some((screen) => screen.width !== width || screen.height !== height);
    if (needsResize) {
      if ((doc.screens || []).some((screen) => screen.locked === true)) {
        throw new Error("A screen is locked. Unlock it in Layers before resizing the linked page.");
      }
      setPageSize(doc, width, height, { linked: true, scale: sizing.scale });
    }
  } else {
    width = Math.round(clamp(num(command.width, 390), 120, 2400));
    height = Math.round(clamp(num(command.height, 844), 120, 2400));
  }
  const raw = {
    id,
    name: command.name || `Screen ${doc.screens.length + 1}`,
    width,
    height,
    background: typeof command.background === "string" ? command.background : "$color.canvas",
    visible: command.visible === false ? false : undefined,
    locked: command.locked === true ? true : undefined,
    nodes: [],
  };
  const screen = normalizeUiDocument(
    {
      format: UI_FORMAT,
      version: UI_VERSION,
      name: doc.name,
      tokens: doc.tokens,
      components: doc.components,
      screens: [raw],
    },
    { repair: false },
  ).screens[0];
  doc.screens.push(screen);
  return { op: "screen", screenId: screen.id, screen: screen.name, width: screen.width, height: screen.height };
}

function updateScreenCommand(doc, command) {
  const screen = requireScreen(doc, command.screenId || command.id);
  if (screen.locked === true) {
    throw new Error(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
  }
  const sizing = sizingOf(doc);
  if (command.width != null || command.height != null) {
    const width = Math.round(clamp(num(command.width, screen.width), 120, 2400));
    const height = Math.round(clamp(num(command.height, screen.height), 120, 2400));
    if (sizing.linked) {
      if ((doc.screens || []).some((item) => item.locked === true && item.id !== screen.id)) {
        throw new Error("A screen is locked. Unlock it in Layers before resizing the linked page.");
      }
      setPageSize(doc, width, height, { linked: true, scale: sizing.scale });
    } else {
      resizeScreenGeometry(screen, width, height, sizing.scale);
    }
  }
  if (typeof command.name === "string" && command.name.trim()) screen.name = command.name.trim().slice(0, 60);
  if (typeof command.background === "string" && command.background.trim()) {
    screen.background = command.background.trim();
  }
  if (typeof command.visible === "boolean") {
    if (command.visible === false) screen.visible = false;
    else delete screen.visible;
  }
  if (typeof command.locked === "boolean") {
    if (command.locked === true) screen.locked = true;
    else delete screen.locked;
  }
  return { op: "updateScreen", screenId: screen.id, screen: screen.name };
}

function deleteScreenCommand(doc, command) {
  const screen = doc.screens.find((item) => item.id === command.screenId);
  if (!screen) throw new Error(`Unknown screenId ${JSON.stringify(command.screenId)}.`);
  if (screen.locked === true) {
    throw new Error(`Screen "${screen.name}" is locked. Unlock it in Layers first.`);
  }
  if (doc.screens.length <= 1) throw new Error("A document needs at least one screen.");
  doc.screens = doc.screens.filter((item) => item.id !== screen.id);
  return { op: "deleteScreen", screenId: screen.id, screen: screen.name };
}

function nodeCommand(doc, command) {
  const type = String(command.type || command.nodeType || "text").toLowerCase();
  if (type === "instance" && !command.componentId) {
    throw new Error('An instance needs a componentId. Use { "op": "insert", "componentId": "…" }.');
  }
  if (!UI_NODE_TYPES.includes(type)) {
    throw new Error(`Unknown node type ${JSON.stringify(type)}. Use ${UI_NODE_TYPES.join(", ")}.`);
  }
  const target = insertionList(doc, command);
  const seen = seenNodeIds(doc);
  const base = createNode(type, {
    id: command.id,
    name: command.name,
    text: command.text,
    src: command.src,
    paintLayerId: command.paintLayerId,
    style: command.style,
    props: command.props,
    componentId: command.componentId,
    variantId: command.variantId,
  });
  const defaults = { w: base.rect.w, h: base.rect.h };
  base.rect = defaultRect(command, type, target.screen, target.list, defaults);
  const node = normalizeNodeForInsert(doc, base, seen);
  target.list.push(node);
  return {
    op: "node",
    id: node.id,
    type: node.type,
    screenId: target.screen.id,
    parentId: target.parentId,
    x: node.rect.x,
    y: node.rect.y,
    w: node.rect.w,
    h: node.rect.h,
  };
}

function normalizeNodeForInsert(doc, rawNode, seen) {
  const normalized = normalizeUiDocument(
    {
      format: UI_FORMAT,
      version: UI_VERSION,
      name: doc.name,
      tokens: doc.tokens,
      components: doc.components,
      screens: [
        {
          id: "scratch",
          name: "Scratch",
          width: 100,
          height: 100,
          nodes: [{ ...rawNode, id: rawNode.id && !seen.has(rawNode.id) ? rawNode.id : uid(rawNode.type) }],
        },
      ],
    },
    { repair: false },
  ).screens[0].nodes[0];
  return normalized;
}

function updateCommand(doc, command) {
  const path = requirePath(doc, command.id || command.nodeId);
  requireNodeUnlocked(path);
  const node = path.node;
  const lockedLayer = lockedPaintSource(doc, node, path.screen.id);
  if (
    lockedLayer &&
    ("paintLayerId" in command || typeof command.src === "string" || command.visible === false)
  ) {
    throw new Error(`Paint layer "${lockedLayer.name}" is locked. Unlock it in Layers first.`);
  }
  if (typeof command.name === "string" && command.name.trim()) node.name = command.name.trim().slice(0, 60);
  if (typeof command.text === "string" && (node.type === "text" || node.type === "button")) node.text = command.text;
  if (typeof command.src === "string" && (node.type === "image" || node.type === "instance")) {
    const next = command.src.trim();
    if (next) node.src = next;
    else delete node.src;
  }
  if ((node.type === "image" || node.type === "instance") && "paintLayerId" in command) {
    if (typeof command.paintLayerId === "string" && command.paintLayerId.trim()) {
      node.paintLayerId = command.paintLayerId.trim();
    } else {
      delete node.paintLayerId;
    }
  }
  if (command.rect && typeof command.rect === "object") {
    const rect = command.rect;
    if (rect.x != null) node.rect.x = round2(clamp(num(rect.x, node.rect.x), -4000, 8000));
    if (rect.y != null) node.rect.y = round2(clamp(num(rect.y, node.rect.y), -4000, 8000));
    if (rect.w != null) node.rect.w = round2(clamp(num(rect.w, node.rect.w), 1, 4000));
    if (rect.h != null) node.rect.h = round2(clamp(num(rect.h, node.rect.h), 1, 4000));
  }
  if (command.width != null) node.rect.w = round2(clamp(num(command.width, node.rect.w), 1, 4000));
  if (command.height != null) node.rect.h = round2(clamp(num(command.height, node.rect.h), 1, 4000));
  if (command.style && typeof command.style === "object") {
    node.style = applyStylePatch(node.style || {}, normalizeStyle(command.style, { patch: true }));
  }
  if (node.type === "instance") {
    if (command.props && typeof command.props === "object") {
      const next = { ...(node.props || {}) };
      for (const [key, value] of Object.entries(command.props)) {
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
          next[key] = String(value);
        }
      }
      node.props = next;
    }
    if (typeof command.componentId === "string" && command.componentId.trim()) {
      const component = findComponent(doc, command.componentId.trim());
      if (!component) throw new Error(`Unknown componentId ${JSON.stringify(command.componentId)}.`);
      node.componentId = component.id;
      node.variantId = component.variants[0] ? component.variants[0].id : "default";
    }
    if (typeof command.variantId === "string" && command.variantId.trim()) {
      const component = findComponent(doc, node.componentId);
      if (!component) throw new Error(`Unknown componentId ${JSON.stringify(node.componentId)}.`);
      const variant = component.variants.find((item) => item.id === command.variantId);
      if (!variant) {
        throw new Error(
          `Unknown variantId ${JSON.stringify(command.variantId)} on ${component.name}. Variants: ${component.variants
            .map((item) => item.id)
            .join(", ")}.`,
        );
      }
      node.variantId = variant.id;
    }
  }
  if (typeof command.visible === "boolean") {
    if (command.visible === false) node.visible = false;
    else delete node.visible;
  }
  if (typeof command.locked === "boolean") {
    if (command.locked === true) node.locked = true;
    else delete node.locked;
  }
  return { op: "update", id: node.id, type: node.type, name: node.name };
}

function moveCommand(doc, command) {
  const path = requirePath(doc, command.id || command.nodeId);
  requireNodeUnlocked(path);
  const node = path.node;
  const x = command.x != null ? num(command.x, node.rect.x) : node.rect.x + num(command.dx, 0);
  const y = command.y != null ? num(command.y, node.rect.y) : node.rect.y + num(command.dy, 0);
  node.rect.x = round2(clamp(x, -4000, 8000));
  node.rect.y = round2(clamp(y, -4000, 8000));
  return { op: "move", id: node.id, x: node.rect.x, y: node.rect.y };
}

function resizeCommand(doc, command) {
  const path = requirePath(doc, command.id || command.nodeId);
  requireNodeUnlocked(path);
  const node = path.node;
  node.rect.w = round2(clamp(num(command.w, node.rect.w), 1, 4000));
  node.rect.h = round2(clamp(num(command.h, node.rect.h), 1, 4000));
  return { op: "resize", id: node.id, w: node.rect.w, h: node.rect.h };
}

function removeCommand(doc, command) {
  const path = requirePath(doc, command.id || command.nodeId);
  requireNodeUnlocked(path);
  if (path.node.type === "image" || path.node.type === "instance") {
    const lockedLayer = lockedPaintSource(doc, path.node, path.screen.id);
    if (lockedLayer) {
      throw new Error(`Paint layer "${lockedLayer.name}" is locked. Unlock it in Layers first.`);
    }
  }
  path.list.splice(path.index, 1);
  return { op: "remove", id: path.node.id, type: path.node.type, name: path.node.name };
}

function reIdTree(node, prefix) {
  node.id = uid(prefix);
  if (Array.isArray(node.children)) node.children.forEach((child) => reIdTree(child, child.type));
}

function duplicateCommand(doc, command) {
  const path = requirePath(doc, command.id || command.nodeId);
  requireNodeUnlocked(path);
  const copy = cloneDoc(path.node);
  reIdTree(copy, copy.type);
  copy.rect.x = round2(copy.rect.x + 16);
  copy.rect.y = round2(copy.rect.y + 16);
  if (copy.name && !/\bcopy\b/i.test(copy.name)) copy.name = `${copy.name} copy`.slice(0, 60);
  path.list.splice(path.index + 1, 0, copy);
  return { op: "duplicate", id: copy.id, from: path.node.id, type: copy.type };
}

function tokenCommand(doc, command) {
  const group = typeof command.group === "string" ? command.group.trim() : "";
  const name = typeof command.name === "string" ? command.name.trim() : "";
  if (!group || !name) throw new Error("token needs a group and a name, such as color / accent.");
  if (
    !/^[a-z0-9-]+$/i.test(group) ||
    !/^[a-z0-9-]+$/i.test(name) ||
    UNSAFE_TOKEN_KEYS.has(group) ||
    UNSAFE_TOKEN_KEYS.has(name)
  ) {
    throw new Error("Token groups and names may only use letters, digits and dashes, and may not name the prototype chain.");
  }
  if (!doc.tokens || typeof doc.tokens !== "object" || Array.isArray(doc.tokens)) {
    throw new Error("This document has no token groups.");
  }
  if (!Object.prototype.hasOwnProperty.call(doc.tokens, group)) setOwn(doc.tokens, group, {});
  const bucket = doc.tokens[group];
  if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) {
    throw new Error(`Token group ${group} is not a group of values.`);
  }
  const numeric = group === "space" || group === "radius" || group === "size";
  let value;
  if (numeric) {
    const number = num(command.value, Number.parseFloat(command.value));
    if (!Number.isFinite(number)) throw new Error(`token ${group}.${name} needs a number.`);
    value = round2(clamp(number, 0, 2000));
  } else {
    if (typeof command.value !== "string" || !command.value.trim()) {
      throw new Error(`token ${group}.${name} needs a value.`);
    }
    value = command.value.trim();
    if (group === "color" && !isColorValue(value) && !value.startsWith("$")) {
      throw new Error(`Not a colour for ${group}.${name}: ${JSON.stringify(command.value)}.`);
    }
  }
  setOwn(bucket, name, value);
  return { op: "token", group, name, value };
}

function componentCommand(doc, command) {
  const path = requirePath(doc, command.nodeId || command.id);
  requireNodeUnlocked(path);
  const name = typeof command.name === "string" && command.name.trim() ? command.name.trim() : path.node.name;
  const { component, instance } = makeComponent(doc, path, { ...command, name });
  return { op: "component", componentId: component.id, component: component.name, instanceId: instance.id };
}

function makeComponent(doc, path, options) {
  // Same behaviour as makeComponentFromNode, called with an already-found path.
  const original = path.node;
  if (original.type === "instance") {
    throw new Error("An instance cannot become a component. Select a frame, stack or other node.");
  }
  let componentId = typeof options.id === "string" && options.id.trim() ? options.id.trim() : uid("cmp");
  if (doc.components.some((component) => component.id === componentId)) {
    throw new Error(`A component with the id ${JSON.stringify(componentId)} already exists.`);
  }
  const name = typeof options.name === "string" && options.name.trim() ? options.name.trim().slice(0, 60) : original.name;
  const template = cloneDoc(original);
  template.rect.x = 0;
  template.rect.y = 0;
  const reId = (node, isRoot) => {
    node.id = isRoot ? `${componentId}-root` : uid("tpl");
    if (Array.isArray(node.children)) node.children.forEach((child) => reId(child, false));
  };
  reId(template, true);
  const component = normalizeComponent(
    {
      id: componentId,
      name,
      description: typeof options.description === "string" ? options.description : "Made from a selection.",
      root: template,
      variants: [{ id: "default", name: "Default", props: {}, style: {} }],
    },
    { components: componentsMap(doc) },
  );
  doc.components.push(component);
  const instance = {
    id: original.id,
    type: "instance",
    name,
    rect: { ...original.rect },
    style: {},
    componentId,
    variantId: "default",
    props: {},
  };
  path.list[path.index] = instance;
  return { component, instance };
}

function detachCommand(doc, command) {
  const path = requirePath(doc, command.id || command.nodeId);
  requireNodeUnlocked(path);
  if (path.node.type !== "instance") {
    throw new Error("Only a component instance can be detached.");
  }
  return detachInstance(doc, path.node.id);
}

function variantCommand(doc, command) {
  const component = findComponent(doc, command.componentId);
  if (!component) {
    throw new Error(`Unknown componentId ${JSON.stringify(command.componentId)}.`);
  }
  const base = command.from
    ? component.variants.find((variant) => variant.id === command.from)
    : component.variants[0];
  if (command.from && !base) {
    throw new Error(`Unknown variantId ${JSON.stringify(command.from)} on ${component.name}.`);
  }
  const id = typeof command.id === "string" && command.id.trim() ? command.id.trim() : uid("variant");
  if (component.variants.some((variant) => variant.id === id)) {
    throw new Error(`A variant with the id ${JSON.stringify(id)} already exists on ${component.name}.`);
  }
  const props = { ...((base && base.props) || {}) };
  if (command.props && typeof command.props === "object") {
    for (const [key, value] of Object.entries(command.props)) {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        props[key] = String(value);
      }
    }
  }
  const variant = {
    id,
    name: typeof command.name === "string" && command.name.trim() ? command.name.trim().slice(0, 40) : `Variant ${component.variants.length + 1}`,
    props,
    style: applyStylePatch(base ? base.style : {}, normalizeStyle(command.style || {}, { patch: true })),
    textStyle: applyStylePatch(base ? base.textStyle : {}, normalizeStyle(command.textStyle || {}, { patch: true })),
  };
  component.variants.push(variant);
  return { op: "variant", componentId: component.id, variantId: variant.id, variant: variant.name };
}

function insertCommand(doc, command) {
  const component = findComponent(doc, command.componentId);
  if (!component) {
    throw new Error(`Unknown componentId ${JSON.stringify(command.componentId)}.`);
  }
  const wanted = typeof command.variantId === "string" ? command.variantId : "";
  const variant = wanted ? component.variants.find((item) => item.id === wanted) : component.variants[0];
  if (wanted && !variant) {
    throw new Error(
      `Unknown variantId ${JSON.stringify(wanted)} on ${component.name}. Variants: ${component.variants
        .map((item) => item.id)
        .join(", ")}.`,
    );
  }
  const target = insertionList(doc, command);
  const seen = seenNodeIds(doc);
  const rect = defaultRect(command, "instance", target.screen, target.list, {
    w: component.root.rect.w,
    h: component.root.rect.h,
  });
  const raw = createNode("instance", {
    id: command.id && !seen.has(command.id) ? command.id : uid("instance"),
    name: command.name || component.name,
    rect,
    componentId: component.id,
    variantId: variant ? variant.id : "",
    props: command.props,
    paintLayerId: command.paintLayerId,
    src: command.src,
  });
  const node = normalizeNodeForInsert(doc, raw, seen);
  target.list.push(node);
  return {
    op: "insert",
    id: node.id,
    componentId: component.id,
    variantId: node.variantId,
    screenId: target.screen.id,
    parentId: target.parentId,
  };
}

export function applyUiCommand(doc, command) {
  const op = opOf(command);
  switch (op) {
    case "screen":
      return screenCommand(doc, command);
    case "updateScreen":
      return updateScreenCommand(doc, command);
    case "deleteScreen":
      return deleteScreenCommand(doc, command);
    case "node":
      return nodeCommand(doc, command);
    case "update":
      return updateCommand(doc, command);
    case "move":
      return moveCommand(doc, command);
    case "resize":
      return resizeCommand(doc, command);
    case "remove":
      return removeCommand(doc, command);
    case "duplicate":
      return duplicateCommand(doc, command);
    case "token":
      return tokenCommand(doc, command);
    case "component":
      return componentCommand(doc, command);
    case "variant":
      return variantCommand(doc, command);
    case "insert":
      return insertCommand(doc, command);
    case "detach":
      return detachCommand(doc, command);
    default:
      throw new Error(`Unknown command "${op}". Use one of: ${UI_COMMANDS.join(", ")}.`);
  }
}

export function normalizeUiScript(input) {
  if (!input || typeof input !== "object") {
    throw new Error('A script is JSON: { "format": "ui-commands", "commands": [ … ] }.');
  }
  const commands = Array.isArray(input) ? input : Array.isArray(input.commands) ? input.commands : null;
  if (!commands) throw new Error('A script needs a "commands" array.');
  if (!commands.length) throw new Error("This script has no commands.");
  commands.forEach((command, index) => {
    try {
      const op = opOf(command);
      if (!UI_COMMANDS.includes(op)) {
        throw new Error(`Unknown command "${op}". Use one of: ${UI_COMMANDS.join(", ")}.`);
      }
    } catch (error) {
      throw new Error(`commands[${index}]: ${error.message}`);
    }
  });
  return commands;
}

/** Apply a whole script inside one change; failed commands are reported, not thrown. */
export function applyUiScript(doc, commands) {
  const errors = [];
  const results = [];
  commands.forEach((command, index) => {
    try {
      results.push(applyUiCommand(doc, command));
    } catch (error) {
      errors.push({ index, message: error.message });
    }
  });
  return { errors, results };
}

/* ----------------------------------------------------------------- agent */

export class UiAgent {
  constructor({ store, notify }) {
    this.store = store;
    this.notify = notify || (() => {});
    this.entries = [];
    this.count = 0;
    this.api = this.createApi();
  }

  record(op, ok, summary, error) {
    this.count += 1;
    const entry = {
      n: this.count,
      at: new Date().toISOString(),
      op,
      ok,
      summary: summary || "",
      error: error || "",
    };
    this.entries.unshift(entry);
    if (this.entries.length > 200) this.entries.pop();
    this.notify({ type: "log", entry });
    return entry;
  }

  run(command) {
    let op = "command";
    try {
      op = opOf(command);
      const result = this.store.change((doc) => applyUiCommand(doc, command), { agent: true });
      this.record(op, true, this.describeResult(result));
      return result;
    } catch (error) {
      this.record(op, false, error.message, error.message);
      throw error;
    }
  }

  describeResult(result) {
    if (!result) return "";
    switch (result.op) {
      case "screen":
        return `${result.screen} (${result.screenId})`;
      case "updateScreen":
        return result.screen;
      case "deleteScreen":
        return `removed ${result.screen}`;
      case "node":
        return `${result.type} ${result.id}`;
      case "insert":
        return `instance ${result.id}`;
      case "detach":
        return `detached ${result.name || result.id}`;
      case "update":
        return `${result.type} ${result.id}`;
      case "move":
        return `${result.id} → ${result.x}, ${result.y}`;
      case "resize":
        return `${result.id} → ${result.w} × ${result.h}`;
      case "remove":
        return `removed ${result.name || result.id}`;
      case "duplicate":
        return `${result.id} from ${result.from}`;
      case "token":
        return `${result.group}.${result.name} = ${result.value}`;
      case "component":
        return `${result.component} (${result.componentId})`;
      case "variant":
        return `${result.variant} on ${result.componentId}`;
      default:
        return result.op || "";
    }
  }

  createApi() {
    const agent = this;
    return {
      version: 1,
      describe: () => agent.describe(),
      schema: () => agent.schema(),
      starterScript: () => agent.starterScript(),
      document: () => cloneDoc(agent.store.doc),
      log: () => agent.entries.map((entry) => ({ ...entry })),
      screen: (options = {}) => agent.run({ op: "screen", ...options }),
      updateScreen: (options = {}) => agent.run({ op: "updateScreen", ...options }),
      deleteScreen: (screenId) => agent.run({ op: "deleteScreen", screenId }),
      add: (options = {}) => agent.run({ op: "node", ...options }),
      update: (options = {}) => agent.run({ op: "update", ...options }),
      move: (options = {}) => agent.run({ op: "move", ...options }),
      resize: (options = {}) => agent.run({ op: "resize", ...options }),
      remove: (id) => agent.run({ op: "remove", id }),
      duplicate: (id) => agent.run({ op: "duplicate", id }),
      token: (options = {}) => agent.run({ op: "token", ...options }),
      component: (options = {}) => agent.run({ op: "component", ...options }),
      variant: (options = {}) => agent.run({ op: "variant", ...options }),
      insert: (options = {}) => agent.run({ op: "insert", ...options }),
      detach: (id) => agent.run({ op: "detach", id }),
      undo: () => {
        const done = agent.store.undo();
        agent.record("undo", done, done ? "" : "nothing to undo", done ? "" : "Nothing to undo.");
        return done;
      },
      redo: () => {
        const done = agent.store.redo();
        agent.record("redo", done, done ? "" : "nothing to redo", done ? "" : "Nothing to redo.");
        return done;
      },
      load: (input) => {
        try {
          // A page holds both halves; older .ui files open through the same door.
          const doc = normalizePage(input, { repair: false });
          agent.store.setDocument(doc, { record: true });
          agent.record("load", true, `document ${doc.name}`);
          return doc;
        } catch (error) {
          agent.record("load", false, error.message, error.message);
          throw error;
        }
      },
    };
  }

  describe() {
    return `# uiAgent — Screens' AI channel

A .ui document is screens of nodes, tokens and components. Every call lands on
the person's undo stack and in the command log.

window.uiAgent
  .screen({ name?, width?, height?, background?, id? }) → screen
  .updateScreen({ screenId, name?, width?, height?, background? })
  .deleteScreen(screenId)
  .add({ type, screenId?, parentId?, rect?, name?, text?, src?, style?, width?, height? }) → node
  .update({ id, name?, text?, src?, rect?, style?, props?, variantId?, componentId? })
  .move({ id, x?, y?, dx?, dy? }) .resize({ id, w, h })
  .remove(id) .duplicate(id)
  .token({ group, name, value })
  .component({ nodeId, name?, description?, id? }) → a node becomes a component + instance
  .variant({ componentId, name?, from?, style?, textStyle?, props? })
  .insert({ componentId, variantId?, props?, rect?, screenId?, parentId? }) → instance
  .detach(id) → an instance becomes a resolved frame
  .undo() .redo()
  .document() → the .ui JSON
  .load(documentJson)
  .describe() .schema() .starterScript() .log()

Node types: frame, stack, text, button, rect, image, instance.
Coordinates are screen pixels: (0, 0) is the top-left of the screen.
Stacks lay their children out in a row or column: set direction, gap, padding,
align (start|center|end|stretch) and justify (start|center|end|between).
Children of a frame or of the screen use x/y; children of a stack do not.

Styles take a literal or a token reference: fill: "$color.accent",
padding: "$space.md", fontSize: "$size.title", color: "$color.ink",
radius: "$radius.pill", fontFamily: "$font.heading", border: { width: 1, color: "$color.line" }.
Token groups: color, space, radius, size, font. style: { border: null } removes a border.

Components have variants; template text uses placeholders like {label}. Insert an
instance with .insert({ componentId: "cmp-button", variantId: "primary", props: { label: "Go" } }).
Make a new component from any frame/stack/text node with .component({ nodeId }).
Detach an instance with .detach(id): it becomes an ordinary frame with its resolved
children, text and styles baked in, leaving the component and its variants unchanged.
The person can undo all of it, hide screens or edit anything you add.`;
  }

  schema() {
    return {
      format: "ui-commands",
      version: 1,
      commands: {
        screen: { id: "string?", name: "string?", width: "120…2400", height: "120…2400", background: "css colour | token" },
        updateScreen: { screenId: "string", name: "string?", width: "number?", height: "number?", background: "string?" },
        deleteScreen: { screenId: "string" },
        node: { type: UI_NODE_TYPES.join("|"), screenId: "string?", parentId: "string?", rect: "{x,y,w,h}?", name: "string?", text: "string?", src: "string?", style: "object?", width: "number?", height: "number?" },
        update: { id: "string", name: "string?", text: "string?", src: "string?", rect: "{x?,y?,w?,h?}?", style: "object?", props: "object?", variantId: "string?", componentId: "string?" },
        move: { id: "string", x: "number?", y: "number?", dx: "number?", dy: "number?" },
        resize: { id: "string", w: "number", h: "number" },
        remove: { id: "string" },
        duplicate: { id: "string" },
        token: { group: "color|space|radius|size|font|other", name: "string", value: "string|number" },
        component: { nodeId: "string", name: "string?", description: "string?", id: "string?" },
        variant: { componentId: "string", name: "string?", from: "string?", style: "object?", textStyle: "object?", props: "object?" },
        insert: { componentId: "string", variantId: "string?", props: "object?", rect: "{x,y,w,h}?", screenId: "string?", parentId: "string?" },
        detach: { id: "string" },
      },
      document: {
        format: "ui",
        version: UI_VERSION,
        tokens: "color, space, radius, size, font",
        components: "Array<{id,name,root,variants}>",
        screens: "Array<{id,name,width,height,background,nodes}>",
      },
      tokens: defaultTokens(),
      align: ALIGN,
      justify: JUSTIFY,
    };
  }

  starterScript() {
    const doc = this.store.doc;
    const screen = doc.screens[0] || { width: 390, height: 844 };
    const width = screen.width;
    return `// Build me. Run this in the browser console of the Screens preview.
const a = window.uiAgent;

a.screen({ name: "Kicker", width: 390, height: 844 });

a.add({
  type: "text",
  text: "Hello from the agent",
  rect: { x: ${Math.round(width * 0.1)}, y: ${Math.round(width * 0.25)}, w: ${Math.round(width * 0.8)}, h: 40 },
  style: { fontSize: "$size.title", color: "$color.ink", fontFamily: "$font.heading" }
});

a.insert({
  componentId: "cmp-button",
  variantId: "primary",
  props: { label: "Get started" },
  rect: { x: ${Math.round(width * 0.1)}, y: ${Math.round(width * 0.25) + 70}, w: 170, h: 48 }
});

a.token({ group: "color", name: "accent", value: "#2f6f8f" });
`;
  }

  logText() {
    return this.entries
      .map((entry) => `${entry.at.slice(11, 19)} ${entry.ok ? "ok " : "err"} ${entry.op} ${entry.summary}`)
      .join("\n");
  }
}
