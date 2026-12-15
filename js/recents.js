// Paint — recent pages on the start screen.
//
// The device shelf keeps the last few pages beside the current one, newest
// first, each with the whole page document so choosing it opens the page again.
// The start screen shows up to three of them.

import { cloneDoc } from "./document.js";
import { uid } from "./ui-model.js";
import { loadRecentPages, saveRecentPages } from "./storage.js";

export const MAX_RECENT_PAGES = 6;
export const RECENT_CARDS = 3;

function cleanName(value) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : "Untitled";
}

function cleanTime(value) {
  const date = new Date(value);
  return typeof value === "string" && value && !Number.isNaN(date.getTime())
    ? date.toISOString()
    : new Date().toISOString();
}

function dimension(value, fallback) {
  const number = typeof value === "number" ? value : Number.parseFloat(value);
  if (Number.isFinite(number) && number > 0) return Math.round(Math.min(8192, number));
  const fallbackNumber = typeof fallback === "number" ? fallback : Number.parseFloat(fallback);
  return Number.isFinite(fallbackNumber) && fallbackNumber > 0 ? Math.round(Math.min(8192, fallbackNumber)) : 1;
}

export function sanitizeRecentPages(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (out.length >= MAX_RECENT_PAGES) break;
    if (!item || typeof item !== "object" || !item.doc || typeof item.doc !== "object") continue;
    let id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : uid("recent");
    if (seen.has(id)) id = uid("recent");
    seen.add(id);
    const canvas = item.doc.canvas && typeof item.doc.canvas === "object" ? item.doc.canvas : {};
    out.push({
      id,
      name: cleanName(item.name || item.doc.name),
      width: dimension(item.width, canvas.width),
      height: dimension(item.height, canvas.height),
      at: cleanTime(item.at),
      doc: item.doc,
    });
  }
  return out;
}

export function recentEntry(doc, id, at = new Date().toISOString()) {
  if (!doc || typeof doc !== "object") throw new Error("A recent page needs a page document.");
  const canvas = doc.canvas && typeof doc.canvas === "object" ? doc.canvas : {};
  return {
    id: typeof id === "string" && id.trim() ? id.trim() : uid("recent"),
    name: cleanName(doc.name),
    width: dimension(canvas.width, 1),
    height: dimension(canvas.height, 1),
    at: cleanTime(at),
    doc: cloneDoc(doc),
  };
}

export function upsertRecentPage(list, entry) {
  const clean = sanitizeRecentPages([entry])[0];
  if (!clean) return sanitizeRecentPages(list);
  const rest = sanitizeRecentPages(list).filter((item) => item.id !== clean.id);
  return [clean, ...rest].slice(0, MAX_RECENT_PAGES);
}

export async function listRecentPages() {
  const raw = await loadRecentPages().catch(() => null);
  return sanitizeRecentPages(raw);
}

export async function saveRecentList(list) {
  const clean = sanitizeRecentPages(list);
  await saveRecentPages(clean);
  return clean;
}

export function formatEditedTime(value, now = Date.now()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Math.max(0, now - date.getTime());
  const minute = 60000;
  const hour = minute * 60;
  const day = hour * 24;
  if (diff < minute) return "Just now";
  if (diff < hour) return `${Math.floor(diff / minute)} min ago`;
  if (diff < day) return `${Math.floor(diff / hour)} hr ago`;
  if (diff < day * 7) return `${Math.floor(diff / day)} d ago`;
  try {
    return date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: date.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
    });
  } catch (error) {
    return date.toISOString().slice(0, 10);
  }
}
