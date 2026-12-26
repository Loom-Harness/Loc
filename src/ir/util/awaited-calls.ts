// The api calls a ui's actions await (`match await <Api>.<operation>(…)`).

import type { ExprIR, PageIR, StmtIR, UiIR } from "../types/loom-ir.js";
import { walkStmtsDeep } from "./walk.js";

type PageApiCallExpr = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;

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
