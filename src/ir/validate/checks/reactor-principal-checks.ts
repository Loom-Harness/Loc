// -------------------------------------------------------------------------
// Reactor principal checks (ruling D1, `docs/decisions.md`
// D-REACTOR-SYSTEM-PRINCIPAL).
//
// An event reactor — a workflow's event-triggered `create(e) by …` starter or
// an `on(e)` subscription — has no request principal.  It runs as the SYSTEM
// principal: `currentUser.isSystem` is true, every claim is absent, and the
// tenant is the triggering event's.  A gate admits it only through `isSystem`
// (`systemAdmits`), so three things become statically knowable, and all are
// reported here:
//
//   1. `loom.reactor-gate-unsatisfiable` (warning) — a reactor reaches a
//      `requires` gate (its own, the hoisted gate of an operation it calls, or a
//      gate the handler of a command it sends runs)
//      that reads `currentUser` and that no data lets the system principal
//      pass, so the reactor 403s at runtime on every event.  The fix is a
//      disjunct:
//      `requires currentUser.isSystem or …`.  On the membership entry's
//      erase-everywhere workflow it is the error
//      `loom.tenant-membership-erase-gate`: the job would leave the person's
//      rows in place, and nobody would hear of it.
//
//      A gate of a sent command is an error, in this context or another: the
//      send can never succeed.  So is the read gate of another context that a
//      sent command's save asks before it stores a reference to a row there
//      (`foreignReferences`): the save refuses the reference, though the row
//      exists.  The save of an event-sourced aggregate does not ask it of a
//      reaction (`state-ref-admission.ts`), so there it is no error.
//
//   2. `loom.reactor-cause-claim` (warning) — a command sent under
//      `with currentUser = cause` has a gate that reads a claim the stored copy
//      of the caller leaves out, so it refuses on every delivery.
//
//   3. `loom.timer-tenant-read` (error) — a reactor on a TIMER tick reads a
//      `tenantOwned` aggregate without opting out of the tenant filter.  A
//      tick has no tenant, so the read's tenant filter matches nothing; the
//      read must say it is deliberately cross-tenant (`ignoring tenantOwned`
//      on the read), or sit inside a `with currentTenant = …`
//      block.
//
//   3. `loom.seed-gate-unsatisfiable` (error) — a first-boot `seed` row runs as
//      the same principal and goes through a `create` whose gate can never admit
//      it, so the app could not start.  A `raw` row bypasses the `create`.
//
//   4. `loom.observe-gate-unsatisfiable` (error) — a row an observer appends is
//      created by the same principal, so a gate that can never admit it would
//      refuse every write, or every read, the observer follows.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import {
  membershipEraseInTenantWorkflow,
  membershipEraseWorkflow,
} from "../../../util/principal.js";
import {
  isLivePlatform,
  liveHostedContexts,
  withReadsBeforeWrites,
} from "../../enrich/builtin-hosting.js";
import { type GateAtCall, gatesAtCalls } from "../../plan/called-operations.js";
import { bodyGatePlan, callGates, createLadder, ladderGates } from "../../plan/gate-ladder.js";
import { observerAppendTargets } from "../../plan/observers.js";
import { claimOutsideCopy } from "../../plan/principal-copy.js";
import { declaredReadObservers, readObserverAppendTargets } from "../../plan/read-observers.js";
import {
  type ForeignReference,
  foreignReferences,
  referencePath,
  unprobedInStream,
  writtenReferences,
} from "../../plan/ref-scope.js";
import { sentBody } from "../../plan/route-handler.js";
import { workflowBodyReads } from "../../plan/tenant-scope.js";
import {
  type AggregateIR,
  type BoundedContextIR,
  type DeclaredSystemIR,
  type ExprIR,
  exprUsesCurrentUser,
  type OperationIR,
  type PolicyReadGateIR,
  type SystemIR,
  type WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { operationGates, type RequiresStmtIR } from "../../util/op-gates.js";
import { readGateLine } from "../../util/policy-lines.js";
import { systemRefuses } from "../../util/row-scope.js";
import { walkStmtsRunAsDeep } from "../../util/run-as.js";
import { reactorBodies } from "../../util/system-principal.js";
import { hasTenantOwned, hasTenantRegistry } from "../../util/tenant-stance.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** A gate the system principal can never satisfy: it reads the principal, and
 *  no data admits a caller whose claims are absent (`systemRefuses`). */
function gateExcludesSystem(e: ExprIR): boolean {
  return exprUsesCurrentUser(e) && systemRefuses(e);
}

/** The gate of `agg`'s `create` that never admits the system principal, if any.  An
 *  event-sourced aggregate's `create` is its first. */
function createRefusingSystem(agg: AggregateIR): RequiresStmtIR | undefined {
  const create = createOf(agg);
  if (!create) return undefined;
  return [
    ...ladderGates(createLadder(create), "requires"),
    ...gatesAtCalls(agg, create).flatMap((c) => (c.certain ? [c.gate] : [])),
  ].find((g) => gateExcludesSystem(g.expr));
}

const createOf = (agg: AggregateIR | undefined): OperationIR | undefined =>
  canonicalCreate(agg) ?? (agg?.persistedAs === "eventLog" ? agg.creates?.[0] : undefined);

/** The gates judged at the calls inside the operation or `create` that `s` runs. */
export function gatesInside(s: WorkflowStmtIR, ctx: BoundedContextIR): GateAtCall[] {
  if (s.kind !== "op-call" && s.kind !== "factory-let") return [];
  const agg = ctx.aggregates.find((a) => a.name === s.aggName);
  const body = s.kind === "op-call" ? agg?.operations.find((o) => o.name === s.op) : createOf(agg);
  return agg && body ? gatesAtCalls(agg, body) : [];
}

/** `Order.close()`, `Order.create()`: the act of `s` on an aggregate. */
const actName = (s: WorkflowStmtIR): string =>
  s.kind === "op-call" ? `${s.aggName}.${s.op}()` : "aggName" in s ? `${s.aggName}.create()` : "";

/** A hint for each call inside an act of `statements` that may happen and whose gate `refuses`
 *  the principal the act runs as. */
export function hintRefusedInside(
  statements: readonly WorkflowStmtIR[],
  ctx: BoundedContextIR,
  as: Runner,
  seen: Set<string>,
  diags: LoomDiagnostic[],
): void {
  for (const s of statements)
    hintRefused(gatesInside(s, ctx), actName(s), as, seen, diags, {
      source: `${ctx.name}/${as.entry}`,
      origin: s.origin ?? ctx.origin,
    });
}

/** Who runs an act, and what refuses them. */
interface Runner {
  entry: string;
  principal: string;
  refuses: (gate: ExprIR) => boolean;
}

function hintRefused(
  gates: readonly GateAtCall[],
  act: string,
  as: Runner,
  seen: Set<string>,
  diags: LoomDiagnostic[],
  at: Pick<LoomDiagnostic, "source" | "origin">,
): void {
  for (const { gate, of, certain } of gates) {
    const key = `inside/${as.principal}/${act}/${of}`;
    if (certain || seen.has(key) || !as.refuses(gate.expr)) continue;
    seen.add(key);
    diags.push({
      severity: "warning",
      code: "loom.called-operation-gate-refuses",
      message: diagMessage("loom.called-operation-gate-refuses", {
        entry: as.entry,
        act,
        called: of,
        gate: gateAsWritten(gate.source),
        principal: as.principal,
      }),
      ...at,
    });
  }
}

const certainInside = (s: WorkflowStmtIR, ctx: BoundedContextIR): RequiresStmtIR[] =>
  gatesInside(s, ctx).flatMap((c) => (c.certain ? [c.gate] : []));

/** Visit every statement of a reactor body, at any depth. */
function eachStmt(statements: readonly WorkflowStmtIR[], visit: (s: WorkflowStmtIR) => void) {
  for (const top of statements) walkWorkflowStmtsDeep(top, visit);
}

/** The statements that run inside a `with currentUser = …` block: their caller
 *  is that user, not the system principal.  `only` keeps one kind of user. */
function sentAsUser(
  statements: readonly WorkflowStmtIR[],
  only?: "cause",
): ReadonlySet<WorkflowStmtIR> {
  const inside = new Set<WorkflowStmtIR>();
  eachStmt(statements, (s) => {
    if (s.kind === "with-user" && (only === undefined || s.principal.kind === only))
      eachStmt(s.body, (b) => inside.add(b));
  });
  return inside;
}

/** The predicate `ctx`'s `policy { read X requires … }` line writes for
 *  `aggregate`, as its author wrote it. */
function readGateSource(
  ctx: BoundedContextIR | undefined,
  aggregate: string | undefined,
): string | undefined {
  const line = ctx && readGateLine(ctx, aggregate)?.source;
  return line?.replace(/^.*?\brequires\s+/s, "");
}

/** `source` with each role and permission of a caller test as its author writes it: a bare
 *  name.  A gate's stored source holds the string the server compares. */
export function gateAsWritten(source: string): string {
  return source
    .replace(/(\bcurrentUser\.role\s*[!=]=\s*)"(\w+)"/g, "$1$2")
    .replace(/"(\w+)"(\s*[!=]=\s*currentUser\.role\b)/g, "$1$2")
    .replace(
      /(\bcurrentUser\.(?:roles|permissions)\.contains\(\s*)"(?:\w+\.)?(\w+)"(\s*\))/g,
      "$1$2$3",
    );
}

/** A gate a sent command's handler runs. */
export type SentGate = RequiresStmtIR & {
  /** The `policy { read X requires … }` line that writes it, on a row the handler loads. */
  readRule?: PolicyReadGateIR;
};

/** `gate` with the predicate its `policy { read X requires … }` line writes as
 *  its source when it is the read gate of `readOf`; a read gate's own source is
 *  the refusal's label (`find byId`). */
function asWritten(
  gate: RequiresStmtIR,
  readOf: string | undefined,
  ctx: BoundedContextIR,
): SentGate {
  const source = readGateSource(ctx, readOf);
  const readRule = readGateLine(ctx, readOf);
  return source && readRule ? { ...gate, source, readRule } : gate;
}

/** The gates a record of `ctx` runs as its sender: its handler's own
 *  `requires`, the read gate of each row it loads, and those of the operations,
 *  creates and removes it calls. */
export function sentGates(record: string, ctx: BoundedContextIR): SentGate[] {
  const sent = sentBody(ctx, record);
  if (!sent) return [];
  const { entry, statements } = sent;
  const asUser = sentAsUser(statements);
  const plan = bodyGatePlan(statements, ctx, "request", entry);
  const gates: SentGate[] = [];
  eachStmt(statements, (s) => {
    if (asUser.has(s)) return;
    if (s.kind === "requires") gates.push(asWritten(s, s.readGateOf, ctx));
    if ("aggName" in s) {
      for (const g of plan.beforeRead(s)) gates.push(asWritten(g, s.aggName, ctx));
    }
    gates.push(...callGates(s, ctx, "request"), ...certainInside(s, ctx));
  });
  return gates;
}

/** Who a save runs as: the system principal of a reaction, or a user, which a service
 *  principal is too. */
export type SavesAs = "reaction" | "user";

/** What a reactor reaches in other contexts, resolved for a live host. */
export interface ReactorReach {
  /** Another context of the system, as its host reads it (its read gates run
   *  ahead of a sent handler's loads on a live one). */
  contextOf(name: string): BoundedContextIR | undefined;
  /** The references of an aggregate of the reactor's context that a save checks
   *  with the other context's by-id read, each with that read's gate.  Empty on
   *  a frozen host, which checks none.  The save of a stream asks a reaction no read
   *  gate, so what it checks itself is left out for one (`unprobedInStream`). */
  gatedReferences(
    agg: AggregateIR,
    ctx: BoundedContextIR,
    as: SavesAs,
  ): readonly ForeignReference[];
}

/** {@link ReactorReach} over the whole system `sys`. */
export function reactorReach(sys: DeclaredSystemIR | undefined): ReactorReach {
  if (!sys) return { contextOf: () => undefined, gatedReferences: () => [] };
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  const live = liveHostedContexts(sys);
  const contextOf = (name: string): BoundedContextIR | undefined => {
    const c = contexts.find((x) => x.name === name);
    return c && withReadsBeforeWrites(c, live.has(name));
  };
  return {
    contextOf,
    gatedReferences: (agg, ctx, as) =>
      sys.deployables
        .filter((dep) => isLivePlatform(dep.platform) && dep.contextNames.includes(ctx.name))
        .flatMap((dep) => {
          const refs = foreignReferences(agg, ctx, contexts, { sys, dep });
          return as === "reaction"
            ? unprobedInStream(refs, agg, ctx, contexts, { sys, dep })
            : refs;
        })
        .filter((r) => {
          const target = contextOf(r.context)?.aggregates.find((a) => a.name === r.target);
          // A reference to the tenancy registry names a tenant: the save asks no
          // read gate for it.
          return (
            r.gate !== undefined &&
            (r.reach === "checked" || r.reach === "port") &&
            target !== undefined &&
            !hasTenantRegistry(target)
          );
        }),
  };
}

/** A reference a save checks with a by-id read that never admits its writer. */
export interface RefusedReference {
  /** `Aggregate.field`. */
  field: string;
  /** `Context.Aggregate`. */
  target: string;
  /** The read gate's predicate, as its author wrote it. */
  gate: string;
}

/** The references `s`, a call of `saver`, saves whose read gate `refuses` the
 *  principal it runs as. */
export function refusedReferences(
  s: WorkflowStmtIR,
  saver: BoundedContextIR,
  reach: ReactorReach,
  as: SavesAs,
  refuses: (gate: ExprIR) => boolean,
): RefusedReference[] {
  if (s.kind !== "factory-let" && s.kind !== "op-call") return [];
  const agg = saver.aggregates.find((a) => a.name === s.aggName);
  if (!agg) return [];
  return writtenReferences(s, agg, reach.gatedReferences(agg, saver, as))
    .filter((r) => r.gate !== undefined && refuses(r.gate))
    .map((r) => ({
      field: `${agg.name}.${referencePath(r)}`,
      target: `${r.context}.${r.target}`,
      gate: readGateSource(reach.contextOf(r.context), r.target) ?? `read ${r.target}`,
    }));
}

/** The statements the handler of `record` runs as its sender. */
export function sentStatements(record: string, ctx: BoundedContextIR): WorkflowStmtIR[] {
  const statements = sentBody(ctx, record)?.statements ?? [];
  const asUser = sentAsUser(statements);
  const own: WorkflowStmtIR[] = [];
  eachStmt(statements, (s) => {
    if (!asUser.has(s)) own.push(s);
  });
  return own;
}

export function validateSeedGates(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const seen = new Set<string>();
  for (const seed of ctx.seeds ?? []) {
    if (seed.path === "raw") continue;
    for (const { aggregate } of seed.rows) {
      const key = `${seed.dataset}/${aggregate}`;
      const agg = ctx.aggregates.find((a) => a.name === aggregate);
      if (!agg || seen.has(key)) continue;
      seen.add(key);
      const at = { source: `${ctx.name}/seed ${seed.dataset}`, origin: ctx.origin };
      const refused = createRefusingSystem(agg);
      if (!refused) {
        const create = createOf(agg);
        const as = {
          entry: `seed ${seed.dataset}`,
          principal: "the system principal",
          refuses: gateExcludesSystem,
        };
        if (create)
          hintRefused(gatesAtCalls(agg, create), `${aggregate}.create()`, as, seen, diags, at);
        continue;
      }
      diags.push({
        severity: "error",
        code: "loom.seed-gate-unsatisfiable",
        message: diagMessage("loom.seed-gate-unsatisfiable", {
          dataset: seed.dataset,
          aggregate,
          gate: gateAsWritten(refused.source),
        }),
        ...at,
      });
    }
  }
}

export function validateObserverGates(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const observing = [
    ...ctx.aggregates.map((agg) => ({
      where: agg.name,
      origin: agg.origin,
      targets: observerAppendTargets(agg),
    })),
    ...declaredReadObservers(ctx).map(({ observer, aggregate }) => ({
      where: aggregate?.name ?? ctx.name,
      origin: observer.origin ?? aggregate?.origin ?? ctx.origin,
      targets: readObserverAppendTargets(observer),
    })),
  ];
  const seen = new Set<string>();
  for (const { where, origin, targets } of observing) {
    for (const name of targets) {
      const target = ctx.aggregates.find((a) => a.name === name);
      const refused = target && createRefusingSystem(target);
      if (!refused || seen.has(`${where}/${name}`)) continue;
      seen.add(`${where}/${name}`);
      diags.push({
        severity: "error",
        code: "loom.observe-gate-unsatisfiable",
        message: diagMessage("loom.observe-gate-unsatisfiable", {
          aggregate: where,
          target: name,
          gate: gateAsWritten(refused.source),
        }),
        source: `${ctx.name}/${where}`,
        origin,
      });
    }
  }
}

/** `membership` is the system's membership aggregate, by name. */
export function validateReactorGates(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  sys: SystemIR | undefined,
  reach: ReactorReach,
  membership?: string,
): void {
  for (const wf of ctx.workflows ?? []) {
    for (const body of reactorBodies(wf)) {
      const reported = new Set<string>();
      const report = (
        where: string,
        source: string,
        sent = false,
        reference?: { field: string; target: string },
        read?: { command: string; rule: PolicyReadGateIR },
      ): void => {
        const gate = gateAsWritten(source);
        if (reported.has(where)) return;
        reported.add(where);
        if (
          membership &&
          (wf.name === membershipEraseWorkflow(membership) ||
            wf.name === membershipEraseInTenantWorkflow(membership))
        ) {
          diags.push({
            severity: "error",
            code: "loom.tenant-membership-erase-gate",
            message: diagMessage("loom.tenant-membership-erase-gate", {
              workflow: wf.name,
              member: membership,
              where,
              gate,
            }),
            source: `${ctx.name}/${wf.name}`,
          });
          return;
        }
        if (read) {
          diags.push({
            severity: "error",
            code: "loom.reactor-gate-unsatisfiable",
            message: diagMessage("loom.reactor-gate-unsatisfiable#read-rule", {
              reactor: body.label,
              event: body.event,
              command: read.command,
              aggregate: read.rule.aggregate,
              gate,
            }),
            source: `${ctx.name}/${wf.name}`,
            // The rule is what the author changes, so the message stands at its line.
            origin: read.rule.origin,
          });
          return;
        }
        diags.push({
          severity: sent ? "error" : "warning",
          code: "loom.reactor-gate-unsatisfiable",
          message: reference
            ? diagMessage("loom.reactor-gate-unsatisfiable#reference", {
                reactor: body.label,
                event: body.event,
                field: reference.field,
                target: reference.target,
                gate,
              })
            : diagMessage("loom.reactor-gate-unsatisfiable", {
                reactor: body.label,
                event: body.event,
                where,
                gate,
              }),
          source: `${ctx.name}/${wf.name}`,
        });
      };
      const asSystem = {
        entry: wf.name,
        principal: "the system principal",
        refuses: gateExcludesSystem,
      };
      const asUser = sentAsUser(body.statements);
      const asCause = sentAsUser(body.statements, "cause");
      /** The references `s` saves, as the system principal, that another
       *  context's read gate refuses. */
      const reportReferences = (s: WorkflowStmtIR, saver: BoundedContextIR): void => {
        for (const { field, target, gate } of refusedReferences(
          s,
          saver,
          reach,
          "reaction",
          gateExcludesSystem,
        )) {
          report(`the save of '${field}', which reads '${target}',`, gate, true, { field, target });
        }
      };
      walkStmtsRunAsDeep(body.statements, (s, service) => {
        // A gate or a saved reference in a block that runs as a service principal is
        // judged for that one (`loom.service-gate-unsatisfiable`).
        if (service !== undefined) return;
        if (!asUser.has(s)) reportReferences(s, ctx);
        if (s.kind === "requires") {
          if (gateExcludesSystem(s.expr)) report(`its own \`requires\``, s.source);
          return;
        }
        if (s.kind === "repo-delete") {
          for (const g of callGates(s, ctx, "in-process")) {
            if (gateExcludesSystem(g.expr)) report(`remove of ${s.aggName}`, g.source);
          }
          return;
        }
        if (s.kind === "send") {
          const target = s.context === ctx.name ? ctx : reach.contextOf(s.context);
          if (!asUser.has(s) && target) {
            for (const gate of sentGates(s.record, target)) {
              if (!gateExcludesSystem(gate.expr)) continue;
              const command = `${target === ctx ? "" : `${target.name}.`}${s.record}`;
              report(
                gate.readRule
                  ? `the read of '${gate.readRule.aggregate}' by the command '${command}'`
                  : `the command '${command}'`,
                gate.source,
                true,
                undefined,
                gate.readRule && { command, rule: gate.readRule },
              );
            }
            for (const b of sentStatements(s.record, target)) reportReferences(b, target);
            hintRefusedInside(sentStatements(s.record, target), target, asSystem, reported, diags);
          }
          if (asCause.has(s) && s.context === ctx.name) {
            for (const gate of sentGates(s.record, ctx)) {
              const claim = sys && claimOutsideCopy(gate.expr, sys);
              if (claim === undefined || reported.has(claim)) continue;
              reported.add(claim);
              diags.push({
                severity: "warning",
                code: "loom.reactor-cause-claim",
                message: diagMessage("loom.reactor-cause-claim", {
                  record: s.record,
                  gate: gateAsWritten(gate.source),
                  claim,
                }),
                source: `${ctx.name}/${wf.name}`,
              });
            }
          }
          return;
        }
        hintRefusedInside([s], ctx, asSystem, reported, diags);
        for (const g of certainInside(s, ctx)) {
          if (gateExcludesSystem(g.expr)) report(`what ${actName(s)} calls`, g.source);
        }
        if (s.kind !== "op-call") return;
        const op = ctx.aggregates
          .find((a) => a.name === s.aggName)
          ?.operations.find((o) => o.name === s.op);
        for (const g of op ? operationGates(op) : []) {
          if (gateExcludesSystem(g.expr)) report(`${s.aggName}.${s.op}()`, g.source);
        }
      });
    }
  }
}

export function validateTimerTenantReads(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const timers = sys.timerSources ?? [];
  if (timers.length === 0 || !sys.tenancy) return;
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) {
      const ticks = new Map(
        timers.filter((t) => t.context === ctx.name).map((t) => [t.event, t.name] as const),
      );
      if (ticks.size === 0) continue;
      for (const wf of ctx.workflows ?? []) {
        for (const body of reactorBodies(wf)) {
          const timer = body.eventContext === undefined ? ticks.get(body.event) : undefined;
          if (!timer) continue;
          for (const read of workflowBodyReads(body.statements, ctx)) {
            if (read.scoped || read.ignoresTenant) continue;
            const agg = ctx.aggregates.find((a) => a.name === read.aggName);
            if (!agg || !hasTenantOwned(agg)) continue;
            diags.push({
              severity: "error",
              code: "loom.timer-tenant-read",
              message: diagMessage("loom.timer-tenant-read", {
                reactor: body.label,
                timer,
                agg: agg.name,
                read: read.label,
              }),
              source: `${ctx.name}/${wf.name}`,
            });
          }
        }
      }
    }
  }
}
