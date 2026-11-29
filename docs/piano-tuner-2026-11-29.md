# Piano tuner mode (2026-11-29)

Branch `tuner/piano-tuner`. Not merged. Asked for by Taylor on 2026-11-29: he's going to repair and tune the old piano at the hall, and later wants a glass-front LED display that shows notes, chords and sheet music while kids play.

## What changed

- **New file `app/src/lib/audio/tuner.ts`** holds an opt-in tuner path:
  - `tunerReading(buf, sampleRate, opts)` returns the note name, Hz, **cents off the nearest note**, a confidence value, and optionally cents against a stretched target.
  - `detectPitchWide(buf, sampleRate, opts)` is the wide-range pitch core underneath it.
  - Helpers: `midiToHz`, `centsBetween`, `railsbackStretchCents`, and `nsdf`.
- **`app/src/lib/audio/pitch.ts` is unchanged.** `detectPitch()` still uses 1024 samples, 80–1400 Hz and A4 = 440. The live engine (`engine.ts`) and the offline harness (`harness/offline-engine.ts`, `app/calibration/offline-engine.ts`) still call it, so every calibration number stays the same (see Checks).
- **New tests in `app/scripts/piano-tuner.test.mjs`:** 20 tests. Every key from A0 to C8 is checked at both 44.1 and 48 kHz.

### How the tuner hears a note

1. **Long window.** It reads up to 8192 samples by default (`maxN`). That's about 0.17–0.19 s, or roughly 5 periods of A0. The bottom notes need at least 3 periods.
2. **McLeod NSDF for the period.** This is the same method `detectPitch()` uses, but the search covers 26–4500 Hz. It's computed with an FFT, so the long window costs about 2.4 ms per reading on the box. Peak heights are compared after parabolic interpolation, because at C8 the period is only about 10.5 samples and a sampled peak can sit too low. Without that step, C8 read as C7.
3. **Spectrum refine.** A Blackman-windowed spectrum, zero-padded 4×, finds the exact frequency of the first partial within ±70 cents of the NSDF estimate. This matters for two reasons:
   - **High notes:** a period of about 10 samples can't give ±2 cents on its own.
   - **Stiff strings:** piano partials run sharp, which drags the plain NSDF period about **+19 cents sharp** in the bass on our synthetic stiff-string tones. The spectrum reads the note's own first partial instead.
4. **Weak bass fundamental.** If the fundamental sits more than about 20 dB below the strongest partial, the tuner uses partial 2 instead (`partial: 2` in the reading). When partial 3 is visible, it estimates the string's stiffness (inharmonicity B) from partials 2 and 3 and works back to the first partial. Without that correction, partial 2 ÷ 2 reads up to about +5 cents sharp by C4.
5. **Cents and A4.** `a4Hz` defaults to 440, and any value works (432, 442 and so on). The note shown is the nearest equal-tempered note at that A4, and `cents` is measured against it (+ means sharp).

### Stretch tuning (APPROXIMATE)

Pass `stretch: "railsback"` to get `reading.stretch = { offsetCents, targetHz, cents, label: "APPROXIMATE" }` alongside the normal equal-temperament reading.

Real pianos are tuned wider than equal temperament: the treble goes sharp and the bass goes flat, because stiff strings have sharp partials. The real curve differs from piano to piano. This is a smooth stand-in:

- Treble: `+30 × (d/39)³` cents, where d is semitones above A4. That gives +30 c at C8.
- Bass: `−25 × (|d|/48)³` cents. That gives −25 c at A0.
- Roughly: A1 −10.5, A2 −3.1, A3 to A5 within ±1, A6 +7.3, A7 +23.6.
- `stretchScale` widens or narrows the curve. Small spinets with short strings usually want more stretch; big grands want less.

Use it as a guide. Listening to octaves and beats has the final say. It's off by default.

## Accuracy (synthetic, from the tests)

Truth is the first partial of each tone. Figures are the worst |cents| error per octave across every key, at 8192 samples. Note names were correct on every key in each row's range.

| Tone | 44.1 kHz | 48 kHz |
|---|---|---|
| Pure sine, A0–C8 | ≤ 0.09 c (A0 octave), ≤ 0.01 c from C2 up | ≤ 0.15 c |
| Harmonic (1/k partials), A0–C8 | ≤ 0.17 c | ≤ 0.22 c |
| Stiff-string piano-like partials (B ≈ 3e-4 bass → 0.015 at C8), A0–C8 | ≤ 0.17 c | ≤ 0.23 c |
| Same, decaying (0.15 s) + noise | ≤ 0.40 c | ≤ 0.31 c |
| Bass, fundamental −26 dB, A0–B3 | ≤ 0.30 c | ≤ 0.49 c |
| Bass, fundamental missing, A0–B3 | ≤ 0.29 c | ≤ 0.50 c |
| Detuned −37…+41 c, every 7th key | within ±2 c of the true offset | — |
| A4 = 432 tones read with `a4Hz: 432` (48 kHz, every 5th key) | — | within ±2 c |

At **4096 samples**, A0 and A#0 still get the right note name but can be off by about 10–20 c (A0 is only 2.6 periods). From about 3 periods up, which is C1 at 44.1 kHz, readings are within ±3 c. `lowResolution: true` flags readings under 3 periods.

## Limits

- **One note at a time.** Chords and keys still go through the chroma layer (`chroma.ts`, `chromaHpcp`), which already sums energy for each of the 12 notes. If you hold a chord, the tuner reports one of its notes or nothing. The tuner is for tuning one string or unison at a time, which is how a piano gets tuned anyway.
- **Synthetic only so far.** Nothing has been tested on a real piano recording yet. The first real check is the hall piano, ideally with a tuning fork or a known-good tuner app next to it.
- **Very top with a weak fundamental.** At D#6 and above, a stiff, inharmonic tone whose fundamental is 26 dB down can give a wrong note. Treble strings normally have a strong fundamental, so this shouldn't happen on a real piano, but it isn't guarded against.
- **Window length.** The bottom octave needs the full 8192-sample buffer. The live engine's analyser buffer is 2048 samples (`FFT_SIZE` in `analyse.ts`), so a live tuner screen needs its own 8192 ring buffer, or an analyser `fftSize` of 8192 (see below).
- **Stretch is approximate.** The curve is a generic Railsback-shaped stand-in, not measured from this piano. A later version could measure the piano's own inharmonicity per note (the partial-2/3 estimate is already in the code) and build a custom stretch from it.
- **Unisons.** A string pair or trio slightly out with each other beats. The reading wobbles or averages; it doesn't separate the strings.
- **Not wired into the app UI yet.** Nothing in the live app calls `tunerReading()` today, which is deliberate so the current behaviour stays the same.

## How this feeds the glass-screen display

For the hall piano with the front cover off, a glass panel and LEDs behind it:

1. **Tuning stage:** a tuner screen calls `tunerReading()` on an 8192-sample ring buffer about 20–30 times a second and shows the note, a ± cents needle, and optionally the stretched target.
2. **Play stage, single notes:** the same reading lights the key or note name as kids play. `noteMidi` maps straight to a key index (A0 = 21 … C8 = 108), which is what an LED strip or a staff renderer needs.
3. **Play stage, chords and melody:** chords come from the existing chroma and chord path, and melody comes from successive `noteMidi` values with onsets. Together they can be written as sheet music: notes plus chord symbols, quantised to the beat the engine already tracks.
4. **Hardware:** this is plain TypeScript with no dependencies, so it runs in a browser on a tablet or a mini PC behind the glass, with a mic inside the case.

Next steps, when Taylor says go:
- a small tuner screen in the app (behind a toggle, off by default);
- a real-piano check at the hall;
- a per-note inharmonicity log of that piano, saved to the Fox Ears Drive folder as a test.

## Checks (2026-11-29)

- `npm test`: 186 tests, 183 pass, 0 fail, 3 skipped. Before (`main` at `98db92e`): 166 tests, 163 pass, 0 fail, 3 skipped. The difference is exactly the 20 new tuner tests.
- `npm run typecheck`: clean.
- `npm run lint`: 0 errors, 12 warnings, the same 12 as on `main`. The new files add none.
- Harness `calibration/run.mjs --sens 0.58 --tick-hz 60` with `FOX_REF=harness/reference-librosa-2026-11-14.json`, on the 14 songs plus Keep Moving: the output JSON is **byte-identical** before and after (sha256 `834b956d…b199`). The 14-song scores are unchanged: key 11/14, tempo STRICT 10/14, FORGIVEN 10/14 (SOFT, librosa stand-in).

Nothing here touches Signal Sieve, calls any BandLab, Cakewalk or Sonos API, or uses the sonofield feeling table.
