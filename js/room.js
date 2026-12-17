// Collaboration links instead of accounts.
//
// Share this page creates an in-memory room, puts #room=<id> in the address and
// offers the link to copy. Opening that link asks for a name, then joins the
// same page live. The browser that created the room is called "owner"; everyone
// else is the name they typed. The name is a label, not an identity. A share
// link can also be view-only: a separate capability that watches live updates
// and presence, while the server refuses its ops and the viewer stays read-only.
// A room can ask for a passphrase: the Share sheet sends it once when the room
// is created, the server checks it on every request that touches the room, and
// everyone who joins types it into the join prompt. The passphrase is kept in
// memory for the session only — never in the page, the link or this browser's
// storage. The Share sheet shows when the link expires and can revoke it,
// deleting the room and closing every open stream while leaving local pages
// untouched.

import { closeSheetFocus, openSheetFocus, trapSheetTab } from "./ui-focus.js";

const $ = (id) => document.getElementById(id);
const OWNED_KEY = "paint.roomOwned";
const NAME_KEY = "paint.painterName";
const SHARE_EDIT_NOTE =
  "Anyone with the link can edit, with no account or sign-up. The link lives while the server is running; revoke it in this sheet or leave the room unused for 12 hours, and save a copy if the design matters.";
const SHARE_VIEW_NOTE =
  "Anyone with the link can view the live page but cannot change it, with no account or sign-up. The link lives while the server is running; revoke it in this sheet or leave the room unused for 12 hours, and save a copy if the design matters.";

function formatExpiry(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export async function api(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = { ...(options.headers || {}) };
  const key = headersFor(path);
  if (key) Object.assign(headers, key);
  let body;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch (error) {
    const offline = new Error("The network is not available.");
    offline.offline = true;
    throw offline;
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (error) {
      data = null;
    }
  }
  if (!response.ok) {
    const error = new Error((data && data.error) || `Request failed (${response.status}).`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

let room = null;
let currentRoomId = null;
let currentViewId = "";
let currentAccess = "edit";
let shareAccess = "edit";
let readOnlySession = false;
let currentName = "";
let isOwner = false;
let joined = false;
let localBackup = null;
let currentExpiresAt = "";
let currentPassphrase = "";
let shareOpen = false;
let joinOpen = false;
let lastShareFocus = null;
let lastJoinFocus = null;
let pendingJoin = null;
let dismissedHash = "";
let revokingId = "";

function notify(message) {
  if (typeof room?.notify === "function") room.notify(message);
}

/**
 * The passphrase header for one room path, or null: only the room this browser
 * is joined to gets the secret, so a probe of some other link never carries it.
 */
export function keyHeaders(roomId) {
  if (!currentPassphrase || !currentRoomId || roomId !== currentRoomId) return null;
  return { "x-room-key": currentPassphrase };
}

function headersFor(path) {
  const match = String(path).match(/^\/api\/rooms\/([^/?]+)/);
  if (!match) return null;
  try {
    return keyHeaders(decodeURIComponent(match[1]));
  } catch (error) {
    return null;
  }
}

function readOwned() {
  try {
    const raw = JSON.parse(localStorage.getItem(OWNED_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((id) => typeof id === "string" && id) : [];
  } catch (error) {
    return [];
  }
}

function addOwned(id) {
  const list = readOwned();
  if (!list.includes(id)) list.push(id);
  try {
    localStorage.setItem(OWNED_KEY, JSON.stringify(list.slice(-60)));
  } catch (error) {
    // Private browsing can refuse; this visit still knows the room.
  }
}

function isOwned(id) {
  return readOwned().includes(id);
}

function loadPainterName() {
  try {
    const raw = localStorage.getItem(NAME_KEY);
    const text = typeof raw === "string" ? raw.trim().slice(0, 24) : "";
    return text || "Painter";
  } catch (error) {
    return "Painter";
  }
}

function savePainterName(name) {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch (error) {
    // Private browsing can refuse; the name still lasts this visit.
  }
}

function hashRoomId() {
  const hash = location.hash.replace(/^#/, "");
  if (!hash) return "";
  const params = new URLSearchParams(hash);
  const raw = String(params.get("room") || "").trim();
  // A room id is 128 random bits in base64url. Anything else is not a room we
  // could have made, so it is ignored rather than sent to the server as a path.
  return /^[A-Za-z0-9_-]{16,64}$/.test(raw) ? raw : "";
}

function setRoomHash(id) {
  const base = `${location.pathname}${location.search}`;
  const next = id ? `${base}#room=${encodeURIComponent(id)}` : base;
  try {
    history.replaceState(null, "", next);
  } catch (error) {
    location.hash = id ? `room=${encodeURIComponent(id)}` : "";
  }
}

function shareLink(id) {
  return `${location.origin}${location.pathname}${location.search}#room=${encodeURIComponent(id)}`;
}

function renderShare() {
  const panel = $("share-room-panel");
  const createPanel = $("share-create-panel");
  const input = $("share-link-input");
  const accessSelect = $("share-access");
  const note = $("share-status");
  const accessNote = $("share-note");
  const expiry = $("share-expiry");
  if (!panel || !createPanel || !input) return;
  if (accessSelect) accessSelect.value = shareAccess;
  if (currentRoomId) {
    const viewLink = currentAccess === "view" && currentViewId;
    input.value = shareLink(viewLink ? currentViewId : currentRoomId);
    panel.hidden = false;
    createPanel.hidden = true;
    if (expiry) {
      const when = formatExpiry(currentExpiresAt);
      expiry.hidden = !when;
      expiry.textContent = when ? `Expires ${when} if no one opens or edits the room.` : "";
    }
    if (note) {
      const protectedNote = currentPassphrase
        ? " This room asks for its passphrase, so share it separately from the link."
        : "";
      if (isOwner) {
        note.textContent = viewLink
          ? `You are owner. Anyone with this link can view the live page but cannot change it while the server is up.${protectedNote}`
          : `You are owner. Anyone with this link can edit while the server is up.${protectedNote}`;
      } else {
        note.textContent = viewLink
          ? `You joined as ${currentName}. This link is view only.`
          : `You joined as ${currentName}. Anyone with this link can edit.`;
      }
    }
    if (accessNote) accessNote.textContent = viewLink ? SHARE_VIEW_NOTE : SHARE_EDIT_NOTE;
  } else {
    panel.hidden = true;
    createPanel.hidden = false;
    if (expiry) {
      expiry.hidden = true;
      expiry.textContent = "";
    }
    if (note) {
      note.textContent =
        shareAccess === "view"
          ? "Create a view-only link for this page. Anyone with it can watch live updates but cannot change it; no account is needed."
          : "Create a link for this page. Anyone with it can edit; no account is needed.";
    }
    if (accessNote) accessNote.textContent = shareAccess === "view" ? SHARE_VIEW_NOTE : SHARE_EDIT_NOTE;
  }
}

function refreshShareExpiry(id) {
  if (!id || id !== currentRoomId) return;
  api(`/api/rooms/${encodeURIComponent(id)}`)
    .then((data) => {
      if (id !== currentRoomId) return;
      if (data && typeof data.expiresAt === "string") currentExpiresAt = data.expiresAt;
      if (shareOpen) renderShare();
    })
    .catch((error) => {
      if (id === currentRoomId && error && error.status === 404) {
        endRoom("That collaboration link is no longer live.");
      }
    });
}

function openShareSheet() {
  const sheet = $("sheet-share");
  const scrim = $("share-scrim");
  if (!sheet || !scrim) return;
  if (typeof room?.closeSheets === "function") room.closeSheets();
  if (document.activeElement instanceof HTMLElement && document.activeElement !== sheet) {
    lastShareFocus = document.activeElement;
  }
  renderShare();
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  if (!sheet.hasAttribute("tabindex")) sheet.tabIndex = -1;
  sheet.classList.add("open");
  sheet.setAttribute("aria-hidden", "false");
  scrim.hidden = false;
  openSheetFocus(sheet, scrim);
  requestAnimationFrame(() => scrim.classList.add("open"));
  shareOpen = true;
  if (currentRoomId) refreshShareExpiry(currentRoomId);
}

function closeShareSheet(options = {}) {
  const sheet = $("sheet-share");
  const scrim = $("share-scrim");
  if (!sheet || !shareOpen) return;
  sheet.classList.remove("open");
  sheet.setAttribute("aria-hidden", "true");
  scrim.classList.remove("open");
  shareOpen = false;
  closeSheetFocus();
  const restore = options.restoreFocus === false ? null : lastShareFocus;
  lastShareFocus = null;
  if (restore && document.contains(restore) && typeof restore.focus === "function" && !restore.disabled) {
    restore.focus({ preventScroll: true });
  }
  setTimeout(() => {
    if (!shareOpen) scrim.hidden = true;
  }, 280);
}

function openJoinDialog(id, data, options = {}) {
  const sheet = $("join-dialog");
  const scrim = $("join-scrim");
  if (!sheet || !scrim) return;
  if (typeof room?.closeSheets === "function") room.closeSheets();
  if (document.activeElement instanceof HTMLElement && document.activeElement !== sheet) {
    lastJoinFocus = document.activeElement;
  }
  pendingJoin = { id, room: data || null };
  const nameInput = $("join-name-input");
  if (nameInput) nameInput.value = loadPainterName();
  const keyField = $("join-passphrase-field");
  const keyInput = $("join-passphrase");
  const needsKey = options.needsPassphrase === true;
  if (keyField) keyField.hidden = !needsKey;
  if (keyInput) keyInput.value = "";
  const roomName = $("join-room-name");
  if (roomName) roomName.textContent = needsKey ? "Join a protected room" : `Join “${(data && data.name) || "Untitled"}”`;
  const count = data && Array.isArray(data.presence) ? data.presence.length : 0;
  const countEl = $("join-room-count");
  const viewOnly = data && data.readOnly === true;
  if (countEl) {
    const here = count
      ? `${count} painter${count === 1 ? "" : "s"} already here. Choose the name they will see.`
      : "Be the first to join. Choose the name they will see.";
    countEl.textContent = needsKey ? "This room asks for its passphrase before it opens." : viewOnly ? `${here} This link is view only.` : here;
  }
  const submit = $("join-form")?.querySelector('button[type="submit"]');
  if (submit) submit.textContent = needsKey ? "Join the page" : viewOnly ? "View the page" : "Join the page";
  const status = $("join-status");
  if (status) status.textContent = "";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  if (!sheet.hasAttribute("tabindex")) sheet.tabIndex = -1;
  sheet.classList.add("open");
  sheet.setAttribute("aria-hidden", "false");
  scrim.hidden = false;
  openSheetFocus(sheet, scrim);
  requestAnimationFrame(() => {
    scrim.classList.add("open");
    if (needsKey && keyInput) keyInput.focus({ preventScroll: true });
    else if (nameInput) nameInput.focus({ preventScroll: true });
  });
  joinOpen = true;
}

function closeJoinDialog(options = {}) {
  const sheet = $("join-dialog");
  const scrim = $("join-scrim");
  if (!sheet || !joinOpen) return;
  sheet.classList.remove("open");
  sheet.setAttribute("aria-hidden", "true");
  scrim.classList.remove("open");
  joinOpen = false;
  const restore = options.restoreFocus === false ? null : lastJoinFocus;
  lastJoinFocus = null;
  closeSheetFocus();
  if (options.cancel && pendingJoin) dismissedHash = pendingJoin.id;
  pendingJoin = null;
  if (restore && document.contains(restore) && typeof restore.focus === "function" && !restore.disabled) {
    restore.focus({ preventScroll: true });
  }
  setTimeout(() => {
    if (!joinOpen) scrim.hidden = true;
  }, 280);
}

async function sharePage() {
  if (!room) return;
  if (readOnlySession) {
    notify("This collaboration link is view-only.");
    return;
  }
  if (currentRoomId) {
    openShareSheet();
    return;
  }
  const doc = typeof room.getCurrentPage === "function" ? room.getCurrentPage() : null;
  if (!doc || typeof doc !== "object") {
    notify("Open a page before sharing it.");
    return;
  }
  if (typeof room.closeSheets === "function") room.closeSheets();
  const requestedAccess = shareAccess === "view" ? "view" : "edit";
  const keyInput = $("share-passphrase");
  const passphrase = keyInput && typeof keyInput.value === "string" ? keyInput.value.trim().slice(0, 128) : "";
  try {
    const created = await api("/api/rooms", {
      method: "POST",
      body: { doc, actor: room.getActor ? room.getActor() : "", passphrase },
    });
    if (!created || typeof created.id !== "string") throw new Error("The server did not create a room.");
    currentRoomId = created.id;
    currentViewId = typeof created.viewId === "string" ? created.viewId : "";
    currentAccess = requestedAccess === "view" && currentViewId ? "view" : "edit";
    currentExpiresAt = typeof created.expiresAt === "string" ? created.expiresAt : "";
    currentPassphrase = passphrase;
    readOnlySession = false;
    currentName = "owner";
    isOwner = true;
    joined = true;
    localBackup = doc;
    addOwned(created.id);
    setRoomHash(created.id);
    const joinedOk =
      typeof room.onJoined === "function"
        ? room.onJoined({
            id: created.id,
            seq: created.seq || 0,
            name: "owner",
            owner: true,
            adopt: false,
            readOnly: false,
          })
        : true;
    openShareSheet();
    if (joinedOk === false) notify("Share link created, but the live connection could not start.");
    else notify(
      currentAccess === "view"
        ? "View-only link ready — copy it to invite someone."
        : "Share link ready — copy it to invite someone.",
    );
  } catch (error) {
    notify(error.message || "A share link could not be created.");
  }
}

async function joinFromHash() {
  if (!room) return;
  const id = hashRoomId();
  if (!id) return;
  if (id === currentRoomId || id === dismissedHash) return;
  try {
    const data = await api(`/api/rooms/${encodeURIComponent(id)}`);
    if (isOwned(id)) {
      currentRoomId = id;
      currentViewId = typeof data.viewId === "string" ? data.viewId : "";
      currentAccess = "edit";
      currentExpiresAt = typeof data.expiresAt === "string" ? data.expiresAt : "";
      readOnlySession = false;
      currentName = "owner";
      isOwner = true;
      joined = true;
      localBackup = typeof room.getCurrentPage === "function" ? room.getCurrentPage() : null;
      const joinedOk =
        typeof room.onJoined === "function"
          ? room.onJoined({ id, seq: data.seq || 0, name: "owner", owner: true, adopt: true, doc: data.doc, readOnly: false })
          : true;
      if (joinedOk === false) {
        currentRoomId = null;
        currentViewId = "";
        currentAccess = "edit";
        currentExpiresAt = "";
        currentPassphrase = "";
        readOnlySession = false;
        currentName = "";
        isOwner = false;
        joined = false;
        localBackup = null;
        notify("That link opened the page, but the live connection could not start.");
      }
      return;
    }
    openJoinDialog(id, data);
  } catch (error) {
    if (error.status === 403 && error.data && error.data.passphraseRequired) {
      // The room asks for its passphrase before it shows anything, including
      // to this browser's owner reopening their own link.
      openJoinDialog(id, null, { needsPassphrase: true });
      return;
    }
    if (error.status === 404) notify("That collaboration link is no longer live.");
    else notify(error.message || "That collaboration link could not be opened.");
  }
}

async function confirmJoin() {
  if (!pendingJoin) return;
  const input = $("join-name-input");
  const name = (input && input.value ? input.value.trim().slice(0, 24) : "") || "Painter";
  const keyInput = $("join-passphrase");
  const passphrase = keyInput && typeof keyInput.value === "string" ? keyInput.value.trim() : "";
  const id = pendingJoin.id;
  const status = $("join-status");
  if (status) status.textContent = "Joining…";
  try {
    const data = await api(`/api/rooms/${encodeURIComponent(id)}`, {
      headers: passphrase ? { "x-room-key": passphrase } : {},
    });
    const readOnly = data && data.readOnly === true;
    const owner = isOwned(id);
    const displayName = owner ? "owner" : name;
    localBackup = typeof room.getCurrentPage === "function" ? room.getCurrentPage() : null;
    currentRoomId = id;
    currentViewId = readOnly ? id : typeof data.viewId === "string" ? data.viewId : "";
    currentAccess = readOnly ? "view" : "edit";
    currentExpiresAt = typeof data.expiresAt === "string" ? data.expiresAt : "";
    currentPassphrase = passphrase;
    readOnlySession = readOnly;
    currentName = displayName;
    isOwner = owner;
    joined = true;
    dismissedHash = "";
    const joinedOk =
      typeof room.onJoined === "function"
        ? room.onJoined({ id, seq: data.seq || 0, name: displayName, owner, adopt: true, doc: data.doc, readOnly })
        : true;
    if (joinedOk === false) {
      currentRoomId = null;
      currentViewId = "";
      currentAccess = "edit";
      currentExpiresAt = "";
      currentPassphrase = "";
      readOnlySession = false;
      currentName = "";
      isOwner = false;
      joined = false;
      localBackup = null;
      if (status) status.textContent = "The page loaded, but the live connection could not start. Tap Join to try again.";
      return;
    }
    if (!owner) savePainterName(name);
    closeJoinDialog({ restoreFocus: false });
    notify(readOnly ? `Viewing as ${displayName}.` : `Joined as ${displayName}.`);
  } catch (error) {
    if (error.status === 403 && error.data && error.data.passphraseRequired) {
      const keyField = $("join-passphrase-field");
      if (keyField) keyField.hidden = false;
      const keyFieldInput = $("join-passphrase");
      if (keyFieldInput) keyFieldInput.focus({ preventScroll: true });
    }
    if (status) status.textContent = error.message || "That room could not be joined.";
    if (error.status === 404) {
      // The link disappeared while the dialog was open.
    }
  }
}

function clearShareKeyField() {
  const keyInput = $("share-passphrase");
  if (keyInput) keyInput.value = "";
}

function leaveRoom() {
  if (!currentRoomId) {
    closeShareSheet();
    setRoomHash("");
    return;
  }
  const backup = localBackup;
  currentRoomId = null;
  currentViewId = "";
  currentAccess = "edit";
  shareAccess = "edit";
  currentExpiresAt = "";
  currentPassphrase = "";
  clearShareKeyField();
  readOnlySession = false;
  currentName = "";
  isOwner = false;
  joined = false;
  localBackup = null;
  dismissedHash = "";
  revokingId = "";
  setRoomHash("");
  closeShareSheet();
  if (typeof room.onLeave === "function") room.onLeave(backup || null);
  notify("Left the live room.");
}

function endRoom(message) {
  if (!currentRoomId) return;
  currentRoomId = null;
  currentViewId = "";
  currentAccess = "edit";
  shareAccess = "edit";
  currentExpiresAt = "";
  currentPassphrase = "";
  clearShareKeyField();
  readOnlySession = false;
  currentName = "";
  isOwner = false;
  joined = false;
  localBackup = null;
  dismissedHash = "";
  revokingId = "";
  setRoomHash("");
  closeShareSheet();
  // The page on screen is kept as the local page; nothing is replaced or removed.
  if (typeof room.onLeave === "function") room.onLeave(null);
  if (message) notify(message);
}

async function revokeShare() {
  if (!room || !currentRoomId) return;
  if (readOnlySession) {
    notify("This collaboration link is view-only.");
    return;
  }
  const confirmed = window.confirm(
    "Revoke this collaboration link? The room and all its links stop working at once. Your local page is kept.",
  );
  if (!confirmed) return;
  const id = currentRoomId;
  revokingId = id;
  try {
    await api(`/api/rooms/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (id === currentRoomId) endRoom("Collaboration link revoked. Your page is still here.");
  } catch (error) {
    if (id !== currentRoomId) return;
    if (error.status === 404) endRoom("That collaboration link is no longer live.");
    else notify(error.message || "That collaboration link could not be revoked.");
  } finally {
    if (revokingId === id) revokingId = "";
  }
}

export function initRoom(options = {}) {
  room = options;
  const shareSheet = $("sheet-share");
  const shareScrim = $("share-scrim");
  if (shareSheet && shareScrim) {
    shareScrim.addEventListener("click", () => closeShareSheet());
    document.querySelectorAll("[data-share-close]").forEach((button) => {
      button.addEventListener("click", () => closeShareSheet());
    });
  }
  const joinSheet = $("join-dialog");
  const joinScrim = $("join-scrim");
  if (joinSheet && joinScrim) {
    joinScrim.addEventListener("click", () => closeJoinDialog({ cancel: true }));
    document.querySelectorAll("[data-join-close]").forEach((button) => {
      button.addEventListener("click", () => closeJoinDialog({ cancel: true }));
    });
  }

  for (const id of ["paint-share-btn", "ui-share-btn", "btn-share-menu", "ui-btn-share-menu"]) {
    $(id)?.addEventListener("click", () => {
      if (readOnlySession) {
        notify("This collaboration link is view-only.");
        return;
      }
      openShareSheet();
    });
  }
  $("share-create-page")?.addEventListener("click", () => sharePage());
  $("share-access")?.addEventListener("change", (event) => {
    shareAccess = event.target && event.target.value === "view" ? "view" : "edit";
    if (!currentRoomId) renderShare();
  });
  $("share-copy")?.addEventListener("click", async () => {
    const input = $("share-link-input");
    const link = input ? input.value : "";
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      notify("Share link copied.");
    } catch (error) {
      try {
        input.select();
        document.execCommand("copy");
        notify("Share link copied.");
      } catch (fallbackError) {
        notify("Select the link and copy it.");
      }
    }
  });
  $("share-leave")?.addEventListener("click", () => leaveRoom());
  $("share-revoke")?.addEventListener("click", () => revokeShare());
  $("join-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    confirmJoin();
  });

  document.addEventListener("keydown", (event) => {
    if (shareOpen) {
      if (event.key === "Tab") {
        trapSheetTab(event, shareSheet);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeShareSheet();
        return;
      }
    }
    if (joinOpen) {
      if (event.key === "Tab") {
        trapSheetTab(event, joinSheet);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeJoinDialog({ cancel: true });
        return;
      }
    }
  });

  window.addEventListener("hashchange", () => {
    const id = hashRoomId();
    if (!id) return;
    if (id === currentRoomId) return;
    joinFromHash();
  });

  Promise.resolve().then(joinFromHash);

  return {
    open: sharePage,
    close() {
      closeShareSheet({ restoreFocus: false });
      closeJoinDialog({ restoreFocus: false });
    },
    leave: leaveRoom,
    ended: (message) => {
      const revoked = revokingId && revokingId === currentRoomId;
      endRoom(revoked ? "Collaboration link revoked. Your page is still here." : message);
    },
    current: () => currentRoomId,
    isReadOnly: () => readOnlySession,
    access: () => currentAccess,
    expiresAt: () => currentExpiresAt,
    joinFromHash,
    actor: () => (typeof room?.getActor === "function" ? room.getActor() : ""),
  };
}
