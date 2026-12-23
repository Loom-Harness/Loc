// Rebuild test/_helpers/shard-weights.json from a vitest JSON report:
//   npx vitest run --reporter=json --outputFile=report.json && node scripts/measure-shard-weights.mjs report.json
import { readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";

const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
const root = path.resolve(import.meta.dirname, "..");
const out = {};
for (const f of report.testResults) {
  const rel = path.relative(root, f.name).split(path.sep).join("/");
  const secs = Math.max(0.1, (f.endTime - f.startTime) / 1000);
  out[rel] = Math.round(secs * 10) / 10;
}
const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
writeFileSync(
  path.join(root, "test/_helpers/shard-weights.json"),
  `${JSON.stringify(sorted, null, 1)}\n`,
);
console.log(`${Object.keys(sorted).length} files`);
