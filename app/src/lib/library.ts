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
 * What we had to drop so the map would fit. After Arch's 2026-12-01 review of
 * PR #19, the whole-groove eviction fallback is gone: we never drop ribbons or
 * bars, and we never evict older maps, so a successful save is always `"none"`.
 * Points are left out only when a *fresh* verified rebuild from frames + beats
 * exists; they are restored on load.
 */
export type LibraryDrop = "none";

export type SaveMapResult = {
  entry: LibraryEntry;
  /** False when the write would not fit; the existing library is unchanged. */
  saved: boolean;
  dropped: LibraryDrop;
  /** Always 0: older maps are never evicted or stripped of their groove. */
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

/** True only when the record was sealed by the *current* algorithm. A stale
 * record (wrong version) never authorizes dropping anything. */
export function reconstructionIsCurrent(record: GrooveReconstruction | undefined | null): boolean {
  return !!record && record.algorithm_version === GROOVE_ALGORITHM_VERSION;
}

/**
 * Drop the painting and, when a *fresh* rebuild is PROVEN to reproduce them,
 * the bulky groove points (ribbons and bars stay, plus a new provenance
 * record). A stored reconstruction record is never trusted on its own — if the
 * version has changed or a rebuild no longer matches the digest, the record is
 * left in place for diagnosis and nothing is dropped. If the points cannot be
 * rebuilt they are kept.
 */
export function slimForStorage(map: HearingMap): HearingMap {
  const { painting_png: _p, ...rest } = map;
  const slim = rest as HearingMap;
  const g = slim.chart?.groove;
  if (!g) return slim;
  // Already omitted: never drop ribbons/bars, and never refresh a stale record
  // into a live one without the original points to re-verify against.
  if (!g.points?.length) return slim;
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

function withStatus(map: HearingMap, status: GroovePointsStatus): HearingMap {
  const g = map.chart?.groove;
  if (!g) return map;
  return { ...map, chart: { ...map.chart, groove: { ...g, points_status: status } } };
}

/**
 * Bring back the groove points the library omitted, but only when the rebuild
 * is verified against what was sealed:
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
 * a fresh rebuild is proven to reproduce them (see slimForStorage); ribbons,
 * bars and the provenance record stay. There is no whole-groove eviction and
 * older maps are never stripped to make room. If the write will not fit, we
 * leave the library exactly as it was and report failure, pointing at the
 * JSON download.
 */
export function saveLocalMap(map: HearingMap): SaveMapResult {
  const existing = readAll();
  const id = existing.find((e) => e.title === map.title && e.durationMs === map.duration_ms)?.id;
  const rest = othersOf(existing, map).map((e) => ({ ...e, map: slimForStorage(e.map) }));
  const entry = makeEntry(slimForStorage(map), id);

  if (typeof window === "undefined") {
    return { entry, saved: false, dropped: "none", slimmedOlder: 0, warning: "No browser storage on this page." };
  }

  const result = tryWrite([entry, ...rest]);
  if (result === "ok") {
    return { entry, saved: true, dropped: "none", slimmedOlder: 0, warning: null };
  }
  return {
    entry,
    saved: false,
    dropped: "none",
    slimmedOlder: 0,
    warning:
      result === "quota"
        ? "Could not save this map — this browser's local library is full. Nothing already saved was changed. Download the JSON to keep a copy."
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
