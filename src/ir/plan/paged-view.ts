// The page a view of a paged list is on, where a state holds its number.
//
//   QueryView { of: CoreApi.listTasks(page: pageNum, …), data: rows => … }
//
// The number may be past the end: in a link whose rows have gone since, or after the last
// row of a page was deleted.  The list then has rows and its page has none, which is not
// the `empty:` the author wrote for a list without rows.

import type { ExprIR } from "../types/loom-ir.js";

/** The state that holds the page number of the view `call`. */
export function pageStateOf(call: ExprIR & { kind: "call" }): string | undefined {
  if (call.name !== "QueryView") return undefined;
  const of = call.args[(call.argNames ?? []).indexOf("of")];
  if (of?.kind !== "call" || of.callKind !== "page-api-op") return undefined;
  const page = of.args[(of.argNames ?? []).indexOf("page")];
  return page?.kind === "ref" ? page.name : undefined;
}
