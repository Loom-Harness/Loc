// `loom.resource-api-args` — a call on another deployable's api whose arguments
// are not the ones the operation takes; `loom.call-arg-unknown` — a named
// argument of one that is not the path value at its position.
//
// `orders.getOrderById(id)` calls a typed client function: its arguments are the
// operation's path values in order, then its request body as one object.  The
// callee is another program, so nothing downstream but the generated project's
// own compiler would notice a missing one.

import { diagMessage } from "../../../diagnostics/messages.js";
import type { BoundedContextIR, ExprIR } from "../../types/loom-ir.js";
import { forEachContextExpr } from "../../util/model-exprs.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type RemoteCall = Extract<ExprIR, { kind: "call"; callKind: "remote-api-op" }>;

export function validateRemoteCallArgs(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const seen = new Set<ExprIR>();
  forEachContextExpr(ctx, ({ expr, source }) => {
    if (expr.kind !== "call" || expr.callKind !== "remote-api-op" || seen.has(expr)) return;
    seen.add(expr);
    const call: RemoteCall = expr;
    const op = call.remoteApiOp;
    const name = `${op.resourceName}.${call.name}`;
    const path = op.params.filter((p) => p.location === "path");
    const needsBody = op.params.some((p) => p.location === "body" && p.type.kind !== "optional");
    const names = call.argNames ?? [];
    const misplaced = names.findIndex((n, i) => n !== undefined && n !== path[i]?.name);
    if (misplaced >= 0) {
      diags.push({
        severity: "error",
        code: "loom.call-arg-unknown",
        message: diagMessage("loom.call-arg-unknown#positional", {
          name: names[misplaced],
          label: `'${name}'`,
        }),
        source,
        origin: expr.origin,
      });
    }
    const least = path.length + (needsBody ? 1 : 0);
    if (call.args.length < least) {
      diags.push({
        severity: "error",
        code: "loom.resource-api-args",
        message: diagMessage("loom.resource-api-args", {
          name,
          takes: [...path.map((p) => p.name), ...(needsBody ? ["{ … }"] : [])].join(", "),
          got: call.args.length,
        }),
        source,
        origin: expr.origin,
      });
    }
  });
}
