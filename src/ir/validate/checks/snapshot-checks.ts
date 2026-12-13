// ---------------------------------------------------------------------------
// `snapshot(x)` / `changes(a, b)` — what each call takes (`src/ir/plan/snapshot.ts`).
//
//   loom.snapshot-operand     — `snapshot` takes an aggregate row (and, named
//                               `since`, the prior row of the same aggregate);
//                               `changes` takes two snapshots of one aggregate.
//   loom.snapshot-no-response — the aggregate declares no response record, so
//                               its snapshot has no members.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { CHANGES_FN, SNAPSHOT_FN, SNAPSHOT_SINCE_ARG } from "../../../util/snapshot-names.js";
import { snapshotMembers } from "../../plan/snapshot.js";
import type { BoundedContextIR } from "../../types/loom-ir.js";
import { forEachContextExpr } from "../../util/model-exprs.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateSnapshotCalls(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  forEachContextExpr(ctx, ({ expr, source }) => {
    if (expr.kind !== "call" || expr.callKind !== "free") return;
    if (expr.name !== SNAPSHOT_FN && expr.name !== CHANGES_FN) return;
    const operand = (takes: string) =>
      diags.push({
        severity: "error",
        code: "loom.snapshot-operand",
        message: diagMessage("loom.snapshot-operand", { call: expr.name, takes }),
        source,
        origin: expr.origin ?? ctx.origin,
      });
    const info = expr.stdlibSnapshot;
    if (expr.name === SNAPSHOT_FN) {
      const since = expr.args.length === 2 && expr.argNames?.[1] === SNAPSHOT_SINCE_ARG;
      if (!info || (expr.args.length !== 1 && !since)) {
        operand(
          `one aggregate row, and optionally \`${SNAPSHOT_SINCE_ARG}:\` the prior row of the same aggregate`,
        );
        return;
      }
    } else if (!info || expr.args.length !== 2) {
      operand("two snapshots of one aggregate (`changes(snapshot(before), snapshot(after))`)");
      return;
    }
    const agg = ctx.aggregates.find((a) => a.name === info?.aggregate);
    if (agg && snapshotMembers(ctx.payloads, agg).length === 0) {
      diags.push({
        severity: "error",
        code: "loom.snapshot-no-response",
        message: diagMessage("loom.snapshot-no-response", { aggregate: agg.name }),
        source,
        origin: expr.origin ?? ctx.origin,
      });
    }
  });
}
