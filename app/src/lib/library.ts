import type { HearingMap } from "@/lib/hearing/types";
import { grooveFromFrames } from "@/lib/hearing/score";
import {
  GROOVE_ALGORITHM_VERSION,
  groovePointsDigest,
  type GrooveReconstruction,
  type GroovePointsStatus,
} from "@/lib/hearing/groove";
import { uid } from "@/lib/utils";

const KEY = "fox-ears-maps-v1";
const MAX = 24;

export type LibraryEntry = {
  id: string;
  title: string;
  sourceKind: HearingMap["source"]["kind"];
  durationMs: number;
  createdAt: string;
  map: HearingMap;
};

/**
 * What we had to drop so the map would fit in this browser's local library.
 * `none` means the write kept the same fields we always persist (lead sheet,
 * frames, ribbons and bars). Points are left out only when a verified rebuild
 * from frames + beats exists; they are restored on load.
 */
export type LibraryDrop = "none" | "groove";

export type SaveMapResult = {
  entry: LibraryEntry;
  /** False when the write would not fit; the existing library is unchanged. */
  saved: boolean;
  dropped: LibraryDrop;
  /** Older maps whose groove (ribbons and bars included) we dropped to make room. */
  slimmedOlder: number;
  /** A sentence to show the user, or null when nothing unusual happened. */
  warning: string | null;
};

function readAll(): LibraryEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LibraryEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === "QuotaExceededError" ||
    e.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    e.code === 22 ||
    e.code === 1014
  );
}

type Groove = NonNullable<HearingMap["chart"]["groove"]>;

/** Rebuild the groove exactly as buildChart sealed it, or null when that is not possible. */
function rebuild(map: HearingMap): { fresh: Groove | null; reason: "no-frames" | "failed" | null } {
  const frames = map.frames;
  if (!frames || frames.length < 2) return { fresh: null, reason: "no-frames" };
  try {
    const fresh = grooveFromFrames(frames, map.chart?.beats ?? []);
    return fresh ? { fresh, reason: null } : { fresh: null, reason: "failed" };
  } catch {
    return { fresh: null, reason: "failed" };
  }
}

/**
 * Prove that a rebuild reproduces the sealed points byte for byte. Only then is
 * it safe to stop storing them. Returns the provenance record, or null.
 */
function verifiedReconstruction(map: HearingMap, g: Groove): GrooveReconstruction | null {
  const { fresh } = rebuild(map);
  if (!fresh) return null;
  if (JSON.stringify(fresh.points) !== JSON.stringify(g.points)) return null;
  return {
    algorithm_version: GROOVE_ALGORITHM_VERSION,
    source: "frames+chart.beats via chartGrid",
    n_points: g.points.length,
    points_digest: groovePointsDigest(g.points),
    verified_at: new Date().toISOString(),
  };
}

/**
 * Drop the painting and, when a rebuild is PROVEN to reproduce them, the bulky
 * groove points (ribbons and bars stay, plus a provenance record). If the
 * points cannot be rebuilt (frames missing, rebuild differs, error) they are
 * kept: existing groove data is never discarded on a guess.
 */
export function slimForStorage(map: HearingMap): HearingMap {
  const { painting_png: _p, ...rest } = map;
  const slim = rest as HearingMap;
  const g = slim.chart?.groove;
  if (!g || !g.points?.length) return slim;
  const recon = verifiedReconstruction(slim, g);
  if (!recon) return slim;
  return {
    ...slim,
    chart: {
      ...slim.chart,
      groove: { ...g, points: [], points_omitted: true, reconstruction: recon },
    },
  };
}

/**
 * Drop the whole groove reading to save space, leaving a verified recipe in
 * `chart.groove_dropped`. Returns null when the groove cannot be proven
 * rebuildable, because then dropping it would lose data.
 */
export function withoutGroove(map: HearingMap): HearingMap | null {
  const slim = slimForStorage(map);
  const g = slim.chart?.groove;
  if (!g) return slim;
  if (!g.reconstruction) return null;
  const { groove: _g, ...chart } = slim.chart;
  return { ...slim, chart: { ...chart, groove_dropped: g.reconstruction } };
}

function withStatus(map: HearingMap, status: GroovePointsStatus): HearingMap {
  const g = map.chart?.groove;
  if (!g) return map;
  return { ...map, chart: { ...map.chart, groove: { ...g, points_status: status } } };
}

/**
 * Bring back the groove points (or the whole groove) that the library dropped,
 * but only when the rebuild is verified against what was sealed:
 *  - the same algorithm version as the one that sealed it,
 *  - the same number of points and the same digest.
 * Otherwise the stored ribbons and bars are left exactly as sealed and the
 * reading is flagged `unavailable-*`; a different rebuild is never substituted.
 * Maps from before the guard (no record) are accepted only if the rebuild
 * reproduces the stored point count, ribbons and bars.
 */
export function restoreGroovePoints(map: HearingMap): HearingMap {
  const g = map.chart?.groove;
  const dropped = map.chart?.groove_dropped;
  if (g?.points?.length && !g.points_omitted) return map;
  if (!g && !dropped) return map;

  const record = g?.reconstruction ?? dropped;
  const { fresh, reason } = rebuild(map);
  const flag = (status: GroovePointsStatus) => (g ? withStatus(map, status) : map);
  if (!fresh) return flag(reason === "no-frames" ? "unavailable-no-frames" : "unavailable-rebuild-failed");

  if (record) {
    if (record.algorithm_version !== GROOVE_ALGORITHM_VERSION) return flag("unavailable-algorithm-changed");
    if (fresh.points.length !== record.n_points || groovePointsDigest(fresh.points) !== record.points_digest) {
      return flag("unavailable-digest-mismatch");
    }
  } else if (g) {
    const same =
      fresh.n_points === g.n_points &&
      JSON.stringify(fresh.ribbons) === JSON.stringify(g.ribbons) &&
      JSON.stringify(fresh.bars) === JSON.stringify(g.bars);
    if (!same) return flag("unavailable-digest-mismatch");
  }

  const { groove_dropped: _d, ...chart } = map.chart;
  return {
    ...map,
    chart: {
      ...chart,
      groove: { ...fresh, points_omitted: false, reconstruction: record, points_status: "rebuilt-verified" },
    },
  };
}

function tryWrite(entries: LibraryEntry[]): "ok" | "quota" | "error" {
  if (typeof window === "undefined") return "error";
  try {
    window.localStorage.setItem(KEY, JSON.stringify(entries.slice(0, MAX)));
    return "ok";
  } catch (err) {
    return isQuotaError(err) ? "quota" : "error";
  }
}

function makeEntry(map: HearingMap, id?: string): LibraryEntry {
  return {
    id: id ?? uid(),
    title: map.title,
    sourceKind: map.source.kind,
    durationMs: map.duration_ms,
    createdAt: map.captured_at,
    map,
  };
}

function othersOf(entries: LibraryEntry[], incoming: HearingMap): LibraryEntry[] {
  return entries.filter((e) => e.title !== incoming.title || e.durationMs !== incoming.duration_ms);
}

/**
 * Persist a map to this device's library. Groove points are left out only when
 * a rebuild is proven to reproduce them (see slimForStorage); otherwise they are
 * kept. If the browser is out of space we set aside this map's groove (then older
 * maps' grooves), but only where a rebuild is proven, and say so. If even that
 * will not fit, we leave the library exactly as it was and report failure.
 */
export function saveLocalMap(map: HearingMap): SaveMapResult {
  const existing = readAll();
  const id = existing.find((e) => e.title === map.title && e.durationMs === map.duration_ms)?.id;
  const rest = othersOf(existing, map).map((e) => ({ ...e, map: slimForStorage(e.map) }));

  const withRibbons = makeEntry(slimForStorage(map), id);
  const noGrooveMap = withoutGroove(map);
  const noGroove = noGrooveMap ? makeEntry(noGrooveMap, id) : null;

  const attempts: Array<{ entries: LibraryEntry[]; dropped: LibraryDrop; slimmedOlder: number; warning: string | null }> = [
    {
      entries: [withRibbons, ...rest],
      dropped: "none",
      slimmedOlder: 0,
      warning: null,
    },
  ];
  if (noGroove) {
    attempts.push({
      entries: [noGroove, ...rest],
      dropped: "groove",
      slimmedOlder: 0,
      warning:
        "Saved the map, but this browser is low on space so the groove trace was left off. It can be rebuilt when you reopen the map. You can still download the full JSON.",
    });
  }

  // Older maps: drop a groove only where a rebuild is proven; the rest stay whole.
  let olderDropped = 0;
  const restNoGroove = rest.map((e) => {
    if (!e.map.chart?.groove) return e;
    const w = withoutGroove(e.map);
    if (!w) return e;
    olderDropped++;
    return { ...e, map: w };
  });
  if (olderDropped > 0) {
    const plural = olderDropped === 1 ? "" : "s";
    attempts.push({
      entries: [withRibbons, ...restNoGroove],
      dropped: "none",
      slimmedOlder: olderDropped,
      warning: `Saved the map. To make room, the groove traces were set aside on ${olderDropped} older map${plural} on this device; they rebuild when reopened. Their lead sheets are intact.`,
    });
    if (noGroove) {
      attempts.push({
        entries: [noGroove, ...restNoGroove],
        dropped: "groove",
        slimmedOlder: olderDropped,
        warning: `Saved the map without its groove, and set aside the groove traces on ${olderDropped} older map${plural} to make room. They rebuild when reopened. You can still download the full JSON.`,
      });
    }
  }

  if (typeof window === "undefined") {
    return { entry: withRibbons, saved: false, dropped: "none", slimmedOlder: 0, warning: "No browser storage on this page." };
  }

  let lastKind: "quota" | "error" = "error";
  for (const a of attempts) {
    const result = tryWrite(a.entries);
    if (result === "ok") {
      return { entry: a.entries[0]!, saved: true, dropped: a.dropped, slimmedOlder: a.slimmedOlder, warning: a.warning };
    }
    lastKind = result;
  }

  return {
    entry: withRibbons,
    saved: false,
    dropped: "none",
    slimmedOlder: 0,
    warning:
      lastKind === "quota"
        ? `Could not save this map — this browser's local library is full. Nothing already saved was changed. Download the JSON to keep a copy.${noGroove || !map.chart?.groove ? "" : " Its groove trace could not be proven rebuildable here, so it was not dropped."}`
        : "Could not save this map. Nothing already saved was changed.",
  };
}

export function listLocalMaps(): LibraryEntry[] {
  return readAll();
}

export function getLocalMap(id: string): LibraryEntry | undefined {
  const found = readAll().find((e) => e.id === id);
  if (!found) return undefined;
  return { ...found, map: restoreGroovePoints(found.map) };
}

export function deleteLocalMap(id: string): boolean {
  const next = readAll().filter((e) => e.id !== id);
  const result = tryWrite(next);
  return result === "ok";
}

export { KEY as LIBRARY_STORAGE_KEY, MAX as LIBRARY_MAX };
