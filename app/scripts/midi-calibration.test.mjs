/**
 * MIDI calibration guards (2026-12-04). Arch exported real MIDI and stems for
 * two of Taylor's BandLab sessions; scoring the headless map against the exact
 * notes found four systematic failures. These tests rebuild each failure from
 * synthetic frames only: no recording, no MIDI and no notes of Taylor's songs
 * are in here (the progressions below are textbook loops).
 *
 *  1. Key: the profile picked a key that shares most notes with the true one
 *     while the key-free triads pointed at the true tonic (Bb major read as
 *     D minor; A minor read as C major; E minor read as G major).
 *  2. A drum stem got a key and chords (one chord 326 s long).
 *  3. A chord was held across a 27 s rest in the part.
 *  4. A wide-stereo instrument stem was marked 84 % vocal on the centre-blind path.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@/": resolve(root, "src") + "/" } });
const K = await jiti.import(resolve(root, "src/lib/hearing/keyResolve.ts"));
const { estimateKeyDetailed, harmonyHome, rankKeys, accumulateProfile } = K;
const { tonalEvidence } = await jiti.import(resolve(root, "src/lib/audio/chroma.ts"));
const { inferChords } = await jiti.import(resolve(root, "src/lib/hearing/chords.ts"));
const { vocalMask, isCentreBlind, levelModulationDb } = await jiti.import(resolve(root, "src/lib/audio/vocal.ts"));

const PCN = { C: 0, D: 2, Eb: 3, E: 4, F: 5, G: 7, A: 9, Bb: 10, B: 11 };
const triad = (sym) => {
  const minor = sym.endsWith("m");
  const r = PCN[minor ? sym.slice(0, -1) : sym];
  return [r, (r + (minor ? 3 : 4)) % 12, (r + 7) % 12];
};

/**
 * One chord per bar on the 10 ms grid. Upper partials leak into the chroma the
 * way a real instrument's do (fifth above each note at 0.35, major third two
 * octaves up at 0.2), which is what lets a profile drift to a neighbour key.
 * `bass`: false = no bass part (a pad stem), so the bass chroma is flat noise.
 */
function loop(prog, { barMs = 3000, bars = 24, bass = true, rest = null, level = 0.4 } = {}) {
  const frames = [];
  for (let x = 0; x < barMs * bars; x += 10) {
    const k = Math.floor(x / barMs);
    const silent = rest && x >= rest[0] && x < rest[1];
    const ch = new Array(12).fill(0);
    const b = new Array(12).fill(0.04);
    if (!silent) {
      for (const p of triad(prog[k % prog.length])) {
        ch[p] += 1;
        ch[(p + 7) % 12] += 0.35;
        ch[(p + 4) % 12] += 0.2;
      }
      if (bass) b[triad(prog[k % prog.length])[0]] = 0.6;
    }
    const s = ch.reduce((a, v) => a + v, 0);
    const lv = silent ? 0.0005 : level;
    frames.push({
      t_ms: x,
      chroma: s ? ch.map((v) => v / s) : ch,
      bass_chroma: b,
      left_ear: { level: lv, bands: {}, onset: 0 },
      right_ear: { level: lv, bands: {}, onset: 0 },
      pitch_hz: null,
      midi: null,
      pitch_confidence: 0,
    });
  }
  return frames;
}
const label = (est) => `${est.key?.tonic} ${est.key?.mode}`;

test("harmony home: a loop that opens on its minor tonic is read in the minor, not its relative major", () => {
  for (const [prog, want] of [
    [["Am", "F", "C", "G"], "A minor"],
    [["Em", "C", "G", "D"], "E minor"],
  ]) {
    const frames = loop(prog);
    const est = estimateKeyDetailed(frames, [], { barMs: 3000 });
    const profileTop = rankKeys(accumulateProfile(frames).mixed)[0];
    assert.equal(label(est), want, `${prog.join(" ")}: got ${label(est)} (${est.note}); profile top pc ${profileTop.pc} ${profileTop.mode}`);
  }
});

test("harmony home: a major loop is not moved to its relative minor", () => {
  for (const [prog, want] of [
    [["G", "C", "D", "Em"], "G major"],
    [["D", "G", "A", "D"], "D major"],
    [["F", "Bb", "C", "F", "Dm", "Bb", "C", "F"], "F major"],
  ]) {
    const est = estimateKeyDetailed(loop(prog), [], { barMs: 3000 });
    assert.equal(label(est), want, `${prog.join(" ")}: ${est.note}`);
  }
});

test("harmony home: I-V-vi-IV with no bass part keeps the major tonic (Bb, not D minor or G minor)", () => {
  const est = estimateKeyDetailed(loop(["Bb", "F", "Gm", "Eb"], { bass: false }), [], { barMs: 3000 });
  assert.equal(est.key?.tonic === "A#" || est.key?.tonic === "Bb", true, `${label(est)}: ${est.note}`);
  assert.equal(est.key?.mode, "major");
});

test("harmony home: abstains on a weak profile instead of re-deciding it", () => {
  const top = { pc: 0, mode: "major", corr: 0.3 };
  assert.equal(harmonyHome(loop(["C", "G"]), [top], top), null);
});

test("tonal evidence: a mostly unpitched stem has none; pitched stems and speech-like gaps do", () => {
  const pitched = loop(["C", "F", "G", "C"]);
  assert.equal(tonalEvidence(pitched.map((f) => ({ chroma: f.chroma, level: f.left_ear.level }))).ok, true);
  // Drum-like: loud frames, but only one in four carries any chroma.
  const drums = pitched.map((f, i) => ({ chroma: i % 4 === 0 ? f.chroma : new Array(12).fill(0), level: 0.5 }));
  const t = tonalEvidence(drums);
  assert.equal(t.ok, false, t.note);
  // Quiet frames do not count against a pitched clip (pauses between phrases).
  const gappy = pitched.map((f, i) => (i % 3 === 0 ? { chroma: new Array(12).fill(0), level: 0.001 } : { chroma: f.chroma, level: 0.4 }));
  assert.equal(tonalEvidence(gappy).ok, true);
});

test("chords: no chord is held across a rest in the part", () => {
  // 24 bars of 3 s with the part silent from 30 s to 57 s, like the 27 s gap in the exported lane.
  const frames = loop(["C", "F", "G", "C"], { rest: [30000, 57000] });
  const ev = inferChords(frames, { tonic: "C", mode: "major", confidence: 0.9 }, []);
  assert.ok(ev.length > 0);
  for (const c of ev) {
    const a = c.t_ms;
    const b = c.t_ms + c.dur_ms;
    const overlap = Math.max(0, Math.min(b, 57000) - Math.max(a, 30000));
    assert.ok(overlap <= 2500, `${c.symbol} ${a}-${b} ms covers ${overlap} ms of the rest`);
  }
  const longest = Math.max(...ev.map((c) => c.dur_ms));
  assert.ok(longest < 12000, `longest chord ${longest} ms`);
});

test("vocal: a steady wide harmonic source is not a voice; the same source with phrase breaks is", () => {
  // Centre-blind (side about -2 dB), loud and harmonic (5 peaks): the cues #21 accepted.
  const steady = Array.from({ length: 300 }, (_, i) => ({ sideDb: -2 + ((i * 7) % 5) * 0.2, midDb: 40 + ((i * 3) % 4) * 0.3, peaks: 5 }));
  assert.equal(isCentreBlind(steady), true);
  assert.equal(vocalMask(steady).filter(Boolean).length, 0, "held wide instrument stays off");
  // Same features, but the level drops 20 dB for 0.4 s every 1.6 s (breaths, phrase ends).
  const phrased = steady.map((f, i) => (i % 20 >= 15 ? { ...f, midDb: 20, peaks: 1 } : f));
  const m = vocalMask(phrased);
  const on = phrased.map((f, i) => i % 20 < 15);
  const hit = on.filter((v, i) => v && m[i]).length / on.filter(Boolean).length;
  assert.ok(hit >= 0.8, `phrased voice covered ${(hit * 100).toFixed(0)} %`);
  const mod = levelModulationDb(phrased.map((f) => f.midDb));
  assert.ok(mod[100] > 10, `movement ${mod[100]} dB`);
});
