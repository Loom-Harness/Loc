// The apis a `ui` calls.
//
// A ui declares no api: a page, a component or a store names one of its
// system's apis where it calls it (`SalesApi.listOrders(…)`), a scaffold names
// the ones it builds pages from.  The deployable that hosts the ui binds each to
// the backend that serves it (`ui: Web { SalesApi: api }`).  Every reader of
// "which apis does this ui use" asks here.

import { AstUtils } from "langium";
import { projectSystemMembers } from "./composed-roots.js";
import {
  type Api,
  type Deployable,
  isApi,
  isLValue,
  isMacroArgRef,
  isMacroArgRefList,
  isNameRef,
  type Ui,
} from "./generated/ast.js";

/** The apis of the project `ui` belongs to, in declaration order. */
export function apisInScope(ui: Ui): Api[] {
  // An api is a member of the system or of the file, so the scan stays off the
  // bodies: scoping and the link checks ask once per dotted call.
  return projectSystemMembers(ui).filter(isApi);
}

/** The apis `ui` names, in declaration order. */
export function apisOfUi(ui: Ui): Api[] {
  const declared = apisInScope(ui);
  if (declared.length === 0) return [];
  const named = new Set<string>();
  for (const node of AstUtils.streamAllContents(ui)) {
    if (isNameRef(node)) named.add(node.name);
    else if (isLValue(node)) named.add(node.head);
    else if (isMacroArgRef(node)) named.add(node.ref);
    else if (isMacroArgRefList(node)) for (const ref of node.refs) named.add(ref);
  }
  return declared.filter((a) => named.has(a.name));
}

/** The deployable whose backend serves `d`'s ui: its `targets:`, or itself. */
export function uiBackendName(d: Deployable): string {
  return d.targets?.$refText ?? d.name;
}

/** The whole `ui:` clause `d` needs to host `ui`: each api `ui` names, bound to
 *  the backend that serves the ui. */
export function uiClauseFor(d: Deployable, ui: Ui, backend = uiBackendName(d)): string {
  const entries = apisOfUi(ui).map((a) => `${a.name}: ${backend}`);
  return entries.length === 0 ? `ui: ${ui.name}` : `ui: ${ui.name} { ${entries.join(", ")} }`;
}
