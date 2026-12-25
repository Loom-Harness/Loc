// The taken-key refusal at the request door.
//
// A `unique (…)` key is an index, so a write that would repeat it fails at the
// database and the request answers `UniquenessConflict` — 409 by default,
// remappable through `httpStatus`.  Every route whose write can raise it
// declares the status from here: the derived create and operations, a command
// handler's route and a workflow's command route, whose bodies may reach the
// write through a `send`.

import type { AggregateIR, BoundedContextIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { loweredUniqueKey } from "../types/lowered.js";
import { walkStmtsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";
import { wireStatus } from "../util/wire-policy.js";
import type { CommandBusContext } from "./command-bus.js";
import { sentHandler } from "./route-handler.js";

type KeyedAggregate = Pick<AggregateIR, "name" | "uniqueKeys" | "operations">;

/** The refusal's resolved status. */
export function uniqueConflictStatus(
  overrides: BoundedContextIR["structuralErrorStatuses"],
): number {
  return wireStatus("unique-conflict", overrides);
}

/** True when creating an `agg` can repeat one of its keys. */
export function createCanRepeatKey(agg: Pick<AggregateIR, "uniqueKeys">): boolean {
  return (agg.uniqueKeys ?? []).length > 0;
}

/** True when operation `name` of `agg` writes a field one of its keys covers,
 *  itself or through an operation it calls.  An `extern` body is hand-written,
 *  so it may write any field. */
export function operationCanRepeatKey(
  agg: KeyedAggregate,
  name: string,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  if (!createCanRepeatKey(agg) || seen.has(name)) return false;
  const op = (agg.operations ?? []).find((o) => o.name === name);
  if (!op) return false;
  if (op.extern) return true;
  const keyed = new Set((agg.uniqueKeys ?? []).flatMap((uk) => loweredUniqueKey(uk).columns));
  const visited = new Set([...seen, name]);
  let writes = false;
  for (const root of op.statements) {
    walkStmtsDeep(root, (st) => {
      if (st.kind === "assign" && keyed.has(st.target.segments[0] ?? "")) writes = true;
      if (st.kind === "call" && operationCanRepeatKey(agg, st.name, visited)) writes = true;
    });
  }
  return writes;
}

/** True when a request body can raise the refusal: it creates or changes a
 *  keyed row itself, or `send`s a record whose handler (resolved among
 *  `contexts`) does. */
export function bodyCanRepeatKey(
  statements: readonly WorkflowStmtIR[],
  contexts: readonly (CommandBusContext & Pick<BoundedContextIR, "aggregates">)[],
  seen: ReadonlySet<string> = new Set(),
): boolean {
  const aggregate = (name: string): AggregateIR | undefined =>
    contexts.flatMap((c) => c.aggregates).find((a) => a.name === name);
  let reached = false;
  for (const root of statements) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (reached) return;
      if (st.kind === "factory-let" || st.kind === "op-call") {
        const agg = aggregate(st.aggName);
        if (!agg) return;
        reached =
          st.kind === "factory-let" ? createCanRepeatKey(agg) : operationCanRepeatKey(agg, st.op);
      }
      if (st.kind === "send") {
        const key = `${st.context}.${st.record}`;
        if (seen.has(key)) return;
        const named = contexts.find((c) => c.name === st.context);
        const routed = (named ? [named] : contexts)
          .map((c) => sentHandler(c, st.record))
          .find((r) => r !== undefined);
        if (routed?.kind !== "command" || routed.handler.extern) return;
        reached = bodyCanRepeatKey(routed.handler.statements, contexts, new Set([...seen, key]));
      }
    });
  }
  return reached;
}
