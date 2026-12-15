// Minimal 16-bit stereo WAV writer (48 kHz), shared by the promo synths.

import { writeFile } from "node:fs/promises";

export const SAMPLE_RATE = 48000;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function writeWav(file, left, right, rate = SAMPLE_RATE) {
  const frames = left.length;
  const buffer = Buffer.alloc(44 + frames * 4);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + frames * 4, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(frames * 4, 40);
  let offset = 44;
  for (let i = 0; i < frames; i += 1) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buffer.writeInt16LE(Math.round(l * 32767), offset);
    buffer.writeInt16LE(Math.round(r * 32767), offset + 2);
    offset += 4;
  }
  await writeFile(file, buffer);
}

export function normalize(left, right, peak = 0.85) {
  let max = 0;
  for (let i = 0; i < left.length; i += 1) {
    const l = Math.abs(left[i]);
    const r = Math.abs(right[i]);
    if (l > max) max = l;
    if (r > max) max = r;
  }
  if (max <= 0) return;
  const scale = peak / max;
  for (let i = 0; i < left.length; i += 1) {
    left[i] *= scale;
    right[i] *= scale;
  }
}
