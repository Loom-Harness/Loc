// Which apis route a context, and what a ui writes in place of the replaced
// page macros (`scaffold(…)`): the line `loom.removed-scaffold` quotes, its
// quick fix writes and `scripts/codemod-scaffold-pages.mjs` applies.

import { type AstNode, AstUtils } from "langium";
import { apiCoveredSubdomain } from "./api-subdomain.js";
import { projectNodes } from "./composed-roots.js";
import { headerCalls } from "./decl-header.js";
import {
  type Aggregate,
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
  type Ui,
  type Workflow,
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

/** The macros `pages(of: [...])` and `home` replace on a ui whose pages call apis. */
const REPLACED_PAGE_MACROS: ReadonlySet<string> = new Set([
  "scaffold",
  "scaffoldSubdomain",
  "scaffoldContext",
  "scaffoldAggregate",
  "scaffoldWorkflow",
]);

/** The calls of the replaced page macros in `ui`'s header, in source order. */
export function replacedPageCalls(ui: Ui): MacroCall[] {
  return headerCalls(ui.header).filter((c) => REPLACED_PAGE_MACROS.has(c.name));
}

type Scaffolded = Aggregate | Workflow;

/** What a call names, under any of its selectors: each aggregate and workflow
 *  it builds pages for, resolved by name (a header is read before linking). */
function scaffoldedBy(call: MacroCall): Scaffolded[] {
  const names = new Set(
    call.args
      .filter((a) => a.name !== "api")
      .flatMap((a) =>
        isMacroArgRefList(a.value) ? a.value.refs : isMacroArgRef(a.value) ? [a.value.ref] : [],
      ),
  );
  const out: Scaffolded[] = [];
  for (const node of projectNodes(call)) {
    if (isSubdomain(node) && names.has(node.name)) out.push(...node.contexts.flatMap(pageOwners));
    else if (isBoundedContext(node) && names.has(node.name)) out.push(...pageOwners(node));
    else if ((isAggregate(node) || isWorkflow(node)) && names.has(node.name)) out.push(node);
  }
  return [...new Set(out)];
}

const pageOwners = (ctx: BoundedContext): Scaffolded[] =>
  ctx.members.filter((m): m is Scaffolded => (isAggregate(m) && !m.isAbstract) || isWorkflow(m));

/** What `ui` writes in place of its replaced page macros. */
export interface PagesReplacement {
  /** The header items: `pages(of: [SalesApi]), home`. */
  readonly items: string;
  /** The contexts no api routes, which `pages` therefore cannot cover. */
  readonly unrouted: readonly BoundedContext[];
  /** The contexts several apis route, none of them named. */
  readonly ambiguous: readonly BoundedContext[];
  /** What the listed apis route beyond what the ui scaffolded: its pages come too. */
  readonly added: readonly string[];
}

export function pagesReplacement(ui: Ui): PagesReplacement {
  const calls = replacedPageCalls(ui);
  const covered = new Set(calls.flatMap(scaffoldedBy));
  const contexts = [...new Set([...covered].map((n) => n.$container as BoundedContext))];
  const named = new Set(
    calls.flatMap((c) => {
      const list = c.args.find((a) => a.name === "api")?.value;
      return list && isMacroArgRefList(list) ? list.refs : [];
    }),
  );
  const all = projectNodes(ui).filter(isApi).toArray();
  const apis = all.filter((a) => named.has(a.name));
  const unrouted: BoundedContext[] = [];
  const ambiguous: BoundedContext[] = [];
  for (const ctx of contexts) {
    if (apis.some((a) => apiContexts(a).includes(ctx))) continue;
    const routing = all.filter((a) => apiContexts(a).includes(ctx));
    if (routing.length === 1) apis.push(routing[0]!);
    else (routing.length === 0 ? unrouted : ambiguous).push(ctx);
  }
  const added = [...new Set(apis.flatMap(apiContexts))]
    .flatMap(pageOwners)
    .filter((n) => !covered.has(n))
    .map((n) => n.name);
  const home =
    calls.some((c) => c.name === "scaffold") &&
    !headerCalls(ui.header).some((c) => c.name === "home");
  return {
    items: `pages(of: [${apis.map((a) => a.name).join(", ")}])${home ? ", home" : ""}`,
    unrouted,
    ambiguous,
    added,
  };
}

/** `api SalesApi has routes(of: Sales)` for each subdomain `contexts` belong to. */
export function apiDeclarationsFor(contexts: readonly BoundedContext[]): string {
  const sub = (c: BoundedContext): string =>
    AstUtils.getContainerOfType(c, isSubdomain)?.name ?? c.name;
  return [...new Set(contexts.map(sub))]
    .map((s) => `\`api ${s}Api has routes(of: ${s})\``)
    .join(" and ");
}

/** `text`, a source slice that starts at `offset` and holds `ui`'s header, with
 *  `items` where the first replaced page macro stood and the others removed. */
export function replacePageCalls(
  ui: Ui,
  text: string,
  offset: number,
  items: string,
): string | undefined {
  let out = text;
  const calls = replacedPageCalls(ui);
  for (const [i, call] of [...calls.entries()].reverse()) {
    const cst = call.$cstNode;
    if (!cst) return undefined;
    const from = cst.offset - offset;
    const to = cst.end - offset;
    out =
      i === 0
        ? out.slice(0, from) + items + out.slice(to)
        : // A later call goes with the comma before it.
          out.slice(0, from).replace(/,\s*$/, "") + out.slice(to);
  }
  return out;
}
