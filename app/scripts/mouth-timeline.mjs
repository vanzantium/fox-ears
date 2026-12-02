import { readFile } from "node:fs/promises";
import { buildMouthTimeline } from "../src/lib/hearing/mouth.ts";

try {
  const path = process.argv[2];
  if (!path) throw new Error("Usage: node scripts/mouth-timeline.mjs timed-words.json");
  const { words, duration_ms, options } = JSON.parse(await readFile(path, "utf8"));
  console.log(JSON.stringify(buildMouthTimeline(words, duration_ms, options), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
