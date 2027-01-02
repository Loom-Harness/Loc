import { type ListEqualityPlan, listEqualityPlan } from "../../ir/plan/list-equality.js";
import { moneyOpPlan, moneySumPlan } from "../../ir/plan/money-ops.js";
import {
  type NumericOperand,
  type NumericOpPlan,
  negatedFamily,
  numericOpPlan,
} from "../../ir/plan/numeric-op.js";
import { valueObjectEqualityPlan } from "../../ir/plan/value-object-equality.js";
import { genericShape } from "../../ir/stdlib/generics.js";
import { variantTag } from "../../ir/stdlib/unions.js";
import type {
  BinOp,
  CalledOperation,
  ExprIR,
  LiteralKind,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { isPartGet } from "../../ir/util/collection-op-site.js";
import { runsOperation } from "../../ir/util/operation-calls.js";
import { isPrincipalIsSystem } from "../../ir/util/system-principal.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import { MONEY } from "../../util/builtin-type-names.js";
import { PART_COPY, PART_HELD } from "../../util/collection-ops.js";
import { exactOperandText } from "../../util/exact-decimal.js";
import { bodyTypeOf } from "../../util/expr-body-type.js";
import { FILE_REF_TS } from "../../util/file-ref.js";
import { intrinsicKey } from "../../util/intrinsics.js";
import type { MoneyOp } from "../../util/money-algebra.js";
import { escapeTsIdent, lowerFirst, workflowFnCamel } from "../../util/naming.js";
import { escapeTargetFieldMember, escapeTargetMember } from "../../util/target-identifiers.js";
import { DURATION_UNIT_MS } from "../../util/temporal.js";
import { checkedBinaryKind, checkedUnaryKind, type IntegralKind } from "../_expr/checked-int.js";
import { nullishOperand } from "../_expr/coalesce.js";
import { tsCodePointLength } from "../_expr/code-point.js";
import { collectionReceiver, jsCollectionRenderers } from "../_expr/js-collection-ops.js";
import { jsIntrinsicRenderers } from "../_expr/js-intrinsics.js";
import {
  JS_LONG_INTRINSICS,
  jsLongConvert,
  jsLongLiteral,
  jsLongOperands,
  withLongSums,
} from "../_expr/js-long.js";
import { asRegexLiteral } from "../_expr/regex-literal.js";
import {
  type LiveExprTarget,
  type MarkedText,
  type MemberExpr,
  type MethodCallExpr,
  type NewExpr,
  type RefExpr,
  renderExprWith,
  renderExprWithMarks,
} from "../_expr/target.js";
import { ref as importRef } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { tsBackingSlot, tsBinding, tsRepoHandle } from "../_symbols/plan.js";
import { type LiveTypeTarget, renderTypeWith } from "../_type/target.js";
import { renderChangesCall } from "./emit/snapshot.js";
import {
  barrel,
  obsModule,
  repositoryModule,
  resourceClientModule,
  resourceModule,
} from "./layout.js";
import { openOnWork } from "./open-repository.js";
import { domainTypeRef, renderModuleType } from "./render-module-expr.js";
import { T, TT } from "./ts-symbols.js";
import { tsBare, tsEntry, tsTemplate } from "./ts-syntax.js";

// ---------------------------------------------------------------------------
// Expression renderer for the TypeScript backend.
//
// Consumes fully-resolved Loom ExprIR — every name has a refKind / callKind
// tag, every member access has a receiver type, every collection op is
// flagged as such.  No further AST or scoping work is needed; this layer
// only deals with TypeScript-specific syntax.
//
// The 17-arm dispatch + recursion live in `../_expr/target.ts`; this file is
// the TS leaf table (`TS_TARGET`) plus the thin `renderModuleExpr` entry point.
//
// Render context lets callers swap the implicit `this` for an external
// row variable (e.g. `r` for projection reads).  When the context's
// `thisName` is something other than `"this"`, this-rooted refs render
// as `${thisName}.<getter>` (public getters, no underscore) — the only
// access available outside the aggregate class.  When `thisName` is
// `"this"` (the default — operation / function / invariant bodies), refs
// use the existing `this._field` private-field path.
// ---------------------------------------------------------------------------

/** The caller an observer is handed, whose copy its rows keep. */
export const OBSERVED_CALLER = "__by";

export interface TsRenderContext {
  /** Rendered name for the implicit receiver (`this` by default). */
  thisName: string;
  /** Active variant-`match` binding aliases (variant-match.md) — maps a
   *  binding name to the text it renders as.  In TS a binding is an alias of
   *  the scrutinee, so this maps e.g. `o` → `outcome`. */
  matchBindings?: ReadonlyMap<string, string>;
  /** The `work` an in-app `exists` reads on. */
  existsWork?: string;
  /** Read-repo handle expressions to PREPEND to a `domain-service` call's
   *  arguments (domain-services.md rev. 4 — the `reading` tier).  A
   *  `reading` service operation takes one read-repo parameter per repository
   *  it reads; the orchestrating caller (a `workflow`) supplies the matching
   *  handle here, keyed by `<service>.<op>`.  Returns `[]` (or is absent) for a
   *  PURE service call, which therefore stays byte-identical.  Only the
   *  workflow path wires this — aggregate-op render contexts leave it undefined
   *  (and the validator forbids them calling a non-pure service anyway). */
  readRepoArgs?: (service: string, op: string) => string[];
  /** The repository method a criterion or retrieval read runs
   *  (`queryMethodName` over the body's context).  Set wherever a body may
   *  read a repository. */
  queryMethod?: (retrieval: string) => string;
  /** Text a `current-user` ref renders as, overriding the default bare
   *  `currentUser` parameter/local, in code that holds the caller another way. */
  principalExpr?: string;
  /** Who recorded a row's snapshot, where the address of a file in it names their
   *  tenant.  Unset in a body that has no caller. */
  snapshotFor?: string;
  /** Text an operation-PARAMETER ref renders as, overriding the default bare
   *  parameter name.  A hoisted `requires` gate (op-gates.ts) is evaluated by
   *  the CALLER, where the operation's arguments are not yet bound to locals —
   *  they live at whatever the call site reads them from (`body.<name>` on an
   *  HTTP route, a workflow's own expression at an inline op-call).  The gate
   *  renderer supplies that mapping so `requires amount > 0` resolves to the
   *  same value the subsequent call passes.  Unset everywhere the parameters
   *  really are in scope (i.e. inside the method), which keeps every existing
   *  render byte-identical. */
  paramExpr?: (name: string) => string | undefined;
  /** The symbol a bare (`free`) call name resolves to in the enclosing scope
   *  (`src/generator/_symbols/plan.ts`) — a domain-service operation's sibling
   *  calls.  `undefined` keeps the name as written. */
  freeCall?: (name: string) => string | undefined;
  /** The read-repo handles a bare sibling call takes ahead of its arguments, as
   *  `readRepoArgs` answers for a call through a service's name. */
  freeCallPorts?: (name: string) => string[];
  /** The variable the body holds a repository in, where it binds the
   *  repository's own handle (`tsRepoHandle`) itself. */
  repoHandle?: (repoName: string) => string;
  /** Text a `this` field READ renders as, where the receiver holds a stored
   *  column rather than the domain value (a projection fold's read-model row,
   *  whose money and decimal columns are strings). */
  propExpr?: (name: string) => string | undefined;
  /** Rendering an event-sourced root's applier or function: a part built
   *  while an event is folded takes its id from where the fold builds it
   *  (`_foldPartId`), so every fold of the stream gives it the same one. */
  foldPartIds?: boolean;
  /** Text the class of a value object, or the object of an enum, renders as: a reference
   *  into the barrel of the importing file's context, unless the module takes its types
   *  from elsewhere. */
  typeName?: (type: string) => string;
  /** Text the class of an aggregate or a part renders as, `undefined` for a name that is
   *  neither.  Unset in the module that declares them. */
  className?: (name: string) => string | undefined;
  /** The test that the caller may write the row a permission query asks about, or
   *  undefined where every row it reads is one it may write.  Set in the bodies
   *  that hold repositories, which are asynchronous. */
  mayWrite?: (row: { aggName: string; row?: string }) => string | undefined;
  /** The aggregates whose rows the code holds read-only (`ReadOnlyRow`).  A list of
   *  such a row, as one of a value object or a part anywhere, is copied where it is read
   *  as a value: whoever takes it is typed for a list of its own, and would otherwise
   *  share the row's. */
  readOnlyRows?: ReadonlySet<string>;
  /** `thisName` is such a row. */
  readOnlyThis?: boolean;
}

/** The aggregates of a context, for {@link TsRenderContext.readOnlyRows}. */
export const rowsOf = (ctx: {
  readonly aggregates: readonly { readonly name: string }[];
}): ReadonlySet<string> => new Set(ctx.aggregates.map((a) => a.name));

const listKind = (type: TypeIR | undefined): "list" | "optional" | undefined =>
  type?.kind === "array"
    ? "list"
    : type?.kind === "optional" && type.inner.kind === "array"
      ? "optional"
      : undefined;
/** A member path, which may be written twice. */
const MEMBER_PATH = /^[\w$]+(?:\??\.[\w$]+)*$/;

/** A copy of an optional list.  On a member path `&&` tests the list itself, so `tsc`
 *  still narrows it where the model has asked whether it is there; any other expression
 *  is evaluated once. */
const copyOf = (text: string, kind: "list" | "optional"): string => {
  if (kind === "list") return `[...${text}]`;
  return MEMBER_PATH.test(text)
    ? `(${text} && [...${text}])`
    : `((held) => held && [...held])(${text})`;
};

/** Whether a value of `type` is a date, or a list of them: a JavaScript date can be
 *  changed in place. */
export const holdsDates = (type: TypeIR): boolean => {
  const t = type.kind === "optional" ? type.inner : type;
  const one = t.kind === "array" ? t.element : t;
  return one.kind === "primitive" && one.name === "datetime";
};

/** The type of the dates `e` hands on from where it read them; undefined where it
 *  computes new ones or holds none. */
export function datesOf(e: ExprIR): TypeIR | undefined {
  const value = unparen(e);
  if (value.kind === "ternary") {
    const either = datesOf(value.then) ?? datesOf(value.otherwise);
    // The other branch may be `null`.
    return either && either.kind !== "optional" ? { kind: "optional", inner: either } : either;
  }
  const read =
    value.kind === "member" ? value.memberType : value.kind === "ref" ? value.type : undefined;
  return read && holdsDates(read) ? read : undefined;
}

const copyDates = (text: string, type: TypeIR): string => {
  if (type.kind !== "optional")
    return type.kind === "array" ? `${text}.map((at) => new Date(at))` : `new Date(${text})`;
  return MEMBER_PATH.test(text)
    ? `(${text} && ${copyDates(text, type.inner)})`
    : `((held) => held && ${copyDates("held", type.inner)})(${text})`;
};

/** The value of a field of `type` taken from `text`, which somebody else may hold: a
 *  list or a date is copied, so neither can change the other's. */
export function ownValue(text: string, type: TypeIR): string {
  if (holdsDates(type)) return copyDates(text, type);
  const kind = listKind(type);
  return kind === undefined ? text : copyOf(text, kind);
}

/** `ownValue` for the rendered expression `e`, unless its value is a new one already. */
export function ownValueOf(text: string, e: ExprIR, type: TypeIR): string {
  if (holdsDates(type)) {
    const computed = e.kind === "literal" || e.kind === "binary";
    return computed ? text : ownValue(text, type);
  }
  const fresh =
    e.kind === "list" ||
    e.kind === "literal" ||
    (e.kind === "method-call" && e.isCollectionOp) ||
    heldList(e, DEFAULT) !== undefined;
  return fresh ? text : ownValue(text, type);
}

/** The type of a list only its owner may change: a value object's or a part's. */
export const readOnlyListType = (rendered: string, type: TypeIR): string =>
  listKind(type) === undefined ? rendered : `readonly ${rendered}`;

/** The list `e` reads off something it may not change (the caller, a value object, a part, a
 *  row held read-only): one that is there, or one that may be absent. */
function heldList(e: ExprIR, ctx: TsRenderContext): "list" | "optional" | undefined {
  let type: TypeIR | undefined;
  if (e.kind === "member") {
    const { receiverType } = e;
    const from = unparen(e.receiver);
    const held =
      (from.kind === "ref" && from.refKind === "current-user") ||
      receiverType.kind === "valueobject" ||
      (receiverType.kind === "entity" &&
        (receiverType.declKind === "part" || ctx.readOnlyRows?.has(receiverType.name)));
    if (!held) return undefined;
    type = e.memberType;
  } else if (e.kind === "ref") {
    const held =
      e.refKind === "this-vo-prop" ||
      (ctx.readOnlyThis && (e.refKind === "this-prop" || e.refKind === "this-derived"));
    if (!held) return undefined;
    type = e.type;
  }
  return listKind(type);
}
function copied(text: string, e: ExprIR, ctx: TsRenderContext): string {
  const held = heldList(e, ctx);
  return held === undefined ? text : copyOf(text, held);
}
/** An operand nothing keeps: the receiver of a read or a collection operation, a side of
 *  a comparison. */
function uncopied(text: string, e: ExprIR, ctx: TsRenderContext): string {
  const held = heldList(e, ctx);
  if (held === undefined) return text;
  const list = text.slice(text.lastIndexOf("[...") + "[...".length);
  return list.slice(0, held === "list" ? -1 : -2);
}

/** A reference to a resource client's helper, `resource` absent for a typed call of
 *  another deployable's api (one client module holds them all). */
const clientHelperRef = (helper: string, resource?: string): string =>
  importRef(
    tsNamed(
      resource === undefined ? resourceModule("api-clients") : resourceClientModule(resource),
      helper,
    ),
  );

const typeName = (ctx: TsRenderContext, type: string): string =>
  ctx.typeName?.(type) ?? domainTypeRef(type);

const DEFAULT: TsRenderContext = { thisName: "this" };

const TS_TARGET: LiveExprTarget<TsRenderContext> = {
  // `can o.op()`: the operation's gates, then the write scope its load applies.
  intercept: (e, ctx) => {
    if (e.kind === "paren" && e.typed)
      // Without the `null` of an optional: no test around a cast narrows it, and one that
      // may be absent is compared with `null` first.
      return `(${renderModuleExpr(e.inner, ctx)} as ${renderModuleType(e.typed.kind === "optional" ? e.typed.inner : e.typed)})`;
    const probe = e.kind === "paren" && e.can ? ctx.mayWrite?.(e.can) : undefined;
    return e.kind === "paren" && probe
      ? `(${renderModuleExpr(e.inner, ctx)} && ${probe})`
      : undefined;
  },
  // TS double-quoted string literals don't interpolate — JSON's escaping
  // (`"`, `\`, control chars) is already correct TS syntax (_expr/target.ts).
  escapeStringLiteral: (value) => JSON.stringify(value),
  literal: renderLiteral,
  id: (ctx) => (ctx.thisName === "this" ? "this._id" : `${ctx.thisName}.id`),
  ref: (e, ctx) => copied(renderRef(e, ctx), e, ctx),
  member: (recv, e, ctx) => copied(renderMember(uncopied(recv, e.receiver, ctx), e), e, ctx),
  methodCall: (recv, args, e, ctx) =>
    renderMethodCall(uncopied(recv, e.receiver, ctx), args, e, ctx),
  call: renderCall,
  domainServiceCall(args, serviceRef) {
    // `Pricing.quote(cart, customer)` — the generated TS service module is an
    // exported namespace of pure functions (operation name camel-cased).
    return `${serviceRef.service}.${lowerFirst(serviceRef.op)}(${args.join(", ")})`;
  },
  lambda(param, body) {
    // Lambdas always introduce their own parameter; the body is rendered
    // with the outer `this` still pointing at the same receiver (lambdas in
    // DSL are pure expressions).
    //
    // Lambda body is now optional (block-body lambdas land for page event
    // handlers).  TS render contexts shouldn't see block bodies — those are
    // React-emitter territory — but stay total to keep the build happy.
    const p = escapeTsIdent(param);
    if (body !== undefined) return `(${p}) => ${body}`;
    return `(${p}) => { /* block-body lambda — page metamodel territory, not TS-renderable */ }`;
  },
  newPart: renderNew,
  // A field a constructed command leaves out is declared, and stays absent.
  object: (fields, e) =>
    `({ ${[
      ...fields.map((f) => `${f.name}: ${f.value}`),
      ...(e.absent ?? []).map(
        (f) => `${f.name}: undefined as ${renderModuleType(f.type)} | undefined`,
      ),
    ].join(", ")} })`,
  unary: (op, operand, e) =>
    // `money` is a decimal.js `Decimal` here — `-d` coerces through
    // `valueOf()` (a STRING) and types as `number`, so `-price` is both a
    // TS2322 and a silently-wrong value.  Use `.neg()` (audit finding A11).
    // Loom `decimal` is a plain JS `number` on this backend, so it keeps the
    // native operator.
    negatedFamily(e) === "money"
      ? `${operand}.neg()`
      : // `!currentUser.isSystem` reads the slot bare: after one gate narrows
        // it, a second `=== true` comparison no longer type-checks.
        op === "!" && isPrincipalIsSystem(unparen(e.operand))
        ? `!${operand.replace(/^\(+/, "").replace(/ === true\)+$/, "")}`
        : tsCheckedInt(`${op}${operand}`, checkedUnaryKind(e)),
  binary: (left, right, e, ctx) =>
    renderBinary(uncopied(left, e.left, ctx), uncopied(right, e.right, ctx), e, ctx),
  ternary: (cond, then, otherwise) => `${cond} ? ${then} : ${otherwise}`,
  // JS `??` evaluates the left once and narrows it for tsc.
  coalesce: (left, fallback) => `(${nullishOperand(left)} ?? ${nullishOperand(fallback)})`,
  convert: (value, e) => jsLongConvert(value, e) ?? renderTsConvert(e.target, e.from, value),
  // Transparent i18n wrapper (M-T1.11) — drop the format, emit the operand.
  i18nFormat: (inner) => inner,
  // A5 temporal: a Loom duration value is plain MILLISECONDS (a `number`) on
  // this backend, so `duration ± duration` / `duration * int` fall through
  // to native numeric operators and `datetime ± duration` becomes
  // `.getTime()` arithmetic in `renderBinary`.  Self-parenthesized: the
  // snippet lands in arbitrary expression slots.
  duration: (unit, amount) => {
    switch (unit) {
      case "days":
        return `((${amount}) * ${DURATION_UNIT_MS.days})`;
      case "hours":
        return `((${amount}) * ${DURATION_UNIT_MS.hours})`;
      case "minutes":
        return `((${amount}) * ${DURATION_UNIT_MS.minutes})`;
    }
  },
  match(arms, otherwise) {
    // Lower a match expression to a chained ternary so it can appear inside
    // `derived` bodies and other TS-rendered expression
    // positions.  Right-fold: each arm wraps the previous tail.
    let out = otherwise ?? "undefined";
    for (const arm of [...arms].reverse()) {
      out = `(${arm.cond} ? ${arm.value} : ${out})`;
    }
    return out;
  },
  // TS has no expression-level pattern `match`, so a variant-`match` lowers to
  // an idiomatic discriminated-union conditional on the wire `type` tag
  // (z.discriminatedUnion("type") on the wire side).  Right-fold to a chained
  // ternary with the `else`/`undefined` tail; the binding is the scrutinee
  // alias (already substituted in each arm's `value` via `ctx.matchBindings`),
  // so no `const` is introduced.
  matchVariant(m) {
    // Right-fold the arms into a chained discriminated-union ternary.  With an
    // explicit `else`, that is the tail.  Without one, an exhaustive variant
    // match has no real fall-through, so the LAST arm becomes the unconditional
    // tail (its `subject.type` test would be the only remaining variant) — this
    // avoids a spurious `| undefined` widening of the result type.  A
    // non-exhaustive match is a validator warning (loom.match-non-exhaustive);
    // there is no runtime variant beyond the union, so folding the last arm as
    // the else is the idiomatic, type-correct choice.
    if (m.arms.length === 0) return m.otherwise ?? "undefined";
    const armList = [...m.arms];
    let out: string;
    let rest: typeof armList;
    if (m.otherwise !== undefined) {
      out = m.otherwise;
      rest = armList;
    } else {
      const last = armList[armList.length - 1]!;
      out = last.value;
      rest = armList.slice(0, -1);
    }
    for (const arm of [...rest].reverse()) {
      out = `(${m.subject}.type === ${JSON.stringify(arm.tag)} ? ${arm.value} : ${out})`;
    }
    return out;
  },
  // In TS the binding is an alias of the scrutinee (no real bound variable in a
  // ternary), so a match-binding ref renders as the subject text.
  bindingRefText: (_binding, subject) => subject,
  scalarVariantValue: (carrier) => `${carrier}.value`,
  // Union-find repos return `Agg | null` (payloads.md §Union finds).
  absenceCheck: (subject) => `${subject} !== null`,
  // List literals are walker-config sugar (e.g. responsive Grid cols).  No
  // domain-expression position consumes one today; emit a TS array literal
  // so unexpected uses still compile.
  list: (elements) => `[${elements.join(", ")}]`,
  // An in-app `exists` opens the quantified aggregate's repository in place: on the
  // `work` the body holds.
  existsRead: (e, args, ctx) => {
    const repository = importRef(
      tsNamed(repositoryModule(e.aggregate), `${e.aggregate}Repository`),
    );
    if (ctx.existsWork === undefined)
      throw new Error(`internal: an \`exists\` is read where no \`work\` is`);
    return `((await ${openOnWork(repository, ctx.existsWork)}.${e.read.find}(${args.join(", ")})) !== null)`;
  },
};

/** `e` as TypeScript.  Every name another module declares is a reference, so the import
 *  follows from its use. */
export function renderModuleExpr(e: ExprIR, ctx: TsRenderContext = DEFAULT): string {
  return renderExprWith(e, TS_TARGET, ctx);
}

/** Marks-carrying sibling of `renderModuleExpr` (span-tracking-emission.md, M15
 *  phase 7) — same TS leaf table, composed through the level-wise
 *  anchoring dispatcher instead of the plain one.  Only called from a
 *  recording path (the aggregate op-body loop, when a `SourceMapRecorder`
 *  is threaded in); never on the default flag-off path. */
export function renderTsExprWithMarks(e: ExprIR, ctx: TsRenderContext = DEFAULT): MarkedText {
  return renderExprWithMarks(e, TS_TARGET, ctx);
}

/**
 * Render a conversion that neither reads nor makes a `long`
 * (`jsLongConvert`) (`string(age)`,
 * `money(decimalField)`, etc.) for the TS backend.  Per-(from,
 * target) pair so each emit matches the host idiom:
 *   string(x: number|bool)    → `String(x)`
 *   string(x: Decimal)        → `x.toString()`
 *   decimal(x: number)        → `x`                 (no distinction)
 *   decimal(x: Decimal)       → `x.toNumber()`     (lossy, explicit)
 *   money(x: number)          → `new Decimal(x)`
 *   money(x: Decimal)         → `x`                 (already Decimal)
 *
 * `from` may be undefined when the source's type couldn't be
 * inferred (broken upstream).  Falls back to the safe TS string-
 * coercion (`String(x)`) so the output still compiles even when
 * the validator is already reporting the inferred-type problem.
 */
function renderTsConvert(target: string, from: string | undefined, v: string): string {
  if (target === "string") {
    if (from === "money") return `${v}.toString()`;
    // ISO-8601, not the host default: `String(new Date())` is
    // "Mon Sep 22 2026 07:00:00 GMT+0000 (UTC)" — locale-shaped, not a wire
    // form, and not what .NET / java / python emit for the same conversion.
    if (from === "datetime") return `${v}.toISOString()`;
    return `String(${v})`;
  }
  if (target === "decimal") {
    // TS uses `number` for both int and decimal — conversion is a
    // no-op unless the source is `Decimal` (money), in which case we
    // narrow with `.toNumber()` (lossy, intentional — only fires
    // when the user wrote `decimal(moneyValue)` explicitly).
    if (from === "money") return `${v}.toNumber()`;
    return v;
  }
  if (target === "money") {
    if (from === "money") return v;
    return toDecimal(v);
  }
  return v; // unrecognised target — caller has bigger problems
}

function renderLiteral(lit: LiteralKind, value: string): string {
  if (lit === "string") return JSON.stringify(value);
  if (lit === "now") return "new Date()";
  if (lit === "null") return "null";
  if (lit === "money") return toDecimal(JSON.stringify(value));
  if (lit === "long") return jsLongLiteral(value);
  // int, decimal, bool — value stored as source-compatible string
  return value;
}

function renderRef(e: RefExpr, ctx: TsRenderContext): string {
  const fromOutside = ctx.thisName !== "this";
  switch (e.refKind) {
    case "match-binding":
      // The narrowed variant binding of a variant-`match` arm.  TS has no
      // expression-level pattern binding, so the binding is an alias of the
      // scrutinee — render the subject text installed in `ctx.matchBindings`
      // (falls back to the bare name if the side-channel is missing).
      return ctx.matchBindings?.get(e.name) ?? tsBinding(e.name);
    case "let":
      // Locals introduced inside the body, spelled as their declaration is
      // (`let new` → `new_`).
      return tsBinding(e.name);
    case "lambda":
      return escapeTsIdent(e.name);
    case "param":
      // A parameter BINDING escapes a reserved word (`class` → `class_`) at
      // its declaration, so the use escapes the same way.
      return ctx.paramExpr?.(e.name) ?? tsBinding(e.name);
    case "this-prop":
      // Inside the aggregate class: read the private backing field.
      // Outside (projection reads, e.g. row `r`): use the public
      // getter, which is just the bare name on the runtime instance.
      return fromOutside
        ? (ctx.propExpr?.(e.name) ?? `${ctx.thisName}.${escapeTargetFieldMember("ts", e.name)}`)
        : `this.${tsBackingSlot(e.name)}`;
    case "this-vo-prop":
      return `${fromOutside ? ctx.thisName : "this"}.${escapeTargetFieldMember("ts", e.name)}`;
    case "this-derived":
      return `${fromOutside ? ctx.thisName : "this"}.${escapeTargetFieldMember("ts", e.name)}`;
    case "helper-fn":
      return fromOutside
        ? `${ctx.thisName}.${escapeTargetMember("ts", lowerFirst(e.name))}`
        : `this.${escapeTargetMember("ts", lowerFirst(e.name))}`;
    case "workflow-fn":
      // A bare (uncalled) reference to a workflow helper — the module-scoped name.
      return workflowFnCamel(e.wfScope!, e.name);
    case "enum-value":
      return `${typeName(ctx, e.enumName!)}.${e.name}`;
    // `command` and `currentUser.copy` in an observer: the running command, and the
    // copy of the caller it is handed (`platform/obs/command.ts`).
    case "command":
      return `${importRef(tsNamed(obsModule("command"), "currentCommand"))}()`;
    case "principal-copy":
      return `${importRef(tsNamed(obsModule("command"), "callerCopy"))}(${OBSERVED_CALLER})`;
    case "current-user":
      // Magic identifier for the system's user-claim shape — matches
      // the parameter / local that each per-request emitter
      // materialises (operation methods get a `currentUser: User`
      // param, workflow handlers introduce a local).  A
      // caller with no such binding (the persist-time stamp helper)
      // overrides it via `principalExpr`.
      return ctx.principalExpr ?? "currentUser";
    default:
      // `refKind === "unknown"` is intentional for some positions
      // (e2e test bodies, member-chain receivers like `Order.byId(...)`
      // where `Order` is rendered verbatim and the surrounding member
      // node carries the resolved semantics — see
      // `src/ir/lower/lower-expr.ts:606-608`).  Workflow-position
      // unknowns ARE bugs and the IR validator catches those at
      // `src/ir/validate/validate.ts:1098`.
      return ctx.className?.(e.name) ?? e.name;
  }
}

function unparen(e: ExprIR): ExprIR {
  return e.kind === "paren" ? unparen(e.inner) : e;
}

function renderMember(recv: string, e: MemberExpr): string {
  // `currentUser.isSystem` (ruling D1) — the slot is OPTIONAL on `User` (a
  // request principal never carries it), so compare rather than read it bare:
  // the expression stays a real `boolean` wherever it lands.
  if (isPrincipalIsSystem(e)) return `(${recv}.isSystem === true)`;
  // Arrays expose collection ops without parentheses too — `lines.count`
  // should compile to `.length`.
  if (e.receiverType.kind === "array" && e.member === "count") return `${recv}.length`;
  // `distinct` is property-style (no parens, like `count`) so it lowers to a
  // member node — route it through the shared collection-op table.  The table
  // entry is receiver-type-aware (money dedupes by value, not identity), so
  // hand it a method-call-shaped view of this member access.
  if (e.receiverType.kind === "array" && e.member === "distinct") {
    return TS_COLLECTION_RENDERERS.distinct!(recv, [], {
      kind: "method-call",
      receiver: e.receiver,
      member: "distinct",
      args: [],
      receiverType: e.receiverType,
      isCollectionOp: true,
    });
  }
  // A string's `.length` is CODE POINTS, not JS's UTF-16 code units — the
  // same count the wire validator and the published `minLength`/`maxLength`
  // use (src/generator/_expr/code-point.ts).
  if (
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string" &&
    e.member === "length"
  ) {
    return tsCodePointLength(recv);
  }
  return `${recv}.${escapeTargetFieldMember("ts", e.member)}`;
}

// The scalar-intrinsic snippet table lives in `../_expr/js-intrinsics.ts`: the
// four JS-embedding frontend walkers (React / Vue / Svelte / Angular) emit the
// same language this backend does, and one table is what makes an intrinsic
// mean the same thing in an aggregate `derived` and in a page body.  This
// backend's instance spells decimal.js's `Decimal` through its import symbol,
// so the module finalizer imports it (and aliases it beside a model type
// `Decimal`).  Exported so the intrinsic completeness test can pin that every
// catalogue row has a TS arm.
export const TS_INTRINSIC_RENDERERS = {
  ...jsIntrinsicRenderers(T.Decimal),
  ...JS_LONG_INTRINSICS,
};

function renderMethodCall(
  recv: string,
  args: string[],
  e: MethodCallExpr,
  ctx: TsRenderContext,
): string {
  if (isPartGet(e)) {
    const element = e.receiverType.kind === "array" ? e.receiverType.element : undefined;
    const part = element?.kind === "entity" ? element.name : "Part";
    return `${T.partOf}(${recv}, ${JSON.stringify(part)}, ${args[0]})`;
  }
  if (e.isCollectionOp && e.member === PART_HELD) {
    const element = e.receiverType.kind === "array" ? e.receiverType.element : undefined;
    const part = element?.kind === "entity" ? element.name : "Part";
    return `${T.heldPart}(${recv}, ${args[0]}, ${JSON.stringify(part)}, ${args[1]})`;
  }
  if (e.isCollectionOp && e.member === PART_COPY) {
    const copy = `[copy$](${ctx.foldPartIds ? "() => this._foldPartId()" : ""})`;
    if (e.receiverType.kind === "array") return `${recv}.map((part) => part${copy})`;
    return e.receiverType.kind === "optional" ? `(${recv}?.${copy} ?? null)` : `${recv}${copy}`;
  }
  if (e.isCollectionOp) {
    return renderCollectionOp(collectionReceiver(e.member, recv), e.member, args, e, ctx);
  }
  // `string.matches(literal)` lowers as a method-call so the wire-
  // boundary single-field detector can absorb it as a `regex` pattern.
  // In domain code, render through the JS RegExp API rather than as a
  // bare `.matches(...)` (no such method on String.prototype).
  if (
    e.member === "matches" &&
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string" &&
    args.length === 1
  ) {
    // Emit a `/pattern/.test(...)` literal when the regex source is a
    // compile-time string — keeps the generated code free of the
    // `new RegExp(...)` indirection (and useRegexLiterals warning).
    const arg0 = e.args[0];
    if (arg0?.kind === "literal" && arg0.lit === "string") {
      return `${asRegexLiteral(arg0.value)}.test(${recv})`;
    }
    return `new RegExp(${args[0]}).test(${recv})`;
  }
  // `decimal.round(n)` is decimal ARITHMETIC (RS-37): a `decimal` chain is a
  // decimal.js value until its root, so round the exact value half-even (the
  // catalogue contract; decimal.js ROUND_HALF_EVEN) and narrow once.
  if (
    e.member === "round" &&
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "decimal"
  ) {
    const recvDec = decimalChainOperand(recv, e.receiver) ?? toDecimal(recv);
    return `${recvDec}.toDecimalPlaces(${args[0] ?? "0"}, ${T.Decimal}.ROUND_HALF_EVEN)${DECIMAL_NARROW}`;
  }
  if (e.receiverType.kind === "primitive") {
    const intrinsic = TS_INTRINSIC_RENDERERS[intrinsicKey(e.receiverType.name, e.member)];
    if (intrinsic) return intrinsic(recv, args);
  }
  return `${recv}.${e.member}(${args.join(", ")})`;
}

// The collection-op renderer table lives in `../_expr/js-collection-ops.ts`.
// Same rationale as `TS_INTRINSIC_RENDERERS` above: the four JS-embedding
// frontend walkers emit the language this backend does, so
// `orders.where(λ).count` means one thing in an aggregate `derived` and in a
// page body — including the money / value-object equality special-cases the
// arms carry.  `Decimal` is spelled through this backend's import symbol.
const JS_COLLECTIONS = withLongSums(jsCollectionRenderers(T.Decimal));
/** Whether `e` renders as text that `===` beside it would take apart. */
const bindsLooser = (e: ExprIR | undefined): boolean =>
  e?.kind === "ternary" ||
  e?.kind === "match" ||
  (e?.kind === "binary" && ["==", "!=", "&&", "||"].includes(e.op));

export const TS_COLLECTION_RENDERERS: typeof JS_COLLECTIONS = {
  ...JS_COLLECTIONS,
  // TypeScript types a literal list as the union of the members written, and
  // `includes` accepts only that union: asking a `StepKind` whether it is one
  // of `[Start, End]` would not compile.  A comparison does.
  contains: (recv, args, e) => {
    const among = (list: string, item: string): string => {
      const call = JS_COLLECTIONS.contains!(list, [item], e);
      return e?.receiver.kind === "list" && call === `${list}.includes(${item})`
        ? `${list}.some((__x) => __x === ${bindsLooser(e.args[0]) && item !== "__item" ? `(${item})` : item})`
        : call;
    };
    const item = args[0] ?? "undefined";
    const call = among(recv, item);
    // A comparison per member is a function of its own, which waits for nothing: what waits
    // is evaluated ahead of it.
    return /\bawait\b/.test(item) && !call.endsWith(`.includes(${item})`)
      ? `((__list, __item) => ${among("__list", "__item")})(${recv}, ${item})`
      : call;
  },
};
export { isDescendingSort } from "../_expr/js-collection-ops.js";

/** True iff a `sum` reduction's numeric type is `decimal` — the λ-body type
 *  for `sum(λ)`, the receiver's element type for a no-arg `decimal[]` sum (the
 *  `decimal` twin of the shared table's money probe). */
function sumBodyIsDecimal(e: Extract<ExprIR, { kind: "method-call" }>): boolean {
  const lam = e.args[0];
  const bodyT =
    lam?.kind === "lambda" && lam.body
      ? bodyTypeOf(lam.body)
      : (() => {
          const rt = e.receiverType.kind === "optional" ? e.receiverType.inner : e.receiverType;
          return rt.kind === "array" ? rt.element : undefined;
        })();
  return bodyT?.kind === "primitive" && bodyT.name === "decimal";
}

/** `xs.sum(λ)` / `xs.sum(λ, zero: z)` over Money (`moneySumPlan`): fold the
 *  projected values through a currency check, from `z` when given, else from
 *  the first element (absent on an empty list). */
function renderMoneySum(
  recv: string,
  args: string[],
  e: Extract<ExprIR, { kind: "method-call" }>,
  plan: NonNullable<ReturnType<typeof moneySumPlan>>,
  ctx: TsRenderContext,
): string {
  const M = typeName(ctx, MONEY);
  const project = plan.project ? `.map(${args[0]})` : "";
  const zero = plan.zero ? args[e.args.indexOf(plan.zero)] : undefined;
  const add = `(__a: ${M}, __b: ${M}): ${M} => { if (__a.currency !== __b.currency) throw ${T.DomainError}.currencyMismatch(); return new ${M}(__a.amount.plus(__b.amount), __a.currency); }`;
  if (zero !== undefined) return `${recv}${project}.reduce(${add}, ${zero})`;
  return `((__xs: ${M}[]): ${M} | null => __xs.length === 0 ? null : __xs.reduce(${add}))(${recv}${project})`;
}

function renderCollectionOp(
  recv: string,
  name: string,
  args: string[],
  e: Extract<ExprIR, { kind: "method-call" }>,
  ctx: TsRenderContext,
): string {
  // A `decimal` fold is decimal ARITHMETIC (RS-37): the shared JS table's
  // native `acc + x` sums in binary floating point (`[0.1, 0.2]` → 0.30000000000000004).
  // Fold through decimal.js from a `new Decimal(0)` seed — the money fold's
  // shape — and narrow once.  Node-only: the shared table also serves the
  // frontend walkers, which compute no domain decimals.
  if (name === "sum" && sumBodyIsDecimal(e)) {
    const fold =
      args.length === 1
        ? `${recv}.reduce((acc, x) => acc.plus((${args[0]})(x)), ${toDecimal("0")})`
        : `${recv}.reduce((acc, x) => acc.plus(x), ${toDecimal("0")})`;
    return `${fold}${DECIMAL_NARROW}`;
  }
  const moneySum = name === "sum" ? moneySumPlan(e) : undefined;
  if (moneySum) return renderMoneySum(recv, args, e, moneySum, ctx);
  const render = TS_COLLECTION_RENDERERS[name];
  if (render) return render(recv, args, e);
  return `${recv}.${name}(${args.join(", ")})`;
}

/** An operand as a member-access receiver: parenthesised unless it is a plain
 *  name or access path. */
function receiverText(text: string): string {
  return /^[\w$.]+$/.test(text) ? text : `(${text})`;
}

/** The method an operation is called through where its `requires` is judged at the call.  A
 *  model name holds no `$`. */
export const judgedMethod = (op: string): string =>
  `${escapeTargetMember("ts", lowerFirst(op))}$called`;

/** A call of the sibling operation `op`, without its receiver.  One that reads the caller
 *  takes them last. */
export function siblingCall(op: string, args: string, called?: CalledOperation): string {
  const method = called?.judged ? judgedMethod(op) : escapeTargetMember("ts", lowerFirst(op));
  return `${method}(${[args, called?.readsCaller ? "currentUser" : ""].filter(Boolean).join(", ")})`;
}

/** What an aggregate's bodies do to its parts through a key of the module. */
export const PART_HOOKS = ["assign", "copy", "settle"] as const;

/** What calls an operation of a part whose arguments run an operation (`emit/aggregate.ts`).
 *  No key of an operation is spelled so (`partOperationKey`). */
export const CALL_PART = "callPart$late";

/** The key an operation of a part is called through: a symbol only this module holds, so
 *  nothing outside it runs one past the operation of the aggregate. */
export function partOperationKey(op: string, judged = false): string {
  const name = PART_HOOKS.some((hook) => hook === op) ? `${op}$op` : `${op}$`;
  return judged ? `${name}called` : name;
}

/** The part a body changes, as `ref` names it.  Where the reference it goes through is
 *  checked first (`PART_HELD`) and a part inside follows (`l.box`), the path is read as the
 *  model wrote it, so a null test the body made of it still narrows it. */
export function renderPartRef(ref: ExprIR, ctx: TsRenderContext = DEFAULT): string {
  let held: Extract<ExprIR, { kind: "method-call" }> | undefined;
  const asWritten = (e: ExprIR): ExprIR => {
    if (e.kind === "paren") return { ...e, inner: asWritten(e.inner) };
    if (e.kind === "member") return { ...e, receiver: asWritten(e.receiver) };
    if (e.kind !== "method-call" || !e.isCollectionOp || e.member !== PART_HELD) return e;
    held = e;
    return e.args[0]!;
  };
  const written = asWritten(ref);
  return held && written !== held.args[0]
    ? `(${renderModuleExpr(held, ctx)}, ${renderModuleExpr(written, ctx)})`
    : renderModuleExpr(ref, ctx);
}

function renderCall(
  args: string[],
  e: Extract<ExprIR, { kind: "call" }>,
  ctx: TsRenderContext,
): string {
  const argList = args.join(", ");
  const fromOutside = ctx.thisName !== "this";
  if (e.stdlibSnapshot) {
    return e.stdlibSnapshot.fn === "snapshot"
      ? `${receiverText(args[0]!)}.toSnapshot(${ctx.snapshotFor ?? ""})`
      : renderChangesCall(args[0]!, args[1]!);
  }
  if (e.stdlibMatches) return `${T.matchesWords}(${argList})`;
  switch (e.callKind) {
    case "value-object-ctor":
      return `new ${typeName(ctx, e.name)}(${argList})`;
    case "private-operation":
      return `${ctx.thisName}.${siblingCall(e.name, argList, e.called)}`;
    case "part-operation": {
      const given = [argList, e.called?.readsCaller ? "currentUser" : ""].filter(Boolean);
      const key = partOperationKey(e.name, e.called?.judged);
      const part = renderPartRef(e.on, ctx);
      // JavaScript finds the receiver before it evaluates the arguments, and one that runs an
      // operation may put another part in its place: then the arguments come first.
      if (e.args.some(runsOperation)) return `${CALL_PART}([${given.join(", ")}], ${part}, ${key})`;
      return `${receiverText(part)}[${key}](${given.join(", ")})`;
    }
    case "function":
      return fromOutside
        ? `${ctx.thisName}.${escapeTargetMember("ts", lowerFirst(e.name))}(${argList})`
        : `this.${escapeTargetMember("ts", lowerFirst(e.name))}(${argList})`;
    case "workflow-fn":
      // A workflow's own `function` helper — a module-scoped function named by
      // its workflow (workflows share the generated file).  Call and def sites
      // both derive the name via `workflowFnCamel`.
      return `${workflowFnCamel(e.wfScope!, e.name)}(${argList})`;
    case "remote-api-op": {
      // A typed in-system call (M-T4.8).  The generated client module exports
      // one `<resource>$<operationId>` per operation the callee exposes, with
      // the response parsed at the boundary.  Awaited inline so it composes in
      // any expression position, exactly like `resource-op`.
      const op = e.remoteApiOp!;
      const helper = `${op.resourceName}$${op.operationId}`;
      return `(await ${clientHelperRef(helper)}(${argList}))`;
    }
    case "resource-op": {
      // A verb call on an ambient resource handle.  The
      // resource client module exports an async `<resource>$<verb>`
      // helper that owns the SDK mapping; the call site is uniform and
      // awaited inline so it composes in any expression position.
      const op = e.resourceOp!;
      const helper = `${op.resourceName}$${op.verb}`;
      return `(await ${clientHelperRef(helper, op.resourceName)}(${argList}))`;
    }
    case "domain-service": {
      // `Pricing.quote(cart, customer)` — generated TS service namespace.  A
      // `reading`-tier service op takes read-repo handle(s) AHEAD of the user
      // args; the orchestrating caller supplies them via `ctx.readRepoArgs`
      // (domain-services.md rev. 4).  A PURE service has no ports → no prepend,
      // no `await` → byte-identical.  A reading op is `async` (it awaits its
      // repo reads), so its call is `(await Service.op(handle, …))` — wrapped in
      // parens so it composes in any expression position (a precondition, a
      // comparison) exactly like a `repo-read`.
      const ref = e.serviceRef!;
      const ports = ctx.readRepoArgs?.(ref.service, ref.op) ?? [];
      const all = [...ports, ...args].join(", ");
      const call = `${importRef(tsNamed(barrel("services"), ref.service))}.${lowerFirst(ref.op)}(${all})`;
      return ports.length > 0 ? `(await ${call})` : call;
    }
    case "repo-read": {
      // A read-only repository query in a `reading` domain-service body
      // (domain-services.md rev. 4).  Renders against the THREADED
      // read-repo handle — `lowerFirst(repo)` (`Accounts` → `accounts`), the
      // param the service declaration takes and the orchestrating workflow
      // supplies — exactly the var the workflow's own repo reads use
      // (`await accounts.byHolder(holder)`).  `await`-wrapped in parens so it
      // composes in any expression position (`(await …) == null`).  For a
      // `named` read the method is the declared find (`byHolder` / `getById`).
      // A criterion / retrieval read (`find`/`findAll`/`run`) renders against
      // the synthesized retrieval's method (`queryMethodName`), exactly as the
      // workflow `repo-run` does — so the criterion actually filters the query
      // instead of being dropped for the whole-table read.  A single-result
      // `find` takes the first row (`((…)[0] ?? null)`), mirroring the if-let render.
      const read = e.repoRead!;
      const handle = (ctx.repoHandle ?? tsRepoHandle)(read.repo);
      if (read.retrievalName) {
        if (!ctx.queryMethod) {
          throw new Error(
            `repository read '${read.retrievalName}' rendered outside a reading body`,
          );
        }
        const call = `${handle}.${ctx.queryMethod(read.retrievalName)}(${argList})`;
        // Parenthesised whole: `??` binds looser than `===`, so a bare
        // `(await …)[0] ?? null === null` would compare `null === null`.
        return read.op === "select-one" ? `((await ${call})[0] ?? null)` : `(await ${call})`;
      }
      return `(await ${handle}.${read.method}(${argList}))`;
    }
    case "port-op": {
      // A port call goes through `callPort` (the generated
      // `platform/resources/ports.ts`): an effect takes the next effect key,
      // which the adapter receives as its trailing `opts`.
      const { context, port, op, kind } = e.portRef;
      // An argument that waits is evaluated ahead of the call: inside the call's own
      // function it would run on the call's time limit and answer as its failure.
      if (args.some((a) => /\bawait\b/.test(a)))
        return `(await ${T.portCalls}.${context}.${port}.${op}(${argList}))`;
      const effect = kind === "effect";
      const target = `${T.ports}.${context}.${port}.${op}`;
      const callArgs = effect ? [...args, "opts"] : args;
      return `(await ${T.callPort}(${JSON.stringify(port)}, ${JSON.stringify(op)}, ${effect}, (${effect ? "opts" : ""}) => ${target}(${callArgs.join(", ")})))`;
    }
    case "action":
    // A sibling page/component action call (Proposal A Stage 1) — frontend-
    // only; never lowered into a backend domain expression.  Render as a plain
    // call so the exhaustive switch stays total.
    case "page-api-op":
    // A page api call — frontend-only; never lowered into a backend domain expression.
    case "store-action":
    // A `<Store>.<action>()` call (Stage 5) — frontend-only; never reaches a
    // backend domain expression.  Plain-call fall-through keeps the switch total.
    case "free": {
      const ports = ctx.freeCallPorts?.(e.name) ?? [];
      const call = `${ctx.freeCall?.(e.name) ?? e.name}(${[...ports, ...args].join(", ")})`;
      return ports.length > 0 ? `(await ${call})` : call;
    }
  }
}

function renderNew(
  fields: { name: string; value: string }[],
  e: NewExpr,
  ctx: TsRenderContext,
): string {
  // A NESTED part's enclosing parent has no id yet at construction — its FK is
  // stamped from tree position on save — so omit the construction-time parentId
  // (which would otherwise be the wrong-typed ambient `this` id).  A root-level
  // part keeps the ambient parent id (byte-identical).
  const parentRef = ctx.thisName === "this" ? "this._id" : `${ctx.thisName}.id`;
  const inits = [
    ctx.foldPartIds
      ? `id: ${T.Ids}.${e.partName}Id(this._foldPartId() ?? ${T.Ids}.new${e.partName}Id())`
      : `id: ${T.Ids}.new${e.partName}Id()`,
    ...(e.nested ? [] : [`parentId: ${parentRef}`]),
    ...fields.map((f) => tsEntry(f.name, f.value)),
  ];
  return `${ctx.className?.(e.partName) ?? e.partName}._create({ ${inits.join(", ")} })`;
}

/** A read of an optional field of a `command` record: `undefined` when the
 *  caller or the construction left it out. */
function maybeAbsent(e: ExprIR): boolean {
  return (
    e.kind === "member" &&
    e.receiverType.kind === "entity" &&
    e.receiverType.declKind === "command" &&
    e.memberType.kind === "optional"
  );
}

const withoutOrigin = (k: string, v: unknown): unknown => (k === "origin" ? undefined : v);

/** The constants `e` compares each value with, by the value: under `==` and under `!=`. */
function comparedConstants(e: ExprIR): Map<string, { is: Set<string>; not: Set<string> }> {
  const out = new Map<string, { is: Set<string>; not: Set<string> }>();
  const isConstant = (x: ExprIR): boolean =>
    x.kind === "literal" || (x.kind === "ref" && x.refKind === "enum-value");
  walkExprDeep(e, (x) => {
    if (x.kind !== "binary" || (x.op !== "==" && x.op !== "!=")) return;
    const [value, constant] = isConstant(x.left) ? [x.right, x.left] : [x.left, x.right];
    if (!isConstant(constant) || isConstant(value)) return;
    const key = JSON.stringify(unparen(value), withoutOrigin);
    const at = out.get(key) ?? { is: new Set(), not: new Set() };
    at[x.op === "==" ? "is" : "not"].add(JSON.stringify(constant, withoutOrigin));
    out.set(key, at);
  });
  return out;
}

/** Whether `left`, in front of `&&`, narrows a value that `right` compares with a constant
 *  the narrowed type has no more: `(r == a or r == b) and (r == a or r == c)`, which
 *  TypeScript refuses (TS2367).  A test for null keeps its narrowing, which `right` may
 *  count on. */
function narrowsAgainst(left: ExprIR, right: ExprIR): boolean {
  let asksForNull = false;
  walkExprDeep(left, (x) => {
    asksForNull ||= isNullLiteral(x) || isPrincipalIsSystem(x);
  });
  if (asksForNull) return false;
  const before = comparedConstants(left);
  return [...comparedConstants(right)].some(([value, { is, not }]) => {
    const held = before.get(value);
    if (!held) return false;
    const possible = (c: string): boolean =>
      !held.not.has(c) && (held.is.size === 0 || held.is.has(c));
    return [...is, ...not].some((c) => !possible(c));
  });
}

function renderBinary(
  left: string,
  right: string,
  e: Extract<ExprIR, { kind: "binary" }>,
  ctx: TsRenderContext,
): string {
  if (e.op === "&&" && narrowsAgainst(e.left, e.right)) left = `((${tsBare(left)}) as boolean)`;
  if (e.op === "==" || e.op === "!=") {
    // An optional field of a command may be absent, which reads as `null`.  The
    // loose test covers both and still narrows; a comparison takes the `null`.
    const loose = e.op === "==" ? "==" : "!=";
    if (isNullLiteral(e.right) && maybeAbsent(e.left)) return `${left} ${loose} null`;
    if (isNullLiteral(e.left) && maybeAbsent(e.right)) return `${right} ${loose} null`;
    if (maybeAbsent(e.left)) left = `(${left} ?? null)`;
    if (maybeAbsent(e.right)) right = `(${right} ?? null)`;
  }
  const money = moneyOpPlan(e);
  if (money) return renderMoneyOp(left, right, money, ctx);
  // Which numeric operation this is was decided once (`numericOpPlan`); this
  // backend only spells it.  `money` is a decimal.js `Decimal` here and
  // `decimal` a plain JS `number`.
  const list = listEqualityPlan(e);
  if (list) return renderListEquality(left, right, e.op, list);
  const plan = numericOpPlan(e);
  if (plan.kind === "native" || plan.kind === "decimal-comparison")
    [left, right] = jsLongOperands(left, right, e);
  switch (plan.kind) {
    case "null-test":
    case "native":
    case "decimal-comparison":
      break;
    // `decimal` ARITHMETIC is EXACT (D-DECIMAL-EXACT-MOMENT, RS-37): lifted into
    // decimal.js and narrowed back to a `number` ONCE, at the root of the
    // chain.  A nested decimal operand hands over its `Decimal` un-narrowed
    // (`decimalChainOperand`), so `c * c * c` is one exact product, not two
    // re-rounded doubles.  The wire and storage representation stay a
    // `number` (RS-24) — only the computation moves.
    case "decimal-arithmetic": {
      const recv = decimalChainOperand(left, e.left) ?? toDecimal(left);
      const arg = decimalChainOperand(right, e.right) ?? right;
      return `${recv}.${DECIMAL_METHOD[e.op]}(${arg})${DECIMAL_NARROW}`;
    }
    case "absent-ordering":
    case "absent-equality": {
      const absent = renderAbsentComparison(left, right, e, plan);
      if (absent !== null) return absent;
      break;
    }
    // A present money operand dispatches through the `Decimal` method API (its
    // JS operators do not do precise math).  The scalar side `money × scalar`
    // admits on either side is lifted into a `Decimal` when it is the
    // receiver; a decimal chain hands over its un-narrowed `Decimal`.
    case "money":
      return plan.lift === "left"
        ? renderMoneyBinary(
            e.op,
            decimalChainOperand(left, e.left) ?? toDecimal(exactOperandText(left)),
            right,
          )
        : renderMoneyBinary(
            e.op,
            left,
            decimalChainOperand(right, e.right) ?? exactOperandText(right),
          );
    default: {
      const _exhaustive: never = plan;
      return _exhaustive;
    }
  }
  // A5 temporal: datetime ± duration / datetime − datetime / duration +
  // datetime.  duration ± duration and duration * int stay native number
  // arithmetic (a duration is plain milliseconds on this backend) and fall
  // through to the default operator path below.
  if (e.op === "+" || e.op === "-") {
    const temporal = renderTemporalBinary(left, right, e);
    if (temporal !== null) return temporal;
  }
  // B-13: datetime equality.  A `datetime` is a JS `Date` on this backend, so
  // native `===` is REFERENCE equality — `a.startOfDay() == b.startOfDay()`
  // was `new Date(…) === new Date(…)`, always false.  Compare the instants.
  if (e.op === "==" || e.op === "!=") {
    const temporalEq = renderTemporalEquality(left, right, e);
    if (temporalEq !== null) return temporalEq;
  }
  // VALUE equality on value objects (ruling 457), the plan's decision.  A VO
  // is a class instance here, so `===` compares REFERENCES; the field-wise
  // `equals` every VO class emits (emit/value-objects.ts) compares by value.
  // This is also where `<vo>.equals(other)` lands: the lowerer turns it into
  // this same `binary ==` node.  `equals` takes a present VO, so an absent
  // side is guarded first — both absent are equal, one absent is not — with
  // each operand evaluated once.
  const vo = valueObjectEqualityPlan(e);
  if (vo) {
    if (!vo.leftOptional && !vo.rightOptional) {
      const recv = /^[\w$.]+$/.test(left) ? left : `(${left})`;
      const eq = `${recv}.equals(${right})`;
      return e.op === "==" ? eq : `!${eq}`;
    }
    const eq = `((__l, __r) => __l === null || __r === null ? __l === __r : __l.equals(__r))(${left}, ${right})`;
    return e.op === "==" ? eq : `!${eq}`;
  }
  // An ordering of two texts or instants where a side may be absent answers
  // false for the absent side, as the numeric orderings do (`numericOpPlan`).
  // TypeScript refuses `<` on a `T | null`.
  if (ORDERINGS.has(e.op) && (isAbsentOrdered(e.leftType) || isAbsentOrdered(e.rightType))) {
    return `((__l, __r) => __l !== null && __r !== null && __l ${e.op} __r)(${left}, ${right})`;
  }
  // Equality comparisons in TS: prefer === / !==
  const opPrint = e.op === "==" ? "===" : e.op === "!=" ? "!==" : e.op;
  return (
    tsTemplate(left, right, e) ?? tsCheckedInt(`${left} ${opPrint} ${right}`, checkedBinaryKind(e))
  );
}

const MONEY_ORDERING: Readonly<Record<string, string>> = {
  lt: "lt",
  le: "lte",
  gt: "gt",
  ge: "gte",
};

/** An operator over the built-in Money (`moneyOpPlan`): the currency check,
 *  then decimal.js arithmetic on the amounts.  Self-contained (an inline
 *  arrow), each operand evaluated once; a mismatch throws the `DomainError`
 *  every generated router already answers, with the currency-mismatch code. */
function renderMoneyOp(left: string, right: string, op: MoneyOp, ctx: TsRenderContext): string {
  const M = typeName(ctx, MONEY);
  const check = `if (__a.currency !== __b.currency) throw ${T.DomainError}.currencyMismatch(); `;
  const pair = (body: string, ret: string) =>
    `((__a: ${M}, __b: ${M}): ${ret} => { ${check}return ${body}; })(${left}, ${right})`;
  switch (op.kind) {
    case "add":
      return pair(`new ${M}(__a.amount.plus(__b.amount), __a.currency)`, M);
    case "sub":
      return pair(`new ${M}(__a.amount.minus(__b.amount), __a.currency)`, M);
    case "ratio":
      return pair(`__a.amount.div(__b.amount)${DECIMAL_NARROW}`, "number");
    case "lt":
    case "le":
    case "gt":
    case "ge":
      return pair(`__a.amount.${MONEY_ORDERING[op.kind]}(__b.amount)`, "boolean");
    case "scale":
    case "divide": {
      const [m, s] = op.moneyLeft ? [left, right] : [right, left];
      const method = op.kind === "scale" ? "times" : "div";
      return `((__money: ${M}): ${M} => new ${M}(__money.amount.${method}(${s}), __money.currency))(${m})`;
    }
    case "eq":
    case "ne":
      throw new Error("renderMoneyOp: equality is the value-object equality plan's");
    default: {
      const _exhaustive: never = op.kind;
      return _exhaustive;
    }
  }
}

/** Range-check an integer `+ - *` result (RS-48), at int32 for an `int` and at
 *  int64 for a `long`.  `kernel/integers.ts` holds the checks; they throw the
 *  `DomainError` every generated router already catches, carrying the
 *  arithmetic-overflow class code its answer names. */
function tsCheckedInt(expr: string, kind: IntegralKind | null): string {
  if (kind === null) return expr;
  return `${kind === "int" ? T.checkedInt : T.checkedLong}(${expr})`;
}

/** `datetime ==/!= datetime` by instant (B-13), or null to fall through.
 *  Ordering (`<`/`>`) needs no arm — `Date#valueOf` already coerces.  A side
 *  that is the `null` literal keeps the native null check (`x == null`).  A
 *  nullable operand compares through `?.getTime()`: both absent → equal, one
 *  absent → unequal, both present → same instant. */
function renderTemporalEquality(
  left: string,
  right: string,
  e: Extract<ExprIR, { kind: "binary" }>,
): string | null {
  if (isNullLiteral(e.left) || isNullLiteral(e.right)) return null;
  const lt = temporalOperand(e.leftType);
  const rt = temporalOperand(e.rightType);
  if (lt === null || rt === null) return null;
  const opPrint = e.op === "==" ? "===" : "!==";
  return `(${left})${lt}.getTime() ${opPrint} (${right})${rt}.getTime()`;
}

/** A comparison where a side may be absent and a side is money or decimal
 *  (`numericOpPlan`'s `absent-ordering` / `absent-equality`), or null to fall
 *  through to the native operator.
 *  - an ordering answers false when either side is absent.  With a money side
 *    it dispatches through the `Decimal` method on the money operand (native
 *    `>` on a Decimal compares `valueOf()` STRINGS — `"10" > "9"` is false): an
 *    absent receiver short-circuits `?.` to `?? false`, an absent argument
 *    becomes `NaN`, which decimal.js orders against nothing.  Without a money
 *    side every operand is a JS `number`, and native `<` coerces `null` to `0`
 *    (`null >= 0` holds), so the absent side becomes `NaN` too.
 *  - `==` / `!=` between two money operands compares canonical text: decimal.js
 *    keeps no trailing zeros, so equal values print equal (`10.00` → `"10"`);
 *    both absent → equal, one absent → unequal.  A JS `number` already
 *    compares that way natively. */
function renderAbsentComparison(
  left: string,
  right: string,
  e: Extract<ExprIR, { kind: "binary" }>,
  plan: Extract<NumericOpPlan, { kind: "absent-ordering" | "absent-equality" }>,
): string | null {
  const opt = (o: NumericOperand): "" | "?" => (o.optional ? "?" : "");
  const lm = plan.left.family === "money";
  const rm = plan.right.family === "money";
  if (plan.kind === "absent-equality") {
    if (lm && rm) {
      const opPrint = e.op === "==" ? "===" : "!==";
      return `(${left})${opt(plan.left)}.toString() ${opPrint} (${right})${opt(plan.right)}.toString()`;
    }
    return lm && !plan.left.optional ? renderMoneyBinary(e.op, left, right) : null;
  }
  const absentNaN = (text: string, o: NumericOperand) => (o.optional ? `(${text}) ?? NaN` : text);
  if (lm || rm) {
    // The money operand is the receiver; an ordering read from the other side
    // flips (`a < b` is `b > a`).
    const [recv, recvOp, arg, argOp, op] = lm
      ? [left, plan.left, right, plan.right, e.op]
      : [right, plan.right, left, plan.left, FLIPPED_ORDERING[e.op]!];
    const method = RELATIONAL_MONEY_METHOD[op]!;
    const a = absentNaN(arg, argOp);
    return recvOp.optional ? `((${recv})?.${method}(${a}) ?? false)` : `${recv}.${method}(${a})`;
  }
  const side = (text: string, o: NumericOperand) => (o.optional ? `((${text}) ?? NaN)` : text);
  return `${side(left, plan.left)} ${e.op} ${side(right, plan.right)}`;
}

const FLIPPED_ORDERING: Record<string, BinOp | undefined> = {
  "<": ">",
  "<=": ">=",
  ">": "<",
  ">=": "<=",
};

const ORDERINGS: ReadonlySet<BinOp> = new Set(["<", "<=", ">", ">="]);

/** A `string?` / `datetime?` / `date?` / `guid?` / enum `?` operand: no
 *  `numericOpPlan` arm covers its absent side. */
function isAbsentOrdered(t: TypeIR | undefined): boolean {
  if (t?.kind !== "optional") return false;
  if (t.inner.kind === "enum") return true;
  if (t.inner.kind !== "primitive") return false;
  return ["string", "datetime", "date", "guid"].includes(t.inner.name);
}

const RELATIONAL_MONEY_METHOD: Record<string, string | undefined> = {
  "<": "lt",
  "<=": "lte",
  ">": "gt",
  ">=": "gte",
};

/** `==` / `!=` between two lists, element by element (ruling 456): an array
 *  `===` compares references.  Each operand is evaluated once (an immediately
 *  invoked arrow, whose parameters take the arguments' types); elements compare
 *  by their own value equality — the same per-type rule a value object's
 *  `equals` applies to its fields. */
function renderListEquality(
  left: string,
  right: string,
  op: BinOp,
  plan: ListEqualityPlan,
): string {
  const y = "__r[__i]!";
  const elementEq =
    plan.element === "value-object" || (plan.element === "decimal" && plan.money)
      ? `__x.equals(${y})`
      : plan.element === "instant"
        ? `__x.getTime() === ${y}.getTime()`
        : `__x === ${y}`;
  const body = `__l.length === __r.length && __l.every((__x, __i) => ${elementEq})`;
  const guarded =
    plan.leftOptional || plan.rightOptional
      ? `__l === null || __r === null ? __l === __r : ${body}`
      : body;
  const call = `((__l, __r) => ${guarded})(${left}, ${right})`;
  return op === "!=" ? `!${call}` : call;
}

/** `""` for a `datetime`, `"?"` (optional chaining) for a `datetime?`, null
 *  for anything else. */
function temporalOperand(t: TypeIR | undefined): "" | "?" | null {
  if (t?.kind === "primitive" && t.name === "datetime") return "";
  if (t?.kind === "optional" && t.inner.kind === "primitive" && t.inner.name === "datetime")
    return "?";
  return null;
}

function isNullLiteral(e: ExprIR): boolean {
  return e.kind === "literal" && e.lit === "null";
}

/** The datetime-involving `+`/`-` arms (A5 temporal), or null to fall
 *  through to native operator rendering.  Dispatch is type-driven off the
 *  lowering's `leftType`/`resultType` stamps:
 *    datetime − datetime → duration   ⇒ `((l).getTime() - (r).getTime())`
 *    datetime ± duration → datetime   ⇒ `new Date((l).getTime() ± (r))`
 *    duration + datetime → datetime   ⇒ `new Date((r).getTime() + (l))` */
function renderTemporalBinary(
  left: string,
  right: string,
  e: Extract<ExprIR, { kind: "binary" }>,
): string | null {
  if (e.op !== "+" && e.op !== "-") return null;
  const prim = (t: TypeIR | undefined): string | null => (t?.kind === "primitive" ? t.name : null);
  const lt = prim(e.leftType);
  const rt = prim(e.resultType);
  if (lt === "datetime") {
    // datetime − datetime → milliseconds (the duration representation).
    if (e.op === "-" && rt === "duration") return `((${left}).getTime() - (${right}).getTime())`;
    if (rt === "datetime") {
      return `new Date((${left}).getTime() ${e.op} (${right}))`;
    }
    return null;
  }
  // duration + datetime (commuted form; `duration - datetime` never types).
  if (lt === "duration" && e.op === "+" && rt === "datetime") {
    return `new Date((${right}).getTime() + (${left}))`;
  }
  return null;
}

/** The narrowing suffix every `decimal` arithmetic chain ends with — decimal.js
 *  `toNumber()` is the correctly-rounded nearest double (RS-24's wire width). */
const DECIMAL_NARROW = ".toNumber()";

/** Lift a `number`-valued operand into decimal.js for expression arithmetic —
 *  the one construction site the decimal and money arithmetic arms share (an
 *  ExprTarget operand widening, not a read boundary: see the numeric-codec
 *  census waiver). */
function toDecimal(v: string): string {
  return `new ${T.Decimal}(${v})`;
}

/** decimal.js method per `decimal` arithmetic operator.  decimal.js `mod`
 *  truncates (the result takes the dividend's sign), the same `%` every other
 *  backend computes. */
const DECIMAL_METHOD: Partial<Record<BinOp, string>> = {
  "+": "plus",
  "-": "minus",
  "*": "times",
  "/": "div",
  "%": "mod",
};

/** True iff a binary is `decimal` ARITHMETIC: an arithmetic operator whose
 *  result types as `decimal` — `decimal ∘ decimal`, the widened `int ∘ decimal`
 *  mixes, and the `int / int` division the type system widens to `decimal`.
 *  Rendered exactly through decimal.js (D-DECIMAL-EXACT-MOMENT, RS-37). */
export function isDecimalArithmetic(e: ExprIR): boolean {
  return e.kind === "binary" && numericOpPlan(e).kind === "decimal-arithmetic";
}

/** A `decimal` arithmetic operand's UN-NARROWED `Decimal` text, or null when
 *  the operand is not itself a decimal arithmetic chain.  `renderBinary`
 *  renders every chain as `<Decimal expr>.toNumber()`, so a parent drops the
 *  child's narrowing suffix (through any `paren` wrappers, which the shared
 *  dispatcher renders as `(<inner>)`) and keeps computing in `Decimal`. */
function decimalChainOperand(text: string, e: ExprIR): string | null {
  if (e.kind === "paren") {
    const inner = decimalChainOperand(text.slice(1, -1), e.inner);
    return inner === null ? null : `(${inner})`;
  }
  if (isDecimalArithmetic(e) && text.endsWith(DECIMAL_NARROW)) {
    return text.slice(0, -DECIMAL_NARROW.length);
  }
  return null;
}

const MONEY_METHOD: Record<string, string | undefined> = {
  "+": "plus",
  "-": "minus",
  "*": "times",
  "/": "div",
  "%": "mod",
  "==": "eq",
  "!=": "eq", // negated below
  "<": "lt",
  "<=": "lte",
  ">": "gt",
  ">=": "gte",
};

function renderMoneyBinary(op: BinOp, left: string, right: string): string {
  const method = MONEY_METHOD[op];
  if (!method) {
    // Only `&&`/`||` are unmapped, and both are boolean-only — the type
    // validator rejects them on money operands, so reaching here is a
    // compiler/validator bug.  Fail loud rather than emit `decimal && decimal`
    // (semantically wrong) into the output.
    throw new Error(`renderMoneyBinary: unsupported operator '${op}' on money operands`);
  }
  const call = `${left}.${method}(${right})`;
  return op === "!=" ? `!(${call})` : call;
}

// ---------------------------------------------------------------------------
// Type printing — used by templates as well
// ---------------------------------------------------------------------------

// Type printing leaf table — the TS arm of the shared `TypeTarget` dispatch
// (`../_type/target.ts`).  The 12-arm `TypeIR.kind` switch + recursion live
// there; this supplies only the TS-divergent leaves.
const TS_TYPE_TARGET: Omit<LiveTypeTarget, "union"> = {
  bytes: () => "Uint8Array",
  primitive(name) {
    switch (name) {
      case "int":
      case "decimal":
        return "number";
      case "long":
        return "bigint";
      case "money":
        // Precise decimal — decimal.js's `Decimal` class, through its import
        // symbol (the module finalizer imports it, under an alias beside a
        // model type `Decimal`).  `decimal` keeps the lossy `number`.
        return TT.Decimal;
      case "string":
      case "guid":
        return "string";
      case "bool":
        return "boolean";
      case "date":
        // A calendar date is its ISO `YYYY-MM-DD` text — the wire form, the
        // drizzle `date(…, { mode: "string" })` column value, and ordered
        // correctly by plain string comparison.
        return "string";
      case "datetime":
        return "Date";
      case "duration":
        // A5 temporal — absolute duration as plain milliseconds.
        // Expression-only (never a field / wire type).
        return "number";
      case "json":
        return "unknown";
      case "File":
        // Passive wire-only leaf — the fixed FileRef reference object.
        return FILE_REF_TS;
      case "AuditEntry":
        // The entry record the history route serves (`audit/history.ts`).
        return TT.AuditEntry;
    }
  },
  id: (targetName) => `${TT.Ids}.${targetName}Id`,
  array: (element) => `${element}[]`,
  optional: (inner) => `${inner} | null`,
  genericInstance(t, recur) {
    // Carrier-bounded generic (`order paged`, `event envelope`) renders as
    // its monomorphized record shape, driven by the stdlib registry so the
    // domain-side type matches the wire DTO field-for-field (P3b).
    const fields = genericShape(t.ctor).fields(t.arg);
    return `{ ${fields.map((f) => `${f.name}: ${recur(f.type)}`).join("; ")} }`;
  },
  // Discriminated union (`A or B`, `T option`) → an inline TS tagged union
  // (P4b).  Each variant carries the `type` discriminator; record-ish
  // variants (entity / value object) intersect their domain type, scalars
  // wrap a `value`, and `none` is the bare unit.  The wire DTO emitters
  // (Hono routes / React api) produce the matching `z.discriminatedUnion`.
  none: () => `{ type: "none" }`,
};

/** Writes a value object's, enum's or entity's name in a type position. */
export type TsNamedType = NonNullable<LiveTypeTarget["named"]>;

/** `t` as TypeScript, each name of the model written by `named`. */
export function renderTsType(t: TypeIR, named: TsNamedType): string {
  return renderTypeWith(t, { ...TS_TYPE_TARGET, named, union: (u) => renderUnionTs(u, named) });
}

function renderUnionTs(t: Extract<TypeIR, { kind: "union" }>, named: TsNamedType): string {
  return `(${t.variants.map((v) => renderUnionVariantTs(v, named)).join(" | ")})`;
}

/** One TS member of a tagged union: `{ type: "Tag" } & Domain` for a record-ish
 *  variant, `{ type: "Tag"; value: T }` for a scalar, `{ type: "none" }` for
 *  the unit.  Mirrors the `unionMembers` wire shape on the domain side. */
function renderUnionVariantTs(v: TypeIR, named: TsNamedType): string {
  const tag = variantTag(v);
  if (v.kind === "none") return `{ type: "none" }`;
  if (v.kind === "entity" || v.kind === "valueobject") {
    return `({ type: "${tag}" } & ${renderTsType(v, named)})`;
  }
  return `{ type: "${tag}"; value: ${renderTsType(v, named)} }`;
}

// `asRegexLiteral` moved to `../_expr/regex-literal.ts` (imported above) so the
// zod-refine and Angular emitters share this hardening instead of re-deriving a
// bare slash-escape.
