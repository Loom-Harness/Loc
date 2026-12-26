// Rebuild test/_helpers/shard-weights.json (seconds per test file), from either
//   a vitest JSON report:
//     npx vitest run --reporter=json --outputFile=report.json && node scripts/measure-shard-weights.mjs report.json
//   or the logs of green `test (…)` CI jobs, one file per job, which measure the
//   runners the shards run on (median over the logs; take several runs):
//     gh api repos/<owner>/<repo>/actions/jobs/<job id>/logs > <dir>/<job id>.log
//     node scripts/measure-shard-weights.mjs --logs <dir>/*.log
// A file that no log or report names is dropped, and so is one that no longer exists.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
// ` ✓  unit  test/ir/x.test.ts (4 tests) 1234ms`, as the default reporter prints it.
const LINE =
  /[✓❯]\s+(?:\|?\w+\|?\s+)?((?:test|packages)\/\S+\.test\.ts) \(\d+ tests?[^)]*\) (\d+)\s*ms/;

/** File → seconds, one entry per log that names it. */
function fromLogs(files) {
  const seen = new Map();
  for (const f of files) {
    for (const line of readFileSync(f, "utf8").replace(ANSI, "").split("\n")) {
      const m = LINE.exec(line);
      if (m) seen.set(m[1], [...(seen.get(m[1]) ?? []), Number(m[2]) / 1000]);
    }
  }
  return seen;
}

function fromReport(file) {
  const seen = new Map();
  for (const f of JSON.parse(readFileSync(file, "utf8")).testResults) {
    const rel = path.relative(root, f.name).split(path.sep).join("/");
    seen.set(rel, [(f.endTime - f.startTime) / 1000]);
  }
  return seen;
}

const args = process.argv.slice(2);
const measured = args[0] === "--logs" ? fromLogs(args.slice(1)) : fromReport(args[0]);
if (measured.size === 0) throw new Error("no test file durations found in the input");

const out = {};
for (const rel of [...measured.keys()].sort()) {
  if (!existsSync(path.join(root, rel))) continue;
  const all = measured.get(rel).sort((a, b) => a - b);
  out[rel] = Math.max(0.1, Math.round(all[Math.floor(all.length / 2)] * 10) / 10);
}
writeFileSync(
  path.join(root, "test/_helpers/shard-weights.json"),
  `${JSON.stringify(out, null, 1)}\n`,
);
console.log(`${Object.keys(out).length} files`);
