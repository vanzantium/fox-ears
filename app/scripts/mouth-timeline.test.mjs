import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMouthTimeline, padZeroLengthWords, MIN_WORD_MS } from "../src/lib/hearing/mouth.ts";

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

// 2026-12-02, Riven's raw-recording run: 990 of 994 Whisper words timed
// cleanly; the other 4 had start == end and the rulebook threw. These are the
// four words and times from that run (talk-98: "to" 2.44 s, "the" 9.18 s;
// full-mix: "do" 120.5 s, "text" 134.04 s), with made-up neighbours.
const w = (text, start_ms, end_ms, phones) => {
  const step = (end_ms - start_ms) / phones.length;
  return { text, start_ms, end_ms, phonemes: phones.map((phone, i) => ({ phone, start_ms: start_ms + i * step, end_ms: i === phones.length - 1 ? end_ms : start_ms + (i + 1) * step })) };
};
const zero = (text, at, phones) => ({ text, start_ms: at, end_ms: at, phonemes: phones.map((phone) => ({ phone, start_ms: at, end_ms: at })) });
const contiguous = (cues, durationMs) => {
  assert.equal(cues[0].start_ms, 0);
  assert.equal(cues.at(-1).end_ms, durationMs);
  for (let i = 1; i < cues.length; i++) assert.equal(cues[i].start_ms, cues[i - 1].end_ms);
};

test("mouth rulebook gives zero-length aligner words a short slot instead of throwing", () => {
  const talk98 = [
    w("want", 2100, 2440, ["W", "AA1", "N", "T"]),
    zero("to", 2440, ["T", "UW0"]),
    w("go", 2470, 2900, ["G", "OW1"]), // next word 30 ms later: "to" gets 30 ms, not 60
    w("in", 8800, 9180, ["IH0", "N"]),
    zero("the", 9180, ["DH", "AH0"]),
    w("morning", 9400, 10000, ["M", "AO1", "R", "N", "IH0", "NG"]), // 220 ms gap: "the" gets the full 60 ms
  ];
  const padded = padZeroLengthWords(talk98, 12000);
  const to = padded.find((x) => x.text === "to");
  const the = padded.find((x) => x.text === "the");
  assert.deepEqual([to.start_ms, to.end_ms], [2440, 2470]);
  assert.deepEqual([the.start_ms, the.end_ms], [9180, 9180 + MIN_WORD_MS]);
  assert.deepEqual(the.phonemes.map((p) => [p.start_ms, p.end_ms]), [[9180, 9210], [9210, 9240]]);
  const result = buildMouthTimeline(talk98, 12000);
  contiguous(result.cues, 12000);
  assert.ok(result.cues.some((c) => c.start_ms <= 9180 && c.end_ms >= 9240 && c.shape !== "CLOSED"), "the 60 ms word moves the mouth");
});

test("mouth rulebook drops a zero-length word that has no time to take, and still rejects reversed timing", () => {
  const fullMix = [
    w("we", 120100, 120500, ["W", "IY1"]),
    zero("do", 120500, ["D", "UW1"]),
    w("it", 120500, 120800, ["IH1", "T"]), // next word starts at the same instant: "do" is dropped
    w("send", 133600, 134040, ["S", "EH1", "N", "D"]),
    zero("text", 134040, ["T", "EH1", "K", "S", "T"]), // last word, at the clip end: dropped
  ];
  const padded = padZeroLengthWords(fullMix, 134040);
  assert.deepEqual(padded.map((x) => x.text), ["we", "it", "send"]);
  const result = buildMouthTimeline(fullMix, 134040);
  contiguous(result.cues, 134040);
  // With room after it, the same last word gets its 60 ms.
  const longer = buildMouthTimeline(fullMix, 140000);
  contiguous(longer.cues, 140000);
  // ("send" and "text" share the WIDE vowel, so their cues merge into one that now runs to 134.1 s.)
  assert.ok(longer.cues.some((c) => c.start_ms <= 134040 && c.end_ms === 134040 + MIN_WORD_MS && c.shape !== "CLOSED"));
  // A word that ends before it starts is wrong input, not sloppy timing.
  assert.throws(() => buildMouthTimeline([w("we", 100, 400, ["W", "IY1"]), { ...w("go", 600, 900, ["G", "OW1"]), end_ms: 500 }], 1000), /non-overlapping|inside the clip/);
});
