# Headless hearing-map export (2026-12-04)

`app/scripts/export-hearing-map.mjs` produces the same two files the app's map
panel downloads ("download JSON", "download digest") without a browser, so a
batch of songs, or CI, can feed anything that consumes `hearing-map.json`.

```bash
cd app && npm ci
node scripts/export-hearing-map.mjs path/to/song.m4a --out /somewhere/outside/the/repo
# -> <slug>.hearing-map.json  (JSON.stringify(slimMap(map), null, 2), as MapPanel.downloadJson)
# -> <slug>.hearing-map.digest.txt  (digestMap(map), as MapPanel.downloadDigest)
```

Options: `--sens 0.58` (the app's default sensitivity), `--name "File Name.m4a"` (the
title the app would use: `File.name`, extension included), `--no-check`.

Path: ffmpeg decode (44.1 kHz stereo float) -> `harness/offline-engine.ts` `hearPcm`
(offline replica of `AudioEngine.snapshot()` feeding the real `HearingSampler`)
-> `assembleMap` -> `plannedPass` / `fileEncounter` / `next.listen` (the jukebox,
on a fresh in-memory profile, so always "first listen") -> `slimMap`.

Not identical to a browser export:

- Decode and clock: ffmpeg at a fixed 44.1 kHz, not the browser decoder and
  `AudioContext` rate (often 48 kHz). The analyser is a replica (see
  `harness/README.md`); confirm headline numbers with one browser pass.
- No lyrics lookup (`lookupPublishedLyrics` is a server call) and no speech
  words, so `chart.lyrics.source` is `"none"`.
- No painting (the export strips it anyway).
- `captured_at` is the time of the run. Everything else is deterministic: two runs
  of one file differ only there.

Checks the script runs: required top-level keys, no `painting_png`, `digestMap`
runs on the re-parsed JSON and matches. Keep audio and exports out of the repo.
`scripts/export-hearing-map.test.mjs` runs it on a synthetic clip.
