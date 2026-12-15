// ProgrammArtist promo — synthesised sound effects.
//
// Reads the cue list in promo/script.json and renders pen scratches, paper
// whooshes, seal thuds, UI ticks and the undo rewind into one 30-second bed.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SAMPLE_RATE, mulberry32, normalize, writeWav } from "./wav.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoPromo = path.resolve(here, "..");
const buildDir = path.resolve(here, "../build/audio");
const OUT = path.join(buildDir, "sfx.wav");

const SR = SAMPLE_RATE;
const script = JSON.parse(await readFile(path.join(repoPromo, "script.json"), "utf8"));
const DURATION = Number(script.duration) || 30;
const TOTAL = SR * DURATION;
const left = new Float32Array(TOTAL);
const right = new Float32Array(TOTAL);

function add(time, value, pan = 0) {
  const index = Math.round(time * SR);
  if (index < 0 || index >= TOTAL) return;
  const angle = ((pan + 1) * Math.PI) / 4;
  left[index] += value * Math.cos(angle);
  right[index] += value * Math.sin(angle);
}

function envSin(t, dur) {
  const p = Math.max(0, Math.min(1, t / dur));
  return Math.sin(Math.PI * p) ** 2;
}

function seal(at, gain) {
  const rng = mulberry32(Math.round(at * 1000) + 11);
  const start = Math.round(at * SR);
  for (let i = 0; i < SR * 0.5 && start + i < TOTAL; i += 1) {
    const t = i / SR;
    const body = Math.sin(2 * Math.PI * 66 * t) * Math.exp(-t * 11) * 0.95;
    const knock = Math.sin(2 * Math.PI * 132 * t + 0.4) * Math.exp(-t * 24) * 0.35;
    let lp = 0;
    lp += 0.05 * ((rng() * 2 - 1) - lp);
    const thud = lp * Math.exp(-t * 40) * 2.2;
    const v = (body + knock + thud) * gain * 0.7;
    left[start + i] += v * 0.72;
    right[start + i] += v * 0.72;
  }
}

function tick(at, gain) {
  const start = Math.round(at * SR);
  for (let i = 0; i < SR * 0.05 && start + i < TOTAL; i += 1) {
    const t = i / SR;
    const env = Math.exp(-t * 140);
    const v = (Math.sin(2 * Math.PI * 1240 * t) * 0.8 + Math.sin(2 * Math.PI * 2480 * t) * 0.2) * env * gain * 0.42;
    left[start + i] += v * 0.7;
    right[start + i] += v * 0.7;
  }
}

function whoosh(at, gain) {
  const rng = mulberry32(Math.round(at * 1000) + 23);
  const dur = 0.52;
  const start = Math.round(at * SR);
  // Chamberlin state-variable band-pass with a swept cutoff.
  let low = 0;
  let band = 0;
  for (let i = 0; i < dur * SR && start + i < TOTAL; i += 1) {
    const t = i / SR;
    const p = t / dur;
    const cutoff = 420 + 1500 * Math.sin(Math.PI * p) ** 1.4;
    const f = 2 * Math.sin((Math.PI * cutoff) / SR);
    const q = 0.55;
    const x = rng() * 2 - 1;
    low += f * band;
    const high = x - low - q * band;
    band += f * high;
    const v = band * envSin(t, dur) * gain * 0.55;
    const pan = -0.25 + 0.5 * p;
    const angle = ((pan + 1) * Math.PI) / 4;
    left[start + i] += v * Math.cos(angle);
    right[start + i] += v * Math.sin(angle);
  }
}

function scratch(from, to, gain) {
  const rng = mulberry32(Math.round(from * 1000) + 37);
  const dur = Math.max(0.1, to - from);
  const start = Math.round(from * SR);
  const count = Math.round(dur * SR);
  let low = 0;
  let band = 0;
  let slow = 0.5;
  let flutterPhase = 0;
  for (let i = 0; i < count && start + i < TOTAL; i += 1) {
    const t = i / SR;
    const p = t / dur;
    slow += 0.00002 * (rng() - slow);
    flutterPhase += (5.5 + slow * 4.5) * (2 * Math.PI) / SR;
    const flutter = 0.72 + 0.28 * Math.sin(flutterPhase) + 0.12 * Math.sin(flutterPhase * 2.7);
    const cutoff = 1700 + 900 * Math.sin(Math.PI * p) + 450 * (rng() * 2 - 1);
    const f = 2 * Math.sin((Math.PI * Math.max(300, cutoff)) / SR);
    const x = rng() * 2 - 1;
    low += f * band;
    const high = x - low - 0.42 * band;
    band += f * high;
    let env = 1;
    const attack = 0.14;
    const release = 0.3;
    if (t < attack) env = t / attack;
    if (dur - t < release) env = Math.min(env, (dur - t) / release);
    env = Math.max(0, env);
    const v = band * env * flutter * gain * 0.24;
    const pan = -0.15 + 0.3 * p + 0.08 * Math.sin(flutterPhase * 0.5);
    const angle = ((pan + 1) * Math.PI) / 4;
    left[start + i] += v * Math.cos(angle);
    right[start + i] += v * Math.sin(angle);
  }
}

function undo(at, gain) {
  const rng = mulberry32(Math.round(at * 1000) + 53);
  const dur = 0.3;
  const start = Math.round(at * SR);
  let phase = 0;
  for (let i = 0; i < dur * SR && start + i < TOTAL; i += 1) {
    const t = i / SR;
    const p = t / dur;
    const freq = 940 * Math.pow(0.27, p);
    phase += (2 * Math.PI * freq) / SR;
    const env = Math.min(1, t / 0.012) * Math.exp(-t * 8.5);
    const tone = Math.sin(phase) * 0.8 + Math.sin(phase * 2) * 0.12;
    const breath = (rng() * 2 - 1) * 0.14 * (1 - p);
    const v = (tone + breath) * env * gain * 0.5;
    left[start + i] += v * 0.72;
    right[start + i] += v * 0.72;
  }
}

for (const cue of script.sfx || []) {
  const gain = Number(cue.gain ?? 0.6);
  if (cue.type === "seal") seal(cue.at, gain);
  else if (cue.type === "whoosh") whoosh(cue.at, gain);
  else if (cue.type === "tick") tick(cue.at, gain);
  else if (cue.type === "scratch") scratch(cue.from, cue.to, gain);
  else if (cue.type === "undo") undo(cue.at, gain);
  else console.warn(`sfx: unknown cue "${cue.type}"`);
}

normalize(left, right, 0.72);
await mkdir(buildDir, { recursive: true });
await writeWav(OUT, left, right);
await writeFile(path.join(buildDir, "sfx.json"), JSON.stringify({ cues: (script.sfx || []).length }, null, 2));
console.log(`sfx: wrote ${OUT} (${(script.sfx || []).length} cues)`);
