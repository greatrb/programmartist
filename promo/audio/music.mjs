// ProgrammArtist promo — original music bed, generated in code.
//
// "Warm printmaker's studio": F major, 100 BPM, a felt-piano arpeggio over a
// soft pad and quiet brush pulse. Drops to half-time at the Screens reveal
// (bar 6, 14.4s), lifts at 24.0s and resolves on the end card (bar 11, 26.4s).
// If promo/build/audio/vo-timing.json is present, the bed ducks gently under
// each narration line. Nothing is downloaded and nothing needs a licence.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SAMPLE_RATE, mulberry32, normalize, writeWav } from "./wav.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(here, "../build/audio");
const OUT = path.join(buildDir, "music.wav");

const SR = SAMPLE_RATE;
const DURATION = 30;
const TOTAL = SR * DURATION;
const BPM = 100;
const BEAT = 60 / BPM; // 0.6s
const BAR = BEAT * 4; // 2.4s

const left = new Float32Array(TOTAL);
const right = new Float32Array(TOTAL);

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

function addSample(time, value, pan) {
  const index = Math.round(time * SR);
  if (index < 0 || index >= TOTAL) return;
  const angle = ((pan + 1) * Math.PI) / 4;
  left[index] += value * Math.cos(angle);
  right[index] += value * Math.sin(angle);
}

function addPiano(time, midi, amp, pan, dur = 2.4) {
  const freq = midiHz(midi);
  const start = Math.round(time * SR);
  const length = Math.min(Math.round(dur * SR), TOTAL - start);
  if (length <= 0) return;
  const harmonics = [
    [1, 1, 1],
    [2, 0.3, 2.1],
    [3, 0.14, 3.2],
    [4, 0.06, 4.4],
    [5, 0.025, 5.6],
    [6, 0.012, 6.8],
  ];
  const gl = Math.cos(((pan + 1) * Math.PI) / 4);
  const gr = Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < length; i += 1) {
    const t = i / SR;
    const attack = Math.min(1, t / 0.012);
    let sample = 0;
    for (const [h, level, decay] of harmonics) {
      const env = Math.exp(-t * decay * 1.15);
      if (env < 0.0006) break;
      sample += level * env * Math.sin(2 * Math.PI * freq * h * t + h * 0.37);
    }
    // A second voice a hair sharp gives the felt-piano shimmer.
    sample += 0.32 * Math.exp(-t * 2.1) * Math.sin(2 * Math.PI * freq * 1.0023 * t);
    const v = sample * amp * attack;
    const idx = start + i;
    left[idx] += v * gl;
    right[idx] += v * gr;
  }
}

function addPad(time, dur, midi, amp, pan) {
  const freq = midiHz(midi);
  const start = Math.round(time * SR);
  const length = Math.min(Math.round(dur * SR), TOTAL - start);
  if (length <= 0) return;
  const harmonics = [
    [1, 1],
    [2, 0.4],
    [3, 0.18],
    [4, 0.08],
  ];
  const gl = Math.cos(((pan + 1) * Math.PI) / 4);
  const gr = Math.sin(((pan + 1) * Math.PI) / 4);
  const attack = 0.9;
  const release = 1.1;
  for (let i = 0; i < length; i += 1) {
    const t = i / SR;
    let env = 1;
    if (t < attack) env = 0.5 - 0.5 * Math.cos((Math.PI * t) / attack);
    const leftT = dur - t;
    if (leftT < release) env *= 0.5 - 0.5 * Math.cos((Math.PI * Math.max(0, leftT)) / release);
    if (env <= 0.0001) continue;
    let sample = 0;
    for (const [h, level] of harmonics) {
      sample += level * Math.sin(2 * Math.PI * freq * h * t) * 0.62;
      sample += level * 0.55 * Math.sin(2 * Math.PI * freq * 1.0026 * h * t + 1.1);
    }
    const v = sample * amp * env;
    const idx = start + i;
    left[idx] += v * gl;
    right[idx] += v * gr;
  }
}

function addBass(time, midi, dur, amp) {
  const freq = midiHz(midi);
  const start = Math.round(time * SR);
  const length = Math.min(Math.round(dur * SR), TOTAL - start);
  for (let i = 0; i < length; i += 1) {
    const t = i / SR;
    const attack = Math.min(1, t / 0.03);
    const env = attack * Math.exp(-t * 0.9);
    if (env < 0.0005) break;
    const sample = Math.sin(2 * Math.PI * freq * t) + 0.22 * Math.sin(2 * Math.PI * freq * 2 * t + 0.2);
    const v = sample * amp * env;
    const idx = start + i;
    left[idx] += v * 0.7;
    right[idx] += v * 0.7;
  }
}

function addBrush(time, amp, pan, high = false) {
  const rng = mulberry32(Math.round(time * 1000) + (high ? 7 : 3));
  const dur = high ? 0.05 : 0.11;
  const start = Math.round(time * SR);
  const length = Math.round(dur * SR);
  let lp = 0;
  const gl = Math.cos(((pan + 1) * Math.PI) / 4);
  const gr = Math.sin(((pan + 1) * Math.PI) / 4);
  for (let i = 0; i < length && start + i < TOTAL; i += 1) {
    const t = i / SR;
    const env = Math.sin(Math.PI * Math.min(1, t / dur)) ** 2;
    const white = rng() * 2 - 1;
    const tone = high ? white - lp : (lp += 0.08 * (white - lp));
    const v = tone * env * amp;
    left[start + i] += v * gl;
    right[start + i] += v * gr;
  }
}

/* ------------------------------------------------------------- arrangement */

const CHORDS = {
  F: { notes: [53, 57, 60, 65], bass: 41 },
  Dm: { notes: [50, 53, 57, 62], bass: 38 },
  Bb: { notes: [46, 50, 53, 58], bass: 34 },
  C: { notes: [48, 52, 55, 60], bass: 36 },
  Fend: { notes: [53, 57, 60, 65, 69], bass: 41 },
};
const BARS = ["F", "F", "Dm", "Dm", "Bb", "Bb", "Bb", "F", "Dm", "C", "F", "Fend"];
const HALF_TIME_BAR = 6; // 14.4s — Screens reveal
const LIFT_BAR = 10; // 24.0s — end card lead-in
const RESOLVE_BAR = 11; // 26.4s — F major roll

const rng = mulberry32(20261215);
const ARP = [0, 1, 2, 3, 2, 1, 2, 3];

for (let bar = 0; bar < BARS.length; bar += 1) {
  const barStart = bar * BAR;
  const chord = CHORDS[BARS[bar]];
  const notes = chord.notes;

  // Pad: held chord voices, spread across the stereo field.
  chord.notes.slice(0, 4).forEach((midi, i) => {
    const pan = [-0.45, 0.35, -0.2, 0.5][i % 4];
    const amp = bar >= HALF_TIME_BAR && bar < LIFT_BAR ? 0.05 : 0.038;
    addPad(barStart, BAR + 1.1, midi, amp, pan);
  });

  // Bass root.
  addBass(barStart, chord.bass, BAR * 0.95, bar >= HALF_TIME_BAR && bar < LIFT_BAR ? 0.12 : 0.1);

  if (bar < HALF_TIME_BAR) {
    // Lively eighths, softening in the first bar.
    for (let step = 0; step < 8; step += 1) {
      const idx = ARP[step];
      const t = barStart + step * (BEAT / 2);
      const accent = step % 4 === 0 ? 1.16 : step % 2 === 0 ? 1 : 0.86;
      const intro = bar === 0 ? 0.62 + step * 0.05 : 1;
      const humanize = 0.94 + rng() * 0.12;
      const amp = 0.15 * accent * intro * humanize;
      const pan = -0.25 + (idx / 3) * 0.5;
      addPiano(t, notes[idx] + (step === 6 && bar > 1 ? 12 : 0), amp, pan, 2.2);
    }
    if (bar >= 1) {
      addBrush(barStart + BEAT, 0.035, -0.15);
      addBrush(barStart + BEAT * 3, 0.03, 0.2);
      addBrush(barStart + BEAT * 2.5, 0.014, 0.35, true);
      addBrush(barStart + BEAT * 3.5, 0.014, -0.35, true);
    }
  } else if (bar < LIFT_BAR) {
    // Half-time: quarter-note drops, space for the Screens scene.
    const events = [
      [0, 0, 0.16],
      [1.25, 2, 0.14],
      [1.85, 3 + (bar % 2), 0.12],
    ];
    for (const [offset, idx, amp] of events) {
      addPiano(barStart + offset, notes[Math.min(idx, notes.length - 1)], amp, -0.1 + idx * 0.12, 2.6);
    }
    addBrush(barStart, 0.03, 0);
  } else if (bar === LIFT_BAR) {
    // Lift back into eighths as the handoff montage plays.
    for (let step = 0; step < 8; step += 1) {
      const idx = ARP[step];
      const t = barStart + step * (BEAT / 2);
      const accent = step % 4 === 0 ? 1.2 : step % 2 === 0 ? 1 : 0.88;
      addPiano(t, notes[idx] + (step >= 4 ? 12 : 0), 0.165 * accent, -0.25 + (idx / 3) * 0.5, 2.3);
    }
    addBrush(barStart + BEAT, 0.035, -0.1);
    addBrush(barStart + BEAT * 3, 0.03, 0.15);
  } else {
    // Final F major, rolled slowly and left to ring.
    const roll = [53, 60, 65, 69, 65 + 12];
    roll.forEach((midi, i) => {
      addPiano(barStart + i * 0.075, midi, 0.16 - i * 0.012, -0.3 + i * 0.15, 4.6);
    });
    addPiano(barStart + 1.25, 81, 0.075, 0.2, 3.5); // soft C6 halo
  }
}

/* --------------------------------------------------------------- reverb */

function reverbChannel(input) {
  const out = new Float32Array(input.length);
  const combs = [1694, 1759, 1622, 1547].map((delay) => ({
    buffer: new Float32Array(delay),
    index: 0,
    filter: 0,
  }));
  const allpasses = [225, 556].map((delay) => ({
    buffer: new Float32Array(delay),
    index: 0,
  }));
  const feedback = 0.795;
  const damp = 0.32;
  for (let i = 0; i < input.length; i += 1) {
    const x = input[i] * 0.5;
    let sum = 0;
    for (const comb of combs) {
      const y = comb.buffer[comb.index];
      comb.filter = y * (1 - damp) + comb.filter * damp;
      comb.buffer[comb.index] = x + comb.filter * feedback;
      comb.index = (comb.index + 1) % comb.buffer.length;
      sum += y;
    }
    let wet = sum * 0.25;
    for (const ap of allpasses) {
      const y = ap.buffer[ap.index];
      const v = wet + y * 0.5;
      ap.buffer[ap.index] = v;
      ap.index = (ap.index + 1) % ap.buffer.length;
      wet = y - v * 0.5;
    }
    out[i] = wet * 0.9;
  }
  return out;
}

const wetL = reverbChannel(left);
const wetR = reverbChannel(right);
const WET = 0.34;
for (let i = 0; i < TOTAL; i += 1) {
  left[i] = left[i] * 0.78 + wetL[i] * WET;
  right[i] = right[i] * 0.78 + wetR[i] * WET;
}

/* --------------------------------------------------------------- ducking */

let voLines = [];
try {
  const timing = JSON.parse(await readFile(path.join(buildDir, "vo-timing.json"), "utf8"));
  voLines = (timing.lines || []).filter((line) => Number.isFinite(line.start) && Number.isFinite(line.duration));
  if (voLines.length) {
    const windows = voLines.map((line) => ({
      a: line.start - 0.15,
      b: line.start + line.duration + 0.18,
    }));
    for (let i = 0; i < TOTAL; i += 1) {
      const t = i / SR;
      let gain = 1;
      for (const w of windows) {
        if (t <= w.a || t >= w.b) continue;
        const inP = Math.min(1, (t - w.a) / 0.2);
        const outP = Math.min(1, (w.b - t) / 0.22);
        const shape = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(inP, outP));
        gain = Math.min(gain, 1 - 0.56 * shape);
      }
      left[i] *= gain;
      right[i] *= gain;
    }
  }
} catch (error) {
  // No narration timing yet: leave the bed at full level.
}

/* ----------------------------------------------------------- fade and out */

const fadeOutStart = Math.round(29.2 * SR);
for (let i = fadeOutStart; i < TOTAL; i += 1) {
  const p = (i - fadeOutStart) / (TOTAL - fadeOutStart);
  const g = 1 - p * p;
  left[i] *= g;
  right[i] *= g;
}
for (let i = 0; i < Math.round(0.05 * SR); i += 1) {
  const g = i / Math.round(0.05 * SR);
  left[i] *= g;
  right[i] *= g;
}

normalize(left, right, 0.82);
await mkdir(buildDir, { recursive: true });
await writeWav(OUT, left, right);
await writeFile(
  path.join(buildDir, "music.json"),
  JSON.stringify({ bpm: BPM, bars: BARS.length, duration: DURATION, ducked: voLines.length > 0 }, null, 2),
);
console.log(`music: wrote ${OUT} (${BPM} BPM, F major, ${voLines.length ? "ducked under narration" : "full level"})`);
