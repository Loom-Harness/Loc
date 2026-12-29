// Phase ⑥ — an operation's `requires` is judged at every call of it.
//
// A route, a handler and a workflow judge the gate of the operation they run
// (`src/ir/plan/gate-ladder.ts`).  An operation or a `create` that calls a
// sibling (`lift(q)`) owes the same: the called one's checks pass, or nothing
// of the request is stored.  Its `when` and `precondition`s stand in its own
// body; its `requires` does not, so this pass places it:
//
//   - ahead of the caller's body, where the call always happens and the gate
//     reads nothing the body has changed by then.  The gate, with the call's
//     arguments put in, joins the caller's own leading `requires`.  Whatever
//     runs the caller judges it, and `GET /{id}/can_<op>` answers it;
//   - at the call (`called.judged`) otherwise: in a branch, a loop or a lambda,
//     after a write the gate reads, or in a `create`, which a reaction runs
//     with none of its header's gates.
//
// An operation of a part is called the same way, and its gate reads the part: it leads
// where the part is one the row always has (`bill.move(c)`), and is judged at the call where
// a `get` may answer that there is none.  One over the caller or an argument leads in both.
//
// The gates of one call stay together, so none is judged in both places.  The
// gate a mask adds to the called operation is a `requires` like any other; one
// the caller leads with already is not repeated.
//
// Runs after `mask-gates.ts`, which adds gates, and before `exists-reads.ts`,
// which gives the lookups of a caller's gates their reads.  Idempotent: a call
// that has its `called` is left alone.

import { calledKey } from "../plan/called-operations.js";
import type {
  AggregateIR,
  BoundedContextIR,
  CalledOperation,
  ExprIR,
  OperationIR,
  StmtIR,
  TypeIR,
} from "../types/loom-ir.js";
import { exprUsesCurrentUser, stmtUsesCurrentUser } from "../types/queries.js";
import { asArgument } from "../util/argument.js";
import { operationBody, operationGates, type RequiresStmtIR } from "../util/op-gates.js";
import {
  callsOf,
  isOpCallExpr,
  isOpCallStmt,
  mayEnd,
  type OpCall,
  operationTakesCaller,
} from "../util/operation-calls.js";
import { rebindThis } from "../util/rebind-this.js";
import { mapExprChildren, walkExprDeep, walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";
import { exprKey } from "./mask-flow.js";

/** Members of the row by name, or every one. */
type Members = ReadonlySet<string> | "all";
const NONE: Members = new Set();
const join = (a: Members, b: Members): Members =>
  a === "all" || b === "all" ? "all" : new Set([...a, ...b]);
const meet = (a: Members, b: Members): boolean =>
  a === "all"
    ? b === "all" || b.size > 0
    : b === "all"
      ? a.size > 0
      : [...a].some((name) => b.has(name));

/** The members of the row `e` may read. */
function membersRead(e: ExprIR): Members {
  let out: Members = NONE;
  walkExprDeep(e, (n) => {
    if (n.kind === "ref" && n.refKind === "this-prop") out = join(out, new Set([n.name]));
    else if (
      n.kind === "this" ||
      (n.kind === "ref" && (n.refKind === "this-derived" || n.refKind === "this-vo-prop")) ||
      (n.kind === "call" && n.callKind === "function")
    )
      out = "all";
  });
  return out;
}

/** The members of the row `s` may write.  A called operation, and the fold of an event an
 *  event-sourced body raises, may write any. */
function membersWritten(s: StmtIR, eventSourced: boolean): Members {
  let out: Members = NONE;
  walkStmtsDeep(s, (n) => {
    if ("target" in n && typeof n.target === "object")
      out = join(out, new Set(n.target.segments.slice(0, 1)));
    if (isOpCallStmt(n) || (n.kind === "emit" && eventSourced)) out = "all";
  });
  walkStmtExprsDeep(s, (e) => {
    if (isOpCallExpr(e)) out = "all";
  });
  return out;
}

/** What a gate judged earlier than its call may be computed from: it answers the same
 *  wherever it stands, and raises nothing the body would not. */
function movable(e: ExprIR): boolean {
  let all = true;
  walkExprDeep(e, (n) => {
    all &&= n.kind === "ref" ? MOVABLE_REFS.has(n.refKind) : MOVABLE.has(n.kind) && !isClockRead(n);
  });
  return all;
}

const MOVABLE_REFS: ReadonlySet<string> = new Set([
  "param",
  "this-prop",
  "this-derived",
  "enum-value",
  "current-user",
]);
const MOVABLE: ReadonlySet<ExprIR["kind"]> = new Set([
  "literal",
  "id",
  "this",
  "member",
  "paren",
  "unary",
  "binary",
  "ternary",
  "coalesce",
]);
const isClockRead = (e: ExprIR): boolean => e.kind === "literal" && e.lit === "now";

/** `e` with every name it binds (a lambda's parameter, the row of an `exists`) called by
 *  `name` instead. */
function renameBound(e: ExprIR, name: (bound: string) => string): ExprIR {
  const mapped = mapExprChildren(e, (c) => renameBound(c, name));
  if (mapped.kind === "lambda") return { ...mapped, param: name(mapped.param) };
  if (mapped.kind === "exists") return { ...mapped, binding: name(mapped.binding) };
  if (mapped.kind === "ref" && (mapped.refKind === "lambda" || mapped.refKind === "row"))
    return { ...mapped, name: name(mapped.name) };
  return mapped;
}

/** Two gates with one key ask the same, whatever they call the rows they look at. */
function gateKey(e: ExprIR): string {
  const order = new Map<string, string>();
  return exprKey(
    renameBound(e, (n) => {
      const known = order.get(n) ?? `$${order.size}`;
      order.set(n, known);
      return known;
    }),
  );
}

const PLAIN: ReadonlySet<ExprIR["kind"]> = new Set(["literal", "ref", "id", "this", "member"]);

/** `e` with `value` of each reference it answers for in that place. */
function replaceRefs(e: ExprIR, value: (name: string, kind: string) => ExprIR | undefined): ExprIR {
  if (e.kind === "ref") {
    const v = value(e.name, e.refKind);
    if (v) return PLAIN.has(v.kind) || v.kind === "paren" ? v : { kind: "paren", inner: v };
  }
  return mapExprChildren(e, (c) => replaceRefs(c, value));
}

const isNull = (e: ExprIR): boolean => e.kind === "literal" && e.lit === "null";

/** What the operations a body calls are looked up in. */
interface Callees {
  /** The operation a call names (`calledKey`). */
  calleeOf: (name: string) => OperationIR | undefined;
  /** The derived members of what it runs on. */
  derivedOf: (call: OpCall) => ReadonlyMap<string, ExprIR>;
}

/** What the body has done by the statement being read. */
interface Before {
  readonly eventSourced: boolean;
  /** The value of each `let`, in terms of the parameters and the row; none where it cannot
   *  be said earlier. */
  readonly lets: Map<string, ExprIR | undefined>;
  written: Members;
  /** An earlier statement may have ended the body. */
  mayEnd: boolean;
}

/** Whether `e` reads something that may be absent.  The body may have ruled that out by the
 *  call, and a gate ahead of the body has not. */
function mayBeAbsent(e: ExprIR, params: OperationIR["params"]): boolean {
  let absent = false;
  walkExprDeep(e, (n) => {
    if (n.kind === "member") absent ||= n.memberType.kind === "optional";
    if (n.kind !== "ref") return;
    const declared = n.refKind === "param" && params.find((p) => p.name === n.name)?.type;
    absent ||= n.type?.kind === "optional" || (declared && declared.kind === "optional") || false;
  });
  return absent;
}

/** `gate` of an operation of a part, read off the part `call` names.  Undefined where it
 *  reads one that may not be there: a `get` answers that first. */
function onPart(
  gate: ExprIR,
  call: OpCall,
  derived: ReadonlyMap<string, ExprIR>,
): ExprIR | undefined {
  if (!("on" in call) || call.on.kind === "this") return gate;
  const reads = membersRead(gate) === "all" || (membersRead(gate) as Set<string>).size > 0;
  let present = true;
  walkExprDeep(call.on, (n) => {
    const type = n.kind === "ref" ? n.type : n.kind === "member" ? n.memberType : undefined;
    present &&= n.kind !== "ref" || n.refKind === "this-prop";
    present &&= type?.kind !== "optional";
  });
  if (reads && !present) return undefined;
  const part: TypeIR = { kind: "entity", name: call.part, declKind: "part" };
  return rebindThis(gate, call.on, part, derived);
}

/** `gate` of `op` as `caller` may judge it before its body, or undefined. */
function ahead(
  gate: RequiresStmtIR,
  op: OperationIR,
  call: OpCall,
  caller: OperationIR,
  before: Before,
  derived: ReadonlyMap<string, ExprIR>,
): RequiresStmtIR | undefined {
  const taken = new Set<string>();
  for (const a of [...call.args, ...("on" in call ? [call.on] : []), ...before.lets.values()])
    walkExprDeep(a, (n) => {
      if (n.kind === "ref") taken.add(n.name);
    });
  // A name the gate binds must not catch one of the arguments.
  const clear = (n: string): string => (taken.has(n) ? clear(`${n}_`) : n);
  const asked = onPart(renameBound(gate.expr, clear), call, derived);
  if (!asked) return undefined;
  let sound = true;
  const expr = replaceRefs(asked, (name, kind) => {
    if (kind !== "param") return undefined;
    const at = op.params.findIndex((p) => p.name === name);
    const arg = call.args[at];
    const value = arg && replaceRefs(arg, (n, k) => (k === "let" ? before.lets.get(n) : undefined));
    // A `let` with no value earlier is left standing, which `movable` refuses.
    const absent = value && mayBeAbsent(value, caller.params);
    if (
      !value ||
      isNull(value) ||
      !movable(value) ||
      (absent && op.params[at]!.type.kind !== "optional")
    ) {
      sound = false;
      return undefined;
    }
    return asArgument(value, op.params[at]!.type);
  });
  if (!sound || meet(membersRead(expr), before.written)) return undefined;
  return { ...gate, expr: structuredClone(expr) };
}

/** `s` with `called` answered for each operation call of it, in the order of {@link callsOf}. */
function withCalled(s: StmtIR, called: readonly (CalledOperation | undefined)[]): StmtIR {
  if (!called.some((c) => c !== undefined)) return s;
  const copy = structuredClone(s);
  callsOf(copy).forEach(({ call }, i) => {
    if (called[i]) call.called = called[i];
  });
  return copy;
}

/** `op`, a body of an aggregate or a part, with the gates of what it calls placed. */
function placed(
  op: OperationIR,
  { calleeOf, derivedOf }: Callees,
  opts: {
    eventSourced: boolean;
    leads: boolean;
    /** Whether the gates of an operation may still grow: it is on the way round a circle. */
    open?: (name: string) => boolean;
  },
): OperationIR {
  const lead = opts.leads ? [...operationGates(op)] : [];
  // A gate that runs only when the request carries a field answers for no call.
  const keys = new Set(lead.flatMap((g) => (g.maskWriteIfSent ? [] : [gateKey(g.expr)])));
  const before: Before = {
    eventSourced: opts.eventSourced,
    lets: new Map(),
    written: NONE,
    mayEnd: false,
  };
  let changed = false;
  const body = (opts.leads ? operationBody(op) : op.statements).map((s) => {
    const calls = callsOf(s);
    const writes = membersWritten(s, opts.eventSourced);
    const called = calls.map(({ call, always }): CalledOperation | undefined => {
      if (call.called) return undefined;
      const name = calledKey(call);
      const callee = calleeOf(name);
      const gates = callee ? operationGates(callee) : [];
      if (callee && opts.open?.(name)) {
        changed = true;
        return { judged: true };
      }
      if (!callee || gates.length === 0) return undefined;
      // What another call of the statement does first is not followed.
      const alone = calls.length === 1 && always && !before.mayEnd;
      // A gate the caller leads with holds for a call that may not happen, or not first, only
      // while nothing it reads can have changed: by an earlier turn of a loop or another call
      // of the same statement too.
      const at = alone ? before : { ...before, written: join(before.written, writes) };
      const moved = opts.leads
        ? gates.map((g) => ahead(g, callee, call, op, at, derivedOf(call)))
        : [];
      const judged = (g: RequiresStmtIR | undefined): boolean =>
        g !== undefined && (alone || keys.has(gateKey(g.expr)));
      changed = true;
      if (moved.length < gates.length || !moved.every(judged)) return { judged: true };
      for (const g of moved) {
        if (keys.has(gateKey(g!.expr))) continue;
        keys.add(gateKey(g!.expr));
        const { maskWriteIfSent: _, ...always } = g!;
        lead.push({ ...always, calledOp: g!.calledOp ?? name });
      }
      return undefined;
    });
    if (s.kind === "let") {
      const value = replaceRefs(s.expr, (n, k) => (k === "let" ? before.lets.get(n) : undefined));
      const says = movable(value) && !meet(membersRead(value), before.written);
      before.lets.set(s.name, says ? value : undefined);
    }
    before.written = join(before.written, writes);
    before.mayEnd ||= mayEnd(s);
    return withCalled(s, called);
  });
  if (!changed) return op;
  return { ...op, statements: opts.leads ? [...lead, ...body] : body };
}

/** The caller `op`'s own body reads, calls included. */
const readsCaller = (
  op: OperationIR,
  reads: ReadonlySet<string>,
  calleeOf: (name: string) => OperationIR | undefined,
): boolean =>
  operationBody(op).some(
    (s) =>
      stmtUsesCurrentUser(s) ||
      callsOf(s).some(
        ({ call }) =>
          reads.has(calledKey(call)) ||
          (call.called?.judged === true &&
            operationGates(calleeOf(calledKey(call))!).some((g) => exprUsesCurrentUser(g.expr))),
      ),
  );

/** `op` with the caller handed to each operation it calls that reads it. */
function handingCaller(
  op: OperationIR,
  reads: ReadonlySet<string>,
  calleeOf: (name: string) => OperationIR | undefined,
): OperationIR {
  const statements = op.statements.map((s) =>
    withCalled(
      s,
      callsOf(s).map(({ call }) => {
        const name = calledKey(call);
        const callee = calleeOf(name);
        if (!callee) return undefined;
        const gates = operationGates(callee);
        const judged = call.called?.judged === true && gates.length > 0;
        const caller =
          reads.has(name) || (judged && gates.some((g) => exprUsesCurrentUser(g.expr)));
        const now: CalledOperation = {
          ...(judged ? { judged } : {}),
          ...(caller ? { readsCaller: true } : {}),
        };
        return JSON.stringify(now) === JSON.stringify(call.called ?? {}) ? undefined : now;
      }),
    ),
  );
  return statements.every((s, i) => s === op.statements[i]) ? op : { ...op, statements };
}

/** `agg` with the `requires` of every operation a body of it calls judged. */
export function applyCalledGates<A extends AggregateIR>(agg: A): A {
  const declared = [
    ...agg.operations.map((op) => [op.name, op] as const),
    ...agg.parts.flatMap((p) =>
      p.operations.map((op) => [calledKey({ part: p.name, name: op.name }), op] as const),
    ),
  ];
  const bodies = [...declared.map(([, op]) => op), ...agg.creates];
  if (!bodies.some((op) => op.statements.some((s) => callsOf(s).length > 0))) return agg;
  const eventSourced = agg.persistedAs === "eventLog";

  // A called operation is placed before its caller, which takes on the gates it leads with.
  // Where calls go round, the one that closes the circle is judged at the call.
  const done = new Map<string, OperationIR>(declared);
  const calleeOf = (name: string) => done.get(name);
  const derived = new Map(
    agg.parts.map((p) => [p.name, new Map(p.derived.map((d) => [d.name, d.expr]))] as const),
  );
  const none: ReadonlyMap<string, ExprIR> = new Map();
  const callees: Callees = {
    calleeOf,
    derivedOf: (call) => ("part" in call ? derived.get(call.part) : undefined) ?? none,
  };
  const entered = new Set<string>();
  const open = new Set<string>();
  const place = (name: string): void => {
    const op = done.get(name);
    if (!op || entered.has(name)) return;
    entered.add(name);
    open.add(name);
    for (const s of op.statements) for (const { call } of callsOf(s)) place(calledKey(call));
    done.set(name, placed(op, callees, { eventSourced, leads: true, open: (n) => open.has(n) }));
    open.delete(name);
  };
  for (const [name] of declared) place(name);

  const creates = agg.creates.map((c) => placed(c, callees, { eventSourced, leads: false }));
  const reads = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    const now = { operations: agg.operations.map((op) => done.get(op.name)!) };
    for (const [name, op] of done) {
      const hands = readsCaller(op, reads, calleeOf) || operationTakesCaller(op, now);
      if (reads.has(name) || !hands) continue;
      reads.add(name);
      grew = true;
    }
  }
  const handed = (name: string): OperationIR => handingCaller(done.get(name)!, reads, calleeOf);
  return {
    ...agg,
    operations: agg.operations.map((op) => handed(op.name)),
    parts: agg.parts.map((p) =>
      p.operations.length === 0
        ? p
        : {
            ...p,
            operations: p.operations.map((op) =>
              handed(calledKey({ part: p.name, name: op.name })),
            ),
          },
    ),
    creates: creates.map((c) => handingCaller(c, reads, calleeOf)),
  };
}

type PermissionQuery = Extract<ExprIR, { kind: "paren" }> & {
  can: NonNullable<Extract<ExprIR, { kind: "paren" }>["can"]>;
};

function inAppExistsIn(e: ExprIR): boolean {
  let found = false;
  walkExprDeep(e, (n) => (found ||= n.kind === "exists"));
  return found;
}

/** A permission query `can o.ship()` with the gates `ship` leads with for what it calls.  One
 *  that reads a parameter the query was not given is left to the call. */
function canWithCalled(e: PermissionQuery, agg: AggregateIR): ExprIR {
  const op = agg.operations.find((o) => o.name === e.can.op);
  const type = e.can.on.kind === "ref" ? e.can.on.type : undefined;
  if (e.can.called || !op || !type) return e;
  const derived = new Map(agg.derived.map((d) => [d.name, d.expr] as const));
  const terms = operationGates(op).flatMap((g): ExprIR[] => {
    // A handler that answers `can` reads no other row: the call decides an `exists`.
    if (g.calledOp === undefined || inAppExistsIn(g.expr)) return [];
    let given = true;
    const bound = replaceRefs(g.expr, (name, kind) => {
      if (kind !== "param") return undefined;
      const arg = e.can.args[op.params.findIndex((p) => p.name === name)];
      if (!arg) given = false;
      return arg;
    });
    return given ? [rebindThis(bound, e.can.on, type, derived)] : [];
  });
  if (terms.length === 0) return e;
  const inner = terms.reduce<ExprIR>(
    (left, term) => ({
      kind: "binary",
      op: "&&",
      left,
      right: { kind: "paren", inner: term },
      leftType: BOOL,
      rightType: BOOL,
      resultType: BOOL,
    }),
    { kind: "paren", inner: e.inner },
  );
  return { ...e, inner, can: { ...e.can, called: true } };
}

const BOOL: TypeIR = { kind: "primitive", name: "bool" };

const isPermissionQuery = (v: object): v is PermissionQuery =>
  "kind" in v && v.kind === "paren" && "can" in v && v.can !== undefined;

/** `value`, bodies of a context, with every permission query in it answered by
 *  {@link canWithCalled}. */
function withCalledCans<T>(
  value: T,
  aggregate: (of: PermissionQuery) => AggregateIR | undefined,
): T {
  if (Array.isArray(value)) {
    const out = value.map((v) => withCalledCans(v, aggregate));
    return out.every((v, i) => v === value[i]) ? value : (out as T);
  }
  if (typeof value !== "object" || value === null) return value;
  if (isPermissionQuery(value)) {
    const agg = aggregate(value);
    return agg ? (canWithCalled(value, agg) as T) : value;
  }
  const entries = Object.entries(value).map(
    ([k, v]) => [k, k === "origin" ? v : withCalledCans(v, aggregate)] as const,
  );
  return entries.every(([k, v]) => v === value[k as keyof T])
    ? value
    : (Object.fromEntries(entries) as T);
}

/** `contexts`, one system's, with the `requires` of every operation a body of its row calls
 *  judged ({@link applyCalledGates}), in the answer of `can` too. */
export function applyCalledOperationGates<C extends BoundedContextIR>(contexts: C[]): C[] {
  const placedIn = contexts.map((ctx) => {
    const aggregates = ctx.aggregates.map(applyCalledGates);
    return aggregates.every((a, i) => a === ctx.aggregates[i]) ? ctx : { ...ctx, aggregates };
  });
  const all = placedIn.flatMap((c) => c.aggregates);
  const inContext = (name: string | undefined, agg: string): AggregateIR | undefined =>
    placedIn.find((c) => c.name === name)?.aggregates.find((a) => a.name === agg);
  const leads = (op: OperationIR): boolean =>
    operationGates(op).some((g) => g.calledOp !== undefined);
  if (!all.some((a) => a.operations.some(leads))) return placedIn;
  return placedIn.map((ctx) => {
    const aggregate = ({ can }: PermissionQuery) => {
      const type = can.on.kind === "ref" ? can.on.type : undefined;
      return (
        inContext(type?.kind === "entity" ? type.context : undefined, can.aggName) ??
        inContext(ctx.name, can.aggName) ??
        all.find((a) => a.name === can.aggName)
      );
    };
    return {
      ...ctx,
      queryHandlers: withCalledCans(ctx.queryHandlers, aggregate),
      commandHandlers: withCalledCans(ctx.commandHandlers, aggregate),
      workflows: withCalledCans(ctx.workflows, aggregate),
      domainServices: withCalledCans(ctx.domainServices, aggregate),
    };
  });
}
