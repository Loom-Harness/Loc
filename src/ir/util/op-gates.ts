// Where an aggregate operation's `requires` gate is EMITTED — the split that
// keeps authorization out of the domain entity.
//
// A `requires` gate is not an invariant.  `precondition` (→ 422) asserts that
// the aggregate is in a valid state for this command; `requires` (→ 403)
// asserts that the *caller* may issue it.  The second is an application-layer
// concern: an entity that evaluates it has to take a `currentUser` parameter,
// which makes it uncallable from a saga, a seed, or a timer without
// fabricating a principal.
//
// A gate is written in the operation header (`operation close() requires <e>
// { … }`; a body `requires` is `loom.requires-in-body`).  Each header clause is
// lowered to a synthetic `requires` StmtIR prepended to the body
// (`lower-members.ts`), so a generator sees a LEADING RUN of `requires`
// statements.  That run is what hoists.
//
// Only the leading run.  A `requires` the IR places further down (a mask write
// gate) sits after statements that may have mutated the aggregate; hoisting it
// would change WHEN it evaluates, not just where it lives.  Those stay put and
// render through each backend's `render-stmt.ts`.
//
// Derive, don't stamp (CLAUDE.md): this is a pure function of `op.statements`,
// so it is computed on demand at each emission site rather than stored as an
// IR field that a construction site could forget to set.

import { backendsSupporting } from "../../util/target-capabilities.js";
import {
  type AggregateIR,
  type ExprIR,
  exprUsesCurrentUser,
  type OperationIR,
  type ParamIR,
  type StmtIR,
  stmtUsesCurrentUser,
  type WorkflowStmtIR,
} from "../types/loom-ir.js";
import { canonicalCreate, canonicalDestroy } from "./canonical-lifecycle.js";
import { isMergePatchUpdate } from "./merge-patch.js";
import { gateForPerson, isPrincipalIsSystem, isPrincipalRoleRead } from "./system-principal.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "./walk.js";

/** A `requires` statement, narrowed out of the general `StmtIR` union. */
export type RequiresStmtIR = Extract<StmtIR, { kind: "requires" }>;

/** An operation's statements split at the end of its leading `requires` run.
 *
 *  `gates` are the hoistable authorization checks (emitted by the CALLER —
 *  route handler / controller / context function — post-load and before the
 *  `when` state gate); `body` is everything the domain method still runs. */
export interface SplitGates {
  gates: RequiresStmtIR[];
  body: StmtIR[];
}

/** Split the leading run of `requires` statements off an operation body.
 *
 *  Returns empty `gates` (and the untouched statement list as `body`) for an
 *  ungated operation, so every call site can use this unconditionally. */
export function splitLeadingGates(statements: readonly StmtIR[]): SplitGates {
  let i = 0;
  while (i < statements.length && statements[i]!.kind === "requires") i++;
  return {
    gates: statements.slice(0, i) as RequiresStmtIR[],
    body: statements.slice(i),
  };
}

// The gate rungs: which of an operation's `requires` gates run before its row
// is loaded and which after (docs/auth.md → "Gate order").  Defined once here
// and read by the two places that order gates: the plan's ladders
// (`src/ir/plan/gate-ladder.ts`, for every route and probe) and the lowering
// of a permission query (`can o.op(args)`, `lower-expr.ts`).
// `test/system/gate-ladder-census.test.ts` refuses a third reader.

/** True when a `requires` gate reads the addressed row — a field, a value
 *  object member of one, a derived, or a call to one of the aggregate's own
 *  functions / operations (every backend renders it on the loaded instance,
 *  whatever the callee's body reads) — so it can only run after the load. */
export function gateReadsRow(g: RequiresStmtIR): boolean {
  let reads = false;
  walkExprDeep(g.expr, (e) => {
    if (
      e.kind === "this" ||
      (e.kind === "ref" &&
        (e.refKind === "this-prop" ||
          e.refKind === "this-vo-prop" ||
          e.refKind === "this-derived")) ||
      (e.kind === "call" && (e.callKind === "function" || e.callKind === "private-operation"))
    ) {
      reads = true;
    }
  });
  return reads;
}

/** True when a `requires` gate reads an operation parameter.  A
 *  `can_<op>` probe carries no body, so such a gate cannot be decided there:
 *  the probe answers `{ allowed: false }` for it. */
export function gateReadsParam(g: RequiresStmtIR): boolean {
  let reads = false;
  walkExprDeep(g.expr, (e) => {
    if (e.kind === "ref" && e.refKind === "param") reads = true;
  });
  return reads;
}

/** An operation's gates on the two rungs around the row load, each in
 *  declaration order: the gates that read no row first, then the ones that
 *  read it.  Every reader that runs an operation's gates runs them in this
 *  order, so a later gate may rely on an earlier one. */
export function gateRungs(gates: readonly RequiresStmtIR[]): {
  preLoad: RequiresStmtIR[];
  postLoad: RequiresStmtIR[];
} {
  return {
    preLoad: gates.filter((g) => !gateReadsRow(g)),
    postLoad: gates.filter(gateReadsRow),
  };
}

/** True when `op` has a permission query: a public, `when`-gated operation
 *  none of whose gates (its `requires` and its `when`) reads a parameter.  The query carries only
 *  the row's id, so a gate that reads an argument cannot be answered from it;
 *  such an operation has no permission query and its submit decides.  A gate of an
 *  operation it calls (`calledOp`) that reads one is left to the submit.  Read
 *  by the derived `can_<op>` probe (`api-surface.ts`) and by the scaffold's
 *  AST twin's census, so the two cannot disagree. */
export function isPermissionQueryOp(op: OperationIR): boolean {
  return (
    op.visibility === "public" &&
    op.when !== undefined &&
    !operationGates(op).some((g) => g.calledOp === undefined && gateReadsParam(g)) &&
    !gateReadsParam({ kind: "requires", expr: op.when, source: "" })
  );
}

/** The gates a caller must evaluate before invoking `op` on a loaded aggregate. */
export function operationGates(op: OperationIR): RequiresStmtIR[] {
  return splitLeadingGates(op.statements).gates;
}

/** The statements the domain method still runs, with the hoisted gates removed. */
export function operationBody(op: OperationIR): StmtIR[] {
  return splitLeadingGates(op.statements).body;
}

/** The authorization gates of a CANONICAL LIFECYCLE action (`create` /
 *  `destroy`) — the same `requires` statements, hoisted to the same place (the
 *  caller), denying with the same 403.  One helper rather than a second
 *  spelling per backend: two emissions of "evaluate a `requires`, deny with
 *  403" sitting next to each other is the two-truths problem this module
 *  exists to remove.
 *
 *  Every `requires`, not the leading run: a lifecycle gate is written in the
 *  header (`loom.requires-in-body`), so none stands after a statement that
 *  could have changed the row.
 *
 *  `null` / `undefined` (no such lifecycle action) yields an empty list, so
 *  every call site can use this unconditionally. */
export function lifecycleGates(action: OperationIR | null | undefined): RequiresStmtIR[] {
  return (action?.statements ?? []).filter((s): s is RequiresStmtIR => s.kind === "requires");
}

/** The aggregate shape `callerGates` reads — structural, so both the enriched
 *  and the bare `AggregateIR` satisfy it without this module importing either. */
export interface GatedAggregate {
  readonly operations: readonly OperationIR[];
  readonly creates?: readonly OperationIR[];
  readonly destroys?: readonly OperationIR[];
}

/**
 * EVERY `requires` gate an aggregate hoists out of the domain entity — the
 * operation gates plus both lifecycle gates, in one list.
 *
 * The per-site helpers above answer "which gates does THIS emission point
 * render"; this answers "what does the CALLING MODULE, as a whole, end up
 * containing" — which is the question an import/using collector asks, and the
 * one nobody was asking.  Ledger row `F2-CB-C7`: a `domainService` call inside a
 * `requires` gate rendered `Rules.fee(…)` into the route / service module while
 * that module's import block was derived only from the operation BODIES the
 * gates had just been hoisted OUT of — TS2304 on node, "cannot find symbol" on
 * java, `F821` on python, all from valid `.ddd` that generates and validates
 * clean.
 *
 * A collector that re-enumerates the gate sites itself goes stale the moment a
 * sixth one appears (the defect was born exactly that way), so the enumeration
 * lives here, beside the split that creates it.
 */
export function callerGates(agg: GatedAggregate): RequiresStmtIR[] {
  return [
    ...agg.operations.flatMap(operationGates),
    ...lifecycleGates(canonicalCreate(agg)),
    ...lifecycleGates(canonicalDestroy(agg)),
  ];
}

/** True when any lifecycle gate of `action` reads `currentUser` — so the caller
 *  must bind a principal before evaluating them.  Twin of
 *  `operationGatesUseCurrentUser`. */
export function lifecycleGatesUseCurrentUser(action: OperationIR | null | undefined): boolean {
  return lifecycleGates(action).some(stmtUsesCurrentUser);
}

/** True when any lifecycle gate of `action` reads the ROW (`this.<field>`, a
 *  value-object member of one, or a derived) — so the caller must bind the
 *  loaded aggregate as the gate's receiver.
 *
 *  A `destroy` gate may be principal-ONLY (`requires currentUser.permissions
 *  .contains(permissions.manage)`), and then the receiver binding is unused:
 *  `mix compile --warnings-as-errors` rejects an unused `record`, and a `const`
 *  bound for nothing reads as dead code on the others.  The load itself still
 *  has to happen — it is the 404 probe — so the question a backend asks is
 *  "bind it, or discard it", which is exactly this predicate.  (C1 of the
 *  M-T3.16 plan: the earlier attempt had no fixture that could observe this,
 *  because its every destroy guard happened to read a field.) */
export function lifecycleGatesReadRow(action: OperationIR | null | undefined): boolean {
  return lifecycleGates(action).some((g) => exprReadsRow(g.expr));
}

function exprReadsRow(e: ExprIR): boolean {
  let found = false;
  walkExprDeep(e, (node) => {
    if (
      node.kind === "ref" &&
      (node.refKind === "this-prop" ||
        node.refKind === "this-vo-prop" ||
        node.refKind === "this-derived")
    ) {
      found = true;
    }
  });
  return found;
}

/** True when the operation's REMAINING body (post-hoist) references
 *  `currentUser` — the predicate that decides whether the emitted domain
 *  method still needs a `currentUser` parameter.
 *
 *  Distinct from `operationUsesCurrentUser`, which answers the same question
 *  for the whole statement list (gates included) and is still the right
 *  predicate at a CALL site that has to decide whether to resolve a principal
 *  at all. */
export function operationBodyUsesCurrentUser(op: OperationIR): boolean {
  return operationBody(op).some(stmtUsesCurrentUser);
}

/** True when any hoisted gate of `op` references `currentUser` — so the caller
 *  must bind a principal before evaluating them. */
export function operationGatesUseCurrentUser(op: OperationIR): boolean {
  return operationGates(op).some(stmtUsesCurrentUser);
}

/** True when a workflow must bind a principal before its body runs — either
 *  the body itself names `currentUser`, or it calls an aggregate operation
 *  whose hoisted gate / remaining body does.
 *
 *  The second half is the one that is easy to miss, and every backend missed
 *  it in some form.  A `requires` gate is HOISTED out of the entity
 *  (`operationGates`), so the CALLER owns it — an inline `j.finish()` inside a
 *  workflow renders the gate at the call site.  A predicate that inspects only
 *  the workflow's OWN expressions therefore answers "no principal needed" for
 *  a body that is about to emit `currentUser.permissions…`, and the generated
 *  method names a symbol it never binds (javac `cannot find symbol`, CS0103).
 *
 *  Rides `walkWorkflowStmtsDeep` rather than a hand-rolled recursion
 *  (CLAUDE.md § "No hand-rolled IR walks"): the per-backend copies this
 *  replaces descended into `for-each` only, or `for-each` + `if-let`, so an
 *  op-call nested one level deeper than whatever the author remembered was
 *  invisible.  The shared walker enumerates every `WorkflowStmtIR` child kind
 *  and is `never`-checked, so a new statement kind cannot silently reopen the
 *  hole. */
export function workflowNeedsCurrentUser(
  wf: { statements: readonly WorkflowStmtIR[] },
  ctx: { aggregates: readonly { name: string; operations?: readonly OperationIR[] }[] },
): boolean {
  let found = false;
  for (const top of wf.statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (found) return;
      if (s.kind === "op-call") {
        const op = ctx.aggregates
          .find((a) => a.name === s.aggName)
          ?.operations?.find((o) => o.name === s.op);
        if (op && (operationBodyUsesCurrentUser(op) || operationGatesUseCurrentUser(op))) {
          found = true;
        }
        return;
      }
      walkWorkflowStmtExprsDeep(s, (e) => {
        if (exprUsesCurrentUser(e)) found = true;
      });
    });
    if (found) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Where an EVENT-SOURCED `create` gate can be enforced.
//
// Placement decides it, and the backends genuinely differ.  Phoenix evaluates a
// lifecycle gate in the CONTEXT function — `create_<agg>(attrs, current_user
// \\ nil)`, with the controller passing the real principal — so an ES create's
// `requires` is bound and enforced there like any other.  The other four render
// the ES create body into the domain `_init`, which has no principal in scope:
// `currentUser` is a free identifier, so the guard does not deny, it does not
// COMPILE (`error TS2304` / `cannot find symbol` / CS0103 / F821).
//
// So `loom.target-unsupported#lifecycle-guard-event-sourced` is a per-BACKEND refusal, not a
// property of event sourcing — the `#1442 → #1447/#1449` pattern, where a
// generic gate narrows as each backend gains support.
// ---------------------------------------------------------------------------

/** Backend platforms on which an event-sourced `create`'s `requires` gate is
 *  ENFORCEABLE (the gate is hoisted to a caller that binds a principal).  Read
 *  off the capability table's `stmt:requires@event-sourced-create` row. */
export const ES_CREATE_GATE_BACKENDS: ReadonlySet<string> = backendsSupporting(
  "stmt:requires@event-sourced-create",
);

/** The hosting backends that would render an ES create gate into a principal-less
 *  `_init` — empty when every host can enforce it.  Sorted, for stable wording. */
export function esCreateGateUnsupportedOn(backendPlatforms: Iterable<string>): string[] {
  return [...backendPlatforms].filter((p) => !ES_CREATE_GATE_BACKENDS.has(p)).sort();
}

const NUMERIC_LITS: ReadonlySet<string> = new Set(["int", "long", "decimal", "money"]);

/** Structural equality over two lowered expressions, ignoring source spans.
 *  Numeric literals compare by value (`0` and `0.00`), everything else by
 *  shape, so an enum or value-object default equals its restatement. */
function sameValue(a: ExprIR, b: ExprIR): boolean {
  if (a.kind === "literal" && b.kind === "literal") {
    if (NUMERIC_LITS.has(a.lit) && NUMERIC_LITS.has(b.lit)) {
      return Number(a.value) === Number(b.value);
    }
    return a.lit === b.lit && a.value === b.value;
  }
  const strip = (e: ExprIR): string =>
    JSON.stringify(e, (k, v) => (k === "origin" ? undefined : v));
  return strip(a) === strip(b);
}

/** The aggregate facts a create body is judged with. */
export interface CreateBodyHost {
  readonly fields: AggregateIR["fields"];
  readonly creates?: readonly OperationIR[];
  readonly persistedAs?: string;
}

/** True for an assignment that stores what the factory has already stored:
 *  `field := <same-named param>`, or `field := <default>` on a field the
 *  request does not carry (an empty parameter list takes every field from it).
 *  `refKind` tells the param from a `let` of its name. */
function restatesConstruction(s: StmtIR, create: OperationIR, host: CreateBodyHost): boolean {
  if (s.kind !== "assign" || s.target.segments.length !== 1) return false;
  const name = s.target.segments[0];
  if (s.value.kind === "ref" && s.value.refKind === "param" && s.value.name === name) return true;
  if (create.params.length === 0 || create.params.some((p) => p.name === name)) return false;
  const dflt = host.fields.find((f) => f.name === name)?.default;
  return dflt !== undefined && sameValue(dflt, s.value);
}

/** The statements of a state-based canonical `create` body, run on the
 *  constructed instance like an operation's: the create params are locals, and
 *  every field already holds its input, its default or its placeholder.  The
 *  `requires` gates are the caller's ({@link lifecycleGates}).  An assignment
 *  that restates what the factory stored is left out, unless an earlier
 *  statement may have changed the field since.  Empty for an event-sourced
 *  aggregate (its create body is the `_init` fold) and for an aggregate with no
 *  canonical create. */
export function createBodyStatements(agg: CreateBodyHost): StmtIR[] {
  if (agg.persistedAs === "eventLog") return [];
  const create = canonicalCreate(agg);
  if (!create) return [];
  const out: StmtIR[] = [];
  let changed = false;
  for (const s of create.statements) {
    if (s.kind === "requires") continue;
    if (!changed && restatesConstruction(s, create, agg)) continue;
    if (!CHECKING_STMT_KINDS.has(s.kind)) changed = true;
    out.push(s);
  }
  return out;
}

/** The statements that check, bind or announce, and store nothing. */
const CHECKING_STMT_KINDS: ReadonlySet<StmtIR["kind"]> = new Set(["precondition", "emit", "let"]);

/** The create body's statements that may change the new row.  Where there is
 *  one, the row's invariants hold at the end of the body and not before it. */
export function createBodyWrites(agg: CreateBodyHost): StmtIR[] {
  return createBodyStatements(agg).filter((s) => !CHECKING_STMT_KINDS.has(s.kind));
}

/** The canonical create's params its rendered body READS, in declaration
 *  order — the parameter list of the method (or the bindings of the context
 *  function) each backend runs {@link createBodyStatements} through.  Only the
 *  read ones, so no backend emits an unused parameter or binding (`tsc`
 *  `noUnusedParameters`, `mix compile --warnings-as-errors`). */
export function createBodyParams(agg: CreateBodyHost): ParamIR[] {
  const read = new Set<string>();
  for (const s of createBodyStatements(agg)) {
    walkStmtExprsDeep(s, (e) => {
      if (e.kind === "ref" && e.refKind === "param") read.add(e.name);
    });
  }
  return (canonicalCreate(agg)?.params ?? []).filter((p) => read.has(p.name));
}

/** True when the canonical create's REMAINING body (the rendered statements,
 *  the hoisted `requires` gates excluded) references `currentUser` — the
 *  predicate that decides whether the emitted create factory still takes a
 *  principal argument.  Twin of {@link operationBodyUsesCurrentUser}: an
 *  operation's body and a create's body read the principal the same way, so
 *  they are threaded the same way.  The gates are the caller's
 *  ({@link lifecycleGatesUseCurrentUser}). */
export function createBodyUsesCurrentUser(agg: CreateBodyHost): boolean {
  // An event-sourced create runs its whole body, whatever the create is called.
  const body =
    agg.persistedAs === "eventLog"
      ? (agg.creates?.[0]?.statements ?? []).filter((s) => s.kind !== "requires")
      : createBodyStatements(agg);
  return body.some(stmtUsesCurrentUser);
}

/** True when a workflow / handler body constructs (`let x = Agg.create(…)`) an
 *  aggregate whose create body reads `currentUser`, at any depth — the body
 *  must then bind a principal to pass the factory.  Complements
 *  {@link workflowNeedsCurrentUser}, which answers for the operations a body
 *  calls. */
export function bodyCreatesNeedCurrentUser(
  statements: readonly WorkflowStmtIR[],
  ctx: {
    aggregates: readonly ({ name: string } & CreateBodyHost)[];
  },
): boolean {
  let found = false;
  for (const top of statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (found || s.kind !== "factory-let") return;
      const agg = ctx.aggregates.find((a) => a.name === s.aggName);
      if (agg && createBodyUsesCurrentUser(agg)) found = true;
    });
  }
  return found;
}

/** True for a `requires` enrichment put on an operation: because of a masked
 *  field (`src/ir/enrich/mask-gates.ts`), the write of one or a lookup by one, or
 *  because of an operation it calls (`src/ir/enrich/called-gates.ts`).
 *  It is no gate the author chose for the operation. */
export const isDerivedGate = (s: {
  maskWriteOf?: string;
  maskLookup?: true;
  calledOp?: string;
}): boolean => s.maskWriteOf !== undefined || s.maskLookup === true || s.calledOp !== undefined;

/** The `requires` predicates that decide whether a caller may issue `op` AT
 *  ALL — what a frontend mirrors to hide an action trigger.  A mask WRITE gate
 *  (`maskWriteOf`, `src/ir/enrich/mask-gates.ts`) decides only whether this
 *  caller may change one masked field; a frontend learns that from the record it
 *  loaded (`maskedWrites`). */
export function operationActionGates(op: OperationIR): ExprIR[] {
  return op.statements
    .filter((s): s is RequiresStmtIR => s.kind === "requires" && s.maskWriteOf === undefined)
    .map((s) => s.expr);
}

/** `op`'s action gates when every one reads only `currentUser` and constants,
 *  or undefined when it has none or one reads anything else (a field of the
 *  record, a param).  Only such a gate can be decided in the browser, from the
 *  verified session claims; a frontend hides the trigger on it and keeps every
 *  other trigger visible, leaving the gate to the backend. */
export function clientActionGates(
  op: OperationIR,
  /** `currentUser.role` is read server-side only: the session probe does not
   *  carry it (a role taken from a tenant membership with no `role` claim). */
  serverOnlyRole = false,
): ExprIR[] | undefined {
  const gates = operationActionGates(op);
  // The system principal never drives a client: a gate that admits it is
  // the server's to decide.
  const shipped = gates.every((g) => readByClient(g, serverOnlyRole) && !readsSystemPrincipal(g));
  return gates.length > 0 && shipped ? gates : undefined;
}

/** What a person meets of the action gates of `op` that {@link clientActionGates}
 *  leaves to the server because they read `currentUser.isSystem`: each with that
 *  claim false (`gateForPerson`).  The reference frontend hides the trigger on
 *  them; the others keep it. */
export function personActionGates(op: OperationIR, serverOnlyRole = false): ExprIR[] | undefined {
  const gates = operationActionGates(op);
  if (!gates.some(readsSystemPrincipal)) return undefined;
  const asked = gates.map(gateForPerson);
  return asked.every((g) => readByClient(g, serverOnlyRole)) ? asked : undefined;
}

/** `gate` reads only the session and constants. */
function readByClient(gate: ExprIR, serverOnlyRole: boolean): boolean {
  let ok = true;
  walkExprDeep(gate, (e) => {
    if (e.kind === "ref" && e.refKind !== "current-user" && e.refKind !== "enum-value") ok = false;
    if (serverOnlyRole && isPrincipalRoleRead(e)) ok = false;
  });
  return ok;
}

function readsSystemPrincipal(gate: ExprIR): boolean {
  let reads = false;
  walkExprDeep(gate, (e) => {
    if (isPrincipalIsSystem(e)) reads = true;
  });
  return reads;
}

/** The request key whose PRESENCE conditions mask write gate `g` on `op`, or
 *  undefined when the gate applies unconditionally.  What `patch(…)` writes it
 *  writes only when the body carries the key (an absent key keeps the stored
 *  value), so the route evaluates the gate only then.  A field the same body
 *  writes another way too, by an assignment, a called operation or a stamp, is
 *  written whatever the body leaves out, and its gate always runs
 *  (`maskWriteIfSent`, set by `applyMaskWriteGates`).  The key is the param
 *  name, which on a merge-patch update is the field's name. */
export function maskWritePresenceParam(
  op: OperationIR,
  g: Pick<RequiresStmtIR, "maskWriteOf" | "maskWriteIfSent">,
): string | undefined {
  return g.maskWriteIfSent && isMergePatchUpdate(op) ? g.maskWriteOf : undefined;
}

/** The masked fields of `agg` that `op` writes on every call and that hold a value
 *  on every row.  The server answers such a field `null` only to a caller who may
 *  not read it, and refuses that caller the write (403) whatever it sends.  So a
 *  loaded record tells a frontend that the caller can never run `op`, and the
 *  mask itself stays on the server.  A field written only when the body carries it is
 *  none of them. */
export function maskedWrites(agg: Pick<AggregateIR, "fields">, op: OperationIR): string[] {
  return operationGates(op).flatMap((g) => {
    if (g.maskWriteOf === undefined || maskWritePresenceParam(op, g) !== undefined) return [];
    const f = agg.fields.find((x) => x.name === g.maskWriteOf);
    return f && !f.optional && f.type.kind !== "optional" ? [f.name] : [];
  });
}

/** The params of `op` a caller may leave out because a mask write gate guards
 *  them — on a merge-patch update, the masked fields (`maskWritePresenceParam`).
 *  A generated client form omits these inputs: a caller who cannot read the
 *  field has no value to show, and sending the key at all is refused (403),
 *  while an absent key keeps the stored value.  Empty for any other op. */
export function maskedPatchParams(op: OperationIR): Set<string> {
  const out = new Set<string>();
  for (const g of operationGates(op)) {
    const p = maskWritePresenceParam(op, g);
    if (p !== undefined) out.add(p);
  }
  return out;
}

/** A param of `op` only a caller its field's mask admits may send. */
export interface MaskedParam {
  name: string;
  /** What the mask asks of the session, where the session alone decides it: who
   *  reads the field when the record answers no value for it. */
  readable?: ExprIR;
}

/** The masked merge-patch keys of `op` (`maskedPatchParams`), for the reference
 *  frontend's form: it shows such an input to a caller who reads the field, and
 *  leaves the key out for everyone else. */
export function maskedParams(op: OperationIR, serverOnlyRole = false): MaskedParam[] {
  return operationGates(op).flatMap((g) => {
    const name = maskWritePresenceParam(op, g);
    if (name === undefined) return [];
    const readable = gateForPerson(g.expr);
    return [{ name, ...(readByClient(readable, serverOnlyRole) ? { readable } : {}) }];
  });
}

/** The params a generated client form for `op` asks for — every param but the
 *  masked merge-patch keys (`maskedPatchParams`), which the form leaves out. */
export function operationFormParams(op: OperationIR): ParamIR[] {
  const masked = maskedPatchParams(op);
  return masked.size === 0 ? op.params : op.params.filter((p) => !masked.has(p.name));
}
