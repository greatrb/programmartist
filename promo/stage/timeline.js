// ProgrammArtist promo stage — deterministic timeline.
//
// The renderer calls window.__promo.seek(tSeconds) once per frame and takes a
// screenshot. Nothing here uses wall-clock time, CSS transitions or animation
// frames: every visible property is a pure function of t, so a frame is the
// same whether it is rendered in one second or fifty minutes.

const $ = (id) => document.getElementById(id);

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const ramp = (t, a, b) => (b <= a ? (t >= b ? 1 : 0) : clamp01((t - a) / (b - a)));
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
// Fade in over [a, b], hold, fade out over [c, d].
const fade = (t, a, b, c, d) => Math.max(0, Math.min(ramp(t, a, b), 1 - ramp(t, c, d)));

const stage = $("stage");

const script = await fetch("../script.json").then((r) => r.json());
let manifest = null;
try {
  const res = await fetch("../build/footage/manifest.json", { cache: "no-store" });
  if (res.ok) manifest = await res.json();
} catch (error) {
  manifest = null;
}

const DURATION = Number(script.duration) || 30;
const FOOTAGE = "../build/footage/";

/* --------------------------------------------------------------- text */

function fillNotes(sceneId, listId, accent) {
  const scene = script.scenes.find((s) => s.id === sceneId);
  const list = $(listId);
  if (!scene || !list) return;
  list.style.setProperty("--accent", accent);
  list.innerHTML = "";
  for (const item of scene.notes || []) {
    const li = document.createElement("li");
    li.className = "note" + (item.mono ? " mono" : "");
    li.dataset.at = String(item.at);
    li.textContent = item.text;
    list.append(li);
  }
}

fillNotes("paint", "paint-notes", "var(--seal)");
fillNotes("agent", "agent-notes", "var(--prussian)");
fillNotes("screens", "screens-notes", "var(--paper)");

const badgesEl = $("badges");
const handoffScene = script.scenes.find((s) => s.id === "handoff");
const badgeAngles = [-2.4, 1.6, -1.1, 2.2, -1.7, 1.2];
(handoffScene?.badges || []).forEach((badge, i) => {
  const span = document.createElement("span");
  span.className = "badge";
  span.dataset.at = String(badge.at);
  span.dataset.angle = String(badgeAngles[i % badgeAngles.length]);
  span.textContent = badge.label;
  badgesEl.append(span);
});

if ($("end-tagline")) $("end-tagline").textContent = script.tagline || "";
if ($("end-note")) $("end-note").textContent = script.endNote || "";
if ($("end-repo")) $("end-repo").textContent = script.repo || "";
if ($("end-live")) $("end-live").textContent = script.live ? `live demo · ${script.live}` : "";

/* ------------------------------------------------------------ footage */

const stillEls = {};
const canvases = {};
let demoFrames = [];
let waterFrames = [];

function makeCanvas(view, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  view.append(canvas);
  return canvas;
}

function placeholderCanvas(view, width, height, label) {
  const canvas = makeCanvas(view, width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#191714";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#f4eee1";
  ctx.font = "600 64px Georgia, serif";
  ctx.textAlign = "center";
  ctx.fillText(label, width / 2, height / 2);
  return canvas;
}

function loadImages(list, base) {
  return Promise.all(
    list.map(
      (name) =>
        new Promise((resolve) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = base + name;
        }),
    ),
  );
}

async function buildFootage() {
  const stills = manifest?.stills || {};
  const where = {
    designs: "paint-view",
    paintFinal: "paint-view",
    agentPanel: "agent-view",
    agentLog: "agent-view",
    agentArc: "agent-view",
    agentUndone: "agent-view",
    screensPage: "screens-view",
    screensGuide: "screens-view",
    screensToken: "screens-view",
    exportSheet: "handoff-view",
    presentation: "handoff-view",
  };

  await Promise.all(
    Object.entries(where).map(async ([key, viewId]) => {
      const view = $(viewId);
      const name = stills[key];
      if (!name) return;
      const img = new Image();
      const loaded = await new Promise((resolve) => {
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = FOOTAGE + name;
      });
      if (!loaded) return;
      if (typeof img.decode === "function") {
        try {
          await img.decode();
        } catch (error) {
          // Already loaded well enough to paint.
        }
      }
      view.append(img);
      stillEls[key] = img;
    }),
  );

  // Sequences drawn to canvases: preloaded frames paint synchronously in seek().
  const seq = manifest?.sequences || {};
  const paintView = $("paint-view");
  if (Array.isArray(seq.paintDemo) && seq.paintDemo.length) {
    demoFrames = (await loadImages(seq.paintDemo, FOOTAGE)).filter(Boolean);
    if (demoFrames.length) {
      const first = demoFrames[0];
      canvases.demo = makeCanvas(paintView, first.naturalWidth, first.naturalHeight);
      canvases.demo.__w = first.naturalWidth;
      canvases.demo.__h = first.naturalHeight;
    }
  }
  if (Array.isArray(seq.watercolor) && seq.watercolor.length) {
    waterFrames = (await loadImages(seq.watercolor, FOOTAGE)).filter(Boolean);
    if (waterFrames.length) {
      const first = waterFrames[0];
      canvases.water = makeCanvas(paintView, first.naturalWidth, first.naturalHeight);
    }
  }
  if (!demoFrames.length) {
    canvases.demo = placeholderCanvas(paintView, 1440, 900, "Paint — Mist Mountains");
  }
  if (!waterFrames.length) {
    canvases.water = placeholderCanvas(paintView, 1440, 900, "Paint — watercolour");
  }
  // Canvas placeholders created last sit above real images; move them behind.
  for (const key of ["demo", "water"]) {
    const c = canvases[key];
    if (c && c.parentElement) c.parentElement.prepend(c);
  }

  if (stills.layersSheet) {
    const inset = $("layers-inset");
    const loaded = await new Promise((resolve) => {
      inset.onload = () => resolve(true);
      inset.onerror = () => resolve(false);
      inset.src = FOOTAGE + stills.layersSheet;
    });
    if (!loaded) inset?.remove();
  } else {
    $("layers-inset")?.remove();
  }
  if (stills.screensToken) {
    const inset = $("editor-inset");
    const loaded = await new Promise((resolve) => {
      inset.onload = () => resolve(true);
      inset.onerror = () => resolve(false);
      inset.src = FOOTAGE + stills.screensToken;
    });
    if (!loaded) inset?.remove();
  } else {
    $("editor-inset")?.remove();
  }

  // The composed Presentation shot opens the Screens scene, then the builder
  // takes over — so preload a second copy for the Screens card.
  if (stillEls.presentation) {
    const top = new Image();
    top.src = stillEls.presentation.src;
    try {
      await top.decode();
    } catch (error) {
      // Already in cache from the first load.
    }
    $("screens-view").prepend(top);
    stillEls.presentationTop = top;
  }
}

await buildFootage();

/* ------------------------------------------------------- DOM index */

const scenes = {};
for (const scene of script.scenes) {
  scenes[scene.id] = document.querySelector(`[data-scene="${scene.id}"]`);
}
const noteEls = [...document.querySelectorAll(".note")].map((el) => ({ el, at: Number(el.dataset.at) || 0 }));
const badgeEls = [...document.querySelectorAll(".badge")].map((el) => ({
  el,
  at: Number(el.dataset.at) || 0,
  angle: Number(el.dataset.angle) || 0,
}));

const captionEl = $("caption");
const captionTextEl = $("caption-text");
const allCaptions = [];
for (const scene of script.scenes) {
  for (const caption of scene.captions || []) allCaptions.push(caption);
}
let activeCaption = null;

const underlinePath = $("hook-underline")?.querySelector("path");
const viewports = {
  paint: document.querySelector("#scene-paint .viewport"),
  agent: document.querySelector("#scene-agent .viewport"),
  screens: document.querySelector("#scene-screens .viewport"),
};

function setOpacity(el, value) {
  if (!el) return;
  el.style.opacity = value.toFixed(4);
}

function drawSequence(canvas, frames, index) {
  if (!canvas || !frames.length) return;
  const idx = Math.max(0, Math.min(frames.length - 1, index));
  if (canvas.__idx === idx) return;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(frames[idx], 0, 0, canvas.width, canvas.height);
  canvas.__idx = idx;
}

function applyState(map, t) {
  for (const [key, times] of Object.entries(map)) {
    const el = stillEls[key] || canvases[key];
    if (!el) continue;
    setOpacity(el, fade(t, times[0], times[1], times[2], times[3]));
  }
}

function seek(t) {
  t = Math.max(0, Math.min(DURATION, t));

  // Scenes: crossfade + a small upward drift on arrival.
  for (const scene of script.scenes) {
    const el = scenes[scene.id];
    if (!el) continue;
    let opacity;
    if (t < scene.start || t >= scene.end) {
      opacity = 0;
    } else {
      const fin = scene.start <= 0 ? 1 : ramp(t, scene.start, scene.start + 0.3);
      const fout = scene.end >= DURATION ? 1 : 1 - ramp(t, scene.end - 0.22, scene.end);
      opacity = Math.min(fin, fout);
    }
    el.style.opacity = opacity.toFixed(4);
    el.style.visibility = opacity <= 0.001 ? "hidden" : "visible";
    const rise = (1 - easeOut(ramp(t, scene.start, scene.start + 0.45))) * 18;
    el.style.transform = `translate3d(0, ${rise.toFixed(2)}px, 0)`;
  }

  // Top lockup for the demo scenes.
  setOpacity($("lockup"), fade(t, 3.55, 3.85, 24.72, 24.98));

  // Hook.
  const sealP = ramp(t, 0.08, 0.3);
  const hookSeal = $("hook-seal");
  if (hookSeal) {
    const stamp = easeOut(ramp(t, 0.08, 0.42));
    hookSeal.style.opacity = sealP.toFixed(4);
    hookSeal.style.transform = `scale(${(1.65 - 0.65 * stamp).toFixed(4)}) rotate(${(-7 + 7 * stamp).toFixed(2)}deg)`;
  }
  const codeP = ramp(t, 0.35, 0.9);
  const hookCode = $("hook-code");
  if (hookCode) {
    hookCode.style.opacity = codeP.toFixed(4);
    hookCode.style.transform = `translate3d(0, ${((1 - easeOut(codeP)) * 22).toFixed(2)}px, 0)`;
  }
  const drawP = ramp(t, 1.5, 2.05);
  const hookDraw = $("hook-draw");
  if (hookDraw) {
    hookDraw.style.opacity = drawP.toFixed(4);
    hookDraw.style.transform = `translate3d(0, ${((1 - easeOut(drawP)) * 22).toFixed(2)}px, 0)`;
  }
  if (underlinePath) {
    const u = easeInOut(ramp(t, 1.9, 2.8));
    underlinePath.style.strokeDashoffset = (1 - u).toFixed(4);
  }

  // Notes appear in time with the narration.
  for (const { el, at } of noteEls) {
    const p = ramp(t, at, at + 0.38);
    el.style.opacity = p.toFixed(4);
    el.style.transform = `translate3d(0, ${((1 - easeOut(p)) * 18).toFixed(2)}px, 0)`;
  }

  // Paint scene footage.
  applyState(
    {
      designs: [3.5, 3.72, 4.02, 4.22],
      demo: [4.12, 4.32, 6.72, 6.92],
      water: [6.86, 7.06, 9.16, 9.36],
      paintFinal: [9.26, 9.46, 1e9, 2e9],
    },
    t,
  );
  if (t >= 4.12 && t <= 6.92 && demoFrames.length) {
    const p = ramp(t, 4.12, 6.92);
    drawSequence(canvases.demo, demoFrames, Math.floor(p * demoFrames.length));
  }
  if (t >= 6.86 && t <= 9.36 && waterFrames.length) {
    const p = ramp(t, 6.92, 9.16);
    drawSequence(canvases.water, waterFrames, Math.floor(p * waterFrames.length));
  }

  // Agent scene.
  applyState(
    {
      agentPanel: [9.5, 9.72, 11.45, 11.62],
      agentLog: [11.45, 11.62, 12.82, 12.98],
      agentArc: [12.82, 12.98, 13.42, 13.56],
      agentUndone: [13.42, 13.56, 1e9, 2e9],
    },
    t,
  );
  const chip = $("ai-chip");
  if (chip) {
    const op = fade(t, 11.75, 11.95, 13.22, 13.4);
    setOpacity(chip, op);
    const s = 0.9 + 0.1 * easeOut(ramp(t, 11.75, 12.0));
    chip.style.transform = `scale(${s.toFixed(4)})`;
  }

  // Screens scene: the composed screen over the painting, with the Layers and
  // editor panels popping in as tilted insets.
  applyState(
    {
      presentationTop: [14.5, 14.72, 1e9, 2e9],
    },
    t,
  );
  if (stillEls.presentationTop) {
    const s = 1 + 0.045 * ramp(t, 14.8, 20.4);
    stillEls.presentationTop.style.transform = `scale(${s.toFixed(4)})`;
  }
  const inset = $("layers-inset");
  if (inset) {
    const p = ramp(t, 16.85, 17.25);
    const op = fade(t, 16.85, 17.2, 19.3, 19.65);
    inset.style.opacity = op.toFixed(4);
    const y = (1 - easeOut(p)) * 28;
    inset.style.transform = `translate3d(0, ${y.toFixed(2)}px, 0) rotate(-3deg)`;
  }
  const editorInset = $("editor-inset");
  if (editorInset) {
    const p = ramp(t, 17.05, 17.45);
    const op = fade(t, 17.05, 17.4, 19.35, 19.7);
    editorInset.style.opacity = op.toFixed(4);
    const y = (1 - easeOut(p)) * 28;
    editorInset.style.transform = `translate3d(0, ${y.toFixed(2)}px, 0) rotate(2.4deg)`;
  }

  // Handoff scene.
  applyState(
    {
      exportSheet: [20.5, 20.72, 23.0, 23.2],
      presentation: [23.0, 23.2, 1e9, 2e9],
    },
    t,
  );
  if (stillEls.presentation) {
    const s = 1 + 0.045 * ramp(t, 23.2, 25.0);
    stillEls.presentation.style.transform = `scale(${s.toFixed(4)})`;
  }

  // Export badges flip in one after another.
  for (const { el, at, angle } of badgeEls) {
    const p = ramp(t, at, at + 0.26);
    el.style.opacity = p.toFixed(4);
    el.style.transform = `translate3d(0, ${((1 - easeOut(p)) * 16).toFixed(2)}px, 0) scale(${(0.86 + 0.14 * easeOut(p)).toFixed(4)}) rotate(${angle}deg)`;
  }

  // Subtle push-in on the app mockups.
  for (const [id, scene] of [
    ["paint", script.scenes.find((s) => s.id === "paint")],
    ["agent", script.scenes.find((s) => s.id === "agent")],
    ["screens", script.scenes.find((s) => s.id === "screens")],
  ]) {
    const vp = viewports[id];
    if (!vp || !scene) continue;
    const p = clamp01((t - scene.start) / (scene.end - scene.start));
    vp.style.transform = `scale(${(1.012 + 0.016 * p).toFixed(4)})`;
  }

  // End card.
  const endStages = [
    ["end-seal", 25.08],
    ["end-wordmark", 25.28],
    ["end-tagline", 25.62],
    ["end-note", 25.95],
    ["end-repo", 26.2],
    ["end-live", 26.42],
  ];
  for (const [id, at] of endStages) {
    const el = $(id);
    if (!el) continue;
    const p = ramp(t, at, at + 0.5);
    el.style.opacity = p.toFixed(4);
    el.style.transform = `translate3d(0, ${((1 - easeOut(p)) * 26).toFixed(2)}px, 0)`;
  }
  const endInner = document.querySelector(".end-inner");
  if (endInner) {
    const s = 1 + 0.018 * ramp(t, 25.0, DURATION);
    endInner.style.transform = `scale(${s.toFixed(4)})`;
  }

  // Captions.
  const current = allCaptions.find((c) => t >= c.start && t < c.end) || null;
  if (current) {
    if (activeCaption !== current) {
      activeCaption = current;
      captionTextEl.textContent = current.text;
      captionEl.dataset.accent = current.accent || "paper";
    }
    const op = Math.min(ramp(t, current.start, current.start + 0.3), 1 - ramp(t, current.end - 0.28, current.end));
    captionEl.style.opacity = op.toFixed(4);
    captionEl.style.transform = `translate3d(0, ${((1 - easeOut(ramp(t, current.start, current.start + 0.3))) * 12).toFixed(2)}px, 0)`;
  } else {
    captionEl.style.opacity = "0";
  }
}

let currentLayout = "landscape";
function setLayout(layout) {
  currentLayout = layout === "vertical" ? "vertical" : "landscape";
  stage.classList.remove("layout-landscape", "layout-vertical");
  stage.classList.add(`layout-${currentLayout}`);
}

window.__promo = { ready: false, seek, setLayout, duration: DURATION };
seek(0);
if (document.fonts && document.fonts.ready) await document.fonts.ready;
window.__promo.ready = true;
