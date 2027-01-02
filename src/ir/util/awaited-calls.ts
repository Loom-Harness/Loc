// The api calls a ui's actions await (`match await <Api>.<operation>(…)`).

import type { ExprIR, PageIR, StmtIR, UiIR } from "../types/loom-ir.js";
import { walkStmtsDeep } from "./walk.js";

export type PageApiCallExpr = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;

/** The bodies of `ui` that may await: its pages, components and stores. */
export const awaitingHosts = (
  ui: Pick<UiIR, "pages" | "components" | "stores">,
): readonly Pick<PageIR, "actions">[] => [...ui.pages, ...ui.components, ...ui.stores];

/** The api calls the actions of `hosts` await. */
export function awaitedCallsOf(hosts: readonly Pick<PageIR, "actions">[]): PageApiCallExpr[] {
  const out: PageApiCallExpr[] = [];
  const visit = (s: StmtIR): void => {
    if (s.kind !== "variant-match") return;
    if (s.subject.kind === "call" && s.subject.callKind === "page-api-op") out.push(s.subject);
  };
  for (const host of hosts)
    for (const a of host.actions) for (const s of a.body) walkStmtsDeep(s, visit);
  return out;
}

/** The store actions of `ui` that await, as `<Store>.<action>`: one whose body
 *  holds a `match await`, and one that starts such an action. */
export function awaitingStoreActions(ui: Pick<UiIR, "stores">): ReadonlySet<string> {
  const starts = new Map<string, Set<string>>();
  const awaiting = new Set<string>();
  for (const store of ui.stores) {
    for (const action of store.actions) {
      const key = `${store.name}.${action.name}`;
      const calls = new Set<string>();
      starts.set(key, calls);
      for (const top of action.body) {
        walkStmtsDeep(top, (s) => {
          if (s.kind === "variant-match") awaiting.add(key);
          if (s.kind !== "call") return;
          if (s.target === "store-action" && s.store) calls.add(`${s.store}.${s.name}`);
          // A bare call names an action of the same store.
          if (s.target === "action") calls.add(`${store.name}.${s.name}`);
        });
      }
    }
  }
  for (let size = -1; size !== awaiting.size; ) {
    size = awaiting.size;
    for (const [key, calls] of starts)
      if ([...calls].some((c) => awaiting.has(c))) awaiting.add(key);
  }
  return awaiting;
}
