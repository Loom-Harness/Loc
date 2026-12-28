// The apis a `ui` calls.
//
// A ui declares no api: a page, a component or a store names one of its
// system's apis where it calls it (`SalesApi.listOrders(…)`), a scaffold names
// the ones it builds pages from.  The deployable that hosts the ui binds each to
// the backend that serves it (`ui: Web { SalesApi: api }`).  Every reader of
// "which apis does this ui use" asks here.

import { type AstNode, AstUtils } from "langium";
import { projectSystemMembers } from "./composed-roots.js";
import {
  type Api,
  type Deployable,
  isApi,
  isLValue,
  isMacroArgRef,
  isMacroArgRefList,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  type Ui,
} from "./generated/ast.js";

/** `Api.listItem()`, `CreateForm { Api.createItem }`: `node` heads a member
 *  access and `name` names an api in scope.  It is the api, whatever enum
 *  declares a value of the same name (an enum value has no members). */
export function headsApiMember(name: string, node: AstNode | undefined): boolean {
  const chain = node?.$container;
  if (!chain || !isPostfixChain(chain) || chain.head !== node) return false;
  const first = chain.suffixes[0];
  if (!first || !isMemberSuffix(first)) return false;
  return projectSystemMembers(chain).some((n) => isApi(n) && n.name === name);
}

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
