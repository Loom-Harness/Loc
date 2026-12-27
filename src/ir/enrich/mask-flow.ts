// The label flow of a hidden field: which `mask unless` and `secret` members a
// value was computed from.
//
// A value's label is the set of hidden members it carries, each with the
// predicate a caller must satisfy to read it.  No caller satisfies a `secret`
// one (`NOBODY`).  It flows through every operator
// (`pay > 100` is as hidden as `pay`), through a `let`, and through a call: a
// called body is entered with the caller's labels on its parameters, so its
// result carries what the body reads of the row and what the arguments carried
// into it.  A record built in the body keeps a label per field.
//
// A branch on a labelled value labels the result, since
// `pay > 100 ? "high" : "low"` answers the comparison.  The exception is a
// branch that decides whether a call is refused, and with which declared
// error: that is a rule's outcome, like a `precondition`'s, and may depend on
// a masked value.  The error's own fields are labelled like any other value.
//
// An answer is judged for the caller it goes to, never for the principal a `with`
// block runs as.  The rule is held in two places, and neither covers the other:
// here a model is refused when a body answers a value its caller may not read
// (`judgesOther` marks such a block); at run time a refused rule answers no
// `params` from such a block (`withoutParams`), and elsewhere `answerMayCarry`
// (`kit/node/platform/obs/als.ts`) decides by who is asking whether they carry one.
//
// Nothing is stored on the IR (Derive, don't stamp): a label is computed where
// it is asked for.
//
// Every switch is exhaustive: a new expression or statement kind does not
// compile until it says how a label passes through it.

import { COPY_WITH, LIST_PLUS_ITEM, PART_GET } from "../../util/collection-ops.js";
import type {
  ApplyIR,
  DomainServiceOperationIR,
  ExprIR,
  FunctionIR,
  OperationIR,
  ParamIR,
  ReturnTag,
  StmtIR,
  TypeIR,
  ValueObjectIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { isListPlusItem } from "../util/collection-op-site.js";
import { lineageInputs } from "../util/lineage-inputs.js";
import { ruleParamRefs } from "../util/rule-params.js";
import { walkExprChildren } from "../util/walk.js";

/** Masked member key → the predicate that reveals it, in first-read order. */
export type Label = ReadonlyMap<string, ExprIR>;

/** What reveals a `secret`: nothing does. */
export const NOBODY: ExprIR = { kind: "literal", lit: "bool", value: "false" };

/** True for the predicate no caller satisfies. */
export const revealsToNobody = (pred: ExprIR): boolean =>
  pred.kind === "literal" && pred.lit === "bool" && pred.value === "false";

/** What an expression's names resolve against.  An `owner` is the entity a
 *  body belongs to or a value is typed as; undefined names the entity the
 *  asked expression itself belongs to. */
export interface FlowScope {
  /** The label of one member read off `owner`. */
  memberLabel: (owner: string | undefined, member: string) => Label;
  functionOf: (owner: string | undefined, name: string) => FunctionIR | undefined;
  /** Set where `exposed(…)` hides nothing, in any body entered too: the asker
   *  records that a value left, and a waiver accepts that it does. */
  unwaived?: true;
}

/** What a routed body's names resolve against on top of that. */
export interface BodyScope extends FlowScope {
  operationOf: (owner: string, name: string) => OperationIR | undefined;
  serviceOf: (service: string, op: string) => DomainServiceOperationIR | undefined;
  valueObjectOf: (name: string) => ValueObjectIR | undefined;
  workflowFunctionOf: (workflow: string, name: string) => FunctionIR | undefined;
  /** Every hidden member inside `owner`, for an exit that takes it whole. */
  contentOf: (owner: string) => Label;
  /** Whether a result variant is a declared `error`. */
  isError: (tag: string) => boolean;
  /** The contained part member `member` of `owner` holds. */
  partOf: (owner: string, member: string) => string | undefined;
  /** Every field of a row of `projection` with what a mask nulls on it;
   *  undefined when none does.  The row is computed for the principal that
   *  reads it. */
  rowOf: (projection: string) => ReadonlyMap<string, Label> | undefined;
}

/** Where a body puts a value that outlives the call, for somebody else to
 *  read: a stored field, an event, or something outside the model. */
export interface MaskStore {
  exit: "field" | "newRow" | "state" | "event" | "send" | "resource" | "remoteApi" | "port";
  /** The entity, event, record, workflow or outside name that takes it. */
  owner: string;
  /** The field it lands in; absent where the taker declares none. */
  field?: string;
  /** The called body it is written in; absent when the asked body writes it. */
  at?: string;
  /** What the value was computed from. */
  carried: Label;
  /** The value is a whole row, `snapshot(row)`. */
  snapshot?: true;
  /** For an assignment, the hidden values among its recorded inputs
   *  (`lineageInputs`), which the lineage of a `provenanced` field lists. */
  named?: Label;
  /** An assignment that puts the value beside the ones already there (`xs += x`,
   *  `xs := xs + x`), not in their place. */
  adds?: true;
  /** For `callerWrites`: the fields of the parts built into the value. */
  built?: readonly BuiltField[];
}

/** What a body does besides answering. */
export interface MaskSinks {
  store: (s: MaskStore) => void;
  /** An `exposed(…)` the body reaches, with what it waives. */
  accept: (e: ExprIR, waived: Label) => void;
}

/** The key a contained part's masked member is tracked under: the part name
 *  qualifies it, so it never collides with a root member name. */
export function partMemberKey(part: string, member: string): string {
  return `${part}.${member}`;
}

/** The entity `t` names, through any optional. */
export function entityNameOf(t: TypeIR | undefined): string | undefined {
  let cur = t;
  while (cur?.kind === "optional") cur = cur.inner;
  return cur?.kind === "entity" ? cur.name : undefined;
}

/** The record `t` names, an entity or a value object, through any optional. */
function holderNameOf(t: TypeIR | undefined): string | undefined {
  let cur = t;
  while (cur?.kind === "optional") cur = cur.inner;
  return cur?.kind === "entity" || cur?.kind === "valueobject" ? cur.name : undefined;
}

export const withoutOrigin = (k: string, v: unknown): unknown => (k === "origin" ? undefined : v);

/** The structural identity of an expression, source position aside. */
export const exprKey = (e: ExprIR): string => JSON.stringify(e, withoutOrigin);

/** `a && b` → its terms. */
export function conjunctsOf(e: ExprIR): ExprIR[] {
  if (e.kind === "paren") return conjunctsOf(e.inner);
  return e.kind === "binary" && e.op === "&&"
    ? [...conjunctsOf(e.left), ...conjunctsOf(e.right)]
    : [e];
}

// ── Values ───────────────────────────────────────────────────────────────────

/** A value's label, and one per field when it is a record built in the body. */
interface Flow {
  own: Label;
  fields?: ReadonlyMap<string, Flow>;
  /** The fields of the parts built into it, nested ones included. */
  built?: readonly BuiltField[];
}

const NONE: Label = new Map();
const CLEAN: Flow = { own: NONE };

function union(...labels: Label[]): Label {
  const live = labels.filter((l) => l.size > 0);
  if (live.length <= 1) return live[0] ?? NONE;
  const out = new Map<string, ExprIR>();
  for (const l of live) for (const [k, pred] of l) if (!out.has(k)) out.set(k, pred);
  return out;
}

/** Everything the value carries, whichever field holds it. */
const whole = (v: Flow): Label => union(v.own, ...[...(v.fields?.values() ?? [])].map(whole));

/** `v` with the parts built into any of `from` built into it too. */
function withBuilt(v: Flow, ...from: readonly Flow[]): Flow {
  const built = from.flatMap((x) => x.built ?? []);
  return built.length > 0 ? { ...v, built } : v;
}

const plus = (v: Flow, l: Label): Flow => ({ ...v, own: union(v.own, l) });

/** The value of either of two branches. */
function either(a: Flow, b: Flow): Flow {
  if (!a.fields && !b.fields) return withBuilt({ own: union(a.own, b.own) }, a, b);
  if (!a.fields || !b.fields) return withBuilt({ own: union(whole(a), whole(b)) }, a, b);
  const fields = new Map(a.fields);
  for (const [k, v] of b.fields) fields.set(k, either(fields.get(k) ?? CLEAN, v));
  return withBuilt({ own: union(a.own, b.own), fields }, a, b);
}

// ── Frames ───────────────────────────────────────────────────────────────────

interface Frame {
  scope: FlowScope;
  /** Set for a routed body, whose calls enter operations and services. */
  body?: BodyScope;
  owner: string | undefined;
  locals: ReadonlyMap<string, Flow>;
  /** The bodies being entered, so a recursive one ends. */
  entered: ReadonlySet<string>;
  /** The predicates the present caller is known to satisfy here; undefined
   *  where the value is asked for whoever reads it later. */
  held?: ReadonlySet<string>;
  /** Set inside a block that runs as another principal or in another tenant: a
   *  gate there says nothing of the caller. */
  judgesOther?: true;
  /** What the branches entered so far were decided by: whatever is written
   *  here tells it. */
  decidedBy: Label;
  /** Locals bound to a contained part, by the part's name. */
  parts: ReadonlyMap<string, string>;
  sinks?: MaskSinks;
  /** The called body being read; undefined in the asked one. */
  at?: string;
  /** Set where the label asked for is what the caller sent, which `exposed(…)`
   *  says nothing about: it accepts that a value is read. */
  callerSent?: true;
  /** The fields of the stored part, or list of them, that a member holds; set with
   *  `callerSent`. */
  storedPart?: (owner: string | undefined, member: string) => readonly BuiltField[];
  /** The expression of a derived member; set with `callerSent`. */
  derivedOf?: (owner: string | undefined, member: string) => ExprIR | undefined;
  /** Set where `exposed(…)` hides nothing: an input of a lineage is recorded
   *  whatever a waiver around it accepts. */
  raw?: true;
  /** Set on what a call hands to something outside the model. */
  outside?: true;
  /** Told of a labelled argument an entered rule names in its `params`. */
  echo?: (carried: Label) => void;
  /** Told of the value an early `fail` in a workflow or handler body answers
   *  with: the body stops there, so its `returnValue` never carries it. */
  fail?: (carried: Label) => void;
}

function withLocal(f: Frame, name: string, v: Flow): Frame {
  return { ...f, locals: new Map(f.locals).set(name, v) };
}

/** `f` inside a branch `selects` decided. */
const inBranch = (f: Frame, selects: Label): Frame =>
  selects.size > 0 ? { ...f, decidedBy: union(f.decidedBy, selects) } : f;

/** Report a value written where somebody else reads it. */
function store(f: Frame, to: Omit<MaskStore, "carried" | "at">, v: Flow, taken?: ExprIR): void {
  if (!f.sinks) return;
  const outside = to.exit === "resource" || to.exit === "remoteApi" || to.exit === "port";
  const content = taken ? contentTaken(taken, f, outside) : NONE;
  const carried = union(whole(v), content, f.decidedBy);
  const built = f.callerSent && v.built?.length ? { built: v.built } : {};
  if (carried.size > 0 || (to.named?.size ?? 0) > 0 || "built" in built) {
    f.sinks.store({ ...to, ...(f.at ? { at: f.at } : {}), carried, ...built });
  }
}

/** The hidden values the lineage of an assigned expression would list: those of
 *  each recorded input, a list or part with everything inside it. */
function namedIn(e: ExprIR, f: Frame): Label {
  const asked: Frame = { ...f, raw: true, sinks: undefined, echo: undefined };
  return union(
    ...lineageInputs(e).map((x) => union(whole(flowOf(x, asked)), contentTaken(x, asked))),
  );
}

/** What is hidden inside an entity handed over whole: no response serializer
 *  runs at an exit that takes one.  A value object keeps its declaration, and
 *  so its `secret` fields, inside the model; `outside` nothing reads it. */
function contentTaken(e: ExprIR, f: Frame, outside = false): Label {
  if (e.kind === "paren")
    return e.exposed && !f.scope.unwaived ? NONE : contentTaken(e.inner, f, outside);
  if (e.kind === "this") return f.owner === undefined ? NONE : (f.body?.contentOf(f.owner) ?? NONE);
  let t: TypeIR | undefined =
    e.kind === "ref"
      ? e.type
      : e.kind === "member"
        ? e.memberType
        : e.kind === "call" || e.kind === "method-call"
          ? e.resultType
          : undefined;
  while (t?.kind === "optional" || t?.kind === "array")
    t = t.kind === "optional" ? t.inner : t.element;
  return t?.kind === "entity" || (outside && t?.kind === "valueobject")
    ? (f.body?.contentOf(t.name) ?? NONE)
    : NONE;
}

/** The entity field an assignment path lands in: a member of the body's own
 *  entity, or of a contained part reached through it or through a local. */
function landsIn(f: Frame, segments: readonly string[]): { owner: string; field: string } {
  let owner = f.owner ?? "";
  let [field = "", ...rest] = segments;
  const local = f.parts.get(field);
  if (local !== undefined && rest.length > 0) {
    owner = local;
    [field = "", ...rest] = rest;
  }
  for (const next of rest) {
    const part = f.body?.partOf(owner, field);
    if (part === undefined) break;
    owner = part;
    field = next;
  }
  return { owner, field };
}

/** `f` where `cond` has been found true. */
function holding(f: Frame, cond: ExprIR): Frame {
  return f.held && !f.judgesOther
    ? { ...f, held: new Set([...f.held, ...conjunctsOf(cond).map(exprKey)]) }
    : f;
}

/** `l` without the members the present caller may read here. */
function hidden(f: Frame, l: Label): Label {
  const held = f.held;
  if (!held || held.size === 0 || l.size === 0) return l;
  return new Map([...l].filter(([, p]) => !conjunctsOf(p).every((t) => held.has(exprKey(t)))));
}

const hiddenFlow = (f: Frame, v: Flow): Flow => ({
  own: hidden(f, v.own),
  ...(v.fields
    ? { fields: new Map([...v.fields].map(([k, x]) => [k, hiddenFlow(f, x)] as const)) }
    : {}),
  ...(v.built ? { built: v.built } : {}),
});

/** The frame of an expression asked about on its own. */
const alone = (scope: FlowScope): Frame => ({
  scope,
  owner: undefined,
  locals: new Map(),
  entered: new Set(),
  decidedBy: NONE,
  parts: new Map(),
});

/** The label of `e`, for whoever reads the value: every masked member it was
 *  computed from.  `accept` is told of each `exposed(…)` in it. */
export function labelOf(
  e: ExprIR | undefined,
  scope: FlowScope,
  accept?: MaskSinks["accept"],
): Label {
  if (!e) return NONE;
  const sinks = accept ? { sinks: { accept, store: () => {} } } : {};
  return whole(flowOf(e, { ...alone(scope), ...sinks }));
}

/** The label of what `fn` answers when it is called with clear arguments. */
export function functionLabel(fn: FunctionIR, scope: FlowScope): Label {
  return whole(callFunction(alone(scope), fn.name, undefined, fn, [], undefined));
}

// ── Calls ────────────────────────────────────────────────────────────────────

type ArgNames = readonly (string | undefined)[] | undefined;

const mixed = (args: readonly Flow[]): Flow => ({ own: union(...args.map(whole)) });

/** Enter a called body with the arguments' labels on its parameters.  A body
 *  being entered already answers what its arguments carry. */
function enter(
  f: Frame,
  key: string,
  owner: string | undefined,
  params: readonly ParamIR[],
  args: readonly Flow[],
  argNames: ArgNames,
  run: (inner: Frame) => Flow,
): Flow {
  if (f.entered.has(key)) return mixed(args);
  const locals = new Map<string, Flow>();
  params.forEach((p, i) => {
    const named = argNames?.indexOf(p.name) ?? -1;
    const arg = args[named >= 0 ? named : i];
    if (arg) locals.set(p.name, arg);
  });
  const at = key.replace(/\(\)$/, "");
  const entered = new Set([...f.entered, key]);
  return run({
    ...f,
    owner,
    locals,
    entered,
    parts: new Map(),
    at,
    raw: undefined,
    outside: undefined,
  });
}

function callFunction(
  f: Frame,
  key: string,
  owner: string | undefined,
  fn: FunctionIR | undefined,
  args: readonly Flow[],
  argNames: ArgNames,
): Flow {
  if (!fn) return mixed(args);
  const b = fn.body;
  return enter(f, key, owner, fn.params, args, argNames, (inner) =>
    "expr" in b ? flowOf(b.expr, inner) : blockFlow(b.stmts, inner),
  );
}

/** A called operation's result.  An `extern` body is not visible, so it may
 *  answer anything it is given and anything on the row. */
function callOperation(
  f: Frame,
  owner: string,
  name: string,
  args: readonly Flow[],
  argNames?: ArgNames,
): Flow {
  const op = f.body?.operationOf(owner, name);
  if (!op) return mixed(args);
  if (op.extern) return plus(mixed(args), hidden(f, f.body!.contentOf(owner)));
  return enter(f, `${owner}.${name}()`, owner, op.params, args, argNames, (inner) =>
    blockFlow(op.statements, inner),
  );
}

// ── Expressions ──────────────────────────────────────────────────────────────

/** One arm of a choice: what selects it, what it answers. */
interface Arm {
  selects: Label;
  value: Flow;
  /** The arm answers a declared error. */
  error: boolean;
}

/** The value of a choice between `arms`, tried in order.  An arm's condition
 *  is answered only when it decides between two values: an error arm, or a
 *  value arm with nothing but errors after it, decides a refusal. */
function choose(arms: readonly Arm[]): Flow {
  const selectors = arms
    .filter((a, i) => !a.error && arms.slice(i + 1).some((later) => !later.error))
    .map((a) => a.selects);
  const values = arms.map((a) => a.value);
  return plus(values.length > 0 ? values.reduce(either) : CLEAN, union(...selectors));
}

type MatchIR = Extract<ExprIR, { kind: "match" }>;

/** A value `match`.  `tags` names the declared variant of each arm, then of
 *  the `else`, where the answer is a union. */
function matchFlow(e: MatchIR, f: Frame, tags: readonly (ReturnTag | undefined)[] = []): Flow {
  const subject = e.subject ? flowOf(e.subject, f) : CLEAN;
  const count = e.arms.length + e.variantArms.length;
  const known = tags.length === count + (e.otherwise ? 1 : 0);
  const error = (i: number): boolean => {
    const tag = known ? tags[i] : undefined;
    // A `match` in an arm answers successes only: an error is a `fail`.
    return typeof tag === "string" && f.body?.isError(tag) === true;
  };
  const arms: Arm[] = [
    ...e.arms.map((a, i) => {
      const selects = whole(flowOf(a.cond, f));
      const value = flowOf(a.value, inBranch(holding(f, a.cond), selects));
      return { selects, value, error: error(i) };
    }),
    ...e.variantArms.map((a, i) => ({
      selects: subject.own,
      value: flowOf(
        a.value,
        inBranch(a.binding ? withLocal(f, a.binding, subject) : f, subject.own),
      ),
      error: error(e.arms.length + i),
    })),
  ];
  if (e.otherwise) {
    arms.push({ selects: NONE, value: flowOf(e.otherwise, f), error: error(count) });
  }
  return choose(arms);
}

/** Collection operators that answer elements of the receiver as they are. */
const KEEPS_ELEMENTS: ReadonlySet<string> = new Set([
  "where",
  "first",
  "firstOrNull",
  "sortBy",
  "distinct",
  "take",
  "skip",
  LIST_PLUS_ITEM,
  PART_GET,
]);

/** A member of the body's own entity. */
function storedMember(f: Frame, member: string): Flow {
  const v: Flow = { own: hidden(f, f.scope.memberLabel(f.owner, member)) };
  // A derived member holds what its expression reads.
  const derived = f.derivedOf?.(f.owner, member);
  const name = `${f.owner}.${member}`;
  if (derived && !f.entered.has(name)) {
    const inside = { ...f, locals: new Map(), entered: new Set([...f.entered, name]) };
    return either(v, flowOf(derived, inside));
  }
  const built = f.storedPart?.(f.owner, member) ?? [];
  return built.length > 0 ? { ...v, built } : v;
}

function flowOf(e: ExprIR, f: Frame): Flow {
  switch (e.kind) {
    case "ref":
      switch (e.refKind) {
        case "this-prop":
        case "this-vo-prop":
        case "this-derived":
          return storedMember(f, e.name);
        case "param":
        case "let":
        case "lambda":
        case "match-binding":
          return hiddenFlow(f, f.locals.get(e.name) ?? CLEAN);
        default:
          return CLEAN;
      }
    case "member": {
      if (e.receiver.kind === "this") {
        return storedMember(f, e.member);
      }
      const receiver = flowOf(e.receiver, f);
      const owner = holderNameOf(e.receiverType);
      const read = owner === undefined ? NONE : f.scope.memberLabel(owner, e.member);
      const field = receiver.fields?.get(e.member);
      if (field) return plus(field, union(hidden(f, read), receiver.own));
      // What the caller sent into a part the body built, read off it again.
      const sent = receiver.built?.some(
        (b) => b.labelled && b.owner === owner && b.field === e.member,
      );
      const own = union(hidden(f, read), whole(receiver), f.callerSent && sent ? SENT : NONE);
      // Only a part, or a list of them, holds parts of its own.
      const holds = e.memberType.kind === "array" || entityNameOf(e.memberType) !== undefined;
      return holds ? withBuilt({ own }, receiver) : { own };
    }
    case "method-call": {
      const receiver = flowOf(e.receiver, f);
      // A lambda's parameter is an element of the receiver.
      const args = e.args.map((a) =>
        a.kind === "lambda" ? flowOf(a, withLocal(f, a.param, receiver)) : flowOf(a, f),
      );
      if (e.isCollectionOp) {
        const by = mixed(args).own;
        if ((e.member === "map" || e.member === COPY_WITH) && args[0])
          return plus(args[0], receiver.own);
        const answer = KEEPS_ELEMENTS.has(e.member)
          ? plus(receiver, by)
          : { own: union(whole(receiver), by) };
        return withBuilt(answer, receiver, ...args);
      }
      const owner = e.receiver.kind === "this" ? f.owner : holderNameOf(e.receiverType);
      if (e.receiver.kind !== "this" && owner === undefined) {
        return { own: union(whole(receiver), mixed(args).own) };
      }
      const fn = f.scope.functionOf(owner, e.member);
      const result =
        fn || owner === undefined
          ? callFunction(f, `${owner ?? ""}.${e.member}`, owner, fn, args, e.argNames)
          : callOperation(f, owner, e.member, args, e.argNames);
      return plus(result, whole(receiver));
    }
    case "call": {
      const leaves =
        e.callKind === "resource-op" || e.callKind === "remote-api-op" || e.callKind === "port-op";
      const args = e.args.map((a) => flowOf(a, leaves ? { ...f, outside: true } : f));
      switch (e.callKind) {
        case "function":
          return callFunction(
            f,
            `${f.owner ?? ""}.${e.name}`,
            f.owner,
            f.scope.functionOf(f.owner, e.name),
            args,
            e.argNames,
          );
        case "workflow-fn":
          return callFunction(
            f,
            `${e.wfScope}.${e.name}`,
            undefined,
            f.body?.workflowFunctionOf(e.wfScope, e.name),
            args,
            e.argNames,
          );
        case "private-operation":
          return f.owner === undefined
            ? mixed(args)
            : callOperation(f, f.owner, e.name, args, e.argNames);
        case "domain-service": {
          const { service, op: name } = e.serviceRef;
          const op = f.body?.serviceOf(service, name);
          if (!op) return mixed(args);
          const key = `${service}.${name}()`;
          return enter(f, key, undefined, op.params, args, e.argNames, (inner) =>
            blockFlow(op.body, inner),
          );
        }
        case "value-object-ctor": {
          const vo = f.body?.valueObjectOf(e.name);
          if (vo) echoValueObject(vo, args, e.argNames, f);
          const names = e.argNames;
          if (!names || names.length < args.length || names.some((n) => n === undefined)) {
            return mixed(args);
          }
          // A value object's `secret` field hides what is put into it.
          const hides = (name: string): boolean =>
            !f.raw && vo?.fields.find((x) => x.name === name)?.access === "secret";
          return {
            own: NONE,
            fields: new Map(args.map((a, i) => [names[i]!, hides(names[i]!) ? CLEAN : a] as const)),
          };
        }
        case "free": {
          // `snapshot(row)` takes the row's response record, unredacted.  The
          // record has no field nobody reads.
          const row = e.stdlibSnapshot?.aggregate;
          const inside = row === undefined ? NONE : (f.body?.contentOf(row) ?? NONE);
          const content = new Map([...inside].filter(([, p]) => !revealsToNobody(p)));
          return plus(mixed(args), hidden(f, content));
        }
        // What these answer is not declared in the model: at least their
        // arguments.
        case "resource-op":
        case "remote-api-op":
        case "port-op": {
          const taker =
            e.callKind === "resource-op"
              ? ({ exit: "resource", owner: `${e.resourceOp.resourceName}.${e.name}` } as const)
              : e.callKind === "port-op"
                ? ({ exit: "port", owner: `${e.portRef.port}.${e.portRef.op}` } as const)
                : ({
                    exit: "remoteApi",
                    owner: `${e.remoteApiOp.resourceName}.${e.name}`,
                  } as const);
          e.args.forEach((a, i) => {
            store(f, taker, args[i]!, a);
          });
          return mixed(args);
        }
        case "repo-read":
        case "page-api-op":
        case "action":
        case "store-action":
          return mixed(args);
        default: {
          const unhandled: never = e;
          return unhandled;
        }
      }
    }
    case "lambda":
      return e.body ? flowOf(e.body, f) : blockFlow(e.block ?? [], f);
    case "object":
      return {
        own: NONE,
        fields: new Map(e.fields.map((x) => [x.name, flowOf(x.value, f)] as const)),
      };
    case "match":
      return matchFlow(e, f);
    case "ternary":
      return choose([
        {
          selects: whole(flowOf(e.cond, f)),
          value: flowOf(e.then, holding(f, e.cond)),
          error: false,
        },
        { selects: NONE, value: flowOf(e.otherwise, f), error: false },
      ]);
    case "coalesce":
      return plus(either(flowOf(e.left, f), flowOf(e.fallback, f)), whole(flowOf(e.left, f)));
    case "paren": {
      const inner = flowOf(e.inner, f);
      if (!e.exposed || f.callerSent || f.raw || f.scope.unwaived) return inner;
      f.sinks?.accept(e, union(whole(inner), contentTaken(e.inner, f, f.outside)));
      return CLEAN;
    }
    case "new": {
      const built: BuiltField[] = [];
      for (const x of e.fields) {
        const value = flowOf(x.value, f);
        store(f, { exit: "newRow", owner: e.partName, field: x.name }, value);
        const labelled = whole(value).size > 0;
        built.push({ owner: e.partName, field: x.name, labelled });
        // The part the field holds is in a new place, and all of it is written where the
        // caller chose which part it is.
        for (const b of value.built ?? [])
          built.push({ owner: b.owner, field: b.field, labelled: b.labelled || labelled });
      }
      return { own: NONE, built };
    }
    case "binary": {
      const left = whole(flowOf(e.left, f));
      const right = flowOf(e.right, e.op === "&&" ? holding(f, e.left) : f);
      return { own: union(left, whole(right)) };
    }
    // The value mixes every child's.
    case "literal":
    case "this":
    case "id":
    case "action-ref":
    case "modelText":
    case "authz-filter":
    case "list":
    case "exists":
    case "unary":
    case "convert":
    case "duration":
    case "i18nFormat": {
      const parts: Flow[] = [];
      walkExprChildren(e, { expr: (c) => parts.push(flowOf(c, f)) });
      return withBuilt({ own: union(...parts.map(whole)) }, ...parts);
    }
    default: {
      const unhandled: never = e;
      return unhandled;
    }
  }
}

// ── Statement blocks ─────────────────────────────────────────────────────────

/** How a block may end: with a value, and by running on past its last
 *  statement. */
interface Ends {
  value: boolean;
  runsOn: boolean;
}

function returnsError(s: Extract<StmtIR, { kind: "return" }>, f: Frame): boolean {
  const tags = s.armVariants?.map((v) => v.variantTag) ?? [s.variantTag];
  return tags.every((t) => t !== undefined && f.body?.isError(t) === true);
}

function endsOf(stmts: readonly StmtIR[], f: Frame): Ends {
  let value = false;
  for (const s of stmts) {
    if (s.kind === "return") return { value: value || !returnsError(s, f), runsOn: false };
    if (s.kind !== "if" && s.kind !== "variant-match") continue;
    const branches = branchesOf(s).map((b) => endsOf(b, f));
    value ||= branches.some((b) => b.value);
    if (branches.every((b) => !b.runsOn)) return { value, runsOn: false };
  }
  return { value, runsOn: true };
}

/** The bodies one branching statement chooses between, the absent `else`
 *  included. */
const branchesOf = (s: Extract<StmtIR, { kind: "if" | "variant-match" }>): StmtIR[][] =>
  s.kind === "if"
    ? [s.thenBody, s.elseBody ?? []]
    : [...s.arms.map((a) => a.body), s.elseBody ?? []];

/** Whether the choice between `branches` shows in the answered value: two of
 *  them may lead to one. */
function choiceShows(branches: readonly StmtIR[][], f: Frame): boolean {
  const ends = branches.map((b) => endsOf(b, f));
  return ends.some((b) => b.value) && ends.filter((b) => b.value || b.runsOn).length > 1;
}

/** Tell `f.echo` of the labelled arguments a named rule puts in the `params`
 *  of its refusal. */
function echoRule(s: Extract<StmtIR, { kind: "precondition" }>, f: Frame): void {
  if (!f.echo || s.message === undefined) return;
  for (const { name, ref } of ruleParamRefs(s)) {
    if (ref.refKind !== "param") continue;
    const carried = whole(f.locals.get(name) ?? CLEAN);
    if (carried.size > 0) f.echo(carried);
  }
}

/** The same for a value object built from labelled arguments: its constructor
 *  checks its rules. */
function echoValueObject(
  vo: ValueObjectIR,
  args: readonly Flow[],
  argNames: ArgNames,
  f: Frame,
): void {
  if (!f.echo) return;
  const carried = new Map(
    vo.fields.map((field, i) => {
      const named = argNames?.indexOf(field.name) ?? -1;
      return [field.name, whole(args[named >= 0 ? named : i] ?? CLEAN)] as const;
    }),
  );
  const scope: FlowScope = {
    memberLabel: (_, member) =>
      carried.get(member) ?? labelOf(vo.derived.find((d) => d.name === member)?.expr, scope),
    functionOf: (_, name) => vo.functions.find((fn) => fn.name === name),
  };
  for (const rule of vo.invariants) {
    if (rule.message === undefined) continue;
    for (const { ref } of ruleParamRefs(rule)) {
      const read = labelOf(ref, scope);
      if (read.size > 0) f.echo(read);
    }
  }
}

/** `xs := xs + x`: what `xs += x` does. */
function appendsToItself(s: Extract<StmtIR, { kind: "assign" }>): boolean {
  let list = s.value;
  while (list.kind === "paren" || isListPlusItem(list)) {
    list = list.kind === "paren" ? list.inner : (list as { receiver: ExprIR }).receiver;
  }
  return (
    list !== s.value &&
    list.kind === "ref" &&
    list.refKind === "this-prop" &&
    s.target.segments.length === 1 &&
    list.name === s.target.segments[0]
  );
}

/** What a statement block returns. */
function blockFlow(stmts: readonly StmtIR[], outer: Frame): Flow {
  let f = outer;
  let out: Flow | undefined;
  const add = (v: Flow | undefined): void => {
    if (v) out = out ? either(out, v) : v;
  };
  let selects: Label = NONE;
  for (const s of stmts) {
    switch (s.kind) {
      case "let": {
        f = withLocal(f, s.name, flowOf(s.expr, f));
        const part = entityNameOf(s.type);
        if (part !== undefined) f = { ...f, parts: new Map(f.parts).set(s.name, part) };
        break;
      }
      case "return":
        add(
          s.value.kind === "match"
            ? matchFlow(
                s.value,
                f,
                s.armVariants?.map((v) => v.variantTag),
              )
            : flowOf(s.value, f),
        );
        break;
      case "if": {
        const cond = whole(flowOf(s.cond, f));
        const inner = inBranch(f, cond);
        if (choiceShows(branchesOf(s), f)) selects = union(selects, cond);
        if (s.thenBody.length > 0) add(branchFlow(s.thenBody, holding(inner, s.cond)));
        if (s.elseBody) add(branchFlow(s.elseBody, inner));
        break;
      }
      case "variant-match": {
        const subject = flowOf(s.subject, f);
        const inner = inBranch(f, subject.own);
        if (choiceShows(branchesOf(s), f)) selects = union(selects, subject.own);
        for (const a of s.arms) {
          add(branchFlow(a.body, a.binding ? withLocal(inner, a.binding, subject) : inner));
        }
        if (s.elseBody) add(branchFlow(s.elseBody, inner));
        break;
      }
      case "precondition":
        echoRule(s, f);
        f = holding(f, s.expr);
        break;
      case "requires":
        f = holding(f, s.expr);
        break;
      case "expression":
        flowOf(s.expr, f);
        break;
      case "call":
        if (s.target === "private-operation" && f.owner !== undefined) {
          const inner = f;
          callOperation(
            f,
            f.owner,
            s.name,
            s.args.map((a) => flowOf(a, inner)),
          );
        }
        break;
      case "assign":
      case "add":
      case "remove":
        store(
          f,
          {
            exit: "field",
            ...landsIn(f, s.target.segments),
            named: namedIn(s.value, f),
            ...(s.kind !== "assign" || appendsToItself(s) ? { adds: true } : {}),
          },
          flowOf(s.value, f),
        );
        break;
      case "emit":
        for (const x of s.fields) {
          const to = { exit: "event", owner: s.eventName, field: x.name } as const;
          store(f, to, flowOf(x.value, f), x.value);
        }
        break;
      case "append":
        for (const x of s.args) {
          const whole =
            x.value.kind === "call" && x.value.callKind === "free" && x.value.stdlibSnapshot;
          const to = { exit: "newRow", owner: s.aggName, field: x.name } as const;
          store(f, whole ? { ...to, snapshot: true } : to, flowOf(x.value, f));
        }
        break;
      default: {
        const unhandled: never = s;
        return unhandled;
      }
    }
  }
  return plus(out ?? CLEAN, selects);
}

/** A branch's returned value, or undefined when it returns none (so it does
 *  not blur the record shape the other branch answers). */
function branchFlow(stmts: readonly StmtIR[], f: Frame): Flow | undefined {
  const v = blockFlow(stmts, f);
  const ends = endsOf(stmts, f);
  return !ends.value && ends.runsOn && whole(v).size === 0 ? undefined : v;
}

// ── Workflow and handler bodies ──────────────────────────────────────────────

/** `f` after `stmts`: the names they bind and the gates they passed. */
function afterWorkflow(stmts: readonly WorkflowStmtIR[], outer: Frame): Frame {
  let f = outer;
  const bind = (name: string, v: Flow): void => {
    f = withLocal(f, name, v);
  };
  const args = (es: readonly ExprIR[]): Flow => mixed(es.map((e) => flowOf(e, f)));
  // A row is as hidden as the key it was found by.
  for (const s of stmts) {
    switch (s.kind) {
      case "precondition":
      case "requires":
        f = holding(f, s.expr);
        break;
      case "expr-let":
        bind(s.name, flowOf(s.expr, f));
        break;
      case "factory-let":
        for (const x of s.fields) {
          store(f, { exit: "newRow", owner: s.aggName, field: x.name }, flowOf(x.value, f));
        }
        bind(s.name, CLEAN);
        break;
      case "repo-let":
        bind(s.name, args(s.args));
        break;
      case "repo-run":
        bind(s.name, args(s.retrievalArgs));
        break;
      case "history-let":
      case "event-stream-let":
        bind(s.name, args([s.id]));
        break;
      // Read the way their routes read them, masks applied.
      case "instance-let":
        bind(s.name, args([...(s.read.op === "one" ? [s.read.key] : [])]));
        break;
      case "projection-let": {
        const key = args([...(s.read.op === "one" ? [s.read.key] : [])]);
        // Applied for the principal the block runs as, not for the caller.
        const row = f.judgesOther ? f.body?.rowOf(s.projectionName) : undefined;
        const fields =
          row && new Map([...row].map(([field, l]) => [field, { own: hidden(f, l) }] as const));
        bind(s.name, fields ? { ...key, fields } : key);
        break;
      }
      case "op-call": {
        const given = s.args.map((a) => flowOf(a, f));
        const result = callOperation(f, s.aggName, s.op, given);
        if (s.result) bind(s.result.name, result);
        break;
      }
      case "send":
        for (const x of s.fields) {
          const to = { exit: "send", owner: s.record, field: x.name } as const;
          store(f, to, flowOf(x.value, f), x.value);
        }
        if (s.result) bind(s.result.name, args(s.fields.map((x) => x.value)));
        break;
      case "resource-call":
      case "domain-service-call":
        flowOf(s.call, f);
        break;
      case "for-each": {
        // A tenant loop's row is an id the platform read: it carries no value.
        const rows = s.over === "rows" ? flowOf(s.iterable, f) : CLEAN;
        afterWorkflow(s.body, withLocal(inBranch(f, rows.own), s.var, rows));
        break;
      }
      case "if-let": {
        const row = args(s.retrievalArgs);
        const inner = inBranch(f, row.own);
        afterWorkflow(s.thenBody, withLocal(inner, s.var, row));
        afterWorkflow(s.elseBody ?? [], inner);
        break;
      }
      case "if": {
        const inner = inBranch(f, whole(flowOf(s.cond, f)));
        afterWorkflow(s.thenBody, holding(inner, s.cond));
        afterWorkflow(s.elseBody ?? [], inner);
        break;
      }
      case "variant-match": {
        const subject = flowOf(s.subject, f);
        const inner = inBranch(f, subject.own);
        for (const a of s.arms) {
          afterWorkflow(a.body, a.binding ? withLocal(inner, a.binding, subject) : inner);
        }
        afterWorkflow(s.elseBody ?? [], inner);
        break;
      }
      case "with-tenant":
      case "with-user":
        afterWorkflow(s.body, { ...f, judgesOther: true });
        break;
      case "fail": {
        // Read even when nobody asks for the answer: it can accept or call out.
        const answers = whole(flowOf(s.value, f));
        f.fail?.(answers);
        break;
      }
      case "assign":
        store(f, { exit: "state", ...landsIn(f, s.target.segments) }, flowOf(s.value, f));
        break;
      case "emit":
        for (const x of s.fields) {
          const to = { exit: "event", owner: s.eventName, field: x.name } as const;
          store(f, to, flowOf(x.value, f), x.value);
        }
        break;
      case "repo-delete":
      case "not-found":
        break;
      default: {
        const unhandled: never = s;
        return unhandled;
      }
    }
  }
  return f;
}

// ── What a routed body answers its caller ────────────────────────────────────

/** What a routed body answers that its caller may not read. */
export interface AnswerFlow {
  /** Carried by the result. */
  result: Label;
  /** Carried by an argument the rule of a called operation, or of a value
   *  object built here, names in the `params` of its refusal. */
  echoed: Label;
}

function answered(
  scope: BodyScope,
  owner: string | undefined,
  run: (f: Frame) => Flow,
): AnswerFlow {
  let echoed: Label = NONE;
  let failed: Label = NONE;
  const result = run({
    scope,
    body: scope,
    owner,
    locals: new Map(),
    entered: new Set(),
    decidedBy: NONE,
    parts: new Map(),
    held: new Set(),
    echo: (l) => {
      echoed = union(echoed, l);
    },
    fail: (l) => {
      failed = union(failed, l);
    },
  });
  return { result: union(whole(result), failed), echoed };
}

/** What an operation of `owner` answers. */
export function operationAnswer(op: OperationIR, owner: string, scope: BodyScope): AnswerFlow {
  return answered(scope, owner, (f) => blockFlow(op.statements, f));
}

/** What a handler or a workflow `create` answers: its `returnValue`, in the
 *  names and gates of its statements, and the value of each early `fail`. */
export function workflowAnswer(
  unit: {
    statements: readonly WorkflowStmtIR[];
    returnValue?: ExprIR;
    returnTags?: readonly ReturnTag[];
  },
  scope: BodyScope,
): AnswerFlow {
  return answered(scope, undefined, (start) => {
    const f = afterWorkflow(unit.statements, start);
    const value = unit.returnValue;
    if (!value) return CLEAN;
    return value.kind === "match" ? matchFlow(value, f, unit.returnTags) : flowOf(value, f);
  });
}

// ── What a body leaves for somebody else ─────────────────────────────────────

/** One body, in the statement family it is written in. */
export type StoringBody =
  | { stmts: readonly StmtIR[] }
  | { workflow: readonly WorkflowStmtIR[]; answers?: ExprIR }
  | { expr: ExprIR };

const storing = (scope: BodyScope, owner: string | undefined, sinks: MaskSinks): Frame => ({
  scope,
  body: scope,
  owner,
  locals: new Map(),
  entered: new Set(),
  decidedBy: NONE,
  parts: new Map(),
  sinks,
});

/** Report to `sinks` every labelled value a body of `owner` writes where
 *  somebody else reads it.  No gate clears one: it judges the present caller,
 *  not whoever reads the value later. */
export function followStores(
  body: StoringBody,
  owner: string | undefined,
  scope: BodyScope,
  sinks: MaskSinks,
): Label {
  const f = storing(scope, owner, sinks);
  if ("stmts" in body) return whole(blockFlow(body.stmts, f));
  if ("expr" in body) return whole(flowOf(body.expr, f));
  const after = afterWorkflow(body.workflow, f);
  return body.answers ? whole(flowOf(body.answers, after)) : NONE;
}

/** `followStores` for the fold of one event, each of whose fields arrives with
 *  the label `arrives` gives it. */
export function followFold(
  fold: Pick<ApplyIR, "param" | "statements">,
  owner: string,
  arrives: ReadonlyMap<string, Label>,
  scope: BodyScope,
  sinks: MaskSinks,
): void {
  const fields = new Map([...arrives].map(([name, own]) => [name, { own }] as const));
  const event: Flow = { own: NONE, fields };
  blockFlow(fold.statements, {
    ...storing(scope, owner, sinks),
    locals: new Map([[fold.param, event]]),
  });
}

// ── What the caller sent ─────────────────────────────────────────────────────

/** A field of an entity. */
export interface FieldRef {
  owner: string;
  field: string;
}

/** A field of a part a body builds, and whether a labelled value went into it. */
interface BuiltField extends FieldRef {
  labelled: boolean;
  /** For a part read out of the row: the member it is stored in (`partMemberKey`).
   *  Putting it back there takes nothing over. */
  stored?: string;
}

/** The label of a value the caller sent. */
const SENT: Label = new Map([["caller", { kind: "literal", lit: "bool", value: "true" }]]);

/** The fields of the row that `op`, of `owner`, writes something its caller
 *  sent into, in the order it reaches them.  An event `appliers` fold carries
 *  the value on to the state the fold writes.
 *
 *  A part put in the place of another writes its fields as an assignment to each would:
 *  the ones the caller's value went into, or all of them where the caller chose which part
 *  it is, a stored one included.  A part added beside the others writes over nothing, and
 *  neither does one that stays where it is stored. */
export function callerWrites(
  op: OperationIR,
  owner: string,
  appliers: readonly ApplyIR[],
  names: Pick<BodyScope, "functionOf" | "operationOf" | "partOf"> & {
    /** The fields of the part `part`, and of the parts inside it. */
    fieldsOfPart: (part: string) => readonly FieldRef[];
    derivedOf: (owner: string, member: string) => ExprIR | undefined;
  },
): FieldRef[] {
  const written: FieldRef[] = [];
  const raised = new Map<string, Map<string, Flow>>();
  const key = (o: string | undefined, field: string): string => partMemberKey(o ?? owner, field);
  const scope: BodyScope = {
    ...names,
    // A field written earlier in the body answers what was written.
    memberLabel: (o, member) =>
      written.some((w) => key(w.owner, w.field) === key(o, member)) ? SENT : NONE,
    serviceOf: () => undefined,
    valueObjectOf: () => undefined,
    workflowFunctionOf: () => undefined,
    contentOf: () => NONE,
    isError: () => false,
    rowOf: () => undefined,
  };
  const f: Frame = {
    scope,
    body: scope,
    owner,
    locals: new Map(op.params.map((p) => [p.name, { own: SENT }] as const)),
    entered: new Set([`${owner}.${op.name}()`]),
    decidedBy: NONE,
    parts: new Map(),
    callerSent: true,
    derivedOf: (o, member) => names.derivedOf(o ?? owner, member),
    storedPart: (o, member) => {
      const part = names.partOf(o ?? owner, member);
      const stored = key(o, member);
      return part === undefined
        ? []
        : names.fieldsOfPart(part).map((x) => ({ ...x, labelled: false, stored }));
    },
    sinks: {
      accept: () => {},
      store(s) {
        if (s.exit === "field" && s.built && !s.adds) {
          const chosen = s.carried.size > 0;
          const into = key(s.owner, s.field ?? "");
          for (const { owner: part, field, labelled, stored } of s.built) {
            if ((chosen && stored !== into) || labelled) written.push({ owner: part, field });
          }
        }
        if (s.field === undefined || s.carried.size === 0) return;
        if (s.exit === "field") written.push({ owner: s.owner, field: s.field });
        if (s.exit !== "event") return;
        const fields = raised.get(s.owner) ?? new Map<string, Flow>();
        raised.set(s.owner, fields.set(s.field, { own: SENT }));
      },
    },
  };
  blockFlow(op.statements, f);
  for (const a of appliers) {
    const fields = raised.get(a.event);
    if (fields)
      blockFlow(a.statements, { ...f, locals: new Map([[a.param, { own: NONE, fields }]]) });
  }
  return written;
}
