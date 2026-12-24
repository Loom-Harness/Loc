// Test stubs for test cases with no executable test — one operation, read by
// the toolkit's `scaffoldTestStubs` (and so by the `loom_scaffold_tests` agent
// tool) and by `ddd scaffold`.
//
// A stub is a top-level `test e2e … verifies <TestCase>` inserted after the
// test case (a `ModelPatch`, applied through `applyPatches`).  Its body holds
// the requirement chain as comments and no `expect`, so the model refuses it
// (`loom.test-verifies-without-expect`) until the author writes the
// assertion: the error is the to-do, and an unfilled stub can never roll its
// requirement up to VERIFIED.  A test case that already has an executable
// test gets none, and no existing test is ever edited.

import type { ModelPatch } from "../diagnostics/contract.js";
import type { EnrichedLoomModel, RequirementIR, TestCaseIR } from "../ir/types/loom-ir.js";
import { inLanguageOf } from "../util/naming.js";

/** One stub: the test case it backs and the patch that inserts it. */
export interface TestStub {
  testCase: string;
  patch: ModelPatch;
}

export type TestStubPlan = { ok: true; stubs: TestStub[] } | { ok: false; reason: string };

/** What `scaffoldTestStubs` / `loom_scaffold_tests` answer: the patched
 *  source and the stubs it inserted, or why it inserted none. */
export interface TestStubResult {
  ok: boolean;
  /** The source with every stub inserted; the input unchanged when `ok` is false. */
  source: string;
  stubs: TestStub[];
  /** Why no stub was inserted (no backend to run against, an unknown
   *  `against`, a patch that did not resolve). */
  reason?: string;
}

/** The stubs for every test case without an executable test.  `against`
 *  names the deployable each stub runs against; absent, it is the model's
 *  only backend deployable. */
export function planTestStubs(loom: EnrichedLoomModel, against?: string): TestStubPlan {
  return inLanguageOf(loom, () => planTestStubsIn(loom, against));
}

function planTestStubsIn(loom: EnrichedLoomModel, against?: string): TestStubPlan {
  const missing = loom.testCases.filter(
    (tc) => (loom.traceability.execTestsByTestCase[tc.id] ?? []).length === 0,
  );
  if (missing.length === 0) return { ok: true, stubs: [] };

  const deployables = loom.systems.flatMap((s) => s.deployables);
  let target = against;
  if (target === undefined) {
    const backends = deployables.filter(
      (d) => d.targetName === undefined && d.dataSourceNames.length > 0,
    );
    if (backends.length !== 1) {
      return {
        ok: false,
        reason: `${missing.length} test case(s) have no executable test, and the model has ${backends.length} backend deployables; name the one the stubs run against with --against <deployable>.`,
      };
    }
    target = backends[0]!.name;
  } else if (!deployables.some((d) => d.name === target)) {
    return { ok: false, reason: `--against names no deployable: '${target}'.` };
  }

  const requirements = new Map(loom.requirements.map((r) => [r.id, r]));
  return {
    ok: true,
    stubs: missing.map((tc) => ({
      testCase: tc.id,
      patch: {
        op: "insert",
        target: `testCase ${tc.id}`,
        position: "after",
        source: renderStub(tc, requirements.get(tc.verifies), target),
      },
    })),
  };
}

/** The stub text, led by the blank line that separates it from the
 *  `testCase` it follows. */
function renderStub(tc: TestCaseIR, req: RequirementIR | undefined, against: string): string {
  const title = tc.title || req?.title || tc.id;
  const lines = [
    "",
    `test e2e ${JSON.stringify(`${tc.id}: ${title}`)} against ${against} verifies ${tc.id} {`,
  ];
  if (req) lines.push(`  // ${req.id}: ${req.title}`);
  if (tc.title) lines.push(`  // ${tc.id}: ${tc.title}`);
  lines.push("  // Write the expect(…) that shows this holds.", "}");
  return lines.join("\n");
}
