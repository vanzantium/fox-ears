# Coherence build log, 2026-12-01 (America/Dawson_Creek)

Built on main `19ca002`. Source: a Fox Ears tree Taylor sent on 2026-12-01 ("look it over and then use what works"). That tree is main plus five changed files and five new ones; nothing from #14-#19 was reverted. This branch keeps what held up under measurement.

All numbers are SOFT: four reference songs (8-racer, neon-whiskers, music_track_a, music_track_b) on pre-dumped frames, plus the sealed "Fox at the Gate" master for ground truth. No speech clips were available.

## Kept

1. **Chords** (`chords.ts`): each chord ends where the next begins; the dead `dur_ms >= 2000` filter is gone; `alternate` shows only when the runner-up is within 0.10 of the winner. Chord symbols and start times are identical to main on all four songs. Summed chord time went from 113-136 % of the song to 100 %, with no overlaps. `alternate` went from 100 % of chords to 4-23 %.
2. **Sections** (`form.ts`, `snapCutsToSchema`): snap to the 2-bar grid only within half a bar, and a sustained vocal no longer vetoes a novelty cut. Cuts surviving a +/-0.2 % and +/-0.5 % tempo nudge (kept within 2.5 s): 70/132 on main, 95/144 here.
3. **Vocal mask** (`audio/vocal.ts`, `vocalMask`): soft `vocalScore` with hysteresis (enter 0.5, exit 0.3) instead of the hard AND of three cues. Vocal runs drop from 27/46/51/50 to 11/29/39/42, so phrases stay in one piece. On the master's demucs vocal truth, precision is 0.94 -> 0.93 and recall 0.71 -> 0.71.
4. **Mouth rulebook** (`hearing/mouth.ts`, `scripts/mouth-timeline.mjs`, `docs/mouth-rulebook.md`, fixture): crude 7-class mouth cues from supplied word and phoneme timing, plus optional `chart.mouth` and `lyrics.words` types. Nothing populates them yet.
   Added here: overlaps and overhangs up to 150 ms are snapped instead of throwing.

## Not kept

- **Song-relative centre cue in `vocalMask`.** It set the centre threshold from the lower quartile of the song's side level. On all four songs that lands on the -9 dB clamp, so vocal coverage fell (82 -> 59 %, 70 -> 49 %, 66 -> 50 %, 55 -> 39 %). That tightens the gate, the opposite of the aim. Held until it can be tested on real speech.
- **Replaced test.** The old `snapCutsToSchema` test asserted that mid-vocal cuts are dropped. That is the behaviour being removed, so the test now asserts stability under bpm nudges and the half-bar limit.

## Unchanged

`library.ts` (storage guard), `groove.ts`, `sonofield.ts`, key, tempo, beats, melody and the headline key are byte-identical to main on all four songs. Per-section keys move with the section cuts.
