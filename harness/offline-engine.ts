/**
 * Offline replica of AudioEngine.snapshot() for calibration.
 * Mirrors the Web Audio AnalyserNode (Blackman window, smoothingTimeConstant,
 * byte dB mapping between minDecibels/maxDecibels) and the engine's per-tick
 * state (onsetHold decay, specHist for HPSS), then hands snapshots to the real
 * HearingSampler + assembleMap so the numbers match the app's pipeline.
 * Pure Node; no browser. Not part of the app bundle.
 */
import {
  bandEnergy, estimateItdMs, FFT_SIZE, rms, spectralCentroidHz, spectralFlux,
} from "@/lib/audio/analyse";
import { chromaFromSpectrum, hpssFrame } from "@/lib/audio/chroma";
import { detectPitch, harmonicity } from "@/lib/audio/pitch";
import { LoudFollower, vocalCuesPass, vocalFeatures, vocalScore } from "@/lib/audio/vocal";
import type { EngineSnapshot } from "@/lib/audio/engine";
import { HearingSampler, SAMPLE_INTERVAL_MS } from "@/lib/hearing/sampler";
import type { HearingFrame } from "@/lib/hearing/types";
import { SPECTRAL_GRID_MS, smoothPole } from "@/lib/hearing/spectralGrid";
import {
  bassPitchAt, hearMembrane, membraneCellsBefore, membraneFluctAt, membraneFluxAt,
  membraneLevelsAt, membraneRoughAt, membraneSlice, type MembraneResult,
} from "@/lib/audio/membrane";
import { createHash } from "node:crypto";

/** Legacy per-read pole; time-constant smoothing uses SPECTRAL_GRID_MS instead. */
const SMOOTHING = 0.62;
void SMOOTHING;
const MAX_DB = -18;

class Fft {
  n: number; rev: Uint32Array; cos: Float64Array; sin: Float64Array; win: Float64Array;
  constructor(n: number) {
    this.n = n;
    const bits = Math.log2(n);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2); this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { this.cos[i] = Math.cos(-2 * Math.PI * i / n); this.sin[i] = Math.sin(-2 * Math.PI * i / n); }
    // Web Audio Blackman (alpha 0.16)
    const a = 0.16, a0 = (1 - a) / 2, a1 = 0.5, a2 = a / 2;
    this.win = new Float64Array(n);
    for (let i = 0; i < n; i++) this.win[i] = a0 - a1 * Math.cos(2 * Math.PI * i / n) + a2 * Math.cos(4 * Math.PI * i / n);
  }
  /** returns |X[k]|/N for k < N/2 */
  mag(x: Float32Array): Float64Array {
    const n = this.n, re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[this.rev[i]!] = (x[i] ?? 0) * this.win[i]!;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let s = 0; s < n; s += size) for (let j = 0; j < half; j++) {
        const k = j * step, wr = this.cos[k]!, wi = this.sin[k]!;
        const a = s + j, b = a + half;
        const tr = re[b]! * wr - im[b]! * wi, ti = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti; re[a] = re[a]! + tr; im[a] = im[a]! + ti;
      }
    }
    const out = new Float64Array(n / 2);
    for (let k = 0; k < n / 2; k++) out[k] = Math.hypot(re[k]!, im[k]!) / n;
    return out;
  }
}

class OfflineAnalyser {
  smooth = new Float64Array(FFT_SIZE / 2);
  constructor(private fft: Fft, public minDb: number) {}
  /** dtMs is the audio-clock gap since the last tick; pole is time-constant, not per-read. */
  tick(time: Float32Array, out: Uint8Array, dtMs = SPECTRAL_GRID_MS) {
    const m = this.fft.mag(time);
    const range = MAX_DB - this.minDb;
    const a = smoothPole(dtMs);
    const b = 1 - a;
    for (let k = 0; k < m.length; k++) {
      const s = a * this.smooth[k]! + b * m[k]!;
      this.smooth[k] = s;
      const db = s > 0 ? 20 * Math.log10(s) : -1000;
      out[k] = Math.max(0, Math.min(255, Math.floor((255 / range) * (db - this.minDb))));
    }
  }
}

export type RunOptions = {
  sensitivity?: number;
  /** Analyser read rate (the app's requestAnimationFrame rate). Default 60. */
  tickHz?: number;
  /** Uniform +/- jitter on each tick interval, ms (seeded, deterministic). */
  jitterMs?: number;
  /** [fromMs, toMs]: no analyser reads in this span, like a backgrounded tab. */
  gapMs?: [number, number];
  tickFlux?: number[];
  /**
   * Front end for the onset/flux stream: "fft" (default, the AnalyserNode replica,
   * unchanged) or "membrane" (MEMBRANE EAR v0.1). With "membrane", per-band onset
   * novelty from the membrane replaces the spectral flux that feeds the ticks, the
   * frame flux and the onset hold; pitch, chroma, bands and levels still come from
   * the analyser path, and each frame gains the additive erb/rough/fluct/membrane/
   * bass_hz fields. Thresholds downstream are untouched.
   */
  ear?: "fft" | "membrane";
  /** Precomputed membrane state for ear "membrane" (else it is computed here from the down-mix). */
  membrane?: MembraneResult;
};

/** Mono down-mix the membrane hears (one ear; Ebisu's open question 1). */
export function downmix(L: Float32Array, R: Float32Array): Float32Array {
  const n = Math.min(L.length, R.length), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = ((L[i] ?? 0) + (R[i] ?? 0)) * 0.5;
  return out;
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const r4m = (x: number) => Math.round(x * 10000) / 10000;

function attachMembrane(f: HearingFrame, mem: MembraneResult, clockMs: number) {
  f.erb = membraneLevelsAt(mem, clockMs, 80).map(r1);
  f.rough = r4m(membraneRoughAt(mem, clockMs));
  f.fluct = r4m(membraneFluctAt(mem, clockMs));
  const [i0, i1] = membraneCellsBefore(mem, clockMs, 80);
  f.membrane = createHash("sha256").update(membraneSlice(mem, i0, i1)).digest("hex");
  const b = bassPitchAt(mem, clockMs);
  f.bass_hz = b ? Math.round(b.hz * 100) / 100 : null;
}

export function hearPcm(
  L: Float32Array, R: Float32Array, sr: number, opts: RunOptions = {},
): HearingFrame[] {
  const sens = Math.max(0.05, Math.min(1, opts.sensitivity ?? 0.58));
  const gain = 0.35 + sens * 1.45;
  const minDb = -92 + (1 - sens) * 38;
  const tickHz = opts.tickHz ?? 60;
  // P1: spectra are always computed on the fixed 10 ms audio-clock grid.
  // tickHz only describes a display rate for logging / optional tick labels;
  // it must not change the analyser hop or the smoothing pole.
  const hop = Math.max(1, Math.round(sr * (SPECTRAL_GRID_MS / 1000)));
  const jit = Math.round(((opts.jitterMs ?? 0) / 1000) * sr);
  let seed = 4242;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  // Jitter/gaps still skip *reads* (a backgrounded tab), but when we do read,
  // the hop stays on the 10 ms grid so key/sections do not drift with tickHz.
  const nextHop = () => Math.max(1, hop + (jit ? Math.round((rand() * 2 - 1) * jit) : 0));
  void tickHz;
  const fft = new Fft(FFT_SIZE);
  const aL = new OfflineAnalyser(fft, minDb), aR = new OfflineAnalyser(fft, minDb), aM = new OfflineAnalyser(fft, minDb);
  const freqL = new Uint8Array(FFT_SIZE / 2), freqR = new Uint8Array(FFT_SIZE / 2), freqM = new Uint8Array(FFT_SIZE / 2);
  const timeL = new Float32Array(FFT_SIZE), timeR = new Float32Array(FFT_SIZE), timeM = new Float32Array(FFT_SIZE);
  const mixBuf = new Float32Array(FFT_SIZE);
  let prevFreq: Uint8Array | null = null;
  let onsetHold = 0;
  const specHist: Uint8Array[] = [];
  const sampler = new HearingSampler();
  sampler.start();
  let lastSampleMs = -Infinity;
  let lastClockMs: number | null = null;
  const loudF = new LoudFollower();
  const mem = opts.ear === "membrane" ? (opts.membrane ?? hearMembrane(downmix(L, R), sr)) : null;
  // Pre-registered unit mapping (2026-12-13): the analyser's flux reads 1.0 at a mean
  // positive rise of 18 bytes per bin, and one byte is (MAX_DB - minDb) / 255 dB, so the
  // membrane novelty is a mean positive channel rise divided by that many dB.
  const dbPerFlux = (18 * (MAX_DB - minDb)) / 255;

  for (let end = FFT_SIZE; end <= L.length; end += nextHop()) {
    const gapClock = (end / sr) * 1000;
    if (opts.gapMs && gapClock > opts.gapMs[0] && gapClock < opts.gapMs[1]) continue; // no rAF while hidden
    const st = end - FFT_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      const l = (L[st + i] ?? 0) * gain, r = (R[st + i] ?? 0) * gain;
      timeL[i] = l; timeR[i] = r; timeM[i] = (l + r) * 0.5; // master analyser sees the down-mix
    }
    const clockMs = (end / sr) * 1000;
    const dtMs = lastClockMs == null ? SPECTRAL_GRID_MS : Math.max(1, clockMs - lastClockMs);
    lastClockMs = clockMs;
    aL.tick(timeL, freqL, dtMs); aR.tick(timeR, freqR, dtMs); aM.tick(timeM, freqM, dtMs);
    const fftFlux = prevFreq ? spectralFlux(prevFreq, freqM) : 0;
    const flux = mem ? membraneFluxAt(mem, clockMs, dbPerFlux) : fftFlux;
    if (!prevFreq) prevFreq = new Uint8Array(freqM.length);
    prevFreq.set(freqM);
    onsetHold = Math.max(onsetHold * 0.82, flux);
    opts.tickFlux?.push(flux);
    specHist.push(Uint8Array.from(freqM));
    if (specHist.length > 15) specHist.shift();

    // The app stamps ticks with AudioContext time on the file timeline (P0); offline
    // that is exactly the sample clock.
    if (clockMs - lastSampleMs < SAMPLE_INTERVAL_MS) {
      sampler.tick(flux, clockMs); // the app's push() records every tick too
      continue; // the sampler would drop the full snapshot anyway
    }
    lastSampleMs = clockMs;

    const rmsL = rms(timeL), rmsR = rms(timeR);
    const bandsL = bandEnergy(freqL, sr, FFT_SIZE), bandsR = bandEnergy(freqR, sr, FFT_SIZE);
    const itd = estimateItdMs(timeL, timeR, sr);
    for (let i = 0; i < FFT_SIZE; i++) mixBuf[i] = ((timeL[i] ?? 0) + (timeR[i] ?? 0)) * 0.5;
    const pitch = detectPitch(mixBuf, sr);
    const hp = hpssFrame(specHist, freqM);
    const chroma = chromaFromSpectrum(hp.harmonic, sr, FFT_SIZE, 90, 1800, true);
    const bass = chromaFromSpectrum(hp.harmonic, sr, FFT_SIZE, 55, 180, false);
    const harm = harmonicity(hp.harmonic, sr, FFT_SIZE, pitch?.hz ?? null);
    const centroid = spectralCentroidHz(freqM, sr, FFT_SIZE);
    // Same vocal cues as AudioEngine.snapshot() (lib/audio/vocal.ts); the app
    // refreshes them every 2nd tick, here every sampled frame.
    const vocalFeat = vocalFeatures(timeL, timeR, sr);
    const loud = loudF.push(vocalFeat.midDb, clockMs);
    const vocal = vocalScore(vocalFeat, loud);
    const vocalGate = vocalCuesPass(vocalFeat, loud);
    const snap: EngineSnapshot = {
      freqL, freqR, freqM, timeL, timeR, rmsL, rmsR, bandsL, bandsR,
      ild: rmsL - rmsR, itdMs: itd, onset: onsetHold, flux, centroid,
      pitchHz: pitch?.hz ?? null, midi: pitch?.midi ?? null, note: pitch?.name ?? null,
      pitchConfidence: pitch?.confidence ?? 0, harmonicity: harm, chroma, bassChroma: bass,
      vocal, perc: hp.percEnergy, harm: hp.harmEnergy, vocalGate, vocalFeat, playing: true,
      currentTime: end / sr, duration: L.length / sr, sampleRate: sr,
    };
    const before = sampler.frames.length;
    sampler.push(snap, clockMs);
    if (mem && sampler.frames.length > before) attachMembrane(sampler.frames[sampler.frames.length - 1]!, mem, clockMs);
  }
  sampler.stop();
  return sampler.frames;
}

/** The 2026-11-14 harness proposal (fixed k, 60 Hz). The app now does this in hearing/tempo.ts pickTickOnsets; kept here only for before/after comparison. */
export function tickOnsetsMs(flux: number[], tickHz = 60, k = 1.0, winS = 1.0): number[] {
  const w = Math.max(3, Math.round(winS * tickHz)), out: number[] = [];
  let lastMs = -1e9;
  for (let i = 1; i < flux.length - 1; i++) {
    const v = flux[i]!;
    if (!(v > flux[i - 1]! && v >= flux[i + 1]!)) continue;
    const lo = Math.max(0, i - w), hi = Math.min(flux.length, i + w);
    let m = 0; for (let j = lo; j < hi; j++) m += flux[j]!; m /= hi - lo;
    let sd = 0; for (let j = lo; j < hi; j++) sd += (flux[j]! - m) ** 2; sd = Math.sqrt(sd / (hi - lo));
    const ms = (i * 1000) / tickHz;
    if (v > m + k * sd && ms - lastMs > 90) { out.push(ms); lastMs = ms; }
  }
  return out;
}
