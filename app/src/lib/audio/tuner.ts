/**
 * Piano tuner mode (2026-11-29).
 *
 * A separate, opt-in path next to `detectPitch()` in ./pitch.ts. `detectPitch()`
 * is untouched (1024 samples, 80-1400 Hz, A4 = 440) so the engine, the offline
 * harness and every calibration number stay exactly as they were.
 *
 * What this adds:
 *   - the whole piano, A0 27.5 Hz to C8 4186 Hz (default search 26-4500 Hz);
 *   - a long buffer (up to 8192 samples, ~3+ periods of A0 at 44.1/48 kHz);
 *   - McLeod NSDF (computed via FFT so the long buffer stays cheap) for the
 *     coarse period, then a windowed-spectrum peak refine so high notes are
 *     not limited by a 10-sample period;
 *   - cents off the nearest note, with A4 configurable (440, 432, 442, ...);
 *   - an optional, APPROXIMATE Railsback-style stretch target.
 *
 * Single note only. Chords and keys still go through the chroma layer
 * (./chroma.ts), which this file does not touch.
 */
import { hzToMidi, midiToName } from "./pitch";

export const PIANO_LOW_HZ = 27.5; // A0
export const PIANO_HIGH_HZ = 4186.01; // C8

export type StretchMode = "none" | "railsback";

export interface TunerOptions {
  /** Concert pitch. Default 440. */
  a4Hz?: number;
  /** Lowest fundamental searched. Default 26 Hz (just under A0). */
  minHz?: number;
  /** Highest fundamental searched. Default 4500 Hz (just over C8). */
  maxHz?: number;
  /** Max samples analysed from the start of `buf`. Default 8192. */
  maxN?: number;
  /** RMS gate. Default 0.002 (a decaying piano note gets quiet fast). */
  minRms?: number;
  /** McLeod key-maximum threshold (fraction of the global NSDF max). Default 0.9. */
  peakK?: number;
  /** Minimum NSDF clarity to report anything. Default 0.5. */
  minClarity?: number;
  /** Spectral refine of the result. Default true. Off = plain NSDF + parabola. */
  refine?: boolean;
  /** Also report cents against an approximate stretched target. Default "none". */
  stretch?: StretchMode;
  /** Scales the stretch curve (1 = typical upright/grand). Default 1. */
  stretchScale?: number;
}

export interface TunerReading {
  /** Measured frequency of the first partial (the note's own pitch). */
  hz: number;
  /** Fractional MIDI number against `a4Hz`. */
  midi: number;
  /** Nearest equal-tempered note (MIDI integer) and its name, e.g. "A0", "C#4". */
  noteMidi: number;
  name: string;
  /** Equal-tempered target for that note at `a4Hz`. */
  targetHz: number;
  /** Cents off the equal-tempered target (+ = sharp, - = flat). */
  cents: number;
  a4Hz: number;
  /** 0..1 from NSDF clarity. */
  confidence: number;
  /** How many periods of the note fit in the analysed window. */
  periods: number;
  /**
   * True when fewer than 3 periods fit (e.g. A0-A#0 in a 4096-sample window).
   * The note name is still right in tests but cents can be off by ~10-20.
   * Use maxN 8192 (the default) for the bottom octave.
   */
  lowResolution: boolean;
  /** Which partial the final frequency came from (1 = fundamental; 2 when the fundamental is too weak). */
  partial: number;
  /** Present only when `stretch` is not "none". APPROXIMATE. */
  stretch?: {
    mode: StretchMode;
    /** Stretch offset applied to the ET target, in cents. */
    offsetCents: number;
    targetHz: number;
    /** Cents off the stretched target. */
    cents: number;
    label: "APPROXIMATE";
  };
}

/** Equal-tempered frequency of a MIDI note at a given A4. */
export function midiToHz(midi: number, a4Hz = 440): number {
  return a4Hz * Math.pow(2, (midi - 69) / 12);
}

/** Cents from `refHz` to `hz` (+ = sharp). */
export function centsBetween(hz: number, refHz: number): number {
  return 1200 * Math.log2(hz / refHz);
}

/**
 * APPROXIMATE Railsback-style stretch, in cents, for a MIDI note.
 *
 * Real pianos are tuned wider than equal temperament because their strings
 * are stiff (inharmonic): the top octaves go sharp and the bottom octaves go
 * flat. The real curve depends on the piano. This is a smooth stand-in:
 *   treble:  +30 * (d / 39)^3 cents   (d = semitones above A4; C8 = +39 -> +30 c)
 *   bass:    -25 * (|d| / 48)^3 cents (A0 = -48 -> -25 c)
 * Flat (within ~1 cent) from about A3 to A5. Roughly: A1 -10.5, A2 -3.1,
 * A6 +7.3, A7 +23.6. `scale` widens or narrows it (small spinets with short
 * strings usually want more, big grands less). Use it as a guide, not a law;
 * a tuner who listens to octaves and beats has the final say.
 */
export function railsbackStretchCents(midi: number, scale = 1): number {
  const d = midi - 69;
  if (d >= 0) return scale * 30 * Math.pow(d / 39, 3);
  return -scale * 25 * Math.pow(-d / 48, 3);
}

// --------------------------------------------------------------------------
// FFT (in place, radix-2, size must be a power of two)
// --------------------------------------------------------------------------

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const xr = re[b]! * cr - im[b]! * ci;
        const xi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

function nextPow2(x: number): number {
  let p = 1;
  while (p < x) p <<= 1;
  return p;
}

/**
 * McLeod normalised square difference function, n'(tau) = 2 r(tau) / m(tau),
 * for tau in [0, tauMax]. r via FFT autocorrelation; m incrementally.
 */
export function nsdf(x: Float64Array, tauMax: number): Float64Array {
  const n = x.length;
  const size = nextPow2(2 * n);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  re.set(x);
  fft(re, im);
  for (let i = 0; i < size; i++) {
    re[i] = re[i]! * re[i]! + im[i]! * im[i]!;
    im[i] = 0;
  }
  fft(re, im); // forward FFT of a real, even power spectrum == inverse up to 1/size
  const out = new Float64Array(tauMax + 1);
  let m = 0;
  for (let i = 0; i < n; i++) m += 2 * x[i]! * x[i]!;
  for (let tau = 0; tau <= tauMax; tau++) {
    const r = re[tau]! / size;
    out[tau] = m > 1e-12 ? (2 * r) / m : 0;
    const a = x[tau] ?? 0;
    const b = x[n - 1 - tau] ?? 0;
    m -= a * a + b * b;
  }
  return out;
}

interface Coarse {
  tau: number;
  clarity: number;
}

/** McLeod peak picking: first key maximum >= k * global key max. */
function pickPeriod(d: Float64Array, tauMin: number, tauMax: number, k: number): Coarse | null {
  const keys: number[] = [];
  let pos = false;
  let curBest = -1;
  let curVal = -Infinity;
  // Skip the zero-lag lobe: start after the first negative-going zero crossing.
  let t = 1;
  while (t <= tauMax && d[t]! > 0) t++;
  for (; t <= tauMax; t++) {
    const v = d[t]!;
    if (!pos && v > 0) {
      pos = true;
      curBest = -1;
      curVal = -Infinity;
    }
    if (pos) {
      if (v > curVal && t >= tauMin) {
        curVal = v;
        curBest = t;
      }
      if (v <= 0) {
        pos = false;
        if (curBest > 0) keys.push(curBest);
      }
    }
  }
  if (pos && curBest > 0 && curBest < tauMax) keys.push(curBest);
  if (!keys.length) return null;
  // Compare parabola-interpolated peak heights: at C8 the period is ~10.5
  // samples and the sampled peak can sit well below the true one.
  const peaks = keys.map((kt) => {
    const y0 = d[kt - 1] ?? d[kt]!;
    const y1 = d[kt]!;
    const y2 = d[kt + 1] ?? d[kt]!;
    const den = y0 - 2 * y1 + y2;
    const shift = den === 0 ? 0 : Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den));
    return { tau: kt + shift, val: y1 - 0.25 * (y0 - y2) * shift };
  });
  let gmax = -Infinity;
  for (const p of peaks) gmax = Math.max(gmax, p.val);
  if (gmax <= 0) return null;
  for (const p of peaks) {
    if (p.val >= k * gmax) return { tau: p.tau, clarity: Math.min(1, p.val) };
  }
  return null;
}

/** Blackman-windowed, zero-padded log-magnitude spectrum (bins 0..size/2). */
function logSpectrum(
  x: Float64Array,
  pad = 4,
): { mag: Float64Array; binHz: (sr: number) => number; size: number } {
  const n = x.length;
  const size = nextPow2(n * pad);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < n; i++) {
    const w =
      0.42 -
      0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) +
      0.08 * Math.cos((4 * Math.PI * i) / (n - 1));
    re[i] = x[i]! * w;
  }
  fft(re, im);
  const half = size >> 1;
  const mag = new Float64Array(half + 1);
  for (let i = 0; i <= half; i++)
    mag[i] = Math.log(re[i]! * re[i]! + im[i]! * im[i]! + 1e-30) * 0.5;
  return { mag, binHz: (sr) => sr / size, size };
}

/** Highest bin in [lo, hi] (Hz) with parabolic refine; returns Hz and log-magnitude. */
function peakIn(
  mag: Float64Array,
  hzPerBin: number,
  loHz: number,
  hiHz: number,
): { hz: number; lm: number } | null {
  const lo = Math.max(1, Math.floor(loHz / hzPerBin));
  const hi = Math.min(mag.length - 2, Math.ceil(hiHz / hzPerBin));
  if (hi <= lo) return null;
  let bi = lo;
  for (let i = lo + 1; i <= hi; i++) if (mag[i]! > mag[bi]!) bi = i;
  if (bi === lo || bi === hi) {
    // Edge of the window: not a real local peak.
    if (!(mag[bi]! >= mag[bi - 1]! && mag[bi]! >= mag[bi + 1]!)) return null;
  }
  const y0 = mag[bi - 1]!;
  const y1 = mag[bi]!;
  const y2 = mag[bi + 1]!;
  const den = y0 - 2 * y1 + y2;
  const shift = den === 0 ? 0 : (0.5 * (y0 - y2)) / den;
  return { hz: (bi + shift) * hzPerBin, lm: y1 - 0.25 * (y0 - y2) * shift };
}

/**
 * Wide-range single-note pitch: McLeod NSDF over [minHz, maxHz] with a long
 * buffer, optional spectral refine. Returns the first-partial frequency.
 */
export function detectPitchWide(
  buf: Float32Array | Float64Array,
  sampleRate: number,
  opts: TunerOptions = {},
): { hz: number; clarity: number; partial: number; n: number } | null {
  const minHz = opts.minHz ?? 26;
  const maxHz = opts.maxHz ?? 4500;
  const maxN = opts.maxN ?? 8192;
  const n = Math.min(buf.length, maxN);
  if (n < 256) return null;
  const x = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += buf[i] ?? 0;
  mean /= n;
  let rms = 0;
  for (let i = 0; i < n; i++) {
    const v = (buf[i] ?? 0) - mean;
    x[i] = v;
    rms += v * v;
  }
  rms = Math.sqrt(rms / n);
  if (rms < (opts.minRms ?? 0.002)) return null;

  const tauMin = Math.max(2, Math.floor(sampleRate / maxHz));
  // Need at least ~2 periods inside the window for a trustworthy NSDF peak.
  const tauMax = Math.min(Math.ceil(sampleRate / minHz), Math.floor(n / 2));
  if (tauMax <= tauMin + 2) return null;
  const d = nsdf(x, tauMax + 1);
  const c = pickPeriod(d, tauMin, tauMax, opts.peakK ?? 0.9);
  if (!c || c.clarity < (opts.minClarity ?? 0.5)) return null;
  const coarseHz = sampleRate / c.tau;
  if (!Number.isFinite(coarseHz) || coarseHz < minHz * 0.97 || coarseHz > maxHz * 1.03) return null;
  if (opts.refine === false) return { hz: coarseHz, clarity: c.clarity, partial: 1, n };

  // Spectral refine. Search the fundamental within +-70 cents of the NSDF
  // estimate (stiff strings and a smeared NSDF peak can pull it a little).
  const spec = logSpectrum(x);
  const hpb = spec.binHz(sampleRate);
  const win = Math.pow(2, 70 / 1200);
  const nyq = sampleRate / 2;
  const p1 = peakIn(spec.mag, hpb, coarseHz / win, coarseHz * win);
  // Strongest of partials 2..6 (inharmonic partials sit sharp of k*f, so the
  // window leans upward).
  let strongest = p1 ? p1.lm : -Infinity;
  let p2: { hz: number; lm: number } | null = null;
  for (let k = 2; k <= 6; k++) {
    if (k * coarseHz * win > nyq * 0.95) break;
    const pk = peakIn(spec.mag, hpb, (k * coarseHz) / win, k * coarseHz * win * 1.02);
    if (!pk) continue;
    if (k === 2) p2 = pk;
    strongest = Math.max(strongest, pk.lm);
  }
  // Fundamental usable if within ~20 dB of the strongest partial (ln units:
  // 20 dB = 2.3 nepers). Weaker than that and leakage from partial 2 starts to
  // bias it, so fall back to partial 2.
  if (p1 && p1.lm > strongest - 2.3) return { hz: p1.hz, clarity: c.clarity, partial: 1, n };
  if (p2) {
    // Partial 2 of a stiff string sits sharp of 2*f1. If partial 3 is visible,
    // estimate the inharmonicity B from f2 and f3 (f_k = k f0 sqrt(1 + B k^2))
    // and back out f1; otherwise use f2 / 2 as is.
    let f1 = p2.hz / 2;
    const h2 = p2.hz / 2;
    const p3 =
      3 * h2 * win < nyq * 0.95
        ? peakIn(spec.mag, hpb, (3 * h2) / Math.pow(2, 15 / 1200), 3 * h2 * Math.pow(2, 40 / 1200))
        : null;
    if (p3 && p3.lm > strongest - 4.6) {
      const r = Math.pow(p3.hz / 3 / h2, 2);
      const B = (r - 1) / (9 - 4 * r);
      if (Number.isFinite(B) && B >= 0 && B < 0.05) {
        const f0 = h2 / Math.sqrt(1 + 4 * B);
        f1 = f0 * Math.sqrt(1 + B);
      }
    }
    return { hz: f1, clarity: c.clarity, partial: 2, n };
  }
  return { hz: coarseHz, clarity: c.clarity, partial: 1, n };
}

/**
 * Tuner reading for one buffer: note name, cents off equal temperament at
 * `a4Hz`, and (optionally) cents off an approximate stretched target.
 * Returns null on silence / no clear single pitch.
 */
export function tunerReading(
  buf: Float32Array | Float64Array,
  sampleRate: number,
  opts: TunerOptions = {},
): TunerReading | null {
  const a4Hz = opts.a4Hz ?? 440;
  const p = detectPitchWide(buf, sampleRate, opts);
  if (!p) return null;
  const midi = hzToMidi(p.hz, a4Hz);
  const noteMidi = Math.round(midi);
  const targetHz = midiToHz(noteMidi, a4Hz);
  const reading: TunerReading = {
    hz: p.hz,
    midi,
    noteMidi,
    name: midiToName(noteMidi),
    targetHz,
    cents: centsBetween(p.hz, targetHz),
    a4Hz,
    confidence: Math.max(0, Math.min(1, (p.clarity - 0.5) / 0.45)),
    periods: (p.n * p.hz) / sampleRate,
    lowResolution: (p.n * p.hz) / sampleRate < 3,
    partial: p.partial,
  };
  const mode = opts.stretch ?? "none";
  if (mode === "railsback") {
    const offsetCents = railsbackStretchCents(noteMidi, opts.stretchScale ?? 1);
    const sTarget = targetHz * Math.pow(2, offsetCents / 1200);
    reading.stretch = {
      mode,
      offsetCents,
      targetHz: sTarget,
      cents: centsBetween(p.hz, sTarget),
      label: "APPROXIMATE",
    };
  }
  return reading;
}
