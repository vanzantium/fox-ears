/**
 * Pitch range from the frame pitch track (2026-12-04 calibration).
 *
 * The old range was min/max over the note layer, which is a transient
 * detector (Ebisu: onset F1 0.24, 0 % exact pitch), so one stray note set
 * each end: a MIDI-verified chord-part stem read F2-D6 against MIDI
 * D#3-A#4. This reads the frame f0 instead and only where it can be trusted:
 *
 * - voiced: pitch confidence and harmonicity over a floor, level over 10 %
 *   of the p95 level;
 * - not at the edge of the tracker's search band (80-1400 Hz): an f0 pinned
 *   to the edge says the true f0 is outside it;
 * - consistent with the chroma: the f0's pitch class has to be one of the
 *   frame's strong pitch classes, else it is a harmonic or subharmonic slip;
 * - octave slips folded: an f0 an octave (+/-1 semitone) from the median of
 *   its neighbours (+/-1.2 s) is moved back to the neighbours' octave;
 * - percentiles (p10 / p50 / p90), not min / max.
 *
 * A one-voice pitch tracker cannot measure a chord part: on chords it locks
 * to a harmonic or to the chord's virtual root, both chroma-consistent. When
 * most voiced frames carry three or more strong pitch classes the range is
 * left unmeasured and the note says why (abstain, not a wrong range).
 */
import { hzToMidi, midiToName } from "@/lib/audio/pitch";
import type { HearingFrame } from "./types";

export const RANGE_TUNING = {
  minPitchConfidence: 0.5,
  minHarmonicity: 0.1,
  quietShare: 0.1,
  /** Tracker search band (pitch.ts detectPitch) and the margin treated as its edge, semitones. */
  trackerLowHz: 80,
  trackerHighHz: 1400,
  edgeSemitones: 1,
  /** Chroma bin share of the frame max that counts as a strong pitch class. */
  strongShare: 0.5,
  /** Octave-slip neighbourhood, frames either side (80 ms frames: 1.2 s). */
  neighbourFrames: 15,
  /** Share of voiced frames with >= 3 strong pitch classes above which the part is chordal. */
  maxChordalShare: 0.5,
  minFrames: 20,
  lowPct: 0.1,
  highPct: 0.9,
} as const;

export type PitchRange = {
  range: { low: string; high: string; median: string } | null;
  note: string;
  frames: number;
  chordal_share: number;
};

function quantile(sorted: number[], p: number): number {
  if (!sorted.length) return NaN;
  const x = p * (sorted.length - 1);
  const i = Math.floor(x);
  const f = x - i;
  return (sorted[i] ?? 0) * (1 - f) + (sorted[Math.min(sorted.length - 1, i + 1)] ?? 0) * f;
}

export function pitchRange(frames: HearingFrame[], mask?: boolean[]): PitchRange {
  const T = RANGE_TUNING;
  const levels = frames.map((f) => (f.left_ear.level + f.right_ear.level) / 2);
  const sortedLv = [...levels].sort((a, b) => a - b);
  const quiet = T.quietShare * (sortedLv[Math.floor(0.95 * (sortedLv.length - 1))] ?? 0);
  const lo = hzToMidi(T.trackerLowHz) + T.edgeSemitones;
  const hi = hzToMidi(T.trackerHighHz) - T.edgeSemitones;
  const kept: Array<{ i: number; m: number }> = [];
  let voiced = 0;
  let chordal = 0;
  let edge = 0;
  let slips = 0;
  frames.forEach((f, i) => {
    if (mask && !mask[i]) return;
    const m = f.midi;
    if (m == null || !Number.isFinite(m)) return;
    if ((f.pitch_confidence ?? 0) < T.minPitchConfidence || (f.harmonicity ?? 0) < T.minHarmonicity) return;
    if ((levels[i] ?? 0) < quiet) return;
    voiced++;
    const c = f.chroma ?? [];
    const max = Math.max(0, ...c);
    const strong = c.map((v) => max > 0 && v >= T.strongShare * max);
    if (strong.filter(Boolean).length >= 3) chordal++;
    if (m < lo || m > hi) {
      edge++;
      return;
    }
    if (max > 0 && !strong[((Math.round(m) % 12) + 12) % 12]) {
      slips++;
      return;
    }
    kept.push({ i, m });
  });
  const chordalShare = voiced ? chordal / voiced : 0;
  const r2 = (x: number) => Math.round(x * 100) / 100;
  if (voiced && chordalShare > T.maxChordalShare) {
    return {
      range: null,
      frames: voiced,
      chordal_share: r2(chordalShare),
      note: `unmeasured: ${Math.round(chordalShare * 100)}% of voiced frames are chords; a one-voice pitch tracker reads a harmonic or the chord's root there, not the part's range`,
    };
  }
  if (kept.length < T.minFrames) {
    return { range: null, frames: kept.length, chordal_share: r2(chordalShare), note: `unmeasured: ${kept.length} trusted pitch frames` };
  }
  let folded = 0;
  const vals = kept.map((k, j) => {
    const near: number[] = [];
    for (let q = j; q >= 0 && (kept[q]?.i ?? 0) >= k.i - T.neighbourFrames; q--) near.push(kept[q]!.m);
    for (let q = j + 1; q < kept.length && (kept[q]?.i ?? 0) <= k.i + T.neighbourFrames; q++) near.push(kept[q]!.m);
    near.sort((a, b) => a - b);
    const med = quantile(near, 0.5);
    const d = k.m - med;
    if (Math.abs(Math.abs(d) - 12) < 1) {
      folded++;
      return k.m - 12 * Math.sign(d);
    }
    return k.m;
  });
  vals.sort((a, b) => a - b);
  const name = (x: number) => midiToName(Math.round(x));
  return {
    range: { low: name(quantile(vals, T.lowPct)), high: name(quantile(vals, T.highPct)), median: name(quantile(vals, 0.5)) },
    frames: kept.length,
    chordal_share: r2(chordalShare),
    note:
      `p10-p90 of ${kept.length} trusted pitch frames` +
      ` (dropped ${edge} at the tracker's edge, ${slips} off the chroma; folded ${folded} octave slips)`,
  };
}
