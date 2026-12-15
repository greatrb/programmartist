# ProgrammArtist — 30-second promo source

Everything that makes the promo lives here. Nothing in this folder is loaded by
the app.

- `script.json` — the single source of truth: six scenes over 30 seconds, on-screen
  captions, narration lines and their start times, note/badge entrances, sound-effect
  cues, music markers, and the end-card strings (repo, live URL, tagline).
- `stage/` — the 1920×1080 / 1080×1920 HTML composition. `timeline.js` exposes
  `window.__promo.setLayout("landscape" | "vertical")` and `window.__promo.seek(t)`,
  a pure function of time used to render every frame (no wall-clock animation).
  Fonts: Newsreader, Inter and JetBrains Mono (SIL Open Font License).
- `capture/capture.mjs` — Playwright drives the real app through `tools/static-server.mjs`
  and saves stills and frame sequences to `build/footage/`: the start screen, *Paint the
  example* replaying Mist Mountains, a watercolour stroke, a `paintAgent` stroke on an
  AI layer with its command log and Undo, Screens with smart guides, a token change, the
  Layers sheet, the export sheet and Presentation mode.
- `audio/music.mjs` — original F-major, 100 BPM felt-piano bed with pad, bass and brush
  pulse; half-time at the Screens reveal (14.4 s), lift at 24.0 s, resolve at 26.4 s.
  Ducks under narration when `build/audio/vo-timing.json` exists.
- `audio/sfx.mjs` — pen scratches, paper whooshes, seal thuds, UI ticks and the undo
  rewind, cued from `script.json`.
- `audio/tts.py` — Piper neural narration (`en_US-ryan-high`, fallback `en_US-amy-medium`)
  per line, writing `build/audio/vo-timing.json`. If Piper is unavailable the render
  continues with music, effects and burned-in captions.
- `render.mjs` — the pipeline: capture → audio + mix (loudnorm −14 LUFS) → frame-by-frame
  screenshots → h264/AAC MP4s → posters, SRT, sample frames and `docs/promo/report.txt`.

## Re-rendering

Push a change under `promo/` (or run **Actions → promo → Run workflow**). The workflow
renders both formats, uploads the `promo-video` artifact and commits the finished files
to `docs/promo/`. Locally: `node promo/render.mjs` (add `--no-capture` to reuse footage).

## Changing the film

- Timing, voiceover lines, captions and feature notes: edit `promo/script.json`.
- Look, layout and motion: edit `promo/stage/stage.css` and `promo/stage/timeline.js`.
- Music and effects: edit `promo/audio/music.mjs` and `promo/audio/sfx.mjs`.
- The build output in `promo/build/` is ignored by git.
