/**
 * MEMBRANE EAR v0.1 — an ear-shaped front end for Fox Ears (Ebisu's spec, 2026-12-12).
 *
 *   gammatone filterbank  ->  inner-hair-cell transduction  ->  hair-cell AGC
 *   32 ERB channels, 50 Hz-8 kHz   half-wave rectify + ~1 kHz lowpass   fast attack, slow release
 *
 * Plus, per the T6 research note: low-channel periodicity (summary autocorrelation of
 * the low ERB channels), because place coding alone cannot separate bass semitones
 * below ~100 Hz (one ERB at 80 Hz is ~33 Hz wide; a semitone there is ~5 Hz).
 *
 * Two envelopes per channel: the IHC output (half-wave rectified, ~1 kHz lowpass, so it
 * keeps phase locking) feeds the low-channel periodicity reader; the store's level path and
 * the modulation measures read the channel's Hilbert envelope, which carries the same
 * level without carrier ripple (ripple sampled at 200 Hz is aliasing, not hearing).
 *
 * Order note: the AGC gain is computed from the transduced envelope and applied in dB.
 * A slowly varying positive gain commutes with half-wave rectification and the
 * envelope lowpass, so this is equivalent to applying the outer-hair-cell gain before
 * the inner hair cell, and much cheaper.
 *
 * No FFT anywhere in this path. Pure TypeScript, deterministic, no Node or DOM APIs,
 * so it can run in the app later; the harness drives it offline today.
 *
 * ALL TIME CONSTANTS AND GAINS BELOW ARE SOFT starter values from the literature
 * (Glasberg & Moore ERB, Patterson/Holdsworth gammatone, typical AGC constants).
 * Nothing here is calibrated to anyone's hearing or to any recording.
 */

export type MembraneParams = {
  channels: number;
  fLowHz: number;
  fHighHz: number;
  /** Gammatone order (cascade of complex one-pole stages). */
  order: number;
  /** IHC envelope lowpass corner, Hz (two one-pole stages). */
  envLowpassHz: number;
  /** Store rate (cells per second). */
  rateHz: number;
  /** AGC level follower: attack / release time constants, ms. */
  attackMs: number;
  releaseMs: number;
  /** AGC target level, dB re full-scale sine. */
  targetDb: number;
  /** Fraction of the follower's distance from target that the AGC removes (0 = linear, 1 = flat). */
  compression: number;
  /** AGC gain limits, dB. */
  maxBoostDb: number;
  maxCutDb: number;
  /** Store quantisation step, dB per int8 step, around targetDb. */
  levelStepDb: number;
  /** Roughness band (envelope modulation), Hz. */
  roughLoHz: number;
  roughHiHz: number;
  /** Fluctuation: envelope modulation below this, Hz, measured over fluctWinMs. */
  fluctHiHz: number;
  fluctWinMs: number;
  /** Sidecar step, ms. */
  sidecarMs: number;
  /** Low-channel periodicity: channels with centre <= this feed the summary autocorrelation. */
  bassMaxCentreHz: number;
  bassMinHz: number;
  bassMaxHz: number;
  /** Autocorrelation window, envelope samples (~93 ms at 2.76 kHz). */
  bassWin: number;
  /** Normalised summary-autocorrelation peak needed to call a bass period. */
  bassMinPeak: number;
  /** Low-band level needed (dB re full scale) to try. */
  bassMinDb: number;
};

export const MEMBRANE: Readonly<MembraneParams> = {
  channels: 32,
  fLowHz: 50,
  fHighHz: 8000,
  order: 4,
  envLowpassHz: 1000,
  rateHz: 200,
  attackMs: 5,
  releaseMs: 50,
  targetDb: -30,
  compression: 0.8,
  maxBoostDb: 30,
  maxCutDb: 60,
  levelStepDb: 0.5,
  roughLoHz: 20,
  roughHiHz: 300,
  fluctHiHz: 20,
  fluctWinMs: 500,
  sidecarMs: 50,
  bassMaxCentreHz: 350,
  bassMinHz: 35,
  bassMaxHz: 300,
  bassWin: 256,
  bassMinPeak: 0.6,
  bassMinDb: -60,
};

const FLOOR = 1e-5; // -100 dB

// ---------------------------------------------------------------------------
// ERB scale (Glasberg & Moore 1990)
// ---------------------------------------------------------------------------

/** Equivalent rectangular bandwidth at f, Hz. */
export function erbHz(f: number): number {
  return 24.7 * ((4.37 * f) / 1000 + 1);
}
/** ERB-number (Cams) of f. */
export function hzToErbNumber(f: number): number {
  return 21.4 * Math.log10((4.37 * f) / 1000 + 1);
}
export function erbNumberToHz(e: number): number {
  return ((Math.pow(10, e / 21.4) - 1) * 1000) / 4.37;
}

/** n centres equally spaced on the ERB-number scale from lo to hi, plus n+1 edges halfway between. */
export function erbChannels(n = MEMBRANE.channels, lo = MEMBRANE.fLowHz, hi = MEMBRANE.fHighHz): { centres: number[]; edges: number[]; stepErb: number } {
  const e0 = hzToErbNumber(lo);
  const e1 = hzToErbNumber(hi);
  const step = n > 1 ? (e1 - e0) / (n - 1) : 0;
  const centres: number[] = [];
  const edges: number[] = [];
  for (let i = 0; i < n; i++) centres.push(erbNumberToHz(e0 + i * step));
  for (let i = 0; i <= n; i++) edges.push(Math.max(0, erbNumberToHz(e0 + (i - 0.5) * step)));
  return { centres, edges, stepErb: step };
}

// ---------------------------------------------------------------------------
// Result
// ---------------------------------------------------------------------------

export type MembraneResult = {
  params: MembraneParams;
  sampleRate: number;
  /** Envelope rate after decimation, Hz. */
  envRate: number;
  durationMs: number;
  centresHz: number[];
  edgesHz: number[];
  /** Cells per channel at params.rateHz. */
  cells: number;
  /** int8 level per cell, channel-major (ch * cells + i); dB = targetDb + q * levelStepDb. */
  body: Int8Array;
  /** Sidecar steps per channel at params.sidecarMs. */
  steps: number;
  /** 0..1 per channel per sidecar step (ch * steps + s). */
  rough: Float32Array;
  fluct: Float32Array;
  /** Low channels' IHC output at envRate, for the bass periodicity reader. */
  lowCentresHz: number[];
  lowIhc: Float32Array[];
};

// ---------------------------------------------------------------------------
// Front end
// ---------------------------------------------------------------------------

type ChannelOut = { ihc: Float32Array; mag: Float32Array };

/**
 * One gammatone channel by complex demodulation (Holdsworth/Patterson): shift fc to DC,
 * run 'order' identical complex one-pole lowpass stages (impulse response t^(n-1) e^(-bt),
 * i.e. the gammatone envelope; impulse-invariant), shift back. Unity gain at fc.
 * Returns the IHC envelope (half-wave rectified real output, lowpassed) and the Hilbert
 * magnitude of the channel (for modulation measures), both decimated by D.
 */
function runChannel(x: Float32Array, sr: number, fc: number, D: number, p: MembraneParams): ChannelOut {
  const nOut = Math.floor(x.length / D);
  const ihc = new Float32Array(nOut);
  const mag = new Float32Array(nOut);
  const w = (2 * Math.PI * fc) / sr;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const b = 1.019 * 2 * Math.PI * erbHz(fc);
  const a = Math.exp(-b / sr);
  const g = 1 - a;
  const al = Math.exp((-2 * Math.PI * p.envLowpassHz) / sr);
  const gl = 1 - al;
  let c = 1;
  let s = 0;
  let r1 = 0, i1 = 0, r2 = 0, i2 = 0, r3 = 0, i3 = 0, r4 = 0, i4 = 0;
  let l1 = 0, l2 = 0;
  let k = 0;
  let j = 0;
  const order = p.order;
  for (let n = 0; n < x.length; n++) {
    const xv = x[n]!;
    const ur = xv * c;
    const ui = -xv * s;
    r1 = a * r1 + g * ur; i1 = a * i1 + g * ui;
    let yr = r1, yi = i1;
    if (order >= 2) { r2 = a * r2 + g * yr; i2 = a * i2 + g * yi; yr = r2; yi = i2; }
    if (order >= 3) { r3 = a * r3 + g * yr; i3 = a * i3 + g * yi; yr = r3; yi = i3; }
    if (order >= 4) { r4 = a * r4 + g * yr; i4 = a * i4 + g * yi; yr = r4; yi = i4; }
    const out = 2 * (yr * c - yi * s);
    const hw = out > 0 ? out : 0;
    l1 = al * l1 + gl * hw;
    l2 = al * l2 + gl * l1;
    const nc = c * cw - s * sw;
    s = s * cw + c * sw;
    c = nc;
    if ((n & 1023) === 1023) {
      const m = 1 / Math.sqrt(c * c + s * s);
      c *= m; s *= m;
    }
    if (++k === D) {
      k = 0;
      if (j < nOut) {
        ihc[j] = l2;
        mag[j] = 2 * Math.sqrt(yr * yr + yi * yi);
        j++;
      }
    }
  }
  return { ihc, mag };
}

/** Decimation factor so the envelope rate sits near 2.75 kHz (16 at 44.1 kHz). */
export function envDecimation(sr: number): number {
  return Math.max(1, Math.round(sr / 2756.25));
}

/**
 * Hear a mono signal (-1..1 full scale) through the membrane. Offline, whole-signal;
 * every filter is causal, so a streaming wrapper can reuse the same recurrences.
 */
export function hearMembrane(x: Float32Array, sr: number, overrides: Partial<MembraneParams> = {}): MembraneResult {
  const p: MembraneParams = { ...MEMBRANE, ...overrides };
  const { centres, edges } = erbChannels(p.channels, p.fLowHz, p.fHighHz);
  const D = envDecimation(sr);
  const envRate = sr / D;
  const nEnv = Math.floor(x.length / D);
  const cellLen = envRate / p.rateHz;
  const cells = Math.floor(nEnv / cellLen);
  const stepCells = Math.max(1, Math.round((p.sidecarMs / 1000) * p.rateHz));
  const steps = Math.floor(cells / stepCells);
  const body = new Int8Array(p.channels * cells);
  const rough = new Float32Array(p.channels * steps);
  const fluct = new Float32Array(p.channels * steps);
  const lowCentresHz: number[] = [];
  const lowIhc: Float32Array[] = [];
  const aAtt = 1 - Math.exp(-1 / (envRate * (p.attackMs / 1000)));
  const aRel = 1 - Math.exp(-1 / (envRate * (p.releaseMs / 1000)));
  const aR20 = 1 - Math.exp((-2 * Math.PI * p.roughLoHz) / envRate);
  const aR300 = 1 - Math.exp((-2 * Math.PI * p.roughHiHz) / envRate);
  const aF = 1 - Math.exp((-2 * Math.PI * p.fluctHiHz) / envRate);
  const fwin = Math.max(2, Math.round((p.fluctWinMs / 1000) * p.rateHz));
  const cellF = new Float64Array(cells);
  for (let ch = 0; ch < p.channels; ch++) {
    const fc = centres[ch]!;
    const { ihc, mag } = runChannel(x, sr, fc, D, p);
    if (fc <= p.bassMaxCentreHz) {
      lowCentresHz.push(fc);
      lowIhc.push(ihc);
    }
    // AGC on the transduced envelope, in dB.
    let e = -100;
    let lo20 = 0, lo300 = 0, lf = 0;
    let ci = 0;
    let nextCellEnd = cellLen;
    let accP = 0, accF = 0, accN = 0;
    // roughness accumulators per sidecar step
    let rBp2 = 0, rMag = 0, rN = 0;
    let si = 0;
    let stepEndCell = stepCells;
    for (let n = 0; n < nEnv && ci < cells; n++) {
      // Level path reads the channel's Hilbert envelope: the half-wave rectified IHC output
      // keeps phase-locked ripple up to ~1 kHz (what the bass reader needs), and sampled at
      // the 200 Hz store rate that ripple aliases into cell-to-cell noise on steady tones.
      // Both read 0 dB for a full-scale sine at the channel centre.
      const env = mag[n]!;
      const inDb = 20 * Math.log10(env > FLOOR ? env : FLOOR);
      e += (inDb > e ? aAtt : aRel) * (inDb - e);
      let gainDb = -p.compression * (e - p.targetDb);
      if (gainDb > p.maxBoostDb) gainDb = p.maxBoostDb;
      else if (gainDb < -p.maxCutDb) gainDb = -p.maxCutDb;
      const outDb = inDb + gainDb;
      accP += Math.pow(10, outDb / 10);
      const m = mag[n]!;
      lo20 += aR20 * (m - lo20);
      lo300 += aR300 * (m - lo300);
      lf += aF * (m - lf);
      const bp = lo300 - lo20;
      rBp2 += bp * bp; rMag += m; rN++;
      accF += lf; accN++;
      if (n + 1 >= nextCellEnd) {
        const pw = accP / Math.max(1, accN);
        cellF[ci] = accF / Math.max(1, accN);
        const db = 10 * Math.log10(pw > 1e-20 ? pw : 1e-20);
        let q = Math.round((db - p.targetDb) / p.levelStepDb);
        if (q > 127) q = 127; else if (q < -127) q = -127;
        body[ch * cells + ci] = q;
        ci++;
        nextCellEnd = (ci + 1) * cellLen;
        accP = 0; accF = 0; accN = 0;
        if (ci >= stepEndCell && si < steps) {
          const meanMag = rMag / Math.max(1, rN);
          const depth = meanMag > FLOOR ? Math.sqrt(rBp2 / Math.max(1, rN)) / meanMag : 0;
          rough[ch * steps + si] = Math.min(1, depth / Math.SQRT1_2);
          // fluctuation over a trailing window of cells
          const c0 = Math.max(0, ci - fwin);
          let sum = 0, sum2 = 0;
          for (let q2 = c0; q2 < ci; q2++) { const v = cellF[q2]!; sum += v; sum2 += v * v; }
          const cnt = ci - c0;
          const mean = sum / cnt;
          const sd = Math.sqrt(Math.max(0, sum2 / cnt - mean * mean));
          fluct[ch * steps + si] = mean > FLOOR ? Math.min(1, sd / mean / Math.SQRT1_2) : 0;
          si++;
          stepEndCell = (si + 1) * stepCells;
          rBp2 = 0; rMag = 0; rN = 0;
        }
      }
    }
  }
  return {
    params: p, sampleRate: sr, envRate, durationMs: (x.length / sr) * 1000,
    centresHz: centres, edgesHz: edges, cells, body, steps, rough, fluct, lowCentresHz, lowIhc,
  };
}

// ---------------------------------------------------------------------------
// Readers (all read the quantised store, so they re-walk exactly from a .ice file)
// ---------------------------------------------------------------------------

export function cellDb(res: Pick<MembraneResult, "params">, q: number): number {
  return res.params.targetDb + q * res.params.levelStepDb;
}

/** Index of the last cell fully heard by time tMs. */
function lastCell(res: MembraneResult, tMs: number): number {
  return Math.min(res.cells - 1, Math.floor((tMs / 1000) * res.params.rateHz) - 1);
}

/** Per-channel level, dB after AGC, averaged (in power) over the winMs before tMs. */
export function membraneLevelsAt(res: MembraneResult, tMs: number, winMs = 80): number[] {
  const i1 = lastCell(res, tMs);
  const n = Math.max(1, Math.round((winMs / 1000) * res.params.rateHz));
  const i0 = Math.max(0, i1 - n + 1);
  const out: number[] = [];
  for (let ch = 0; ch < res.params.channels; ch++) {
    if (i1 < 0) { out.push(cellDb(res, -127)); continue; }
    let s = 0;
    for (let i = i0; i <= i1; i++) s += Math.pow(10, cellDb(res, res.body[ch * res.cells + i]!) / 10);
    out.push(10 * Math.log10(s / (i1 - i0 + 1)));
  }
  return out;
}

/**
 * Per-band onset novelty in the same units as the analyser's spectralFlux:
 * mean positive level rise across channels over the last 10 ms, divided by
 * dbPerUnit (the dB rise that makes the FFT flux read 1.0 at the run's sensitivity).
 */
export function membraneFluxAt(res: MembraneResult, tMs: number, dbPerUnit: number, hopMs = 10): number {
  const i1 = lastCell(res, tMs);
  const lag = Math.max(1, Math.round((hopMs / 1000) * res.params.rateHz));
  const i0 = i1 - lag;
  if (i0 < 0) return 0;
  let s = 0;
  for (let ch = 0; ch < res.params.channels; ch++) {
    const d = res.body[ch * res.cells + i1]! - res.body[ch * res.cells + i0]!;
    if (d > 0) s += d;
  }
  const v = (s * res.params.levelStepDb) / (res.params.channels * dbPerUnit);
  return v > 1 ? 1 : v;
}

/** Level-weighted mean across channels of a sidecar field at tMs. */
function sidecarAt(res: MembraneResult, field: Float32Array, tMs: number): number {
  const stepCells = Math.max(1, Math.round((res.params.sidecarMs / 1000) * res.params.rateHz));
  const s = Math.min(res.steps - 1, Math.floor(lastCell(res, tMs) / stepCells));
  if (s < 0) return 0;
  const lv = membraneLevelsAt(res, tMs, res.params.sidecarMs);
  let num = 0, den = 0;
  for (let ch = 0; ch < res.params.channels; ch++) {
    const w = Math.pow(10, lv[ch]! / 10);
    num += w * field[ch * res.steps + s]!;
    den += w;
  }
  return den > 0 ? num / den : 0;
}
export function membraneRoughAt(res: MembraneResult, tMs: number): number {
  return sidecarAt(res, res.rough, tMs);
}
export function membraneFluctAt(res: MembraneResult, tMs: number): number {
  return sidecarAt(res, res.fluct, tMs);
}

/**
 * Low-channel periodicity: normalised summary autocorrelation of the low channels'
 * IHC output over a window ending at tMs. Returns the bass period as Hz, or null when
 * the low band is quiet or not periodic enough. Smallest lag within 0.85 of the best
 * peak wins (guards against sub-octave picks).
 */
export function bassPitchAt(res: MembraneResult, tMs: number): { hz: number; strength: number } | null {
  const p = res.params;
  const W = p.bassWin;
  const lagMin = Math.floor(res.envRate / p.bassMaxHz);
  const lagMax = Math.ceil(res.envRate / p.bassMinHz);
  const end = Math.floor((tMs / 1000) * res.envRate);
  const a0 = end - W; // window [a0, end) correlates with [a0 - lag, end - lag)
  const start = a0 - lagMax - 1;
  if (start < 0 || !res.lowIhc.length || end > (res.lowIhc[0]?.length ?? 0)) return null;
  const num = new Float64Array(lagMax + 2);
  const e0 = new Float64Array(lagMax + 2);
  const eT = new Float64Array(lagMax + 2);
  let energy = 0;
  for (const sig of res.lowIhc) {
    let mean = 0;
    for (let n = start; n < end; n++) mean += sig[n]!;
    mean /= end - start;
    let ea = 0;
    for (let n = a0; n < end; n++) { const v = sig[n]! - mean; ea += v * v; }
    energy += ea / W;
    for (let lag = lagMin - 1; lag <= lagMax + 1; lag++) {
      let s = 0, eb = 0;
      for (let n = a0; n < end; n++) {
        const u = sig[n - lag]! - mean;
        s += (sig[n]! - mean) * u;
        eb += u * u;
      }
      num[lag] = (num[lag] ?? 0) + s;
      e0[lag] = (e0[lag] ?? 0) + ea;
      eT[lag] = (eT[lag] ?? 0) + eb;
    }
  }
  const rmsDb = 20 * Math.log10(Math.max(FLOOR, Math.PI * Math.sqrt(energy / res.lowIhc.length)));
  if (rmsDb < p.bassMinDb) return null;
  const r = (lag: number) => { const d = Math.sqrt((e0[lag] ?? 0) * (eT[lag] ?? 0)); return d > 0 ? (num[lag] ?? 0) / d : 0; };
  let best = -1;
  const peaks: number[] = [];
  for (let lag = lagMin; lag <= lagMax; lag++) {
    const v = r(lag);
    if (v > r(lag - 1) && v >= r(lag + 1)) { peaks.push(lag); if (v > best) best = v; }
  }
  if (best < p.bassMinPeak) return null;
  const pick = peaks.find((l) => r(l) >= 0.85 * best)!;
  const ym = r(pick - 1), y0 = r(pick), yp = r(pick + 1);
  const den = ym - 2 * y0 + yp;
  const off = den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (ym - yp)) / den)) : 0;
  return { hz: res.envRate / (pick + off), strength: y0 };
}

/** Raw store bytes for cells [i0, i1) across all channels (channel-major), for per-frame identity. */
export function membraneSlice(res: MembraneResult, i0: number, i1: number): Uint8Array {
  const a = Math.max(0, i0), b = Math.min(res.cells, i1);
  const n = Math.max(0, b - a);
  const out = new Uint8Array(n * res.params.channels);
  for (let ch = 0; ch < res.params.channels; ch++) {
    for (let i = 0; i < n; i++) out[ch * n + i] = res.body[ch * res.cells + a + i]! & 0xff;
  }
  return out;
}

/** Cells covering the winMs before tMs, as [i0, i1). */
export function membraneCellsBefore(res: MembraneResult, tMs: number, winMs = 80): [number, number] {
  const i1 = lastCell(res, tMs) + 1;
  const n = Math.max(1, Math.round((winMs / 1000) * res.params.rateHz));
  return [Math.max(0, i1 - n), Math.max(0, i1)];
}

// ---------------------------------------------------------------------------
// membrane.ice — one ear's displacement of one performance
//   "MEMB1" | u32 header length | UTF-8 JSON header | int8 body (channel-major)
//   | f32 roughness (channel-major) | f32 fluctuation (channel-major) | 32-byte sha256(body)
// ---------------------------------------------------------------------------

export type IceHeader = {
  magic: "MEMB1";
  rate_hz: number;
  channels: number;
  start_iso: string;
  duration_ms: number;
  audio_sha256: string;
  cells: number;
  sidecar_ms: number;
  steps: number;
  params: { attack_ms: number; release_ms: number; target_db: number; compression: number; level_step_db: number; erb_edges: number[] };
};

export function encodeIce(
  res: MembraneResult,
  meta: { startIso: string; audioSha256: string },
  sha256: (bytes: Uint8Array) => Uint8Array,
): Uint8Array {
  const header: IceHeader = {
    magic: "MEMB1", rate_hz: res.params.rateHz, channels: res.params.channels, start_iso: meta.startIso,
    duration_ms: Math.round(res.durationMs), audio_sha256: meta.audioSha256, cells: res.cells,
    sidecar_ms: res.params.sidecarMs, steps: res.steps,
    params: {
      attack_ms: res.params.attackMs, release_ms: res.params.releaseMs, target_db: res.params.targetDb,
      compression: res.params.compression, level_step_db: res.params.levelStepDb,
      erb_edges: res.edgesHz.map((e) => Math.round(e * 100) / 100),
    },
  };
  const h = new TextEncoder().encode(JSON.stringify(header));
  const bodyBytes = new Uint8Array(res.body.buffer, res.body.byteOffset, res.body.byteLength);
  const side = 4 * res.steps * res.params.channels;
  const total = 5 + 4 + h.length + bodyBytes.length + 2 * side + 32;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set(new TextEncoder().encode("MEMB1"), 0);
  dv.setUint32(5, h.length, true);
  let o = 9;
  out.set(h, o); o += h.length;
  out.set(bodyBytes, o); o += bodyBytes.length;
  for (const f of [res.rough, res.fluct]) {
    for (let i = 0; i < f.length; i++) { dv.setFloat32(o, f[i]!, true); o += 4; }
  }
  out.set(sha256(bodyBytes), o);
  return out;
}

export function decodeIce(bytes: Uint8Array): { header: IceHeader; body: Int8Array; rough: Float32Array; fluct: Float32Array; footer: Uint8Array } {
  const magic = new TextDecoder().decode(bytes.subarray(0, 5));
  if (magic !== "MEMB1") throw new Error("not a membrane.ice store");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hl = dv.getUint32(5, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(9, 9 + hl))) as IceHeader;
  let o = 9 + hl;
  const nb = header.cells * header.channels;
  const body = new Int8Array(bytes.slice(o, o + nb).buffer); o += nb;
  const ns = header.steps * header.channels;
  const rough = new Float32Array(ns);
  const fluct = new Float32Array(ns);
  for (let i = 0; i < ns; i++) { rough[i] = dv.getFloat32(o, true); o += 4; }
  for (let i = 0; i < ns; i++) { fluct[i] = dv.getFloat32(o, true); o += 4; }
  const footer = bytes.slice(o, o + 32);
  return { header, body, rough, fluct, footer };
}
