// What an action reads: the value a state has at that moment.
//
// A handler of a React page closes over the values of the render it was made
// in.  A second change, a read after a change and everything after an `await`
// would see those.  So a change that only adds to its own state goes through the
// setter's updater, and a state an action reads after it may have changed is a
// cell whose current value the handler can ask for (`useCell`).

import type { ActionIR, DerivedIR, ExprIR, StmtIR } from "../../ir/types/loom-ir.js";
import {
  walkExprDeep,
  walkExprStmtsDeep,
  walkStmtDeep,
  walkStmtExprsDeep,
} from "../../ir/util/walk.js";

/** The member under which a file records that it asks a store for its current
 *  state: it needs the store's hook and binds no selector for it. */
export const STORE_NOW = "@now";

export interface StateNow {
  /** The states an action reads after they may have changed. */
  readonly cells: ReadonlySet<string>;
  /** The derived values, which an action computes again from what it reads. */
  readonly derived: ReadonlyMap<string, ExprIR>;
  /** The states the page's address holds. */
  readonly inAddress: ReadonlySet<string>;
  /** The states by name, for a control that puts one back to where it starts. */
  readonly starts: ReadonlyMap<string, { readonly init?: ExprIR }>;
}

/** Plans the cells of a page or component. */
export function planStateNow(host: {
  readonly state: readonly {
    readonly name: string;
    readonly persist?: "url";
    readonly init?: ExprIR;
  }[];
  readonly derived: readonly DerivedIR[];
  readonly actions: readonly ActionIR[];
  readonly body: ExprIR;
}): StateNow {
  const state = new Set(host.state.map((s) => s.name));
  const derived = new Map(host.derived.map((d) => [d.name, d.expr] as const));

  /** The states `e` reads, itself or through a derived value; `other` is set
   *  when it reads a store. */
  const readsOf = (visitAll: (visit: (e: ExprIR) => void) => void) => {
    const names = new Set<string>();
    let store = false;
    const seen = new Set<string>();
    const visit = (e: ExprIR): void => {
      if (e.kind !== "ref") return;
      if (e.refKind === "store-field") store = true;
      else if (state.has(e.name)) names.add(e.name);
      else if (derived.has(e.name) && !seen.has(e.name)) {
        seen.add(e.name);
        walkExprDeep(derived.get(e.name), visit);
      }
    };
    visitAll(visit);
    return { names, store };
  };

  const read = new Set<string>();
  const written = new Set<string>();
  const cells = new Set<string>();
  let awaits = false;
  const one = (s: StmtIR): void => {
    if (s.kind === "variant-match") awaits = true;
    if (s.kind !== "assign" && s.kind !== "add" && s.kind !== "remove") return;
    const root = s.target.segments[0]!;
    if (!state.has(root)) return;
    written.add(root);
    // An updater runs when React renders, so it can hold only values fixed
    // before; one that reads other states goes through the cell.
    const updates = s.kind !== "assign" || s.target.segments.length > 1;
    const value = readsOf((visit) => walkExprDeep(s.value, visit));
    if (updates && (value.names.size > 0 || value.store)) cells.add(root);
  };
  const statement = (s: StmtIR): void => {
    walkStmtDeep(s, one);
    for (const n of readsOf((visit) => walkStmtExprsDeep(s, visit)).names) read.add(n);
  };
  for (const a of host.actions) a.body.forEach(statement);
  walkExprStmtsDeep(host.body, statement);
  for (const n of read) if (awaits || written.has(n)) cells.add(n);
  const inAddress = new Set(host.state.filter((s) => s.persist === "url").map((s) => s.name));
  const starts = new Map(host.state.map((s) => [s.name, s] as const));
  return { cells, derived, inAddress, starts };
}

/** `render` with `ctx` inside or outside an action's statements.  What a
 *  statement hoists to the render (a hook's argument) is outside. */
export function withinAction(
  ctx: { inAction?: boolean },
  inAction: boolean,
  render: () => string,
): string {
  const before = ctx.inAction;
  ctx.inAction = inAction;
  try {
    return render();
  } finally {
    ctx.inAction = before ?? false;
  }
}
