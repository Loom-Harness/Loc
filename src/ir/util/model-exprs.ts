import type { BoundedContextIR, ExprIR, LoomModel, UiIR } from "../types/loom-ir.js";
import { allContextBodies, allModelBodies, allUiBodies, type Body } from "./bodies.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkTestStmtExprsDeep,
  walkWorkflowStmtExprsDeep,
} from "./walk.js";

// ---------------------------------------------------------------------------
// The MODEL-WIDE EXPRESSION ENUMERATION — one outer loop over every place a
// `LoomModel` can hold an expression (M-T9.40).
//
// WHY IT EXISTS.  Eleven modules under `src/ir/validate/checks/` and
// `src/ir/enrich/` each roll their own outer loop over the model's
// expression-bearing sites, and they disagree about which sites exist.
// `validateExprIntegrity` — the check whose name claims the whole surface —
// reached 2,316 of the 3,609 expressions in five examples.  It carried its own
// outer loop over page body/title/requires/state plus the aggregate/workflow
// domain sites, and skipped every find filter, criterion, retrieval, domain
// service, command/query handler, seed value, field default, context filter
// and stamp, every test, every value-object and entity-part member, and — on
// the UI side it partly covered — every component, store, action
// and notification.
// So "does this check reach every expression" had no answer anywhere in the
// tree, and a check that reads as total was silently 36% partial.  That
// number is an A/B measurement against this module, not an estimate: the
// first two estimates of it, made by reading the source, were both wrong.
//
// TWO HALVES, ONLY ONE OF WHICH WAS SOLVED.  `walk.ts` owns the INTRA
// -expression recursion exhaustively — `walkExprChildren` switches on `kind`
// with a `never` default, so a new `ExprIR` arm fails the build.  This module
// owns the other half: the walk over DECLARATIONS that reaches those
// expressions in the first place.  It delegates every descent into an
// expression or statement to `walk.ts` rather than re-implementing it.
//
// WHY IT IS EXPLICIT RATHER THAN GENERIC.  The obvious cheap version —
// descend structurally and treat any `{ kind: … }` object tagged with an
// `ExprIR` kind as an expression — needs no per-type knowledge and would be
// total over the actual data for free.  It is unsafe here, because the tag
// namespaces OVERLAP: `id` and `primitive` are both `ExprIR` kinds and `TypeIR`
// kinds, and `call` is both an `ExprIR` kind and a `StmtIR` kind.  Such a walk
// would hand a `TypeIR` to an expression consumer, or skip a real expression,
// depending on which disambiguation rule it guessed — and mis-visiting
// silently is the exact failure class this module exists to remove.
//
// The walk over declarations is `bodies.ts` — the list of every body — and this
// module is its expression-level reading.
//
// SO WHAT STOPS *THIS* FROM BEING PARTIAL?  The list's tables are required by
// type to name every body slot.  `SITES` below also names every census site,
// and `test/ir/model-exprs-completeness.test.ts`
// asserts it equals the census computed independently from `loom-ir.ts`'s own
// declarations (`test/_helpers/expr-sites.ts`).  Add an expression-bearing
// field to the IR and that gate fails until this module acknowledges it.  Two
// derivations of one contract, with a gate between them — which is the part
// the previous eleven walks were missing.
// ---------------------------------------------------------------------------

/** One expression, with where it came from. */
export interface ExprVisit {
  readonly expr: ExprIR;
  /** Human-readable path — `Ctx/Agg/op` — for diagnostics. */
  readonly source: string;
  /** The census site id (`OperationIR.statements`) whose root this expression
   *  was reached through.  Lets a consumer report WHICH declaration site a
   *  finding sits on, and lets the completeness gate check reachability
   *  dynamically as well as statically. */
  readonly site: string;
  /** True when this expression sits on the UI side — a page, component, store,
   *  frame or notification — rather than in domain / application code.
   *
   *  It is a fact only the WALK has: the same site id occurs on both sides
   *  (`DerivedIR.expr` is an aggregate's derived property and a page's
   *  `derived` alike; `ActionIR.body` belongs to a page and to a store), so a
   *  consumer cannot recover it from `site`, and `source` is a display string
   *  rather than a structure.  The checks that gate a construct as
   *  render-scope-only (`loom.collection-op-in-ui`) need exactly this. */
  readonly ui: boolean;
}

export type ExprVisitor = (v: ExprVisit) => void;

/**
 * Every census site this module handles.
 *
 * `visited` are walked.  `aliased` are the `Enriched*` branded subtypes, whose
 * fields ARE the base type's fields — the walk takes the base and reaches them
 * there, so listing them again would double-count rather than add coverage.
 * `inert` are sites whose expression is not part of the model's semantics.
 *
 * Every entry in `inert` is a decision, not an oversight: state the reason, and
 * expect it to be argued with.
 */
export const SITES = {
  visited: new Set<string>([
    "ActionIR.body",
    "ActionIR.params",
    "AggregateIR.appliers",
    "AggregateIR.contextFilterRefs",
    "AggregateIR.contextFilters",
    "AggregateIR.contextStamps",
    "AggregateIR.creates",
    "AggregateIR.derived",
    "AggregateIR.destroys",
    "AggregateIR.displayDerived",
    "AggregateIR.fields",
    "AggregateIR.functions",
    "AggregateIR.inspectDerived",
    "AggregateIR.invariants",
    "AggregateIR.observers",
    "AggregateIR.readObservers",
    "AggregateIR.operations",
    "AggregateIR.parts",
    "AggregateIR.savePreconditions",
    "AggregateIR.tenancyFloor",
    "AggregateIR.tests",
    "AggregateIR.rowScopeSplit",
    "AggregateIR.writeScopeFilter",
    "ApplyIR.statements",
    "BackfillIntentIR.value",
    "BoundedContextIR.aggregates",
    "BoundedContextIR.commandHandlers",
    "BoundedContextIR.criteria",
    "BoundedContextIR.domainServices",
    "BoundedContextIR.events",
    "BoundedContextIR.payloads",
    "BoundedContextIR.readObservers",
    "BoundedContextIR.policyReadGates",
    "BoundedContextIR.policyReadLevels",
    "BoundedContextIR.policyRowRules",
    "BoundedContextIR.policyShareGates",
    "BoundedContextIR.policyWriteGates",
    "BoundedContextIR.policyWriteLevels",
    "BoundedContextIR.ports",
    "BoundedContextIR.projections",
    "BoundedContextIR.queryHandlers",
    "BoundedContextIR.repositories",
    "BoundedContextIR.retrievals",
    "BoundedContextIR.seeds",
    "BoundedContextIR.tests",
    "BoundedContextIR.valueObjects",
    "BoundedContextIR.workflows",
    "CommandHandlerIR.params",
    "CommandHandlerIR.rateLimit",
    "CommandHandlerIR.returnValue",
    "CommandHandlerIR.statements",
    "ComponentIR.actions",
    "ComponentIR.body",
    "ComponentIR.derived",
    "ComponentIR.params",
    "ComponentIR.state",
    "ContextStampAssignmentIR.value",
    "ContextStampIR.assignments",
    "CreateInputFieldIR.field",
    "CreateIR.correlation",
    "CreateIR.params",
    "CreateIR.rateLimit",
    "CreateIR.returnValue",
    "CreateIR.statements",
    "CriterionIR.body",
    "CriterionIR.params",
    "DerivedIR.expr",
    "DomainServiceIR.operations",
    "DomainServiceIR.tests",
    "DomainServiceOperationIR.body",
    "DomainServiceOperationIR.params",
    "EntityPartIR.derived",
    "EntityPartIR.fields",
    "EntityPartIR.functions",
    "EntityPartIR.invariants",
    "EventIR.fields",
    "FieldIR.default",
    "FieldIR.maskUnless",
    "FindIR.criterionRef",
    "FindIR.filter",
    "FindIR.params",
    "FindIR.requires",
    "FrameIR.markup",
    "FunctionBodyIR.expr",
    "FunctionBodyIR.stmts",
    "FunctionIR.body",
    "FunctionIR.params",
    "InvariantIR.expr",
    "InvariantIR.guard",
    "LoomModel.backfillIntents",
    "LoomModel.components",
    "LoomModel.contexts",
    "LoomModel.projectionFillIntents",
    "ProjectionFillIntentIR.fill",
    "LoomModel.rootPayloads",
    "LoomModel.rootValueObjects",
    "LoomModel.systems",
    "MenuMetaIR.entries",
    "OnIR.correlation",
    "OnIR.statements",
    "OperationIR.params",
    "OperationIR.rateLimit",
    "OperationIR.statements",
    "OperationIR.when",
    "PageIR.actions",
    "PageIR.body",
    "PageIR.derived",
    "PageIR.menuMeta",
    "PageIR.params",
    "PageIR.requires",
    "PageIR.state",
    "PageIR.title",
    "ParamIR.default",
    "PartTargetIR.ref",
    "PathIR.into",
    "PayloadIR.fields",
    "PolicyReadGateIR.gate",
    "PolicyReadLevelIR.when",
    "PolicyReadLevelIR.where",
    "PolicyRowRuleIR.where",
    "RowScopeSplit.read",
    "RowScopeSplit.write",
    "PolicyShareGateIR.when",
    "PolicyWriteGateIR.gate",
    "PolicyWriteLevelIR.when",
    "PolicyWriteLevelIR.where",
    "PortIR.operations",
    "PortOperationIR.params",
    "ProjectionAggregateIR.arg",
    "ProjectionIR.handlers",
    "ProjectionIR.params",
    "ProjectionIR.query",
    "ProjectionIR.stateFields",
    "ProjectionIR.wireShape",
    "ProjectionJoinIR.idRef",
    "ProjectionOnIR.correlation",
    "ProjectionOnIR.statements",
    "ProjectionQueryIR.criterionRef",
    "ProjectionQueryIR.filter",
    "ProjectionQueryIR.groupBy",
    "ObserverIR.body",
    "ObserverIR.guard",
    "ReadObserverIR.body",
    "ReadObserverIR.guard",
    "ProjectionQueryIR.joins",
    "ProjectionQueryIR.requires",
    "ProjectionQueryIR.selects",
    "QueryHandlerIR.params",
    "QueryHandlerIR.rateLimit",
    "QueryHandlerIR.returnValue",
    "QueryHandlerIR.statements",
    "RateLimitIR.key",
    "RepositoryIR.finds",
    "RepositoryIR.historyFind",
    "RetrievalIR.criterionRef",
    "RetrievalIR.params",
    "RetrievalIR.where",
    "SavePreconditionIR.predicate",
    "SeedIR.rows",
    "SeedRowIR.fields",
    "StateFieldIR.init",
    "StoreIR.actions",
    "StoreIR.state",
    "SubdomainIR.contexts",
    "SubframeIR.markup",
    "SystemIR.e2eTests",
    "SystemIR.subdomains",
    "SystemIR.uis",
    "SystemIR.user",
    "TestE2EIR.statements",
    "TestIR.statements",
    "TestStmtIR.expr",
    "UiFunctionIR.params",
    "UiIR.components",
    "UiIR.frames",
    "UiIR.functions",
    "UiIR.notifications",
    "UiIR.pages",
    "UiIR.readModelListeners",
    "UiIR.stores",
    "UiIR.subframes",
    "UiNotificationIR.toasts",
    "UiReadModelListenerIR.toasts",
    "UserIR.fields",
    "ValueObjectIR.derived",
    "ValueObjectIR.fields",
    "ValueObjectIR.functions",
    "ValueObjectIR.invariants",
    "ValueObjectIR.tests",
    "WireField.maskUnless",
    "WorkflowIR.appliers",
    "WorkflowIR.creates",
    "WorkflowIR.functions",
    "WorkflowIR.instanceReadGate",
    "WorkflowIR.instanceWireShape",
    "WorkflowIR.params",
    "WorkflowIR.stateFields",
    "WorkflowIR.subscriptions",
  ]),
  /** Sites the walk deliberately does NOT name as its own, because it reaches
   *  the very same declarations elsewhere and naming them again would
   *  double-count rather than add coverage:
   *
   *  - `Enriched*` are branded subtypes of the plain IR types; the walk takes
   *    the base and reaches these fields through it.
   *  - `BoundedContextIR.siblingEvents` pools the other contexts' declarations,
   *    which the walk reaches there.
   *  - `BoundedContextIR.siblingValueObjects` is a cross-context LOOKUP POOL,
   *    not a declaration site: every entry is the identical `ValueObjectIR`
   *    object the DECLARING context already exposes as `valueObjects`, which
   *    the walk visits there.  Walking it again would report each sibling VO's
   *    invariants and derived expressions once per consuming context.
   *  - `EnrichedDeclaredSystemIR.tenancyViews` hold the contexts the enriched
   *    system itself is put together from, so the walk reaches each one there.
   *  - `ExistsReadIR.args` are the row-free subterms of their `exists` node's
   *    own `where` — the very same objects, which the walk reaches there.
   *  - `ProjectionQueryIR.rowMasks` and `joinMasks` hold the predicates of the `mask unless`
   *    fields the row reads, which the walk reaches on those fields.
   *  - `WorkflowIR.statements` is the body of the workflow's primary `create`,
   *    the same array, which the walk reaches on that create. */
  aliased: new Set<string>([
    "BoundedContextIR.siblingEvents",
    "BoundedContextIR.siblingValueObjects",
    "ExistsReadIR.args",
    "EnrichedAggregateIR.parts",
    "EnrichedBoundedContextIR.aggregates",
    "EnrichedBoundedContextIR.siblingValueObjects",
    "EnrichedBoundedContextIR.valueObjects",
    "EnrichedLoomModel.contexts",
    "EnrichedLoomModel.rootValueObjects",
    "EnrichedLoomModel.systems",
    "EnrichedSubdomainIR.contexts",
    "EnrichedDeclaredSystemIR.subdomains",
    "EnrichedDeclaredSystemIR.tenancyViews",
    "ProjectionQueryIR.joinMasks",
    "ProjectionQueryIR.rowMasks",
    "WorkflowIR.statements",
  ]),
  inert: new Map<string, string>([]),
} as const;

// ---------------------------------------------------------------------------
// The reading: every expression under each body, deep.
// ---------------------------------------------------------------------------

/** Hand every expression a body holds, sub-expressions included, to `visit`,
 *  with the census site it sits on. */
export function forEachBodyExpr(body: Body, visit: (e: ExprIR, site: string) => void): void {
  const at = (e: ExprIR): void => visit(e, body.site);
  switch (body.form) {
    case "expr":
      walkExprDeep(body.expr, at);
      return;
    case "stmts":
      for (const s of body.stmts) walkStmtExprsDeep(s, at);
      return;
    case "workflow":
      for (const s of body.stmts) walkWorkflowStmtExprsDeep(s, at);
      return;
    case "test":
      // `TestStmtIR` is `StmtIR` plus the assertion and identity arms, which
      // `walk.ts` has no walker for.  An assertion's expression is its own
      // census site; a principal or tenant switch carries literals only.
      for (const s of body.stmts) {
        if (s.kind === "expect" || s.kind === "expect-throws") {
          walkExprDeep(s.expr, (e) => visit(e, "TestStmtIR.expr"));
        } else {
          walkTestStmtExprsDeep(s, at);
        }
      }
      return;
    default: {
      const _exhaustive: never = body;
      void _exhaustive;
    }
  }
}

/** An alias lists nodes another body already holds, so it is skipped: a check
 *  would report each of its findings once per listing. */
const exprsOf =
  (visit: ExprVisitor) =>
  (body: Body): void => {
    if (body.alias) return;
    forEachBodyExpr(body, (expr, site) => visit({ expr, source: body.source, site, ui: body.ui }));
  };

/** {@link forEachModelExpr} narrowed to one bounded context — every
 *  expression a context holds (aggregates, workflows, finds, handlers, …),
 *  deep.  For per-context facts such as "does this context read the operating
 *  scope" (`src/ir/util/current-tenant.ts`). */
export function forEachContextExpr(ctx: BoundedContextIR, visit: ExprVisitor): void {
  allContextBodies(ctx, exprsOf(visit));
}

/** Every expression a ui holds (pages, components, stores, frames, …), deep. */
export function forEachUiExpr(ui: UiIR, visit: ExprVisitor): void {
  allUiBodies(ui, exprsOf(visit));
}

/**
 * Visit every expression the model holds, deep — each sub-expression is
 * reported too, so a consumer cannot be accidentally shallow.
 *
 * Takes the plain `LoomModel` rather than the enriched brand on purpose: the
 * enumeration is a structural walk, and every consumer (the verifier, the
 * cross-cutting proofs, the checks) wants it available at both stages of the
 * pipeline.
 */
export function forEachModelExpr(model: LoomModel, visit: ExprVisitor): void {
  allModelBodies(model, exprsOf(visit));
}
