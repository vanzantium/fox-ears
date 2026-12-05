// Deterministic fixtures for the Fox Ears vocal cues (tuning pass 1, 2026-11-14).
// Runs under Node type-stripping; no bundler or audio files needed.
import test from "node:test";
import assert from "node:assert/strict";
import { vocalFeatures, vocalCuesPass, vocalMask, isCentreBlind, VOCAL_TUNING } from "../src/lib/audio/vocal.ts";

const SR = 44100;
const N = 2048;

function tone({ f0, harmonics, panL = 1, panR = 1, amp = 0.2 }) {
  const L = new Float32Array(N);
  const R = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let v = 0;
    for (let h = 1; h <= harmonics; h++) v += Math.sin((2 * Math.PI * f0 * h * i) / SR) / h;
    L[i] = v * amp * panL;
    R[i] = v * amp * panR;
  }
  return { L, R };
}

test("centred harmonic voice-like tone passes the vocal cues", () => {
  const { L, R } = tone({ f0: 150, harmonics: 16 });
  const f = vocalFeatures(L, R, SR);
  assert.ok(f.peaks >= VOCAL_TUNING.minPeaks, `peaks ${f.peaks}`);
  assert.ok(f.sideDb < VOCAL_TUNING.centreDb, `side ${f.sideDb}`);
  assert.equal(vocalCuesPass(f, f.midDb), true);
});

test("a lone centred sine is not a voice", () => {
  const { L, R } = tone({ f0: 980, harmonics: 1 });
  const f = vocalFeatures(L, R, SR);
  assert.equal(vocalCuesPass(f, f.midDb), false, `peaks ${f.peaks}`);
});

test("a hard-panned harmonic tone is not a centre vocal", () => {
  const { L, R } = tone({ f0: 150, harmonics: 16, panL: 1, panR: 0.1 });
  const f = vocalFeatures(L, R, SR);
  assert.equal(vocalCuesPass(f, f.midDb), false, `side ${f.sideDb}`);
});

test("vocal mask drops runs shorter than the minimum", () => {
  const on = { sideDb: -15, midDb: 40, peaks: 8 };
  const off = { sideDb: 0, midDb: 10, peaks: 1 };
  const feats = [...Array(20).fill(off), ...Array(3).fill(on), ...Array(20).fill(off), ...Array(12).fill(on), ...Array(20).fill(off)];
  const m = vocalMask(feats);
  assert.equal(m.slice(20, 23).some(Boolean), false);
  assert.ok(m.slice(45, 53).every(Boolean));
});

test("vocal mask holds a phrase through a dip that the old hard gate would have cut", () => {
  const on = { sideDb: -15, midDb: 40, peaks: 8 };
  const off = { sideDb: 0, midDb: 10, peaks: 1 };
  // A held phrase whose centre cue drifts to a borderline -6 dB for ~0.4 s (a wider double or a quiet moment).
  const dip = { sideDb: -6, midDb: 40, peaks: 8 };
  const feats = [...Array(20).fill(off), ...Array(25).fill(on), ...Array(40).fill(dip), ...Array(25).fill(on), ...Array(20).fill(off)];
  const hard = feats.map((f) => vocalCuesPass(f, 40));
  assert.equal(hard.slice(45, 85).some(Boolean), false, "the hard AND drops the dip");
  const m = vocalMask(feats);
  assert.ok(m.slice(25, 105).every(Boolean), "hysteresis keeps one phrase");
  assert.equal(m.slice(0, 15).some(Boolean), false);
  assert.equal(m.slice(115).some(Boolean), false);
});

// 2026-12-02, Riven's raw phone recordings: talk-98 (98 s of clear speech)
// read as no voice at all. Its side/mid sat at -3.5 dB median (p10 -4.7, p90
// -0.9): a phone's two mics are decorrelated, so nothing is "centred" and the
// fixed -7 dB centre cue blocked every frame.

/** Deterministic wobble so the fixtures are not flat lines. */
const wobble = (i, amp) => amp * Math.sin(i * 1.7) * Math.cos(i * 0.31);

function phoneTalk() {
  // 12 s at 80 ms: 1.2 s syllable groups with 0.4 s pauses, side ~ -3.5 dB throughout.
  const feats = [];
  const speech = [];
  for (let i = 0; i < 150; i++) {
    const on = i % 20 < 15;
    speech.push(on);
    feats.push({ sideDb: -3.5 + wobble(i, 1.2), midDb: on ? 40 + wobble(i, 2) : 18, peaks: on ? 9 : 1 });
  }
  return { feats, speech };
}

test("phone stereo: a clip with no usable centre skips the centre cue instead of going silent", () => {
  const { feats, speech } = phoneTalk();
  assert.equal(isCentreBlind(feats), true);
  // The per-frame hard gate (centre cue at -7 dB) still blocks every frame:
  assert.equal(feats.some((f) => vocalCuesPass(f, 40)), false, "fixed centre cue is blind here");
  const m = vocalMask(feats);
  const hits = speech.filter((on, i) => on && m[i]).length;
  const speechN = speech.filter(Boolean).length;
  assert.ok(hits / speechN >= 0.8, `speech covered ${hits}/${speechN}`);
  const falsePause = speech.filter((on, i) => !on && m[i]).length;
  assert.ok(falsePause <= 0.5 * speech.filter((on) => !on).length, `pauses marked ${falsePause}`);
});

test("phone stereo: a studio mix keeps the centre cue (wide instrumental frames stay off)", () => {
  // Median side about -9 dB, like the four reference songs (-7.8 to -9.2).
  const feats = [];
  for (let i = 0; i < 150; i++) {
    const vocal = i < 100;
    feats.push(vocal ? { sideDb: -12 + wobble(i, 1), midDb: 40, peaks: 9 } : { sideDb: -4 + wobble(i, 1), midDb: 40, peaks: 9 });
  }
  assert.equal(isCentreBlind(feats), false);
  const m = vocalMask(feats);
  assert.ok(m.slice(10, 95).every(Boolean), "centred vocal on");
  assert.equal(m.slice(110).some(Boolean), false, "wide, loud, harmonic instrumental stays off");
});

test("phone stereo: a decorrelated two-mic voice really measures wide", () => {
  // Same harmonic source reaching two mics ~0.6 ms apart: the side channel
  // carries most of the upper harmonics, so side/mid lands near 0 dB.
  const L = new Float32Array(N);
  const R = new Float32Array(N);
  const lag = Math.round(0.0006 * SR);
  for (let i = 0; i < N; i++) {
    const at = (k) => { let v = 0; for (let h = 1; h <= 16; h++) v += Math.sin((2 * Math.PI * 150 * h * k) / SR) / h; return v * 0.2; };
    L[i] = at(i);
    R[i] = at(i - lag);
  }
  const f = vocalFeatures(L, R, SR);
  assert.ok(f.sideDb > VOCAL_TUNING.wideSideDb, `side ${f.sideDb} dB`);
  assert.equal(vocalCuesPass(f, f.midDb), false, "the fixed centre cue rejects it");
  assert.equal(isCentreBlind(Array(10).fill(f)), true);
  assert.ok(f.peaks >= VOCAL_TUNING.minPeaksMono, `peaks ${f.peaks}`);
  // 2026-12-04: a frame copied 20 times is a held tone, and a held wide
  // harmonic tone is what a wide instrument stem looks like (Arch's Dirt and
  // Herbs lane 03, marked 84 % vocal by this path). The centre-blind path now
  // asks for the level movement a voice has (VOCAL_TUNING.modDb), so the held
  // copy stays off and the same voice with breaths between phrases is heard.
  assert.equal(vocalMask(Array(20).fill(f)).some(Boolean), false, "a held copy of the frame is not a voice");
  const breath = { ...f, midDb: f.midDb - 25, peaks: 1 };
  const phrased = Array.from({ length: 60 }, (_, i) => (i % 20 < 15 ? f : breath));
  const m = vocalMask(phrased);
  const on = phrased.map((_, i) => i % 20 < 15);
  const hit = on.filter((v, i) => v && m[i]).length / on.filter(Boolean).length;
  assert.ok(hit >= 0.8, `the chart mask hears it between breaths (${(hit * 100).toFixed(0)} %)`);
});

// 2026-12-02: the section and key layers build this mask on the 10 ms grid.
// The smoothing was counted in frames (7-frame median, 6-frame minimum run,
// tuned on 80 ms frames), so on the grid it shrank to 70 ms and 60 ms and the
// mask came out in 0.16-0.33 s pieces. With frameMs it covers the same time.
test("vocal mask smooths the same time span on the 10 ms grid as on 80 ms frames", () => {
  const on = { sideDb: -15, midDb: 40, peaks: 8 };
  const off = { sideDb: 0, midDb: 10, peaks: 1 };
  // Phrases with a 240 ms blip of noise between them and a 240 ms false start.
  const feats80 = [
    ...Array(20).fill(off), ...Array(3).fill(on), ...Array(20).fill(off),
    ...Array(30).fill(on), ...Array(2).fill(off), ...Array(30).fill(on), ...Array(20).fill(off),
  ];
  const grid = feats80.flatMap((f) => Array(8).fill(f));
  const m80 = vocalMask(feats80);
  const mGrid = vocalMask(grid, { frameMs: 10 });
  const agree = mGrid.filter((v, i) => v === m80[Math.floor(i / 8)]).length / mGrid.length;
  assert.ok(agree >= 0.98, `grid mask agrees with the 80 ms mask on ${(agree * 100).toFixed(1)} % of frames`);
  const runs = (m) => m.reduce((n, v, i) => n + (v && !m[i - 1] ? 1 : 0), 0);
  assert.equal(runs(mGrid), runs(m80), "same phrases");
  assert.equal(mGrid.slice(20 * 8, 23 * 8).some(Boolean), false, "the 240 ms false start is dropped on the grid too");
  // Without frameMs the grid mask keeps the 240 ms blip: the old behaviour.
  assert.ok(vocalMask(grid).slice(20 * 8, 23 * 8).some(Boolean), "counted in grid frames, the blip survived");
});

test("phone stereo: quiet speech at 4-7 harmonic peaks is heard; mono still wants 8; a lone tone stays off", () => {
  // talk-98 had 58 % of frames at >= 4 peaks but only 12 % at >= 8. The centre-blind path skips the
  // centre cue and keeps the ordinary 4-peak check; only a truly mono source needs 8.
  const speechFeats = [];
  const speech = [];
  for (let i = 0; i < 150; i++) {
    const on = i % 20 < 15;
    speech.push(on);
    speechFeats.push({ sideDb: -3.5 + wobble(i, 1.2), midDb: on ? 40 + wobble(i, 2) : 18, peaks: on ? 5 + (i % 3) : 1 });
  }
  assert.equal(isCentreBlind(speechFeats), true);
  const m = vocalMask(speechFeats);
  const hits = speech.filter((on, i) => on && m[i]).length;
  assert.ok(hits / speech.filter(Boolean).length >= 0.8, `quiet speech at 5-7 peaks covered ${hits}`);

  // The same peak counts on a true mono source (side far below -35 dB) are not enough: 8 still applies.
  const mono = speechFeats.map((f) => ({ ...f, sideDb: -50 }));
  assert.equal(isCentreBlind(mono), false);
  assert.equal(vocalMask(mono).some(Boolean), false, "mono keeps the 8-peak requirement");

  // A wide-stereo clip of a lone tone (1-2 peaks) is still not a voice.
  const tone = speechFeats.map((f, i) => ({ sideDb: -3.5 + wobble(i, 1.2), midDb: 40, peaks: 2 }));
  assert.equal(isCentreBlind(tone), true);
  assert.equal(vocalMask(tone).some(Boolean), false, "a narrow tone on a wide clip is not a voice");
});
