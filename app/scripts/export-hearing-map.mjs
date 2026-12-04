#!/usr/bin/env node
/**
 * Headless hearing-map export (Riven, 2026-12-04).
 *
 * Does what a person does in the app (play a file, let it seal, MapPanel ->
 * "download JSON" / "download digest"), without a browser:
 *
 *   ffmpeg decode -> harness/offline-engine.ts hearPcm (replica of AudioEngine
 *   snapshots) -> assembleMap (the seal path in FoxEarsApp.sealMap) ->
 *   fileEncounter/plannedPass (jukebox, fresh in-memory localStorage = first
 *   listen) -> slimMap (drop painting_png) -> JSON.stringify(map, null, 2)
 *   (MapPanel.downloadJson) and digestMap(map) (MapPanel.downloadDigest).
 *
 * Usage:
 *   node scripts/export-hearing-map.mjs <audio-file> [--out DIR] [--sens 0.58]
 *        [--name "title as the app would see the file name"] [--no-check]
 *
 * Writes <slug>.hearing-map.json and <slug>.hearing-map.digest.txt into --out
 * (default: cwd) and prints the paths. Needs ffmpeg on PATH. Exit code 1 if the
 * sanity checks fail. Pure Node: no network, no audio leaves the machine, and
 * nothing is written into the repo unless you point --out there (don't).
 *
 * Differences from a real browser export are listed in the sample README; the
 * main ones: decode (ffmpeg, fixed 44.1 kHz stereo) vs the browser's decoder and
 * AudioContext rate; offline replica of the AnalyserNode; no lyrics lookup
 * (lyrics.source "none"); no painting (slimMap strips it anyway).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@/": resolve(root, "src") + "/" } });

const SR = 44100;

function parseArgs(argv) {
  const o = { out: process.cwd(), sens: 0.58, name: null, check: true, file: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") o.out = resolve(argv[++i]);
    else if (a === "--sens") o.sens = Number(argv[++i]);
    else if (a === "--name") o.name = argv[++i];
    else if (a === "--no-check") o.check = false;
    else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else o.file = a;
  }
  if (!o.file) throw new Error("usage: export-hearing-map.mjs <audio-file> [--out DIR] [--sens 0.58] [--name NAME] [--no-check]");
  return o;
}

/** Same decode as harness/fox-calibrate.ts: 44.1 kHz stereo float32 via ffmpeg. */
function decode(path) {
  const buf = execFileSync("ffmpeg", ["-v", "error", "-i", path, "-f", "f32le", "-ac", "2", "-ar", String(SR), "-"], { maxBuffer: 1 << 30 });
  const f = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
  const n = f.length >> 1;
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    L[i] = f[2 * i];
    R[i] = f[2 * i + 1];
  }
  return { L, R };
}

/** A fresh browser profile: the jukebox reads/writes window.localStorage. */
function installFreshStorage() {
  const mem = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => void mem.set(k, String(v)),
      removeItem: (k) => void mem.delete(k),
    },
  };
}

/** MapPanel.slimMap: strip only the painting. */
function slimMap(map) {
  const { painting_png: _p, ...rest } = map;
  return rest;
}

/** MapPanel.downloadJson / downloadDigest file stem. */
const slugOf = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40) || "hearing-map";

const TOP_KEYS = ["schema", "version", "title", "source", "duration_ms", "sample_interval_ms", "captured_at", "frames", "objects", "conflicts", "graph", "chart", "listen", "grammar"];

function sanity(map, digestMap) {
  const problems = [];
  if (map.schema !== "fox-ears-hearing-map-1.1") problems.push(`schema ${map.schema}`);
  if (map.version !== "fox-ears-0.3") problems.push(`version ${map.version}`);
  for (const k of TOP_KEYS) if (!(k in map)) problems.push(`missing ${k}`);
  if ("painting_png" in map) problems.push("painting_png present");
  if (!Array.isArray(map.frames) || map.frames.length < 3) problems.push("too few frames");
  const g = map.graph;
  for (const k of ["t_ms", "energy", "spatial", "onset"]) if (!Array.isArray(g?.[k])) problems.push(`graph.${k}`);
  for (const k of ["key", "tempo_bpm", "chords", "sections", "vocal_regions", "lyrics"]) if (!(k in (map.chart ?? {}))) problems.push(`chart.${k}`);
  const text = digestMap(map);
  if (typeof text !== "string" || text.length < 200) problems.push("digestMap returned too little");
  return problems;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  installFreshStorage();
  const { hearPcm } = await jiti.import(resolve(root, "../harness/offline-engine.ts"));
  const { assembleMap } = await jiti.import(resolve(root, "src/lib/hearing/bind.ts"));
  const { digestMap } = await jiti.import(resolve(root, "src/lib/hearing/digest.ts"));
  const { fileEncounter, plannedPass } = await jiti.import(resolve(root, "src/lib/jukebox.ts"));
  const { SAMPLE_INTERVAL_MS } = await jiti.import(resolve(root, "src/lib/hearing/sampler.ts"));

  const fileName = o.name ?? basename(o.file); // the app uses File.name, extension included
  const { L, R } = decode(o.file);
  const durationMs = (L.length / SR) * 1000;
  const frames = hearPcm(L, R, SR, { sensitivity: o.sens });
  if (frames.length < 3) throw new Error("not enough field to map (under 3 frames)");

  // FoxEarsApp.sealMap, file source, no lyrics found (lookupPublishedLyrics is a server call).
  const plan = plannedPass(fileName, durationMs);
  const next = assembleMap({
    title: fileName,
    sourceKind: "file",
    sourceName: fileName,
    frames,
    intervalMs: SAMPLE_INTERVAL_MS,
    lyrics: { source: "none", text: "", lines: [] },
    pass: plan.options,
  });
  const song = fileEncounter(next, plan.kind, plan.focus);
  const following = plannedPass(song.title, song.duration_ms);
  next.listen = { n: song.model.listens, pass: plan.kind, song_id: song.identity, next: following.kind, why: following.why };

  const slim = slimMap(next);
  const json = JSON.stringify(slim, null, 2);
  const digest = digestMap(next); // MapPanel digests the map it holds (painting does not matter)

  const problems = o.check ? sanity(JSON.parse(json), digestMap) : [];
  if (o.check && digestMap(JSON.parse(json)) !== digest) problems.push("digest differs after JSON round trip");

  const slug = slugOf(next.title);
  mkdirSync(o.out, { recursive: true });
  const jsonPath = resolve(o.out, `${slug}.hearing-map.json`);
  const txtPath = resolve(o.out, `${slug}.hearing-map.digest.txt`);
  writeFileSync(jsonPath, json);
  writeFileSync(txtPath, digest);

  const c = next.chart;
  console.log(JSON.stringify({
    json: jsonPath, digest: txtPath, bytes: json.length, frames: frames.length, duration_s: Math.round(durationMs) / 1000,
    key: c.key ? `${c.key.tonic} ${c.key.mode}` : null, tempo_bpm: c.tempo_bpm, chords: c.chords.length, sections: c.sections.length,
    problems,
  }, null, 2));
  if (problems.length) process.exit(1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
