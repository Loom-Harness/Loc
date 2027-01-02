import type { AstNode } from "langium";
import { AstUtils } from "langium";
import { builtinsUsedIn, contextMembers } from "../../language/builtin-libraries.js";
import { bindCallArgs } from "../../language/call-args.js";
import { type BoundArg, boundArgs } from "../../language/callee-params.js";
import { composedFor } from "../../language/composed-roots.js";
import {
  chainProperties,
  factoryRecordFields,
  isFactoryMember,
} from "../../language/factory-call.js";
import { foreignContextOf } from "../../language/foreign-context.js";
import type {
  Aggregate,
  BinaryChain,
  BoundedContext,
  BuilderCall,
  CanExpr,
  Criterion,
  EntityPart,
  EventDecl,
  Expression,
  FunctionDecl,
  Lambda,
  MemberSuffix,
  Operation,
  PolicyDecl,
  PostfixChain,
  PostfixSuffix,
  Property,
  TypeRef,
  ValueObject,
  WithExpr,
} from "../../language/generated/ast.js";
import {
  isAggregate,
  isAwaitExpr,
  isBinaryChain,
  isBoolLit,
  isBoundedContext,
  isBuilderCall,
  isCallSuffix,
  isCanExpr,
  isContainment,
  isCriterion,
  isDecLit,
  isDerivedProp,
  isEntityPart,
  isEnumDecl,
  isExistsExpr,
  isFunctionDecl,
  isIdRef,
  isIntLit,
  isLambda,
  isListLit,
  isMatchExpr,
  isMemberSuffix,
  isModel,
  isModelText,
  isNameRef,
  isNowExpr,
  isNullLit,
  isObjectLit,
  isOperation,
  isParenExpr,
  isPartOperation,
  isPayloadDecl,
  isPolicyDecl,
  isPostfixChain,
  isPrimitiveConversion,
  isProperty,
  isStringLit,
  isTemplateStr,
  isTernaryExpr,
  isThisRef,
  isUnaryExpr,
  isValueObject,
  isWithExpr,
  type TemplateStr,
} from "../../language/generated/ast.js";
import { intLiteralValue, isLongLiteral } from "../../language/int-literal.js";
import { literalSlot } from "../../language/literal-slot.js";
import {
  contextsReadBy,
  type ModelTextIndex,
  resolveModelText,
} from "../../language/model-text.js";
import { moneyLiteralText } from "../../language/money-literal.js";
import { requiresGateExprs } from "../../language/op-gate-params.js";
import { partOperation } from "../../language/operation-decl.js";
import { optionalColumnTest } from "../../language/optional-column-test.js";
import {
  constantPageTitle,
  navLinkTarget,
  pageRoute,
  type ResolvedPageLink,
  resolvePageLink,
} from "../../language/page-link.js";
import { isPatchOperation } from "../../language/patch-stmt.js";
import { queryNamesOf } from "../../language/repo-query-arg.js";
import { ruleClosure } from "../../language/rule-closure.js";
import { tenantRegistryAt } from "../../language/tenant-type.js";
import { aggregateChainProperty } from "../../language/type-system.js";
import { type Ty, type TypingSession, toTypeIR } from "../../language/typing/index.js";
import { typingFor } from "../../language/typing/shared.js";
import { changeableDecl } from "../../language/typing/ty.js";
import { headsApiMember } from "../../language/ui-apis.js";
import { contextRecords } from "../../language/ui-value-object.js";
import { AUDIT_FIELD_CHANGE_TYPE } from "../../util/audit-names.js";
import { CURRENCY, MONEY } from "../../util/builtin-type-names.js";
import {
  COPIED,
  COPY_WITH,
  collectionOp,
  isCollectionOp,
  LIST_PLUS_ITEM,
  PART_GET,
} from "../../util/collection-ops.js";
import { bodyTypeOf } from "../../util/expr-body-type.js";
import { isIntrinsicMatcher, isThrowKind } from "../../util/intrinsic-matchers.js";
import { intrinsicFor } from "../../util/intrinsics.js";
import { modelTextEntry } from "../../util/model-text-key.js";
import { isMoneyZeroCall } from "../../util/money-algebra.js";
import { upperFirst } from "../../util/naming.js";
import {
  COMMAND_MEMBERS,
  COMMAND_NAME,
  type CommandMember,
  isCommandMember,
  isServedMember,
  PRINCIPAL_COPY_MEMBER,
  SERVED_MEMBERS,
  SERVED_NAME,
  type ServedMember,
} from "../../util/observe-ambient.js";
import { PARSE_SERVICE, parseMethod } from "../../util/parse-methods.js";
import { CURRENT_TENANT_ACCESSOR, PRINCIPAL_OPERATING_TENANT } from "../../util/principal.js";
import { QUEUE_STATS_TYPE } from "../../util/queue-stats.js";
import {
  CHANGES_FN,
  SNAPSHOT_FN,
  snapshotAggregateOf,
  snapshotTypeName,
  TYPE_NAME_FN,
} from "../../util/snapshot-names.js";
import { durationUnitOf } from "../../util/temporal.js";
import { isValueObjectEqualsIntrinsic } from "../../util/value-object-intrinsics.js";
import { isWalkerPrimitive } from "../../util/walker-primitive-names.js";
import { MATCHES_FN } from "../../util/word-search.js";
import { findVerb, type ResourceVerbDef } from "../resource-verbs.js";
import { pagedReturn } from "../stdlib/generics.js";
import { variantTag } from "../stdlib/unions.js";
import type {
  CallTarget,
  ExprIR,
  PathIR,
  PrimitiveName,
  ProvSite,
  ResourceKind,
  StmtIR,
  StyleIR,
  TypeIR,
} from "../types/loom-ir.js";
import { lit, type UnresolvedTypeSite } from "../types/loom-ir.js";
import { type ApiOperationIR, operationCallName } from "../util/api-surface.js";
import { asArgument } from "../util/argument.js";
import { gateRungs, type RequiresStmtIR } from "../util/op-gates.js";
import { snapshotIdFor } from "../util/prov-id.js";
import { rebindThis } from "../util/rebind-this.js";
import type { RouteOperation } from "../util/route-operations.js";
import { irOperator } from "../util/source-operator.js";
import { UNRESOLVED_LAMBDA_PARAM_SHAPE } from "../util/unresolved-lambda-param.js";
import { enumArms } from "./lower-enum-match.js";
import {
  catalogueString,
  permissionByRuntime,
  subdomainNamed,
  subdomainPermissions,
} from "./lower-permissions.js";
import { lowerStatement } from "./lower-stmt.js";
import {
  COMMAND_TYPE,
  cstText,
  type Env,
  findAmbientEnumForValue,
  findApiOperations,
  findApiRouteOperation,
  findDomainServiceByName,
  findEntityByName,
  findFunctionInEnv,
  findOperationInEnv,
  findPayloadByName,
  findPortByName,
  findValueObjectByName,
  homeEnv,
  inAggregate,
  inheritedFunction,
  isOkArm,
  lowerArmType,
  lowerCandidate,
  lowerType,
  markUnchecked,
  matchedType,
  SERVED_TYPE,
  USER_SHAPE_NAME,
  withLocal,
  writtenIn,
} from "./lower-types.js";
import { originFor } from "./origin.js";
import { matchRepoRead } from "./repo-read.js";

/** Synthetic entity name used to type the `currentUser` magic
 *  identifier.  Member access on the user shape resolves through
 *  `env.user.fields` rather than the bounded-context namespace, so
 *  the name doesn't collide with any user-declared aggregate / part. */

/** Synthetic entity name used to type an ambient resource handle.  A
 *  `.verb(...)` call on a ref of this type lowers to a `resource-op`;
 *  the name carries no members of its own. */
const RESOURCE_HANDLE_SHAPE = "__ResourceHandle";

// ── Ambient root-level enum index ─────────────────────────────────────
// Root-level (`enum X { … }` outside any `context`) enums are an ambient
// shared kernel — every context in the import graph may reference their
// values by bare name (`priority: Normal`).  Enrichment folds them into
// each context's `enums`, but that runs AFTER lowering, and in a
// multi-file project the enum lives in a different document than the
// context being lowered, so `resolveBareName`'s context-member scan can't
// see it.  Without this, `Normal` lowers to `refKind: "unknown"` and
// renders as a bare, undefined identifier (`priority: Normal`) instead of
// the qualified const (`priority: Priority.Normal`).
//
// `lowerProject` collects the project-global value→enum index once (across
// every document) and installs it here before lowering any body.  It's a
// fallback only — context-local enums still win — and lowering is a
// synchronous single pass, so the scoped index is safe.
//
// The value maps to EVERY root enum declaring the name, in declaration order,
// not just the first (F-022).  First-wins collapsed two enums that share a
// member name (`OrderStatus { Draft, … }` + `InvoiceStatus { Draft, … }`)
// onto the first declaration, so `status: InvoiceStatus = Draft` lowered to
// `OrderStatus.Draft` — and the qualified escape hatch `InvoiceStatus.Draft`
// did not work either, because it checked this index for equality.  Keeping
// every candidate lets the SITE's expected type pick (see
// `retargetEnumValue`), and lets `loom.ambiguous-enum-value` report the
// genuinely context-free case instead of silently picking.
let ambientEnumIndex: ReadonlyMap<string, readonly string[]> = new Map();

/** The files of the project, and every enum any of their contexts declares or
 *  uses from a built-in library, by value.  A `test e2e` body stands in no
 *  context and calls several, so an enum of any of them may name its values. */
let projectRoots: readonly AstNode[] = [];
let projectEnumIndex: ReadonlyMap<string, readonly string[]> | undefined;

export function setProjectRoots(roots: readonly AstNode[]): void {
  projectRoots = roots;
  projectEnumIndex = undefined;
}

function projectEnumOwnersFor(name: string): readonly string[] {
  if (!projectEnumIndex) {
    const index = new Map<string, string[]>();
    const declared = projectRoots.flatMap((r) => AstUtils.streamAllContents(r).toArray());
    for (const n of [...declared, ...builtinsUsedIn(projectRoots)]) {
      if (isEnumDecl(n)) for (const v of n.values) pushCandidate(index, v.name, n.name);
    }
    projectEnumIndex = index;
  }
  return projectEnumIndex.get(name) ?? [];
}

export function setAmbientEnumIndex(index: ReadonlyMap<string, readonly string[]>): void {
  ambientEnumIndex = index;
}

// Project-global `label(…)` / `plural(…)` resolution index — every type a
// model-text path may name, over every document of the project.  Installed by
// `lowerProject` before any body is lowered (same posture as
// `ambientEnumIndex`).  The validator resolves through the SAME
// `src/language/model-text.ts`, so a path it accepted lowers to the key it
// checked.
let modelTextIndex: { index: ModelTextIndex; roots: readonly AstNode[] } = {
  index: new Map(),
  roots: [],
};

export function setModelTextIndex(index: ModelTextIndex, roots: readonly AstNode[]): void {
  modelTextIndex = { index, roots };
}

// Project-global index of TOP-LEVEL (ambient) helper `function`s, name →
// decl.  Installed once by `lowerModel` before any body is
// lowered (single synchronous pass, so the module-global is safe — same
// posture as `ambientEnumIndex`).  A call to one of these inlines its
// expression body at the call site (`inlineTopLevelFn`), so it needs no
// owning aggregate.  Only expression-form functions are indexed usefully;
// block-form at top level is rejected by the validator.
let topLevelFnIndex: ReadonlyMap<string, FunctionDecl> = new Map();

export function setTopLevelFnIndex(index: ReadonlyMap<string, FunctionDecl>): void {
  topLevelFnIndex = index;
}

/** Map a resource verb's declared result to a `TypeIR`.  `json`/`json?`
 *  → the `json` primitive (optional wrapped); `void`/unknown → a string
 *  placeholder (the value is unused at a void call site). */
function verbResultType(verbDef: ResourceVerbDef | undefined): TypeIR {
  if (!verbDef) return { kind: "primitive", name: "string" };
  switch (verbDef.result) {
    case "json":
      return { kind: "primitive", name: "json" };
    case "json?":
      return { kind: "optional", inner: { kind: "primitive", name: "json" } };
    case "string":
      return { kind: "primitive", name: "string" };
    case "string[]":
      return { kind: "array", element: { kind: "primitive", name: "string" } };
    case "QueueStats":
      return { kind: "entity", name: QUEUE_STATS_TYPE, declKind: "payload" };
    default:
      return { kind: "primitive", name: "string" };
  }
}

// ---------------------------------------------------------------------------
// Expressions
// ---------------------------------------------------------------------------

function lowerBinaryChain(chain: BinaryChain, env: Env): ExprIR {
  // `??` is its own precedence band (`CoalesceExpr`), so a chain carrying it
  // carries NOTHING else — desugar the whole chain before the arithmetic fold.
  if (chain.ops[0] === "??") return lowerCoalesceChain(chain, env);
  // The fold's types are the single typing pass's (M-T5.47): each step's
  // operand and result types, ELABORATED — a bare literal beside a money /
  // long / decimal operand already promoted, an ambiguous enum value already
  // retargeted against the other side.  Lowering only applies the matching
  // IR rewrites (the promoted literal kind, the `convert` a concat operand
  // needs, the retargeted enum ref) and stamps the types; it decides none.
  const typing = typingFor(chain);
  const folds = typing.foldsAt(chain) ?? [];
  let acc = promoteLiteral(chain.head, lowerExpr(chain.head, env), typing);
  for (let i = 0; i < chain.ops.length; i++) {
    // Narrowing, not widening: `??` is the one grammar operator with no `BinOp`
    // counterpart, and `lowerCoalesceChain` above has already claimed every
    // chain that carries it (the band is homogeneous), so nothing reaching this
    // fold can be `??`.
    const op = irOperator(chain.ops[i]!);
    const rhsExpr = chain.rest[i]!;
    const fold = folds[i];
    let accType = fold ? irType(fold.left, contextAround(chain, env)) : passType(chain.head, env);
    let rhsType = fold ? irType(fold.right, contextAround(chain, env)) : passType(rhsExpr, env);
    let rhsIR = promoteLiteral(rhsExpr, lowerExpr(rhsExpr, env), typing);
    // Implicit `string + X` concat: wrap the non-string operand in a
    // `convert` IR so backends emit `String(x)` / `x.ToString()` /
    // `to_string(x)` per their existing renderConvert dispatch —
    // identical to what the explicit `string(x)` form would produce.
    // Two REPRESENTATION rules (M-T5.47 §D7) decide when no conversion is
    // needed: a text-context concatenation (a toast message renders every part
    // as text), and an `X id` in a ui body (on every frontend the id IS its
    // wire string).
    const noConvert = (t: TypeIR): boolean =>
      fold?.textConcat === true || (env.ui === true && t.kind === "id");
    if (op === "+") {
      const lStr = accType.kind === "primitive" && accType.name === "string";
      const rStr = rhsType.kind === "primitive" && rhsType.name === "string";
      if (fold?.textConcat) {
        // left as written
      } else if (
        lStr &&
        !rStr &&
        !noConvert(rhsType) &&
        isImplicitlyStringifiableIR(rhsType, env)
      ) {
        rhsIR = wrapForStringConcat(rhsIR, rhsType);
        rhsType = { kind: "primitive", name: "string" };
      } else if (
        rStr &&
        !lStr &&
        !noConvert(accType) &&
        isImplicitlyStringifiableIR(accType, env)
      ) {
        acc = wrapForStringConcat(acc, accType);
        accType = { kind: "primitive", name: "string" };
      }
    }
    // Cross-type the operands: a comparison is the one contextual site with no
    // declared slot to read, so each side supplies the other's expected type.
    // `status == Draft` / `when status == Draft` resolve the bare value against
    // the FIELD's enum instead of whichever enum declared `Draft` first
    // (F-022).  Both directions, so `Draft == status` reads the same.
    const leftRetargeted = retargetEnumValue(acc, rhsType);
    rhsIR = retargetEnumValue(rhsIR, accType.kind === "array" ? accType.element : accType);
    acc = leftRetargeted;
    accType = enumTypeOfRef(acc) ?? accType;
    rhsType = enumTypeOfRef(rhsIR) ?? rhsType;
    const resultType = fold ? irType(fold.result, contextAround(chain, env)) : rhsType;
    if (op === "+" && accType.kind === "array") {
      acc = {
        kind: "method-call",
        receiver: acc,
        member: LIST_PLUS_ITEM,
        args: [rhsIR],
        receiverType: accType,
        isCollectionOp: true,
        resultType,
      };
      continue;
    }
    acc = {
      kind: "binary",
      op,
      left: acc,
      right: rhsIR,
      leftType: accType,
      rightType: rhsType,
      resultType,
    };
  }
  return acc;
}

/** `ir` — the lowering of `expr` — rewritten to the literal kind the typing
 *  pass ELABORATED it to (a bare `1` beside a money operand is `lit money`). */
function promoteLiteral(expr: Expression, ir: ExprIR, typing: TypingSession): ExprIR {
  if (!isIntLit(expr) && !isDecLit(expr)) return ir;
  const t = typing.typeAt(expr);
  if (t?.kind !== "primitive" || t.name === (isIntLit(expr) ? "int" : "decimal")) return ir;
  return tryPromoteNumericLit(expr, t.name) ?? ir;
}

/** A node type from the single pass, in IR vocabulary — with the one
 *  REPRESENTATION rule the IR has always applied: a bare `null` (the pass's
 *  `never?`) carries the `string` placeholder, as every emitter expects.
 *  `here` is the context whose code reads the type. */
function irType(t: Ty, here: BoundedContext | undefined): TypeIR {
  if (t.kind === "optional" && t.inner.kind === "never")
    return { kind: "primitive", name: "string" };
  // …and the empty list literal (the pass's `never[]`) its `string[]`.
  if (t.kind === "array" && t.element.kind === "never")
    return { kind: "array", element: { kind: "primitive", name: "string" } };
  return toTypeIR(t, here);
}

/** The context whose code `node` is: the env's, else the one it is written in. */
function contextAround(node: AstNode, env: Env | undefined): BoundedContext | undefined {
  return env ? env.ctx : AstUtils.getContainerOfType(node, isBoundedContext);
}

/** The type an expression the typing pass could not resolve carries in the
 *  IR.  Only a model that fails validation holds one: every such read is
 *  recorded (`recordUnresolved`) and `validateLoomModel` refuses the model
 *  with `loom.unresolved-type`, so no emitter ever sees it. */
const UNRESOLVED_PLACEHOLDER: TypeIR = { kind: "primitive", name: "string" };

/** The reads of unresolved types the current lowering has made, keyed by node
 *  so a node read twice is reported once.  Set by `collectUnresolvedTypes`. */
let unresolvedSink: Map<AstNode, UnresolvedTypeSite> | undefined;

/** Run `lower` and collect every read it made of an expression the typing pass
 *  left unresolved.  Re-entrant: an inner collection is folded into the outer. */
export function collectUnresolvedTypes<T>(lower: () => T): {
  result: T;
  sites: UnresolvedTypeSite[];
} {
  const outer = unresolvedSink;
  const sink = new Map<AstNode, UnresolvedTypeSite>();
  unresolvedSink = sink;
  try {
    const result = lower();
    return { result, sites: innermost(sink) };
  } finally {
    unresolvedSink = outer;
    if (outer) for (const [n, site] of sink) outer.set(n, site);
  }
}

/** The recorded sites with no other recorded site inside them: an unresolved
 *  member makes its whole chain unresolved, and the member is the one to
 *  report. */
function innermost(sink: Map<AstNode, UnresolvedTypeSite>): UnresolvedTypeSite[] {
  const enclosing = new Set<AstNode>();
  for (const node of sink.keys()) {
    for (let up = node.$container; up; up = up.$container) if (sink.has(up)) enclosing.add(up);
  }
  return [...sink].filter(([n]) => !enclosing.has(n)).map(([, site]) => site);
}

function recordUnresolved(node: AstNode, cause: string): TypeIR {
  if (unresolvedSink && !unresolvedSink.has(node)) {
    const origin = originFor(node);
    unresolvedSink.set(node, {
      text: (node.$cstNode?.text ?? node.$type).replace(/\s+/g, " ").slice(0, 80),
      cause,
      ...(origin ? { origin } : {}),
    });
  }
  return UNRESOLVED_PLACEHOLDER;
}

/** The type the single typing pass recorded for `node` — a postfix suffix (the
 *  receiver type AFTER it), an assignment target, or any expression — copied
 *  into the IR.  Lowering infers nothing itself: it reads the pass's answer
 *  and nothing else.  A node the pass left `unknown` (or never reached) is
 *  recorded, and the model it sits in fails validation. */
export function passType(node: AstNode | undefined, env?: Env): TypeIR {
  if (!node) return UNRESOLVED_PLACEHOLDER;
  const t = passSynth(node, env);
  if (!t) return recordUnresolved(node, "unreached");
  // `not-a-value` is a declaration's NAME read where a chain starts
  // (`Orders` in `Orders.getById(…)`): no value, nothing to type.
  if (t.kind === "unknown") {
    return t.cause === "not-a-value" ? UNRESOLVED_PLACEHOLDER : recordUnresolved(node, t.cause);
  }
  return irType(t, contextAround(node, env));
}

/** The pass's type for `node` when it resolved one, else `undefined` — never
 *  the placeholder `passType` falls back to, and never recording an
 *  unresolved read (the caller still asks `passType` for that). */
function resolvedPassType(node: AstNode, env: Env): TypeIR | undefined {
  const t = passSynth(node, env);
  if (!t || t.kind === "unknown" || t.kind === "slot") return undefined;
  return irType(t, contextAround(node, env));
}

/** `passType` without recording an unresolved read: for an observer asking
 *  the same question lowering asks (the typing differential), which must not
 *  add reads lowering never made. */
export function passTypeUnrecorded(node: AstNode, env?: Env): TypeIR {
  const sink = unresolvedSink;
  unresolvedSink = undefined;
  try {
    return passType(node, env);
  } finally {
    unresolvedSink = sink;
  }
}

/** The pass's type for `node` — typed against the aggregate being lowered
 *  when `node` sits in a CONTEXT-level `filter` / `stamp` (one AST, one typing
 *  per aggregate it lands on). */
function passSynth(node: AstNode, env: Env | undefined): Ty | undefined {
  const typing = typingFor(node);
  const t = (env?.aggregate && typing.synthAtFor(node, env.aggregate)) || typing.synthAt(node);
  // A chain built during lowering from another chain's leading suffixes (a
  // hoisted read, `hoist-reads.ts`) was never typed itself; its type is the
  // receiver type after its last suffix, which the pass did record.
  if (!t && isPostfixChain(node) && node.suffixes.length > 0) {
    return typing.synthAt(node.suffixes[node.suffixes.length - 1]!);
  }
  return t;
}

/** An assignment / call target's receiver chain as the pass typed it:
 *  `this`'s type, then the type after each data segment. */
export function passTargetSteps(lv: AstNode): TypeIR[] {
  const here = contextAround(lv, undefined);
  return (typingFor(lv).lvalueStepsAt(lv) ?? []).map((t) => irType(t, here));
}

/**
 * Lower a nullish-coalescing chain (`a ?? b ?? c`) to `coalesce` nodes,
 * RIGHT-associative like every other language's `??`, so the fold runs from
 * the tail inwards:
 *
 *     a ?? b ?? c   →  coalesce(a, coalesce(b, c))
 *
 * A real node, not a ternary with a shared operand: every renderer and every
 * IR rewrite (`mapExprChildren`) carries it as one, so the left operand is
 * evaluated once and the fallback only when it is absent on every target.
 */
function lowerCoalesceChain(chain: BinaryChain, env: Env): ExprIR {
  const operands = [chain.head, ...chain.rest];
  // A bare numeric literal fallback takes the numeric type of the operand it
  // stands in for (`decimal? ?? 0` is a decimal `0`): both operands must share
  // one type on the nominally-typed backends (`upper ?? 0` does not compile
  // when `upper` is a `BigDecimal`).
  const lowerFallback = (i: number): ExprIR => {
    const lowered = lowerExpr(operands[i]!, env);
    const prev = passType(operands[i - 1]!, env);
    const anchor = prev.kind === "optional" ? prev.inner : prev;
    return anchor.kind === "primitive"
      ? (tryPromoteNumericLit(operands[i]!, anchor.name) ?? lowered)
      : lowered;
  };
  let acc = lowerFallback(operands.length - 1);
  for (let i = operands.length - 2; i >= 0; i--) {
    const left = i === 0 ? lowerExpr(operands[i]!, env) : lowerFallback(i);
    acc = { kind: "coalesce", left, fallback: acc, leftType: passType(operands[i]!, env) };
  }
  return acc;
}

/** Walk a PostfixChain's suffixes left-to-right, lowering each to its
 *  IR shape.  Handles two probes that fire only when the head + first
 *  suffix together form a magic pattern: `permissions.<name>` (rewrites
 *  to a string literal) and `Aggregate.create(...)` (factory call). */
function lowerPostfixChain(chain: PostfixChain, env: Env): ExprIR {
  // A typed page link (`Board()`, `Customers.Detail(c.id)`) is the page's
  // route with each `:placeholder` filled by the argument the page declares
  // for it — a plain string every frontend already renders as a link target.
  if (env.ui) {
    const link = resolvePageLink(chain);
    if (link) return lowerPageLink(link, env);
  }
  // A repository read hoisted ahead of its workflow / handler statement
  // (`hoist-reads.ts`): the read is the local that holds its value, and the
  // suffixes after the read apply to it.
  const hoisted = env.hoistedReads?.get(chain);
  if (hoisted) {
    let recv = resolveNameRef(hoisted, env, chain);
    let recvType = env.locals.get(hoisted)?.type ?? UNRESOLVED_PLACEHOLDER;
    for (const s of chain.suffixes.slice(1)) {
      const out = applySuffixToRecv(recv, recvType, s, env);
      recv = out.recv;
      recvType = out.recvType;
    }
    return recv;
  }
  // Probe: a repository READ in a `reading` domain-service body
  // (domain-services.md rev. 4) — `Accounts.byHolder(h)` /
  // `Accounts.find/all(...)`.  Fires only when `env.serviceRepos` is
  // set (i.e. we are lowering a domain-service operation) and the whole chain
  // matches a recognised repository read.  Lowers to a fully-resolved
  // `repo-read` Call so a backend renders a real repository call without
  // re-recognising the AST.  A repository WRITE does NOT match here (it falls
  // through to the generic method-call and the validator's repo-write gate).
  if (env.serviceRepos) {
    const read = matchRepoRead(chain, env.serviceRepos, queryNamesOf(env.ctx));
    if (read) {
      const aggName = read.repo.aggregate?.ref?.name ?? "Unknown";
      const args = read.args.map((a) => lowerExpr(a, env));
      // Carry the criterion / retrieval identity through, mirroring the
      // workflow `repo-run` path: a criterion `find` / `all`
      // rides a synthesized `findAllBy<Criterion>` retrieval (materialised
      // by the enrich pass from the criterion body), an `all(<Retrieval>)` rides
      // the referenced retrieval.  The backend renders THAT retrieval method, so
      // the criterion actually filters the query instead of being dropped for a
      // whole-table read.
      const retrievalName =
        read.retrievalName ?? (read.criterionName ? `findAllBy${read.criterionName}` : undefined);
      const callIR: ExprIR = {
        kind: "call",
        callKind: "repo-read",
        name: read.method,
        args,
        repoRead: {
          repo: read.repo.name,
          aggregate: aggName,
          method: read.method,
          op: read.op,
          ...(retrievalName ? { retrievalName } : {}),
          ...(read.criterionName ? { synthCriterion: { name: read.criterionName } } : {}),
          ...(read.key ? { key: read.key } : {}),
          ...(read.bypassRead ? { bypassRead: read.bypassRead } : {}),
          ...read.listBypass,
        },
      };
      return callIR;
    }
  }
  // Probe: `<Subdomain>.permissions.<name>` — another subdomain's permission
  // (row 373).  `Sales.X` names a context member; `Sales.permissions.x` a
  // permission: the segment after the head decides.
  const [p0, second] = chain.suffixes;
  if (
    p0 &&
    second &&
    isMemberSuffix(p0) &&
    !p0.call &&
    p0.member === "permissions" &&
    isMemberSuffix(second) &&
    !second.call &&
    isNameRef(chain.head) &&
    !env.locals.has(chain.head.name)
  ) {
    const sub = subdomainNamed(chain, chain.head.name);
    if (sub) {
      const decl = subdomainPermissions(sub).find((d) => d.name === second.member);
      let recv: ExprIR = decl
        ? lit("string", decl.runtimeString)
        : unknownPermissionLit(second.member, chain);
      let recvType: TypeIR = { kind: "primitive", name: "string" };
      for (let i = 2; i < chain.suffixes.length; i++) {
        const out = applySuffixToRecv(recv, recvType, chain.suffixes[i]!, env);
        recv = out.recv;
        recvType = out.recvType;
      }
      return recv;
    }
  }
  // Probe: `permissions.<name>` — first suffix is a non-call MemberSuffix
  // and the head is a `NameRef("permissions")`, and the enclosing
  // module declared a permissions catalogue.  Rewrites to a plain
  // string literal carrying the resolved runtime string.
  const first = chain.suffixes[0];
  if (
    first &&
    isMemberSuffix(first) &&
    !first.call &&
    isNameRef(chain.head) &&
    chain.head.name === "permissions" &&
    env.modulePermissions
  ) {
    const decl = env.modulePermissions.find((d) => d.name === first.member);
    let permIR: ExprIR;
    if (decl) {
      permIR = lit("string", decl.runtimeString);
    } else {
      // Unknown permission name — leave a sentinel string so the
      // validator surfaces a clear diagnostic; downstream rendering
      // still has a typed expression.
      permIR = unknownPermissionLit(first.member, chain);
    }
    let recv = permIR;
    let recvType: TypeIR = { kind: "primitive", name: "string" };
    for (let i = 1; i < chain.suffixes.length; i++) {
      const out = applySuffixToRecv(recv, recvType, chain.suffixes[i]!, env);
      recv = out.recv;
      recvType = out.recvType;
    }
    return recv;
  }
  // Probe: `served.<member>`, `command.<member>` and `currentUser.copy` in an `observe` body,
  // where `command` is bound (`src/util/observe-ambient.ts`).  `command.<m>`
  // is a typed member of the invocation; `currentUser.copy` is its own ref,
  // not a principal member: it is null with no principal bound, so it
  // threads no principal.
  if (
    first &&
    isMemberSuffix(first) &&
    !first.call &&
    isNameRef(chain.head) &&
    env.locals.get(COMMAND_NAME)?.kind === "command" &&
    ((chain.head.name === COMMAND_NAME && isCommandMember(first.member)) ||
      (chain.head.name === SERVED_NAME &&
        env.locals.get(SERVED_NAME)?.kind === "served" &&
        isServedMember(first.member)) ||
      (chain.head.name === "currentUser" && first.member === PRINCIPAL_COPY_MEMBER))
  ) {
    let recv: ExprIR;
    let recvType: TypeIR;
    if (chain.head.name === SERVED_NAME) {
      recvType = { kind: "primitive", name: SERVED_MEMBERS[first.member as ServedMember] };
      recv = {
        kind: "member",
        receiver: { kind: "ref", name: SERVED_NAME, refKind: "served", type: SERVED_TYPE },
        member: first.member,
        receiverType: SERVED_TYPE,
        memberType: recvType,
      };
    } else if (chain.head.name === COMMAND_NAME) {
      recvType = { kind: "primitive", name: COMMAND_MEMBERS[first.member as CommandMember] };
      recv = {
        kind: "member",
        receiver: { kind: "ref", name: COMMAND_NAME, refKind: "command", type: COMMAND_TYPE },
        member: first.member,
        receiverType: COMMAND_TYPE,
        memberType: recvType,
      };
    } else {
      recvType = { kind: "optional", inner: { kind: "primitive", name: "json" } };
      recv = {
        kind: "ref",
        name: PRINCIPAL_COPY_MEMBER,
        refKind: "principal-copy",
        type: recvType,
      };
    }
    for (let i = 1; i < chain.suffixes.length; i++) {
      const out = applySuffixToRecv(recv, recvType, chain.suffixes[i]!, env);
      recv = out.recv;
      recvType = out.recvType;
    }
    return recv;
  }
  // Named policy-function CALL at the chain head (`IsManager()` /
  // `CanApprove(amount)`, auth) — inline the ambient predicate body with
  // the call arguments, then apply any trailing suffixes.  Handled here (not
  // via the `recv.kind === "ref"` call branch below) because a PARAMETERLESS
  // policy function resolves eagerly to its inlined body in `resolveNameRef`,
  // so by the time a `()` suffix is applied the head is no longer a callable
  // ref — the criterion path has the same latent shape but is never called
  // with parens, whereas a policy function always is.
  if (isNameRef(chain.head) && first && isCallSuffix(first)) {
    const pf = findPolicyFnInEnv(env, chain.head.name);
    if (pf) {
      const args = boundArgs(first).map((a) => lowerExpr(a.value, env));
      let recv: ExprIR = inlinePolicyFn(pf, args, env);
      let recvType: TypeIR = { kind: "primitive", name: "bool" };
      for (let i = 1; i < chain.suffixes.length; i++) {
        const out = applySuffixToRecv(recv, recvType, chain.suffixes[i]!, env);
        recv = out.recv;
        recvType = out.recvType;
      }
      return recv;
    }
    // Parameterless criterion CALL (`StillOpen()`) — the exact analogue of the
    // policy-fn case above.  `resolveNameRef` eagerly inlines a *bare*
    // parameterless criterion to its boolean body, so if we lowered the head
    // first (line below) the trailing `()` suffix would be applied to that
    // already-inlined `binary` body and collapse into a spurious free `call`
    // — reported as non-queryable in a retrieval/find `where`.  Inline
    // here instead so `where: StillOpen()` lowers identically to `where:
    // StillOpen`.  Parameterised criteria keep their existing `ref` + suffix
    // path (they aren't eagerly inlined); `Repo.all(...)` reads never reach
    // here (matchRepoRead above intercepts them at the chain head).
    const crit = findCriterionInEnv(env, chain.head.name);
    if (crit && crit.params.length === 0) {
      let recv: ExprIR = inlineCriterion(crit, [], env);
      let recvType: TypeIR = { kind: "primitive", name: "bool" };
      for (let i = 1; i < chain.suffixes.length; i++) {
        const out = applySuffixToRecv(recv, recvType, chain.suffixes[i]!, env);
        recv = out.recv;
        recvType = out.recvType;
      }
      return recv;
    }
  }
  let recv = lowerExpr(chain.head, env);
  let recvType = passType(chain.head, env);
  const columnEnd = optionalColumnTest(chain);
  let column: { read: ExprIR; type: TypeIR } | undefined;
  for (const [i, s] of chain.suffixes.entries()) {
    if (i === columnEnd) {
      column = { read: structuredClone(recv), type: recvType };
      if (recvType.kind === "optional") recvType = recvType.inner;
      // Behind its null test the column reads as present, as a hand-written
      // guard's does.
      if (recv.kind === "member") recv = { ...recv, memberType: recvType };
      else if (recv.kind === "ref") recv = { ...recv, type: recvType };
    }
    const out = applySuffixToRecv(recv, recvType, s, env);
    recv = out.recv;
    recvType = out.recvType;
  }
  return column ? presentAnd(column.read, column.type, recv) : recv;
}

/** `(<column> != null && <test>)`: a text test over an optional column, false
 *  for a row with an empty value (`language/optional-column-test.ts`). */
function presentAnd(column: ExprIR, type: TypeIR, test: ExprIR): ExprIR {
  const bool: TypeIR = { kind: "primitive", name: "bool" };
  const present: ExprIR = {
    kind: "binary",
    op: "!=",
    left: column,
    right: lit("null", "null"),
    leftType: type,
    rightType: type,
    resultType: bool,
  };
  return {
    kind: "paren",
    inner: {
      kind: "binary",
      op: "&&",
      left: present,
      right: test,
      leftType: bool,
      rightType: bool,
      resultType: bool,
    },
  };
}

/** GUARDED OPTIONAL RECEIVER — unwrap one `optional` level for an INTRINSIC call.
 *
 *  `loom.nullable-receiver` tells the author to guard the deref —
 *  `x != null ? x.trim() : …` — and `checkIntrinsicCalls` unwraps a `T?`
 *  receiver before consulting the intrinsic catalogue for exactly that reason.
 *  The LOWERER did not.  It stamped the `method-call`'s `receiverType` as the
 *  `optional` WRAPPER, and every backend's intrinsic dispatch keys off
 *  `receiverType.kind === "primitive"` — so the guarded call missed the
 *  intrinsic snippet table and fell out of the bottom of `renderMethodCall` as
 *  a verbatim `.<member>(…)`:  `this._note2.toUpper()` (node),
 *  `this.note2.toUpper()` (java), `self._note2.to_upper()` (python),
 *  `record.note2.to_upper()` (elixir) — none of which compile — and on .NET the
 *  fallback's `upperFirst` spelling `ToUpper()`, culture-sensitive where the
 *  table's contract is the invariant `ToUpperInvariant()`.  The validator was
 *  recommending a form that does not work (2026-09-03 language-docs audit, F2).
 *
 *  Unwrapping restores the whole intrinsic path — snippet table, catalogue
 *  RESULT type (`memberType` fell to its `string` default on an `optional`),
 *  and the `isCollectionOp` disambiguation, which without it read a guarded
 *  `s.contains(x)` on a `string?` as a COLLECTION op rather than the string
 *  intrinsic.
 *
 *  Narrow on purpose — the same three conditions `checkIntrinsicCalls` uses:
 *  a single `optional` level over a PRIMITIVE, in CALL form, whose member is a
 *  catalogue row (plus `string.matches`, which is not a catalogue row but derefs
 *  its receiver identically and is rendered off the very same `primitive`
 *  check).  Anything else keeps the wrapper, so no other member access changes
 *  shape.  Whether the deref is SAFE stays the author's problem and the
 *  validator's: an UNGUARDED `note2.toUpper()` is still rejected by
 *  `loom.nullable-receiver` before it can reach here.  This decides
 *  only how the deref renders once it is allowed through. */
function unwrapGuardedIntrinsicReceiver(recvType: TypeIR, suffix: PostfixSuffix): TypeIR {
  if (recvType.kind !== "optional" || isCallSuffix(suffix)) return recvType;
  const inner = recvType.inner;
  if (inner.kind !== "primitive") return recvType;
  const ms = suffix as MemberSuffix;
  if (!ms.call) return recvType;
  const isStringMatches = inner.name === "string" && ms.member === "matches";
  return intrinsicFor(inner.name, ms.member) !== undefined || isStringMatches ? inner : recvType;
}

/** `snapshot(row)` / `snapshot(row, since: prior)` / `changes(a, b)` — the
 *  stdlib calls over an aggregate's snapshot record.  `undefined` when the
 *  operands are not what the call takes (the validator names that case from
 *  the plain free call it falls back to). */
function lowerSnapshotCall(
  name: string,
  callArgs: readonly { value: AstNode }[],
  args: ExprIR[],
  argNames: (string | undefined)[],
  env: Env,
): { recv: ExprIR; recvType: TypeIR } | undefined {
  const fn = name === SNAPSHOT_FN ? "snapshot" : "changes";
  // `snapshot` names its aggregate by its row; `changes` by whichever operand
  // is a snapshot (the earlier one may be `none`, a first snapshot).
  let aggregate: string | undefined;
  for (const a of callArgs) {
    const operand = passType(a.value, env);
    const base = operand.kind === "optional" ? operand.inner : operand;
    if (base.kind !== "entity") continue;
    aggregate = fn === "snapshot" ? base.name : snapshotAggregateOf(base.name);
    if (aggregate) break;
  }
  if (!aggregate) return undefined;
  const resultType: TypeIR =
    fn === "snapshot"
      ? { kind: "entity", name: snapshotTypeName(aggregate), declKind: "synthetic" }
      : {
          kind: "array",
          element: { kind: "entity", name: AUDIT_FIELD_CHANGE_TYPE, declKind: "synthetic" },
        };
  return {
    recv: {
      kind: "call",
      callKind: "free",
      name,
      args,
      ...(argNames.some((n) => n !== undefined) ? { argNames } : {}),
      resultType,
      stdlibSnapshot: { fn, aggregate },
    },
    recvType: resultType,
  };
}

/** Apply one postfix suffix to a receiver IR + type — `MemberSuffix`
 *  becomes either a `member` (no call) or `method-call` IR; `CallSuffix`
 *  collapses the receiver into a free / function / VO-ctor `call` IR
 *  when the receiver is a bare `NameRef`, otherwise a `<expr>` call. */
function applySuffixToRecv(
  recv: ExprIR,
  declaredRecvType: TypeIR,
  suffix: PostfixSuffix,
  env: Env,
): { recv: ExprIR; recvType: TypeIR } {
  const recvType = unwrapGuardedIntrinsicReceiver(declaredRecvType, suffix);
  if (isCallSuffix(suffix)) {
    // Hoist `style:` named arg the same way builder-call form does, so
    // both `Container { style: {...}, ... }` and `Container(style: {...}, ...)`
    // surface the same IR shape downstream.
    const styleHoist = hoistStyleArg(boundArgs(suffix), env);
    const callArgs = styleHoist.remainingEntries;
    const args = callArgs.map((a) => asHandlerRef(lowerExpr(a.value, env), env));
    const argNames = callArgs.map((a) => a.name || undefined);
    const named = argNames.some((n) => n !== undefined);
    // When the receiver IR is a `ref` (we lowered a bare NameRef
    // head), produce the same `call` IR the CallExpr branch produces.
    if (recv.kind === "ref") {
      // Parameterised criterion call (`InRegion("EU")`) — inline the
      // predicate body with the call arguments substituted for its
      // parameters.  Produces an ordinary boolean expression.
      const crit = findCriterionInEnv(env, recv.name);
      if (crit) {
        return {
          recv: inlineCriterion(crit, args, env),
          recvType: { kind: "primitive", name: "bool" },
        };
      }
      // Parameterised policy-function call (`CanApprove(cap)`) — inline the
      // ambient predicate body with the call arguments substituted (auth).
      const policyFn = findPolicyFnInEnv(env, recv.name);
      if (policyFn) {
        return {
          recv: inlinePolicyFn(policyFn, args, env),
          recvType: { kind: "primitive", name: "bool" },
        };
      }
      const callKind = resolveCallKind(recv.name, env);
      // Top-level (ambient) helper `function` call (stdlib) — inline
      // its expression body with the arguments substituted.  Gated on
      // `callKind === "free"` so a LOCAL member (aggregate/VO/workflow
      // function, operation, VO ctor) of the same name shadows the top-level
      // one; and, running before the duration-builtin check below, a user
      // `function days(...)` shadows the A5 `days()` builtin.
      if (callKind === "free") {
        const topFn = findTopLevelFn(recv.name);
        if (topFn) {
          return {
            recv: inlineTopLevelFn(topFn, args, env),
            recvType: lowerType(topFn.returnType),
          };
        }
      }
      // A5 duration constructor — `days(n)` / `hours(n)` / `minutes(n)`
      // becomes a dedicated `duration` IR node, but ONLY when
      // the name resolved to nothing user-declared (`resolveCallKind`
      // checks user functions / operations / VO ctors first, and the
      // criterion probe above ran before this — so a user `function
      // days(...)` shadows the builtin and lowers as a plain call).
      // Wrong-arity calls fall through to the plain free call; the
      // validator (`loom.duration-arity`) reports them.
      if (callKind === "free" && args.length === 1) {
        const unit = durationUnitOf(recv.name);
        if (unit) {
          return {
            recv: { kind: "duration", unit, amount: args[0]! },
            recvType: { kind: "primitive", name: "duration" },
          };
        }
      }
      if (callKind === "free" && recv.name === MATCHES_FN) {
        const bool: TypeIR = { kind: "primitive", name: "bool" };
        return {
          recv: {
            kind: "call",
            callKind: "free",
            name: recv.name,
            args,
            ...(named ? { argNames } : {}),
            resultType: bool,
            stdlibMatches: true,
          },
          recvType: bool,
        };
      }
      const snapshotCall =
        callKind === "free" && (recv.name === SNAPSHOT_FN || recv.name === CHANGES_FN)
          ? lowerSnapshotCall(recv.name, callArgs, args, argNames, env)
          : undefined;
      if (snapshotCall) return snapshotCall;
      // `typeName(row)` is the row's aggregate name, known here: a string.
      if (callKind === "free" && recv.name === TYPE_NAME_FN && callArgs.length === 1) {
        const row = passType(callArgs[0]!.value, env);
        const base = row.kind === "optional" ? row.inner : row;
        if (base.kind === "entity" && base.declKind === "aggregate") {
          return {
            recv: {
              kind: "literal",
              lit: "string",
              value: base.name,
              ...(isThisRef(callArgs[0]!.value) ? { hostName: true as const } : {}),
            },
            recvType: { kind: "primitive", name: "string" },
          };
        }
      }
      const callIR: ExprIR = {
        kind: "call",
        ...localCallTarget(callKind, recv.name, env),
        name: recv.name,
        // An argument's expected type is the PARAMETER's, so a bare enum value
        // passed to `setStatus(Draft)` is as contextually typed as a field
        // default — retarget it here or it reaches phase (7) looking
        // context-free (F-022).
        args: retargetCallArgs(recv.name, args, named ? argNames : undefined, env),
        ...(named ? { argNames } : {}),
        ...(styleHoist.style ? { style: styleHoist.style } : {}),
      };
      // Result type best-effort — a function returns its declared type, an
      // operation returns its declared return type (an `or`-union for an
      // exception-less op, so a `let x = reserve()` types as the union; the `?`
      // propagation operator builds on this), a value-object ctor returns the
      // VO, everything else keeps the string placeholder.
      let declared: TypeIR | undefined;
      const fn = findFunctionInEnv(env, recv.name);
      if (fn) declared = lowerType(fn.returnType, undefined, env);
      else {
        const op = findOperationInEnv(env, recv.name);
        if (op?.returnType) declared = lowerType(op.returnType, env);
        else {
          // Of two contexts' value objects a page means the one its backend hosts.
          const vo = env.ui
            ? typingFor(suffix).index.find("valueobject", recv.name, suffix)
            : findValueObjectByName(env, recv.name);
          if (vo)
            declared = { kind: "valueobject", name: vo.name, ...foreignContextOf(vo, env.ctx) };
        }
      }
      if (declared) callIR.resultType = declared;
      return { recv: callIR, recvType: declared ?? { kind: "primitive", name: "string" } };
    }
    // `ship(row.id)`: a page action called with the arguments its control supplies.
    if (recv.kind === "action-ref" && !recv.storeName && !recv.callArgs) {
      return { recv: { ...recv, callArgs: args }, recvType: { kind: "primitive", name: "string" } };
    }
    const callIR: ExprIR = {
      kind: "call",
      callKind: "free",
      name: "<expr>",
      args,
      ...(named ? { argNames } : {}),
      ...(styleHoist.style ? { style: styleHoist.style } : {}),
    };
    return { recv: callIR, recvType: { kind: "primitive", name: "string" } };
  }
  // MemberSuffix
  const ms = suffix as MemberSuffix;
  // `<Store>.<member>` — a dotted store reference from a page/component/store
  // body (named-actions-and-stores.md §3, Stage 5).  When the receiver is a
  // bare ref naming an in-scope store, `.field` resolves to a `store-field`
  // ref and `.action(…)` to a `store-action` call, both carrying the store
  // name so backends never re-resolve.  Checked before the generic member /
  // method-call paths so a store name shadows nothing it shouldn't.
  if (recv.kind === "ref" && env.stores?.has(recv.name)) {
    const store = env.stores.get(recv.name) as {
      fields: Map<string, TypeIR>;
      actions: Map<string, { paramType?: TypeIR }>;
    };
    const storeName = recv.name;
    if (ms.call) {
      const written = boundArgs(ms);
      const args = written.map((a) => lowerExpr(a.value, env));
      const argNames = written.map((a) => a.name || undefined);
      const callIR: ExprIR = {
        kind: "call",
        callKind: "store-action",
        name: ms.member,
        args,
        ...(argNames.some((n) => n !== undefined) ? { argNames } : {}),
        storeAction: { store: storeName, action: ms.member },
      };
      // A store action has no return value (it reduces to state); type the
      // call as the unit-ish string placeholder the other void calls use.
      return { recv: callIR, recvType: { kind: "primitive", name: "string" } };
    }
    // A bare `<Store>.<action>` (no call parens) in handler-arg position
    // (`onClick: Cart.clear`) is a store-action HANDLER reference — the store
    // analogue of a page `action-ref` — NOT a field read.  Distinguish it by
    // whether the member names an action; a field name lowers to a store-field
    // ref as before.
    if (store.actions.has(ms.member)) {
      const paramType = store.actions.get(ms.member)?.paramType;
      return {
        recv: {
          kind: "action-ref",
          actionName: ms.member,
          storeName,
          ...(paramType ? { paramType } : {}),
        },
        recvType: { kind: "primitive", name: "string" },
      };
    }
    const fieldType = store.fields.get(ms.member) ?? { kind: "primitive", name: "string" };
    return {
      recv: { kind: "ref", name: ms.member, refKind: "store-field", storeName, type: fieldType },
      recvType: fieldType,
    };
  }
  // `<Api>.<read>(…).data` / `.isLoading` / `.error`: the handle properties
  // of a page's read, which stay on the read as they do on an aggregate-shaped one.
  if (!ms.call && recv.kind === "call" && recv.callKind === "page-api-op") {
    const readType = findApiOperations(recv.pageApiOp.apiName)?.find(
      (o) => o.id === recv.pageApiOp.operationId,
    )?.responseType;
    const rows: TypeIR | undefined =
      readType?.kind === "genericInstance" && readType.ctor === "paged"
        ? { kind: "array", element: readType.arg }
        : readType;
    const memberType: TypeIR | undefined =
      ms.member === "data"
        ? rows
        : ms.member === "isLoading" || ms.member === "isError"
          ? { kind: "primitive", name: "bool" }
          : ms.member === "error"
            ? { kind: "optional", inner: { kind: "primitive", name: "string" } }
            : undefined;
    if (memberType) {
      const handle: TypeIR = { kind: "entity", name: "__QueryHandle__", declKind: "synthetic" };
      return {
        recv: {
          kind: "member",
          receiver: recv,
          member: ms.member,
          receiverType: handle,
          memberType,
        },
        recvType: memberType,
      };
    }
  }
  // `<Api>.<handler>` without parentheses, in a page or component: a named
  // route as a value (`OrgSwitch { mine: DeskApi.myMemberships }`), supplied
  // its arguments by whoever reads it.  A workflow's start route is a form's
  // operand, lowered below.
  if (!ms.call && env.ui && recv.kind === "ref" && recv.refKind === "unknown") {
    const route = findApiRouteOperation(recv.name, ms.member);
    if (route && !route.startsWorkflow) {
      return {
        recv: routeOpCall(recv.name, route, [], []),
        recvType: route.responseType ?? { kind: "primitive", name: "string" },
      };
    }
  }
  if (ms.call && ms.member === "sortBy" && ms.sorted)
    return lowerMultiKeySort(recv, recvType, ms, env);
  if (ms.call) {
    // For a collection op (`any`/`filter`/`map`/`sum`/…) on an array
    // receiver, lower a lambda arg with the receiver's ELEMENT type bound
    // to its param — so `lines.any(l => l.price + 10.00 > total)` types `l`
    // at the line element and its `.price` money member renders as Decimal
    // arithmetic, not a `String(...)` concat on the placeholder type.
    const collElem = isCollectionOp(ms.member) ? collectionElementType(recvType) : undefined;
    const written = boundArgs(ms);
    const args = written.map((a) =>
      collElem && isLambda(a.value) ? lowerLambda(a.value, env, collElem) : lowerExpr(a.value, env),
    );
    const argNames = written.map((a) => a.name || undefined);
    // `Pricing.quote(args)` — a member call whose receiver resolves to a
    // `domainService` declaration lowers to a Call with `callKind:
    // "domain-service"` and the structured `serviceRef`, so backends emit
    // a real call into the generated service module without re-resolving
    // the receiver (domain-services.md).  Resolution is by bare name —
    // env-local context members first, then the project-global ambient
    // index for a sibling-context service.
    // `Money.zero(c)` — the built-in Money of no amount in currency `c`,
    // lowered to the construction every target already renders.
    if (recv.kind === "ref" && isMoneyZeroCall(recv.name, ms.member) && ms.args[0]) {
      const currency = lowerExprInContext(ms.args[0].value, { kind: "enum", name: CURRENCY }, env);
      const moneyType: TypeIR = { kind: "valueobject", name: MONEY };
      return {
        recv: {
          kind: "call",
          callKind: "value-object-ctor",
          name: MONEY,
          args: [lit("money", "0"), currency],
          argNames: ["amount", "currency"],
          resultType: moneyType,
          moneyZero: true,
        },
        recvType: moneyType,
      };
    }
    if (recv.kind === "ref") {
      const svc = findDomainServiceByName(env, recv.name);
      if (svc) {
        const opDecl = svc.operations.find((o) => o.name === ms.member);
        const callIR: ExprIR = {
          kind: "call",
          callKind: "domain-service",
          name: ms.member,
          args,
          ...(argNames.some((n) => n !== undefined) ? { argNames } : {}),
          serviceRef: { service: svc.name, op: ms.member },
        };
        // Result type is the operation's declared return type (an `or`-union
        // for an exception-less op, so `let x = Pricing.applyCoupon(...)?`
        // propagates the error variant); falls back to string when the op
        // declares no `: T`.
        const declared = opDecl?.returnType ? lowerType(opDecl.returnType, env) : undefined;
        if (declared) callIR.resultType = declared;
        return { recv: callIR, recvType: declared ?? { kind: "primitive", name: "string" } };
      }
      // `PaymentGateway.charge(token: t)` — an operation on a port of this
      // context, the port as receiver (target-language.md §10).
      const callIR = lowerPortCall(env, recv.name, ms.member, args, argNames);
      if (callIR) {
        return {
          recv: callIR,
          recvType: callIR.resultType ?? { kind: "primitive", name: "string" },
        };
      }
    }
    // `s.toInt()` — a parse method on a string is a call into the context's
    // built-in parse service (`parse-methods.ts`), the text as its argument,
    // so every backend renders the service's checks, not a host parser.
    const parse =
      recvType.kind === "primitive" && recvType.name === "string"
        ? parseMethod(ms.member)
        : undefined;
    const parseSvc = parse ? findDomainServiceByName(env, PARSE_SERVICE) : undefined;
    const parseOp = parseSvc?.operations.find((o) => o.name === ms.member);
    if (parseOp?.returnType) {
      const resultType = lowerType(parseOp.returnType, env);
      return {
        recv: {
          kind: "call",
          callKind: "domain-service",
          name: ms.member,
          args: [recv],
          serviceRef: { service: PARSE_SERVICE, op: ms.member },
          resultType,
        },
        recvType: resultType,
      };
    }
    // `<resource>.<verb>(args)` — a verb call on an ambient resource
    // handle lowers to a `resource-op` call.  The verb's
    // capability comes from the resource-verb registry; an unknown verb
    // still lowers (carrying the raw name) so the IR validator can emit
    // a precise diagnostic rather than the lowering silently dropping it.
    // `<apiResource>.<operation>(args)` — a TYPED call on a resource that
    // binds an in-system `api` (M-T4.8).  Resolved against the callee's
    // derived operation set, so the result type is the callee's own response
    // type rather than the untyped `json` the `get`/`post` verbs yield.
    // Checked BEFORE the verb registry: an api-bound resource has no verb
    // vocabulary, and falling through would silently produce an untyped call.
    // `<Api>.<operation>(args)` in a page or component body: a call on an api
    // declaration, resolved against the api's derived operation set.  An
    // unknown operation falls through, and the IR validator names it.
    if (env.ui && recv.kind === "ref" && recv.refKind === "unknown") {
      const call = pageApiOpCall(recv.name, ms.member, args, argNames);
      if (call) {
        const op = findApiOperations(recv.name)?.find((o) => operationCallName(o) === ms.member);
        return {
          recv: call,
          recvType: op?.responseType ?? { kind: "primitive", name: "string" },
        };
      }
    }
    // `<Api>.<handler>(args)`: an explicit `route` of the api, named by the handler it reaches.
    // Only its path and query slots are arguments; a page reaches it as a link.
    if (env.ui && recv.kind === "ref" && recv.refKind === "unknown") {
      const route = findApiRouteOperation(recv.name, ms.member);
      if (route) {
        return {
          recv: routeOpCall(recv.name, route, args, argNames),
          recvType: route.responseType ?? { kind: "primitive", name: "string" },
        };
      }
    }
    if (recv.kind === "ref" && recv.refKind === "resource" && recv.resourceApiName) {
      const remote = remoteApiCall(
        recv.resourceApiName,
        recv.resourceName ?? recv.name,
        ms.member,
        args,
        argNames,
      );
      if (remote) return { recv: remote.call, recvType: remote.resultType };
      // Unknown operation: fall through so the call lowers as a `free` call and
      // the IR validator reports it precisely, rather than lowering silently.
    }
    if (recv.kind === "ref" && recv.refKind === "resource" && recv.resourceKind) {
      const verbDef = findVerb(recv.resourceKind, ms.member);
      const callIR: ExprIR = {
        kind: "call",
        callKind: "resource-op",
        name: ms.member,
        args,
        ...(argNames.some((n) => n !== undefined) ? { argNames } : {}),
        resourceOp: {
          resourceName: recv.resourceName ?? recv.name,
          resourceKind: recv.resourceKind,
          verb: ms.member,
          capability: verbDef?.capability ?? "",
          ...(verbDef?.interfaceOverride ? { interface: verbDef.interfaceOverride } : {}),
          ...(recv.resourceApiName ? { boundApi: recv.resourceApiName } : {}),
        },
      };
      const resultType = verbResultType(verbDef);
      return { recv: callIR, recvType: resultType };
    }
    // A collection op needs a collection receiver.  A string-receiver
    // `contains` is the scalar INTRINSIC, and a member call on a record (an
    // aggregate, entity part or value object) is that record's own operation
    // or function: an operation named `take` or `first` on `Order` is a call
    // to `Order.take`, never `slice`/`Take()` on the instance.  Key the flag
    // off the receiver type so the renderers dispatch accordingly.
    const recvUnwrapped = recvType.kind === "optional" ? recvType.inner : recvType;
    const collectionOp =
      (isCollectionOp(ms.member) || (ms.member === PART_GET && isPartList(recvType))) &&
      recvUnwrapped.kind !== "entity" &&
      recvUnwrapped.kind !== "valueobject" &&
      !(recvType.kind === "primitive" && intrinsicFor(recvType.name, ms.member) !== undefined);
    // `avg(λ)` has NO renderer — it DESUGARS here to
    // `count == 0 ? null : sum(λ) / count`, riding the (now money/decimal-
    // correct) `sum` fold and the money/decimal-safe `/` division.  `numPrim`
    // is `money` when the λ-body types as money, else `decimal`; the whole
    // expression is optional (empty collection → null).  The `recv` is
    // duplicated (structuredClone) across the count/sum reads — both are
    // side-effect-free field reads, and sharing one node object across the
    // tree would double-visit under the marks-recording renderer.
    if (collectionOp && ms.member === "avg") {
      const lam = args[0];
      const bodyT = lam?.kind === "lambda" && lam.body ? bodyTypeOf(lam.body) : undefined;
      const numPrim: TypeIR =
        bodyT?.kind === "primitive" && bodyT.name === "money"
          ? { kind: "primitive", name: "money" }
          : { kind: "primitive", name: "decimal" };
      const countCall = (): ExprIR => ({
        kind: "method-call",
        receiver: structuredClone(recv),
        member: "count",
        args: [],
        receiverType: recvType,
        isCollectionOp: true,
      });
      const sumCall: ExprIR = {
        kind: "method-call",
        receiver: structuredClone(recv),
        member: "sum",
        args,
        receiverType: recvType,
        isCollectionOp: true,
      };
      const cond: ExprIR = {
        kind: "binary",
        op: "==",
        left: countCall(),
        right: { kind: "literal", lit: "int", value: "0" },
        leftType: { kind: "primitive", name: "int" },
        resultType: { kind: "primitive", name: "bool" },
      };
      // Operand types must describe what the SUM and COUNT actually render as,
      // not just the declared result — the typed backends box from the operands
      // (fleet-bug-hunt A2).  `count` is always `int`; `sum` carries the λ body's
      // type, so an INT-bodied λ makes this an int/int division that must widen:
      //   - stamping both operands `int` (with a `decimal` result) makes
      //     `isIntDivWidenedToDecimal` fire, so .NET emits `(decimal)(sum) / count`
      //     and Java `BigDecimal.valueOf(sum).divide(…)` instead of truncating
      //     integer division — an average must never truncate;
      //   - leaving `rightType` unset (as this did) also broke the MONEY-bodied
      //     case on Java: `sum.divide(count, MathContext)` has no `int` overload.
      // TS/Python are fractional either way and stay byte-identical.
      const bodyIsIntegral =
        bodyT?.kind === "primitive" && (bodyT.name === "int" || bodyT.name === "long");
      const div: ExprIR = {
        kind: "binary",
        op: "/",
        left: sumCall,
        right: countCall(),
        leftType: bodyIsIntegral ? { kind: "primitive", name: "int" } : numPrim,
        rightType: { kind: "primitive", name: "int" },
        resultType: numPrim,
      };
      const ternary: ExprIR = {
        kind: "ternary",
        cond,
        // biome-ignore lint/suspicious/noThenProperty: the ternary IR node's branch field is named `then` across the IR
        then: { kind: "literal", lit: "null", value: "null" },
        otherwise: div,
      };
      return { recv: ternary, recvType: { kind: "optional", inner: numPrim } };
    }
    // `implies` closure expansion (authorization.md §6): a
    // `<perms>.contains(permissions.X)` check where `X` is (transitively)
    // implied by broader permissions expands to `contains(X) || contains(P) …`
    // over `X` plus its reverse closure, so holding a broader permission
    // satisfies the gate.  Precomputed at lowering (`impliedBy` on the
    // permission IR); the runtime stays flat membership tests.
    if (collectionOp && ms.member === "contains" && args.length === 1) {
      const arg = args[0];
      const decl =
        arg?.kind === "literal" && arg.lit === "string"
          ? (env.modulePermissions?.find((p) => p.runtimeString === arg.value) ??
            permissionByRuntime(ms, arg.value))
          : undefined;
      if (decl?.impliedBy && decl.impliedBy.length > 0) {
        const bool: TypeIR = { kind: "primitive", name: "bool" };
        const containsFor = (runtime: string): ExprIR => ({
          kind: "method-call",
          receiver: structuredClone(recv),
          member: "contains",
          args: [lit("string", runtime)],
          receiverType: recvType,
          isCollectionOp: true,
        });
        let orExpr = containsFor(decl.runtimeString);
        for (const impl of decl.impliedBy) {
          orExpr = {
            kind: "binary",
            op: "||",
            left: orExpr,
            right: containsFor(impl),
            leftType: bool,
            resultType: bool,
          };
        }
        // Parenthesised so a surrounding `&&` / comparison binds the whole
        // closure, not just its last disjunct.
        return { recv: { kind: "paren", inner: orExpr }, recvType: bool };
      }
    }
    // `<vo>.equals(other)` — VALUE equality, the value-object intrinsic
    // (src/util/value-object-intrinsics.ts).  It lowers to the SAME
    // `binary ==` node a `vo == other` writes, so every backend renders it
    // through its one value-equality leaf (python `==` on the frozen
    // dataclass, java `Objects.equals`, .NET record `==`, elixir `<App>.ValueObject.equal?/2`,
    // node `.equals(…)`) instead of each emitter meeting a `method-call` named
    // `equals` it has no idiom for — python rendered `x.equals(…)` (no such
    // attribute; mypy rejects it) and elixir's test emitter threw.  A value
    // object that declares its OWN `equals` member keeps the ordinary call.
    if (
      args.length === 1 &&
      recvType.kind === "valueobject" &&
      isValueObjectEqualsIntrinsic(
        findValueObjectByName(homeEnv(env, recvType), recvType.name)?.members ?? [],
        ms.member,
      )
    ) {
      const bool: TypeIR = { kind: "primitive", name: "bool" };
      const eq: ExprIR = {
        kind: "binary",
        op: "==",
        left: recv,
        right: args[0]!,
        leftType: recvType,
        rightType: recvType,
        resultType: bool,
      };
      // Parenthesized: the source was a postfix ATOM, the replacement is a
      // low-precedence binary.  Bare, `!berth.equals(o)` rendered
      // `!this.Berth == o` on .NET (CS0023) and `not record.berth == o` on
      // elixir (`not` binds tighter than `==` — ArgumentError at runtime).
      return { recv: { kind: "paren", inner: eq }, recvType: bool };
    }
    // `this.<fn>(args)` / `this.<op>(args)` — an EXPLICIT self-call on an
    // aggregate-local `function` or `operation`.  The bare spelling
    // (`strictfp(x)`) lowers above to a `call` with `callKind: "function"` /
    // `"private-operation"`, which every backend renders against the helper's
    // DEF-SITE name (python `self._strictfp`, java `this.strictfp_`, elixir
    // `strictfp(record, …)`).  The dotted spelling used to fall through to a
    // generic `method-call` on a `this` receiver, so the backends whose def-site
    // name differs from the declared one rendered a member that does not exist
    // (python `AttributeError: 'Ticket' object has no attribute 'strictfp'`,
    // elixir `record.strictfp(x)` on a struct) — the two spellings of one call
    // must produce one IR shape.  A `this.<collectionOp>(…)` (e.g. a VO with a
    // `contains` member) is left to the collection-op path, and an unresolved
    // name stays a `method-call` so the validator can report it.
    if (recv.kind === "this" && !collectionOp) {
      const selfKind = resolveCallKind(ms.member, env);
      if (
        selfKind === "function" ||
        selfKind === "private-operation" ||
        selfKind === "part-operation"
      ) {
        const callIR: ExprIR = {
          kind: "call",
          ...localCallTarget(selfKind, ms.member, env),
          name: ms.member,
          args,
          ...(argNames.some((n) => n !== undefined) ? { argNames } : {}),
        };
        const fn = findFunctionInEnv(env, ms.member);
        const op = fn ? undefined : findOperationInEnv(env, ms.member);
        const declared: TypeIR | undefined = fn
          ? lowerType(fn.returnType, undefined, env)
          : op?.returnType
            ? lowerType(op.returnType, env)
            : undefined;
        if (declared) callIR.resultType = declared;
        return { recv: callIR, recvType: declared ?? { kind: "primitive", name: "string" } };
      }
    }
    // `l.change(q)` on a contained part, whose result the expression goes on with.
    const partCall = partOperationCall(recv, recvType, ms.member, written, env);
    if (partCall) return { recv: partCall, recvType: passType(suffix, env) };
    // `Agg.create(a, b)` / `Agg.create(x: a)` — an aggregate factory call.
    // Its arguments map onto the create input (`language/factory-call.ts`)
    // and lower to the one record every backend's factory takes, so the
    // positional and named spellings are one IR shape.
    // `Account.open(…)` — the event-sourced aggregate's named create — is the
    // same factory (the aggregate has one create), lowered as `create`.
    const patched = patchCallArgs(ms.member, written, args, recv, recvType, env);
    const factory = recv.kind === "ref" && isFactoryCall(recv.name, ms.member, env);
    const factoryRecord = factory ? factoryInputRecord(recv.name, ms, args, env) : undefined;
    const callArgs = factoryRecord ? [factoryRecord] : (patched?.args ?? args);
    const mcIR: ExprIR = {
      kind: "method-call",
      receiver: recv,
      member: factory ? "create" : ms.member,
      // The input record's keys name declared properties, so they carry the
      // expected type a bare enum value needs.
      args: factory ? retargetCreateInput(recv.name, callArgs, env) : callArgs,
      receiverType: recvType,
      isCollectionOp: collectionOp,
      ...(isIntrinsicMatcher(ms.member) ? { isIntrinsicMatcher: true } : {}),
      // The `ThrowKind` grammar slot (`toThrow(precondition)`), which is a
      // sibling of `args` on the suffix, not a member of it.  Carried through
      // verbatim; `expectStmtIR` lifts it onto the `expect-throws` node and the
      // validator refuses it anywhere but a unit-tier `toThrow`.
      ...(ms.throwKind && isThrowKind(ms.throwKind) ? { throwKind: ms.throwKind } : {}),
      ...(!factoryRecord && !patched && argNames.some((n) => n !== undefined) ? { argNames } : {}),
    };
    const resultType = resolvedPassType(suffix, env);
    if (resultType && mcIR.kind === "method-call") mcIR.resultType = resultType;
    return { recv: mcIR, recvType: passType(suffix, env) };
  }
  // Qualified enum value `EnumName.Value` — when the receiver is an
  // unresolved bare name matching a declared enum and the member names one of
  // its values, resolve the whole access to an `enum-value` ref (carrying
  // `enumName` + the enum type), exactly as a bare enum value resolves.
  // Without this, a `when` / invariant predicate's `Status.Draft` stays a
  // member access on an unknown `Status` ref and backends emit an undefined
  // identifier (e.g. Hono TS2304 'Status').
  if (recv.kind === "ref" && recv.refKind === "unknown") {
    const enumName = recv.name;
    const localEnum =
      (env.ctx && contextMembers(env.ctx))?.some(
        (m) => isEnumDecl(m) && m.name === enumName && m.values.some((v) => v.name === ms.member),
      ) ?? false;
    // Membership, not equality: the index carries every root enum declaring
    // the value, so `InvoiceStatus.Draft` resolves even when `OrderStatus`
    // declared `Draft` first (F-022).
    const rootEnum = ambientEnumIndex.get(ms.member)?.includes(enumName) ?? false;
    // Same shape from a `ui` body (`Visibility.Public` in a page): there is no
    // `ctx` to scan and the root-level index is blind to a context-nested enum,
    // so resolve through the document-wide index the BARE form uses below —
    // otherwise the receiver stays unresolved and the frontends emit
    // `undefined.Public`.  Gated to ui bodies and to test bodies that call an api, as the
    // bare form is (`enumCandidatesFor`).
    const uiEnum =
      !env.ctx &&
      (env.actions !== undefined || env.stores !== undefined || env.wireValues === true) &&
      uiEnumOwnersFor(ms.member, suffix).includes(enumName);
    // `Kind.Fire` naming a sibling context's enum — see `enumCandidatesFor`.
    const siblingEnum = !!env.ctx && siblingEnumOwnersFor(ms.member, env.ctx).includes(enumName);
    if (localEnum || rootEnum || uiEnum || siblingEnum) {
      return {
        recv: {
          kind: "ref",
          name: ms.member,
          refKind: "enum-value",
          enumName,
          type: { kind: "enum", name: enumName },
        },
        recvType: { kind: "enum", name: enumName },
      };
    }
  }
  // A no-paren `first` / `firstOrNull` on a COLLECTION receiver is the
  // collection op in PROPERTY style.  The type system blesses it (typing
  // `lines.first` as the element / `lines.firstOrNull` as `element?`), but —
  // unlike `count` / `length` / `distinct`, which every backend special-cases
  // as a property-style member — the backends only render the CALL form of
  // these, so a bare `member` IR emits `.first` / `.first_or_null` as a field
  // access on a list (a runtime crash on every backend).  Lower it to the SAME
  // `method-call` IR the working `lines.first()` form produces, so every
  // backend emits the op.  (Gated on a collection receiver so an entity/VO
  // field literally named `first` stays an ordinary member access.)
  if (collectionOp(ms.member)?.bare === "call" && collectionElementType(recvType) !== undefined) {
    const mcIR: ExprIR = {
      kind: "method-call",
      receiver: recv,
      member: ms.member,
      args: [],
      receiverType: recvType,
      isCollectionOp: true,
    };
    return {
      recv: mcIR,
      recvType: passType(suffix, env),
    };
  }
  // Non-call MemberSuffix — preserve `stepInto` semantics on the IR
  // node's `memberType` (matches the legacy MemberAccess lowering),
  // but track the next type using `memberType` so chained access
  // through array.count etc. continues to type correctly.
  const stepType = passType(suffix, env);
  if (recv.kind === "this") {
    const own = thisDataRef(ms.member, env);
    if (own) return { recv: own, recvType: stepType };
  }
  // `<Api>.<operationId>` with no argument list: the operation NAMED, as the operand of an
  // `OperationForm`.  The form supplies the arguments.
  if (env.ui && recv.kind === "ref" && recv.refKind === "unknown") {
    const opDef = findApiOperations(recv.name)?.find((o) => o.id === ms.member);
    if (opDef) {
      return {
        recv: {
          kind: "call",
          callKind: "page-api-op",
          name: ms.member,
          args: [],
          pageApiOp: {
            apiName: recv.name,
            operationId: opDef.id,
            method: opDef.method,
            path: opDef.path,
            params: opDef.params.map((p) => ({
              name: p.name,
              location: p.location,
              type: p.type,
              wire: p.name,
            })),
            errorStatuses: [...opDef.errorStatuses],
            kind: opDef.kind,
            aggregate: opDef.aggregate,
            verb: pageApiVerb(opDef),
            bare: true,
          },
        },
        recvType: opDef.responseType ?? { kind: "primitive", name: "string" },
      };
    }
    // `<Api>.start<W>` named, as the operand of a `WorkflowForm`.
    const start = findApiRouteOperation(recv.name, ms.member);
    if (start?.startsWorkflow) {
      return {
        recv: {
          kind: "call",
          callKind: "page-api-op",
          name: ms.member,
          args: [],
          pageApiOp: {
            apiName: recv.name,
            operationId: start.id,
            method: start.method,
            path: start.path,
            params: [],
            errorStatuses: [],
            kind: "route",
            aggregate: "",
            verb: start.id,
            startsWorkflow: start.startsWorkflow,
            bare: true,
          },
        },
        recvType: { kind: "primitive", name: "string" },
      };
    }
  }
  // Following an `unchecked` id reads a row that may not exist: `X?`.
  const recvIr =
    recv.kind === "ref" ? recv.type : recv.kind === "member" ? recv.memberType : undefined;
  const followed =
    ms.member !== "id" && recvIr !== undefined && followsUncheckedId(recvIr)
      ? asOptional(stepType)
      : stepType;
  const memberIR: ExprIR = {
    kind: "member",
    receiver: recv,
    member: ms.member,
    receiverType: recvType,
    memberType: followed,
  };
  return {
    recv: memberIR,
    recvType: followed,
  };
}

// ---------------------------------------------------------------------------
// `?` propagation helpers (exception-less.md A2).
// ---------------------------------------------------------------------------

/** True when `tag` names an `error` payload visible from the lowering context
 *  — walking the context → subdomain → system → model container chain so a
 *  context-local *and* an ambient root-level `error` both classify.  Drives the
 *  per-variant-arm `isError` stamp the Elixir backend's `{:ok,…}`/`{:error,…}`
 *  tuple `case` depends on (variant-match.md). */
export function isErrorVariantTag(tag: string, env: Env): boolean {
  let node: { members?: readonly unknown[]; $container?: unknown } | undefined = env.ctx;
  while (node) {
    const members = node === env.ctx && env.ctx ? contextMembers(env.ctx) : node.members;
    if (members?.some((m) => isPayloadDecl(m) && m.name === tag && m.kind === "error")) {
      return true;
    }
    node = node.$container as { members?: readonly unknown[]; $container?: unknown } | undefined;
  }
  // An `error` at the root of an imported file.
  const root = env.ctx ? AstUtils.findRootNode(env.ctx) : undefined;
  return (
    root !== undefined &&
    isModel(root) &&
    composedFor(root)
      .flatMap((r) => r.members)
      .some((m) => isPayloadDecl(m) && m.name === tag && m.kind === "error")
  );
}

/** `xs.sortBy(sort: [status, code desc])` orders by `status`, then by `code`
 *  descending, under the one sort order (`src/ir/plan/sort-order.ts`).  It is
 *  the chain of single-key sorts applied LAST key first — a stable sort applied
 *  last-key-first is the multi-key order:
 *
 *    xs.sortBy(key => key.code, true).sortBy(key => key.status)
 *
 *  so every target renders only the single-key `sortBy` it already orders by
 *  the one rule.  Each key path's segment types are the typing pass's. */
function lowerMultiKeySort(
  recv: ExprIR,
  recvType: TypeIR,
  ms: MemberSuffix,
  env: Env,
): { recv: ExprIR; recvType: TypeIR } {
  const element = collectionElementType(recvType) ?? UNRESOLVED_PLACEHOLDER;
  const resultType = resolvedPassType(ms, env);
  let out = recv;
  for (const item of [...ms.sort].reverse()) {
    let body: ExprIR = { kind: "ref", name: SORT_KEY_PARAM, refKind: "lambda", type: element };
    let bodyType = element;
    for (const seg of item.path.segments) {
      const memberType = passType(seg, env);
      body = {
        kind: "member",
        receiver: body,
        member: seg.name,
        receiverType: bodyType,
        memberType,
      };
      bodyType = memberType;
    }
    const key: ExprIR = { kind: "lambda", param: SORT_KEY_PARAM, body };
    const call: ExprIR = {
      kind: "method-call",
      receiver: out,
      member: "sortBy",
      args: item.direction === "desc" ? [key, lit("bool", "true")] : [key],
      receiverType: recvType,
      isCollectionOp: true,
    };
    if (resultType && call.kind === "method-call") call.resultType = resultType;
    out = call;
  }
  return { recv: out, recvType: passType(ms, env) };
}

/** The parameter a multi-key sort's key lambdas read the element through. */
const SORT_KEY_PARAM = "key";

/** Lower a lambda body, binding its parameter at `paramType` in a fresh
 *  local scope.  `paramType` is the unresolved-param marker for a bare lambda
 *  the pass could not type, and the receiver's ELEMENT type for a collection-op lambda arg
 *  (`lines.any(l => l.price > total)` → `l` typed at the line element), so
 *  member accesses and binaries inside the body get the right
 *  receiver/member/left types — backends never re-resolve. */
function lowerLambda(expr: Lambda, env: Env, paramType: TypeIR): ExprIR {
  // The parameter's type is the one the pass bound (cutover family 3d); the
  // caller's contextual type answers only where the pass has none.
  const self = passType(expr, env);
  const param = self.kind === "action" && self.arg ? self.arg : paramType;
  const inner = withLocal(env, expr.param, "lambda", param);
  // Lambdas can carry either a single expression body
  // (`x => expr`, the only v22 form) OR a brace-block of statements
  // (`x => { stmt; stmt; … }`, new for page event handlers).  The
  // grammar rule sets `body` xor `stmts`; we mirror that in the IR.
  if (expr.body) {
    return {
      kind: "lambda",
      param: expr.param,
      body: lowerExpr(expr.body, inner),
    };
  }
  // Block bodies thread the lambda-local env through each statement
  // so a `let` in stmt N is visible in stmt N+1.  Statements inside
  // a lambda block stay typed against the existing `Statement` /
  // `StmtIR` rule — no new statement kinds needed.
  const block: StmtIR[] = [];
  let scopeEnv = inner;
  for (const s of expr.stmts ?? []) {
    const lowered = lowerStatement(s, scopeEnv);
    block.push(lowered.stmt);
    scopeEnv = lowered.envAfter;
  }
  return {
    kind: "lambda",
    param: expr.param,
    block,
  };
}

const isPartList = (t: TypeIR): boolean => {
  const element = collectionElementType(t);
  return element?.kind === "entity" && element.declKind === "part";
};

function collectionElementType(t: TypeIR): TypeIR | undefined {
  const unwrapped = t.kind === "optional" ? t.inner : t;
  if (unwrapped.kind === "genericInstance" && unwrapped.ctor === "paged") return unwrapped.arg;
  return unwrapped.kind === "array" ? unwrapped.element : undefined;
}

/** Lower an expression, then stamp its `.ddd` (or macro-call) origin onto
 *  the result — the expression-side twin of `lowerStatement`'s chokepoint
 *  (src/ir/lower/lower-stmt.ts), same shape.  Every recursive `lowerExpr`
 *  call below (in this file and its siblings) routes back through this
 *  wrapper, so each sub-expression node gets its own stamp; only the
 *  synthetic intermediates built directly as object literals — a binary
 *  chain's fold accumulators, a postfix chain's per-suffix nodes, lambda/
 *  builder/criterion internals — never pass back through here and so stay
 *  `origin: undefined` (honest: consumers already skip undefined).  For a
 *  chain expression the OUTERMOST node picks up the whole chain's span,
 *  which is correct — that's what the source expression covers.
 *
 *  `originFor` walks `$container` / `getDocument` from the AST node (a
 *  shallow 5-10 hop root-walk per node) — accepted per-node cost, no
 *  cache; see https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/source-map-debug-kickoff.md. */
export function lowerExpr(expr: Expression | undefined, env: Env): ExprIR {
  const lowered = lowerExprInner(expr, env);
  const out = { ...lowered, origin: lowered.origin ?? originFor(expr) };
  if (lowerExprObserver && expr) lowerExprObserver(expr, env, out);
  return out;
}

/** Shadow-mode observer (M-T5.47): sees every expression `lowerExpr` lowers,
 *  with the lowering `Env` it was lowered in, so the typing differential can
 *  ask `passType` the same question at the same point. Unset (and so
 *  free) outside that test; it never changes what is lowered. */
let lowerExprObserver: ((expr: Expression, env: Env, ir: ExprIR) => void) | undefined;

/** Install (or clear, with `undefined`) the shadow-mode observer; returns the
 *  previous one so a caller can restore it. */
export function setLowerExprObserver(
  observer: ((expr: Expression, env: Env, ir: ExprIR) => void) | undefined,
): ((expr: Expression, env: Env, ir: ExprIR) => void) | undefined {
  const prev = lowerExprObserver;
  lowerExprObserver = observer;
  return prev;
}

function lowerExprInner(expr: Expression | undefined, env: Env): ExprIR {
  if (!expr) return lit("null", "null");
  if (isStringLit(expr)) return lit("string", expr.value);
  if (isTemplateStr(expr)) return lowerTemplateString(expr, env);
  const declared = declaredNumber(expr);
  if (declared) return declared;
  if (isIntLit(expr))
    return lit(isLongLiteral(expr) ? "long" : "int", String(intLiteralValue(expr)));
  if (isDecLit(expr)) return lit("decimal", expr.value);
  if (isPrimitiveConversion(expr)) {
    // `money("10.50")` — the string-arg LITERAL form.  One grammar rule now
    // serves both it and `money(someDecimal)` (see src/language/money-literal.ts
    // for why); the argument's shape is what separates them, and the literal
    // lowers to exactly the `lit("money", …)` the deleted `MoneyLit` rule did.
    const moneyText = moneyLiteralText(expr);
    if (moneyText !== undefined) return lit("money", moneyText);
    const fromType = passType(expr.value, env);
    // Aggregate → string lowers to `aggregate.display` member access.
    // The validator has already ensured `display` exists; if it
    // didn't, lowering still produces a member access that backends
    // would emit but the validator's diagnostic blocks the build.
    if (
      expr.target === "string" &&
      fromType.kind === "entity" &&
      entityHasDisplay(fromType.name, env)
    ) {
      return {
        kind: "member",
        receiver: lowerExpr(expr.value, env),
        member: "display",
        receiverType: fromType,
        memberType: { kind: "primitive", name: "string" },
      };
    }
    const from = fromType.kind === "primitive" ? (fromType.name as PrimitiveName) : undefined;
    return {
      kind: "convert",
      target: expr.target as PrimitiveName,
      from,
      value: lowerExpr(expr.value, env),
    };
  }
  if (isBoolLit(expr)) return lit("bool", expr.value);
  if (isNullLit(expr)) return lit("null", "null");
  if (isNowExpr(expr)) return lit("now", "now");
  if (isModelText(expr)) {
    const r = resolveModelText(expr.kind ?? "label", expr.path, modelTextIndex.index, () =>
      contextsReadBy(expr, modelTextIndex.roots),
    );
    // An unresolved path is already a `loom.model-text-*` error; lower to its
    // spelling so the rest of the pipeline stays total.
    if (!r.ok) return lit("string", expr.path.join("."));
    return { kind: "modelText", ...modelTextEntry(r) };
  }
  if (isThisRef(expr)) return { kind: "this" };
  // A binding named `id` shadows the implicit aggregate identity (see
  // `hasIdBinding`); otherwise `id` keeps its magic meaning.
  if (isIdRef(expr)) {
    return hasIdBinding(env) ? resolveNameRef(ID_NAME, env, expr) : { kind: "id" };
  }
  if (isAwaitExpr(expr)) {
    // `await <call>` (async-actions-and-effects.md Stage 2) — lower the inner
    // remote call and mark it `awaited`, so the frontend walker wraps its
    // variant-match in the async envelope.
    //
    // A spurious `await` on a NON-call is returned unmarked, and nothing flags
    // it.  This comment used to credit `loom.spurious-effect-marker`, a code
    // that has never existed; the grammar admits `await <MatchScrutinee>`, so
    // `match await <plain state field>` reaches here and validates with zero
    // diagnostics.  The four SPA walkers then emit
    // `await Promise.reject(new Error("no remote op for variant-match"))` — a
    // guaranteed runtime rejection on every invocation.  Tracked as audit
    // finding F56; the real gap is that `loom.match-non-union-subject` guards
    // the EXPRESSION `match` only, never the `variant-match` STATEMENT.
    const inner = lowerExpr(expr.inner, env);
    if (inner.kind === "call" || inner.kind === "method-call") {
      return { ...inner, awaited: true };
    }
    return inner;
  }
  if (isParenExpr(expr)) {
    const inner = lowerExpr(expr.inner, env);
    return expr.exposed ? { kind: "paren", inner, exposed: true } : { kind: "paren", inner };
  }
  if (isUnaryExpr(expr)) {
    const operand = lowerExpr(expr.operand, env);
    if (expr.op === "-") return { kind: "unary", op: "-", operand };
    // `not a == b` negates the comparison; every target's own `!` binds tighter.
    return {
      kind: "unary",
      op: "!",
      operand: isBinaryChain(expr.operand) ? { kind: "paren", inner: operand } : operand,
    };
  }
  if (isBinaryChain(expr)) {
    return lowerBinaryChain(expr, env);
  }
  if (isTernaryExpr(expr)) {
    const thenIR = lowerExpr(expr.thenExpr, env);
    const otherwiseIR = lowerExpr(expr.elseExpr, env);
    // An empty `[]` branch takes the ternary's element type (see
    // `ExprIR.list.elementType`).
    const joined = resolvedPassType(expr, env);
    const unwrapped = joined?.kind === "optional" ? joined.inner : joined;
    if (unwrapped?.kind === "array") {
      for (const branch of [thenIR, otherwiseIR]) {
        if (branch.kind === "list" && branch.elements.length === 0) {
          branch.elementType = unwrapped.element;
        }
      }
    }
    return {
      kind: "ternary",
      cond: lowerExpr(expr.cond, env),
      // biome-ignore lint/suspicious/noThenProperty: the ternary IR node's branch field is named `then` across the IR
      then: thenIR,
      otherwise: otherwiseIR,
    };
  }
  if (isLambda(expr)) {
    // A bare lambda outside a collection-op call site takes its parameter type
    // from the typing pass (see `lowerLambda`).  The collection-op path lowers
    // its lambda arg through `lowerLambda` directly with the receiver's element
    // type (see `applySuffixToRecv`).  Inside a row-shaped walker primitive
    // (`For`/`Table`/`DataGrid`) the ROW element type is threaded on the env, so
    // the item lambda — and a nested `Column { field: r => … }` — binds at the
    // real type (Env.rowElem).  With no source at all the parameter is typed by
    // the unresolved-param marker, never a guessed `string`; reading a member of
    // it is rejected at IR validation (`loom.lambda-param-type-unknown`).
    return lowerLambda(
      expr,
      env,
      env.rowElem ?? { kind: "entity", name: UNRESOLVED_LAMBDA_PARAM_SHAPE, declKind: "synthetic" },
    );
  }
  if (isCanExpr(expr)) return lowerCanExpr(expr, env);
  if (isExistsExpr(expr)) {
    // `exists <Agg> as s where p` — `s` binds one row of `<Agg>` (a `row`
    // local, so `s.field` lowers to an ordinary typed `member`); the enclosing
    // row stays `this`, so bare names keep resolving against the owner.
    // A macro writes an unlinked reference, which its text resolves.
    const written = expr.aggregate?.$refText ?? "";
    const row = expr.aggregate?.ref ?? findEntityByName(...writtenIn(env, written));
    const aggregate = row?.name ?? written;
    const from = foreignContextOf(row, env.ctx);
    const inner = withLocal(env, expr.binding, "row", {
      kind: "entity",
      name: aggregate,
      declKind: "aggregate",
      ...from,
    });
    return {
      kind: "exists",
      aggregate,
      ...from,
      binding: expr.binding,
      where: lowerExpr(expr.where, inner),
      ...(expr.forWrite ? { forWrite: true as const } : {}),
    };
  }
  if (isMatchExpr(expr)) {
    // Variant form (`match SUBJECT { VariantType binding => value }`,
    // variant-match.md): subject present.  Lower the scrutinee once, read
    // its resolved union TypeIR, and for each arm bind the (optional)
    // binding name as a REAL narrowed local typed at the matched variant
    // — the if-let / lambda-param narrowing analog.  A reference to the
    // binding inside the arm value then resolves through the ordinary
    // local path (`refKind: "match-binding"`, carrying the variant type),
    // so member reads on it get full receiver/member types.
    if (expr.subject) {
      const subject = lowerExpr(expr.subject, env);
      // A plain ref subject carries its own resolved type; an `await <call>`
      // subject (Stage 2) is a call whose type is the op's `or`-union return —
      // resolve it via `passType` so the variant-arm set is available for
      // exhaustiveness checks and backends never re-resolve.
      const subjectType = matchedType(
        subject.kind === "ref" ? subject.type : passType(expr.subject, env),
        env,
      );
      const overEnum = enumArms(
        () => lowerExpr(expr.subject!, env),
        subjectType,
        cstText(expr.subject),
        expr.varArms,
        expr.elseExpr !== undefined,
      );
      if (overEnum) {
        const last = overEnum.find((a) => a.cond === undefined);
        return {
          kind: "match",
          overEnum: true,
          arms: overEnum.flatMap(({ arm, cond }) =>
            cond ? [{ cond, value: lowerExpr(arm.value, env) }] : [],
          ),
          variantArms: [],
          otherwise: last
            ? lowerExpr(last.arm.value, env)
            : expr.elseExpr && lowerExpr(expr.elseExpr, env),
        };
      }
      // A subject bound to a repository union find carries the absence
      // runtime shape (bare aggregate-or-absent), not the tagged wire —
      // stamp it so backends render a presence check instead of a
      // discriminator probe (payloads.md §Union finds).  Only lowering
      // knows the find origin; renderers must never re-derive this.
      // A `T?` subject has no tagged form at all, so it is always a presence
      // check (D-ABSENCE-MODEL).
      const absenceSubject =
        subjectType?.kind === "optional" ||
        (subject.kind === "ref" && env.locals.get(subject.name)?.absenceUnion === true);
      return {
        kind: "match",
        subject,
        subjectType,
        ...(absenceSubject ? { subjectShape: "absence" as const } : {}),
        arms: [],
        variantArms: expr.varArms.map((arm) => {
          const ok = isOkArm(arm.varType);
          const varType: TypeIR = ok ? { kind: "none" } : lowerArmType(arm.varType, env);
          // Absence subject: the binding is an alias of the subject itself,
          // narrowed to the matched variant — lower references to it as a
          // subject ref typed at `varType` (Env.refAliases), so backends see
          // an ordinary local read (no tagged-carrier binding exists at
          // runtime).  Tagged subject: the ordinary match-binding local.
          const armEnv = !arm.binding
            ? env
            : absenceSubject && subject.kind === "ref"
              ? {
                  ...env,
                  refAliases: new Map([
                    ...(env.refAliases ?? []),
                    [arm.binding, { ...subject, type: varType }],
                  ]),
                }
              : withLocal(env, arm.binding, "match-binding", varType);
          return {
            varType,
            binding: arm.binding,
            value: lowerExpr(arm.value, armEnv),
            // Error-vs-success classification for the asymmetric Elixir tuple
            // representation (variant-match.md).  An error payload in the
            // enclosing context tags as `{:error, …}`; everything else is the
            // `{:ok, …}` success carrier.  Other backends ignore this.
            isError: !ok && isErrorVariantTag(variantTag(varType), env),
            ...(ok ? { ok: true as const } : {}),
          };
        }),
        otherwise: expr.elseExpr ? lowerExpr(expr.elseExpr, env) : undefined,
      };
    }
    // Boolean predicate-arms form — lowering is mechanical: each arm
    // becomes a `{ cond, value }` pair, the optional `else => expr`
    // becomes the `otherwise` slot.  Type unification across arms /
    // soundness checks are left to the validator.
    return {
      kind: "match",
      arms: expr.arms.map((arm) => ({
        cond: lowerExpr(arm.cond, env),
        value: lowerExpr(arm.value, env),
      })),
      variantArms: [],
      otherwise: expr.elseExpr ? lowerExpr(expr.elseExpr, env) : undefined,
    };
  }
  if (isObjectLit(expr)) {
    return {
      kind: "object",
      fields: expr.fields.map((f) => ({
        name: f.name,
        value: lowerExpr(f.value, env),
      })),
    };
  }
  if (isListLit(expr)) {
    return {
      kind: "list",
      elements: (expr.elements ?? []).map((e) => lowerExpr(e, env)),
    };
  }
  if (isBuilderCall(expr)) {
    return lowerBuilderCall(expr, env);
  }
  if (isPostfixChain(expr)) {
    return lowerPostfixChain(expr, env);
  }
  if (isWithExpr(expr)) {
    return lowerWithExpr(expr, env);
  }
  if (isNameRef(expr)) {
    return resolveNameRef(expr.name, env, expr);
  }
  return lit("null", "null");
}

/** Lower a v2 BuilderCall (`Type { slot: value, ... }`).  The type name
 *  resolves at lowering time against the in-scope declarations:
 *    - ValueObject       → "call" IR (callKind "value-object-ctor")
 *    - EntityPart        → "new" IR (part construction)
 *    - Anything else     → "call" IR (callKind "free") — walker
 *      primitives, user components, unknown names.  The walker
 *      dispatches by name on the resulting CallIR. */
function lowerBuilderCall(expr: BuilderCall, env: Env): ExprIR {
  // `Orders.Place { … }` in a ui names one context's value object; the IR knows
  // it by its own name, as it does in a type.
  const inContexts = env.ui ? contextRecords(expr) : [];
  const name = inContexts.length === 1 ? inContexts[0]!.name : expr.type;
  // Inside a `ui` body the walker stdlib owns the name (see `Env.ui`): a
  // domain `valueObject Money` must not capture the `Money` page primitive.
  const inUi = inContexts.length === 1 ? inContexts[0] : undefined;
  const vo =
    env.ui && !inUi && isWalkerPrimitive(expr.type)
      ? undefined
      : (findValueObjectByName(env, expr.type) ?? (isValueObject(inUi) ? inUi : undefined));
  if (vo) {
    // Carry the value object's declared field order so backends that need
    // named construction (Phoenix `%Mod.VO{field: …}` structs) always have
    // names — positional backends (TS `new VO(…)`, .NET) ignore them.
    const props = vo.members.filter(isProperty);
    const fieldNames = props.map((p) => p.name);
    // …and each slot's DECLARED type, so a bare numeric literal argument
    // (`Money { amount: 0, currency: "USD" }`) promotes against it — the same
    // contextual promotion `emit` fields, `:=`, field defaults and workflow
    // params already get.  It is a resolution, not a rendering choice: the
    // declared slot type is known at exactly this point and nowhere
    // downstream, and a backend whose decimal is a real type rather than a
    // widening (Java's `BigDecimal`) cannot compile `new Money(0, …)` at all.
    const slotTypes = new Map(props.map((p) => [p.name, lowerType(p.type, env)]));
    const call = lowerBuilderCallAsCall(
      expr,
      env,
      name,
      "value-object-ctor",
      fieldNames,
      slotTypes,
    );
    const omitted = (field: string): ExprIR | undefined => {
      const p = props.find((q) => q.name === field)!;
      return (
        declaredDefault(p, slotTypes.get(field), env) ??
        (slotTypes.get(field)?.kind === "optional" ? lit("null", "null") : undefined)
      );
    };
    return {
      ...completeValueObjectArgs(call, fieldNames, omitted),
      ...foreignContextOf(vo, env.ctx),
    };
  }
  const ent = findEntityByName(env, name);
  if (ent && isEntityPart(ent)) {
    // A part's slots take the same contextual promotion as a value object's:
    // `Line { price: 0 }` against `price: decimal` is the identical
    // int-in-a-decimal-slot shape, and reaches the identical Java
    // `_create(..., BigDecimal price, ...)` compile error.  Entries here are
    // always named, so the slot mapping is unambiguous.
    const partSlots = new Map(
      ent.members.filter(isProperty).map((p) => [p.name, lowerType(p.type, env)]),
    );
    const fields: { name: string; value: ExprIR; defaulted: boolean }[] = expr.entries
      .filter((e) => e.name !== undefined)
      .map((e) => ({
        name: e.name as string,
        value: lowerInSlot(e.value, partSlots.get(e.name as string), env),
        defaulted: false,
      }));
    // A defaulted field the construction leaves out holds its declared default.
    for (const p of ent.members.filter(isProperty)) {
      const value = fields.some((f) => f.name === p.name)
        ? undefined
        : declaredDefault(p, partSlots.get(p.name), env);
      if (value) fields.push({ name: p.name, value, defaulted: true });
    }
    // A part contained by a SIBLING part (not the aggregate root) is nested:
    // its enclosing parent has no id at construction time, so the FK is stamped
    // from tree position on save rather than passed here (tree-position parentId,
    // nested-parts-alignment.md).  Matches `builtWithoutOwner`.
    const agg = AstUtils.getContainerOfType(ent, isAggregate);
    const nested = (agg?.members ?? []).some(
      (m) =>
        isEntityPart(m) &&
        m.members.some((pm) => isContainment(pm) && pm.partType?.ref?.name === name),
    );
    return { kind: "new", partName: name, fields, ...(nested ? { nested: true } : {}) };
  }
  // A payload construction (`NotFound { resource: … }`, exception-less.md) is a
  // structural record, not a class — lower it to an object literal so a
  // `return <Error> { … }` renders as a plain object the route can tag.
  const payload = findPayloadByName(env, name) ?? (isPayloadDecl(inUi) ? inUi : undefined);
  if (payload) {
    // A slot takes the same contextual promotion as a value object's or a part's.
    const slots = new Map(payload.fields.map((f) => [f.name, lowerType(f.type, env)]));
    const fields = expr.entries
      .filter((e) => e.name !== undefined)
      .map((e) => ({
        name: e.name as string,
        value: lowerInSlot(e.value, slots.get(e.name as string), env),
      }));
    // A field the construction leaves out holds its declared default; an
    // optional one without a default is an explicit `null`, as in a value
    // object or an `emit`: the record type declares the field and the wire
    // carries the key.  A `command` keeps it absent: absence is what a partial
    // update reads as "keep the stored value", and `null` as "clear".
    const given = new Set(fields.map((f) => f.name));
    const absent: { name: string; type: TypeIR }[] = [];
    for (const f of payload.fields) {
      if (given.has(f.name)) continue;
      const type = lowerType(f.type, env);
      const value = declaredDefault(f, type, env);
      if (value) fields.push({ name: f.name, value });
      else if (!f.type.optional) continue;
      else if (payload.kind === "command") absent.push({ name: f.name, type });
      else fields.push({ name: f.name, value: lit("null", "null") });
    }
    return {
      kind: "object",
      fields,
      ...(absent.length > 0 ? { absent } : {}),
      ...(env.ui ? { record: payload.name } : {}),
    };
  }
  const call = lowerBuilderCallAsCall(expr, env, name, "free");
  return env.ui ? withNavLinkLabel(expr, call) : call;
}

/** `x with { street: s }` is the construction of `x`'s own type with every field given:
 *  the named ones as written, the others read off `x`.  So the invariants run, a list is
 *  copied and a mask flows as they do for a construction written out, and no reader of
 *  the IR learns a second way to build a value.  `x` is read once per field; one that is
 *  computed is evaluated once, as the argument of a lambda that builds the copy. */
function lowerWithExpr(expr: WithExpr, env: Env): ExprIR {
  const type = passSynth(expr.value, env);
  const value = type?.kind === "optional" ? type.inner : type;
  const decl = value && changeableDecl(value);
  const start = barePath(lowerExpr(expr.value, env));
  let source = start;
  if (!value || !decl) return source; // refused by `loom.copy-not-a-value`
  const receiverType = irType(value, contextAround(expr, env));
  if (!readsOnce(start))
    source = { kind: "ref", name: COPIED, refKind: "lambda", type: receiverType };
  const fields = (isValueObject(decl) ? decl.members.filter(isProperty) : decl.fields).map((f) => ({
    name: f.name,
    type: lowerType(f.type, env),
  }));
  for (const change of expr.changes) {
    const given = new Map(change.fields.map((f) => [f.name as string, f.value]));
    const built = fields.map(({ name, type: memberType }) => {
      const written = given.get(name);
      return {
        name,
        value: written
          ? lowerInSlot(written, memberType, env)
          : (builtField(source, name) ?? {
              kind: "member" as const,
              receiver: structuredClone(source),
              member: name,
              receiverType,
              memberType,
            }),
      };
    });
    source = isValueObject(decl)
      ? {
          kind: "call",
          callKind: "value-object-ctor",
          ...foreignContextOf(decl, contextAround(expr, env)),
          name: decl.name,
          args: built.map((f) => f.value),
          argNames: built.map((f) => f.name),
          withCopy: true,
        }
      : { kind: "object", fields: built, withCopy: true };
  }
  if (readsOnce(start)) return source;
  return {
    kind: "method-call",
    receiver: start,
    member: COPY_WITH,
    args: [{ kind: "lambda", param: COPIED, body: source }],
    receiverType,
    isCollectionOp: true,
    resultType: receiverType,
  };
}

/** `e` without the parentheses around it; `exposed(…)` stays. */
const barePath = (e: ExprIR): ExprIR => (e.kind === "paren" && !e.exposed ? barePath(e.inner) : e);

/** Whether reading `e` once per field computes nothing: a name, a path, or a value built
 *  where it stands, whose own fields are taken apart (`builtField`). */
function readsOnce(e: ExprIR): boolean {
  if (e.kind === "member") return readsOnce(e.receiver);
  return (
    e.kind === "ref" ||
    e.kind === "this" ||
    e.kind === "object" ||
    (e.kind === "call" && e.callKind === "value-object-ctor")
  );
}

/** What a value built in place holds in `name`: `Addr { … } with { … }` builds one value,
 *  not a second one for each field it keeps. */
function builtField(source: ExprIR, name: string): ExprIR | undefined {
  if (source.kind === "object") return source.fields.find((f) => f.name === name)?.value;
  if (source.kind !== "call" || source.callKind !== "value-object-ctor") return undefined;
  const at = source.argNames?.indexOf(name) ?? -1;
  return at < 0 ? undefined : source.args[at];
}

/** A `NavLink { Page() }` without `label:` is labelled by the page's constant
 *  title (the validator refuses one whose page has none). */
function withNavLinkLabel(expr: BuilderCall, call: ExprIR): ExprIR {
  if (call.kind !== "call" || expr.entries.some((e) => e.name === "label")) return call;
  const link = navLinkTarget(expr);
  const title = link ? constantPageTitle(link.page) : undefined;
  if (title === undefined) return call;
  const argNames = call.args.map((_, i) => call.argNames?.[i]);
  return {
    ...call,
    args: [...call.args, lit("string", title)],
    argNames: [...argNames, "label"],
  };
}

/**
 * Lower a builder-entry value against its DECLARED slot type, when known.
 *
 * This is `lowerExprInContext` — the promotion seam `emit` fields, `:=`, field
 * defaults and workflow params all use — reached from the builder-call path.
 * Routing through the shared seam rather than post-hoc rewriting the lowered
 * `args` matters for three reasons:
 *
 *   1. it promotes against the slot's OWN primitive (`money` stays `money`),
 *      where a blanket int→decimal rewrite silently mis-resolves a `money`
 *      slot — and TS/Python special-case `lit === "money"` only, so such a
 *      slot would still have failed to compile;
 *   2. it sees the AST node, so `DecLit → money` works too — a post-lowering
 *      rewrite structurally cannot, the decimal-ness is already gone;
 *   3. `src/language/validators/_shared.ts` requires the validator's mirror of
 *      these promotions to stay in lockstep with `lowerExprInContext`.  A
 *      second, divergent promotion rule is exactly the two-truths problem.
 *
 * ARRAY slots map element-wise: `Tiers { rates: [0, 1] }` against
 * `rates: decimal[]` is the same int-in-a-decimal-slot shape one level down,
 * and reaches the same Java `List<BigDecimal>` compile error.
 */
function lowerInSlot(value: Expression, slot: TypeIR | undefined, env: Env): ExprIR {
  if (slot === undefined) return lowerExpr(value, env);
  if (slot.kind === "array" && isListLit(value)) {
    return {
      kind: "list",
      elements: (value.elements ?? []).map((el) => lowerInSlot(el, slot.element, env)),
    };
  }
  return lowerExprInContext(value, slot, env);
}

/** Walker primitives that bind a ROW over a collection-shaped named argument.
 *  Every lambda in such a primitive's subtree — the item lambda, `Table {
 *  onRowClick: r => … }` / `rowTestid:`, a nested `Column { field: r => … }` —
 *  takes one element, so the element type is threaded on the child env rather
 *  than matched slot-by-slot (the nested `Column` is a builder call of its
 *  own, which a per-slot table could not reach).  `QueryView` is deliberately
 *  absent: its `data:` lambda binds the whole query RESULT, handled in
 *  `lowerBuilderCallAsCall` via `queryDataType`. */
const PRIMITIVE_ROW_SOURCE_ARG: Readonly<Record<string, string>> = {
  For: "each",
  Table: "rows",
  DataGrid: "rows",
};

/** The child env for a builder call, carrying `rowElem` when `expr` is a
 *  row-shaped walker primitive whose collection argument types to an array.
 *  Returns `env` unchanged otherwise — including when the source argument
 *  types to the `string` placeholder, where binding it would be a lie. */
function rowBindingEnv(
  expr: BuilderCall,
  entries: ReadonlyArray<{ name?: string; value: Expression }>,
  env: Env,
  callKind: "value-object-ctor" | "free",
): Env {
  if (callKind !== "free") return env;
  const sourceArg = PRIMITIVE_ROW_SOURCE_ARG[expr.type];
  if (!sourceArg) return env;
  // `For { each: xs, o => … }` may also spell the collection positionally —
  // the first non-lambda entry, exactly as `emitFor` reads it.
  const source =
    entries.find((e) => e.name === sourceArg) ??
    entries.find((e) => e.name === undefined && !isLambda(e.value));
  if (!source) return env;
  const element = collectionElementType(passType(source.value, env));
  if (!element) return env;
  return { ...env, rowElem: element };
}

/** The declared `= default` of a record field a construction leaves out.  It
 *  reads the declaration's own scope: a local of the constructing body never
 *  captures a name in it. */
function declaredDefault(
  field: { readonly default?: Expression },
  slot: TypeIR | undefined,
  env: Env,
): ExprIR | undefined {
  if (!field.default || env.filling?.has(field)) return undefined;
  const declared: Env = {
    ...env,
    filling: new Set([...(env.filling ?? []), field]),
    locals: new Map(),
    aggregate: undefined,
    part: undefined,
    valueObject: undefined,
    workflow: undefined,
    projection: undefined,
  };
  return lowerInSlot(field.default, slot, declared);
}

/** A value-object construction as one argument per declared field, in
 *  declaration order: every positional backend (TS / .NET / Java constructors)
 *  takes the full parameter list, so a literal that names its fields out of
 *  order or omits one (`Audit { made: s }`) must not reach them as spelled.
 *  `omitted` is the value of a field left out: its default, or `null` when it
 *  is optional; undefined for a required one.  Left as
 *  spelled when the names cannot be mapped (a mixed positional/named
 *  construction that repeats a slot, or a name that is not a field) or a
 *  required field is missing — the validator reports those. */
function completeValueObjectArgs(
  call: ExprIR,
  fieldNames: string[],
  omitted: (field: string) => ExprIR | undefined,
): ExprIR {
  // `V { }` names no field and leaves every one out.
  if (call.kind !== "call" || (!call.argNames && call.args.length > 0)) return call;
  const names = call.argNames ?? [];
  if (names.some((n) => n === undefined || !fieldNames.includes(n))) return call;
  if (new Set(names).size !== names.length) return call;
  const byName = new Map(names.map((n, i) => [n as string, call.args[i]!]));
  const args = fieldNames.map((f) => byName.get(f) ?? omitted(f));
  if (args.some((a) => a === undefined)) return call;
  return {
    ...call,
    args: args as ExprIR[],
    argNames: [...fieldNames],
  };
}

function lowerBuilderCallAsCall(
  expr: BuilderCall,
  env: Env,
  name: string,
  callKind: "value-object-ctor" | "free",
  fieldNames?: string[],
  slotTypes?: ReadonlyMap<string, TypeIR>,
): ExprIR {
  // Hoist `style:` named arg into its own IR field — see lowerStyleArg.
  // Filtering happens by index so `args` and `argNames` stay parallel.
  const styleHoist = hoistStyleArg(expr.entries, env);
  const entries = styleHoist.remainingEntries;
  // Page-body lambdas carry no declared parameter type.  A row-shaped walker
  // primitive knows one — the element of its collection argument — so bind it
  // on the child env before lowering (see `Env.rowElem`); `QueryView`'s
  // `data:` lambda binds the whole query RESULT instead and is typed below.
  const bodyEnv = rowBindingEnv(expr, entries, env, callKind);
  // Explicit entry name wins; otherwise fall back to the declared field
  // name at this position (value-object ctors — see lowerBuilderCall).
  const argNames = entries.map((e, i) => e.name || fieldNames?.[i]);
  // A MIXED named/positional construction (`Pair { b: 2, 1 }`) makes the
  // positional fallback alias a slot an earlier named entry already took, so
  // `argNames` repeats and the slot mapping is a guess.  Promote only when the
  // mapping is unambiguous — a wrong-slot promotion turns a silently
  // mis-ordered construction into a hard compile failure, which is a worse
  // trade than leaving it exactly as it was.
  const unambiguous = new Set(argNames.filter((n) => n !== undefined)).size === argNames.length;
  // (`QueryView { of: q, data: rows => … }` — the `data:` lambda's parameter
  // is the read result the pass bound; `lowerLambda` copies it.)
  const args = entries.map((e, i) => {
    return slotTypes && unambiguous
      ? lowerInSlot(e.value, slotTypes.get(argNames[i] ?? ""), bodyEnv)
      : asHandlerRef(lowerExpr(e.value, bodyEnv), env);
  });
  const named = argNames.some((n) => n !== undefined);
  return {
    kind: "call",
    callKind,
    name,
    args,
    ...(named ? { argNames } : {}),
    ...(styleHoist.style ? { style: styleHoist.style } : {}),
  };
}

/** `onClick: Cart.add(row.id)`: a store action returns nothing, so its call as
 *  an ARGUMENT is a handler with the arguments its control supplies, as
 *  `onClick: ship(row.id)` is for a page action. */
function asHandlerRef(e: ExprIR, env: Env): ExprIR {
  if (e.kind !== "call" || e.callKind !== "store-action") return e;
  const { store, action } = e.storeAction;
  const paramType = env.stores?.get(store)?.actions.get(action)?.paramType;
  return {
    kind: "action-ref",
    actionName: action,
    storeName: store,
    callArgs: e.args,
    ...(paramType ? { paramType } : {}),
  };
}

/** Hoist a `style: { … }` named entry out of a list of BuilderEntries
 *  or CallArgs.  Returns the remaining entries (parallel to the
 *  source order) plus a `StyleIR` when present.  When `style:` is
 *  present but its value isn't an object literal, the entry is
 *  dropped silently (validator surfaces a clearer diagnostic) so
 *  downstream rendering doesn't see a half-broken shape. */
function hoistStyleArg<E extends { name?: string; value: Expression }>(
  entries: ReadonlyArray<E>,
  env: Env,
): { remainingEntries: E[]; style?: StyleIR } {
  let style: StyleIR | undefined;
  const remaining: E[] = [];
  for (const e of entries) {
    if (e.name === "style" && isObjectLit(e.value)) {
      style = {
        entries: e.value.fields.map((f) => ({
          key: f.name,
          value: lowerExpr(f.value, env),
        })),
      };
      continue;
    }
    remaining.push(e);
  }
  return { remainingEntries: remaining, style };
}

/** Locate a `criterion` declaration by name in the enclosing context. */
function findCriterionInEnv(env: Env, name: string): Criterion | undefined {
  if (!env.ctx) return undefined;
  for (const m of env.ctx.members) {
    if (isCriterion(m) && m.name === name) return m;
  }
  return undefined;
}

/** Locate a FUNCTION-form `policy` declaration by name in the enclosing
 *  context (authorization.md).  A block-form `policy {}` (read ladder)
 *  has no `returnType`; only the function form is a callable predicate. */
function findPolicyFnInEnv(env: Env, name: string): PolicyDecl | undefined {
  if (!env.ctx) return undefined;
  for (const m of env.ctx.members) {
    if (isPolicyDecl(m) && m.returnType !== undefined && m.name === name) return m;
  }
  return undefined;
}

/** Inline a named policy-function reference into the host expression
 *  (authorization.md).  Unlike a criterion, a policy function is
 *  AMBIENT — it has no candidate aggregate, so the body sees only
 *  `currentUser`, its own parameters (substituted by the caller's already-
 *  lowered arguments), and context-level ambient names (module `permissions`,
 *  enum values, sibling policy functions / criteria).  The enclosing
 *  aggregate/part scope is cleared so a bare field name cannot leak in — pass
 *  such values as arguments.  Because the result is an ordinary boolean
 *  `ExprIR` spliced into a `requires` gate, every backend enforces it through
 *  the existing `requires` → 403 path with no new render code.  A reference
 *  cycle is broken by leaving the inner reference unresolved
 *  (`loom.policy-fn-cycle` reports it).  The generic `criterionArgs` /
 *  `criterionStack` inline-substitution + cycle machinery is reused. */
function inlinePolicyFn(fn: PolicyDecl, args: ExprIR[], env: Env): ExprIR {
  const stack = env.criterionStack ?? [];
  if (stack.includes(fn.name as string)) {
    return { kind: "ref", name: fn.name as string, refKind: "unknown" };
  }
  const argMap = new Map<string, ExprIR>();
  fn.params.forEach((p, i) => {
    const a = args[i];
    if (a) argMap.set(p.name, a);
  });
  const bodyEnv: Env = {
    ...env,
    locals: new Map(),
    aggregate: undefined,
    part: undefined,
    valueObject: undefined,
    workflow: undefined,
    projection: undefined,
    criterionArgs: argMap,
    criterionStack: [...stack, fn.name as string],
  };
  // `body` is always present on a function-form PolicyDecl (grammar), but the
  // AST types it optional (shared with the block form) — guard defensively.
  return fn.body
    ? lowerExpr(fn.body, bodyEnv)
    : { kind: "ref", name: fn.name as string, refKind: "unknown" };
}

/** When `where`/`filter` is *exactly* one named `criterion` reference — a
 *  bare parameterless criterion (`ActiveCustomer`) or a parameterised call
 *  (`InRegion("EU")`) — return the criterion name + its lowered argument
 *  expressions; otherwise `undefined` (composed / anonymous clause).
 *
 *  Lets retrieval/find lowering record the reference so a backend can consume
 *  the reified `Criterion` / Specification,
 *  even though the use-site otherwise keeps no provenance (the clause is still
 *  inlined into the IR for every non-reifying backend). */
export function criterionRefOf(
  where: Expression | undefined,
  env: Env,
): { name: string; args: ExprIR[] } | undefined {
  if (!where) return undefined;
  if (isNameRef(where)) {
    const crit = findCriterionInEnv(env, where.name);
    return crit && crit.params.length === 0 ? { name: crit.name, args: [] } : undefined;
  }
  if (isPostfixChain(where) && isNameRef(where.head)) {
    const crit = findCriterionInEnv(env, where.head.name);
    if (!crit) return undefined;
    if (where.suffixes.length === 0 && crit.params.length === 0) {
      return { name: crit.name, args: [] };
    }
    const first = where.suffixes[0];
    if (where.suffixes.length === 1 && first && isCallSuffix(first)) {
      return { name: crit.name, args: boundArgs(first).map((a) => lowerExpr(a.value, env)) };
    }
  }
  return undefined;
}

/** Inline a criterion reference into the host expression.  Re-lowers the
 *  predicate body in a scope whose candidate is the criterion's `of <T>`
 *  aggregate (so the body's bare field names / `this` rebind to the host
 *  receiver) and whose parameters are substituted by the caller's
 *  already-lowered argument expressions.  Composition (`A && B`) needs no
 *  special handling — it is ordinary boolean operators over inlined
 *  predicates, so the result flows through the same expression→SQL path a
 *  hand-written inline filter does.  A reference cycle is broken by
 *  leaving the inner reference unresolved; `loom.criterion-cycle` reports
 *  it. */
function inlineCriterion(c: Criterion, args: ExprIR[], env: Env): ExprIR {
  const stack = env.criterionStack ?? [];
  if (stack.includes(c.name)) {
    return { kind: "ref", name: c.name, refKind: "unknown" };
  }
  // The body sees only the candidate + its own parameters: start from a
  // fresh local scope but keep ctx / user / module-permissions so
  // `currentUser`, enum values, and sibling criteria still resolve.
  let bodyEnv: Env = { ...env, locals: new Map(), criterionArgs: undefined };
  const { aggregate: candidate } = lowerCandidate(env, c);
  if (candidate) bodyEnv = inAggregate(bodyEnv, candidate);
  const argMap = new Map<string, ExprIR>();
  c.params.forEach((p, i) => {
    const a = args[i];
    if (a) argMap.set(p.name, a);
  });
  bodyEnv = {
    ...bodyEnv,
    criterionArgs: argMap,
    criterionStack: [...stack, c.name],
    // `of T as o` — a bare `o` in the body resolves as `this` (the candidate).
    ...(c.alias ? { candidateAlias: c.alias } : {}),
  };
  return lowerExpr(c.body, bodyEnv);
}

/** Lower a permission query `can o.op(args)` to the boolean its operation's
 *  gates answer on `o`: the signature `requires`, each leading body
 *  `requires`, then the `when`, joined by `&&` (an ungated operation answers
 *  `true`).  Each gate is re-lowered in the aggregate's scope with the
 *  operation's parameters bound to the call's arguments, ordered by
 *  `gateRungs` exactly as the operation's own route runs them, then rebound
 *  from `this` to the receiver, so every target renders an expression it
 *  already renders. */
function lowerCanExpr(expr: CanExpr, env: Env): ExprIR {
  const unresolved: ExprIR = { kind: "ref", name: `can ${expr.op}`, refKind: "unknown" };
  const receiver = lowerExpr(expr.receiver, env);
  // `can <Api>.<write>(args)` in a page or component: the api's routed probe `can<Write>`,
  // read as `probe.data.allowed`.  An api that routes no probe leaves it unresolved, which the
  // IR validator names (`loom.api-call-unrouted-probe`).
  if (env.ui && receiver.kind === "ref" && receiver.refKind === "unknown") {
    const probeId = `can${upperFirst(expr.op)}`;
    const probe = findApiOperations(receiver.name)?.find(
      (o) => o.id === probeId && o.kind === "gateProbe",
    );
    if (!probe) {
      return {
        kind: "ref",
        name: `can ${receiver.name}.${expr.op}`,
        refKind: "unknown",
        type: { kind: "primitive", name: "bool" },
      };
    }
    // The probe answers from the arguments its gate reads.  One the write takes and
    // the probe does not is legal and left out.
    const takes = (o: ApiOperationIR | undefined, name: string | undefined): boolean =>
      o?.params.some((p) => p.name === name) ?? false;
    const write = findApiOperations(receiver.name)?.find((o) => o.id === expr.op);
    const passed = expr.args.filter((a) => takes(probe, a.name) || !takes(write, a.name));
    const args = passed.map((a) => lowerExpr(a.value, env));
    const bool: TypeIR = { kind: "primitive", name: "bool" };
    const call: ExprIR = {
      kind: "call",
      callKind: "page-api-op",
      name: probe.id,
      args: sentNumbers(
        args,
        passed.map((a) => a.name),
        probe.params,
      ),
      argNames: passed.map((a) => a.name),
      pageApiOp: {
        apiName: receiver.name,
        operationId: probe.id,
        method: probe.method,
        path: probe.path,
        params: probe.params.map((p) => ({
          name: p.name,
          location: p.location,
          type: p.type,
          wire: p.name,
        })),
        errorStatuses: [...probe.errorStatuses],
        kind: probe.kind,
        aggregate: probe.aggregate,
        verb: pageApiVerb(probe),
      },
    };
    // The probe is a query with no `data` until it answers, so the read of `allowed` is
    // null-safe and a trigger gated on it stays disabled meanwhile.
    const answer: TypeIR = { kind: "optional", inner: bool };
    const data: ExprIR = {
      kind: "member",
      receiver: call,
      member: "data",
      receiverType: bool,
      memberType: answer,
    };
    return {
      kind: "member",
      receiver: data,
      member: "allowed",
      receiverType: answer,
      memberType: bool,
    };
  }
  const receiverType = receiver.kind === "ref" ? receiver.type : undefined;
  if (receiverType?.kind !== "entity") return unresolved;
  const agg = findEntityByName(homeEnv(env, receiverType), receiverType.name);
  if (!agg || !isAggregate(agg)) return unresolved;
  const op = agg.members.find((m): m is Operation => isOperation(m) && m.name === expr.op);
  if (!op) return unresolved;
  const { byParam } = bindCallArgs(
    op.params.map((p) => p.name),
    expr.args,
  );
  const argMap = new Map<string, ExprIR>();
  op.params.forEach((p, i) => {
    const a = expr.args[byParam[i] ?? -1];
    if (!a) return;
    const type = lowerType(p.type, env);
    argMap.set(p.name, asArgument(lowerExprInContext(a.value, type, env), type));
  });
  const opEnv: Env = {
    ...inAggregate(
      { ...env, locals: new Map(), refAliases: undefined, candidateAlias: undefined },
      agg,
    ),
    criterionArgs: argMap,
  };
  // The gates in the order the operation's own route runs them (`gateRungs`):
  // the ones that read no row, then the ones that read it, then `when`.
  const gates: RequiresStmtIR[] = requiresGateExprs(op).map((g) => ({
    kind: "requires",
    expr: lowerExpr(g, opEnv),
    source: g.$cstNode?.text ?? "",
  }));
  const { preLoad, postLoad } = gateRungs(gates);
  const ordered = [
    ...[...preLoad, ...postLoad].map((g) => g.expr),
    ...(op.when ? [lowerExpr(op.when, opEnv)] : []),
  ];
  const bool: TypeIR = { kind: "primitive", name: "bool" };
  const derived = new Map<string, ExprIR>();
  for (const m of memberOwnerChain(agg)
    .reverse()
    .flatMap((o): AstNode[] => o.members)) {
    if (isDerivedProp(m)) derived.set(m.name, lowerExpr(m.expr, opEnv));
  }
  const parts = ordered.map((p) => rebindThis(p, receiver, receiverType, derived));
  if (receiver.kind !== "ref") return unresolved;
  const can = {
    aggName: agg.name,
    op: op.name,
    on: receiver,
    args: op.params.map((p) => argMap.get(p.name)),
    ...(receiver.refKind === "lambda" ? {} : { row: receiver.name }),
  };
  if (parts.length === 0) return { kind: "paren", inner: lit("bool", "true"), can };
  const joined = parts
    .map((p): ExprIR => ({ kind: "paren", inner: p }))
    .reduce(
      (l, r): ExprIR => ({
        kind: "binary",
        op: "&&",
        left: l,
        right: r,
        leftType: bool,
        rightType: bool,
        resultType: bool,
      }),
    );
  return { kind: "paren", inner: joined, can };
}

/** The top-level (ambient) helper `function` named `name`, or undefined. */
function findTopLevelFn(name: string): FunctionDecl | undefined {
  return topLevelFnIndex.get(name);
}

/** Inline a top-level (ambient) helper `function` at the call site.
 *  Like `inlinePolicyFn`, the body is AMBIENT — it sees only its
 *  own parameters (substituted by the caller's already-lowered arguments),
 *  context-level ambient names (root enums, sibling top-level functions), and
 *  `currentUser` if present; the enclosing aggregate/part/VO/workflow scope is
 *  cleared so a bare field name can't leak in (pass such values as arguments).
 *  The result is ordinary `ExprIR` spliced at the call site, so every backend
 *  renders it through existing paths and a `where`-clause use stays queryable.
 *  A reference cycle is broken by leaving the inner reference unresolved; the
 *  `loom.function-recursive` validator rejects it at AST-validate time.  Only
 *  the expression form (`= expr`) is inlinable; a block-form top-level function
 *  is rejected by the validator, so `body` is present here in practice. */
function inlineTopLevelFn(fn: FunctionDecl, args: ExprIR[], env: Env): ExprIR {
  const stack = env.criterionStack ?? [];
  if (stack.includes(fn.name)) {
    return { kind: "ref", name: fn.name, refKind: "unknown" };
  }
  const argMap = new Map<string, ExprIR>();
  fn.params.forEach((p, i) => {
    const a = args[i];
    if (a) argMap.set(p.name, a);
  });
  const bodyEnv: Env = {
    ...env,
    locals: new Map(),
    aggregate: undefined,
    part: undefined,
    valueObject: undefined,
    workflow: undefined,
    projection: undefined,
    criterionArgs: argMap,
    criterionStack: [...stack, fn.name],
  };
  const inlined: ExprIR = fn.body
    ? lowerExpr(fn.body, bodyEnv)
    : { kind: "ref", name: fn.name, refKind: "unknown" };
  // Wrap the spliced body in a paren so precedence is preserved at ANY call
  // site — a call boundary groups the body, but the bare inlined ExprIR does
  // not, so `!isBlank(x)` must inline as `!(<body>)`, not `!<body>`.
  return { kind: "paren", inner: inlined };
}

/** Per-document `enum` VALUE → owning enum names, memoised on the document
 *  root.  Built by streaming the whole AST, so it sees an enum at any nesting
 *  depth (`subdomain { context { enum … } }` included) — unlike the two
 *  `members`-walking ambient indices `lowerProject` installs.  Carries EVERY
 *  declaring enum in declaration order, matching `ambientEnumIndex`: a bare
 *  value shared by two enums is disambiguated by the use SITE, not by which
 *  enum the file happens to declare first (F-022). */
const uiEnumIndexByRoot = new WeakMap<AstNode, ReadonlyMap<string, readonly string[]>>();

function uiEnumIndexFor(root: AstNode): ReadonlyMap<string, readonly string[]> {
  const cached = uiEnumIndexByRoot.get(root);
  if (cached) return cached;
  const index = new Map<string, string[]>();
  for (const n of AstUtils.streamAllContents(root)) {
    if (!isEnumDecl(n)) continue;
    for (const v of n.values) pushCandidate(index, v.name, n.name);
  }
  uiEnumIndexByRoot.set(root, index);
  return index;
}

/** Every enum declared ANYWHERE in `ctx`'s document that owns value `name` —
 *  the sibling-context fallback for a bare / qualified enum value in a context
 *  body (the IR-side twin of `enumPool`).  Same-document only: a sibling
 *  context in another file is reached through its `import`, whose root enums
 *  the ambient index already carries. */
function siblingEnumOwnersFor(name: string, ctx: AstNode): readonly string[] {
  const root = AstUtils.getContainerOfType(ctx, isModel);
  return (root ? uiEnumIndexFor(root).get(name) : undefined) ?? [];
}

/** Append `enumName` to the candidate list for `valueName`, skipping a
 *  duplicate (the same enum reached twice through two index levels). */
function pushCandidate(index: Map<string, string[]>, valueName: string, enumName: string): void {
  const list = index.get(valueName);
  if (!list) index.set(valueName, [enumName]);
  else if (!list.includes(enumName)) list.push(enumName);
}

/** Every enum owning value `name` as seen from a `ui` body, in precedence
 *  order: the ui's own document first (any depth), then the cross-document
 *  ambient kernel index. */
function uiEnumOwnersFor(name: string, node: AstNode | undefined): readonly string[] {
  const root = node ? AstUtils.getContainerOfType(node, isModel) : undefined;
  const local = (root ? uiEnumIndexFor(root).get(name) : undefined) ?? [];
  if (local.length > 0) return local;
  const ambient = findAmbientEnumForValue(name)?.name;
  // A built-in enum (`Currency`) is declared in no model file.
  return ambient ? [ambient] : projectEnumOwnersFor(name);
}

// ── Contextual resolution of a bare enum value (F-022) ────────────────────
// A bare `Draft` names a VALUE, not a value-of-an-enum, and two enums in one
// context sharing a member name is ordinary modelling.  Resolution therefore
// runs in two steps:
//
//   1. `enumCandidatesFor` collects every enum in scope that declares the
//      name, at the FIRST scope level that has a match (context-local enums
//      shadow ambient root enums, as they always have).  One candidate ⇒
//      resolved.  More than one ⇒ the ref carries `enumCandidates` and a
//      provisional `enumName` (the first, preserving the old pick for any
//      path that never gets a contextual type).
//   2. `retargetEnumValue` runs at every site that KNOWS the expected type —
//      a field/param default and a `:=` RHS through `lowerExprInContext`, a
//      comparison through `lowerBinaryChain`'s operand cross-typing — and
//      repoints the ref at the enum the site expects.
//
// Whatever is still ambiguous after lowering had no contextual type anywhere,
// and phase ⑦ reports `loom.ambiguous-enum-value` on it.  The fix lives here
// rather than in any backend because the IR contract is that a name arrives
// resolved (`docs/technical.md`); two of the five backends reject the
// mis-resolved output at compile time and two accept it and are silently
// wrong the moment the two same-named members carry different wire values.

/** Every enum in scope declaring a value named `name`, in precedence order.
 *  Context-local enums win as a LEVEL: when the enclosing context declares the
 *  name at all, ambient root enums are not consulted (unchanged shadowing). */
function enumCandidatesFor(name: string, env: Env, node?: AstNode): readonly string[] {
  if (env.ctx) {
    const local: string[] = [];
    for (const m of contextMembers(env.ctx)) {
      if (isEnumDecl(m) && m.values.some((v) => v.name === name)) local.push(m.name);
    }
    if (local.length > 0) return local;
    const ambient = ambientEnumIndex.get(name);
    if (ambient && ambient.length > 0) return ambient;
    // A SIBLING context's enum (`Clm.kind: Kind`, `Kind` declared in another
    // context of the system) is a legal, linked field type, so its bare value
    // must resolve too — otherwise the ref stays `unknown` and every backend
    // emits the bare identifier (`Clm.Create(kind: Fire, …)`: CS0103 / TS2304).
    // Lowest precedence: own and ambient enums still shadow (claims D1).
    return siblingEnumOwnersFor(name, env.ctx);
  }
  // A `ui` body has no enclosing context — see the ui arm of `resolveNameRef`
  // for why this is gated to ui bodies rather than every ctx-less body.
  if (env.actions !== undefined || env.stores !== undefined) return uiEnumOwnersFor(name, node);
  if (env.wireValues) {
    const own = uiEnumOwnersFor(name, node);
    return (own.length > 0 ? own : projectEnumOwnersFor(name)).slice(0, 1);
  }
  return [];
}

/** Build the `enum-value` ref for `name` from its candidate list, or
 *  `undefined` when no enum in scope declares it. */
function enumValueRef(name: string, candidates: readonly string[]): ExprIR | undefined {
  const first = candidates[0];
  if (!first) return undefined;
  return {
    kind: "ref",
    name,
    refKind: "enum-value",
    enumName: first,
    type: { kind: "enum", name: first },
    ...(candidates.length > 1 ? { enumCandidates: candidates } : {}),
  };
}

/** The resolved enum type of an `enum-value` ref, or `undefined` for anything
 *  else — used to keep a binary node's `leftType` / `rightType` in step with a
 *  contextually retargeted operand. */
function enumTypeOfRef(ir: ExprIR): TypeIR | undefined {
  if (ir.kind !== "ref" || ir.refKind !== "enum-value" || !ir.enumName) return undefined;
  return ir.type?.kind === "enum" ? ir.type : { kind: "enum", name: ir.enumName };
}

/** Unwrap a contextual type to the enum it ultimately expects: `Status`,
 *  `Status?`, `Status[]` and `Status[]?` all expect `Status` values. */
function expectedEnum(t: TypeIR | undefined): Extract<TypeIR, { kind: "enum" }> | undefined {
  if (!t) return undefined;
  if (t.kind === "enum") return t;
  if (t.kind === "optional") return expectedEnum(t.inner);
  if (t.kind === "array") return expectedEnum(t.element);
  return undefined;
}

/**
 * Repoint an ambiguous bare enum value at the enum the SITE expects.
 *
 * A no-op unless `expected` bottoms out in an enum type AND `ir` is an
 * `enum-value` ref that the lowerer could not pin down on its own.  When the
 * expected enum is one of the candidates the ref is rewritten and its
 * ambiguity cleared; when it is NOT (the author wrote a value the target enum
 * does not declare) the ref is left alone, so the mismatch surfaces as a
 * mismatch rather than being papered over with a wrong enum.
 *
 * Also descends into a `list` literal, so `[Draft, Issued]` in a `Status[]`
 * slot disambiguates element-wise.
 */
export function retargetEnumValue(ir: ExprIR, expected: TypeIR | undefined): ExprIR {
  const want = expectedEnum(expected);
  if (!want) return ir;
  if (ir.kind === "list") {
    const element: TypeIR | undefined =
      expected && expected.kind === "array" ? expected.element : expected;
    const elements = ir.elements.map((it) => retargetEnumValue(it, element));
    return elements.some((it, i) => it !== ir.elements[i]) ? { ...ir, elements } : ir;
  }
  // A ternary and a paren are PASS-THROUGHs for the slot's type: both branches
  // of `status := cond ? Draft : Issued` land in the same `status` slot, so
  // they inherit the expectation instead of losing it at the node.
  if (ir.kind === "ternary") {
    const then = retargetEnumValue(ir.then, expected);
    const otherwise = retargetEnumValue(ir.otherwise, expected);
    return then !== ir.then || otherwise !== ir.otherwise ? { ...ir, then, otherwise } : ir;
  }
  if (ir.kind === "paren") {
    const inner = retargetEnumValue(ir.inner, expected);
    return inner !== ir.inner ? { ...ir, inner } : ir;
  }
  if (ir.kind !== "ref" || ir.refKind !== "enum-value") return ir;
  // A bare value of one candidate still learns which context the enum is of.
  if (!ir.enumCandidates)
    return ir.enumName === want.name && want.context !== undefined ? { ...ir, type: want } : ir;
  if (!ir.enumCandidates.includes(want.name)) return ir;
  const { enumCandidates: _dropped, ...rest } = ir;
  return { ...rest, enumName: want.name, type: want };
}

/** The callee's declared parameters, as `{ name, type }`, or `undefined` when
 *  `name` does not resolve to something with a declared parameter list.  Only
 *  the two by-name callees a bare argument can reach: an aggregate/part/VO
 *  `function` and an `operation`.  A value-object constructor takes its fields
 *  in brace form and already lowers through `lowerExprInContext`. */
/** Whether `ir` reaches an ambiguous bare enum value through the same
 *  pass-throughs `retargetEnumValue` descends.  A cheap precondition: without
 *  it, every by-name call would pay two env walks plus a `lowerType` per
 *  parameter to discover it had nothing to retarget. */
function carriesEnumCandidates(ir: ExprIR): boolean {
  if (ir.kind === "ref") return ir.refKind === "enum-value" && ir.enumCandidates !== undefined;
  if (ir.kind === "list") return ir.elements.some(carriesEnumCandidates);
  if (ir.kind === "object") return ir.fields.some((f) => carriesEnumCandidates(f.value));
  if (ir.kind === "ternary")
    return carriesEnumCandidates(ir.then) || carriesEnumCandidates(ir.otherwise);
  if (ir.kind === "paren") return carriesEnumCandidates(ir.inner);
  return false;
}

function calleeParams(name: string, env: Env): { name: string; type: TypeIR }[] | undefined {
  const decl = findFunctionInEnv(env, name) ?? findOperationInEnv(env, name);
  if (!decl) return undefined;
  return decl.params.map((p) => ({ name: p.name, type: lowerType(p.type, env) }));
}

/** `PaymentGateway.charge(token: t)`: an operation on a port of the body's own
 *  context, the port as receiver (target-language.md §10), as a `port-op`
 *  call.  Undefined when `portName` names no port of the context or `opName`
 *  no operation of it.  One lowering for the call as a value and as a bare
 *  statement. */
export function lowerPortCall(
  env: Env,
  portName: string,
  opName: string,
  args: ExprIR[],
  argNames: (string | undefined)[],
): Extract<ExprIR, { kind: "call" }> | undefined {
  const port = findPortByName(env, portName);
  const portOp = port?.operations.find((o) => o.name === opName);
  if (!port || !portOp || !env.ctx) return undefined;
  const declared = portOp.returnType ? lowerType(portOp.returnType, env) : undefined;
  return {
    kind: "call",
    callKind: "port-op",
    name: opName,
    args,
    ...(argNames.some((n) => n !== undefined) ? { argNames } : {}),
    portRef: {
      context: env.ctx.name,
      port: port.name,
      op: portOp.name,
      kind: portOp.kind === "effect" ? "effect" : "read",
    },
    ...(declared ? { resultType: declared } : {}),
  };
}

/** The arguments `receiver.op(…)` passes to a `patch(…)` operation, one per
 *  parameter: the record's fields for `op(cmd)`, and the row's own value for
 *  a parameter the call leaves out.  `undefined` for every other call. */
export function patchCallArgs(
  opName: string,
  callArgs: readonly BoundArg[],
  lowered: ExprIR[],
  receiver: ExprIR,
  receiverType: TypeIR,
  env: Env,
): { args: ExprIR[]; fromRecord?: true } | undefined {
  const t = receiverType.kind === "optional" ? receiverType.inner : receiverType;
  if (t.kind !== "entity") return undefined;
  const agg = findEntityByName(homeEnv(env, t), t.name);
  if (!agg || !isAggregate(agg)) return undefined;
  const op = agg.members.find((m) => m.$type === "Operation" && m.name === opName);
  if (!op || !isPatchOperation(op)) return undefined;
  const member = (of: ExprIR, ofType: TypeIR, name: string, type: TypeIR): ExprIR => ({
    kind: "member",
    receiver: of,
    member: name,
    receiverType: ofType,
    memberType: type,
  });
  const fieldType = (name: string): TypeIR => {
    const p = aggregateChainProperty(agg, name);
    return p ? lowerType(p.type, env) : UNRESOLVED_PLACEHOLDER;
  };
  const stored = (name: string): ExprIR =>
    member(structuredClone(receiver), t, name, fieldType(name));
  const [only] = lowered;
  if (
    lowered.length === 1 &&
    !callArgs[0]?.name &&
    only?.kind === "ref" &&
    only.type?.kind === "entity" &&
    only.type.declKind !== "aggregate" &&
    only.type.declKind !== undefined
  ) {
    const record = findPayloadByName(homeEnv(env, only.type), only.type.name);
    if (record) {
      const recordType = only.type;
      return {
        args: op.params.map((p) => {
          const f = record.fields.find((x) => x.name === p.name);
          return f
            ? member(structuredClone(only), recordType, p.name, lowerType(f.type, env))
            : stored(p.name);
        }),
        fromRecord: true,
      };
    }
  }
  if (lowered.length >= op.params.length || !callArgs.every((a) => a.name)) return undefined;
  return {
    args: op.params.map((p) => {
      const i = callArgs.findIndex((a) => a.name === p.name);
      return i >= 0 ? lowered[i]! : stored(p.name);
    }),
  };
}

/** Repoint each argument of a by-name call at the type its PARAMETER declares
 *  (F-022).  Positional by index; a named-argument call matches by name, so
 *  `issue(to: Draft)` resolves the same way as `issue(Draft)`.  A no-op for
 *  every argument that is not an ambiguous bare enum value. */
/** Repoint the fields of an `Agg.create(…)` input at the aggregate's
 *  DECLARED property types (F-022).
 *
 *  The create input is a structural object literal, so its fields lower
 *  context-free — but every key NAMES a property, and that property's type is
 *  the slot's expected type exactly as for a field default.  Without this,
 *  `SalesOrder.create(status: Draft)` in a context that also declares
 *  `enum QuoteStatus { Draft, … }` reaches phase (7) looking context-free and
 *  is reported as ambiguous, though the slot says precisely which enum it is.
 *  (`web/src/examples/erp/sales.ddd` is exactly this shape.) */
/** The create-input record an aggregate factory call's positional / named
 *  arguments build, or `undefined` when the receiver is no aggregate or the
 *  arguments map onto no record (refused at phase ④, `loom.create-args`). */
function isFactoryCall(aggName: string, member: string, env: Env): boolean {
  if (member === "create") return true;
  const agg = findEntityByName(env, aggName);
  return !!agg && isAggregate(agg) && isFactoryMember(agg, member);
}

function factoryInputRecord(
  aggName: string,
  ms: MemberSuffix,
  args: ExprIR[],
  env: Env,
): ExprIR | undefined {
  const agg = findEntityByName(env, aggName);
  if (!agg || !isAggregate(agg)) return undefined;
  const fields = factoryRecordFields(agg, ms.args, ms.member);
  if (!fields) return undefined;
  const lowered = new Map(ms.args.map((a, i) => [a.value, args[i]!] as const));
  return {
    kind: "object",
    fields: fields.map((f) => ({ name: f.name, value: lowered.get(f.value)! })),
  };
}

function retargetCreateInput(aggName: string, args: ExprIR[], env: Env): ExprIR[] {
  if (!args.some(carriesEnumCandidates)) return args;
  const agg = findEntityByName(env, aggName);
  if (!agg || !isAggregate(agg)) return args;
  const slots = new Map<string, TypeIR>();
  for (const p of chainProperties(agg)) slots.set(p.name, lowerType(p.type, env));
  return args.map((a) =>
    a.kind === "object"
      ? {
          ...a,
          fields: a.fields.map((f) => ({
            ...f,
            value: retargetEnumValue(f.value, slots.get(f.name)),
          })),
        }
      : a,
  );
}

export function retargetCallArgs(
  name: string,
  args: ExprIR[],
  argNames: ReadonlyArray<string | undefined> | undefined,
  env: Env,
): ExprIR[] {
  if (!args.some(carriesEnumCandidates)) return args;
  const params = calleeParams(name, env);
  if (!params) return args;
  return args.map((a, i) => {
    const key = argNames?.[i];
    const p = key ? params.find((q) => q.name === key) : params[i];
    return p ? retargetEnumValue(a, p.type) : a;
  });
}

/** `<on>.<name>(args)` where `on` is a contained part that declares the operation `name`,
 *  or undefined for any other member. */
export function partOperationCall(
  on: ExprIR,
  type: TypeIR,
  name: string,
  written: readonly BoundArg[],
  env: Env,
): Extract<ExprIR, { kind: "call"; callKind: "part-operation" }> | undefined {
  const held = type.kind === "optional" ? type.inner : type;
  if (held.kind !== "entity" || held.declKind !== "part") return undefined;
  const op = partOperation(findEntityByName(env, held.name), name);
  if (!op) return undefined;
  const names = written.map((a) => a.name || undefined);
  return {
    kind: "call",
    callKind: "part-operation",
    name,
    on,
    part: held.name,
    args: written.map((a, i) => {
      const key = names[i];
      const p = key ? op.params.find((q) => q.name === key) : op.params[i];
      return p ? lowerExprInContext(a.value, lowerType(p.type, env), env) : lowerExpr(a.value, env);
    }),
    ...(names.some((n) => n !== undefined) ? { argNames: names } : {}),
    ...(op.returnType ? { resultType: lowerType(op.returnType, env) } : {}),
  };
}

/** `id` is the ONE magic identifier the grammar resolves instead of the
 *  lowerer: `IdRef: {infer IdRef} 'id';` sits in `PrimaryExpr` BEFORE `NameRef`
 *  (`ddd.langium`), so a bare `id` in expression position is never a `NameRef`
 *  and never reaches `resolveNameRef`.  `Parameter.name` meanwhile admits `id`
 *  via `LooseName`, so `create(id: WorkOrder id)` declares a perfectly legal
 *  binding whose every USE the parser has already decided means the implicit
 *  aggregate identity.  (The binders that can claim the name are exactly the
 *  ones whose name slot is `LooseName`: `Parameter.name`, shared by all 18
 *  `params+=Parameter` declarations — `find`, `criterion`, `retrieval`,
 *  `projection`, `operation`, `create`, `destroy`, the handlers,
 *  `function`, `page`, `component`, `action`, a `domainService` operation — so
 *  this was never workflow-specific; plus the three inline event-handler params
 *  `Apply.param` / `OnDecl.param` / `ProjectionOn.param`, which bind through
 *  the same `withLocal(…, "param", …)` and so are covered here too.  A `let`
 *  CANNOT claim it: `LetStmt` / `IfLetStmt` / `Lambda.param` are plain `ID`.)
 *
 *  Left alone that lowers to `{kind:"id"}`, which every backend renders as an
 *  IMPLICIT-RECEIVER access (`this._id` / `self._id` / `this.Id`).  Inside a
 *  workflow — a module-level function with no receiver — the emitted code is
 *  unbound: `await workOrders.getById(this._id)` in Hono, `self._id` (ruff
 *  F821) in Python.  Nothing diagnoses it, because the collision is invisible
 *  to both name resolution (which never runs) and the type checker (which types
 *  a workflow's `id` as `unknown`).  F-025.  In a repository `find` it is worse
 *  than wrong output: the marker is outside the declared query-emission
 *  vocabulary, so `buildFindWhereClause` REFUSES and codegen dies on a model
 *  `ddd parse` reports as clean.
 *
 *  So: a binding named `id` in scope SHADOWS the implicit identity, exactly as
 *  a parameter shadows a like-named field everywhere else in the language (the
 *  same precedence `resolveNameRef` already gives criterion args and locals
 *  over `this`-props).  The `id` keyword keeps its magic meaning wherever no
 *  binding claims the name — which is every aggregate/part body that doesn't
 *  declare one, i.e. essentially all existing source. */
const ID_NAME = "id";

/** True when some binder in `env` claims the name `id` — in practice a
 *  parameter (`Parameter.name` or an `apply` / `on` handler's event param),
 *  since no other binder's grammar rule admits the keyword, but
 *  written against every binder source `resolveNameRef` consults (inlined
 *  criterion arguments and absence-match aliases included) so the two agree on
 *  what counts as "bound" even if `LooseName` later reaches another rule. */
function hasIdBinding(env: Env): boolean {
  return (
    env.criterionArgs?.has(ID_NAME) === true ||
    env.refAliases?.has(ID_NAME) === true ||
    env.locals.has(ID_NAME)
  );
}

/** The typed call `<resource>.<operationId>(…)` on a resource bound to an
 *  in-system api, or `undefined` when the api serves no such operation.  Read
 *  by the expression path and by a workflow's bare call statement, so the two
 *  lower to the same node. */
export function remoteApiCall(
  apiName: string,
  resourceName: string,
  operationId: string,
  args: ExprIR[],
  argNames: (string | undefined)[],
): { call: ExprIR; resultType: TypeIR } | undefined {
  const opDef = findApiOperations(apiName)?.find((o) => operationCallName(o) === operationId);
  if (!opDef) return undefined;
  const call: ExprIR = {
    kind: "call",
    callKind: "remote-api-op",
    name: operationId,
    args: sentNumbers(args, argNames, opDef.params),
    ...(argNames.some((n) => n !== undefined) ? { argNames } : {}),
    remoteApiOp: {
      resourceName,
      apiName,
      operationId: opDef.id,
      method: opDef.method,
      path: opDef.path,
      params: opDef.params.map((p) => ({ name: p.name, location: p.location, type: p.type })),
      errorStatuses: [...opDef.errorStatuses],
      ...(opDef.kind === "create" ? { answersId: true as const } : {}),
    },
  };
  // A 204 (destroy) has no success body.  There is no `void` primitive in the
  // IR, so it falls back to `string` as the void resource verbs (`put` /
  // `enqueue` / `send`) do in `verbResultType`: `let x = orders.destroyOrder(id)`
  // type-checks against a value that is not there.
  return { call, resultType: opDef.responseType ?? { kind: "primitive", name: "string" } };
}

/** `{ boundApi }` when the resource handle `name` binds an in-system `api`
 *  (M-T4.8), else `{}` — spread into a `resourceOp` so the IR validator can
 *  refuse a raw verb on such a resource (`loom.resource-verb-invalid`). */
export function boundApiOf(name: string, env: Env): { boundApi?: string } {
  const api = env.resourceApis?.get(name);
  return api ? { boundApi: api } : {};
}

/** The kind of the ambient resource handle `name` names, or `undefined` when
 *  no resource of that name is in scope or an inner name shadows it: a lexical
 *  binder (a param, a `let`, an absence-match alias), or a data member of the
 *  enclosing aggregate / part / value object / workflow / projection.  The
 *  single test every "is this head a resource handle" site asks, so the
 *  expression path and the two statement paths (`lower-stmt.ts`,
 *  `lower-workflow.ts`) cannot disagree about what a shadowed name means. */
export function ambientResourceKind(name: string, env: Env): ResourceKind | undefined {
  const kind = env.resources?.get(name);
  if (!kind || env.locals.has(name) || env.refAliases?.has(name)) return undefined;
  const owner = ownerOfEnv(env);
  const shadowed =
    owner &&
    ownerMembersOf(owner, env).some((m) => dataMemberRef(m, name, false, env) !== undefined);
  return shadowed ? undefined : kind;
}

/** The enclosing entity / value object / workflow / projection a bare name or `this.` read resolves against. */
function ownerOfEnv(env: Env) {
  return env.part ?? env.aggregate ?? env.valueObject ?? env.workflow ?? env.projection;
}

/**
 * The owner's members as a bare name sees them.  An aggregate's `this`-props
 * include the ones it inherits through `extends` — the base's members are
 * merged onto the subtype at ENRICH time, which is after this pass, so the
 * chain has to be walked here (see `memberOwnerChain`).  Own members shadow
 * the base's.
 */
function ownerMembersOf(
  owner: NonNullable<ReturnType<typeof ownerOfEnv>>,
  env: Env,
): readonly AstNode[] {
  return owner === env.aggregate && isAggregate(owner)
    ? memberOwnerChain(owner).flatMap((o): readonly AstNode[] => o.members)
    : owner.members;
}

/**
 * The `this`-property ref for member `m` when it is the data member called
 * `name` (property / containment / derived).  The one place a property read is
 * given its IR shape: the bare spelling (`total`) and the dotted spelling
 * (`this.total`) both come through here, so every backend sees a single node.
 */
function dataMemberRef(m: AstNode, name: string, isVo: boolean, env: Env): ExprIR | undefined {
  const typeOf = (t: TypeRef) => lowerType(t, undefined, env);
  if (isProperty(m) && m.name === name) {
    return {
      kind: "ref",
      name,
      refKind: isVo ? "this-vo-prop" : "this-prop",
      type: m.unchecked ? markUnchecked(typeOf(m.type)) : typeOf(m.type),
    };
  }
  if (isContainment(m) && m.name === name) {
    const partName = m.partType?.ref?.name ?? "Unknown";
    const part: TypeIR = {
      kind: "entity",
      name: partName,
      declKind: "part",
      ...foreignContextOf(m.partType?.ref, env.ctx),
    };
    const t: TypeIR = m.collection
      ? { kind: "array", element: part }
      : m.optional
        ? { kind: "optional", inner: part }
        : part;
    return { kind: "ref", name, refKind: "this-prop", type: t };
  }
  if (isDerivedProp(m) && m.name === name) {
    return { kind: "ref", name, refKind: "this-derived", type: typeOf(m.type) };
  }
  return undefined;
}

/** `this.<name>` resolved against the enclosing owner, or undefined outside domain-logic bodies or when `name` is not one of its data members. */
export function thisDataRef(name: string, env: Env): ExprIR | undefined {
  if (!env.thisPropRead) return undefined;
  const owner = ownerOfEnv(env);
  if (!owner) return undefined;
  const isVo = !!env.valueObject;
  for (const m of ownerMembersOf(owner, env)) {
    const r = dataMemberRef(m, name, isVo, env);
    if (r) return r;
  }
  return undefined;
}

/** The operating tenant's type: the id of the tenancy's registry.  Without a
 *  tenancy the read is refused, and any type does. */
function tenantType(at: AstNode | undefined): TypeIR {
  const registry = at && tenantRegistryAt(at);
  if (!registry) return { kind: "primitive", name: "string" };
  const here = AstUtils.getContainerOfType(at, isBoundedContext)?.name;
  return {
    kind: "id",
    targetName: registry.name,
    ...(registry.context === here ? {} : { context: registry.context }),
  };
}

export function resolveNameRef(name: string, env: Env, node?: AstNode): ExprIR {
  // Criterion-parameter substitution — while inlining a criterion body, a
  // bare reference to one of its parameters resolves to the caller's
  // already-lowered argument expression.  Wins over candidate fields so a
  // parameter shadows a field of the same name (matches function-body
  // parameter scoping).
  if (env.criterionArgs?.has(name)) {
    return env.criterionArgs.get(name) as ExprIR;
  }
  // A page's `use` handle is the read it names.
  const use = env.uses?.get(name);
  if (use) return use;
  // `currentTenant` — the OPERATING-scope accessor: the id of the tenant the
  // request operates in.  One accessor on the surface, one execution-context
  // frame underneath: it lowers to the derived principal member
  // `currentUser.operatingTenant`, so every backend's existing principal
  // threading (the `current-user` ref — auth params, ambient accessors,
  // `usesUser` detection) carries it with no new plumbing, and the value is set
  // in exactly one place per backend — the auth middleware's fail-closed switch
  // gate.  Unshadowable, like `currentUser`.  A member or call on it is refused
  // at the AST (`loom.tenant-context-surface`).
  if (name === CURRENT_TENANT_ACCESSOR) {
    const userShape: TypeIR = { kind: "entity", name: USER_SHAPE_NAME, declKind: "principal" };
    return {
      kind: "member",
      receiver: { kind: "ref", name: "currentUser", refKind: "current-user", type: userShape },
      member: PRINCIPAL_OPERATING_TENANT,
      receiverType: userShape,
      memberType: tenantType(env.ctx ?? node),
    };
  }
  // `currentUser` magic identifier — resolves to a synthetic entity
  // shape backed by the system's `user { ... }` block.  Always wins
  // over locals so a let-binding can't shadow it.  When no user block
  // is declared the name falls through to ordinary local / property
  // / enum lookup so source files without auth still parse normally.
  if (name === "currentUser" && env.user) {
    return {
      kind: "ref",
      name: "currentUser",
      refKind: "current-user",
      type: { kind: "entity", name: USER_SHAPE_NAME, declKind: "principal" },
    };
  }
  // Absence-match binding alias (Env.refAliases) — the binding is the
  // narrowed subject itself, so the ref lowers to the aliased subject ref.
  // Checked before locals so the binding shadows a same-named outer local
  // (ordinary binding scoping), after `currentUser` so that stays
  // unshadowable.
  const alias = env.refAliases?.get(name);
  if (alias) return alias;
  // Criterion candidate alias (`criterion … of T as o`): a bare `o` IS the
  // candidate — resolve it exactly as `this`, so `o.region` lowers identically
  // to `this.region` and stays SQL-queryable.
  // A name the expression itself binds (a lambda's parameter, the row of an
  // `exists`) is the nearer one.
  const local = env.locals.get(name);
  const inner = local?.kind === "lambda" || local?.kind === "row";
  if (name === env.candidateAlias && !inner) return { kind: "this" };
  // A component's `action` param is a handler, not a value: it falls through to
  // the action-ref arm, so every handler slot binds it.
  const handlerParam = local?.type.kind === "action" && env.actions?.has(name) === true;
  if (local && !handlerParam) {
    const refKind = local.kind;
    return {
      kind: "ref",
      name: local.irName ?? name,
      refKind,
      type: local.type,
      ...(local.written === undefined ? {} : { written: local.written }),
    };
  }
  // Ambient resource handle (`files`, `jobs`, …) — a `resource X { for:
  // <thisCtx>, … }` declaration in scope, unless an inner name shadows it
  // (`ambientResourceKind`).  The type is a synthetic marker; a `.verb(...)`
  // call on this ref lowers to a `resource-op` (see `applySuffixToRecv`).
  const resourceKind = ambientResourceKind(name, env);
  if (resourceKind) {
    const boundApi = env.resourceApis?.get(name);
    return {
      kind: "ref",
      name,
      refKind: "resource",
      resourceName: name,
      resourceKind,
      ...(boundApi ? { resourceApiName: boundApi } : {}),
      type: { kind: "entity", name: RESOURCE_HANDLE_SHAPE, declKind: "synthetic" },
    };
  }
  // Property of enclosing entity / value object / workflow.  A workflow is a
  // state-bearing entity (workflow-and-applier.md A2): its `Property` members
  // resolve as `this`-props exactly like aggregate fields.
  const owner = ownerOfEnv(env);
  if (owner) {
    const isVo = !!env.valueObject;
    for (const m of ownerMembersOf(owner, env)) {
      const dataRef = dataMemberRef(m, name, isVo, env);
      if (dataRef) return dataRef;
      if (isFunctionDecl(m) && m.name === name) {
        // A workflow `function` is a per-workflow-scoped module helper, not a
        // `this`-method — carry the workflow name so a bare (nullary) reference
        // renders `<wf><fn>` rather than `this.<fn>`.
        if (owner === env.workflow) {
          return { kind: "ref", name, refKind: "workflow-fn", wfScope: env.workflow?.name };
        }
        return { kind: "ref", name, refKind: "helper-fn" };
      }
    }
  }
  // Named page/component action reference — a bare `onSubmit: next` /
  // `rowAction: add` handler arg.  Resolves to a fully-typed `action-ref`
  // carrying the action's single declared payload param type (undefined ⇒
  // nullary), so backends + the validator never re-resolve.  `env.actions`
  // is populated only while lowering a page/component body; elsewhere this
  // is skipped and the name falls through to the ordinary path.
  if (env.actions?.has(name)) {
    const { paramType } = env.actions.get(name) as { paramType?: TypeIR };
    return { kind: "action-ref", actionName: name, ...(paramType ? { paramType } : {}) };
  }
  // Parameterless criterion reference — inline the predicate body.  A
  // parameterised criterion referenced bare (no argument list) falls
  // through to the unresolved path; the validator reports the arity
  // mismatch (`loom.criterion-arity`).
  {
    const crit = findCriterionInEnv(env, name);
    if (crit && crit.params.length === 0) {
      return inlineCriterion(crit, [], env);
    }
    // Parameterless policy-function reference (`IsManager`) — inline the
    // ambient predicate body (auth).  A parameterised policy function
    // referenced bare falls through; the validator reports the arity mismatch
    // (`loom.policy-fn-arity`).
    const policyFn = findPolicyFnInEnv(env, name);
    if (policyFn && policyFn.params.length === 0) {
      return inlinePolicyFn(policyFn, [], env);
    }
  }
  // Enum value lookup — only when an enclosing context exists.  E2E
  // test bodies have no `ctx`; bare names there are treated as
  // unresolved refs and rendered verbatim by the e2e renderer.
  //
  // Context-local enums are consulted first and shadow the ambient root-level
  // kernel enums (`Priority.Normal` from a sibling file) as a LEVEL.  Within
  // the winning level the lookup keeps EVERY enum declaring the name rather
  // than stopping at the first: `enumValueRef` marks the ref ambiguous and the
  // use site's expected type resolves it (`retargetEnumValue`).  See the
  // F-022 note above `enumCandidatesFor`.
  if (env.ctx) {
    const ref = enumValueRef(name, enumCandidatesFor(name, env, node));
    if (ref) return ref;
  }
  // UI body enum value (`o.vis == Public` in a page / component / store).
  //
  // A `ui` body has NO enclosing `ctx` — it sits at the system level and may
  // read several contexts through its api params — so both scans above are
  // skipped and a bare enum-value reference fell all the way to
  // `refKind: "unknown"`.  Every shared-walker frontend then emitted
  // `/* unresolved: Public */ undefined` (an undeclared identifier in Dart,
  // an unbound variable on HEEx) with zero diagnostics: valid `.ddd` in,
  // silently wrong output out.
  //
  // Resolution walks the ui's OWN document (every `enum` at any depth — the
  // two ambient indices installed by `lowerProject` are built by walking
  // `members`, and a `subdomain` holds its contexts in `contexts`, so a
  // `subdomain { context { enum … } }` never reaches either of them), then
  // falls back to the cross-document ambient kernel index.  Reached only after
  // locals / params / state / derived / actions / criteria, so a same-named
  // binding still shadows the enum member exactly as before.
  //
  // Gated to ui bodies and to `test e2e` bodies that call an api
  // (`wireValues`), where the value is its wire string.
  // The two ui-only Env indices mark the body: `actions` is set on every
  // page/component/store body env, `stores` on every body of a ui that
  // declares one (a store's own state inits lower before `actions` binds).
  if (
    !env.ctx &&
    (env.actions !== undefined || env.stores !== undefined || env.wireValues === true) &&
    !headsApiMember(name, node)
  ) {
    const ref = enumValueRef(name, enumCandidatesFor(name, env, node));
    if (ref) return ref;
  }
  // `currentUser` that resolved to NOTHING — no user block, and no local,
  // property, enum value or any other binding of that name.  It still lowers as
  // the PRINCIPAL ref, not as `unknown`.
  //
  // The `env.user` arm near the top of this function handles the ordinary case
  // and types the ref against the declared `user { … }` shape.  Reaching here
  // means the system declares no such block, and the historical behaviour was
  // to fall through to `refKind: "unknown"` so "source files without auth still
  // parse normally".  That protects nothing — across all 461 tracked `.ddd` the
  // only two that read `currentUser` without a visible `user { }` are
  // `examples/sales-ui.ddd` (pinned UNPARSEABLE) and `web/src/examples/erp/
  // hr.ddd`, whose block lives in the project entry that imports it — and it
  // costs a whole class of silent breakage:
  //
  //   `exprUsesCurrentUser()` tests `refKind === "current-user"`, so an
  //   `unknown` here makes `loom.stamp-principal-without-auth` (phase ⑦,
  //   principal-guard-checks.ts) blind to the very model it exists to refuse.
  //   `aggregate X is attributed` on a deployable with no auth then validated
  //   `0 error(s), 0 warning(s)` and emitted a DANGLING principal reference on
  //   all five backends — elixir `undefined variable "current_user"`, node
  //   `TS2304`, dotnet `CS0103`, java `cannot find symbol`, python a
  //   request-time `NameError`.
  //
  // The gate was never weak: `dotnet-stamping.test.ts` asserts it fires, and it
  // does — for a HAND-WRITTEN `stamp onCreate { createdBy := currentUser }` in
  // a system that declares `user { }`.  A capability macro injects the same
  // read into a system that declares none, and that spelling took this path.
  // Resolving it here is what puts the macro-injected form in front of the
  // gate; the diagnostic, and its wording, are already written.
  //
  // Deliberately LAST: an actual local/property/enum named `currentUser` still
  // shadows it in a system without auth, exactly as before.  Only the case that
  // previously dangled changes.
  // A bare role (`currentUser.role == clerk`) or permission
  // (`currentUser.permissions.contains(ordersRead)`) name of the catalogues: the
  // string the claim carries on the wire.  After every binding, so a local or
  // enum value of the same name still wins.
  if (node) {
    const cat = catalogueString(name, node);
    if (cat !== undefined) return lit("string", cat);
  }
  if (name === "currentUser") {
    return {
      kind: "ref",
      name: "currentUser",
      refKind: "current-user",
      type: { kind: "entity", name: USER_SHAPE_NAME, declKind: "principal" },
    };
  }
  return { kind: "ref", name, refKind: "unknown" };
}

/** The literal an undeclared `permissions.<name>` lowers to: a sentinel string
 *  no principal holds, which `loom.unknown-permission` refuses. */
function unknownPermissionLit(name: string, node: AstNode): ExprIR {
  return {
    kind: "literal",
    lit: "string",
    value: `__unknown_permission__:${name}`,
    origin: originFor(node),
  };
}

/** The target of a call `resolveCallKind` classified, with the payload its
 *  kind carries.  A workflow `function` is emitted as a per-workflow-scoped
 *  helper (a workflow body is not a class), so the call carries the enclosing
 *  workflow's name; each backend renders `<wf><fn>(args)`.  An operation
 *  self-call lowers to `private-operation` regardless of the target's
 *  `private` modifier, so the call carries the resolved privacy: backends that
 *  name public and private operations differently render it against the right
 *  def-site name (Python `self.reserve` vs `self._reserve`). */
function localCallTarget(
  callKind: ReturnType<typeof resolveCallKind>,
  name: string,
  env: Env,
): CallTarget {
  switch (callKind) {
    case "workflow-fn":
      // `resolveCallKind` answers `workflow-fn` only inside a workflow.
      return { callKind, wfScope: env.workflow?.name ?? "" };
    case "private-operation":
      return { callKind, targetPrivate: findOperationInEnv(env, name)?.private ?? false };
    // A bare or `this.` call reaches an operation of the enclosing part alone.
    case "part-operation":
      return { callKind, on: { kind: "this" }, part: env.part?.name ?? "" };
    default:
      return { callKind };
  }
}

function resolveCallKind(
  name: string,
  env: Env,
):
  | "function"
  | "workflow-fn"
  | "value-object-ctor"
  | "private-operation"
  | "part-operation"
  | "free" {
  // A workflow's own `function` helper — emitted as a per-workflow-scoped
  // module helper (a workflow body is not a class), so it gets its own callKind
  // distinct from an aggregate `function` (which renders `this.<fn>`).
  if (env.workflow) {
    for (const m of env.workflow.members) {
      if (isFunctionDecl(m) && m.name === name) return "workflow-fn";
    }
  }
  // Check enclosing aggregate / part for functions and operations
  const owners: Array<Aggregate | EntityPart | ValueObject | undefined> = [
    env.part,
    env.aggregate,
    env.valueObject,
  ];
  for (const o of owners) {
    if (!o) continue;
    for (const m of o.members) {
      if (isFunctionDecl(m) && m.name === name) return "function";
      if (isPartOperation(m) && m.name === name) return "part-operation";
      if (isOperation(m) && m.name === name) return "private-operation";
    }
  }
  if (inheritedFunction(env.aggregate, name)) return "function";
  // Value-object constructor (only when a context is in scope).
  if (env.ctx) {
    for (const m of env.ctx.members) {
      if (isValueObject(m) && m.name === name) return "value-object-ctor";
    }
  }
  return "free";
}

/**
 * IR-layer mirror of the typing pass's `arithmetic`/comparison
 * logic, but operating on `TypeIR` and dispatching on the operator.
 *
 * Used to populate `leftType`/`resultType` on binary IR nodes so
 * backends never re-run expression-type inference.  Rules:
 *   • Logical (`&&`, `||`) and comparison (`==` `!=` `<` `<=` `>` `>=`)
 *     → primitive bool, regardless of operand types.
 *   • Arithmetic with money operands is closed: `money ± money =
 *     money`, `money × {int|long|decimal} = money` (commutative),
 *     `money ÷ scalar = money`.  Anything else involving money falls
 *     through to the left operand's type (best-effort — the validator
 *     is expected to reject the mix upstream).
 *   • Otherwise the existing `int → long → decimal` widening applies
 *     when both operands are in that chain.
 *
 * For non-numeric, non-money operands the function returns the left
 * operand's type (matches the prior behaviour of `widenNumeric`).
 */
/**
 * Lower an expression in a context that knows the target type — used
 * by assignment / derived prop / typed-parameter binding so a bare
 * numeric literal flowing into a money/long/decimal-typed target is
 * elaborated to the matching IR literal kind rather than its
 * source-form default (IntLit → "int", DecLit → "decimal").  Other
 * expressions pass through unchanged.
 *
 * Why this matters:
 *   • For money: backends emit `new Decimal("...")` / `Decimal.new("...")`
 *     for money literals — without elaboration the inline transform
 *     never fires and the literal renders as a raw JS number / float.
 *   • For long: large literals (e.g. `9999999999`) must carry the
 *     `L` suffix when emitted to C# (`long big = 9999999999L;`),
 *     otherwise the literal parses as int and overflows.  Without
 *     elaboration the IR carries `lit("int", ...)` and the .NET
 *     emitter has no signal to add the suffix.
 *   • For decimal: backends mostly tolerate `lit("int", "5")` in a
 *     decimal context via implicit conversions (C# / TS), but the
 *     IR-side type-honesty is the bridge for any future emitter
 *     (Rust's `rust_decimal::Decimal::from(5)` vs raw `5`).
 *
 * The promotion is one-sided in all cases: a typed VALUE (e.g.
 * `taxRate: decimal` used in a money context, or `count: int` used
 * in a long context) still rejects per the strict binary validator
 * (#506).  Only bare IntLit / DecLit AST nodes — which carry no
 * user-chosen type — flow.
 */
export function lowerExprInContext(
  expr: Expression | undefined,
  expected: TypeIR,
  env: Env,
): ExprIR {
  const slot = expected.kind === "optional" ? expected.inner : expected;
  if (expr && slot.kind === "primitive") {
    const promoted = tryPromoteNumericLit(expr, slot.name);
    if (promoted) return promoted;
  }
  // The same seam carries the OTHER contextual resolution: a bare enum value
  // whose name is declared by more than one enum in scope is repointed at the
  // enum this slot expects (F-022).  Field / param defaults, `:=` RHSs and
  // `emit` fields all reach the lowerer through here, so they all get it.
  return retargetEnumValue(lowerExpr(expr, env), expected);
}

/** `expr` as a value of the declared type (`let x: T = expr`): the contextual
 *  lowering above, plus an explicit numeric widening (`int` → `long` /
 *  `decimal`, `long` → `decimal`) of a non-literal value. A backend that infers
 *  a local's type from its initializer (`var` in C# and Java) then gets the
 *  declared type, so a later `/` divides as a `decimal`, not an `int`. */
export function lowerExprAsDeclared(
  expr: Expression | undefined,
  declared: TypeIR,
  env: Env,
): ExprIR {
  const value = lowerExprInContext(expr, declared, env);
  if (declared.kind !== "primitive" || value.kind === "literal") return value;
  const from = passType(expr, env);
  if (from.kind !== "primitive") return value;
  const widens =
    (from.name === "int" && (declared.name === "long" || declared.name === "decimal")) ||
    (from.name === "long" && declared.name === "decimal");
  return widens ? { kind: "convert", target: declared.name, from: from.name, value } : value;
}

/** Lower an `emit E { f: <expr>, … }` field list, promoting a bare numeric
 *  literal against the event field's declared type — the same contextual
 *  promotion the aggregate-create service and `:=` paths apply.  Shared by
 *  the aggregate (`lower-stmt.ts`) and workflow (`lower-workflow.ts`) emit
 *  lowerers so both promote identically (C1). */
export function lowerEmitFields(
  ev: EventDecl | undefined,
  fields: readonly { name: string; value: Expression }[],
  env: Env,
): { name: string; value: ExprIR }[] {
  const fieldTypeOf = new Map<string, TypeIR>();
  if (ev) {
    for (const f of ev.fields) fieldTypeOf.set(f.name, lowerType(f.type, env));
  }
  const provided = fields.map((f) => {
    const target = fieldTypeOf.get(f.name);
    return {
      name: f.name,
      value: target ? lowerExprInContext(f.value, target, env) : lowerExpr(f.value, env),
    };
  });
  // An optional event field the emit leaves out is an explicit `null`: the
  // event type declares the field (`T | null`, a required record parameter, a
  // dataclass field with no default), so a backend that rendered only the
  // provided fields would emit a constructor call that does not compile (or
  // raises) and a wire payload without the key.
  const given = new Set(fields.map((f) => f.name));
  for (const [name, type] of fieldTypeOf) {
    if (type.kind === "optional" && !given.has(name))
      provided.push({ name, value: lit("null", "null") });
  }
  return provided;
}

/** Detect a bare numeric literal AST node and rewrite it to the
 *  target primitive's literal IR kind.  Returns null for any
 *  expression that isn't an IntLit or DecLit (typed values, member
 *  access, calls, etc.) — those keep their original lowering and
 *  remain subject to the strict same-value-type rules.
 *
 *  Promotions:
 *    IntLit → "long"    when target is long      (.NET emits L suffix)
 *    IntLit → "decimal" when target is decimal   (.NET emits m suffix)
 *    IntLit → "money"   when target is money
 *    DecLit → "money"   when target is money
 *    DecLit → "decimal" is a no-op (already lit("decimal", ...))
 *
 *  Narrowing (DecLit → int, DecLit → long) is intentionally NOT
 *  admitted — a fractional literal in an integer context is almost
 *  certainly a typo, and the strict gate should surface it. */
/** When a binary operand is typed as long / decimal / money, that
 *  type is the "anchor" the other operand's bare numeric literal
 *  promotes against (the binary handler in `lowerExpr`).  Returns
 *  null for non-anchor types (int, string, bool, etc.) — int doesn't
 *  anchor anything because every IntLit already types as int.
 *
 *  `money` anchors only `+`, `-` and the comparisons.  Under `*` / `/` a
 *  literal keeps its own type: `price / 2` is a division by a number, which
 *  every backend renders, where `money ÷ money` is a quotient of two exact
 *  decimals.  Kept in step with the validator mirror
 *  (`src/language/validators/_shared.ts`). */

function tryPromoteNumericLit(expr: Expression, target: PrimitiveName): ExprIR | null {
  // A negated literal (`-1.0`) is the same literal with its sign.
  if (isUnaryExpr(expr) && expr.op === "-") {
    const inner = tryPromoteNumericLit(expr.operand, target);
    return inner?.kind === "literal" ? { ...inner, value: `-${inner.value}` } : null;
  }
  if (target === "money") {
    if (isIntLit(expr)) return lit("money", String(intLiteralValue(expr)));
    if (isDecLit(expr)) return lit("money", expr.value);
  }
  if (target === "long") {
    if (isIntLit(expr)) return lit("long", String(intLiteralValue(expr)));
  }
  if (target === "decimal") {
    if (isIntLit(expr)) return lit("decimal", String(intLiteralValue(expr)));
  }
  return null;
}

/** A number written straight into a call argument or a `return`, as a literal of the type
 *  declared there. */
function declaredNumber(expr: Expression): ExprIR | null {
  if (!isIntLit(expr) && !isDecLit(expr) && !(isUnaryExpr(expr) && expr.op === "-")) return null;
  const slot = literalSlot(expr);
  return slot?.kind === "primitive" ? tryPromoteNumericLit(expr, slot.name) : null;
}

/** The arguments of a call on an api, each bare number of a `money` parameter written as a
 *  `money`: the parameters are the api's derived operation set, which has no declaration to
 *  ask at the number (`declaredNumber`). */
function sentNumbers(
  args: ExprIR[],
  argNames: readonly (string | undefined)[],
  params: readonly { name: string; type?: TypeIR }[],
): ExprIR[] {
  return args.map((arg, i) => {
    const name = argNames[i];
    const declared = (name === undefined ? params[i] : params.find((p) => p.name === name))?.type;
    const type = declared?.kind === "optional" ? declared.inner : declared;
    if (type?.kind !== "primitive" || type.name !== "money") return arg;
    const sign = arg.kind === "unary" && arg.op === "-" ? "-" : "";
    const number = arg.kind === "unary" && sign ? arg.operand : arg;
    return number.kind === "literal" && (number.lit === "int" || number.lit === "decimal")
      ? { ...number, lit: "money", value: `${sign}${number.value}` }
      : arg;
  });
}

/** Wrap a value-IR in a `convert` IR with target=string so backends
 *  emit the same to-string form they'd produce for an explicit
 *  `string(x)` source-level call.  Used by the lowering binary
 *  handler for implicit `string + X` concat — the validator has
 *  already accepted the combination (the typing pass's `arithmetic`).
 *
 *  `from` is derived from the operand's source type — same primitive
 *  name for primitives, `"enum"`/`"id"` sentinels for the non-
 *  primitive admitted sources so backend `renderConvert` dispatches
 *  consistently. */
function wrapInStringConvert(value: ExprIR, fromType: TypeIR): ExprIR {
  let from: PrimitiveName | undefined;
  if (fromType.kind === "primitive") from = fromType.name;
  // enum and `X id` are admitted as stringifiable but aren't
  // primitives; backends inspect the wrapped value's runtime shape
  // (enum value, id newtype) and pick the right host call.  Leaving
  // `from` undefined here is the signal to the backend `convert`
  // renderer to use the source operand's shape via the value
  // itself (rather than the typed-primitive switch).
  return { kind: "convert", target: "string", from, value };
}

/** Lowering hook for the implicit `string + X` concat rule when X is
 *  one of the admitted sources.  Primitives / enum / id wrap in a
 *  `convert` IR (backend-dispatched stringification).  Aggregates
 *  rewrite to a `member(aggregate, "display")` access — `display` is
 *  already string-typed, so no convert wrap is needed.  Both shapes
 *  produce a string-typed result; downstream binary lowering doesn't
 *  need to distinguish. */
function wrapForStringConcat(value: ExprIR, fromType: TypeIR): ExprIR {
  if (fromType.kind === "entity") {
    return {
      kind: "member",
      receiver: value,
      member: "display",
      receiverType: fromType,
      memberType: { kind: "primitive", name: "string" },
    };
  }
  return wrapInStringConvert(value, fromType);
}

/** A typed page link → its route as a string: the literal segments of the
 *  page's `route:`, with each `:name` replaced by the argument passed for the
 *  page parameter of that name (stringified like a `"…" + x` operand).  The
 *  validator (`loom.page-link-*`) has already checked the page, the arity and
 *  the argument types. */
function lowerPageLink(link: ResolvedPageLink, env: Env): ExprIR {
  const stringT: TypeIR = { kind: "primitive", name: "string" };
  const route = pageRoute(link.page) ?? "/";
  const params = link.page.params ?? [];
  const pieces: ExprIR[] = [];
  let text = "";
  const segments = route.split("/");
  segments.forEach((seg, i) => {
    if (i > 0) text += "/";
    const index = seg.startsWith(":") ? params.findIndex((p) => p.name === seg.slice(1)) : -1;
    const arg = index >= 0 ? link.args[index]?.value : undefined;
    if (!arg) {
      text += seg;
      return;
    }
    if (text) pieces.push(lit("string", text));
    text = "";
    const argIR = lowerExpr(arg, env);
    const argType = passType(arg, env);
    const isStr = argType.kind === "primitive" && argType.name === "string";
    pieces.push(isStr ? argIR : wrapForStringConcat(argIR, argType));
  });
  if (text) pieces.push(lit("string", text));
  if (pieces.length === 0) return lit("string", "/");
  let acc = pieces[0]!;
  for (let i = 1; i < pieces.length; i++) {
    acc = {
      kind: "binary",
      op: "+",
      left: acc,
      right: pieces[i]!,
      leftType: stringT,
      resultType: stringT,
    };
  }
  return acc;
}

/** A6 string interpolation — lower a backtick template to plain string
 *  concatenation, so no backend sees a new node.  `strings` are the N+1
 *  literal segments (already delimiter-stripped + unescaped by the value
 *  converter), `holes` the N interleaved expressions.  Each hole rides the
 *  same `string + X` path as an explicit `"…" + x`: string-typed holes pass
 *  through unwrapped, other stringifiable holes get the `convert` /
 *  `.display` wrap (`wrapForStringConcat`).  A non-stringifiable hole is
 *  reported by `loom.interp-hole-type` (the AST validator); we still lower it
 *  totally so codegen never sees a half-node.  Empty segments are dropped;
 *  an all-empty template lowers to `""`. */
function lowerTemplateString(expr: TemplateStr, env: Env): ExprIR {
  const stringT: TypeIR = { kind: "primitive", name: "string" };
  const pieces: ExprIR[] = [];
  for (let i = 0; i < expr.strings.length; i++) {
    const seg = expr.strings[i]!;
    if (seg.length > 0) pieces.push(lit("string", seg));
    const hole = expr.holes[i];
    if (hole) {
      const holeExpr = hole.value;
      const holeIR = lowerExpr(holeExpr, env);
      const holeType = passType(holeExpr, env);
      const isStr = holeType.kind === "primitive" && holeType.name === "string";
      // Same string-concat operand as a format-less hole — this is what the
      // raw path (every backend + Feliz/Flutter/HEEx) renders, so the byte
      // output is identical whether or not a format was spelled.
      //
      // A FORMATTED hole still needs the conversion even when its type is not
      // implicitly stringifiable, because a format is precisely what makes
      // such a hole legal: `{at, date}` admits a `datetime`
      // (`template.ts` — "a `datetime` hole is exactly what these skeletons
      // format"), which a format-LESS hole may not be.  Without the wrap the
      // raw path rendered the `Date` straight into a `string` slot —
      // `get d(): string { return this._placedAt; }`, TS2322 — so a documented
      // format spec emitted a project that does not compile.
      const stringifiable = isImplicitlyStringifiableIR(holeType, env);
      const piece =
        isStr || (!stringifiable && !hole.format) ? holeIR : wrapForStringConcat(holeIR, holeType);
      // A `, format` suffix wraps that operand in the transparent i18n node
      // (LOCKED decision 1).  The wrapper renders as `inner` everywhere except
      // the JS/TS frontends' i18n runtime; the extractor peels it (and its
      // inner coercion) back to the raw value for the ICU `values` object.
      pieces.push(hole.format ? { kind: "i18nFormat", inner: piece, format: hole.format } : piece);
    }
  }
  if (pieces.length === 0) return lit("string", "");
  let acc = pieces[0]!;
  for (let i = 1; i < pieces.length; i++) {
    acc = {
      kind: "binary",
      op: "+",
      left: acc,
      right: pieces[i]!,
      leftType: stringT,
      resultType: stringT,
    };
  }
  return acc;
}

/** Mirror of `type-system.ts`'s `isImplicitlyStringifiable`, on
 *  `TypeIR` instead of `Ty`.  Same set: numeric primitives,
 *  bool, enum, `X id`, plus aggregates that declare a
 *  `derived display: string`.  Used by the lowering binary handler
 *  to decide whether to inject a `convert` node (primitives / enum /
 *  id) or rewrite the operand to `aggregate.display` (aggregates). */
function isImplicitlyStringifiableIR(t: TypeIR, env: Env): boolean {
  if (isImplicitlyStringifiablePrimitiveOrEnum(t)) return true;
  if (t.kind === "entity") return entityHasDisplay(t.name, env);
  return false;
}

/** Env-free subset of `isImplicitlyStringifiableIR` — admits the
 *  primitives / enum / X id that don't need an aggregate lookup.
 *  Used by `binaryResultType` (which has no env) to decide the
 *  result type of `string + X` without re-doing the aggregate
 *  display lookup; aggregate operands fall through to the
 *  type-system-level rule when env-aware code runs. */
function isImplicitlyStringifiablePrimitiveOrEnum(t: TypeIR): boolean {
  if (t.kind === "primitive") {
    return (
      t.name === "int" ||
      t.name === "long" ||
      t.name === "decimal" ||
      t.name === "money" ||
      t.name === "bool"
    );
  }
  if (t.kind === "enum") return true;
  if (t.kind === "id") return true;
  return false;
}

/** True iff `name` resolves to an aggregate (in the current bounded
 *  context) that declares a `derived display: string`.  Entity parts
 *  don't participate; the validator's check on reserved derived names
 *  is aggregate-only. */
function entityHasDisplay(name: string, env: Env): boolean {
  const agg = env.ctx?.members.find((m): m is Aggregate => isAggregate(m) && m.name === name);
  if (!agg) return false;
  return agg.members.some((m) => isDerivedProp(m) && m.name === "display");
}

/** The member-declaration owners a `this.<name>` lookup must consult, nearest
 *  first: the entity itself, then every abstract base it `extends`
 *  (aggregate-inheritance.md), root last.
 *
 *  A subtype's inherited fields are merged onto its `fields` by the ENRICH pass
 *  (phase ⑥), which runs AFTER expression lowering (⑤b) — so a lookup that
 *  walked only `target.members` could not see a base-declared field and fell
 *  through to the `string` fallback below.  That is not cosmetic: a
 *  `criterion Live of Car = !this.retired` whose `retired` lives on the
 *  abstract base typed as `string`, the Drizzle bool-column path then rejected
 *  it, and the capability filter was dropped from every read with no
 *  diagnostic (`F2-CB-C4`).  Resolving the chain here fixes the type at the
 *  ONE place every consumer reads it from, so no backend has to re-derive it.
 *
 *  `seen` keeps a malformed `extends` cycle finite (the language-side
 *  cycle validator rejects those upstream; this just prevents a hang). */
function memberOwnerChain(target: Aggregate | EntityPart): (Aggregate | EntityPart)[] {
  if (!isAggregate(target)) return [target];
  const out: (Aggregate | EntityPart)[] = [target];
  const seen = new Set<string>([target.name]);
  let cur: Aggregate | undefined = target;
  while (cur) {
    const base: Aggregate | undefined = cur.superType?.ref;
    if (!base || seen.has(base.name)) break;
    seen.add(base.name);
    out.push(base);
    cur = base;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Path typing — for assign/add/remove statements
// ---------------------------------------------------------------------------

/** Resolve the terminal stored `Property` a write path targets, for
 *  provenance instrumentation.  v1 handles direct fields on the enclosing
 *  aggregate (`field := …`, `field += …`); nested paths into value
 *  objects / parts are not instrumented yet and return undefined. */
function resolveProvenancedProperty(
  path: PathIR,
  env: Env,
): { prop: Property; type: string } | undefined {
  if (path.segments.length !== 1 || !env.aggregate) return undefined;
  const name = path.segments[0]!;
  for (const m of env.aggregate.members) {
    if (isProperty(m) && m.name === name) {
      return m.provenanced ? { prop: m, type: env.aggregate.name } : undefined;
    }
  }
  return undefined;
}

/** Build the per-site snapshot metadata for an instrumented write, or
 *  undefined when the target is not a provenanced field. */
export function provSiteFor(
  path: PathIR,
  valueNode: Expression | undefined,
  stmt: AstNode,
  env: Env,
  op: ProvSite["op"] = ":=",
  /** The write is `n += v`, whose rule is the whole sum `n + v`: `text` spells it. */
  sum?: { op: "+" | "-"; text: string },
): ProvSite | undefined {
  const hit = resolveProvenancedProperty(path, env);
  if (!hit) return undefined;
  const cst = (stmt as { $cstNode?: { offset: number; length: number } }).$cstNode;
  const start = cst?.offset ?? 0;
  const span = { start, end: start + (cst?.length ?? 0) };
  const docPath = AstUtils.getDocument(stmt).uri.path;
  const { uses, canonical } = valueNode
    ? ruleClosure(valueNode, sum && { op: sum.op, field: hit.prop })
    : { uses: [], canonical: "" };
  return {
    snapshotId: snapshotIdFor({ type: hit.type, field: hit.prop.name, op, canonical }),
    target: { type: hit.type, field: hit.prop.name },
    op,
    exprText: sum?.text ?? cstText(valueNode),
    uses,
    source: { path: docPath, span },
  };
}

/** What `op` is called on its aggregate (`ApiOperationIR.kind` plus the name of
 *  the operation or find behind it): the verb the page's data hooks key on. */
function pageApiVerb(op: ApiOperationIR): string {
  switch (op.kind) {
    case "create":
      return "create";
    case "getById":
      return "byId";
    case "destroy":
      return "delete";
    case "operation":
      return op.operation?.name ?? op.id;
    case "gateProbe":
      return `can${upperFirst(op.operation?.name ?? "")}`;
    case "find":
      return op.find?.name ?? op.id;
  }
}

/** `<Api>.<handler>(args)` for an explicit route of the api: only its path and
 *  query slots are arguments. */
function routeOpCall(
  api: string,
  route: RouteOperation,
  args: ExprIR[],
  argNames: (string | undefined)[],
): ExprIR {
  return {
    kind: "call",
    callKind: "page-api-op",
    name: route.id,
    args: sentNumbers(args, argNames, route.params),
    ...(argNames.some((n) => n !== undefined) ? { argNames } : {}),
    pageApiOp: {
      apiName: api,
      operationId: route.id,
      method: route.method,
      path: route.path,
      params: route.params.flatMap((p) =>
        p.location === "path" || p.location === "query"
          ? [{ name: p.name, location: p.location, type: p.type, wire: p.wire }]
          : [],
      ),
      errorStatuses: [],
      kind: "route",
      aggregate: "",
      verb: route.id,
      ...(route.creates ? { creates: route.creates } : {}),
      ...(route.destroys ? { destroys: route.destroys } : {}),
      ...(route.responseType ? { responseType: route.responseType } : {}),
    },
  };
}

/** `<Api>.<handler>(args)` for an explicit route of `api`; undefined when it
 *  routes no handler of that name. */
export function pageRouteCall(
  api: string,
  handler: string,
  args: ExprIR[],
  argNames: (string | undefined)[],
): ExprIR | undefined {
  const route = findApiRouteOperation(api, handler);
  return route && routeOpCall(api, route, args, argNames);
}

/** `<Api>.<operationId>(args)` from a page or component body, resolved against
 *  the api's operation set; undefined when `api` is no indexed api or routes no
 *  operation of that name. */
export function pageApiOpCall(
  api: string,
  operationId: string,
  args: ExprIR[],
  argNames: (string | undefined)[],
): ExprIR | undefined {
  const opDef = findApiOperations(api)?.find((o) => operationCallName(o) === operationId);
  if (!opDef) return undefined;
  return {
    kind: "call",
    callKind: "page-api-op",
    name: operationId,
    args: sentNumbers(args, argNames, opDef.params),
    ...(argNames.some((n) => n !== undefined) ? { argNames } : {}),
    pageApiOp: {
      apiName: api,
      operationId: opDef.id,
      method: opDef.method,
      path: opDef.path,
      params: opDef.params.map((p) => ({
        name: p.name,
        location: p.location,
        type: p.type,
        wire: p.name,
      })),
      errorStatuses: [...opDef.errorStatuses],
      kind: opDef.kind,
      aggregate: opDef.aggregate,
      verb: pageApiVerb(opDef),
      ...(opDef.kind === "find" && opDef.responseType && pagedReturn(opDef.responseType)
        ? { paged: true as const }
        : {}),
    },
  };
}

/** `t` is an `unchecked` `X id` (through `?`), the reference whose target row
 *  may be absent. */
function followsUncheckedId(t: TypeIR): boolean {
  const base = t.kind === "optional" ? t.inner : t;
  return base.kind === "id" && base.unchecked === true;
}

function asOptional(t: TypeIR): TypeIR {
  return t.kind === "optional" ? t : { kind: "optional", inner: t };
}
