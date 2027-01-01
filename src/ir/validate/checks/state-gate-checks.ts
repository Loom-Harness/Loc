// `when` says in which state of the row an operation is open, so it reads the row
// alone: the method that judges it is not handed the caller, and its answer is a 409.
//
//   loom.when-reads-caller
//       a `when` that reads `currentUser`, itself or through what it uses
//
// The same rule for the operation's parameters is `loom.when-references-op-param`.

import { diagMessage } from "../../../diagnostics/messages.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EntityPartIR,
  OperationIR,
} from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { walkReachedExprs } from "../../util/reached-exprs.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The part of `agg` that declares `op`, where the aggregate itself does not. */
const partOf = (agg: AggregateIR, op: OperationIR): EntityPartIR | undefined =>
  agg.parts.find((p) => p.operations.includes(op));

export function validateStateGates(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  eachContextBody(ctx, {}, (b) => {
    if (b.kind !== "operation-gate" || b.form !== "expr" || !b.aggregate) return;
    const owner = partOf(b.aggregate, b.decl) ?? b.aggregate;
    let found: { through?: string } | undefined;
    walkReachedExprs(
      b.expr,
      owner,
      (x, through) => {
        if (x.kind === "ref" && x.refKind === "current-user") found ??= { through };
      },
      ctx,
    );
    if (!found) return;
    const where = `${owner.name}.${b.decl.name}`;
    diags.push({
      severity: "error",
      code: "loom.when-reads-caller",
      message: diagMessage("loom.when-reads-caller", { where, through: found.through }),
      source: `${ctx.name}/${where}`,
      origin: b.decl.origin ?? b.aggregate.origin,
    });
  });
}
