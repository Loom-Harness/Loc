// The calls a ui's pages and components make on an api's operations
// (`SalesApi.shipOrder(id: o.id)`).
//
// One walk over every expression a page or component carries finds each call
// whose receiver names an api: one resolved against the api's operation set
// (`page-api-op`), and one whose member names no operation the api routes (a
// method call on the api's name).  The reach check, the argument check and the
// renderers read this list; none of them re-derives it.

import { camelId, opHandler } from "../../util/openapi-ids.js";
import { PAGING_CONTROLS } from "../../util/paging-controls.js";
import { isRequiredCreateInput } from "../enrich/wire-projection.js";
import type { ExprIR, StmtIR, SystemIR, TypeIR, UiIR } from "../types/loom-ir.js";
import { FORM_OPERAND_KIND, formTarget } from "../util/api-forms.js";
import { routeReplyPlan } from "../util/routed-handler.js";
import { walkExprDeep, walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";
import { routedWriteOf } from "./awaited-result.js";
import { createRequestFields } from "./create-request.js";
import { isOrgSwitchCall } from "./org-switch.js";
import { resolveRoute } from "./route-handler.js";
import { routeSuccess } from "./route-success.js";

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
  /** The form whose operand names it, when the api routes no operation of that name. */
  readonly unroutedForm?: string;
  /** The operation is named as the operand of an `OperationForm` (`OperationForm { Api.op(id: id) }`),
   *  not called: it takes no arguments of its own. */
  readonly formOperand?: boolean;
  /** The form that names it. */
  readonly form?: string;
  /** The write is the operand of this form, which takes another kind of write
   *  (`DestroyForm { Api.killOrder(id: id) }` over a command of the author's). */
  readonly wrongForm?: string;
  /** The operand of an `OperationForm` names a read, called or not. */
  readonly formRead?: true;
  /** The call names an explicit route as the `href:` of an `Anchor`. */
  readonly linkOperand?: boolean;
  /** `can <Api>.<operation>(…)` where the api routes no probe `can<Operation>`. */
  readonly unroutedProbe?: true;
  /** The call is the subject of a `match`, so it is sent and its outcome is
   *  handled. */
  readonly matched?: true;
  /** The call is a whole statement, so its result is dropped. */
  readonly dropped?: true;
  /** The arguments that read a name an enclosing lambda binds (`data: r => … Api.byPath(k: r.f)`),
   *  each with that name. */
  readonly rowArgs?: readonly { readonly arg: string; readonly row: string }[];
  /** The named `action` whose body holds the call. */
  readonly action?: string;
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
    const formOperands = new Map<ExprIR, string>();
    const formReads = new Set<ExprIR>();
    const wrongForms = new Map<ExprIR, string>();
    const unrouted = new Set<ExprIR>();
    const linkOperands = new Set<ExprIR>();
    // `OrgSwitch`'s operands name routes the switcher reads itself, with its
    // own arguments; `tenant-switch-checks.ts` judges them.
    const switchOperands = new Set<ExprIR>();
    const markOperands = (e: ExprIR): void => {
      if (e.kind !== "call") return;
      if (isOrgSwitchCall(e)) {
        for (const a of e.args) switchOperands.add(a);
        return;
      }
      if (e.name === "Anchor") {
        const i = (e.argNames ?? []).indexOf("href");
        if (i >= 0) {
          linkOperands.add(e.args[i]!);
          links.push({ site, href: e.args[i]! });
        }
        return;
      }
      if (e.name !== "OperationForm" && e.name !== "WorkflowForm" && !FORM_OPERAND_KIND[e.name]) {
        return;
      }
      const first = e.args.find((_, i) => !e.argNames?.[i]);
      // Each form takes one operation kind; another kind stays a bare name, refused.
      if (
        (first?.kind === "member" || first?.kind === "method-call") &&
        first.receiver.kind === "ref" &&
        first.receiver.refKind === "unknown" &&
        apiNames.has(first.receiver.name)
      ) {
        out.push({
          site,
          api: first.receiver.name,
          operation: first.member,
          unroutedForm: e.name,
        });
        unrouted.add(first);
        return;
      }
      if (first?.kind !== "call" || first.callKind !== "page-api-op") return;
      const fits =
        e.name === "OperationForm"
          ? first.pageApiOp.method.toUpperCase() !== "GET"
          : formTarget(e.name, first.pageApiOp) !== undefined;
      if (fits) formOperands.set(first, e.name);
      else if (e.name === "OperationForm") formReads.add(first);
      else if (first.pageApiOp.method.toUpperCase() !== "GET") wrongForms.set(first, e.name);
    };
    const matched = new Set<ExprIR>();
    const dropped = new Set<ExprIR>();
    const markStmt = (st: StmtIR): void => {
      if (st.kind === "variant-match") matched.add(st.subject);
      else if (st.kind === "expression") dropped.add(st.expr);
    };
    let action: string | undefined;
    const visit = (e: ExprIR): void => {
      if (switchOperands.has(e) || unrouted.has(e)) return;
      if (e.kind === "call" && e.callKind === "page-api-op") {
        out.push({
          site,
          api: e.pageApiOp.apiName,
          operation: e.pageApiOp.operationId,
          resolved: e,
          ...(e.pageApiOp.bare ? { formOperand: formOperands.has(e) } : {}),
          ...(formOperands.has(e) ? { form: formOperands.get(e)! } : {}),
          ...(wrongForms.has(e) ? { wrongForm: wrongForms.get(e)! } : {}),
          ...(formReads.has(e) ? { formRead: true as const } : {}),
          ...(e.pageApiOp.kind === "route" ? { linkOperand: linkOperands.has(e) } : {}),
          ...(matched.has(e) ? { matched: true as const } : {}),
          ...(dropped.has(e) ? { dropped: true as const } : {}),
          ...rowArgsOf(e),
          ...(action ? { action } : {}),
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
    if (host.body) {
      walkExprDeep(host.body, markOperands);
      // A block lambda's statements: its `match` subjects are judged by
      // `loom.effect-in-lambda`, not as unsent writes.
      walkExprDeep(host.body, (e) => {
        if (e.kind !== "lambda") return;
        for (const st of e.block ?? []) walkStmtsDeep(st, markStmt);
      });
    }
    if (host.title) walkExprDeep(host.title, visit);
    for (const f of host.state) if (f.init) walkExprDeep(f.init, visit);
    for (const d of host.derived) walkExprDeep(d.expr, visit);
    for (const a of host.actions) {
      action = a.name;
      for (const st of a.body) {
        walkStmtsDeep(st, markStmt);
        walkStmtExprsDeep(st, visit);
      }
    }
    action = undefined;
    if (host.body) walkExprDeep(host.body, visit);
  };
  for (const p of ui.pages) scan(p.route ? `page ${p.name} (${p.route})` : `page ${p.name}`, p);
  for (const c of ui.components) scan(`component ${c.name}`, { ...c, title: undefined });
  for (const s of ui.stores)
    scan(`store ${s.name}`, { ...s, derived: [], body: undefined, title: undefined });
  return { calls: out, links };
}

function rowArgsOf(call: PageApiCallExpr): Pick<PageApiCall, "rowArgs"> {
  const rowArgs = call.args.flatMap((a, i) => {
    const own = new Set<string>();
    walkExprDeep(a, (e) => {
      if (e.kind === "lambda") own.add(e.param);
    });
    let row: string | undefined;
    walkExprDeep(a, (e) => {
      if (e.kind === "ref" && e.refKind === "lambda" && !own.has(e.name)) row ??= e.name;
    });
    return row ? [{ arg: call.argNames?.[i] ?? String(i + 1), row }] : [];
  });
  return rowArgs.length > 0 ? { rowArgs } : {};
}

/** One argument an operation call takes, named after the request field it
 *  fills. */
export interface CallParameter {
  readonly name: string;
  readonly required: boolean;
  /** The declared type; absent for a paging control. */
  readonly type?: TypeIR;
}

/** The named arguments a call on `op` takes.  A path or query parameter is its
 *  own argument; a body parameter that carries an aggregate's create request is
 *  that request's fields, one argument each. */
export function callParameters(
  op: PageApiCallExpr["pageApiOp"],
  sys: Pick<SystemIR, "subdomains" | "apis">,
): readonly CallParameter[] {
  const out: CallParameter[] = [];
  // A written route's slots are its request's, whatever record carries them.
  const write = op.kind === "route" ? routedWriteOf(sys, op) : undefined;
  if (write) return write.params;
  for (const p of op.params) {
    if (p.name === "body" && p.type.kind === "entity" && p.type.declKind === "aggregate") {
      for (const sd of sys.subdomains) {
        for (const c of sd.contexts) {
          const agg = c.aggregates.find((a) => a.name === (p.type as { name: string }).name);
          if (!agg) continue;
          for (const f of createRequestFields(c.payloads, agg)) {
            out.push({ name: f.name, required: isRequiredCreateInput(f), type: f.type });
          }
        }
      }
    } else {
      out.push({ name: p.name, required: p.type.kind !== "optional", type: p.type });
    }
  }
  if (op.paged) for (const name of PAGING_CONTROLS) out.push({ name, required: false });
  return out;
}

/** Why a page may not READ the explicit route `op` names (`QueryView`, `use`,
 *  `match await`), or undefined when it may.  A page reads a GET route that
 *  answers a JSON body; a route that answers a raw body or a redirect is reached
 *  only as a link, and any other method not at all. */
export function routeReadRefusal(
  op: PageApiCallExpr["pageApiOp"],
  sys: Pick<SystemIR, "apis" | "subdomains">,
): "method" | "raw-body" | "redirect" | undefined {
  if (op.kind !== "route") return undefined;
  if (op.method.toUpperCase() !== "GET") return "method";
  return routeReplyRefusal(op, sys);
}

/** Why a page cannot take what the explicit route `op` names answers, or
 *  undefined when it answers a JSON body or none. */
export function routeReplyRefusal(
  op: PageApiCallExpr["pageApiOp"],
  sys: Pick<SystemIR, "apis" | "subdomains">,
): "raw-body" | "redirect" | undefined {
  const api = sys.apis.find((a) => a.name === op.apiName);
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  for (const route of api?.routes ?? []) {
    const resolved = resolveRoute(route, contexts);
    if (!resolved || camelId(opHandler(resolved.routed.handler.name)) !== op.operationId) continue;
    const h = resolved.routed.handler;
    if (routeReplyPlan(route, h, resolved.context)?.rawBody) return "raw-body";
    const status = routeSuccess(api!, route, h).status;
    if (status >= 300 && status < 400) return "redirect";
    return undefined;
  }
  return undefined;
}
