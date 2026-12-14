/**
 * Tempo and pitch-range guards (2026-12-04, second calibration round).
 * Synthetic onsets and frames only: no recording, no MIDI, no notes of
 * Taylor's songs.
 *
 *  1. A ballad's 8th-note hats read as the beat (144 for 72). Fixed by an
 *     accent test that only acts when the chords change every 2-4 beats of
 *     the slower level; a kick-and-hat loop with no harmony keeps the faster
 *     level (the existing half-time-trap fixture).
 *  2. A sustained part that re-attacks once per bar had no tempo at all.
 *     The bar period is read, and the beat inferred at low confidence, only
 *     when the harmony changes on the same period.
 *  3. The range was min/max of the note layer (F2-D6 for a part inside
 *     D#3-A#4). It now reads trusted frame pitch, percentiles, and leaves a
 *     chord part unmeasured.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@/": resolve(root, "src") + "/" } });
const T = await jiti.import(resolve(root, "src/lib/hearing/tempo.ts"));
const { pitchRange } = await jiti.import(resolve(root, "src/lib/hearing/pitchRange.ts"));

/** 8th-note pattern at `bpm` (the beat): beats carry `beatW`, the "ands" carry `offW`. */
function eighths(bpm, bars, beatW, offW) {
  const beat = 60000 / bpm;
  const out = [];
  for (let i = 0; i < bars * 4; i++) {
    out.push({ t_ms: 500 + i * beat, w: beatW });
    out.push({ t_ms: 500 + i * beat + beat / 2, w: offW });
  }
  return out;
}

test("tempo: 8th-note hats under a 72 BPM ballad read 72 when the chords change once a bar", () => {
  const on = eighths(72, 24, 1, 0.6);
  const withHarmony = T.estimateTempoSubgrid(on, { harmonyPeriodMs: 4 * (60000 / 72) });
  assert.ok(Math.abs((withHarmony?.bpm ?? 0) - 72) <= 1, `got ${withHarmony?.bpm}: ${withHarmony?.note}`);
  assert.match(withHarmony.note, /accent test/);
});

test("tempo: the accent test needs the harmony; a drum loop keeps the faster level", () => {
  const on = eighths(72, 24, 1, 0.6);
  const plain = T.estimateTempoSubgrid(on);
  const harmonyOff = T.estimateTempoSubgrid(on, { harmonyPeriodMs: 1.5 * (60000 / 72) });
  assert.equal(plain?.bpm, harmonyOff?.bpm, "a harmonic period that is not 2-4 slow beats changes nothing");
  assert.doesNotMatch(plain.note, /accent test/);
});

test("tempo: a backbeat keeps 120 even when the chords change every two slow beats", () => {
  // Kick on 1 and 3, snare on 2 and 4 as loud as the kick, 8th hats between.
  const beat = 500;
  const on = [];
  for (let i = 0; i < 96; i++) {
    on.push({ t_ms: 300 + i * beat, w: 1 });
    on.push({ t_ms: 300 + i * beat + beat / 2, w: 0.35 });
  }
  const est = T.estimateTempoSubgrid(on, { harmonyPeriodMs: 2000 });
  assert.ok(Math.abs((est?.bpm ?? 0) - 120) <= 1, `got ${est?.bpm}: ${est?.note}`);
});

test("tempo: a clean 120 with 8ths at 0.69 of the beat weight keeps 120 when the chords change every two bars", () => {
  // 8th notes at 120: beats weight 1, "ands" 0.69; chords every 8 beats of 120 (4 of 60).
  const on = eighths(120, 48, 1, 0.69);
  const est = T.estimateTempoSubgrid(on, { harmonyPeriodMs: 8 * 500 });
  assert.ok(Math.abs((est?.bpm ?? 0) - 120) <= 1, `got ${est?.bpm}: ${est?.note}`);
});

test("tempo: the off-beat gate is scaled by the prior for moves far below its centre", () => {
  assert.ok(Math.abs(T.offbeatGate(72, 144) - 0.69) < 0.02, `72/144 gate ${T.offbeatGate(72, 144)}`);
  assert.ok(T.offbeatGate(60, 120) < 0.55, `60/120 gate ${T.offbeatGate(60, 120)}`);
  assert.ok(T.offbeatGate(110, 220) <= T.OCTAVE_CHECK.maxOffbeatRatio);
});

test("tempo: a slow ballad with clearly light 8ths still halves to its beat near the slow edge", () => {
  const on = eighths(64, 24, 1, 0.35);
  const est = T.estimateTempoSubgrid(on, { harmonyPeriodMs: 4 * (60000 / 64) });
  assert.ok(Math.abs((est?.bpm ?? 0) - 64) <= 1, `got ${est?.bpm}: ${est?.note}`);
});

test("tempo: one re-attack per bar gives a low-confidence beat from the bar rate, with the meter assumption in the note", () => {
  const bar = (4 * 60000) / 70;
  const on = [];
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < 50; i++) {
    on.push({ t_ms: 1000 + i * bar + (rnd() - 0.5) * 60, w: 1 });
    on.push({ t_ms: 1000 + i * bar + 300 + rnd() * (bar - 600), w: 0.3 * rnd() }); // stray movement inside the bar
  }
  on.sort((a, b) => a.t_ms - b.t_ms);
  assert.equal(T.estimateTempoSubgrid(on)?.bpm ?? null, null, "no beat-level pulse");
  const r = T.tempoFromBarRate(on);
  assert.ok(r, "bar period found");
  assert.ok(Math.abs(r.tempo.bpm - 70) <= 1.5, `got ${r.tempo.bpm}`);
  assert.ok(r.tempo.confidence <= 0.25);
  assert.match(r.tempo.note, /assuming 4 beats per bar/);
});

test("tempo: the bar-rate period must be confirmed by the harmony (periodCombNear)", () => {
  const hop = 80;
  const barFrames = Math.round(((4 * 60000) / 70) / hop);
  const changesPerBar = Array.from({ length: 60 * barFrames }, (_, i) => (i % barFrames === 0 ? 1 : 0));
  const offPeriod = Array.from({ length: 60 * barFrames }, (_, i) => (i % 26 === 0 ? 1 : 0));
  const bar = barFrames * hop;
  assert.ok(T.periodCombNear(changesPerBar, hop, bar, T.BAR_RATE.harmonyTol) >= T.BAR_RATE.harmonyMinComb);
  assert.ok(T.periodCombNear(offPeriod, hop, bar, T.BAR_RATE.harmonyTol) < T.BAR_RATE.harmonyMinComb);
});

const hz = (m) => 440 * 2 ** ((m - 69) / 12);
function frame(t, midi, pcs, conf = 0.8) {
  const chroma = Array(12).fill(0.05);
  for (const p of pcs) chroma[p] = 1;
  return {
    t_ms: t * 80,
    left_ear: { level: 0.3, bands: {}, onset: 0 },
    right_ear: { level: 0.3, bands: {}, onset: 0 },
    pitch_hz: midi == null ? null : hz(midi),
    midi,
    pitch_confidence: midi == null ? 0 : conf,
    harmonicity: 0.3,
    chroma,
  };
}

test("range: a single line reads its p10-p90, ignoring octave slips, tracker-edge frames and off-chroma slips", () => {
  const frames = [];
  for (let i = 0; i < 400; i++) {
    const m = 55 + (i % 13); // G3..G4 line
    frames.push(frame(i, m, [m % 12]));
  }
  for (let i = 0; i < 400; i += 25) frames[i] = frame(i, frames[i].midi + 12, [frames[i].midi % 12]); // octave slips
  for (let i = 3; i < 400; i += 40) frames[i] = frame(i, 39.6, [4]); // pinned to the 80 Hz edge
  for (let i = 7; i < 400; i += 33) frames[i] = frame(i, frames[i].midi + 19, [frames[i].midi % 12]); // 3rd harmonic, off the chroma
  const r = pitchRange(frames);
  assert.ok(r.range, r.note);
  const toMidi = (n) => {
    const m = /^([A-G]#?)(-?\d)$/.exec(n);
    return ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"].indexOf(m[1]) + 12 * (Number(m[2]) + 1);
  };
  assert.ok(toMidi(r.range.low) >= 55 && toMidi(r.range.low) <= 57, `low ${r.range.low}`);
  assert.ok(toMidi(r.range.high) >= 65 && toMidi(r.range.high) <= 67, `high ${r.range.high}`);
});

test("range: a chord part is left unmeasured with the reason, not given a wrong range", () => {
  const frames = [];
  for (let i = 0; i < 300; i++) frames.push(frame(i, 82, [10, 2, 5])); // tracker on a harmonic of a Bb triad
  const r = pitchRange(frames);
  assert.equal(r.range, null);
  assert.match(r.note, /chords/);
});
