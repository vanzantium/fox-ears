import type { SongChart } from "@/lib/hearing/types";

/** Groove tab: the sealed trace of the heard shape as scannable ribbons and a per-bar table. */
export function GrooveView({ chart }: { chart: SongChart }) {
  const g = chart.groove;
  if (!g) {
    return (
      <p className="text-sm text-muted leading-relaxed">
        No groove sealed for this map — too short to trace.
      </p>
    );
  }
  const range = g.pitch_range ? `${g.pitch_range.low}–${g.pitch_range.high} MIDI` : "unvoiced throughout";
  return (
    <div className="w-full space-y-3">
      <pre
        className="overflow-x-auto rounded-xl bg-surface p-3 font-mono text-xs leading-relaxed text-fg"
        aria-label="Groove ribbons: energy, brightness, pitch and chroma over time"
      >
        {`energy     ${g.ribbons.energy}\nbrightness ${g.ribbons.brightness}\npitch      ${g.ribbons.pitch}\nchroma     ${g.ribbons.chroma}`}
      </pre>
      {g.points_status?.startsWith("unavailable") && (
        <p className="text-sm text-muted leading-relaxed">
          The full point trace could not be rebuilt on this device ({g.points_status.replace("unavailable-", "").replace(/-/g, " ")}).
          The ribbons and bars below are the ones sealed with the map. Download the JSON from the original session for the full trace.
        </p>
      )}
      <div className="space-y-1 text-sm text-muted leading-relaxed">
        <p>
          <span className="text-fg">Trace:</span> {g.n_points} points at a {g.hop_ms} ms hop over{" "}
          {(g.duration_ms / 1000).toFixed(1)}s — one character per {g.ribbon_step_ms} ms step.
          Energy runs 0–9 of the song's loudest; brightness runs 0–9 across this song's own range; pitch runs 0–9 across {range}, “.” when unvoiced;
          chroma is the dominant pitch class, “.” when silent.
        </p>
        {g.bars.length ? (
          <ul className="font-mono text-xs">
            {g.bars.map((b) => (
              <li key={b.index}>
                b{String(b.index + 1).padStart(3, " ")} E={b.energy.toFixed(2)} bright={b.brightness_hz}Hz
                {"  "}pitch={b.pitch_midi ?? "—"} chroma={b.chroma_top ?? "—"}
              </li>
            ))}
          </ul>
        ) : (
          <p>No bars — too short for a bar grid.</p>
        )}
        <p>
          The groove is the heard shape; the labels above sit on top of it. Everything here is
          SOFT, experimental and uncalibrated on real songs; it never edits the chart, its key,
          tempo, chords or sections.
        </p>
      </div>
    </div>
  );
}
