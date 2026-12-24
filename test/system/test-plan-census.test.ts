// Gate for D-GENERATED-TESTS (docs/decisions).
// One source for what a generated test's assertions compare and who it runs
// as (`src/ir/plan/test-assertion.ts`, `src/ir/plan/test-principal.ts`).
//
// How `toBe` and the ordering matchers compare a `money`, a `datetime`, a value
// object, a list or an `X id`, and which actor a `currentUser`-reading
// operation runs as, are decisions: two backends answering differently make
// the same `.ddd` test pass on one and fail on the other.  They live in the
// plan, and every test framework renders them from a leaf table
// (`src/generator/_test/assertion-target.ts`, `principal-target.ts`).
//
// What a `toThrow` accepts (`src/ir/plan/test-rejection.ts`) and how a
// context-integration test is isolated (`src/ir/plan/test-isolation.ts`) are
// decided the same way.
//
// This census holds that shape:
//   - no test emitter re-derives a comparison: it does not dispatch on a
//     matcher's name, read a matcher's subject type, or sniff a primitive type
//     name;
//   - no test emitter builds a principal from its own value table: the dev-stub
//     tables of the app's auth layer are not read, and no claim value is
//     spelled outside the principal leaf table;
//   - no test emitter accepts any error for a `toThrow`, reads a statement's
//     throw kind around the plan, or keeps its own domain-rejection class list;
//   - every live backend's test emitters reach the shared assertion and principal
//     renderers, the rejection plan and the isolation plan.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const repo = path.resolve(__dirname, "../..");

/** The emitters that render a generated unit or context-integration test. */
const TEST_EMITTERS = [
  "src/generator/typescript/emit/tests.ts",
  "src/generator/typescript/emit/integration-tests.ts",
] as const;

/** A file's code with comments stripped. */
function code(file: string): string {
  return fs
    .readFileSync(path.join(repo, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

/** The lines of `file` matching `re`, as `file:line: text`. */
function hits(file: string, re: RegExp): string[] {
  return code(file)
    .split("\n")
    .flatMap((l, i) => (re.test(l) ? [`${file}:${i + 1}: ${l.trim()}`] : []));
}

/** Re-deriving what an assertion compares. */
const ASSERTION_REDERIVATION: Readonly<Record<string, RegExp>> = {
  "dispatches on a matcher's name": /\.member\s*[!=]==?\s*"to[A-Z]/,
  "reads a matcher's subject type or coerces its expected value itself":
    /\b(matcherSubjectType|coerceMatcherExpected|decideLiteralCoercion)\b/,
  "sniffs a primitive type name": /\.name\s*[!=]==?\s*"(money|decimal|datetime|date)"/,
};

/** Re-deriving what a `toThrow` accepts. */
const REJECTION_REDERIVATION: Readonly<Record<string, RegExp>> = {
  "accepts any error": /rejects\.toThrow\(\)|raises\(Exception\)|ThrowsAny<Exception>\(\)/,
  "reads a statement's throw kind instead of the plan": /\b(s|stmt)\.throwKind\b/,
  "spells a domain-rejection class list of its own":
    /\[\s*"(DomainException|DomainError|DisallowedException|DisallowedError|ForbiddenException|ForbiddenError)"/,
};

/** Re-deriving which route gates a unit test runs at an operation call. */
const GATE_REDERIVATION: Readonly<Record<string, RegExp>> = {
  "partitions an operation's gates itself":
    /\b(operationLadder|ladderGates|operationGates|splitLeadingGates|canOpLadder)\(/,
};

/** Building a principal outside the plan. */
const PRINCIPAL_REDERIVATION: Readonly<Record<string, RegExp>> = {
  "reads an auth layer's dev-stub value table":
    /\b(stubUserValue|renderPyStubUserKwargs|elixirStubValueFor|renderCsDevStubUserArgs|devStubClaims|DEV_STUB_ID_GUID)\b/,
  "spells a dev-stub claim value": /"admin"|00000000-0000-0000-0000-00000000000[01]/,
};

describe("generated-test plan census", () => {
  it("every listed emitter exists", () => {
    const present = TEST_EMITTERS.filter((f) => fs.existsSync(path.join(repo, f)));
    expectReach("generated-test emitter files", present.length, TEST_EMITTERS.length);
  });

  for (const [what, re] of Object.entries(ASSERTION_REDERIVATION)) {
    it(`no test emitter ${what}`, () => {
      expect(TEST_EMITTERS.flatMap((f) => hits(f, re))).toEqual([]);
    });
  }

  for (const [what, re] of Object.entries(REJECTION_REDERIVATION)) {
    it(`no test emitter ${what}`, () => {
      expect(TEST_EMITTERS.flatMap((f) => hits(f, re))).toEqual([]);
    });
  }

  for (const [what, re] of Object.entries(GATE_REDERIVATION)) {
    it(`no test emitter ${what}`, () => {
      expect(TEST_EMITTERS.flatMap((f) => hits(f, re))).toEqual([]);
    });
  }

  for (const [what, re] of Object.entries(PRINCIPAL_REDERIVATION)) {
    it(`no test emitter ${what}`, () => {
      expect(TEST_EMITTERS.flatMap((f) => hits(f, re))).toEqual([]);
    });
  }

  it("the node emitters render assertions and principals through the shared renderers", () => {
    const files = TEST_EMITTERS.map(code).join("\n");
    expect(files, "assertions").toMatch(/\brenderAssertion(Plan)?\(/);
    expect(files, "principal").toMatch(/\brenderTestPrincipal\(/);
    expect(files, "rejection").toMatch(/\brejectionPlan\(/);
    expect(files, "isolation").toMatch(/\bintegrationIsolation\(/);
    expect(files, "route gates").toMatch(/\bunitTestGateChecks\(/);
  });
});
