# Groove layer log — 2026-11-29

**Branch:** `groove-layer` (from main `50423fa`, piano tuner PR #13 merged).
Merged into main after review (Taylor approved on 2026-12-01, t102u).

## What it is

Step 1 of
[`docs/Fox-Ears-groove-layer-research-2026-11-29.md`](Fox-Ears-groove-layer-research-2026-11-29.md)
(the research doc itself lives in the Fox Ears Drive folder, not in the
repo). The older media did not store a description of a song. They stored
a picture of the air's motion: a groove, a film track, a stretch of tape.
Fox Ears already measures a good deal of that picture, then mostly hands
an assistant the labels. The groove layer seals a compact trace of the
shape as well — envelope, pitch contour, chroma over time, bass chroma,
flux/onset, the four bands, left/right lean — so a later listen can be
replayed in a heard sense, not only read as a chart.

**Status: EXPERIMENTAL, UNCALIBRATED on real songs. Everything here is
SOFT.** Additive only: it reads the 10 ms grid frames and the beat grid
the chart already has, and writes one new field, `chart.groove`. It
never feeds back into key, tempo, chords or sections. Labels sit on top
of the groove, not instead of it.

## What it gives

- `app/src/lib/hearing/groove.ts` — `analyseGroove(frames, beats)` seals
  the reading; `grooveDigestLines(chart)` renders the digest block.
- **Points** — one per 40 ms hop (research: 20–50 ms), each with energy,
  pitch (confidence-weighted mean, same 0.22 gate as segmentNotes),
  pitch confidence, flux, onset, centroid, left/right lean, the four
  bands, and chroma + bass chroma as quantised 0–9 digit strings (like
  sonar's ssm rows), not raw float arrays.
- **Ribbons** — energy, brightness, pitch, chroma, one character per
  step, down-sampled to at most 240 characters so the digest stays
  scannable. Energy/brightness keep the loudest char per bucket (attacks
  survive); pitch/chroma keep the bucket's middle char. The full trace
  lives in `points`.
- **Bars** — per-bar means on the same bar grid sonar uses
  (`sonarUnits` / `barsFromUnits` / `downbeatPhase`, reused, not
  re-implemented), so the groove table and the bar brief agree.
- **Digest** — a GROOVE block after SONAR, and the instruction line now
  says "Read GROOVE and SKELETON together — the trace and the labels".
- **App** — a Groove tab in MapPanel (`GrooveView.tsx`): ribbons and the
  bar table as text. No canvas; the research asked for a simple view.
- **Tests** — `app/scripts/groove-layer.test.mjs`, 4 tests on synthetic
  frames: the trace follows a planted shape (C4→G4, quiet→loud, C→G),
  null when too short, silence still seals, digest block + instruction,
  buildChart wiring + determinism.

## Decisions the research left open

- **Hop 40 ms, fixed** — inside the research's 20–50 ms; the "one point
  per beat once tempo is locked" alternative was not taken, because the
  trace should keep sub-beat shape. Very long songs widen the hop so the
  trace stays under 6000 points.
- **Bars reuse sonar's machinery** rather than computing their own, so
  there is one bar definition in the codebase.
- **Brightness ribbon is absolute** (centroid log-scaled 100–8000 Hz),
  like energy is relative to the song max. On the form etude it saturates
  near 9 throughout — a sawtooth pad and hats sit high. If it stays flat
  on real songs, rescale it relative to the song's own centroid range.
- **No beat-locked hop, no cochlea bank, no pre-emphasis, no piano
  roll** — those are research steps 2 and 3, not this build.

## Verification (2026-11-29)

- Baseline on main `50423fa`: **186 tests, 183 pass, 0 fail, 3 skipped**
  (the piano-tuner baseline, now on main). After the build: **190 tests,
  187 pass, 0 fail, 3 skipped** — the 4 new groove tests, no regressions.
  Typecheck clean.
- **Form etude** (synthetic, known form, 100 BPM G major, 126.9 s):
  harness summaries main vs groove are **byte-identical** — key G major
  (0.96), tempo 100 BPM, 38 chords, 8 sections with identical
  boundaries, same tuning/vocal/objects/conflicts. Digests identical
  apart from the GROOVE block and the two instruction lines. The groove
  itself seals on real audio: 3172 points, 52 bars, hop 40 ms.
- The answer-key scorer was not run (mir_eval is not installed here);
  the harness-summary byte-check covers the same labels.
- The 14 test songs + Keep Moving were **not** re-run (Taylor's audio
  stays in Drive; the etude is the known song this build was checked
  against). Re-running those before a merge is still the P4 bar.

## Caveats

- The brightness ribbon saturates on the etude (see above) — watch it on
  a real song before trusting it.
- The pitch ribbon is sparse on songs with intermittent melody; that is
  the data, not a bug — `.` means unvoiced at that step.
- `npm ci` fails on this checkout: package.json and package-lock.json
  are out of sync (ajv 6 vs 8). Tests were run with
  `npm install --no-save jiti typescript` instead; package.json and the
  lockfile are untouched, node_modules is gitignored. The lockfile drift
  predates this branch and is worth fixing separately.

## Review fix, 2026-12-01 (Grok Bot, with Taylor's go-ahead t102u)

Re-run on four real flat-key songs (8-racer, neon-whiskers, music_track_a, music_track_b), as the log above predicted: the brightness ribbon was pinned at 8–9 on all four (about 85% of characters were 9). Two changes, both inside the ribbon only:

- brightness is now scaled to the song's own centroid range (5th–95th percentile of log centroid; falls back to the absolute scale when the range is too narrow);
- brightness is down-sampled by bucket mean instead of bucket max.

`points[].centroid_hz` and `bars[].brightness_hz` are still real Hz. Key, tempo, chords and sections are byte-identical to main on those four songs. Other known limits: the pitch and chroma ribbons are noisy on dense mixes, and the full trace adds roughly 0.8–1.2 MB of JSON per 2–3 minute song (about half again the size of the rest of the map), which matters for the localStorage library (`fox-ears-maps-v1`).
