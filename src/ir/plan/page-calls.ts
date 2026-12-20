// The calls a ui's pages and components make on an api's operations
// (`SalesApi.shipOrder(id: o.id)`).
//
// One walk over every expression a page or component carries finds each call
// whose receiver names an api: one resolved against the api's operation set
// (`page-api-op`), and one whose member names no operation the api routes (a
// method call on the api's name).  The reach check, the argument check and the
// renderers read this list; none of them re-derives it.

import { isRequiredCreateInput } from "../enrich/wire-projection.js";
import type { ExprIR, SystemIR, UiIR } from "../types/loom-ir.js";
import { walkExprDeep, walkStmtExprsDeep } from "../util/walk.js";
import { createRequestFields } from "./create-request.js";

type PageApiCallExpr = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;
type MethodCallExpr = Extract<ExprIR, { kind: "method-call" }>;

/** One call a page or component makes on an api. */
export interface PageApiCall {
  /** Where it stands: `page <Name> (<route>)` or `component <Name>`. */
  readonly site: string;
  readonly api: string;
  readonly operation: string;
  /** The call resolved against the api's operation set; absent when the api
   *  routes no operation of that name. */
  readonly resolved?: PageApiCallExpr;
  /** The unresolved call, when `resolved` is absent. */
  readonly unresolved?: MethodCallExpr;
  /** The operation is named as the operand of an `OperationForm` (`OperationForm { Api.op }`),
   *  not called: it takes no arguments of its own. */
  readonly formOperand?: boolean;
  /** The call names an explicit route as the `href:` of an `Anchor`. */
  readonly linkOperand?: boolean;
  /** `can <Api>.<operation>(…)` where the api routes no probe `can<Operation>`. */
  readonly unroutedProbe?: true;
}

/** One `Anchor { href: … }` a ui carries, with where it stands. */
export interface PageLink {
  readonly site: string;
  readonly href: ExprIR;
}

/** Every call `ui`'s pages and components make on an api of `sys`. */
export function pageCallsOf(ui: UiIR, sys: Pick<SystemIR, "apis">): readonly PageApiCall[] {
  return scanPageCalls(ui, sys).calls;
}

/** Every `Anchor { href: … }` of `ui`. */
export function pageLinksOf(ui: UiIR, sys: Pick<SystemIR, "apis">): readonly PageLink[] {
  return scanPageCalls(ui, sys).links;
}

function scanPageCalls(
  ui: UiIR,
  sys: Pick<SystemIR, "apis">,
): { calls: PageApiCall[]; links: PageLink[] } {
  const apiNames = new Set(sys.apis.map((a) => a.name));
  const out: PageApiCall[] = [];
  const links: PageLink[] = [];
  const scan = (
    site: string,
    host: Pick<UiIR["pages"][number], "state" | "derived" | "actions" | "body" | "title">,
  ): void => {
    const formOperands = new Set<ExprIR>();
    const linkOperands = new Set<ExprIR>();
    const markOperands = (e: ExprIR): void => {
      if (e.kind !== "call") return;
      if (e.name === "Anchor") {
        const i = (e.argNames ?? []).indexOf("href");
        if (i >= 0) {
          linkOperands.add(e.args[i]!);
          links.push({ site, href: e.args[i]! });
        }
        return;
      }
      if (e.name !== "OperationForm") return;
      const first = e.args.find((_, i) => !e.argNames?.[i]);
      if (first) formOperands.add(first);
    };
    const visit = (e: ExprIR): void => {
      if (e.kind === "call" && e.callKind === "page-api-op") {
        out.push({
          site,
          api: e.pageApiOp.apiName,
          operation: e.pageApiOp.operationId,
          resolved: e,
          ...(e.pageApiOp.bare ? { formOperand: formOperands.has(e) } : {}),
          ...(e.pageApiOp.kind === "route" ? { linkOperand: linkOperands.has(e) } : {}),
        });
      } else if (e.kind === "ref" && e.refKind === "unknown" && e.name.startsWith("can ")) {
        const [api, operation] = e.name.slice(4).split(".");
        if (api && operation && apiNames.has(api)) {
          out.push({ site, api, operation, unroutedProbe: true });
        }
      } else if (
        e.kind === "method-call" &&
        e.receiver.kind === "ref" &&
        e.receiver.refKind === "unknown" &&
        apiNames.has(e.receiver.name)
      ) {
        out.push({ site, api: e.receiver.name, operation: e.member, unresolved: e });
      }
    };
    if (host.body) walkExprDeep(host.body, markOperands);
    if (host.title) walkExprDeep(host.title, visit);
    for (const f of host.state) if (f.init) walkExprDeep(f.init, visit);
    for (const d of host.derived) walkExprDeep(d.expr, visit);
    for (const a of host.actions) for (const st of a.body) walkStmtExprsDeep(st, visit);
    if (host.body) walkExprDeep(host.body, visit);
  };
  for (const p of ui.pages) scan(p.route ? `page ${p.name} (${p.route})` : `page ${p.name}`, p);
  for (const c of ui.components) scan(`component ${c.name}`, { ...c, title: undefined });
  return { calls: out, links };
}

/** One argument an operation call takes, named after the request field it
 *  fills. */
export interface CallParameter {
  readonly name: string;
  readonly required: boolean;
}

/** The paging controls a call on a paged find takes after its own parameters,
 *  in wire order; the wire names them `page`, `pageSize`, `sort` and `dir`.
 *  The sort pair is spelled as `Table` spells it, because `sort:` inside a call
 *  is the repository's `sort: [...]` slot.  Each is optional, and an omitted one
 *  takes its default (`page` 1, `pageSize` 20, `sortKey` "id", `sortDir` "asc"). */
export const PAGING_CONTROLS = ["page", "pageSize", "sortKey", "sortDir"] as const;

/** The named arguments a call on `op` takes.  A path or query parameter is its
 *  own argument; a body parameter that carries an aggregate's create request is
 *  that request's fields, one argument each. */
export function callParameters(
  op: PageApiCallExpr["pageApiOp"],
  sys: Pick<SystemIR, "subdomains">,
): readonly CallParameter[] {
  const out: CallParameter[] = [];
  for (const p of op.params) {
    if (p.name === "body" && p.type.kind === "entity" && p.type.declKind === "aggregate") {
      for (const sd of sys.subdomains) {
        for (const c of sd.contexts) {
          const agg = c.aggregates.find((a) => a.name === (p.type as { name: string }).name);
          if (!agg) continue;
          for (const f of createRequestFields(c.payloads, agg)) {
            out.push({ name: f.name, required: isRequiredCreateInput(f) });
          }
        }
      }
    } else {
      out.push({ name: p.name, required: p.type.kind !== "optional" });
    }
  }
  if (op.paged) for (const name of PAGING_CONTROLS) out.push({ name, required: false });
  return out;
}
