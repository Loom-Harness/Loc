// The single typing pass: one elaboration over the AST (M-T5.47 design §D4–D8).
//
// One walk per compilation unit visits EVERY node by reflection, so no
// container can be missed: there is no hand-kept list of "body roots" to
// forget an arm in. What a container BINDS is a table keyed by its `$type`
// (`enterNode`), and every statement list is a lexical block: a `let` binds
// into the block for the statements after it, never for the enclosing one.
// Each expression is typed exactly once, top-down, and its type is cached
// against its AST node (a memo of a pure function of the linked AST + the
// compilation unit's `DeclIndex` — derived, not stamped).
//
// This file is the SYNTH half (each expression's own type). Expected-type
// elaboration (literal promotion, enum retargeting) is the cutover slices'.

import { type AstNode, AstUtils } from "langium";
import type { PrimitiveName, ResourceKind } from "../../ir/types/loom-ir.js";
import { operationBaseName } from "../../macros/stdlib/scaffold/_operation-names.js";
import { AUDIT_ENTRY_TYPE } from "../../util/audit-names.js";
import { CURRENCY } from "../../util/builtin-type-names.js";
import { collectionOp, isCollectionOp, PART_GET } from "../../util/collection-ops.js";
import { EVENT_STREAM_META_FIELDS, eventStreamUnionName } from "../../util/event-stream.js";
import { exactDecimalType } from "../../util/exact-decimal.js";
import { FILE_REF_MEMBERS } from "../../util/file-ref.js";
import { isIntrinsicMatcher } from "../../util/intrinsic-matchers.js";
import { intrinsicFor, intrinsicReturnType, isIntrinsicName } from "../../util/intrinsics.js";
import {
  isMoneyName,
  isMoneyZeroCall,
  MONEY_SCALARS,
  MONEY_SUM_ZERO_ARG,
  type MoneyOperand,
  moneyOp,
} from "../../util/money-algebra.js";
import { lowerFirst, upperFirst } from "../../util/naming.js";
import {
  COMMAND_MEMBERS,
  COMMAND_NAME,
  observesReads,
  PRINCIPAL_COPY_MEMBER,
  SERVED_MEMBERS,
  SERVED_NAME,
} from "../../util/observe-ambient.js";
import {
  camelId,
  opCreate,
  opDestroy,
  opGetById,
  opHandler,
  opOperation,
} from "../../util/openapi-ids.js";
import { PARSE_SERVICE, parseMethod } from "../../util/parse-methods.js";
import {
  CURRENT_TENANT_ACCESSOR,
  PRINCIPAL_IS_SYSTEM,
  PRINCIPAL_OPERATING_TENANT,
  PRINCIPAL_ROLE,
} from "../../util/principal.js";
import { PROVENANCE_LINEAGE_FIELD } from "../../util/provenance-carrier.js";
import { QUEUE_STATS_TYPE } from "../../util/queue-stats.js";
import { isRepoVerbAt, repositoryVerb } from "../../util/repository-contract.js";
import { findVerb } from "../../util/resource-verbs.js";
import { PERSISTED_NAME } from "../../util/save-precondition.js";
import {
  CHANGES_FN,
  SNAPSHOT_FN,
  snapshotTypeName,
  TYPE_NAME_FN,
} from "../../util/snapshot-names.js";
import { durationUnitOf } from "../../util/temporal.js";
import { isValueObjectEqualsIntrinsic } from "../../util/value-object-intrinsics.js";
import { walkerPrimitiveArgValues } from "../../util/walker-primitive-arg-values.js";
import { isWalkerPrimitive } from "../../util/walker-primitive-names.js";
import { MATCHES_FN } from "../../util/word-search.js";
import { apiCoveredSubdomain } from "../api-subdomain.js";
import { declaredInheritanceOf, declaredShapeOf } from "../binding-layout.js";
import { auditEntryCandidate, isAuditEntryKeyword } from "../builtin-audit-entries.js";
import { catalogueEntry, isPermissionPosition } from "../catalogue.js";
import { projectSystemMembers } from "../composed-roots.js";
import { eventStreamUnionAggregate } from "../event-stream-ast.js";
import { declaredCreateParams, factoryArgs, namedEventLogCreate } from "../factory-call.js";
import type {
  Aggregate,
  Api,
  BinaryChain,
  BoundedContext,
  BuilderCall,
  CallArg,
  Component,
  Create,
  EntityPart,
  Expression,
  FunctionDecl,
  Lambda,
  MemberSuffix,
  Model,
  NameRef,
  Operation,
  Page,
  PostfixChain,
  PostfixSuffix,
  Projection,
  Statement,
  TypeAtom,
  TypeRef,
  UiFunction,
  UseProp,
  ValueObject,
  Workflow,
  WorkflowCreateDecl,
} from "../generated/ast.js";
import {
  type CommandHandler,
  type Containment,
  type DerivedProp,
  isActionDecl,
  isActionType,
  isAggregate,
  isApi,
  isApply,
  isAssignOrCallStmt,
  isAwaitExpr,
  isBinaryChain,
  isBoolLit,
  isBoundedContext,
  isBuilderCall,
  isBuilderEntry,
  isCallSuffix,
  isCanExpr,
  isCommandHandler,
  isComponent,
  isContainment,
  isCreate,
  isCriterion,
  isDecLit,
  isDerivedProp,
  isDestroy,
  isDomainService,
  isDomainServiceOperation,
  isEntityPart,
  isEnumDecl,
  isEventDecl,
  isExistsExpr,
  isExpression,
  isForStmt,
  isFunctionDecl,
  isIdRef,
  isIdType,
  isIfLetStmt,
  isIfStmt,
  isIntLit,
  isLambda,
  isLetStmt,
  isListLit,
  isLValue,
  isMatchExpr,
  isMatchStmt,
  isMemberSuffix,
  isModelText,
  isNamedType,
  isNameRef,
  isNowExpr,
  isNullLit,
  isObjectLit,
  isObserveDecl,
  isOnDecl,
  isOperation,
  isPage,
  isParenExpr,
  isPartOperation,
  isPayloadDecl,
  isPolicyDecl,
  isPolicyReadRule,
  isPostfixChain,
  isPreconditionStmt,
  isPrimitiveConversion,
  isPrimitiveType,
  isProjection,
  isProjectionOn,
  isProperty,
  isQueryHandler,
  isRepository,
  isRequirementProp,
  isRetrieval,
  isReturnStmt,
  isSavePrecondition,
  isSlotType,
  isStateBlock,
  isStatement,
  isStore,
  isStringLit,
  isSubdomain,
  isSystem,
  isTemplateStr,
  isTernaryExpr,
  isTestBlock,
  isTestE2E,
  isThisRef,
  isUi,
  isUiFunction,
  isUiNotification,
  isUiReadModelUpdate,
  isUnaryExpr,
  isValueObject,
  isWithExpr,
  isWithStmt,
  isWorkflow,
  isWorkflowCreateDecl,
  type PayloadDecl,
  type Property,
  type SendRhs,
} from "../generated/ast.js";
import { isLongLiteral } from "../int-literal.js";
import { originOf } from "../macro-origin.js";
import { maskHides } from "../masked-member.js";
import { isAnyOperation } from "../operation-decl.js";
import { resolvePageLink } from "../page-link.js";
import { answeredEntity } from "../response-entity.js";
import { sendAnswer } from "../send-result.js";
import { isServedOperation, restCreate, restCreateOpName } from "../served-operation.js";
import { stateAround } from "../state-around.js";
import { stdFunction } from "../stdlib.js";
import { tenantIdTargetAt } from "../tenant-type.js";
import { headsApiMember } from "../ui-apis.js";
import { contextRecords } from "../ui-value-object.js";
import type { DeclIndex } from "./decl-index.js";
import { AUDIT_ENTRY, AUDIT_FIELD_CHANGE, provenanceLineage } from "./e2e-wire.js";
import { patchedFields, recordPassed } from "./patched-fields.js";
import { primitiveFieldType } from "./primitive-fields.js";
import { astProjectionReadShape, shorthandSource } from "./projection-shape.js";
import { qualifiedOutOfScopePolicyCall } from "./qualified-policy.js";
import { isAssignable } from "./relations.js";
import { isPartTy, isPrim, PAGED_META, type RecordShape, Ty, wireOf } from "./ty.js";

/** True when `lit` is the value of a `banner:` entry of a `Frame { … }`. */
function isFrameBanner(lit: AstNode): boolean {
  const entry = lit.$container;
  return (
    entry?.$type === "BuilderEntry" &&
    (entry as { name?: string }).name === "banner" &&
    entry.$container?.$type === "BuilderCall" &&
    (entry.$container as { type?: string }).type === "Frame"
  );
}

/** A paged repository read's `page: { offset, limit }` argument
 *  (`Orders.all(Recent, page: { offset: 0, limit: 100 })`). */
function isPageArg(lit: AstNode, names: readonly string[]): boolean {
  const arg = lit.$container;
  return (
    arg?.$type === "CallArg" &&
    (arg as { name?: string }).name === "page" &&
    names.every((n) => n === "offset" || n === "limit")
  );
}

// ---------------------------------------------------------------------------
// Scope model (design §D4): one persistent chain, built by the walk.
// ---------------------------------------------------------------------------

/** The effect calls a ui body may make in value position. */
const UI_EFFECTS: ReadonlySet<string> = new Set(["toast", "navigate", "signOut", "signIn"]);
export type BindingKind =
  | "param"
  | "let"
  | "lambda"
  | "match"
  /** The row an `exists <Agg> as <row> where …` quantifies over. */
  | "row"
  /** `persisted` in a save-time precondition: the row as stored. */
  | "persisted"
  /** `command` in an `observe` body: the invocation the write runs in. */
  | "command"
  /** `served` in a read observer's body: the row an answer serves. */
  | "served"
  | "event-param"
  | "state"
  | "derived"
  | "action";

export interface Binding {
  ty: Ty;
  origin: AstNode;
  kind: BindingKind;
}

/** The container facts a scope inherits: who `this` is, which context names
 *  resolve against, whether this is a ui body. */
export interface Frame {
  owner?: Aggregate | EntityPart | ValueObject | Workflow | Projection;
  ctx?: BoundedContext;
  ui: boolean;
  /** `criterion … of T as <alias>` — a bare `<alias>` is `this`. */
  candidateAlias?: string;
  /** A `test e2e` body: ctx-less, bare domain names stay unresolved. */
  e2e: boolean;
  /** Such a body against a frontend: the contexts its backend hosts. */
  hosted?: ReadonlySet<string>;
  /** A context `test` body: it reads through the generated repository by
   *  AGGREGATE name (`Order.get(id)`, `Order.all()`). */
  contextTest?: boolean;
  /** Inside a row-shaped walker primitive (`For` / `Table` / `DataGrid`): the
   *  row element type every context-less lambda in the body binds. */
  rowElem?: Ty;
  /** Inside a `toast(…)` message: every part renders as text, so `+` beside
   *  a string concatenates ANY operand, with no conversion. */
  textConcat?: boolean;
  /** Inside a projection `select`: the whole-table aggregation operators
   *  (`count`, `sum(x)`, …) are in scope with the source table as receiver. */
  selectAggregates?: boolean;
}

export class Scope {
  readonly vars = new Map<string, Binding>();
  constructor(
    readonly parent: Scope | undefined,
    readonly frame: Frame,
  ) {}
  lookup(name: string): Binding | undefined {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      const b = s.vars.get(name);
      if (b) return b;
    }
    return undefined;
  }
  child(frame?: Partial<Frame>): Scope {
    return new Scope(this, frame ? { ...this.frame, ...frame } : this.frame);
  }
  bind(name: string | undefined, ty: Ty, origin: AstNode, kind: BindingKind): void {
    if (name) this.vars.set(name, { ty, origin, kind });
  }
}

const ROOT_FRAME: Frame = { ui: false, e2e: false };

/** `command` in an `observe` body (`src/util/observe-ambient.ts`). */
const COMMAND_TY: Ty = Ty.record({
  of: "fields",
  name: "Command",
  fields: Object.fromEntries(
    Object.entries(COMMAND_MEMBERS).map(([k, t]) => [k, Ty.prim(t)]),
  ) as Record<string, Ty>,
});

/** `served` in a read observer's body (`src/util/observe-ambient.ts`). */
const SERVED_TY: Ty = Ty.record({
  of: "fields",
  name: "Served",
  fields: Object.fromEntries(
    Object.entries(SERVED_MEMBERS).map(([k, t]) => [k, Ty.prim(t)]),
  ) as Record<string, Ty>,
});

/** The two generated `test e2e` clients: the HTTP client and the Playwright
 *  page objects. */
const isE2eClient = (name: string): boolean => name === "ui";

/** The handle `ui.workflows.<wf>(…)` reserves for the workflow forms. */
const UI_WORKFLOWS_HANDLE = "workflows";

/** The public operation `name` of `agg` or an ancestor: the verb the e2e
 *  clients call on a record. */
/** Whether the call `opId` of an api names the operation `m` of `agg`: by the
 *  operation alone where that is its handler's name (`addLine`), else by the
 *  aggregate too (`confirmOrder`). */
function callsOperation(opId: string, m: Operation, agg: Aggregate): boolean {
  if (opId === camelId(opOperation(agg.name, m.name))) return true;
  return opId === lowerFirst(m.name) && operationBaseName(m.name, agg) === upperFirst(m.name);
}

/** The same for its permission query (`canAddLine`, `canConfirmOrder`). */
function callsProbe(opId: string, m: Operation, agg: Aggregate): boolean {
  if (opId === camelId(["can", m.name, agg.name])) return true;
  return opId === camelId(["can", m.name]) && operationBaseName(m.name, agg) === upperFirst(m.name);
}

function publicOperation(agg: Aggregate, name: string): Operation | undefined {
  for (const o of ownerChain(agg)) {
    for (const m of o.members as AstNode[]) {
      if (isOperation(m) && m.name === name && isServedOperation(m)) return m;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The elaborator
// ---------------------------------------------------------------------------

export class Elaborator {
  /** The synthesized type of every expression (and of each postfix suffix:
   *  the receiver type AFTER that suffix). */
  readonly types = new WeakMap<AstNode, Ty>();
  /** The ELABORATED type of a node whose context coerced it (a promoted
   *  literal, a retargeted enum value) — `typeAt` reads this before `types`. */
  readonly elaborated = new WeakMap<AstNode, Ty>();
  /** Each binary chain's fold steps, elaborated (see `synthBinary`). */
  readonly folds = new WeakMap<BinaryChain, Fold[]>();
  /** The scope in force at each statement / expression root. */
  readonly scopes = new WeakMap<AstNode, Scope>();
  /** Each assignment / call target's receiver chain (see `lvalueSteps`). */
  readonly lvalueChains = new WeakMap<AstNode, Ty[]>();
  /** What a call TARGET (`a.withdraw(amt)` as a statement) returns: the
   *  called member's type on the last receiver of its chain. */
  readonly lvalueCallResults = new WeakMap<AstNode, Ty>();
  /** A CONTEXT-level `filter` / `stamp` / save precondition is one AST that lands on every
   *  aggregate of its context (`lowerContext` propagates it), so it has one
   *  typing per host: each is elaborated again with that aggregate as `this`. */
  readonly perHost = new WeakMap<AstNode, Map<Aggregate, Elaborator>>();

  constructor(
    readonly index: DeclIndex,
    /** Type a command handler as if its request carried every field (see
     *  `unsentFields`, which asks what a handler patches). */
    private readonly everySent = false,
  ) {}

  run(): void {
    for (const m of this.index.models) this.visit(m, new Scope(undefined, ROOT_FRAME));
  }

  // ---- the generic walk -------------------------------------------------

  private visit(node: AstNode, scope: Scope): void {
    if (this.types.has(node)) return;
    if (isExpression(node)) {
      this.synth(node, scope);
      return;
    }
    const inner = this.enterNode(node, scope);
    this.scopes.set(node, inner);
    if (
      (node.$type === "FilterDecl" ||
        node.$type === "StampDecl" ||
        node.$type === "SavePrecondition" ||
        (isObserveDecl(node) && !observesReads(node.events))) &&
      isBoundedContext(node.$container) &&
      !scope.frame.owner
    ) {
      const hosts = new Map<Aggregate, Elaborator>();
      for (const agg of node.$container.members) {
        if (!isAggregate(agg)) continue;
        const sub = new Elaborator(this.index);
        sub.visit(node, inner.child({ owner: agg, candidateAlias: undefined }));
        hosts.set(agg, sub);
      }
      this.perHost.set(node, hosts);
    }
    // An assignment target (`x := …`, `this.a.b += …`) is not an expression,
    // but it has a type: the head binding, then one member step per segment.
    if (node.$type === "LValue") {
      const lv = node as LValueNode;
      const steps = this.lvalueSteps(lv, inner);
      this.lvalueChains.set(lv, steps);
      if (!lv.call) this.types.set(lv, steps[steps.length - 1]!);
      else {
        // `SalesApi.shipOrder(…)` / `ui.<handle>.<verb>(…)` as a statement:
        // its arguments fill the request, or the form, they are sent as.
        const args = lv.args;
        if (inner.frame.e2e && isE2eClient(lv.head) && lv.tail.length === 2)
          this.typeE2eUiArgs(String(lv.tail[0]), String(lv.tail[1]), args, inner);
        const api = lv.tail.length === 1 ? this.e2eApiNamed(lv.head, inner) : undefined;
        if (api) this.typeE2eApiArgs(api, String(lv.tail[0]), args, inner);
        // `Api.Agg.create.mutate({ … })` in a ui body sends the create's request.
        if (
          inner.frame.ui &&
          lv.tail.length === 3 &&
          lv.tail[1] === "create" &&
          lv.tail[2] === "mutate"
        ) {
          const agg = this.uiApiNamed(lv.head, lv)
            ? this.index.find("aggregate", String(lv.tail[0]), lv)
            : undefined;
          const create = agg && restCreate(agg);
          const body = lv.args[0]?.value;
          // With no declared create the body is the aggregate's own fields.
          const want = create
            ? Ty.record({ of: "request", ref: create })
            : agg && wireOf(Ty.record({ of: "aggregate", ref: agg }));
          if (want && body) this.synthAgainst(body, inner, want);
        }
        const member = lv.tail.length > 0 ? lv.tail[lv.tail.length - 1]! : lv.head;
        const call = { $type: "MemberSuffix", member, call: true, args: [] } as never;
        // `PaymentGateway.charge(…)` as a statement answers the operation's
        // declared result, so a dropped `T or E` is caught like any other.
        const port = lv.tail.length === 1 ? this.index.find("port", lv.head, lv) : undefined;
        const portOp = port?.operations.find((o) => o.name === member);
        // So does `<DomainService>.<op>(…)`: neither head is a value, so the
        // operation is read off its declaration.
        const service = lv.tail.length === 1 ? this.index.find("service", lv.head, lv) : undefined;
        const calleeOp = portOp ?? service?.operations.find((o) => o.name === member);
        this.lvalueCallResults.set(
          lv,
          calleeOp
            ? calleeOp.returnType
              ? this.resolveType(calleeOp.returnType, inner)
              : Ty.never
            : this.afterSuffixInner(steps[steps.length - 1]!, call, inner),
        );
      }
    }
    if (isProjection(node)) {
      this.visitProjection(node, scope, inner);
      return;
    }
    // Binder-shaped statements thread their binding into SPECIFIC children.
    if (isIfLetStmt(node)) {
      const src = this.synth(node.source, inner);
      const then = inner.child();
      then.bind(node.var, src.kind === "optional" ? src.inner : src, node, "let");
      this.visitBlock(node.thenBody, then);
      this.visitBlock(node.elseBody, inner.child());
      return;
    }
    if (isForStmt(node)) {
      const registry = this.index.tenantLoopRegistry(node);
      const read = this.synth(node.iterable, inner);
      // `for o in Org.all()` lists every tenant, also from a context that does
      // not see the registry's name.
      const it = registry ? Ty.array(Ty.record({ of: "aggregate", ref: registry })) : read;
      if (registry) this.types.set(node.iterable, it);
      const body = inner.child();
      body.bind(node.var, elementOf(it) ?? Ty.unknown("no-rule"), node, "let");
      this.visitBlock(node.body, body);
      return;
    }
    if (isWithStmt(node)) {
      // `with currentUser = Janitor | cause`: the value names a principal (a
      // declared service principal or the `cause` keyword) that the AST check
      // resolves; it is typed as the principal the block runs as.
      const user = this.index.userBlock();
      if (node.provider === "currentUser" && node.value && user) {
        this.types.set(node.value, Ty.record({ of: "principal", ref: user }));
      } else {
        this.synth(node.value, inner);
      }
      this.visitBlock(node.body, inner.child());
      return;
    }
    if (isMatchStmt(node)) {
      this.synth(node.subject, inner);
      for (const arm of node.varArms) {
        const armScope = inner.child();
        if (arm.varType)
          armScope.bind(arm.binding, this.resolveAtom(arm.varType, inner), arm, "match");
        this.visitBlock(arm.body, armScope);
      }
      this.visitBlock(node.elseBody, inner.child());
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith("$")) continue;
      if (Array.isArray(value)) {
        if (value.length > 0 && isAstNode(value[0]))
          this.visitBlock(value as AstNode[], inner.child());
      } else if (isAstNode(value)) {
        this.visit(value, inner);
      }
    }
  }

  /** The receiver chain of an assignment / call target: `this`'s type, then
   *  the type after each data segment (every segment of an assignment target;
   *  all but the called last one of a call target). */
  private lvalueSteps(lv: LValueNode, scope: Scope): Ty[] {
    const step = (recv: Ty, member: string): Ty =>
      this.afterSuffixInner(
        recv,
        { $type: "MemberSuffix", member, call: false, args: [] } as never,
        scope,
      );
    const self = this.thisType(scope) ?? Ty.unknown("unresolved-name");
    const segs = [lv.head, ...lv.tail];
    const data = lv.call ? segs.slice(0, -1) : segs;
    const out: Ty[] = [self];
    let cur = self;
    // A BARE assignment head that names a member of the enclosing aggregate is
    // that member, even when a parameter / `let` of the same name is in scope
    // (M-T5.42, V4): every backend emits an assignment as a write to the
    // member (`this._name = …`), so typing `name := name` against the
    // shadowing parameter accepted a write its own target language rejects
    // (TS2322 / CS0029).  An explicit `this.` already skips the lexical scope.
    // The state of a component, page, store, workflow or projection is written the
    // same way (`stateAround`).
    const owner = scope.frame.owner;
    const headIsMember =
      !lv.call &&
      owner !== undefined &&
      (isAggregate(owner) || isEntityPart(owner)) &&
      declaresDataMember(owner, lv.head);
    const state =
      lv.call || lv.thisRef ? undefined : stateAround(lv).find((f) => f.name === lv.head);
    data.forEach((seg, i) => {
      if (i === 0 && state) cur = this.resolveType(state.type, scope);
      else if (i === 0 && !lv.thisRef && !headIsMember) cur = this.synthName(seg, scope, lv);
      else cur = step(cur, seg);
      // What the path goes through is read, so a test before the write narrows it.
      const through =
        i < data.length - 1 || (lv.call && cur.kind === "optional" && isPartTy(cur.inner));
      if (through && cur.kind === "optional") {
        const key = [...(lv.thisRef ? ["this"] : []), ...data.slice(0, i + 1)].join(".");
        if (isNarrowedNonNull(lv, key, partsIn(scope))) cur = cur.inner;
      }
      out.push(cur);
    });
    return out;
  }

  /** A projection's QUERY half (`from` / joins / `where` / `group by` /
   *  `select`) reads the SOURCE row, aliased like a criterion candidate, with
   *  the query params and each join alias bound in order; its `requires` gate
   *  sees only the context; its fold half (`on`, state fields) sees the
   *  projection row itself. */
  private visitProjection(p: Projection, outer: Scope, own: Scope): void {
    // A macro-built projection's `from` may never link — resolve it by name,
    // as an unlinked type ref is.
    const src =
      p.source?.ref ??
      (p.source?.$refText ? this.index.find("aggregate", p.source.$refText, p) : undefined);
    const q = outer.child({
      owner: src ?? p,
      candidateAlias: src ? p.sourceAlias : undefined,
    });
    this.bindParams(q, p.params);
    for (const j of p.joins) {
      this.synth(j.idRef, q);
      const agg =
        j.aggregate?.ref ??
        (j.aggregate?.$refText ? this.index.find("aggregate", j.aggregate.$refText, p) : undefined);
      q.bind(
        j.alias,
        agg ? Ty.record({ of: "aggregate", ref: agg }) : Ty.unknown("unresolved-type"),
        j,
        "let",
      );
    }
    if (p.filter) this.synth(p.filter, q);
    for (const g of p.groupBys) this.synth(g, q);
    const sel = q.child({ selectAggregates: true });
    for (const s of p.selects) this.synth(s.expr, sel);
    if (p.gate) this.synth(p.gate, outer);
    this.visitBlock(p.members, own.child());
  }

  /** A list is a lexical block: a `let` binds for the siblings after it. */
  private visitBlock(nodes: readonly AstNode[], block: Scope): void {
    for (const n of nodes) {
      this.visit(n, block);
      if (isLetStmt(n)) {
        // A declared type is the binding's type; the value is checked against
        // it by the validator (`loom.let-type-mismatch`).
        // A `let` bound to a `send` has no expression: its type is the sent
        // record's handler result (`sendAnswer`).
        const answer = n.send && this.sendResultTy(n.send, block);
        if (n.send && answer) this.types.set(n.send, answer);
        const t = n.type
          ? this.resolveType(n.type, block)
          : ((n.expr ? this.types.get(n.expr) : answer) ?? Ty.unknown("no-rule"));
        block.bind(n.name, t, n, "let");
      }
    }
  }

  /** The binder table: what entering a node of each `$type` puts in scope. */
  private enterNode(node: AstNode, scope: Scope): Scope {
    if (isBoundedContext(node)) return scope.child({ ctx: node, ui: false });
    if (node.$type === "LValue" && (node as { head?: string; call?: boolean }).head === "toast") {
      return scope.child({ textConcat: true });
    }
    if (isUi(node)) return scope.child({ ui: true, ctx: undefined });
    if (isTestE2E(node)) {
      const against = node.deployable?.ref;
      const hosted = new Set(
        (against?.targets?.ref ?? against)?.contextRefs.map((c) => c.$refText),
      );
      return scope.child({ e2e: true, hosted, ctx: undefined, owner: undefined });
    }
    if (isTestBlock(node)) return scope.child({ contextTest: true });
    if (isAggregate(node) || isEntityPart(node) || isValueObject(node) || isWorkflow(node)) {
      return scope.child({ owner: node, candidateAlias: undefined });
    }
    if (isProjection(node)) return scope.child({ owner: node, candidateAlias: undefined });
    // A projection's initial fill reads its source row through the alias, as a
    // query-time projection's `from … as` does.
    if (node.$type === "ProjectionFill") {
      const fill = node as { source?: { ref?: AstNode }; sourceAlias?: string };
      const agg = fill.source?.ref;
      if (agg && isAggregate(agg)) {
        return scope.child({ owner: agg, ctx: agg.$container, candidateAlias: fill.sourceAlias });
      }
    }
    // A migration backfill (`Order.quantity = quantity + 1`) reads the
    // backfilled aggregate's columns as bare names, in its context.
    if (node.$type === "ColumnStep") {
      const agg = (node as { owner?: { ref?: AstNode } }).owner?.ref;
      if (agg && isAggregate(agg)) return scope.child({ owner: agg, ctx: agg.$container });
      return scope;
    }
    if (isRepository(node)) {
      const agg = node.aggregate?.ref;
      return agg ? scope.child({ owner: agg }) : scope;
    }
    // A save-time precondition (`precondition onUpdate persisted.v == v`):
    // `persisted` is the host aggregate's row as stored.  A context-level one
    // has no owner on its first visit; each per-host re-visit binds it.
    // An `observe` body reads the row before the write as `persisted` too.
    // It also reads `command`, the invocation the write runs in.
    // A read observer has no host row: `served` is the row an answer serves,
    // and neither `this`, a bare field nor `persisted` names anything.
    if (isObserveDecl(node) && observesReads(node.events)) {
      const s = scope.child({ owner: undefined });
      s.bind(SERVED_NAME, SERVED_TY, node, "served");
      s.bind(COMMAND_NAME, COMMAND_TY, node, "command");
      return s;
    }
    if (isSavePrecondition(node) || isObserveDecl(node)) {
      const owner = scope.frame.owner;
      if (!owner || !isAggregate(owner)) return scope;
      const s = scope.child();
      s.bind(PERSISTED_NAME, Ty.record({ of: "aggregate", ref: owner }), node, "persisted");
      if (isObserveDecl(node)) s.bind(COMMAND_NAME, COMMAND_TY, node, "command");
      return s;
    }
    // A policy row rule (`allow on X as x where …`): `x` is the filtered row of
    // X, which is also the owner bare names resolve against.
    if (isPolicyReadRule(node) && node.binding) {
      const agg = this.index.find("aggregate", node.target, node);
      const s = scope.child({ owner: agg });
      s.bind(
        node.binding,
        agg ? Ty.record({ of: "aggregate", ref: agg }) : Ty.unknown("unresolved-type"),
        node,
        "row",
      );
      return s;
    }
    if (isCriterion(node) || isRetrieval(node)) {
      const target = this.resolveType(node.target, scope);
      const agg = isAuditEntryKeyword(node.target)
        ? auditEntryCandidate(node)
        : target.kind === "record" && target.shape.of === "aggregate"
          ? target.shape.ref
          : undefined;
      const s = scope.child({
        owner: agg,
        candidateAlias: isCriterion(node) ? node.alias : undefined,
      });
      this.bindParams(s, node.params);
      return s;
    }
    if (
      isAnyOperation(node) ||
      isCreate(node) ||
      isDestroy(node) ||
      isFunctionDecl(node) ||
      isDomainServiceOperation(node) ||
      isWorkflowCreateDecl(node) ||
      isCommandHandler(node) ||
      isQueryHandler(node) ||
      isPolicyDecl(node) ||
      isActionDecl(node)
    ) {
      const s = scope.child();
      this.bindParams(s, node.params);
      if (isCommandHandler(node) && !this.everySent) this.bindPatchedCommands(s, node, scope);
      return s;
    }
    if (isOnDecl(node) || isApply(node) || isProjectionOn(node)) {
      const s = scope.child();
      const ev = node.event?.ref;
      if (ev) s.bind(node.param, Ty.record({ of: "event", ref: ev }), node, "event-param");
      return s;
    }
    if (isUiNotification(node)) {
      const s = scope.child();
      const ev = node.event?.ref;
      if (ev) s.bind(node.bind, Ty.record({ of: "event", ref: ev }), node, "event-param");
      return s;
    }
    // `on <Projection>.updated(k)`: the binding is the row's key, as text.
    if (isUiReadModelUpdate(node)) {
      const s = scope.child();
      s.bind(node.bind, Ty.prim("string"), node, "param");
      return s;
    }
    if (isPage(node) || isComponent(node) || isStore(node)) {
      const s = scope.child();
      if (!isStore(node)) this.bindParams(s, node.params);
      const decls: AstNode[] = isPage(node) ? node.props : node.decls;
      // Route `:segments` bind as strings (the URL is text; every frontend reads it so).
      for (const d of decls) {
        if (d.$type !== "RouteProp") continue;
        for (const m of String((d as { value?: string }).value ?? "").matchAll(
          /:([A-Za-z_][A-Za-z0-9_]*)/g,
        )) {
          if (!s.lookup(m[1]!)) s.bind(m[1], Ty.prim("string"), d, "param");
        }
      }
      for (const d of decls) {
        if (isStateBlock(d))
          for (const f of d.fields) s.bind(f.name, this.resolveType(f.type, s), f, "state");
      }
      for (const d of decls) {
        if (isDerivedProp(d)) s.bind(d.name, this.resolveType(d.type, s), d, "derived");
      }
      // A `use` handle is typed as the read it names: `data`, the loading and
      // error flags.
      for (const d of decls) {
        if (d.$type !== "UseProp") continue;
        const use = d as UseProp;
        const read = this.synth(use.value, s);
        const rows: Ty =
          read.kind === "generic" && read.ctor === "paged"
            ? { kind: "array", element: read.arg, pagedMeta: true }
            : read;
        s.bind(
          use.name,
          Ty.record({
            of: "fields",
            name: "__QueryHandle__",
            fields: {
              data: rows,
              isLoading: Ty.prim("bool"),
              isError: Ty.prim("bool"),
              error: Ty.opt(Ty.prim("string")),
            },
          }),
          d,
          "derived",
        );
      }
      for (const d of decls) {
        if (isActionDecl(d)) {
          const p = d.params[0];
          s.bind(
            d.name,
            { kind: "action", ...(p ? { arg: this.resolveType(p.type, s) } : {}) },
            d,
            "action",
          );
        }
      }
      return s;
    }
    return scope;
  }

  private bindParams(
    s: Scope,
    params: readonly (AstNode & { name: string; type: TypeRef })[] | undefined,
  ): void {
    for (const p of params ?? []) s.bind(p.name, this.resolveType(p.type, s), p, "param");
  }

  /** Rebind each command `handler` applies as a merge patch, its unsent fields
   *  optional.  Which row a call patches is itself a typing question, and the
   *  answer changes the fields' types: a second elaborator reads the body with
   *  every field sent. */
  private bindPatchedCommands(s: Scope, handler: CommandHandler, outer: Scope): void {
    const calls = AstUtils.streamAllContents(handler)
      .filter(isLValue)
      .filter((lv) => recordPassed(lv) !== undefined)
      .toArray();
    if (calls.length === 0) return;
    const plain = new Elaborator(this.index, true);
    plain.visit(handler, outer);
    for (const p of handler.params) {
      const ty = this.resolveType(p.type, s);
      if (ty.kind !== "record" || ty.shape.of !== "payload") continue;
      const unsent = new Set<string>();
      for (const lv of calls) {
        if (recordPassed(lv) !== p.name) continue;
        const row = plain.lvalueChains.get(lv)?.at(-1);
        for (const f of patchedFields(row, String(lv.tail.at(-1)), ty.shape.ref)) unsent.add(f);
      }
      if (unsent.size > 0) s.bind(p.name, this.payloadRecord(ty.shape.ref, unsent), p, "param");
    }
  }

  // ---- types ------------------------------------------------------------

  /** The type of a sent record's answer, resolved in the record's context. */
  private sendResultTy(send: SendRhs, scope: Scope): Ty {
    const ctx = send.target.context?.ref ?? scope.frame.ctx;
    const answer = ctx ? sendAnswer(ctx, send.target.record) : undefined;
    if (!ctx || !answer) return Ty.unknown("no-rule");
    const inCtx = scope.child({ ctx });
    if (answer.kind === "declared") return this.resolveType(answer.type, inCtx);
    const ids = answer.workflow.members
      .filter(isProperty)
      .map((p) => this.resolveType(p.type, inCtx))
      .filter((t) => t.kind === "id");
    return ids.length === 1 ? ids[0]! : Ty.unknown("no-rule");
  }

  resolveType(t: TypeRef | undefined, scope: Scope | undefined): Ty {
    if (!t) return Ty.unknown("unresolved-type");
    const head = this.resolveAtom(t, scope);
    const alts = (t.alternatives ?? []) as TypeAtom[];
    if (alts.length === 0) return head;
    return Ty.union([head, ...alts.map((a) => this.resolveAtom(a, scope))]);
  }

  resolveAtom(t: TypeRef | TypeAtom, scope: Scope | undefined): Ty {
    let inner = this.resolveBase(t, scope);
    for (const ctor of t.ctors ?? []) {
      inner = { kind: "generic", ctor, arg: inner };
    }
    if (t.array) inner = Ty.array(inner);
    if (t.optional) inner = Ty.opt(inner);
    return inner;
  }

  private resolveBase(t: TypeRef | TypeAtom, scope: Scope | undefined): Ty {
    const base = t.base;
    // `AuditEntry` is the built-in record a history read answers: it types as
    // that record, so `return Orders.history(id)` checks against `AuditEntry[]`.
    if (isPrimitiveType(base))
      return base.name === AUDIT_ENTRY_TYPE
        ? AUDIT_ENTRY
        : { kind: "primitive", ...exactDecimalType<PrimitiveName>(base) };
    if (isSlotType(base)) return { kind: "slot" };
    if (isActionType(base))
      return base.arg
        ? { kind: "action", arg: this.resolveType(base.arg, scope) }
        : { kind: "action" };
    if (isIdType(base)) {
      const target = base.target?.ref;
      const name = target?.name ?? base.target?.$refText ?? "Unknown";
      if (target && (isAggregate(target) || isEntityPart(target)))
        return { kind: "id", target, name };
      const byName =
        this.index.find("aggregate", name, base) ?? this.index.find("part", name, base);
      if (!target && !byName && name === "User") {
        // `User id` — the principal's id scalar, not a domain aggregate.  An
        // aggregate named `User` wins, as it does for a linked reference.
        const idField = this.index.userBlock()?.fields.find((f) => f.name === "id");
        if (idField) return this.resolveType(idField.type, scope);
      }
      return { kind: "id", target: byName, name: byName?.name ?? name };
    }
    if (isNamedType(base)) {
      const target = base.target?.ref;
      const from: AstNode = base;
      const name = target?.name ?? base.target?.$refText;
      if (!name) return Ty.unknown("unresolved-type");
      const decl =
        target ??
        this.index.find("valueobject", name, from) ??
        this.index.find("enum", name, from) ??
        this.index.find("aggregate", name, from) ??
        this.index.find("part", name, from) ??
        this.index.find("event", name, from) ??
        this.index.find("payload", name, from) ??
        this.index.find("projection", name, from);
      if (!decl) return Ty.unknown("unresolved-type");
      if (isEnumDecl(decl)) return { kind: "enum", ref: decl, name: decl.name };
      if (isValueObject(decl)) return { kind: "valueobject", ref: decl, name: decl.name };
      if (isAggregate(decl)) return Ty.record({ of: "aggregate", ref: decl });
      if (isEntityPart(decl)) return Ty.record({ of: "part", ref: decl });
      if (isEventDecl(decl)) return Ty.record({ of: "event", ref: decl });
      if (isPayloadDecl(decl)) return this.payloadRecord(decl);
      if (isWorkflow(decl)) return Ty.record({ of: "workflow", ref: decl });
      if (isProjection(decl)) return Ty.record({ of: "projection", ref: decl });
      return Ty.unknown("unresolved-type");
    }
    return Ty.unknown("unresolved-type");
  }

  /** A payload-family record type.  Its field types are read lazily: two
   *  records may name each other. */
  private payloadRecord(decl: PayloadDecl, unsent?: ReadonlySet<string>): Ty {
    return Ty.record({
      of: "payload",
      ref: decl,
      fields: () =>
        Object.fromEntries(
          decl.fields.map((f) => {
            const type = this.resolveType(f.type, undefined);
            return [f.name, unsent?.has(f.name) ? Ty.opt(type) : type] as const;
          }),
        ),
      ...(unsent ? { unsent } : {}),
    });
  }

  private propertyType(p: Property, scope: Scope | undefined): Ty {
    return this.resolveType(p.type, scope);
  }

  // ---- synth: an expression's own type -----------------------------------

  synth(e: Expression | undefined, scope: Scope): Ty {
    if (!e) return Ty.unknown("parse-broken");
    const cached = this.types.get(e);
    if (cached) return cached;
    this.scopes.set(e, scope);
    let t = this.synthInner(e, scope);
    if (t.kind === "optional") t = this.narrowed(e, t, scope);
    this.types.set(e, t);
    return t;
  }

  private synthInner(e: Expression, scope: Scope): Ty {
    if (isStringLit(e)) return Ty.prim("string");
    if (isTemplateStr(e)) {
      for (const h of e.holes) this.synth(h.value, scope);
      return Ty.prim("string");
    }
    if (isIntLit(e)) return Ty.prim(isLongLiteral(e) ? "long" : "int");
    if (isDecLit(e)) return Ty.prim("decimal");
    if (isBoolLit(e)) return Ty.prim("bool");
    if (isNullLit(e)) return Ty.opt(Ty.never);
    if (isNowExpr(e)) return Ty.prim("datetime");
    // `label(…)` / `plural(…)` — the translated text of a model element.
    if (isModelText(e)) return Ty.prim("string");
    if (isPrimitiveConversion(e)) {
      this.synth(e.value, scope);
      return Ty.prim(e.target as PrimitiveName);
    }
    if (isThisRef(e)) return this.thisType(scope) ?? Ty.unknown("unresolved-name");
    if (isIdRef(e)) {
      const bound = scope.lookup("id");
      if (bound) return bound.ty;
      const owner = scope.frame.owner;
      if (owner && !isValueObject(owner)) return { kind: "id", target: owner, name: owner.name };
      // A page reads its route's `id` segment, as the page shell binds it.
      if (AstUtils.getContainerOfType(e, isPage)) return Ty.prim("string");
      return Ty.unknown("unresolved-name");
    }
    if (isParenExpr(e)) return this.synth(e.inner, scope);
    if (isAwaitExpr(e)) return this.synth(e.inner, scope);
    if (isUnaryExpr(e)) {
      const t = this.synth(e.operand, scope);
      return e.op === "not" ? Ty.prim("bool") : t;
    }
    if (isBinaryChain(e)) return this.synthBinary(e, scope);
    if (isTernaryExpr(e)) {
      this.synth(e.cond, scope);
      const a = this.synth(e.thenExpr, scope);
      const b = this.synth(e.elseExpr, scope);
      return join(a, b) ?? a;
    }
    if (isMatchExpr(e)) {
      let acc: Ty | undefined;
      const fold = (t: Ty) => {
        acc = acc === undefined ? t : (join(acc, t) ?? acc);
      };
      if (e.subject) this.synth(e.subject, scope);
      for (const arm of e.arms) {
        this.synth(arm.cond, scope);
        fold(this.synth(arm.value, scope));
      }
      for (const arm of e.varArms) {
        const armScope = scope.child();
        if (arm.varType)
          armScope.bind(arm.binding, this.resolveAtom(arm.varType, scope), arm, "match");
        fold(this.synth(arm.value, armScope));
      }
      if (e.elseExpr) fold(this.synth(e.elseExpr, scope));
      return acc ?? Ty.unknown("no-rule");
    }
    if (isLambda(e)) return this.synthLambda(e, scope, scope.frame.rowElem).self;
    if (isCanExpr(e)) {
      // `can o.op(args)` — the receiver and the arguments are ordinary
      // expressions in the caller's scope; the answer is a bool.  Whether
      // `o` is an aggregate with that operation, and the arguments fit its
      // parameters, is `checkCanExpr`'s (validators/can-expr.ts).
      this.synth(e.receiver, scope);
      for (const a of e.args) this.synth(a.value, scope);
      return Ty.prim("bool");
    }
    if (isExistsExpr(e)) {
      // `exists <Agg> as s where p` — `s` is one row of `<Agg>`; the enclosing
      // row stays `this`, so the frame (owner, candidate alias) is unchanged.
      // A macro-built quantifier carries an unlinked reference (its `$refText`
      // only), so the name is looked up the way a projection source is.
      const agg =
        e.aggregate?.ref ??
        (e.aggregate?.$refText ? this.index.find("aggregate", e.aggregate.$refText, e) : undefined);
      const rowScope = scope.child();
      rowScope.bind(
        e.binding,
        agg ? Ty.record({ of: "aggregate", ref: agg }) : Ty.unknown("unresolved-type"),
        e,
        "row",
      );
      if (e.where) this.synth(e.where, rowScope);
      return Ty.prim("bool");
    }
    if (isListLit(e)) {
      let acc: Ty | undefined;
      for (const el of e.elements) {
        const t = this.synth(el, scope);
        acc = acc === undefined ? t : (join(acc, t) ?? acc);
      }
      return Ty.array(acc ?? Ty.never);
    }
    if (isObjectLit(e)) {
      const fields: Record<string, Ty> = {};
      for (const f of e.fields) fields[f.name] = this.synth(f.value, scope);
      // A frame's `banner: { start: …, end: … }` is a fixed record of slots.
      if (isFrameBanner(e)) return Ty.record({ of: "fields", name: "banner", fields });
      if (isPageArg(e, Object.keys(fields)))
        return Ty.record({ of: "fields", name: "page", fields });
      return Ty.unknown("no-rule");
    }
    if (isBuilderCall(e)) return this.synthBuilder(e, scope);
    if (isWithExpr(e)) {
      // `x with { … }` has the type of `x`, whatever the changed fields hold.
      const value = this.synth(e.value, scope);
      for (const change of e.changes)
        for (const field of change.fields) this.synth(field.value, scope);
      return value;
    }
    if (isPostfixChain(e)) return this.synthChain(e, scope);
    if (isNameRef(e)) return this.synthName(e.name, scope, e);
    // RetrievalLiteral and anything newer: type the children, report the gap.
    for (const [k, v] of Object.entries(e)) {
      if (k.startsWith("$")) continue;
      if (Array.isArray(v)) for (const x of v) if (isAstNode(x)) this.visit(x, scope);
      if (isAstNode(v)) this.visit(v, scope);
    }
    return Ty.unknown("no-rule");
  }

  /** The type `this` denotes in `scope`. */
  private thisType(scope: Scope): Ty | undefined {
    const o = scope.frame.owner;
    if (!o) return undefined;
    if (isAggregate(o)) return Ty.record({ of: "aggregate", ref: o });
    if (isEntityPart(o)) return Ty.record({ of: "part", ref: o });
    if (isValueObject(o)) return { kind: "valueobject", ref: o, name: o.name };
    if (isWorkflow(o)) return Ty.record({ of: "workflow", ref: o });
    return Ty.record({ of: "projection", ref: o });
  }

  // ---- names --------------------------------------------------------------

  private synthName(name: string, scope: Scope, node: AstNode): Ty {
    const f = scope.frame;
    // The principal — unshadowable when the unit declares a claim block.
    const user = this.index.userBlock();
    if (name === "currentUser" && user) return Ty.record({ of: "principal", ref: user });
    const local = scope.lookup(name);
    const inner = local?.kind === "lambda" || local?.kind === "row";
    if (f.candidateAlias && name === f.candidateAlias && !inner)
      return this.thisType(scope) ?? Ty.unknown("unresolved-name");
    if (local) return local.ty;
    // A `test e2e` client root is typed with its `<handle>.<verb>(…)` call
    // (`e2eApiCall` / `e2eUiCall`); bare, it is no value.
    if (f.e2e && (isE2eClient(name) || this.e2eApiNamed(name, scope))) return Ty.unknown("no-rule");
    const member = f.owner ? this.ownerMember(f.owner, name, scope) : undefined;
    if (member) return member;
    // An ambient resource handle serving this context: an outer name, so a
    // lexical binding and a member of the enclosing record both shadow it, as
    // lowering resolves it (`ambientResourceKind`).
    const res = this.index.resourcesFor(f.ctx).find((r) => r.name === name);
    if (res) return Ty.record({ of: "resource", ref: res });
    // A store named as a value (`Cart.lines` heads resolve here).
    if (f.ui) {
      const store = this.storeNamed(name, node);
      if (store) return Ty.record({ of: "store", ref: store });
    }
    // A criterion / policy function named bare is a predicate; a missing
    // argument list is an arity error the validator reports, not a type hole.
    if (this.index.find("criterion", name, node) || this.index.find("policy", name, node)) {
      return Ty.prim("bool");
    }
    if (f.selectAggregates && name === "count") return Ty.prim("int");
    if ((f.ctx || f.ui || f.e2e) && !(f.ui && headsApiMember(name, node))) {
      const enums = this.index.enumsDeclaringValue(name, node);
      const e = enums[0];
      if (e)
        return {
          kind: "enum",
          ref: e,
          name: e.name,
          ...(enums.length > 1 ? { candidates: enums } : {}),
        };
    }
    if (name === "currentUser") return Ty.record({ of: "principal", ref: user });
    if (name === CURRENT_TENANT_ACCESSOR) return tenantTy(node);
    // A bare role / permission of the catalogues is its wire string.
    if (catalogueEntry(name, node) || (!isPermissionPosition(node) && this.index.hasRole(name)))
      return Ty.prim("string");
    // A declaration named in value position (`OperationForm(of: Order, …)`,
    // a chain head): it denotes the declaration, not a value.
    if (this.namesDeclaration(name, node)) return Ty.unknown("not-a-value");
    // A requirement property value (`type: UserStory`, `tags: [auth]`) names
    // a requirement type, status or tag, never a value of the model.
    if (AstUtils.getContainerOfType(node, isRequirementProp)) return Ty.unknown("not-a-value");
    // `frame: none` — the one place `none` names the absence of a frame.
    if (name === "none" && node.$container?.$type === "FrameClause") return Ty.none;
    return Ty.unknown("unresolved-name");
  }

  private namesDeclaration(name: string, node: AstNode): boolean {
    const kinds = [
      "aggregate",
      "part",
      "valueobject",
      "enum",
      "event",
      "payload",
      "workflow",
      "projection",
      "repository",
      "service",
      "port",
      "criterion",
      "retrieval",
    ] as const;
    if (kinds.some((k) => this.index.find(k, name, node))) return true;
    return (
      this.uiApiNamed(name, node) !== undefined ||
      this.componentDecl(name, node) !== undefined ||
      this.pageNamed(name, node) ||
      this.storeNamed(name, node) !== undefined
    );
  }

  /** A page of the enclosing `ui` (`navigate(Home)` names it). */
  private pageNamed(name: string, node: AstNode): boolean {
    for (let c: AstNode | undefined = node; c; c = c.$container) {
      if (isUi(c)) return c.members.some((m) => isPage(m) && m.name === name);
    }
    return false;
  }

  /** A walker-primitive named argument whose bare value is a SYMBOL, not a
   *  value: a word of the argument's closed vocabulary (`variant: primary`)
   *  is that string; `OperationForm`'s `op:` names an operation of its `of:`
   *  aggregate. */
  private symbolArg(primitive: string, arg: string, value: string): Ty | undefined {
    if (walkerPrimitiveArgValues(primitive, arg)?.includes(value)) return Ty.prim("string");
    if (primitive === "OperationForm" && arg === "op") return Ty.unknown("not-a-value");
    return undefined;
  }

  /** A bare name resolved against the enclosing owner's members (inherited
   *  through `extends` — own members shadow the base's). */
  private ownerMember(
    owner: Aggregate | EntityPart | ValueObject | Workflow | Projection,
    name: string,
    scope: Scope,
  ): Ty | undefined {
    for (const o of ownerChain(owner)) {
      for (const m of o.members as AstNode[]) {
        if ((m as { name?: string }).name !== name) continue;
        if (isProperty(m)) return this.propertyType(m, scope);
        if (isContainment(m)) {
          const part = m.partType?.ref;
          if (!part) return Ty.unknown("unresolved-type");
          const t = Ty.record({ of: "part", ref: part });
          if (m.collection) return Ty.array(t);
          return m.optional ? Ty.opt(t) : t;
        }
        if (isDerivedProp(m)) return this.resolveType(m.type, scope);
      }
    }
    return undefined;
  }

  /** A value name as the validators' env sees it (`envForNode(…).resolve`):
   *  a lexical binding in `scope` (param, let, lambda / for / match / if-let
   *  binding, event param), else a member of the enclosing record. */
  envBinding(name: string, scope: Scope): { ty: Ty; origin: AstNode } | undefined {
    const local = scope.lookup(name);
    if (local) return { ty: local.ty, origin: local.origin };
    const owner = scope.frame.owner;
    if (!owner) return undefined;
    for (const o of ownerChain(owner)) {
      for (const m of o.members as AstNode[]) {
        if ((m as { name?: string }).name !== name) continue;
        if (!isProperty(m) && !isContainment(m) && !isDerivedProp(m)) continue;
        const ty = this.ownerMember(o, name, scope);
        if (ty) return { ty, origin: m };
      }
    }
    return undefined;
  }

  /** The component a page body's `name(…)` calls: the enclosing ui's own,
   *  else a file-level one (ambient across the whole workspace). */
  private componentDecl(name: string, node: AstNode): Component | undefined {
    for (let c: AstNode | undefined = node; c; c = c.$container) {
      if (isUi(c)) {
        const own = c.members.find((m): m is Component => isComponent(m) && m.name === name);
        if (own) return own;
      }
    }
    return this.index.find("component", name, node);
  }

  private storeNamed(name: string, node: AstNode): import("../generated/ast.js").Store | undefined {
    for (let c: AstNode | undefined = node; c; c = c.$container) {
      if (isUi(c)) return c.members.find((m) => isStore(m) && m.name === name) as never;
    }
    return undefined;
  }

  // ---- operators ------------------------------------------------------------

  /** A binary chain, folded left to right (`a + b + c` is `(a + b) + c`).
   *  Each fold step is ELABORATED before it is typed — the D6 expected-type
   *  facts a parent supplies to an operand:
   *    - a bare numeric literal beside a `money` / `long` / `decimal` operand
   *      promotes to that type (money only under `+ - ` and comparisons —
   *      money is not closed under scaling);
   *    - an enum value named bare beside an enum operand retargets to that
   *      enum when several enums declare the name.
   *  The elaborated operand types and each step's result are recorded in
   *  `folds`, which is what lowering stamps on its `binary` nodes and what
   *  the operand validator checks. */
  private synthBinary(e: BinaryChain, scope: Scope): Ty {
    const head = this.synth(e.head, scope);
    const rest = e.rest.map((r) => this.synth(r, scope));
    const folds: Fold[] = [];
    let acc = head;
    let leftNode: Expression | undefined = e.head;
    for (let i = 0; i < e.ops.length; i++) {
      const op = e.ops[i]!;
      const rhsNode = e.rest[i];
      if (!rhsNode) break; // a parse-broken chain: an operator with no operand
      let lt = acc;
      let rt = rest[i] ?? Ty.unknown("parse-broken");
      if (op === "??") {
        const result = join(lt.kind === "optional" ? lt.inner : lt, rt) ?? rt;
        folds.push({ op, left: lt, right: rt, result });
        acc = result;
        leftNode = undefined;
        continue;
      }
      const lAnchor = promotionAnchor(lt, op);
      const rAnchor = promotionAnchor(rt, op);
      if (lAnchor && canPromoteLiteral(rhsNode, lAnchor)) {
        rt = Ty.prim(lAnchor);
        this.elaborated.set(rhsNode, rt);
      }
      const item = op === "+" && lt.kind === "array" ? promotionAnchor(lt.element, op) : undefined;
      if (item && canPromoteLiteral(rhsNode, item)) {
        rt = Ty.prim(item);
        this.elaborated.set(rhsNode, rt);
      } else if (op === "+" && lt.kind === "array") {
        rt = this.retargetEnum(rhsNode, rt, lt.element);
      }
      if (rAnchor && leftNode && canPromoteLiteral(leftNode, rAnchor)) {
        lt = Ty.prim(rAnchor);
        this.elaborated.set(leftNode, lt);
      }
      if (COMPARISON_OPS.has(op)) {
        const r = this.retargetEnum(rhsNode, rt, lt);
        const l = leftNode ? this.retargetEnum(leftNode, lt, rt) : lt;
        rt = r;
        lt = l;
      }
      if (op === "+" && scope.frame.textConcat && (isPrim(lt, "string") || isPrim(rt, "string"))) {
        // A toast message: the consumer renders each part as text.
        folds.push({ op, left: lt, right: rt, result: Ty.prim("string"), textConcat: true });
        acc = Ty.prim("string");
        leftNode = undefined;
        continue;
      }
      const result = BOOL_OPS.has(op) ? Ty.prim("bool") : arithmetic(lt, rt, op);
      folds.push({ op, left: lt, right: rt, result });
      acc = result;
      leftNode = undefined;
    }
    this.folds.set(e, folds);
    return acc;
  }

  /** `t` (the type of `node`) retargeted against an expected enum: a bare
   *  enum value several enums declare resolves to the one the other operand
   *  has, when that enum declares it. Recorded as the node's elaborated type. */
  private retargetEnum(node: Expression, t: Ty, expected: Ty): Ty {
    if (t.kind !== "enum" || expected.kind !== "enum" || expected.candidates) return t;
    if (t.name === expected.name && !t.candidates) return t;
    const bare = node && isParenExpr(node) ? node.inner : node;
    if (!bare || !isNameRef(bare)) return t;
    if (!expected.ref?.values.some((v) => v.name === bare.name)) return t;
    this.elaborated.set(node, expected);
    return expected;
  }

  // ---- builders -------------------------------------------------------------

  private synthBuilder(e: BuilderCall, scope: Scope): Ty {
    const name = e.type;
    // In a ui, `Card { … }` is the element unless it stands where only a record can.
    const [record] = scope.frame.ui ? contextRecords(e, this.index) : [];
    const isPrimitive =
      isWalkerPrimitive(name) &&
      !record &&
      !(this.index.find("valueobject", name, e) && !scope.frame.ui);
    if (isPrimitive) this.synthPrimitiveArgs(name, e.entries, scope, e);
    else {
      // A user component's lambda prop takes the parameter its declared
      // `action(T)` gives it.
      const comp = scope.frame.ui ? this.componentDecl(name, e) : undefined;
      for (const entry of e.entries) {
        const p = entry.name ? comp?.params.find((x) => x.name === entry.name) : undefined;
        const want = p ? this.resolveType(p.type, scope) : undefined;
        const action = want?.kind === "optional" ? want.inner : want;
        if (isLambda(entry.value) && action?.kind === "action" && action.arg)
          this.synthLambda(entry.value, scope, action.arg);
        else this.synth(entry.value, scope);
      }
    }
    if (scope.frame.ui && isPrimitive) return { kind: "slot" };
    const vo = this.index.find("valueobject", name, e);
    if (vo) return { kind: "valueobject", ref: vo, name };
    const agg = this.index.find("aggregate", name, e);
    if (agg) return Ty.record({ of: "aggregate", ref: agg });
    const part = this.index.find("part", name, e);
    if (part) return Ty.record({ of: "part", ref: part });
    const ev = this.index.find("event", name, e);
    if (ev) return Ty.record({ of: "event", ref: ev });
    const pl = this.index.find("payload", name, e);
    if (pl) return this.payloadRecord(pl);
    // A walker primitive or a user component builds a ui element.
    if (isWalkerPrimitive(name) || scope.frame.ui) return { kind: "slot" };
    return Ty.unknown("unresolved-name");
  }

  /** A walker primitive's arguments (builder `{ … }` or call `( … )` form). A
   *  row-shaped primitive binds its collection argument's element for every
   *  context-less lambda in its body; `QueryView`'s `data:` lambda binds the
   *  read result its `of:` names. */
  private synthPrimitiveArgs(
    name: string,
    entries: readonly { name?: string; value: Expression }[],
    scope: Scope,
    at: AstNode,
  ): void {
    let body = scope;
    const rowArg = ROW_SOURCE_ARG[name];
    if (rowArg) {
      const source =
        entries.find((x) => x.name === rowArg) ??
        entries.find((x) => !x.name && !isLambda(x.value));
      const el = source ? elementOf(this.synth(source.value, scope)) : undefined;
      if (el) body = scope.child({ rowElem: el });
    }
    // `Chart { of: <read>, x: r => …, y: r => … }` — the accessors bind one ROW of
    // the read the chart plots.
    if (name === "Chart") {
      const read = this.queryResultType(entries, scope);
      const el = read ? elementOf(read) : undefined;
      if (el) body = scope.child({ rowElem: el });
    }
    let queryResult = name === "QueryView" ? this.queryResultType(entries, scope) : undefined;
    // `paged: true` — the read answers one page: the `data:` lambda binds the
    // `Paged<T>` envelope (`rows.items`, `rows.totalPages`), not the list.
    const paged = entries.find((x) => x.name === "paged")?.value;
    if (queryResult?.kind === "array" && paged && isBoolLit(paged) && paged.value === "true") {
      queryResult = { kind: "generic", ctor: "paged", arg: queryResult.element };
    }
    // `single: true` — the read answers ONE record: `data:` binds the row.
    const single = entries.find((x) => x.name === "single")?.value;
    if (queryResult?.kind === "array" && single && isBoolLit(single) && single.value === "true") {
      queryResult = queryResult.element;
    }
    void at;
    for (const entry of entries) {
      const symbol =
        entry.name && isNameRef(entry.value)
          ? this.symbolArg(name, entry.name, entry.value.name)
          : undefined;
      if (symbol) {
        this.types.set(entry.value, symbol);
        continue;
      }
      // A click handler is an action; the DSL does not model the click event,
      // so the lambda's own parameter (if written) stays untyped.
      if (entry.name === "onClick" && isLambda(entry.value)) {
        this.synthLambda(entry.value, body, undefined);
        this.types.set(entry.value, { kind: "action" });
        continue;
      }
      if (queryResult && entry.name === "data" && isLambda(entry.value))
        this.synthLambda(entry.value, body, queryResult);
      else if (name === "OperationForm" && entry.name === "onResult" && isLambda(entry.value))
        this.synthLambda(entry.value, body, this.operationFormResultType(entries, scope));
      else this.synth(entry.value, body);
    }
  }

  /** What `OperationForm { <Api>.<operation>, onResult: r => … }` binds `r` to: the operation's
   *  declared result, an `or`-union a `match` discriminates by variant. */
  private operationFormResultType(
    entries: readonly { name?: string; value: Expression }[],
    scope: Scope,
  ): Ty | undefined {
    const operand = entries.find((x) => !x.name && !isLambda(x.value))?.value;
    return operand && isPostfixChain(operand) ? this.uiOperation(operand, scope) : undefined;
  }

  /** The record / list a `QueryView { of: <handle>.<Agg>.<verb>(…) }` reads. */
  private queryResultType(
    entries: readonly { name?: string; value: Expression }[],
    scope: Scope,
  ): Ty | undefined {
    const of = entries.find((x) => x.name === "of")?.value;
    // `of:` is a read path, or a bare projection name (a ui with no `api`).
    if (!of || !(isPostfixChain(of) || isNameRef(of))) return undefined;
    const synthesised = this.synth(of, scope);
    // `<Api>.<operationId>(…)`: the operation's own response, a paged list
    // read as its rows with the page metadata kept.
    if (isPostfixChain(of) && this.uiOperation(of, scope) !== undefined) {
      if (synthesised.kind === "generic" && synthesised.ctor === "paged")
        return { kind: "array", element: synthesised.arg, pagedMeta: true };
      return synthesised.kind === "unknown" ? undefined : synthesised;
    }
    const t = this.apiReadType(of, scope);
    return t?.kind === "optional" ? t.inner : t;
  }

  /** The `api` declaration `name`, when the node sits in a `ui` page or
   *  component: the receiver of an operation call (`SalesApi.shipOrder(…)`). */
  private uiApiNamed(name: string, node: AstNode): Api | undefined {
    if (!AstUtils.getContainerOfType(node, isUi)) return undefined;
    return this.index.apis.find((a) => a.name === name);
  }

  /** The response of the operation `<Api>.<operation>` names, called or as a
   *  form's operand, or undefined when `e` names none.  Asked ahead of
   *  the read path through the same name (`SalesApi.Order.all`). */
  private uiOperation(e: PostfixChain, scope: Scope): Ty | undefined {
    const first = e.suffixes[0];
    if (!isNameRef(e.head) || !first || !isMemberSuffix(first)) return undefined;
    const api = this.uiApiNamed(e.head.name, e);
    if (!api) return undefined;
    const opId = String(first.member);
    // A page awaits what the route answers: a create, the new record's id.
    for (const ctx of this.apiContexts(api))
      for (const m of ctx.members) {
        if (isAggregate(m) && opId === camelId(opCreate(m.name, restCreateOpName(m))))
          return { kind: "id", target: m, name: m.name };
        if (isCommandHandler(m) && opId === camelId(opHandler(m.name)))
          return m.returnType ? this.resolveType(m.returnType, scope) : Ty.never;
      }
    // A workflow's named start is a write like a command; its own start is the
    // `WorkflowForm`'s.
    const start = this.index.routedOperation(api, opId);
    if (start?.own && start.decl.name)
      return start.decl.returnType ? this.resolveType(start.decl.returnType, scope) : Ty.never;
    return this.apiOperationType(api, opId, scope);
  }

  /** Whether the segment after an api's name is a declaration a page reads
   *  through it (`SalesApi.Order`, `SalesApi.workflows`) and not an operation. */
  private namesReadModel(ms: MemberSuffix, node: AstNode): boolean {
    const member = String(ms.member);
    if (ms.call) return false;
    return (
      member === "workflows" ||
      (["aggregate", "projection", "workflow"] as const).some(
        (k) => this.index.find(k, member, node) !== undefined,
      )
    );
  }

  /** The value a ui-side read `<handle>.<Agg>.<verb>(…)` (or
   *  `<handle>.<Projection>`) yields — the aggregate is the LAST suffix naming
   *  one, the verb the suffix after it. */
  private apiReadType(of: PostfixChain | NameRef, scope: Scope, upTo?: number): Ty | undefined {
    // The path segments: the head name, then each member suffix.
    if (isNameRef(of)) return this.apiReadSegments([of.name], of, scope);
    const segs: string[] = [isNameRef(of.head) ? of.head.name : ""];
    for (const s of of.suffixes.slice(0, upTo)) if (isMemberSuffix(s)) segs.push(String(s.member));
    return this.apiReadSegments(segs, of, scope);
  }

  private apiReadSegments(segs: string[], of: AstNode, scope: Scope): Ty | undefined {
    for (let i = segs.length - 1; i >= 0; i--) {
      const m = segs[i]!;
      if (!m) continue;
      const verb = segs[i + 1];
      const agg = this.index.find("aggregate", m, of);
      if (agg) {
        const row = Ty.record({ of: "aggregate", ref: agg });
        // The implicit `all` is paged by default (M-T2.6): admit the page
        // metadata the walker re-roots onto an auto-paged binding.
        if (verb === "all") return { kind: "array", element: row, pagedMeta: true };
        if (verb === undefined || verb === "findAll") return Ty.array(row);
        if (verb === "byId") return row;
        // An operation invoked through the handle (`match await
        // Sales.Order.placeOrder()`) answers its declared return type — the
        // `or`-union a variant match discriminates; a void one, nothing.
        for (const o of ownerChain(agg)) {
          const op = (o.members as AstNode[]).find(
            (x): x is Operation => isOperation(x) && x.name === verb,
          );
          if (op) return op.returnType ? this.resolveType(op.returnType, scope) : Ty.never;
        }
        if (verb === "create") return row;
        return Ty.array(row);
      }
      const proj = this.index.find("projection", m, of);
      if (proj) {
        if (i !== segs.length - 1) return undefined;
        const shape = astProjectionReadShape(proj);
        if (!shape) return undefined;
        // A shorthand read (no declared fields, no `select`, no `group by`)
        // answers the filtered SOURCE rows in the source aggregate's shape.
        const src = shorthandSource(proj);
        const row = src
          ? Ty.record({ of: "aggregate", ref: src })
          : Ty.record({ of: "projection", ref: proj });
        return shape === "many" ? Ty.array(row) : row;
      }
      const wf = this.index.find("workflow", m, of);
      if (wf && verb === "instances") {
        const row = Ty.record({ of: "workflow", ref: wf });
        const op = segs[i + 2];
        return op === "byId" ? row : Ty.array(row);
      }
    }
    return undefined;
  }

  /** The api a `test e2e` body calls by name (`SalesApi.shipOrder(…)`). */
  private e2eApiNamed(name: string, scope: Scope): Api | undefined {
    return scope.frame.e2e && !scope.lookup(name)
      ? this.index.apis.find((a) => a.name === name)
      : undefined;
  }

  /** What `<Api>.<operation>(…)` hands a `test e2e` body: the value the backend
   *  SENDS (`wireOf`).  A handler's `X id` arrives as the `{ id }` envelope, an
   *  `or`-union tagged, any other result as its JSON; no declared result
   *  answers 204 with no body. */
  private e2eApiCall(api: Api, operation: string, scope: Scope): Ty | undefined {
    const op = this.index.routedOperation(api, operation);
    if (op) {
      if (!op.decl.returnType) return Ty.never;
      const t = this.pageOfWholeList(op.decl, this.resolveType(op.decl.returnType, scope));
      return t.kind === "id" && !op.own && isAggregate(t.target)
        ? Ty.record({ of: "created", ref: t.target })
        : this.e2eResult(this.responseRow(t));
    }
    return undefined;
  }

  /** Where a frozen target serves or shows the context, `has handlers` answers
   *  an instance, projection or history read as the whole list; the test client
   *  hands it over as the page a live target answers (`rowsOnly`,
   *  `ir/plan/e2e-calls.ts`).  So is the list of a subtype with a table of its
   *  own; any other aggregate's list stays what it is. */
  private pageOfWholeList(decl: AstNode, t: Ty): Ty {
    if (t.kind !== "array" || originOf(decl)?.macroName !== "handlers") return t;
    const row = this.responseRow(t.element);
    const agg = row.kind === "record" && row.shape.of === "aggregate" ? row.shape.ref : undefined;
    return agg && !(relationalRows(agg) && ownTableSubtype(agg))
      ? t
      : { kind: "generic", ctor: "paged", arg: t.element };
  }

  /** `<Agg>Response` as the aggregate it reads: the record leaves the row's
   *  `id` out.  So does each row of a page or a list of them. */
  private responseRow(t: Ty): Ty {
    if (t.kind === "generic") return { ...t, arg: this.responseRow(t.arg) };
    if (t.kind === "array") return Ty.array(this.responseRow(t.element));
    if (t.kind === "union") return { ...t, variants: t.variants.map((v) => this.responseRow(v)) };
    if (t.kind !== "record" || t.shape.of !== "payload") return t;
    const { ref } = t.shape;
    const agg = ref.name.endsWith("Response")
      ? this.index.find("aggregate", ref.name.slice(0, -"Response".length), ref)
      : undefined;
    return agg ? Ty.record({ of: "aggregate", ref: agg }) : t;
  }

  /** The value `<Api>.<operation>(<name>: …)` sends, when the operation
   *  declares it: a handler parameter, or a field of its request record. */
  private e2eApiArgType(api: Api, operation: string, name: string, scope: Scope): Ty | undefined {
    const op = this.index.routedOperation(api, operation);
    for (const p of op?.decl.params ?? []) {
      const t = this.resolveType(p.type, scope);
      if (t.kind === "record" && t.shape.of === "payload") {
        const f = t.shape.ref.fields.find((x) => x.name === name);
        if (f) return wireOf(this.resolveType(f.type, scope));
      }
      if (p.name === name) return wireOf(t);
    }
    return undefined;
  }

  private typeE2eApiArgs(
    api: Api,
    operation: string,
    args: readonly { name?: string; value: Expression }[],
    scope: Scope,
  ): void {
    for (const a of args) {
      const want = a.name ? this.e2eApiArgType(api, operation, a.name, scope) : undefined;
      if (want) this.synthAgainst(a.value, scope, want);
    }
  }

  /** A `test e2e` `ui.<handle>.<verb>(…)` call: what the Playwright page
   *  objects hand back (`ui-e2e-render.ts`).  `create` fills and submits the
   *  aggregate's create form and `getById` navigates to a detail page; both
   *  answer the record, its fields read as its JSON.  A public operation and
   *  `ui.workflows.<wf>(…)` drive a form and answer nothing. */
  private e2eUiCall(handle: string, verb: string, scope: Scope): Ty | undefined {
    if (handle === UI_WORKFLOWS_HANDLE)
      return this.index.e2eHandle(verb, scope.frame.hosted).workflow && Ty.never;
    const target = this.index.e2eHandle(handle, scope.frame.hosted).aggregate;
    if (!target) return undefined;
    // A create local is the record it made: a field read on it navigates to
    // that record's detail page first (`ui-e2e-render.ts`).
    if (verb === "create" || verb === "getById")
      return wireOf(Ty.record({ of: "aggregate", ref: target }));
    return publicOperation(target, verb) ? Ty.never : undefined;
  }

  /** A declared result as the client receives it: an `or`-union tagged, any
   *  other value as its JSON. */
  private e2eResult(t: Ty): Ty {
    return t.kind === "union" ? Ty.record({ of: "tagged", ref: t }) : wireOf(t);
  }

  /** Type the record an e2e `ui.<handle>.<verb>(…)` call fills a form with:
   *  the canonical `create`, a public operation's parameters after the row, a
   *  workflow's `create`. */
  private typeE2eUiArgs(
    handle: string,
    verb: string,
    args: readonly { name?: string; value: Expression }[],
    scope: Scope,
  ): void {
    const agg = this.index.e2eHandle(handle, scope.frame.hosted).aggregate;
    let form: Create | Operation | WorkflowCreateDecl | undefined;
    let at = 0;
    if (handle === UI_WORKFLOWS_HANDLE) {
      form = this.index
        .e2eHandle(verb, scope.frame.hosted)
        .workflow?.members.find(isWorkflowCreateDecl);
    } else if (agg && verb === "create") {
      form = restCreate(agg);
    } else if (agg) {
      form = publicOperation(agg, verb);
      at = 1;
    }
    const arg = args[at];
    if (form && arg) this.synthAgainst(arg.value, scope, Ty.record({ of: "request", ref: form }));
  }

  /** Elaborate `e` where the client sends a value of `expected`: a record
   *  literal IS that record, its fields typed against the record's own; a list
   *  literal's elements against the element. */
  private synthAgainst(e: Expression, scope: Scope, expected: Ty): void {
    const want = expected.kind === "optional" ? expected.inner : expected;
    if (isObjectLit(e) && (want.kind === "record" || (want.kind === "valueobject" && want.ref))) {
      for (const f of e.fields) {
        const ft = this.e2eField(want, String(f.name), scope);
        if (ft) this.synthAgainst(f.value, scope, ft);
        else this.synth(f.value, scope);
      }
      this.scopes.set(e, scope);
      this.types.set(e, want);
      return;
    }
    if (isListLit(e) && want.kind === "array") {
      for (const el of e.elements) this.synthAgainst(el, scope, want.element);
    }
    this.synth(e, scope);
  }

  /** The type of field `name` of a request body, a wire record, or — written
   *  as a record literal where one is expected — a value object. */
  private e2eField(t: Ty, name: string, scope: Scope): Ty | undefined {
    if (t.kind === "valueobject") {
      const p = t.ref?.members.find((m): m is Property => isProperty(m) && m.name === name);
      return p ? this.resolveType(p.type, scope) : undefined;
    }
    if (t.kind !== "record") return undefined;
    const shape = t.shape;
    if (shape.of === "fields") return shape.fields[name];
    if (shape.of === "request") {
      const p = shape.ref.params.find((x) => x.name === name);
      return p ? wireOf(this.resolveType(p.type, scope)) : undefined;
    }
    if (shape.of !== "wire") return undefined;
    const base = shape.ref;
    if (base.kind === "record" && base.shape.of === "payload") {
      const f = base.shape.ref.fields.find((x) => x.name === name);
      return f && wireOf(this.resolveType(f.type, scope));
    }
    const owner =
      base.kind === "valueobject"
        ? base.ref
        : base.kind === "record" && (base.shape.of === "aggregate" || base.shape.of === "part")
          ? base.shape.ref
          : undefined;
    if (!owner) return undefined;
    const chain = isAggregate(owner) ? ownerChain(owner) : [owner];
    for (const o of chain) {
      for (const m of o.members as AstNode[]) {
        if (isProperty(m) && m.name === name) return wireOf(this.resolveType(m.type, scope));
      }
    }
    return undefined;
  }

  /** The contexts an api serves: `has routes(of: S)` names one
   *  subdomain; an api with only hand-written `route`s serves the
   *  subdomain of each route's target context (the AST twin of `apiSubdomains`). */
  private apiContexts(api: Api): readonly BoundedContext[] {
    const from = apiCoveredSubdomain(api);
    if (from) return from.contexts;
    const out: BoundedContext[] = [];
    for (const r of api.routes) {
      const name = r.sends?.context?.$refText;
      const host = this.index.contexts.find((c) => c.name === name)?.$container;
      for (const c of isSubdomain(host) ? host.contexts : []) if (!out.includes(c)) out.push(c);
    }
    return out;
  }

  /** The response of the operation `opId` an api exposes — the operation set
   *  `deriveAggregateOperations` lifts (create / getById / destroy / finds /
   *  public operations and their `can<Op>` gate probes / the `all` list),
   *  named by the shared operationId tokens. */
  private apiOperationType(api: Api, opId: string, scope: Scope): Ty | undefined {
    for (const ctx of this.apiContexts(api)) {
      for (const agg of ctx.members) {
        if (!isAggregate(agg) || agg.isAbstract) continue;
        const row = Ty.record({ of: "aggregate", ref: agg });
        if (
          opId === camelId(opCreate(agg.name, restCreateOpName(agg))) ||
          opId === camelId(opGetById(agg.name))
        )
          return row;
        if (opId === camelId(opDestroy(agg.name))) return Ty.never;
        if (opId === this.index.listCall(agg.name)) {
          return implicitAllPaged(agg, this.index)
            ? { kind: "generic", ctor: "paged", arg: row }
            : Ty.array(row);
        }
        for (const o of ownerChain(agg)) {
          for (const m of o.members as AstNode[]) {
            if (!isOperation(m)) continue;
            if (callsOperation(opId, m, agg))
              return m.returnType ? this.resolveType(m.returnType, scope) : Ty.never;
            if (callsProbe(opId, m, agg)) return Ty.prim("bool");
          }
        }
      }

      // A handler the api routes (`SalesApi.getOrderHistory(id: id)`): its declared return type.
      for (const h of ctx.members) {
        if (isQueryHandler(h) && h.returnType && opId === camelId(opHandler(h.name)))
          return this.resolveType(h.returnType, scope);
      }
    }
    return undefined;
  }

  /** `navigate(Page, { … })`: the record is the state the target page
   *  receives, one entry per param it declares (an undeclared key keeps its
   *  own value's type). */
  private typeNavigationState(args: readonly CallArg[], scope: Scope, node: AstNode): void {
    const state = args[1]?.value;
    if (!state || !isObjectLit(state)) return;
    const target = args[0]?.value;
    const pageName = target && isNameRef(target) ? target.name : undefined;
    const ui = AstUtils.getContainerOfType(node, isUi);
    const page =
      pageName && ui
        ? AstUtils.streamAllContents(ui).find((n): n is Page => isPage(n) && n.name === pageName)
        : undefined;
    const fields: Record<string, Ty> = {};
    for (const f of state.fields) {
      const p = page?.params.find((x) => x.name === f.name);
      fields[String(f.name)] = p ? this.resolveType(p.type, scope) : this.synth(f.value, scope);
    }
    const name = `${pageName ?? "Page"}State`;
    this.synthAgainst(state, scope, Ty.record({ of: "fields", name, fields }));
  }

  /** Does the operation `opId` of an api act on one row, named by its first
   *  argument (`getOrderById(id)`, `destroyOrder(id)`, `shipOrder(id, …)`)? */
  apiRowOperation(api: Api, opId: string): boolean {
    return this.apiContexts(api).some((ctx) =>
      ctx.members.some(
        (agg) =>
          isAggregate(agg) &&
          !agg.isAbstract &&
          (opId === camelId(opGetById(agg.name)) ||
            opId === camelId(opDestroy(agg.name)) ||
            ownerChain(agg).some((o) =>
              (o.members as AstNode[]).some((m) => isOperation(m) && callsOperation(opId, m, agg)),
            )),
      ),
    );
  }

  /** The declaration whose params argument `index` of the api operation
   *  `opId` sends: an aggregate's canonical `create` (argument 0), a public
   *  operation (argument 1, after the id). */
  private apiOperationRequest(
    api: Api,
    opId: string,
    index: number,
  ): Create | Operation | undefined {
    for (const ctx of this.apiContexts(api)) {
      for (const agg of ctx.members) {
        if (!isAggregate(agg) || agg.isAbstract) continue;
        if (opId === camelId(opCreate(agg.name, restCreateOpName(agg))))
          return index === 0 ? restCreate(agg) : undefined;
        for (const o of ownerChain(agg)) {
          for (const m of o.members as AstNode[]) {
            if (isOperation(m) && callsOperation(opId, m, agg)) return index === 1 ? m : undefined;
          }
        }
      }
    }
    return undefined;
  }

  // ---- lambdas --------------------------------------------------------------

  /** Elaborate a lambda whose parameter has type `param` (undefined when the
   *  context gives none). Returns the lambda's own type and its body's type. */
  private synthLambda(e: Lambda, scope: Scope, param: Ty | undefined): { self: Ty; body?: Ty } {
    const inner = scope.child();
    inner.bind(e.param, param ?? Ty.unknown("contextual-lambda"), e, "lambda");
    let body: Ty | undefined;
    if (e.body) body = this.synth(e.body, inner);
    else this.visitBlock(e.stmts, inner.child());
    const self: Ty = param ? { kind: "action", arg: param } : Ty.unknown("contextual-lambda");
    this.scopes.set(e, scope);
    this.types.set(e, self);
    return { self, body };
  }

  /** Elaborate call args; a lambda arg gets `lambdaParam` as its parameter type. */
  private synthArgs(args: readonly CallArg[], scope: Scope, lambdaParam?: Ty): (Ty | undefined)[] {
    return args.map((a) => {
      if (isLambda(a.value)) return this.synthLambda(a.value, scope, lambdaParam).body;
      return this.synth(a.value, scope);
    });
  }

  // ---- postfix chains ---------------------------------------------------------

  private synthChain(e: PostfixChain, scope: Scope): Ty {
    // A typed page link (`Home()`, `Reports.Revenue(id: x)`): its arguments are
    // typed in place and the link itself is the page's route, a string.
    if (scope.frame.ui && resolvePageLink(e)) {
      const call = e.suffixes[e.suffixes.length - 1];
      const args = call && (isCallSuffix(call) || isMemberSuffix(call)) ? call.args : [];
      for (const a of args) this.synth(a.value, scope);
      // The head names a page (or area), not a value.
      if (isNameRef(e.head)) this.types.set(e.head, Ty.unknown("not-a-value"));
      return Ty.prim("string");
    }
    const first = e.suffixes[0];
    const headName = isNameRef(e.head) ? e.head.name : undefined;
    let cur: Ty | undefined;
    let start = 0;
    if (headName !== undefined && first) {
      const head = this.chainHead(e, headName, first, scope);
      cur = head?.t;
      if (head) {
        if (isNameRef(e.head) && !this.types.has(e.head)) {
          // The head NAME of a call / repository / service / store chain is not
          // a value of its own; record what it names for the LSP.
          this.types.set(e.head, this.headNameType(headName, scope, e.head));
        }
        start = head.consumed;
        // A multi-segment read (`Sales.Order.byId(id)`): its path segments
        // name declarations, not values; only the last one carries the result.
        if (start > 1) this.types.set(first, Ty.unknown("not-a-value"));
        this.types.set(e.suffixes[start - 1]!, head.t);
      }
    }
    if (!cur) cur = this.synth(e.head, scope);
    for (let i = start; i < e.suffixes.length; i++) {
      const s = e.suffixes[i]!;
      cur = this.afterSuffix(cur, s, scope);
      // The last suffix keeps its declared type: the whole chain is narrowed by
      // `synth`, and a member's own type is what an emitter reads to decide
      // whether its target can narrow the read itself.
      if (cur.kind === "optional" && i < e.suffixes.length - 1)
        cur = this.narrowedPrefix(e, i, cur, scope);
      this.types.set(s, cur);
    }
    return cur;
  }

  /** The type a head name denotes when it is NOT a value (an aggregate,
   *  repository, service or store name before `.`). */
  private headNameType(name: string, scope: Scope, node: AstNode): Ty {
    const t = this.synthName(name, scope, node);
    return t.kind === "unknown" ? Ty.unknown("not-a-value") : t;
  }

  /** The head-name + first-suffix forms that are not "a value, then a member":
   *  free calls, `Agg.create(…)`, repository reads, domain-service calls,
   *  `permissions.x`, store fields. Undefined when the chain is ordinary. */
  private chainHead(
    e: PostfixChain,
    name: string,
    first: PostfixSuffix,
    scope: Scope,
  ): { t: Ty; consumed: number } | undefined {
    const t = this.chainHeadType(e, name, first, scope);
    if (t === undefined) return undefined;
    return { t: t.t, consumed: t.consumed };
  }

  private chainHeadType(
    e: PostfixChain,
    name: string,
    first: PostfixSuffix,
    scope: Scope,
  ): { t: Ty; consumed: number } | undefined {
    const node = e.head;
    // A value of that name in scope wins over every declaration-name form.
    const shadowed = scope.lookup(name) !== undefined;
    if (isCallSuffix(first)) {
      const args = first.args;
      // `Cheap(5).all()` / `Cheap(5).get()` — a parameterised projection's rows in a body, its
      // arguments typed against its declared parameters.
      const read = e.suffixes[1];
      if (
        !shadowed &&
        !scope.frame.ui &&
        !scope.frame.e2e &&
        read &&
        isMemberSuffix(read) &&
        read.call &&
        (read.member === "all" || read.member === "get") &&
        read.args.length === 0
      ) {
        const proj = this.index.find("projection", name, node);
        if (proj && (proj.params ?? []).length > 0) {
          for (const [i, a] of args.entries()) {
            const p = proj.params[i];
            const want = p ? this.resolveType(p.type, scope) : undefined;
            if (want && want.kind !== "unknown") this.synthAgainst(a.value, scope, want);
          }
          this.synthArgs(args, scope);
          const row = Ty.record({ of: "projection", ref: proj });
          return { t: read.member === "all" ? Ty.array(row) : row, consumed: 2 };
        }
      }
      if (scope.frame.ui && name === "navigate" && !shadowed)
        this.typeNavigationState(args, scope, node);
      const t = this.freeCall(name, scope, node, args);
      if (scope.frame.ui && t.kind === "slot" && isWalkerPrimitive(name)) {
        this.synthPrimitiveArgs(name, args, scope, node);
      } else this.synthArgs(args, scope);
      return { t: t, consumed: 1 };
    }
    if (!isMemberSuffix(first) || shadowed) return undefined;
    const ms = first;
    // `Ctx.Policy(args)` across contexts: `bool`, so `loom.policy-out-of-scope`
    // is the one error the call raises (see qualified-policy.ts).
    if (ms.call && qualifiedOutOfScopePolicyCall(this.index, name, String(ms.member), node)) {
      this.synthArgs(ms.args, scope);
      return { t: Ty.prim("bool"), consumed: 1 };
    }
    // `test e2e`: `<Api>.<operation>(…)` calls the tested deployable,
    // `ui.<handle>.<verb>(…)` its Playwright page objects.
    if (scope.frame.e2e && isE2eClient(name)) {
      const call = e.suffixes[1];
      if (!ms.call && call && isMemberSuffix(call) && call.call) {
        const handle = String(ms.member);
        const verb = String(call.member);
        this.typeE2eUiArgs(handle, verb, call.args, scope);
        this.synthArgs(call.args, scope);
        return {
          t: this.e2eUiCall(handle, verb, scope) ?? Ty.unknown("unresolved-member"),
          consumed: 2,
        };
      }
    }
    const tested = ms.call ? this.e2eApiNamed(name, scope) : undefined;
    if (tested) {
      const op = String(ms.member);
      this.typeE2eApiArgs(tested, op, ms.args, scope);
      this.synthArgs(ms.args, scope);
      return {
        t: this.e2eApiCall(tested, op, scope) ?? Ty.unknown("unresolved-member"),
        consumed: 1,
      };
    }
    const readHead =
      // `SalesApi.Order.all`, the aggregate-shaped read a frozen target renders;
      // `SalesApi.listOrders(…)` and the operand `SalesApi.createOrder` name an
      // operation of the api, below.
      (this.uiApiNamed(name, node) !== undefined && this.namesReadModel(ms, node)) ||
      // It may read a context's aggregates directly too (`Ctx.Order.all`).
      (scope.frame.ui && this.index.contexts.some((c) => c.name === name)) ||
      this.index.find("aggregate", name, node) ||
      this.index.find("projection", name, node) ||
      this.index.find("workflow", name, node);
    const operation = scope.frame.ui ? this.uiOperation(e, scope) : undefined;
    if (scope.frame.ui && readHead && !operation) {
      // The read consumes its path segments, which are not member accesses on
      // a value — up to a query-handle property stacked on it (`.data`,
      // `.isLoading`), which the walker renders on the handle itself.
      const hook = e.suffixes.findIndex(
        (s, i) => i > 0 && isMemberSuffix(s) && !s.call && QUERY_HANDLE_PROPS.has(String(s.member)),
      );
      const path = hook === -1 ? e.suffixes.length : hook;
      for (const s of e.suffixes.slice(0, path))
        if (isMemberSuffix(s) && s.call) this.synthArgs(s.args, scope);
      for (const s of e.suffixes.slice(1, path)) this.types.set(s, Ty.unknown("not-a-value"));
      const read = this.apiReadType(e, scope, path) ?? Ty.unknown("no-rule");
      if (hook === -1) return { t: read, consumed: path };
      const prop = String((e.suffixes[hook] as MemberSuffix).member);
      // `.data` is the read; `.isLoading` & co. are flags; `.error` is the
      // failed read's message, absent while none failed.
      const t =
        prop === "data"
          ? read
          : prop.startsWith("is")
            ? Ty.prim("bool")
            : prop === "error"
              ? Ty.opt(Ty.prim("string"))
              : Ty.unknown("no-rule");
      return { t, consumed: hook + 1 };
    }
    // `SalesApi.shipOrder(…)` in a page: an operation of a bound api, answering
    // its response.  An operation the api does not expose stays untyped, and
    // the validator names it.
    if (operation && ms.call) {
      this.types.set(node, Ty.unknown("not-a-value"));
      this.synthArgs(ms.args, scope);
      // A read's handle properties (`.data`, `.isLoading`, `.error`) stay on
      // the read, as they do on an aggregate-shaped read.
      const prop = e.suffixes[1];
      if (isMemberSuffix(prop) && !prop.call && QUERY_HANDLE_PROPS.has(String(prop.member))) {
        const rows =
          operation.kind === "generic" && operation.ctor === "paged"
            ? ({ kind: "array", element: operation.arg, pagedMeta: true } as Ty)
            : operation;
        const name = String(prop.member);
        const t: Ty =
          name === "data"
            ? rows
            : name.startsWith("is")
              ? Ty.prim("bool")
              : name === "error"
                ? Ty.opt(Ty.prim("string"))
                : Ty.unknown("no-rule");
        return { t, consumed: 2 };
      }
      return { t: namesFormWrite(e) ? Ty.unknown("not-a-value") : operation, consumed: 1 };
    }
    // `Sales.permissions.x` — another subdomain's permission (row 373).
    if (!ms.call && ms.member === "permissions" && !scope.lookup(name)) {
      const next = e.suffixes[1];
      if (
        next &&
        isMemberSuffix(next) &&
        !next.call &&
        projectSystemMembers(node).some(
          (m) => m.$type === "Subdomain" && (m as { name?: string }).name === name,
        )
      ) {
        this.types.set(ms, Ty.unknown("not-a-value"));
        return { t: Ty.prim("string"), consumed: 2 };
      }
    }
    if (name === "permissions" && !ms.call && !scope.lookup("permissions")) {
      const perms = this.permissionsVisible(node);
      if (perms) return { t: Ty.prim("string"), consumed: 1 };
    }
    if (!ms.call) {
      const en = this.index.find("enum", name, node);
      if (en?.values.some((v) => v.name === ms.member))
        return { t: { kind: "enum", ref: en, name: en.name }, consumed: 1 };
    }
    // `Money.zero(c)`: the built-in Money of no amount in currency `c`.
    if (ms.call && isMoneyZeroCall(name, String(ms.member))) {
      const vo = this.index.find("valueobject", name, node);
      const cur = this.index.find("enum", CURRENCY, node);
      if (vo && cur) {
        const arg = ms.args[0];
        if (arg) this.synthAgainst(arg.value, scope, { kind: "enum", ref: cur, name: cur.name });
        this.synthArgs(ms.args, scope);
        return { t: { kind: "valueobject", ref: vo, name: vo.name }, consumed: 1 };
      }
    }
    const namedFactory = (() => {
      const a =
        ms.call && ms.member !== "create" ? this.index.find("aggregate", name, node) : undefined;
      return !!a && namedEventLogCreate(a, ms.member) !== undefined;
    })();
    if (ms.call && (ms.member === "create" || namedFactory)) {
      const vo = ms.member === "create" ? this.index.find("valueobject", name, node) : undefined;
      if (vo) {
        // `Vo.create({ … })` builds the value object from a record of its
        // fields; `Vo.create(f: …)` names them one by one.
        const voTy: Ty = { kind: "valueobject", ref: vo, name: vo.name };
        for (const a of ms.args) {
          if (a.name) {
            const p = vo.members.find((m): m is Property => isProperty(m) && m.name === a.name);
            if (p) this.synthAgainst(a.value, scope, this.resolveType(p.type, scope));
          } else if (ms.args.length === 1) this.synthAgainst(a.value, scope, voTy);
        }
        this.synthArgs(ms.args, scope);
        return { t: voTy, consumed: 1 };
      }
      const agg = this.index.find("aggregate", name, node);
      if (agg) {
        // Each argument fills the factory input it names (or sits at): a
        // declared create's param, else the aggregate's field.
        const params =
          ms.member === "create"
            ? (agg.members.find((m): m is Create => isCreate(m) && !m.name)?.params ?? [])
            : (declaredCreateParams(agg, ms.member) ?? []);
        const mapped = factoryArgs(agg, ms.args, ms.member);
        for (const f of mapped.kind === "fields" ? mapped.fields : []) {
          const p = params.find((x) => x.name === f.name);
          const want = p ? this.resolveType(p.type, scope) : this.ownerMember(agg, f.name, scope);
          if (want && want.kind !== "unknown" && !isLambda(f.value))
            this.synthAgainst(f.value, scope, want);
        }
        this.synthArgs(ms.args, scope);
        return { t: Ty.record({ of: "aggregate", ref: agg }), consumed: 1 };
      }
    }
    if (ms.call) {
      // A workflow's instance rows in a body (`Fulfillment.instances()` /
      // `Fulfillment.instance(key)`): the rows its instance routes serve.
      const wfNamed = this.index.find("workflow", name, node);
      if (
        wfNamed &&
        !scope.frame.ui &&
        !scope.frame.e2e &&
        (ms.member === "instances" || ms.member === "instance")
      ) {
        this.synthArgs(ms.args, scope);
        const row = Ty.record({ of: "workflow", ref: wfNamed });
        return { t: ms.member === "instances" ? Ty.array(row) : row, consumed: 1 };
      }
      // A projection's rows in a body (`OrderBoard.all()` / `OrderBoard.get(k)`):
      // the rows its read routes serve.
      const projNamed = this.index.find("projection", name, node);
      if (
        projNamed &&
        !scope.frame.ui &&
        !scope.frame.e2e &&
        (ms.member === "all" || ms.member === "get") &&
        ms.call
      ) {
        this.synthArgs(ms.args, scope);
        const row = Ty.record({ of: "projection", ref: projNamed });
        return { t: ms.member === "all" ? Ty.array(row) : row, consumed: 1 };
      }
      const repo = this.index.find("repository", name, node);
      const aggNamed = this.index.find("aggregate", name, node);
      if (repo && !aggNamed) {
        const agg = repo.aggregate?.ref;
        this.synthArgs(ms.args, scope);
        return {
          t: agg ? this.repoReadType(agg, ms) : Ty.unknown("unresolved-type"),
          consumed: 1,
        };
      }
      // A repository verb on a name that is not a repository is a read, never
      // the collection quantifier `all(pred)` / `any(pred)` an unknown
      // receiver would otherwise fall back to.  A context `test` reads by
      // aggregate name; anywhere else the name has no rows to read, and the
      // read stays unknown for `checkRepoVerbs` to report.
      const verb = String(ms.member);
      if (!scope.frame.ui && !scope.frame.e2e && repositoryVerb(verb)) {
        if (aggNamed && scope.frame.contextTest && isRepoVerbAt(verb, "integration-test")) {
          this.synthArgs(ms.args, scope);
          return { t: this.repoReadType(aggNamed, ms), consumed: 1 };
        }
        const head = this.synthName(name, scope, node);
        if (head.kind === "unknown" && head.cause === "unresolved-name") {
          this.synthArgs(ms.args, scope);
          return { t: Ty.unknown("unresolved-name"), consumed: 1 };
        }
        if (aggNamed && !scope.frame.contextTest) {
          this.synthArgs(ms.args, scope);
          return { t: Ty.unknown("not-a-value"), consumed: 1 };
        }
      }
      const svc = this.index.find("service", name, node);
      if (svc) {
        this.synthArgs(ms.args, scope);
        const op = svc.operations.find((o) => o.name === ms.member);
        if (!op) return { t: Ty.unknown("unresolved-member"), consumed: 1 };
        return {
          t: op.returnType ? this.resolveType(op.returnType, scope) : Ty.never,
          consumed: 1,
        };
      }
      // `PaymentGateway.charge(…)` — a port operation answers its declared
      // result; one with no `: T` answers nothing.
      const port = this.index.find("port", name, node);
      if (port) {
        this.synthArgs(ms.args, scope);
        const op = port.operations.find((o) => o.name === ms.member);
        if (!op) return { t: Ty.unknown("unresolved-member"), consumed: 1 };
        return {
          t: op.returnType ? this.resolveType(op.returnType, scope) : Ty.never,
          consumed: 1,
        };
      }
    }
    return undefined;
  }

  private permissionsVisible(node: AstNode): boolean {
    const declares = (n: AstNode): boolean => {
      const perms = (n as { permissions?: unknown[] }).permissions;
      return Array.isArray(perms) && perms.length > 0;
    };
    for (let c: AstNode | undefined = node; c; c = c.$container) {
      if (declares(c)) return true;
      if ((c as { $type?: string }).$type === "Module") return true;
      // A `ui` sits beside the subdomains: it gates on any subdomain's catalogue.
      if (isSystem(c)) return c.members.some(declares);
    }
    return false;
  }

  /** The value a repository read yields — ONE rule for every container, read
   *  off the declared repository contract (`util/repository-contract.ts`), the
   *  same table the IR's `repoReadResultType` reads: the verb's result shape
   *  (the row, an optional row, or a list).  A write verb yields no value. */
  private repoReadType(agg: Aggregate, ms: MemberSuffix): Ty {
    const row = Ty.record({ of: "aggregate", ref: agg });
    switch (repositoryVerb(String(ms.member))?.result) {
      case "row":
        return row;
      case "optional-row":
        return Ty.opt(row);
      case "rows":
        return Ty.array(row);
      case "audit-trail":
        return Ty.array(AUDIT_ENTRY);
      // A page of the row's stored events, each one arm of the aggregate's
      // built-in `<Aggregate>Event` union (`util/event-stream.ts`).  An
      // aggregate that keeps no event stream has no such union; the read is
      // refused there in phase ⑦ (`loom.event-stream-not-event-sourced`).
      case "event-stream": {
        const union = this.index.find("payload", eventStreamUnionName(agg.name), agg);
        return union
          ? { kind: "generic", ctor: "paged", arg: Ty.record({ of: "payload", ref: union }) }
          : Ty.unknown("unresolved-member");
      }
      case "none":
      case undefined:
        return Ty.unknown("unresolved-member");
    }
  }

  /** `name(args)` with no receiver. Shadowing order: a local function, a
   *  same-owner operation, a value-object constructor, a criterion / policy
   *  predicate, a top-level or stdlib function, a duration builtin. */
  private freeCall(name: string, scope: Scope, node: AstNode, args: readonly CallArg[] = []): Ty {
    if (scope.frame.selectAggregates && ["count", "sum", "avg", "min", "max"].includes(name)) {
      if (name === "count") return Ty.prim("int");
      const col = args[0] ? this.synth(args[0].value, scope) : Ty.unknown("no-rule");
      if (name === "avg") {
        const bare = col.kind === "optional" ? col.inner : col;
        return Ty.prim(isPrim(bare, "money") ? "money" : "decimal");
      }
      return col;
    }
    const local = scope.lookup(name);
    if (local?.kind === "action") return Ty.never;
    // A component's `action(T)` parameter, fired: like a named action, it
    // yields nothing.
    const fired = local?.ty.kind === "optional" ? local.ty.inner : local?.ty;
    if (fired?.kind === "action") return Ty.never;
    const owner = scope.frame.owner;
    if (owner) {
      for (const o of ownerChain(owner)) {
        for (const m of o.members as AstNode[]) {
          if (isFunctionDecl(m) && m.name === name) return this.resolveType(m.returnType, scope);
          if (isAnyOperation(m) && m.name === name) {
            return m.returnType ? this.resolveType(m.returnType, scope) : Ty.never;
          }
        }
      }
    }
    // A domain service's SIBLING operation (`ageFactor(age)` inside
    // `motorPremium`) — the service holds no members chain, so it is not an
    // owner above; its call types as the sibling's declared return.
    const sibling = AstUtils.getContainerOfType(node, isDomainService)?.operations.find(
      (o) => o.name === name,
    );
    if (sibling) return sibling.returnType ? this.resolveType(sibling.returnType, scope) : Ty.never;
    const vo = this.index.find("valueobject", name, node);
    if (vo) return { kind: "valueobject", ref: vo, name };
    if (this.index.find("criterion", name, node) || this.index.find("policy", name, node)) {
      return Ty.prim("bool");
    }
    const fn: FunctionDecl | undefined =
      this.index.find("function", name, node) ?? stdFunction(name);
    if (fn) return this.resolveType(fn.returnType, scope);
    // A ui's own `function … extern from "…"`.
    const uiFn = scope.frame.ui
      ? AstUtils.getContainerOfType(node, isUi)?.members.find(
          (m): m is UiFunction => isUiFunction(m) && m.name === name,
        )
      : undefined;
    if (uiFn) return this.resolveType(uiFn.returnType, scope);
    if (durationUnitOf(name)) return Ty.prim("duration");
    if (name === MATCHES_FN) return Ty.prim("bool");
    // `snapshot(row)` — the snapshot record of an aggregate row (opaque: its
    // members are the wire's, carried by the IR plan, not the typing pass);
    // `changes(a, b)` — the list of field changes between two snapshots.
    if (name === SNAPSHOT_FN && args[0]) {
      const row = this.synth(args[0].value, scope);
      if (row.kind === "record" && row.shape.of === "aggregate") {
        return Ty.record({
          of: "fields",
          name: snapshotTypeName(row.shape.ref.name),
          fields: {},
        });
      }
      return Ty.unknown("unresolved-name");
    }
    if (name === CHANGES_FN && args.length === 2) {
      for (const a of args) this.synth(a.value, scope);
      return Ty.array(AUDIT_FIELD_CHANGE);
    }
    // `typeName(row)` — the name of the row's aggregate, a string.
    if (name === TYPE_NAME_FN && args.length === 1 && args[0]) {
      const row = this.synth(args[0].value, scope);
      if (row.kind === "record" && row.shape.of === "aggregate") return Ty.prim("string");
      return Ty.unknown("unresolved-name");
    }
    // A walker primitive / user component invoked in call form builds a ui element.
    if (scope.frame.ui && (isWalkerPrimitive(name) || this.componentDecl(name, node) !== undefined))
      return { kind: "slot" };
    // The ui effects (`then: toast("…")`, `then: navigate(Home)`) yield nothing.
    if (scope.frame.ui && UI_EFFECTS.has(name)) return Ty.never;
    return Ty.unknown("unresolved-name");
  }

  /** The receiver type after one postfix suffix. */
  private afterSuffix(recv: Ty, s: PostfixSuffix, scope: Scope): Ty {
    const t = this.afterSuffixInner(recv, s, scope);
    // Every argument is typed, whether or not the member resolved.
    if (isMemberSuffix(s) && s.call) {
      for (const a of s.args) if (!this.types.has(a.value)) this.synth(a.value, scope);
    }
    // An assertion matcher (`expect(x).toBe(y)`) is a statement, not a value.
    if (t.kind === "unknown" && isMemberSuffix(s) && s.call && isIntrinsicMatcher(s.member))
      return Ty.never;
    // `.not` negates the matcher after it (`expect(x).not.toBeNull()`): it is
    // still the value under assertion.
    if (t.kind === "unknown" && isNegatedMatcherModifier(s)) return recv;
    return t;
  }

  private afterSuffixInner(recv: Ty, s: PostfixSuffix, scope: Scope): Ty {
    if (isCallSuffix(s)) {
      this.synthArgs(s.args, scope);
      return Ty.unknown("no-rule");
    }
    const ms = s as MemberSuffix;
    const name = ms.member;
    // A member resolves through ONE optional level, so the read has the type
    // it would have on the narrowed receiver; whether the unguarded read is
    // legal is `checkNullableReceivers`' judgement, made once for every member.
    const bare = recv.kind === "optional" ? recv.inner : recv;
    // A collection op over a receiver the pass could not type still has the
    // result SHAPE its signature fixes — `xs.map(…)` is a list, `xs.count` an
    // int — whatever `xs` is; the element stays unknown, with its cause.
    // (Only the CALLED form, plus bare `count`: a bare `.all` is also a read
    // verb — `C.Order.all` — not the `all(λ)` predicate.)
    if (bare.kind === "unknown" && isCollectionOp(name) && (ms.call || name === "count")) {
      if (ms.call) this.synthArgs(ms.args, scope);
      switch (collectionOp(name)?.returns) {
        case "elements":
        case "bodies":
          return Ty.array(bare);
        case "int":
          return Ty.prim("int");
        case "bool":
          return Ty.prim("bool");
        case "string":
          return Ty.prim("string");
        default:
          return bare;
      }
    }
    if (bare.kind === "array") {
      if (bare.pagedMeta && !ms.call && PAGED_META.has(name)) return Ty.prim("int");
      return this.collectionOp(bare.element, ms, scope);
    }
    if (ms.call && bare.kind !== "record" && bare.kind !== "valueobject")
      this.synthArgs(ms.args, scope);
    switch (bare.kind) {
      case "record":
        return this.recordMember(bare.shape, ms, scope);
      case "generic":
        // The e2e client reads a lineage's interior (`…lineage.computedValue`);
        // a frontend body only renders it whole.
        if (bare.ctor === "provenanced" && name === PROVENANCE_LINEAGE_FIELD && scope.frame.e2e)
          return Ty.opt(provenanceLineage(bare.arg));
        return genericMember(bare.ctor, bare.arg, name) ?? Ty.unknown("unresolved-member");
      case "valueobject": {
        if (!bare.ref) return Ty.unknown("unresolved-type");
        const t = this.memberOf(bare.ref, ms, scope);
        if (t) return t;
        // `<vo>.equals(other)` — the value-equality intrinsic every value
        // object answers when it declares no `equals` of its own (`memberOf`
        // found none above).  Call form only: a bare `.equals` stays unresolved
        // and `checkIntrinsicCalls` reports it.  Lowering turns the call into
        // the `binary ==` a `vo == other` writes, whose type is this `bool`.
        if (ms.call && isValueObjectEqualsIntrinsic(bare.ref.members, ms.member)) {
          this.synthArgs(ms.args, scope);
          return Ty.prim("bool");
        }
        return Ty.unknown("unresolved-member");
      }
      case "id": {
        if (name === "id") return bare;
        const target = bare.target;
        if (!target) return Ty.unknown("unresolved-type");
        return this.memberOf(target, ms, scope) ?? Ty.unknown("unresolved-member");
      }
      case "primitive": {
        const p = bare.name;
        const field = primitiveFieldType(p, name);
        if (field) return Ty.prim(field);
        // A frontend or e2e body holds a `File` as its `FileRef` wire record.
        const ref = p === "File" && !ms.call ? FILE_REF_MEMBERS.get(name) : undefined;
        if (ref && (scope.frame.ui || scope.frame.e2e || inFrontendDecl(ms))) return Ty.prim(ref);
        if (p === "string" && name === "matches" && ms.call) return Ty.prim("bool");
        // `s.toInt()` answers with its built-in parse operation's declared
        // `T or ParseError` (`parse-methods.ts`); unknown where no context
        // splices the parse service (`loom.parse-outside-context`).
        if (p === "string" && ms.call && parseMethod(name)) {
          const op = this.index
            .find("service", PARSE_SERVICE, ms)
            ?.operations.find((o) => o.name === name);
          return op?.returnType
            ? this.resolveType(op.returnType, scope)
            : Ty.unknown("unresolved-member");
        }
        const sig = intrinsicFor(p, name);
        if (sig) {
          const ret = intrinsicReturnType(sig, p);
          if (ret.endsWith("[]")) return Ty.array(Ty.prim(ret.slice(0, -2) as PrimitiveName));
          return Ty.prim(ret as PrimitiveName);
        }
        return Ty.unknown("unresolved-member");
      }
      default:
        return bare.kind === "unknown" ? bare : Ty.unknown("unresolved-member");
    }
  }

  /** A member of one element of an event stream (`<Aggregate>Event`,
   *  `util/event-stream.ts`): its `type` tag, the log row's `occurredAt` /
   *  `version`, or a field one of its events declares.  Undefined for any
   *  other union, or a name no arm carries. */
  private eventStreamMember(union: PayloadDecl, name: string, scope: Scope): Ty | undefined {
    if (!eventStreamUnionAggregate(union)) return undefined;
    if (name === "type") return Ty.prim("string");
    const meta = EVENT_STREAM_META_FIELDS.find((m) => m.name === name);
    if (meta) return Ty.prim(meta.type);
    const found: Ty[] = [];
    for (const v of union.variants) {
      const ev = this.resolveAtom(v, scope);
      if (ev.kind !== "record" || ev.shape.of !== "event") continue;
      const f = ev.shape.ref.fields.find((x) => x.name === name);
      if (f) found.push(this.propertyType(f, scope));
    }
    return found.length === 0 ? undefined : found.reduce((a, b) => join(a, b) ?? a);
  }

  private recordMember(shape: RecordShape, ms: MemberSuffix, scope: Scope): Ty {
    const name = ms.member;
    switch (shape.of) {
      case "aggregate":
      case "part":
      case "workflow":
        return this.memberOf(shape.ref, ms, scope) ?? Ty.unknown("unresolved-member");
      case "projection": {
        const row = shorthandSource(shape.ref) ?? shape.ref;
        return this.memberOf(row, ms, scope) ?? Ty.unknown("unresolved-member");
      }
      case "event":
      case "payload": {
        const f = shape.ref.fields.find((x) => x.name === name);
        if (f) {
          const type = this.propertyType(f, scope);
          const left = shape.of === "payload" && shape.unsent?.has(name);
          return left || maskedInPage(shape, ms) ? absentable(type) : type;
        }
        if (shape.of === "payload" && name === "id" && inFrontendDecl(ms)) {
          const entity = answeredEntity(shape.ref);
          if (entity) return { kind: "id", target: entity, name: entity.name };
        }
        return (
          (shape.of === "payload" && !ms.call && this.eventStreamMember(shape.ref, name, scope)) ||
          Ty.unknown("unresolved-member")
        );
      }
      case "principal": {
        if (name === PRINCIPAL_OPERATING_TENANT) return tenantTy(ms);
        // `currentUser.isSystem` — the built-in system-principal flag (ruling D1).
        if (name === PRINCIPAL_IS_SYSTEM) return Ty.prim("bool");
        // `currentUser.copy` in an `observe` body: the copy of the caller.
        if (name === PRINCIPAL_COPY_MEMBER && AstUtils.getContainerOfType(ms, isObserveDecl))
          return Ty.opt(Ty.prim("json"));
        // The membership role is a string whether or not `user { }` declares it.
        if (name === PRINCIPAL_ROLE && this.index.hasTenantMembership(ms)) return Ty.prim("string");
        const f = shape.ref?.fields.find((x) => x.name === name);
        return f ? this.resolveType(f.type, scope) : Ty.unknown("unresolved-member");
      }
      case "resource": {
        const kind = shape.ref.kind;
        // A bound api's typed operation (`orders.getOrderById(id)`, M-T4.8)
        // answers its declared response; the verb registry is the untyped rest.
        const api = kind === "api" ? shape.ref.use?.ref : undefined;
        if (api && isApi(api) && ms.call) {
          // Its body argument fills the request of the operation it calls.
          ms.args.forEach((a, i) => {
            const req = this.apiOperationRequest(api, name, i);
            if (req) this.synthAgainst(a.value, scope, Ty.record({ of: "request", ref: req }));
          });
        }
        this.synthArgs(ms.args, scope);
        if (api && isApi(api) && ms.call) {
          const op = this.apiOperationType(api, name, scope);
          if (op) return op;
        }
        const verb = kind ? findVerb(kind as ResourceKind, name) : undefined;
        if (!verb) return Ty.unknown("unresolved-member");
        switch (verb.result) {
          case "json":
            return Ty.prim("json");
          case "json?":
            return Ty.opt(Ty.prim("json"));
          case "string":
            return Ty.prim("string");
          case "string[]":
            return Ty.array(Ty.prim("string"));
          case "QueueStats": {
            const rec = this.index.find("payload", QUEUE_STATS_TYPE, ms);
            return rec && isPayloadDecl(rec)
              ? Ty.record({ of: "payload", ref: rec })
              : Ty.unknown("unresolved-type");
          }
          default:
            return Ty.never;
        }
      }
      case "store": {
        if (ms.call) {
          this.synthArgs(ms.args, scope);
          return Ty.never;
        }
        for (const d of shape.ref.decls) {
          if (isStateBlock(d)) {
            const f = d.fields.find((x) => x.name === name);
            if (f) return this.resolveType(f.type, scope);
          }
          // A store action named as a handler (`onClick: Basket.clear`), typed
          // like a page action of the same shape.
          if (isActionDecl(d) && d.name === name) {
            const p = d.params[0];
            return { kind: "action", ...(p ? { arg: this.resolveType(p.type, scope) } : {}) };
          }
        }
        return Ty.unknown("unresolved-member");
      }
      case "wire": {
        // A wire value carries data only: no operation is callable on it.
        if (ms.call) return Ty.unknown("unresolved-member");
        const t = this.afterSuffixInner(shape.ref, ms, scope);
        return t.kind === "unknown" ? t : wireOf(t);
      }
      case "created":
        return name === "id" && !ms.call ? Ty.prim("string") : Ty.unknown("unresolved-member");
      case "request":
        return (
          (!ms.call && this.e2eField(Ty.record(shape), name, scope)) ||
          Ty.unknown("unresolved-member")
        );
      case "fields":
        return (!ms.call && shape.fields[name]) || Ty.unknown("unresolved-member");
      case "tagged": {
        if (ms.call) return Ty.unknown("unresolved-member");
        if (name === "type") return Ty.prim("string");
        const variants = shape.ref.kind === "union" ? shape.ref.variants : [shape.ref];
        const found: Ty[] = [];
        for (const v of variants) {
          if (v.kind === "record" || v.kind === "valueobject") {
            const t = this.afterSuffixInner(v, ms, scope);
            if (t.kind !== "unknown") found.push(wireOf(t));
          } else if (name === "value" && v.kind !== "none") found.push(wireOf(v));
        }
        if (found.length === 0) return Ty.unknown("unresolved-member");
        return found.reduce((a, b) => join(a, b) ?? a);
      }
      default: {
        const _exhaustive: never = shape;
        return _exhaustive;
      }
    }
  }

  /** A member of a declaration with `members` (aggregate — through its
   *  `extends` chain — part, value object, workflow, projection). */
  private memberOf(
    target: Aggregate | EntityPart | ValueObject | Workflow | Projection,
    ms: MemberSuffix,
    scope: Scope,
  ): Ty | undefined {
    const name = ms.member;
    if (name === "id" && !isValueObject(target)) return { kind: "id", target, name: target.name };
    for (const o of ownerChain(target)) {
      for (const m of o.members as AstNode[]) {
        if ((m as { name?: string }).name !== name) continue;
        if (isProperty(m)) {
          const t = this.propertyType(m, scope);
          // In a frontend body and a `test e2e` body a `provenanced` field
          // IS its wire carrier — `{ value, lineage }`
          // (`src/util/provenance-carrier.ts`) — which the scaffold detail
          // page reads as `<row>.<field>.value`.
          const carried: Ty =
            m.provenanced && (inFrontendDecl(ms) || inTestE2e(ms))
              ? { kind: "generic", ctor: "provenanced", arg: t }
              : t;
          // A page holds a masked field as the api answers it: `null` to a caller
          // who may not see it.
          return m.maskUnless && inFrontendDecl(ms) ? absentable(carried) : carried;
        }
        if (isContainment(m)) {
          const part = m.partType?.ref;
          if (!part) return Ty.unknown("unresolved-type");
          const t = Ty.record({ of: "part", ref: part });
          if (m.collection) return Ty.array(t);
          return m.optional ? Ty.opt(t) : t;
        }
        if (isDerivedProp(m)) {
          const t = this.resolveType(m.type, scope);
          return (isAggregate(target) || isEntityPart(target)) &&
            inFrontendDecl(ms) &&
            maskHides(target, name)
            ? absentable(t)
            : t;
        }
        if (isFunctionDecl(m)) {
          if (ms.call) this.synthArgs(ms.args, scope);
          return ms.call ? this.resolveType(m.returnType, scope) : Ty.unknown("no-rule");
        }
        if (isAnyOperation(m)) {
          if (ms.call) this.synthArgs(ms.args, scope);
          const op = m as Operation;
          return op.returnType ? this.resolveType(op.returnType, scope) : Ty.never;
        }
      }
    }
    return undefined;
  }

  // ---- collection ops ---------------------------------------------------------

  private collectionOp(element: Ty, ms: MemberSuffix, scope: Scope): Ty {
    if (ms.member === "sortBy" && ms.sorted) this.sortKeys(element, ms, scope);
    const args = this.synthArgs(ms.args, scope, element);
    const body = isLambda(ms.args[0]?.value) ? args[0] : undefined;
    // `length` is an alias of `count`, outside the catalogue.
    if (ms.member === "length") return Ty.prim("int");
    // `lines.get(id)`: only a list of contained parts has one.
    if (ms.member === PART_GET && ms.call && isPartTy(element)) return element;
    const op = collectionOp(ms.member);
    if (!op) return Ty.unknown("unresolved-member");
    switch (op.returns) {
      case "int":
        return Ty.prim("int");
      case "bool":
        return Ty.prim("bool");
      case "string":
        return Ty.prim("string");
      case "element":
        return element;
      case "element?":
        return Ty.opt(element);
      case "elements":
        return Ty.array(element);
      case "bodies":
        return Ty.array(body ?? element);
      case "total": {
        const t = body ?? element;
        // A Money sum is absent on an empty list unless `zero:` names the
        // currency (and the empty answer).
        if (t.kind === "valueobject" && isMoneyName(t.name))
          return ms.args.some((a) => a.name === MONEY_SUM_ZERO_ARG) ? t : Ty.opt(t);
        return t;
      }
      case "extremum":
        return Ty.opt(body ?? element);
      case "mean": {
        const t = body ?? element;
        return Ty.opt(Ty.prim(isPrim(t, "money") ? "money" : "decimal"));
      }
    }
  }

  // ---- ternary null-narrowing (the language layer's rule, kept) ---------------

  private narrowed(e: Expression, t: Ty & { kind: "optional" }, scope: Scope): Ty {
    const key = simplePathKey(e);
    if (key === undefined) return t;
    return isNarrowedNonNull(e, key, partsIn(scope)) ? t.inner : t;
  }

  /** The same rule for a chain's PREFIX ending at suffix `i` — `this.note` in
   *  `this.note.length` is a path a guard can name, though no node is it. */
  /** `xs.sortBy(sort: [a.b, c desc])`: each key path is a member read over the
   *  element, typed segment by segment as `key.a.b` would be; the lowering reads
   *  each segment's type to build the sort keys. */
  private sortKeys(element: Ty, ms: MemberSuffix, scope: Scope): void {
    for (const item of ms.sort) {
      let t = element;
      for (const seg of item.path.segments) {
        const step: MemberSuffix = {
          $type: "MemberSuffix",
          $container: ms.$container,
          member: seg.name,
          call: false,
          args: [],
          sorted: false,
          sort: [],
        };
        t = this.afterSuffixInner(t, step, scope);
        this.types.set(seg, t);
      }
    }
  }

  private narrowedPrefix(
    e: PostfixChain,
    i: number,
    t: Ty & { kind: "optional" },
    scope: Scope,
  ): Ty {
    const head = simplePathKey(e.head);
    if (head === undefined) return t;
    const parts = [head];
    for (const s of e.suffixes.slice(0, i + 1)) {
      if (!isMemberSuffix(s) || s.call) return t;
      parts.push(s.member);
    }
    return isNarrowedNonNull(e, parts.join("."), partsIn(scope)) ? t.inner : t;
  }
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** The query-handle properties a ui page reads off an api read
 *  (`Sales.Customer.all.isLoading`) — the walker renders them on the handle. */
const QUERY_HANDLE_PROPS: ReadonlySet<string> = new Set([
  "data",
  "error",
  "isError",
  "isFetching",
  "isLoading",
  "isPending",
  "isSuccess",
]);

/** The assignment-target node's shape (`LValue` in the grammar). */
interface LValueNode extends AstNode {
  thisRef?: boolean;
  head: string;
  tail: string[];
  call?: boolean;
  args: { name?: string; value: Expression }[];
}

/** Whether `e` is a page's read of a member that hides behind a mask, and nothing more. */
export function readsMaskedMember(
  e: Expression,
  typing: { synthAt(n: AstNode): Ty | undefined },
): boolean {
  if (!isPostfixChain(e)) return false;
  const last = e.suffixes.at(-1);
  const holder = typing.synthAt(e.suffixes.at(-2) ?? e.head);
  const row = holder?.kind === "optional" ? holder.inner : holder;
  return row?.kind === "record" && isMemberSuffix(last) && maskedInPage(row.shape, last);
}

/** `t`, which may be absent. */
const absentable = (t: Ty): Ty => (t.kind === "optional" ? t : Ty.opt(t));

/** Whether a page reads by `ms` a field that the aggregate or part of `shape`
 *  hides behind a mask, off the row itself or off its response record. */
export function maskedInPage(shape: RecordShape, ms: MemberSuffix): boolean {
  if (!inFrontendDecl(ms)) return false;
  const entity =
    shape.of === "aggregate" || shape.of === "part"
      ? shape.ref
      : shape.of === "payload"
        ? answeredEntity(shape.ref)
        : undefined;
  return entity !== undefined && maskHides(entity, ms.member);
}

/** True inside a `ui` or a `component` — the frontend subtree, where a field
 *  reads as its wire shape. */
function inFrontendDecl(node: AstNode): boolean {
  return (
    AstUtils.getContainerOfType(node, isUi) !== undefined ||
    AstUtils.getContainerOfType(node, isComponent) !== undefined
  );
}

/** A `.not` member followed by an assertion matcher call. */
function isNegatedMatcherModifier(s: PostfixSuffix): boolean {
  if (!isMemberSuffix(s) || s.call || s.member !== "not" || !isPostfixChain(s.$container))
    return false;
  const next = s.$container.suffixes[s.$container.suffixes.indexOf(s) + 1];
  return !!next && isMemberSuffix(next) && next.call && isIntrinsicMatcher(next.member);
}

/** True inside a `test e2e` body, which reads records as the wire sends them. */
function inTestE2e(node: AstNode): boolean {
  return AstUtils.getContainerOfType(node, isTestE2E) !== undefined;
}

/** A member of a blessed generic carrier (the field lists of
 *  `src/ir/stdlib/generics.ts`). */
function genericMember(ctor: string, arg: Ty, name: string): Ty | undefined {
  if (ctor === "paged") {
    if (name === "items") return Ty.array(arg);
    if (PAGED_META.has(name)) return Ty.prim("int");
  } else if (ctor === "provenanced") {
    if (name === "value") return arg;
    if (name === "lineage") return Ty.opt(Ty.prim("json"));
  }
  return undefined;
}

/** One elaborated fold step of a binary chain. */
export interface Fold {
  op: string;
  left: Ty;
  right: Ty;
  result: Ty;
  /** A text-context concatenation (a toast message): no part is converted. */
  textConcat?: boolean;
}

const COMPARISON_OPS: ReadonlySet<string> = new Set(["==", "!=", "<", "<=", ">", ">="]);
const BOOL_OPS: ReadonlySet<string> = new Set(["and", "or", ...COMPARISON_OPS]);

/** The type a bare numeric literal on the OTHER side of `op` promotes to. */
function promotionAnchor(t: Ty, op: string): "long" | "decimal" | "money" | undefined {
  if (t.kind !== "primitive") return undefined;
  if (t.name === "money") return op === "*" || op === "/" ? undefined : "money";
  if (t.name === "long" || t.name === "decimal") return t.name;
  return undefined;
}

/** Can `expr` — a bare literal — be promoted to `target`? */
function canPromoteLiteral(expr: AstNode | undefined, target: string): boolean {
  if (!expr) return false;
  if (target === "money") return isIntLit(expr) || isDecLit(expr);
  return isIntLit(expr);
}

/** The collection argument of each row-shaped walker primitive. */
const ROW_SOURCE_ARG: Readonly<Record<string, string>> = {
  For: "each",
  Table: "rows",
  DataGrid: "rows",
};

function isAstNode(v: unknown): v is AstNode {
  return (
    typeof v === "object" && v !== null && typeof (v as { $type?: unknown }).$type === "string"
  );
}

/** An owner and, for an aggregate, its `extends` ancestors (own first). */
function ownerChain(
  o: Aggregate | EntityPart | ValueObject | Workflow | Projection,
): (Aggregate | EntityPart | ValueObject | Workflow | Projection)[] {
  if (!isAggregate(o)) return [o];
  const out: Aggregate[] = [];
  const seen = new Set<Aggregate>();
  for (let cur: Aggregate | undefined = o; cur && !seen.has(cur); cur = cur.superType?.ref) {
    seen.add(cur);
    out.push(cur);
  }
  return out;
}

/** True when `agg` (a part, or an aggregate with the bases it extends) declares a
 *  property, containment or derived member named `name`. */
export function declaresDataMember(agg: Aggregate | EntityPart, name: string): boolean {
  return ownerChain(agg).some((o) =>
    (o.members as AstNode[]).some(
      (m) => (isProperty(m) || isContainment(m) || isDerivedProp(m)) && m.name === name,
    ),
  );
}

function elementOf(t: Ty): Ty | undefined {
  const bare = t.kind === "optional" ? t.inner : t;
  // A `T paged` envelope (an explicitly paged `find`, or `paged: true`) is
  // iterated through its page rows, so its row element is the carrier argument.
  if (bare.kind === "generic" && bare.ctor === "paged") return bare.arg;
  return bare.kind === "array" ? bare.element : undefined;
}

/** The more general of two types (`int`/`long` → `long`, `T`/`null` → `T?`),
 *  or undefined when they share no supertype. */
function join(a: Ty, b: Ty): Ty | undefined {
  if (a.kind === "unknown") return a;
  if (b.kind === "unknown") return b;
  if (a.kind === "never") return b;
  if (b.kind === "never") return a;
  if (a.kind === "optional" || b.kind === "optional") {
    const ai = a.kind === "optional" ? a.inner : a;
    const bi = b.kind === "optional" ? b.inner : b;
    const j = join(ai, bi);
    return j ? (j.kind === "optional" ? j : Ty.opt(j)) : undefined;
  }
  if (a.kind === "primitive" && b.kind === "primitive") {
    if (a.name === b.name) return a;
    const order = ["int", "long", "decimal"];
    const ai = order.indexOf(a.name);
    const bi = order.indexOf(b.name);
    if (ai >= 0 && bi >= 0) return Ty.prim(order[Math.max(ai, bi)] as PrimitiveName);
    return undefined;
  }
  if (a.kind === "enum" && b.kind === "enum") return joinEnums(a, b);
  // Element-wise, so the empty literal `[]` (`never[]`) takes the other
  // branch's element type: `blocked ? [] : xs.map(…)` is `Contribution[]`, not
  // `never[]` (whose members nothing downstream can read).
  if (a.kind === "array" && b.kind === "array") {
    const el = join(a.element, b.element);
    return el ? Ty.array(el) : undefined;
  }
  if (sameType(a, b)) return a;
  return undefined;
}

/** Two enum types joined: an ambiguous side (a bare value several enums
 *  declare) narrows to the other side's enum when it is a candidate; two
 *  ambiguous sides keep the candidates they share. */
function joinEnums(a: Ty & { kind: "enum" }, b: Ty & { kind: "enum" }): Ty | undefined {
  const ca = a.candidates ?? (a.ref ? [a.ref] : []);
  const cb = b.candidates ?? (b.ref ? [b.ref] : []);
  const shared = ca.filter((e) => cb.includes(e));
  if (shared.length === 0) return a.name === b.name ? a : undefined;
  const first = shared[0]!;
  return {
    kind: "enum",
    ref: first,
    name: first.name,
    ...(shared.length > 1 ? { candidates: shared } : {}),
  };
}

/** The operating tenant's type at `node`: the id of its tenancy's registry.  A model
 *  without a tenancy has no operating tenant (`loom.tenant-owned-without-tenancy`,
 *  `loom.tenant-context-surface` refuse the read), and `string` keeps the read from
 *  a second report. */
function tenantTy(node: AstNode): Ty {
  const registry = tenantIdTargetAt(node);
  return registry ? { kind: "id", target: registry.ref, name: registry.name } : Ty.prim("string");
}

function declOf(t: Ty): unknown {
  switch (t.kind) {
    case "record":
      if (t.shape.of === "principal") return "principal";
      return t.shape.of === "fields" ? t.shape.name : t.shape.ref;
    case "enum":
    case "valueobject":
      return t.ref ?? t.name;
    case "id":
      return t.target ?? t.name;
    default:
      return undefined;
  }
}

function sameType(a: Ty, b: Ty): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "array" && b.kind === "array") return sameType(a.element, b.element);
  if (a.kind === "primitive" && b.kind === "primitive") return a.name === b.name;
  const da = declOf(a);
  return da !== undefined && da === declOf(b);
}

/** Binary arithmetic / concatenation — the language layer's closed rules
 *  (money and temporal algebras, numeric widening, `/` widens to decimal,
 *  implicit stringification). Anything else is `ill-typed-operands`. */
export function arithmetic(a: Ty, b: Ty, op: string): Ty {
  if (a.kind === "unknown") return a;
  if (b.kind === "unknown") return b;
  // `list + item` is the list with one more item.  Decided before anything else, so an
  // item is never read as an operand of its own (`string[] + string` is no text).
  if (op === "+" && a.kind === "array")
    return isAssignable(b, a.element) ? a : Ty.unknown("ill-typed-operands");
  const mop = moneyOp(moneyOperand(a), op, moneyOperand(b));
  if (mop === "ill-typed") return Ty.unknown("ill-typed-operands");
  if (mop) return mop.result === "money" ? (a.kind === "valueobject" ? a : b) : Ty.prim(mop.result);
  if (op === "+") {
    const aStr = isPrim(a, "string");
    const bStr = isPrim(b, "string");
    if (aStr && bStr) return Ty.prim("string");
    if ((aStr && stringifiable(b)) || (bStr && stringifiable(a))) return Ty.prim("string");
  }
  const an = a.kind === "primitive" ? a.name : undefined;
  const bn = b.kind === "primitive" ? b.name : undefined;
  if (an === "money" || bn === "money") {
    if (an === "money" && bn === "money")
      return op === "%" ? Ty.unknown("ill-typed-operands") : Ty.prim("money");
    const other = an === "money" ? bn : an;
    if (other !== "int" && other !== "long" && other !== "decimal")
      return Ty.unknown("ill-typed-operands");
    if (op === "*" || (op === "/" && an === "money")) return Ty.prim("money");
    return Ty.unknown("ill-typed-operands");
  }
  const temporal = (n?: string) => n === "duration" || n === "datetime";
  if (temporal(an) || temporal(bn)) {
    if (an === "datetime" && bn === "duration")
      return op === "+" || op === "-" ? Ty.prim("datetime") : Ty.unknown("ill-typed-operands");
    if (an === "duration" && bn === "datetime")
      return op === "+" ? Ty.prim("datetime") : Ty.unknown("ill-typed-operands");
    if (an === "datetime" && bn === "datetime")
      return op === "-" ? Ty.prim("duration") : Ty.unknown("ill-typed-operands");
    if (an === "duration" && bn === "duration")
      return op === "+" || op === "-" ? Ty.prim("duration") : Ty.unknown("ill-typed-operands");
    if (op === "*" && ((an === "duration" && bn === "int") || (an === "int" && bn === "duration")))
      return Ty.prim("duration");
    return Ty.unknown("ill-typed-operands");
  }
  const order = ["int", "long", "decimal"];
  const ai = an ? order.indexOf(an) : -1;
  const bi = bn ? order.indexOf(bn) : -1;
  if (ai >= 0 && bi >= 0) {
    const w = order[Math.max(ai, bi)]!;
    if (op === "/" && (w === "int" || w === "long")) return Ty.prim("decimal");
    return Ty.prim(w as PrimitiveName);
  }
  return Ty.unknown("ill-typed-operands");
}

/** A typed operand's place in the Money algebra (`src/util/money-algebra.ts`). */
export function moneyOperand(t: Ty): MoneyOperand {
  if (t.kind === "valueobject" && isMoneyName(t.name)) return "money";
  if (t.kind === "primitive" && MONEY_SCALARS.has(t.name)) return "scalar";
  return "other";
}

function stringifiable(t: Ty): boolean {
  if (t.kind === "primitive") return ["int", "long", "decimal", "money", "bool"].includes(t.name);
  if (t.kind === "enum" || t.kind === "id") return true;
  if (t.kind === "record" && t.shape.of === "aggregate") {
    return t.shape.ref.members.some((m) => isDerivedProp(m) && m.name === "display");
  }
  return false;
}

// Expression null-narrowing (`x != null ? <x is T> : <x is T?>`,
// `x != null and <x is T>`, `x == null or <x is T>`).
//
// The null test sits in the same expression as the use, and every backend
// renders a ternary and a short-circuit `and` / `or` as such, so the use is
// reached only when the test held; narrowing only tells the checker so.
//
// SCOPE, deliberately tight:
//   • A null comparison that decides the use: `<path> != null` narrows a
//     ternary's THEN branch and every later operand of the `and` chain it is an
//     operand of; `<path> == null` narrows the ELSE branch and every later
//     operand of its `or` chain.  A ternary condition that is itself such a
//     chain counts through its operands (`x != null and ok ? <x is T> : …`).
//   • Only a SIMPLE PATH — a `this` / bare-name head plus plain member
//     accesses.  `f().x` names no stable storage location, so it never narrows
//     even when spelled identically twice.
//   • No statement flow: `!`-negated tests, `precondition` guards,
//     `let`-propagation and early-return guards do not narrow.
//
// SOUNDNESS.  Narrowing is sound only if the value cannot change between the
// test and the use.  An assignment is a statement and a branch is an
// expression, so no assignment runs inside a branch — but a branch CAN call a
// sibling `operation`, and an operation body assigns freely:
//
//     this.path != null ? this.bump() + this.path : ""
//
// with `private operation bump(): string { path := null }` nulls the field
// between the test and the use.  Every other bare call is pure: a `function`
// is gated so by `loom.function-block-impure`, and a value-object constructor,
// a duration (`minutes(n)`), a criterion and a policy function change nothing.
// So `branchBlocksNarrowing` refuses to narrow any branch carrying a call it
// cannot prove pure (`callMayChangeState`) — and, in a chain, any operand
// between the test and the use carrying one.

export function simplePathKey(e: AstNode | undefined): string | undefined {
  if (!e) return undefined;
  if (isParenExpr(e)) return simplePathKey(e.inner);
  if (isThisRef(e)) return "this";
  if (isIdRef(e)) return "id";
  if (isNameRef(e)) return e.name;
  if (isPostfixChain(e)) {
    const head = simplePathKey(e.head);
    if (head === undefined) return undefined;
    const parts = [head];
    for (const s of e.suffixes) {
      if (!isMemberSuffix(s) || s.call) return undefined;
      parts.push(s.member);
    }
    return parts.join(".");
  }
  return undefined;
}

function unparen(e: AstNode | undefined): AstNode | undefined {
  let cur = e;
  while (cur && isParenExpr(cur)) cur = cur.inner;
  return cur;
}

function condTestsNull(cond: AstNode | undefined, key: string, op: "==" | "!="): boolean {
  const c = unparen(cond);
  if (!c || !isBinaryChain(c) || c.ops.length !== 1 || c.ops[0] !== op) return false;
  const l = unparen(c.head);
  const r = unparen(c.rest[0]);
  if (!l || !r) return false;
  const lNull = isNullLit(l);
  if (lNull === isNullLit(r)) return false;
  return simplePathKey(lNull ? r : l) === key;
}

/** Does `cond` being TRUE (`want` "!=") or FALSE (`want` "==") prove `key`
 *  non-null?  The test itself, or one operand of the `and` (resp. `or`) chain
 *  `cond` is — the chain is true only when every conjunct is. */
function decidesNonNull(cond: AstNode | undefined, key: string, want: "==" | "!="): boolean {
  if (condTestsNull(cond, key, want)) return true;
  const c = unparen(cond);
  const join = want === "!=" ? "and" : "or";
  if (!c || !isBinaryChain(c) || !c.ops.every((o) => o === join)) return false;
  return [c.head, ...c.rest].some((o) => decidesNonNull(o, key, want));
}

/** The call in `cond` that ends the null test `cond` makes of `key`: an operand after the
 *  test runs after it too, and may change the path before the tested branch reads it. */
function endedInCondition(
  cond: AstNode | undefined,
  key: string,
  want: "==" | "!=",
  partNamed: PartNamed,
): AstNode | undefined {
  const c = unparen(cond);
  if (!c || !isBinaryChain(c) || condTestsNull(c, key, want)) return undefined;
  const operands = [c.head, ...c.rest];
  // The last test: one repeated after a change holds again.
  const j = operands.map((o) => decidesNonNull(o, key, want)).lastIndexOf(true);
  if (j < 0) return undefined;
  const within = endedInCondition(operands[j], key, want, partNamed);
  if (within) return within;
  const holders = holdersOf(key, c, partNamed);
  if (!holders) return undefined;
  for (const o of operands.slice(j + 1)) {
    const call = changingCall(o, holders, partNamed);
    if (call) return call;
  }
  return undefined;
}

/** In the `and` / `or` chain `chain`, is operand `child` reached only when an
 *  earlier operand proved `key` non-null, with no impure call in between? */
function narrowedInChain(
  chain: BinaryChain,
  child: AstNode,
  key: string,
  partNamed: PartNamed,
): boolean {
  const join = chain.ops[0];
  if (join !== "and" && join !== "or") return false;
  const operands: AstNode[] = [chain.head, ...chain.rest];
  const k = operands.indexOf(child);
  const want = join === "and" ? "!=" : "==";
  for (let j = 0; j < k; j++) {
    if (!decidesNonNull(operands[j], key, want)) continue;
    if (endedInCondition(operands[j], key, want, partNamed)) continue;
    if (operands.slice(j + 1, k + 1).every((o) => !branchBlocksNarrowing(o, key, partNamed)))
      return true;
  }
  return false;
}

/** The operations a call in `at` can reach: those of the enclosing aggregate, the
 *  inherited ones included, and of its parts. */
function reachableOperations(at: AstNode): Set<string> {
  const names = new Set<string>();
  for (let c: AstNode | undefined = at; c; c = c.$container) {
    if (!isAggregate(c) && !isEntityPart(c)) continue;
    for (const o of ownerChain(c))
      for (const m of o.members as AstNode[]) {
        if (isAnyOperation(m)) names.add(m.name);
        if (isEntityPart(m)) for (const p of m.members.filter(isPartOperation)) names.add(p.name);
      }
  }
  return names;
}

/** The functions the parts of the enclosing aggregate declare: they compute. */
function partFunctions(at: AstNode): Set<string> {
  const agg = AstUtils.getContainerOfType(at, isAggregate);
  return new Set(
    (agg?.members ?? [])
      .filter(isEntityPart)
      .flatMap((p) => p.members.filter(isFunctionDecl).map((f) => f.name)),
  );
}

/** Can the call `n` makes change aggregate state?  A bare call does only when
 *  it names an operation; a member call is trusted only when it is a scalar
 *  intrinsic or a collection op that no operation shares its name with. */
function callMayChangeState(n: AstNode, opNames: ReadonlySet<string>): boolean {
  if (isCallSuffix(n)) {
    const chain = n.$container;
    const head = isPostfixChain(chain) && chain.suffixes[0] === n ? chain.head : undefined;
    return !isNameRef(head) || opNames.has(head.name);
  }
  if (!isMemberSuffix(n) || !n.call) return false;
  if (opNames.has(n.member)) return true;
  return (
    !isIntrinsicName(n.member) &&
    !isCollectionOp(n.member) &&
    n.member !== "matches" &&
    n.member !== PART_GET &&
    !partFunctions(n).has(n.member)
  );
}

function branchBlocksNarrowing(branch: AstNode, key: string, partNamed: PartNamed): boolean {
  return changingCall(branch, holdersOf(key, branch, partNamed), partNamed) !== undefined;
}

/** A call in the expression `within` that may change a member of one of `holders`. */
function changingCall(
  within: AstNode,
  holders: readonly (Aggregate | EntityPart)[] | undefined,
  partNamed: PartNamed,
): AstNode | undefined {
  const opNames = reachableOperations(within);
  const stack: AstNode[] = [within];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (callMayChangeState(n, opNames) && reaches(callOf(n, partNamed), holders, within)) return n;
    for (const [k, v] of Object.entries(n)) {
      if (k.startsWith("$")) continue;
      if (Array.isArray(v)) for (const x of v) if (isAstNode(x)) stack.push(x);
      if (isAstNode(v)) stack.push(v);
    }
  }
  return undefined;
}

function isNarrowedNonNull(node: AstNode, key: string, partNamed: PartNamed): boolean {
  let child: AstNode = node;
  for (let parent = child.$container; parent; child = parent, parent = child.$container) {
    if (isTernaryExpr(parent)) {
      const inThen = parent.thenExpr === child;
      const inElse = parent.elseExpr === child;
      if (
        (inThen || inElse) &&
        decidesNonNull(parent.cond, key, inThen ? "!=" : "==") &&
        !endedInCondition(parent.cond, key, inThen ? "!=" : "==", partNamed) &&
        !branchBlocksNarrowing(child, key, partNamed)
      ) {
        return true;
      }
    }
    if (isBinaryChain(parent) && narrowedInChain(parent, child, key, partNamed)) return true;
    const region = isStatement(child) && testedRegion(parent, child, key, partNamed);
    if (region && !region.ended && !changeIn(region.stmts, key, parent, node, partNamed))
      return true;
  }
  return false;
}

/** A null test that no longer holds where its path is read: `path` was tested, and `by` (as
 *  written) runs after the test and may change it. */
export interface EndedNullTest {
  readonly path: string;
  readonly by: string;
}

/** The null test that ended before `node` reads `key`. */
export function endedNullTest(
  node: AstNode,
  key: string,
  partNamed: PartNamed,
): EndedNullTest | undefined {
  let child: AstNode = node;
  for (let parent = child.$container; parent; child = parent, parent = child.$container) {
    const region = isStatement(child) && testedRegion(parent, child, key, partNamed);
    const change = region && (region.ended ?? changeIn(region.stmts, key, parent, node, partNamed));
    if (!change) continue;
    const whole = isCallSuffix(change) || isMemberSuffix(change) ? change.$container : change;
    return { path: key, by: (whole.$cstNode?.text ?? "").replace(/\s+/g, " ").trim() };
  }
  return undefined;
}

// Statement null-narrowing.  A null test narrows the region of a body it
// decides: an `if`'s THEN block (`!= null`) or ELSE block (`== null`), and the
// statements after a `precondition` that tests `!= null`, or after an
// `if <path> == null { … return … }` with no `else`.  Every backend emits each
// of these as the same guard in the same method (a precondition is an early
// throw), so its own compiler narrows the read too.  A `requires` does not
// narrow: it is checked where the request is authorized (the route, before
// the aggregate method runs), so the method body has no guard to narrow by.
//
// SOUNDNESS: the region must not change the path before the use.  A write to it
// (or to a prefix of it: `addr := …` changes `addr.city`) blocks narrowing after
// it, and in the whole of a loop or a lambda around the use, which may run again;
// the value it assigns is read before it, so `addr := addr with { … }` stays
// narrowed.  So does an operation call when the path is aggregate STATE (an
// operation can assign it), while a param, a `let` or a `currentUser` claim
// cannot change under a call.  `this.x` and a bare field `x` are the same
// storage, so writes compare with `this.` dropped.

/** What a null test decides: the statements from the test to the end of its reach, and the
 *  call in the test's own condition that ends it before they run. */
interface TestedRegion {
  readonly stmts: readonly Statement[];
  readonly ended: AstNode | undefined;
}

/** The region of a test that proves `key` non-null, where `child` of `parent` is in it. */
function testedRegion(
  parent: AstNode,
  child: Statement,
  key: string,
  partNamed: PartNamed,
): TestedRegion | undefined {
  // The nearest test first: one repeated after a change holds again.
  const list = containingList(parent, child) ?? [];
  for (let j = list.indexOf(child) - 1; j >= 0; j--) {
    const guard = guardsRest(list[j]!, key);
    if (guard) {
      const ended = endedInCondition(guard.cond, key, guard.want, partNamed);
      return { stmts: list.slice(j + 1), ended };
    }
  }
  if (!isIfStmt(parent)) return undefined;
  const { cond } = parent;
  const within = (stmts: readonly Statement[], want: "==" | "!="): TestedRegion | undefined =>
    stmts.includes(child) && decidesNonNull(cond, key, want)
      ? { stmts, ended: endedInCondition(cond, key, want, partNamed) }
      : undefined;
  return (
    within(parent.thenBody, "!=") ?? within(parent.elseIf ? [parent.elseIf] : parent.elseBody, "==")
  );
}

/** The statement array of `parent` that holds `child`. */
function containingList(parent: AstNode, child: Statement): Statement[] | undefined {
  for (const [k, v] of Object.entries(parent)) {
    if (!k.startsWith("$") && Array.isArray(v) && v.includes(child)) return v as Statement[];
  }
  return undefined;
}

/** The condition by which `s` stops the rest of its block from running unless `key` is
 *  non-null. */
function guardsRest(
  s: Statement,
  key: string,
): { readonly cond: AstNode; readonly want: "==" | "!=" } | undefined {
  if (isPreconditionStmt(s))
    return decidesNonNull(s.expr, key, "!=") ? { cond: s.expr, want: "!=" } : undefined;
  if (isIfStmt(s) && !s.elseIf && s.elseBody.length === 0) {
    const last = s.thenBody[s.thenBody.length - 1];
    if (last !== undefined && isReturnStmt(last) && decidesNonNull(s.cond, key, "=="))
      return { cond: s.cond, want: "==" };
  }
  return undefined;
}

function storageKey(path: string): string {
  return path.startsWith("this.") ? path.slice(5) : path;
}

/** The part a local refers to, by the local's name; undefined for any other name. */
export type PartNamed = (name: string) => EntityPart | undefined;

/** The part a local of type `t` refers to: `let l = lines.get(id)`, `for l in lines`, a
 *  parameter.  However the body came by it, it is the part the row holds. */
export function partOfTy(t: Ty | undefined): EntityPart | undefined {
  if (t?.kind === "optional") return partOfTy(t.inner);
  return t?.kind === "record" && t.shape.of === "part" ? t.shape.ref : undefined;
}

const partsIn =
  (scope: Scope): PartNamed =>
  (name) =>
    partOfTy(scope.lookup(name)?.ty);

/** Whose members `key` reads, from the outside in, where it is aggregate state: `this.…`, a
 *  bare name the enclosing aggregate or part declares, or a read through a local that refers
 *  to a part.  Undefined for any other path, which no operation changes. */
function holdersOf(
  key: string,
  at: AstNode,
  partNamed: PartNamed,
): readonly (Aggregate | EntityPart)[] | undefined {
  const path = key.split(".");
  const row =
    AstUtils.getContainerOfType(at, isEntityPart) ?? AstUtils.getContainerOfType(at, isAggregate);
  if (path[0] === "this") return row && [row, ...inside(row, path.slice(1))];
  const part = partNamed(path[0]!);
  if (part) return path.length > 1 ? [part, ...inside(part, path.slice(1))] : undefined;
  return row && memberNamed(row, path[0]!) ? [row, ...inside(row, path)] : undefined;
}

type DataMember = Property | Containment | DerivedProp;

function memberNamed(owner: Aggregate | EntityPart, name: string): DataMember | undefined {
  return ownerChain(owner)
    .flatMap((o) => o.members as AstNode[])
    .find(
      (m): m is DataMember =>
        (isProperty(m) || isContainment(m) || isDerivedProp(m)) && m.name === name,
    );
}

/** The parts a path of members goes through, from `owner`; a derived member reads any part
 *  inside the one that declares it. */
function inside(owner: Aggregate | EntityPart, path: readonly string[]): EntityPart[] {
  const parts: EntityPart[] = [];
  let at = owner;
  for (const [i, name] of path.entries()) {
    const member = memberNamed(at, name);
    if (isDerivedProp(member)) return [...parts, ...partsInside(at)];
    const part = isContainment(member) ? member.partType?.ref : undefined;
    if (!part || i === path.length - 1) break;
    parts.push(part);
    at = part;
  }
  return parts;
}

/** The parts `owner` holds, at any depth. */
function partsInside(owner: Aggregate | EntityPart): ReadonlySet<EntityPart> {
  const out = new Set<EntityPart>();
  const add = (o: Aggregate | EntityPart): void => {
    for (const m of ownerChain(o).flatMap((x) => x.members as AstNode[])) {
      const part = isContainment(m) ? m.partType?.ref : undefined;
      if (!part || out.has(part)) continue;
      out.add(part);
      add(part);
    }
  };
  add(owner);
  return out;
}

/** A call by the name it runs: `own` where the body's own row or part declares it. */
interface NamedCall {
  readonly name: string;
  readonly own: boolean;
  /** The part it is called on, where the receiver is a path that names one. */
  readonly on?: EntityPart;
}

/** The part the path `path` refers to, read at `at`. */
function partAt(
  path: readonly string[],
  at: AstNode,
  partNamed: PartNamed,
): EntityPart | undefined {
  const local = path[0] === undefined ? undefined : partNamed(path[0]);
  let owner: Aggregate | EntityPart | undefined =
    local ??
    AstUtils.getContainerOfType(at, isEntityPart) ??
    AstUtils.getContainerOfType(at, isAggregate);
  for (const name of local || path[0] === "this" ? path.slice(1) : path) {
    const member: DataMember | undefined = owner && memberNamed(owner, name);
    owner = isContainment(member) ? member.partType?.ref : undefined;
  }
  return isEntityPart(owner) ? owner : undefined;
}

/** The call `n` makes (`callMayChangeState`). */
function callOf(n: AstNode, partNamed: PartNamed): NamedCall | undefined {
  const chain = n.$container;
  if (!isPostfixChain(chain)) return undefined;
  const first = chain.suffixes[0] === n;
  if (isCallSuffix(n))
    return first && isNameRef(chain.head) ? { name: chain.head.name, own: true } : undefined;
  if (!isMemberSuffix(n)) return undefined;
  const head = simplePathKey(chain.head);
  const before = chain.suffixes.slice(0, chain.suffixes.indexOf(n));
  const path = before.flatMap((s) => (isMemberSuffix(s) && !s.call ? [s.member] : []));
  const on =
    head !== undefined && path.length === before.length
      ? partAt([...head.split("."), ...path], n, partNamed)
      : undefined;
  return { name: n.member, own: first && chain.head.$type === "ThisRef", ...(on ? { on } : {}) };
}

/** Whether `call` may change a member of one of `holders`.  An operation of a part changes
 *  that part and the ones inside it; any other may change every part of the row. */
function reaches(
  call: NamedCall | undefined,
  holders: readonly (Aggregate | EntityPart)[] | undefined,
  at: AstNode,
): boolean {
  if (!call || !holders) return true;
  const runs = (p: EntityPart): boolean =>
    p.members.some((m) => isPartOperation(m) && m.name === call.name);
  const own = AstUtils.getContainerOfType(at, isEntityPart);
  const agg = AstUtils.getContainerOfType(at, isAggregate);
  const parts = call.on
    ? [call.on]
    : call.own
      ? own
        ? [own]
        : []
      : (agg ? ownerChain(agg) : []).flatMap((o) => (o.members as AstNode[]).filter(isEntityPart));
  const ran = parts.filter(runs);
  if (ran.length === 0) return true;
  const changed = new Set<Aggregate | EntityPart>(ran.flatMap((p) => [p, ...partsInside(p)]));
  return holders.some((h) => changed.has(h));
}

/** The first node of `stmts`, a region of `at`, that may change `key` before `use` reads it. */
function changeIn(
  stmts: readonly Statement[],
  key: string,
  at: AstNode,
  use: AstNode,
  partNamed: PartNamed,
): AstNode | undefined {
  // The nodes around the use, up to the region.  What stands after one of them in its
  // block runs after the use, unless a loop or a lambda brings the use round again.
  const around = new Set<unknown>();
  let again = false;
  for (let n: AstNode | undefined = use; n && n !== at; n = n.$container) {
    around.add(n);
    again ||= isForStmt(n) || isLambda(n);
  }
  const before = <T>(list: readonly T[]): readonly T[] => {
    const i = again ? -1 : list.findIndex((x) => around.has(x) && isStatement(x));
    return i < 0 ? list : list.slice(0, i + 1);
  };
  const target = storageKey(key);
  const inPart = AstUtils.getContainerOfType(at, isEntityPart) !== undefined;
  const holders = holdersOf(key, at, partNamed);
  const opNames = reachableOperations(at);
  const stack: AstNode[] = [...before(stmts)];
  while (stack.length > 0) {
    const n = stack.shift()!;
    if (isAssignOrCallStmt(n)) {
      const t = n.target;
      // The receiver and the arguments of a call are read before it runs.
      const on =
        t.tail.length > 0 ? partAt([t.head, ...t.tail.slice(0, -1)], n, partNamed) : undefined;
      const ran = {
        name: t.tail.at(-1) ?? t.head,
        own: t.tail.length === 0,
        ...(on ? { on } : {}),
      };
      if (t.call && holders && (again || t !== use) && reaches(ran, holders, at)) return n;
      if (n.op && (again || !around.has(n))) {
        const written = [t.head, ...t.tail].join(".");
        if (target === written || target.startsWith(`${written}.`)) return n;
        // Two names may refer to one part: `b.note := null` ends what a test on
        // `a.note` showed, and so does the part's own `note := null`.
        const member = t.tail.at(-1) ?? (inPart ? t.head : undefined);
        if (member !== undefined && target.split(".").indexOf(member, 1) > 0) return n;
      }
    }
    if (holders && callMayChangeState(n, opNames) && reaches(callOf(n, partNamed), holders, at))
      return n;
    for (const [k, v] of Object.entries(n)) {
      if (k.startsWith("$")) continue;
      if (Array.isArray(v)) for (const x of before(v)) if (isAstNode(x)) stack.push(x);
      if (isAstNode(v)) stack.push(v);
    }
  }
  return undefined;
}

export type { Model, Statement };

/** Whether an aggregate's implicit `all` answers a page — the AST-side mirror
 *  of `ensureFindAll` (`ir/enrich/enrichments.ts`), which the typing layer
 *  cannot import.  Every shape pages except an event log, a document or
 *  embedded aggregate, and a TPC (`ownTable`) subtype where a frozen backend
 *  serves the context. */
export function implicitAllPaged(agg: Aggregate, index: DeclIndex): boolean {
  return (
    relationalRows(agg) &&
    (!ownTableSubtype(agg) || index.servedLive((agg.$container as BoundedContext).name))
  );
}

const relationalRows = (agg: Aggregate): boolean =>
  agg.persistedAs !== "eventLog" && (declaredShapeOf(agg) ?? "relational") === "relational";

const ownTableSubtype = (agg: Aggregate): boolean =>
  agg.superType !== undefined && effectiveLayoutAst(agg) === "ownTable";

/** A participant's inheritance layout: its own binding entry, else the
 *  root base's, else `sharedTable` (`effectiveLayout` in
 *  `ir/util/inheritance.ts` resolves the same chain on the IR). */
function effectiveLayoutAst(agg: Aggregate): "sharedTable" | "ownTable" {
  const seen = new Set<Aggregate>();
  let cur: Aggregate | undefined = agg;
  let root: Aggregate = agg;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    root = cur;
    cur = cur.superType?.ref;
  }
  const own = declaredInheritanceOf(agg) ?? declaredInheritanceOf(root);
  return own === "ownTable" ? "ownTable" : "sharedTable";
}

/** Whether `e` is the operand of a form (`OperationForm { SalesApi.shipOrder(id:
 *  id) }`): it names the write the form sends, and has no answer of its own. */
function namesFormWrite(e: PostfixChain): boolean {
  const entry = e.$container;
  if (!isBuilderEntry(entry) || entry.name !== undefined) return false;
  const form = entry.$container.type;
  return form === "OperationForm" || form === "DestroyForm";
}
