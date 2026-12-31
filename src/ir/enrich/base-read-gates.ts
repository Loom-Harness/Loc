// Phase ⑥ — the gates of a handler that reads an abstract base.
//
// A base read answers every subtype's rows, at any depth, so a handler reading
// `Vehicle` passes each subtype's own list-read gate first: the gate its `all` find
// carries (an authored `requires`, a `policy { read … }` line or the
// `denyByDefault` one), under that find's refusal sentence.  It runs after the
// passes that put those gates on the finds.

import type { BoundedContextIR, ExprIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { loweredFind } from "../types/lowered.js";
import { concretesBelow } from "../util/inheritance.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { sameExpr, serviceReadAggregates } from "./policy-read-gates.js";

export function applyBaseReadGates<C extends BoundedContextIR>(ctx: C): C {
  const gatesOf = (base: string): WorkflowStmtIR[] => {
    const out: WorkflowStmtIR[] = [];
    for (const sub of concretesBelow(base, ctx.aggregates)) {
      const all = ctx.repositories
        .find((r) => r.aggregateName === sub.name)
        ?.finds.find((f) => f.name === "all");
      const gate = loweredFind(all)?.requires;
      if (gate)
        out.push({
          kind: "requires",
          expr: structuredClone(gate),
          source: "find all",
          readGateOf: sub.name,
        });
    }
    return out;
  };
  const abstract = new Set(ctx.aggregates.filter((a) => a.isAbstract).map((a) => a.name));
  const gated = <H extends { statements: WorkflowStmtIR[]; returnValue?: ExprIR }>(h: H): H => {
    const read = new Set<string>();
    for (const top of h.statements)
      walkWorkflowStmtsDeep(top, (s) => {
        if ((s.kind === "repo-let" || s.kind === "repo-run") && abstract.has(s.aggName))
          read.add(s.aggName);
      });
    for (const name of serviceReadAggregates(
      h.statements,
      [h.returnValue],
      ctx.domainServices ?? [],
    ))
      if (abstract.has(name)) read.add(name);
    const gates = [...read]
      .flatMap(gatesOf)
      .filter(
        (g) =>
          !h.statements.some(
            (s) => s.kind === "requires" && g.kind === "requires" && sameExpr(s.expr, g.expr),
          ),
      );
    return gates.length === 0 ? h : { ...h, statements: [...gates, ...h.statements] };
  };
  return {
    ...ctx,
    commandHandlers: ctx.commandHandlers.map(gated),
    ...(ctx.queryHandlers ? { queryHandlers: ctx.queryHandlers.map(gated) } : {}),
  };
}
