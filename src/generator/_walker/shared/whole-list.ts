// A `DataGrid` sorts, filters and pages in the browser, and a body may count or
// repeat the rows, so a view binds every row of its read.
//
//   QueryView { of: SalesApi.listOrders(), data: rows => DataGrid { rows: rows, … } }
//   QueryView { of: SalesApi.listOrders(), data: rows => Stat { "Orders", rows.count } }
//
// The list read answers one page, and 20 rows would stand for all.  So the view binds the read that walks
// every page (`use<Agg>Options`, the one a reference picker fills from): it
// answers when the last page has, and a page that fails is the view's error.  A
// paged handler's read has the same (`src/ir/plan/grid-read.ts`).
//
// A read that passes arguments, and a `paged:` view, ask for one page on
// purpose and keep it.  React only: the other frameworks' output is locked.

import {
  gridRouteRead,
  PAGE_WINDOW,
  readsEveryRow,
  walksPages,
} from "../../../ir/plan/grid-read.js";
import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { bindAccess, type DataAccess, detectDataAccess } from "../data-access.js";
import { emitExpr, type WalkContext } from "../walker-core.js";

/** The local that holds every row of the list `of` reads, when the `data:`
 *  body of the view reads its rows as the list; undefined when the view keeps
 *  its one page.  The caller has settled that the read is a paged one. */
export function bindWholeList(
  of: ExprIR,
  data: ExprIR | undefined,
  ctx: WalkContext,
): string | undefined {
  if (ctx.target.framework !== "react" || data?.kind !== "lambda" || !data.body) return undefined;
  const access = detectDataAccess(of, ctx);
  if (access?.kind === "route") return bindWholeRoute(of, data, access, ctx);
  if (access?.kind !== "aggregate" || access.operation !== "all") return undefined;
  if (access.args.length > 0 || !readsEveryRow(data.body, data.param)) return undefined;
  const binding = bindAccess(access, ctx, () => "", { everyRow: true });
  return binding.varName;
}

/** The same for a paged handler's route: `use<OperationId>Rows`, which takes the
 *  handler's own parameters and walks its pages (`routes-module.ts`). */
function bindWholeRoute(
  of: ExprIR,
  data: ExprIR,
  access: DataAccess,
  ctx: WalkContext,
): string | undefined {
  const view: ExprIR = {
    kind: "call",
    callKind: "free",
    name: "QueryView",
    args: [of, data],
    argNames: ["of", "data"],
  };
  const read = gridRouteRead(view);
  if (!read || !walksPages(read.pageApiOp.params)) return undefined;
  const args = access.args.filter((_, i) => !PAGE_WINDOW.includes(read.pageApiOp.params[i]!.name));
  while (args.at(-1)?.kind === "literal" && (args.at(-1) as { lit?: string }).lit === "null")
    args.pop();
  return bindAccess({ ...access, args }, ctx, (e) => emitExpr(e, ctx), { everyRow: true }).varName;
}

/** A page fact of a list held whole, for a body that reads one off its rows
 *  (`rows.total`): it is one page that holds every row. */
export function wholeListFact(member: string, rowsExpr: string): string {
  return member === "page" || member === "totalPages" ? "1" : `${rowsExpr}.length`;
}
