// Following another painter's viewport in a live room.
//
// The presence line in the top bar (and in Presentation for view-only viewers)
// opens a small list of the painters in the room, each with a Follow button.
// Following makes this browser's viewport track that painter — their mode, their
// active screen and their pan position, published through presence — until the
// person taps Stop following, moves the viewport themselves or the painter
// leaves. Following is a view change only: it publishes no ops, never changes
// the followed side's active screen and never touches either undo stack, and a
// view-only viewer can follow exactly like an editor.

const MODE_LABELS = { paint: "Paint", builder: "Screens" };

export function initFollow(options = {}) {
  const {
    getPresence = () => [],
    applyViewport = () => {},
    notify = () => {},
  } = options;

  let followed = null; // { actor, name }
  let chip = null;
  let chipLabel = null;
  let pop = null;
  let popList = null;
  let popOpen = false;
  let popAnchor = null;

  function ensureDom() {
    if (chip && pop) return;
    if (!chip) {
      chip = document.createElement("div");
      chip.className = "follow-chip";
      chip.hidden = true;
      chip.setAttribute("role", "status");
      chipLabel = document.createElement("span");
      chipLabel.className = "follow-chip-label";
      const stopButton = document.createElement("button");
      stopButton.type = "button";
      stopButton.className = "follow-chip-stop";
      stopButton.textContent = "Stop";
      stopButton.setAttribute("aria-label", "Stop following");
      stopButton.addEventListener("click", () => stop());
      chip.append(chipLabel, stopButton);
      document.body.append(chip);
    }
    if (!pop) {
      pop = document.createElement("div");
      pop.className = "presence-pop";
      pop.hidden = true;
      pop.setAttribute("role", "dialog");
      pop.setAttribute("aria-label", "Painters in this room");
      popList = document.createElement("div");
      popList.className = "presence-pop-list";
      pop.append(popList);
      document.body.append(pop);
    }
  }

  function renderChip() {
    if (!chip) return;
    if (followed) {
      chipLabel.textContent = `Following ${followed.name}`;
      chip.hidden = false;
    } else {
      chip.hidden = true;
      chipLabel.textContent = "";
    }
  }

  function onDocPointerDown(event) {
    if (!popOpen) return;
    const target = event.target;
    if (target instanceof Node && (pop.contains(target) || (popAnchor && popAnchor.contains(target)))) return;
    closePop();
  }

  function onDocKeyDown(event) {
    if (!popOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closePop();
    }
  }

  function renderPop() {
    if (!popList) return;
    popList.replaceChildren();
    const list = getPresence();
    for (const entry of list) {
      if (!entry || !entry.actor) continue;
      const row = document.createElement("div");
      row.className = "presence-pop-row";
      const name = document.createElement("span");
      name.className = "presence-pop-name";
      name.textContent = entry.name || "Painter";
      const mode = document.createElement("span");
      mode.className = "presence-pop-mode";
      mode.textContent = MODE_LABELS[entry.mode] || "";
      const active = Boolean(followed && followed.actor === entry.actor);
      const button = document.createElement("button");
      button.type = "button";
      button.className = active ? "btn small ghost follow-btn is-on" : "btn small ghost follow-btn";
      button.textContent = active ? "Stop following" : "Follow";
      button.setAttribute("aria-pressed", String(active));
      button.addEventListener("click", () => {
        if (active) stop();
        else start(entry);
        renderPop();
      });
      row.append(name, mode, button);
      popList.append(row);
    }
    if (!popList.children.length) {
      const empty = document.createElement("p");
      empty.className = "presence-pop-empty";
      empty.textContent = "No one else is in this room yet.";
      popList.append(empty);
    }
  }

  function positionPop() {
    if (!pop || !popAnchor) return;
    const rect = popAnchor.getBoundingClientRect();
    const width = pop.offsetWidth || 220;
    const margin = 8;
    const left = Math.min(
      Math.max(margin, rect.left),
      Math.max(margin, window.innerWidth - width - margin),
    );
    pop.style.left = `${left}px`;
    pop.style.top = `${Math.min(window.innerHeight - 40, rect.bottom + 6)}px`;
  }

  function openPop(anchor) {
    ensureDom();
    popAnchor = anchor || null;
    popOpen = true;
    renderPop();
    pop.hidden = false;
    positionPop();
    document.addEventListener("pointerdown", onDocPointerDown, true);
    document.addEventListener("keydown", onDocKeyDown, true);
  }

  function closePop() {
    if (!popOpen) return;
    popOpen = false;
    popAnchor = null;
    if (pop) pop.hidden = true;
    document.removeEventListener("pointerdown", onDocPointerDown, true);
    document.removeEventListener("keydown", onDocKeyDown, true);
  }

  /** Track a painter: remember them and jump to the viewport they publish now. */
  function start(entry) {
    if (!entry || !entry.actor) return false;
    const target = getPresence().find((item) => item && item.actor === entry.actor);
    if (!target) return false;
    followed = { actor: target.actor, name: target.name || "Painter" };
    ensureDom();
    renderChip();
    closePop();
    if (target.viewport) applyViewport(target.viewport);
    notify(`Following ${followed.name}.`);
    return true;
  }

  function stop(message) {
    if (!followed) return false;
    const name = followed.name;
    followed = null;
    renderChip();
    closePop();
    if (message) notify(message);
    else notify(`Stopped following ${name}.`);
    return true;
  }

  /**
   * The person moved this browser's viewport themselves: following ends at
   * once, and the new view keeps publishing so others can follow it.
   */
  function userMoved() {
    if (!followed) return false;
    followed = null;
    renderChip();
    return true;
  }

  /**
   * A presence update arrived. If the followed painter is gone from the room,
   * following ends; otherwise their newest viewport is applied.
   */
  function syncPresence(list) {
    if (!followed) {
      if (popOpen) renderPop();
      return;
    }
    const entry = (Array.isArray(list) ? list : []).find((item) => item && item.actor === followed.actor);
    if (!entry) {
      const name = followed.name;
      followed = null;
      renderChip();
      if (popOpen) renderPop();
      notify(`${name} left the room — stopped following.`);
      return;
    }
    if (entry.viewport) applyViewport(entry.viewport);
    if (popOpen) renderPop();
  }

  /** The room ended or this browser left it: nothing is followed any more. */
  function roomEnded() {
    if (followed) {
      followed = null;
      renderChip();
    }
    closePop();
  }

  function initLines() {
    document.querySelectorAll(".presence-line").forEach((line) => {
      // The presence lines are spans in the markup; from here on they open the
      // painters popover, so they behave like a button for every input.
      if (line.tagName !== "BUTTON") {
        line.setAttribute("role", "button");
        line.setAttribute("tabindex", "0");
        line.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          togglePop(line);
        });
      }
      line.addEventListener("click", () => togglePop(line));
    });
  }

  function togglePop(line) {
    if (line.hidden) return;
    if (popOpen && popAnchor === line) closePop();
    else openPop(line);
  }

  initLines();

  return {
    start,
    stop,
    userMoved,
    syncPresence,
    roomEnded,
    isFollowing: () => Boolean(followed),
    followedActor: () => (followed ? followed.actor : ""),
    followedName: () => (followed ? followed.name : ""),
  };
}
