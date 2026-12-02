# Device library storage guard — 2026-12-01

**Branch:** `fix/library-storage-guard` (from main `bca6985`).
Do not merge until Taylor says so.

## Why

`chart.groove` adds about 0.8–1.2 MB of JSON per 2–3.5 minute song, almost
all of it in `points`. Maps were saved whole to `localStorage` key
`fox-ears-maps-v1` (up to 24), and `writeAll` had no quota handling. A
handful of sealed maps would hit the browser's ~5 MB cap, and a failed
`setItem` could look like the save worked — or, worse, leave a write in a
bad state with no warning.

## Design

**Drop the points when saving, rebuild them on load.** The Groove tab
only needs the ribbons and the per-bar table. The point list is a
deterministic function of `map.frames` and `chart.beats`, which already
live on the map. So the device library stores the lead sheet, the frames,
and the compact groove (ribbons + bars), and `getLocalMap` calls
`restoreGroovePoints` to reseal the points. JSON download and the
in-memory map are unchanged — they still carry the full trace.

This was chosen over IndexedDB or a second localStorage key because:

- points are derived, not new evidence, so a second store would have to
  stay in sync (save, replace, delete) and still wouldn't shrink the
  frames, which are the larger half of a map;
- existing v1 libraries keep loading with no migration step — old maps
  that already have points are read as-is, and the next save slims them;
- the API stays synchronous, so the maps list and `/maps/$id` need no
  rewrite.

**Writes are tried on an in-memory copy and caught.** `QuotaExceededError`
(and Firefox's `NS_ERROR_DOM_QUOTA_REACHED`) never clobber the previous
library: `setItem` is atomic, and we only accept a write that succeeded.

Fallback order:

1. Save the new map slimmed (no painting, no points). Usual case. No warning.
2. If that will not fit, drop this map's whole groove (ribbons and bars too)
   and warn the user. The lead sheet stays. Opening the map can still
   rebuild the groove from frames and beats.
3. If that will not fit, drop the groove from older maps to make room, and
   say how many. Their lead sheets stay.
4. If even that will not fit, do not write. The library is exactly as it
   was. The toast tells the user to download the JSON instead.

The Seal button shows a warning toast for (2) and (3), and an error toast
for (4). A successful ordinary save still says "Saved on this device".

## What this does not fix

Frames are still ~1.5 MB per song. Three or four long maps can fill the
quota even after every groove is dropped. The guard then refuses the new
save and leaves what was already there. Moving the whole library to
IndexedDB, or compacting frames, is a later step.

Account saves (`saveHearingMap`) still send the full in-memory map,
points included. This guard is the device library only.

## Arch integration ruling (2026-12-01): provenance, version and protection

Added on the combined branch after #16 + #17 + #18 were integrated.

- **Algorithm version.** `GROOVE_ALGORITHM_VERSION` in `groove.ts` is stamped on a map when the library drops the points. A pinned-fixture test (`algorithm fingerprint`) fails if `analyseGroove` output changes, which forces a version bump.
- **Verify before dropping.** `slimForStorage` drops groove points only when a rebuild from the stored frames and `chart.beats` reproduces them exactly. It then records `groove.reconstruction` (version, source, point count, digest, time). If frames are missing, the rebuild differs, or it throws, the points are kept.
- **Whole-groove drop** (`withoutGroove`, quota fallback) is allowed only for a map whose rebuild is verified, and leaves `chart.groove_dropped` (the same record). An unrebuildable groove is never dropped; if nothing fits, the save fails and the library is unchanged.
- **Reopen.** `restoreGroovePoints` rebuilds only when the version matches and count and digest match the record. Pre-guard maps (no record) restore only if the rebuild matches the stored point count, ribbons and bars. On any mismatch the stored ribbons and bars stay as sealed, points stay empty, and `groove.points_status` says why (`unavailable-no-frames`, `-rebuild-failed`, `-algorithm-changed`, `-digest-mismatch`). A different trace is never substituted. GrooveView shows a one-line notice.
- Hearing output is unchanged: `analyseGroove`, `buildChart` and every chart field are untouched; the changes are additive and only the device library writes the new fields.
- The Groove Layer stays experimental SOFT and never changes key, tempo, chords or sections. IndexedDB migration remains deferred.
