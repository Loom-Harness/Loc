import { diagMessage } from "../../../diagnostics/messages.js";
import { onlyFrozenHosted } from "../../enrich/builtin-hosting.js";
import { withChangeAuditAsAudited } from "../../plan/frozen-change-audit.js";
import { hasObservers, observerAppends, observersOf } from "../../plan/observers.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DeclaredSystemIR,
  ExprIR,
  LoomModel,
  ObserverIR,
  StmtIR,
} from "../../types/loom-ir.js";
import { aggregateIsEventSourced } from "../../util/resolve-datasource.js";
import { refusesAlways } from "../../util/save-preconditions.js";
import { walkExprDeep, walkStmtExprsDeep, walkStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// `observe onCreate|onUpdate|onDelete [when <guard>] { … }`.
//
//   - `loom.observe-body-statement` — a body never changes its host or does
//     work of its own, so it holds only `let`, `emit`, `if`, `match` and the
//     `append` statement `X.create(…)`.
//   - `loom.observe-body-effect` — the guard and body read no repository and
//     send nothing.  The one row an observer writes is an appended one: a
//     statement `X.create(…)` (`#create` refuses any other create), of an
//     aggregate that refuses every update and delete (`#append-mutable`, read
//     from the always-refused save precondition, never from a capability
//     name) and carries no observers itself (`#append-observed`), so an
//     appended row never fires another observer.
//   - `loom.observe-event-log` — an event-sourced aggregate's save is the
//     event append; no target renders an observer on it.
//   - `loom.observe-persisted-on-create` — a created row has no stored state,
//     so an observer listing `onCreate` reads no `persisted`.
//   - `loom.observe-persistence-unsupported` — observers render on the drizzle
//     save only; a deployable on `persistence: mikroorm` refuses them.
// ---------------------------------------------------------------------------

/** Whether each statement kind may appear in an observer body.  A `Record`
 *  over the union, so a new statement kind forces a decision here. */
const BODY_STMT_ALLOWED: Record<StmtIR["kind"], boolean> = {
  let: true,
  emit: true,
  append: true,
  if: true,
  "variant-match": true,
  "for-each": false,
  precondition: false,
  requires: false,
  assign: false,
  add: false,
  remove: false,
  call: false,
  expression: false,
  return: false,
};

/** `callKind`s that read a repository, call a resource or run other domain
 *  logic with effects of its own. */
const EFFECT_CALL_KINDS: ReadonlySet<string> = new Set([
  "repo-read",
  "resource-op",
  "remote-api-op",
  "domain-service",
  "private-operation",
  "workflow-fn",
]);

/** What the rules of a body read of an observer, of a save or of a response. */
export type ObserverBody = Pick<ObserverIR, "guard" | "body" | "origin">;

type At<O> = (o: O) => Pick<LoomDiagnostic, "severity" | "source" | "origin">;

/** Every expression of an observer: its guard, then its body. */
export function forEachObserverExpr(o: ObserverBody, visit: (e: ExprIR) => void): void {
  walkExprDeep(o.guard, visit);
  for (const s of o.body) walkStmtExprsDeep(s, visit);
}

export function validateObservers(
  authored: BoundedContextIR,
  loom: LoomModel,
  sys: DeclaredSystemIR | undefined,
  diags: LoomDiagnostic[],
): void {
  const ctx =
    sys && onlyFrozenHosted(sys, authored.name) ? withChangeAuditAsAudited(authored) : authored;
  const aggregates = aggregatesByName(loom);
  const aggregateNames = new Set(aggregates.keys());
  for (const agg of ctx.aggregates) {
    const observers = observersOf(agg);
    if (observers.length === 0) continue;
    const source = `${ctx.name}/${agg.name}`;
    const at = (o: ObserverIR) => ({
      severity: "error" as const,
      source,
      origin: o.origin ?? agg.origin,
    });
    if (aggregateIsEventSourced(agg)) {
      diags.push({
        ...at(observers[0]!),
        code: "loom.observe-event-log",
        message: diagMessage("loom.observe-event-log", { aggregate: agg.name }),
      });
    }
    for (const d of sys?.deployables ?? []) {
      if (d.persistence !== "mikroorm" || !d.contextNames.includes(ctx.name)) continue;
      diags.push({
        ...at(observers[0]!),
        code: "loom.observe-persistence-unsupported",
        message: diagMessage("loom.observe-persistence-unsupported", {
          aggregate: agg.name,
          deployable: d.name,
        }),
      });
    }
    for (const o of observers) validateObserver(agg, o, aggregateNames, at, diags);
    validateAppends(agg, aggregates, at, diags);
  }
}

/** What any observer's body may not do: change a row, read a repository, call
 *  out, or bind the row it creates. */
export function validateObserverBody<O extends ObserverBody>(
  agg: { name: string },
  o: O,
  aggregateNames: ReadonlySet<string>,
  at: At<O>,
  diags: LoomDiagnostic[],
): void {
  for (const root of o.body) {
    walkStmtsDeep(root, (s) => {
      if (BODY_STMT_ALLOWED[s.kind]) return;
      diags.push({
        ...at(o),
        code: "loom.observe-body-statement",
        message: diagMessage("loom.observe-body-statement", { aggregate: agg.name, kind: s.kind }),
      });
    });
  }
  forEachObserverExpr(o, (e) => {
    if (e.kind === "exists") {
      diags.push({
        ...at(o),
        code: "loom.observe-body-effect",
        message: diagMessage("loom.observe-body-effect", {
          aggregate: agg.name,
          what: `an \`exists\` over '${e.aggregate}'`,
        }),
      });
    } else if (
      (e.kind === "call" || e.kind === "method-call") &&
      EFFECT_CALL_KINDS.has((e as { callKind?: string }).callKind ?? "")
    ) {
      const name = e.kind === "call" ? e.name : e.member;
      diags.push({
        ...at(o),
        code: "loom.observe-body-effect",
        message: diagMessage("loom.observe-body-effect", {
          aggregate: agg.name,
          what: `the ${(e as { callKind?: string }).callKind} call '${name}'`,
        }),
      });
    } else if (
      e.kind === "method-call" &&
      e.member === "create" &&
      e.receiver.kind === "ref" &&
      aggregateNames.has(e.receiver.name)
    ) {
      diags.push({
        ...at(o),
        code: "loom.observe-body-effect",
        message: diagMessage("loom.observe-body-effect#create", {
          aggregate: agg.name,
          target: e.receiver.name,
        }),
      });
    }
  });
}

function validateObserver(
  agg: AggregateIR,
  o: ObserverIR,
  aggregateNames: ReadonlySet<string>,
  at: At<ObserverIR>,
  diags: LoomDiagnostic[],
): void {
  validateObserverBody(agg, o, aggregateNames, at, diags);
  let readsPersisted = false;
  forEachObserverExpr(o, (e) => {
    if (e.kind === "ref" && e.refKind === "persisted") readsPersisted = true;
  });
  if (readsPersisted && o.events.includes("create")) {
    diags.push({
      ...at(o),
      code: "loom.observe-persisted-on-create",
      message: diagMessage("loom.observe-persisted-on-create", { aggregate: agg.name }),
    });
  }
}

/** Each row the observers of `agg` append: its target refuses every update
 *  and delete, and runs no observer of its own.  Reported once per observer
 *  and target, however many join points the observer lists. */
function validateAppends(
  agg: AggregateIR,
  aggregates: ReadonlyMap<string, AggregateIR>,
  at: At<ObserverIR>,
  diags: LoomDiagnostic[],
): void {
  const seen = new Set<string>();
  for (const event of ["create", "update", "delete"] as const) {
    for (const { observer, append } of observerAppends(agg, event)) {
      const key = `${observersOf(agg).indexOf(observer)}/${append.aggName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      validateAppendTarget(agg, append.aggName, aggregates, at(observer), diags);
    }
  }
}

/** One row an observer of `agg` appends, by the aggregate it is a row of. */
export function validateAppendTarget(
  agg: { name: string },
  targetName: string,
  aggregates: ReadonlyMap<string, AggregateIR>,
  at: ReturnType<At<ObserverIR>>,
  diags: LoomDiagnostic[],
): void {
  const target = aggregates.get(targetName);
  if (!target) return;
  if (!refusesAlways(target, "update") || !refusesAlways(target, "delete")) {
    diags.push({
      ...at,
      code: "loom.observe-body-effect",
      message: diagMessage("loom.observe-body-effect#append-mutable", {
        aggregate: agg.name,
        target: targetName,
      }),
    });
  }
  if (hasObservers(target)) {
    diags.push({
      ...at,
      code: "loom.observe-body-effect",
      message: diagMessage("loom.observe-body-effect#append-observed", {
        aggregate: agg.name,
        target: targetName,
      }),
    });
  }
}

/** Every aggregate of the model, by name. */
export function aggregatesByName(loom: LoomModel): Map<string, AggregateIR> {
  const out = new Map<string, AggregateIR>();
  for (const s of loom.systems)
    for (const m of s.subdomains)
      for (const c of m.contexts) for (const a of c.aggregates) out.set(a.name, a);
  return out;
}
