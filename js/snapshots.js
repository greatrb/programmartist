// One page — history.
//
// Snapshots are named copies of the whole page kept on the device shelf (up to
// ten, newest first) with a timestamp and a small thumbnail of the painting
// and UI combined. Capturing a snapshot only clones the document; restoring
// one is the caller's undoable store change.

import { cloneDoc } from "./document.js";
import { uid } from "./ui-model.js";
import { ensureImages, renderDocument } from "./renderer.js";
import { drawUiPageOnCanvas } from "./ui-underlay.js";
import { paintDocFor } from "./page.js";
import { loadSnapshots, saveSnapshots } from "./storage.js";

export const MAX_SNAPSHOTS = 10;

function sanitizeSnapshots(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (out.length >= MAX_SNAPSHOTS) break;
    if (!item || typeof item !== "object" || !item.doc || typeof item.doc !== "object") continue;
    let id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : uid("snap");
    if (seen.has(id)) id = uid("snap");
    seen.add(id);
    out.push({
      id,
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim().slice(0, 80) : "Snapshot",
      at: typeof item.at === "string" && item.at ? item.at : new Date().toISOString(),
      thumbnail: typeof item.thumbnail === "string" ? item.thumbnail : "",
      doc: item.doc,
    });
  }
  return out;
}

function makeThumbnail(doc, screenId) {
  if (typeof document === "undefined" || !doc || !doc.canvas) return "";
  const screens = Array.isArray(doc.screens) ? doc.screens.filter((screen) => screen.visible !== false) : [];
  const screen = (screenId && screens.find((item) => item.id === screenId)) || screens[0] || null;
  const paintDoc = screen ? paintDocFor(doc, screen.id) : doc;
  const canvasWidth = paintDoc.canvas.width;
  const canvasHeight = paintDoc.canvas.height;
  if (!(canvasWidth > 0) || !(canvasHeight > 0)) return "";
  const scale = Math.min(180 / canvasWidth, 180 / canvasHeight);
  if (!(scale > 0)) return "";
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(canvasWidth * scale));
  canvas.height = Math.max(1, Math.round(canvasHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const s = canvas.width / canvasWidth;
  const sy = canvas.height / canvasHeight;
  renderDocument(paintDoc, ctx, { s, ox: 0, oy: 0 });
  if (screen) {
    ctx.save();
    ctx.setTransform(s, 0, 0, sy, 0, 0);
    drawUiPageOnCanvas(ctx, paintDoc, { screenId: screen.id, paintImages: true });
    ctx.restore();
  }
  try {
    return canvas.toDataURL("image/jpeg", 0.72);
  } catch (error) {
    try {
      return canvas.toDataURL("image/png");
    } catch (fallbackError) {
      return "";
    }
  }
}

export async function listSnapshots() {
  const raw = await loadSnapshots().catch(() => null);
  return sanitizeSnapshots(raw);
}

export async function createSnapshot({ doc, name, screenId }) {
  if (!doc || typeof doc !== "object") throw new Error("There is no page to snapshot.");
  const copy = cloneDoc(doc);
  await ensureImages(copy).catch(() => {});
  for (const page of copy.paintPages || []) {
    await ensureImages({ ...copy, images: page.images || [] }).catch(() => {});
  }
  const thumbnail = makeThumbnail(copy, screenId);
  const list = await listSnapshots();
  const fallback = `${copy.name || "Untitled"} ${list.length + 1}`;
  const snapshot = {
    id: uid("snap"),
    name: String(name || "").trim().slice(0, 80) || fallback,
    at: new Date().toISOString(),
    thumbnail,
    doc: copy,
  };
  const combined = [snapshot, ...list];
  const next = combined.slice(0, MAX_SNAPSHOTS);
  const saved = await saveSnapshots(next);
  return { snapshot, snapshots: next, dropped: combined.length > MAX_SNAPSHOTS, saved };
}

export async function renameSnapshot(id, name) {
  const list = await listSnapshots();
  const target = list.find((snapshot) => snapshot.id === id);
  if (!target) return list;
  const next = String(name || "").trim().slice(0, 80);
  if (next) target.name = next;
  await saveSnapshots(list);
  return list;
}

export async function deleteSnapshot(id) {
  const list = (await listSnapshots()).filter((snapshot) => snapshot.id !== id);
  await saveSnapshots(list);
  return list;
}
