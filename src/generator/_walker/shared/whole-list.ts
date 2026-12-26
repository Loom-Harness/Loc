// A `DataGrid` sorts, filters and pages in the browser, so it needs every row.
//
//   QueryView { of: SalesApi.listOrders(), data: rows => DataGrid { rows: rows, … } }
//
// The list read answers one page, and a grid over that page would sort and
// filter 20 rows as if they were all.  So the view binds the read that walks
// every page (`use<Agg>Options`, the one a reference picker fills from): it
// answers when the last page has, and a page that fails is the view's error.
//
// A read that passes arguments, and a `paged:` view, ask for one page on
// purpose and keep it.  React only: the other frameworks' output is locked.

import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { bindAccess, detectDataAccess } from "../data-access.js";
import type { WalkContext } from "../walker-core.js";
import { namedArgValue } from "./args.js";

/** The local that holds every row of the list `of` reads, when the `data:`
 *  body of the view hands its rows to a grid; undefined when the view keeps
 *  its one page.  The caller has settled that the read is a paged one. */
export function bindWholeList(
  of: ExprIR,
  data: ExprIR | undefined,
  ctx: WalkContext,
): string | undefined {
  if (ctx.target.framework !== "react" || data?.kind !== "lambda" || !data.body) return undefined;
  const access = detectDataAccess(of, ctx);
  if (access?.kind !== "aggregate" || access.operation !== "all") return undefined;
  if (access.args.length > 0 || !gridOver(data.body, data.param)) return undefined;
  const binding = bindAccess(access, ctx, () => "", { everyRow: true });
  return binding.varName;
}

/** Does `body` hold a `DataGrid` whose rows are the binding `param`? */
function gridOver(body: ExprIR, param: string): boolean {
  let found = false;
  walkExprDeep(body, (e) => {
    if (e.kind !== "call" || e.name !== "DataGrid") return;
    const rows = namedArgValue(e, "rows");
    if (rows?.kind === "ref" && rows.name === param) found = true;
  });
  return found;
}

/** A page fact of a list held whole, for a body that reads one off its rows
 *  (`rows.total`): it is one page that holds every row. */
export function wholeListFact(member: string, rowsExpr: string): string {
  return member === "page" || member === "totalPages" ? "1" : `${rowsExpr}.length`;
}
