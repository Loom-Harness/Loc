// The fast run (`ddd test`, `loom_run_tests`) against the normal one.
//
// The normal half is what run.mjs already did for the case: `ddd generate
// system` to disk, the app booted from that tree, the emitted suites run by the
// playground's harness.  This half runs the same model through the fast host
// (src/cli/fast/), which generates in memory, boots `bootApp`, and uses vitest's
// own `expect`.  Every test must get the same verdict from both.
//
// A test the fast run did not run is not a disagreement: it says so, with its
// reason.  A case in FAST_CASES must run in full, so a fast run that starts
// skipping cannot pass here.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { withAuthBlock } from "../../scripts/codemod-auth-block.mjs";
import { RUNNER_CLAIMS } from "./principals.mjs";

const out = (p) => new URL(`../../out/${p}`, import.meta.url).href;
const { createFastHost } = await import(out("cli/fast/host.js"));
const { loadMigratableSource } = await import(out("api/evolve.js"));
const { generateSystemsFromLoom } = await import(out("system/index.js"));

/** The cases compared on every run; `LOOM_BH_FAST=all` compares every case. */
export const FAST_CASES = new Set([
  "auth-simple",
  "domain-services",
  "event-sourcing",
  "list-rules-and-bare-events",
  "money-ops",
  "per-tenant-job",
  "sales-system",
  "storefront-system",
  "test-assertions",
  "timer-each-tenant",
]);

export const comparesFast = (name) => process.env.LOOM_BH_FAST === "all" || FAST_CASES.has(name);

/** What the leg's named persona carries (oidc-mock.mjs), by `user` field, for a
 *  model that keeps it instead of the tier's own callers. */
const PERSONA_CLAIMS = {
  "auth-oidc": {
    id: "00000000-0000-0000-0000-000000000000",
    agentId: "agent-1",
    permissions: ["support.close"],
    assignee: "00000000-0000-0000-0000-0000000000a1",
  },
};

const key = (r) => `${r.suite} › ${r.name}`;

/** Where two runs of one model disagree.  Pure: `normal` and `fast` are result
 *  lists; a fast `skip` is no verdict and is left to the caller. */
export function verdictDifferences(normal, fast) {
  const say = (r) => (r === undefined ? "absent" : `${r.status}${r.error ? ` (${r.error})` : ""}`);
  const skipped = new Set(
    fast.filter((r) => r.status === "skip").map((r) => key(r)),
  );
  const ran = new Map(fast.filter((r) => r.status !== "skip").map((r) => [key(r), r]));
  const expected = new Map(normal.map((r) => [key(r), r]));
  const lines = [];
  for (const [k, n] of expected) {
    const f = ran.get(k);
    // A skipped api test carries its declared name, without the backend suffix.
    if (f === undefined && [...skipped].some((s) => k === s || k.startsWith(`${s} against `))) continue;
    if (f?.status !== n.status) lines.push(`${k}: normal ${say(n)}, fast ${say(f)}`);
  }
  for (const [k, f] of ran) if (!expected.has(k)) lines.push(`${k}: normal absent, fast ${say(f)}`);
  return lines;
}

let host;

/** Run `c` fast and compare with `normal`, run.mjs's result for it; answers the
 *  failures to print, and the skips.
 *
 *  Where `normal.waits`, run.mjs waited for the outbox after every request.  The
 *  fast run does not, as a deployed app does not, so an api test that reads what
 *  a listener writes without a `settle` fails there and passes here.  Those are
 *  answered apart, in `waited`; a case that must agree in full cannot be one. */
export async function compareFastRun(c, normal) {
  host ??= createFastHost({ keepWarm: true });
  const loaded = await loadMigratableSource(withAuthBlock(c.source));
  if (loaded.error) return { problems: [`the fast run refuses the model: ${loaded.error[0]?.message}`], waited: [], skips: [] };
  const emission = generateSystemsFromLoom(loaded.loom, {});
  // What run.mjs has on disk: the case's own implementations, else the stubs.
  const implementations = [...emission.hatches].map(([path, h]) => {
    const own = c.hatches ? join(c.hatches, path) : undefined;
    return { path, content: own && existsSync(own) ? readFileSync(own, "utf8") : h.stub };
  });
  const claims = { ...RUNNER_CLAIMS, ...PERSONA_CLAIMS[c.name] };
  const report = await host.run({ ...loaded, emission }, { claims, implementations });
  const results = normal.results.filter((r) => r.tier === "api" || r.tier === "unit");
  const all = verdictDifferences(results, report.results);
  const units = new Set(verdictDifferences(
    results.filter((r) => r.tier === "unit"),
    report.results.filter((r) => r.kind === "unit"),
  ));
  const mayWait = normal.waits && !FAST_CASES.has(c.name);
  const problems = mayWait ? all.filter((d) => units.has(d)) : all;
  const waited = mayWait ? all.filter((d) => !units.has(d)) : [];
  if (report.error) problems.push(`the fast run did not complete: ${report.error}`);
  const skips = report.results.filter((r) => r.status === "skip" && r.kind !== "ui");
  if (FAST_CASES.has(c.name)) {
    problems.push(...skips.map((r) => `${key(r)}: the fast run skipped it: ${r.reason}`));
    if (report.summary.passed + report.summary.failed === 0) problems.push("the fast run ran no test");
  }
  return { problems, waited, skips, ms: report.durationMs };
}

export async function closeFastHost() {
  await host?.close();
}

/** The emission with its first test held open for `ms`: no test can finish before a
 *  limit well below that, however late the limit's timer fires. */
function heldOpen(emission, ms) {
  const first = '  it("a negative total is refused", () => {\n';
  const files = new Map(emission.files);
  const held = [...files].filter(([, content]) => content.includes(first));
  if (held.length !== 1) throw new Error(`fast-run: ${held.length} suites hold the test to keep open`);
  const [path, content] = held[0];
  const waits = `${first.replace("() =>", "async () =>")}    await new Promise((done) => setTimeout(done, ${ms}));\n`;
  files.set(path, content.replace(first, waits));
  return { ...emission, files };
}

/** The run-level check: a model with failing tests, which no corpus case is.
 *  `runCase` is run.mjs's normal run. */
export async function runFastRunChecks(runCase) {
  const source = readFileSync(new URL("./fast-run.ddd", import.meta.url), "utf8");
  const normal = (await runCase({ name: "fast-run", source })).results.filter(
    (r) => r.tier === "api" || r.tier === "unit",
  );
  const loaded = await loadMigratableSource(source);
  host ??= createFastHost({ keepWarm: true });
  const fast = await host.run(loaded);
  const failing = (rs) => rs.filter((r) => r.status === "fail").map(key).sort();
  const differences = verdictDifferences(normal, fast.results);
  const requirements = Object.fromEntries(
    Object.entries(fast.verification?.requirements ?? {}).map(([id, r]) => [id, r.verdict]),
  );

  // A run that is cut off passes nothing it did not finish.
  const hurried = createFastHost({ timeoutMs: 1 });
  const emission = generateSystemsFromLoom(loaded.loom, { unrecordedChanges: "render-chain" });
  const cut = await hurried.run({ ...loaded, emission: heldOpen(emission, 30_000) });
  await hurried.close();

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  return [
    { name: "the fast run gives every test the normal run's verdict", ok: differences.length === 0 && normal.length === 4, detail: differences },
    {
      name: "the two seeded failures are the ones that fail",
      ok: same(failing(fast.results), ["FastRun e2e › an order reads back wrong against d", "Order › raising adds"]) && !fast.ok,
      detail: failing(fast.results),
    },
    {
      name: "the verdicts reach the requirements",
      ok: same(requirements, { "US-1": "FAILING", "AC-1": "VERIFIED", "AC-2": "FAILING" }),
      detail: requirements,
    },
    {
      name: "a run cut off by its time limit is not a pass, and says so",
      ok: !cut.ok && /took longer than/.test(cut.error ?? "") && cut.results.length === 4 && cut.summary.passed === 0,
      detail: { error: cut.error, summary: cut.summary },
    },
  ];
}
