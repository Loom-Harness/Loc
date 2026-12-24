// The refusals a generated node backend owes besides a handler's own gates.
//
// Each comes from the plan function that decides it; none is known by the
// sentence it is refused with.  What the plan asks for is looked for in what the
// code does: which body a route runs, which row a guard reads, what a guard calls.
//
//   readLadder            every concrete's list gate on a route over their base
//   a workflow's starts   the `requires` of one an event triggers
//   crossTenantWrites     a row of another tenant, written in a tenant's block
//   crossOrgEmits         an event raised in a tenant that is not a partner
//   hostedClosableRegistry  a closed tenant, entered by a block

import ts from "typescript";
import { DOMAIN_NAMES } from "../../src/generator/_symbols/plan.js";
import { hostedClosableRegistry } from "../../src/ir/plan/closed-org.js";
import { aggregateCrossOrgEmits, crossOrgEmits } from "../../src/ir/plan/cross-org-emit.js";
import { crossTenantWrites } from "../../src/ir/plan/cross-tenant-writes.js";
import { readLadder, readLadderGates } from "../../src/ir/plan/gate-ladder.js";
import { polymorphicReadOperations } from "../../src/ir/plan/repo-polymorphic.js";
import type {
  BoundedContextIR,
  ExprIR,
  LoomModel,
  SystemIR,
  WorkflowStmtIR,
} from "../../src/ir/types/loom-ir.js";
import { requestRecordFor } from "../../src/ir/util/handler-contracts.js";
import { tenancyViews } from "../../src/ir/util/tenancy-view.js";
import { TENANT_OWNED_TENANT_ID_FIELD } from "../../src/ir/util/tenant-stance.js";
import { walkWorkflowStmtsDeep } from "../../src/ir/util/walk.js";
import { lowerFirst } from "../../src/util/naming.js";
import type { Body, NodeCalls } from "./node-calls.js";
import { type Guard, guardsOf } from "./node-gate-sites.js";

/** A body of the model, and the functions that may hold its code. */
interface Stated {
  readonly name: string;
  readonly statements: readonly WorkflowStmtIR[];
  readonly emittedAs: (b: Body) => boolean;
  /** Its `requires` is asked for here; a handler's is asked for with its gates. */
  readonly started?: true;
}

function bodiesOf(ctx: BoundedContextIR): Stated[] {
  const out: Stated[] = [];
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
    const record = h.params.map((p) => requestRecordFor(p.type, ctx)?.name).find((n) => n);
    const names = [`dispatch${record}`, lowerFirst(h.name)];
    out.push({
      name: `${ctx.name}.${h.name}`,
      statements: h.statements,
      emittedAs: (b) => names.includes(b.label),
    });
  }
  for (const wf of ctx.workflows) {
    const of = (event: string) => (b: Body) =>
      b.label.startsWith(lowerFirst(wf.name)) && b.label.includes(event);
    for (const c of wf.creates) {
      out.push(
        c.triggerKind === "event" && c.eventRef
          ? {
              name: `${wf.name} on ${c.eventRef}`,
              statements: c.statements,
              emittedAs: of(c.eventRef),
              started: true,
            }
          : {
              name: `${wf.name}.${c.name ?? "create"}`,
              statements: c.statements,
              emittedAs: (b) => b.label.toLowerCase().includes(wf.name.toLowerCase()),
            },
      );
    }
    for (const o of wf.subscriptions ?? [])
      out.push({
        name: `${wf.name} on ${o.event}`,
        statements: o.statements,
        emittedAs: of(o.event),
        started: true,
      });
  }
  return out;
}

const literalTrue = (e: ExprIR): boolean =>
  e.kind === "literal" && e.lit === "bool" && e.value === "true";

/** How often a guard that `is` one stands in the emitted code of a body. */
const count = (emitted: readonly Guard[][], is: (g: Guard) => boolean): number =>
  Math.max(0, ...emitted.map((guards) => guards.filter((g) => !g.vacuous && is(g)).length));

/** Whether `row` is a member of `org`'s expression that names its own tenant. */
const namesOwnTenant = (org: ExprIR, row: string): boolean =>
  org.kind === "member" &&
  org.member === TENANT_OWNED_TENANT_ID_FIELD &&
  org.receiver.kind === "ref" &&
  org.receiver.name === row;

/** What `calls` owes and does not do.  `model` is the model as the backend emits it. */
export function owedRefusals(calls: NodeCalls, model: LoomModel): string[] {
  const out: string[] = [];
  const live = calls.bodies.filter((b) => calls.reached(b));
  const guardsIn = (is: (b: Body) => boolean): Guard[][] =>
    live.filter(is).map((b) => guardsOf(b, calls));
  const stores = new Set(calls.bodies.map((b) => b.owner));
  const hosts = (ctx: BoundedContextIR): boolean =>
    ctx.aggregates.some((a) => stores.has(`${a.name}Repository`));
  for (const sys of model.systems.flatMap((s) => tenancyViews(s))) {
    const contexts = sys.subdomains.flatMap((sd) => sd.contexts).filter(hosts);
    for (const ctx of contexts) {
      out.push(...baseReads(ctx, guardsIn), ...raises(sys, ctx, guardsIn));
      for (const body of bodiesOf(ctx)) {
        const emitted = guardsIn(body.emittedAs);
        if (emitted.length > 0) out.push(...ofBody(sys, ctx, body, emitted));
      }
    }
    if (
      hostedClosableRegistry(
        sys,
        contexts.map((c) => c.name),
      )
    )
      out.push(...tenantEntries(calls, live, contexts));
  }
  return [...new Set(out)];
}

type GuardsIn = (is: (b: Body) => boolean) => Guard[][];

function baseReads(ctx: BoundedContextIR, guardsIn: GuardsIn): string[] {
  const out: string[] = [];
  for (const base of ctx.aggregates.filter((a) => a.isAbstract)) {
    const gates = readLadderGates(readLadder(base, ctx)).filter(
      (g) => !literalTrue(g.find.requires),
    );
    for (const route of polymorphicReadOperations(base, ctx)) {
      const emitted = guardsIn((b) => b.label === route.id);
      for (const find of new Set(gates.map((g) => g.find.name))) {
        const owed = gates.filter((g) => g.find.name === find).length;
        if (count(emitted, (g) => g.detail === `Forbidden: find ${find}`) < owed)
          out.push(`${route.id}: ${owed} gate(s) of the concretes' ${find}`);
      }
    }
  }
  return out;
}

/** An operation's event for another tenant is checked by its row's own save. */
function raises(sys: SystemIR, ctx: BoundedContextIR, guardsIn: GuardsIn): string[] {
  return ctx.aggregates.flatMap((agg) => {
    if (aggregateCrossOrgEmits(sys, agg).size === 0) return [];
    const saves = guardsIn((b) => b.owner === `${agg.name}Repository` && b.label === "save");
    // It asks about each event the save raises.
    const checked = count(saves, (g) => ts.isForOfStatement(g.at.parent));
    return checked > 0 ? [] : [`${agg.name}: its save raises an event for a tenant unasked`];
  });
}

function ofBody(
  sys: SystemIR,
  ctx: BoundedContextIR,
  body: Stated,
  emitted: readonly Guard[][],
): string[] {
  const out: string[] = [];
  if (body.started) {
    for (const s of body.statements)
      walkWorkflowStmtsDeep(s, (n) => {
        if (n.kind !== "requires" || literalTrue(n.expr)) return;
        if (count(emitted, (g) => g.detail === `Forbidden: ${n.source}`) === 0)
          out.push(`${body.name}: Forbidden: ${n.source}`);
      });
  }
  const rows = new Map<string, number>();
  for (const { org, rows: written } of crossTenantWrites(body.statements, ctx).guarded.values())
    for (const row of written)
      if (!namesOwnTenant(org, row)) rows.set(row, (rows.get(row) ?? 0) + 1);
  for (const [row, writes] of rows) {
    const tenant = `${DOMAIN_NAMES.ts.binding(row)}.${TENANT_OWNED_TENANT_ID_FIELD}`;
    if (count(emitted, (g) => g.when.includes(tenant)) < writes)
      out.push(`${body.name}: writes '${row}' without asking whose it is`);
  }
  const raised = [...crossOrgEmits(sys, body.statements)].map((e) => e.eventName);
  for (const event of new Set(raised)) {
    const owed = raised.filter((e) => e === event).length;
    // It asks something about that very event.
    if (count(emitted, (g) => g.when.includes(JSON.stringify(event))) < owed)
      out.push(`${body.name}: raises ${event} for a tenant without asking`);
  }
  return out;
}

/** Every function a body enters another tenant through refuses a closed one. */
function tenantEntries(
  calls: NodeCalls,
  live: readonly Body[],
  contexts: readonly BoundedContextIR[],
): string[] {
  const out: string[] = [];
  for (const body of contexts.flatMap(bodiesOf)) {
    let enters = false;
    for (const s of body.statements)
      walkWorkflowStmtsDeep(s, (n) => {
        if (n.kind === "with-tenant") enters = true;
      });
    if (!enters) continue;
    const doors = live.filter(body.emittedAs).flatMap((b) =>
      b.calls
        // It hands the block over, to run as a caller in that tenant.
        .filter((c) =>
          c.node.arguments.some((a) => ts.isArrowFunction(a) && a.parameters.length === 1),
        )
        .flatMap((c) => c.targets.flatMap((d) => calls.bodyOf(d) ?? [])),
    );
    const open = doors.filter((d) => guardsOf(d, calls).every((g) => g.vacuous));
    if (doors.length === 0) out.push(`${body.name}: no function takes it into the tenant`);
    for (const d of open) out.push(`${d.file}#${d.label}: enters a tenant that may be closed`);
  }
  return out;
}
