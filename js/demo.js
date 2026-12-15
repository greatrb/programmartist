// Paint — the demo drawing.
//
// "Mist Mountains": a hanging-scroll landscape, written as a plain command
// script so the studio can replay it stroke by stroke in front of an audience
// ("Paint the demo" in the Document menu). The seeds and the layer ids are
// fixed, so the same script paints the same picture on every machine — which is
// also what lets tests.html check where every mark lands.
//
// The drawing is split the way the app is: the sky, ranges and mist were laid in
// by an agent (owner "ai"), and the pines, boat, birds and seal are the person's
// own (owner "human"). Open the Layers sheet and every layer says who made it,
// and the layer rows really do hold the marks they name.

import { createDocument } from "./document.js";
import { applyCommand } from "./agent.js";

export const DEMO_NAME = "Mist Mountains";
export const DEMO_WIDTH = 1500;
export const DEMO_HEIGHT = 2000;

const PAPER = "#f8f5ef";
const INK = "#1d2a30";
const PINE = "#16241f";
const WATER_LINE = 1600;

export const DEMO_LAYERS = {
  wash: "demo-wash",
  ridges: "demo-ridges",
  mist: "demo-mist",
  ink: "demo-ink",
  seal: "demo-seal",
};

function round(value) {
  return Math.round(value * 10) / 10;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A mountain range: straight flanks up to each summit, with a slight sag in the
 * passes between them — a silhouette with peaks, not a wave.
 */
function silhouette({ base, peaks, steps = 16 }) {
  const stops = [{ x: -160, height: 0 }, ...peaks, { x: DEMO_WIDTH + 160, height: 0 }];
  const points = [[round(stops[0].x), round(base)]];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    for (let s = 1; s <= steps; s += 1) {
      const t = s / steps;
      const height = (a.height * (1 - t) + b.height * t) * (1 - 0.16 * Math.sin(Math.PI * t));
      points.push([round(a.x + (b.x - a.x) * t), round(base - height)]);
    }
  }
  return points;
}

/** A closed polygon that fills the paper below a ridge, down to `bottom`. */
function ridgeBody(line, bottom) {
  // `bottom` is either a y to cut at, or the points of a shoreline, right to left.
  const tail = Array.isArray(bottom) ? bottom : [[DEMO_WIDTH + 200, bottom], [-200, bottom]];
  return [...line, ...tail];
}

/** Bands of pale mist lying in a valley, on the mist layer. */
function mist(commands, { y, count = 1, width = 120, opacity = 0.7 }) {
  for (let i = 0; i < count; i += 1) {
    const row = y + i * width * 0.55;
    const points = [];
    for (let s = 0; s <= 12; s += 1) {
      const t = s / 12;
      points.push([round(-140 + t * (DEMO_WIDTH + 280)), round(row + Math.sin(t * Math.PI * 2 + i) * 18)]);
    }
    commands.push({
      op: "stroke",
      layerId: DEMO_LAYERS.mist,
      tool: "chalk",
      color: "#fbf7ee",
      width,
      opacity,
      pressure: 1.1,
      points,
    });
  }
}

/**
 * A pine: a trunk and four stacked canopies of filled triangles. Filled shapes
 * read as a pine at any size, where a scatter of hairlines reads as a sparkler.
 */
function pine(commands, { x, y, height, lean = 0, seed = 1 }) {
  const random = mulberry32(seed);
  const trunkHalf = Math.max(3, height * 0.018);
  commands.push({
    op: "shape",
    layerId: DEMO_LAYERS.ink,
    kind: "polygon",
    fill: PINE,
    opacity: 0.95,
    points: [
      [round(x - trunkHalf), y],
      [round(x + trunkHalf), y],
      [round(x + lean * 0.6 + trunkHalf * 0.8), round(y - height * 0.62)],
      [round(x + lean * 0.6 - trunkHalf * 0.8), round(y - height * 0.62)],
    ],
  });

  const tiers = 4;
  for (let i = 0; i < tiers; i += 1) {
    const lift = i / (tiers - 1);
    const baseY = y - height * (0.22 + lift * 0.6);
    // A hand's pine is never symmetrical: the canopies wander a little.
    const half = height * (0.3 - lift * 0.12) * (0.92 + random() * 0.18);
    const apex = baseY - height * (0.28 + random() * 0.06);
    const centre = x + lean * (0.5 + lift * 0.5) + (random() - 0.5) * height * 0.04;
    commands.push({
      op: "shape",
      layerId: DEMO_LAYERS.ink,
      kind: "polygon",
      fill: PINE,
      opacity: 0.96,
      points: [
        [round(centre - half), round(baseY)],
        [round(centre + half), round(baseY)],
        [round(centre + half * 0.86), round(baseY - height * 0.03)],
        [round(centre), round(apex)],
        [round(centre - half * 0.86), round(baseY - height * 0.03)],
      ],
    });
  }
}

/** A boat under sail, with a figure in the stern and its reflection. */
function boat(commands, { x, y, width = 250 }) {
  const height = width * 0.19;
  const layerId = DEMO_LAYERS.ink;

  // Hull: a crescent, pointed at both ends.
  commands.push({
    op: "shape",
    layerId,
    kind: "polygon",
    fill: "#22333a",
    opacity: 0.95,
    points: [
      [x, y],
      [round(x + width), y],
      [round(x + width * 0.88), round(y + height * 0.72)],
      [round(x + width * 0.5), round(y + height)],
      [round(x + width * 0.12), round(y + height * 0.72)],
    ],
  });
  // Mast and sail.
  commands.push({
    op: "stroke",
    layerId,
    tool: "pen",
    color: INK,
    width: 5,
    opacity: 0.92,
    points: [
      [round(x + width * 0.46), round(y + height * 0.4)],
      [round(x + width * 0.44), round(y - height * 3.4)],
    ],
  });
  commands.push({
    op: "shape",
    layerId,
    kind: "polygon",
    fill: "#f4e8d2",
    opacity: 0.96,
    points: [
      [round(x + width * 0.48), round(y - height * 3.2)],
      [round(x + width * 0.48), round(y - height * 0.5)],
      [round(x + width * 0.92), round(y - height * 0.5)],
    ],
  });
  commands.push({
    op: "stroke",
    layerId,
    tool: "pen",
    color: INK,
    width: 3,
    opacity: 0.7,
    points: [
      [round(x + width * 0.48), round(y - height * 3.2)],
      [round(x + width * 0.92), round(y - height * 0.5)],
    ],
  });
  // The fisherman in the stern: body, head, hat brim.
  commands.push({
    op: "stroke",
    layerId,
    tool: "pen",
    color: INK,
    width: 11,
    opacity: 0.95,
    points: [
      [round(x + width * 0.24), round(y + height * 0.1)],
      [round(x + width * 0.24), round(y - height * 1.1)],
    ],
  });
  commands.push({
    op: "stroke",
    layerId,
    tool: "pen",
    color: INK,
    width: 20,
    opacity: 0.98,
    points: [[round(x + width * 0.24), round(y - height * 1.3)]],
  });
  commands.push({
    op: "stroke",
    layerId,
    tool: "pen",
    color: INK,
    width: 3,
    opacity: 0.7,
    points: [
      [round(x + width * 0.26), round(y - height * 1.05)],
      [round(x + width * 0.72), round(y - height * 1.9)],
    ],
  });
  // Its reflection, in the water under the hull.
  for (let i = 0; i < 3; i += 1) {
    const row = round(y + height * (1.5 + i * 0.9));
    const inset = width * (0.16 + i * 0.07);
    commands.push({
      op: "stroke",
      layerId,
      tool: "watercolor",
      color: "#7fa2a0",
      width: round(height * 0.7),
      opacity: 0.32 - i * 0.06,
      points: [
        [round(x + inset), row],
        [round(x + width - inset), row],
      ],
    });
  }
}

/** A bird: two curved wings from one point, so it reads as a bird in flight. */
function bird(commands, { x, y, size, tilt = 0 }) {
  for (const dir of [-1, 1]) {
    commands.push({
      op: "stroke",
      layerId: DEMO_LAYERS.ink,
      tool: "pen",
      color: INK,
      width: Math.max(2.6, size * 0.075),
      opacity: 0.8,
      points: [
        [x, y],
        [round(x + dir * size * 0.45), round(y - size * 0.5 + tilt)],
        [round(x + dir * size), round(y - size * 0.14 + tilt * 1.6)],
      ],
    });
  }
}

/** The red seal: a carved square, with paper-coloured strokes cut out of it. */
function seal(commands, { x, y, size = 112 }) {
  const layerId = DEMO_LAYERS.seal;
  commands.push({
    op: "shape",
    layerId,
    kind: "rect",
    fill: "#a93227",
    opacity: 0.95,
    rect: { x, y, w: size, h: size },
  });
  const cut = (points, width) =>
    commands.push({
      op: "stroke",
      layerId,
      tool: "pen",
      color: PAPER,
      width,
      opacity: 1,
      points,
    });

  // A spine with two bars, carved out of the red: the mark of a chop.
  cut(
    [
      [round(x + size * 0.5), round(y + size * 0.18)],
      [round(x + size * 0.5), round(y + size * 0.82)],
    ],
    round(size * 0.1),
  );
  cut(
    [
      [round(x + size * 0.2), round(y + size * 0.34)],
      [round(x + size * 0.8), round(y + size * 0.34)],
    ],
    round(size * 0.09),
  );
  cut(
    [
      [round(x + size * 0.2), round(y + size * 0.66)],
      [round(x + size * 0.8), round(y + size * 0.66)],
    ],
    round(size * 0.09),
  );
}

/**
 * The whole demo as commands: layers first, then the sky and ranges, then the
 * hand's marks. The order is the drawing order, so a replay paints it as it was
 * made.
 */
export function demoCommands() {
  const commands = [];
  const width = DEMO_WIDTH;

  commands.push({ op: "createLayer", id: DEMO_LAYERS.wash, name: "Wash", owner: "ai" });
  commands.push({ op: "createLayer", id: DEMO_LAYERS.ridges, name: "Ridges", owner: "ai" });
  commands.push({ op: "createLayer", id: DEMO_LAYERS.mist, name: "Mist", owner: "ai" });
  commands.push({ op: "createLayer", id: DEMO_LAYERS.ink, name: "Ink", owner: "human" });
  commands.push({ op: "createLayer", id: DEMO_LAYERS.seal, name: "Seal", owner: "human" });

  // The sun: a disc with a soft halo, sitting clear of the far crests.
  commands.push({
    op: "shape",
    layerId: DEMO_LAYERS.wash,
    kind: "ellipse",
    fill: "#eeb266",
    opacity: 0.13,
    rect: { x: 700, y: -30, w: 660, h: 660 },
  });
  commands.push({
    op: "shape",
    layerId: DEMO_LAYERS.wash,
    kind: "ellipse",
    fill: "#e8a04a",
    opacity: 0.64,
    rect: { x: round(width * 0.56), y: 130, w: 380, h: 380 },
  });

  // A warm glow along the horizon, so the land sits in light and not on a line.
  commands.push({
    op: "stroke",
    layerId: DEMO_LAYERS.wash,
    tool: "watercolor",
    color: "#f7e3c2",
    width: 420,
    opacity: 0.4,
    pressure: 1.4,
    points: [
      [-120, 880],
      [round(width * 0.5), 858],
      [width + 120, 892],
    ],
  });

  const ranges = [
    {
      base: 1032,
      bottom: 1180,
      peaks: [
        { x: 180, height: 430 },
        { x: 520, height: 500 },
        { x: 880, height: 400 },
        { x: 1240, height: 470 },
        { x: 1460, height: 390 },
      ],
      fill: "#d3dcdd",
      opacity: 0.78,
      edge: null,
      texture: null,
    },
    {
      base: 1246,
      bottom: 1420,
      peaks: [
        { x: 100, height: 420 },
        { x: 420, height: 560 },
        { x: 760, height: 440 },
        { x: 1120, height: 520 },
        { x: 1420, height: 400 },
      ],
      fill: "#8fa2a7",
      opacity: 0.82,
      edge: { color: "#3f525b", width: 4, opacity: 0.34 },
      texture: { color: "#65787f", width: 90, opacity: 0.24 },
    },
    {
      base: 1508,
      // The near range meets the water on a shoreline, not on a straight cut.
      bottom: [
        [DEMO_WIDTH + 200, 1690],
        [1180, 1662],
        [820, 1650],
        [420, 1672],
        [-200, 1728],
      ],
      peaks: [
        { x: 160, height: 330 },
        { x: 520, height: 430 },
        { x: 900, height: 300 },
        { x: 1240, height: 400 },
      ],
      fill: "#2e4149",
      opacity: 0.95,
      edge: { color: "#0f1d23", width: 8, opacity: 0.55 },
      texture: { color: "#15252c", width: 120, opacity: 0.28 },
    },
  ];

  const shapes = ranges.map((range) => silhouette({ base: range.base, peaks: range.peaks }));

  ranges.forEach((range, index) => {
    commands.push({
      op: "shape",
      layerId: DEMO_LAYERS.ridges,
      kind: "polygon",
      fill: range.fill,
      opacity: range.opacity,
      points: ridgeBody(shapes[index], range.bottom),
    });
  });

  ranges.forEach((range, index) => {
    if (!range.edge) return;
    const line = shapes[index];
    commands.push({
      op: "stroke",
      layerId: DEMO_LAYERS.ridges,
      tool: "watercolor",
      color: range.texture.color,
      width: range.texture.width,
      opacity: range.texture.opacity,
      pressure: 1.1,
      points: line.filter((_, i) => i % 2 === 0).map(([x, y]) => [x, round(y + range.texture.width * 0.2)]),
    });
    commands.push({
      op: "stroke",
      layerId: DEMO_LAYERS.ridges,
      tool: "pen",
      color: range.edge.color,
      width: range.edge.width,
      opacity: range.edge.opacity,
      points: line,
    });
    // A few dry strokes down the nearest flank, so the range has weight.
    const random = mulberry32(300 + index);
    for (let i = 0; i < 4; i += 1) {
      const at = Math.floor(random() * (line.length - 12)) + 4;
      const [x, y] = line[at];
      commands.push({
        op: "stroke",
        layerId: DEMO_LAYERS.ridges,
        tool: "watercolor",
        color: range.texture.color,
        width: range.texture.width * 0.5,
        opacity: 0.14,
        points: [
          [x, round(y + 40)],
          [round(x - 30 + random() * 60), round(y + 190 + random() * 150)],
        ],
      });
    }
  });

  // Mist lying in the two passes, so the ranges read as separate and far.
  mist(commands, { y: 996, width: 96, opacity: 0.55 });
  mist(commands, { y: 1262, width: 104, opacity: 0.5 });

  // Water: one lake in front of the near range, then its ripples and the sun on
  // it. The lake's top edge follows the shoreline, so the range meets water and
  // not a cut.
  commands.push({
    op: "shape",
    layerId: DEMO_LAYERS.wash,
    kind: "polygon",
    fill: "#cfe1de",
    opacity: 0.9,
    points: [
      [-200, 1692],
      [420, 1656],
      [820, 1638],
      [1180, 1648],
      [1620, 1672],
      [1620, 2100],
      [-200, 2100],
    ],
  });
  const water = [
    { y: 1722, color: "#a9c6c3", opacity: 0.4, width: 120 },
    { y: 1798, color: "#97b9b6", opacity: 0.36, width: 120 },
    { y: 1880, color: "#a9c5c2", opacity: 0.32, width: 120 },
    { y: 1958, color: "#8fb1ae", opacity: 0.3, width: 120 },
  ];
  for (const band of water) {
    commands.push({
      op: "stroke",
      layerId: DEMO_LAYERS.wash,
      tool: "watercolor",
      color: band.color,
      width: band.width,
      opacity: band.opacity,
      points: [
        [-110, band.y],
        [round(width * 0.5), band.y + 5],
        [width + 110, band.y],
      ],
    });
  }

  // The sun on the water: broken horizontal dashes down the reflection column.
  const reflect = mulberry32(1201);
  for (let i = 0; i < 9; i += 1) {
    const y = WATER_LINE + 70 + i * 38;
    const half = 96 - i * 6 + reflect() * 26;
    commands.push({
      op: "stroke",
      layerId: DEMO_LAYERS.wash,
      tool: "pen",
      color: "#e8b878",
      width: 7,
      opacity: 0.5 - i * 0.04,
      points: [
        [round(1010 - half), round(y)],
        [round(1010 + half), round(y + 2)],
      ],
    });
  }

  const ripple = mulberry32(97);
  for (let i = 0; i < 14; i += 1) {
    const y = WATER_LINE + 60 + i * 26 + ripple() * 14;
    const x = 70 + ripple() * (width - 240);
    const length = 80 + ripple() * 120;
    commands.push({
      op: "stroke",
      layerId: DEMO_LAYERS.wash,
      tool: "pen",
      color: "#5f8280",
      width: 3,
      opacity: 0.22,
      points: [
        [round(x), round(y)],
        [round(x + length * 0.5), round(y - 3)],
        [round(x + length), round(y)],
      ],
    });
  }

  // The hand's own marks: the headland, its pines, the boat, the birds and the
  // seal. Everything from here on is authored by the person, not the agent.
  const handStart = commands.length;
  commands.push({
    op: "shape",
    layerId: DEMO_LAYERS.ink,
    kind: "polygon",
    fill: "#22333a",
    opacity: 0.94,
    points: [
      [980, 2000],
      [1012, 1896],
      [1120, 1872],
      [1300, 1868],
      [1450, 1888],
      [1500, 1896],
      [1500, 2000],
    ],
  });
  pine(commands, { x: 1290, y: 1888, height: 430, lean: -16, seed: 21 });
  pine(commands, { x: 1160, y: 1898, height: 310, lean: 10, seed: 47 });

  boat(commands, { x: 470, y: 1760, width: 250 });

  bird(commands, { x: 360, y: 384, size: 52 });
  bird(commands, { x: 452, y: 428, size: 38, tilt: 5 });
  bird(commands, { x: 300, y: 448, size: 30, tilt: -4 });

  seal(commands, { x: 150, y: 1846 });

  for (let i = handStart; i < commands.length; i += 1) {
    if (commands[i].op === "stroke" || commands[i].op === "shape") commands[i].author = "human";
  }

  return commands;
}

/** The demo as a script, for the Import sheet and for anything that replays it. */
export function demoScript() {
  return { format: "paint-commands", version: 1, name: DEMO_NAME, commands: demoCommands() };
}

/** An empty paper with the demo's size, name and base layer. */
export function demoPaper() {
  const doc = createDocument({
    width: DEMO_WIDTH,
    height: DEMO_HEIGHT,
    name: DEMO_NAME,
    background: PAPER,
  });
  doc.layers[0].name = "Paper";
  return doc;
}

/**
 * A finished document with the demo painted on it. Nothing is recorded on the
 * undo stack: opening Paint onto the demo should not need an undo to clear.
 */
export function demoDocument() {
  const doc = demoPaper();
  for (const command of demoCommands()) {
    try {
      applyCommand(doc, command);
    } catch (error) {
      console.warn("Paint skipped a demo command:", error.message);
    }
  }
  return doc;
}
