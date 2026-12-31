// ---------------------------------------------------------------------------
// THE LIST OF BODIES — every place a `LoomModel` holds code, with its kind and
// its owner.
//
// A "body" is anything a rule about statements or expressions has to read: a
// statement block (operation, handler, workflow create, reactor, applier,
// domain service, test, …) or a declaration expression (derived field,
// invariant, gate, mask, filter, page markup, …).  A validator rule asks this
// list for bodies instead of walking contexts itself, so it cannot skip a kind
// it did not think of: every kind reaches every rule unless the rule excludes
// it by name, with a reason.
//
// COMPLETENESS IS BY TYPE.  Each owner has a table (`Slots<T>`) with one
// required entry per property of `T` that can reach an expression or a
// statement.  That key set is computed from the IR types, so a new body slot
// anywhere in the model fails `tsc` here until it is listed.
//
// Descending INSIDE a body is `walk.ts`'s job; nothing here recurses into an
// expression or a statement.
// ---------------------------------------------------------------------------

import { observersOf } from "../plan/observers.js";
import type {
  ActionIR,
  AggregateIR,
  ApplyIR,
  BackfillIntentIR,
  BoundedContextIR,
  CommandHandlerIR,
  ComponentIR,
  ContextStampIR,
  CreateIR,
  CriterionIR,
  DeclaredSystemIR,
  DerivedIR,
  DomainServiceIR,
  DomainServiceOperationIR,
  EntityPartIR,
  EventIR,
  ExprIR,
  FieldIR,
  FindIR,
  FrameIR,
  FunctionIR,
  InvariantIR,
  LoomModel,
  MenuMetaIR,
  ObserverIR,
  OnIR,
  OperationIR,
  PageIR,
  ParamIR,
  PayloadIR,
  PolicyReadGateIR,
  PolicyReadLevelIR,
  PolicyRowRuleIR,
  PolicyShareGateIR,
  PolicyWriteGateIR,
  PolicyWriteLevelIR,
  PortIR,
  PortOperationIR,
  ProjectionFillIntentIR,
  ProjectionOnIR,
  ProjectionQueryIR,
  QueryHandlerIR,
  ReadObserverIR,
  RepositoryIR,
  RetrievalIR,
  ReturnTag,
  SavePreconditionIR,
  SeedIR,
  SeedRowIR,
  StateFieldIR,
  StmtIR,
  StoreIR,
  SubdomainIR,
  SubframeIR,
  TestE2EIR,
  TestIR,
  TestStmtIR,
  TypeIR,
  UiFunctionIR,
  UiIR,
  UiNotificationIR,
  UiReadModelListenerIR,
  UserIR,
  ValueObjectIR,
  WireField,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { aggregateArg } from "../types/loom-ir.js";
import {
  type LoweredAggregateIR,
  type LoweredFieldIR,
  type LoweredFindIR,
  type LoweredProjectionIR,
  type LoweredProjectionOnIR,
  type LoweredProjectionQueryIR,
  type LoweredWireField,
  type LoweredWorkflowIR,
  loweredAggregate,
  loweredField,
  loweredFind,
  loweredProjection,
  loweredProjectionOn,
  loweredWireField,
} from "../types/lowered.js";
import type { OriginRef } from "../types/origin.js";

// ---------------------------------------------------------------------------
// The kinds.
// ---------------------------------------------------------------------------

/** Every kind of body, with the IR node that declares it. */
export interface BodyDecls {
  // Statement blocks that run.
  operation: OperationIR;
  create: OperationIR;
  destroy: OperationIR;
  /** An operation a contained part declares. */
  "part-operation": OperationIR;
  applier: ApplyIR;
  observer: ObserverIR;
  /** An `observe onRead | onDisclose` body, on an aggregate or a context. */
  "read-observer": ReadObserverIR;
  "domain-service": DomainServiceOperationIR;
  "command-handler": CommandHandlerIR;
  "query-handler": QueryHandlerIR;
  "workflow-create": CreateIR;
  "workflow-reactor": OnIR;
  /** The workflow's facade over its primary create (the same array). */
  "workflow-primary": WorkflowIR;
  "projection-fold": ProjectionOnIR;
  action: ActionIR;
  /** Block or expression form. */
  function: FunctionIR;
  test: TestIR;
  "e2e-test": TestE2EIR;
  // The value an entry point answers.
  "handler-answer": CommandHandlerIR | QueryHandlerIR;
  "create-answer": CreateIR;
  /** The `by:` expression of a `rateLimited(…)` clause. */
  "rate-limit-key": CommandHandlerIR | QueryHandlerIR | CreateIR | OperationIR;
  // Declaration expressions.
  "field-default": FieldIR;
  "field-mask": FieldIR | WireField;
  "param-default": ParamIR;
  derived: DerivedIR;
  invariant: InvariantIR;
  "operation-gate": OperationIR;
  "context-filter": AggregateIR;
  "write-scope": AggregateIR;
  stamp: ContextStampIR;
  "save-precondition": SavePreconditionIR;
  "observer-guard": ObserverIR;
  "read-observer-guard": ReadObserverIR;
  "find-gate": FindIR;
  "find-filter": FindIR;
  /** An argument of the named criterion a read reifies. */
  "criterion-argument": FindIR | RetrievalIR | ProjectionQueryIR | AggregateIR;
  criterion: CriterionIR;
  "retrieval-filter": RetrievalIR;
  "projection-filter": ProjectionQueryIR;
  "projection-gate": ProjectionQueryIR;
  "projection-shape": ProjectionQueryIR;
  correlation: CreateIR | OnIR | ProjectionOnIR;
  "workflow-read-gate": WorkflowIR;
  "policy-gate": PolicyReadGateIR | PolicyWriteGateIR | PolicyShareGateIR;
  "policy-condition": PolicyReadLevelIR | PolicyWriteLevelIR;
  "policy-row": PolicyReadLevelIR | PolicyWriteLevelIR | PolicyRowRuleIR;
  seed: SeedRowIR;
  backfill: BackfillIntentIR;
  "projection-fill": ProjectionFillIntentIR;
  // UI.
  "page-body": PageIR;
  "page-title": PageIR;
  "page-gate": PageIR;
  "menu-meta": MenuMetaIR;
  "state-init": StateFieldIR;
  "component-body": ComponentIR;
  frame: FrameIR | SubframeIR;
  notification: UiNotificationIR;
  "read-model-notice": UiReadModelListenerIR;
}

export type BodyKind = keyof BodyDecls;

/** What a body holds: one expression, or a statement block of one of the three
 *  statement families. */
export type BodyContent =
  | { form: "expr"; expr: ExprIR }
  | { form: "stmts"; stmts: readonly StmtIR[] }
  | { form: "workflow"; stmts: readonly WorkflowStmtIR[] }
  | { form: "test"; stmts: readonly TestStmtIR[] };

export type BodyForm = BodyContent["form"];

/** Where a body sits. */
export interface BodyOwner {
  /** `Ctx/Agg/op` — the path a diagnostic names. */
  readonly source: string;
  /** The declaring property (`OperationIR.statements`). */
  readonly site: string;
  /** Set on the UI side: pages, components, stores, frames, notifications. */
  readonly ui: boolean;
  readonly system?: DeclaredSystemIR;
  readonly context?: BoundedContextIR;
  /** Set inside an aggregate and its entity parts. */
  readonly aggregate?: AggregateIR;
  readonly workflow?: WorkflowIR;
  /** The name of the innermost named declaration around the body (operation,
   *  handler, derived field, …); unset where nothing below the context or
   *  aggregate is named. */
  readonly member?: string;
  /** Set on an answer: the kind of the statement body it follows, both
   *  declared by the same `decl`. */
  readonly entry?: "command-handler" | "query-handler" | "workflow-create";
  /** The same nodes are listed again under another kind or site. */
  readonly alias: boolean;
}

export type Body = {
  [K in BodyKind]: BodyOwner & BodyContent & { readonly kind: K; readonly decl: BodyDecls[K] };
}[BodyKind];

// ---------------------------------------------------------------------------
// The completeness type.
// ---------------------------------------------------------------------------

type BodyLeaf = ExprIR | StmtIR | WorkflowStmtIR | TestStmtIR;

/** `true` when a value of type `T` can reach an expression or a statement.
 *  `TypeIR` is cut first (its `kind` tags overlap `ExprIR`'s), and so is
 *  `OriginRef` and `ReturnTag`, which are recursive and hold source spans and
 *  variant names only. */
type Reaches<T, Seen> = [T] extends [Seen]
  ? false
  : T extends TypeIR | OriginRef | ReturnTag
    ? false
    : T extends BodyLeaf
      ? true
      : // A wire row's mask is off the type its holders name
        // (`types/lowered.ts`), and a holder of rows still leads to it.
        T extends WireField
        ? Reaches<NonNullable<LoweredWireField["maskUnless"]>, Seen>
        : T extends readonly (infer E)[]
          ? Reaches<E, Seen>
          : T extends object
            ? true extends { [K in keyof T]-?: Reaches<NonNullable<T[K]>, Seen | T> }[keyof T]
              ? true
              : false
            : false;

/** The properties of `T` that hold or lead to a body. */
export type BodyKeys<T> = {
  [K in keyof T]-?: true extends Reaches<NonNullable<T[K]>, never> ? K : never;
}[keyof T];

type Ctx = Omit<BodyOwner, "site" | "alias">;
type Emit = (body: Body) => void;

/** One required entry per body-carrying property of `T`, listed in the order
 *  the bodies are reported. */
type Slots<T> = { [K in BodyKeys<T>]-?: (node: T, at: Ctx, emit: Emit) => void };

function visit<T>(slots: Slots<T>, node: T, at: Ctx, emit: Emit): void {
  for (const run of Object.values(slots) as ((n: T, a: Ctx, e: Emit) => void)[]) {
    run(node, at, emit);
  }
}

function each<T>(
  slots: Slots<T>,
  nodes: readonly T[] | undefined,
  at: Ctx,
  name: (node: T) => string | undefined,
  emit: Emit,
): void {
  for (const node of nodes ?? []) {
    const n = name(node);
    const inner = n === undefined ? at : { ...at, source: `${at.source}/${n}`, member: n };
    visit(slots, node, inner, emit);
  }
}

const byName = (n: { name: string }): string => n.name;
const unnamed = (): undefined => undefined;

function body<K extends BodyKind>(
  emit: Emit,
  at: Ctx,
  kind: K,
  decl: BodyDecls[K],
  site: string,
  content: BodyContent,
  alias = false,
): void {
  emit({ ...at, ...content, kind, decl, site, alias } as Body);
}

function exprBody<K extends BodyKind>(
  emit: Emit,
  at: Ctx,
  kind: K,
  decl: BodyDecls[K],
  site: string,
  expr: ExprIR | undefined,
  alias = false,
): void {
  if (expr) body(emit, at, kind, decl, site, { form: "expr", expr }, alias);
}

// ---------------------------------------------------------------------------
// One table per owner.
// ---------------------------------------------------------------------------

const PARAM: Slots<ParamIR> = {
  default: (p, at, e) => exprBody(e, at, "param-default", p, "ParamIR.default", p.default),
};

const params = (ps: readonly ParamIR[] | undefined, at: Ctx, e: Emit): void =>
  each(PARAM, ps, at, byName, e);

const FIELD: Slots<LoweredFieldIR> = {
  default: (f, at, e) => exprBody(e, at, "field-default", f, "FieldIR.default", f.default),
  maskUnless: (f, at, e) => exprBody(e, at, "field-mask", f, "FieldIR.maskUnless", f.maskUnless),
};

const fields = (fs: readonly FieldIR[] | undefined, at: Ctx, e: Emit): void =>
  each(FIELD, fs?.map(loweredField), at, byName, e);

const WIRE_FIELD: Slots<LoweredWireField> = {
  maskUnless: (w, at, e) => exprBody(e, at, "field-mask", w, "WireField.maskUnless", w.maskUnless),
};

const DERIVED: Slots<DerivedIR> = {
  expr: (d, at, e) => exprBody(e, at, "derived", d, "DerivedIR.expr", d.expr),
};

const deriveds = (ds: readonly DerivedIR[] | undefined, at: Ctx, e: Emit): void =>
  each(DERIVED, ds, at, byName, e);

const INVARIANT: Slots<InvariantIR> = {
  expr: (i, at, e) => exprBody(e, at, "invariant", i, "InvariantIR.expr", i.expr),
  guard: (i, at, e) => exprBody(e, at, "invariant", i, "InvariantIR.guard", i.guard),
};

const invariants = (is: readonly InvariantIR[] | undefined, at: Ctx, e: Emit): void =>
  each(INVARIANT, is, at, unnamed, e);

const FUNCTION: Slots<FunctionIR> = {
  params: (f, at, e) => params(f.params, at, e),
  body: (f, at, e) => {
    if ("expr" in f.body) exprBody(e, at, "function", f, "FunctionBodyIR.expr", f.body.expr);
    else body(e, at, "function", f, "FunctionBodyIR.stmts", { form: "stmts", stmts: f.body.stmts });
  },
};

const functions = (fs: readonly FunctionIR[] | undefined, at: Ctx, e: Emit): void =>
  each(FUNCTION, fs, at, byName, e);

const TEST: Slots<TestIR> = {
  statements: (t, at, e) =>
    body(e, at, "test", t, "TestIR.statements", { form: "test", stmts: t.statements }),
};

const tests = (ts: readonly TestIR[] | undefined, at: Ctx, e: Emit): void =>
  each(TEST, ts, at, byName, e);

const operationSlots = (
  kind: "operation" | "create" | "destroy" | "part-operation",
): Slots<OperationIR> => ({
  params: (op, at, e) => params(op.params, at, e),
  statements: (op, at, e) =>
    body(e, at, kind, op, "OperationIR.statements", { form: "stmts", stmts: op.statements }),
  when: (op, at, e) => exprBody(e, at, "operation-gate", op, "OperationIR.when", op.when),
  rateLimit: (op, at, e) =>
    exprBody(e, at, "rate-limit-key", op, "OperationIR.rateLimit", op.rateLimit?.key),
});

const OPERATION = operationSlots("operation");
const PART_OPERATION = operationSlots("part-operation");
const CREATE_ACTION = operationSlots("create");
const DESTROY_ACTION = operationSlots("destroy");

const APPLY: Slots<ApplyIR> = {
  statements: (a, at, e) =>
    body(e, at, "applier", a, "ApplyIR.statements", { form: "stmts", stmts: a.statements }),
};

const appliers = (as: readonly ApplyIR[] | undefined, at: Ctx, e: Emit): void =>
  each(APPLY, as, at, (a) => `apply(${a.event})`, e);

const STAMP: Slots<ContextStampIR> = {
  assignments: (st, at, e) => {
    for (const a of st.assignments) {
      exprBody(e, at, "stamp", st, "ContextStampAssignmentIR.value", a.value);
    }
  },
};

const SAVE_PRECONDITION: Slots<SavePreconditionIR> = {
  predicate: (p, at, e) =>
    exprBody(e, at, "save-precondition", p, "SavePreconditionIR.predicate", p.predicate),
};

const OBSERVER: Slots<ObserverIR> = {
  guard: (o, at, e) => exprBody(e, at, "observer-guard", o, "ObserverIR.guard", o.guard),
  body: (o, at, e) =>
    body(e, at, "observer", o, "ObserverIR.body", { form: "stmts", stmts: o.body }),
};

const READ_OBSERVER: Slots<ReadObserverIR> = {
  guard: (o, at, e) => exprBody(e, at, "read-observer-guard", o, "ReadObserverIR.guard", o.guard),
  body: (o, at, e) =>
    body(e, at, "read-observer", o, "ReadObserverIR.body", { form: "stmts", stmts: o.body }),
};

const readObservers = (os: readonly ReadObserverIR[] | undefined, at: Ctx, e: Emit): void =>
  each(READ_OBSERVER, os, at, (o) => `observe(${o.events.join(",")})`, e);

const PART: Slots<EntityPartIR> = {
  // The context's own services.
  outer: () => {},
  fields: (p, at, e) => fields(p.fields, at, e),
  derived: (p, at, e) => deriveds(p.derived, at, e),
  invariants: (p, at, e) => invariants(p.invariants, at, e),
  functions: (p, at, e) => functions(p.functions, at, e),
  operations: (p, at, e) => each(PART_OPERATION, p.operations, at, byName, e),
};

/** `displayDerived` / `inspectDerived` may point into `derived`. */
const pointedDerived = (a: AggregateIR, d: DerivedIR | undefined, at: Ctx, e: Emit): void => {
  if (!d) return;
  const where = { ...at, source: `${at.source}/${d.name}`, member: d.name };
  exprBody(e, where, "derived", d, "DerivedIR.expr", d.expr, a.derived.includes(d));
};

const AGGREGATE: Slots<LoweredAggregateIR> = {
  outer: () => {},
  fields: (a, at, e) => fields(a.fields, at, e),
  derived: (a, at, e) => deriveds(a.derived, at, e),
  displayDerived: (a, at, e) => pointedDerived(a, a.displayDerived, at, e),
  inspectDerived: (a, at, e) => pointedDerived(a, a.inspectDerived, at, e),
  invariants: (a, at, e) => invariants(a.invariants, at, e),
  functions: (a, at, e) => functions(a.functions, at, e),
  tests: (a, at, e) => tests(a.tests, at, e),
  operations: (a, at, e) => each(OPERATION, a.operations, at, byName, e),
  creates: (a, at, e) => each(CREATE_ACTION, a.creates, at, byName, e),
  destroys: (a, at, e) => each(DESTROY_ACTION, a.destroys, at, byName, e),
  appliers: (a, at, e) => appliers(a.appliers, at, e),
  contextFilters: (a, at, e) => {
    for (const f of a.contextFilters) {
      exprBody(e, at, "context-filter", a, "AggregateIR.contextFilters", f);
    }
  },
  contextFilterRefs: (a, at, e) => {
    for (const r of a.contextFilterRefs) {
      for (const arg of r?.args ?? []) {
        exprBody(e, at, "criterion-argument", a, "AggregateIR.contextFilterRefs", arg);
      }
    }
  },
  writeScopeFilter: (a, at, e) =>
    exprBody(e, at, "write-scope", a, "AggregateIR.writeScopeFilter", a.writeScopeFilter),
  tenancyFloor: (a, at, e) =>
    exprBody(e, at, "context-filter", a, "AggregateIR.tenancyFloor", a.tenancyFloor),
  // The same rule predicates as the composites above, conjoined differently.
  rowScopeSplit: (a, at, e) => {
    for (const x of [a.rowScopeSplit?.read?.floor, a.rowScopeSplit?.read?.reach])
      exprBody(e, at, "context-filter", a, "RowScopeSplit.read", x);
    exprBody(e, at, "write-scope", a, "RowScopeSplit.write", a.rowScopeSplit?.write);
  },
  contextStamps: (a, at, e) => each(STAMP, a.contextStamps, at, (st) => `stamp(${st.event})`, e),
  savePreconditions: (a, at, e) =>
    each(SAVE_PRECONDITION, a.savePreconditions, at, (p) => `precondition(${p.event})`, e),
  observers: (a, at, e) =>
    each(OBSERVER, observersOf(a), at, (o) => `observe(${o.events.join(",")})`, e),
  readObservers: (a, at, e) => readObservers(a.readObservers, at, e),
  parts: (a, at, e) => each(PART, a.parts, at, byName, e),
};

const VALUE_OBJECT: Slots<ValueObjectIR> = {
  fields: (v, at, e) => fields(v.fields, at, e),
  derived: (v, at, e) => deriveds(v.derived, at, e),
  invariants: (v, at, e) => invariants(v.invariants, at, e),
  functions: (v, at, e) => functions(v.functions, at, e),
  tests: (v, at, e) => tests(v.tests, at, e),
};

const EVENT: Slots<EventIR> = { fields: (ev, at, e) => fields(ev.fields, at, e) };
const PAYLOAD: Slots<PayloadIR> = { fields: (p, at, e) => fields(p.fields, at, e) };

const FIND: Slots<LoweredFindIR> = {
  params: (f, at, e) => params(f.params, at, e),
  requires: (f, at, e) => exprBody(e, at, "find-gate", f, "FindIR.requires", f.requires),
  filter: (f, at, e) => exprBody(e, at, "find-filter", f, "FindIR.filter", f.filter),
  criterionRef: (f, at, e) => {
    for (const a of f.criterionRef?.args ?? []) {
      exprBody(e, at, "criterion-argument", f, "FindIR.criterionRef", a);
    }
  },
};

const finds = (fs: readonly FindIR[], at: Ctx, e: Emit): void =>
  each(
    FIND,
    fs.map((f) => loweredFind(f)),
    at,
    byName,
    e,
  );

const REPOSITORY: Slots<RepositoryIR> = {
  finds: (r, at, e) => finds(r.finds, at, e),
  historyFind: (r, at, e) => finds(r.historyFind ? [r.historyFind] : [], at, e),
};

const CREATE: Slots<CreateIR> = {
  params: (c, at, e) => params(c.params, at, e),
  correlation: (c, at, e) =>
    exprBody(e, at, "correlation", c, "CreateIR.correlation", c.correlation),
  statements: (c, at, e) =>
    body(e, at, "workflow-create", c, "CreateIR.statements", {
      form: "workflow",
      stmts: c.statements,
    }),
  returnValue: (c, at, e) =>
    exprBody(
      e,
      { ...at, entry: "workflow-create" },
      "create-answer",
      c,
      "CreateIR.returnValue",
      c.returnValue,
    ),
  rateLimit: (c, at, e) =>
    exprBody(e, at, "rate-limit-key", c, "CreateIR.rateLimit", c.rateLimit?.key),
};

const ON: Slots<OnIR> = {
  correlation: (o, at, e) => exprBody(e, at, "correlation", o, "OnIR.correlation", o.correlation),
  statements: (o, at, e) =>
    body(e, at, "workflow-reactor", o, "OnIR.statements", {
      form: "workflow",
      stmts: o.statements,
    }),
};

const WORKFLOW: Slots<LoweredWorkflowIR> = {
  params: (w, at, e) => params(w.params, at, e),
  statements: (w, at, e) =>
    body(
      e,
      at,
      "workflow-primary",
      w,
      "WorkflowIR.statements",
      { form: "workflow", stmts: w.statements },
      true,
    ),
  stateFields: (w, at, e) => fields(w.stateFields, at, e),
  instanceWireShape: (w, at, e) =>
    each(WIRE_FIELD, w.instanceWireShape?.map(loweredWireField), at, byName, e),
  instanceReadGate: (w, at, e) =>
    exprBody(e, at, "workflow-read-gate", w, "WorkflowIR.instanceReadGate", w.instanceReadGate),
  functions: (w, at, e) => functions(w.functions, at, e),
  creates: (w, at, e) => each(CREATE, w.creates, at, (c) => `create(${c.name ?? ""})`, e),
  subscriptions: (w, at, e) => each(ON, w.subscriptions, at, (o) => `on(${o.event})`, e),
  appliers: (w, at, e) => appliers(w.appliers, at, e),
};

const PROJECTION_QUERY: Slots<LoweredProjectionQueryIR> = {
  filter: (q, at, e) =>
    exprBody(e, at, "projection-filter", q, "ProjectionQueryIR.filter", q.filter),
  requires: (q, at, e) =>
    exprBody(e, at, "projection-gate", q, "ProjectionQueryIR.requires", q.requires),
  criterionRef: (q, at, e) => {
    for (const a of q.criterionRef?.args ?? []) {
      exprBody(e, at, "criterion-argument", q, "ProjectionQueryIR.criterionRef", a);
    }
  },
  groupBy: (q, at, e) => {
    for (const g of q.groupBy ?? []) {
      exprBody(e, at, "projection-shape", q, "ProjectionQueryIR.groupBy", g);
    }
  },
  // Copies of the predicates the masked fields declare.
  rowMasks: () => {},
  joins: (q, at, e) => {
    for (const j of q.joins) {
      const where = { ...at, source: `${at.source}/${j.alias}` };
      exprBody(e, where, "projection-shape", q, "ProjectionJoinIR.idRef", j.idRef);
    }
  },
  selects: (q, at, e) => {
    for (const s of q.selects ?? []) {
      const where = { ...at, source: `${at.source}/${s.field}` };
      exprBody(e, where, "projection-shape", q, "ProjectionQueryIR.selects", s.expr);
      const arg = aggregateArg(s.aggregate);
      exprBody(e, where, "projection-shape", q, "ProjectionAggregateIR.arg", arg);
    }
  },
};

const PROJECTION_ON: Slots<LoweredProjectionOnIR> = {
  correlation: (h, at, e) =>
    exprBody(e, at, "correlation", h, "ProjectionOnIR.correlation", h.correlation),
  statements: (h, at, e) =>
    body(e, at, "projection-fold", h, "ProjectionOnIR.statements", {
      form: "stmts",
      stmts: h.statements,
    }),
};

const PROJECTION: Slots<LoweredProjectionIR> = {
  params: (p, at, e) => params(p.params, at, e),
  stateFields: (p, at, e) => fields(p.stateFields, at, e),
  wireShape: (p, at, e) => each(WIRE_FIELD, p.wireShape?.map(loweredWireField), at, byName, e),
  query: (p, at, e) => {
    if (p.query) visit(PROJECTION_QUERY, p.query, at, e);
  },
  handlers: (p, at, e) =>
    each(PROJECTION_ON, p.handlers.map(loweredProjectionOn), at, (h) => `on(${h.event})`, e),
};

const CRITERION: Slots<CriterionIR> = {
  params: (c, at, e) => params(c.params, at, e),
  body: (c, at, e) => exprBody(e, at, "criterion", c, "CriterionIR.body", c.body),
};

const RETRIEVAL: Slots<RetrievalIR> = {
  params: (r, at, e) => params(r.params, at, e),
  where: (r, at, e) => exprBody(e, at, "retrieval-filter", r, "RetrievalIR.where", r.where),
  criterionRef: (r, at, e) => {
    for (const a of r.criterionRef?.args ?? []) {
      exprBody(e, at, "criterion-argument", r, "RetrievalIR.criterionRef", a);
    }
  },
};

const SERVICE_OPERATION: Slots<DomainServiceOperationIR> = {
  params: (op, at, e) => params(op.params, at, e),
  body: (op, at, e) =>
    body(e, at, "domain-service", op, "DomainServiceOperationIR.body", {
      form: "stmts",
      stmts: op.body,
    }),
};

const DOMAIN_SERVICE: Slots<DomainServiceIR> = {
  operations: (d, at, e) => each(SERVICE_OPERATION, d.operations, at, byName, e),
  tests: (d, at, e) => tests(d.tests, at, e),
};

const PORT_OPERATION: Slots<PortOperationIR> = { params: (op, at, e) => params(op.params, at, e) };
const PORT: Slots<PortIR> = {
  operations: (p, at, e) => each(PORT_OPERATION, p.operations, at, byName, e),
};

const SEED_ROW: Slots<SeedRowIR> = {
  fields: (row, at, e) => {
    for (const f of row.fields) {
      const where = { ...at, source: `${at.source}/${f.name}` };
      exprBody(e, where, "seed", row, "SeedRowIR.fields", f.value);
    }
  },
};

const SEED: Slots<SeedIR> = {
  rows: (sd, at, e) => each(SEED_ROW, sd.rows, at, (r) => r.aggregate, e),
};

const READ_GATE: Slots<PolicyReadGateIR> = {
  gate: (g, at, e) => exprBody(e, at, "policy-gate", g, "PolicyReadGateIR.gate", g.gate),
};
const WRITE_GATE: Slots<PolicyWriteGateIR> = {
  gate: (g, at, e) => exprBody(e, at, "policy-gate", g, "PolicyWriteGateIR.gate", g.gate),
};
const SHARE_GATE: Slots<PolicyShareGateIR> = {
  when: (g, at, e) => exprBody(e, at, "policy-gate", g, "PolicyShareGateIR.when", g.when),
};
const READ_LEVEL: Slots<PolicyReadLevelIR> = {
  when: (l, at, e) => exprBody(e, at, "policy-condition", l, "PolicyReadLevelIR.when", l.when),
  where: (l, at, e) => exprBody(e, at, "policy-row", l, "PolicyReadLevelIR.where", l.where),
};
const WRITE_LEVEL: Slots<PolicyWriteLevelIR> = {
  when: (l, at, e) => exprBody(e, at, "policy-condition", l, "PolicyWriteLevelIR.when", l.when),
  where: (l, at, e) => exprBody(e, at, "policy-row", l, "PolicyWriteLevelIR.where", l.where),
};
const ROW_RULE: Slots<PolicyRowRuleIR> = {
  where: (r, at, e) => exprBody(e, at, "policy-row", r, "PolicyRowRuleIR.where", r.where),
};

const policy = (p: { aggregate: string }): string => `policy/${p.aggregate}`;

const CONTEXT: Slots<BoundedContextIR> = {
  aggregates: (c, at, e) => {
    for (const a of c.aggregates) {
      visit(
        AGGREGATE,
        loweredAggregate(a),
        { ...at, aggregate: a, source: `${at.source}/${a.name}` },
        e,
      );
    }
  },
  valueObjects: (c, at, e) => each(VALUE_OBJECT, c.valueObjects, at, byName, e),
  events: (c, at, e) => each(EVENT, c.events, at, byName, e),
  payloads: (c, at, e) => each(PAYLOAD, c.payloads, at, byName, e),
  repositories: (c, at, e) => each(REPOSITORY, c.repositories, at, byName, e),
  workflows: (c, at, e) => {
    for (const w of c.workflows) {
      visit(WORKFLOW, w, { ...at, workflow: w, source: `${at.source}/${w.name}` }, e);
    }
  },
  projections: (c, at, e) => each(PROJECTION, c.projections.map(loweredProjection), at, byName, e),
  criteria: (c, at, e) => each(CRITERION, c.criteria, at, byName, e),
  retrievals: (c, at, e) => each(RETRIEVAL, c.retrievals, at, byName, e),
  domainServices: (c, at, e) => each(DOMAIN_SERVICE, c.domainServices, at, byName, e),
  ports: (c, at, e) => each(PORT, c.ports, at, byName, e),
  seeds: (c, at, e) => each(SEED, c.seeds, at, (sd) => sd.dataset, e),
  policyReadGates: (c, at, e) => each(READ_GATE, c.policyReadGates, at, policy, e),
  policyWriteGates: (c, at, e) => each(WRITE_GATE, c.policyWriteGates, at, policy, e),
  policyReadLevels: (c, at, e) => each(READ_LEVEL, c.policyReadLevels, at, policy, e),
  policyWriteLevels: (c, at, e) => each(WRITE_LEVEL, c.policyWriteLevels, at, policy, e),
  policyRowRules: (c, at, e) => each(ROW_RULE, c.policyRowRules, at, policy, e),
  policyShareGates: (c, at, e) => each(SHARE_GATE, c.policyShareGates, at, policy, e),
  tests: (c, at, e) => tests(c.tests, at, e),
  commandHandlers: (c, at, e) => each(COMMAND_HANDLER, c.commandHandlers, at, byName, e),
  queryHandlers: (c, at, e) => each(QUERY_HANDLER, c.queryHandlers, at, byName, e),
  readObservers: (c, at, e) => readObservers(c.readObservers, at, e),
  // Every entry is the `ValueObjectIR` its declaring context lists as its own.
  foreignTypes: () => {},
};

const COMMAND_HANDLER: Slots<CommandHandlerIR> = {
  params: (h, at, e) => params(h.params, at, e),
  statements: (h, at, e) =>
    body(e, at, "command-handler", h, "CommandHandlerIR.statements", {
      form: "workflow",
      stmts: h.statements,
    }),
  returnValue: (h, at, e) =>
    exprBody(
      e,
      { ...at, entry: "command-handler" },
      "handler-answer",
      h,
      "CommandHandlerIR.returnValue",
      h.returnValue,
    ),
  rateLimit: (h, at, e) =>
    exprBody(e, at, "rate-limit-key", h, "CommandHandlerIR.rateLimit", h.rateLimit?.key),
};

const QUERY_HANDLER: Slots<QueryHandlerIR> = {
  params: (h, at, e) => params(h.params, at, e),
  statements: (h, at, e) =>
    body(e, at, "query-handler", h, "QueryHandlerIR.statements", {
      form: "workflow",
      stmts: h.statements,
    }),
  returnValue: (h, at, e) =>
    exprBody(
      e,
      { ...at, entry: "query-handler" },
      "handler-answer",
      h,
      "QueryHandlerIR.returnValue",
      h.returnValue,
    ),
  rateLimit: (h, at, e) =>
    exprBody(e, at, "rate-limit-key", h, "QueryHandlerIR.rateLimit", h.rateLimit?.key),
};

const STATE_FIELD: Slots<StateFieldIR> = {
  init: (s, at, e) => exprBody(e, at, "state-init", s, "StateFieldIR.init", s.init),
};

const ACTION: Slots<ActionIR> = {
  params: (a, at, e) => params(a.params, at, e),
  body: (a, at, e) => body(e, at, "action", a, "ActionIR.body", { form: "stmts", stmts: a.body }),
};

const stateFields = (ss: readonly StateFieldIR[] | undefined, at: Ctx, e: Emit): void =>
  each(STATE_FIELD, ss, at, byName, e);
const actions = (as: readonly ActionIR[] | undefined, at: Ctx, e: Emit): void =>
  each(ACTION, as, at, byName, e);

const MENU_META: Slots<MenuMetaIR> = {
  entries: (m, at, e) => {
    for (const entry of m.entries) {
      const where = { ...at, source: `${at.source}/${entry.name}` };
      exprBody(e, where, "menu-meta", m, "MenuMetaIR.entries", entry.value);
    }
  },
};

const PAGE: Slots<PageIR> = {
  params: (p, at, e) => params(p.params, at, e),
  title: (p, at, e) => exprBody(e, at, "page-title", p, "PageIR.title", p.title),
  requires: (p, at, e) => exprBody(e, at, "page-gate", p, "PageIR.requires", p.requires),
  state: (p, at, e) => stateFields(p.state, at, e),
  derived: (p, at, e) => deriveds(p.derived, at, e),
  actions: (p, at, e) => actions(p.actions, at, e),
  body: (p, at, e) => exprBody(e, at, "page-body", p, "PageIR.body", p.body),
  menuMeta: (p, at, e) => {
    if (p.menuMeta) visit(MENU_META, p.menuMeta, at, e);
  },
};

const COMPONENT: Slots<ComponentIR> = {
  params: (c, at, e) => params(c.params, at, e),
  state: (c, at, e) => stateFields(c.state, at, e),
  derived: (c, at, e) => deriveds(c.derived, at, e),
  actions: (c, at, e) => actions(c.actions, at, e),
  body: (c, at, e) => exprBody(e, at, "component-body", c, "ComponentIR.body", c.body),
};

const STORE: Slots<StoreIR> = {
  state: (s, at, e) => stateFields(s.state, at, e),
  actions: (s, at, e) => actions(s.actions, at, e),
};

const FRAME: Slots<FrameIR> = {
  markup: (f, at, e) => exprBody(e, at, "frame", f, "FrameIR.markup", f.markup),
};
const SUBFRAME: Slots<SubframeIR> = {
  markup: (f, at, e) => exprBody(e, at, "frame", f, "SubframeIR.markup", f.markup),
};
const UI_FUNCTION: Slots<UiFunctionIR> = { params: (f, at, e) => params(f.params, at, e) };
const NOTIFICATION: Slots<UiNotificationIR> = {
  toasts: (n, at, e) => {
    for (const t of n.toasts) {
      exprBody(e, at, "notification", n, "UiNotificationIR.toasts", t);
    }
  },
};

const READ_MODEL_LISTENER: Slots<UiReadModelListenerIR> = {
  toasts: (n, at, e) => {
    for (const t of n.toasts) {
      exprBody(e, at, "read-model-notice", n, "UiReadModelListenerIR.toasts", t);
    }
  },
};

const UI: Slots<UiIR> = {
  readModelListeners: (u, at, e) =>
    each(READ_MODEL_LISTENER, u.readModelListeners ?? [], at, (n) => n.contextName, e),
  pages: (u, at, e) => each(PAGE, u.pages, at, byName, e),
  components: (u, at, e) => each(COMPONENT, u.components, at, byName, e),
  stores: (u, at, e) => each(STORE, u.stores, at, byName, e),
  frames: (u, at, e) => each(FRAME, u.frames, at, () => "frame", e),
  subframes: (u, at, e) => each(SUBFRAME, u.subframes, at, () => "subframe", e),
  functions: (u, at, e) => each(UI_FUNCTION, u.functions, at, byName, e),
  notifications: (u, at, e) => each(NOTIFICATION, u.notifications, at, (n) => n.contextName, e),
};

const USER: Slots<UserIR> = { fields: (u, at, e) => fields(u.fields, at, e) };

const E2E: Slots<TestE2EIR> = {
  statements: (t, at, e) =>
    body(e, at, "e2e-test", t, "TestE2EIR.statements", { form: "test", stmts: t.statements }),
};

/** A context's path is its own name, wherever it is declared. */
const context = (c: BoundedContextIR, at: Ctx, e: Emit): void =>
  visit(CONTEXT, c, { ...at, context: c, source: c.name }, e);

const SUBDOMAIN: Slots<SubdomainIR> = {
  contexts: (s, at, e) => {
    for (const c of s.contexts) context(c, at, e);
  },
};

const SYSTEM: Slots<DeclaredSystemIR> = {
  subdomains: (s, at, e) => each(SUBDOMAIN, s.subdomains, at, unnamed, e),
  uis: (s, at, e) => each(UI, s.uis, { ...at, ui: true }, byName, e),
  user: (s, at, e) => {
    if (s.user) visit(USER, s.user, { ...at, source: `${at.source}/user` }, e);
  },
  e2eTests: (s, at, e) => each(E2E, s.e2eTests, at, byName, e),
};

const BACKFILL: Slots<BackfillIntentIR> = {
  value: (b, at, e) => exprBody(e, at, "backfill", b, "BackfillIntentIR.value", b.value),
};

const PROJECTION_FILL: Slots<ProjectionFillIntentIR> = {
  fill: (f, at, e) => {
    const kind = "projection-fill";
    exprBody(e, at, kind, f, "ProjectionFillIntentIR.filter", f.fill?.filter);
    for (const s of f.fill?.selects ?? [])
      exprBody(e, at, kind, f, "ProjectionFillIntentIR.value", s.value);
  },
};

const MODEL: Slots<LoomModel> = {
  systems: (m, at, e) => {
    for (const s of m.systems) visit(SYSTEM, s, { ...at, system: s, source: s.name }, e);
  },
  contexts: (m, at, e) => {
    for (const c of m.contexts) context(c, at, e);
  },
  rootValueObjects: (m, at, e) =>
    each(VALUE_OBJECT, m.rootValueObjects, { ...at, source: "(root)" }, byName, e),
  rootPayloads: (m, at, e) => each(PAYLOAD, m.rootPayloads, { ...at, source: "(root)" }, byName, e),
  components: (m, at, e) =>
    each(COMPONENT, m.components, { ...at, source: "(root)", ui: true }, byName, e),
  backfillIntents: (m, at, e) => {
    for (const b of m.backfillIntents ?? []) {
      visit(BACKFILL, b, { ...at, source: `${b.context}/${b.aggregate}/${b.field}` }, e);
    }
  },
  projectionFillIntents: (m, at, e) => {
    for (const f of m.projectionFillIntents ?? []) {
      visit(PROJECTION_FILL, f, { ...at, source: `migration/${f.migration}/${f.projection}` }, e);
    }
  },
};

const ROOT: Ctx = { source: "", ui: false };

// ---------------------------------------------------------------------------
// The entry points.
// ---------------------------------------------------------------------------

/** Every body of the model, aliases included. */
export function allModelBodies(model: LoomModel, emit: Emit): void {
  visit(MODEL, model, ROOT, emit);
}

/** Every body of one bounded context, aliases included. */
export function allContextBodies(ctx: BoundedContextIR, emit: Emit): void {
  context(ctx, ROOT, emit);
}

/** Every body of one ui, aliases included. */
export function allUiBodies(ui: UiIR, emit: Emit): void {
  visit(UI, ui, { source: ui.name, ui: true }, emit);
}

/** Every body of one page, component or store. */
export function allHostBodies(host: PageIR | ComponentIR | StoreIR, emit: Emit): void {
  const at: Ctx = { source: host.name, ui: true };
  if ("lifetime" in host) visit(STORE, host, at, emit);
  else if ("area" in host) visit(PAGE, host, at, emit);
  else visit(COMPONENT, host, at, emit);
}

/** What a rule does not apply to: a body kind or a whole form, each with the
 *  reason.  Everything not named here reaches the rule. */
export type BodyExclusions = Partial<Record<BodyKind | BodyForm, string>>;

const asked =
  (except: BodyExclusions, emit: Emit): Emit =>
  (b) => {
    if (b.alias || except[b.kind] !== undefined || except[b.form] !== undefined) return;
    emit(b);
  };

/** The bodies of the model a rule applies to, each once. */
export function eachBody(model: LoomModel, except: BodyExclusions, emit: Emit): void {
  allModelBodies(model, asked(except, emit));
}

/** {@link eachBody} for one bounded context. */
export function eachContextBody(ctx: BoundedContextIR, except: BodyExclusions, emit: Emit): void {
  allContextBodies(ctx, asked(except, emit));
}

/** The declaration a diagnostic names for a body: the workflow that holds it,
 *  else the declaring handler, operation or other member. */
export function entryName(b: Body): string {
  if (b.workflow) return b.workflow.name;
  const decl = b.decl as { name?: unknown };
  return typeof decl.name === "string" ? decl.name : b.source;
}
