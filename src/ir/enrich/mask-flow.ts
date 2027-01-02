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
// `pay > 100 ? "high" : "low"` answers the comparison.  A branch that decides
// whether a call is refused, and with which declared error, is told apart from
// it, with every other rule's outcome: that is what the caller finds out by
// trying (`refusalLabels`).  The error's own fields are labelled like any other
// value.
//
// An answer is judged for the caller it goes to, never for the principal a `with`
// block runs as.  The rule is held in two places, and neither covers the other:
// here a model is refused when a body answers a value its caller may not read
// (`judgesOther` marks such a block); at run time a refused rule answers no
// `params` from such a block (`withoutParams`), and elsewhere carries only what
// whoever is asking may read (`kit/node/platform/refused-params.ts`).
//
// Nothing is stored on the IR (Derive, don't stamp): a label is computed where
// it is asked for.
//
// Every switch is exhaustive: a new expression or statement kind does not
// compile until it says how a label passes through it.

import {
  COPY_WITH,
  collectionOp,
  LIST_PLUS_ITEM,
  PART_COPY,
  PART_GET,
  PART_HELD,
} from "../../util/collection-ops.js";
import type { RepoOp } from "../../util/repository-contract.js";
import type {
  ApplyIR,
  DomainServiceOperationIR,
  EntityDeclKind,
  ExprIR,
  FieldIR,
  FunctionIR,
  IfLetOp,
  OperationIR,
  ParamIR,
  PathIR,
  ReturnTag,
  SortTermIR,
  StmtIR,
  TypeIR,
  ValueObjectIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { isListPlusItem } from "../util/collection-op-site.js";
import { lineageInputs } from "../util/lineage-inputs.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";
import type { ClaimReading } from "../util/row-scope.js";
import { ruleParamRefs } from "../util/rule-params.js";
import {
  mapExprChildren,
  walkExprChildren,
  walkExprDeep,
  walkWorkflowStmtsDeep,
} from "../util/walk.js";
import { admits, conditionKeys, gateKeys } from "./mask-held.js";

export { conjunctsOf, exprKey, withoutOrigin } from "./mask-held.js";

/** One masked member a value was computed from.  What declares it and which member
 *  it is are two values: an event of a shared name is `<Context>.<Event>`, so the
 *  key they are joined to for a message cannot be taken apart again
 *  (`test/system/joined-name-census.test.ts`). */
export interface HiddenMember {
  /** The entity, event, projection, workflow or value object that declares it;
   *  absent for a member of the aggregate whose own expression is asked. */
  readonly owner?: string;
  readonly member: string;
  /** The predicate that reveals it. */
  readonly unless: ExprIR;
}

/** Masked member key → the member, in first-read order. */
export type Label = ReadonlyMap<string, HiddenMember>;

/** The entry of a label for `member` of `owner`. */
export const hiddenMember = (
  owner: string | undefined,
  member: string,
  unless: ExprIR,
): readonly [string, HiddenMember] =>
  owner === undefined
    ? [member, { member, unless }]
    : [partMemberKey(owner, member), { owner, member, unless }];

/** The predicates that reveal what `l` names. */
export const revealing = (l: Label): ExprIR[] => [...l.values()].map((m) => m.unless);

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
  /** What a read redacts in that member before a body holds it, for the principal
   *  the read runs as: hidden from anybody else (a dead letter's `payload`). */
  redactedLabel?: (owner: string, member: string) => Label;
  functionOf: (owner: string | undefined, name: string) => FunctionIR | undefined;
  /** The concretes a row read as the abstract base `owner` can be: a function called on
   *  it runs the row's own.  Absent where no body holds such a row. */
  subtypesOf?: (owner: string | undefined) => readonly string[];
  serviceOf?: (service: string, op: string) => DomainServiceOperationIR | undefined;
  /** The expression of a `derived` member, read like the body of a function.  Absent
   *  where `memberLabel` answers for a derived member whole. */
  derivedOf?: (owner: string | undefined, member: string) => ExprIR | undefined;
  /** What is hidden inside a value of the value object `name`, for a reading of it whole;
   *  nothing for any other name. */
  insideOf?: (name: string) => Label;
  /** Set where `exposed(…)` hides nothing, in any body entered too: the asker
   *  records that a value left, and a waiver accepts that it does. */
  unwaived?: true;
  /** Which claims a caller can lack: what a branch must ask to hold a mask.  Absent where
   *  nobody asks what a caller has passed. */
  claims?: ClaimReading;
  /** Set where only what a value was computed from counts: not what decided that it is
   *  written, nor what the row it is read off was found by. */
  valuesOnly?: true;
}

/** A handler, or a workflow start: a body that answers a value. */
export interface AnsweringUnit {
  statements: readonly WorkflowStmtIR[];
  returnValue?: ExprIR;
  returnTags?: readonly ReturnTag[];
  params?: readonly ParamIR[];
}

/** What a routed body's names resolve against on top of that. */
export interface BodyScope extends FlowScope {
  operationOf: (owner: string, name: string) => OperationIR | undefined;
  /** The body a new row of `owner` is made by. */
  createOf?: (owner: string) => OperationIR | undefined;
  /** The body that takes a row of `owner` out. */
  destroyOf?: (owner: string) => OperationIR | undefined;
  serviceOf: (service: string, op: string) => DomainServiceOperationIR | undefined;
  valueObjectOf: (name: string) => ValueObjectIR | undefined;
  /** Whether a field of a value object keeps what `l` names wherever the value object
   *  goes, as a `secret` one does. */
  keptBy?: (field: FieldIR, l: Label) => boolean;
  workflowFunctionOf: (workflow: string, name: string) => FunctionIR | undefined;
  /** Every hidden member inside `owner`, for an exit that takes it whole. */
  contentOf: (owner: string) => Label;
  /** Whether a result variant is a declared `error`. */
  isError: (tag: string) => boolean;
  /** The contained part member `member` of `owner` holds. */
  partOf: (owner: string, member: string) => string | undefined;
  /** What hides the references to a part `part`: a part one points at stays stored, so
   *  whether it can be taken out tells of them. */
  refsTo?: (part: string) => Label;
  /** Every field of a row of `projection` with what a mask nulls on it;
   *  undefined when none does.  The row is computed for the principal that
   *  reads it. */
  rowOf: (projection: string) => ReadonlyMap<string, Label> | undefined;
  /** What picks and shapes the rows of a read, where what a request wrote is followed into
   *  the reads after it. */
  readOf?: (read: ReadCall) => RowsRead | undefined;
  /** The one handler of the record `record` of `context`, with what its names
   *  resolve against; `forOthers` as in `maskScope`. */
  handlerOf: (
    context: string,
    record: string,
    forOthers: boolean,
  ) => { unit: AnsweringUnit; scope: BodyScope } | undefined;
}

/** A read of stored rows, as a body names it. */
export type ReadCall =
  | {
      /** The rows of an aggregate a repository answers. */
      aggregate: string;
      repository: string;
      find?: string;
      retrieval?: string;
      criterion?: string;
      sort?: readonly SortTermIR[];
    }
  | { projection: string }
  | { workflow: string }
  /** The audit trail or the events of one row. */
  | { trail: string };

/** What decides which rows a read answers, in what order, and what is computed of them. */
export interface RowsRead {
  /** The entity its expressions are on. */
  owner: string;
  /** What decides which rows are in it. */
  picks: readonly ExprIR[];
  /** The rows answer what was counted over the ones it picks. */
  counts?: true;
  tests: readonly ExprIR[];
  sorted: readonly FieldRef[];
  /** The entities whose rows are in it. */
  over: readonly string[];
  /** Everything read whole: a trail, a workflow's state, the events a fold takes. */
  whole: readonly string[];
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
  /** For a `send`, the context whose record it is. */
  context?: string;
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
  /** The statement that writes it. */
  site?: StmtIR;
  /** It lands in a row the asked body makes itself. */
  fresh?: true;
  /** For `requestWrites`: the gates passed where it is written, and the block that runs
   *  for another principal it stands in. */
  held?: ReadonlySet<string>;
  block?: WorkflowStmtIR;
}

/** What a body does besides answering. */
export interface MaskSinks {
  store: (s: MaskStore) => void;
  /** An `exposed(…)` the body reaches, with what it waives. */
  accept: (e: ExprIR, waived: Label) => void;
  /** Told of a call of an `extern` operation, which may write anything on the row. */
  unseen?: () => void;
}

/** A handler or a workflow `create`: what a request, or a record sent, runs. */
export interface RequestBody {
  name: string | null;
  params?: readonly ParamIR[];
  statements: readonly WorkflowStmtIR[];
  returnValue?: ExprIR;
}

/** What the names of a frame resolve against. */
type Home = Pick<Frame, "scope" | "body" | "storedPart" | "written">;

/** The body a sent record runs in, and the names it runs under. */
interface CaughtBody {
  body: RequestBody;
  home: Home;
}

/** What follows a write into a field the same body reads later. */
interface Written {
  /** An event the body raises in `f`, by field: its fold writes the state. */
  raise: (event: string, fields: ReadonlyMap<string, Flow>, f: Frame) => void;
  /** The handler that a record sent from here runs in, in this same request. */
  caughtBy?: (context: string, record: string) => CaughtBody | undefined;
  /** A row of `owner` is saved in `f`: its stamps write. */
  saved: (owner: string, f: Frame) => void;
  /** How many fields are known to hold something the caller sent.  It only grows. */
  count: () => number;
  /** What the caller sent into any field of `owner`. */
  into: (owner: string) => Label;
  /** The label of a choice by what the caller sent, which the author accepts with `e`. */
  accepts: (e: ExprIR) => Label;
}

/** The key a contained part's masked member is tracked under: the part name
 *  qualifies it, so it never collides with a root member name. */
export function partMemberKey(part: string, member: string): string {
  return `${part}.${member}`;
}

/** What a body does that a rule of an entity can refuse, beside a write of the
 *  operation it is. */
export interface RuleSinks {
  /** An operation called for another principal than the caller, or a row created for one
   *  where `op` is absent, with the gates the caller itself has passed. */
  forOther: (owner: string, op: string | undefined, held: ReadonlySet<string>) => void;
  /** A record sent for another principal than the caller, or on a branch a
   *  hidden value chose: its handler refuses for the caller too. */
  sent: (context: string, record: string, from: SentFrom) => void;
  /** A new row or part of `owner` built from values the caller may not read, by
   *  field; `through` as in `Refusal`. */
  built: (owner: string, carried: ReadonlyMap<string, Label>, through: string) => void;
}

/** What a sent record's handler starts with. */
export interface SentFrom {
  /** The gates the caller itself has passed. */
  held: ReadonlySet<string>;
  /** The handler runs for another principal than the caller. */
  other: boolean;
  /** What chose that it runs. */
  decidedBy: Label;
  /** The record, by field. */
  fields: ReadonlyMap<string, Label>;
}

/** The entity `t` names, through any optional. */
export function entityNameOf(t: TypeIR | undefined): string | undefined {
  let cur = t;
  while (cur?.kind === "optional") cur = cur.inner;
  return cur?.kind === "entity" ? ownerName(cur) : undefined;
}

/** How the scopes are asked for a record a type names: by its name, and with its
 *  context where the type carries one (`Rooms.Badge`), since the asking context or a
 *  third one may declare another of that name.  An event, a projection and a workflow
 *  are known to a scope by the name alone. */
export function ownerName(t: Extract<TypeIR, { kind: "entity" | "valueobject" }>): string {
  const placed = t.kind === "valueobject" || !KNOWN_BARE.has(t.declKind);
  return placed && t.context !== undefined ? `${t.context}.${t.name}` : t.name;
}

const KNOWN_BARE: ReadonlySet<EntityDeclKind> = new Set([
  "event",
  "projection",
  "workflow",
  "principal",
  "synthetic",
]);

/** The context and the name of an owner that carries one. */
export function placedOwner(owner: string): { context: string; name: string } | undefined {
  const dot = owner.indexOf(".");
  return dot < 0 ? undefined : { context: owner.slice(0, dot), name: owner.slice(dot + 1) };
}

/** `owner` as its own context names it. */
export const bareOwner = (owner: string): string => placedOwner(owner)?.name ?? owner;

/** Whether a value typed `t` may hold a part, which no scalar does. */
function holdsRecord(t: TypeIR | undefined): boolean {
  let cur = t;
  while (cur?.kind === "optional" || cur?.kind === "array")
    cur = cur.kind === "optional" ? cur.inner : cur.element;
  return cur?.kind !== "primitive" && cur?.kind !== "enum" && cur?.kind !== "id";
}

/** The record `t` names, an entity or a value object, through any optional. */
function holderNameOf(t: TypeIR | undefined): string | undefined {
  let cur = t;
  while (cur?.kind === "optional") cur = cur.inner;
  return cur?.kind === "entity" || cur?.kind === "valueobject" ? ownerName(cur) : undefined;
}

// ── Values ───────────────────────────────────────────────────────────────────

/** A row being made, with what each field of it and of its parts holds so far, by
 *  `partMemberKey`.  It only grows. */
interface NewRow {
  owner: string;
  holds: Map<string, Label>;
}

/** A value's label, and one per field when it is a record built in the body. */
interface Flow {
  own: Label;
  /** What is hidden inside it that is not seen where it is answered or stored as it is,
   *  but is by whatever compares or prints it: the fields of a value object. */
  inside?: Label;
  /** What decided which rows of a list it holds, where that is not counted in `own`
   *  (`valuesOnly`): a field of one says nothing of it, how many there are does. */
  picked?: Label;
  /** The new row it is, or was read out of. */
  row?: NewRow;
  fields?: ReadonlyMap<string, Flow>;
  /** The fields of the parts built into it, nested ones included. */
  built?: readonly BuiltField[];
  /** Where the names of its rows resolve, when another context answered it. */
  rows?: FlowScope;
}

type Fields = ReadonlyMap<string, Flow>;

const NONE: Label = new Map();
const CLEAN: Flow = { own: NONE };

function union(...labels: Label[]): Label {
  const live = labels.filter((l) => l.size > 0);
  if (live.length <= 1) return live[0] ?? NONE;
  const out = new Map<string, HiddenMember>();
  for (const l of live) for (const [k, m] of l) if (!out.has(k)) out.set(k, m);
  return out;
}

/** Everything the value carries, whichever field holds it. */
const whole = (v: Flow): Label => union(v.own, ...[...(v.fields?.values() ?? [])].map(whole));

const insideOf = (v: Flow): Label =>
  union(v.inside ?? NONE, ...[...(v.fields?.values() ?? [])].map(insideOf));

/** Everything a computation on the value itself reads: what it carries and what is hidden
 *  inside it, and which rows it holds. */
const readWhole = (v: Flow): Label => union(present(v), insideOf(v));

/** What a test for null reads, and whoever is handed the value: what it carries, and
 *  whether there is one, or how many. */
const present = (v: Flow): Label => union(whole(v), pickedIn(v));

/** What picked the rows of any list in it. */
const pickedIn = (v: Flow): Label =>
  union(v.picked ?? NONE, ...[...(v.fields?.values() ?? [])].map(pickedIn));

/** `v` with what is hidden inside `from` hidden inside it too. */
function withInside(v: Flow, ...from: readonly Flow[]): Flow {
  const inside = union(v.inside ?? NONE, ...from.map(insideOf));
  return inside.size > 0 ? { ...v, inside } : v;
}

/** `v` with the parts built into any of `from` built into it too. */
function withBuilt(v: Flow, ...from: readonly Flow[]): Flow {
  const built = from.flatMap((x) => x.built ?? []);
  return built.length > 0 ? { ...v, built: distinctFields(built) } : v;
}

const builtKey = (b: BuiltField): string =>
  `${partMemberKey(b.owner, b.field)} ${b.labelled} ${b.stored ?? ""}`;

const distinctFields = (built: readonly BuiltField[]): BuiltField[] => [
  ...new Map(built.map((b) => [builtKey(b), b] as const)).values(),
];

const plus = (v: Flow, l: Label): Flow => ({ ...v, own: union(v.own, l) });

/** The value of either of two branches.  One that carries nothing leaves the names of
 *  the other's rows where they resolve. */
function either(a: Flow, b: Flow): Flow {
  // The new row of one branch is not the row the other one may be.
  if (a === b) return a;
  if (a === CLEAN || b === CLEAN) return { ...(a === CLEAN ? b : a), row: undefined };
  const inside = union(a.inside ?? NONE, b.inside ?? NONE);
  const picked = union(a.picked ?? NONE, b.picked ?? NONE);
  const v: Flow = {
    own: union(a.own, b.own),
    ...(inside.size > 0 ? { inside } : {}),
    ...(picked.size > 0 ? { picked } : {}),
    ...(a.row && a.row === b.row ? { row: a.row } : {}),
    ...(a.rows && a.rows === b.rows ? { rows: a.rows } : {}),
  };
  if (!a.fields && !b.fields) return withBuilt(v, a, b);
  const fields = new Map(a.fields);
  for (const [k, x] of b.fields ?? []) fields.set(k, either(fields.get(k) ?? CLEAN, x));
  return withBuilt({ ...v, fields }, a, b);
}

/** `v` with its records told apart `depth` levels deep: a body that puts its own
 *  answer into a record would otherwise add a level on every reading. */
function shallow(v: Flow, depth = 4): Flow {
  if (!v.fields) return v;
  const rows = v.rows ? { rows: v.rows } : {};
  if (depth === 0) return withBuilt(withInside({ own: whole(v), ...rows }, v), v);
  const fields = new Map([...v.fields].map(([k, x]) => [k, shallow(x, depth - 1)] as const));
  return { ...v, fields };
}

// ── Frames ───────────────────────────────────────────────────────────────────

/** What is known of a called body while it is read: joined over every call of it met on
 *  the way, a call from inside itself included.  Each part only grows, and the body is
 *  read until none does. */
interface Summary {
  /** What the parameters carry. */
  given: readonly Flow[];
  /** What it answers. */
  answer: Flow;
  /** What decides that it runs. */
  decidedBy: Label;
  passed: Label;
  /** It was called from inside itself since the last reading began. */
  again: boolean;
}

interface Frame {
  scope: FlowScope;
  /** Set for a routed body, whose calls enter operations and services. */
  body?: BodyScope;
  owner: string | undefined;
  locals: ReadonlyMap<string, Flow>;
  /** The bodies being entered, outermost first, with what is known of each. */
  entered: ReadonlyMap<string, Summary>;
  /** The predicates the present caller is known to satisfy here; undefined
   *  where the value is asked for whoever reads it later. */
  held?: ReadonlySet<string>;
  /** The gates that ran only if the request carries a field, by that field. */
  heldIfSent?: ReadonlyMap<string, readonly string[]>;
  /** Set inside a block that runs as another principal or in another tenant: a
   *  gate there says nothing of the caller. */
  judgesOther?: true;
  /** What the branches entered so far were decided by: whatever is written
   *  here tells it. */
  decidedBy: Label;
  /** Locals bound to a contained part, by the part's name. */
  parts: ReadonlyMap<string, string>;
  /** Set where the row the body runs on is one being made: its members hold what was put
   *  into them. */
  row?: NewRow;
  /** Set where the body runs on a row that the request made. */
  onFresh?: true;
  /** Locals bound to a row the request made. */
  fresh?: ReadonlySet<string>;
  /** The block that runs for another principal, for `requestWrites`. */
  block?: WorkflowStmtIR;
  sinks?: MaskSinks;
  written?: Written;
  /** Told of what decided a `return` that is reached: what stands after it in the
   *  body, and the later turns of a loop around it, run only where it was not. */
  ended?: (by: Label) => void;
  /** The called body being read; undefined in the asked one. */
  at?: string;
  /** Set where the label asked for is what the caller sent, which `exposed(…)`
   *  says nothing about: it accepts that a value is read. */
  callerSent?: true;
  /** The fields of the stored part, or list of them, that a member holds; set with
   *  `callerSent`. */
  storedPart?: (owner: string | undefined, member: string) => readonly BuiltField[];
  /** Set where `exposed(…)` hides nothing: an input of a lineage is recorded
   *  whatever a waiver around it accepts. */
  raw?: true;
  /** Set on what a call hands to something outside the model. */
  outside?: true;
  /** Set on the condition of a workflow's or a handler's `if`: it chooses between calls,
   *  each with the gates of its own. */
  choosing?: true;
  /** Told of a labelled argument an entered rule names in its `params`. */
  echo?: (carried: Label) => void;
  /** Told of the value an early `fail` in a workflow or handler body answers
   *  with: the body stops there, so its `returnValue` never carries it. */
  fail?: (carried: Label) => void;
  /** Told of what a refusal was decided by: a rule's condition, and every
   *  branch that led to it or past an earlier end of the body. */
  refuse?: (decidedBy: Label, through: string) => void;
  /** Told of the key a row or a part is found by, where finding none refuses the
   *  call: the answer tells whether the key is there. */
  seek?: (key: Label, through: string) => void;
  rules?: RuleSinks;
  /** What decided that the body did not end before this statement. */
  passed?: Label;
}

/** The bodies entered on the way here, as `Refusal.through` lists them. */
const throughOf = (f: Frame): string => [...f.entered.keys()].join(" ");

/** Report that the body may refuse the call here, on `cond` holding. */
function refusal(f: Frame, cond: Label = NONE): void {
  if (!f.refuse) return;
  const by = union(cond, f.decidedBy, f.passed ?? NONE);
  if (by.size > 0) f.refuse(by, throughOf(f));
}

/** Report that the body finds a row or a part by `key`, or refuses the call. */
function found(f: Frame, key: Label): void {
  refusal(f, key);
  if (key.size > 0) f.seek?.(key, throughOf(f));
}

/** Report the gate `e`, which refuses the call where it does not hold. */
function gate(e: ExprIR, f: Frame): void {
  if (f.refuse) refusal(f, gateLabel(e, f));
}

/** What decides the gate `e`.  A term of it is asked only of a caller the ones before it
 *  admitted, as a gate of its own would have. */
function gateLabel(e: ExprIR, f: Frame): Label {
  if (e.kind === "paren" && !e.exposed) return gateLabel(e.inner, f);
  if (e.kind !== "binary" || e.op !== "&&") return whole(flowOf(e, f));
  const left = gateLabel(e.left, f);
  return union(left, gateLabel(e.right, inBranch(admitted(f, e.left), left)));
}

/** `f` after a workflow statement whose branches `selects` chose between, of which some
 *  may have ended the body. */
const past = (f: Frame, selects: Label, someEnd: boolean): Frame =>
  f.refuse && someEnd && selects.size > 0 ? { ...f, passed: union(f.passed ?? NONE, selects) } : f;

function withLocal(f: Frame, name: string, v: Flow): Frame {
  return { ...f, locals: new Map(f.locals).set(name, v) };
}

/** `f` inside a branch `selects` decided. */
const inBranch = (f: Frame, selects: Label): Frame =>
  selects.size > 0 && !f.scope.valuesOnly ? { ...f, decidedBy: union(f.decidedBy, selects) } : f;

/** What the rows `call` finds by `key` carry of it, and of what else picks them. */
function foundBy(f: Frame, key: Flow, call: ReadCall): Flow {
  if (!f.scope.valuesOnly) return key;
  const read = f.body?.readOf?.(call);
  const on = onStored(f, read?.owner);
  const by = union(whole(key), ...(read?.picks ?? []).map((e) => readWhole(flowOf(e, on))));
  if (by.size === 0) return CLEAN;
  return read?.counts ? { own: by } : { own: NONE, picked: by };
}

/** `f` for the branches of a statement, and what decided that one of them ended the
 *  body. */
function watchingEnds(f: Frame): { inside: Frame; ended: () => Label } {
  let by: Label = NONE;
  const inside: Frame = {
    ...f,
    ended: (l) => {
      by = union(by, l);
      f.ended?.(l);
    },
  };
  return { inside, ended: () => by };
}

/** Note what a field of the row being made now holds. */
function holds(f: Frame, owner: string, field: string, l: Label): void {
  if (!f.row || l.size === 0) return;
  const key = partMemberKey(owner, field);
  f.row.holds.set(key, union(f.row.holds.get(key) ?? NONE, l));
}

/** How much is known to be written: by the calls of a request, and into the row being
 *  made. */
const writtenSoFar = (f: Frame): number =>
  (f.written?.count() ?? 0) + [...(f.row?.holds.values() ?? [])].reduce((n, l) => n + l.size, 0);

/** Report a value written where somebody else reads it. */
function store(f: Frame, to: Omit<MaskStore, "carried" | "at">, v: Flow, taken?: ExprIR): void {
  if (f.row && to.exit === "field" && to.field !== undefined)
    holds(f, to.owner, to.field, union(readWhole(v), f.decidedBy));
  if (!f.sinks) return;
  const outside = to.exit === "resource" || to.exit === "remoteApi" || to.exit === "port";
  const content = taken ? contentTaken(taken, f, outside) : NONE;
  const carried = union(present(v), content, f.decidedBy);
  const built = f.callerSent && v.built?.length ? { built: v.built } : {};
  if (carried.size > 0 || (to.named?.size ?? 0) > 0 || "built" in built) {
    f.sinks.store({
      ...to,
      ...(f.at ? { at: f.at } : {}),
      carried,
      ...built,
      ...(f.row || f.onFresh ? { fresh: true } : {}),
      ...(f.callerSent && f.held ? { held: heldWhere(f, to.owner, to.field) } : {}),
      ...(f.block ? { block: f.block } : {}),
    });
  }
}

/** The hidden values the lineage of an assigned expression would list: those of
 *  each recorded input, a list or part with everything inside it. */
function namedIn(e: ExprIR, f: Frame): Label {
  const asked: Frame = { ...f, raw: true, sinks: undefined, echo: undefined };
  const inputs = lineageInputs(e, (name) => f.scope.functionOf(f.owner, name));
  return union(...inputs.map((x) => union(whole(flowOf(x, asked)), contentTaken(x, asked))));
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
    ? (f.body?.contentOf(ownerName(t)) ?? NONE)
    : NONE;
}

/** The entity field an assignment path lands in: a member of the body's own
 *  entity, or of a contained part reached through it or through a local. */
function landsIn(f: Frame, target: PathIR): { owner: string; field: string } {
  const { segments, into } = target;
  if (into) return { owner: into.part, field: into.member };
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

/** `f` where the target of a write is chosen: which part it is shows in the part that
 *  changed, whatever is written into it. */
const chosenPart = (f: Frame, target: PathIR): Frame =>
  target.into ? inBranch(f, whole(flowOf(target.into.ref, f))) : f;

const passing = (f: Frame, keys: () => readonly string[]): Frame =>
  f.held && !f.judgesOther ? { ...f, held: new Set([...f.held, ...keys()]) } : f;

/** `f` where the condition `cond` of the body has been found true. */
const holding = (f: Frame, cond: ExprIR): Frame =>
  passing(f, () => conditionKeys(cond, f.scope.claims));

/** `f` where the gate `e` has admitted the caller. */
const admitted = (f: Frame, e: ExprIR): Frame => passing(f, () => gateKeys(e, f.scope.claims));

/** `f` past a `requires`.  One that runs only when the request carries its field holds for
 *  the write of that field alone. */
function required(f: Frame, s: Extract<StmtIR, { kind: "requires" }>): Frame {
  if (!s.maskWriteIfSent || !f.held || f.judgesOther || f.owner === undefined)
    return s.maskWriteIfSent ? f : admitted(f, s.expr);
  const key = partMemberKey(f.owner, s.maskWriteOf!);
  return {
    ...f,
    heldIfSent: new Map([...(f.heldIfSent ?? []), [key, gateKeys(s.expr, f.scope.claims)]]),
  };
}

/** The gates passed where `field` of `owner` is written. */
const heldWhere = (f: Frame, owner: string, field: string | undefined) =>
  new Set([
    ...(f.held ?? []),
    ...((field !== undefined && f.heldIfSent?.get(partMemberKey(owner, field))) || []),
  ]);

/** `l` without the members the present caller may read here. */
function hidden(f: Frame, l: Label): Label {
  const held = f.held;
  if (!held || held.size === 0 || l.size === 0) return l;
  return new Map([...l].filter(([, m]) => !admits(held, m.unless, f.scope.claims)));
}

const hiddenFlow = (f: Frame, v: Flow): Flow => ({
  own: hidden(f, v.own),
  ...(v.inside ? { inside: hidden(f, v.inside) } : {}),
  ...(v.picked ? { picked: hidden(f, v.picked) } : {}),
  ...(v.row ? { row: v.row } : {}),
  ...(v.fields
    ? { fields: new Map([...v.fields].map(([k, x]) => [k, hiddenFlow(f, x)] as const)) }
    : {}),
  ...(v.built ? { built: v.built } : {}),
  ...(v.rows ? { rows: v.rows } : {}),
});

/** The frame of an expression asked about on its own. */
const alone = (scope: FlowScope): Frame => ({
  scope,
  owner: undefined,
  locals: new Map(),
  entered: new Map(),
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

/** The label of a value computed from `e` while rows are read: what it carries, and what
 *  decides that computing it fails, since that fails the read.  `scope` answers for the
 *  row's own members under no owner; `body` is it, where it enters routed bodies too. */
export function computedLabel(
  e: ExprIR,
  scope: FlowScope,
  { accept, body }: { accept?: MaskSinks["accept"]; body?: BodyScope } = {},
): Label {
  const start: Frame = { ...alone(scope), ...(body ? { body } : {}) };
  const failing = (of: ExprIR): Label => {
    let by: Label = NONE;
    const refuse = (decidedBy: Label): void => {
      by = union(by, decidedBy);
    };
    flowOf(of, { ...start, refuse });
    return by;
  };
  const waived = (x: ExprIR): boolean => x.kind === "paren" && !!x.exposed && !scope.unwaived;
  const clear = (x: ExprIR): ExprIR =>
    waived(x) ? { kind: "literal", lit: "null", value: "null" } : mapExprChildren(x, clear);
  if (accept)
    walkExprDeep(e, (x) => {
      if (x.kind === "paren" && waived(x)) accept(x, failing(x.inner));
    });
  const sinks = accept ? { sinks: { accept, store: () => {} } } : {};
  const value = present(flowOf(e, { ...start, ...sinks }));
  return scope.valuesOnly ? value : union(value, failing(clear(e)));
}

/** The gates a caller has passed where every one of `gates` admitted them. */
export const heldBy = (gates: readonly ExprIR[], claims?: ClaimReading): ReadonlySet<string> =>
  new Set(gates.flatMap((g) => gateKeys(g, claims)));

/** `labelOf` for the caller the condition `e` is decided for, who has passed
 *  the gates `held`.  A condition that `judges` another principal finds nothing
 *  out about the caller; otherwise a member read where one of them, or `e` before it, has found its
 *  mask to hold tells them nothing.  `as` says how it reads an absent claim: as a gate,
 *  or as a condition of a body. */
export function conditionLabel(
  e: ExprIR,
  scope: FlowScope,
  held: ReadonlySet<string>,
  accept: MaskSinks["accept"],
  { judges, as }: { judges: "caller" | "other"; as: "gate" | "condition" },
): Label {
  const f: Frame = {
    ...alone(scope),
    sinks: { accept, store: () => {} },
    held,
    ...(judges === "other" ? { judgesOther: true } : {}),
  };
  return as === "gate" ? gateLabel(e, f) : whole(flowOf(e, f));
}

/** The label of what `fn` answers when it is called with clear arguments. */
export function functionLabel(fn: FunctionIR, scope: FlowScope): Label {
  return whole(callFunction(alone(scope), fn.name, undefined, fn, [], undefined));
}

/** Fill a new part of `owner`; answers its fields, and those of the parts built into
 *  it. */
function build(
  f: Frame,
  owner: string,
  fields: readonly { name: string; value: ExprIR }[],
): BuiltField[] {
  const { built, carried } = fill(
    f,
    owner,
    fields.map((x) => ({ ...x, flow: flowOf(x.value, f) })),
  );
  for (const [field, l] of carried) holds(f, owner, field, l);
  if (carried.size > 0) f.rules?.built(owner, carried, throughOf(f));
  return built;
}

/** Make a new row of `owner` from the values given to its `create`, whose body is entered
 *  with them like any other. */
function create(f: Frame, owner: string, fields: readonly { name: string; value: ExprIR }[]): void {
  const given = fields.map((x) => ({ ...x, flow: flowOf(x.value, f) }));
  // That there is one more row tells what decided it.
  store(f, { exit: "newRow", owner }, CLEAN);
  const { carried } = fill(f, owner, given);
  const row: NewRow = {
    owner,
    holds: new Map([...carried].map(([field, l]) => [partMemberKey(owner, field), l] as const)),
  };
  const body = f.body?.createOf?.(owner);
  if (body) {
    const args = given.map((x) => x.flow);
    const names = given.map((x) => x.name);
    enter({ ...f, row }, `${owner}.${body.name}()`, owner, body.params, args, names, (inner) =>
      operationFlow(body, inner),
    );
  }
  if (row.holds.size > 0) f.rules?.built(owner, ownFields(row), throughOf(f));
}

/** What the fields of `row` itself hold, by name. */
function ownFields(row: NewRow): Map<string, Label> {
  const at = partMemberKey(row.owner, "");
  return new Map(
    [...row.holds].flatMap(([key, l]) => (key.startsWith(at) ? [[key.slice(at.length), l]] : [])),
  );
}

/** Report each value put into a new row or part of `owner`. */
function fill(
  f: Frame,
  owner: string,
  fields: readonly { name: string; value: ExprIR; flow: Flow }[],
): { built: BuiltField[]; carried: Map<string, Label> } {
  const carried = new Map<string, Label>();
  const built: BuiltField[] = [];
  for (const x of fields) {
    const v = x.flow;
    const row = x.value.kind === "call" && x.value.callKind === "free" && x.value.stdlibSnapshot;
    const to = { exit: "newRow", owner, field: x.name } as const;
    store(f, row ? { ...to, snapshot: true } : to, v);
    const label = whole(v);
    if (label.size > 0) carried.set(x.name, label);
    const labelled = label.size > 0;
    built.push({ owner, field: x.name, labelled });
    // The part the field holds is in a new place, and all of it is written where the
    // caller chose which part it is.
    for (const b of v.built ?? [])
      built.push({ owner: b.owner, field: b.field, labelled: b.labelled || labelled });
  }
  return { built, carried };
}

// ── Calls ────────────────────────────────────────────────────────────────────

type ArgNames = readonly (string | undefined)[] | undefined;

/** What a computation nothing else is known of answers. */
const mixed = (args: readonly Flow[]): Flow => ({ own: union(...args.map(readWhole)) });

/** Enter a called body with the arguments' labels on its parameters.  A call of a
 *  body being entered already joins what it brings into that body's summary and
 *  answers with what the summary says so far. */
function enter(
  f: Frame,
  key: string,
  owner: string | undefined,
  params: readonly ParamIR[],
  args: readonly Flow[],
  argNames: ArgNames,
  run: (inner: Frame) => Flow,
): Flow {
  const given = params.map((p, i) => {
    const named = argNames?.indexOf(p.name) ?? -1;
    return shallow(args[named >= 0 ? named : i] ?? CLEAN);
  });
  const passed = f.passed ?? NONE;
  const open = f.entered.get(key);
  if (open) {
    open.given = open.given.map((v, i) => either(v, given[i] ?? CLEAN));
    open.decidedBy = union(open.decidedBy, f.decidedBy);
    open.passed = union(open.passed, passed);
    open.again = true;
    return open.answer;
  }
  const summary: Summary = { given, answer: CLEAN, decidedBy: f.decidedBy, passed, again: false };
  const entered = new Map(f.entered).set(key, summary);
  const at = key.replace(/\(\)$/, "");
  const known = (): number =>
    weight([...summary.given, summary.answer]) +
    summary.decidedBy.size +
    summary.passed.size +
    writtenSoFar(f);
  for (;;) {
    const before = known();
    summary.again = false;
    const answer = run({
      ...f,
      owner,
      locals: new Map(params.map((p, i) => [p.name, summary.given[i]!] as const)),
      entered,
      parts: new Map(),
      decidedBy: summary.decidedBy,
      ...(summary.passed.size > 0 ? { passed: summary.passed } : {}),
      at,
      raw: undefined,
      outside: undefined,
      choosing: undefined,
      ended: undefined,
      // A body of no entity runs on no row: one it is given is an argument.
      ...(owner === undefined ? { row: undefined, onFresh: undefined } : {}),
      fresh: undefined,
    });
    if (!summary.again) return answer;
    summary.answer = shallow(either(summary.answer, answer));
    if (known() === before) return summary.answer;
  }
}

/** Read what a loop or a lambda runs once per row.  A turn reads what the ones before
 *  it wrote, so it is read until a turn adds nothing; `ended` counts what else a turn
 *  brings the next. */
function turns<T>(f: Frame, ended: () => number, run: () => T): T {
  const known = (): number => ended() + writtenSoFar(f);
  for (;;) {
    const before = known();
    const turn = run();
    if (known() === before) return turn;
  }
}

/** How much is known to be carried by `flows`.  It grows with every label joined in. */
const weight = (flows: readonly Flow[]): number =>
  flows.reduce(
    (n, v) =>
      n +
      v.own.size +
      (v.inside?.size ?? 0) +
      weight([...(v.fields?.values() ?? [])]) +
      new Set(v.built?.map(builtKey)).size,
    0,
  );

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

/** What a concrete's own function `name` hides, when the row it is called on is read as
 *  the abstract base `owner`, whose function is `fn`: the call runs the row's own. */
function byNearer(
  f: Frame,
  owner: string | undefined,
  name: string,
  fn: FunctionIR | undefined,
  args: readonly Flow[],
  argNames: ArgNames,
): Label {
  const own = (f.scope.subtypesOf?.(owner) ?? []).flatMap((sub) => {
    const nearer = f.scope.functionOf(sub, name);
    return nearer && nearer !== fn
      ? [whole(callFunction(f, `${sub}.${name}`, sub, nearer, args, argNames))]
      : [];
  });
  return union(...own);
}

/** A called operation's result.  An `extern` body is not visible, so it may
 *  answer anything it is given and anything on the row. */
function callOperation(
  f: Frame,
  owner: string,
  name: string,
  args: readonly Flow[],
  argNames?: ArgNames,
  fromRecord?: true,
): Flow {
  const op = f.body?.operationOf(owner, name);
  if (!op) return mixed(args);
  if (op.extern) {
    f.sinks?.unseen?.();
    return plus(mixed(args), hidden(f, f.body!.contentOf(owner)));
  }
  // A record may leave a field of a partial update out.
  const merged = fromRecord ? storedParams(op, { ...f, owner, row: undefined }) : undefined;
  const given = merged ? args.map((v, i) => either(v, merged[i] ?? CLEAN)) : args;
  return enter(f, `${owner}.${name}()`, owner, op.params, given, argNames, (inner) =>
    operationFlow(op, inner),
  );
}

/** What each parameter of `op`, a partial update of `f.owner`, holds where the request
 *  leaves it out: the stored value of its field.  Undefined for any other operation, whose
 *  parameters hold what was sent. */
function storedParams(op: OperationIR, f: Frame): Flow[] | undefined {
  return isMergePatchUpdate(op)
    ? op.params.map((p) => memberOf(f, f.owner, p.name, p.type))
    : undefined;
}

/** `f` where `op` is what the request itself runs. */
function asRequested(op: OperationIR, f: Frame): Frame {
  const stored = storedParams(op, f);
  return stored
    ? { ...f, locals: new Map(op.params.map((p, i) => [p.name, stored[i]!] as const)) }
    : f;
}

/** The gates of an operation run before its `when`, wherever they stand. */
function operationFlow(op: OperationIR, f: Frame): Flow {
  if (op.when && f.refuse) {
    const gates = op.statements.flatMap((s) => (s.kind === "requires" ? [s] : []));
    gate(op.when, gates.reduce(required, f));
  }
  return blockFlow(op.statements, f);
}

// ── Reads of what the request wrote ──────────────────────────────────────────

/** The member that stands for which rows of an entity there are. */
const ROWS = "";

/** What an event that was raised, or a resource that was called, is known by here: neither
 *  shares a name with an entity. */
export const ofEvent = (name: string): string => `event ${name}`;
const ofResource = (name: string): string => `resource ${name}`;

/** `f` for what a read asks of a stored row of `owner`. */
const onStored = (f: Frame, owner: string | undefined): Frame => ({
  ...f,
  owner,
  locals: new Map(),
  parts: new Map(),
  row: undefined,
  onFresh: undefined,
  sinks: undefined,
  choosing: undefined,
});

/** What the caller sent into the fields that pick and shape the rows of `call`, earlier in
 *  the same request: a read runs on what was saved before it. */
function readBack(f: Frame, call: ReadCall): Label {
  const { body, written } = f;
  const read = written && body?.readOf?.(call);
  if (!read || !body) return NONE;
  const on = onStored(f, read.owner);
  return union(
    ...read.tests.map((e) => whole(flowOf(e, on))),
    ...read.sorted.map(({ owner, field }) => body.memberLabel(owner, field)),
    ...read.over.map((owner) => body.memberLabel(owner, ROWS)),
    ...read.whole.map(written.into),
  );
}

/** Whether `e` reads what the caller sent and nothing of a row: a parameter of a handler or
 *  a workflow holds none. */
function ofTheCaller(e: ExprIR): boolean {
  let only = true;
  walkExprDeep(e, (n) => {
    if (n.kind === "ref") only &&= n.refKind === "param" || n.refKind === "enum-value";
    else if (n.kind === "member") only &&= n.receiverType.kind !== "id";
    else only &&= CALLERS.has(n.kind);
  });
  return only;
}

const CALLERS: ReadonlySet<ExprIR["kind"]> = new Set(["paren", "literal", "binary", "unary"]);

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
  // An arm is tried where none before it was taken.
  let tried = f;
  const arms: Arm[] = [
    ...e.arms.map((a, i) => {
      const selects = whole(flowOf(a.cond, tried));
      const value = flowOf(a.value, inBranch(holding(tried, a.cond), selects));
      tried = inBranch(tried, selects);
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
    const rest = e.subject ? inBranch(tried, subject.own) : tried;
    arms.push({ selects: NONE, value: flowOf(e.otherwise, rest), error: error(count) });
  }
  const lastError = arms.map((a) => a.error).lastIndexOf(true);
  if (lastError >= 0) refusal(f, union(...arms.slice(0, lastError + 1).map((a) => a.selects)));
  return choose(arms);
}

/** The operators no spelling of the catalogue names that answer elements of the
 *  receiver as they are. */
const KEEPS_ELEMENTS: ReadonlySet<string> = new Set([LIST_PLUS_ITEM, PART_GET]);

/** What a collection operator does with the rows of its receiver, as its catalogue row
 *  says: a new operator is followed from the day it is declared. */
const answersElements = (op: string): boolean =>
  KEEPS_ELEMENTS.has(op) || (collectionOp(op)?.returns ?? "").startsWith("element");

/** The value object `t` names, through any optional and list. */
export function valueObjectName(t: TypeIR | undefined): string | undefined {
  let cur = t;
  while (cur?.kind === "optional" || cur?.kind === "array")
    cur = cur.kind === "optional" ? cur.inner : cur.element;
  return cur?.kind === "valueobject" ? ownerName(cur) : undefined;
}

/** A member of `owner`, or of the body's own entity: what hides the field itself, and
 *  for a derived member what its expression reads.  Of a row being made (`f.row`) it is
 *  what was put into it; whoever makes the row knows the rest, and whoever reads it later
 *  does not. */
function memberOf(
  f: Frame,
  owner: string | undefined,
  member: string,
  type: TypeIR | undefined,
): Flow {
  const { row } = f;
  const declared = row && f.held ? NONE : f.scope.memberLabel(owner, member);
  const put = row?.holds.get(partMemberKey(owner ?? row.owner, member)) ?? NONE;
  const held = valueObjectName(type);
  const inside = held === undefined || (row && f.held) ? NONE : (f.scope.insideOf?.(held) ?? NONE);
  const v: Flow = {
    own: hidden(f, union(declared, put)),
    ...(inside.size > 0 ? { inside: hidden(f, inside) } : {}),
    ...(row ? { row } : {}),
  };
  const derived = f.scope.derivedOf?.(owner, member);
  if (derived) {
    const key = `${owner ?? f.owner ?? ""}.${member}`;
    return either(
      v,
      enter(f, key, owner, [], [], undefined, (inner) => flowOf(derived, inner)),
    );
  }
  const built = f.storedPart?.(owner, member) ?? [];
  return built.length > 0 ? { ...v, built } : v;
}

/** `f` where a member is read off `receiver`: on a row being made or not. */
const onRowOf = (f: Frame, receiver: Flow): Frame =>
  f.row === receiver.row ? f : { ...f, row: receiver.row };

/** Whether `e` is written `null`: comparing with it reads no value, only that there is
 *  one. */
const isNull = (e: ExprIR): boolean =>
  e.kind === "paren" ? isNull(e.inner) : e.kind === "literal" && e.lit === "null";

/** The operators that count, pick or walk the rows of their receiver: a value in one is
 *  read by their lambda or not at all.  Every other one compares or prints them. */
const LEAVES_ROWS: ReadonlySet<string> = new Set([
  ...["count", "any", "all", "where", "first", "firstOrNull", "map", "take", "skip"],
  ...["sortBy", "sum", "min", "max", "avg"],
  ...[COPY_WITH, LIST_PLUS_ITEM, PART_GET, PART_COPY, PART_HELD],
]);

function flowOf(e: ExprIR, f: Frame): Flow {
  switch (e.kind) {
    case "ref":
      switch (e.refKind) {
        case "this-prop":
        case "this-vo-prop":
        case "this-derived":
          return memberOf(f, f.owner, e.name, e.type);
        case "param":
        case "let":
        case "lambda":
        case "match-binding":
          return hiddenFlow(f, f.locals.get(e.name) ?? CLEAN);
        // A name of the model, of the caller, or of a row whose members say what hides
        // them.
        case "row":
        case "persisted":
        case "command":
        case "served":
        case "current-user":
        case "principal-copy":
        case "enum-value":
        case "helper-fn":
        case "workflow-fn":
        case "resource":
        case "store-field":
        case "unknown":
          return CLEAN;
        default: {
          const unhandled: never = e;
          return unhandled;
        }
      }
    case "member": {
      if (e.receiver.kind === "this") {
        return memberOf(f, f.owner, e.member, e.memberType);
      }
      const receiver = flowOf(e.receiver, f);
      const owner = holderNameOf(e.receiverType);
      // Which row it is read of shows in whether reading it fails.
      const at = { ...inBranch(f, receiver.own), scope: receiver.rows ?? f.scope };
      const redacted =
        f.judgesOther && owner ? at.scope.redactedLabel?.(owner, e.member) : undefined;
      const read =
        owner === undefined
          ? CLEAN
          : plus(
              memberOf(onRowOf(at, receiver), owner, e.member, e.memberType),
              hidden(f, redacted ?? NONE),
            );
      const rows = receiver.rows ? { rows: receiver.rows } : {};
      const field = receiver.fields?.get(e.member);
      if (field)
        return { ...rows, ...withInside(plus(field, union(whole(read), receiver.own)), read) };
      // What the caller sent into a part the body built, read off it again.
      const sent = receiver.built?.some(
        (b) => b.labelled && b.owner === owner && b.field === e.member,
      );
      // An operator written without parentheses (`xs.distinct`).
      const looks =
        e.receiverType.kind === "array" && !LEAVES_ROWS.has(e.member) ? insideOf(receiver) : NONE;
      // A field of a record the body knows field by field that was given nothing holds
      // nothing; a derived one reads the others.
      const names = f.scope.derivedOf;
      const ungiven = f.scope.valuesOnly && receiver.fields && names && !names(owner, e.member);
      const of = ungiven ? receiver.own : whole(receiver);
      // `xs.count`, a page's `total`: how many were picked.  `page.items` is them.
      const same = e.memberType.kind === "array" || answersElements(e.member);
      const picked = owner === undefined ? (receiver.picked ?? NONE) : NONE;
      const rowsOf = same ? NONE : picked;
      const own = union(whole(read), of, looks, rowsOf, f.callerSent && sent ? SENT : NONE);
      // Only a part, or a list of them, holds parts of its own.
      const holds = e.memberType.kind === "array" || entityNameOf(e.memberType) !== undefined;
      const v: Flow = {
        own,
        ...(read.inside ? { inside: read.inside } : {}),
        ...(read.row ? { row: read.row } : {}),
        ...(same && picked.size > 0 ? { picked } : {}),
      };
      return holds ? withBuilt({ ...v, ...rows }, receiver, read) : v;
    }
    case "method-call": {
      const receiver = flowOf(e.receiver, f);
      // A lambda's parameter is an element of the receiver.
      const args = e.args.map((a) =>
        a.kind === "lambda" ? perRow(a, receiver, e.member, f) : flowOf(a, f),
      );
      if (e.isCollectionOp) {
        // An item goes into the list as it is; what else is given is compared or counted.
        const picks = answersElements(e.member) || e.member === PART_GET;
        const given = mixed(args);
        // What picks the rows is told by how many there are, not by a field of one.  An
        // item that is no row is what it was compared with.
        const list = e.receiverType;
        const rows = f.scope.valuesOnly && list.kind === "array" && holdsRecord(list.element);
        const picked = union(receiver.picked ?? NONE, rows && picks ? given.own : NONE);
        const by =
          e.member === LIST_PLUS_ITEM
            ? union(...args.map(whole))
            : rows && picks
              ? NONE
              : given.own;
        // The first of none is refused, so whoever has it is told nothing by it; where it is
        // a list or may be null, a search inside may have picked it.
        const told =
          collectionOp(e.member)?.partial &&
          list.kind === "array" &&
          list.element.kind !== "array" &&
          list.element.kind !== "optional";
        const kept = { picked: told || picked.size === 0 ? undefined : picked };
        // The first of no rows is no value: the call is refused.
        if (collectionOp(e.member)?.partial) refusal(f, receiver.own);
        // Nor is there a part to go on with where none has the id.
        if (e.member === PART_GET) found(f, given.own);
        if ((e.member === "map" || e.member === COPY_WITH) && args[0])
          return {
            ...plus(args[0], receiver.own),
            picked: union(args[0].picked ?? NONE, picked),
          };
        const looks = LEAVES_ROWS.has(e.member) ? NONE : insideOf(receiver);
        const added = e.member === LIST_PLUS_ITEM ? args : [];
        const answer = answersElements(e.member)
          ? { ...withInside(plus(receiver, union(by, looks)), ...added), ...kept }
          : {
              own: union(whole(receiver), by, looks, picked),
            };
        // A sum or a count holds none of the parts it was computed from.
        return holdsRecord(e.resultType) ? withBuilt(answer, receiver, ...args) : answer;
      }
      const owner = e.receiver.kind === "this" ? f.owner : holderNameOf(e.receiverType);
      if (e.receiver.kind !== "this" && owner === undefined) {
        return mixed([receiver, ...args]);
      }
      const fn = f.scope.functionOf(owner, e.member);
      // Which row it runs on is chosen: what it refuses or writes tells.
      const on =
        e.receiver.kind === "this"
          ? inBranch(f, receiver.own)
          : onRowOf(inBranch(f, receiver.own), receiver);
      const result =
        fn || owner === undefined
          ? callFunction(on, `${owner ?? ""}.${e.member}`, owner, fn, args, e.argNames)
          : callOperation(on, owner, e.member, args, e.argNames);
      return plus(
        result,
        union(whole(receiver), byNearer(on, owner, e.member, fn, args, e.argNames)),
      );
    }
    case "call": {
      const leaves =
        e.callKind === "resource-op" || e.callKind === "remote-api-op" || e.callKind === "port-op";
      const args = e.args.map((a) => flowOf(a, leaves ? { ...f, outside: true } : f));
      switch (e.callKind) {
        case "function": {
          const fn = f.scope.functionOf(f.owner, e.name);
          return plus(
            callFunction(f, `${f.owner ?? ""}.${e.name}`, f.owner, fn, args, e.argNames),
            byNearer(f, f.owner, e.name, fn, args, e.argNames),
          );
        }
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
        case "part-operation": {
          // Which part it runs on is chosen: what it refuses or writes tells.
          const on = e.on.kind === "this" ? CLEAN : flowOf(e.on, f);
          const at = e.on.kind === "this" ? f : onRowOf(inBranch(f, whole(on)), on);
          return plus(callOperation(at, e.part, e.name, args, e.argNames), whole(on));
        }
        case "domain-service": {
          const { service, op: name } = e.serviceRef;
          const op = (f.body ?? f.scope).serviceOf?.(service, name);
          // A body nobody can read may answer whatever it is given holds.
          if (!op) return plus(mixed(args), union(...e.args.map((a) => contentTaken(a, f))));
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
          const hides = (name: string, a: Flow): boolean => {
            const field = f.raw ? undefined : vo?.fields.find((x) => x.name === name);
            return (
              field !== undefined &&
              (field.access === "secret" || f.body?.keptBy?.(field, readWhole(a)) === true)
            );
          };
          return {
            own: NONE,
            fields: new Map(
              args.map(
                (a, i) =>
                  [
                    names[i]!,
                    hides(names[i]!, a)
                      ? withInside(CLEAN, { own: NONE, inside: readWhole(a) })
                      : a,
                  ] as const,
              ),
            ),
          };
        }
        case "free": {
          // `snapshot(row)` takes the row's response record, unredacted.  The
          // record has no field nobody reads.
          const row = e.stdlibSnapshot?.aggregate;
          const inside = row === undefined ? NONE : (f.body?.contentOf(row) ?? NONE);
          const content = new Map([...inside].filter(([, m]) => !revealsToNobody(m.unless)));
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
          // That it is called at all shows there too.
          if (args.length === 0) store(f, taker, CLEAN);
          // A resource answers what was put into it.
          return e.callKind === "resource-op"
            ? plus(mixed(args), f.written?.into(ofResource(e.resourceOp.resourceName)) ?? NONE)
            : mixed(args);
        }
        case "repo-read": {
          const { repo, aggregate, method, retrievalName, synthCriterion } = e.repoRead;
          const call: ReadCall = {
            aggregate,
            repository: repo,
            find: method,
            retrieval: retrievalName,
            criterion: synthCriterion?.name,
          };
          const by = plus(mixed(args), readBack(f, call));
          const t = e.resultType;
          if (t && t.kind !== "array" && t.kind !== "optional") found(f, by.own);
          return foundBy(f, by, call);
        }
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
      // A `return` in its block ends the lambda alone.
      return e.body ? flowOf(e.body, f) : blockFlow(e.block ?? [], { ...f, ended: undefined });
    case "object":
      return {
        own: NONE,
        fields: new Map(e.fields.map((x) => [x.name, flowOf(x.value, f)] as const)),
      };
    case "match":
      return matchFlow(e, f);
    // Of the operands of a choice one is computed: what decided it shows in what
    // that one writes or refuses.
    case "ternary": {
      const selects = whole(flowOf(e.cond, f));
      const inner = inBranch(f, selects);
      return choose([
        { selects, value: flowOf(e.then, holding(inner, e.cond)), error: false },
        { selects: NONE, value: flowOf(e.otherwise, inner), error: false },
      ]);
    }
    case "coalesce": {
      const left = flowOf(e.left, f);
      return plus(either(left, flowOf(e.fallback, inBranch(f, whole(left)))), whole(left));
    }
    case "paren": {
      // A permission query is decided as the gates it answers for are.
      if (e.can) return { own: gateLabel(e.inner, f) };
      const inner = flowOf(e.inner, f);
      if (e.exposed && f.choosing && whole(inner).size > 0 && ofTheCaller(e.inner))
        return { own: f.written?.accepts(e) ?? whole(inner) };
      if (!e.exposed || f.callerSent || f.raw || f.scope.unwaived) return inner;
      f.sinks?.accept(e, union(readWhole(inner), contentTaken(e.inner, f, f.outside)));
      return CLEAN;
    }
    case "new":
      return { own: NONE, built: build(f, e.partName, e.fields) };
    case "binary": {
      const taken = isNull(e.left) || isNull(e.right) ? present : readWhole;
      const left = taken(flowOf(e.left, f));
      const lazy = e.op === "&&" || e.op === "||";
      const reached = e.op === "&&" ? holding(f, e.left) : f;
      const right = flowOf(e.right, lazy ? inBranch(reached, left) : reached);
      return { own: union(left, taken(right)) };
    }
    case "this": {
      const inside = f.owner === undefined ? NONE : (f.scope.insideOf?.(f.owner) ?? NONE);
      return {
        own: NONE,
        ...(inside.size > 0 ? { inside: hidden(f, inside) } : {}),
        ...(f.row ? { row: f.row } : {}),
      };
    }
    // The value mixes every child's.
    case "literal":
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
      // A list holds what is put into it; what else there is reads it.
      const v: Flow =
        e.kind === "list"
          ? withInside({ own: union(...parts.map(whole)) }, ...parts)
          : mixed(parts);
      return withBuilt(v, ...parts);
    }
    default: {
      const unhandled: never = e;
      return unhandled;
    }
  }
}

/** The answer of a lambda `op` runs on each row of `rows`: how many times it runs
 *  shows how many rows there are, and `any` and `all` stop at the first that decides. */
function perRow(e: Extract<ExprIR, { kind: "lambda" }>, rows: Flow, op: string, f: Frame): Flow {
  const each = inBranch(withLocal(f, e.param, rows), rows.own);
  // A lambda ends nothing but itself.
  const ended = (): number => 0;
  return turns(f, ended, () => {
    const answer = flowOf(e, each);
    const stops = op === "any" || op === "all" ? whole(answer) : NONE;
    return stops.size > 0 ? flowOf(e, inBranch(each, stops)) : answer;
  });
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
    if (s.kind !== "if" && s.kind !== "for-each" && s.kind !== "variant-match") continue;
    const branches = branchesOf(s).map((b) => endsOf(b, f));
    value ||= branches.some((b) => b.value);
    if (branches.every((b) => !b.runsOn)) return { value, runsOn: false };
  }
  return { value, runsOn: true };
}

/** The bodies one branching statement chooses between, the absent `else`
 *  included, and a loop that runs no row. */
const branchesOf = (
  s: Extract<StmtIR, { kind: "if" | "for-each" | "variant-match" }>,
): StmtIR[][] =>
  s.kind === "if"
    ? [s.thenBody, s.elseBody ?? []]
    : s.kind === "for-each"
      ? [s.body, []]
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
  if (!f.echo && !f.refuse) return;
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
  for (const inv of vo.invariants) {
    refusal(f, labelOf(inv.expr, scope));
    if (inv.message === undefined || !f.echo) continue;
    for (const { ref } of ruleParamRefs(inv)) {
      const read = labelOf(ref, scope);
      if (read.size > 0) f.echo(read);
    }
  }
}

/** `xs := xs + x`: what `xs += x` does. */
function appendsToItself(s: Extract<StmtIR, { kind: "assign" | "remove" }>): boolean {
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
        if (s.value.kind !== "match" && returnsError(s, f)) refusal(f);
        f.ended?.(union(f.decidedBy, f.passed ?? NONE));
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
        const ends = watchingEnds(f);
        const inner = inBranch(ends.inside, cond);
        if (choiceShows(branchesOf(s), f)) selects = union(selects, cond);
        if (s.thenBody.length > 0) add(branchFlow(s.thenBody, holding(inner, s.cond)));
        if (s.elseBody) add(branchFlow(s.elseBody, inner));
        f = inBranch(f, ends.ended());
        break;
      }
      case "variant-match": {
        const subject = flowOf(s.subject, f);
        const ends = watchingEnds(f);
        const inner = inBranch(ends.inside, subject.own);
        if (choiceShows(branchesOf(s), f)) selects = union(selects, subject.own);
        for (const a of s.arms) {
          add(branchFlow(a.body, a.binding ? withLocal(inner, a.binding, subject) : inner));
        }
        if (s.elseBody) add(branchFlow(s.elseBody, inner));
        f = inBranch(f, ends.ended());
        break;
      }
      case "for-each": {
        const rows = flowOf(s.iterable, f);
        const part = entityNameOf(s.elementType);
        const ends = watchingEnds(withLocal(f, s.var, rows));
        const row =
          part === undefined
            ? ends.inside
            : { ...ends.inside, parts: new Map(f.parts).set(s.var, part) };
        // Zero rows run on past the loop, so a `return` in it shows whether there was one.
        if (choiceShows(branchesOf(s), f)) selects = union(selects, whole(rows));
        // A turn runs only where none before it ended the body.
        const turn = turns(
          f,
          () => ends.ended().size,
          () => branchFlow(s.body, inBranch(row, union(whole(rows), ends.ended()))),
        );
        add(turn);
        f = inBranch(f, ends.ended());
        break;
      }
      case "precondition":
        echoRule(s, f);
        gate(s.expr, f);
        f = admitted(f, s.expr);
        break;
      case "requires":
        gate(s.expr, f);
        f = required(f, s);
        break;
      case "expression":
        flowOf(s.expr, f);
        break;
      case "call": {
        const given: Frame = f;
        const args = s.args.map((a) => flowOf(a, given));
        switch (s.target) {
          case "private-operation":
            if (f.owner !== undefined) callOperation(f, f.owner, s.name, args);
            break;
          case "function": {
            const key = `${f.owner ?? ""}.${s.name}`;
            callFunction(f, key, f.owner, f.scope.functionOf(f.owner, s.name), args, undefined);
            break;
          }
          // The browser's own: its bodies hold only what a response gave them.
          case "action":
          case "store-action":
            break;
          default: {
            const unhandled: never = s;
            return unhandled;
          }
        }
        break;
      }
      case "assign":
      case "add":
      case "remove":
        if (s.kind !== "add") {
          const at = landsIn(f, s.target);
          const part = f.body?.partOf(at.owner, at.field);
          if (part !== undefined && !appendsToItself(s))
            refusal(f, hidden(f, f.body?.refsTo?.(part) ?? NONE));
        }
        store(
          chosenPart(f, s.target),
          {
            exit: "field",
            ...landsIn(f, s.target),
            site: s,
            named: namedIn(s.value, f),
            ...(s.kind !== "assign" || appendsToItself(s) ? { adds: true } : {}),
          },
          flowOf(s.value, f),
        );
        break;
      case "emit": {
        // Which tenant hears it tells what the tenant was computed from.
        const to: Frame = s.inOrg ? inBranch(f, whole(flowOf(s.inOrg, f))) : f;
        store(to, { exit: "event", owner: s.eventName }, CLEAN);
        const fields = new Map<string, Flow>();
        for (const x of s.fields) {
          const field = { exit: "event", owner: s.eventName, field: x.name } as const;
          const v = flowOf(x.value, f);
          store(to, field, v, x.value);
          fields.set(x.name, v);
        }
        f.written?.raise(s.eventName, fields, f);
        break;
      }
      case "append":
        create(f, s.aggName, s.args);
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

/** The label of which row the local `name` holds, where the caller named it. */
const rowKey = (f: Frame, name: string): string => `row ${name} of ${f.at ?? ""}`;

/** The reads that name one row by its id. */
const BY_ID: ReadonlySet<IfLetOp | RepoOp> = new Set(["load", "load-optional"]);

/** The reads that name one row: by its id, or by a `unique` key. */
const NAMES_ROW: ReadonlySet<IfLetOp | RepoOp> = new Set([
  ...BY_ID,
  "load-by-key",
  "load-by-key-optional",
]);

/** What the local `name` holds once it is bound to the row `from`, another one, holds. */
function renamed(f: Frame, from: ExprIR | undefined, name: string): Flow {
  const v = from ? flowOf(from, f) : CLEAN;
  if (from?.kind !== "ref") return v;
  const [was, is] = [rowKey(f, from.name), rowKey(f, name)];
  return v.own.has(was)
    ? { ...v, own: new Map([...v.own].map(([k, p]) => [k === was ? is : k, p] as const)) }
    : v;
}

/** `v` for a call on the row `target` holds, to which it is no news which row that is. */
function onNamed(f: Frame, target: string, v: Flow): Flow {
  if (!f.callerSent) return v;
  const drop = (l: Label): Label =>
    l.has(rowKey(f, target)) ? new Map([...l].filter(([k]) => k !== rowKey(f, target))) : l;
  const { fields } = v;
  return {
    ...v,
    own: drop(v.own),
    ...(fields
      ? { fields: new Map([...fields].map(([k, x]) => [k, onNamed(f, target, x)] as const)) }
      : {}),
  };
}

/** `f` for a call on the row the local `target` holds. */
const onTarget = (f: Frame, target: string): Frame => ({
  ...f,
  decidedBy: onNamed(f, target, { own: f.decidedBy }).own,
  ...(f.fresh?.has(target) ? { onFresh: true as const } : {}),
});

/** Whether a workflow statement holds one that ends the body: only a refusal
 *  does. */
function stops(s: WorkflowStmtIR): boolean {
  let ends = false;
  walkWorkflowStmtsDeep(s, (n) => {
    if (n.kind === "fail" || n.kind === "not-found") ends = true;
  });
  return ends;
}

/** What `s` answers.  The present caller gets it as its handler answers them,
 *  redacted and behind its gates, and so carries only what was sent.  Anybody
 *  else, who reads it later or for whom a block ran as another principal, reads
 *  what the handler computed it from; so does who records what left (`unwaived`). */
function answerOf(f: Frame, s: Extract<WorkflowStmtIR, { kind: "send" }>, sent: Fields): Flow {
  const given: Flow = { own: union(...[...sent.values()].map(whole)) };
  const forOthers = f.held === undefined || f.judgesOther === true || f.scope.unwaived === true;
  const target = f.body?.handlerOf(s.context, s.record, forOthers);
  if (!target) return given;
  const from = { ...given, rows: target.scope };
  const key = `${s.context}.${s.record}()`;
  if (!forOthers) return from;
  const { unit, scope } = target;
  const params = unit.params ?? [];
  const outer: Frame = { ...alone(scope), body: scope, entered: f.entered };
  const brought = params.map((p) => received(p, sent));
  const answer = enter(outer, key, undefined, params, brought, undefined, (inner) => {
    let failed: Label = NONE;
    const fail = (l: Label): void => {
      failed = union(failed, l);
    };
    const value = unitFlow(unit, { ...inner, fail });
    return plus(value, failed);
  });
  return hiddenFlow(f, { ...answer, rows: scope });
}

/** `f` after `stmts`: the names they bind and the gates they passed. */
function afterWorkflow(stmts: readonly WorkflowStmtIR[], outer: Frame): Frame {
  let f = outer;
  const bind = (name: string, v: Flow): void => {
    f = withLocal(f, name, v);
  };
  const args = (es: readonly ExprIR[], call: ReadCall): Flow =>
    foundBy(f, mixed(es.map((e) => flowOf(e, f))), call);
  // Which row it is, where the caller names one by its id or its key: a body that runs on
  // that row changes the one the caller asked for, as its own route does.  A row a predicate
  // picks is as much as it was compared with, and so is one of a key the request wrote.
  const named = (name: string, op: IfLetOp | RepoOp, by: Flow, stored: Label): Flow => {
    if (!f.callerSent || !NAMES_ROW.has(op)) return plus(by, stored);
    const one: Label =
      whole(by).size > 0
        ? new Map([hiddenMember(undefined, rowKey(f, name), SENT_BY_CALLER)])
        : NONE;
    return { own: BY_ID.has(op) ? one : union(one, stored) };
  };
  // A row is as hidden as the key it was found by, and where there is none, the
  // call is refused.
  const one = (es: readonly ExprIR[], call: ReadCall, stored: Label = NONE): Flow => {
    const by = args(es, call);
    found(f, union(by.own, stored));
    return by;
  };
  for (const s of stmts) {
    switch (s.kind) {
      case "precondition":
      case "requires":
        gate(s.expr, f);
        f = admitted(f, s.expr);
        break;
      case "expr-let":
        bind(s.name, flowOf(s.expr, f));
        break;
      case "factory-let":
        if (f.judgesOther) f.rules?.forOther(s.aggName, undefined, f.held ?? new Set());
        create(f, s.aggName, s.fields);
        bind(s.name, CLEAN);
        f = { ...f, fresh: new Set([...(f.fresh ?? []), s.name]) };
        break;
      case "repo-let": {
        const call: ReadCall = {
          aggregate: s.aggName,
          repository: s.repoName,
          find: s.method,
          retrieval: s.retrievalName,
          criterion: s.synthCriterion?.name,
        };
        const stored = readBack(f, call);
        const finds = s.returnType.kind !== "array" && s.returnType.kind !== "optional";
        bind(
          s.name,
          named(s.name, s.op, finds ? one(s.args, call, stored) : args(s.args, call), stored),
        );
        break;
      }
      case "repo-run": {
        const call: ReadCall = {
          aggregate: s.aggName,
          repository: s.repoName,
          retrieval: s.retrievalName,
          criterion: s.synthCriterion?.name,
          sort: s.synthSort,
        };
        const stored = readBack(f, call);
        const { offset, limit } = s.page ?? {};
        const cut = [offset, limit].filter((e) => e !== undefined);
        bind(s.name, plus(args([...s.retrievalArgs, ...cut], call), stored));
        break;
      }
      case "history-let":
      case "event-stream-let": {
        const call: ReadCall = { trail: s.aggName };
        const stored = readBack(f, call);
        bind(s.name, plus(one([s.id], call, stored), stored));
        break;
      }
      // Read the way their routes read them, masks applied.
      case "instance-let": {
        const call: ReadCall = { workflow: s.workflowName };
        const stored = readBack(f, call);
        bind(s.name, plus(s.read.op === "one" ? one([s.read.key], call, stored) : CLEAN, stored));
        break;
      }
      case "projection-let": {
        const call: ReadCall = { projection: s.projectionName };
        const key = plus(
          either(args(s.args ?? [], call), s.read.op === "one" ? one([s.read.key], call) : CLEAN),
          readBack(f, call),
        );
        // Applied for the principal the block runs as, not for the caller.
        const row = f.judgesOther ? f.body?.rowOf(s.projectionName) : undefined;
        const fields =
          row && new Map([...row].map(([field, l]) => [field, { own: hidden(f, l) }] as const));
        bind(s.name, fields ? { ...key, fields } : key);
        break;
      }
      case "op-call": {
        const on = onTarget(f, s.target);
        const given = s.args.map((a) => onNamed(f, s.target, flowOf(a, f)));
        if (f.judgesOther) f.rules?.forOther(s.aggName, s.op, f.held ?? new Set());
        const result = callOperation(on, s.aggName, s.op, given, undefined, s.fromRecord);
        const gates = f.body?.operationOf(s.aggName, s.op)?.statements ?? [];
        const passed = gates.reduce((g, x) => (x.kind === "requires" ? required(g, x) : g), on);
        f.written?.saved(s.aggName, passed);
        if (s.result) bind(s.result.name, result);
        break;
      }
      case "send": {
        const fields = new Map<string, Flow>();
        const { context } = s;
        if (s.fields.length === 0) store(f, { exit: "send", owner: s.record, context }, CLEAN);
        for (const x of s.fields) {
          const to = { exit: "send", owner: s.record, context, field: x.name } as const;
          const v = flowOf(x.value, f);
          store(f, to, v, x.value);
          fields.set(x.name, v);
        }
        const decidedBy = union(f.decidedBy, f.passed ?? NONE);
        if (f.judgesOther || decidedBy.size > 0) {
          const [held, other] = [f.held ?? new Set<string>(), f.judgesOther === true];
          const labels = new Map([...fields].map(([name, v]) => [name, whole(v)] as const));
          f.rules?.sent(s.context, s.record, { held, other, decidedBy, fields: labels });
        }
        const caught = f.written?.caughtBy?.(s.context, s.record);
        let answer: Flow = CLEAN;
        if (caught) {
          const { body, home } = caught;
          const params = body.params ?? [];
          const given = params.map((p) => received(p, fields));
          const key = `${s.context}.${body.name}()`;
          answer = enter(f, key, undefined, params, given, undefined, (inner) => {
            let failed: Label = NONE;
            const fail = (l: Label): void => {
              failed = union(failed, l);
            };
            return plus(unitFlow(body, { ...inner, ...home, fail }), failed);
          });
        }
        if (s.result) bind(s.result.name, either(answerOf(f, s, fields), answer));
        break;
      }
      case "resource-call":
      case "domain-service-call":
        flowOf(s.call, f);
        break;
      case "for-each": {
        // A tenant loop's row is an id the platform read: it carries no value.
        const rows = s.over === "rows" ? flowOf(s.iterable, f) : CLEAN;
        const row = withLocal(inBranch(f, rows.own), s.var, rows);
        turns(
          f,
          () => 0,
          () => afterWorkflow(s.body, row),
        );
        break;
      }
      case "if-let": {
        const call: ReadCall = {
          aggregate: s.aggName,
          repository: s.repoName,
          find: s.findMethod,
          criterion: s.synthCriterion.name,
        };
        const row =
          s.op === "bound"
            ? renamed(f, s.retrievalArgs[0], s.var)
            : named(s.var, s.op, args(s.retrievalArgs, call), readBack(f, call));
        const inner = inBranch(f, row.own);
        afterWorkflow(s.thenBody, withLocal(inner, s.var, row));
        afterWorkflow(s.elseBody ?? [], inner);
        f = past(f, row.own, stops(s));
        break;
      }
      case "if": {
        const cond = whole(flowOf(s.cond, { ...f, choosing: true }));
        const inner = inBranch(f, cond);
        afterWorkflow(s.thenBody, holding(inner, s.cond));
        afterWorkflow(s.elseBody ?? [], inner);
        f = past(f, cond, stops(s));
        break;
      }
      case "variant-match": {
        const subject = flowOf(s.subject, f);
        const inner = inBranch(f, subject.own);
        for (const a of s.arms) {
          afterWorkflow(a.body, a.binding ? withLocal(inner, a.binding, subject) : inner);
        }
        afterWorkflow(s.elseBody ?? [], inner);
        f = past(f, subject.own, stops(s));
        break;
      }
      case "with-tenant":
      case "with-user":
        // A write in it is that principal's: its gates admit it there.
        afterWorkflow(
          s.body,
          f.callerSent
            ? { ...f, held: new Set(), heldIfSent: undefined, block: s }
            : { ...f, judgesOther: true },
        );
        break;
      case "fail": {
        // Read even when nobody asks for the answer: it can accept or call out.
        const answers = whole(flowOf(s.value, f));
        // Which way a sent body ended tells what the caller sent decided it by.
        f.fail?.(f.callerSent ? union(answers, f.decidedBy) : answers);
        refusal(f);
        break;
      }
      case "assign":
        store(f, { exit: "state", ...landsIn(f, s.target) }, flowOf(s.value, f));
        break;
      case "emit":
        store(f, { exit: "event", owner: s.eventName }, CLEAN);
        for (const x of s.fields) {
          const to = { exit: "event", owner: s.eventName, field: x.name } as const;
          store(f, to, flowOf(x.value, f), x.value);
        }
        break;
      case "not-found":
        refusal(f);
        break;
      case "repo-delete": {
        // That the row is gone tells what decided it.
        store(f, { exit: "newRow", owner: s.aggName }, CLEAN);
        const body = f.body?.destroyOf?.(s.aggName);
        if (!body) break;
        if (f.judgesOther) f.rules?.forOther(s.aggName, body.name, f.held ?? new Set());
        callOperation(f, s.aggName, body.name, []);
        break;
      }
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
    entered: new Map(),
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
  return answered(scope, owner, (f) => blockFlow(op.statements, asRequested(op, f)));
}

/** What a handler or a workflow `create` answers: its `returnValue`, in the
 *  names and gates of its statements, and the value of each early `fail`. */
export function workflowAnswer(unit: AnsweringUnit, scope: BodyScope): AnswerFlow {
  return answered(scope, undefined, (start) => unitFlow(unit, start));
}

/** The value `unit` answers, entered at `start`. */
function unitFlow(unit: AnsweringUnit, start: Frame): Flow {
  const f = afterWorkflow(unit.statements, start);
  const value = unit.returnValue;
  if (!value) return CLEAN;
  return value.kind === "match" ? matchFlow(value, f, unit.returnTags) : flowOf(value, f);
}

/** What a parameter of a handler that catches a record holds: the whole record, or the
 *  field it names. */
const received = (p: ParamIR, fields: Fields): Flow => fields.get(p.name) ?? { own: NONE, fields };

// ── What a refusal tells ─────────────────────────────────────────────────────

/** One body that may refuse its caller. */
export type RefusingBody = { operation: OperationIR; owner: string } | { unit: AnsweringUnit };

/** What the refusals in one body, the asked one or one it calls, are decided
 *  by. */
export interface Refusal {
  /** The called bodies it stands in, outermost first: `<Owner>.<name>()`,
   *  separated by spaces.  Empty for the asked body itself. */
  through: string;
  decidedBy: Label;
  /** What the keys it finds a row or a part by were computed from. */
  sought: Label;
}

/** What `body`'s refusals are decided by that its caller may not read: whoever
 *  sees whether a call is refused finds out about it by trying.  `accept` is
 *  told of each `exposed(…)`, `rules` of what an entity's rules can refuse.
 *  `from` is what reached the body, where that was no request of its own. */
export function refusalLabels(
  body: RefusingBody,
  scope: BodyScope,
  accept: MaskSinks["accept"],
  rules: RuleSinks,
  from?: SentFrom,
): Refusal[] {
  const decided = new Map<string, Label>();
  const sought = new Map<string, Label>();
  const into = (of: Map<string, Label>) => (l: Label, through: string) => {
    of.set(through, union(of.get(through) ?? NONE, l));
  };
  const params = (from && "unit" in body && body.unit.params) || [];
  const fields = new Map([...(from?.fields ?? [])].map(([k, own]) => [k, { own }] as const));
  const f: Frame = {
    scope,
    body: scope,
    owner: "operation" in body ? body.owner : undefined,
    locals: new Map(params.map((p) => [p.name, received(p, fields)] as const)),
    entered: new Map(),
    decidedBy: from?.decidedBy ?? NONE,
    parts: new Map(),
    held: from?.held ?? new Set(),
    ...(from?.other ? { judgesOther: true } : {}),
    sinks: { accept, store: () => {} },
    rules,
    refuse: into(decided),
    seek: into(sought),
  };
  if ("operation" in body) operationFlow(body.operation, asRequested(body.operation, f));
  else unitFlow(body.unit, f);
  // A key refuses the call too, so every body in `sought` is in `decided`.
  return [...decided].map(([through, decidedBy]) => ({
    through,
    decidedBy,
    sought: sought.get(through) ?? NONE,
  }));
}

/** What the writes of a body are looked up in. */
export type WriteNames = Pick<
  BodyScope,
  | "functionOf"
  | "operationOf"
  | "partOf"
  | "serviceOf"
  | "createOf"
  | "destroyOf"
  | "readOf"
  | "claims"
> & {
  workflowFunctionOf?: BodyScope["workflowFunctionOf"];
  /** What each save of a stored row of `owner` stamps. */
  stampsOf?: (owner: string) => readonly { field: string; value: ExprIR }[];
  /** As in `Written`. */
  caughtBy?: (context: string, record: string) => SentBody | undefined;
  /** The fields of the part `part`, and of the parts inside it. */
  fieldsOfPart: (part: string) => readonly FieldRef[];
  derivedOf: (owner: string, member: string) => ExprIR | undefined;
};

type AppliersOf = (owner: string) => readonly ApplyIR[];

/** The body a sent record runs in, with what its writes are looked up in: the names of the
 *  context it belongs to. */
export interface SentBody {
  body: RequestBody;
  names: WriteNames;
  appliersOf: AppliersOf;
}

/** The fields `op`, of `owner`, writes, whatever it writes into them. */
export function writtenFields(
  op: OperationIR,
  owner: string,
  appliers: readonly ApplyIR[],
  names: WriteNames,
): FieldRef[] {
  return fieldWrites(op, owner, appliers, names, SENT);
}

/** Where `op` writes each field, by `partMemberKey`: the statement, and the called body
 *  it stands in (undefined in `op` itself).  Undefined where it calls a body that is not
 *  visible, which may write any field. */
export function writeSites(
  op: OperationIR,
  owner: string,
  appliers: readonly ApplyIR[],
  names: WriteNames,
): ReadonlyMap<string, readonly WriteSite[]> | undefined {
  const sites = new Map<string, WriteSite[]>();
  let unseen = false;
  fieldWrites(op, owner, appliers, names, SENT, {
    unseen: () => {
      unseen = true;
    },
    wrote: (w, { site: stmt, at }) => {
      const field = partMemberKey(w.owner, w.field);
      const known = sites.get(field) ?? [];
      if (known.some((k) => k.stmt === stmt && k.at === at)) return;
      sites.set(field, [...known, { ...(stmt ? { stmt } : {}), ...(at ? { at } : {}) }]);
    },
  });
  return unseen ? undefined : sites;
}

/** One place a field is written in. */
export interface WriteSite {
  stmt?: StmtIR;
  at?: string;
}

/** Every write `op` makes, whatever it writes, with the gates and the conditions its caller
 *  has passed there. */
export function heldWrites(
  op: OperationIR,
  owner: string,
  appliers: readonly ApplyIR[],
  names: WriteNames,
): (FieldRef & { held: ReadonlySet<string> })[] {
  const out: (FieldRef & { held: ReadonlySet<string> })[] = [];
  fieldWrites(op, owner, appliers, names, SENT, {
    unseen: () => {},
    wrote: (w, by) => out.push({ ...w, held: by.held ?? new Set() }),
  });
  return out;
}

// ── What a body leaves for somebody else ─────────────────────────────────────

/** One body, in the statement family it is written in. */
export type StoringBody =
  /** `op` is the operation they are the body of. */
  | { stmts: readonly StmtIR[]; op?: OperationIR }
  | { workflow: readonly WorkflowStmtIR[]; answers?: ExprIR }
  | { expr: ExprIR };

const storing = (scope: BodyScope, owner: string | undefined, sinks: MaskSinks): Frame => ({
  scope,
  body: scope,
  owner,
  locals: new Map(),
  entered: new Map(),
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
  if ("stmts" in body) return whole(blockFlow(body.stmts, body.op ? asRequested(body.op, f) : f));
  if ("expr" in body) return whole(flowOf(body.expr, f));
  const after = afterWorkflow(body.workflow, f);
  return body.answers ? whole(flowOf(body.answers, after)) : NONE;
}

/** `followStores` for the handler of a record that was sent, with what each of its
 *  fields arrives with. */
export function followSent(
  unit: AnsweringUnit,
  arrives: ReadonlyMap<string, Label>,
  scope: BodyScope,
  sinks: MaskSinks,
): void {
  const fields = new Map([...arrives].map(([name, own]) => [name, { own }] as const));
  const params = (unit.params ?? []).map((p) => [p.name, received(p, fields)] as const);
  unitFlow(unit, { ...storing(scope, undefined, sinks), locals: new Map(params) });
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

/** What reveals that a value came from the caller: no gate a model can write. */
const SENT_BY_CALLER: ExprIR = { kind: "literal", lit: "string", value: "sent by the caller" };

/** The label of a value the caller sent. */
const CALLER = "caller";
const SENT: Label = new Map([hiddenMember(undefined, CALLER, SENT_BY_CALLER)]);

/** The fields of the row that `op`, of `owner`, writes something its caller
 *  sent into, or writes in a part its caller picked, in the order it reaches them.  An event `appliers` fold carries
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
  names: WriteNames,
): FieldRef[] {
  const written = following(owner, op.params, () => appliers, names, NONE);
  blockFlow(op.statements, written.f);
  written.f.written?.saved(owner, written.f);
  return [...written.fields.values()];
}

/** One field a request writes something its caller sent into. */
export interface RequestWrite extends FieldRef {
  /** The gates passed where it is written, and the block for another principal it stands
   *  in. */
  held: ReadonlySet<string>;
  block?: WorkflowStmtIR;
  /** Every `exposed(…)` that accepts it, where nothing else the caller sent decides it. */
  accepted?: readonly ExprIR[];
}

/** `callerWrites` for a request that runs `body`, of the workflow `owner` if of one: every
 *  operation, service and sent record it reaches is one body with it, and a field one of
 *  them writes answers what the caller sent to the next.  Which row a call runs on is the
 *  caller's to name; a row the request made has nothing to write over. */
export function requestWrites(
  body: RequestBody,
  owner: string | undefined,
  appliersOf: AppliersOf,
  names: WriteNames,
): RequestWrite[] {
  const out: RequestWrite[] = [];
  const { f } = following(owner, body.params ?? [], appliersOf, names, NONE, {
    unseen: () => {},
    wrote: ({ owner: at, field }, { held, block }, accepted) =>
      out.push({
        owner: at,
        field,
        held: held ?? new Set(),
        ...(block ? { block } : {}),
        ...(accepted ? { accepted } : {}),
      }),
  });
  const after = afterWorkflow(body.statements, { ...f, held: new Set() });
  if (body.returnValue) flowOf(body.returnValue, after);
  return out;
}

/** The writes of `op` that carry something the caller sent, or that a branch on
 *  it reaches.  `decidedBy` is what reached the operation itself. */
function fieldWrites(
  op: OperationIR,
  owner: string,
  appliers: readonly ApplyIR[],
  names: WriteNames,
  decidedBy: Label,
  asked?: Asked,
): FieldRef[] {
  const { f, fields } = following(owner, op.params, () => appliers, names, decidedBy, asked);
  blockFlow(op.statements, { ...f, held: new Set() });
  return [...fields.values()];
}

/** Told of what a followed body does. */
interface Asked {
  unseen: () => void;
  /** `accepted` as in `RequestWrite`. */
  wrote: (w: FieldRef, by: MaskStore, accepted?: readonly ExprIR[]) => void;
}

/** The frame of a body whose `params` hold what the caller sent, and the stored fields it
 *  is found to write some of it into. */
function following(
  owner: string | undefined,
  params: readonly ParamIR[],
  appliersOf: AppliersOf,
  names: WriteNames,
  decidedBy: Label,
  asked?: Asked,
): { f: Frame; fields: ReadonlyMap<string, FieldRef> } {
  const written = new Map<string, FieldRef>();
  const key = (o: string | undefined, field: string): string =>
    partMemberKey(o ?? owner ?? "", field);
  /** What each field written so far carries of what the caller sent.  The ones of a new row,
   *  of a part added beside the others, of an event and of a workflow are here and not in
   *  `written`: nothing is written over, and what reads them answers it. */
  const sentInto = new Map<string, Label>();
  const holdsNow = (at: string, l: Label): void => {
    sentInto.set(at, union(sentInto.get(at) ?? NONE, l));
  };
  /** Each `exposed(…)` that accepts a choice, by the label it gives. */
  const choices = new Map<string, ExprIR>();
  /** What `l` says of the caller: `SENT`, and each choice the author accepts. */
  const ofCaller = (l: Label): Label => {
    const accepted = new Map([...l].filter(([k]) => choices.has(k)));
    return accepted.size < l.size ? union(SENT, accepted) : accepted;
  };
  const write = (w: FieldRef, by: MaskStore): void => {
    const carried = ofCaller(by.carried);
    // A part in the place of another is written whole, whatever the value carries.
    const accepts = carried.size > 0 && !carried.has(CALLER);
    if (accepts)
      asked?.wrote(
        w,
        by,
        [...carried.keys()].map((k) => choices.get(k)!),
      );
    else {
      asked?.wrote(w, by);
      if (!written.has(key(w.owner, w.field))) written.set(key(w.owner, w.field), w);
    }
    holdsNow(key(w.owner, w.field), accepts ? carried : SENT);
  };
  const scopeOf = (names: WriteNames): BodyScope => ({
    ...names,
    derivedOf: (o, member) => names.derivedOf(o ?? owner ?? "", member),
    // A field written earlier in the body answers what was written.
    memberLabel: (o, member) => sentInto.get(key(o, member)) ?? NONE,
    valueObjectOf: () => undefined,
    workflowFunctionOf: (workflow, name) => names.workflowFunctionOf?.(workflow, name),
    contentOf: () => NONE,
    isError: () => false,
    rowOf: () => undefined,
    handlerOf: () => undefined,
  });
  const folding = new Set<ApplyIR>();
  /** The part of a frame that resolves names. */
  const homeOf = (names: WriteNames, appliersOf: AppliersOf): Home => {
    const scope = scopeOf(names);
    return {
      scope,
      body: scope,
      storedPart: (o, member) => {
        const part = names.partOf(o ?? owner ?? "", member);
        const stored = key(o, member);
        return part === undefined
          ? []
          : names.fieldsOfPart(part).map((x) => ({ ...x, labelled: false, stored }));
      },
      written: {
        count: () => [...sentInto.values()].reduce((n, l) => n + l.size, 0),
        into: (of) =>
          union(...[...sentInto].flatMap(([at, l]) => (at.startsWith(key(of, "")) ? [l] : []))),
        accepts(e) {
          const known = [...choices].find(([, x]) => x === e)?.[0];
          const as = known ?? `choice ${choices.size}`;
          choices.set(as, e);
          return new Map([hiddenMember(undefined, as, SENT_BY_CALLER)]);
        },
        raise(event, fields, at) {
          if (at.owner === undefined) return;
          for (const a of appliersOf(at.owner).filter((x) => x.event === event)) {
            // A fold raises nothing (`loom.applier-emits`), and one that does is read once.
            if (folding.has(a)) continue;
            folding.add(a);
            blockFlow(a.statements, {
              ...at,
              locals: new Map([[a.param, { own: NONE, fields }]]),
              parts: new Map(),
            });
            folding.delete(a);
          }
        },
        saved(of, at) {
          const on: Frame = {
            ...at,
            owner: of,
            locals: new Map(),
            parts: new Map(),
            decidedBy: NONE,
          };
          for (const { field, value } of names.stampsOf?.(of) ?? [])
            store(on, { exit: "field", owner: of, field }, flowOf(value, on));
        },
        caughtBy(context, record) {
          const sent = names.caughtBy?.(context, record);
          return sent && { body: sent.body, home: homeOf(sent.names, sent.appliersOf) };
        },
      },
    };
  };
  const f: Frame = {
    ...homeOf(names, appliersOf),
    owner,
    locals: new Map(params.map((p) => [p.name, { own: SENT }] as const)),
    entered: new Map(),
    decidedBy,
    parts: new Map(),
    callerSent: true,
    sinks: {
      accept: () => {},
      ...(asked ? { unseen: asked.unseen } : {}),
      store(s) {
        const put = (w: FieldRef): void => {
          if (!s.fresh && s.exit === "field") write(w, s);
          // One that carries nothing itself holds a part that does.
          else holdsNow(key(w.owner, w.field), s.carried.size > 0 ? ofCaller(s.carried) : SENT);
        };
        if (s.exit === "field" && s.adds) {
          for (const b of s.built ?? []) if (b.labelled) holdsNow(key(b.owner, b.field), SENT);
        }
        if (s.exit === "field" && s.built && !s.adds) {
          const chosen = s.carried.size > 0;
          const into = key(s.owner, s.field ?? "");
          for (const { owner: part, field, labelled, stored } of s.built) {
            if ((chosen && stored !== into) || labelled) put({ owner: part, field });
          }
        }
        if (s.carried.size === 0) return;
        const field = s.field ?? ROWS;
        if (s.exit === "field" || s.exit === "newRow" || s.exit === "state")
          put({ owner: s.owner, field });
        else if (s.exit === "event") put({ owner: ofEvent(s.owner), field });
        else if (s.exit === "resource")
          put({ owner: ofResource(s.owner.slice(0, s.owner.lastIndexOf("."))), field });
      },
    },
  };
  return { f, fields: written };
}
