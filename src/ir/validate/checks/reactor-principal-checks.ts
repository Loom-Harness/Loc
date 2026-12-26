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
//      `requires currentUser.isSystem || …`.  On the membership entry's
//      erase-everywhere workflow it is the error
//      `loom.tenant-membership-erase-gate`: the job would leave the person's
//      rows in place, and nobody would hear of it.
//
//      A gate of a sent command is an error, in this context or another: the
//      send can never succeed.  So is the read gate of another context that a
//      sent command's save asks before it stores a reference to a row there
//      (`foreignReferences`): the save refuses the reference, though the row
//      exists.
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
import { membershipEraseWorkflow } from "../../../util/principal.js";
import {
  isLivePlatform,
  liveHostedContexts,
  withReadsBeforeWrites,
} from "../../enrich/builtin-hosting.js";
import { bodyGatePlan, callGates, createLadder, ladderGates } from "../../plan/gate-ladder.js";
import { observerAppendTargets } from "../../plan/observers.js";
import { claimOutsideCopy } from "../../plan/principal-copy.js";
import { declaredReadObservers, readObserverAppendTargets } from "../../plan/read-observers.js";
import { type ForeignReference, foreignReferences } from "../../plan/ref-scope.js";
import { sentBody } from "../../plan/route-handler.js";
import { workflowBodyReads } from "../../plan/tenant-scope.js";
import {
  type AggregateIR,
  type BoundedContextIR,
  type DeclaredSystemIR,
  type ExprIR,
  exprUsesCurrentUser,
  type StmtIR,
  type SystemIR,
  type WorkflowStmtIR,
} from "../../types/loom-ir.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { operationGates, type RequiresStmtIR } from "../../util/op-gates.js";
import { systemRefuses } from "../../util/row-scope.js";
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
  const create =
    canonicalCreate(agg) ?? (agg.persistedAs === "eventLog" ? agg.creates?.[0] : undefined);
  return ladderGates(createLadder(create), "requires").find((g) => gateExcludesSystem(g.expr));
}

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
  const line = ctx?.policyReadGates.find((g) => g.aggregate === aggregate)?.source;
  return line?.replace(/^.*?\brequires\s+/s, "");
}

/** `gate` with the predicate its `policy { read X requires … }` line writes as
 *  its source when it is the read gate of `readOf`; a read gate's own source is
 *  the refusal's label (`find byId`). */
function asWritten(
  gate: RequiresStmtIR,
  readOf: string | undefined,
  ctx: BoundedContextIR,
): RequiresStmtIR {
  const source = readGateSource(ctx, readOf);
  return source ? { ...gate, source } : gate;
}

/** The gates a record of `ctx` runs as its sender: its handler's own
 *  `requires`, the read gate of each row it loads, and those of the operations,
 *  creates and removes it calls. */
function sentGates(record: string, ctx: BoundedContextIR): RequiresStmtIR[] {
  const sent = sentBody(ctx, record);
  if (!sent) return [];
  const { entry, statements } = sent;
  const asUser = sentAsUser(statements);
  const plan = bodyGatePlan(statements, ctx, "request", entry);
  const gates: RequiresStmtIR[] = [];
  eachStmt(statements, (s) => {
    if (asUser.has(s)) return;
    if (s.kind === "requires") gates.push(asWritten(s, s.readGateOf, ctx));
    if ("aggName" in s) {
      for (const g of plan.beforeRead(s)) gates.push(asWritten(g, s.aggName, ctx));
    }
    gates.push(...callGates(s, ctx, "request"));
  });
  return gates;
}

/** What a reactor reaches in other contexts, resolved for a live host. */
export interface ReactorReach {
  /** Another context of the system, as its host reads it (its read gates run
   *  ahead of a sent handler's loads on a live one). */
  contextOf(name: string): BoundedContextIR | undefined;
  /** The references of an aggregate of the reactor's context that a save checks
   *  with the other context's by-id read, each with that read's gate.  Empty on
   *  a frozen host, which checks none. */
  gatedReferences(agg: AggregateIR, ctx: BoundedContextIR): readonly ForeignReference[];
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
    gatedReferences: (agg, ctx) =>
      sys.deployables
        .filter((dep) => isLivePlatform(dep.platform) && dep.contextNames.includes(ctx.name))
        .flatMap((dep) => foreignReferences(agg, ctx, contexts, { sys, dep }))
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

/** Whether a supplied value is certainly there: a value that can be absent
 *  leaves an optional reference empty, and an empty one is not checked. */
function certainlyPresent(value: ExprIR): boolean {
  if (value.kind === "literal") return value.lit !== "null";
  if (value.kind === "member") return value.memberType.kind !== "optional";
  if (value.kind === "ref") return value.type?.kind !== "optional";
  return true;
}

/** The references of `agg` that `s` writes with a value: a create's fields, or
 *  the fields an operation it calls assigns.  Root fields only, and not a list,
 *  which may be empty. */
function writtenReferences(
  s: WorkflowStmtIR,
  agg: AggregateIR,
  refs: readonly ForeignReference[],
): ForeignReference[] {
  const values = new Map<string, ExprIR>();
  const assigned = (body: readonly StmtIR[]): void => {
    for (const st of body) {
      if (st.kind === "assign" && st.target.segments.length === 1)
        values.set(st.target.segments[0]!, st.value);
    }
  };
  if (s.kind === "factory-let") {
    assigned(canonicalCreate(agg)?.statements ?? []);
    for (const f of s.fields) values.set(f.name, f.value);
  } else if (s.kind === "op-call") {
    assigned(agg.operations.find((o) => o.name === s.op)?.statements ?? []);
  }
  return refs.filter((r) => {
    const value = values.get(r.field);
    if (value === undefined || r.via.length > 0 || r.collection) return false;
    return !r.optional || certainlyPresent(value);
  });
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
      const refused = createRefusingSystem(agg);
      if (!refused) continue;
      diags.push({
        severity: "error",
        code: "loom.seed-gate-unsatisfiable",
        message: diagMessage("loom.seed-gate-unsatisfiable", {
          dataset: seed.dataset,
          aggregate,
          gate: refused.source,
        }),
        source: `${ctx.name}/seed ${seed.dataset}`,
        origin: ctx.origin,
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
          gate: refused.source,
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
      ): void => {
        if (reported.has(where)) return;
        reported.add(where);
        if (membership && wf.name === membershipEraseWorkflow(membership)) {
          diags.push({
            severity: "error",
            code: "loom.tenant-membership-erase-gate",
            message: diagMessage("loom.tenant-membership-erase-gate", {
              workflow: wf.name,
              member: membership,
              where,
              gate: source,
            }),
            source: `${ctx.name}/${wf.name}`,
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
                ...reference,
                gate: source,
              })
            : diagMessage("loom.reactor-gate-unsatisfiable", {
                reactor: body.label,
                event: body.event,
                where,
                gate: source,
              }),
          source: `${ctx.name}/${wf.name}`,
        });
      };
      const asUser = sentAsUser(body.statements);
      const asCause = sentAsUser(body.statements, "cause");
      /** The references `s` saves, as the system principal, that another
       *  context's read gate refuses. */
      const reportReferences = (s: WorkflowStmtIR, saver: BoundedContextIR): void => {
        if (s.kind !== "factory-let" && s.kind !== "op-call") return;
        const agg = saver.aggregates.find((a) => a.name === s.aggName);
        if (!agg) return;
        for (const r of writtenReferences(s, agg, reach.gatedReferences(agg, saver))) {
          if (!r.gate || !gateExcludesSystem(r.gate)) continue;
          const target = `${r.context}.${r.target}`;
          const field = `${agg.name}.${r.field}`;
          report(
            `the save of '${field}', which reads '${target}',`,
            readGateSource(reach.contextOf(r.context), r.target) ?? `read ${r.target}`,
            true,
            { field, target },
          );
        }
      };
      eachStmt(body.statements, (s) => {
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
              if (gateExcludesSystem(gate.expr))
                report(
                  `the command '${target === ctx ? "" : `${target.name}.`}${s.record}'`,
                  gate.source,
                  true,
                );
            }
            const inner = sentBody(target, s.record)?.statements ?? [];
            const innerUser = sentAsUser(inner);
            eachStmt(inner, (b) => {
              if (!innerUser.has(b)) reportReferences(b, target);
            });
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
                  gate: gate.source,
                  claim,
                }),
                source: `${ctx.name}/${wf.name}`,
              });
            }
          }
          return;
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
          const timer = ticks.get(body.event);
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
