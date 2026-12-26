// Which routed reads a `DataGrid` takes whole.
//
//   QueryView { of: Api.listOrderByBig(), data: rows => DataGrid { rows: rows, … } }
//   DataGrid { rows: Api.listOrderByBig(), … }
//
// A grid sorts, filters and pages in the browser, so it needs every row, and a
// paged handler's route answers one page.  Where the call asks for no page, the
// frontend walks the pages of the route; a route without the paging controls
// cannot be walked, and the model is refused (`loom.datagrid-paged-read`).
//
// A call that passes a page control, and a `paged:` view, ask for one page on
// purpose and keep it.

import { pagedReturn } from "../stdlib/generics.js";
import type { ExprIR } from "../types/loom-ir.js";
import { walkExprDeep } from "../util/walk.js";

type Call = Extract<ExprIR, { kind: "call" }>;
export type PageApiCall = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;

/** The controls that ask a paged route for one page. */
export const PAGE_WINDOW: readonly string[] = ["page", "pageSize"];

function named(e: Call, name: string): ExprIR | undefined {
  const i = e.argNames?.indexOf(name) ?? -1;
  return i >= 0 ? e.args[i] : undefined;
}

const isTrue = (e: ExprIR | undefined): boolean =>
  e?.kind === "literal" && e.lit === "bool" && e.value === "true";

/** Does `body` hold a `DataGrid` whose rows are the binding `param`? */
export function gridOver(body: ExprIR, param: string): boolean {
  let found = false;
  walkExprDeep(body, (e) => {
    if (e.kind !== "call" || e.name !== "DataGrid") return;
    const rows = named(e, "rows");
    if (rows?.kind === "ref" && rows.name === param) found = true;
  });
  return found;
}

/** The paged route read that `e`, a `QueryView` or a `DataGrid`, hands to a
 *  grid without asking for a page. */
export function gridRouteRead(e: ExprIR): PageApiCall | undefined {
  if (e.kind !== "call") return undefined;
  let read: ExprIR | undefined;
  if (e.name === "DataGrid") read = named(e, "rows");
  else if (e.name === "QueryView" && !isTrue(named(e, "paged")) && !isTrue(named(e, "single"))) {
    const data = named(e, "data");
    if (data?.kind === "lambda" && data.body && gridOver(data.body, data.param))
      read = named(e, "of");
  }
  if (read?.kind !== "call" || read.callKind !== "page-api-op") return undefined;
  const op = read.pageApiOp;
  if (op.kind !== "route" || !op.responseType || !pagedReturn(op.responseType)) return undefined;
  return PAGE_WINDOW.some((c) => read.argNames?.includes(c)) ? undefined : read;
}

/** Can the pages of the route be walked: does it take both page controls in
 *  its query string? */
export function walksPages(params: readonly { name: string; location: string }[]): boolean {
  return PAGE_WINDOW.every((c) => params.some((p) => p.name === c && p.location === "query"));
}
