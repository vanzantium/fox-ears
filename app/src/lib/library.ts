import type { HearingMap } from "@/lib/hearing/types";
import { grooveFromFrames } from "@/lib/hearing/score";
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
 * frames, ribbons and bars). Points are never written to localStorage — they
 * are rebuilt from frames + beats on load.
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

/** Drop the painting and the bulky groove point list; ribbons and bars stay. */
export function slimForStorage(map: HearingMap): HearingMap {
  const { painting_png: _p, ...rest } = map;
  const slim = rest as HearingMap;
  const g = slim.chart?.groove;
  if (!g || !g.points?.length) return slim;
  return {
    ...slim,
    chart: {
      ...slim.chart,
      groove: { ...g, points: [], points_omitted: true },
    },
  };
}

/** Drop the whole groove reading, leaving the lead sheet and frames. */
export function withoutGroove(map: HearingMap): HearingMap {
  const slim = slimForStorage(map);
  if (!slim.chart?.groove) return slim;
  const { groove: _g, ...chart } = slim.chart;
  return { ...slim, chart };
}

/**
 * Rebuild `chart.groove.points` from the frames and beats already on the map,
 * through the same tuning + 10 ms grid step buildChart uses (grooveFromFrames).
 * Used when a stored map omitted them. If the whole groove was dropped, this
 * restores ribbons and bars too. No-op when points are already present, or
 * when there are too few frames to seal a trace.
 */
export function restoreGroovePoints(map: HearingMap): HearingMap {
  const g = map.chart?.groove;
  if (g?.points?.length && !g.points_omitted) return map;
  const frames = map.frames;
  if (!frames || frames.length < 2) return map;
  try {
    const fresh = grooveFromFrames(frames, map.chart?.beats ?? []);
    if (!fresh) return map;
    return {
      ...map,
      chart: { ...map.chart, groove: { ...fresh, points_omitted: false } },
    };
  } catch {
    return map;
  }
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
 * Persist a map to this device's library. Points are never stored — they
 * come back on load. If the browser is out of space we drop this map's
 * groove (then older maps' grooves) to make room, and say so. If even that
 * will not fit, we leave the library exactly as it was and report failure.
 */
export function saveLocalMap(map: HearingMap): SaveMapResult {
  const existing = readAll();
  const id = existing.find((e) => e.title === map.title && e.durationMs === map.duration_ms)?.id;
  const rest = othersOf(existing, map).map((e) => ({ ...e, map: slimForStorage(e.map) }));

  const withRibbons = makeEntry(slimForStorage(map), id);
  const noGroove = makeEntry(withoutGroove(map), id);

  const attempts: Array<{ entries: LibraryEntry[]; dropped: LibraryDrop; slimmedOlder: number; warning: string | null }> = [
    {
      entries: [withRibbons, ...rest],
      dropped: "none",
      slimmedOlder: 0,
      warning: null,
    },
    {
      entries: [noGroove, ...rest],
      dropped: "groove",
      slimmedOlder: 0,
      warning:
        "Saved the map, but this browser is low on space so the groove trace was left off. The lead sheet is intact. You can still download the full JSON.",
    },
  ];

  const restNoGroove = rest.map((e) => ({ ...e, map: withoutGroove(e.map) }));
  const olderWithGroove = rest.filter((e) => e.map.chart?.groove).length;
  if (olderWithGroove > 0) {
    attempts.push({
      entries: [withRibbons, ...restNoGroove],
      dropped: "none",
      slimmedOlder: olderWithGroove,
      warning: `Saved the map. To make room, the groove traces were dropped from ${olderWithGroove} older map${olderWithGroove === 1 ? "" : "s"} on this device. Their lead sheets are intact.`,
    });
    attempts.push({
      entries: [noGroove, ...restNoGroove],
      dropped: "groove",
      slimmedOlder: olderWithGroove,
      warning: `Saved the map without its groove, and dropped the groove traces from ${olderWithGroove} older map${olderWithGroove === 1 ? "" : "s"} to make room. Lead sheets are intact. You can still download the full JSON.`,
    });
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
