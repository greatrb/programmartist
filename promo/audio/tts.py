#!/usr/bin/env python3
"""ProgrammArtist promo — voiceover with Piper (local open-source neural TTS).

Reads the narration lines from promo/script.json, downloads the voice model
from the piper-voices release on Hugging Face on first use, synthesises every
line to promo/build/audio/vo-N.wav and writes vo-timing.json with each line's
start time and measured duration. Exits 0 on success, 2 when the voice is not
available (the render then continues with music, effects and captions).
"""

import json
import os
import subprocess
import sys
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
PROMO = os.path.dirname(HERE)
BUILD = os.path.join(PROMO, "build", "audio")
VOICES = ["en_US-ryan-high", "en_US-amy-medium"]
TIMING = os.path.join(BUILD, "vo-timing.json")


def load_script():
    with open(os.path.join(PROMO, "script.json"), "r", encoding="utf-8") as handle:
        return json.load(handle)


def find_model(name):
    candidate = os.path.join(BUILD, name + ".onnx")
    if os.path.exists(candidate):
        return candidate
    for root, _dirs, files in os.walk(BUILD):
        if name + ".onnx" in files:
            return os.path.join(root, name + ".onnx")
    return None


def ensure_voice(name):
    model = find_model(name)
    if model:
        return model
    for module in ("piper_tts.download_voices", "piper.download_voices"):
        try:
            print(f"tts: downloading {name} with {module}", flush=True)
            result = subprocess.run(
                [sys.executable, "-m", module, name, "--data-dir", BUILD],
                cwd=BUILD,
                capture_output=True,
                text=True,
                timeout=300,
            )
            if result.returncode == 0:
                model = find_model(name)
                if model:
                    return model
            tail = (result.stderr or result.stdout or "").strip().splitlines()[-3:]
            print(f"tts: {module} said: {' | '.join(tail)}", flush=True)
        except Exception as error:
            print(f"tts: {module} failed: {error}", flush=True)
    return find_model(name)


def duration_of(path):
    with wave.open(path, "rb") as wav:
        frames = wav.getnframes()
        rate = wav.getframerate()
        return frames / float(rate)


def load_piper():
    try:
        import piper_tts as piper

        return piper.PiperVoice
    except Exception:
        try:
            import piper

            return piper.PiperVoice
        except Exception as error:
            print(f"tts: piper is not importable ({error})", flush=True)
            return None


def main():
    os.makedirs(BUILD, exist_ok=True)
    script = load_script()
    lines = []
    for scene in script.get("scenes", []):
        vo = scene.get("vo")
        if vo and vo.get("text"):
            lines.append(
                {
                    "index": len(lines) + 1,
                    "scene": scene.get("id", ""),
                    "start": float(vo["start"]),
                    "text": vo["text"],
                }
            )
    if not lines:
        print("tts: script.json has no narration lines")
        return 0

    PiperVoice = load_piper()
    if PiperVoice is None:
        print("tts: rendering without narration", flush=True)
        return 2

    voice = None
    voice_name = None
    last_error = None
    for name in VOICES:
        try:
            model = ensure_voice(name)
            if not model:
                raise RuntimeError("model file missing after download")
            voice = PiperVoice.load(model)
            voice_name = name
            print(f"tts: voice {name} loaded ({os.path.getsize(model) // 1024} KB)")
            break
        except Exception as error:
            last_error = error
            print(f"tts: could not load {name}: {error}", flush=True)

    if voice is None:
        print(f"tts: no Piper voice available ({last_error}); rendering without narration", flush=True)
        return 2

    rendered = []
    for line in lines:
        out_path = os.path.join(BUILD, f"vo-{line['index']}.wav")
        try:
            with wave.open(out_path, "wb") as wav_file:
                voice.synthesize_wav(line["text"], wav_file)
            dur = duration_of(out_path)
            if dur <= 0.05:
                raise RuntimeError("empty audio")
        except Exception as error:
            print(f"tts: failed on line {line['index']}: {error}", flush=True)
            return 2
        rendered.append(
            {
                "index": line["index"],
                "scene": line["scene"],
                "start": line["start"],
                "duration": round(dur, 3),
                "end": round(line["start"] + dur, 3),
                "text": line["text"],
                "file": os.path.basename(out_path),
            }
        )
        print(f"tts: line {line['index']} ({line['scene']}) {dur:.2f}s at {line['start']:.2f}s")

    warnings = []
    speech = 0.0
    for i, line in enumerate(rendered):
        speech += line["duration"]
        nxt = rendered[i + 1] if i + 1 < len(rendered) else None
        if nxt and line["end"] > nxt["start"] - 0.05:
            warnings.append(
                f"line {line['index']} ends at {line['end']:.2f}s and overlaps line {nxt['index']} at {nxt['start']:.2f}s"
            )
        if line["end"] > 29.2:
            warnings.append(f"line {line['index']} ends at {line['end']:.2f}s, past the safe speech limit 29.2s")

    timing = {
        "voice": voice_name,
        "speech": round(speech, 3),
        "lines": rendered,
        "warnings": warnings,
    }
    with open(TIMING, "w", encoding="utf-8") as handle:
        json.dump(timing, handle, indent=2)
    print(f"tts: total speech {speech:.2f}s over {len(rendered)} lines; {len(warnings)} warnings")
    for warning in warnings:
        print(f"tts: warning: {warning}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
