"""Beat tracking for the soundtrack (numpy only, no librosa needed)."""
from __future__ import annotations

import numpy as np

from .media import read_audio

SR = 22050
HOP = 256


def onset_envelope(y: np.ndarray) -> np.ndarray:
    n_fft = 2048
    if len(y) < n_fft:
        return np.zeros(1)
    win = np.hanning(n_fft)
    y = np.concatenate([np.zeros(n_fft // 2, dtype=y.dtype), y])  # centre frames on their timestamps
    n = 1 + (len(y) - n_fft) // HOP
    idx = np.arange(n_fft)[None, :] + HOP * np.arange(n)[:, None]
    spec = np.abs(np.fft.rfft(y[idx] * win, axis=1))
    logspec = np.log1p(10 * spec)
    flux = np.maximum(0, np.diff(logspec, axis=0)).sum(axis=1)
    flux = np.concatenate([[0], flux])
    flux -= np.convolve(flux, np.ones(16) / 16, mode="same")  # remove slow trend
    return np.maximum(flux, 0)


def analyze_music(path: str) -> dict:
    y = read_audio(path, SR)
    duration = len(y) / SR
    env = onset_envelope(y)
    fr = SR / HOP  # envelope frames per second
    # tempo via autocorrelation, 70-180 BPM, mild preference for ~120
    ac = np.correlate(env, env, mode="full")[len(env) - 1:]
    lags = np.arange(len(ac))
    bpm = np.where(lags > 0, 60 * fr / np.maximum(lags, 1), 0)
    valid = (bpm >= 70) & (bpm <= 180)
    if not valid.any() or env.max() == 0:
        tempo, period = 120.0, fr * 0.5
    else:
        weight = np.exp(-0.5 * (np.log2(np.maximum(bpm, 1) / 120) / 0.9) ** 2)
        cand = np.where(valid, ac * weight, -np.inf)
        lag = int(np.argmax(cand))
        # parabolic interpolation -> sub-frame period (integer lags drift over a whole song)
        if 1 <= lag < len(ac) - 1:
            a, b, c = ac[lag - 1], ac[lag], ac[lag + 1]
            denom = a - 2 * b + c
            period = lag + (0.5 * (a - c) / denom if denom else 0.0)
        else:
            period = float(lag)
        tempo = 60 * fr / period
    # phase: which offset puts the (fractional) grid on the strongest onsets
    best, phase = -1.0, 0.0
    for off in np.arange(0, period, 0.5):
        idx = np.round(np.arange(off, len(env), period)).astype(int)
        val = env[idx[idx < len(env)]].sum()
        if val > best:
            best, phase = val, off
    beats = np.arange(phase, len(env), period) / fr
    # loudness per beat -> find where the track "drops"
    rms = np.array([np.sqrt(np.mean(y[int(b * SR):int((b + 60 / tempo) * SR)] ** 2) + 1e-12) for b in beats]) if len(beats) else np.zeros(0)
    energy = (rms / (rms.max() + 1e-9)).round(2).tolist()
    return {"path": path, "duration": round(duration, 2), "tempo": round(float(tempo), 1),
            "beats": [round(float(b), 3) for b in beats], "beat_energy": energy}


def snap_cuts(durations: list[float], beats: list[float], min_dur: float = 0.4, offset: float = 0.0) -> list[float]:
    """Nudge each segment length so every cut lands on a beat. Returns new durations."""
    if not beats:
        return durations
    b = np.array(beats) - offset
    b = b[b > 0]
    out, t = [], 0.0
    for d in durations:
        target = t + d
        cands = b[b >= t + min_dur]
        if len(cands) == 0:
            out.append(d); t += d; continue
        snapped = float(cands[np.argmin(np.abs(cands - target))])
        out.append(snapped - t)
        t = snapped
    return out
