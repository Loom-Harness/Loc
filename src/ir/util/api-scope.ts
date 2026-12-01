// The subdomains an `api` serves.  `api X from S` names one; an api without
// `from` (`with scaffoldApi(of: S)`, or hand-written `route`s) is scoped by its
// own routes: the subdomain of each route's target context, in declaration
// order.  Every per-api fact keyed by subdomain — `urlStyle`, `httpStatus`
// overrides, the contexts a service client sees, the exposed surface — reads
// it here, so the two spellings of one api cannot scope differently.

import type { ApiIR } from "../types/loom-ir.js";

interface SubdomainLike {
  readonly name: string;
  readonly contexts: readonly { readonly name: string }[];
}

export function apiSubdomains(
  api: Pick<ApiIR, "sourceModule" | "routes">,
  subdomains: readonly SubdomainLike[],
): string[] {
  if (api.sourceModule) return [api.sourceModule];
  const out: string[] = [];
  for (const r of api.routes) {
    const sd = subdomains.find((s) => s.contexts.some((c) => c.name === r.binding.context));
    if (sd && !out.includes(sd.name)) out.push(sd.name);
  }
  return out;
}
