// Test stubs for test cases with no executable test — what `ddd scaffold`
// writes into the `.ddd` beside each such `testCase`.
//
// A stub is a top-level `test e2e … verifies <TestCase>` whose body holds the
// requirement chain as comments and no `expect`, so the model refuses it
// (`loom.test-verifies-without-expect`) until the author writes the
// assertion: the error is the to-do, and an unfilled stub can never roll its
// requirement up to VERIFIED.  A test case that already has an executable
// test gets none, and no existing test is ever edited.  Pure: the caller
// reads and writes the files.

import type { EnrichedLoomModel, RequirementIR, TestCaseIR } from "../ir/types/loom-ir.js";

/** One stub to insert: `text` goes at `offset` of the source at `path`. */
export interface TestStubInsertion {
  path: string;
  offset: number;
  testCase: string;
  text: string;
}

export type TestStubPlan =
  | { ok: true; insertions: TestStubInsertion[] }
  | { ok: false; reason: string };

/** The stubs for every test case without an executable test.  `against`
 *  names the deployable each stub runs against; absent, it is the model's
 *  only backend deployable. */
export function planTestStubs(
  loom: EnrichedLoomModel,
  sourceTexts: ReadonlyMap<string, string>,
  against?: string,
): TestStubPlan {
  const missing = loom.testCases.filter(
    (tc) => (loom.traceability.execTestsByTestCase[tc.id] ?? []).length === 0,
  );
  if (missing.length === 0) return { ok: true, insertions: [] };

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
  const insertions: TestStubInsertion[] = [];
  for (const tc of missing) {
    const at = locateTestCase(tc.id, sourceTexts);
    if (!at) continue;
    // A blank line also separates the stub from a declaration that follows.
    const rest = sourceTexts.get(at.path)?.slice(at.offset) ?? "";
    const gap = rest.trim() === "" || rest.startsWith("\n\n") ? "" : "\n";
    insertions.push({
      ...at,
      testCase: tc.id,
      text: renderStub(tc, requirements.get(tc.verifies), target) + gap,
    });
  }
  return { ok: true, insertions };
}

/** The stub text, starting with the blank line that separates it from the
 *  `testCase` it follows. */
function renderStub(tc: TestCaseIR, req: RequirementIR | undefined, against: string): string {
  const title = tc.title || req?.title || tc.id;
  const lines = [
    "",
    "",
    `test e2e ${JSON.stringify(`${tc.id}: ${title}`)} against ${against} verifies ${tc.id} {`,
  ];
  if (req) lines.push(`  // ${req.id}: ${req.title}`);
  if (tc.title) lines.push(`  // ${tc.id}: ${tc.title}`);
  lines.push("  // Write the expect(…) that shows this holds.", "}");
  return lines.join("\n");
}

/** Where a `testCase <id> verifies … { … }` declaration ends.  A test case's
 *  body holds only a title string and a `covers` list, so its first `}` is its
 *  own (a `}` inside the title string is skipped). */
function locateTestCase(
  id: string,
  sourceTexts: ReadonlyMap<string, string>,
): { path: string; offset: number } | undefined {
  const head = new RegExp(
    `\\btestCase\\s+${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+verifies\\b`,
  );
  for (const [path, text] of sourceTexts) {
    const m = head.exec(text);
    if (!m) continue;
    let i = text.indexOf("{", m.index);
    let inString = false;
    for (i += 1; i < text.length; i++) {
      const ch = text[i];
      if (ch === "\\" && inString) i++;
      else if (ch === '"') inString = !inString;
      else if (ch === "}" && !inString) return { path, offset: i + 1 };
    }
  }
  return undefined;
}
