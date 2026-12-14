/**
 * MEMBRANE EAR v0.1 (lib/audio/membrane.ts) — synthetic signals only:
 * no recording, no MIDI, no notes of anyone's songs.
 *
 *  1. ERB spacing: 32 centres 50 Hz-8 kHz, equal steps on the ERB-number scale,
 *     and a tone at a centre peaks in its own channel.
 *  2. Hair cell: steady levels are compressed (40 dB in -> well under 15 dB out),
 *     a step up overshoots then adapts back within ~50 ms, a step down undershoots.
 *  3. Low-band periodicity resolves D2 vs E2 (2 semitones) where place coding
 *     puts both in the same or a neighbouring channel.
 *  4. Roughness: a beating dyad inside one ERB reads rough; a pure tone and a
 *     wide dyad do not.
 *  5. Determinism and the .ice store round trip.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createJiti } from "jiti";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@/": resolve(root, "src") + "/" } });
const M = await jiti.import(resolve(root, "src/lib/audio/membrane.ts"));

const SR = 44100;
function tones(secs, parts) {
  const x = new Float32Array(Math.round(secs * SR));
  for (let n = 0; n < x.length; n++) {
    let v = 0;
    for (const [f, a] of parts) v += a * Math.sin((2 * Math.PI * f * n) / SR);
    x[n] = v;
  }
  return x;
}
const dbAmp = (db) => Math.pow(10, db / 20);
const nearestCh = (res, hz) => res.centresHz.reduce((b, c, i) => (Math.abs(c - hz) < Math.abs(res.centresHz[b] - hz) ? i : b), 0);
const cell = (res, ch, i) => M.cellDb(res, res.body[ch * res.cells + i]);
const cents = (a, b) => 1200 * Math.log2(a / b);
const sha = (b) => new Uint8Array(createHash("sha256").update(b).digest());

test("membrane: 32 ERB centres from 50 Hz to 8 kHz at equal ERB-number steps", () => {
  const { centres, edges, stepErb } = M.erbChannels();
  assert.equal(centres.length, 32);
  assert.equal(edges.length, 33);
  assert.ok(Math.abs(centres[0] - 50) < 1e-6 && Math.abs(centres[31] - 8000) < 1e-6);
  for (let i = 1; i < 32; i++) {
    const d = M.hzToErbNumber(centres[i]) - M.hzToErbNumber(centres[i - 1]);
    assert.ok(Math.abs(d - stepErb) < 1e-9, "equal ERB-number steps");
    // spacing in Hz is about one ERB (the step is ~1.01 Cams)
    const ratio = (centres[i] - centres[i - 1]) / M.erbHz(Math.sqrt(centres[i] * centres[i - 1]));
    assert.ok(ratio > 0.9 && ratio < 1.1, "spacing ~1 ERB at ch " + i + ": " + ratio.toFixed(3));
    assert.ok(edges[i] > centres[i - 1] && edges[i] < centres[i], "edge between centres");
  }
  assert.ok(Math.abs(M.erbHz(1000) - 132.639) < 1e-3, "Glasberg & Moore ERB(1 kHz)");
});

test("membrane: a tone at a channel centre peaks in that channel", () => {
  const { centres } = M.erbChannels();
  for (const ch of [6, 14, 24]) {
    const res = M.hearMembrane(tones(0.4, [[centres[ch], 0.05]]), SR);
    const lv = M.membraneLevelsAt(res, 380, 80);
    assert.equal(lv.indexOf(Math.max(...lv)), ch);
  }
});

test("membrane: hair-cell AGC compresses steady levels", () => {
  const out = [-60, -20].map((db) => {
    const res = M.hearMembrane(tones(0.5, [[1000, dbAmp(db)]]), SR);
    return Math.max(...M.membraneLevelsAt(res, 450, 80));
  });
  const d = out[1] - out[0];
  assert.ok(d > 3 && d < 15, "40 dB in -> " + d.toFixed(1) + " dB out");
});

test("membrane: a step up overshoots then adapts; a step down undershoots then recovers", () => {
  const n = SR;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = dbAmp(i < n / 2 ? -60 : -20) * Math.sin((2 * Math.PI * 1000 * i) / SR);
  const res = M.hearMembrane(x, SR);
  const ch = nearestCh(res, 1000);
  const on = 100; // cell index of the step (0.5 s at 200 Hz)
  const steady = cell(res, ch, on + 60);
  const peak = Math.max(cell(res, ch, on), cell(res, ch, on + 1), cell(res, ch, on + 2));
  assert.ok(peak - steady > 10, "onset overshoot " + (peak - steady).toFixed(1) + " dB");
  assert.ok(Math.abs(cell(res, ch, on + 10) - steady) <= 1.5, "adapted within 50 ms");
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = dbAmp(i < n / 2 ? -20 : -40) * Math.sin((2 * Math.PI * 1000 * i) / SR);
  const r2 = M.hearMembrane(y, SR);
  const steady2 = cell(r2, ch, on + 80);
  assert.ok(steady2 - cell(r2, ch, on + 2) > 5, "offset undershoot");
});

test("membrane: low-band periodicity separates D2 from E2 where place coding cannot", () => {
  const harm = (f0) => tones(1, [1, 2, 3, 4, 5, 6].map((k) => [f0 * k, 0.2 / k]));
  const D2 = 73.416, E2 = 82.407;
  const read = (f0) => {
    const res = M.hearMembrane(harm(f0), SR);
    const hz = [400, 600, 800].map((t) => M.bassPitchAt(res, t)?.hz ?? NaN);
    const pure = M.hearMembrane(tones(1, [[f0, 0.2]]), SR);
    const lv = M.membraneLevelsAt(pure, 800, 80);
    return { hz: hz.sort((a, b) => a - b)[1], placeCh: lv.indexOf(Math.max(...lv)) };
  };
  const d = read(D2), e = read(E2);
  assert.ok(Math.abs(cents(d.hz, D2)) < 20, "D2 read " + d.hz);
  assert.ok(Math.abs(cents(e.hz, E2)) < 20, "E2 read " + e.hz);
  assert.ok(Math.abs(cents(e.hz, d.hz) - 200) < 25, "two semitones apart");
  assert.ok(Math.abs(e.placeCh - d.placeCh) <= 1, "place peak: same or neighbouring channel");
  // one ERB near E2 is wider than the whole interval
  assert.ok(M.erbHz(E2) > E2 - D2);
});

test("membrane: silence and noise floors give no bass period", () => {
  const res = M.hearMembrane(new Float32Array(SR), SR);
  assert.equal(M.bassPitchAt(res, 600), null);
});

test("membrane: a beating dyad inside one ERB is rough; a pure tone and a wide dyad are not", () => {
  const rough = (parts) => M.membraneRoughAt(M.hearMembrane(tones(1, parts), SR), 800);
  const pure = rough([[1000, 0.1]]);
  const beat = rough([[1000, 0.1], [1070, 0.1]]);
  const wide = rough([[1000, 0.1], [1500, 0.1]]);
  assert.ok(pure < 0.05, "pure " + pure);
  assert.ok(beat > 0.3, "beating dyad " + beat);
  assert.ok(wide < 0.15, "wide dyad " + wide);
  assert.ok(beat > 4 * Math.max(pure, wide));
});

test("membrane: per-band onset novelty fires on an attack and stays near zero on a steady tone", () => {
  const n = SR;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = (i >= n / 2 ? 0.1 : 0) * Math.sin((2 * Math.PI * 440 * i) / SR) + (i >= n / 2 ? 0.05 : 0) * Math.sin((2 * Math.PI * 2500 * i) / SR);
  const res = M.hearMembrane(x, SR);
  const unit = 4.1;
  const atk = Math.max(...[505, 510, 515, 520].map((t) => M.membraneFluxAt(res, t, unit)));
  const steady = M.membraneFluxAt(res, 900, unit);
  assert.ok(atk > 0.3, "attack " + atk);
  assert.ok(steady < 0.02, "steady " + steady);
});

test("membrane: deterministic, and the .ice store round-trips with a body hash footer", () => {
  const x = tones(0.6, [[220, 0.1], [660, 0.05], [1990, 0.02]]);
  const a = M.hearMembrane(x, SR);
  const b = M.hearMembrane(x, SR);
  assert.deepEqual(Buffer.from(a.body.buffer), Buffer.from(b.body.buffer));
  const ice = M.encodeIce(a, { startIso: "2026-12-13T00:00:00Z", audioSha256: "0".repeat(64) }, sha);
  const d = M.decodeIce(ice);
  assert.equal(d.header.magic, "MEMB1");
  assert.equal(d.header.channels, 32);
  assert.equal(d.header.params.erb_edges.length, 33);
  assert.deepEqual(Buffer.from(d.body.buffer), Buffer.from(a.body.buffer));
  assert.deepEqual(Buffer.from(d.footer), Buffer.from(sha(new Uint8Array(a.body.buffer))));
  assert.equal(d.rough.length, a.rough.length);
  assert.ok(Math.abs(d.rough[5] - a.rough[5]) < 1e-6);
  // size: 32 channels x 200 cells/s, one byte each
  assert.equal(a.body.length, 32 * a.cells);
  assert.ok(Math.abs(a.cells - 0.6 * 200) <= 1);
});
