"""House styles. The 'house' preset is the style worked out on the first real edits:
natural colour, vertical, ~28s, cuts on an 88 BPM grid, muted for music to be added later,
slow-mo on the closest passes, clean runs only, never the same track section twice in a row."""

PRESETS = {
    "house": {
        "aspect": "9:16", "grade": "clean", "duration": 28.0, "bpm": 88.0, "mute": True,
        "slowmo": True, "fps": 30, "loop": True,
    },
    "house-sound": {  # same, but keep the engine sound
        "aspect": "9:16", "grade": "clean", "duration": 28.0, "bpm": 88.0, "mute": False,
        "slowmo": True, "fps": 30, "loop": True,
    },
}
