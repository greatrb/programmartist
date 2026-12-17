// Collaboration rooms live in server memory.
//
// A room has two capabilities, each 128 random bits in base64url: the edit id
// lets anyone holding it change the page, and the separate view id lets anyone
// holding it watch live updates and presence without sending ops. A room can
// also ask for a passphrase: the Share sheet hashes what was typed (the text
// itself is kept nowhere, not in the page, the link or this process), and every
// request that touches the room must present it again in the x-room-key
// header. A room without a passphrase answers exactly as before. There are no
// cookies or accounts. The document and its recent op log last while this
// process is up; a room with no activity for 12 hours is dropped, closing its
// open streams, and the edit capability can revoke it at once from the Share
// sheet. A redeploy starts empty.

import crypto from "node:crypto";
import { applyOps, validateOps } from "../js/ops.js";

const MAX_ROOMS = 200;
const MAX_DOC_BYTES = 4 * 1024 * 1024;
const MAX_BATCH_OPS = 2000;
const MAX_BATCH_BYTES = 768 * 1024;
const MAX_STREAMS_PER_ROOM = 40;
const MAX_OPS_PER_MINUTE = 240;
// Four presence writes a second covers three painters heartbeating every 5 s
// while changing selection or being followed (viewports ride presence and are
// throttled to one write a second client-side); a flood of thousands a second is
// still refused.
const MAX_PRESENCE_WRITES_PER_MINUTE = 240;
// Wrong passphrase guesses per room per minute; the capability itself is
// already unguessable, this only keeps an online guesser slow.
const MAX_KEY_ATTEMPTS_PER_MINUTE = 20;
const MAX_PASSPHRASE_CHARS = 128;
const MAX_CREATIONS_PER_MINUTE = 10;
const IDLE_MS = 12 * 60 * 60 * 1000;
const PRESENCE_STALE_MS = 15000;
const SNAPSHOT_EVERY = 25;
// The container has 512 MiB. Rooms, their documents and their op logs all live in
// that one process, so the total is capped rather than trusting the per-room
// limit alone: 200 rooms of 4 MiB would otherwise be 800 MiB of documents.
const MAX_TOTAL_DOC_BYTES = 96 * 1024 * 1024;
const MAX_LOG_BYTES_PER_ROOM = 8 * 1024 * 1024;
const MAX_TOTAL_LOG_BYTES = 64 * 1024 * 1024;
const MAX_ROOMS_PER_IP = 20;
const MAX_PRESENCE_PER_ROOM = 40;
const MAX_TOTAL_STREAMS = 200;

const rooms = new Map();
const capabilities = new Map();
const creationBuckets = new Map();
// Expiry is swept at most once a second: findAccess runs for every request and
// every event-stream tick, and walking every room's presence map that often is
// work an attacker can multiply at will. The 60-second sweeper is the backstop.
const SWEEP_MIN_MS = 1000;
let lastSweepAt = 0;

function httpError(status, message, retryAfter) {
  const error = Object.assign(new Error(message), { status });
  if (retryAfter) error.retryAfter = retryAfter;
  return error;
}

function cleanName(value, fallback = "Untitled") {
  const text = typeof value === "string" ? value.trim().slice(0, 80) : "";
  return text || fallback;
}

function validateDoc(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw httpError(400, "A room needs a page document.");
  const text = JSON.stringify(doc);
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_DOC_BYTES) {
    throw httpError(413, "A page can be at most 4 MiB.");
  }
  return { doc: JSON.parse(text), bytes };
}

function cleanClientId(value) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, 120);
}

function cleanOps(input) {
  let ops;
  try {
    ops = validateOps(input);
  } catch (error) {
    // Validation failures are the caller's mistake, so they answer 400 rather
    // than surfacing as an unhandled 500.
    throw httpError(400, error.message || "Those ops are malformed.");
  }
  if (!ops.length) throw httpError(400, "Send at least one op.");
  if (ops.length > MAX_BATCH_OPS) throw httpError(413, "That operation batch is too large.");
  const text = JSON.stringify(ops);
  if (Buffer.byteLength(text, "utf8") > MAX_BATCH_BYTES) throw httpError(413, "That operation batch is too large.");
  return ops;
}

function removeRoom(id) {
  const room = rooms.get(id);
  if (!room) return;
  for (const close of [...(room.streamClosers || [])]) {
    try {
      close("gone");
    } catch (error) {
      // The stream is already gone.
    }
  }
  if (room.streamClosers) room.streamClosers.clear();
  rooms.delete(id);
  capabilities.delete(room.id);
  capabilities.delete(room.viewId);
}

function dropExpired() {
  const now = Date.now();
  if (now - lastSweepAt < SWEEP_MIN_MS) return;
  lastSweepAt = now;
  for (const [id, room] of rooms) {
    if (now - room.lastActivity > IDLE_MS) removeRoom(id);
  }
}

/** Documents and op logs, measured across every live room. */
function currentTotals() {
  let docs = 0;
  let logs = 0;
  for (const room of rooms.values()) {
    docs += room.docBytes || 0;
    logs += room.logBytes || 0;
  }
  return { docs, logs };
}

function roomsForIp(ip) {
  let count = 0;
  for (const room of rooms.values()) if (room.ip === ip) count += 1;
  return count;
}

function creationLimit(ip) {
  const now = Date.now();
  const key = String(ip || "unknown");
  let bucket = creationBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + 60000 };
    creationBuckets.set(key, bucket);
  }
  if (bucket.count >= MAX_CREATIONS_PER_MINUTE) {
    throw httpError(429, "Too many rooms were created from this connection; wait a moment.", Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)));
  }
  if (roomsForIp(key) >= MAX_ROOMS_PER_IP) {
    throw httpError(429, "This connection is already holding as many live rooms as it may.", 60);
  }
  bucket.count += 1;
  if (creationBuckets.size > 1000) {
    for (const [candidate, value] of creationBuckets) {
      if (value.resetAt <= now) creationBuckets.delete(candidate);
    }
  }
}

function findAccess(roomId, passphrase) {
  dropExpired();
  const access = capabilities.get(roomId);
  if (!access) throw httpError(404, "That collaboration link is no longer live.");
  const room = access.room;
  if (room.key) {
    const text = typeof passphrase === "string" ? passphrase.trim() : "";
    if (!text) {
      const error = httpError(403, "This room needs its passphrase.");
      error.data = { passphraseRequired: true };
      throw error;
    }
    // The budget is checked before hashing: once a room has used its guesses
    // for this minute, another request is refused without running scrypt, so
    // an online guesser cannot keep the process busy. The budget resets on a
    // correct passphrase or when Retry-After passes.
    checkKeyAttempts(room);
    if (!verifyRoomKey(room, text)) {
      recordFailedAttempt(room);
      const error = httpError(403, "That passphrase does not open this room.");
      error.data = { passphraseRequired: true };
      throw error;
    }
    if (room.attempts) room.attempts.count = 0;
  }
  return access;
}

function checkKeyAttempts(room) {
  const now = Date.now();
  if (!room.attempts || room.attempts.resetAt <= now) {
    room.attempts = { count: 0, resetAt: now + 60000 };
  }
  if (room.attempts.count >= MAX_KEY_ATTEMPTS_PER_MINUTE) {
    throw httpError(
      429,
      "Too many passphrase attempts; wait a moment.",
      Math.max(1, Math.ceil((room.attempts.resetAt - now) / 1000)),
    );
  }
}

function recordFailedAttempt(room) {
  const now = Date.now();
  if (!room.attempts || room.attempts.resetAt <= now) {
    room.attempts = { count: 0, resetAt: now + 60000 };
  }
  room.attempts.count += 1;
}

function findStreamRoom(roomId) {
  const access = capabilities.get(roomId);
  if (!access) throw httpError(404, "That collaboration link is no longer live.");
  return access.room;
}

function findRoom(roomId, passphrase) {
  return findAccess(roomId, passphrase).room;
}

/**
 * The room's passphrase is never stored: only a salted scrypt digest is kept,
 * and every request that touches a protected room must present the passphrase
 * again. A room without one answers exactly as before.
 */
function makeRoomKey(passphrase) {
  const text = typeof passphrase === "string" ? passphrase.trim() : "";
  if (!text) return null;
  if (text.length > MAX_PASSPHRASE_CHARS) {
    throw httpError(400, `A passphrase can be at most ${MAX_PASSPHRASE_CHARS} characters.`);
  }
  const salt = crypto.randomBytes(16);
  return { salt, hash: crypto.scryptSync(text, salt, 32) };
}

function verifyRoomKey(room, passphrase) {
  if (!room.key) return true;
  const text = typeof passphrase === "string" ? passphrase.trim() : "";
  if (!text || text.length > MAX_PASSPHRASE_CHARS) return false;
  let candidate;
  try {
    candidate = crypto.scryptSync(text, room.key.salt, 32);
  } catch (error) {
    return false;
  }
  return crypto.timingSafeEqual(candidate, room.key.hash);
}

/**
 * The viewport a painter publishes so another painter can follow it: a mode,
 * the active screen and either the paint viewport's document-space centre and
 * zoom or the Screens board's scroll fractions. Everything is bounded and
 * rounded; anything malformed becomes a viewport without that field.
 */
function cleanViewport(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const bounded = (value, low, high) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(Math.min(high, Math.max(low, n)) * 100) / 100 : null;
  };
  const viewport = { mode: input.mode === "builder" ? "builder" : "paint" };
  viewport.screenId =
    typeof input.screenId === "string" && input.screenId ? input.screenId.slice(0, 120) : null;
  const zoom = bounded(input.zoom, 0.01, 64);
  if (zoom != null) viewport.zoom = zoom;
  const x = bounded(input.x, -100000, 100000);
  if (x != null) viewport.x = x;
  const y = bounded(input.y, -100000, 100000);
  if (y != null) viewport.y = y;
  const fx = bounded(input.fx, 0, 1);
  if (fx != null) viewport.fx = fx;
  const fy = bounded(input.fy, 0, 1);
  if (fy != null) viewport.fy = fy;
  return viewport;
}

function presenceList(room) {
  const now = Date.now();
  const out = [];
  for (const [actor, entry] of room.presence) {
    if (now - entry.lastSeen > PRESENCE_STALE_MS) {
      room.presence.delete(actor);
      room.presenceVersion += 1;
      continue;
    }
    out.push({
      actor: entry.actor,
      name: entry.name,
      mode: entry.mode,
      selection: entry.selection,
      viewport: entry.viewport,
      lastSeen: entry.lastSeen,
    });
  }
  return out;
}

export function createRoom(doc, options = {}) {
  dropExpired();
  if (rooms.size >= MAX_ROOMS) {
    throw httpError(503, "The studio is holding as many live rooms as it can right now.");
  }
  creationLimit(options.ip);
  const { doc: document, bytes } = validateDoc(doc);
  const totals = currentTotals();
  if (totals.docs + bytes > MAX_TOTAL_DOC_BYTES) {
    throw httpError(503, "The studio is holding as much live work as it can right now.");
  }
  const key = makeRoomKey(options.passphrase);
  let id = crypto.randomBytes(16).toString("base64url");
  while (rooms.has(id)) id = crypto.randomBytes(16).toString("base64url");
  let viewId = crypto.randomBytes(16).toString("base64url");
  while (viewId === id || capabilities.has(viewId)) viewId = crypto.randomBytes(16).toString("base64url");
  const now = Date.now();
  const room = {
    id,
    viewId,
    name: cleanName(document.name),
    doc: document,
    docBytes: bytes,
    logBytes: 0,
    rev: 1,
    seq: 0,
    ops: [],
    snapshotAt: 0,
    ownerActor: typeof options.actor === "string" ? options.actor.slice(0, 120) : "",
    ip: String(options.ip || "unknown"),
    createdAt: now,
    lastActivity: now,
    key,
    attempts: null,
    presence: new Map(),
    presenceVersion: 0,
    streams: 0,
    streamClosers: new Set(),
    batchCount: 0,
    clientIds: new Map(),
    writeBucket: { count: 0, resetAt: now + 60000 },
    presenceBucket: { count: 0, resetAt: now + 60000 },
  };
  rooms.set(id, room);
  capabilities.set(id, { room, role: "edit" });
  capabilities.set(viewId, { room, role: "view" });
  return { id, viewId, seq: 0, expiresAt: new Date(now + IDLE_MS).toISOString(), protected: Boolean(key) };
}

export function getRoom(roomId, passphrase) {
  const { room, role } = findAccess(roomId, passphrase);
  room.lastActivity = Date.now();
  return {
    id: roomId,
    name: room.name,
    doc: room.doc,
    rev: room.rev,
    seq: room.seq,
    presence: presenceList(room),
    readOnly: role === "view",
    viewId: room.viewId,
    expiresAt: new Date(room.lastActivity + IDLE_MS).toISOString(),
    protected: Boolean(room.key),
  };
}

export function revokeRoom(roomId, passphrase) {
  const { room, role } = findAccess(roomId, passphrase);
  if (role !== "edit") throw httpError(403, "This is a view-only collaboration link.");
  removeRoom(room.id);
  return { ok: true };
}

/**
 * Rotate or remove a live room's passphrase. The request must present the
 * passphrase the room currently asks for and must come over the edit link, so
 * a view-only connection cannot re-key the room out from under its editors.
 * The new text becomes a fresh salted digest; the old digest is dropped, so a
 * browser still holding the old passphrase answers 403 at its next request and
 * is asked for the new one at its next join. An empty new passphrase removes
 * the protection entirely.
 */
export function setRoomKey(roomId, passphrase, nextPassphrase) {
  const { room, role } = findAccess(roomId, passphrase);
  if (role !== "edit") throw httpError(403, "This is a view-only collaboration link.");
  // The new key is validated before the live room is touched, so a rejected
  // passphrase cannot strip the room's protection as a side effect.
  const nextKey = nextPassphrase ? makeRoomKey(nextPassphrase) : null;
  room.key = nextKey;
  room.attempts = null;
  room.lastActivity = Date.now();
  // Every open stream was authenticated with the old passphrase, so it is
  // closed and each browser rejoins, presenting the passphrase it holds: the
  // one that rotated the room succeeds at once, everyone else is asked.
  for (const close of [...(room.streamClosers || [])]) {
    try {
      close("rekeyed");
    } catch (error) {
      // The stream is already gone.
    }
  }
  return { ok: true, protected: Boolean(room.key) };
}

export function roomPresence(roomId, passphrase) {
  const room = findRoom(roomId, passphrase);
  return presenceList(room);
}

/** Presence for a stream that already presented its passphrase when it opened. */
export function roomStreamPresence(roomId) {
  return presenceList(findStreamRoom(roomId));
}

export function appendRoomOps(roomId, inputOps, clientId = "", passphrase = "") {
  const { room, role } = findAccess(roomId, passphrase);
  if (role !== "edit") throw httpError(403, "This is a view-only collaboration link.");
  const ops = cleanOps(inputOps);
  const batch = cleanClientId(clientId);
  const now = Date.now();
  if (!room.writeBucket || room.writeBucket.resetAt <= now) {
    room.writeBucket = { count: 0, resetAt: now + 60000 };
  }
  if (room.writeBucket.count >= MAX_OPS_PER_MINUTE) {
    throw httpError(429, "Too many page changes; slow down for a moment.", Math.max(1, Math.ceil((room.writeBucket.resetAt - now) / 1000)));
  }
  room.writeBucket.count += 1;
  if (batch && room.clientIds.has(batch)) {
    return { seq: room.seq, rev: room.rev, duplicate: true };
  }
  let nextDoc;
  try {
    nextDoc = applyOps(room.doc, ops);
  } catch (error) {
    throw httpError(400, error.message || "Those ops could not be applied.");
  }
  // An op can grow the page as well as change it, so the new document is
  // measured and the total is re-checked after, not only at creation.
  const nextBytes = Buffer.byteLength(JSON.stringify(nextDoc), "utf8");
  if (nextBytes > MAX_DOC_BYTES) {
    throw httpError(413, "This page would grow past 4 MiB; save it and start a smaller room.");
  }
  const totals = currentTotals();
  if (totals.docs - (room.docBytes || 0) + nextBytes > MAX_TOTAL_DOC_BYTES) {
    throw httpError(503, "The studio is holding as much live work as it can right now.");
  }
  const actor = cleanName(ops[0].s.a, "Painter").slice(0, 24);
  let addedBytes = 0;
  for (const op of ops) {
    room.seq += 1;
    const row = {
      seq: room.seq,
      op,
      actor,
      createdAt: new Date().toISOString(),
    };
    addedBytes += Buffer.byteLength(JSON.stringify(row), "utf8");
    room.ops.push(row);
  }
  if (batch) room.clientIds.set(batch, room.seq);
  if (room.clientIds.size > 2000) {
    const first = room.clientIds.keys().next().value;
    room.clientIds.delete(first);
  }
  room.doc = nextDoc;
  room.docBytes = nextBytes;
  room.rev += 1;
  room.lastActivity = now;
  room.batchCount += 1;
  room.logBytes = (room.logBytes || 0) + addedBytes;
  // Trim the log when it, the page, or the process as a whole is over its share.
  const after = currentTotals();
  const overRoom = room.logBytes > MAX_LOG_BYTES_PER_ROOM;
  const overTotal = after.logs > MAX_TOTAL_LOG_BYTES || after.docs > MAX_TOTAL_DOC_BYTES;
  if (overRoom || overTotal || room.batchCount % SNAPSHOT_EVERY === 0) {
    room.snapshotAt = room.seq;
    room.ops = [];
    room.logBytes = 0;
  }
  return { seq: room.seq, rev: room.rev };
}

function listOpsForRoom(room, since) {
  const from = Number.isFinite(Number(since)) ? Math.max(0, Number(since)) : 0;
  const firstSeq = room.ops.length ? room.ops[0].seq : null;
  if (from < room.seq && (firstSeq == null || from < firstSeq - 1 || room.snapshotAt > from)) {
    return {
      resync: { doc: room.doc, rev: room.rev, seq: room.seq },
      ops: [],
      seq: room.seq,
      rev: room.rev,
      presenceVersion: room.presenceVersion,
    };
  }
  const rows = room.ops
    .filter((row) => row.seq > from)
    .map((row) => ({
      seq: row.seq,
      ops: row.op,
      actor: row.actor,
      createdAt: row.createdAt,
    }));
  return {
    ops: rows,
    seq: room.seq,
    rev: room.rev,
    presenceVersion: room.presenceVersion,
  };
}

export function listRoomOps(roomId, since = 0, passphrase = "") {
  return listOpsForRoom(findRoom(roomId, passphrase), since);
}

/** Ops for a stream that already presented its passphrase when it opened. */
export function listRoomStreamOps(roomId, since = 0) {
  return listOpsForRoom(findStreamRoom(roomId), since);
}

export function touchRoomPresence(roomId, actor, payload = {}, passphrase = "") {
  const room = findRoom(roomId, passphrase);
  if (typeof actor !== "string" || !actor) throw httpError(400, "Presence needs an actor.");
  // A room with a leaked link could otherwise be written to at wire speed: each
  // write rebuilds the presence list and pushes it to every open stream. Watchers
  // are also never what keeps a room alive — reads and page changes are — so a
  // write here does not extend the expiry, and a script cannot pin the room's
  // document in memory forever just by pinging presence.
  const now = Date.now();
  if (!room.presenceBucket || room.presenceBucket.resetAt <= now) {
    room.presenceBucket = { count: 0, resetAt: now + 60000 };
  }
  if (room.presenceBucket.count >= MAX_PRESENCE_WRITES_PER_MINUTE) {
    throw httpError(
      429,
      "Too many presence updates; slow down for a moment.",
      Math.max(1, Math.ceil((room.presenceBucket.resetAt - now) / 1000)),
    );
  }
  room.presenceBucket.count += 1;
  const cleanActor = actor.slice(0, 120);
  // Presence is a small map, but a room with a leaked link could still be filled
  // with actors; stale entries are cleared first and the room is capped.
  presenceList(room);
  if (!room.presence.has(cleanActor) && room.presence.size >= MAX_PRESENCE_PER_ROOM) {
    throw httpError(503, "This room already has as many painters as it can show.");
  }
  const isOwner = room.ownerActor && room.ownerActor === cleanActor;
  const name = isOwner ? "owner" : cleanName(payload.name, "Painter").slice(0, 24);
  room.presence.set(cleanActor, {
    actor: cleanActor,
    name,
    mode: payload.mode === "builder" ? "builder" : "paint",
    selection:
      payload.selection && typeof payload.selection === "object"
        ? {
            mode: payload.selection.mode === "builder" ? "builder" : "paint",
            screenId: typeof payload.selection.screenId === "string" ? payload.selection.screenId.slice(0, 120) : null,
            nodeId: typeof payload.selection.nodeId === "string" ? payload.selection.nodeId.slice(0, 120) : null,
          }
        : null,
    viewport: cleanViewport(payload.viewport),
    lastSeen: Date.now(),
  });
  room.presenceVersion += 1;
  return presenceList(room);
}

export function presenceVersionFor(roomId, passphrase = "") {
  const room = findRoom(roomId, passphrase);
  return room.presenceVersion;
}

/** Every open stream, across every room, shares one ceiling. */
function totalStreams() {
  let total = 0;
  for (const room of rooms.values()) total += room.streams || 0;
  return total;
}

export function addRoomStream(roomId, closer, passphrase = "") {
  const room = findRoom(roomId, passphrase);
  if (room.streams >= MAX_STREAMS_PER_ROOM) return false;
  if (totalStreams() >= MAX_TOTAL_STREAMS) return false;
  room.streams += 1;
  if (typeof closer === "function") room.streamClosers.add(closer);
  return true;
}

export function removeRoomStream(roomId, closer) {
  const access = capabilities.get(roomId);
  const room = access ? access.room : null;
  if (typeof closer === "function" && room && room.streamClosers) room.streamClosers.delete(closer);
  if (!room) return;
  room.streams = Math.max(0, room.streams - 1);
}

export function sweepRooms() {
  dropExpired();
  const now = Date.now();
  for (const [key, bucket] of creationBuckets) {
    if (bucket.resetAt <= now) creationBuckets.delete(key);
  }
}

export function roomStats() {
  dropExpired();
  const totals = currentTotals();
  return { rooms: rooms.size, docBytes: totals.docs, logBytes: totals.logs, streams: totalStreams() };
}
