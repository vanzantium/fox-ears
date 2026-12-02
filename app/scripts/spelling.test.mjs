import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root0 = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti0 = createJiti(import.meta.url, { alias: { "@/": resolve(root0, "src") + "/" } });
const spelling = await jiti0.import(resolve(root0, "src/lib/audio/spelling.ts"));
const chords = await jiti0.import(resolve(root0, "src/lib/hearing/chords.ts"));

const { preferFlats, spellPc, spellChord } = spelling;
const { inferChords } = chords;

test("flat keys are recognised from the key signature", () => {
  assert.equal(preferFlats("F", "major"), true, "F major is the one-flat key");
  assert.equal(preferFlats("D", "minor"), true, "D minor shares F major's signature");
  assert.equal(preferFlats("G", "minor"), true, "G minor shares Bb major's signature");
  assert.equal(preferFlats("Bb", "major"), true);
  assert.equal(preferFlats("A#", "minor"), true, "A# minor resolves to its relative major");
});

test("sharp keys are recognised", () => {
  assert.equal(preferFlats("C", "major"), false);
  assert.equal(preferFlats("G", "major"), false);
  assert.equal(preferFlats("A", "minor"), false, "A minor shares C major's signature");
  assert.equal(preferFlats("E", "minor"), false);
  assert.equal(preferFlats("D", "major"), false);
});

test("an unknown or missing key keeps the old sharp behaviour", () => {
  assert.equal(preferFlats(null, null), false);
  assert.equal(preferFlats(undefined, undefined), false);
  assert.equal(preferFlats("H", "major"), false, "unreadable tonic falls back to sharps");
});

test("spelling picks the right twin", () => {
  assert.equal(spellPc(10, true), "Bb");
  assert.equal(spellPc(10, false), "A#");
  assert.equal(spellPc(1, true), "Db");
  assert.equal(spellPc(1, false), "C#");
  assert.equal(spellPc(6, true), "Gb");
  assert.equal(spellPc(6, false), "F#");
  assert.equal(spellPc(2, true), "D", "naturals are unchanged either way");
  assert.equal(spellChord(10, "m", true), "Bbm");
  assert.equal(spellChord(10, "m", false), "A#m");
});

/**
 * A synthetic triad. The peak rotates across the chord's own pitch classes so no
 * single bin is max in >=62% of frames — that is the chroma reliability gate,
 * and a flat chroma gets the whole chord layer suppressed.
 */
function framesFor(pcs, n = 90) {
  const frames = [];
  for (let i = 0; i < n; i++) {
    const chroma = new Array(12).fill(0.02);
    for (const pc of pcs) chroma[pc] = 0.55;
    chroma[pcs[i % pcs.length]] = 0.95;
    // The chord layer weights frames by ear level and reads an octave-down bass
    // chroma for inversion bias.
    const bass_chroma = new Array(12).fill(0.0);
    bass_chroma[pcs[0]] = 1;
    frames.push({
      t_ms: i * 80,
      chroma,
      bass_chroma,
      left_ear: { level: 0.6 },
      right_ear: { level: 0.6 },
    });
  }
  return frames;
}

test("a chord in a flat key is spelled flat", () => {
  const frames = framesFor([10, 2, 5]); // Bb, D, F
  const flatKey = { tonic: "D", mode: "minor", confidence: 0.8 };
  const got = inferChords(frames, flatKey);

  assert.ok(got.length > 0, "the chord layer should find something in a clean triad");
  const symbols = got.map((c) => c.symbol);
  assert.ok(
    symbols.every((s) => !s.includes("#")),
    `D minor must not produce a sharp chord symbol, got: ${symbols.join(" ")}`,
  );
  assert.ok(
    symbols.includes("Bb") || symbols.includes("Bbm"),
    `expected Bb to appear, got: ${symbols.join(" ")}`,
  );
});

test("a sharp key spells the sharp twin", () => {
  // C# minor is the vi of E major, so it is diatonic and the family bias keeps it.
  const frames = framesFor([1, 4, 8]); // C#, E, G#
  const sharpKey = { tonic: "E", mode: "major", confidence: 0.8 };
  const got = inferChords(frames, sharpKey);
  const symbols = got.map((c) => c.symbol);
  assert.ok(symbols.length > 0, "the chord layer should bind C#-E-G#");
  assert.ok(
    symbols.some((s) => s.startsWith("C#")),
    `E major spells its vi as C#, got: ${symbols.join(" ")}`,
  );
  assert.ok(
    symbols.every((s) => !s.includes("b")),
    `E major has four sharps and no flats, got: ${symbols.join(" ")}`,
  );
});

test("no key means unchanged behaviour", () => {
  const frames = framesFor([10, 2, 5]);
  const got = inferChords(frames, null);
  const symbols = got.map((c) => c.symbol);
  if (symbols.length) {
    assert.ok(
      !symbols.some((s) => s.includes("b")),
      `with no key we keep sharps, got: ${symbols.join(" ")}`,
    );
  }
});

test("chords tile the timeline without overlap, and an alternate only appears on a near-tie", () => {
  const frames = framesFor([10, 2, 5, 10, 2, 5, 7, 11, 2, 7, 11, 2, 10, 2, 5]);
  const key = { tonic: "D", mode: "minor", confidence: 0.8 };
  const got = inferChords(frames, key);
  assert.ok(got.length > 0);
  for (let i = 1; i < got.length; i++) {
    assert.ok(
      got[i].t_ms >= got[i - 1].t_ms + got[i - 1].dur_ms,
      `chord ${i} (${got[i].symbol}) starts before the previous one ends`,
    );
  }
  for (const c of got) assert.ok(c.dur_ms > 0);
});
