/**
 * GROOVE LAYER (2026-11-29) — the song kept as a picture of the sound.
 * Sealed trace of the heard shape: envelope, pitch contour, chroma over
 * time, bass chroma, flux/onset, four bands, left/right lean, at a 40 ms
 * hop, with scannable ribbons and a per-bar table. Synthetic chord frames
 * only; no audio, no answer key. Everything here is SOFT.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@/": resolve(root, "src") + "/" } });
const G = await jiti.import(resolve(root, "src/lib/hearing/groove.ts"));
const D = await jiti.import(resolve(root, "src/lib/hearing/digest.ts"));
const { emptyChart, buildChart } = await jiti.import(resolve(root, "src/lib/hearing/score.ts"));

const BEAT = 500; // 120 BPM
const BAR = 4 * BEAT;

/**
 * 8 bars: bars 1–4 C major, quieter, C4; bars 5–8 G major, louder, G4.
 * A song with a shape the groove should follow: pitch steps up, energy
 * steps up, chroma flips from C to G at the halfway bar.
 */
function grooveFrames() {
  const out = [];
  const end = 8 * BAR;
  for (let t = 0; t < end; t += 10) {
    const bi = Math.floor(t / BAR);
    const second = bi >= 4;
    const ch = new Array(12).fill(0);
    const bc = new Array(12).fill(0);
    const pcs = second ? [7, 11, 2] : [0, 4, 7];
    const w = [0.4, 0.3, 0.25];
    pcs.forEach((pc, i) => { ch[pc] = Math.max(ch[pc], w[i] ?? 0.12); });
    for (let p = 0; p < 12; p++) ch[p] += 0.01;
    bc[second ? 7 : 0] = 0.8;
    for (let p = 0; p < 12; p++) bc[p] += 0.02;
    const level = second ? 0.6 : 0.3;
    out.push({
      t_ms: t,
      left_ear: { level, bands: { 500: second ? 0.4 : 0.2, 1000: 0.1, 2000: 0.1, 4000: 0.1 }, onset: 0 },
      right_ear: { level, bands: { 500: second ? 0.4 : 0.2, 1000: 0.1, 2000: 0.1, 4000: 0.1 }, onset: 0 },
      binaural_measurement: { level_delta_L_minus_R: 0, itd_ms_R_minus_L: null },
      centroid_hz: second ? 1600 : 800, flux: 0.05, pitch_hz: null,
      midi: second ? 67 : 60, note: null,
      pitch_confidence: 0.9, harmonicity: 0,
      chroma: ch,
      bass_chroma: bc,
      vocal_likelihood: 0, vocal_gate: false,
    });
  }
  return { frames: out, beats: Array.from({ length: Math.floor(end / BEAT) }, (_, i) => i * BEAT) };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const mean = (xs) => xs.reduce((a, x) => a + x, 0) / Math.max(1, xs.length);
const countChar = (s, c) => [...s].filter((x) => x === c).length;

test("groove: sealed trace follows the heard shape", () => {
  const { frames, beats } = grooveFrames();
  const r = G.analyseGroove(frames, beats);
  assert.ok(r, "groove reading");
  assert.equal(r.label, "SOFT");
  assert.equal(r.status, "experimental-uncalibrated");
  assert.match(r.caveat, /never edits key, tempo, chords or sections/);
  assert.equal(r.hop_ms, 40);
  assert.equal(r.n_points, 400, `16 s at a 40 ms hop: ${r.n_points}`);
  assert.equal(r.duration_ms, 15990);

  // Pitch contour: C4 first half, G4 second half.
  const half = Math.floor(r.points.length / 2);
  assert.equal(median(r.points.slice(0, half).map((p) => p.pitch_midi)), 60);
  assert.equal(median(r.points.slice(half).map((p) => p.pitch_midi)), 67);
  assert.deepEqual(r.pitch_range, { low: 60, high: 67 });

  // Energy steps up at the halfway bar.
  assert.ok(
    mean(r.points.slice(half).map((p) => p.energy)) > mean(r.points.slice(0, half).map((p) => p.energy)),
    "second half louder",
  );

  // Chroma ribbon: C dominates the first half, G the second.
  const ribbonHalf = Math.floor(r.ribbons.chroma.length / 2);
  assert.ok(countChar(r.ribbons.chroma.slice(0, ribbonHalf), "C") > 0, `chroma ribbon starts C: ${r.ribbons.chroma}`);
  assert.ok(countChar(r.ribbons.chroma.slice(ribbonHalf), "G") > 0, `chroma ribbon ends G: ${r.ribbons.chroma}`);

  // Ribbons stay scannable.
  for (const [name, s] of Object.entries(r.ribbons)) {
    assert.ok(s.length <= 240, `${name} ribbon ${s.length} chars`);
  }
  assert.equal(r.ribbon_step_ms, 80, "400 points down-sampled to 200 chars = 80 ms steps");

  // Per-point chroma is a 12-digit string; the first point is a C chord.
  assert.match(r.points[0].chroma, /^\d{12}$/);
  assert.equal(G.topPitchClass(r.points[0].chroma), "C");
  assert.equal(G.topPitchClass(r.points[half].chroma), "G");

  // Bars: 8, same grid as sonar; chroma top and energy follow the shape.
  assert.equal(r.bars.length, 8, JSON.stringify(r.bars.map((b) => b.index)));
  assert.equal(r.bars[0].chroma_top, "C");
  assert.equal(r.bars[4].chroma_top, "G");
  assert.ok(r.bars[4].energy > r.bars[0].energy, "bar 5 louder than bar 1");
  assert.equal(r.bars[0].pitch_midi, 60);
  assert.equal(r.bars[4].pitch_midi, 67);
});

test("groove: too short to trace returns null; silence still seals", () => {
  const { frames, beats } = grooveFrames();
  assert.equal(G.analyseGroove(frames.slice(0, 40), beats), null, "40 frames is too short");
  const silent = frames.map((f) => ({
    ...f,
    left_ear: { ...f.left_ear, level: 0.02 },
    right_ear: { ...f.right_ear, level: 0.02 },
    midi: null,
    pitch_confidence: 0,
    chroma: new Array(12).fill(0),
    bass_chroma: new Array(12).fill(0),
  }));
  const r = G.analyseGroove(silent, beats);
  assert.ok(r, "silence still seals a trace");
  assert.ok(r.points.every((p) => p.pitch_midi === null), "nothing voiced");
  assert.equal(r.pitch_range, null);
  assert.ok(!r.ribbons.chroma.includes("C") && r.ribbons.chroma.includes("."), `silent chroma ribbon: ${r.ribbons.chroma}`);
  assert.ok(r.bars.every((b) => b.chroma_top === null), "no dominant pitch class in silence");
});

test("groove: digest carries the GROOVE block and reads it with SKELETON", () => {
  const { frames, beats } = grooveFrames();
  const groove = G.analyseGroove(frames, beats);
  const chart = { ...emptyChart(), groove, tempo_bpm: 120, beats };
  const map = {
    schema: "fox-ears-hearing-map-1.1", version: "fox-ears-0.3", title: "etude", source: { kind: "demo", name: "etude" },
    duration_ms: 16000, sample_interval_ms: 10, captured_at: "2026-11-29", frames: [], objects: [], conflicts: [],
    graph: { t_ms: [], energy: [], spatial: [], centroid_hz: [], onset: [], pitch_midi: [], vocal: [], tension: [], degree: [], band_500: [], band_1000: [], band_2000: [], band_4000: [] },
    chart, grammar: { cue_hierarchy: [], break_conditions: [], persistence_conditions: [], conflict_rule: "" },
  };
  const digest = D.digestMap(map);
  assert.match(digest, /======== GROOVE \(SOFT · EXPERIMENTAL · UNCALIBRATED\) ========/);
  assert.match(digest, /energy\s+4+9+/); // quieter first half (4), louder second (9)
  assert.match(digest, /GROOVE BY BAR \(SOFT/);
  assert.match(digest, /b {2}1 0:00\.0 {2}E=0\.30/);
  assert.match(digest, /Read GROOVE and SKELETON together/);
  assert.match(digest, /SONAR, BAR BRIEF and GROOVE are SOFT re-readings/);

  // No groove at all: the block says so instead of crashing.
  const noGroove = D.digestMap({ ...map, chart: { ...emptyChart() } });
  assert.match(noGroove, /GROOVE \(SOFT · EXPERIMENTAL · UNCALIBRATED\) ========\n- unmeasured/);
});

test("groove: buildChart seals the trace and stays deterministic", () => {
  const { frames } = grooveFrames();
  const lyrics = { source: "none", text: "", lines: [] };
  const a = buildChart(frames, lyrics);
  const b = buildChart(frames, lyrics);
  assert.ok(a.groove, "chart carries the groove");
  assert.equal(a.groove.n_points, 400);
  assert.equal(JSON.stringify(a), JSON.stringify(b), "same frames, same chart");
  assert.ok(a.groove.points.every((p) => p.t_ms >= 0 && p.t_ms < 16000));
});

test("groove: brightness ribbon uses the song's own range (review fix 2026-12-01)", () => {
  const { frames, beats } = grooveFrames();
  // Both halves sit high in absolute terms (3 kHz, then 5 kHz): the old absolute
  // 100–8000 Hz scale put both near 7–8. Relative scaling must still show the step.
  for (const f of frames) f.centroid_hz = f.t_ms < 8 * 1000 ? 3000 : 5000;
  const r = G.analyseGroove(frames, beats);
  const b = r.ribbons.brightness;
  const half = Math.floor(b.length / 2);
  const first = b.slice(0, half - 2).split("").map(Number);
  const second = b.slice(half + 2).split("").map(Number);
  assert.ok(Math.max(...first) <= 1, `first half dark: ${b}`);
  assert.ok(Math.min(...second) >= 8, `second half bright: ${b}`);
  // Bars still report real Hz.
  assert.ok(r.bars[0].brightness_hz >= 2900 && r.bars[0].brightness_hz <= 3100);
  assert.ok(r.bars[7].brightness_hz >= 4900 && r.bars[7].brightness_hz <= 5100);
});
