/**
 * Label lock (2026-12-02). Three short synthetic recordings go through the
 * same offline engine the calibration harness uses (harness/offline-engine.ts
 * -> assembleMap), and the labels a person would read off the chart are kept:
 * key and status, tempo, section cuts and roles, chord symbols, vocal regions.
 *
 * scripts/label-lock.test.mjs fails when any of them changes. A change can be
 * right (a fix that moves a cut on purpose), so the failure says what moved
 * and how to re-seal: `node scripts/label-lock.mjs --update`, then say why in
 * the PR. What it stops is a change nobody meant, like #20 moving the campfire
 * section cut and, through it, the key.
 *
 * Synthetic audio only: no recording of Taylor's, and nothing derived from
 * one, is in here.
 */
import { createJiti } from "jiti";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@/": resolve(root, "src") + "/" } });

export const LOCK_PATH = resolve(root, "scripts/fixtures/label-lock.json");
const SR = 44100;

/** Seeded noise so every run synthesises the same samples. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000 - 0.5;
  };
}

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

/** A plucked-ish triad with its root an octave down (for the bass band), decaying from each strum. */
function strum(out, sr, t0, dur, midis, amp, pan = 0) {
  const a = Math.floor(t0 * sr);
  const b = Math.min(out.L.length, Math.floor((t0 + dur) * sr));
  const bassF = hz(midis[0] - 12);
  for (let i = a; i < b; i++) {
    const t = (i - a) / sr;
    const env = amp * Math.exp(-t * 0.8) * Math.min(1, t * 200);
    let v = 0.8 * Math.sin(2 * Math.PI * bassF * t);
    for (const m of midis) {
      const f = hz(m);
      v += Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t) + 0.15 * Math.sin(6 * Math.PI * f * t);
    }
    v *= env / (midis.length + 0.8);
    out.L[i] += v * (1 - pan);
    out.R[i] += v * (1 + pan);
  }
}

/** A sung or spoken voice: harmonic series with vibrato, optional inter-mic lag (phone stereo). */
function voice(out, sr, t0, dur, midiAt, amp, { lagMs = 0, harmonics = 12 } = {}) {
  const a = Math.floor(t0 * sr);
  const b = Math.min(out.L.length, Math.floor((t0 + dur) * sr));
  const lag = Math.round((lagMs / 1000) * sr);
  let phase = 0;
  const buf = new Float32Array(b - a + lag + 1);
  for (let i = a; i < b; i++) {
    const t = (i - a) / sr;
    const f = hz(midiAt(t)) * (1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * t));
    phase += (2 * Math.PI * f) / sr;
    const env = amp * Math.min(1, t * 30, (dur - t) * 30);
    let v = 0;
    for (let h = 1; h <= harmonics; h++) v += Math.sin(phase * h) / h ** 0.9;
    buf[i - a + lag] = v * env;
  }
  for (let i = a; i < b; i++) {
    out.L[i] += buf[i - a + lag] ?? 0;
    out.R[i] += buf[i - a] ?? 0;
  }
}

function blank(seconds) {
  const n = Math.round(SR * seconds);
  return { L: new Float32Array(n), R: new Float32Array(n) };
}

function addNoise(out, amp, seed) {
  const nL = rng(seed);
  const nR = rng(seed + 1);
  for (let i = 0; i < out.L.length; i++) {
    out.L[i] += nL() * amp;
    out.R[i] += nR() * amp;
  }
}

const TRIADS = { G: [55, 59, 62], Am: [57, 60, 64], D: [50, 54, 57], C: [48, 52, 55], Bm: [47, 50, 54], F: [53, 57, 60], E: [52, 56, 59] };

/** Campfire-shaped: strummed G Am G D C G D C Bm G, a sung line on B / D / F#, phrase gaps. */
function campfire() {
  const out = blank(36);
  const prog = "G Am G D C G D C Bm G G Am G D".split(" ");
  const line = { G: [71, 74], Am: [71, 69], D: [66, 69], C: [71, 69], Bm: [66, 71] };
  prog.forEach((c, k) => {
    const t0 = k * 2.6;
    strum(out, SR, t0, 1.3, TRIADS[c], 0.35, -0.3);
    strum(out, SR, t0 + 1.3, 1.3, TRIADS[c], 0.3, 0.3);
    if (k >= 2 && k % 4 !== 3) {
      const notes = line[c];
      voice(out, SR, t0 + 0.1, 2.3, (t) => notes[Math.min(notes.length - 1, Math.floor((t / 2.3) * notes.length))], 0.12);
    }
  });
  addNoise(out, 0.004, 11);
  return out;
}

/** Phone talk: speech-like voice, two mics 0.6 ms apart, pauses between phrases. */
function phoneTalk() {
  const out = blank(16);
  for (let k = 0; k < 8; k++) {
    const t0 = 0.5 + k * 1.9;
    voice(out, SR, t0, 1.3, (t) => 52 + 4 * Math.sin(t * 3.1 + k) - 3 * t, 0.35, { lagMs: 0.6, harmonics: 16 });
  }
  addNoise(out, 0.006, 23);
  return out;
}

/** Four-chord pop at 120 BPM: kick on the beat, a centred voice only in the second half. */
function fourChordPop() {
  const out = blank(32);
  const prog = ["C", "G", "Am", "F"];
  for (let bar = 0; bar < 16; bar++) {
    strum(out, SR, bar * 2, 2, TRIADS[prog[bar % 4]], bar < 8 ? 0.25 : 0.4, bar % 2 ? 0.2 : -0.2);
    for (let beat = 0; beat < 4; beat++) {
      const a = Math.floor((bar * 2 + beat * 0.5) * SR);
      for (let i = 0; i < 0.12 * SR && a + i < out.L.length; i++) {
        const t = i / SR;
        const v = 0.5 * Math.sin(2 * Math.PI * (60 + 90 * Math.exp(-t * 40)) * t) * Math.exp(-t * 25);
        out.L[a + i] += v;
        out.R[a + i] += v;
      }
    }
    if (bar >= 8) {
      const melody = { C: [67, 64], G: [67, 71], Am: [72, 69], F: [69, 65] }[prog[bar % 4]];
      voice(out, SR, bar * 2 + 0.05, 1.8, (t) => melody[t < 0.9 ? 0 : 1], 0.14);
    }
  }
  addNoise(out, 0.003, 37);
  return out;
}

export const FIXTURES = { campfire, phoneTalk, fourChordPop };

const s1 = (ms) => Math.round(ms / 100) / 10;

/** The labels a reader takes off the chart, rounded to 0.1 s. */
export function labelsOf(chart) {
  return {
    key: chart.key ? `${chart.key.tonic} ${chart.key.mode}` : null,
    key_status: chart.key_status ?? null,
    key_tie: chart.key_detail?.near_tie ? `${chart.key_detail.near_tie.winner.tonic} ${chart.key_detail.near_tie.winner.mode} by ${chart.key_detail.near_tie.by}` : null,
    tempo_bpm: chart.tempo_bpm == null ? null : Math.round(chart.tempo_bpm),
    sections: chart.sections.map((s) => `${s1(s.t_start_ms)}-${s1(s.t_end_ms)} ${s.role ?? s.label}`),
    chords: chart.chords.map((c) => `${s1(c.t_ms)} ${c.symbol}`),
    vocal_regions: chart.vocal_regions.map((v) => `${s1(v.t_start_ms)}-${s1(v.t_end_ms)}`),
  };
}

export async function computeLabels() {
  const { hearPcm } = await jiti.import(resolve(root, "../harness/offline-engine.ts"));
  const { assembleMap } = await jiti.import(resolve(root, "src/lib/hearing/bind.ts"));
  const { SAMPLE_INTERVAL_MS } = await jiti.import(resolve(root, "src/lib/hearing/sampler.ts"));
  const out = {};
  for (const [name, make] of Object.entries(FIXTURES)) {
    const { L, R } = make();
    const frames = hearPcm(L, R, SR, { tickHz: 60, sensitivity: 0.58 });
    const map = assembleMap({ title: name, sourceKind: "file", sourceName: `label-lock-${name}`, frames, intervalMs: SAMPLE_INTERVAL_MS });
    out[name] = labelsOf(map.chart);
  }
  return out;
}

/** Human-readable differences between a sealed lock and fresh labels. */
export function diffLabels(sealed, fresh) {
  const lines = [];
  for (const name of new Set([...Object.keys(sealed), ...Object.keys(fresh)])) {
    const a = sealed[name];
    const b = fresh[name];
    if (!a || !b) {
      lines.push(`${name}: ${a ? "missing from this run" : "not in the sealed lock"}`);
      continue;
    }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const x = JSON.stringify(a[k]);
      const y = JSON.stringify(b[k]);
      if (x !== y) lines.push(`${name}.${k}\n    sealed: ${x}\n    now:    ${y}`);
    }
  }
  return lines;
}
