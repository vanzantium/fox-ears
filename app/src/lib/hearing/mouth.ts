/** CPU mouth cues from explicitly timed words and ARPABET phonemes. */
export type MouthShape = "CLOSED" | "SMALL" | "OPEN" | "WIDE" | "ROUND" | "FV" | "TEETH";
export type TimedPhoneme = { phone: string; start_ms: number; end_ms: number };
export type TimedWord = { text: string; start_ms: number; end_ms: number; phonemes: TimedPhoneme[] };
export type MouthCue = { start_ms: number; end_ms: number; shape: MouthShape; strength: number };

const vowels = {
  OPEN: new Set(["AA", "AE", "AH", "AY", "AW"]),
  WIDE: new Set(["EH", "EY", "IH", "IY"]),
  ROUND: new Set(["AO", "OW", "OY", "UW", "UH"]),
};
const closed = new Set(["M", "B", "P"]);
const bite = new Set(["F", "V"]);
const teeth = new Set(["L", "TH", "DH", "T", "D", "N"]);
/**
 * Aligners are only good to about this much, so small overlaps and overhangs in
 * the supplied timing are snapped into place instead of rejected. Anything
 * further out is still a RangeError: that is a wrong input, not a sloppy one.
 */
export const ALIGN_TOLERANCE_MS = 150;
/**
 * Whisper sometimes stamps a word with start == end (4 of 994 words on
 * Riven's 2026-12-02 raw-recording run). That is sloppy timing, not a wrong
 * input: the word gets this much time, cut short at the next word, and its
 * phonemes are spread evenly over it. One that cannot get any time (the next
 * word starts at the same instant, or it sits at the clip end) is dropped.
 */
export const MIN_WORD_MS = 60;

/** Give zero-length words MIN_WORD_MS (clamped to the next word and the clip), or drop them. */
export function padZeroLengthWords(words: TimedWord[], durationMs: number): TimedWord[] {
  const out: TimedWord[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (!(Number.isFinite(w.start_ms) && w.start_ms === w.end_ms)) {
      out.push(w);
      continue;
    }
    const next = words[i + 1];
    const nextStart = next && Number.isFinite(next.start_ms) && next.start_ms >= w.start_ms ? next.start_ms : Infinity;
    const end = Math.min(w.start_ms + MIN_WORD_MS, nextStart, durationMs);
    if (end <= w.start_ms) continue;
    const n = w.phonemes.length;
    const step = n ? (end - w.start_ms) / n : 0;
    out.push({
      ...w,
      end_ms: end,
      phonemes: w.phonemes.map((q, k) => ({
        phone: q.phone,
        start_ms: w.start_ms + k * step,
        end_ms: k === n - 1 ? end : w.start_ms + (k + 1) * step,
      })),
    });
  }
  return out;
}
const basePhone = (phone: string) => phone.toUpperCase().replace(/[012]$/, "");

function vowelShape(phone: string): MouthShape | undefined {
  for (const shape of ["OPEN", "WIDE", "ROUND"] as const) {
    if (vowels[shape].has(basePhone(phone))) return shape;
  }
}

export function buildMouthTimeline(
  words: TimedWord[],
  durationMs: number,
  options: { articulation?: number; exaggeration?: number } = {},
): { version: "mouth-rulebook-1"; status: "SOFT"; cues: MouthCue[] } {
  const articulation = options.articulation ?? 1;
  const exaggeration = options.exaggeration ?? 1.4;
  if (!Number.isFinite(durationMs) || durationMs < 0) throw new RangeError("Invalid duration");
  if (!(articulation >= 0.5 && articulation <= 1.5 && exaggeration >= 1 && exaggeration <= 2)) {
    throw new RangeError("Articulation must be 0.5–1.5 and exaggeration 1–2");
  }
  const cues: MouthCue[] = [];
  const append = (start_ms: number, end_ms: number, shape: MouthShape, strength: number) => {
    if (end_ms <= start_ms) return;
    const last = cues.at(-1);
    if (last && last.shape === shape && last.strength === strength && last.end_ms === start_ms) {
      last.end_ms = end_ms;
    } else cues.push({ start_ms, end_ms, shape, strength });
  };
  let cursor = 0;
  for (const raw of padZeroLengthWords(words, durationMs)) {
    const finite = Number.isFinite(raw.start_ms) && Number.isFinite(raw.end_ms);
    // Small overlap with the previous word or overhang past the clip: snap, don't throw.
    const start = finite && raw.start_ms < cursor && cursor - raw.start_ms <= ALIGN_TOLERANCE_MS ? cursor : raw.start_ms;
    const end = finite && raw.end_ms > durationMs && raw.end_ms - durationMs <= ALIGN_TOLERANCE_MS ? durationMs : raw.end_ms;
    if (finite && end <= start && raw.start_ms < cursor && cursor - raw.start_ms <= ALIGN_TOLERANCE_MS) continue; // swallowed by the previous word
    if (!finite || start < cursor || end <= start || end > durationMs) {
      throw new RangeError("Words must be ordered, non-overlapping, and inside the clip");
    }
    const phonemes: TimedPhoneme[] = [];
    let previousEnd = start;
    for (const q of raw.phonemes) {
      const pFinite = Number.isFinite(q.start_ms) && Number.isFinite(q.end_ms);
      const pStart = pFinite && q.start_ms < previousEnd && previousEnd - q.start_ms <= ALIGN_TOLERANCE_MS ? previousEnd : q.start_ms;
      const pEnd = pFinite && q.end_ms > end && q.end_ms - end <= ALIGN_TOLERANCE_MS ? end : q.end_ms;
      if (pFinite && pEnd <= pStart && (q.start_ms < previousEnd || q.end_ms > end)) continue; // sliver inside the tolerance
      if (pFinite && q.start_ms === q.end_ms && q.start_ms >= previousEnd && q.end_ms <= end) continue; // zero-length phoneme: takes no time
      if (!pFinite || pStart < previousEnd || pEnd <= pStart || pEnd > end) {
        throw new RangeError("Phonemes must be ordered and inside their word");
      }
      phonemes.push({ phone: q.phone, start_ms: pStart, end_ms: pEnd });
      previousEnd = pEnd;
    }
    const gap = start - cursor;
    if (gap > 0 && gap < 120 && cues.length) cues[cues.length - 1]!.end_ms = start;
    else append(cursor, start, "CLOSED", 0);
    const first = basePhone(phonemes[0]?.phone ?? "");
    const longestVowel = phonemes.reduce<TimedPhoneme | undefined>((best, p) =>
      vowelShape(p.phone) && (!best || p.end_ms - p.start_ms > best.end_ms - best.start_ms) ? p : best,
    undefined);
    const shape = longestVowel ? vowelShape(longestVowel.phone)! :
      closed.has(first) ? "CLOSED" : bite.has(first) ? "FV" : teeth.has(first) ? "TEETH" : "SMALL";
    let bodyStart = start;
    if (longestVowel && end - start >= 230 && (closed.has(first) || bite.has(first))) {
      bodyStart = start + 90;
      append(start, bodyStart, closed.has(first) ? "CLOSED" : "FV", closed.has(first) ? 0 : 0.35);
    }
    const strength = shape === "CLOSED" ? 0 : Math.min(1, (end - start >= 450 ? 0.65 : 0.5) * articulation * exaggeration);
    append(bodyStart, end, shape, strength);
    cursor = end;
  }
  append(cursor, durationMs, "CLOSED", 0);
  return { version: "mouth-rulebook-1", status: "SOFT", cues };
}
