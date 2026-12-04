// The headless export runs end to end on a short synthetic clip (no recording of
// anyone's, nothing written into the repo). Skipped when ffmpeg is not installed.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

/** 16 s of strummed C / Am / F / G triads, 16-bit stereo WAV at 44.1 kHz. */
function synthWav() {
  const sr = 44100, secs = 16, n = sr * secs;
  const triads = [[48, 52, 55], [45, 48, 52], [53, 57, 60], [43, 47, 50]];
  const hz = (m) => 440 * 2 ** ((m - 69) / 12);
  const buf = Buffer.alloc(44 + n * 4);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const t = i / sr, beat = Math.floor(t / 0.5), tb = t - beat * 0.5;
    const tri = triads[Math.floor(beat / 4) % 4];
    const env = Math.exp(-tb * 4) * Math.min(1, tb * 300);
    let v = 0;
    for (const m of tri) v += Math.sin(2 * Math.PI * hz(m) * t) + 0.3 * Math.sin(4 * Math.PI * hz(m) * t);
    const s = Math.round((v / 4) * env * 0.6 * 32767);
    buf.writeInt16LE(s, 44 + i * 4); buf.writeInt16LE(s, 46 + i * 4);
  }
  return buf;
}

test("export-hearing-map writes a slim, valid hearing map and its digest", { skip: !hasFfmpeg, timeout: 120000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "fox-export-"));
  try {
    const wav = join(dir, "Synthetic Clip.wav");
    writeFileSync(wav, synthWav());
    const out = execFileSync("node", [resolve(here, "export-hearing-map.mjs"), wav, "--out", dir], { encoding: "utf8" });
    const report = JSON.parse(out);
    assert.deepEqual(report.problems, []);
    const map = JSON.parse(readFileSync(report.json, "utf8"));
    assert.equal(map.schema, "fox-ears-hearing-map-1.1");
    assert.equal(map.title, "Synthetic Clip.wav"); // the app titles a file by File.name
    assert.equal("painting_png" in map, false); // slimMap strips only the painting
    assert.equal(map.listen.n, 1); // fresh profile: first listen
    assert.ok(map.frames.length > 100 && map.chart.chords.length > 0);
    assert.match(report.json, /synthetic-clip-wav\.hearing-map\.json$/);
    assert.match(readFileSync(report.digest, "utf8"), /^FOX EARS PROSTHETIC HEARING BRIEF/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
