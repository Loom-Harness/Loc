// Cross-tenant emits (docs/tenancy.md → "Events between tenants").
//
// An `emit` inside a `with currentTenant = x { … }` block raises its
// event in tenant `x`, on behalf of the tenant the frame had before.  When those two
// tenants differ the emit crosses tenants, and it passes only while the two tenants are
// partners: tenant `x` holds a row of the `partnership using P` aggregate whose
// `other` names the sending tenant.  The check reads the partner rows as they
// stand when the event is raised; a frame that had no tenant (a timer tick, a
// reaction to a shared event) sends from no tenant, so nothing is checked.
//
// The event is raised in `x`: it carries `x`'s origin, so its delivery row,
// its reactors and its channel envelope run in `x` although the frame has
// closed by the time the body's events are recorded and dispatched.  A
// delivery between two tenants carries only the system and the sending tenant
// (docs/target-language.md, "The caller on every copy"): the origin has no
// user (`causedBy`) and no copy of the raiser, and names the sending tenant; the
// sending side's `cross_org_emit` audit line keeps the user.
//
// The link's own events (`<P>Linked`, `<P>Unlinked`) are exempt: they record
// the partnership itself, raised by an admin who holds the link permission,
// and an unlink raises its notice after the rows that relate the tenants are
// gone.
//
// An aggregate `operation` writes the block around its emits only
// (`loom.with-operation`): `operation tell(p: Org id) { with
// currentTenant = p { emit E { … } } }` raises `E` in `p` on behalf
// of the tenant the operation runs in.  The operation's save makes the same
// partner check, on the save's transaction, and keeps the event's tenant for its
// delivery row and its dispatch.
//
// This module decides which emits cross tenants and which rows relate two tenants;
// each backend renders the check and the origin tag.

import { partnershipNames } from "../../util/partnership-names.js";
import type {
  AggregateIR,
  BoundedContextIR,
  StmtIR,
  SystemIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { eachContextBody } from "../util/bodies.js";
import { boundAggregateOf } from "../util/tenancy-registry.js";
import { tenantFieldName } from "../util/tenant-field.js";
import { declaredEvent } from "../util/view-names.js";
import { walkExprStmtsDeep, walkStmtsDeep, walkWorkflowStmtChildren } from "../util/walk.js";

type EmitStmt = Extract<WorkflowStmtIR, { kind: "emit" }>;
/** An operation-body `emit`. */
export type DomainEmit = Extract<StmtIR, { kind: "emit" }>;

/** The events the `partnership using P` binding raises about its own rows, by
 *  their declared names: no other context may declare one of them. */
export function linkEvents(sys: Pick<SystemIR, "tenancy">): ReadonlySet<string> {
  const host = sys.tenancy?.bindings?.partnership;
  if (!host) return new Set();
  const n = partnershipNames(host.name);
  return new Set([n.linked, n.unlinked]);
}

/** The `emit` statements of `stmts` that raise their event inside a
 *  `with currentTenant = …` block (at any depth, a lambda's block included), except
 *  the partnership binding's own events.  A `with` block needs tenancy
 *  (`loom.with-tenant-without-tenancy`), so a body without tenancy has none. */
export function crossOrgEmits(
  sys: Pick<SystemIR, "tenancy">,
  stmts: readonly WorkflowStmtIR[],
): ReadonlySet<EmitStmt | DomainEmit> {
  const out = new Set<EmitStmt | DomainEmit>();
  const exempt = linkEvents(sys);
  const crosses = (s: EmitStmt | DomainEmit): boolean => !exempt.has(declaredEvent(s.eventName));
  const visit = (s: WorkflowStmtIR, inside: boolean): void => {
    if (s.kind === "emit" && inside && crosses(s)) out.add(s);
    const nested = inside || s.kind === "with-tenant";
    walkWorkflowStmtChildren(s, {
      expr: (e) => {
        if (inside)
          walkExprStmtsDeep(e, (d) => {
            if (d.kind === "emit" && crosses(d)) out.add(d);
          });
      },
      workflowStmt: (c) => visit(c, nested),
    });
  };
  for (const s of stmts) visit(s, false);
  return out;
}

/** The `emit` statements of an operation body that raise their event in
 *  another tenant (`inOrg`, the operation's `with currentTenant = …`
 *  block), except the partnership binding's own events, which are raised in
 *  the operation's own tenant. */
export function operationCrossOrgEmits(
  sys: Pick<SystemIR, "tenancy">,
  stmts: readonly StmtIR[],
): ReadonlySet<DomainEmit> {
  const out = new Set<DomainEmit>();
  const exempt = linkEvents(sys);
  for (const root of stmts) {
    walkStmtsDeep(root, (s) => {
      if (s.kind === "emit" && s.inOrg !== undefined && !exempt.has(declaredEvent(s.eventName)))
        out.add(s);
    });
  }
  return out;
}

/** Every operation emit of `agg` that raises its event in another tenant: its
 *  save checks each such event against the partner rows and keeps its tenant. */
export function aggregateCrossOrgEmits(
  sys: Pick<SystemIR, "tenancy">,
  agg: Pick<AggregateIR, "operations">,
): ReadonlySet<DomainEmit> {
  const out = new Set<DomainEmit>();
  for (const op of agg.operations) {
    for (const e of operationCrossOrgEmits(sys, op.statements)) out.add(e);
  }
  return out;
}

/** The rows that make two tenants partners: tenant `to` is a partner of tenant `from`
 *  while `to` holds a row of `aggregate` whose `field` names `from`. */
export interface PartnerLinkPlan {
  readonly aggregate: AggregateIR;
  readonly context: BoundedContextIR;
  /** The field naming the other tenant (`other`). */
  readonly field: string;
  /** The field naming the row's own tenant. */
  readonly tenantField: string;
}

/** The partnership binding's rows, or `undefined` in a system that binds no
 *  `partnership using P` (there, no two tenants are partners and every cross-tenant
 *  emit is refused). */
export function partnerLink(sys: SystemIR): PartnerLinkPlan | undefined {
  const bound = boundAggregateOf(sys, sys.tenancy?.bindings?.partnership);
  if (!bound) return undefined;
  return {
    ...bound,
    field: partnershipNames(bound.aggregate.name).field,
    tenantField: tenantFieldName(bound.aggregate),
  };
}

/** The partnership rows a deployable can read: the binding, when the deployable
 *  hosts its context.  Elsewhere the check has no rows to read, so a cross-tenant
 *  emit is refused (fail-closed). */
export function hostedPartnerLink(
  sys: SystemIR,
  hostedContextNames: readonly string[],
): PartnerLinkPlan | undefined {
  const plan = partnerLink(sys);
  return plan && hostedContextNames.includes(plan.context.name) ? plan : undefined;
}

/** Every emit of `ctx`'s workflow and handler bodies that crosses tenants. */
function contextCrossOrgEmits(
  sys: Pick<SystemIR, "tenancy">,
  ctx: BoundedContextIR,
): ReadonlySet<EmitStmt | DomainEmit> {
  const out = new Set<EmitStmt | DomainEmit>();
  eachContextBody(
    ctx,
    {
      expr: "a `with` block is a statement",
      stmts: "an operation's block is `operationCrossOrgEmits`'",
      test: "a test enters a tenant with its own `with` form",
    },
    (b) => {
      if (b.form !== "workflow") return;
      for (const e of crossOrgEmits(sys, b.stmts)) out.add(e);
    },
  );
  return out;
}

/** True when some body of `sys` raises an event across tenants: the deployables
 *  then carry the frame's sending tenant and the partner check. */
export function systemHasCrossOrgEmits(sys: SystemIR): boolean {
  return sys.subdomains.some((sd) =>
    sd.contexts.some(
      (ctx) =>
        contextCrossOrgEmits(sys, ctx).size > 0 ||
        ctx.aggregates.some((agg) => aggregateCrossOrgEmits(sys, agg).size > 0),
    ),
  );
}
