/**
 * Vocal presence features (tuning pass 1, 2026-11-14).
 *
 * Why the old gate never opened on "Fox at the Gate" (a clear male lead):
 *  1. It asked the mix pitch tracker for a 185-560 Hz F0. On a full mix that
 *     tracker locks onto bass and guitar (its most common answer on the master
 *     was 80-100 Hz), and a male lead sits mostly below 185 Hz anyway.
 *  2. It closed whenever the HPSS percussive share passed 0.42-0.48. Sung
 *     consonants plus a kick and snare put the median vocal frame at 0.45.
 *  3. One global threshold, so there was no way to loosen one cue without
 *     opening the gate on guitars.
 *
 * The replacement uses three per-band cues measured on mid (L+R) and side (L-R):
 *  - centre: side/mid energy ratio in 300-3000 Hz. Lead vocals are mixed
 *    centre; on the master vocal frames sit near -11 dB, instrumental frames
 *    near -5 dB.
 *  - presence: mid energy in 300-3000 Hz relative to the song's loud level.
 *  - harmonic peaks: at least 4 prominent spectral peaks in 300-3000 Hz (8 on a
 *    mono source, where the centre cue is blind), so a lone sine
 *    or narrowband tone (the demo etude) cannot pass as a voice.
 * Each cue has its own threshold (VOCAL_TUNING), instead of one sensitivity.
 */

export const VOCAL_TUNING = {
  bandLoHz: 300,
  bandHiHz: 3000,
  /** Side/mid ratio in the vocal band must be below this (dB): centred. */
  centreDb: -7,
  /** Mid vocal-band energy must be within this many dB of the loud level (p95). */
  presenceDb: -14,
  /** Minimum spectral peaks in the vocal band (harmonic series, not a lone tone). */
  minPeaks: 4,
  /**
   * Side below this (dB re mid) means the source is mono (or a mic), so the
   * centre cue carries no information. Then the gate leans on the harmonic
   * cue instead and asks for more peaks.
   */
  monoSideDb: -35,
  minPeaksMono: 8,
  /**
   * 2026-12-02 (Riven's raw phone recordings): a clip whose MEDIAN side/mid
   * sits above this is wide or decorrelated stereo (a phone's two mics), so
   * nothing in it is "centred" and the centre cue blocks every frame (talk-98:
   * median -3.5 dB, 0 vocal frames in 98 s of speech). The chart mask then
   * skips the centre cue for the whole clip and decides on presence plus the
   * ordinary 4-peak count (not the mono 8; see vocalScore). Studio mixes sit
   * at -7.8 to -9.2 dB median (the four reference songs), so they keep the
   * centre cue.
   */
  wideSideDb: -6,
  /**
   * 2026-12-04 (Arch's Dirt and Herbs lane 03, a wide MIDI-instrument stem that
   * #21 marked 84 % vocal). A centre-blind clip loses the centre cue, so it
   * needs another cue in its place rather than a lower bar. A voice moves: it
   * stops between syllables and phrases and to breathe, so its vocal-band level
   * rises and falls by many dB within a second. A held instrument does not.
   * modDb is that movement (p90 - p10 of the mid level within modWinMs either
   * side). Measured medians on audible frames: quiet phone speech (talk-98)
   * 25 dB; Dirt and Herbs voice lanes 09/10 19 dB and chant lane 11 12.5 dB;
   * the wide instrument stem 3.9 dB; synthetic wide pads 4.1 dB. Only the
   * centre-blind path uses it; mixes with a usable centre are unchanged.
   *
   * Not adopted: judging width on audible frames only (Arch's Pledge note).
   * It is right that silent frames read 0 dB, but on lanes 09/10 it moved the
   * clips off the centre-blind path and halved their coverage; the drum stem it
   * was meant for is now handled by the tonal-evidence gate in buildChart.
   */
  modWinMs: 960,
  modDb: 6,
  modSlopeDb: 1.5,
  /** Peaks are counted if within this many dB of the band maximum... */
  peakFloorDb: 24,
  /** ...and at least this many dB above the bins two either side (prominence). */
  peakProminenceDb: 6,
  /** Chart smoothing: median window and minimum run, in 80 ms frames (tunedFrameMs). */
  medianFrames: 7,
  minRunFrames: 6,
  /**
   * The frame length the two counts above were tuned on. vocalMask scales them
   * to the frames it is given: the section and key layers pass the 10 ms grid,
   * where 7 and 6 frames meant a 70 ms median and a 60 ms minimum run (no real
   * smoothing; median run 0.16-0.33 s on the reference songs) until 2026-12-02.
   */
  tunedFrameMs: 80,
  /** Live gate: release of the loud-level follower, per second (dB). */
  liveReleaseDbPerS: 1.5,
} as const;

export type VocalFeatures = {
  /** 10·log10(side/mid) energy in the vocal band. Lower = more centred. */
  sideDb: number;
  /** 10·log10 of mid energy in the vocal band (gain-dependent; compare within a song). */
  midDb: number;
  /** Spectral peaks in the vocal band within peakFloorDb of the band max. */
  peaks: number;
};

let cache: { n: number; rev: Uint32Array; cos: Float64Array; sin: Float64Array; win: Float64Array } | null = null;

function plan(n: number) {
  if (cache && cache.n === n) return cache;
  const bits = Math.round(Math.log2(n));
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((-2 * Math.PI * i) / n);
    sin[i] = Math.sin((-2 * Math.PI * i) / n);
  }
  const win = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    win[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / n) + 0.08 * Math.cos((4 * Math.PI * i) / n);
  }
  cache = { n, rev, cos, sin, win };
  return cache;
}

function powerSpectrum(x: Float64Array): Float64Array {
  const n = x.length;
  const p = plan(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[p.rev[i] ?? 0] = (x[i] ?? 0) * (p.win[i] ?? 0);
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let s = 0; s < n; s += size) {
      for (let j = 0; j < half; j++) {
        const k = j * step;
        const wr = p.cos[k] ?? 1;
        const wi = p.sin[k] ?? 0;
        const a = s + j;
        const b = a + half;
        const tr = (re[b] ?? 0) * wr - (im[b] ?? 0) * wi;
        const ti = (re[b] ?? 0) * wi + (im[b] ?? 0) * wr;
        re[b] = (re[a] ?? 0) - tr;
        im[b] = (im[a] ?? 0) - ti;
        re[a] = (re[a] ?? 0) + tr;
        im[a] = (im[a] ?? 0) + ti;
      }
    }
  }
  const out = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) out[k] = (re[k] ?? 0) ** 2 + (im[k] ?? 0) ** 2;
  return out;
}

/** Mid/side vocal-band features from one stereo analyser buffer. */
export function vocalFeatures(left: Float32Array, right: Float32Array, sampleRate: number): VocalFeatures {
  let n = 1;
  while (n * 2 <= Math.min(left.length, right.length)) n *= 2;
  const mid = new Float64Array(n);
  const side = new Float64Array(n);
  const off = Math.min(left.length, right.length) - n;
  for (let i = 0; i < n; i++) {
    const l = left[off + i] ?? 0;
    const r = right[off + i] ?? 0;
    mid[i] = (l + r) * 0.5;
    side[i] = (l - r) * 0.5;
  }
  const pm = powerSpectrum(mid);
  const ps = powerSpectrum(side);
  const binHz = sampleRate / n;
  const lo = Math.max(1, Math.floor(VOCAL_TUNING.bandLoHz / binHz));
  const hi = Math.min(pm.length - 2, Math.ceil(VOCAL_TUNING.bandHiHz / binHz));
  let em = 0;
  let es = 0;
  let peakMax = 0;
  for (let k = lo; k <= hi; k++) {
    em += pm[k] ?? 0;
    es += ps[k] ?? 0;
    peakMax = Math.max(peakMax, pm[k] ?? 0);
  }
  const floor = peakMax * 10 ** (-VOCAL_TUNING.peakFloorDb / 10);
  let peaks = 0;
  const prom = 10 ** (VOCAL_TUNING.peakProminenceDb / 10);
  for (let k = lo + 2; k < hi - 1; k++) {
    const v = pm[k] ?? 0;
    if (v <= floor || v <= (pm[k - 1] ?? 0) || v < (pm[k + 1] ?? 0)) continue;
    if (v > prom * Math.max(pm[k - 2] ?? 0, 1e-30) && v > prom * Math.max(pm[k + 2] ?? 0, 1e-30)) peaks++;
  }
  return {
    sideDb: 10 * Math.log10((es + 1e-12) / (em + 1e-12)),
    midDb: 10 * Math.log10(em + 1e-12),
    peaks,
  };
}

/** Per-cue gate decision given the song's (or the follower's) loud level. */
export function vocalCuesPass(f: VocalFeatures, loudDb: number): boolean {
  const mono = f.sideDb < VOCAL_TUNING.monoSideDb;
  return (
    (mono || f.sideDb < VOCAL_TUNING.centreDb) &&
    f.midDb > loudDb + VOCAL_TUNING.presenceDb &&
    f.peaks >= (mono ? VOCAL_TUNING.minPeaksMono : VOCAL_TUNING.minPeaks)
  );
}

/**
 * 0..1 soft score from the same cues (for vocal_likelihood and painting).
 * `centreBlind`: the whole clip is wide stereo (see VOCAL_TUNING.wideSideDb),
 * so the centre cue is skipped for every frame (as on the mono branch). It keeps
 * the ordinary peak count, not the mono one: a mono source needs 8 peaks because
 * nothing else can separate a voice from a tone, but a wide-stereo clip still
 * has the presence cue and the plain 4-peak check. Real quiet phone speech sits
 * at 4-7 peaks (talk-98: 58 % of frames have >= 4, 12 % have >= 8), so the 8-peak
 * gate silenced it (F1 0.23 against 0.58 with 4).
 */
export function vocalScore(f: VocalFeatures, loudDb: number, opts: { centreBlind?: boolean } = {}): number {
  const sig = (x: number) => 1 / (1 + Math.exp(-x));
  const mono = f.sideDb < VOCAL_TUNING.monoSideDb;
  const centre = mono || opts.centreBlind === true ? 0.75 : sig((VOCAL_TUNING.centreDb - f.sideDb) / 1.5);
  const presence = sig((f.midDb - (loudDb + VOCAL_TUNING.presenceDb)) / 2.5);
  const harmonic = f.peaks >= (mono ? VOCAL_TUNING.minPeaksMono : VOCAL_TUNING.minPeaks) ? 1 : 0.2;
  return Math.max(0, Math.min(1, centre * presence * harmonic));
}

/**
 * Causal loud-level follower for the live gate: jumps up to new peaks and
 * releases slowly, approximating the song's p95 vocal-band level.
 */
export class LoudFollower {
  level = -Infinity;
  private lastMs: number | null = null;
  push(midDb: number, tMs: number): number {
    const dt = this.lastMs === null ? 0 : Math.max(0, tMs - this.lastMs) / 1000;
    this.lastMs = tMs;
    this.level = Math.max(midDb, this.level - VOCAL_TUNING.liveReleaseDbPerS * dt);
    return this.level;
  }
  reset() {
    this.level = -Infinity;
    this.lastMs = null;
  }
}

/** Hysteresis thresholds for the whole-song mask (SOFT score, see vocalScore). */
const VOCAL_ENTER_SCORE = 0.5;
const VOCAL_EXIT_SCORE = 0.3;

/** True when the clip's median side/mid says it is wide or decorrelated stereo (no usable centre). */
export function isCentreBlind(feats: Array<VocalFeatures | null>): boolean {
  const sides = feats.filter((f): f is VocalFeatures => f !== null).map((f) => f.sideDb).sort((a, b) => a - b);
  if (!sides.length) return false;
  return (sides[Math.floor(0.5 * (sides.length - 1))] ?? -Infinity) > VOCAL_TUNING.wideSideDb;
}

/**
 * Syllabic level movement per frame: p90 - p10 of the vocal-band mid level
 * within modWinMs either side (frameMs is the spacing of `mid`). See modDb.
 */
export function levelModulationDb(mid: number[], frameMs: number = VOCAL_TUNING.tunedFrameMs): number[] {
  const h = Math.max(1, Math.round(VOCAL_TUNING.modWinMs / Math.max(1, frameMs)));
  const out = new Array<number>(mid.length).fill(0);
  // Strided window keeps the 10 ms grid cheap: about 9 samples per side on any frame spacing.
  const stride = Math.max(1, Math.round(h / 4));
  for (let i = 0; i < mid.length; i++) {
    const w: number[] = [];
    for (let j = Math.max(0, i - h); j <= Math.min(mid.length - 1, i + h); j += stride) w.push(mid[j] ?? -120);
    w.sort((a, b) => a - b);
    out[i] = (w[Math.floor(0.9 * (w.length - 1))] ?? 0) - (w[Math.floor(0.1 * (w.length - 1))] ?? 0);
  }
  return out;
}

/**
 * Whole-song vocal mask for the chart: song p95, median smoothing, min run.
 * `frameMs`: the spacing of `feats` (80 ms sampler frames by default; 10 ms on
 * the spectral grid), so the smoothing covers the same time either way.
 */
export function vocalMask(feats: Array<VocalFeatures | null>, opts: { frameMs?: number } = {}): boolean[] {
  const mids = feats.filter((f): f is VocalFeatures => f !== null).map((f) => f.midDb).sort((a, b) => a - b);
  if (!mids.length) return feats.map(() => false);
  const loud = mids[Math.floor(0.95 * (mids.length - 1))] ?? 0;
  const centreBlind = isCentreBlind(feats);
  const scale = opts.frameMs && opts.frameMs > 0 ? VOCAL_TUNING.tunedFrameMs / opts.frameMs : 1;
  const w = Math.max(1, Math.round(VOCAL_TUNING.medianFrames * scale)) | 1;
  const minRun = Math.max(1, Math.round(VOCAL_TUNING.minRunFrames * scale));
  const h = Math.floor(w / 2);
  const med = (arr: number[], i: number) => {
    const s = arr.slice(Math.max(0, i - h), Math.min(arr.length, i + h + 1)).sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] ?? 0;
  };
  const side = feats.map((f) => (f ? f.sideDb : 0));
  const mid = feats.map((f) => (f ? f.midDb : -120));
  const pk = feats.map((f) => (f ? f.peaks : 0));
  // Soft score with hysteresis instead of a hard AND of three cues: a frame
  // enters the vocal state at score >= 0.5 and stays until it falls below 0.3,
  // so one wobbly cue no longer chops a held phrase into pieces. The centre cue
  // stays at its fixed threshold: a song-relative centre was measured to
  // *tighten* the gate on all four reference songs, so it is held back until it
  // can be tested on real speech.
  // Centre-blind clips swap the centre cue for syllabic level movement (modDb).
  const mod = centreBlind ? levelModulationDb(mid, opts.frameMs ?? VOCAL_TUNING.tunedFrameMs) : null;
  const sigm = (x: number) => 1 / (1 + Math.exp(-x));
  let active = false;
  const raw = feats.map((f, i) => {
    let score = f === null ? 0 : vocalScore({ sideDb: med(side, i), midDb: med(mid, i), peaks: med(pk, i) }, loud, { centreBlind });
    if (mod) score *= sigm(((mod[i] ?? 0) - VOCAL_TUNING.modDb) / VOCAL_TUNING.modSlopeDb);
    active = score >= (active ? VOCAL_EXIT_SCORE : VOCAL_ENTER_SCORE);
    return active;
  });
  const out = raw.slice();
  for (let i = 0; i < raw.length; ) {
    if (!raw[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < raw.length && raw[j]) j++;
    if (j - i < minRun) for (let k = i; k < j; k++) out[k] = false;
    i = j;
  }
  return out;
}
