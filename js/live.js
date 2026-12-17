// Live collaboration transport.
//
// POST + Server-Sent Events, not WebSockets: the server polls its in-memory op
// log and streams new ops, and reconnects with Last-Event-ID. Local commits
// become ops queued in memory, so three edits made offline replay once on
// reconnect. Presence is an actor, name, mode and selection, heartbeated every
// 5 s. This transport holds no accounts: a room capability (edit or separate
// view) is the only key, and a view-only connection never publishes ops.

import { applyOps, diffPage, opPath } from "./ops.js";

const HEARTBEAT_MS = 5000;
const RETRY_MS = 1500;
// An SSE event larger than this is dropped: the server's batch cap is far below
// it, so anything bigger is malformed or hostile rather than a real update.
const MAX_EVENT_BYTES = 2 * 1024 * 1024;

function randomActor() {
  return `live-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function fieldName(op) {
  const path = opPath(op);
  const parts = path.split("/");
  return parts[parts.length - 1] || "page";
}

export function initLive(options = {}) {
  const {
    api,
    getStore,
    notify = () => {},
    onRemoteOps = () => {},
    onRemoteDoc = () => {},
    onPresence = () => {},
    onConnection = () => {},
    onOpsAck = () => {},
    onRoomGone = (message) => notify(message),
    roomHeaders = () => null,
  } = options;
  if (typeof api !== "function") throw new Error("Live collaboration needs the room api.");
  if (typeof getStore !== "function") throw new Error("Live collaboration needs the page store.");

  const actor = randomActor();
  let roomId = null;
  let painterName = "Painter";
  let since = 0;
  let connected = false;
  let streamController = null;
  let retryTimer = 0;
  let heartbeatTimer = 0;
  let flushTimer = 0;
  let flushing = false;
  let queue = [];
  let presence = [];
  let localMode = "paint";
  let localSelection = null;
  let presenceTimer = 0;
  let closed = true;
  let readOnly = false;

  function isActive() {
    return Boolean(roomId);
  }

  function isReadOnly() {
    return readOnly;
  }

  function isConnected() {
    return connected;
  }

  function sendPresence() {
    if (!roomId || closed || presenceTimer) return;
    presenceTimer = setTimeout(async () => {
      presenceTimer = 0;
      if (!roomId || closed) return;
      try {
        await api(`/api/rooms/${encodeURIComponent(roomId)}/presence`, {
          method: "POST",
          body: {
            actor,
            name: painterName,
            mode: localMode,
            selection: localSelection,
          },
        });
      } catch (error) {
        // Offline presence is simply retried by the next heartbeat.
        if (error && error.status === 404) roomGone("That collaboration link is no longer live.");
      }
    }, 40);
  }

  function sendNowPresence() {
    clearTimeout(presenceTimer);
    presenceTimer = 0;
    sendPresence();
  }

  function setPresence(list) {
    presence = Array.isArray(list) ? list.filter((item) => item && item.actor !== actor) : [];
    onPresence(presence);
  }

  function presenceText() {
    if (!roomId) return "";
    const names = [painterName || "Painter", ...presence.map((entry) => entry.name || "Painter")];
    if (names.length <= 1) return "";
    if (names.length === 2) {
      const other = names.find((name) => name !== "owner");
      if (names.includes("owner") && other) return `owner and ${other}`;
      return `${names[0]} and ${names[1]}`;
    }
    return `${names.length} painters`;
  }

  function remoteSelections() {
    return presence
      .filter((entry) => entry.selection && entry.selection.nodeId)
      .map((entry) => ({
        origin: entry.actor,
        displayName: entry.name || "Painter",
        selection: {
          mode: entry.selection.mode === "builder" ? "builder" : "paint",
          screenId: entry.selection.screenId || null,
          nodeId: entry.selection.nodeId,
        },
      }));
  }

  function handleEventBlock(block) {
    let event = "message";
    let data = "";
    let id = null;
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(":")) continue;
      const index = line.indexOf(":");
      const name = index >= 0 ? line.slice(0, index) : line;
      const value = index >= 0 ? line.slice(index + 1).replace(/^ /, "") : "";
      if (name === "event") event = value;
      else if (name === "data") data += (data ? "\n" : "") + value;
      else if (name === "id") id = Number.parseInt(value, 10);
    }
    // A single event is bounded so a malformed or hostile stream cannot grow the
    // buffer without limit before the parser ever sees a boundary.
    if (!data || data.length > MAX_EVENT_BYTES) return;
    let payload;
    try {
      payload = JSON.parse(data);
    } catch (error) {
      return;
    }
    if (Number.isFinite(id)) since = Math.max(since, id);
    if (event === "presence") {
      setPresence(payload.presence);
      return;
    }
    if (event === "gone") {
      roomGone((payload && payload.error) || "That collaboration link is no longer live.");
      return;
    }
    if (event === "error") {
      if (payload && payload.error) notify(payload.error);
      return;
    }
    if (event === "resync") {
      if (payload && payload.doc) {
        since = Math.max(since, Number(payload.seq || since));
        onRemoteDoc(payload.doc, { rev: payload.rev, seq: payload.seq, resync: true });
      }
      return;
    }
    if (event === "ops") {
      const seq = Number(payload.seq || id || since);
      since = Math.max(since, seq);
      if (payload.actor === actor) return;
      const incoming = Array.isArray(payload.ops) ? payload.ops : [];
      if (!incoming.length) return;
      const localPaths = new Set();
      for (const batch of queue) for (const op of batch.ops) localPaths.add(opPath(op));
      const clash = incoming.find((op) => localPaths.has(opPath(op)));
      if (clash) notify(`Updated ${fieldName(clash)} from another painter.`);
      const doc = getStore().doc;
      let next;
      try {
        next = applyOps(doc, incoming);
      } catch (error) {
        return;
      }
      onRemoteOps(incoming, next, { seq, actor: payload.actor, rev: payload.rev });
    }
  }

  async function connectStream() {
    if (!roomId || closed) return;
    if (connected && streamController) return;
    if (streamController) {
      try {
        streamController.abort();
      } catch (error) {
        // The old stream is already gone.
      }
    }
    const controller = new AbortController();
    streamController = controller;
    try {
      // A room that asks for a passphrase checks it on the stream too, so the
      // same header the api helper attaches goes out with the request.
      const extra = roomHeaders(roomId) || {};
      const response = await fetch(
        `/api/rooms/${encodeURIComponent(roomId)}/events?since=${encodeURIComponent(since)}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            accept: "text/event-stream",
            "last-event-id": String(since),
            ...extra,
          },
          signal: controller.signal,
        },
      );
      if (response.status === 404) {
        roomGone("That collaboration link is no longer live.");
        return;
      }
      if (!response.ok || !response.body) {
        if (response.status === 401 || response.status === 403) {
          notify("Live collaboration is not available for this page.");
          return;
        }
        throw new Error(`Live stream failed (${response.status}).`);
      }
      connected = true;
      onConnection(true);
      flushQueue();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        // A stream that never sends a boundary must not grow the buffer forever.
        if (buffer.length > MAX_EVENT_BYTES * 2) {
          buffer = "";
          throw new Error("The live stream sent an oversized message.");
        }
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          handleEventBlock(block);
          boundary = buffer.indexOf("\n\n");
        }
      }
      connected = false;
      onConnection(false);
      if (!closed && roomId) scheduleRetry();
    } catch (error) {
      connected = false;
      onConnection(false);
      if (error && error.name === "AbortError") return;
      if (!closed && roomId) scheduleRetry();
    }
  }

  function scheduleRetry() {
    if (retryTimer || closed || !roomId) return;
    retryTimer = setTimeout(() => {
      retryTimer = 0;
      if (!roomId || closed) return;
      connectStream();
      flushQueue();
    }, RETRY_MS);
  }

  async function flushQueue() {
    if (readOnly) {
      queue = [];
      return;
    }
    if (flushing || !connected || !roomId || !queue.length) return;
    const batch = queue[0];
    flushing = true;
    try {
      const result = await api(`/api/rooms/${encodeURIComponent(roomId)}/ops`, {
        method: "POST",
        body: { ops: batch.ops, clientId: batch.clientId },
      });
      queue.shift();
      const nextSeq = Number(result.seq || since);
      since = Math.max(since, nextSeq);
      onOpsAck({ seq: nextSeq, rev: Number(result.rev || 0) });
      flushing = false;
      if (queue.length) flushQueue();
    } catch (error) {
      flushing = false;
      if (error.status === 401 || error.status === 403 || error.status === 404) {
        const message = error.message || "Live collaboration was refused.";
        queue = [];
        if (error.status === 404) {
          roomGone(message);
          return;
        }
        notify(message);
        disconnect();
        return;
      }
      // A refused batch (too large, or the page over its cap) would otherwise be
      // resent forever. Drop it and say so; the local copy is still saved.
      if (error.status === 413 || error.status === 429) {
        queue.shift();
        notify(error.message || "Some changes could not be sent to the room.");
        if (queue.length) flushQueue();
        return;
      }
      scheduleRetry();
    }
  }

  function publishLocal(previous, next) {
    if (readOnly || !roomId || closed) return 0;
    if (!previous || !next || previous === next) return 0;
    const ops = diffPage(previous, next, { actor });
    if (!ops.length) return 0;
    const clientId = `${actor}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    queue.push({ ops, clientId });
    flushQueue();
    return ops.length;
  }

  function connect(nextRoomId, options = {}) {
    disconnect();
    roomId = nextRoomId;
    painterName = typeof options.name === "string" && options.name.trim() ? options.name.trim().slice(0, 24) : "Painter";
    since = Number.isFinite(Number(options.seq)) ? Number(options.seq) : 0;
    readOnly = options.readOnly === true;
    closed = false;
    queue = [];
    localMode = document.body.dataset.mode === "builder" ? "builder" : "paint";
    localSelection = null;
    connectStream();
    clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (!roomId || closed) return;
      sendNowPresence();
    }, HEARTBEAT_MS);
    sendNowPresence();
  }

  function disconnect() {
    closed = true;
    roomId = null;
    painterName = "Painter";
    connected = false;
    readOnly = false;
    queue = [];
    clearTimeout(retryTimer);
    clearTimeout(flushTimer);
    clearTimeout(presenceTimer);
    retryTimer = 0;
    flushTimer = 0;
    presenceTimer = 0;
    clearInterval(heartbeatTimer);
    heartbeatTimer = 0;
    if (streamController) {
      try {
        streamController.abort();
      } catch (error) {
        // Already closed.
      }
      streamController = null;
    }
    presence = [];
    onPresence([]);
    onConnection(false);
  }

  function roomGone(message) {
    const text = message || "That collaboration link is no longer live.";
    if (!roomId) return;
    disconnect();
    onRoomGone(text);
  }

  function resetBaseline() {
    // The main store keeps the baseline; this hook exists for symmetry.
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && roomId && !closed) {
      sendNowPresence();
      if (!connected) connectStream();
      flushQueue();
    }
  });

  window.addEventListener("online", () => {
    if (roomId && !closed) {
      connectStream();
      flushQueue();
    }
  });

  return {
    connect,
    disconnect,
    publishLocal,
    resetBaseline,
    isActive,
    isConnected,
    isReadOnly,
    presenceText,
    getRemoteSelections: remoteSelections,
    getPresence: () => presence,
    setLocalMode(mode) {
      const next = mode === "builder" ? "builder" : "paint";
      if (next === localMode) return;
      localMode = next;
      sendNowPresence();
    },
    setSelection(selection) {
      const normalized =
        selection && typeof selection.nodeId === "string" && selection.nodeId
          ? {
              mode: selection.mode === "builder" ? "builder" : "paint",
              screenId: typeof selection.screenId === "string" ? selection.screenId : null,
              nodeId: selection.nodeId,
            }
          : null;
      if (JSON.stringify(normalized) === JSON.stringify(localSelection)) return;
      localSelection = normalized;
      sendNowPresence();
    },
    flush: flushQueue,
    pending: () => queue.length,
    actor,
  };
}
