// Paint — the opening chord.
//
// One document, one view, one hand, one agent. The last drawing comes back
// from the shelf; every change is written back shortly after.

import { PaintStore, createDocument, normalizeDocument } from "./document.js";
import { setImageListener } from "./renderer.js";
import { PaintView } from "./tools.js";
import { PaintAgent } from "./agent.js";
import { demoDocument } from "./demo.js";
import { initUI } from "./ui.js";
import { loadDocument, saveDocument } from "./storage.js";

const byId = (id) => document.getElementById(id);

const store = new PaintStore(createDocument({ width: 1500, height: 2000 }));

let ui = null;
const view = new PaintView({
  main: byId("paper"),
  overlay: byId("overlay"),
  stage: byId("stage"),
  store,
  onViewChange: () => {
    if (ui) ui.setZoom();
  },
});

ui = initUI({ store, view });
setImageListener(() => view.requestRender());

const agent = new PaintAgent({
  store,
  notify: (event) => ui.onAgentEvent(event),
});
ui.setAgent(agent);

window.paintAgent = agent.api;
window.paint = { store, view, agent, ui };
window.paintReady = false;

/* --------------------------------------------------------------- autosave */

let saveTimer = 0;

function saveNow() {
  clearTimeout(saveTimer);
  // Never keep a rehearsal: while a script is previewed the document on screen
  // is not the drawing, and writing it would lose the real one on reload.
  if (store.previewing) return;
  saveDocument(store.doc).catch(() => {});
}

store.on(() => {
  view.requestRender();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 700);
});

window.addEventListener("pagehide", saveNow);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveNow();
});

/* --------------------------------------------------------------- the shelf */

const saved = await loadDocument().catch(() => null);
if (saved) {
  try {
    store.setDocument(normalizeDocument(saved), { record: false });
  } catch (error) {
    console.warn("Paint could not reopen the last drawing:", error.message);
  }
} else {
  // Nothing on the shelf: open onto the example drawing rather than an empty page,
  // so the first thing on screen shows what the app can do and what a .paint file
  // holds. A new paper is two taps away, and the example's strokes are editable.
  try {
    store.setDocument(demoDocument(), { record: false });
    ui.toast("An example drawing — draw on it, or start a new paper from the menu.");
  } catch (error) {
    console.warn("Paint could not open the example:", error.message);
  }
}
view.fit();
view.render();
window.paintReady = true;
