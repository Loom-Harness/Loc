// The aggregate action a handler body runs, when the body does nothing else.
//
// A `commandHandler` / `queryHandler` whose whole body is one aggregate action
// (construct an aggregate, load one and run an operation on it, load one and
// remove it, load one and answer it, run a repository find, or answer a
// permission query) is that action behind a route: its route must run the
// action's gates, read the action's tenancy stance, honour the action's
// concurrency check and answer the action's statuses, exactly as the
// aggregate's own route for that action would.  The entry surface reads this
// to give such a route the action's entry kind, so every promise stated about
// the action (gates, tenant floor, If-Match, merge-patch) holds on the route
// whether `handlers` wrote the body or the author did.
//
// The answer is derived from the body's statements alone, never from which
// macro wrote it: an unfolded `handlers` body is the same action.  A
// body that does anything more (a second load, an emit, a `requires` of its
// own, a criterion read) is no single action and answers undefined.
//
// A one-action write (operation, destroy) is governed by its write gates and
// row scope, as the aggregate's own route for it is: the read policy does not
// decide it (`applyHandlerReadGates` leaves it out).

import { SOFT_DELETABLE } from "../../util/soft-delete.js";
import type {
  AggregateIR,
  BoundedContextIR,
  Bypassing,
  CommandHandlerIR,
  ExprIR,
  FindIR,
  OperationIR,
  QueryHandlerIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { PLAIN_FIND_FLAGS } from "../types/loom-ir.js";
import { listReadFind } from "./read-gates.js";
import { walkExprDeep } from "./walk.js";

/** The aggregate action a handler body is. */
export type HandlerAction =
  | { readonly kind: "create"; readonly aggregate: AggregateIR }
  | { readonly kind: "getById"; readonly aggregate: AggregateIR }
  | { readonly kind: "destroy"; readonly aggregate: AggregateIR }
  | {
      readonly kind: "operation" | "gateProbe";
      readonly aggregate: AggregateIR;
      readonly operation: OperationIR;
    }
  | { readonly kind: "find"; readonly aggregate: AggregateIR; readonly find: FindIR };

/** What {@link handlerAction} reads of the handler's context. */
export type HandlerActionContext = Pick<BoundedContextIR, "aggregates" | "repositories">;

/** The aggregate action `handler`'s body is, in `ctx`, or undefined when the
 *  body is not exactly one action. */
export function handlerAction(
  handler: CommandHandlerIR | QueryHandlerIR,
  ctx: HandlerActionContext,
): HandlerAction | undefined {
  // The read gate enrichment prepends for `policy { read X requires … }`
  // (`readGateOf`) is the by-id read's or find's own gate, not a step of the
  // body.
  const stmts = handler.statements.filter((s) => !(s.kind === "requires" && s.readGateOf));
  const aggNamed = (name: string): AggregateIR | undefined =>
    ctx.aggregates.find((a) => a.name === name && !a.isAbstract);
  // An abstract base has reads and no writes: its list and by-id reads answer
  // its subtypes' rows.
  const readNamed = (name: string): AggregateIR | undefined =>
    ctx.aggregates.find((a) => a.name === name);
  const [first, second, third, ...rest] = stmts;
  if (!first || rest.length > 0) return undefined;
  // The one three-statement shape: an operation whose union result is matched
  // and every variant answered as it is.
  if (third && !answersEveryVariant(handler, second, third)) return undefined;

  if (first.kind === "factory-let" && !second) {
    const aggregate = aggNamed(first.aggName);
    return aggregate && answersOrNothing(handler, first.name, "id")
      ? { kind: "create", aggregate }
      : undefined;
  }

  if (first.kind === "repo-let" && first.op === "select-many" && !second) {
    const aggregate = readNamed(first.aggName);
    const repo = ctx.repositories.find((r) => r.name === first.repoName);
    // A declared find is read by its name; a whole-collection read with no
    // criterion and no retrieval is the list read.
    const declared = repo?.finds.find((f) => f.name === first.method);
    const listRead = first.args.length === 0 && !first.synthCriterion && !first.retrievalName;
    const find =
      declared ?? (listRead ? (listReadFind(repo) ?? baseListFind(aggregate)) : undefined);
    return aggregate && find && answersOrNothing(handler, first.name)
      ? { kind: "find", aggregate, find }
      : undefined;
  }

  if (!isByIdLoad(first)) return undefined;
  const aggregate = second ? aggNamed(first.aggName) : readNamed(first.aggName);
  if (!aggregate) return undefined;
  const loaded = first.name;

  if (!second) {
    const can = canProbeOf(handler.returnValue, loaded);
    if (can) {
      const operation = aggregate.operations.find((o) => o.name === can.op);
      return can.aggName === aggregate.name && !aggregate.isAbstract && operation
        ? { kind: "gateProbe", aggregate, operation }
        : undefined;
    }
    return answersOrNothing(handler, loaded) && handler.returnValue
      ? { kind: "getById", aggregate }
      : undefined;
  }

  if (second.kind === "repo-delete") {
    return isRefTo(second.entity, loaded) && !handler.returnValue
      ? { kind: "destroy", aggregate }
      : undefined;
  }

  if (third && second.kind === "op-call" && second.target === loaded) {
    const operation = aggregate.operations.find((o) => o.name === second.op);
    return operation ? { kind: "operation", aggregate, operation } : undefined;
  }

  if (second.kind === "op-call" && second.target === loaded) {
    const operation = aggregate.operations.find((o) => o.name === second.op);
    if (!operation) return undefined;
    const answered = second.result?.name;
    const answers = handler.returnValue
      ? answered !== undefined && isRefTo(handler.returnValue, answered)
      : true;
    return answers ? { kind: "operation", aggregate, operation } : undefined;
  }
  return undefined;
}

/** `let r = o.op(…)  match r { <Variant> v => { return v } … }`: the handler
 *  answers the operation's result, each variant unchanged.  Lowering moves the
 *  arms' returns into the handler's return value, so the statement's arms are
 *  empty and the value is a `match` over the same local. */
function answersEveryVariant(
  handler: CommandHandlerIR | QueryHandlerIR,
  call: WorkflowStmtIR | undefined,
  match: WorkflowStmtIR,
): boolean {
  if (call?.kind !== "op-call" || !call.result || match.kind !== "variant-match") return false;
  const result = call.result.name;
  const answer = handler.returnValue;
  return (
    isRefTo(match.subject, result) &&
    !match.elseBody &&
    match.arms.every((a) => a.body.length === 0) &&
    answer?.kind === "match" &&
    isRefTo(answer.subject!, result) &&
    !answer.otherwise &&
    !!answer.variantArms?.every(
      (a) =>
        a.value.kind === "ref" && a.value.refKind === "match-binding" && a.value.name === a.binding,
    )
  );
}

/** The list read of an abstract base: its repository declares no `all` find
 *  (the subtypes' own finds answer the rows), so the action names it here. */
function baseListFind(aggregate: AggregateIR | undefined): FindIR | undefined {
  if (!aggregate?.isAbstract) return undefined;
  const row = { kind: "entity" as const, name: aggregate.name, declKind: "aggregate" as const };
  return {
    ...PLAIN_FIND_FLAGS,
    name: "all",
    params: [],
    returnType: { kind: "genericInstance", ctor: "paged", arg: row },
  };
}

/** The id a one-row action's handler loads its row by (`cmd.id` in
 *  `let o = Order.get(cmd.id)`), or undefined when it loads none. */
export function loadedById(handler: CommandHandlerIR | QueryHandlerIR): ExprIR | undefined {
  return handler.statements.find(isByIdLoad)?.args[0];
}

/** The operation whose command `handler` runs in: the one operation its body
 *  runs on a loaded row when it does nothing else but answer the result,
 *  including an expected-failure result returned arm by arm
 *  (`let r = o.op()  match r { V v => return v … }`, the body `handlers`
 *  writes for a `T or E` operation).  Names the command only: the route's
 *  entry kind is {@link handlerAction}'s. */
export function commandedOperation(
  handler: CommandHandlerIR | QueryHandlerIR,
  ctx: HandlerActionContext,
): string | undefined {
  const action = handlerAction(handler, ctx);
  if (action) return action.kind === "operation" ? action.operation.name : undefined;
  const [load, call, answer, ...rest] = handler.statements.filter(
    (s) => !(s.kind === "requires" && s.readGateOf),
  );
  if (!load || !isByIdLoad(load) || rest.length > 0) return undefined;
  if (call?.kind !== "op-call" || call.target !== load.name || !call.result) return undefined;
  const aggregate = ctx.aggregates.find((a) => a.name === load.aggName);
  if (!aggregate?.operations.some((o) => o.name === call.op)) return undefined;
  return answersEveryArm(handler, answer, call.result.name) ? call.op : undefined;
}

/** The body's `match` over `result` does nothing but return each arm's own
 *  binding: its statements are empty and the handler's answer is the value
 *  `match` over the same result, one binding per arm. */
function answersEveryArm(
  handler: CommandHandlerIR | QueryHandlerIR,
  stmt: WorkflowStmtIR | undefined,
  result: string,
): boolean {
  const r = handler.returnValue;
  if (stmt?.kind !== "variant-match" || r?.kind !== "match" || r.otherwise) return false;
  if (r.subject?.kind !== "ref" || r.subject.name !== result) return false;
  return (
    stmt.arms.every((arm) => arm.body.length === 0) &&
    (r.variantArms ?? []).every((arm) => arm.value.kind === "ref" && arm.value.name === arm.binding)
  );
}

/** `let o = Repo.getById(<one arg>)`: the by-id load every one-row action
 *  starts with. */
function isByIdLoad(
  s: WorkflowStmtIR,
): s is Extract<WorkflowStmtIR, { kind: "repo-let" }> & { op: "load" } {
  return (
    s.kind === "repo-let" &&
    s.op === "load" &&
    s.args.length === 1 &&
    (s.bypassRead === undefined || pastSoftDeleteAlone(s.bypassRead))
  );
}

/** The body answers nothing, the bound local, or (with `member`) that local's
 *  `member`. */
function answersOrNothing(
  handler: CommandHandlerIR | QueryHandlerIR,
  local: string,
  member?: string,
): boolean {
  const r = handler.returnValue;
  if (!r) return true;
  if (member === undefined) return isRefTo(r, local);
  return r.kind === "member" && r.member === member && isRefTo(r.receiver, local);
}

/** The load reaches a soft-deleted row and passes no other filter by: it is still the one
 *  row of the write, in the caller's tenant and scope. */
export const pastSoftDeleteAlone = (b: Bypassing | undefined): boolean =>
  b?.bypassAll !== true && b?.bypassCaps?.length === 1 && b.bypassCaps[0] === SOFT_DELETABLE;

function isRefTo(e: ExprIR, name: string): boolean {
  return e.kind === "ref" && e.name === name && e.refKind === "let";
}

/** The permission query a handler answers: `return <Record> { <field>: can
 *  o.op() }` over the loaded `o`, with that one field. */
function canProbeOf(
  r: ExprIR | undefined,
  loaded: string,
): { aggName: string; op: string } | undefined {
  const fields = r?.kind === "object" ? r.fields : undefined;
  if (fields?.length !== 1) return undefined;
  const v = fields[0]!.value;
  if (v.kind !== "paren" || !v.can) return undefined;
  return readsOnlyLocal(v.inner, loaded) ? v.can : undefined;
}

/** Whether every `let` reference `e` holds names `loaded` (the probe reads the
 *  loaded row and nothing else the body bound). */
function readsOnlyLocal(e: ExprIR, loaded: string): boolean {
  let ok = true;
  const visit = (x: ExprIR): void => {
    if (x.kind === "ref" && x.refKind === "let" && x.name !== loaded) ok = false;
  };
  walkExprDeep(e, visit);
  return ok;
}
