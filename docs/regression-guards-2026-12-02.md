# Regression guards after #20 (2026-12-02)

Riven ran five of Taylor's phone recordings through `main` at `bd5173b` (PR #20) and found four problems. This branch fixes three of them and adds a guard so the fourth kind of problem gets caught next time. All tests use synthetic audio or synthetic frames. No recording of Taylor's, and nothing taken from one, is in the repo.

## What changed

### 1. Key near-tie (the campfire G major to B minor flip)

**Cause.** The key profile discounts the intro, and the intro ends at the first section cut. #20's vocal gate moved that cut from 14 s to 12 s. That moved the profile by less than 0.01, which was enough to swap G major and B minor (both r 0.66). Nothing checked a G major vs B minor pair, because the resolver only knew fifth, relative and parallel pairs. So the swap went through as RESOLVED.

**Fix** (`hearing/keyResolve.ts`, `startingKey`). The resolver now picks its starting key from evidence that does not depend on where a section cut falls:

- **Cut-free profile.** The intro discount ramps from 10 % to 25 % of the song instead of stopping at the first cut.
- **Window triads.** The best-fitting major or minor triad is read in each fixed 2 s window, starting at 0 ms, with no key prior. Each candidate key is scored on how many windows are diatonic to it, plus a bonus for windows on its own tonic chord.

The starting key is chosen like this:

- **Cut-free top two within 0.03 (a near-tie).** The triads split them if one key leads by 0.08 or more. Otherwise the cut-free profile picks, and the status is UNRESOLVED.
- **Cut-free top is clear and the cut-dependent profile agrees.** Nothing changes.
- **The two profiles disagree.** The cut-dependent top wins only if it leads by 0.03 or more and its triad fit is not behind by 0.08 or more. Otherwise the cut-free top is kept.

The fifth, relative and third checks run after this, as before.

The chart says what happened. `key_note` starts with `near-tie: … → G major on triad fit …`. `key_detail.near_tie` and `key_detail.profile_split` appear only when they apply, so the output for any other song is unchanged.

**Tests** (`scripts/key-near-tie.test.mjs`):

- A campfire-shaped fixture with chords G Am G D C G D C Bm G. A sung line on B, D and F# put the old reader on B minor for cuts at 12–13 s and on G major otherwise. It now reads G major for every first-section cut from 9 to 15 s, at three chord lengths and two sung lines.
- A dead-heat vamp (D and G) stays UNRESOLVED.
- The override rule is tested both ways.

### 2. Phone stereo reads as no voice (talk-98)

**Cause.** The chart's vocal mask needs the voice centred, with side/mid below -7 dB. A phone's two mics are decorrelated: talk-98 sat at -3.5 dB median, so every frame failed.

**Fix** (`audio/vocal.ts`). If a clip's median side/mid is above -6 dB, the chart mask skips the centre cue for the whole clip, and presence plus the ordinary 4-peak harmonic check decide. This is the fallback Riven measured (talk-98 F1 0 → 0.57, the other four clips unchanged). The first version of this PR used the mono branch's 8-peak count instead; on the real talk-98 clip only 12 % of frames reach 8 peaks (58 % reach 4), which left it at F1 0.23, so commit 019e4e6 moved it to 4. A true mono source (side below -35 dB) still needs 8. The four reference songs sit at -7.8 to -9.2 dB median, so they keep the centre cue. The live gate (`vocalCuesPass` with `LoudFollower`) is unchanged.

**Tests** (`scripts/vocal-lab.test.mjs`):

- Speech-shaped features at -3.5 dB side are heard.
- A studio-shaped mix still keeps its wide instrumental off.
- A real two-mic signal (the same voice reaching the two channels 0.6 ms apart) measures at 0 dB side and is heard.

### 3. Zero-length aligner words (mouth rulebook)

**Cause.** Whisper stamped 4 of 994 words with start equal to end, and `buildMouthTimeline` threw.

**Fix** (`hearing/mouth.ts`, `padZeroLengthWords`):

- A zero-length word gets 60 ms (`MIN_WORD_MS`), cut short at the next word's start and at the clip end. Its phonemes are spread evenly across that time.
- A word with no room at all is dropped.
- A zero-length phoneme inside a word is skipped.
- Reversed timing (end before start) still throws.

**Tests** (`scripts/mouth-timeline.test.mjs`) use the four words and times from Riven's run: `to` 2.44 s, `the` 9.18 s, `do` 120.5 s, `text` 134.04 s.

### 4. Label lock (the guard)

`scripts/label-lock.test.mjs` sends three synthetic recordings through the same offline engine as the calibration harness:

- campfire-shaped strums with a sung line;
- phone-stereo talk;
- four-chord pop with a kick.

It compares what a reader would take off the chart with the sealed copy in `scripts/fixtures/label-lock.json`: key and status, near-tie winner, tempo, section cuts and roles, chord symbols, and vocal regions, all rounded to 0.1 s. Any change fails CI with a list of what moved. If the change is intended, re-seal with `node scripts/label-lock.mjs --update` (from `app/`) and say in the PR what moved and why.

The labels are what the engine reads today, not the musical truth. On synthetic strums it reads the campfire fixture as G vs D UNRESOLVED and the C G Am F loop as A minor. The lock catches change; it does not grade correctness.

Two checks on the lock:

- On the old code, it fails on the phone-talk fixture: vocal regions go from 8 to 0, and the section role changes from verse to intro.
- It gives the same result on Node 22 (local) and Node 24 (CI).

## Checked

- `npm test`: 239 tests, 236 pass, 3 skipped (the skips are the Fox-at-the-Gate wav tests that need Riven's local files). `tsc --noEmit` is clean. ESLint shows no new warnings.
- The four reference songs (8-racer, neon-whiskers, music_track_a, music_track_b) were run through the harness on `main` and on this branch. Key, key note, tempo, chords, sections, vocal mask, vocal regions and notes are all identical.
- The real campfire, talk-98 and full-mix files are over the Drive connector's 10 MB limit, so they could not be rerun here. Ebisu should rerun Riven's `rt-analyze.mjs` / `rt-mouth.mjs` on the laptop.

## Vocal mask on the 10 ms grid (stacked PR)

**Cause.** The section and key layers read a vocal mask built on the 10 ms grid (`chartVocalMask(gridFrames)` in `score.ts`). But `vocalMask` counted its median window (7) and minimum run (6) in frames tuned on 80 ms. On the grid that meant a 70 ms median and a 60 ms minimum run, so the mask got almost no smoothing. `firstSustainedVocal` in `form.ts` had the same problem: it looked for 6 frames, so 60 ms on the grid instead of 400 ms. This is the "median run 0.2–0.3 s, phrases break into bits" in Riven's note.

**Fix.**

- `vocalMask(feats, { frameMs })` scales both counts to the frame spacing it is given.
- `chartVocalMask` measures that spacing with `frameStepMs`. Its fallback minimum run is held in time too.
- `firstSustainedVocal` now asks for a 400 ms run.

**Mask on the reference songs** (grid before → after; the 80 ms mask is unchanged):

| Song | Coverage | Runs | Median run |
|---|---|---|---|
| 8-racer | 79 → 91 % | 146 → 11 | 0.33 → 8.0 s |
| music_track_a | 61 → 73 % | 353 → 39 | 0.17 → 2.0 s |
| music_track_b | 52 → 62 % | 325 → 42 | 0.16 → 2.0 s |
| neon-whiskers | 67 → 82 % | 237 → 29 | 0.25 → 3.2 s |

**What it moves.** Section cuts move on all four reference songs. Keys and vocal regions do not.

On Fox at the Gate, the one song with section truth (`harness run.mjs --truth`, using the bar boundaries at 9.8, 29.8, 54.8, 74.8 and 99.8 s):

| | Cuts | Truth boundaries hit within 0.5 s | Within 3 s | Intro role |
|---|---|---|---|---|
| Before | 6 | 1 of 5 | 3 of 5 | "verse" |
| After | 7 | 3 of 5 (9.8, 54.8, 99.8, each within 0.02 s) | 3 of 5 | "intro" (correct: a 4-bar intro, 0–9.9 s) |

Both versions miss two boundaries by about 10 s: before, 54.8 and 74.8; after, 29.8 and 74.8. Tempo, key and vocal scores are unchanged.

So it is a units fix that leaves boundary recall within 3 s unchanged, makes the hits much tighter, and labels the intro correctly, at the cost of one more cut. The label lock was re-sealed: the campfire fixture's cut moved from 7.9 s to 20.9 s. Ebisu should judge it on his test set. Riven's phrase-merge idea should be re-measured on top of this fix.
