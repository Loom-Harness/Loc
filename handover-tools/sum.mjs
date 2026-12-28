// sum.mjs <vitest.json>...: totals, every failure, and every test that never finished.
// A worker killed mid-file leaves its tests "pending" under a file marked "passed".
import fs from "node:fs";
for (const p of process.argv.slice(2)) {
  if (!fs.existsSync(p)) { console.log(p.slice(-9), "missing"); continue; }
  const r = JSON.parse(fs.readFileSync(p));
  console.log(p.slice(-9), r.numPassedTests, "passed", r.numFailedTests, "failed", r.numPendingTests, "not run");
  for (const f of r.testResults) {
    const n = f.name.replace(/.*\/(?=test\/)/, "");
    const by = (s) => f.assertionResults.filter((a) => a.status === s);
    if (by("pending").length) console.log(" NOT RUN", n, by("pending").length, "of", f.assertionResults.length);
    if (f.status === "passed") continue;
    if (!by("failed").length) console.log(" FILE", n, (f.message || "").slice(0, 200));
    for (const a of by("failed")) console.log(" F", n, "|", a.title.slice(0, 90), "|", (a.failureMessages[0] || "").split("\n")[0].slice(0, 200));
  }
}
