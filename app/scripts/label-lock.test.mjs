/**
 * Label lock: the chart labels for three synthetic recordings must match the
 * sealed copy in scripts/fixtures/label-lock.json. See label-lock-fixtures.mjs.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCK_PATH, computeLabels, diffLabels } from "./label-lock-fixtures.mjs";

test("label lock: key, tempo, sections, chords and vocal regions match the sealed copy", async () => {
  const sealed = JSON.parse(readFileSync(LOCK_PATH, "utf8")).labels;
  const fresh = await computeLabels();
  const moved = diffLabels(sealed, fresh);
  assert.equal(
    moved.length,
    0,
    `Chart labels moved:\n  ${moved.join("\n  ")}\n\nIf this is intended, re-seal with \`node scripts/label-lock.mjs --update\` (from app/) and say in the PR which labels moved and why.`,
  );
});
