# Public repo hygiene (2026-12-04)

This repository is publicly visible. Visibility is not a licence; all rights stay with Taylor Van Zant (see [NOTICE.md](../NOTICE.md)).

## Belongs here

Source for the ears (`app/`, `harness/`, `research/`), tests, synthetic fixtures, and write-ups that cite measurements.

## Stays in the Fox Ears Drive folder, never in git

- Recordings and anything decoded from them (WAV, M4A, MP3 and the like).
- MIDI or DAW project files made from Taylor's songs.
- Hearing-map exports, digests and dossiers made from real songs (`*.hearing-map.json`, `*.hearing-map.digest.txt`, `*.dossier.md`).
- Lyric sheets and transcripts of unreleased songs.
- Calibration 003 key material, the locked key, and the data zips Arch and Ebisu drop in Drive.
- Persona forms, private notes between the garden assistants, and Taylor's voice or likeness.

`.gitignore` now blocks the common file types for these. It only stops new files; it does not remove what is already tracked.

## Credentials

No credential belongs in the tree. Deployment and preview credentials come from the environment only (see `app/.env.example`). If a credential is ever committed, treat it as exposed: rotate it with its issuer first, then clean up git.

## Known items for Taylor to decide (not changed by this branch)

See `Fox-Ears-Repo-Cleanup-2026-12-04` in the Fox Ears Drive folder: tracked lyric sheets and subtitle files under `docs/calibration/taylor-solo-2026-11-16/` and `test-song/`, the SonoField "feeling" table in `app/src/lib/hearing/sonofield.ts`, the absence of a LICENSE file, and the history of the preview credential.
