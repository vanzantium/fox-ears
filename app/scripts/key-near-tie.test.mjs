/**
 * Key near-tie guard (2026-12-02). Riven's raw-recording run: on the campfire
 * take the #20 vocal gate moved the first section cut from 14 s to 12 s and the
 * headline key flipped from G major to B minor (both r 0.66), while the chords
 * stayed G Am G D C G D C Bm G. Synthetic frames only; no audio, no answer key.
 *
 * The rule under test: a section cut moving by a few seconds must not change
 * the headline key. A near-tie is split on evidence that ignores section cuts
 * (the song's own triads, then a cut-free profile).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@/": resolve(root, "src") + "/" } });
const K = await jiti.import(resolve(root, "src/lib/hearing/keyResolve.ts"));
const { estimateKeyDetailed, windowTriads, triadFit, startingKey, rankKeys, accumulateProfile, introEndMs, KEY_TUNING } = K;

const B = 11, D = 2, E = 4, Fs = 6, G = 7, A = 9;
const TRIADS = { G: [7, 11, 2], Am: [9, 0, 4], D: [2, 6, 9], C: [0, 4, 7], Bm: [11, 2, 6] };
const CAMPFIRE = "G Am G D C G D C Bm G".split(" ");

/**
 * Campfire-shaped take on the 10 ms grid: soft strummed triads under a louder
 * sung line that sits on B, D and F# (the notes G major and B minor share).
 */
function campfire({ sung, chordMs = 2600, voice = 1, guitar = 0.35, reps = 2 }) {
  const seq = [];
  for (let i = 0; i < reps; i++) seq.push(...CAMPFIRE);
  seq.push("G");
  const regs = [];
  let t = 0;
  for (const c of seq) {
    regs.push({ from: t, until: t + chordMs, c });
    t += chordMs;
  }
  const frames = [];
  for (let x = 0; x < t; x += 10) {
    const r = regs.find((q) => x >= q.from && x < q.until);
    const ch = new Array(12).fill(0.02);
    const b = new Array(12).fill(0.03);
    TRIADS[r.c].forEach((pc, i) => { ch[pc] += guitar * [1, 0.7, 0.6][i]; });
    b[TRIADS[r.c][0]] = 0.6;
    const notes = sung[r.c] ?? [];
    if (notes.length) ch[notes[Math.floor(((x - r.from) / (r.until - r.from)) * notes.length)]] += voice;
    frames.push({ t_ms: x, chroma: ch, bass_chroma: b, pitch_hz: null, midi: null, pitch_confidence: 0 });
  }
  return { frames, end: t };
}

/** Sung line that put the old reader on B minor for cuts at 12-13 s and G major otherwise. */
const SUNG_EDGE = { G: [D, B], Am: [E, B], D: [Fs, D], C: [E, B], Bm: [B, Fs] };
/** Heavier B/F# line: the profile leans B minor at every cut, the chords are still G major. */
const SUNG_HEAVY = { G: [B, B, D], Am: [B, A], D: [Fs, Fs, A], C: [B, A], Bm: [Fs, D, B] };

const label = (est) => `${est.key?.tonic} ${est.key?.mode}`;
const cutSections = (cut, end) => [
  { t_start_ms: 0, t_end_ms: cut, label: "A" },
  { t_start_ms: cut, t_end_ms: end, label: "B" },
];

test("near-tie: campfire chords stay G major for every first-section cut from 9 to 15 s", () => {
  for (const sung of [SUNG_EDGE, SUNG_HEAVY]) {
    for (const chordMs of [2400, 2600, 2800]) {
      const { frames, end } = campfire({ sung, chordMs });
      const seen = new Map();
      for (let cut = 9000; cut <= 15000; cut += 500) {
        seen.set(cut, label(estimateKeyDetailed(frames, cutSections(cut, end), { barMs: 2000 })));
      }
      seen.set("none", label(estimateKeyDetailed(frames, [], { barMs: 2000 })));
      const keys = new Set(seen.values());
      assert.deepEqual([...keys], ["G major"], `chord ${chordMs} ms: ${[...seen].map(([c, k]) => `${c}=${k}`).join(" ")}`);
    }
  }
});

test("near-tie: the 12 s vs 14 s cut that flipped the real take now agrees, with the tie reported", () => {
  const { frames, end } = campfire({ sung: SUNG_EDGE });
  // The fixture really is a near-tie whose profile winner moves with the cut.
  const lastT = frames[frames.length - 1].t_ms;
  const top = (cut) => {
    const introEnd = introEndMs(cutSections(cut, end), lastT);
    const r = rankKeys(accumulateProfile(frames, { introEnd }).mixed)[0];
    return `${r.pc}/${r.mode}`;
  };
  assert.notEqual(top(12000), top(14000), "profile winner moves with the cut (the old failure)");

  const at12 = estimateKeyDetailed(frames, cutSections(12000, end), { barMs: 2000 });
  const at14 = estimateKeyDetailed(frames, cutSections(14000, end), { barMs: 2000 });
  assert.equal(label(at12), "G major", at12.note);
  assert.equal(label(at14), "G major", at14.note);
  assert.equal(at12.status, "RESOLVED", "the triads settle it");
  assert.equal(at12.detail.near_tie?.by, "triad_fit");
  // Everything the decision reads is cut-free; only the reported sectioned corr differs.
  const cutFree = (t) => ({ ...t, candidates: t.candidates.map(({ corr: _corr, ...rest }) => rest) });
  assert.deepEqual(cutFree(at12.detail.near_tie), cutFree(at14.detail.near_tie), "same tie evidence whatever the cut");
  assert.match(at12.note, /^near-tie: .*→ G major on triad fit/);
  assert.equal(at12.detail.mode_tag?.name ?? null, null, "no Phrygian colour from reading C natural against B");
});

test("near-tie: window triads ignore section cuts and fit G major over B minor", () => {
  const { frames } = campfire({ sung: SUNG_EDGE });
  const triads = windowTriads(frames);
  assert.equal(triads.length, Math.ceil(frames.length * 10 / KEY_TUNING.triadWinMs));
  const g = triadFit(triads, G, "major");
  const bm = triadFit(triads, B, "minor");
  assert.ok(g - bm >= KEY_TUNING.triadMargin, `G ${g} vs Bm ${bm}`);
  // Am and C are not diatonic to B minor; that is what the profile alone missed.
  assert.ok(triads.some((t) => t.root === 0 && t.quality === "maj"), "C major windows are read");
});

test("near-tie: triads that cannot split it fall back to the cut-free profile and say UNRESOLVED", () => {
  // A D / G two-chord vamp, 2 s each: G major (I-V) and D major (IV-I) fit the
  // same triads and each tonic chord gets the same time, so the triads are a
  // dead heat. The cut-free profile breaks it, and the status stays honest.
  const frames = [];
  for (let t = 0; t < 24000; t += 10) {
    const pcs = Math.floor(t / 2000) % 2 ? [7, 11, 2] : [2, 6, 9];
    const ch = new Array(12).fill(0.02);
    pcs.forEach((pc, i) => { ch[pc] += [0.4, 0.27, 0.23][i]; });
    const b = new Array(12).fill(0.03);
    b[pcs[0]] = 0.7;
    frames.push({ t_ms: t, chroma: ch, bass_chroma: b, pitch_hz: null, midi: null, pitch_confidence: 0 });
  }
  const start = startingKey(frames, rankKeys(accumulateProfile(frames, {}).mixed));
  assert.ok(start.tie, "D/G vamp is a near-tie");
  assert.equal(start.tie.by, "stable_profile", JSON.stringify(start.tie));
  const [a, b] = start.tie.candidates;
  assert.equal(a.triad_fit, b.triad_fit, "triads are a dead heat");
  for (const cut of [4000, 6000]) {
    const est = estimateKeyDetailed(frames, cutSections(cut, 24000));
    assert.equal(est.status, "UNRESOLVED", est.note);
    assert.equal(label(est), `${start.tie.winner.tonic} ${start.tie.winner.mode}`, est.note);
    assert.match(est.note, /triads could not split it/);
  }
});

test("near-tie: a clear profile lead is left alone (no tie, no split)", () => {
  const frames = [];
  for (let t = 0; t < 24000; t += 10) {
    const pcs = [[0, 4, 7], [5, 9, 0], [7, 11, 2], [0, 4, 7]][Math.floor(t / 2000) % 4];
    const ch = new Array(12).fill(0.02);
    pcs.forEach((pc, i) => { ch[pc] += [0.4, 0.27, 0.23][i]; });
    const b = new Array(12).fill(0.03);
    b[pcs[0]] = 0.7;
    frames.push({ t_ms: t, chroma: ch, bass_chroma: b, pitch_hz: null, midi: null, pitch_confidence: 0 });
  }
  const est = estimateKeyDetailed(frames, cutSections(4000, 24000));
  assert.equal(label(est), "C major");
  assert.equal(est.detail.near_tie, undefined);
  assert.equal(est.detail.profile_split, undefined);
  assert.doesNotMatch(est.note, /near-tie|cut-free/);
});

test("near-tie: a sectioned profile can move the start key only by a clear lead the triads allow", () => {
  // Em / G vamp: the cut-free profile says E minor clearly; the triads fit
  // E minor and G major equally (Em and G are diatonic to both, each tonic
  // gets half the time). Feed startingKey sectioned rankings that lean G.
  const frames = [];
  for (let t = 0; t < 24000; t += 10) {
    const pcs = Math.floor(t / 2000) % 2 ? [7, 11, 2] : [4, 7, 11];
    const ch = new Array(12).fill(0.02);
    pcs.forEach((pc, i) => { ch[pc] += [0.4, 0.27, 0.23][i]; });
    const b = new Array(12).fill(0.03);
    b[pcs[0]] = 0.7;
    frames.push({ t_ms: t, chroma: ch, bass_chroma: b, pitch_hz: null, midi: null, pitch_confidence: 0 });
  }
  const stable = rankKeys(K.stableProfile(frames).mixed);
  assert.equal(`${stable[0].pc} ${stable[0].mode}`, `${E} minor`);
  const em = stable[0].corr;
  const leaning = (lead) =>
    stable.map((r) => (r.pc === G && r.mode === "major" ? { ...r, corr: em + lead } : r)).sort((x, y) => y.corr - x.corr);

  const small = startingKey(frames, leaning(0.01));
  assert.equal(`${small.pick.pc} ${small.pick.mode}`, `${E} minor`, small.note);
  assert.equal(small.split?.used, "stable");
  assert.match(small.note, /kept cut-free E minor over G major/);

  const clear = startingKey(frames, leaning(0.05));
  assert.equal(`${clear.pick.pc} ${clear.pick.mode}`, `${G} major`, clear.note);
  assert.equal(clear.split?.used, "sectioned");
  assert.match(clear.note, /intro cut favours G major over cut-free E minor/);

  // B minor leading by the same clear margin is refused: Em and G windows are not B minor's tonic and G is VI only.
  const bm = stable.map((r) => (r.pc === B && r.mode === "minor" ? { ...r, corr: em + 0.05 } : r)).sort((x, y) => y.corr - x.corr);
  const refused = startingKey(frames, bm);
  assert.equal(`${refused.pick.pc} ${refused.pick.mode}`, `${E} minor`, refused.note);
  assert.match(refused.note, /triad fit/);
});
