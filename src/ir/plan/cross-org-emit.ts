// Cross-org emits (docs/tenancy.md → "Events between orgs").
//
// An `emit` inside a `with organizationContext.org = x { … }` block raises its
// event in org `x`, on behalf of the org the frame had before.  When those two
// orgs differ the emit crosses orgs, and it passes only while the two orgs are
// partners: org `x` holds a row of the `partnership using P` aggregate whose
// `other` names the sending org.  The check reads the partner rows as they
// stand when the event is raised; a frame that had no org (a timer tick, a
// reaction to a shared event) sends from no org, so nothing is checked.
//
// The event is raised in `x`: it carries `x`'s origin, so its delivery row,
// its reactors and its channel envelope run in `x` although the frame has
// closed by the time the body's events are recorded and dispatched.  A
// delivery between two orgs carries only the system and the sending org
// (docs/target-language.md, "The caller on every copy"): the origin has no
// user (`causedBy`) and no copy of the raiser, and names the sending org; the
// sending side's `cross_org_emit` audit line keeps the user.
//
// The link's own events (`<P>Linked`, `<P>Unlinked`) are exempt: they record
// the partnership itself, raised by an admin who holds the link permission,
// and an unlink raises its notice after the rows that relate the orgs are
// gone.
//
// An aggregate `operation` writes the block around its emits only
// (`loom.with-operation`): `operation tell(p: Org id) { with
// organizationContext.org = p { emit E { … } } }` raises `E` in `p` on behalf
// of the org the operation runs in.  The operation's save makes the same
// partner check, on the save's transaction, and keeps the event's org for its
// delivery row and its dispatch.
//
// This module decides which emits cross orgs and which rows relate two orgs;
// each backend renders the check and the origin tag.

import { partnershipNames } from "../../util/partnership-names.js";
import type {
  AggregateIR,
  BoundedContextIR,
  StmtIR,
  SystemIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { TENANT_OWNED_TENANT_ID_FIELD } from "../util/tenant-stance.js";
import { walkStmtsDeep, walkWorkflowStmtChildren } from "../util/walk.js";

type EmitStmt = Extract<WorkflowStmtIR, { kind: "emit" }>;
/** An operation-body `emit`. */
export type DomainEmit = Extract<StmtIR, { kind: "emit" }>;

/** The events the `partnership using P` binding raises about its own rows. */
function linkEvents(sys: Pick<SystemIR, "tenancy">): ReadonlySet<string> {
  const host = sys.tenancy?.bindings?.partnership;
  if (!host) return new Set();
  const n = partnershipNames(host);
  return new Set([n.linked, n.unlinked]);
}

/** The `emit` statements of `stmts` that raise their event inside a
 *  `with organizationContext.org = …` block (at any depth), except the
 *  partnership binding's own events.  A `with` block needs tenancy
 *  (`loom.with-org-without-tenancy`), so a body without tenancy has none. */
export function crossOrgEmits(
  sys: Pick<SystemIR, "tenancy">,
  stmts: readonly WorkflowStmtIR[],
): ReadonlySet<EmitStmt> {
  const out = new Set<EmitStmt>();
  const exempt = linkEvents(sys);
  const visit = (s: WorkflowStmtIR, inside: boolean): void => {
    if (s.kind === "emit" && inside && !exempt.has(s.eventName)) out.add(s);
    const nested = inside || s.kind === "with-org";
    walkWorkflowStmtChildren(s, { workflowStmt: (c) => visit(c, nested) });
  };
  for (const s of stmts) visit(s, false);
  return out;
}

/** The `emit` statements of an operation body that raise their event in
 *  another org (`inOrg`, the operation's `with organizationContext.org = …`
 *  block), except the partnership binding's own events, which are raised in
 *  the operation's own org. */
export function operationCrossOrgEmits(
  sys: Pick<SystemIR, "tenancy">,
  stmts: readonly StmtIR[],
): ReadonlySet<DomainEmit> {
  const out = new Set<DomainEmit>();
  const exempt = linkEvents(sys);
  for (const root of stmts) {
    walkStmtsDeep(root, (s) => {
      if (s.kind === "emit" && s.inOrg !== undefined && !exempt.has(s.eventName)) out.add(s);
    });
  }
  return out;
}

/** Every operation emit of `agg` that raises its event in another org: its
 *  save checks each such event against the partner rows and keeps its org. */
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

/** The rows that make two orgs partners: org `to` is a partner of org `from`
 *  while `to` holds a row of `aggregate` whose `field` names `from`. */
export interface PartnerLinkPlan {
  readonly aggregate: AggregateIR;
  readonly context: BoundedContextIR;
  /** The field naming the other org (`other`). */
  readonly field: string;
  /** The row's own org (`tenantId`). */
  readonly tenantField: string;
}

/** The partnership binding's rows, or `undefined` in a system that binds no
 *  `partnership using P` (there, no two orgs are partners and every cross-org
 *  emit is refused). */
export function partnerLink(sys: SystemIR): PartnerLinkPlan | undefined {
  const host = sys.tenancy?.bindings?.partnership;
  if (!host) return undefined;
  for (const sd of sys.subdomains) {
    for (const context of sd.contexts) {
      const aggregate = context.aggregates.find((a) => a.name === host);
      if (aggregate) {
        return {
          aggregate,
          context,
          field: partnershipNames(host).field,
          tenantField: TENANT_OWNED_TENANT_ID_FIELD,
        };
      }
    }
  }
  return undefined;
}

/** The partnership rows a deployable can read: the binding, when the deployable
 *  hosts its context.  Elsewhere the check has no rows to read, so a cross-org
 *  emit is refused (fail-closed). */
export function hostedPartnerLink(
  sys: SystemIR,
  hostedContextNames: readonly string[],
): PartnerLinkPlan | undefined {
  const plan = partnerLink(sys);
  return plan && hostedContextNames.includes(plan.context.name) ? plan : undefined;
}

/** The workflow and handler bodies of `ctx` an `emit` can sit in. */
function bodiesOf(ctx: BoundedContextIR): (readonly WorkflowStmtIR[])[] {
  const out: (readonly WorkflowStmtIR[])[] = [];
  for (const wf of ctx.workflows ?? []) {
    for (const c of wf.creates) out.push(c.statements);
    for (const on of wf.subscriptions ?? []) out.push(on.statements);
  }
  for (const h of ctx.commandHandlers ?? []) out.push(h.statements);
  return out;
}

/** Every emit of `ctx`'s workflow and handler bodies that crosses orgs. */
function contextCrossOrgEmits(
  sys: Pick<SystemIR, "tenancy">,
  ctx: BoundedContextIR,
): ReadonlySet<EmitStmt> {
  const out = new Set<EmitStmt>();
  for (const b of bodiesOf(ctx)) for (const e of crossOrgEmits(sys, b)) out.add(e);
  return out;
}

/** True when some body of `sys` raises an event across orgs: the deployables
 *  then carry the frame's sending org and the partner check. */
export function systemHasCrossOrgEmits(sys: SystemIR): boolean {
  return sys.subdomains.some((sd) =>
    sd.contexts.some(
      (ctx) =>
        contextCrossOrgEmits(sys, ctx).size > 0 ||
        ctx.aggregates.some((agg) => aggregateCrossOrgEmits(sys, agg).size > 0),
    ),
  );
}
