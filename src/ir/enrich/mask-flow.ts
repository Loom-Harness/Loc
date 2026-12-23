// The label flow of a `mask unless` field: which masked members a value was
// computed from.
//
// A value's label is the set of masked members it carries, each with the
// predicate a caller must satisfy to read it.  It flows through every operator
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
// Nothing is stored on the IR (Derive, don't stamp): a label is computed where
// it is asked for.
//
// Every switch is exhaustive: a new expression or statement kind does not
// compile until it says how a label passes through it.

import type {
  DomainServiceOperationIR,
  ExprIR,
  FunctionIR,
  OperationIR,
  ParamIR,
  ReturnTag,
  ReturnVariantIR,
  StmtIR,
  TypeIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { ruleParamRefs } from "../util/rule-params.js";
import { walkExprChildren } from "../util/walk.js";

/** Masked member key → the predicate that reveals it, in first-read order. */
export type Label = ReadonlyMap<string, ExprIR>;

/** What an expression's names resolve against.  An `owner` is the entity a
 *  body belongs to or a value is typed as; undefined names the entity the
 *  asked expression itself belongs to. */
export interface FlowScope {
  /** The label of one member read off `owner`. */
  memberLabel: (owner: string | undefined, member: string) => Label;
  functionOf: (owner: string | undefined, name: string) => FunctionIR | undefined;
}

/** What a routed body's names resolve against on top of that. */
export interface BodyScope extends FlowScope {
  operationOf: (owner: string, name: string) => OperationIR | undefined;
  serviceOf: (service: string, op: string) => DomainServiceOperationIR | undefined;
  workflowFunctionOf: (workflow: string, name: string) => FunctionIR | undefined;
  /** Every masked member inside `owner`, for an exit that takes it whole. */
  contentOf: (owner: string) => Label;
  /** Whether a result variant is a declared `error`. */
  isError: (tag: string) => boolean;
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

const withoutOrigin = (k: string, v: unknown): unknown => (k === "origin" ? undefined : v);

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

const plus = (v: Flow, l: Label): Flow => ({ ...v, own: union(v.own, l) });

/** The value of either of two branches. */
function either(a: Flow, b: Flow): Flow {
  if (!a.fields && !b.fields) return { own: union(a.own, b.own) };
  if (!a.fields || !b.fields) return { own: union(whole(a), whole(b)) };
  const fields = new Map(a.fields);
  for (const [k, v] of b.fields) fields.set(k, either(fields.get(k) ?? CLEAN, v));
  return { own: union(a.own, b.own), fields };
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
  /** Set inside a block that runs as another principal or in another org: a
   *  gate there says nothing of the caller. */
  judgesOther?: true;
  /** Told of a labelled argument an entered rule names in its `params`. */
  echo?: (carried: Label) => void;
}

function withLocal(f: Frame, name: string, v: Flow): Frame {
  return { ...f, locals: new Map(f.locals).set(name, v) };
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
});

/** The label of `e`, for whoever reads the value: every masked member it was
 *  computed from. */
export function labelOf(
  e: ExprIR | undefined,
  scope: FlowScope,
  locals: ReadonlyMap<string, Label> = new Map(),
): Label {
  if (!e) return NONE;
  return whole(
    flowOf(e, {
      scope,
      owner: undefined,
      locals: new Map([...locals].map(([k, own]) => [k, { own }] as const)),
      entered: new Set(),
    }),
  );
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
  return run({ ...f, owner, locals, entered: new Set([...f.entered, key]) });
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

/** Whether every value `tag` stands for is a declared error. */
const isErrorTag = (tag: ReturnTag, f: Frame): boolean =>
  Array.isArray(tag) ? tag.every((t) => isErrorTag(t, f)) : f.body?.isError(tag) === true;

/** The tag of one arm's variant: a list where the arm is itself a `match`. */
const tagOf = (v: ReturnVariantIR): ReturnTag => v.arms?.map(tagOf) ?? v.variantTag;

/** An answered value tagged `tag`: a `match` in an arm is read with its own
 *  arms' tags. */
function taggedFlow(e: ExprIR, f: Frame, tag: ReturnTag | undefined): Flow {
  if (e.kind === "paren") return taggedFlow(e.inner, f, tag);
  return e.kind === "match" && Array.isArray(tag) ? matchFlow(e, f, tag) : flowOf(e, f);
}

/** A value `match`.  `tags` names the declared variant of each arm, then of
 *  the `else`, where the answer is a union. */
function matchFlow(e: MatchIR, f: Frame, tags: readonly ReturnTag[] = []): Flow {
  const subject = e.subject ? flowOf(e.subject, f) : CLEAN;
  const count = e.arms.length + e.variantArms.length;
  const known = tags.length === count + (e.otherwise ? 1 : 0);
  const tag = (i: number): ReturnTag | undefined => (known ? tags[i] : undefined);
  const error = (i: number): boolean => {
    const t = tag(i);
    return t !== undefined && isErrorTag(t, f);
  };
  const arms: Arm[] = [
    ...e.arms.map((a, i) => ({
      selects: whole(flowOf(a.cond, f)),
      value: taggedFlow(a.value, holding(f, a.cond), tag(i)),
      error: error(i),
    })),
    ...e.variantArms.map((a, i) => ({
      selects: subject.own,
      value: taggedFlow(
        a.value,
        a.binding ? withLocal(f, a.binding, subject) : f,
        tag(e.arms.length + i),
      ),
      error: error(e.arms.length + i),
    })),
  ];
  if (e.otherwise) {
    arms.push({
      selects: NONE,
      value: taggedFlow(e.otherwise, f, tag(count)),
      error: error(count),
    });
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
]);

function flowOf(e: ExprIR, f: Frame): Flow {
  switch (e.kind) {
    case "ref":
      switch (e.refKind) {
        case "this-prop":
        case "this-vo-prop":
        case "this-derived":
          return { own: hidden(f, f.scope.memberLabel(f.owner, e.name)) };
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
        return { own: hidden(f, f.scope.memberLabel(f.owner, e.member)) };
      }
      const receiver = flowOf(e.receiver, f);
      const field = receiver.fields?.get(e.member);
      if (field) return plus(field, receiver.own);
      const owner = entityNameOf(e.receiverType);
      const read = owner === undefined ? NONE : f.scope.memberLabel(owner, e.member);
      return { own: union(hidden(f, read), whole(receiver)) };
    }
    case "method-call": {
      const receiver = flowOf(e.receiver, f);
      // A lambda's parameter is an element of the receiver.
      const args = e.args.map((a) =>
        a.kind === "lambda" ? flowOf(a, withLocal(f, a.param, receiver)) : flowOf(a, f),
      );
      if (e.isCollectionOp) {
        const by = mixed(args).own;
        if (e.member === "map" && args[0]) return plus(args[0], receiver.own);
        return KEEPS_ELEMENTS.has(e.member)
          ? plus(receiver, by)
          : { own: union(whole(receiver), by) };
      }
      const owner = e.receiver.kind === "this" ? f.owner : entityNameOf(e.receiverType);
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
      const args = e.args.map((a) => flowOf(a, f));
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
          const names = e.argNames;
          if (!names || names.length < args.length || names.some((n) => n === undefined)) {
            return mixed(args);
          }
          return { own: NONE, fields: new Map(args.map((a, i) => [names[i]!, a] as const)) };
        }
        case "free": {
          // `snapshot(row)` takes the row whole.
          const row = e.stdlibSnapshot?.aggregate;
          const content = row === undefined ? NONE : (f.body?.contentOf(row) ?? NONE);
          return plus(mixed(args), hidden(f, content));
        }
        // What these answer is not declared in the model: at least their
        // arguments.
        case "resource-op":
        case "remote-api-op":
        case "port-op":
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
    case "paren":
      return flowOf(e.inner, f);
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
    case "new":
    case "list":
    case "exists":
    case "unary":
    case "convert":
    case "duration":
    case "i18nFormat": {
      const parts: Label[] = [];
      walkExprChildren(e, { expr: (c) => parts.push(whole(flowOf(c, f))) });
      return { own: union(...parts) };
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
  const tag = s.armVariants?.map(tagOf) ?? s.variantTag;
  return tag !== undefined && isErrorTag(tag, f);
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
      case "let":
        f = withLocal(f, s.name, flowOf(s.expr, f));
        break;
      case "return":
        add(
          s.value.kind === "match"
            ? matchFlow(s.value, f, s.armVariants?.map(tagOf))
            : flowOf(s.value, f),
        );
        break;
      case "if":
        if (choiceShows(branchesOf(s), f)) selects = union(selects, whole(flowOf(s.cond, f)));
        if (s.thenBody.length > 0) add(branchFlow(s.thenBody, holding(f, s.cond)));
        if (s.elseBody) add(branchFlow(s.elseBody, f));
        break;
      case "variant-match": {
        const subject = flowOf(s.subject, f);
        if (choiceShows(branchesOf(s), f)) selects = union(selects, subject.own);
        for (const a of s.arms) {
          add(branchFlow(a.body, a.binding ? withLocal(f, a.binding, subject) : f));
        }
        if (s.elseBody) add(branchFlow(s.elseBody, f));
        break;
      }
      case "precondition":
        echoRule(s, f);
        f = holding(f, s.expr);
        break;
      case "requires":
        f = holding(f, s.expr);
        break;
      // Nothing of these reaches the returned value; a call among them may
      // still be refused by a rule that names its arguments.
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
      case "emit":
      case "append":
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
      case "projection-let":
        bind(s.name, args([...(s.read.op === "one" ? [s.read.key] : [])]));
        break;
      case "op-call": {
        const given = s.args.map((a) => flowOf(a, f));
        const result = callOperation(f, s.aggName, s.op, given);
        if (s.result) bind(s.result.name, result);
        break;
      }
      case "domain-service-call": {
        const result = flowOf(s.call, f);
        if (s.result) bind(s.result.name, result);
        break;
      }
      case "send":
        if (s.result) bind(s.result.name, args(s.fields.map((x) => x.value)));
        break;
      case "resource-call":
        flowOf(s.call, f);
        break;
      case "for-each":
        afterWorkflow(s.body, withLocal(f, s.var, flowOf(s.iterable, f)));
        break;
      case "if-let":
        afterWorkflow(s.thenBody, withLocal(f, s.var, args(s.retrievalArgs)));
        afterWorkflow(s.elseBody ?? [], f);
        break;
      case "if":
        afterWorkflow(s.thenBody, holding(f, s.cond));
        afterWorkflow(s.elseBody ?? [], f);
        break;
      case "variant-match": {
        const subject = flowOf(s.subject, f);
        for (const a of s.arms) {
          afterWorkflow(a.body, a.binding ? withLocal(f, a.binding, subject) : f);
        }
        afterWorkflow(s.elseBody ?? [], f);
        break;
      }
      case "with-org":
      case "with-user":
        afterWorkflow(s.body, { ...f, judgesOther: true });
        break;
      case "assign":
      case "emit":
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
  /** Carried by an argument a called operation's rule names in the `params`
   *  of its refusal. */
  echoed: Label;
}

function answered(
  scope: BodyScope,
  owner: string | undefined,
  run: (f: Frame) => Flow,
): AnswerFlow {
  let echoed: Label = NONE;
  const result = run({
    scope,
    body: scope,
    owner,
    locals: new Map(),
    entered: new Set(),
    held: new Set(),
    echo: (l) => {
      echoed = union(echoed, l);
    },
  });
  return { result: whole(result), echoed };
}

/** What an operation of `owner` answers. */
export function operationAnswer(op: OperationIR, owner: string, scope: BodyScope): AnswerFlow {
  return answered(scope, owner, (f) => blockFlow(op.statements, f));
}

/** What a handler or a workflow `create` answers: its `returnValue`, in the
 *  names and gates of its statements. */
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
