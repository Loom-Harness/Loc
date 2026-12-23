// `OrgSwitch {}` — the tenant switcher of a ui.
//
// The call names the three reads the switcher makes, each an explicit route of
// an api the ui targets:
//
//   OrgSwitch {
//     mine:   DeskApi.myMemberships   // { tenant, name, role } per membership ("Your tenants")
//     others: DeskApi.searchOrgs      // the registry search ("Support access")
//   }
//
// One plan fact, read by the validator and by the React emitter: what each
// operand is, which fields of the rows the switcher reads, and which paths are
// tenant-less (the client sends no `x-tenant-context` on them).

import type { AggregateIR, ExprIR, SystemIR, TypeIR, UiIR } from "../types/loom-ir.js";
import { forEachUiExpr } from "../util/model-exprs.js";
import { walkExprDeep } from "../util/walk.js";

const ORG_SWITCH_PRIMITIVE = "OrgSwitch";

/** The operand names of an `OrgSwitch`, in the order the call reads them. */
const ORG_SWITCH_OPERANDS = ["mine", "others"] as const;
export type OrgSwitchOperand = (typeof ORG_SWITCH_OPERANDS)[number];

export type RouteRefExpr = Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>;

export function isOrgSwitchCall(e: ExprIR): boolean {
  return e.kind === "call" && e.name === ORG_SWITCH_PRIMITIVE && e.callKind !== "page-api-op";
}

/** The operand expression an `OrgSwitch` call names, or `undefined`. */
function orgSwitchOperand(
  call: Extract<ExprIR, { kind: "call" }>,
  name: OrgSwitchOperand,
): ExprIR | undefined {
  const i = (call.argNames ?? []).indexOf(name);
  return i < 0 ? undefined : call.args[i];
}

/** Every `OrgSwitch` call of `ui`: pages, components and frames. */
export function orgSwitchCallsOf(ui: UiIR): Extract<ExprIR, { kind: "call" }>[] {
  const out: Extract<ExprIR, { kind: "call" }>[] = [];
  forEachUiExpr(ui, ({ expr }) =>
    walkExprDeep(expr, (e) => {
      if (e.kind === "call" && isOrgSwitchCall(e)) out.push(e);
    }),
  );
  return out;
}

export interface OrgSwitchPlan {
  mine: RouteRefExpr;
  others: RouteRefExpr;
  /** The field of a registry row the switcher shows as its name. */
  registryLabelField: string;
  /** The `q` query parameter of the registry search, under its wire name. */
  searchParam: string;
  /** Route paths (no query string) the client sends without the tenant headers. */
  tenantlessPaths: readonly string[];
}

/** The reason an `OrgSwitch` cannot be planned, keyed for the diagnostic. */
export type OrgSwitchFault =
  | { code: "no-tenancy" }
  | { code: "operand"; operand: OrgSwitchOperand; expected: string };

const elementOf = (t: TypeIR | undefined): string | undefined => {
  if (t?.kind === "array" && t.element.kind === "entity") return t.element.name;
  return undefined;
};
const pagedElementOf = (t: TypeIR | undefined): string | undefined =>
  t?.kind === "genericInstance" && t.ctor === "paged" && t.arg.kind === "entity"
    ? t.arg.name
    : undefined;

/** The fields of one "Your tenants" row. */
const FEED_ROW_FIELDS = ["tenant", "name", "role"] as const;

/** Whether the declaration `name` (a projection or a response record) declares
 *  every field of `fields`. */
function hasFields(sys: SystemIR, name: string, fields: readonly string[]): boolean {
  for (const sd of sys.subdomains)
    for (const ctx of sd.contexts) {
      const declared =
        ctx.projections.find((p) => p.name === name)?.stateFields ??
        ctx.payloads.find((p) => p.name === name)?.fields;
      if (declared) return fields.every((f) => declared.some((d) => d.name === f));
    }
  return false;
}

const opRef = (e: ExprIR | undefined, kind: "route"): RouteRefExpr | undefined =>
  e?.kind === "call" &&
  e.callKind === "page-api-op" &&
  e.pageApiOp.kind === kind &&
  e.pageApiOp.method.toUpperCase() === "GET"
    ? (e as RouteRefExpr)
    : undefined;

function aggregateNamed(sys: SystemIR, name: string): AggregateIR | undefined {
  for (const sd of sys.subdomains)
    for (const ctx of sd.contexts) {
      const a = ctx.aggregates.find((x) => x.name === name);
      if (a) return a;
    }
  return undefined;
}

/** `display` when the registry derives one, else `name`, else its first
 *  required string field, else its id. */
function labelFieldOf(registry: AggregateIR): string {
  if (registry.derived.some((d) => d.name === "display")) return "display";
  const fields = registry.fields.filter(
    (f) => f.type.kind === "primitive" && f.type.name === "string" && !f.optional,
  );
  return (fields.find((f) => f.name === "name") ?? fields[0])?.name ?? "id";
}

export function planOrgSwitch(
  sys: SystemIR,
  call: Extract<ExprIR, { kind: "call" }>,
): { plan: OrgSwitchPlan } | { fault: OrgSwitchFault } {
  const registry = sys.tenancy?.registryName;
  const registryAgg = registry ? aggregateNamed(sys, registry) : undefined;
  if (!registry || !sys.tenancy?.bindings?.membership || !registryAgg) {
    return { fault: { code: "no-tenancy" } };
  }
  const bad = (operand: OrgSwitchOperand, expected: string) => ({
    fault: { code: "operand" as const, operand, expected },
  });
  const mine = opRef(orgSwitchOperand(call, "mine"), "route");
  const row = elementOf(mine?.pageApiOp.responseType);
  if (!mine || row === undefined || !hasFields(sys, row, FEED_ROW_FIELDS))
    return bad("mine", "a GET route answering a list of rows with `tenant`, `name` and `role`");
  const others = opRef(orgSwitchOperand(call, "others"), "route");
  const search = others?.pageApiOp.params.find((p) => p.location === "query");
  if (!others || pagedElementOf(others.pageApiOp.responseType) !== registry || !search)
    return bad(
      "others",
      `a GET route answering '${registry} paged' with a query parameter to search by`,
    );
  return {
    plan: {
      mine,
      others,
      registryLabelField: labelFieldOf(registryAgg),
      searchParam: search.wire,
      tenantlessPaths: [mine.pageApiOp.path, others.pageApiOp.path],
    },
  };
}

/** The serialisable half of a ui's plan, which the frontend contract carries. */
export interface OrgSwitchFacts {
  ui: string;
  mine: string;
  others: string;
  registryLabelField: string;
  searchParam: string;
  tenantlessPaths: string[];
}

/** The facts of `ui`'s switcher, or `undefined` when it places none.  A call
 *  validation refuses plans nothing. */
export function orgSwitchFacts(sys: SystemIR, ui: UiIR): OrgSwitchFacts | undefined {
  const call = orgSwitchCallsOf(ui)[0];
  if (!call) return undefined;
  const r = planOrgSwitch(sys, call);
  if (!("plan" in r)) return undefined;
  const { plan } = r;
  return {
    ui: ui.name,
    mine: plan.mine.pageApiOp.operationId,
    others: plan.others.pageApiOp.operationId,
    registryLabelField: plan.registryLabelField,
    searchParam: plan.searchParam,
    tenantlessPaths: [...plan.tenantlessPaths],
  };
}
