// The subdomain an `api` covers whole: `has routes(of: S)` names it.  The
// AST twin of the lowered `ApiIR.sourceModule`, read by the scope provider, the
// validators and the elaborator.

import { projectNodes, projectSystemMembers } from "./composed-roots.js";
import { headerCalls } from "./decl-header.js";
import {
  type Api,
  type BoundedContext,
  isBoundedContext,
  isMacroArgRef,
  isSubdomain,
  type Subdomain,
} from "./generated/ast.js";

/** The name of the subdomain `api` covers whole, or `undefined`. */
export function apiCoveredSubdomainName(api: Api): string | undefined {
  const call = headerCalls(api.header).find((c) => c.name === "routes");
  const of = call?.args?.find((a) => a.name === "of")?.value;
  return of && isMacroArgRef(of) ? of.ref : undefined;
}

/** The subdomain `api` covers whole, wherever in the project it is declared. */
export function apiCoveredSubdomain(api: Api): Subdomain | undefined {
  const name = apiCoveredSubdomainName(api);
  if (name === undefined) return undefined;
  return projectSystemMembers(api)
    .filter(isSubdomain)
    .find((s) => s.name === name);
}

/** The contexts an api routes: the subdomain its `has routes(of: S)` names, plus the context of
 *  every explicit route it declares.  The routes' contexts are matched by name: scoping reads this
 *  before the routes are linked. */
export function apiContexts(api: Api): BoundedContext[] {
  const out: BoundedContext[] = [...(apiCoveredSubdomain(api)?.contexts ?? [])];
  const named = new Set((api.routes ?? []).map((r) => r.sends?.context?.$refText).filter(Boolean));
  if (named.size === 0) return out;
  for (const node of projectNodes(api)) {
    if (isBoundedContext(node) && named.has(node.name) && !out.includes(node)) out.push(node);
  }
  return out;
}
