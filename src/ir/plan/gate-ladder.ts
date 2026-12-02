// The gate ladder: the one order in which every backend refuses a request
// that addresses an aggregate row (docs/auth.md → "Gate order").
//
//   1. authn                                       401
//   2. request shape (framework binding)           422
//   3. `requires` that reads no row                403
//   4. load through the read scope                 404
//   5. `requires` that reads the row; write scope  403 / 404
//   6. version (`If-Match`)                        409
//   7. `when`                                      409
//   8. preconditions / invariants (the body)       409 / 422
//
// The order makes the refusals no oracle: a caller the row-independent gate
// refuses gets 403 for an existing id, a missing id, a stale `If-Match` and a
// wrong-state row alike; a row outside the read scope answers 404, never 403.
//
// `GET /{id}/can_<op>` runs the same ladder (steps 1, 3–5, 7; no body, no
// `If-Match`) and answers `{ allowed }`: the operation's own `requires` gates
// and its `when` fold into `allowed`, before and after the load alike.  A row
// it cannot read is still 404, and a caller the by-id read's gate refuses is
// still 403, exactly as `GET /{id}` answers.
//
// Steps 1, 2 and 8 are the framework's and the domain method's: a body that
// does not bind is refused before any handler runs, on every backend.  A
// backend renders the checks this plan lists (3–7) in the listed order, and
// takes the gates of each rung from `ladderGates` — it never re-partitions a
// gate list itself (`test/system/gate-ladder-census.test.ts`).

import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  OperationIR,
  TypeIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { stmtUsesCurrentUser } from "../types/loom-ir.js";
import { canonicalCreate, canonicalDestroy } from "../util/canonical-lifecycle.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";
import {
  gateReadsParam,
  gateReadsRow,
  gateRungs,
  lifecycleGates,
  operationGates,
  type RequiresStmtIR,
  splitLeadingGates,
} from "../util/op-gates.js";
import { mapExprChildren, walkExprDeep, walkWorkflowStmtsDeep } from "../util/walk.js";
import { lookupOp } from "./operation-lookup.js";

export { gateReadsParam, gateReadsRow } from "../util/op-gates.js";

import { type PolymorphicReadGate, polymorphicReadGates } from "./repo-polymorphic.js";

/** One rung of the ladder. */
export type GateStep =
  | "authn"
  | "requires"
  | "shape"
  | "load"
  | "row-requires"
  | "version"
  | "when"
  | "domain";

/** The rungs in the order every backend evaluates them. */
export const GATE_ORDER: readonly GateStep[] = [
  "authn",
  "shape",
  "requires",
  "load",
  "row-requires",
  "version",
  "when",
  "domain",
];

/** The position of `step` in {@link GATE_ORDER}. */
export function gateRank(step: GateStep): number {
  return GATE_ORDER.indexOf(step);
}

/** One check a backend renders, at its rung. */
export type GateCheck =
  | { step: "requires" | "row-requires"; gate: RequiresStmtIR }
  | { step: "load" }
  | { step: "version" }
  | { step: "when" };

/** An operation's gates on their rungs around the load (`gateRungs`). */
function rungsOf(
  gates: readonly RequiresStmtIR[],
): ({ step: "requires" | "row-requires"; gate: RequiresStmtIR } | { step: "load" })[] {
  const { preLoad, postLoad } = gateRungs(gates);
  return [
    ...preLoad.map((gate) => ({ step: "requires" as const, gate })),
    { step: "load" as const },
    ...postLoad.map((gate) => ({ step: "row-requires" as const, gate })),
  ];
}

/** The ordered checks a route renders around an operation on a loaded row:
 *  the row-independent `requires` gates, the load, the row-reading gates,
 *  the version check (when the route reads `If-Match`), then `when`.  A
 *  merge-patch `update` (RS-47) partitions its gates by
 *  {@link mergePatchUpdateLadder}: a gate that reads a parameter reads the
 *  merged value, so it runs after the load like a row-reading one. */
export function operationLadder(op: OperationIR, opts: { readsIfMatch: boolean }): GateCheck[] {
  const gates = operationGates(op);
  return [
    ...(isMergePatchUpdate(op) ? mergePatchUpdateLadder(gates) : [...rungsOf(gates)]),
    ...(opts.readsIfMatch ? [{ step: "version" as const }] : []),
    ...(op.when ? [{ step: "when" as const }] : []),
  ];
}

/** One check `GET /{id}/can_<op>` renders, at its rung. */
export type CanCheck =
  | { step: "requires" | "row-requires"; gate: RequiresStmtIR }
  | { step: "load" }
  | { step: "undecided" }
  | { step: "when" };

/** The checks `GET /{id}/can_<op>` renders: the operation's ladder without the
 *  version check (a probe carries no `If-Match`).  A `requires` rung answers
 *  `{ allowed: false }` when its gate refuses — it does not 403 — so the probe
 *  tells a caller whether it may run the operation, not why.  A gate that reads
 *  an operation parameter cannot be decided without a body: such a gate is
 *  dropped from its rung and the probe answers `{ allowed: false }` at the
 *  `undecided` rung, after the load so a missing row is still 404.  Only a
 *  decidable probe reaches `when`, which folds into `allowed`. */
export function canOpLadder(op: OperationIR): CanCheck[] {
  const gates = operationGates(op);
  const decided = gates.filter((g) => !gateReadsParam(g));
  const undecided = decided.length < gates.length;
  return [
    ...rungsOf(decided),
    ...(undecided ? [{ step: "undecided" as const }] : op.when ? [{ step: "when" as const }] : []),
  ];
}

/** The `requires` gates a ladder renders at one rung, in order. */
export function ladderGates(
  ladder: readonly (GateCheck | CanCheck)[],
  step: "requires" | "row-requires",
): RequiresStmtIR[] {
  return ladder.flatMap((c) => (c.step === step ? [c.gate] : []));
}

/** True when a `can_<op>` probe answers `{ allowed: false }` at its
 *  `undecided` rung, whatever the row holds. */
export function probeUndecided(ladder: readonly CanCheck[]): boolean {
  return ladder.some((c) => c.step === "undecided");
}

/** The ordered checks a canonical `DELETE /{id}` renders: the destroy's
 *  row-independent `requires` gates, the load, the row-reading gates, then the
 *  version check (when the route reads `If-Match`).  A destroy has no `when`. */
export function destroyLadder(
  destroy: OperationIR | null | undefined,
  opts: { readsIfMatch: boolean },
): GateCheck[] {
  const gates = lifecycleGates(destroy);
  return [...rungsOf(gates), ...(opts.readsIfMatch ? [{ step: "version" as const }] : [])];
}

/** The ordered checks the generic merge-patch `update` seam renders around
 *  `gates` (the operation's `requires` plus its `mask unless` write gates): a
 *  gate that reads neither the row nor a parameter runs before the load; a
 *  parameter gate reads the MERGED value (the stored one when the body omits
 *  the key) and a mask write gate runs only when the body carries its key, so
 *  both run after the load, on the merged row. */
export function mergePatchUpdateLadder(gates: readonly RequiresStmtIR[]): GateCheck[] {
  const preLoad = (g: RequiresStmtIR): boolean =>
    g.maskWriteOf === undefined && !gateReadsRow(g) && !gateReadsParam(g);
  return [
    ...gates.filter(preLoad).map((gate) => ({ step: "requires" as const, gate })),
    { step: "load" },
    ...gates.filter((g) => !preLoad(g)).map((gate) => ({ step: "row-requires" as const, gate })),
  ];
}

/** One check the polymorphic base read (`GET /api/<bases>`, TPH `/{id}`)
 *  renders, at its rung. */
export type ReadCheck = { step: "requires"; gate: PolymorphicReadGate } | { step: "load" };

/** The ordered checks the polymorphic base read renders: every concrete's
 *  list-read gate, in variant order, then the load.  Each gate reads the
 *  principal only (a list read has no row to read), so a caller one refuses
 *  gets that concrete's 403 whatever rows exist; a TPH by-id read runs the same
 *  gates before its load, so a missing id is 404 only for a caller every gate
 *  admits. */
export function readLadder(
  base: AggregateIR,
  ctx: Pick<BoundedContextIR, "aggregates" | "repositories">,
): ReadCheck[] {
  return [
    ...polymorphicReadGates(base, ctx).map((gate) => ({ step: "requires" as const, gate })),
    { step: "load" },
  ];
}

/** The gates a read ladder renders before its load, in order. */
export function readLadderGates(ladder: readonly ReadCheck[]): PolymorphicReadGate[] {
  return ladder.flatMap((c) => (c.step === "requires" ? [c.gate] : []));
}

/** The `requires` statements of `op` that sit outside its ladder although
 *  nothing before them can change their answer: top-level statements past the
 *  leading run that read no row and no `let`.  Each runs in the domain method,
 *  after the load, `If-Match` and `when`; moved into the leading run, it keeps
 *  its meaning and runs on the ladder (`loom.requires-not-leading`). */
export function misplacedGates(op: OperationIR): RequiresStmtIR[] {
  return splitLeadingGates(op.statements).body.filter(
    (s): s is RequiresStmtIR =>
      s.kind === "requires" && s.maskWriteOf === undefined && !gateReadsRow(s) && !readsLet(s),
  );
}

function readsLet(g: RequiresStmtIR): boolean {
  let reads = false;
  walkExprDeep(g.expr, (e) => {
    if (e.kind === "ref" && e.refKind === "let") reads = true;
  });
  return reads;
}

/** One `requires` check a domain unit test runs at an operation call. */
export interface UnitGateCheck {
  /** The gate's predicate, bound to the call: `this` and its fields read the
   *  call's receiver, each parameter is the call's argument for it.  A
   *  `currentUser` read stays a `current-user` ref, which the test framework
   *  renders as its test principal. */
  cond: ExprIR;
  gate: RequiresStmtIR;
}

/** The `requires` gates a domain unit test checks at a call of `op`: the
 *  route's row-independent rung, then its row-reading rung, in ladder order.
 *  The route runs these before the domain method; the method runs only the
 *  gates left in its body.  A unit test calls the method directly, so it runs
 *  the route's gates itself, against the test principal: the default
 *  principal holds every permission and passes, an `as { … }` principal is
 *  refused exactly as over HTTP (D-GENERATED-TESTS). */
export function unitTestGateChecks(
  op: OperationIR,
  call: { receiver: ExprIR; receiverType: TypeIR; args: readonly ExprIR[] },
): UnitGateCheck[] {
  const ladder = operationLadder(op, { readsIfMatch: false });
  const gates = [...ladderGates(ladder, "requires"), ...ladderGates(ladder, "row-requires")];
  const argFor = new Map(op.params.map((p, i) => [p.name, call.args[i]] as const));
  const bind = (e: ExprIR): ExprIR => {
    if (e.kind === "this") return call.receiver;
    if (e.kind === "id") {
      return {
        kind: "member",
        receiver: call.receiver,
        member: "id",
        receiverType: call.receiverType,
        memberType: { kind: "id", targetName: typeName(call.receiverType) },
      };
    }
    if (e.kind === "ref") {
      if (e.refKind === "param") {
        const arg = argFor.get(e.name);
        if (arg) return arg;
      }
      if ((e.refKind === "this-prop" || e.refKind === "this-derived") && e.type) {
        return {
          kind: "member",
          receiver: call.receiver,
          member: e.name,
          receiverType: call.receiverType,
          memberType: e.type,
        };
      }
    }
    return mapExprChildren(e, bind);
  };
  return gates.map((gate) => ({ cond: bind(gate.expr), gate }));
}

function typeName(t: TypeIR): string {
  return t.kind === "entity" ? t.name : "";
}

/** One check a read route renders, at its rung: the route's own read gate
 *  (a predicate over the principal), then the load through the read scope. */
export type PredicateCheck = { step: "requires"; pred: ExprIR } | { step: "load" };

function predicateLadder(pred: ExprIR | undefined): PredicateCheck[] {
  return [...(pred ? [{ step: "requires" as const, pred }] : []), { step: "load" }];
}

/** The ordered checks a derived read renders (`GET /{id}`, a list or find,
 *  `GET /{id}/history`): the find's `requires`, then the load. */
export function findLadder(
  find: { readonly requires?: ExprIR } | null | undefined,
): PredicateCheck[] {
  return predicateLadder(find?.requires);
}

/** The ordered checks a projection read renders (a folded projection's list
 *  and get, a query-time projection): its `requires`, then the load. */
export function projectionLadder(p: {
  readonly query?: { readonly requires?: ExprIR } | null;
}): PredicateCheck[] {
  return predicateLadder(p.query?.requires ?? undefined);
}

/** The ordered checks a workflow-instance read renders: the workflow's
 *  instance read gate, then the load. */
export function instanceLadder(wf: { readonly instanceReadGate?: ExprIR }): PredicateCheck[] {
  return predicateLadder(wf.instanceReadGate);
}

/** The read gates a predicate ladder renders before its load, in order. */
export function ladderPredicates(ladder: readonly PredicateCheck[]): ExprIR[] {
  return ladder.flatMap((c) => (c.step === "requires" ? [c.pred] : []));
}

/** The ordered checks a canonical `POST /api/<aggs>` renders: every create
 *  `requires`, row-independent (there is no row yet), on the `requires` rung.
 *  A create loads nothing, so it has no `load`, version or `when` rung. */
export function createLadder(create: OperationIR | null | undefined): GateCheck[] {
  return lifecycleGates(create).map((gate) => ({ step: "requires" as const, gate }));
}

/** How an entry kind's refusals are ordered: which ladder its route renders.
 *
 *  - `operation` / `destroy` / `probe` / `create` / `read` / `projection` /
 *    `instance` — the ladder of that name above;
 *  - `body` — the entry runs a handler or workflow body, whose `requires`
 *    statements run in the body, on the `domain` rung;
 *  - `none` — the entry checks only authentication (and a file download its
 *    key's load). */
export type LadderKind =
  | "operation"
  | "destroy"
  | "probe"
  | "create"
  | "read"
  | "projection"
  | "instance"
  | "body"
  | "none";

/** A `requires` a handler or workflow body evaluates: it runs in the body,
 *  after whatever the body loads, on the `domain` rung. */
export type BodyCheck = { step: "domain"; pred: ExprIR };

/** The checks of a body's `requires` statements, in source order. */
export function bodyLadder(gates: readonly ExprIR[]): BodyCheck[] {
  return gates.map((pred) => ({ step: "domain" as const, pred }));
}

/** A check on any ladder. */
export type LadderCheck = GateCheck | CanCheck | PredicateCheck | BodyCheck;

/** One rung of an entry's ladder: its step, and the predicate it checks when
 *  it is a gate. */
export interface EntryRung {
  readonly step: GateStep;
  readonly gate?: ExprIR;
}

/** A ladder as the rungs an entry carries: authentication first when the
 *  entry runs as a signed-in caller, then the ladder's checks. */
export function entryRungs(ladder: readonly LadderCheck[], opts: { authn: boolean }): EntryRung[] {
  const rungs: EntryRung[] = opts.authn ? [{ step: "authn" }] : [];
  for (const c of ladder) {
    if (c.step === "undecided") rungs.push({ step: "row-requires" });
    else if ("gate" in c) rungs.push({ step: c.step, gate: c.gate.expr });
    else if ("pred" in c) rungs.push({ step: c.step, gate: c.pred });
    else rungs.push({ step: c.step });
  }
  return rungs;
}

/** True when `rungs` climb `GATE_ORDER` without stepping back. */
export function rungsOrdered(rungs: readonly EntryRung[]): boolean {
  return rungs.every((r, i) => i === 0 || gateRank(rungs[i - 1].step) <= gateRank(r.step));
}

/** Where a call in a body runs from, which decides the gates it owes.
 *
 *  - `request` — a command or query handler: the body a route (or a `send`)
 *    dispatches, so the caller of the handler is the caller the aggregate's
 *    `requires` gates authorize;
 *  - `in-process` — a workflow or reactor body: the aggregate is changed by
 *    the system on the domain's behalf, so its lifecycle gates do not apply.
 *    An operation's gates still do (a workflow calls the operation the caller
 *    asked for, and the hoist must not drop the check). */
export type CallDoor = "request" | "in-process";

/** The aggregate-changing call statements of a body. */
type GatedCall = Extract<WorkflowStmtIR, { kind: "op-call" | "factory-let" | "repo-delete" }>;

const GATED_CALL_KINDS: ReadonlySet<WorkflowStmtIR["kind"]> = new Set([
  "op-call",
  "factory-let",
  "repo-delete",
]);

function isGatedCall(stmt: WorkflowStmtIR): stmt is GatedCall {
  return GATED_CALL_KINDS.has(stmt.kind);
}

/** The aggregate a call statement changes. */
function callAggregate(
  ctx: Pick<BoundedContextIR, "aggregates">,
  stmt: GatedCall,
): AggregateIR | undefined {
  return ctx.aggregates.find((a) => a.name === stmt.aggName);
}

/** The `requires` gates a call statement runs before it changes the
 *  aggregate, in ladder order — empty for any other statement.
 *
 *  - `a.op(…)` → the operation's hoisted gates, at either door;
 *  - `let o = Agg.create(…)` → the canonical create's gates at the request
 *    door, as `POST /api/<aggs>` runs them (an event-sourced create's gates
 *    run in its creation fold, not at the caller);
 *  - `Repo.remove(o)` → the canonical destroy's gates at the request door, as
 *    `DELETE /{id}` runs them: the row-independent rung, then the row-reading
 *    one.
 *
 *  Every backend renders the gates of a call from this list; none reads an
 *  operation's or lifecycle action's gates at a call site itself
 *  (`test/system/gate-ladder-census.test.ts`). */
export function callGates(
  stmt: WorkflowStmtIR,
  ctx: Pick<BoundedContextIR, "aggregates">,
  door: CallDoor,
): RequiresStmtIR[] {
  if (!isGatedCall(stmt)) return [];
  switch (stmt.kind) {
    case "op-call": {
      const op = lookupOp(ctx, stmt.aggName, stmt.op);
      return op ? operationGates(op) : [];
    }
    case "factory-let": {
      const agg = callAggregate(ctx, stmt);
      if (door !== "request" || !agg || agg.persistedAs === "eventLog") return [];
      return ladderGates(createLadder(canonicalCreate(agg)), "requires");
    }
    case "repo-delete": {
      if (door !== "request") return [];
      const ladder = destroyLadder(canonicalDestroy(callAggregate(ctx, stmt)), {
        readsIfMatch: false,
      });
      return [...ladderGates(ladder, "requires"), ...ladderGates(ladder, "row-requires")];
    }
    default: {
      const _exhaustive: never = stmt;
      return _exhaustive;
    }
  }
}

/** True when any gate {@link callGates} gives `stmt` reads `currentUser`, so
 *  the body must bind the principal before the call. */
export function callGatesUseCurrentUser(
  stmt: WorkflowStmtIR,
  ctx: Pick<BoundedContextIR, "aggregates">,
  door: CallDoor,
): boolean {
  return callGates(stmt, ctx, door).some(stmtUsesCurrentUser);
}

/** True when any statement of `statements`, at any depth, owes a call gate
 *  that reads `currentUser`. */
export function bodyCallGatesUseCurrentUser(
  statements: readonly WorkflowStmtIR[],
  ctx: Pick<BoundedContextIR, "aggregates">,
  door: CallDoor,
): boolean {
  let uses = false;
  for (const top of statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (!uses && callGatesUseCurrentUser(s, ctx, door)) uses = true;
    });
  }
  return uses;
}

/** Every `requires` a body evaluates, in source order: its own `requires`
 *  statements and the gates each of its calls owes at `door`
 *  ({@link callGates}). */
export function bodyGates(
  statements: readonly WorkflowStmtIR[],
  ctx: Pick<BoundedContextIR, "aggregates">,
  door: CallDoor,
): ExprIR[] {
  const out: ExprIR[] = [];
  for (const top of statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "requires") out.push(s.expr);
      else for (const g of callGates(s, ctx, door)) out.push(g.expr);
    });
  }
  return out;
}
