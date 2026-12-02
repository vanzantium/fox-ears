import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMouthTimeline } from "../src/lib/hearing/mouth.ts";

const words = [{
  text: "moon", start_ms: 200, end_ms: 800, phonemes: [
    { phone: "M", start_ms: 200, end_ms: 265 },
    { phone: "UW1", start_ms: 265, end_ms: 770 },
    { phone: "N", start_ms: 770, end_ms: 800 },
  ],
}];

test("mouth rulebook holds a long vowel and rests in the surrounding gaps", () => {
  const result = buildMouthTimeline(words, 1000);
  assert.equal(result.status, "SOFT");
  assert.deepEqual(result.cues.map(c => [c.start_ms, c.end_ms, c.shape]), [
    [0, 290, "CLOSED"], [290, 800, "ROUND"], [800, 1000, "CLOSED"],
  ]);
  const subtle = buildMouthTimeline(words, 1000, { articulation: 0.5, exaggeration: 1 });
  assert.ok(subtle.cues[1].strength < result.cues[1].strength);
  assert.throws(() => buildMouthTimeline([...words, ...words], 1000), /non-overlapping/);
});

test("mouth rulebook forgives aligner jitter inside 150 ms but still rejects wrong input", () => {
  // Second word starts 100 ms before the first ends, last phoneme overhangs its word by 40 ms,
  // and the last word runs 60 ms past the clip: all snapped, none thrown.
  const sloppy = [
    { text: "la", start_ms: 100, end_ms: 500, phonemes: [{ phone: "L", start_ms: 100, end_ms: 160 }, { phone: "AA1", start_ms: 160, end_ms: 540 }] },
    { text: "ba", start_ms: 400, end_ms: 1060, phonemes: [{ phone: "B", start_ms: 400, end_ms: 470 }, { phone: "AE1", start_ms: 470, end_ms: 1060 }] },
  ];
  const result = buildMouthTimeline(sloppy, 1000);
  assert.equal(result.cues.at(-1).end_ms, 1000);
  for (let i = 1; i < result.cues.length; i++) assert.equal(result.cues[i].start_ms, result.cues[i - 1].end_ms);
  assert.ok(result.cues.some((c) => c.shape === "OPEN"));
  // A word 600 ms inside the previous one, or 300 ms past the clip, is wrong input and still throws.
  assert.throws(() => buildMouthTimeline([...words, { ...words[0], start_ms: 300, end_ms: 900 }], 1000), /non-overlapping/);
  assert.throws(() => buildMouthTimeline(words, 500), /inside the clip/);
  // Phoneme far outside its word still throws.
  assert.throws(() => buildMouthTimeline([{ ...words[0], phonemes: [{ phone: "M", start_ms: 200, end_ms: 1000 }] }], 1000), /inside their word/);
});
