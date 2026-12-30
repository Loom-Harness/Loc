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

import { API_BASE_PATH } from "../../util/api-base.js";
import type { AggregateIR, ExprIR, PageApiOpIR, SystemIR, TypeIR, UiIR } from "../types/loom-ir.js";
import { forEachUiExpr } from "../util/model-exprs.js";
import { isRegistry, registryOf } from "../util/tenancy-registry.js";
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

const elementOf = (t: TypeIR | undefined): EntityType | undefined =>
  t?.kind === "array" && t.element.kind === "entity" ? t.element : undefined;
const pagedElementOf = (t: TypeIR | undefined): EntityType | undefined =>
  t?.kind === "genericInstance" && t.ctor === "paged" && t.arg.kind === "entity"
    ? t.arg
    : undefined;

type EntityType = Extract<TypeIR, { kind: "entity" }>;

/** The context of the row `t` the route `op` answers: a handler names its own
 *  context's declarations bare. */
function answeredFrom(sys: SystemIR, op: PageApiOpIR, t: EntityType): string | undefined {
  if (t.context !== undefined) return t.context;
  return sys.apis
    .find((a) => a.name === op.apiName)
    ?.routes.find(
      (r) =>
        r.method.toUpperCase() === op.method.toUpperCase() &&
        `${API_BASE_PATH}${r.path}` === op.path,
    )?.binding.context;
}

/** The fields of one "Your tenants" row. */
const FEED_ROW_FIELDS = ["tenant", "name", "role"] as const;

/** Whether the row a route answers (a projection or a response record) declares
 *  every field of a "Your tenants" row. */
function isFeedRow(sys: SystemIR, op: PageApiOpIR, row: EntityType): boolean {
  const context = answeredFrom(sys, op, row);
  const home = sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === context);
  const declared =
    home?.projections.find((p) => p.name === row.name)?.stateFields ??
    home?.payloads.find((p) => p.name === row.name)?.fields;
  return !!declared && FEED_ROW_FIELDS.every((f) => declared.some((d) => d.name === f));
}

const opRef = (e: ExprIR | undefined, kind: "route"): RouteRefExpr | undefined =>
  e?.kind === "call" &&
  e.callKind === "page-api-op" &&
  e.pageApiOp.kind === kind &&
  e.pageApiOp.method.toUpperCase() === "GET"
    ? (e as RouteRefExpr)
    : undefined;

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
  const registry = registryOf(sys)?.aggregate;
  if (!registry || !sys.tenancy?.bindings?.membership) {
    return { fault: { code: "no-tenancy" } };
  }
  const bad = (operand: OrgSwitchOperand, expected: string) => ({
    fault: { code: "operand" as const, operand, expected },
  });
  const mine = opRef(orgSwitchOperand(call, "mine"), "route");
  const row = elementOf(mine?.pageApiOp.responseType);
  if (!mine || row === undefined || !isFeedRow(sys, mine.pageApiOp, row))
    return bad("mine", "a GET route answering a list of rows with `tenant`, `name` and `role`");
  const others = opRef(orgSwitchOperand(call, "others"), "route");
  const search = others?.pageApiOp.params.find((p) => p.location === "query");
  const found = pagedElementOf(others?.pageApiOp.responseType);
  const from = others && found && answeredFrom(sys, others.pageApiOp, found);
  if (!others || !found || !search || !isRegistry(sys.tenancy, from, found.name))
    return bad(
      "others",
      `a GET route answering '${registry.name} paged' with a query parameter to search by`,
    );
  return {
    plan: {
      mine,
      others,
      registryLabelField: labelFieldOf(registry),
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
