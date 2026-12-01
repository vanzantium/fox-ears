/**
 * Enharmonic spelling by key.
 *
 * The pitch-class tables elsewhere in the app are sharp-only ("A#"). That is
 * correct in sharp keys and wrong in flat ones: a chart in D minor that says
 * "A#" is spelling the chord a musician would write "Bb", and a chart that
 * spells against the key reads as generated rather than written.
 *
 * This module picks the spelling from the key signature, so the same detected
 * chord comes out the way a player expects it.
 *
 * Evidence: FoxEars-Test-001 ("Net and Ledger", sealed at 103 BPM / D minor)
 * returned `A#` nineteen times where the music is Bb. See
 * `Ebisu\FoxEars-Test-001.md`.
 */

const SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
const FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"] as const;

/**
 * Pitch classes whose conventional key signature uses flats: Db, Eb, F, Ab, Bb.
 * The ambiguous classes (C#/Db, F#/Gb, B/Cb) resolve to the spelling that is
 * actually common in practice — Db and F# yes, Cb effectively never.
 */
const FLAT_KEYS = new Set<number>([1, 3, 5, 8, 10]);

/** Pitch class from either spelling. Returns -1 when the name is unknown. */
export function pcOf(name: string): number {
  const s = SHARP.indexOf(name as (typeof SHARP)[number]);
  if (s >= 0) return s;
  return FLAT.indexOf(name as (typeof FLAT)[number]);
}

/** The relative major of a minor key sits three semitones up; it sets the signature. */
export function relativeMajorPc(tonicPc: number, mode: string | null | undefined): number {
  const pc = ((Math.round(tonicPc) % 12) + 12) % 12;
  return mode === "minor" ? (pc + 3) % 12 : pc;
}

/**
 * Should this key spell with flats? A key we cannot read falls back to sharps,
 * which preserves the app's previous behaviour when no key is known.
 */
export function preferFlats(tonic: string | null | undefined, mode: string | null | undefined): boolean {
  if (!tonic) return false;
  const pc = pcOf(tonic);
  if (pc < 0) return false;
  return FLAT_KEYS.has(relativeMajorPc(pc, mode));
}

/** Spell one pitch class under a flat-or-sharp regime. */
export function spellPc(pc: number, flats: boolean): string {
  const i = ((Math.round(pc) % 12) + 12) % 12;
  return (flats ? FLAT[i] : SHARP[i]) ?? "C";
}

/** Spell a chord symbol: root spelling plus the quality suffix unchanged. */
export function spellChord(rootPc: number, suffix: string, flats: boolean): string {
  return `${spellPc(rootPc, flats)}${suffix}`;
}

export const SHARP_NAMES = SHARP;
export const FLAT_NAMES = FLAT;
