# driftcut 🏎️💨

AI auto-editor for **1/10 scale RC drift footage**. Point it at a folder of clips, tell it what you want in plain English, get a finished edit.

```bash
driftcut edit ./clips -p "15s hype TikTok, slow-mo on the best drift, title 'SUNDAY SESH', @mycrew" -m song.mp3
```

## What it does

1. **Finds the action** – every clip is scanned for motion (car sliding through frame, follow-cam, smoke) and engine/tyre sound, and gets an action score over time. Dead time (setting the car down, walking, dark frames) gets skipped.
2. **Splits montages** – clips that are already edited montages are cut back into their individual shots, so no highlight straddles an old cut.
3. **Reads the music** – detects tempo and beat grid of your soundtrack.
4. **Plans the edit from your prompt** – Claude (if you have an API key) acts as the editor: picks shots, order, slow-mo, effects, colour grade, aspect ratio and text. With no key, a built-in rule-based editor does it.
5. **Cuts on the beat** – every cut is snapped onto a beat of the song.
6. **Renders** with ffmpeg: crop to 16:9 / 9:16 / 1:1 / 4:5, colour grade, flash / punch-in / shake effects, title and outro text, music mixed over the engine sound.

The plan is saved as JSON next to the video, so you can tweak any shot by hand and re-render.

## One-command house-style edit (`driftcut auto`)

```bash
driftcut auto https://drive.google.com/file/d/AAA/view https://drive.google.com/file/d/BBB/view -o reel.mp4
driftcut auto ./clips -o reel.mp4 --duration 25 --also 4:5     # also render a 4:5 feed version
```

What it does, start to finish:

1. **Downloads** Google Drive file links (must be shared as "Anyone with the link").
2. **Cuts every clip into beat-length candidate shots** and **vets each one**: Claude looks at a frame strip of
   every shot and rejects crashes, cars touching, spins, wall hits, people/feet in frame, blocked views and empty
   frames; it scores how close and how smooth each drift is, names the part of the track, and says if a slight
   top crop removes feet. Labels are saved to `reel.labels.json`; edit them and re-run with `--labels` to override.
3. **Plans in house style**: only vetted shots; never the same track section twice in a row; never the same moment
   twice, nor two back-to-back shots from the same continuous moment; strong opener; strong and weaker shots
   alternated; slow-mo (real 60fps frames) on the closest passes, capped at ~40% of shots; best pass last in
   slow-mo; every shot a whole number of beats (88 BPM). If clean footage is short it makes a tighter edit
   rather than padding with bad shots.
4. **Renders**: natural colour, iPhone HDR tone-mapped, vertical 1080x1920, **muted** (add music in Instagram).
   `--sound` keeps engine sound.
5. **Self-checks**: Claude reviews a frame sheet of the finished video, swaps out or crops any bad shot, and
   re-renders (up to 2 rounds). The sheet is saved as `reel.review.jpg`.

Without an Anthropic API key, steps 2 and 5 fall back to offline checks (colour-based track sections, motion-based
closeness) which **cannot** see crashes or people, so check `reel.review.jpg` yourself, or label shots by hand
(`--strips shots/` writes a strip per candidate to help).

## Install

Needs Python 3.10+ and [ffmpeg](https://ffmpeg.org/download.html) (`brew install ffmpeg` / `winget install ffmpeg` / `apt install ffmpeg`).

```bash
pip install -e .
export ANTHROPIC_API_KEY=sk-ant-...   # optional – enables the Claude editor
```

## Usage

```bash
# full auto edit
driftcut edit ./clips -p "30 second cinematic YouTube edit, slow and smooth" -m track.mp3 -o edit.mp4

# start the song at the drop (42s in)
driftcut edit ./clips -p "hype reel" -m track.mp3 --music-start 42

# see what it thinks your best moments are
driftcut analyze ./clips

# tweak edit.plan.json (shot times, speed, effects, grade, title...) then
driftcut render edit.plan.json
```

### Things you can say in the prompt

| Want | Say |
|---|---|
| Vertical for TikTok / Reels / Shorts | "tiktok", "reel", "vertical" |
| Length | "15 seconds", "1 min" |
| Pace | "hype", "fast", "aggressive" vs "chill", "cinematic", "smooth" |
| Slow motion | "slow-mo on the best drift", "slow-mo ending" |
| Look | "cinematic", "gritty / boom bap", "neon / night", "black and white", "vintage / VHS", "natural" |
| Text | `title "SUNDAY SESH"`, `@yourhandle` for the outro |
| Order | "chronological" (default is hook → build-up → best shot last) |

With Claude enabled you can be much more specific, e.g. *"start with the tandem from the montage, only use the blue car, end on the wall tap in slow-mo"*.

### Options

| Flag | |
|---|---|
| `-m/--music` | soundtrack file |
| `--music-start` | seconds into the song to start |
| `--aspect` | force `16:9`, `9:16`, `1:1`, `4:5` |
| `--fps` | output fps (default 60 if all clips are 50fps+, else 30) |
| `--smooth-slowmo` | motion-interpolated slow-mo (much slower to render; best when you didn't film at high fps) |
| `--no-ai` | use the built-in editor even if an API key is set |
| `--plan-only` | just write the plan JSON |

### Plan JSON

```json
{
  "aspect": "9:16", "grade": "punchy", "title": "SUNDAY SESH", "outro_text": "@mycrew",
  "music_volume": 0.9, "original_audio_volume": 0.25, "beat_sync": true,
  "segments": [
    {"clip": "c01", "start": 6.2, "end": 7.14, "speed": 1.0, "effect": "none"},
    {"clip": "c03", "start": 12.0, "end": 13.9, "speed": 0.5, "effect": "zoom_punch"}
  ],
  "sources": {"c01": "clips/run1.mp4", "c03": "clips/tandem.mov"}
}
```

Effects: `none`, `flash`, `zoom_punch`, `shake`. Add `"trim_top": 0.2` to a shot to crop spectators' feet off the top edge, or `"zoom": 2, "focus": [0.7, 0.4]` to punch in on a far-away car (4K footage stays full-HD sharp up to 2x). Grades: `none`, `punchy`, `gritty`, `cinematic`, `neon_night`, `black_white`, `vintage`.

## Seamless Instagram loops

Reels replay automatically - a loop that never looks like it ends gets watched again.

```bash
driftcut loop edit.mp4 -o edit_loop.mp4 --bpm 88     # turn any finished video into a seamless loop
driftcut auto ./clips -o reel.mp4 --loop --loop-bpm 88   # or do it as part of an edit
```

It compares frames near the start and end, picks the pair that look most alike (car in the same place,
same framing, same brightness - edge-based, so a small far-away car still counts), trims to them and dissolves
the last 0.4s into the first 0.4s, so the final frame *is* the opening frame. With `--bpm` the loop is made a
whole number of bars with an invisible speed change (max 6%), so music added in Instagram stays on beat every
time it restarts. A `*.seam.jpg` shows the last 3 frames next to the first 3 so you can check the join.

Tip: a single continuous lap is the perfect loop - it ends where it starts.

## Original music

No track? `driftcut beat -o beat.wav --bpm 88 --bars 11` makes an original, royalty-free boom bap beat
(dusty keys, swung drums, vinyl crackle, muffled 1-bar intro then the drop, tape-stop ending). 11 bars at 88 BPM = 30s,
so use it with `-m beat.wav` and every cut lands on the beat.

## iPhone HDR

iPhone clips are usually HDR (HLG). driftcut detects this and tone-maps them to normal SDR colours, which
otherwise look washed out or dark once uploaded. Use the original files: iCloud **Shared Albums** only keep a 360p copy, so share through Google Drive or "Copy iCloud Link" instead.

## Tips for drift footage

- Film at 60fps (or 120) if you can – slow-mo looks far better than interpolated.
- Keep engine sound on; it helps the analyser find the action.
- Lots of short clips beat one long one – but long ones work, dead time is cut automatically.
