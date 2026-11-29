/**
 * Piano tuner mode (2026-11-29): src/lib/audio/tuner.ts.
 * Synthetic tones only, A0 27.5 Hz .. C8 4186 Hz, at 44.1 and 48 kHz:
 * pure sines, harmonic tones, stiff-string (inharmonic) piano-like partials,
 * bass tones with a weak or missing fundamental, decaying tones with noise,
 * detuned notes, A4 = 432, and the APPROXIMATE stretch curve.
 * Truth is always the first partial f1 (what the string's own pitch is).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@/": resolve(root, "src") + "/" } });
const T = await jiti.import(resolve(root, "src/lib/audio/tuner.ts"));
const P = await jiti.import(resolve(root, "src/lib/audio/pitch.ts"));

const A0 = 21;
const C8 = 108;
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const nameOf = (m) => `${NAMES[m % 12]}${Math.floor(m / 12) - 1}`;
const etHz = (m, a4 = 440) => a4 * Math.pow(2, (m - 69) / 12);
/** Rough stiff-string inharmonicity: ~3e-4 in the bass, doubling per octave above E2 (C8 ~ 0.015). */
const pianoB = (m) => (m < 40 ? 3e-4 : 3e-4 * Math.pow(2, (m - 40) / 12));

/** Partial k at k * f0 * sqrt(1 + B k^2), with f0 chosen so partial 1 lands on f1. */
function tone({
  f1,
  sr = 44100,
  n = 8192,
  B = 0,
  amps = null,
  maxK = 16,
  noise = 0,
  decay = 0,
  seed = 1,
}) {
  const f0 = f1 / Math.sqrt(1 + B);
  const x = new Float32Array(n);
  let s = seed;
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let k = 1; k <= maxK; k++) {
    const fk = k * f0 * Math.sqrt(1 + B * k * k);
    if (fk > sr * 0.45) break;
    const a = amps ? (amps[k - 1] ?? 0) : 1 / k;
    if (!a) continue;
    const ph = rnd() * 2 * Math.PI;
    const w = (2 * Math.PI * fk) / sr;
    for (let i = 0; i < n; i++) x[i] += a * Math.sin(w * i + ph);
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]));
  for (let i = 0; i < n; i++) {
    let v = (x[i] / (peak || 1)) * 0.5;
    if (decay) v *= Math.exp(-i / (decay * sr));
    if (noise) v += noise * (rnd() * 2 - 1);
    x[i] = v;
  }
  return x;
}

function sweep(
  label,
  make,
  { from = A0, to = C8, tol = 2, srs = [44100, 48000], opts = {}, expectPartial = null } = {},
) {
  for (const sr of srs) {
    test(`${label} @ ${sr} Hz: ${nameOf(from)}..${nameOf(to)} correct note, |cents| <= ${tol}`, () => {
      const bad = [];
      let worst = 0;
      for (let m = from; m <= to; m++) {
        const r = T.tunerReading(make(m, sr), sr, opts);
        if (
          !r ||
          r.name !== nameOf(m) ||
          Math.abs(r.cents) > tol ||
          (expectPartial && r.partial !== expectPartial)
        ) {
          bad.push(
            `${nameOf(m)} -> ${r ? `${r.name} ${r.cents.toFixed(2)}c p${r.partial}` : "null"}`,
          );
        } else worst = Math.max(worst, Math.abs(r.cents));
      }
      assert.deepEqual(bad, [], bad.join("; "));
      assert.ok(worst <= tol);
    });
  }
}

sweep("pure sine", (m, sr) => tone({ f1: etHz(m), sr, maxK: 1 }));
sweep("harmonic tone (1/k partials)", (m, sr) => tone({ f1: etHz(m), sr }));
sweep("inharmonic piano-like partials", (m, sr) => tone({ f1: etHz(m), sr, B: pianoB(m) }));
sweep(
  "decaying inharmonic tone + noise",
  (m, sr) => tone({ f1: etHz(m), sr, B: pianoB(m), decay: 0.15, noise: 0.01, seed: m }),
  { tol: 3 },
);
// Bass strings: fundamental 26 dB under partial 2, or gone. Truth is still f1.
const BASS_TO = 59; // B3
sweep(
  "bass, weak fundamental (-26 dB), inharmonic",
  (m, sr) =>
    tone({ f1: etHz(m), sr, B: pianoB(m), amps: [0.05, 1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.25] }),
  { to: BASS_TO, tol: 3, expectPartial: 2 },
);
sweep(
  "bass, missing fundamental, inharmonic",
  (m, sr) => tone({ f1: etHz(m), sr, B: pianoB(m), amps: [0, 1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.25] }),
  { to: BASS_TO, tol: 3, expectPartial: 2 },
);

test("4096-sample buffer: right note A0..C3; within 3 c whenever 3+ periods fit (lowResolution false)", () => {
  for (const sr of [44100, 48000]) {
    for (let m = A0; m <= 48; m++) {
      const r = T.tunerReading(tone({ f1: etHz(m), sr, n: 4096, B: pianoB(m), seed: m }), sr);
      assert.ok(r, `null for ${nameOf(m)}`);
      assert.equal(r.name, nameOf(m), `${sr} ${nameOf(m)} ${r.cents}`);
      assert.equal(r.lowResolution, r.periods < 3);
      if (!r.lowResolution) assert.ok(Math.abs(r.cents) <= 3, `${sr} ${nameOf(m)} ${r.cents}`);
    }
  }
  assert.equal(
    T.tunerReading(tone({ f1: etHz(24), n: 4096, B: pianoB(24) }), 44100).lowResolution,
    false,
    "C1 at 44.1 kHz fits 3 periods",
  );
  const full = T.tunerReading(tone({ f1: etHz(A0), B: pianoB(A0) }), 44100);
  assert.equal(full.lowResolution, false, "8192 samples = ~5 periods of A0");
});

test("detuned notes report the right cents (sharp and flat)", () => {
  for (let m = A0; m <= C8; m += 7) {
    for (const off of [-37, -23, -8, 12, 19, 41]) {
      const f1 = etHz(m) * Math.pow(2, off / 1200);
      const r = T.tunerReading(tone({ f1, B: pianoB(m), seed: m + off }), 44100);
      assert.ok(r, `${nameOf(m)} ${off}`);
      assert.equal(r.name, nameOf(m));
      assert.ok(Math.abs(r.cents - off) <= 2, `${nameOf(m)} ${off}c read ${r.cents.toFixed(2)}`);
      assert.ok(Math.abs(r.targetHz - etHz(m)) < 1e-9);
    }
  }
});

test("A4 is configurable: 432 tuning reads in tune at 432 and +31.8 c at 440", () => {
  for (let m = A0; m <= C8; m += 5) {
    const r = T.tunerReading(tone({ f1: etHz(m, 432), sr: 48000, B: pianoB(m) }), 48000, {
      a4Hz: 432,
    });
    assert.ok(r);
    assert.equal(r.name, nameOf(m), JSON.stringify(r));
    assert.equal(r.a4Hz, 432);
    assert.ok(Math.abs(r.cents) <= 2, `${nameOf(m)} @432 ${r.cents}`);
  }
  const a = T.tunerReading(tone({ f1: 440, maxK: 1 }), 44100, { a4Hz: 432 });
  assert.equal(a.name, "A4");
  assert.ok(Math.abs(a.cents - 1200 * Math.log2(440 / 432)) < 0.5);
  const b = T.tunerReading(tone({ f1: 432, maxK: 1 }), 44100);
  assert.equal(b.name, "A4");
  assert.ok(Math.abs(b.cents + 31.77) < 0.5);
});

test("silence and very quiet input give null", () => {
  assert.equal(T.tunerReading(new Float32Array(8192), 44100), null);
  const q = tone({ f1: 440 });
  for (let i = 0; i < q.length; i++) q[i] *= 0.001;
  assert.equal(T.tunerReading(q, 44100), null);
});

test("white noise gives null or low confidence", () => {
  let s = 7;
  const x = new Float32Array(8192);
  for (let i = 0; i < x.length; i++)
    x[i] = ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5) * 0.5;
  const r = T.tunerReading(x, 44100);
  assert.ok(r === null || r.confidence < 0.5, JSON.stringify(r));
});

test("stretch curve (APPROXIMATE Railsback stand-in): zero at A4, flat mid, flat bass, sharp treble", () => {
  const s = T.railsbackStretchCents;
  assert.equal(s(69), 0);
  assert.ok(Math.abs(s(21) + 25) < 1e-9, "A0 -25 c");
  assert.ok(Math.abs(s(108) - 30) < 1e-9, "C8 +30 c");
  for (let m = 57; m <= 81; m++)
    assert.ok(Math.abs(s(m)) <= 1, `A3..A5 within 1 c (${m}: ${s(m)})`);
  for (let m = A0; m < C8; m++) assert.ok(s(m + 1) >= s(m), "monotonic");
  assert.ok(Math.abs(s(108, 1.5) - 45) < 1e-9, "scale widens it");
});

test("stretch reading: off by default; when on, cents vs stretched target = ET cents - offset", () => {
  const plain = T.tunerReading(tone({ f1: etHz(100) }), 44100);
  assert.equal(plain.stretch, undefined);
  for (const m of [A0, 33, 45, 69, 84, 96, C8]) {
    const off = T.railsbackStretchCents(m);
    const f1 = etHz(m) * Math.pow(2, off / 1200); // a piano tuned exactly to the curve
    const r = T.tunerReading(tone({ f1, B: pianoB(m) }), 44100, { stretch: "railsback" });
    assert.equal(r.name, nameOf(m));
    assert.equal(r.stretch.label, "APPROXIMATE");
    assert.ok(Math.abs(r.stretch.offsetCents - off) < 1e-9);
    assert.ok(Math.abs(r.stretch.cents - (r.cents - off)) < 1e-6);
    assert.ok(Math.abs(r.stretch.cents) <= 2, `${nameOf(m)} stretched ${r.stretch.cents}`);
  }
});

test("legacy detectPitch() is untouched: still 80-1400 Hz, A440, no cents", () => {
  assert.equal(P.detectPitch(tone({ f1: 55, n: 1024 }), 44100), null);
  const r = P.detectPitch(tone({ f1: 440, n: 1024 }), 44100);
  assert.equal(r.name, "A4");
  assert.deepEqual(Object.keys(r).sort(), ["confidence", "hz", "midi", "name"]);
});
