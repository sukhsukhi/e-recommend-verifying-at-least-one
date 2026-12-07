# driftcut - working notes

AI video editor for the owner's 1/10 scale RC drift footage (Python + ffmpeg). See README.md for usage.

## Owner's standing preferences (Instagram edits)
- Any link sent without other instructions = an **Instagram Reel** edit (9:16). YouTube only when the owner says so.
- Natural / bright "clean" colour. Never dark or gritty.
- **Muted** - the owner adds music in Instagram (likes boom bap / Griselda; cut rhythm 88 BPM).
- Only clean runs: no crashes, contact, spins, people/feet, blocked views. Check frame by frame.
- Slow-mo: ONE short moment (~2-3s) on the single best close pass, max ~15% of the video. Owner finds more
  than that too much. Everything else at real speed (far/empty stretches may be sped up).
- Show the **whole track**: every zone of the lap, never the same zone (or the same continuous moment) twice in a row.
  Approach -> lens swing -> exit of the same corner counts as ONE zone.
- Prefer a **single continuous full lap** (with follow-zoom on far parts) when one clip covers a whole lap.
- Seamless **loop** by default (`driftcut loop`, `--loop`).
- Roughly 20-30s; never pad with weak shots.
