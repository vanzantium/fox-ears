/**
 * Device library storage guard (2026-12-01).
 * Groove points are not written to localStorage; they are rebuilt on load.
 * Writes catch QuotaExceededError and never silently drop the library.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@/": resolve(root, "src") + "/" } });
const lib = await jiti.import(resolve(root, "src/lib/library.ts"));
const { emptyChart, buildChart } = await jiti.import(resolve(root, "src/lib/hearing/score.ts"));
const groove = await jiti.import(resolve(root, "src/lib/hearing/groove.ts"));
const { GROOVE_ALGORITHM_VERSION, groovePointsDigest } = groove;

const {
  saveLocalMap,
  listLocalMaps,
  getLocalMap,
  deleteLocalMap,
  slimForStorage,
  withoutGroove,
  restoreGroovePoints,
  isQuotaError,
  LIBRARY_STORAGE_KEY,
  LIBRARY_MAX,
} = lib;

function emptyGraph() {
  return {
    t_ms: [], energy: [], spatial: [], centroid_hz: [], onset: [],
    pitch_midi: [], vocal: [], tension: [], degree: [],
    band_500: [], band_1000: [], band_2000: [], band_4000: [],
  };
}

function wrapMap(title, frames, chart, extra = {}) {
  return {
    schema: "fox-ears-hearing-map-1.1",
    version: "fox-ears-0.3",
    title,
    source: { kind: "demo", name: title },
    duration_ms: extra.duration_ms ?? (frames.at(-1)?.t_ms ?? 1000),
    sample_interval_ms: 10,
    captured_at: extra.captured_at ?? "2026-12-01T00:00:00",
    frames,
    objects: [],
    conflicts: [],
    graph: emptyGraph(),
    chart,
    grammar: { cue_hierarchy: [], break_conditions: [], persistence_conditions: [], conflict_rule: "" },
    ...extra,
  };
}

function grooveFrames() {
  const BEAT = 500;
  const BAR = 4 * BEAT;
  const out = [];
  const end = 8 * BAR;
  for (let t = 0; t < end; t += 10) {
    const second = t >= 4 * BAR;
    const ch = new Array(12).fill(0.01);
    const bc = new Array(12).fill(0.02);
    const pcs = second ? [7, 11, 2] : [0, 4, 7];
    const w = [0.4, 0.3, 0.25];
    pcs.forEach((pc, i) => { ch[pc] = Math.max(ch[pc], w[i] ?? 0.12); });
    bc[second ? 7 : 0] = 0.8;
    const level = second ? 0.6 : 0.3;
    out.push({
      t_ms: t,
      left_ear: { level, bands: { 500: second ? 0.4 : 0.2, 1000: 0.1, 2000: 0.1, 4000: 0.1 }, onset: 0 },
      right_ear: { level, bands: { 500: second ? 0.4 : 0.2, 1000: 0.1, 2000: 0.1, 4000: 0.1 }, onset: 0 },
      binaural_measurement: { level_delta_L_minus_R: 0, itd_ms_R_minus_L: null },
      centroid_hz: second ? 1600 : 800, flux: 0.05, pitch_hz: null,
      midi: second ? 67 : 60, note: null,
      pitch_confidence: 0.9, harmonicity: 0,
      chroma: ch, bass_chroma: bc,
      vocal_likelihood: 0, vocal_gate: false,
    });
  }
  return out;
}

function fatBars(n) {
  return Array.from({ length: n }, (_, i) => ({
    index: i,
    t_start_ms: i * 500,
    t_end_ms: i * 500 + 500,
    energy: 0.2,
    brightness_hz: 1200,
    pitch_midi: 60,
    chroma_top: "C",
  }));
}

function fatPoints(n) {
  const chroma = "900000000000";
  return Array.from({ length: n }, (_, i) => ({
    t_ms: i * 40,
    energy: 0.2,
    pitch_midi: 60,
    pitch_conf: 0.9,
    flux: 0.01,
    onset: 0,
    centroid_hz: 800,
    lean: 0,
    band_500: 0.1,
    band_1000: 0.1,
    band_2000: 0.1,
    band_4000: 0.1,
    chroma,
    bass: chroma,
  }));
}

function mapWithGroove(title, { bars = 8, points = 20, transduction = "" } = {}) {
  const frames = [{
    t_ms: 0,
    left_ear: { level: 0.2, bands: { 500: 0.1, 1000: 0.1, 2000: 0.1, 4000: 0.1 }, onset: 0 },
    right_ear: { level: 0.2, bands: { 500: 0.1, 1000: 0.1, 2000: 0.1, 4000: 0.1 }, onset: 0 },
    binaural_measurement: { level_delta_L_minus_R: 0, itd_ms_R_minus_L: null },
    centroid_hz: 800, flux: 0, pitch_hz: 261.6, midi: 60, note: "C4",
    pitch_confidence: 0.9, harmonicity: 0,
    chroma: new Array(12).fill(0.01), bass_chroma: new Array(12).fill(0),
    vocal_likelihood: 0,
  }];
  const chart = {
    ...emptyChart(),
    groove: {
      label: "SOFT",
      status: "experimental-uncalibrated",
      caveat: "test",
      method: "test",
      hop_ms: 40,
      n_points: points,
      duration_ms: 1000,
      pitch_range: { low: 60, high: 60 },
      points: fatPoints(points),
      ribbons: { energy: "5", brightness: "5", pitch: "5", chroma: "C" },
      ribbon_step_ms: 40,
      bars: fatBars(bars),
    },
  };
  return wrapMap(title, frames, chart, { duration_ms: 1000 + title.length, transduction });
}

function installStorage(limit = Infinity) {
  let cap = limit;
  const store = new Map();
  const storage = {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      const val = String(v);
      const next = new Map(store);
      next.set(String(k), val);
      let n = 0;
      for (const [a, b] of next) n += a.length + b.length;
      if (n > cap) {
        const err = new Error("The quota has been exceeded.");
        err.name = "QuotaExceededError";
        err.code = 22;
        throw err;
      }
      store.clear();
      for (const [a, b] of next) store.set(a, b);
    },
    removeItem(k) { store.delete(String(k)); },
    clear() { store.clear(); },
    key(i) { return [...store.keys()][i] ?? null; },
    get length() { return store.size; },
    _size() {
      let n = 0;
      for (const [a, b] of store) n += a.length + b.length;
      return n;
    },
    _raw() { return store.get(LIBRARY_STORAGE_KEY) ?? null; },
    _setLimit(n) { cap = n; },
  };
  globalThis.window = { localStorage: storage };
  return storage;
}

function teardown() {
  delete globalThis.window;
}

test("isQuotaError recognises the usual browser names and codes", () => {
  assert.equal(isQuotaError({ name: "QuotaExceededError" }), true);
  assert.equal(isQuotaError({ name: "NS_ERROR_DOM_QUOTA_REACHED" }), true);
  assert.equal(isQuotaError({ code: 22 }), true);
  assert.equal(isQuotaError({ code: 1014 }), true);
  assert.equal(isQuotaError(new Error("nope")), false);
  assert.equal(isQuotaError(null), false);
});

test("with no window, the library is empty and a save does not throw", () => {
  teardown();
  assert.deepEqual(listLocalMaps(), []);
  const result = saveLocalMap(mapWithGroove("ssr"));
  assert.equal(result.saved, false);
  assert.match(result.warning, /No browser storage/);
});

test("existing v1 libraries with full points still load", () => {
  const storage = installStorage();
  try {
    const map = mapWithGroove("legacy", { points: 15, bars: 4 });
    const payload = [{
      id: "legacy-id",
      title: map.title,
      sourceKind: map.source.kind,
      durationMs: map.duration_ms,
      createdAt: map.captured_at,
      map,
    }];
    storage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(payload));
    const listed = listLocalMaps();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].map.chart.groove.points.length, 15, "list leaves the stored shape alone");
    const loaded = getLocalMap("legacy-id");
    assert.ok(loaded);
    assert.equal(loaded.map.chart.groove.points.length, 15, "get keeps existing points");
    assert.equal(loaded.map.chart.groove.bars.length, 4);
  } finally {
    teardown();
  }
});

/**
 * Real maps store 80 ms sampler frames and are often a few cents off A440.
 * buildChart seals the groove from the tuned 10 ms grid, so a rebuild has to
 * go through the same step. (A 10 ms, unpitched fixture cannot tell the two
 * paths apart, which is how the first version slipped through.)
 */
function samplerFrames({ stepMs = 80, cents = 35 } = {}) {
  const BAR = 2000;
  const out = [];
  for (let t = 0; t < 16 * BAR; t += stepMs) {
    const second = Math.floor(t / (4 * BAR)) % 2 === 1;
    const ch = new Array(12).fill(0.01);
    const bc = new Array(12).fill(0.02);
    (second ? [7, 11, 2] : [0, 4, 7]).forEach((pc, i) => { ch[pc] = [0.4, 0.3, 0.25][i]; });
    bc[second ? 7 : 0] = 0.8;
    const midi = (second ? 67 : 60) + ((t / 500) % 4 === 0 ? 0 : 2);
    const hz = 440 * 2 ** ((midi - 69) / 12) * 2 ** (cents / 1200);
    const level = (second ? 0.6 : 0.3) + 0.2 * Math.sin(t / 300);
    const ear = { level, bands: { 500: second ? 0.4 : 0.2, 1000: 0.1, 2000: 0.1, 4000: 0.1 }, onset: t % 500 < stepMs ? 0.8 : 0 };
    out.push({
      t_ms: t, left_ear: ear, right_ear: ear,
      binaural_measurement: { level_delta_L_minus_R: 0, itd_ms_R_minus_L: null },
      centroid_hz: second ? 1600 : 800, flux: t % 500 < stepMs ? 0.6 : 0.05,
      pitch_hz: hz, midi, note: null, pitch_confidence: 0.9, harmonicity: 0.5,
      chroma: ch, bass_chroma: bc, vocal_likelihood: 0, vocal_gate: false,
    });
  }
  return out;
}

test("a reopened map gets back exactly the groove it was sealed with (80 ms frames, detuned)", () => {
  installStorage();
  try {
    const frames = samplerFrames();
    const chart = buildChart(frames, { source: "none", text: "", lines: [] });
    assert.ok(chart.groove?.points.length > 0, "fixture seals a groove");
    assert.equal(chart.tuning?.applied, true, "fixture is detuned enough for the tuning step to apply");
    const saved = saveLocalMap(wrapMap("sampler", frames, chart));
    assert.equal(saved.saved, true);
    const back = getLocalMap(saved.entry.id).map.chart.groove;
    assert.deepEqual(back.points, chart.groove.points);
    assert.deepEqual(back.ribbons, chart.groove.ribbons);
    assert.deepEqual(back.bars, chart.groove.bars);
    assert.equal(back.n_points, chart.groove.n_points);
  } finally {
    teardown();
  }
});

test("getLocalMap rebuilds omitted points from frames and beats", () => {
  installStorage();
  try {
    const frames = grooveFrames();
    const chart = buildChart(frames, { source: "none", text: "", lines: [] });
    assert.ok(chart.groove?.points.length > 0, "fixture seals a groove");
    const sealed = chart.groove.points.slice();
    const map = wrapMap("etude", frames, chart);
    const result = saveLocalMap(map);
    assert.equal(result.saved, true);
    assert.equal(result.entry.map.chart.groove.points.length, 0);

    const loaded = getLocalMap(result.entry.id);
    assert.ok(loaded);
    assert.equal(loaded.map.chart.groove.points.length, sealed.length);
    assert.equal(loaded.map.chart.groove.points_omitted, false);
    assert.deepEqual(loaded.map.chart.groove.points, sealed);
    assert.equal(loaded.map.chart.groove.ribbons.energy, chart.groove.ribbons.energy);
  } finally {
    teardown();
  }
});

test("painting_png is stripped and a second save of the same title replaces the first", () => {
  installStorage();
  try {
    const first = mapWithGroove("same", { points: 4 });
    first.painting_png = "data:image/png;base64,AAA";
    const a = saveLocalMap(first);
    const second = mapWithGroove("same", { points: 4 });
    second.transduction = "revised reading";
    const b = saveLocalMap(second);
    assert.equal(a.saved && b.saved, true);
    const all = listLocalMaps();
    assert.equal(all.length, 1);
    assert.equal(all[0].id, a.entry.id, "id is stable on replace");
    assert.equal(all[0].map.transduction, "revised reading");
    assert.equal(all[0].map.painting_png, undefined);
  } finally {
    teardown();
  }
});

test("the library caps at LIBRARY_MAX entries, newest first", () => {
  installStorage();
  try {
    for (let i = 0; i < LIBRARY_MAX + 3; i++) {
      const m = mapWithGroove(`song-${i}`, { points: 2, bars: 1 });
      m.duration_ms = 1000 + i;
      const r = saveLocalMap(m);
      assert.equal(r.saved, true);
    }
    const all = listLocalMaps();
    assert.equal(all.length, LIBRARY_MAX);
    assert.equal(all[0].title, `song-${LIBRARY_MAX + 2}`);
    assert.equal(all.at(-1).title, `song-3`);
  } finally {
    teardown();
  }
});

test("when even a grooveless map will not fit, the existing library is left unchanged", () => {
  installStorage();
  try {
    const kept = mapWithGroove("already-there", { bars: 2, points: 4 });
    const first = saveLocalMap(kept);
    assert.equal(first.saved, true);
    const before = globalThis.window.localStorage._raw();

    const huge = mapWithGroove("too-big", { bars: 2, points: 4, transduction: "Z".repeat(200_000) });
    // A tight cap: enough for the small map already stored, not for the huge one.
    const cap = before.length + 100;
    const store = installStorage(cap);
    store.setItem(LIBRARY_STORAGE_KEY, before);

    const r = saveLocalMap(huge);
    assert.equal(r.saved, false);
    assert.ok(r.warning && /full/.test(r.warning));
    assert.ok(/Nothing already saved was changed/.test(r.warning));
    const still = listLocalMaps();
    assert.equal(still.length, 1);
    assert.equal(still[0].title, "already-there");
    assert.equal(store._raw(), before);
  } finally {
    teardown();
  }
});

test("deleteLocalMap removes one entry and leaves the others", () => {
  installStorage();
  try {
    const a = saveLocalMap(mapWithGroove("keep", { bars: 1, points: 2 }));
    const b = saveLocalMap(mapWithGroove("drop", { bars: 1, points: 2 }));
    assert.equal(a.saved && b.saved, true);
    assert.equal(listLocalMaps().length, 2);
    assert.equal(deleteLocalMap(b.entry.id), true);
    const all = listLocalMaps();
    assert.equal(all.length, 1);
    assert.equal(all[0].title, "keep");
  } finally {
    teardown();
  }
});

test("restoreGroovePoints is a no-op when points are already present or frames are missing", () => {
  const frames = grooveFrames();
  const chart = buildChart(frames, { source: "none", text: "", lines: [] });
  const full = wrapMap("full", frames, chart);
  const same = restoreGroovePoints(full);
  assert.equal(same.chart.groove.points.length, chart.groove.points.length);
  const empty = wrapMap("empty", [], { ...emptyChart(), groove: { ...chart.groove, points: [], points_omitted: true } });
  const unchanged = restoreGroovePoints(empty);
  assert.equal(unchanged.chart.groove.points.length, 0);
});

// ---------------------------------------------------------------------------
// Arch integration ruling, 2026-12-01: provenance, version, protection.
// These use REAL sealed maps (buildChart on sampler frames), because a groove
// that cannot be rebuilt is now kept, and the old synthetic fixtures were never
// rebuildable.
// ---------------------------------------------------------------------------

function realMap(title, { pad = 0, cents = 0, stepMs = 80 } = {}) {
  const frames = samplerFrames(stepMs, cents);
  const chart = buildChart(frames, { source: "none", text: "", lines: [] });
  assert.ok(chart.groove?.points.length > 0, "fixture seals a groove");
  const map = wrapMap(title, frames, chart, { transduction: "x".repeat(pad) });
  map.duration_ms = 1000 + title.length;
  return map;
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const stripGroove = (chart) => { const { groove: _g, groove_dropped: _d, ...rest } = chart; return rest; };

test("algorithm fingerprint: analyseGroove output on the fixture is pinned to GROOVE_ALGORITHM_VERSION", () => {
  const frames = grooveFrames();
  const chart = buildChart(frames, { source: "none", text: "", lines: [] });
  const digest = groovePointsDigest(chart.groove.points);
  // If this fails, analyseGroove changed. Bump GROOVE_ALGORITHM_VERSION in groove.ts
  // (so saved maps are not rebuilt with a different algorithm) and update both here.
  assert.equal(GROOVE_ALGORITHM_VERSION, "groove-1.1+brightness-rel-2026-12-01");
  assert.equal(digest, "b3dec78954231aa6:400");
});

test("a verified save drops the points and stamps provenance and the algorithm version", () => {
  const storage = installStorage();
  try {
    const map = realMap("racer");
    const sealed = clone(map.chart.groove);
    const r = saveLocalMap(map);
    assert.equal(r.saved, true);
    assert.equal(r.warning, null);
    const g = r.entry.map.chart.groove;
    assert.equal(g.points.length, 0);
    assert.equal(g.points_omitted, true);
    assert.equal(g.reconstruction.algorithm_version, GROOVE_ALGORITHM_VERSION);
    assert.equal(g.reconstruction.n_points, sealed.points.length);
    assert.equal(g.reconstruction.points_digest, groovePointsDigest(sealed.points));
    assert.match(g.reconstruction.source, /frames\+chart\.beats/);
    assert.deepEqual(g.ribbons, sealed.ribbons);
    assert.deepEqual(g.bars, sealed.bars);
    assert.ok(!storage._raw().includes('"pitch_conf"'), "raw points are not in localStorage");
  } finally { teardown(); }
});

test("save, reopen, export: the chart is byte-identical, the groove comes back verified", () => {
  installStorage();
  try {
    const map = realMap("roundtrip", { cents: 35 });
    const exportBefore = JSON.stringify(map);
    const r = saveLocalMap(map);
    const reopened = getLocalMap(r.entry.id).map;
    // Export is JSON.stringify of the (painting-free) map, as MapPanel does.
    const exported = JSON.parse(JSON.stringify(reopened));
    assert.equal(JSON.stringify(stripGroove(exported.chart)), JSON.stringify(stripGroove(map.chart)), "key, tempo, chords, sections and every non-groove field unchanged");
    assert.equal(JSON.stringify(exported.frames), JSON.stringify(map.frames));
    assert.deepEqual(exported.chart.groove.points, map.chart.groove.points);
    assert.deepEqual(exported.chart.groove.ribbons, map.chart.groove.ribbons);
    assert.deepEqual(exported.chart.groove.bars, map.chart.groove.bars);
    assert.equal(exported.chart.groove.points_status, "rebuilt-verified");
    assert.equal(exported.chart.groove.status, "experimental-uncalibrated");
    assert.equal(exported.chart.groove.label, "SOFT");
    // The in-memory map the user had was not mutated by saving.
    assert.equal(JSON.stringify(map), exportBefore);
  } finally { teardown(); }
});

test("a groove that cannot be rebuilt is kept: no frames on the map", () => {
  const storage = installStorage();
  try {
    const map = realMap("noframes");
    map.frames = [];
    const r = saveLocalMap(map);
    assert.equal(r.saved, true);
    const g = r.entry.map.chart.groove;
    assert.equal(g.points.length, map.chart.groove.points.length, "points kept");
    assert.equal(g.reconstruction, undefined, "no provenance claimed");
    assert.ok(storage._raw().includes('"pitch_conf"'), "points are in storage");
    const back = getLocalMap(r.entry.id).map.chart.groove;
    assert.deepEqual(back.points, map.chart.groove.points);
  } finally { teardown(); }
});

test("a groove whose rebuild differs from the sealed points is kept", () => {
  installStorage();
  try {
    const map = realMap("edited");
    map.chart.groove.points[3] = { ...map.chart.groove.points[3], energy: 0.987 };
    const r = saveLocalMap(map);
    assert.equal(r.entry.map.chart.groove.points.length, map.chart.groove.points.length);
    assert.equal(r.entry.map.chart.groove.reconstruction, undefined);
    assert.equal(r.entry.map.chart.groove.points[3].energy, 0.987);
  } finally { teardown(); }
});

test("an unrebuildable groove is never dropped for space: the save fails and the library is unchanged", () => {
  const storage = installStorage();
  try {
    const ok = saveLocalMap(realMap("already-there"));
    assert.equal(ok.saved, true);
    const before = storage._raw();
    const noFrames = realMap("no-frames-big", { pad: 50_000 });
    noFrames.frames = [];
    storage._setLimit(before.length + LIBRARY_STORAGE_KEY.length + 2000);
    const r = saveLocalMap(noFrames);
    assert.equal(r.saved, false);
    assert.match(r.warning, /Nothing already saved was changed/);
    assert.match(r.warning, /could not be proven rebuildable/);
    assert.equal(storage._raw(), before);
  } finally { teardown(); }
});

test("reopen with a different algorithm version: the sealed ribbons stay and nothing is substituted", () => {
  const storage = installStorage();
  try {
    const r = saveLocalMap(realMap("versioned"));
    const lib = JSON.parse(storage._raw());
    lib[0].map.chart.groove.reconstruction.algorithm_version = "groove-0.9-older";
    storage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(lib));
    const g = getLocalMap(r.entry.id).map.chart.groove;
    assert.equal(g.points_status, "unavailable-algorithm-changed");
    assert.equal(g.points.length, 0);
    assert.deepEqual(g.ribbons, lib[0].map.chart.groove.ribbons);
    assert.deepEqual(g.bars, lib[0].map.chart.groove.bars);
    assert.equal(g.reconstruction.algorithm_version, "groove-0.9-older", "provenance preserved");
  } finally { teardown(); }
});

test("reopen when the stored frames no longer reproduce the points: flagged, not substituted", () => {
  const storage = installStorage();
  try {
    const r = saveLocalMap(realMap("drifted"));
    const lib = JSON.parse(storage._raw());
    for (const f of lib[0].map.frames) f.left_ear.level = Math.min(1, f.left_ear.level * 0.5);
    storage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(lib));
    const g = getLocalMap(r.entry.id).map.chart.groove;
    assert.equal(g.points_status, "unavailable-digest-mismatch");
    assert.equal(g.points.length, 0);
    assert.deepEqual(g.ribbons, lib[0].map.chart.groove.ribbons);
  } finally { teardown(); }
});

test("reopen after the frames were lost: flagged unavailable, ribbons and bars intact", () => {
  const storage = installStorage();
  try {
    const r = saveLocalMap(realMap("lostframes"));
    const lib = JSON.parse(storage._raw());
    lib[0].map.frames = [];
    storage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(lib));
    const m = getLocalMap(r.entry.id).map;
    assert.equal(m.chart.groove.points_status, "unavailable-no-frames");
    assert.equal(m.chart.groove.points.length, 0);
    assert.ok(m.chart.groove.ribbons.energy.length > 0);
    assert.ok(m.chart.groove.bars.length > 0);
    assert.equal(m.chart.groove.label, "SOFT");
  } finally { teardown(); }
});

test("a whole groove set aside for space leaves a verified recipe and comes back on reopen", () => {
  installStorage();
  try {
    const probe = realMap("squeezed");
    const a = JSON.stringify([makeEntryLike(slimForStorage(probe))]).length;
    const b = JSON.stringify([makeEntryLike(withoutGroove(probe))]).length;
    assert.ok(a > b, "dropping the whole groove saves bytes");
    // Midpoint: the slim-with-ribbons version does not fit, the grooveless one does.
    installStorage(Math.floor((a + b) / 2) + LIBRARY_STORAGE_KEY.length);
    const r = saveLocalMap(probe);
    assert.equal(r.saved, true, r.warning ?? "");
    assert.equal(r.dropped, "groove");
    assert.match(r.warning, /rebuilt when you reopen/);
    const stored = listLocalMaps()[0].map;
    assert.equal(stored.chart.groove, undefined);
    assert.equal(stored.chart.groove_dropped.algorithm_version, GROOVE_ALGORITHM_VERSION);
    const back = getLocalMap(r.entry.id).map;
    assert.deepEqual(back.chart.groove.points, probe.chart.groove.points);
    assert.deepEqual(back.chart.groove.ribbons, probe.chart.groove.ribbons);
    assert.equal(back.chart.groove_dropped, undefined);
    assert.equal(back.chart.groove.points_status, "rebuilt-verified");
  } finally { teardown(); }
});

test("a set-aside groove under a different algorithm version stays set aside, with its recipe preserved", () => {
  const storage = installStorage();
  try {
    const probe = realMap("setaside");
    const a = JSON.stringify([makeEntryLike(slimForStorage(probe))]).length;
    const b = JSON.stringify([makeEntryLike(withoutGroove(probe))]).length;
    storage._setLimit(Math.floor((a + b) / 2) + LIBRARY_STORAGE_KEY.length);
    const r = saveLocalMap(probe);
    assert.equal(r.dropped, "groove");
    storage._setLimit(Infinity);
    const lib = JSON.parse(storage._raw());
    lib[0].map.chart.groove_dropped.algorithm_version = "groove-0.9-older";
    storage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(lib));
    const m = getLocalMap(r.entry.id).map;
    assert.equal(m.chart.groove, undefined, "nothing substituted");
    assert.equal(m.chart.groove_dropped.algorithm_version, "groove-0.9-older", "recipe preserved");
  } finally { teardown(); }
});

test("older maps are set aside only where a rebuild is proven; an unrebuildable older groove stays whole", () => {
  const storage = installStorage();
  try {
    // Older map A: rebuildable. Older map B: no frames, so its groove must be kept.
    const A = realMap("older-a", { pad: 20_000 });
    const B = realMap("older-b", { pad: 20_000 });
    B.frames = [];
    assert.equal(saveLocalMap(A).saved, true);
    assert.equal(saveLocalMap(B).saved, true);
    const full = storage._raw();
    // Incoming has no frames, so its own groove cannot be set aside either: only older-a can give way.
    const incoming = realMap("incoming", { pad: 20_000 });
    incoming.frames = [];
    // Room for older-a's groove going away, but not for anything else.
    const lib = JSON.parse(full);
    const aOnly = lib.map((e) => (e.title === "older-a" ? { ...e, map: withoutGroove(e.map) } : e));
    const slimIncoming = makeEntryLike(slimForStorage(incoming));
    const cap = JSON.stringify([slimIncoming, ...aOnly]).length + 200;
    assert.ok(cap < JSON.stringify([slimIncoming, ...lib]).length, "fixture needs older-a's groove to go");
    assert.equal(withoutGroove(incoming), null, "incoming is unrebuildable");
    storage._setLimit(cap + LIBRARY_STORAGE_KEY.length);
    const r = saveLocalMap(incoming);
    assert.equal(r.saved, true, r.warning ?? "");
    assert.equal(r.slimmedOlder, 1);
    const all = listLocalMaps();
    assert.equal(all.find((e) => e.title === "older-a").map.chart.groove, undefined);
    assert.ok(all.find((e) => e.title === "older-a").map.chart.groove_dropped);
    const b = all.find((e) => e.title === "older-b").map.chart.groove;
    assert.equal(b.points.length, B.chart.groove.points.length, "unrebuildable groove kept with its points");
  } finally { teardown(); }
});

test("a pre-guard entry (points dropped, no provenance) restores only if the rebuild matches its ribbons and bars", () => {
  const storage = installStorage();
  try {
    const map = realMap("legacy-slim");
    const g = clone(map.chart.groove);
    const legacy = { ...clone(map), painting_png: undefined };
    legacy.chart.groove = { ...g, points: [], points_omitted: true };
    const entry = { id: "legacy", title: legacy.title, sourceKind: "demo", durationMs: legacy.duration_ms, createdAt: legacy.captured_at, map: legacy };
    storage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify([entry]));
    const ok = getLocalMap("legacy").map.chart.groove;
    assert.equal(ok.points_status, "rebuilt-verified");
    assert.deepEqual(ok.points, map.chart.groove.points);

    entry.map.chart.groove.ribbons.energy = "0".repeat(g.ribbons.energy.length);
    storage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify([entry]));
    const bad = getLocalMap("legacy").map.chart.groove;
    assert.equal(bad.points_status, "unavailable-digest-mismatch");
    assert.equal(bad.points.length, 0);
    assert.equal(bad.ribbons.energy, "0".repeat(g.ribbons.energy.length), "stored ribbons untouched");
  } finally { teardown(); }
});

test("a non-quota storage error reports failure without touching the library", () => {
  const storage = installStorage();
  try {
    assert.equal(saveLocalMap(realMap("first")).saved, true);
    const before = storage._raw();
    const orig = storage.setItem.bind(storage);
    storage.setItem = () => { const e = new Error("boom"); e.name = "SecurityError"; throw e; };
    const r = saveLocalMap(realMap("second"));
    assert.equal(r.saved, false);
    assert.match(r.warning, /Could not save/);
    storage.setItem = orig;
    assert.equal(storage._raw(), before);
  } finally { teardown(); }
});

test("the groove stays SOFT and experimental through save and reopen, and never touches labels", () => {
  installStorage();
  try {
    const map = realMap("soft");
    const r = saveLocalMap(map);
    const m = getLocalMap(r.entry.id).map;
    assert.equal(m.chart.groove.label, "SOFT");
    assert.equal(m.chart.groove.status, "experimental-uncalibrated");
    for (const k of ["key", "tempo_bpm", "chords", "sections", "beats"]) {
      assert.equal(JSON.stringify(m.chart[k]), JSON.stringify(map.chart[k]), k);
    }
  } finally { teardown(); }
});

function makeEntryLike(m) {
  return { id: "x".repeat(36), title: m.title, sourceKind: m.source.kind, durationMs: m.duration_ms, createdAt: m.captured_at, map: m };
}
