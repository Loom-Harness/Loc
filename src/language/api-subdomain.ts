// The subdomain an `api` covers whole: `with scaffoldApi(of: S)` names it (as
// `from S` does).  The AST twin of the lowered `ApiIR.sourceModule`, read by
// the scope provider, the validators and the elaborator, so the two spellings
// of a whole-subdomain api resolve its aggregates and records alike.

import { AstUtils } from "langium";
import { type Api, isMacroArgRef, isSubdomain, type Subdomain } from "./generated/ast.js";

/** The name of the subdomain `api` covers whole, or `undefined`. */
export function apiCoveredSubdomainName(api: Api): string | undefined {
  if (api.source?.$refText) return api.source.$refText;
  const call = api.withClause?.calls?.find((c) => c.name === "scaffoldApi");
  const of = call?.args?.find((a) => a.name === "of")?.value;
  return of && isMacroArgRef(of) ? of.ref : undefined;
}

/** The subdomain `api` covers whole, resolved in the api's own document. */
export function apiCoveredSubdomain(api: Api): Subdomain | undefined {
  if (api.source?.ref) return api.source.ref;
  const name = apiCoveredSubdomainName(api);
  if (name === undefined) return undefined;
  for (const node of AstUtils.streamAllContents(AstUtils.findRootNode(api))) {
    if (isSubdomain(node) && node.name === name) return node;
  }
  return undefined;
}
