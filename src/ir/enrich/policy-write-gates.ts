// Phase ⑥ — `policy { write X requires <expr> }` reaches every write of X.
//
// The policy rule is the one place an author says who may write an aggregate
// at all.  Every backend already renders an operation's leading `requires` run
// as its hoisted gate (`src/ir/util/op-gates.ts`), so the rule lowers into that
// carrier and no emitter learns a new field: this pass prepends the gate to
// every create, operation and destroy of X — the compiler-derived ones
// (`crudish`'s `update`) included.  The gate reads only `currentUser` and
// constants (`loom.policy-read-gate-not-current-user`), so where it runs
// relative to the body changes nothing it can see.

import type { AggregateIR, OperationIR, PolicyWriteGateIR, StmtIR } from "../types/loom-ir.js";

export function applyPolicyWriteGates<A extends AggregateIR>(
  aggregates: A[],
  gates: readonly PolicyWriteGateIR[] | undefined,
): A[] {
  if (!gates || gates.length === 0) return aggregates;
  // First rule wins; a second rule for the same aggregate is
  // `loom.policy-duplicate-target` in phase ⑦.
  const byAggregate = new Map<string, PolicyWriteGateIR>();
  for (const g of gates) if (!byAggregate.has(g.aggregate)) byAggregate.set(g.aggregate, g);
  return aggregates.map((agg) => {
    const rule = byAggregate.get(agg.name);
    if (!rule) return agg;
    const gated = (op: OperationIR): OperationIR => {
      // Idempotent: a second enrichment finds the gate already leading.
      if (op.statements.some((s) => s.kind === "requires" && s.source === rule.source)) return op;
      const gate: StmtIR = {
        kind: "requires",
        expr: structuredClone(rule.gate),
        source: rule.source,
      } as StmtIR;
      return { ...op, statements: [gate, ...op.statements] };
    };
    return {
      ...agg,
      creates: agg.creates.map(gated),
      operations: agg.operations.map(gated),
      destroys: agg.destroys.map(gated),
    };
  });
}
