// Which reads a page takes whole.
//
//   QueryView { of: Api.listOrderByBig(), data: rows => DataGrid { rows: rows, … } }
//   QueryView { of: Api.listOrders(), data: rows => Stat { "Orders", rows.count } }
//   DataGrid { rows: Api.listOrderByBig(), … }
//
// A grid sorts, filters and pages in the browser, and a body that counts,
// filters or repeats `rows` means the list, so both need every row, and a paged
// read answers one page.  Where the call asks for no page, the frontend walks
// the pages; a route without the paging controls cannot be walked, and the model
// is refused (`loom.datagrid-paged-read`).
//
// A call that passes a page control, a `paged:` view and a body that reads the
// page's own members (`rows.items`) ask for one page on purpose and keep it.  So
// does a `Table` over the rows: `loom.table-paged-read` is its rule.

import type { ExprIR } from "../types/loom-ir.js";
import { walkExprDeep } from "../util/walk.js";
import { isApiRead, readKey, readPart } from "./api-answers.js";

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

/** The members of a page itself, as against those of the list of its rows. */
const PAGE_FACTS: ReadonlySet<string> = new Set([
  "items",
  "page",
  "pageSize",
  "total",
  "totalPages",
]);

/** Does `body` use the binding `param` as the list of all rows?  Not where it says
 *  which page it shows (`rows.page`), unless a grid needs them all. */
export function readsEveryRow(body: ExprIR, param: string): boolean {
  const ofOnePage = new Set<ExprIR>();
  let found = false;
  let grid = false;
  let showsPage = false;
  // Parents come first, so a page's own use is known before its ref is reached.
  walkExprDeep(body, (e) => {
    if (e.kind === "member" && PAGE_FACTS.has(e.member)) {
      ofOnePage.add(e.receiver);
      const r = e.receiver;
      if (e.member !== "total" && r.kind === "ref" && r.name === param) showsPage = true;
    }
    if (e.kind === "call" && (e.name === "Table" || e.name === "DataGrid")) {
      const rows = named(e, "rows");
      if (rows && e.name === "Table") ofOnePage.add(rows);
      if (rows?.kind === "ref" && rows.name === param && e.name === "DataGrid") grid = true;
    }
    // A nested view may bind the same name to its own read.
    if (e.kind === "lambda" && e.param === param) walkExprDeep(e.body, (c) => ofOnePage.add(c));
    if (e.kind === "ref" && e.name === param && !ofOnePage.has(e)) found = true;
  });
  return grid || (found && !showsPage);
}

/** The reads `body` takes whole, by `readKey`: what tests their state
 *  (`orders.isLoading`) means the request that delivers the rows. */
export function wholeReadKeys(body: ExprIR): ReadonlySet<string> {
  const keys = new Set<string>();
  const judged = new Set<ExprIR>();
  walkExprDeep(body, (e) => {
    if (e.kind === "member" && PAGE_FACTS.has(e.member)) judged.add(e.receiver);
    if (e.kind === "call" && e.name === "Table") {
      const rows = named(e, "rows");
      if (rows) judged.add(rows);
    }
    if (e.kind === "call" && e.name === "QueryView") {
      const of = named(e, "of");
      if (of) judged.add(of);
      const read = of && (readPart(of)?.read ?? of);
      const data = named(e, "data");
      const onePage = isTrue(named(e, "paged")) || isTrue(named(e, "single"));
      if (read && isApiRead(read) && !onePage && data?.kind === "lambda" && data.body) {
        if (readsEveryRow(data.body, data.param)) keys.add(readKey(read));
      }
    }
    const part = readPart(e);
    if (part && e.kind === "member") judged.add(e.receiver);
    const read = part
      ? part.part === "data"
        ? part.read
        : undefined
      : isApiRead(e)
        ? e
        : undefined;
    if (read && !judged.has(e)) keys.add(readKey(read));
  });
  return keys;
}

/** The paged route read that `e`, a `QueryView` or a `DataGrid`, takes whole:
 *  it asks for no page. */
export function gridRouteRead(e: ExprIR): PageApiCall | undefined {
  if (e.kind !== "call") return undefined;
  let read: ExprIR | undefined;
  if (e.name === "DataGrid") read = named(e, "rows");
  else if (e.name === "QueryView" && !isTrue(named(e, "paged")) && !isTrue(named(e, "single"))) {
    const data = named(e, "data");
    if (data?.kind === "lambda" && data.body && readsEveryRow(data.body, data.param))
      read = named(e, "of");
  }
  if (read?.kind !== "call" || read.callKind !== "page-api-op") return undefined;
  const op = read.pageApiOp;
  const answer = op.responseType;
  if (op.kind !== "route" || answer?.kind !== "genericInstance" || answer.ctor !== "paged")
    return undefined;
  return PAGE_WINDOW.some((c) => read.argNames?.includes(c)) ? undefined : read;
}

/** Can the pages of the route be walked: does it take both page controls in
 *  its query string? */
export function walksPages(params: readonly { name: string; location: string }[]): boolean {
  return PAGE_WINDOW.every((c) => params.some((p) => p.name === c && p.location === "query"));
}
