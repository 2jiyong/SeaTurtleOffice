#!/usr/bin/env python3
"""응시자 목소리 파일(TTS 등으로 받은 .wav)을 게임에 넣을 모양으로 다듬는다.

사용: python3 tools/voice.py <받은 파일.wav> <대사 이름>
  예: python3 tools/voice.py ~/Downloads/설아_TTS.wav yes
  → frontend/public/voice/yes.m4a

- 앞뒤 빈 소리를 자른다(말 시작 30ms 전부터, 말이 끝나고 150ms 뒤까지, 끝은 부드럽게 줄인다).
- 모노로 바꾸고, 말소리 세기를 다른 대사와 같게 맞춘다.
- macOS의 afconvert로 AAC(m4a, 32kbps)로 줄인다. 한 대사에 10KB 안팎.

대사 이름은 frontend/src/sound.ts의 Voice와 같다:
  yes no partial irrelevant invalid retry guess-one guess-two guess-far
"""
import math
import struct
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "frontend" / "public" / "voice"
NAMES = {"yes", "no", "partial", "irrelevant", "invalid", "retry", "guess-one", "guess-two", "guess-far"}
# 말소리 구간의 평균 세기(RMS) 목표. 대사끼리 크기를 맞춘다.
TARGET_RMS = 0.16


def trim(src: Path, dst: Path) -> float:
    w = wave.open(str(src))
    n, sr, ch, width = w.getnframes(), w.getframerate(), w.getnchannels(), w.getsampwidth()
    if width != 2:
        sys.exit(f"16비트 wav만 다룹니다(지금 {width * 8}비트).")
    data = struct.unpack("<%dh" % (n * ch), w.readframes(n))
    mono = [sum(data[j : j + ch]) / ch / 32768 for j in range(0, len(data), ch)]

    # 20ms 창마다 가장 큰 값. 최댓값의 5%를 넘는 창을 말소리로 본다.
    win = int(sr * 0.02)
    env = [max(abs(x) for x in mono[k : k + win]) for k in range(0, len(mono), win)]
    peak = max(env)
    if peak == 0:
        sys.exit("소리가 없는 파일입니다.")
    loud = [k for k, e in enumerate(env) if e > peak * 0.05]
    start = max(0, loud[0] * win - int(sr * 0.03))
    end = min(len(mono), (loud[-1] + 1) * win + int(sr * 0.15))
    seg = mono[start:end]

    voiced = [x for x in seg if abs(x) > peak * 0.05] or seg
    rms = math.sqrt(sum(x * x for x in voiced) / len(voiced))
    gain = min(TARGET_RMS / rms, 0.97 / max(abs(x) for x in seg))
    seg = [x * gain for x in seg]
    fade_in, fade_out = int(sr * 0.01), int(sr * 0.08)
    for k in range(fade_in):
        seg[k] *= k / fade_in
    for k in range(fade_out):
        seg[-1 - k] *= k / fade_out

    out = wave.open(str(dst), "wb")
    out.setnchannels(1)
    out.setsampwidth(2)
    out.setframerate(sr)
    out.writeframes(struct.pack("<%dh" % len(seg), *[int(max(-1, min(1, x)) * 32767) for x in seg]))
    out.close()
    return len(seg) / sr


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    src, name = Path(sys.argv[1]).expanduser(), sys.argv[2]
    if name not in NAMES:
        sys.exit(f"대사 이름은 다음 중 하나입니다: {' '.join(sorted(NAMES))}")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    dst = OUT_DIR / f"{name}.m4a"
    with tempfile.TemporaryDirectory() as tmp:
        trimmed = Path(tmp) / "trimmed.wav"
        seconds = trim(src, trimmed)
        subprocess.run(["afconvert", "-f", "m4af", "-d", "aac", "-b", "32000", str(trimmed), str(dst)], check=True)
    print(f"{dst.relative_to(ROOT)}  {seconds:.2f}초  {dst.stat().st_size // 1024}KB")


if __name__ == "__main__":
    main()
