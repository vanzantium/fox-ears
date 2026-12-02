/**
 * GROOVE LAYER (2026-11-29) — the song kept as a picture of the sound.
 *
 * The older media did not store a description of a song. They stored a
 * picture of the air's motion: a groove, a film track, a stretch of tape.
 * Fox Ears already measures a good deal of that picture, then mostly hands
 * an assistant the labels: key, chords, sections, a lead sheet. This layer
 * seals a compact trace of the shape as well — envelope, pitch contour,
 * chroma over time, bass chroma, flux/onset, the four bands, left/right
 * lean — so a later listen can be replayed in a heard sense, not only read
 * as a chart.
 *
 * STATUS: EXPERIMENTAL, UNCALIBRATED on real songs. Everything here is
 * SOFT. It is an ADDITIVE layer: it reads the same 10 ms grid frames and
 * beat grid the chart already has, and it never changes key, tempo, chords
 * or sections. Labels sit on top of the groove, not instead of it.
 *
 * Design (see docs/Fox-Ears-groove-layer-research-2026-11-29.md, step 1):
 *  - hop 40 ms (inside the research's 20–50 ms), widened only so very long
 *    songs stay under maxPoints points;
 *  - chroma and bass chroma stored per point as quantised 0–9 digit strings
 *    (like sonar's ssm rows), not raw float arrays, so the trace stays compact;
 *  - bars reuse sonar's bar machinery (sonarUnits / barsFromUnits /
 *    downbeatPhase) so groove bars and sonar bars are the same bars;
 *  - ribbons are the scannable view of the points, down-sampled to at most
 *    maxRibbonChars characters; the full trace lives in `points`.
 */
import type { HearingFrame, SongChart } from "./types";
import { barsFromUnits, downbeatPhase, sonarUnits } from "./sonar";
import { PC_NAMES } from "./sonofield";

export const GROOVE_CAVEAT =
  "EXPERIMENTAL, uncalibrated on real songs. A compact trace of the heard shape; never edits key, tempo, chords or sections. Labels sit on top of the groove, not instead of it.";

/**
 * Version of the groove algorithm: bump whenever analyseGroove would produce
 * different points, ribbons or bars for the same frames (hop, gates, scaling,
 * bar grid). The device library stamps it on a map when it drops the points,
 * and refuses to substitute a rebuild made by a different version. A test pins
 * a fixture digest so a silent change fails loudly.
 */
export const GROOVE_ALGORITHM_VERSION = "groove-1.1+brightness-rel-2026-12-01";

/** Cheap sync fingerprint (two FNV-1a 32-bit lanes) of a point list. Not cryptographic. */
export function groovePointsDigest(points: ReadonlyArray<unknown>): string {
  const str = JSON.stringify(points);
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x9747b28c;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}:${points.length}`;
}

/**
 * How a dropped groove can be rebuilt, recorded at the moment the library
 * verified that a rebuild reproduces the sealed points exactly.
 */
export type GrooveReconstruction = {
  algorithm_version: string;
  /** What the rebuild reads: stored frames and chart.beats through the chart's tuned 10 ms grid. */
  source: "frames+chart.beats via chartGrid";
  n_points: number;
  points_digest: string;
  verified_at: string;
};

export type GroovePointsStatus =
  | "present"
  | "rebuilt-verified"
  | "unavailable-no-frames"
  | "unavailable-rebuild-failed"
  | "unavailable-algorithm-changed"
  | "unavailable-digest-mismatch";

export const GROOVE_TUNING = {
  /** Hop between groove points, ms (research: 20–50 ms). */
  hopMs: 40,
  /** Fewer frames than this: too short to seal a trace. */
  minFrames: 50,
  /** Long songs widen the hop so the trace stays under this many points. */
  maxPoints: 6000,
  /** Ribbons are down-sampled to at most this many characters for the digest. */
  maxRibbonChars: 240,
  /** Per-bar rows printed in the digest. */
  maxDigestBars: 48,
  /** Pitch gate, same as segmentNotes in score.ts. */
  pitchConfGate: 0.22,
} as const;

/** One sealed point of the heard shape. Chroma/bass are 12-digit 0–9 strings. */
export type GroovePoint = {
  t_ms: number;
  /** Mean ear level. */
  energy: number;
  /** Confidence-weighted mean voiced MIDI, null when nothing voiced. */
  pitch_midi: number | null;
  /** Mean pitch confidence of the voiced frames in the bucket (0 if none). */
  pitch_conf: number;
  flux: number;
  onset: number;
  centroid_hz: number;
  /** Mean left-minus-right level. */
  lean: number;
  band_500: number;
  band_1000: number;
  band_2000: number;
  band_4000: number;
  chroma: string;
  bass: string;
};

export type GrooveBar = {
  index: number;
  t_start_ms: number;
  t_end_ms: number;
  energy: number;
  brightness_hz: number;
  /** Confidence-weighted mean voiced MIDI in the bar, null when unvoiced. */
  pitch_midi: number | null;
  /** Dominant pitch class over the bar, null when silent. */
  chroma_top: string | null;
};

export type GrooveReading = {
  label: "SOFT";
  /** Experimental and uncalibrated on real songs; never feeds labels. */
  status: "experimental-uncalibrated";
  /** Plain-language warning for anyone reading the chart JSON. */
  caveat: string;
  method: string;
  hop_ms: number;
  n_points: number;
  duration_ms: number;
  /** Voiced pitch range the pitch ribbon digits span (null when never voiced). */
  pitch_range: { low: number; high: number } | null;
  points: GroovePoint[];
  /**
   * True when this reading was stored without `points` (the device library
   * drops them to stay small). `restoreGroovePoints` rebuilds them from
   * frames and beats on load.
   */
  points_omitted?: boolean;
  /** Set by the device library when it dropped the points: proof a rebuild matches. */
  reconstruction?: GrooveReconstruction;
  /** What happened to the points on the last reopen (device library only). */
  points_status?: GroovePointsStatus;
  /** Scannable ribbons, one character per ribbon step (see ribbon_step_ms). */
  ribbons: { energy: string; brightness: string; pitch: string; chroma: string };
  ribbon_step_ms: number;
  bars: GrooveBar[];
};

/** L2-normalise a 12-vector and quantise each bin to a 0–9 digit. */
export function quantise12(v: number[]): string {
  const norm = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
  let out = "";
  for (let p = 0; p < 12; p++) {
    const x = Math.max(0, (v[p] ?? 0) / norm);
    out += String(Math.min(9, Math.floor(x * 9.999)));
  }
  return out;
}

/** Dominant pitch class of a quantised 12-digit string, or null when silent. */
export function topPitchClass(digits: string): string | null {
  let best = -1;
  let bi = -1;
  for (let p = 0; p < 12; p++) {
    const d = digits.charCodeAt(p) - 48;
    if (d > best) {
      best = d;
      bi = p;
    }
  }
  return best > 0 ? PC_NAMES[bi]! : null;
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/**
 * Down-sample a ribbon string to at most `max` characters. Energy keeps the
 * loudest char in each bucket (attacks survive); brightness keeps the bucket's
 * mean (max-pooling a skewed centroid pinned it near 9); pitch and chroma keep
 * the bucket's middle char.
 */
export function downsampleRibbon(s: string, max: number, keep: "max" | "middle" | "mean"): string {
  if (s.length <= max) return s;
  const step = Math.ceil(s.length / max);
  let out = "";
  for (let i = 0; i < s.length; i += step) {
    const bucket = s.slice(i, i + step);
    if (keep === "max") {
      let m = "0";
      for (const c of bucket) if (c > m) m = c;
      out += m;
    } else if (keep === "mean") {
      let sum = 0;
      for (const c of bucket) sum += Number(c) || 0;
      out += String(Math.min(9, Math.round(sum / Math.max(1, bucket.length))));
    } else {
      out += bucket[Math.floor(bucket.length / 2)] ?? "0";
    }
  }
  return out;
}

/** One groove point per hop bucket of grid frames. */
export function groovePoints(frames: HearingFrame[], hopMs: number): GroovePoint[] {
  const points: GroovePoint[] = [];
  let i = 0;
  const n = frames.length;
  for (let t0 = 0; t0 <= (frames[n - 1]?.t_ms ?? 0); t0 += hopMs) {
    const t1 = t0 + hopMs;
    while (i < n && (frames[i]?.t_ms ?? 0) < t0) i++;
    let e = 0;
    let fl = 0;
    let on = 0;
    let ce = 0;
    let lean = 0;
    const band = [0, 0, 0, 0];
    const ch = new Array<number>(12).fill(0);
    const bs = new Array<number>(12).fill(0);
    let m = 0;
    let voiced = 0;
    let pitchW = 0;
    let pitchSum = 0;
    let confSum = 0;
    let k = i;
    for (; k < n && (frames[k]?.t_ms ?? 0) < t1; k++) {
      const f = frames[k]!;
      m++;
      const level = ((f.left_ear?.level ?? 0) + (f.right_ear?.level ?? 0)) * 0.5;
      e += level;
      fl += f.flux ?? 0;
      on += Math.max(f.left_ear?.onset ?? 0, f.right_ear?.onset ?? 0);
      ce += f.centroid_hz ?? 0;
      lean += f.binaural_measurement?.level_delta_L_minus_R ?? 0;
      const b = f.left_ear?.bands;
      const br = f.right_ear?.bands;
      if (b && br) {
        band[0] += ((b[500] ?? 0) + (br[500] ?? 0)) * 0.5;
        band[1] += ((b[1000] ?? 0) + (br[1000] ?? 0)) * 0.5;
        band[2] += ((b[2000] ?? 0) + (br[2000] ?? 0)) * 0.5;
        band[3] += ((b[4000] ?? 0) + (br[4000] ?? 0)) * 0.5;
      }
      const c = f.chroma;
      if (c && c.length === 12) {
        const sum = c.reduce((a, x) => a + x, 0);
        if (sum > 0) for (let p = 0; p < 12; p++) ch[p] += (c[p] ?? 0) / sum;
      }
      const bc = f.bass_chroma;
      if (bc && bc.length === 12) {
        const sum = bc.reduce((a, x) => a + x, 0);
        if (sum > 0) for (let p = 0; p < 12; p++) bs[p] += (bc[p] ?? 0) / sum;
      }
      if (f.midi != null && (f.pitch_confidence ?? 0) >= GROOVE_TUNING.pitchConfGate) {
        const w = f.pitch_confidence ?? 0;
        pitchW += w;
        pitchSum += f.midi * w;
        confSum += w;
        voiced++;
      }
    }
    i = k;
    if (m === 0) continue;
    points.push({
      t_ms: t0,
      energy: round3(e / m),
      pitch_midi: voiced ? Math.round((pitchSum / pitchW) * 10) / 10 : null,
      pitch_conf: voiced ? round3(confSum / voiced) : 0,
      flux: round3(fl / m),
      onset: round3(on / m),
      centroid_hz: Math.round(ce / m),
      lean: round3(lean / m),
      band_500: round3(band[0] / m),
      band_1000: round3(band[1] / m),
      band_2000: round3(band[2] / m),
      band_4000: round3(band[3] / m),
      chroma: quantise12(ch),
      bass: quantise12(bs),
    });
  }
  return points;
}

/** Per-bar means over the groove points (bars from sonar's bar machinery). */
export function grooveBars(
  points: GroovePoint[],
  bars: Array<{ index: number; t_start_ms: number; t_end_ms: number }>,
): GrooveBar[] {
  return bars.map((b) => {
    const inBar = points.filter((p) => p.t_ms >= b.t_start_ms && p.t_ms < b.t_end_ms);
    const n = Math.max(1, inBar.length);
    const mean = (f: (p: GroovePoint) => number) => inBar.reduce((a, p) => a + f(p), 0) / n;
    let pitchW = 0;
    let pitchSum = 0;
    for (const p of inBar) {
      if (p.pitch_midi != null) {
        pitchW += p.pitch_conf;
        pitchSum += p.pitch_midi * p.pitch_conf;
      }
    }
    const chSum = new Array<number>(12).fill(0);
    for (const p of inBar) {
      for (let pc = 0; pc < 12; pc++) chSum[pc] += p.chroma.charCodeAt(pc) - 48;
    }
    let top: string | null = null;
    let best = 0;
    chSum.forEach((s, pc) => {
      if (s > best) {
        best = s;
        top = PC_NAMES[pc]!;
      }
    });
    return {
      index: b.index,
      t_start_ms: b.t_start_ms,
      t_end_ms: b.t_end_ms,
      energy: round3(mean((p) => p.energy)),
      brightness_hz: Math.round(mean((p) => p.centroid_hz)),
      pitch_midi: pitchW > 0 ? Math.round((pitchSum / pitchW) * 10) / 10 : null,
      chroma_top: top,
    };
  });
}

/**
 * Seal the groove from the 10 ms grid frames. Returns null when the field
 * is too short to trace. Never touches key, tempo, chords or sections —
 * it only reads frames and the beat grid.
 */
export function analyseGroove(frames: HearingFrame[], beats: number[]): GrooveReading | null {
  if (frames.length < GROOVE_TUNING.minFrames) return null;
  const durationMs = frames[frames.length - 1]?.t_ms ?? 0;
  let hop = GROOVE_TUNING.hopMs;
  while (Math.ceil(durationMs / hop) > GROOVE_TUNING.maxPoints) hop += 10;
  const points = groovePoints(frames, hop);
  if (points.length < 2) return null;

  const voiced = points.filter((p) => p.pitch_midi != null).map((p) => p.pitch_midi!);
  const pitchRange =
    voiced.length > 0
      ? { low: Math.min(...voiced), high: Math.max(...voiced) }
      : null;
  const maxE = Math.max(0, ...points.map((p) => p.energy));
  const logHz = (hz: number) =>
    Math.max(0, Math.min(1, (Math.log(Math.max(100, hz)) - Math.log(100)) / (Math.log(8000) - Math.log(100))));
  const digit = (x: number) => String(Math.min(9, Math.floor(Math.max(0, x) * 9.999)));
  // Brightness is scaled to the song's own centroid range (5th–95th percentile of
  // log-centroid), because the absolute 100–8000 Hz scale saturated near 9 on
  // every real song checked (2026-12-01 review). Falls back to the absolute scale
  // when the song's range is too narrow to stretch. bars[].brightness_hz stays in Hz.
  const logs = points.map((p) => logHz(p.centroid_hz)).sort((a, b) => a - b);
  const q = (f: number) => logs[Math.min(logs.length - 1, Math.floor(f * (logs.length - 1)))] ?? 0;
  const lo = q(0.05);
  const hi = q(0.95);
  const brightRel = (hz: number) => (hi - lo >= 0.04 ? (logHz(hz) - lo) / (hi - lo) : logHz(hz));
  const ribbons = {
    energy: points.map((p) => digit(maxE > 0 ? p.energy / maxE : 0)).join(""),
    brightness: points.map((p) => digit(brightRel(p.centroid_hz))).join(""),
    pitch: points
      .map((p) =>
        p.pitch_midi == null || !pitchRange
          ? "."
          : pitchRange.high > pitchRange.low
            ? digit((p.pitch_midi - pitchRange.low) / (pitchRange.high - pitchRange.low))
            : "5",
      )
      .join(""),
    chroma: points.map((p) => topPitchClass(p.chroma) ?? ".").join(""),
  };
  const step = Math.max(1, Math.ceil(points.length / GROOVE_TUNING.maxRibbonChars));
  const ribbonStepMs = step * hop;

  // Bars: the same bar grid sonar uses (beat grid when there is one, else
  // 500 ms blocks, 4 per "bar"), so the groove table and the bar brief agree.
  let bars: GrooveBar[] = [];
  try {
    const { units, unit } = sonarUnits(frames, beats);
    if (units.length >= 4) {
      const db = downbeatPhase(units);
      const sBars = barsFromUnits(units, unit === "beat" ? db.phase : 0);
      if (sBars.length >= 4) bars = grooveBars(points, sBars);
    }
  } catch {
    bars = [];
  }

  return {
    label: "SOFT",
    status: "experimental-uncalibrated",
    caveat: GROOVE_CAVEAT,
    method:
      "sealed trace of the heard shape at a 40 ms hop (envelope, pitch contour, chroma + bass chroma, flux/onset, four bands, left/right lean); ribbons are the scannable view, points are the full trace",
    hop_ms: hop,
    n_points: points.length,
    duration_ms: durationMs,
    pitch_range: pitchRange,
    points,
    ribbons: {
      energy: downsampleRibbon(ribbons.energy, GROOVE_TUNING.maxRibbonChars, "max"),
      brightness: downsampleRibbon(ribbons.brightness, GROOVE_TUNING.maxRibbonChars, "mean"),
      pitch: downsampleRibbon(ribbons.pitch, GROOVE_TUNING.maxRibbonChars, "middle"),
      chroma: downsampleRibbon(ribbons.chroma, GROOVE_TUNING.maxRibbonChars, "middle"),
    },
    ribbon_step_ms: ribbonStepMs,
    bars,
  };
}

/** Local m:ss.t formatter (score.ts owns fmtTime; groove stays cycle-free). */
function fmt(tMs: number): string {
  const s = tMs / 1000;
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
}

/** The GROOVE block of the digest: ribbons an AI can scan, then a bar table. */
export function grooveDigestLines(chart: SongChart): string[] {
  const g = chart.groove;
  const out: string[] = ["", "======== GROOVE (SOFT · EXPERIMENTAL · UNCALIBRATED) ========"];
  if (!g) {
    out.push("- unmeasured — too short to seal a trace.");
    return out;
  }
  out.push(`- ${g.caveat}`);
  out.push(
    `Sealed trace of the heard shape: ${g.n_points} points at a ${g.hop_ms} ms hop over ${fmt(g.duration_ms)}. Slide a finger along it and feel when the song opens, thickens, when the voice enters, when the brightness jumps, when the pitch holds or falls.`,
    `- ribbons (one character per ${g.ribbon_step_ms} ms step; energy 0–9 of the song's loudest, brightness 0–9 across this song's own range (relative), pitch ${g.pitch_range ? `${g.pitch_range.low}–${g.pitch_range.high} MIDI mapped to 0–9, . = unvoiced` : "unvoiced throughout"}, chroma = dominant pitch class, . = silent):`,
    `  energy     ${g.ribbons.energy}`,
    `  brightness ${g.ribbons.brightness}`,
    `  pitch      ${g.ribbons.pitch}`,
    `  chroma     ${g.ribbons.chroma}`,
  );
  out.push("", "GROOVE BY BAR (SOFT · mean energy, brightness, voiced pitch, dominant pitch class)");
  if (!g.bars.length) {
    out.push("- no bars — too short for a bar grid.");
  } else {
    for (const b of g.bars.slice(0, GROOVE_TUNING.maxDigestBars)) {
      out.push(
        `  b${String(b.index + 1).padStart(3, " ")} ${fmt(b.t_start_ms)}  E=${b.energy.toFixed(2)}  bright=${b.brightness_hz}Hz  pitch=${b.pitch_midi ?? "—"}  chroma=${b.chroma_top ?? "—"}`,
      );
    }
    if (g.bars.length > GROOVE_TUNING.maxDigestBars) {
      out.push(`  … ${g.bars.length - GROOVE_TUNING.maxDigestBars} more bars`);
    }
  }
  out.push("The groove is the heard shape; the labels above sit on top of it. Where GROOVE and FORM disagree, report both.");
  return out;
}
