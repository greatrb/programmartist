#!/usr/bin/env node
// ProgrammArtist promo — render pipeline.
//
// One command that produces the whole promo from the repository as it is:
//   1. capture real footage of the app (promo/capture/capture.mjs)
//   2. synthesise the music bed and sound effects, generate narration with
//      Piper if available, and mix them (ffmpeg)
//   3. step the HTML stage frame by frame in headless Chromium and encode the
//      16:9 and 9:16 MP4s (h264 + AAC, 30 fps, exactly 30 s)
//   4. write posters, an SRT caption file, sample frames and a report, then
//      copy the deliverables into docs/promo for the workflow to commit.
//
// Usage: node promo/render.mjs            (full pipeline)
//        node promo/render.mjs --no-capture   (reuse existing footage)

import { chromium } from "playwright";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "../tools/static-server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const buildDir = path.join(here, "build");
const audioDir = path.join(buildDir, "audio");
const footageDir = path.join(buildDir, "footage");
const framesRoot = path.join(buildDir, "frames");
const outDir = path.join(buildDir, "out");
const docsDir = path.join(repoRoot, "docs/promo");

const args = new Set(process.argv.slice(2));
const skipCapture = args.has("--no-capture");

const script = JSON.parse(await readFile(path.join(here, "script.json"), "utf8"));
const FPS = Number(script.fps) || 30;
const DURATION = Number(script.duration) || 30;
const TOTAL_FRAMES = Math.round(DURATION * FPS);

const report = [];
function log(line) {
  report.push(line);
  console.log(line);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  return result;
}

/* --------------------------------------------------------------- capture */

async function capture() {
  if (skipCapture) {
    log("capture: skipped (--no-capture), reusing existing footage");
    return;
  }
  log("capture: driving the app with Playwright");
  const result = run(process.execPath, [path.join(here, "capture/capture.mjs")], { cwd: repoRoot });
  if (result.status !== 0) {
    log(`capture: exited ${result.status}; the render will use fallback placeholders where shots are missing`);
  }
}

/* ----------------------------------------------------------------- audio */

function ffmpeg(argsList) {
  return run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...argsList]);
}

async function audio() {
  await mkdir(audioDir, { recursive: true });
  log("audio: synthesising music and sound effects");
  let res = run(process.execPath, [path.join(here, "audio/music.mjs")], { cwd: repoRoot });
  if (res.status !== 0) throw new Error("music synth failed");
  res = run(process.execPath, [path.join(here, "audio/sfx.mjs")], { cwd: repoRoot });
  if (res.status !== 0) throw new Error("sfx synth failed");

  log("audio: generating narration with Piper (optional)");
  const tts = run("python3", [path.join(here, "audio/tts.py")], { cwd: repoRoot });
  if (tts.status !== 0 && tts.status !== 2) {
    log(`audio: tts exited ${tts.status}; continuing without narration`);
  }

  let voLines = [];
  let voVoice = null;
  try {
    const timing = JSON.parse(await readFile(path.join(audioDir, "vo-timing.json"), "utf8"));
    voLines = timing.lines || [];
    voVoice = timing.voice;
    if (timing.warnings?.length) {
      for (const warning of timing.warnings) log(`audio: narration note: ${warning}`);
    }
    log(`audio: narration ${timing.speech}s in ${voLines.length} lines (${timing.voice})`);
  } catch (error) {
    log("audio: no narration timing; mixing music and effects only");
  }

  // Build the mix: music (ducked in music.mjs), effects and delayed VO lines.
  const inputs = [
    "-i",
    path.join(audioDir, "music.wav"),
    "-i",
    path.join(audioDir, "sfx.wav"),
  ];
  const filters = ["[0:a]volume=0.88[m]", "[1:a]volume=0.9[s]"];
  const mixInputs = ["[m]", "[s]"];
  voLines.forEach((line, i) => {
    const inputIndex = i + 2;
    inputs.push("-i", path.join(audioDir, line.file));
    const ms = Math.max(0, Math.round(line.start * 1000));
    filters.push(`[${inputIndex}:a]aresample=48000,adelay=${ms}:all=1[v${i}]`);
    mixInputs.push(`[v${i}]`);
  });
  filters.push(
    `${mixInputs.join("")}amix=inputs=${mixInputs.length}:normalize=0:duration=longest,` +
      `alimiter=limit=0.95,loudnorm=I=-14:TP=-1:LRA=11,aresample=48000[aout]`,
  );
  ffmpeg([
    ...inputs,
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[aout]",
    "-t",
    String(DURATION),
    "-c:a",
    "pcm_s16le",
    path.join(audioDir, "mix.wav"),
  ]);
  log(`audio: mixed ${voVoice ? "music + effects + narration" : "music + effects"} into mix.wav`);
}

/* ---------------------------------------------------------------- frames */

async function renderFormat(layout, width, height, fileName) {
  const frameDir = path.join(framesRoot, layout);
  await rm(frameDir, { recursive: true, force: true });
  await mkdir(frameDir, { recursive: true });

  const server = await startServer(repoRoot, 0);
  const browser = await chromium.launch({
    args: ["--force-color-profile=srgb", "--disable-lcd-text", "--hide-scrollbars"],
  });
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  try {
    await page.goto(`${server.url}/promo/stage/index.html`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__promo && window.__promo.ready === true, null, {
      timeout: 60000,
    });
    await page.evaluate((value) => window.__promo.setLayout(value), layout);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(120);

    // Warm the stage once so images are painted before the first capture.
    await page.evaluate((value) => window.__promo.seek(value), 6.0);
    await page.waitForTimeout(120);

    for (let f = 0; f < TOTAL_FRAMES; f += 1) {
      const t = f / FPS;
      await page.evaluate((value) => window.__promo.seek(value), t);
      await page.screenshot({
        path: path.join(frameDir, `${String(f).padStart(5, "0")}.jpg`),
        type: "jpeg",
        quality: 92,
      });
    }
  } finally {
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }

  const outPath = path.join(outDir, fileName);
  log(`render: encoding ${fileName} (${width}x${height}, ${TOTAL_FRAMES} frames)`);
  ffmpeg([
    "-framerate",
    String(FPS),
    "-i",
    path.join(frameDir, "%05d.jpg"),
    "-i",
    path.join(audioDir, "mix.wav"),
    "-vf",
    "scale=in_range=full:out_range=tv,format=yuv420p",
    "-color_range",
    "tv",
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-crf",
    "19",
    "-pix_fmt",
    "yuv420p",
    "-profile:v",
    "high",
    "-movflags",
    "+faststart",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-shortest",
    "-t",
    String(DURATION),
    outPath,
  ]);

  // Poster frame: the Mist Mountains scene, legible at feed size.
  const posterFrame = Math.round(5.75 * FPS);
  const posterName = layout === "landscape" ? "poster-16x9.jpg" : "poster-9x16.jpg";
  await copyFile(path.join(frameDir, `${String(posterFrame).padStart(5, "0")}.jpg`), path.join(outDir, posterName));

  // Sample frames for review and the report (committed to docs/promo/frames).
  const sampleTimes = [0.7, 2.3, 4.4, 5.8, 8.4, 11.9, 13.1, 14.9, 17.4, 19.4, 21.6, 24.2, 26.0, 28.4];
  const sampleDir = path.join(outDir, `frames-${layout}`);
  await rm(sampleDir, { recursive: true, force: true });
  await mkdir(sampleDir, { recursive: true });
  for (const time of sampleTimes) {
    const index = Math.min(TOTAL_FRAMES - 1, Math.round(time * FPS));
    await copyFile(
      path.join(frameDir, `${String(index).padStart(5, "0")}.jpg`),
      path.join(sampleDir, `t-${time.toFixed(1).padStart(4, "0")}.jpg`),
    );
  }

  await rm(frameDir, { recursive: true, force: true });
  return outPath;
}

/* ------------------------------------------------------------------- srt */

function srtTime(seconds) {
  const total = Math.max(0, seconds);
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = Math.floor(total % 60);
  const ms = Math.round((total - Math.floor(total)) * 1000);
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return `${pad(hh)}:${pad(mm)}:${pad(ss)},${pad(ms, 3)}`;
}

async function writeSrt() {
  const entries = [];
  for (const scene of script.scenes) {
    for (const caption of scene.captions || []) entries.push(caption);
  }
  entries.sort((a, b) => a.start - b.start);
  const lines = entries.map((caption, i) => `${i + 1}\n${srtTime(caption.start)} --> ${srtTime(caption.end)}\n${caption.text}\n`);
  await writeFile(path.join(outDir, "programmartist-promo.srt"), lines.join("\n"));
}

/* --------------------------------------------------------------- verify */

function ffprobe(file) {
  const result = spawnSync(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(`ffprobe failed for ${file}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

function measureLoudness(file) {
  const result = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-nostats", "-i", file, "-af", "loudnorm=print_format=json", "-f", "null", "-"],
    { encoding: "utf8" },
  );
  const text = `${result.stderr}`;
  const match = text.match(/\{[\s\S]*"input_i"[\s\S]*\}/);
  if (!match) return null;
  try {
    const data = JSON.parse(match[0]);
    return { input_i: Number(data.input_i), input_tp: Number(data.input_tp) };
  } catch (error) {
    return null;
  }
}

async function verify(files) {
  log("verify: ffprobe");
  let ok = true;
  for (const { file, width, height, layout } of files) {
    const info = ffprobe(file);
    const video = info.streams.find((s) => s.codec_type === "video");
    const audioStream = info.streams.find((s) => s.codec_type === "audio");
    const duration = Number(info.format.duration);
    const sizeMb = Number(info.format.size) / (1024 * 1024);
    const summary =
      `${layout}: ${video?.width}x${video?.height} ${video?.codec_name}/${video?.pix_fmt} ` +
      `${video?.r_frame_rate || "?"} fps | ${audioStream?.codec_name} ${audioStream?.sample_rate}Hz ` +
      `${audioStream?.channels}ch | ${duration.toFixed(3)}s | ${sizeMb.toFixed(1)} MB`;
    log(summary);
    if (Math.abs(duration - DURATION) > 0.1) {
      log(`verify: FAIL ${layout} duration ${duration}s is not ${DURATION}s`);
      ok = false;
    }
    if (!video || video.width !== width || video.height !== height || video.codec_name !== "h264") {
      log(`verify: FAIL ${layout} video stream is not ${width}x${height} h264`);
      ok = false;
    }
    if (!audioStream || audioStream.codec_name !== "aac") {
      log(`verify: FAIL ${layout} audio stream missing or not AAC`);
      ok = false;
    }
  }
  const loudness = measureLoudness(path.join(audioDir, "mix.wav"));
  if (loudness) {
    log(`verify: loudness ${loudness.input_i.toFixed(1)} LUFS, true peak ${loudness.input_tp.toFixed(1)} dBTP`);
    if (loudness.input_i < -16.5 || loudness.input_i > -12) {
      log("verify: note: integrated loudness is outside the -14 ± 2 LUFS target");
    }
  }
  if (!ok) throw new Error("verification failed");
  log("verify: both files are 30.0s h264+aac at the right sizes");
}

/* --------------------------------------------------------------- publish */

async function publish(files) {
  await mkdir(docsDir, { recursive: true });
  for (const { file, fileName, layout } of files) {
    await copyFile(file, path.join(docsDir, fileName));
    const posterName = layout === "landscape" ? "poster-16x9.jpg" : "poster-9x16.jpg";
    await copyFile(path.join(outDir, posterName), path.join(docsDir, posterName));
    const sampleDir = path.join(outDir, `frames-${layout}`);
    const targetDir = path.join(docsDir, `frames-${layout}`);
    await rm(targetDir, { recursive: true, force: true });
    await mkdir(targetDir, { recursive: true });
    for (const name of await readdir(sampleDir)) {
      await copyFile(path.join(sampleDir, name), path.join(targetDir, name));
    }
  }
  await copyFile(path.join(outDir, "programmartist-promo.srt"), path.join(docsDir, "programmartist-promo.srt"));
  // Remove the old poster names from earlier renders, if they are still there.
  for (const stale of ["poster-landscape.jpg", "poster-vertical.jpg"]) {
    await rm(path.join(docsDir, stale), { force: true });
  }

  let captureManifest = {};
  try {
    captureManifest = JSON.parse(await readFile(path.join(footageDir, "manifest.json"), "utf8"));
  } catch (error) {
    captureManifest = {};
  }
  const captureNotes = captureManifest.warnings?.length
    ? captureManifest.warnings.map((w) => `- ${w}`)
    : ["- none"];
  const voNotes = [];
  try {
    const timing = JSON.parse(await readFile(path.join(audioDir, "vo-timing.json"), "utf8"));
    voNotes.push(`- voice: ${timing.voice}`);
    voNotes.push(`- speech: ${timing.speech}s across ${timing.lines.length} lines`);
    for (const warning of timing.warnings || []) voNotes.push(`- note: ${warning}`);
  } catch (error) {
    voNotes.push("- narration: not available in this run (music, effects and captions only)");
  }

  await writeFile(
    path.join(docsDir, "report.txt"),
    [
      "ProgrammArtist 30-second promo — render report",
      `duration: ${DURATION}s at ${FPS} fps`,
      "",
      "Files:",
      "  programmartist-promo-30s-16x9.mp4  — 1920x1080, GitHub / X / Product Hunt",
      "  programmartist-promo-30s-9x16.mp4  — 1080x1920, Shorts / Reels / TikTok",
      "  poster-16x9.jpg, poster-9x16.jpg   — key art frames from the Mist Mountains scene",
      "  programmartist-promo.srt           — caption file for uploads",
      "  frames-landscape/, frames-vertical/ — sample frames every ~2 seconds for review",
      "",
      "Verification:",
      ...report.filter((line) => line.startsWith("verify:") || /^(landscape|vertical):/.test(line)).map((line) => `  ${line}`),
      "",
      "Narration:",
      ...voNotes,
      "",
      "Capture warnings:",
      ...captureNotes,
      "",
      "Re-render: run the promo workflow (Actions → promo → Run workflow) or `node promo/render.mjs`.",
      "",
    ].join("\n"),
  );

  await writeFile(
    path.join(docsDir, "README.md"),
    [
      "# ProgrammArtist — 30-second promo",
      "",
      "Rendered from `promo/` by `.github/workflows/promo.yml` (or locally with `node promo/render.mjs`).",
      "",
      "- `programmartist-promo-30s-16x9.mp4` — 1920×1080, 30 fps, h264 + AAC, for GitHub, X, Product Hunt and YouTube",
      "- `programmartist-promo-30s-9x16.mp4` — 1080×1920 vertical re-cut for Shorts, Reels and TikTok",
      "- `poster-16x9.jpg`, `poster-9x16.jpg` — key art frames",
      "- `programmartist-promo.srt` — captions for uploads",
      "- `frames-landscape/`, `frames-vertical/` — sample frames for a quick look",
      "- `report.txt` — duration, streams, loudness and narration timings from the last render",
      "",
      "The film uses real captures of the live app, an original music bed and sound effects generated in code,",
      "and a Piper neural voiceover. The script, timings and captions live in `promo/script.json`; the stage is",
      "`promo/stage/`.",
      "",
    ].join("\n"),
  );
  log("publish: copied deliverables into docs/promo");
}

/* ------------------------------------------------------------------ main */

await mkdir(buildDir, { recursive: true });
await mkdir(outDir, { recursive: true });

await capture();
await audio();
await writeSrt();

const files = [
  {
    layout: "landscape",
    width: 1920,
    height: 1080,
    fileName: "programmartist-promo-30s-16x9.mp4",
  },
  {
    layout: "vertical",
    width: 1080,
    height: 1920,
    fileName: "programmartist-promo-30s-9x16.mp4",
  },
];
for (const entry of files) {
  entry.file = await renderFormat(entry.layout, entry.width, entry.height, entry.fileName);
}
await verify(files);
await publish(files);

log("done");
