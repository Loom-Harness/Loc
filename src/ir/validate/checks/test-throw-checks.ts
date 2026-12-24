// -------------------------------------------------------------------------
// A `toThrow` a target's unit tier cannot observe.
//
// Most backends run a domain unit test against the domain object itself: an
// operation that returns nothing checks the aggregate's invariants at its end
// and throws, so `expect(o.discount(5)).toThrow(invariant)` sees the
// rejection.  A target whose unit tier runs against a pure domain core instead
// (`TargetFacts.unitTestPureCore`) checks them through the changeset the
// persisting path validates with, which an operation of a document-shaped
// aggregate does not reach: its in-memory record is the stored document.
//
// A test that needs an invariant rejection from such an operation
// (`rejectionNeedsInvariant`: the `invariant` rung, or a bare `toThrow()` over
// an operation that cannot refuse before its invariants) is refused here,
// rather than emitted as a skipped test or crashing `generate`.  An aggregate
// with no invariant is not refused: there the assertion fails on every backend.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { factsFor } from "../../../platform/metadata.js";
import {
  rejectionNeedsInvariant,
  rejectionPlan,
  returnedErrorArms,
  throwOnlyReturns,
} from "../../plan/test-rejection.js";
import type {
  EnrichedBoundedContextIR,
  EnrichedLoomModel,
  ExprIR,
  SystemIR,
  TestIR,
  TestStmtIR,
} from "../../types/loom-ir.js";
import { type BodyExclusions, eachContextBody } from "../../util/bodies.js";
import { isDocumentShaped, resolveDataSourceConfig } from "../../util/resolve-datasource.js";
import { contextView } from "../../util/tenancy-view.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** Both rules read `test` blocks and nothing else. */
const NOT_A_TEST: BodyExclusions = {
  expr: "only a `test` block asserts a throw",
  stmts: "only a `test` block asserts a throw",
  workflow: "only a `test` block asserts a throw",
};

export function validateTestThrowShapes(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const sys of loom.systems) {
    for (const ctx of sys.subdomains.flatMap((m) => m.contexts)) checkThrowSubjects(ctx, diags);
    const contexts = new Map(
      sys.subdomains.flatMap((m) => m.contexts).map((c) => [c.name, c] as const),
    );
    const seen = new Set<string>();
    for (const d of sys.deployables) {
      if (!factsFor(d.platform)?.unitTestPureCore) continue;
      for (const name of d.contextNames) {
        const ctx = contexts.get(name);
        if (!ctx || seen.has(ctx.name)) continue;
        seen.add(ctx.name);
        checkContext(ctx, contextView(sys, ctx.name), d.platform, diags);
      }
    }
  }
}

function checkContext(
  ctx: EnrichedBoundedContextIR,
  sys: SystemIR,
  platform: string,
  diags: LoomDiagnostic[],
): void {
  const tests: { test: TestIR; stmts: readonly TestStmtIR[]; source: string }[] = [];
  eachContextBody(ctx, NOT_A_TEST, (b) => {
    if (b.form === "test" && b.kind === "test" && b.aggregate) {
      tests.push({ test: b.decl, stmts: b.stmts, source: b.source });
    }
  });
  for (const { test, stmts, source } of tests) {
    for (const s of stmts) {
      if (s.kind !== "expect-throws") continue;
      const plan = rejectionPlan(s);
      const call = plan.call;
      if (call.kind !== "method-call" || call.isCollectionOp) continue;
      const receiver = call.receiverType;
      if (receiver.kind !== "entity") continue;
      const owner = ctx.aggregates.find((a) => a.name === receiver.name);
      const op = owner?.operations.find((o) => o.name === call.member);
      if (!owner || !op || owner.invariants.length === 0) continue;
      if (!rejectionNeedsInvariant(plan, op, owner)) continue;
      if (owner.persistedAs === "eventLog") continue;
      if (!isDocumentShaped(owner, resolveDataSourceConfig(owner, ctx, sys))) continue;
      diags.push({
        severity: "error",
        code: "loom.test-throw-unsupported",
        message: diagMessage("loom.test-throw-unsupported", {
          test: test.name,
          aggregate: owner.name,
          operation: op.name,
          platform,
        }),
        source,
        origin: s.origin ?? test.origin,
      });
    }
  }
}

/** A value no call produces: reading it cannot be refused, so a `toThrow`
 *  over it fails on every backend whatever the domain does. */
const NOT_A_CALL: ReadonlySet<ExprIR["kind"]> = new Set([
  "literal",
  "ref",
  "this",
  "id",
  "list",
  "lambda",
  "duration",
]);

/** `expect(<value>).toThrow()` asserts nothing a backend can observe: the
 *  subject is evaluated, never called.  Refused on every target, in every tier,
 *  rather than emitted as an assertion that can only fail. */
function checkThrowSubjects(ctx: EnrichedBoundedContextIR, diags: LoomDiagnostic[]): void {
  const tests: { test: TestIR; stmts: readonly TestStmtIR[]; source: string }[] = [];
  eachContextBody(ctx, NOT_A_TEST, (b) => {
    if (b.form === "test" && b.kind === "test")
      tests.push({ test: b.decl, stmts: b.stmts, source: b.source });
  });
  for (const { test, stmts, source } of tests) {
    for (const s of stmts) {
      if (s.kind !== "expect-throws") continue;
      const { call } = rejectionPlan(s);
      const returned = onlyReturnsError(call, ctx);
      if (returned) {
        diags.push({
          severity: "error",
          code: "loom.test-throw-returned-error",
          message: diagMessage("loom.test-throw-returned-error", {
            test: test.name,
            operation: returned.operation,
            errors: returned.errors.join(", "),
          }),
          source,
          origin: s.origin ?? test.origin,
        });
        continue;
      }
      if (!NOT_A_CALL.has(call.kind)) continue;
      diags.push({
        severity: "error",
        code: "loom.test-throw-not-a-call",
        message: diagMessage("loom.test-throw-not-a-call", { test: test.name }),
        source,
        origin: s.origin ?? test.origin,
      });
    }
  }
}

/** The operation a `toThrow` subject calls, when the call can only answer a
 *  declared error it returns (`throwOnlyReturns`). */
function onlyReturnsError(
  call: ExprIR,
  ctx: EnrichedBoundedContextIR,
): { operation: string; errors: string[] } | undefined {
  if (call.kind !== "method-call" || call.isCollectionOp) return undefined;
  const receiver = call.receiverType;
  if (receiver.kind !== "entity") return undefined;
  const agg = ctx.aggregates.find((a) => a.name === receiver.name);
  const op = agg?.operations.find((o) => o.name === call.member);
  if (!agg || !op || !throwOnlyReturns(op, agg)) return undefined;
  return { operation: `${agg.name}.${op.name}`, errors: returnedErrorArms(op) };
}
