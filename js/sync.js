// One page, many tabs.
//
// A page is synced between tabs on the same device: committed document changes,
// presence ("2 tabs on this page") and the other tab's selection outline.
// BroadcastChannel is the fast path; a storage-event message is the fallback
// when it is missing. Every message carries the sending tab's origin id, so a
// tab never applies its own echo.
//
// Document messages carry a revision { time, origin }: the newest change wins
// when two tabs commit at once (ties broken by origin). A remote document is
// applied with record: false, so each tab's undo history stays its own.

import { normalizePage } from "./page.js";

export const SYNC_CHANNEL = "paint.page.sync";
export const SYNC_STORAGE_KEY = "paint.page.sync.message";

function randomOrigin() {
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeRev(value) {
  if (!value || typeof value !== "object") return null;
  const time = Number(value.time);
  if (!Number.isFinite(time)) return null;
  return { time, origin: typeof value.origin === "string" ? value.origin : "" };
}

function compareRev(a, b) {
  const left = a || { time: 0, origin: "" };
  const right = b || { time: 0, origin: "" };
  if (left.time !== right.time) return left.time - right.time;
  if (left.origin === right.origin) return 0;
  return left.origin < right.origin ? -1 : 1;
}

export function createPageSync(options = {}) {
  const {
    store,
    forceStorage = false,
    channelName = SYNC_CHANNEL,
    storageKey = SYNC_STORAGE_KEY,
    notify = () => {},
    mode = "paint",
    heartbeatMs = 2000,
    staleMs = 6500,
    publishDelayMs = 30,
  } = options;
  if (!store) throw new Error("createPageSync needs a store.");

  const origin = options.origin || randomOrigin();
  let revision = normalizeRev(options.revision) || { time: 0, origin: "" };
  let localMode = mode === "builder" ? "builder" : "paint";
  let localSelection = null;
  let applyingRemote = false;
  let pendingPublish = 0;
  let lastToast = 0;
  let closed = false;
  let sequence = 0;

  let channel = null;
  if (!forceStorage && typeof BroadcastChannel === "function") {
    try {
      channel = new BroadcastChannel(channelName);
    } catch (error) {
      channel = null;
    }
  }

  const peers = new Map();
  const remoteSelections = new Map();
  const seenIds = new Set();
  const seenOrder = [];
  const peerListeners = new Set();
  const selectionListeners = new Set();

  /* ------------------------------------------------------------- sending */

  function send(type, payload = {}) {
    if (closed) return;
    const envelope = {
      id: `${origin}-${++sequence}`,
      origin,
      type,
      at: Date.now(),
      ...payload,
    };
    let sent = false;
    if (channel) {
      try {
        channel.postMessage(envelope);
        sent = true;
      } catch (error) {
        sent = false;
      }
    }
    if (!sent) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(envelope));
      } catch (error) {
        // Storage can be full or refused; the other tab simply misses this one.
      }
    }
  }

  function remember(id) {
    if (!id) return true;
    if (seenIds.has(id)) return false;
    seenIds.add(id);
    seenOrder.push(id);
    if (seenOrder.length > 240) {
      const old = seenOrder.shift();
      seenIds.delete(old);
    }
    return true;
  }

  /* --------------------------------------------------------- presence etc */

  function getPresence() {
    return {
      count: peers.size + 1,
      peers: [...peers.entries()].map(([id, peer]) => ({ origin: id, mode: peer.mode })),
    };
  }

  function presenceCount() {
    return peers.size + 1;
  }

  function emitPeers() {
    const info = getPresence();
    for (const listener of [...peerListeners]) {
      try {
        listener(info);
      } catch (error) {
        console.error("Sync peer listener failed:", error);
      }
    }
  }

  function emitSelections() {
    const list = getRemoteSelections();
    for (const listener of [...selectionListeners]) {
      try {
        listener(list);
      } catch (error) {
        console.error("Sync selection listener failed:", error);
      }
    }
  }

  function markPeer(id, peerMode) {
    const previous = peers.get(id);
    const nextMode = peerMode === "builder" ? "builder" : "paint";
    const changed = !previous || previous.mode !== nextMode;
    peers.set(id, { lastSeen: Date.now(), mode: nextMode });
    if (changed) emitPeers();
  }

  function cleanupPeers() {
    const now = Date.now();
    let changed = false;
    for (const [id, peer] of peers) {
      if (now - peer.lastSeen > staleMs) {
        peers.delete(id);
        remoteSelections.delete(id);
        changed = true;
      }
    }
    if (changed) {
      emitPeers();
      emitSelections();
    }
  }

  function getRemoteSelections() {
    return [...remoteSelections.values()].map((entry) => ({
      origin: entry.origin,
      selection: { ...entry.selection },
    }));
  }

  function setSelection(selection) {
    const normalized =
      selection && typeof selection.nodeId === "string" && selection.nodeId
        ? {
            mode: selection.mode === "paint" ? "paint" : "builder",
            screenId: typeof selection.screenId === "string" ? selection.screenId : null,
            nodeId: selection.nodeId,
          }
        : null;
    if (JSON.stringify(normalized) === JSON.stringify(localSelection)) return;
    localSelection = normalized;
    send("selection", { selection: localSelection });
  }

  function setLocalMode(nextMode) {
    const next = nextMode === "builder" ? "builder" : "paint";
    if (next === localMode) return;
    localMode = next;
    send("presence", { mode: localMode });
  }

  /* ------------------------------------------------------------ receiving */

  function handleRaw(raw) {
    if (!raw || typeof raw !== "object") return;
    if (typeof raw.origin !== "string" || raw.origin === origin) return;
    if (!remember(raw.id)) return;
    handleMessage(raw);
  }

  function handleMessage(message) {
    const from = message.origin;
    switch (message.type) {
      case "hello": {
        markPeer(from, message.mode);
        send("presence", { mode: localMode });
        send("selection", { selection: localSelection });
        if (revision.time > 0) send("doc", { rev: revision, doc: store.doc });
        break;
      }
      case "presence": {
        const isNew = !peers.has(from);
        markPeer(from, message.mode);
        if (isNew && revision.time > 0) send("doc", { rev: revision, doc: store.doc });
        break;
      }
      case "doc": {
        const incoming = normalizeRev(message.rev);
        if (!incoming) return;
        if (compareRev(incoming, revision) <= 0) return;
        let doc;
        try {
          doc = normalizePage(message.doc, { repair: true });
        } catch (error) {
          return;
        }
        if (pendingPublish) {
          clearTimeout(pendingPublish);
          pendingPublish = 0;
        }
        applyingRemote = true;
        try {
          // record: false keeps the remote change out of this tab's undo stack.
          store.setDocument(doc, { record: false });
        } finally {
          applyingRemote = false;
        }
        revision = incoming;
        const now = Date.now();
        if (now - lastToast > 1200) {
          lastToast = now;
          notify("Updated from another tab.");
        }
        break;
      }
      case "selection": {
        const selection = message.selection;
        if (selection && typeof selection.nodeId === "string" && selection.nodeId) {
          remoteSelections.set(from, {
            origin: from,
            selection: {
              mode: selection.mode === "paint" ? "paint" : "builder",
              screenId: typeof selection.screenId === "string" ? selection.screenId : null,
              nodeId: selection.nodeId,
            },
          });
        } else {
          remoteSelections.delete(from);
        }
        emitSelections();
        break;
      }
      case "bye": {
        peers.delete(from);
        remoteSelections.delete(from);
        emitPeers();
        emitSelections();
        break;
      }
      default:
        break;
    }
  }

  function onStorage(event) {
    if (event.key !== storageKey || !event.newValue) return;
    try {
      handleRaw(JSON.parse(event.newValue));
    } catch (error) {
      // A malformed message from another tab is ignored.
    }
  }

  /* --------------------------------------------------------------- store */

  function publishNow() {
    pendingPublish = 0;
    if (closed || store.previewing) return;
    send("doc", { rev: revision, doc: store.doc });
  }

  const offStore = store.on((event) => {
    if (closed || applyingRemote) return;
    if (!event || event.type !== "change") return;
    if (event.hint && (event.hint.live || event.hint.remote)) return;
    if (store.previewing) return;
    // Only committed changes are sent: live stroke and drag previews stay local
    // until the gesture commits, and then go out as one document update.
    const time = Math.max(Date.now(), revision.time + 1);
    revision = { time, origin };
    if (!pendingPublish) pendingPublish = setTimeout(publishNow, publishDelayMs);
  });

  /* -------------------------------------------------------------- start */

  function announce() {
    send("hello", { mode: localMode });
  }

  function onPageHide() {
    send("bye");
  }

  function onVisibility() {
    if (document.visibilityState === "visible") announce();
  }

  if (channel) channel.onmessage = (event) => handleRaw(event.data);
  window.addEventListener("storage", onStorage);
  window.addEventListener("pagehide", onPageHide);
  document.addEventListener("visibilitychange", onVisibility);
  const heartbeat = setInterval(() => {
    cleanupPeers();
    send("presence", { mode: localMode });
  }, Math.max(400, heartbeatMs));

  announce();

  function close() {
    if (closed) return;
    send("bye");
    closed = true;
    clearInterval(heartbeat);
    if (pendingPublish) {
      clearTimeout(pendingPublish);
      pendingPublish = 0;
    }
    offStore();
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("pagehide", onPageHide);
    document.removeEventListener("visibilitychange", onVisibility);
    if (channel) {
      try {
        channel.close();
      } catch (error) {
        // Already closed.
      }
      channel = null;
    }
  }

  return {
    origin,
    close,
    getRevision: () => ({ ...revision }),
    getPresence,
    presenceCount,
    getRemoteSelections,
    setSelection,
    setLocalMode,
    announce,
    onPeersChanged(listener) {
      peerListeners.add(listener);
      return () => peerListeners.delete(listener);
    },
    onSelectionsChanged(listener) {
      selectionListeners.add(listener);
      return () => selectionListeners.delete(listener);
    },
    // Testing hook: apply a raw envelope as if it came from another tab.
    receive(raw) {
      handleRaw(raw);
    },
  };
}
