// Comment pins with names on the shared page.
//
// A comment is a point on the paper or on one screen, a short note, the
// author's name and the time it was written. Comments are ordinary objects on
// the page document (`doc.comments`), so the existing live ops, tab sync, undo
// stack and autosave carry them without any new transport. They are overlays:
// nothing that renders or exports the page reads them.
//
// The pins themselves are drawn two ways — into the Paint overlay canvas (with
// the same mapping the UI underlay uses, so a pin on a screen sits on that
// screen), and as small DOM pins inside each Screens board shell. The Comments
// sheet lists every pin; resolving or deleting one is an ordinary page change.

import { uid } from "./document.js";
import { paintDocFor, paintPageFor, SHARED_PAINT_PAGE_ID } from "./page.js";

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function timeLabel(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function initComments(options = {}) {
  const {
    store,
    view,
    notify = () => {},
    openSheet: openSheetFor = () => {},
    closeSheet: closeSheetFor = () => {},
    liveName = () => "Painter",
  } = options;
  if (!store) throw new Error("initComments needs the page store.");

  const doc = () => store.doc;
  const commentsOf = (target = doc()) => (Array.isArray(target.comments) ? target.comments : []);
  const authorName = () => {
    const name = liveName();
    return typeof name === "string" && name.trim() ? name.trim().slice(0, 40) : "Painter";
  };
  const readOnly = () => store.readOnly === true;

  let placing = false;
  let pendingPlace = null;
  let hoverPinId = null;

  const composer = () => document.getElementById("comment-composer");
  const sheetOpen = () => {
    const sheet = document.getElementById("sheet-comments");
    return Boolean(sheet && sheet.classList.contains("open"));
  };

  /* ------------------------------------------------------------ placement */

  function beginPlace() {
    if (readOnly()) {
      notify("This link is view-only; comments cannot be added.");
      return false;
    }
    if (placing) {
      cancelPlace();
      return false;
    }
    placing = true;
    document.body.classList.add("placing-comment");
    notify("Tap the paper or a screen to drop a comment pin; Esc cancels.");
    return true;
  }

  function cancelPlace() {
    placing = false;
    pendingPlace = null;
    document.body.classList.remove("placing-comment");
  }

  function screenName(target = doc(), screenId) {
    const screen = (target.screens || []).find((item) => item.id === screenId);
    return screen ? screen.name || "Screen" : "a missing screen";
  }

  function placeLabel() {
    if (!pendingPlace) return "On paper";
    return pendingPlace.screenId ? `On ${screenName(doc(), pendingPlace.screenId)}` : "On paper";
  }

  function openComposer(anchor) {
    const box = composer();
    if (!box) return;
    box.hidden = false;
    const place = box.querySelector("#comment-place");
    if (place) place.textContent = placeLabel();
    const name = box.querySelector("#comment-as");
    if (name) name.textContent = authorName();
    const text = box.querySelector("#comment-text");
    if (text) {
      text.value = "";
      text.focus({ preventScroll: true });
    }
    const rect = box.getBoundingClientRect();
    const x = clamp(anchor.x + 12, 8, Math.max(8, window.innerWidth - rect.width - 8));
    const y = clamp(anchor.y + 12, 8, Math.max(8, window.innerHeight - rect.height - 8));
    box.style.left = `${Math.round(x)}px`;
    box.style.top = `${Math.round(y)}px`;
  }

  function closeComposer() {
    const box = composer();
    if (box) box.hidden = true;
  }

  function makeComment(place, text) {
    const comment = {
      id: uid("comment"),
      x: place.x,
      y: place.y,
      text,
      author: authorName(),
      at: new Date().toISOString(),
      resolved: false,
    };
    if (place.screenId) comment.screenId = place.screenId;
    else if (place.paintPageId && place.paintPageId !== SHARED_PAINT_PAGE_ID) {
      comment.paintPageId = place.paintPageId;
    }
    return comment;
  }

  function commitComposer() {
    const box = composer();
    const text = box ? String(box.querySelector("#comment-text")?.value || "").trim() : "";
    if (!pendingPlace) {
      closeComposer();
      return;
    }
    if (!text) {
      notify("Type a short note for the pin.");
      return;
    }
    if (readOnly()) {
      notify("This link is view-only; comments cannot be added.");
      closeComposer();
      cancelPlace();
      return;
    }
    const place = pendingPlace;
    closeComposer();
    cancelPlace();
    try {
      store.change((draft) => {
        if (!Array.isArray(draft.comments)) draft.comments = [];
        draft.comments.push(makeComment(place, text.slice(0, 280)));
      }, { comments: true });
      notify("Comment pinned.");
    } catch (error) {
      notify(error.message || "The comment could not be added.");
    }
  }

  /* -------------------------------------------------- pins in Paint mode */

  function pinPoints(v) {
    const target = v.paintDoc();
    const points = [];
    for (let index = 0; index < commentsOf().length; index += 1) {
      const comment = commentsOf()[index];
      if (!comment) continue;
      if (comment.screenId) {
        // A pin on a screen sits on that screen's fitted rect, the same
        // mapping the UI underlay draws with — but only when it is shown.
        if (v.showUiLayout === false) continue;
        if (comment.screenId !== v.store.activeScreenId) continue;
        const screen = (doc().screens || []).find((item) => item.id === comment.screenId);
        if (!screen || screen.visible === false) continue;
        const paint = paintDocFor(doc(), screen.id);
        if (!paint || !paint.canvas) continue;
        const fit = Math.min(paint.canvas.width / screen.width, paint.canvas.height / screen.height);
        points.push({
          comment,
          number: index + 1,
          x: (paint.canvas.width - screen.width * fit) / 2 + comment.x * fit,
          y: (paint.canvas.height - screen.height * fit) / 2 + comment.y * fit,
        });
      } else {
        // A paper pin belongs to the paint page it was dropped on.
        const pageId = comment.paintPageId || SHARED_PAINT_PAGE_ID;
        const activePage = paintPageFor(doc(), v.store.activeScreenId);
        if ((activePage && activePage.id) !== pageId) continue;
        points.push({ comment, number: index + 1, x: comment.x, y: comment.y });
      }
    }
    return points;
  }

  function pinScreenPoint(v, point) {
    const t = v.viewTransform();
    return { x: t.s * point.x + t.ox, y: t.s * point.y + t.oy };
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawPins(v) {
    if (!v || !v.overlay || v.store.previewing) return;
    const points = pinPoints(v);
    if (!points.length && !hoverPinId) return;
    const ctx = v.overlay.getContext("2d");
    if (!ctx) return;
    const dpr = v.dpr || 1;
    const radius = 11 * dpr;
    for (const point of points) {
      const at = pinScreenPoint(v, point);
      const resolved = point.comment.resolved === true;
      const hovered = hoverPinId && point.comment.id === hoverPinId;
      ctx.save();
      ctx.globalAlpha = resolved ? 0.62 : 1;
      ctx.beginPath();
      ctx.arc(at.x, at.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = resolved ? "#e8e2d6" : "#fdfbf6";
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, 2 * dpr);
      ctx.strokeStyle = resolved ? "rgba(18, 17, 15, 0.4)" : "#b33a2b";
      ctx.stroke();
      ctx.fillStyle = resolved ? "rgba(18, 17, 15, 0.55)" : "#12110f";
      ctx.font = `700 ${Math.round(10.5 * dpr)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(point.number), at.x, at.y + 0.5 * dpr);
      if (hovered) {
        const label = point.comment.author || "Painter";
        ctx.font = `600 ${Math.round(11 * dpr)}px sans-serif`;
        const textWidth = ctx.measureText(label).width;
        const pad = 7 * dpr;
        const width = textWidth + pad * 2;
        const height = 18 * dpr;
        const bx = at.x - width / 2;
        const by = at.y - radius - height - 5 * dpr;
        ctx.fillStyle = "rgba(18, 17, 15, 0.92)";
        roundRect(ctx, bx, by, width, height, 5 * dpr);
        ctx.fill();
        ctx.fillStyle = "#f4eee1";
        ctx.textBaseline = "middle";
        ctx.fillText(label, at.x, by + height / 2 + 0.5 * dpr);
      }
      ctx.restore();
    }
  }

  function pinHit(v, event) {
    const point = v.pointerPoint(event);
    const points = pinPoints(v);
    let found = null;
    let best = 16;
    for (const item of points) {
      const at = pinScreenPoint(v, item);
      const distance = Math.hypot(at.x / (v.dpr || 1) - point.x, at.y / (v.dpr || 1) - point.y);
      if (distance <= best) {
        best = distance;
        found = item;
      }
    }
    return found;
  }

  /** Pointer down on the paper: place a pin, or open the sheet from one. */
  function onPaperPointerDown(v, event) {
    if (placing) {
      const target = v.paintDoc();
      const point = v.docPoint(event);
      const paintPageId = paintPageFor(doc(), v.store.activeScreenId)?.id || SHARED_PAINT_PAGE_ID;
      pendingPlace = {
        screenId: null,
        paintPageId,
        x: Math.round(clamp(point.x, 0, target.canvas.width) * 100) / 100,
        y: Math.round(clamp(point.y, 0, target.canvas.height) * 100) / 100,
      };
      cancelPlacingFlag();
      openComposer({ x: event.clientX, y: event.clientY });
      return true;
    }
    const hit = pinHit(v, event);
    if (!hit) return false;
    openSheetFor();
    return true;
  }

  function cancelPlacingFlag() {
    placing = false;
    document.body.classList.remove("placing-comment");
  }

  /** Idle pointer move over the paper: hover a pin to show its author name. */
  function updateHover(v, event) {
    if (event.pointerType && event.pointerType !== "mouse") return false;
    const hit = pinHit(v, event);
    const next = hit ? hit.comment.id : null;
    if (next !== hoverPinId) {
      hoverPinId = next;
      v.render();
    }
    return true;
  }

  /* ------------------------------------------------ pins in Screens mode */

  function syncScreens() {
    const board = document.getElementById("builder-board");
    if (!board) return;
    const target = doc();
    for (const shell of board.querySelectorAll(".ui-board")) {
      const screenId = shell.dataset.screenId;
      let layer = shell.querySelector(".comment-pins");
      if (!layer) {
        layer = document.createElement("div");
        layer.className = "comment-pins";
        shell.append(layer);
      }
      layer.textContent = "";
      const scale = Number(shell.dataset.scale) || 1;
      commentsOf(target).forEach((comment, index) => {
        if (comment.screenId !== screenId) return;
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = comment.resolved ? "comment-pin is-resolved" : "comment-pin";
        pin.dataset.id = comment.id;
        pin.style.left = `${Math.round(comment.x * scale)}px`;
        pin.style.top = `${Math.round(comment.y * scale)}px`;
        pin.setAttribute("aria-label", `Comment ${index + 1} by ${comment.author}`);
        pin.title = comment.text ? `${comment.author}: ${comment.text}` : comment.author;
        pin.innerHTML =
          `<span class="comment-pin-num">${index + 1}</span>` +
          `<span class="comment-pin-name">${escapeHtml(comment.author)}</span>`;
        layer.append(pin);
      });
    }
  }

  /* -------------------------------------------------------- the Comments sheet */

  function contextLabel(target, comment) {
    if (comment.screenId) return `On ${screenName(target, comment.screenId)}`;
    const pageId = comment.paintPageId || SHARED_PAINT_PAGE_ID;
    if (pageId !== SHARED_PAINT_PAGE_ID) {
      const page = (target.paintPages || []).find((item) => item.id === pageId);
      if (page) return `On paint page ${page.name}`;
    }
    return "On paper";
  }

  function renderSheet() {
    const list = document.getElementById("comments-list");
    const count = document.getElementById("comments-count");
    const empty = document.getElementById("comments-empty");
    const add = document.getElementById("btn-add-comment");
    const note = document.getElementById("comments-note");
    if (!list) return;
    const target = doc();
    const comments = commentsOf(target);
    const open = comments.filter((comment) => !comment.resolved).length;
    if (count) {
      count.textContent = comments.length
        ? `${open} open · ${comments.length - open} resolved`
        : "No comments yet";
    }
    if (add) add.hidden = readOnly();
    if (note) note.hidden = !readOnly();
    list.textContent = "";
    if (empty) empty.hidden = comments.length > 0;
    for (let index = 0; index < comments.length; index += 1) {
      const comment = comments[index];
      const row = document.createElement("div");
      row.className = comment.resolved ? "comment-row is-resolved" : "comment-row";
      row.dataset.id = comment.id;
      const meta = [comment.author || "Painter", timeLabel(comment.at), contextLabel(target, comment)]
        .filter(Boolean)
        .map((part) => escapeHtml(part))
        .join(" · ");
      const actions = readOnly()
        ? ""
        : `<div class="comment-actions">` +
          `<button class="btn small ghost" data-action="resolve" type="button">${comment.resolved ? "Reopen" : "Resolve"}</button>` +
          `<button class="btn small ghost danger" data-action="delete" type="button">Delete</button>` +
          `</div>`;
      row.innerHTML =
        `<span class="comment-num">${index + 1}</span>` +
        `<div class="comment-body">` +
        `<p class="comment-text">${escapeHtml(comment.text)}</p>` +
        `<span class="comment-meta">${meta}${comment.resolved ? " · Resolved" : ""}</span>` +
        `</div>` +
        actions;
      list.append(row);
    }
  }

  function setResolved(id, resolved) {
    try {
      store.change((draft) => {
        const comment = (draft.comments || []).find((item) => item.id === id);
        if (!comment) return;
        comment.resolved = resolved === true;
        if (comment.resolved) {
          comment.resolvedBy = authorName();
          comment.resolvedAt = new Date().toISOString();
        } else {
          delete comment.resolvedBy;
          delete comment.resolvedAt;
        }
      }, { comments: true });
    } catch (error) {
      notify(error.message || "The comment could not be changed.");
    }
  }

  function removeComment(id) {
    try {
      store.change((draft) => {
        const index = (draft.comments || []).findIndex((item) => item.id === id);
        if (index >= 0) draft.comments.splice(index, 1);
      }, { comments: true });
      notify("Comment deleted.");
    } catch (error) {
      notify(error.message || "The comment could not be deleted.");
    }
  }

  function onSheetAction(event) {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const row = button.closest("[data-id]");
    if (!row) return;
    const id = row.dataset.id;
    if (button.dataset.action === "resolve") {
      const comment = commentsOf().find((item) => item.id === id);
      setResolved(id, !(comment && comment.resolved));
      renderSheet();
    } else if (button.dataset.action === "delete") {
      removeComment(id);
      renderSheet();
    }
  }

  /* ----------------------------------------------------------------- wire */

  document.getElementById("btn-comments")?.addEventListener("click", () => openSheetFor());
  document.getElementById("ui-btn-comments")?.addEventListener("click", () => openSheetFor());
  document.getElementById("btn-add-comment")?.addEventListener("click", () => {
    if (sheetOpen()) closeSheetFor();
    beginPlace();
  });
  document.getElementById("comments-list")?.addEventListener("click", onSheetAction);
  document.getElementById("comment-cancel")?.addEventListener("click", () => {
    closeComposer();
    cancelPlace();
  });
  document.getElementById("comment-add")?.addEventListener("click", commitComposer);
  document.getElementById("comment-text")?.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      commitComposer();
    }
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && placing) {
      event.preventDefault();
      cancelPlace();
      return;
    }
    const box = composer();
    if (box && !box.hidden && event.key === "Escape") {
      event.preventDefault();
      closeComposer();
      cancelPlace();
    }
  });

  // A pin placed on a screen in Screens mode: capture the tap before the
  // board's own selection handling sees it.
  const board = document.getElementById("builder-board");
  if (board) {
    board.addEventListener(
      "pointerdown",
      (event) => {
        if (!placing) {
          // A pin tap opens the Comments sheet; it must not also clear the
          // board's selection or start a screen gesture underneath it.
          if (event.target.closest?.(".comment-pin")) event.stopPropagation();
          return;
        }
        const shell = event.target.closest?.(".ui-board");
        if (!shell) {
          cancelPlace();
          return;
        }
        event.stopPropagation();
        event.preventDefault();
        const screenEl = shell.querySelector(".ui-screen");
        const rect = (screenEl || shell).getBoundingClientRect();
        const scale = Number(shell.dataset.scale) || 1;
        pendingPlace = {
          screenId: shell.dataset.screenId,
          x: Math.round(clamp((event.clientX - rect.left) / scale, 0, 2400) * 100) / 100,
          y: Math.round(clamp((event.clientY - rect.top) / scale, 0, 2400) * 100) / 100,
        };
        cancelPlacingFlag();
        openComposer({ x: event.clientX, y: event.clientY });
      },
      true,
    );
  }

  // Pins for a clicked board pin: open the Comments sheet.
  document.getElementById("builder-board")?.addEventListener("click", (event) => {
    const pin = event.target.closest?.(".comment-pin");
    if (!pin) return;
    event.stopPropagation();
    openSheetFor();
  });

  // A change from anywhere (local, remote, undo) refreshes an open sheet.
  store.on(() => {
    if (sheetOpen()) renderSheet();
  });

  return {
    beginPlace,
    cancelPlace,
    get placing() {
      return placing;
    },
    drawPins,
    onPaperPointerDown,
    updateHover,
    syncScreens,
    renderSheet,
    count: () => commentsOf().length,
  };
}
