// Cross-org emits (docs/tenancy.md → "Events between orgs").
//
// An `emit` inside a `with organizationContext.org = x { … }` block raises its
// event in org `x`, on behalf of the org the frame had before.  When those two
// orgs differ the emit crosses orgs, and it passes only while the two orgs are
// partners: org `x` holds a row of the `partnership using P` aggregate whose
// `other` names the sending org.  The check reads the partner rows as they
// stand when the event is raised; a frame that had no org (a timer tick, a
// `crossTenant` reaction) sends from no org, so nothing is checked.
//
// The event is raised in `x`: it carries `x`'s origin, so its delivery row,
// its reactors and its channel envelope run in `x` although the frame has
// closed by the time the body's events are recorded and dispatched.
//
// The link's own events (`<P>Linked`, `<P>Unlinked`, raised in P's context)
// are exempt: they record
// the partnership itself, raised by an admin who holds the link permission,
// and an unlink raises its notice after the rows that relate the orgs are
// gone.
//
// This module decides which emits cross orgs and which rows relate two orgs;
// each backend renders the check and the origin tag.

import { partnershipNames } from "../../util/partnership-names.js";
import type {
  AggregateIR,
  BoundedContextIR,
  SystemIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { TENANT_OWNED_TENANT_ID_FIELD } from "../util/tenant-stance.js";
import { walkWorkflowStmtChildren } from "../util/walk.js";

type EmitStmt = Extract<WorkflowStmtIR, { kind: "emit" }>;

/** The capability the `partnership using P` entry marks its host with. */
export const PARTNERSHIP_CAPABILITY = "partnership";

/** The events a partnership host of `ctx` raises about its own rows. */
function linkEvents(ctx: Pick<BoundedContextIR, "aggregates">): ReadonlySet<string> {
  const out = new Set<string>();
  for (const a of ctx.aggregates) {
    if (!a.capabilities?.includes(PARTNERSHIP_CAPABILITY)) continue;
    const n = partnershipNames(a.name);
    out.add(n.linked);
    out.add(n.unlinked);
  }
  return out;
}

/** The `emit` statements of `stmts` (a body of `ctx`) that raise their event
 *  inside a `with organizationContext.org = …` block (at any depth), except a
 *  partnership host's own events.  A `with` block needs tenancy
 *  (`loom.with-org-without-tenancy`), so a body without tenancy has none. */
export function crossOrgEmits(
  ctx: Pick<BoundedContextIR, "aggregates">,
  stmts: readonly WorkflowStmtIR[],
): ReadonlySet<EmitStmt> {
  const out = new Set<EmitStmt>();
  const exempt = linkEvents(ctx);
  const visit = (s: WorkflowStmtIR, inside: boolean): void => {
    if (s.kind === "emit" && inside && !exempt.has(s.eventName)) out.add(s);
    const nested = inside || s.kind === "with-org";
    walkWorkflowStmtChildren(s, { workflowStmt: (c) => visit(c, nested) });
  };
  for (const s of stmts) visit(s, false);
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
export function contextCrossOrgEmits(ctx: BoundedContextIR): ReadonlySet<EmitStmt> {
  const out = new Set<EmitStmt>();
  for (const b of bodiesOf(ctx)) for (const e of crossOrgEmits(ctx, b)) out.add(e);
  return out;
}

/** True when a body of workflow `wf` (of `ctx`) raises an event across orgs. */
export function workflowCrossesOrgs(
  ctx: Pick<BoundedContextIR, "aggregates">,
  wf: Pick<WorkflowIR, "creates" | "subscriptions">,
): boolean {
  return [...wf.creates, ...(wf.subscriptions ?? [])].some(
    (b) => crossOrgEmits(ctx, b.statements).size > 0,
  );
}

/** True when some body of `sys` raises an event across orgs: the deployables
 *  then carry the frame's sending org and the partner check. */
export function systemHasCrossOrgEmits(sys: SystemIR): boolean {
  return sys.subdomains.some((sd) => sd.contexts.some((ctx) => contextCrossOrgEmits(ctx).size > 0));
}
