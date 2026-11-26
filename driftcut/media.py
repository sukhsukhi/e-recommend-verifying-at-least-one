"""Low-level ffmpeg/ffprobe helpers."""
from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import dataclass, asdict
from pathlib import Path

import numpy as np

VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".webm", ".mts", ".insv"}
AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"}


def require_ffmpeg() -> None:
    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool):
            raise SystemExit(f"'{tool}' not found. Install ffmpeg first (https://ffmpeg.org/download.html).")


def run(cmd: list[str], quiet: bool = True) -> subprocess.CompletedProcess:
    res = subprocess.run(cmd, capture_output=True)
    if res.returncode != 0:
        tail = res.stderr.decode(errors="replace")[-2000:]
        raise RuntimeError(f"Command failed: {' '.join(cmd[:6])} ...\n{tail}")
    return res


@dataclass
class ClipInfo:
    id: str
    path: str
    duration: float
    width: int
    height: int
    fps: float
    has_audio: bool
    hdr: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


def probe(path: Path, clip_id: str) -> ClipInfo:
    out = run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(path)]).stdout
    data = json.loads(out)
    v = next((s for s in data["streams"] if s["codec_type"] == "video"), None)
    if v is None:
        raise ValueError(f"{path} has no video stream")
    a = any(s["codec_type"] == "audio" and s.get("codec_name") not in (None, "", "none") for s in data["streams"])
    num, _, den = v.get("avg_frame_rate", "30/1").partition("/")
    fps = float(num) / float(den or 1) if float(den or 1) else 30.0
    w, h = int(v["width"]), int(v["height"])
    # phones store portrait video as landscape + rotation metadata
    rot = 0
    for sd in v.get("side_data_list", []) or []:
        if "rotation" in sd:
            rot = int(sd["rotation"])
    rot = int(v.get("tags", {}).get("rotate", rot))
    if abs(rot) in (90, 270):
        w, h = h, w
    dur = float(data["format"].get("duration") or v.get("duration") or 0)
    hdr = v.get("color_transfer") in ("arib-std-b67", "smpte2084")  # iPhone HLG / HDR10
    return ClipInfo(clip_id, str(path), dur, w, h, fps or 30.0, a, hdr)


def find_media(folder: Path, exts: set[str]) -> list[Path]:
    if folder.is_file():
        return [folder]
    return sorted(p for p in folder.rglob("*") if p.suffix.lower() in exts and not p.name.startswith("."))


def read_gray_frames(path: str, fps: float = 10, w: int = 96, h: int = 54) -> np.ndarray:
    """Decode a tiny grayscale version of the video for fast motion analysis."""
    res = run(["ffmpeg", "-v", "error", "-i", path, "-vf", f"fps={fps},scale={w}:{h},format=gray",
               "-f", "rawvideo", "-"])
    buf = np.frombuffer(res.stdout, dtype=np.uint8)
    n = len(buf) // (w * h)
    return buf[: n * w * h].reshape(n, h, w).astype(np.float32)


def read_audio(path: str, sr: int = 22050) -> np.ndarray:
    try:
        res = run(["ffmpeg", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", str(sr), "-f", "s16le", "-"])
    except RuntimeError:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(res.stdout, dtype=np.int16).astype(np.float32) / 32768.0
