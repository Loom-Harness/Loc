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
//   8. preconditions / invariants (the body)       422 / 500
//
// The order makes the refusals no oracle: a caller the row-independent gate
// refuses gets 403 for an existing id, a missing id, a stale `If-Match` and a
// wrong-state row alike; a row outside the read scope answers 404, never 403.
//
// A live backend runs a write that addresses an existing row (an operation,
// the generic update, a destroy, a command handler's by-id load that a call
// then changes) in the read-first order instead, `READ_FIRST_GATE_ORDER`:
//
//   1. authn                                       401
//   2. request shape (framework binding)           422
//   3. the row's read gate (`find byId`)           403
//   4. load through the read and write scope       404
//   5. `requires` that reads no row                403
//   6. `requires` that reads the row               403
//   7. version (`If-Match`)                        409
//   8. `when`                                      409
//   9. preconditions / invariants (the body)       422 / 500
//
// A caller the row's read gate refuses is refused exactly as `GET /{id}`
// refuses it, before any write gate runs; a caller that passes it and cannot
// read the row gets the read's 404.  A frozen backend keeps the order above:
// its ladders carry no `read` rung (a known difference,
// `docs/target-language.md`).  Which order a ladder has is the caller's
// choice, made once from the context's `readsBeforeWrites` view
// (`addressedReadGate`).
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

import { conjoinPredicates } from "../enrich/mask-members.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  FindIR,
  OperationIR,
  ProjectionIR,
  TypeIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { stmtUsesCurrentUser } from "../types/loom-ir.js";
import { loweredFind, loweredProjectionQuery, loweredWorkflow } from "../types/lowered.js";
import { canonicalCreate, canonicalDestroy } from "../util/canonical-lifecycle.js";
import { concretesOf } from "../util/inheritance.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";
import {
  gateReadsParam,
  gateReadsRow,
  gateRungs,
  lifecycleGates,
  operationGates,
  type RequiresStmtIR,
} from "../util/op-gates.js";
import { BY_ID_FIND_NAME, byIdRouteFind } from "../util/read-gates.js";
import { walkStmtsRunAsDeep } from "../util/run-as.js";
import { mapExprChildren, walkExprDeep, walkWorkflowStmtsDeep } from "../util/walk.js";
import { lookupOp } from "./operation-lookup.js";
import type { RoutedHandler } from "./route-handler.js";

export { gateReadsParam, gateReadsRow } from "../util/op-gates.js";

import { type PolymorphicReadGate, polymorphicReadGates } from "./repo-polymorphic.js";

/** One rung of the ladder. */
export type GateStep =
  | "authn"
  | "read"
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

/** The rungs of a write that addresses an existing row on a live backend: the
 *  row's read gate and the load come before every write gate. */
export const READ_FIRST_GATE_ORDER: readonly GateStep[] = [
  "authn",
  "shape",
  "read",
  "load",
  "requires",
  "row-requires",
  "version",
  "when",
  "domain",
];

/** Every rung either order names. */
export const GATE_STEPS: readonly GateStep[] = [
  ...new Set([...GATE_ORDER, ...READ_FIRST_GATE_ORDER]),
];

/** The position of `step` in {@link GATE_ORDER}. */
export function gateRank(step: GateStep): number {
  return GATE_ORDER.indexOf(step);
}

/** The read gate a write that addresses a row of `aggName` passes first, as a
 *  `requires` statement spelling the by-id read's refusal (`Forbidden: find
 *  byId`): the aggregate's `policy { read X requires … }` gate, or the deny gate
 *  when its reads are default-denied.  Absent on a context whose backend keeps
 *  the write-before-read order, and for an aggregate with no read gate. */
export function addressedReadGate(
  ctx:
    | (Pick<BoundedContextIR, "repositories"> &
        Partial<Pick<BoundedContextIR, "readsBeforeWrites">>)
    | undefined,
  aggName: string,
): RequiresStmtIR | undefined {
  if (!ctx?.readsBeforeWrites) return undefined;
  const find = byIdRouteFind(ctx.repositories.find((r) => r.aggregateName === aggName));
  // A read gate of `true` refuses no caller, so the write has nothing to pass first.
  const gate = find && loweredFind(find).requires;
  if (!gate || (gate.kind === "literal" && gate.lit === "bool" && gate.value === "true")) {
    return undefined;
  }
  return { kind: "requires", expr: gate, source: `find ${BY_ID_FIND_NAME}` };
}

/** What an addressed-write ladder is built for: whether the route reads
 *  `If-Match`, and, on a live backend, the read gate that opens the ladder. */
export interface AddressedWriteOpts {
  readonly readsIfMatch: boolean;
  /** The row's read gate (`addressedReadGate`); the ladder is read-first when
   *  given. */
  readonly readGate?: RequiresStmtIR | undefined;
}

/** One check a backend renders, at its rung. */
export type GateCheck =
  | { step: "read" | "requires" | "row-requires"; gate: RequiresStmtIR }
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
export function operationLadder(op: OperationIR, opts: AddressedWriteOpts): GateCheck[] {
  const gates = operationGates(op);
  return [
    ...(isMergePatchUpdate(op)
      ? mergePatchUpdateLadder(gates, opts.readGate)
      : readFirstOrder(rungsOf(gates), opts.readGate)),
    ...(opts.readsIfMatch ? [{ step: "version" as const }] : []),
    ...(op.when ? [{ step: "when" as const }] : []),
  ];
}

/** `rungs` (gates around one load) as the read-first order when `readGate` is
 *  given: the read gate, the load, then every write gate. */
function readFirstOrder(
  rungs: readonly GateCheck[],
  readGate: RequiresStmtIR | undefined,
): GateCheck[] {
  if (!readGate) return [...rungs];
  return [
    { step: "read", gate: readGate },
    { step: "load" },
    ...rungs.filter((r) => r.step === "requires"),
    ...rungs.filter((r) => r.step === "row-requires"),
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
  step: "read" | "requires" | "row-requires",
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
  opts: AddressedWriteOpts,
): GateCheck[] {
  const gates = lifecycleGates(destroy);
  return [
    ...readFirstOrder(rungsOf(gates), opts.readGate),
    ...(opts.readsIfMatch ? [{ step: "version" as const }] : []),
  ];
}

/** The ordered checks the generic merge-patch `update` seam renders around
 *  `gates` (the operation's `requires` plus its `mask unless` write gates): a
 *  gate that reads neither the row nor a parameter runs before the load; a
 *  parameter gate reads the MERGED value (the stored one when the body omits
 *  the key) and a mask write gate runs only when the body carries its key, so
 *  both run after the load, on the merged row. */
export function mergePatchUpdateLadder(
  gates: readonly RequiresStmtIR[],
  readGate?: RequiresStmtIR,
): GateCheck[] {
  const preLoad = (g: RequiresStmtIR): boolean =>
    g.maskWriteOf === undefined && !gateReadsRow(g) && !gateReadsParam(g);
  return readFirstOrder(
    [
      ...gates.filter(preLoad).map((gate) => ({ step: "requires" as const, gate })),
      { step: "load" as const },
      ...gates.filter((g) => !preLoad(g)).map((gate) => ({ step: "row-requires" as const, gate })),
    ],
    readGate,
  );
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
export function findLadder(find: FindIR | null | undefined): PredicateCheck[] {
  return predicateLadder(find ? loweredFind(find).requires : undefined);
}

/** The ordered checks a projection read renders (a folded projection's list
 *  and get, a query-time projection): its `requires`, then the load. */
export function projectionLadder(p: ProjectionIR): PredicateCheck[] {
  return predicateLadder(p.query && loweredProjectionQuery(p.query).requires);
}

/** The ordered checks a workflow-instance read renders: the workflow's
 *  instance read gate, then the load. */
export function instanceLadder(wf: WorkflowIR): PredicateCheck[] {
  return predicateLadder(loweredWorkflow(wf).instanceReadGate);
}

/** The read gates a predicate ladder renders before its load, in order. */
export function ladderPredicates(ladder: readonly PredicateCheck[]): ExprIR[] {
  return ladder.flatMap((c) => (c.step === "requires" ? [c.pred] : []));
}

/** The gate of a by-id read of `aggregate` (of `home`), for a reader in another context;
 *  undefined when ungated.  A base answers rows of its subtypes, so its gate holds only
 *  where each subtype's does, as its own route asks (`polymorphicReadGates`). */
export function byIdReadGate(
  aggregate: AggregateIR,
  home: Pick<BoundedContextIR, "aggregates" | "repositories">,
): ExprIR | undefined {
  const gatesOf = (agg: AggregateIR): ExprIR[] =>
    ladderPredicates(
      findLadder(byIdRouteFind(home.repositories.find((r) => r.aggregateName === agg.name))),
    ).slice(0, 1);
  if (!aggregate.isAbstract) return gatesOf(aggregate)[0];
  return conjoinPredicates(
    [aggregate, ...concretesOf(aggregate, home.aggregates)].flatMap(gatesOf),
  );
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
  /** The gate's source text, where the plan (not the model) spells it: the
   *  `read` rung's `find byId`. */
  readonly source?: string;
}

/** A ladder as the rungs an entry carries: authentication first when the
 *  entry runs as a signed-in caller, then the ladder's checks. */
export function entryRungs(ladder: readonly LadderCheck[], opts: { authn: boolean }): EntryRung[] {
  const rungs: EntryRung[] = opts.authn ? [{ step: "authn" }] : [];
  for (const c of ladder) {
    if (c.step === "undecided") rungs.push({ step: "row-requires" });
    else if ("gate" in c) {
      rungs.push({
        step: c.step,
        gate: c.gate.expr,
        ...(c.step === "read" ? { source: c.gate.source } : {}),
      });
    } else if ("pred" in c) rungs.push({ step: c.step, gate: c.pred });
    else rungs.push({ step: c.step });
  }
  return rungs;
}

/** True when `rungs` climb their order without stepping back: the read-first
 *  order when a `read` rung opens the ladder, else `GATE_ORDER`. */
export function rungsOrdered(rungs: readonly EntryRung[]): boolean {
  const order = rungs.some((r) => r.step === "read") ? READ_FIRST_GATE_ORDER : GATE_ORDER;
  return rungs.every(
    (r, i) => i === 0 || order.indexOf(rungs[i - 1]!.step) <= order.indexOf(r.step),
  );
}

/** Where a call in a body runs from, which decides the gates it owes.
 *
 *  - `request` — a command or query handler: the body a route (or a `send`)
 *    dispatches, so the caller of the handler is the caller the aggregate's
 *    `requires` gates authorize;
 *  - `start` — a workflow's command-triggered start: the caller who starts the
 *    workflow is the caller its creates, operation calls and destroys are
 *    authorized against.  It hoists nothing and runs no read gates of its own;
 *    it differs from `in-process` only in a create's gates.  A start that a
 *    `send` dispatches runs as the sender's principal, a reactor's system
 *    principal included;
 *  - `in-process` — a reactor, event-start or timer body: a create runs no
 *    lifecycle gate (the domain creates on its own behalf), while an
 *    operation's gates and a destroy's do (the body changes or removes a row
 *    as the system principal, and the hoist must not drop the check). */
export type CallDoor = "request" | "start" | "in-process";

/** What a request-door body answers: a `queryHandler` serves a read, the twin
 *  of the derived `GET` routes; a `commandHandler` serves a write, the twin of
 *  the derived write routes, whose by-id load the action's gates authorize. */
export type BodyEntry = "query" | "command";

/** The by-id reads of a body: `Repo.get(id)` / `Repo.find(id)`, bound or
 *  branched on. */
type ByIdRead =
  | Extract<WorkflowStmtIR, { kind: "repo-let" }>
  | Extract<WorkflowStmtIR, { kind: "if-let" }>;

function isByIdRead(stmt: WorkflowStmtIR): stmt is ByIdRead {
  return (
    (stmt.kind === "repo-let" && (stmt.op === "load" || stmt.op === "load-optional")) ||
    (stmt.kind === "if-let" && stmt.op === "load-optional")
  );
}

/** The gates a by-id read runs before it reads the row.
 *
 *  At the request door a query body's by-id read is the read
 *  `GET /<aggs>/{id}` serves, so it refuses whom that route refuses: under
 *  `enforcement: denyByDefault`, an aggregate with no
 *  `policy { read X requires … }` fails closed (`byIdRouteFind` carries the
 *  deny gate), so the read answers 403 before the load.  A command body's
 *  load and an in-process body's read owe nothing here: the derived write
 *  routes load the row under the action's gates, and a workflow or reactor
 *  reads on the system's behalf.  The policy read gate itself is not here —
 *  enrichment puts it ahead of every handler that reads the aggregate
 *  (`applyHandlerReadGates`), the deny gate of a built-in included, and a read
 *  owes nothing its `body` already opens with.
 *
 *  Every backend renders a body's read gates from {@link bodyGatePlan}
 *  (`beforeRead`); none reads the deny stance at a read itself
 *  (`test/system/gate-ladder-census.test.ts`). */
export function byIdReadGates(
  stmt: WorkflowStmtIR,
  body: readonly WorkflowStmtIR[],
  ctx: Pick<BoundedContextIR, "repositories">,
  door: CallDoor,
  entry: BodyEntry,
): RequiresStmtIR[] {
  if (door !== "request" || entry !== "query" || !isByIdRead(stmt)) return [];
  const find = byIdRouteFind(ctx.repositories.find((r) => r.name === stmt.repoName));
  const requires = find?.defaultDenied ? loweredFind(find).requires : undefined;
  if (!requires) return [];
  if (opensWithReadGate(body, stmt.aggName, requires)) return [];
  return [{ kind: "requires", expr: requires, source: `find ${BY_ID_FIND_NAME}` }];
}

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
 *  - `let o = Agg.create(…)` → the canonical create's gates at the request and
 *    start doors, as `POST /api/<aggs>` runs them (an event-sourced create's gates
 *    run in its creation fold, not at the caller);
 *  - `Repo.remove(o)` → the canonical destroy's gates at either door, as
 *    `DELETE /{id}` runs them: the row-independent rung, then the row-reading
 *    one.
 *
 *  Every backend renders the gates of a call from this list, placed by
 *  {@link bodyGatePlan}; none reads an operation's or lifecycle action's gates
 *  at a call site itself (`test/system/gate-ladder-census.test.ts`). */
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
      if (door === "in-process" || !agg || agg.persistedAs === "eventLog") return [];
      return ladderGates(createLadder(canonicalCreate(agg)), "requires");
    }
    case "repo-delete": {
      // A delete is a write at either door: a workflow or reactor body that
      // removes a row removes it for whoever the body runs as.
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
  ctx: Pick<BoundedContextIR, "aggregates"> & Partial<BodyGateCtx>,
  door: CallDoor,
): boolean {
  let uses = false;
  const addressed = ctx.repositories
    ? addressedLoads(statements, { ...ctx, repositories: ctx.repositories }, door, "command")
    : new Map<WorkflowStmtIR, RequiresStmtIR>();
  for (const top of statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (uses) return;
      const read = addressed.get(s);
      if ((read && stmtUsesCurrentUser(read)) || callGatesUseCurrentUser(s, ctx, door)) uses = true;
    });
  }
  return uses;
}

/** What a body's gates are read from: the aggregates and repositories, and the
 *  deployable's order (`readsBeforeWrites`). */
export type BodyGateCtx = Pick<BoundedContextIR, "aggregates" | "repositories"> &
  Partial<Pick<BoundedContextIR, "readsBeforeWrites">>;

/** The top-level by-id loads of a request-door command body whose row a later
 *  call changes, with the read gate each owes on a read-first backend.  The
 *  load a handler's own leading read gate already covers (enrichment puts one
 *  ahead of a body that reads the aggregate) owes none. */
function addressedLoads(
  statements: readonly WorkflowStmtIR[],
  ctx: BodyGateCtx,
  door: CallDoor,
  entry: BodyEntry,
): Map<WorkflowStmtIR, RequiresStmtIR> {
  const out = new Map<WorkflowStmtIR, RequiresStmtIR>();
  if (door !== "request" || entry !== "command" || !ctx.readsBeforeWrites) return out;
  statements.forEach((call, c) => {
    if (call.kind !== "op-call" && call.kind !== "repo-delete") return;
    const load = loadOf(statements, c);
    if (!load || out.has(load)) return;
    const gate = addressedReadGate(ctx, call.aggName);
    if (!gate) return;
    if (!opensWithReadGate(statements, call.aggName, gate.expr)) out.set(load, gate);
  });
  return out;
}

/** Whether one of a body's leading gates is already the read gate of `aggName`. */
const opensWithReadGate = (
  body: readonly WorkflowStmtIR[],
  aggName: string,
  gate: ExprIR,
): boolean => leadingGates(body).some((g) => g.readGateOf === aggName || sameGate(g.expr, gate));

/** The leading `requires` statements of a body. */
function leadingGates(
  statements: readonly WorkflowStmtIR[],
): Extract<WorkflowStmtIR, { kind: "requires" }>[] {
  const out: Extract<WorkflowStmtIR, { kind: "requires" }>[] = [];
  for (const s of statements) {
    if (s.kind !== "requires") break;
    out.push(s);
  }
  return out;
}

const withoutOrigin = (k: string, v: unknown): unknown => (k === "origin" ? undefined : v);
function sameGate(a: ExprIR, b: ExprIR): boolean {
  return JSON.stringify(a, withoutOrigin) === JSON.stringify(b, withoutOrigin);
}

/** The by-id load, among the top-level statements before `call`, that binds
 *  the row `call` changes. */
function loadOf(
  statements: readonly WorkflowStmtIR[],
  call: number,
): Extract<WorkflowStmtIR, { kind: "repo-let" }> | undefined {
  const receiver = callReceiver(statements[call]!);
  for (let l = call - 1; l >= 0; l--) {
    const s = statements[l]!;
    if (s.kind === "repo-let" && s.name === receiver) return s.op === "load" ? s : undefined;
  }
  return undefined;
}

/** A `requires` a body evaluates, with the predicate as written. */
export interface BodyGate {
  readonly expr: ExprIR;
  readonly source: string;
  /** The service principal it is judged for, inside a `with currentUser = <Name>` block;
   *  absent where it is judged for the body's own caller. */
  readonly service?: string;
  /** The statement that owes it. */
  readonly at: WorkflowStmtIR;
}

/** Every `requires` a body evaluates, in source order: its own `requires`
 *  statements, the gates each of its by-id reads owes ({@link byIdReadGates}) and
 *  the gates each of its calls owes at `door` ({@link callGates}). */
export function bodyRequires(
  statements: readonly WorkflowStmtIR[],
  ctx: BodyGateCtx,
  door: CallDoor,
  entry: BodyEntry,
): BodyGate[] {
  const out: BodyGate[] = [];
  const addressed = addressedLoads(statements, ctx, door, entry);
  walkStmtsRunAsDeep(statements, (s, service) => {
    const add = (g: { expr: ExprIR; source: string }) =>
      out.push({ expr: g.expr, source: g.source, at: s, ...(service ? { service } : {}) });
    if (s.kind === "requires") add(s);
    for (const g of byIdReadGates(s, statements, ctx, door, entry)) add(g);
    const read = addressed.get(s);
    if (read) add(read);
    for (const g of callGates(s, ctx, door)) add(g);
  });
  return out;
}

/** Every gate that can answer a routed handler's route with 403, on the `domain`
 *  rung: everything its body evaluates at the request door, as the route's
 *  entry — a `queryHandler` answers a read, so its by-id reads owe the read
 *  deny; a `commandHandler` a write.  The route's declared statuses
 *  (`routedErrorStatuses`) read this list: a gate judged for a service principal
 *  answers the same 403 when it refuses. */
export function routedRefusals(routed: RoutedHandler, ctx: BodyGateCtx): BodyGate[] {
  return bodyRequires(routed.handler.statements, ctx, "request", routed.kind);
}

/** The gates among them that are judged for the route's own caller, which are the
 *  route's declared rules (`entrySurface`).  A gate inside a block that runs as a
 *  service principal says nothing about the caller, so it neither closes the route nor
 *  asks for sign-in; it runs where it stands. */
export function routedGates(routed: RoutedHandler, ctx: BodyGateCtx): BodyGate[] {
  return routedRefusals(routed, ctx).filter((g) => g.service === undefined);
}

/** A call gate a body runs ahead of its call, next to the by-id load of the
 *  row the call changes. */
export interface HoistedGate {
  readonly gate: RequiresStmtIR;
  /** The call that owes the gate: its arguments bind the gate's parameters
   *  and its receiver is the loaded row. */
  readonly call: Extract<WorkflowStmtIR, { kind: "op-call" | "repo-delete" }>;
}

/** Where each call gate of a body runs.
 *
 *  At the request door a handler body that loads a row by id and then changes
 *  it (`let o = Repo.get(cmd.id)  o.op(…)` / `Repo.remove(o)`) refuses in the
 *  order the derived route does (the ladder at the top of this file): the
 *  call's row-independent gates before the load, its row-reading gates right
 *  after it — ahead of the handler's `If-Match` check, which follows the load —
 *  and the operation's `when` in the domain method at the call.  A refused
 *  caller then gets 403 for a missing id and a stale `If-Match` alike.
 *
 *  A gate moves only where it means the same:
 *
 *    - the call and the load are top-level statements of the body, the load a
 *      `repo-let` by id binding the call's receiver (so no branch decides
 *      whether the gate runs);
 *    - before the load: the gate is on the ladder's `requires` rung and every
 *      argument it reads is computed from the request alone (parameters, the
 *      principal, enum values);
 *    - after the load: the gate is on the `row-requires` rung, its arguments
 *      read the request and the loaded row only, and nothing between the load
 *      and the call can change the row (only `requires` / `precondition`
 *      statements sit between them).
 *
 *  On a read-first backend (`readsBeforeWrites`) the order is the one at the
 *  top of the file: a load the body's calls then change first passes the row's
 *  read gate (`beforeRead`, absent when the body's own leading read gate covers
 *  it), and every hoistable gate of the calls runs right after the load, the
 *  row-independent ones first.
 *
 *  Every other gate runs at its call, in `callGates` order.  An in-process
 *  body (a workflow or reactor) moves nothing: it has no request ladder.
 *  Every backend's statement target renders a body's call gates from this
 *  plan (`test/system/gate-ladder-census.test.ts`). */
export interface BodyGatePlan {
  readonly door: CallDoor;
  /** The body the plan was built over. */
  readonly statements: readonly WorkflowStmtIR[];
  /** The gates that run before `stmt` — a by-id read — reads the row
   *  ({@link byIdReadGates}), ahead of any call gate hoisted to the load. */
  beforeRead(stmt: WorkflowStmtIR): readonly RequiresStmtIR[];
  /** The gates that run before `stmt` — a by-id load — in ladder order. */
  beforeLoad(stmt: WorkflowStmtIR): readonly HoistedGate[];
  /** The gates that run right after `stmt` — a by-id load — in ladder order. */
  afterLoad(stmt: WorkflowStmtIR): readonly HoistedGate[];
  /** The gates that still run at the call `stmt`, in `callGates` order. */
  atCall(stmt: WorkflowStmtIR): readonly RequiresStmtIR[];
}

/** The refs an argument may read to be evaluated before the load: the
 *  request (parameters), the principal and constants. */
const REQUEST_REFS: ReadonlySet<string> = new Set([
  "param",
  "current-user",
  "enum-value",
  "helper-fn",
]);
/** Calls that reach outside the request; an argument that makes one stays at
 *  its call. */
const EFFECTFUL_CALLS: ReadonlySet<string> = new Set([
  "repo-read",
  "resource-op",
  "remote-api-op",
  "domain-service",
]);

/** True when `e` reads only the request (and, when given, the row bound as
 *  `loaded`). */
function readsRequestOnly(e: ExprIR, loaded?: string): boolean {
  let ok = true;
  walkExprDeep(e, (n) => {
    const readsRow = n.kind === "this" || n.kind === "id";
    const readsBody =
      n.kind === "ref" &&
      !REQUEST_REFS.has(n.refKind) &&
      !(n.refKind === "let" && n.name === loaded);
    const leavesRequest = n.kind === "call" && EFFECTFUL_CALLS.has(n.callKind);
    if (readsRow || readsBody || leavesRequest) ok = false;
  });
  return ok;
}

/** The parameter names a gate reads. */
export function gateParams(g: RequiresStmtIR): Set<string> {
  const names = new Set<string>();
  walkExprDeep(g.expr, (e) => {
    if (e.kind === "ref" && e.refKind === "param") names.add(e.name);
  });
  return names;
}

/** The row a call changes, as the `let` that holds it. */
function callReceiver(stmt: WorkflowStmtIR): string | undefined {
  if (stmt.kind === "op-call") return stmt.target;
  if (stmt.kind === "repo-delete" && stmt.entity.kind === "ref" && stmt.entity.refKind === "let") {
    return stmt.entity.name;
  }
  return undefined;
}

/** A call's request-door ladder, with the argument each gate parameter binds. */
function callLadder(
  stmt: Extract<WorkflowStmtIR, { kind: "op-call" | "repo-delete" }>,
  ctx: Pick<BoundedContextIR, "aggregates">,
): { ladder: GateCheck[]; argOf: (name: string) => ExprIR | undefined } | undefined {
  if (stmt.kind === "op-call") {
    const op = lookupOp(ctx, stmt.aggName, stmt.op);
    if (!op) return undefined;
    return {
      ladder: operationLadder(op, { readsIfMatch: false }),
      argOf: (name) => {
        const i = op.params.findIndex((p) => p.name === name);
        return i >= 0 ? stmt.args[i] : undefined;
      },
    };
  }
  return {
    ladder: destroyLadder(canonicalDestroy(callAggregate(ctx, stmt)), { readsIfMatch: false }),
    argOf: () => undefined,
  };
}

const NO_HOISTS: readonly HoistedGate[] = [];

/** The body gate plan of `statements` at `door`, for a body answering
 *  `entry` ({@link BodyGatePlan}).  An in-process body is a `command`: it
 *  serves no read of its own. */
export function bodyGatePlan(
  statements: readonly WorkflowStmtIR[],
  ctx: BodyGateCtx,
  door: CallDoor,
  entry: BodyEntry = "command",
): BodyGatePlan {
  const addressed = addressedLoads(statements, ctx, door, entry);
  const before = new Map<WorkflowStmtIR, HoistedGate[]>();
  const after = new Map<WorkflowStmtIR, HoistedGate[]>();
  // Keyed by call: one operation's gate objects are shared by all its calls.
  const moved = new Map<WorkflowStmtIR, Set<RequiresStmtIR>>();
  const move = (call: WorkflowStmtIR, gate: RequiresStmtIR): void => {
    const set = moved.get(call) ?? new Set<RequiresStmtIR>();
    set.add(gate);
    moved.set(call, set);
  };
  if (door === "request") {
    statements.forEach((call, c) => {
      if (call.kind !== "op-call" && call.kind !== "repo-delete") return;
      const receiver = callReceiver(call);
      let l = c - 1;
      while (l >= 0) {
        const s = statements[l]!;
        if (s.kind === "repo-let" && s.name === receiver) break;
        l--;
      }
      const load = l >= 0 ? statements[l]! : undefined;
      if (load?.kind !== "repo-let" || load.op !== "load") return;
      const shaped = callLadder(call, ctx);
      if (!shaped) return;
      const argsRead = (g: RequiresStmtIR, loaded?: string): boolean =>
        [...gateParams(g)].every((name) => {
          const arg = shaped.argOf(name);
          return arg !== undefined && readsRequestOnly(arg, loaded);
        });
      const settled = statements
        .slice(l + 1, c)
        .every((s) => s.kind === "requires" || s.kind === "precondition");
      for (const gate of ladderGates(shaped.ladder, "requires")) {
        if (!argsRead(gate)) continue;
        // A call behind its row's read gate runs every write gate after the load.
        const into = addressedReadGate(ctx, call.aggName) ? after : before;
        into.set(load, [...(into.get(load) ?? []), { gate, call }]);
        move(call, gate);
      }
      if (!settled) return;
      for (const gate of ladderGates(shaped.ladder, "row-requires")) {
        if (!argsRead(gate, receiver)) continue;
        after.set(load, [...(after.get(load) ?? []), { gate, call }]);
        move(call, gate);
      }
    });
  }
  return {
    door,
    statements,
    beforeRead: (stmt) => {
      const read = addressed.get(stmt);
      const own = byIdReadGates(stmt, statements, ctx, door, entry);
      return read ? [...own, read] : own;
    },
    beforeLoad: (stmt) => before.get(stmt) ?? NO_HOISTS,
    afterLoad: (stmt) => after.get(stmt) ?? NO_HOISTS,
    atCall: (stmt) => callGates(stmt, ctx, door).filter((g) => !moved.get(stmt)?.has(g)),
  };
}
