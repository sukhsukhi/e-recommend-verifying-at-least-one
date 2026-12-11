"""Original, royalty-free boom bap beat generator (dusty keys, swung drums, vinyl crackle).

Everything is synthesised from scratch with numpy, so the output is free to post anywhere.
"""
from __future__ import annotations

import wave

import numpy as np

SR = 44100
rng = np.random.default_rng(7)


def _env(n, attack=0.002, decay=0.3):
    t = np.arange(n) / SR
    return np.minimum(t / attack, 1) * np.exp(-t / decay)


def _lowpass(x, cutoff):  # noqa: D103
    a = np.exp(-2 * np.pi * cutoff / SR)
    y = np.empty_like(x)
    acc = 0.0
    for i, v in enumerate(x):  # one-pole; fine for short one-shots
        acc = (1 - a) * v + a * acc
        y[i] = acc
    return y


def _lp_fast(x, cutoff, passes=2):
    """Vectorised-ish lowpass for long buffers (FFT brick-ish rolloff)."""
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    X *= 1 / (1 + (f / cutoff) ** (2 * passes))
    return np.fft.irfft(X, len(x))


def _hp_fast(x, cutoff):
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    X *= 1 - 1 / (1 + (f / cutoff) ** 4)
    return np.fft.irfft(X, len(x))


def kick():
    n = int(0.45 * SR)
    t = np.arange(n) / SR
    f = 45 + 85 * np.exp(-t / 0.035)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * _env(n, 0.001, 0.22)
    click = _lowpass(rng.standard_normal(n) * _env(n, 0.0005, 0.004), 3000)
    return np.tanh(2.2 * (body + 0.5 * click)) * 0.9


def snare():
    n = int(0.35 * SR)
    t = np.arange(n) / SR
    tone = np.sin(2 * np.pi * 185 * t) * _env(n, 0.001, 0.06)
    noise = _hp_fast(rng.standard_normal(n), 1200) * _env(n, 0.001, 0.12)
    s = 0.6 * tone + 0.7 * noise
    return np.tanh(1.8 * s) * 0.75


def hat(open_=False):
    n = int((0.25 if open_ else 0.06) * SR)
    s = _hp_fast(rng.standard_normal(n), 7000) * _env(n, 0.0005, 0.08 if open_ else 0.018)
    return s * 0.28


def rhodes_note(freq, dur, vel=1.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    tine = sum(a * np.sin(2 * np.pi * freq * h * t) * np.exp(-t / d)
               for h, a, d in ((1, 1.0, 1.6), (2, 0.35, 0.6), (3, 0.12, 0.25), (7.1, 0.05, 0.04)))
    trem = 1 + 0.18 * np.sin(2 * np.pi * 4.2 * t)
    rel = np.minimum(1, (n - np.arange(n)) / (0.08 * SR))
    return tine * trem * rel * np.minimum(t / 0.004, 1) * vel


def midi(m):
    return 440 * 2 ** ((m - 69) / 12)


# Dm9 - Bbmaj7 - Gm9 - A7(b9): dark, soulful loop
CHORDS = [
    (38, [62, 65, 69, 72, 76]),
    (34, [58, 62, 65, 69, 74]),
    (31, [58, 62, 65, 69, 70]),
    (33, [61, 64, 67, 70, 73]),
]


# Ebm9 - Cbmaj7 - Abm9 - Bb7: darker, for battles
CHORDS_DARK = [
    (39, [63, 66, 70, 73, 77]),
    (35, [59, 63, 66, 70, 75]),
    (32, [59, 63, 66, 68, 71]),
    (34, [62, 65, 68, 70, 74]),
]
# Fmaj9 - Em7 - Dm9 - Cmaj7: warm, laid back
CHORDS_WARM = [
    (41, [64, 67, 69, 72, 76]),
    (40, [62, 64, 67, 71, 74]),
    (38, [60, 64, 65, 69, 72]),
    (36, [59, 60, 64, 67, 71]),
]

STYLES = {
    # name: (chords, drums, keys_cutoff, swing, keys_level)
    "hype": (CHORDS, "full", 3200, 0.58, 1.0),
    "chill": (CHORDS_WARM, "light", 1800, 0.62, 1.1),
    "hard": (CHORDS_DARK, "full", 2400, 0.55, 0.85),
}


def make_track(style: str, seconds: float, bpm: float = 88, intro_bars: int = 1, tape_stop: bool = False,
               seed: int = 7) -> np.ndarray:
    """A beat in one of the STYLES, at least `seconds` long (whole bars)."""
    global rng
    rng = np.random.default_rng(seed)
    chords, drums, cutoff, swing, level = STYLES[style]
    bars = max(2, int(np.ceil(seconds / (4 * 60 / bpm))))
    return make_beat(bpm, bars, intro_bars, swing, tape_stop, chords=chords, drums=drums, keys_cutoff=cutoff,
                     keys_level=level)


def make_beat(bpm: float = 88, bars: int = 12, intro_bars: int = 1, swing: float = 0.58,
              tape_stop: bool = True, chords=None, drums: str = "full", keys_cutoff: float = 2800,
              keys_level: float = 1.0) -> np.ndarray:
    beat = 60 / bpm
    bar = 4 * beat
    total = bars * bar + 1.5
    n = int(total * SR)
    keys = np.zeros(n); bass = np.zeros(n); drum_bus = np.zeros(n)

    def place(buf, sig, t):
        i = int(t * SR)
        if i >= len(buf):
            return
        j = min(len(buf), i + len(sig))
        buf[i:j] += sig[: j - i]

    # keys + bass: one chord per bar, played with a lazy rhythm
    for b in range(bars):
        root, notes = (chords or CHORDS)[b % 4]
        for hit_beat, length, vel in ((0, 1.4, 1.0), (1.75, 0.5, 0.6), (2.5, 1.4, 0.8)):
            t0 = b * bar + hit_beat * beat
            for k, m in enumerate(notes):
                place(keys, rhodes_note(midi(m), length * beat + 0.3, vel * 0.16 * keys_level), t0 + k * 0.012)
        for hit_beat, length in ((0, 1.5), (1.75, 0.6), (2.5, 1.3)):
            nb = int((length * beat) * SR)
            tt = np.arange(nb) / SR
            sig = np.sin(2 * np.pi * midi(root) * tt) * np.minimum(1, (nb - np.arange(nb)) / (0.03 * SR))
            place(bass, sig * np.minimum(tt / 0.005, 1) * 0.42, b * bar + hit_beat * beat)

    K, Sn, H, HO = kick(), snare(), hat(), hat(True)
    for b in range(intro_bars, bars if drums != "none" else intro_bars):
        light = drums == "light"
        # classic boom bap pattern (16ths): kick 0, 7, 10 ; snare 4, 12 ; hats on 8ths
        kicks = ([0, 10] if light else [0, 7, 10]) if b % 2 == 0 else ([0, 10] if light else [0, 3, 10, 15])
        g = 0.55 if light else 1.0
        for k in kicks:
            place(drum_bus, K * g, b * bar + k * beat / 4 + (swing - 0.5) * beat / 2 * (k % 2))
        for k in (4, 12):
            place(drum_bus, Sn * (0.45 if light else 1.0), b * bar + k * beat / 4 + 0.012)  # laid-back snare
        for k in range(0, 16, 2):
            t = b * bar + k * beat / 4
            place(drum_bus, (HO if (k == 14 and b % 4 == 3) else H) * g, t)
            if not light:
                place(drum_bus, H * 0.45, t + beat / 4 + (swing - 0.5) * beat / 2)  # ghost swung 16th

    # dusty processing: keys lowpassed, intro extra-muffled ("filter sweep" into the drop)
    keys = _lp_fast(keys, keys_cutoff)
    if intro_bars:
        cut = int(intro_bars * bar * SR)
        keys[:cut] = _lp_fast(keys[:cut].copy(), 700)
    mix = 0.95 * keys + 0.9 * bass + drum_bus
    crackle = np.zeros(n)
    pops = rng.random(n) < 0.0004
    crackle[pops] = rng.standard_normal(pops.sum()) * 0.25
    crackle = _hp_fast(crackle + rng.standard_normal(n) * 0.004, 1500)
    mix += crackle
    mix = np.tanh(1.3 * mix) / np.tanh(1.3)  # tape saturation

    end = int(bars * bar * SR)
    if tape_stop:
        # slow the last beat down to a halt like a turntable being stopped
        ts = int(beat * SR)
        seg = mix[end - ts:end + ts]
        rate = np.linspace(1, 0, ts * 2) ** 1.5
        pos = np.cumsum(rate)
        pos = pos[pos < len(seg) - 1]
        stopped = np.interp(pos, np.arange(len(seg)), seg)
        stopped *= np.linspace(1, 0, len(stopped)) ** 0.5
        mix = np.concatenate([mix[:end - ts], stopped, np.zeros(int(0.3 * SR))])
    else:
        mix = mix[: end + int(0.5 * SR)]
        mix[-int(0.5 * SR):] *= np.linspace(1, 0, int(0.5 * SR))
    mix /= np.max(np.abs(mix)) + 1e-9
    return (mix * 0.89).astype(np.float32)


def save_wav(path: str, audio: np.ndarray) -> None:
    pcm = (np.clip(audio, -1, 1) * 32767).astype(np.int16)
    stereo = np.repeat(pcm[:, None], 2, axis=1)
    with wave.open(path, "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes(stereo.tobytes())
