// Which apis route what a `scaffold(...)` covers: the facts the scaffold's refusals
// (`loom.scaffold-api-required`, `loom.scaffold-api-unrouted`) quote in their messages and the
// quick fixes (`fix-hints.ts`) write into `api: [...]`.  The compiler never picks an api by
// itself; this only names the candidates.

import { type AstNode, AstUtils } from "langium";
import { apiCoveredSubdomain } from "./api-subdomain.js";
import {
  type Api,
  type BoundedContext,
  isAggregate,
  isApi,
  isBoundedContext,
  isMacroArgRef,
  isMacroArgRefList,
  isSubdomain,
  isWorkflow,
  type MacroCall,
} from "./generated/ast.js";

/** The contexts an api routes: the subdomain its `has routes(of: S)` names, plus the context of
 *  every explicit route it declares. */
export function apiContexts(api: Api): BoundedContext[] {
  const out: BoundedContext[] = [...(apiCoveredSubdomain(api)?.contexts ?? [])];
  const named = new Set(
    (api.routes ?? []).map((r) => (r.target ?? r.sends)?.context?.$refText).filter(Boolean),
  );
  if (named.size === 0) return out;
  for (const node of AstUtils.streamAllContents(AstUtils.findRootNode(api))) {
    if (isBoundedContext(node) && named.has(node.name) && !out.includes(node)) out.push(node);
  }
  return out;
}

/** Every api of the document that routes `ctx`, in declaration order. */
export function apisRouting(root: AstNode, ctx: BoundedContext): Api[] {
  return AstUtils.streamAllContents(root)
    .filter(isApi)
    .filter((a) => apiContexts(a).includes(ctx))
    .toArray();
}

/** The contexts a `scaffold(...)` call covers, resolved by the names its arguments spell. */
export function scaffoldedContexts(call: MacroCall): BoundedContext[] {
  const root = AstUtils.findRootNode(call);
  const names = (arg: string): string[] =>
    call.args.flatMap((a) =>
      a.name === arg
        ? isMacroArgRefList(a.value)
          ? a.value.refs
          : isMacroArgRef(a.value)
            ? [a.value.ref]
            : []
        : [],
    );
  const subdomains = new Set(names("subdomains"));
  const contexts = new Set(names("contexts"));
  const aggregates = new Set(names("aggregates"));
  const workflows = new Set(names("workflows"));
  const out: BoundedContext[] = [];
  const add = (c: BoundedContext | undefined): void => {
    if (c && !out.includes(c)) out.push(c);
  };
  for (const node of AstUtils.streamAllContents(root)) {
    if (isSubdomain(node) && subdomains.has(node.name)) for (const c of node.contexts) add(c);
    else if (isBoundedContext(node) && contexts.has(node.name)) add(node);
    else if (isAggregate(node) && aggregates.has(node.name)) {
      add(AstUtils.getContainerOfType(node, isBoundedContext));
    } else if (isWorkflow(node) && workflows.has(node.name)) {
      add(AstUtils.getContainerOfType(node, isBoundedContext));
    }
  }
  return out;
}

/** The apis `api: [...]` would list for `contexts`: the one api routing each, or `undefined` for a
 *  context several apis route (a choice) or none does. */
export function soleRoutingApis(
  root: AstNode,
  contexts: readonly BoundedContext[],
): Api[] | undefined {
  const out: Api[] = [];
  for (const ctx of contexts) {
    const apis = apisRouting(root, ctx);
    if (apis.length !== 1) return undefined;
    if (!out.includes(apis[0]!)) out.push(apis[0]!);
  }
  return out.length > 0 ? out : undefined;
}

/** The sentence a refusal ends with: which api(s) to name, or the declaration to add when no api
 *  routes `contexts`. */
export function apiSuggestion(root: AstNode, contexts: readonly BoundedContext[]): string {
  const sole = soleRoutingApis(root, contexts);
  if (sole)
    return `Name ${sole.map((a) => `'${a.name}'`).join(", ")}: \`api: [${sole.map((a) => a.name).join(", ")}]\`.`;
  const unrouted = contexts.filter((c) => apisRouting(root, c).length === 0);
  if (unrouted.length > 0) {
    const sub = (c: BoundedContext): string =>
      AstUtils.getContainerOfType(c, isSubdomain)?.name ?? c.name;
    const decl = [...new Set(unrouted.map(sub))]
      .map((s) => `\`api ${s}Api has routes(of: ${s})\``)
      .join(" and ");
    return `No api routes ${unrouted.map((c) => `'${c.name}'`).join(", ")}: declare ${decl}, then list it in \`api: [...]\`.`;
  }
  return "Several apis route some of them: list the one you want in `api: [...]`.";
}
