import { midiToName, midiToPc } from "@/lib/audio/pitch";
import { chromaReliability, tonalEvidence } from "@/lib/audio/chroma";
import { vocalMask } from "@/lib/audio/vocal";
import { inferChords } from "./chords";
import { hierarchicalForm } from "./form";
import { applyTuningToFrames, estimateTuningFromFrames } from "./tuning";
import { BAR_RATE, beatGridAligned, estimateTempo, periodCombNear, strongestPeriod, tempoFromBarRate, tempoFromTicks } from "./tempo";
import { attachHypothesesToEstimate } from "./tempoHypotheses";
import { resampleOntoSpectralGrid } from "./spectralGrid";
import { attachSectionCues } from "./sectionCues";
import { estimateKeyDetailed } from "./keyResolve";
import { pitchRange } from "./pitchRange";
export { KEY_TUNING } from "./keyResolve";
import { falsifyChromatic, type PassOptions } from "./songModel";
import { buildAffect } from "./affect";
import { degreeOf, estimateTonic, PC_NAMES } from "./sonofield";
import type {
  ChordEvent,
  DegreeEvent,
  HearingFrame,
  LyricLine,
  NoteEvent,
  SongChart,
} from "./types";
import { analyseSonar } from "./sonar";
import { analyseGroove } from "./groove";

export function emptyChart(): SongChart {
  return {
    tempo_bpm: null,
    tempo_confidence: 0,
    tempo_candidates: [],
    tempo_note: undefined,
    tempo_hypotheses: [],
    preferred_for: { transcription_grid: null, felt_groove: null, unresolved: true },
    key: null,
    key_hypotheses: [],
    key_status: undefined,
    local_centers: [],
    chroma_reliable: true,
    range: null,
    vocal_range: null,
    notes: [],
    vocal_melody: [],
    chords: [],
    beats: [],
    sections: [],
    section_cues: [],
    section_disagreement: [],
    section_schema: undefined,
    tuning: undefined,
    input_change_receipts: [],
    melody: [],
    vocal_regions: [],
    lyrics: { source: "none", text: "", lines: [] },
    function: { tonic: null, mode: null, degrees: [], mean_tension: 0, peak_tension: 0 },
  };
}

/**
 * The tuning-corrected 10 ms grid that key, sections, sonar and the groove
 * read. One function so anything that rebuilds a layer later (the device
 * library reopening a map) gets exactly the frames buildChart used.
 */
export function chartGrid(frames: HearingFrame[]) {
  const tuning = estimateTuningFromFrames(frames);
  const tuned = applyTuningToFrames(frames, tuning);
  return { tuning, tuned, gridFrames: resampleOntoSpectralGrid(tuned) };
}

/**
 * Rebuild the groove from stored frames and beats the same way buildChart
 * sealed it. Running analyseGroove on the raw 80 ms frames instead gives a
 * different trace (about half the points, different bars and energy ribbon).
 */
export function grooveFromFrames(frames: HearingFrame[], beats: number[]) {
  return analyseGroove(chartGrid(frames).gridFrames, beats);
}

export function buildChart(
  frames: HearingFrame[],
  lyrics: { source: SongChart["lyrics"]["source"]; text: string; lines: LyricLine[] },
  pass?: PassOptions,
): SongChart {
  const { tuning, tuned, gridFrames } = chartGrid(frames);
  const notes = segmentNotes(tuned);
  const { tempo, onsetMs } = chartTempo(tuned);
  const lastT = tuned[tuned.length - 1]?.t_ms ?? 0;
  const beats = tempo?.bpm ? beatGridAligned(lastT, tempo.bpm, onsetMs) : [];
  // Key and sections read a fixed 10 ms audio-clock grid so display rate
  // (and per-read analyser smoothing) cannot change the answer.
  const rel = chromaReliability(gridFrames.map((f) => ({ chroma: f.chroma })));
  // Unpitched sources (a drum stem) must not get a key or chords: see tonalEvidence.
  const tonal = tonalEvidence(gridFrames.map((f) => ({ chroma: f.chroma, level: (f.left_ear.level + f.right_ear.level) * 0.5 })));
  if (rel.ok && !tonal.ok) {
    rel.ok = false;
    rel.note = tonal.note;
  }
  // A voice is pitched: on a clip with no tonal evidence (a drum stem) the vocal
  // cues are reading cymbals and room, so no vocal regions are reported.
  const vMaskGrid = tonal.ok ? chartVocalMask(gridFrames) : gridFrames.map(() => false);
  const vMask = tonal.ok ? chartVocalMask(tuned) : tuned.map(() => false);
  const formTree = hierarchicalForm(gridFrames, tempo?.bpm ?? null, beats, vMaskGrid);
  const form = attachSectionCues(formTree.sections, gridFrames, { vocalMask: vMaskGrid, lyrics: lyrics.lines });
  const keyEst = estimateKeyDetailed(gridFrames, form.sections, { barMs: tempo?.bpm ? 240000 / tempo.bpm : undefined });
  const key = rel.ok ? (keyEst.key ?? null) : null;
  // P4: additive SOFT layer. It reads what the chart already decided and
  // never feeds back into key, tempo, chords or sections.
  let sonar: SongChart["sonar"];
  try {
    sonar = analyseSonar(gridFrames, beats, tempo?.bpm ?? null, form.sections, key) ?? undefined;
  } catch (err) {
    console.warn("[fox-ears] sonar layer skipped:", err);
    sonar = undefined;
  }
  // Groove: additive SOFT layer; same rule as sonar — a failed trace
  // never blocks the chart.
  let groove: SongChart["groove"];
  try {
    groove = analyseGroove(gridFrames, beats) ?? undefined;
  } catch (err) {
    console.warn("[fox-ears] groove layer skipped:", err);
    groove = undefined;
  }
  const hypotheses = [
    ...(pass?.keyPrior ?? []),
    ...(rel.ok && keyEst.hypotheses.length ? keyEst.hypotheses : keyEst.key ? hypothesesFromKey(keyEst.key) : keyHypotheses(tuned)),
  ].slice(0, 16);
  let chords = rel.ok ? inferChords(tuned, key, hypotheses, pass?.chordWinMs ?? 2200) : [];
  if (pass?.kind === "contradiction") chords = falsifyChromatic({ ...emptyChart(), chords }, tuned).chords;
  const vocal_regions = vocalRegions(tuned, vMask).filter((v) =>
    pass?.vocalIgnoreIntroMs ? v.t_start_ms >= pass.vocalIgnoreIntroMs || v.t_end_ms - v.t_start_ms > 1800 : true,
  );
  let vocal_melody = vocalMelody(notes, tuned, vMask);
  const minMs = pass?.vocalMinMs;
  if (minMs) vocal_melody = vocal_melody.filter((n) => n.dur_ms >= minMs);
  const ignoreIntro = pass?.vocalIgnoreIntroMs;
  if (ignoreIntro) vocal_melody = vocal_melody.filter((n) => n.t_ms >= ignoreIntro);
  const local_centers = localCenters(tuned);
  const fn = buildFunction(tuned, vocal_melody, chords, key);
  const macro = macroTension(tuned);
  if (fn) {
    fn.macro_peak_ms = macro.peak_ms;
    fn.macro_peak = macro.peak;
  }

  // Ranges come from trusted frame pitch, not the note layer (pitchRange.ts).
  const pr = tonal.ok
    ? pitchRange(tuned)
    : { range: null, note: "unmeasured: no tonal evidence (mostly unpitched)", frames: 0, chordal_share: 0 };
  const range: SongChart["range"] = pr.range;
  const vpr = vocal_melody.length ? pitchRange(tuned, vMask) : null;
  const vocal_range: SongChart["vocal_range"] = vpr?.range ?? null;

  const sparseOnsets = sparseRegularOnsets(tuned);
  const tickMs: number[] = [];
  const tickFlux: number[] = [];
  for (const f of tuned) {
    if (!f.ticks) continue;
    for (let i = 0; i < f.ticks.t_ms.length; i++) {
      tickMs.push(f.ticks.t_ms[i] ?? 0);
      tickFlux.push(f.ticks.flux[i] ?? 0);
    }
  }
  const hypothesesTempo = attachHypothesesToEstimate(
    tempo ? { bpm: tempo.bpm, confidence: tempo.confidence, note: tempo.note, candidates: tempo.candidates } : null,
    sparseOnsets,
    onsetMs,
    tickMs.length ? { t_ms: tickMs, flux: tickFlux } : undefined,
  );

  return {
    tempo_bpm: tempo?.bpm ?? null,
    tempo_confidence: tempo?.confidence ?? 0,
    tempo_candidates: tempo?.candidates,
    tempo_note: tempo?.note,
    tempo_hypotheses: hypothesesTempo.tempo_hypotheses,
    preferred_for: hypothesesTempo.preferred_for,
    key,
    key_hypotheses: hypotheses,
    local_centers,
    chroma_reliable: rel.ok,
    chroma_note: rel.note,
    key_note: rel.ok ? keyEst.note : undefined,
    key_status: rel.ok ? keyEst.status : undefined,
    key_detail: rel.ok ? keyEst.detail : undefined,
    range,
    range_note: pr.note,
    vocal_range,
    notes,
    vocal_melody,
    chords,
    beats,
    sections: form.sections,
    section_cues: form.cues,
    section_disagreement: form.disagreement,
    section_schema: formTree.section_schema,
    tuning,
    melody: vocal_melody.map((n) => ({ t_ms: n.t_ms, midi: n.midi, name: n.name })),
    vocal_regions,
    lyrics,
    function: fn,
    ...(sonar ? { sonar } : {}),
    ...(groove ? { groove } : {}),
  };
}

function segmentNotes(frames: HearingFrame[]): NoteEvent[] {
  const notes: NoteEvent[] = [];
  let cur: NoteEvent | null = null;
  const flush = (tEnd: number) => {
    if (!cur) return;
    cur.dur_ms = Math.max(40, tEnd - cur.t_ms);
    if (cur.dur_ms >= 110 && cur.confidence > 0.28) notes.push(cur);
    cur = null;
  };
  for (const f of frames) {
    const midi = f.midi;
    const conf = f.pitch_confidence ?? 0;
    if (midi === null || conf < 0.22) {
      if (cur) flush(f.t_ms);
      continue;
    }
    if (!cur) {
      cur = {
        t_ms: f.t_ms,
        dur_ms: 0,
        midi: Math.round(midi),
        name: f.note ?? midiToName(midi),
        hz: f.pitch_hz ?? 0,
        confidence: conf,
      };
      continue;
    }
    if (Math.abs(midi - cur.midi) < 0.7) {
      cur.confidence = Math.max(cur.confidence, conf);
      cur.hz = f.pitch_hz ?? cur.hz;
    } else if (Math.abs(Math.abs(midi - cur.midi) - 12) < 0.8) {
      // Octave jump: keep the ongoing register.
      cur.confidence = Math.max(cur.confidence * 0.9, conf * 0.6);
    } else {
      flush(f.t_ms);
      cur = {
        t_ms: f.t_ms,
        dur_ms: 0,
        midi: Math.round(midi),
        name: f.note ?? midiToName(midi),
        hz: f.pitch_hz ?? 0,
        confidence: conf,
      };
    }
  }
  const last = frames[frames.length - 1];
  if (cur && last) flush(last.t_ms);
  return notes;
}

/** Frame-gate threshold for the legacy 80 ms onset path (maps without ticks). */
const LEGACY_ONSET_GATE = 0.18;

/**
 * Chroma novelty per frame: 1 - cosine between the mean chroma of the three
 * frames before and the three after. Quiet frames (under 10 % of the p95
 * level) count as no change.
 */
export function chromaNovelty(frames: HearingFrame[], k = 3): number[] {
  const n = frames.length;
  const out = new Array<number>(n).fill(0);
  const levels = frames.map((f) => (f.left_ear.level + f.right_ear.level) / 2);
  const sorted = [...levels].sort((a, b) => a - b);
  const quiet = 0.1 * (sorted[Math.floor(0.95 * (n - 1))] ?? 0);
  const unit = frames.map((f) => {
    const c = f.chroma ?? [];
    const norm = Math.hypot(...c) || 1;
    return Array.from({ length: 12 }, (_, i) => (c[i] ?? 0) / norm);
  });
  for (let t = k; t < n - k; t++) {
    if ((levels[t] ?? 0) < quiet) continue;
    const a = new Array<number>(12).fill(0);
    const b = new Array<number>(12).fill(0);
    for (let j = 1; j <= k; j++) for (let i = 0; i < 12; i++) a[i]! += unit[t - j]![i]!;
    for (let j = 0; j < k; j++) for (let i = 0; i < 12; i++) b[i]! += unit[t + j]![i]!;
    let dot = 0;
    for (let i = 0; i < 12; i++) dot += a[i]! * b[i]!;
    const den = Math.hypot(...a) * Math.hypot(...b);
    out[t] = den > 0 ? Math.max(0, 1 - dot / den) : 0;
  }
  return out;
}

/**
 * Tempo for the chart. Maps sealed since tuning pass 1 carry per-tick flux; the
 * ticks are resampled onto a fixed 10 ms grid (P0), peak-picked, and fed to the
 * sub-grid estimator (comb +
 * octave prior + fine grid fit). Older maps fall back to the 80 ms frame gate.
 */
export function chartTempo(frames: HearingFrame[]): {
  tempo: ReturnType<typeof estimateTempo>;
  onsetMs: number[];
  path: "subgrid" | "frame";
} {
  const tickMs: number[] = [];
  const tickFlux: number[] = [];
  for (const f of frames) {
    if (!f.ticks) continue;
    for (let i = 0; i < f.ticks.t_ms.length; i++) {
      tickMs.push(f.ticks.t_ms[i] ?? 0);
      tickFlux.push(f.ticks.flux[i] ?? 0);
    }
  }
  if (tickMs.length >= frames.length * 2) {
    // With ticks present the sub-grid answer stands, including "no stable
    // pulse" (null): the coarse 80 ms gate is not a better second opinion.
    // P0 2026-11-15: ticks carry audio-clock time and are resampled onto the
    // fixed 10 ms grid first, so display refresh rate does not change the answer.
    // Harmonic rhythm (chroma novelty period) is the second cue for both the
    // octave check and the bar-rate fallback; it needs a clear periodicity.
    const hop = frames.length > 1 ? (frames[frames.length - 1]!.t_ms - frames[0]!.t_ms) / (frames.length - 1) : 80;
    const novelty = chromaNovelty(frames);
    const hp = strongestPeriod(novelty, hop, BAR_RATE.minMs, BAR_RATE.maxMs);
    const harmonyPeriodMs = hp && hp.comb >= BAR_RATE.harmonyMinComb ? hp.ms : null;
    const { tempo, onsets } = tempoFromTicks(tickMs, tickFlux, { harmonyPeriodMs });
    if (tempo) return { tempo, onsetMs: onsets.map((o) => o.t_ms), path: "subgrid" };
    // No beat-level pulse: a sustained part may still re-attack once per bar.
    // Two cues must agree on the bar period: the onsets and the harmony.
    const bar = tempoFromBarRate(onsets);
    if (bar) {
      const harm = periodCombNear(novelty, hop, bar.barMs, BAR_RATE.harmonyTol);
      if (harm >= BAR_RATE.harmonyMinComb) {
        const t = { ...bar.tempo, note: `${bar.tempo.note}; chords change on the same period (harmony comb ${harm.toFixed(2)})` };
        return { tempo: t, onsetMs: onsets.map((o) => o.t_ms), path: "subgrid" };
      }
    }
    return { tempo, onsetMs: onsets.map((o) => o.t_ms), path: "subgrid" };
  }
  const onsetMs = frames
    .filter((f) => Math.max(f.left_ear.onset, f.right_ear.onset, f.flux) > LEGACY_ONSET_GATE)
    .map((f) => f.t_ms);
  return { tempo: estimateTempo(onsetMs), onsetMs, path: "frame" };
}

/**
 * Whole-song vocal mask. Maps with vocal-band cues (vox) use the per-band
 * gate in lib/audio/vocal.ts with the song's own loud level, median smoothing
 * and a minimum run; older maps fall back to the live gate as recorded.
 */
/** Typical spacing of a frame stream in ms (median step), so frame-count windows can be held in time. */
export function frameStepMs(frames: Array<{ t_ms: number }>): number {
  const steps: number[] = [];
  for (let i = 1; i < Math.min(frames.length, 401); i++) {
    const d = frames[i]!.t_ms - frames[i - 1]!.t_ms;
    if (d > 0) steps.push(d);
  }
  steps.sort((a, b) => a - b);
  return steps[Math.floor(steps.length / 2)] ?? 80;
}

export function chartVocalMask(frames: HearingFrame[]): boolean[] {
  // Smoothing is counted in 80 ms frames; on the 10 ms grid it must cover the same time.
  const frameMs = frameStepMs(frames);
  const withVox = frames.filter((f) => f.vox).length;
  if (frames.length && withVox >= frames.length * 0.9) {
    return vocalMask(
      frames.map((f) => (f.vox ? { sideDb: f.vox.side_db, midDb: f.vox.mid_db, peaks: f.vox.peaks } : null)),
      { frameMs },
    );
  }
  const minRun = Math.max(1, Math.round((5 * 80) / frameMs));
  const on = frames.map((f) => Boolean(f.vocal_gate) && (f.vocal_likelihood ?? 0) >= 0.7);
  const out = on.slice();
  for (let i = 0; i < on.length; ) {
    if (!on[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < on.length && on[j]) j++;
    if (j - i < minRun) for (let k = i; k < j; k++) out[k] = false;
    i = j;
  }
  return out;
}

function vocalRegions(frames: HearingFrame[], mask: boolean[]): SongChart["vocal_regions"] {
  const out: SongChart["vocal_regions"] = [];
  let start: HearingFrame | null = null;
  let peak = 0;
  const close = (t: number) => {
    if (!start) return;
    if (t - start.t_ms >= 480) {
      out.push({ t_start_ms: start.t_ms, t_end_ms: t, likelihood: Math.round(peak * 100) / 100 });
    }
    start = null;
    peak = 0;
  };
  frames.forEach((f, i) => {
    if (mask[i]) {
      if (!start) start = f;
      peak = Math.max(peak, f.vocal_likelihood ?? 0);
    } else if (start) {
      close(f.t_ms);
    }
  });
  const last = frames[frames.length - 1];
  if (start && last) close(last.t_ms);
  return out;
}

function buildFunction(
  frames: HearingFrame[],
  notes: NoteEvent[],
  chords: ChordEvent[],
  key: SongChart["key"],
): NonNullable<SongChart["function"]> {
  const tonicPc = key ? PC_NAMES.indexOf(key.tonic) : -1;
  const mode = key?.mode ?? "major";
  const degrees: DegreeEvent[] = [];
  if (tonicPc >= 0) {
    for (const n of notes) {
      const st = degreeOf(midiToPc(n.midi), tonicPc, mode);
      n.degree = st.degree;
      n.feeling = st.feeling;
      n.tension = st.tension;
      degrees.push({
        t_ms: n.t_ms,
        layer: "melody",
        degree: st.degree,
        feeling: st.feeling,
        tension: st.tension,
        euler: st.euler,
        midi: n.midi,
        stable: st.stable,
      });
    }
    for (const f of frames) {
      const bass = f.bass_chroma;
      if (!bass) continue;
      const pc = bass.reduce((bi, v, i, arr) => (v > (arr[bi] ?? 0) ? i : bi), 0);
      if ((bass[pc] ?? 0) < 0.35) continue;
      if (f.t_ms % 400 > 90) continue;
      const st = degreeOf(pc, tonicPc, mode);
      degrees.push({
        t_ms: f.t_ms,
        layer: "bass",
        degree: st.degree,
        feeling: st.feeling,
        tension: st.tension,
        euler: st.euler,
        midi: 36 + pc,
        stable: st.stable,
      });
    }
  }

  // Resolution events from degree stream (tense → stable)
  const byLayer = {
    melody: degrees.filter((d) => d.layer === "melody").sort((a, b) => a.t_ms - b.t_ms),
    bass: degrees.filter((d) => d.layer === "bass").sort((a, b) => a.t_ms - b.t_ms),
  } as const;
  const resolutions: NonNullable<SongChart["function"]>["resolutions"] = [];
  for (const layer of ["melody", "bass"] as const) {
    let peakT = 0;
    let peakAt = 0;
    let peakDeg = "1";
    for (const d of byLayer[layer]) {
      if (d.tension >= peakT) {
        peakT = d.tension;
        peakAt = d.t_ms;
        peakDeg = d.degree;
      }
      if (d.stable && peakT - d.tension >= 2.0 && d.t_ms - peakAt <= 2500 && peakT >= 4.0) {
        resolutions.push({
          t_ms: d.t_ms,
          from_degree: peakDeg,
          to_degree: d.degree,
          from_tension: peakT,
          to_tension: d.tension,
          drop: Math.round((peakT - d.tension) * 10) / 10,
          delay_ms: d.t_ms - peakAt,
          layer,
        });
        peakT = d.tension;
        peakAt = d.t_ms;
        peakDeg = d.degree;
      }
      if (d.t_ms - peakAt > 3000) {
        peakT = d.tension;
        peakAt = d.t_ms;
        peakDeg = d.degree;
      }
    }
  }

  // Per-frame tension for affect (mode-relative degree of dominant F0)
  const sortedDeg = [...degrees].sort((a, b) => a.t_ms - b.t_ms);
  let prevTen = 0;
  let deltaPeak = 0;
  const frameAffect = frames.map((f) => {
    let ten = 0;
    for (let i = sortedDeg.length - 1; i >= 0; i--) {
      if (sortedDeg[i]!.t_ms <= f.t_ms) {
        ten = sortedDeg[i]!.tension;
        break;
      }
    }
    if (tonicPc >= 0 && f.midi != null) {
      ten = Math.max(ten, degreeOf(midiToPc(f.midi), tonicPc, mode).tension);
    }
    const delta = ten - prevTen;
    deltaPeak = Math.max(deltaPeak, Math.abs(delta));
    prevTen = ten;
    const energy = (f.left_ear.level + f.right_ear.level) * 0.5;
    const onset = Math.max(f.left_ear.onset, f.right_ear.onset, f.flux);
    const high = f.left_ear.bands[4000] * 0.5 + f.right_ear.bands[4000] * 0.5;
    let bassMidi: number | null = null;
    if (f.bass_chroma) {
      const pc = f.bass_chroma.reduce((bi, v, i, arr) => (v > (arr[bi] ?? 0) ? i : bi), 0);
      if ((f.bass_chroma[pc] ?? 0) >= 0.25) bassMidi = 36 + pc;
    }
    return {
      t_ms: f.t_ms,
      energy,
      onset,
      centroid_hz: f.centroid_hz,
      high_band: high,
      pitch_hz: f.pitch_hz,
      pitch_confidence: f.pitch_confidence ?? 0,
      level: energy,
      tension: ten,
      tension_delta: delta,
      melody_midi: f.midi,
      bass_midi: bassMidi,
      mode: key?.mode ?? null,
    };
  });
  const affect = buildAffect(frameAffect);

  const tensions = [
    ...degrees.map((d) => d.tension),
    ...chords.map((c) => c.tension ?? 0),
  ].filter((n) => n > 0);
  const mean = tensions.length ? tensions.reduce((a, b) => a + b, 0) / tensions.length : 0;
  const peak = tensions.length ? Math.max(...tensions) : 0;
  return {
    tonic: key?.tonic ?? null,
    mode: key?.mode ?? null,
    degrees,
    mean_tension: Math.round(mean * 10) / 10,
    peak_tension: peak,
    tension_delta_peak: Math.round(deltaPeak * 10) / 10,
    resolutions: resolutions.slice(0, 24),
    affect: {
      mean_valence: affect.mean_valence,
      mean_arousal: affect.mean_arousal,
      peak_arousal: affect.peak_arousal,
      regions: affect.regions.slice(0, 16),
      conflicts: affect.conflicts.slice(0, 12),
    },
  };
}

function hypothesesFromKey(key: NonNullable<SongChart["key"]>): NonNullable<SongChart["key_hypotheses"]> {
  const pc = PC_NAMES.indexOf(key.tonic);
  const relPc = key.mode === "major" ? (pc + 9) % 12 : (pc + 3) % 12;
  return [
    { tonic: key.tonic, mode: key.mode, corr: key.confidence },
    {
      tonic: PC_NAMES[relPc] ?? "C",
      mode: key.mode === "major" ? "minor" : "major",
      corr: Math.round(key.confidence * 0.9 * 100) / 100,
    },
  ];
}

function keyHypotheses(frames: HearingFrame[]): NonNullable<SongChart["key_hypotheses"]> {
  const acc = new Array<number>(12).fill(0);
  for (const f of frames) {
    if (!f.chroma) continue;
    const w = (f.left_ear.level + f.right_ear.level) * 0.5;
    for (let i = 0; i < 12; i++) acc[i] += (f.chroma[i] ?? 0) * w;
  }
  const est = estimateTonic(acc);
  if (!est) return [];
  const rows: NonNullable<SongChart["key_hypotheses"]> = [
    { tonic: est.name, mode: est.mode, corr: Math.round(est.corr * 100) / 100 },
  ];
  const relPc = est.mode === "major" ? (est.pc + 9) % 12 : (est.pc + 3) % 12;
  rows.push({
    tonic: PC_NAMES[relPc] ?? "C",
    mode: est.mode === "major" ? "minor" : "major",
    corr: Math.round(est.corr * 0.9 * 100) / 100,
  });
  return rows;
}

function localCenters(frames: HearingFrame[]): NonNullable<SongChart["local_centers"]> {
  const raw: NonNullable<SongChart["local_centers"]> = [];
  if (frames.length < 20) return raw;
  const dt = Math.max(40, (frames[1]?.t_ms ?? 80) - (frames[0]?.t_ms ?? 0));
  const win = Math.max(16, Math.round(8000 / dt));
  const hop = Math.max(8, Math.floor(win / 2));
  for (let i = 0; i < frames.length; i += hop) {
    const slice = frames.slice(i, i + win);
    const acc = new Array<number>(12).fill(0);
    for (const f of slice) {
      if (!f.chroma) continue;
      const w = (f.left_ear.level + f.right_ear.level) * 0.5;
      for (let k = 0; k < 12; k++) acc[k] += (f.chroma[k] ?? 0) * w;
    }
    const est = estimateTonic(acc);
    if (!est) continue;
    raw.push({
      t_start_ms: slice[0]!.t_ms,
      t_end_ms: slice[slice.length - 1]!.t_ms,
      tonic: est.name,
      mode: est.mode,
      corr: Math.round(est.corr * 100) / 100,
    });
  }
  const out: NonNullable<SongChart["local_centers"]> = [];
  let hold: (typeof raw)[0] | null = null;
  let persist = 0;
  for (const c of raw) {
    if (!hold) {
      hold = { ...c };
      persist = 1;
      continue;
    }
    const same = hold.tonic === c.tonic && hold.mode === c.mode;
    if (same) {
      persist++;
      hold.t_end_ms = c.t_end_ms;
      hold.corr = Math.max(hold.corr, c.corr);
      continue;
    }
    const beats = c.corr > hold.corr + 0.08 && persist >= 1;
    if (beats && persist >= 2) {
      out.push(hold);
      hold = { ...c };
      persist = 1;
    } else {
      hold.t_end_ms = c.t_end_ms;
    }
  }
  if (hold) out.push(hold);
  return out;
}

function vocalMelody(notes: NoteEvent[], frames: HearingFrame[], vMask: boolean[]): NoteEvent[] {
  const mask = new Set<number>();
  frames.forEach((f, i) => {
    if (vMask[i]) mask.add(f.t_ms);
  });
  const gated = notes.filter((n) => {
    if (n.midi < 55 || n.midi > 76) return false;
    if (n.dur_ms < 400) return false;
    const span = frames.filter((f) => f.t_ms >= n.t_ms && f.t_ms <= n.t_ms + n.dur_ms);
    if (!span.length) return false;
    const v = span.filter((f) => mask.has(f.t_ms)).length / span.length;
    return v >= 0.55;
  });
  const out: NoteEvent[] = [];
  for (const n of gated) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(n.midi - prev.midi) >= 11) continue;
    out.push(n);
  }
  return out;
}

function macroTension(frames: HearingFrame[]): { peak_ms: number; peak: number } {
  if (!frames.length) return { peak_ms: 0, peak: 0 };
  const e = frames.map((f) => (f.left_ear.level + f.right_ear.level) * 0.5);
  const o = frames.map((f) => Math.max(f.left_ear.onset, f.right_ear.onset, f.flux));
  const c = frames.map((f) => f.centroid_hz / 4000);
  const v = frames.map((f) => (f.vocal_gate ? 1 : f.vocal_likelihood ?? 0));
  const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const me = mean(e);
  const mo = mean(o);
  const mc = mean(c);
  let bestI = 0;
  let best = -Infinity;
  for (let i = 0; i < frames.length; i++) {
    const t = (e[i]! - me) * 2.2 + (o[i]! - mo) * 1.4 + (c[i]! - mc) * 0.8 + v[i]! * 0.5;
    if (t > best) {
      best = t;
      bestI = i;
    }
  }
  return { peak_ms: frames[bestI]!.t_ms, peak: Math.round(best * 100) / 100 };
}

export function attachPastedLyrics(text: string, durationMs: number): LyricLine[] {
  const lines = text
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) return [];
  return lines.map((line, i) => ({
    t_ms: Math.round((i / Math.max(1, lines.length)) * durationMs),
    text: line,
    source: "pasted" as const,
  }));
}

export function formatChordChart(chart: SongChart): string {
  if (!chart.chords.length) return "(no stable harmony measured)";
  const lines: string[] = [];
  const sections = chart.sections.length
    ? chart.sections
    : [{ t_start_ms: 0, t_end_ms: Infinity, label: "A", hypothesis: "", role: "section" as const, energy_mean: 0 }];
  for (const sec of sections) {
    const chords = chart.chords.filter(
      (c) => c.t_ms >= sec.t_start_ms && c.t_ms < sec.t_end_ms,
    );
    if (!chords.length) continue;
    const heading = sec.hypothesis.split(" · ")[0] ?? sec.label;
    lines.push(`[${heading}]  ${fmtTime(sec.t_start_ms)}`);
    const symbols = chords.map((c) => c.roman || c.symbol);
    const letters = chords.map((c) => c.symbol);
    for (let i = 0; i < symbols.length; i += 4) {
      const bar = symbols.slice(i, i + 4);
      while (bar.length < 4) bar.push("—");
      lines.push(`| ${bar.map((s) => s.padEnd(6, " ")).join(" | ")} |`);
    }
    if (chords.some((c) => c.roman)) {
      for (let i = 0; i < letters.length; i += 4) {
        const bar = letters.slice(i, i + 4);
        while (bar.length < 4) bar.push("—");
        lines.push(`  ${bar.map((s) => s.padEnd(6, " ")).join("   ")}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

export function fmtTime(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, "0")}`;
}

/** Sparse, sharp peaks — the click/metronome candidates. Denser onsets stay in onsetMs. */
function sparseRegularOnsets(frames: HearingFrame[]): number[] {
  const tickMs: number[] = [];
  const tickFlux: number[] = [];
  for (const f of frames) {
    if (!f.ticks) continue;
    for (let i = 0; i < f.ticks.t_ms.length; i++) {
      tickMs.push(f.ticks.t_ms[i] ?? 0);
      tickFlux.push(f.ticks.flux[i] ?? 0);
    }
  }
  if (tickFlux.length < 8) {
    return frames
      .filter((f) => Math.max(f.left_ear.onset, f.right_ear.onset, f.flux) > 0.45)
      .map((f) => f.t_ms);
  }
  const mean = tickFlux.reduce((a, b) => a + b, 0) / tickFlux.length;
  const sd = Math.sqrt(tickFlux.reduce((a, b) => a + (b - mean) ** 2, 0) / tickFlux.length);
  const thr = mean + 1.8 * sd;
  const out: number[] = [];
  let last = -1e9;
  for (let i = 1; i < tickFlux.length - 1; i++) {
    const v = tickFlux[i]!;
    if (!(v > tickFlux[i - 1]! && v >= tickFlux[i + 1]!)) continue;
    if (v < thr) continue;
    const t = tickMs[i]!;
    if (t - last < 200) continue; // refractory: click-like, not strum
    out.push(t);
    last = t;
  }
  return out;
}
