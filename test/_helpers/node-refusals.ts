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
//   hostedAskedRegistry  a tenant that is closed or not there, entered by a block

import ts from "typescript";
import { DOMAIN_NAMES } from "../../src/generator/_symbols/plan.js";
import { hostedAskedRegistry } from "../../src/ir/plan/closed-org.js";
import { workflowStartOperation } from "../../src/ir/plan/command-bus.js";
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
import { loweredFind } from "../../src/ir/types/lowered.js";
import { requestRecordFor } from "../../src/ir/util/handler-contracts.js";
import { tenancyViews } from "../../src/ir/util/tenancy-view.js";
import { walkWorkflowStmtsDeep } from "../../src/ir/util/walk.js";
import { lowerFirst } from "../../src/util/naming.js";
import { camelId } from "../../src/util/openapi-ids.js";
import type { Body, NodeCalls } from "./node-calls.js";
import { type Guard, guardsOf } from "./node-gate-sites.js";

/** One refusal a body owes, and the guard that makes it. */
interface Owed {
  readonly what: string;
  readonly times: number;
  readonly is: (g: Guard) => boolean;
}

/** A body of the model, and the functions that may hold its code. */
interface Stated {
  readonly name: string;
  readonly statements: readonly WorkflowStmtIR[];
  readonly emittedAs: (b: Body) => boolean;
  /** Its `requires` is asked for here; a handler's is asked for with its gates. */
  readonly started?: true;
}

/** A body the plan gives at least one refusal, or takes into another tenant. */
interface Owing {
  readonly name: string;
  readonly emittedAs: (b: Body) => boolean;
  readonly owes: readonly Owed[];
  readonly enters: boolean;
}

/** What the plan asks of an app, and which of its bodies the app's code holds. */
export interface RefusalReach {
  /** Every body that owes something, read from the model alone. */
  readonly planned: readonly string[];
  /** Those an app was found to emit, with the functions that hold each. */
  readonly matched: ReadonlyMap<string, ReadonlySet<string>>;
  readonly findings: readonly string[];
}

function bodiesOf(ctx: BoundedContextIR): Stated[] {
  const out: Stated[] = [];
  for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
    const record = h.params.map((p) => requestRecordFor(p.type, ctx)?.name).find((n) => n);
    const names = [`dispatch${record}`, `page${record}`, lowerFirst(h.name)];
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
              name: `${ctx.name}.${wf.name} on ${c.eventRef}`,
              statements: c.statements,
              emittedAs: of(c.eventRef),
              started: true,
            }
          : {
              name: `${ctx.name}.${wf.name}.${c.name ?? "create"}`,
              statements: c.statements,
              // Its own route is named by the record it catches, a route at
              // another path by the workflow.
              emittedAs: (b) =>
                b.label === camelId(workflowStartOperation(wf)) ||
                b.label.toLowerCase().includes(wf.name.toLowerCase()),
            },
      );
    }
    for (const o of wf.subscriptions ?? [])
      out.push({
        name: `${ctx.name}.${wf.name} on ${o.event}`,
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
const namesOwnTenant = (org: ExprIR, row: string, tenantField: string): boolean =>
  org.kind === "member" &&
  org.member === tenantField &&
  org.receiver.kind === "ref" &&
  org.receiver.name === row;

/** What the apps of one emission owe and do not do.  `model` is the model as the
 *  backend emits it.  A body that owes a refusal and is not found is a finding:
 *  it is looked up by the name it is emitted under, and a name can change. */
export function owedRefusals(apps: readonly NodeCalls[], model: LoomModel): RefusalReach {
  const findings = new Set<string>();
  const planned = new Set<string>();
  const matched = new Map<string, Set<string>>();
  const lost = (o: Owing): string =>
    `${o.name}: owes ${o.owes.length + (o.enters ? 1 : 0)} refusal(s), not found in the emitted code`;
  for (const sys of model.systems.flatMap((s) => tenancyViews(s))) {
    const all = sys.subdomains.flatMap((sd) => sd.contexts);
    for (const o of owingIn(sys, all)) planned.add(o.name);
    for (const calls of apps) {
      const live = calls.bodies.filter((b) => calls.reached(b));
      const stores = new Set(calls.bodies.map((b) => b.owner));
      // A context without an aggregate has no store to know it by: its bodies are.
      const hosted = all.filter((c) =>
        c.aggregates.length > 0
          ? c.aggregates.some((a) => stores.has(`${a.name}Repository`))
          : bodiesOf(c).some((body) => live.some(body.emittedAs)),
      );
      for (const o of owingIn(sys, hosted)) {
        const bodies = live.filter(o.emittedAs);
        if (bodies.length === 0) {
          findings.add(lost(o));
          continue;
        }
        matched.set(
          o.name,
          new Set([...(matched.get(o.name) ?? []), ...bodies.map((b) => b.label)]),
        );
        const guards = bodies.map((b) => guardsOf(b, calls));
        for (const owed of o.owes)
          if (count(guards, owed.is) < owed.times) findings.add(`${o.name}: ${owed.what}`);
        if (o.enters) for (const f of openDoors(calls, o.name, bodies)) findings.add(f);
      }
    }
    // No app was seen to host it.
    for (const o of owingIn(sys, all)) if (!matched.has(o.name)) findings.add(lost(o));
  }
  return { planned: [...planned], matched, findings: [...findings] };
}

/** The bodies of the contexts one app hosts that owe something. */
function owingIn(sys: SystemIR, hosted: readonly BoundedContextIR[]): Owing[] {
  const names = hosted.map((c) => c.name);
  const asked = hostedAskedRegistry(sys, names) !== undefined;
  return hosted
    .flatMap((ctx) => [
      ...baseReads(ctx),
      ...raises(sys, ctx),
      ...bodiesOf(ctx).map((body) => ({
        name: body.name,
        emittedAs: body.emittedAs,
        owes: owesOf(sys, ctx, body),
        enters: asked && entersTenant(body),
      })),
    ])
    .filter((o) => o.owes.length > 0 || o.enters);
}

function baseReads(ctx: BoundedContextIR): Owing[] {
  return ctx.aggregates
    .filter((a) => a.isAbstract)
    .flatMap((base) => {
      const gates = readLadderGates(readLadder(base, ctx)).filter((g) => {
        const gate = loweredFind(g.find).requires;
        return !gate || !literalTrue(gate);
      });
      const owes = [...new Set(gates.map((g) => g.find.name))].map((find): Owed => {
        const times = gates.filter((g) => g.find.name === find).length;
        return {
          what: `${times} gate(s) of the concretes' ${find}`,
          times,
          is: (g) => g.detail === `Forbidden: find ${find}`,
        };
      });
      return polymorphicReadOperations(base, ctx).map((route) => ({
        name: `${ctx.name}.${route.id}`,
        // The base's query module answers it: its rows, a page of them, or one by its id.
        emittedAs: (b: Body) =>
          b.file.endsWith(`/${lowerFirst(base.name)}.query.ts`) &&
          b.label === (route.path.endsWith("}") ? `read${base.name}` : `read${base.name}Page`),
        owes,
        enters: false,
      }));
    });
}

/** An operation's event for another tenant is checked by its row's own save. */
function raises(sys: SystemIR, ctx: BoundedContextIR): Owing[] {
  return ctx.aggregates
    .filter((agg) => aggregateCrossOrgEmits(sys, agg).size > 0)
    .map((agg) => ({
      name: `${ctx.name}.${agg.name}.save`,
      emittedAs: (b) => b.owner === `${agg.name}Repository` && b.label === "#write",
      owes: [
        {
          what: "raises an event for a tenant unasked",
          times: 1,
          // It asks about each event the save raises.
          is: (g) => ts.isForOfStatement(g.at.parent),
        },
      ],
      enters: false,
    }));
}

function owesOf(sys: SystemIR, ctx: BoundedContextIR, body: Stated): Owed[] {
  const out: Owed[] = [];
  if (body.started) {
    for (const s of body.statements)
      walkWorkflowStmtsDeep(s, (n) => {
        if (n.kind !== "requires" || literalTrue(n.expr)) return;
        const detail = `Forbidden: ${n.source}`;
        out.push({ what: detail, times: 1, is: (g) => g.detail === detail });
      });
  }
  const rows = new Map<string, number>();
  const tenantFields = new Map<string, string>();
  for (const { org, rows: written, tenantField } of crossTenantWrites(
    body.statements,
    ctx,
  ).guarded.values())
    for (const { name: row } of written) {
      tenantFields.set(row, tenantField);
      if (!namesOwnTenant(org, row, tenantField)) rows.set(row, (rows.get(row) ?? 0) + 1);
    }
  for (const [row, times] of rows) {
    const tenant = `${DOMAIN_NAMES.ts.binding(row)}.${tenantFields.get(row)}`;
    out.push({
      what: `writes '${row}' without asking whose it is`,
      times,
      is: (g) => g.when.includes(tenant),
    });
  }
  const raised = [...crossOrgEmits(sys, body.statements)].map((e) => e.eventName);
  for (const event of new Set(raised))
    out.push({
      what: `raises ${event} for a tenant without asking`,
      times: raised.filter((e) => e === event).length,
      // It asks something about that very event.
      is: (g) => g.when.includes(JSON.stringify(event)),
    });
  return out;
}

function entersTenant(body: Stated): boolean {
  let enters = false;
  for (const s of body.statements)
    walkWorkflowStmtsDeep(s, (n) => {
      if (n.kind === "with-tenant") enters = true;
    });
  return enters;
}

const BRIDGE = "platform/ambient-work.ts";

/** What a `with currentTenant` block is handed to.  `with currentUser` has its own door
 *  and stays in the tenant.  A body with no door named here is a finding. */
const TENANT_DOORS: ReadonlySet<string> = new Set(["runInOrg", "inTenant"]);

/** Every function a body enters another tenant through refuses one that is closed or
 *  not there. */
function openDoors(calls: NodeCalls, name: string, bodies: readonly Body[]): string[] {
  const doors = bodies.flatMap((b) =>
    b.calls
      // It hands the block over, to run as a caller in that tenant.
      .filter((c) =>
        c.node.arguments.some((a) => ts.isArrowFunction(a) && a.parameters.length === 1),
      )
      .flatMap((c) => c.targets.flatMap((d) => calls.bodyOf(d) ?? []))
      .filter((d) => TENANT_DOORS.has(d.label)),
  );
  if (doors.length === 0) return [`${name}: no function takes it into the tenant`];
  const refuses = (d: Body): boolean => guardsOf(d, calls).some((g) => !g.vacuous);
  // The bridge hands the block on to the function that opens the frame.
  const through = (d: Body): readonly Body[] =>
    d.file === BRIDGE
      ? d.calls.flatMap((c) => c.targets.flatMap((t) => calls.bodyOf(t) ?? []))
      : [];
  return doors
    .filter((d) => !refuses(d) && !through(d).some(refuses))
    .map((d) => `${d.file}#${d.label}: enters a tenant that may be closed or not there`);
}
