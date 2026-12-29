import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asRoot } from "../_helpers/versioned.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

// A case starts the CLI several times, a whole toolchain each time, and a loaded runner takes
// about twice as long for it as an idle one.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

const DDL = `
  requirement US-001 { type: UserStory  title: "Login" }
  requirement AC-001 parent US-001 { type: AcceptanceCriteria  title: "valid creds" }
  system Shop {
    subdomain M { context C has handlers {
      aggregate A { operation go() {}  test "go works" verifies TC-001 { expect(1 + 1).toBe(2) } }
    } }
    storage pg { type: postgres }
    resource cState { for: C, kind: state, use: pg }
    deployable api {
      platform: node  contexts: [C]  dataSources: [cState]
    serves: none
    }
  }
  testCase TC-001 verifies AC-001 { covers: [ M.C.A.go ] }

language Domain { term A { plural: As } }
`;

let tmp: string;
let ddd: string;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-verify-"));
  ddd = path.join(tmp, "shop.ddd");
  fs.writeFileSync(ddd, asRoot(DDL), "utf8");
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Run the CLI and capture BOTH streams whatever the exit code — a green run
 *  can still carry a stderr warning the test needs to read. */
function run(args: string[]): { stdout: string; stderr: string; status: number } {
  const r = spawnSync("node", [cli, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status ?? 1 };
}

function writeResults(name: string, status: "pass" | "fail"): string {
  const p = path.join(tmp, `results-${status}.json`);
  fs.writeFileSync(
    p,
    JSON.stringify({ version: 1, results: [{ name, suite: "A", status }] }),
    "utf8",
  );
  return p;
}

describe("ddd verify", () => {
  it("refuses a verifying test that asserts nothing, so it never counts as VERIFIED", () => {
    const empty = path.join(tmp, "empty.ddd");
    fs.writeFileSync(empty, asRoot(DDL.replace("{ expect(1 + 1).toBe(2) }", "{}")), "utf8");
    const r = run(["verify", empty, "--results", writeResults("go works", "pass"), "--out", tmp]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('test "go works" verifies TC-001 but asserts nothing');
    expect(r.stdout).not.toMatch(/Verified/);
  });

  it("with no --out writes verification/ beside the .ddd", () => {
    const results = writeResults("go works", "pass");
    const r = run(["verify", ddd, "--results", results]);
    expect(r.status, r.stderr).toBe(0);
    expect(fs.existsSync(path.join(tmp, "verification", "verification.json"))).toBe(true);
    expect(fs.existsSync(path.join(tmp, ".loom"))).toBe(false);
  });

  it("passes (exit 0) and writes the verification artifacts when the backing test passes", () => {
    const results = writeResults("go works", "pass");
    const out = path.join(tmp, "pass");
    const r = run(["verify", ddd, "--results", results, "--out", out]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Verified 2\/2 requirements/);
    expect(fs.existsSync(path.join(out, "verification.md"))).toBe(true);
    expect(fs.existsSync(path.join(out, "verification.mmd"))).toBe(true);
    const json = JSON.parse(fs.readFileSync(path.join(out, "verification.json"), "utf8"));
    expect(json.requirements["US-001"].verdict).toBe("VERIFIED");
    expect(json.requirements["AC-001"].verdict).toBe("VERIFIED");
  });

  it("fails the gate (exit 1) when a backing test fails", () => {
    const results = writeResults("go works", "fail");
    const r = run(["verify", ddd, "--results", results, "--out", path.join(tmp, "fail")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/gate failed/);
  });

  // Eval item #36: a runner spelling (`failed`) was neither a pass nor a fail to
  // the join, so a FAILED test left its requirement merely unverified and the
  // gate exited 0.  An unknown status is malformed input — exit 2, naming the
  // entry and the value, and pointing at the spelling that was meant.
  it("exits 2 on an unknown result status, naming the entry and suggesting the fix", () => {
    for (const [bad, meant] of [
      ["failed", "fail"],
      ["passed", "pass"],
    ] as const) {
      const p = path.join(tmp, `results-typo-${bad}.json`);
      fs.writeFileSync(
        p,
        JSON.stringify({
          version: 1,
          results: [
            { name: "other", suite: "A", status: "pass" },
            { name: "go works", suite: "A", status: bad },
          ],
        }),
        "utf8",
      );
      const r = run(["verify", ddd, "--results", p, "--out", path.join(tmp, `typo-${bad}`)]);
      expect(r.status, r.stdout + r.stderr).toBe(2);
      expect(r.stderr).toContain(`results[1] ("go works") has status "${bad}"`);
      expect(r.stderr).toContain(`did you mean "${meant}"?`);
    }
  });

  it("exits 2 on a result entry with a missing status or name", () => {
    const p = path.join(tmp, "results-nostatus.json");
    fs.writeFileSync(p, JSON.stringify({ results: [{ name: "go works", suite: "A" }] }), "utf8");
    const r = run(["verify", ddd, "--results", p, "--out", path.join(tmp, "nostatus")]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('results[0] ("go works") has status undefined');

    const q = path.join(tmp, "results-noname.json");
    fs.writeFileSync(q, JSON.stringify({ results: [{ status: "pass" }] }), "utf8");
    const r2 = run(["verify", ddd, "--results", q, "--out", path.join(tmp, "noname")]);
    expect(r2.status).toBe(2);
    expect(r2.stderr).toContain('results[0] has no string "name"');
  });

  it("exits 2 on a missing results file", () => {
    const r = run(["verify", ddd, "--results", path.join(tmp, "nope.json")]);
    expect(r.status).toBe(2);
  });

  it("rejects a non-numeric / out-of-range --min instead of silently passing", () => {
    const results = writeResults("go works", "pass");
    for (const bad of ["90%", "abc", "150", "-5"]) {
      const r = run([
        "verify",
        ddd,
        "--results",
        results,
        "--out",
        path.join(tmp, "min"),
        "--min",
        bad,
      ]);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/Invalid --min/);
    }
  });

  it("accepts a valid numeric --min threshold", () => {
    const results = writeResults("go works", "pass");
    // Both requirements verified ⇒ 100% ≥ 90 ⇒ gate passes.
    const r = run([
      "verify",
      ddd,
      "--results",
      results,
      "--out",
      path.join(tmp, "min-ok"),
      "--min",
      "90",
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Verified 2\/2 requirements/);
  });
});

// ---------------------------------------------------------------------------
// F-017 — a gate that cannot fail is not a gate.
//
// Measured before the fix, on this exact model:
//
//   $ printf '{"version":1,"results":[]}' > empty.json
//   $ ddd verify shop.ddd --results empty.json
//   Verified 0/2 requirements (0 failing, 2 unverified, 0 untested).
//   exit=0
//
// Zero requirements verified, gate green.  The same exit code came back when
// the `suite` convention had drifted (the test FILE name used instead of the
// aggregate name): 0/2 verified, the declared test reported `(missing)`, and
// the passing result parked in `diagnostics.unknownTests` — which the CLI
// summary never mentioned.  A convention mismatch and full success were
// indistinguishable from outside.
//
// The contract now: `missing` (a declared test with no matching result) is
// MISSING EVIDENCE and fails the gate; `--allow-missing` opts out; and both
// evidence counts reach the summary line.
// ---------------------------------------------------------------------------

/** Write an arbitrary results document and return its path. */
function writeDoc(name: string, doc: unknown): string {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, JSON.stringify(doc), "utf8");
  return p;
}

describe("ddd verify — missing evidence fails the gate", () => {
  it("fails (exit 1) on an empty results file instead of reporting 0/2 and exit 0", () => {
    const results = writeDoc("empty.json", { version: 1, results: [] });
    const r = run(["verify", ddd, "--results", results, "--out", path.join(tmp, "empty")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/1 declared test\(s\) had no matching result/);
    expect(r.stderr).toContain('TC-001 → "go works"');
    // The opt-out is named in the failure, so the migration is one flag.
    expect(r.stderr).toMatch(/--allow-missing/);
  });

  it("fails (exit 1) when the `suite` convention drifted, and diagnoses it", () => {
    // The obvious first guess: the test FILE name as `suite`.
    const results = writeDoc("drift.json", {
      version: 1,
      results: [{ name: "go works", suite: "A.test.ts", status: "pass" }],
    });
    const r = run(["verify", ddd, "--results", results, "--out", path.join(tmp, "drift")]);
    expect(r.status).toBe(1);
    // The diagnosis, not just the symptom: the same run reports the test both
    // missing AND unknown, which is the fingerprint of a suite mismatch.
    expect(r.stderr).toMatch(/matched no declared test/);
    // …and it names the field that ACTUALLY differs, plus the suite the join
    // wanted.  It used to assert "likely a `suite` mismatch (… the join wants
    // … \"<System> e2e\" for an e2e test)" for every such failure and quote
    // the REPORTED suite back — so on an api-e2e result, whose suite is
    // correct and whose NAME carries the ` against <deployable>` replay
    // suffix, it named the right suite as the wrong thing.
    expect(r.stderr).toMatch(/SUITE does not match/);
    expect(r.stderr).toContain('"A.test.ts"'); // what the runner reported
    expect(r.stderr).toMatch(/declared with suite "A"/); // what the join wanted
  });

  it("joins an api-e2e result carrying the ` against <deployable>` replay suffix", () => {
    // F8, end to end through the real CLI.  `src/system/e2e-render.ts`
    // suffixes every api-e2e vitest title with ` against <serviceSlug>`, so
    // the declared name never appears verbatim in a report — and `verify`
    // used to match the declared name exactly.  Result: the test passed, the
    // requirement stayed UNVERIFIED, and the gate exited 1 on "no matching
    // result", making every `verifies` on a `test e2e` block inert.
    const src = path.join(tmp, "e2e.ddd");
    fs.writeFileSync(
      src,
      asRoot(`
      requirement R-001 { type: UserStory  title: "A widget can be created" }
      system VerifyProbe {
        subdomain Core { context Core has handlers {
          aggregate Widget { operation touch() {} }
        } }
        storage pg { type: postgres }
        resource coreState { for: Core, kind: state, use: pg }
        deployable api {
          platform: node  contexts: [Core]  dataSources: [coreState]
        serves: none
        }
        test e2e "creates a widget" against api verifies TC-001 { expect(1 + 1).toBe(2) }
      }
      testCase TC-001 verifies R-001 { covers: [ Core.Core.Widget.touch ] }
      
language Domain { term Widget { plural: Widgets } }
`),
      "utf8",
    );
    const suffixed = writeDoc("e2e-suffixed.json", {
      version: 1,
      results: [{ name: "creates a widget against api", suite: "VerifyProbe e2e", status: "pass" }],
    });
    const r = run(["verify", src, "--results", suffixed, "--out", path.join(tmp, "e2e")]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Verified 1\/1 requirements/);

    // And the negative: a suffix whose slug is not a deployable of THIS model
    // is not stripped, so the result stays unmatched and the gate still fails
    // — naming the slug rather than blaming the (correct) suite.
    const bogus = writeDoc("e2e-bogus.json", {
      version: 1,
      results: [
        {
          name: "creates a widget against nosuchbackend",
          suite: "VerifyProbe e2e",
          status: "pass",
        },
      ],
    });
    const bad = run(["verify", src, "--results", bogus, "--out", path.join(tmp, "e2e-bad")]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/"nosuchbackend" is not a deployable of this model/);
  });

  it("surfaces both evidence counts in the SUMMARY line, not only in the JSON", () => {
    const results = writeDoc("drift2.json", {
      version: 1,
      results: [{ name: "go works", suite: "A.test.ts", status: "pass" }],
    });
    const r = run([
      "verify",
      ddd,
      "--results",
      results,
      "--out",
      path.join(tmp, "drift2"),
      "--allow-missing",
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/1 declared test\(s\) with no result/);
    expect(r.stdout).toMatch(/1 result\(s\) matching no declared test/);
  });

  it("--allow-missing restores the permissive exit code for a partial run", () => {
    const results = writeDoc("empty2.json", { version: 1, results: [] });
    const r = run([
      "verify",
      ddd,
      "--results",
      results,
      "--out",
      path.join(tmp, "allow"),
      "--allow-missing",
    ]);
    expect(r.status).toBe(0);
  });

  it("leaves a fully-covered run green — the gate is narrow, not blunt", () => {
    const results = writeResults("go works", "pass");
    const r = run(["verify", ddd, "--results", results, "--out", path.join(tmp, "green")]);
    expect(r.status).toBe(0);
    // No evidence clause at all when there is nothing to report.
    expect(r.stdout.trim()).toMatch(/untested\)\.$/);
  });
});

describe("ddd verify — the vitest adapter the docs used to hand the user", () => {
  /** The jest-compatible document vitest's `json` reporter writes, shaped as a
   *  real run produces it (field names verified against an actual
   *  `vitest run --reporter=json`: `ancestorTitles` / `title` / `status`). */
  const report = (status: "passed" | "failed" | "skipped") => ({
    numTotalTests: 1,
    testResults: [
      {
        name: "/gen/api/domain/a.test.ts",
        status: status === "failed" ? "failed" : "passed",
        assertionResults: [
          {
            ancestorTitles: ["A"],
            fullName: "A go works",
            title: "go works",
            status,
            failureMessages: [],
          },
        ],
      },
    ],
  });

  it("--from-vitest verifies straight from the runner's own JSON", () => {
    const results = writeDoc("vitest-pass.json", report("passed"));
    const r = run(["verify", ddd, "--from-vitest", results, "--out", path.join(tmp, "vt")]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Verified 2\/2 requirements/);
  });

  it("a failed assertion fails the gate through the adapter", () => {
    const results = writeDoc("vitest-fail.json", report("failed"));
    const r = run(["verify", ddd, "--from-vitest", results, "--out", path.join(tmp, "vtf")]);
    expect(r.status).toBe(1);
    // Both requirements (US-001 and its child AC-001) go red off the one test.
    expect(r.stderr).toMatch(/2 requirement\(s\) failing/);
  });

  it("a skipped assertion is `skip`, never a silent pass", () => {
    const results = writeDoc("vitest-skip.json", report("skipped"));
    const r = run(["verify", ddd, "--from-vitest", results, "--out", path.join(tmp, "vts")]);
    // Skip is not missing evidence (the test ran the runner's decision), so
    // the missing-gate stays out of it — but it is not VERIFIED either.
    expect(r.stdout).toMatch(/Verified 0\/2 requirements/);
  });

  it("a vitest report passed to --results names the flag that reads it", () => {
    const results = writeDoc("vitest-misrouted.json", report("passed"));
    const r = run(["verify", ddd, "--results", results, "--out", path.join(tmp, "vtm")]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--from-vitest/);
  });

  it("rejects a document that is neither shape", () => {
    const results = writeDoc("garbage.json", { nope: true });
    const r = run(["verify", ddd, "--from-vitest", results, "--out", path.join(tmp, "vtg")]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/testResults/);
  });

  it("requires at least one results input, and reads a mix of kinds", () => {
    const none = run(["verify", ddd, "--out", path.join(tmp, "vtn")]);
    expect(none.status).toBe(2);
    expect(none.stderr).toMatch(/needs test results/);

    // A mix is read, not refused: the empty `--results` document contributes
    // nothing, the vitest report carries the passing run.
    const both = run([
      "verify",
      ddd,
      "--results",
      writeDoc("both-a.json", { version: 1, results: [] }),
      "--from-vitest",
      writeDoc("both-b.json", report("passed")),
      "--out",
      path.join(tmp, "vtb"),
    ]);
    expect(both.status, both.stderr).toBe(0);
    expect(both.stdout).toMatch(/Verified 2\/2 requirements/);
    expect(both.stdout).toMatch(/\[2 reports merged\]/);
    // …and the report that contributed nothing is named, not dropped silently.
    expect(both.stderr).toMatch(/warning: --results \S*both-a\.json contains no test results/);
  });

  it("a Playwright report passed to --results names the flag that reads it", () => {
    const results = writeDoc("pw-misrouted.json", { config: {}, suites: [] });
    const r = run(["verify", ddd, "--results", results, "--out", path.join(tmp, "pwm")]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--from-playwright/);
  });
});

// ---------------------------------------------------------------------------
// N6 — a generated tree's unit and e2e tiers run in SEPARATE runner projects,
// each writing its own report.  `ddd verify` read one `--from-vitest`; a
// second was silently dropped (last wins) and the dropped report's
// requirements went UNVERIFIED with a misdiagnosis: "the SUITE does not
// match", quoting two identical suites, because the e2e block with no
// `verifies` was counted as a "result matching no declared test".
// ---------------------------------------------------------------------------

describe("ddd verify — several runner reports (N6)", () => {
  const MODEL = `
    requirement R-001 { type: UserStory  title: "complete" }
    requirement R-002 { type: UserStory  title: "lifecycle" }
    system FieldOps {
      subdomain Core { context Ops has handlers {
        aggregate WorkOrder {
          operation complete() {}
          test "complete works" verifies TC-001 { expect(1 + 1).toBe(2) }
        }
      } }
      storage pg { type: postgres }
      resource opsState { for: Ops, kind: state, use: pg }
      deployable api { platform: node  contexts: [Ops]  dataSources: [opsState]  serves: none }
      test e2e "lifecycle round-trips" against api verifies TC-002 { expect(1 + 1).toBe(2) }
      test e2e "no technician" against api {}
    }
    testCase TC-001 verifies R-001 { covers: [ Core.Ops.WorkOrder.complete ] }
    testCase TC-002 verifies R-002 { covers: [ Core.Ops.WorkOrder.complete ] }
  
language Domain { term WorkOrder { plural: WorkOrders } }
`;
  let src: string;
  let unit: string;
  let e2e: string;
  beforeAll(() => {
    src = path.join(tmp, "fieldops.ddd");
    fs.writeFileSync(src, asRoot(MODEL), "utf8");
    unit = writeDoc("n6-unit.json", {
      testResults: [
        {
          name: "/gen/api/src/domain/work-order.test.ts",
          assertionResults: [
            { ancestorTitles: ["WorkOrder"], title: "complete works", status: "passed" },
          ],
        },
      ],
    });
    e2e = writeDoc("n6-e2e.json", {
      testResults: [
        {
          name: "/gen/e2e/FieldOps.e2e.test.ts",
          assertionResults: [
            {
              ancestorTitles: ["FieldOps e2e"],
              title: "lifecycle round-trips against api",
              status: "passed",
            },
            {
              ancestorTitles: ["FieldOps e2e"],
              title: "no technician against api",
              status: "passed",
            },
          ],
        },
      ],
    });
  });

  it("--from-vitest is repeatable: both reports are read and merged", () => {
    for (const order of [
      [unit, e2e],
      [e2e, unit],
    ]) {
      const r = run([
        "verify",
        src,
        "--from-vitest",
        order[0]!,
        "--from-vitest",
        order[1]!,
        "--out",
        path.join(tmp, "n6-both"),
      ]);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toMatch(/Verified 2\/2 requirements/);
      expect(r.stdout).toMatch(/\[2 reports merged\]/);
    }
  });

  it("a declared test with no `verifies` is counted as such, not as matching no declared test", () => {
    const r = run([
      "verify",
      src,
      "--from-vitest",
      unit,
      "--from-vitest",
      e2e,
      "--out",
      path.join(tmp, "n6-unlinked"),
    ]);
    expect(r.stdout).toMatch(/1 result\(s\) from declared tests with no `verifies`/);
    expect(r.stdout).not.toMatch(/matching no declared test/);
    const json = JSON.parse(
      fs.readFileSync(path.join(tmp, "n6-unlinked", "verification.json"), "utf8"),
    );
    expect(json.diagnostics.unknownTests).toEqual([]);
    expect(json.diagnostics.unlinkedTests).toHaveLength(1);
  });

  it("a missing unit report is named as the cause — not a SUITE mismatch", () => {
    const r = run(["verify", src, "--from-vitest", e2e, "--out", path.join(tmp, "n6-e2e-only")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      '1 declared test(s) had no matching result (TC-001 → "complete works")',
    );
    expect(r.stderr).toMatch(/no result for ANY unit test was supplied/);
    expect(r.stderr).toMatch(/repeatable: pass every one/);
    expect(r.stderr).not.toMatch(/SUITE does not match/);
    expect(r.stderr).not.toMatch(/matched no declared test/);
  });
});

describe("ddd verify --from-conform", () => {
  const SOURCE = `${corpusSourceFor("tenancy-gated", "node")}
requirement US-1 { type: UserStory title: "Only an agent writes an invoice off" }
solution SOL-1 for US-1 { title: "gated write-off" entitles: [Core.Billing.Invoice.writeOff] }
`;
  let model: string;
  let results: string;
  let gate: string;
  beforeAll(() => {
    model = path.join(tmp, "gated.ddd");
    fs.writeFileSync(model, asRoot(SOURCE), "utf8");
    results = path.join(tmp, "none.json");
    fs.writeFileSync(results, JSON.stringify({ version: 1, results: [] }), "utf8");
    gate = path.join(tmp, "gate.json");
    fs.writeFileSync(
      gate,
      JSON.stringify({
        results: [
          {
            id: "P001",
            promise: "P-2",
            subject: { context: "Billing", aggregate: "Invoice", operation: "writeOff" },
            verdict: "fail",
          },
          { id: "P002", promise: "P-1", subject: { context: "Billing" }, verdict: "pass" },
        ],
      }),
      "utf8",
    );
  });

  it("fails a model that uses a promise when no conformance report is given", () => {
    const r = run(["verify", model, "--results", results, "--out", path.join(tmp, "o1")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/--from-conform/);
  });

  it("accepts the missing report under --allow-missing", () => {
    const r = run([
      "verify",
      model,
      "--results",
      results,
      "--allow-missing",
      "--out",
      path.join(tmp, "o2"),
    ]);
    expect(r.status).toBe(0);
  });

  it("marks the requirement FAILING and the promise broken when a probe fails", () => {
    const out = path.join(tmp, "o3");
    const r = run(["verify", model, "--results", results, "--from-conform", gate, "--out", out]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/promise\(s\) broken: P-2/);
    const v = JSON.parse(fs.readFileSync(path.join(out, "verification.json"), "utf8"));
    expect(v.requirements["US-1"].verdict).toBe("FAILING");
    expect(v.promises["P-2"].verdict).toBe("FAILING");
    expect(v.promises["P-1"].verdict).toBe("VERIFIED");
    expect(v.promises["P-6"].verdict).toBe("UNPROVED");
  });
});
