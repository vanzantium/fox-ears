# Fox Ears CPU mouth timeline

From the app directory, run:

```sh
node scripts/mouth-timeline.mjs fixtures/mouth-timed-example.json
```

The example holds a rounded vowel, with a short initial closure and a rest at the end. The output is a versioned SOFT timeline in clip-relative milliseconds. For other clips, supply ordered words and phonemes with explicit timing. Phone labels use ARPABET and may include stress digits. Small timing slop is forgiven: words or phonemes that overlap a neighbour, or hang over the end of their word or the clip, by up to 150 ms are snapped into place (`ALIGN_TOLERANCE_MS`). Anything further out is wrong input and throws. Empty or unknown phones use the small-mouth fallback. Articulation ranges from 0.5 to 1.5 and exaggeration from 1 to 2.

A chart can keep these timings in `lyrics.words` and the rulebook result in `mouth`. The current CPU step consumes supplied timing. Audio separation, alignment, sprite rendering and reference fitting are later steps.
