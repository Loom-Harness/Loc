// The subdomain an `api` covers whole: `has routes(of: S)` names it.  The
// AST twin of the lowered `ApiIR.sourceModule`, read by the scope provider, the
// validators and the elaborator.

import { projectNodes } from "./composed-roots.js";
import { headerCalls } from "./decl-header.js";
import { type Api, isMacroArgRef, isSubdomain, type Subdomain } from "./generated/ast.js";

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
  return projectNodes(api)
    .filter(isSubdomain)
    .find((s) => s.name === name);
}
