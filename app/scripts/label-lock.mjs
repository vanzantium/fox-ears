// Print the label lock, or re-seal it on purpose: node scripts/label-lock.mjs [--update]
// Re-sealing is a decision: say in the PR which labels moved and why.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { LOCK_PATH, computeLabels, diffLabels } from "./label-lock-fixtures.mjs";

const fresh = await computeLabels();
if (process.argv.includes("--update")) {
  const before = existsSync(LOCK_PATH) ? JSON.parse(readFileSync(LOCK_PATH, "utf8")).labels : {};
  const moved = diffLabels(before, fresh);
  mkdirSync(dirname(LOCK_PATH), { recursive: true });
  writeFileSync(LOCK_PATH, JSON.stringify({ note: "Sealed by scripts/label-lock.mjs --update. Synthetic audio only. Re-seal on purpose and say why in the PR.", labels: fresh }, null, 2) + "\n");
  console.log(moved.length ? `re-sealed; moved:\n${moved.join("\n")}` : "re-sealed; nothing moved");
} else {
  console.log(JSON.stringify(fresh, null, 2));
}
