// The subdomain an `api` covers whole: `has scaffoldApi(of: S)` names it.  The
// AST twin of the lowered `ApiIR.sourceModule`, read by the scope provider, the
// validators and the elaborator.

import { AstUtils } from "langium";
import { headerCalls } from "./decl-header.js";
import { type Api, isMacroArgRef, isSubdomain, type Subdomain } from "./generated/ast.js";

/** The name of the subdomain `api` covers whole, or `undefined`. */
export function apiCoveredSubdomainName(api: Api): string | undefined {
  const call = headerCalls(api.header).find((c) => c.name === "scaffoldApi");
  const of = call?.args?.find((a) => a.name === "of")?.value;
  return of && isMacroArgRef(of) ? of.ref : undefined;
}

/** The subdomain `api` covers whole, resolved in the api's own document. */
export function apiCoveredSubdomain(api: Api): Subdomain | undefined {
  const name = apiCoveredSubdomainName(api);
  if (name === undefined) return undefined;
  for (const node of AstUtils.streamAllContents(AstUtils.findRootNode(api))) {
    if (isSubdomain(node) && node.name === name) return node;
  }
  return undefined;
}
