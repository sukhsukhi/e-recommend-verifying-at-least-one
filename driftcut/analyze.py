"""Find the good bits: motion + sound based 'action' scoring, shot detection, highlight picking."""
from __future__ import annotations

from dataclasses import dataclass, asdict

import numpy as np

from .media import ClipInfo, read_audio, read_gray_frames

WIN = 0.5  # seconds per analysis window
FPS = 10


@dataclass
class Moment:
    clip: str
    start: float
    end: float
    score: float      # 0..1, how action-packed
    peak: float       # time of the most intense instant
    motion: float
    loudness: float

    def to_dict(self) -> dict:
        return {k: round(v, 3) if isinstance(v, float) else v for k, v in asdict(self).items()}


@dataclass
class ClipAnalysis:
    info: ClipInfo
    times: np.ndarray        # window start times
    motion: np.ndarray       # raw motion per window
    loudness: np.ndarray     # raw RMS per window
    brightness: np.ndarray   # mean luma per window (0..255)
    shots: list[tuple[float, float]]  # shot boundaries (pre-edited montages contain cuts)
    score: np.ndarray | None = None


def _windowed(x: np.ndarray, per_win: int, n: int, fn) -> np.ndarray:
    out = np.zeros(n, dtype=np.float32)
    for i in range(n):
        seg = x[i * per_win:(i + 1) * per_win]
        out[i] = fn(seg) if len(seg) else 0.0
    return out


def analyze_clip(info: ClipInfo) -> ClipAnalysis:
    frames = read_gray_frames(info.path, fps=FPS)
    n_frames = len(frames)
    duration = info.duration or n_frames / FPS
    n = max(1, int(np.ceil(duration / WIN)))

    if n_frames > 1:
        diff = np.abs(np.diff(frames, axis=0))
        # global motion (camera follow / car crossing frame) + local motion (spinning, smoke)
        frame_motion = diff.mean(axis=(1, 2)) * 0.6 + diff.std(axis=(1, 2)) * 0.4
        frame_motion = np.concatenate([[frame_motion[0]], frame_motion])
        # hard cuts: a spike far above the local median
        med = np.median(frame_motion) + 1e-3
        mean_luma = frames.mean(axis=(1, 2))
        cut_idx = [i for i in range(1, n_frames)
                   if frame_motion[i] > max(25.0, 6 * med) and abs(mean_luma[i] - mean_luma[i - 1]) + frame_motion[i] > 30]
        # the cut frame itself shouldn't count as action
        for i in cut_idx:
            frame_motion[i] = frame_motion[i - 1]
    else:
        frame_motion = np.zeros(max(n_frames, 1))
        mean_luma = frames.mean(axis=(1, 2)) if n_frames else np.zeros(1)
        cut_idx = []

    per = int(FPS * WIN)
    motion = _windowed(frame_motion, per, n, np.mean)
    brightness = _windowed(mean_luma, per, n, np.mean)

    sr = 8000
    audio = read_audio(info.path, sr) if info.has_audio else np.zeros(0)
    loud = _windowed(audio, int(sr * WIN), n, lambda s: float(np.sqrt(np.mean(s ** 2)))) if len(audio) else np.zeros(n)

    bounds = [0.0] + [i / FPS for i in cut_idx] + [duration]
    shots = [(a, b) for a, b in zip(bounds, bounds[1:]) if b - a > 0.3]
    return ClipAnalysis(info, np.arange(n) * WIN, motion, loud, brightness, shots)


def score_all(analyses: list[ClipAnalysis]) -> None:
    """Normalise across ALL clips so the best footage wins, not just the best part of each clip."""
    all_m = np.concatenate([a.motion for a in analyses])
    all_l = np.concatenate([a.loudness for a in analyses])
    m_ref = np.percentile(all_m, 95) + 1e-6
    l_ref = np.percentile(all_l, 95) + 1e-6
    for a in analyses:
        m = np.clip(a.motion / m_ref, 0, 1.2)
        l = np.clip(a.loudness / l_ref, 0, 1.2) if a.info.has_audio else m
        s = 0.7 * m + 0.3 * l
        s = np.convolve(s, np.ones(3) / 3, mode="same")          # smooth
        s *= np.where(a.brightness < 18, 0.4, 1.0)                # pitch-black frames are useless
        a.score = np.clip(s, 0, 1)


def find_moments(a: ClipAnalysis, min_len: float = 1.5, max_len: float = 4.0, top: int = 8) -> list[Moment]:
    """Greedy peak picking: take the hottest window, grow around it, repeat without overlap."""
    s = a.score.copy()
    used = np.zeros_like(s, dtype=bool)
    moments: list[Moment] = []
    half_min = int(np.ceil(min_len / WIN / 2))
    max_w = int(max_len / WIN)
    for _ in range(top):
        cand = np.where(used, -1, s)
        p = int(np.argmax(cand))
        if cand[p] <= 0.05:
            break
        thr = max(0.35 * s[p], 0.05)
        lo, hi = p, p + 1
        while lo > 0 and not used[lo - 1] and s[lo - 1] >= thr and hi - lo < max_w:
            lo -= 1
        while hi < len(s) and not used[hi] and s[hi] >= thr and hi - lo < max_w:
            hi += 1
        while hi - lo < 2 * half_min:  # pad to minimum length
            grown = False
            if lo > 0 and not used[lo - 1]:
                lo -= 1; grown = True
            if hi - lo < 2 * half_min and hi < len(s) and not used[hi]:
                hi += 1; grown = True
            if not grown:
                break
        used[lo:hi] = True
        start, end = lo * WIN, min(hi * WIN, a.info.duration)
        # never straddle a hard cut in a pre-edited montage
        for sa, sb in a.shots:
            if sa <= p * WIN < sb:
                start, end = max(start, sa), min(end, sb)
        if end - start < 0.6:
            continue
        sl = slice(lo, hi)
        moments.append(Moment(a.info.id, start, end, float(s[sl].mean()), (p + 0.5) * WIN,
                              float(a.motion[sl].mean()), float(a.loudness[sl].mean())))
    return sorted(moments, key=lambda m: m.start)


def summarize(analyses: list[ClipAnalysis], moments: list[Moment]) -> dict:
    """Compact JSON the planner (Claude or heuristic) works from."""
    clips = []
    for a in analyses:
        # coarse 2-second action timeline so the planner can see the shape of each clip
        step = int(2 / WIN)
        timeline = [round(float(a.score[i:i + step].mean()), 2) for i in range(0, len(a.score), step)]
        clips.append({
            "id": a.info.id,
            "file": a.info.path.split("/")[-1],
            "duration": round(a.info.duration, 2),
            "resolution": f"{a.info.width}x{a.info.height}",
            "fps": round(a.info.fps, 2),
            "has_audio": a.info.has_audio,
            "shots": len(a.shots),
            "action_timeline_2s": timeline,
        })
    return {"clips": clips, "candidate_moments": [m.to_dict() for m in sorted(moments, key=lambda m: -m.score)]}
