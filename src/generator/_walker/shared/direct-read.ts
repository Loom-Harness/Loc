// A read written straight into a collection slot:
//
//   Table { rows: SalesApi.listOrders(page: p, pageSize: 10), Column { … } }
//
// The read is a query, not its rows, and the rows exist once it has answered.
// So the primitive renders as it does inside the view that says so:
//
//   QueryView { of: SalesApi.listOrders(…), data: rows => Table { rows: rows, Column { … } } }
//
// React only: the other frameworks' output is locked, and there the slot still
// holds the query.

import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { detectDataAccess } from "../data-access.js";
import type { WalkContext } from "../walker-core.js";

type Call = ExprIR & { kind: "call" };

/** The `QueryView` that renders `call` over the rows of the read `collection`
 *  (one of its arguments) makes, or undefined when `collection` is no read. */
export function viewOverDirectRead(
  call: Call,
  collection: ExprIR | undefined,
  ctx: WalkContext,
): Call | undefined {
  if (ctx.target.framework !== "react" || !collection) return undefined;
  if (!detectDataAccess(collection, ctx)) return undefined;
  // A `$` cannot stand in a `.ddd` name, so the binding shadows nothing.
  const param = "$rows";
  const rows: ExprIR = { kind: "ref", name: param, refKind: "lambda" };
  const over: Call = { ...call, args: call.args.map((a) => (a === collection ? rows : a)) };
  return {
    kind: "call",
    callKind: "free",
    name: "QueryView",
    args: [collection, { kind: "lambda", param, body: over }],
    argNames: ["of", "data"],
  };
}
