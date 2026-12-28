import { numericOpPlan } from "../ir/plan/numeric-op.js";
import type { BinOp, ExprIR, InvariantIR } from "../ir/types/loom-ir.js";
import {
  type ClassifyContext,
  classifyForWire,
  pickErrorPath,
  ruleMember,
  type SingleFieldPattern,
  singleFieldShape,
} from "../ir/util/invariant-classify.js";
import { ruleParams } from "../ir/util/rule-params.js";
import { type FieldLimitCheck, fieldCode, fieldLimitChecks } from "../ir/util/wire-policy.js";
import { bodyTypeOf } from "../util/expr-body-type.js";
import { intrinsicKey } from "../util/intrinsics.js";
import { escapeTsIdent, humanize } from "../util/naming.js";
import { nullishOperand } from "./_expr/coalesce.js";
import { tsCodePointLength as codePointLength } from "./_expr/code-point.js";
import { groupedOperand, groupedOperands } from "./_expr/grouping.js";
import { FRONTEND_DECIMAL } from "./_expr/js-decimal.js";
import { JS_INTRINSIC_RENDERERS, jsIntrinsicRenderers } from "./_expr/js-intrinsics.js";
import { isLongSum, JS_LONG_INTRINSICS, jsLongLiteral, jsLongOperands } from "./_expr/js-long.js";
import { asRegexLiteral } from "./_expr/regex-literal.js";
import { ruleCode, ruleText } from "./_i18n/rule-text.js";
import { TS_RUNTIME } from "./_symbols/plan.js";

// ---------------------------------------------------------------------------
// Zod-refine renderer for wire-boundary validators (frontend forms +
// Hono per-route schemas).  Two surface APIs:
//
//  - `chainSingleFieldNative(inner, pattern)` — append idiomatic chain
//    methods (`.min(N)`, `.max(N)`, `.length(N)`, …) to a base zod
//    schema.  Used inside `z.object({ field: <chained> })` emission.
//
//  - `refineClauseFor(inv, ctx)` — produce a `.refine(d => …, { path,
//    message })` chain for an invariant; returns null when the
//    invariant doesn't translate to a wire validator.  Used as the
//    fallback for cross-field / non-recognised-pattern rules.
//
// The renderer mirrors `renderTsExpr` but treats refs to request-body
// fields (`this-prop`, `this-vo-prop`, `param`) as `data.<name>`
// instead of `this._<name>`.  A separate, smaller switch keeps the
// two renderers from drifting into each other.
//
// THE SWITCH IS NARROWER THAN `classifyForWire`.  `classifyForWire` is the
// CROSS-BACKEND admission gate (it also drives .NET FluentValidation, Java,
// Python, and the i18n validation catalog), so it admits shapes this
// browser-JS renderer has no faithful arm for — every collection op, and
// every scalar intrinsic.  `refineRenderable` below is the SECOND, local gate
// that closes that gap: `refineClauseFor` returns null (the invariant stays
// server-side, enforced by `_assertInvariants`) rather than emitting
// not-quite-JS.  The renderer then THROWS `UNRENDERABLE_MARKER` on anything
// the screen should have caught, so a future widening of either gate is a
// loud generation failure instead of a silently-armed broken arm
// (generator-code-review 2026-08-17, C3).
// ---------------------------------------------------------------------------

/** Prefix of the error thrown when the predicate renderer reaches a node it
 *  has no browser-JS arm for.  `refineRenderable` screens every such node out
 *  first, so the throw is unreachable by construction — it exists so a
 *  widening that forgets to update the screen fails loudly, and so a test can
 *  assert the two sets agree. */
export const UNRENDERABLE_MARKER = "UNRENDERABLE";

function unrenderable(what: string): never {
  throw new Error(
    `${UNRENDERABLE_MARKER}: zod-refine has no browser-JS renderer for ${what}. ` +
      "`refineRenderable` must exclude it before `refineClauseFor` renders " +
      "(src/generator/zod-refine.ts).",
  );
}

/** How a refine treats `decimal` ARITHMETIC (RS-37: decimal arithmetic is
 *  EXACT on every backend).  A Loom `decimal` is a plain JS `number` on the
 *  wire, and a native `data.a + data.b` computes in binary floating point —
 *  `0.1 + 0.2 <= 0.3` DENIED (0.30000000000000004) a body every other backend's
 *  wire validator admits, so a boundary tie answered 422 on node and 201 on the
 *  other four.
 *
 *   - `"exact"` — render the arithmetic through decimal.js exactly as the node
 *     domain renderer does (`new Decimal(data.a).plus(data.b).toNumber()`,
 *     one narrowing at the chain's root), so the wire refine and the domain's
 *     `_assertInvariants` agree to the bit.  The Hono route schemas take this:
 *     decimal.js is a generated-node dependency whenever an emitted module
 *     imports it, and the routes file's deferred import follows the body.
 *   - `"server-only"` (default) — screen the invariant OUT of the refine; the
 *     server's exact check still enforces it.  The four JS frontends take
 *     this: their stacks carry decimal.js only for `money`, and a client-side
 *     pre-check that disagrees with the server is worse than none. */
export type RefineDecimalMode = "exact" | "server-only";

/** decimal.js method per `decimal` arithmetic operator — the node domain
 *  renderer's table (`typescript/render-expr.ts` `DECIMAL_METHOD`). */
const DECIMAL_METHOD: Partial<Record<BinOp, string>> = {
  "+": "plus",
  "-": "minus",
  "*": "times",
  "/": "div",
  "%": "mod",
};

/** The narrowing suffix of every exact decimal chain — decimal.js
 *  `toNumber()`, the correctly-rounded nearest double (RS-24's wire width). */
const DECIMAL_NARROW = ".toNumber()";

/** True iff a binary is `decimal` ARITHMETIC (`numericOpPlan`'s decision,
 *  shared with the node domain renderer this mirrors). */
function isDecimalArithmetic(e: ExprIR): boolean {
  return e.kind === "binary" && numericOpPlan(e).kind === "decimal-arithmetic";
}

/** True iff a `sum` fold's numeric type is `decimal` (λ-body type for
 *  `sum(λ)`, element type for a bare `decimal[]` sum). */
function sumIsDecimal(e: Extract<ExprIR, { kind: "method-call" }>): boolean {
  if (!e.isCollectionOp || e.member !== "sum") return false;
  const lam = e.args[0];
  let t = lam?.kind === "lambda" && lam.body ? bodyTypeOf(lam.body) : undefined;
  if (!lam) {
    const rt = e.receiverType.kind === "optional" ? e.receiverType.inner : e.receiverType;
    t = rt.kind === "array" ? rt.element : undefined;
  }
  return t?.kind === "primitive" && t.name === "decimal";
}

/** True iff a method call is `decimal.round(n)` — decimal arithmetic too (the
 *  shared JS intrinsic scales in binary: `1.005.round(2)` answered `1`). */
function isDecimalRound(e: Extract<ExprIR, { kind: "method-call" }>): boolean {
  return (
    !e.isCollectionOp &&
    e.member === "round" &&
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "decimal"
  );
}

/** The collection ops `renderCollectionOp` can render as browser JS.  The
 *  remainder of `COLLECTION_OP_SIGNATURES` (`map` / `sortBy` / `distinct` /
 *  `take` / `skip` / `join` / `min` / `max` / `avg`) has no faithful
 *  one-liner here — several would need money-aware (decimal.js) comparison —
 *  so an invariant using one stays server-side rather than emitting a
 *  `.take(2)` that is not a JS array method at all. */
export const REFINE_RENDERABLE_COLLECTION_OPS: ReadonlySet<string> = new Set([
  "count",
  "sum",
  "all",
  "any",
  "contains",
  "where",
  "first",
  "firstOrNull",
]);

/** True when a scalar (non-collection) method call has a JS arm — either the
 *  `matches` regex special case or a row in the shared JS intrinsic table. */
function scalarMethodRenderable(e: Extract<ExprIR, { kind: "method-call" }>): boolean {
  if (
    e.member === "matches" &&
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string"
  ) {
    return true;
  }
  return (
    e.receiverType.kind === "primitive" &&
    JS_INTRINSIC_RENDERERS[intrinsicKey(e.receiverType.name, e.member)] !== undefined
  );
}

/** Second admission gate (after `classifyForWire`): can THIS renderer produce
 *  browser JS for the whole expression?  Mirrors `renderRefineExpr`'s arms —
 *  every `false` here corresponds to a node the renderer would otherwise have
 *  to guess at. */
export function refineRenderable(e: ExprIR, decimal: RefineDecimalMode = "server-only"): boolean {
  const ok = (x: ExprIR): boolean => refineRenderable(x, decimal);
  switch (e.kind) {
    case "literal":
    case "ref":
      // Non-renderable ref KINDS (current-user / this-derived / helper-fn /
      // resource / unknown) are already excluded by `classifyForWire`.
      return true;
    case "member":
      return ok(e.receiver);
    case "method-call": {
      // A `decimal` fold / round is decimal arithmetic — renderable only when
      // the caller renders it exactly (see `RefineDecimalMode`).
      if ((sumIsDecimal(e) || isDecimalRound(e)) && decimal !== "exact") return false;
      const opOk = e.isCollectionOp
        ? REFINE_RENDERABLE_COLLECTION_OPS.has(e.member)
        : scalarMethodRenderable(e);
      return opOk && ok(e.receiver) && e.args.every(ok);
    }
    case "paren":
      return ok(e.inner);
    case "unary":
      return ok(e.operand);
    case "binary":
      if (isDecimalArithmetic(e) && decimal !== "exact") return false;
      return ok(e.left) && ok(e.right);
    case "ternary":
      return ok(e.cond) && ok(e.then) && ok(e.otherwise);
    case "coalesce":
      return ok(e.left) && ok(e.fallback);
    case "lambda":
      return e.body !== undefined && ok(e.body);
    case "object":
      return e.fields.every((f) => ok(f.value));
    case "i18nFormat":
      return ok(e.inner);
    case "exists":
    case "this":
    case "id":
    case "call":
    case "new":
    case "convert":
    case "duration":
    case "match":
    case "list":
    case "action-ref":
    case "modelText":
    case "authz-filter":
      return false;
    default: {
      // EXHAUSTIVENESS.  A new `ExprIR.kind` was already a compile error here
      // (TS2366 — the declared `boolean` return has no fall-out path), but the
      // error pointed at the function header, not the missing arm.  The
      // explicit `never` names the kind and is the form the walk census reads.
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/** The human message a single-field constraint denies with, in terms of the
 *  field's own display label.  A `len-*` check has NO zod message slot filled
 *  by default, so before this existed a `code.length >= 2 && code.length <= 5`
 *  violation reached the user as zod's `"Invalid input"` — under a field whose
 *  bound the message never named (field-test finding D2).
 *
 *  This is the NATIVE-CHAIN carrier.  Python re-words its `Field(…)`
 *  violations to this same sentence (D-MESSAGELESS-RULE-WIRE-MESSAGE, #15d —
 *  `python/emit/wire-constraints.ts`), and so do .NET's FluentValidation arms,
 *  java's request validator and elixir's precondition rung
 *  (D-MESSAGELESS-DEFAULT, RS-43), as does elixir's create/update
 *  changeset (`ectoValidator`).  An unnamed `.refine(…)` clause answers the
 *  generic `ruleText` instead (in `refineClauseFor` below) — a CROSS-BACKEND
 *  string all five wire validators emit verbatim.
 *
 *  EXPORTED so the two frontends with no zod schema — Angular's `Validators.*`
 *  path and Flutter's Dart `validator:` closures — deny with the SAME sentence
 *  the JSX frontends do.  Re-deriving the wording per frontend is how "Priority
 *  must be at least 1" becomes "Invalid input" on one target and nowhere else. */
export function singleFieldMessage(field: string, pattern: SingleFieldPattern): string {
  const label = humanize(field);
  const chars = (n: number) => `${n} character${n === 1 ? "" : "s"}`;
  switch (pattern.kind) {
    case "min":
      return pattern.exclusive
        ? `${label} must be greater than ${pattern.n}`
        : `${label} must be at least ${pattern.n}`;
    case "max":
      return pattern.exclusive
        ? `${label} must be less than ${pattern.n}`
        : `${label} must be at most ${pattern.n}`;
    case "between":
      return `${label} must be between ${pattern.lo} and ${pattern.hi}`;
    case "len-min":
      return `${label} must be at least ${chars(pattern.n)}`;
    case "len-max":
      return `${label} must be at most ${chars(pattern.n)}`;
    case "len-eq":
      return `${label} must be exactly ${chars(pattern.n)}`;
    case "len-range":
      return `${label} must be ${pattern.lo} to ${pattern.hi} characters`;
    case "regex":
      return `${label} is not in the expected format`;
  }
}

/** The JS predicate a field-limit check passes on, over the value `v`. */
function limitPredicate(check: FieldLimitCheck): string {
  const n = check.bound;
  switch (check.reason) {
    case "min":
      return `v >= ${n}`;
    case "greater-than":
      return `v > ${n}`;
    case "max":
      return `v <= ${n}`;
    case "less-than":
      return `v < ${n}`;
    case "min-length":
      return `${codePointLength("v")} >= ${n}`;
    case "max-length":
      return `${codePointLength("v")} <= ${n}`;
    case "length":
      return `${codePointLength("v")} === ${n}`;
    case "pattern":
      // The pattern is a JavaScript-compatible regex source (validated at parse
      // time via `new RegExp(...)`).  `asRegexLiteral` renders the `/.../` form
      // and falls back to `new RegExp("…")` for the two sources that cannot sit
      // in a literal — an EMPTY pattern (bare `//` is a line comment) and a
      // dangling-backslash / newline source.  Shared with the domain-layer
      // renderer and Angular's `Validators.pattern`.
      return `${asRegexLiteral(check.regex ?? "")}.test(v)`;
  }
}

/** Chain a recognised single-field pattern onto a base inner schema
 *  (`z.string()`, `z.number()`, …), one `.refine` per side of the limit
 *  (`fieldLimitChecks`).
 *
 *  Each refine denies with the whole limit's field-named English sentence
 *  (`singleFieldMessage`) and carries its catalog code and bound in the issue
 *  `params` — `code: "field.min"`, `values: { min: 1 }` — so the Hono
 *  route's `defaultHook` answers them as `errors[].code` / `params` and a form
 *  localizes the issue by them when it renders.  zod's native `.min` / `.gt` /
 *  `.regex` cannot carry `params`, so the check is a refine and a caller that
 *  PUBLISHES the schema re-declares the bound from `openapiLimitMeta`.
 *
 *  `field` is the request-body field the pattern constrains.  It is no part of
 *  the CHECK, only of the message, and it is REQUIRED so a new call site cannot
 *  re-emit a message-less `"Invalid input"` chain.
 *
 *  A length counts CODE POINTS (zod's `.min`/`.max` count UTF-16 units), the
 *  definition the published `minLength`/`maxLength` use (`_expr/code-point.ts`). */
export function chainSingleFieldNative(
  inner: string,
  pattern: SingleFieldPattern,
  field: string,
  /** The field is optional: its absent value (`null` / `undefined`) is not
   *  judged (`formRulesSkipBlank`). */
  skipsAbsent = false,
): string {
  // `{ message, params }` is the options spelling both zod majors accept on
  // `.refine`: every built-in stack pins zod 4, but a custom design pack may
  // still pin zod 3, where `error` does not exist.
  const message = JSON.stringify(singleFieldMessage(field, pattern));
  let out = inner;
  for (const check of fieldLimitChecks(pattern)) {
    const values = Object.keys(check.params).length
      ? `, ${TS_RUNTIME.issueValues}: ${JSON.stringify(check.params)}`
      : "";
    const params = `{ ${TS_RUNTIME.issueCode}: ${JSON.stringify(fieldCode(check.reason))}${values} }`;
    // The explicit `any`: a refine on a base the caller picked has no
    // contextual type for its parameter under every pinned major.
    const judged = skipsAbsent ? `v == null || ${limitPredicate(check)}` : limitPredicate(check);
    out = `${out}.refine((v: any) => ${judged}, { message: ${message}, params: ${params} })`;
  }
  return out;
}

/** The patterns in emission order.  Every pattern now chains as `.refine`, so
 *  the order is free under zod 4; it stays stable (numeric and regex first,
 *  lengths last) so the emitted chain does not churn. */
export function orderSingleFieldPatterns(
  patterns: readonly SingleFieldPattern[],
): SingleFieldPattern[] {
  const isLen = (p: SingleFieldPattern) => p.kind.startsWith("len-");
  return [...patterns.filter((p) => !isLen(p)), ...patterns.filter(isLen)];
}

/** The JSON-Schema keywords a field's patterns imply, as `.openapi({...})`
 *  entries (`key: <TS expression>`), or null when it has none.
 *  `chainSingleFieldNative` checks every limit as a refine, which zod cannot
 *  describe to the OpenAPI emitter, so a caller whose zod schema is also
 *  published (the Hono routes; NOT the frontend forms) re-attaches them here —
 *  the same `minimum` / `exclusiveMinimum` / `maxLength` / `pattern` the native
 *  zod checks published.  A `pattern` is published as its regex literal's own
 *  `.source`, the exact text zod's `.regex` published.  Merged across every
 *  pattern on the field so they land in ONE metadata call — two chained
 *  `.openapi()`s would not reliably merge. */
export function openapiLimitMeta(patterns: readonly SingleFieldPattern[]): string[] | null {
  const meta = new Map<string, string>();
  for (const p of patterns) {
    for (const check of fieldLimitChecks(p)) {
      const n = String(check.bound);
      switch (check.reason) {
        case "min":
          meta.set("minimum", n);
          break;
        case "greater-than":
          meta.set("exclusiveMinimum", n);
          break;
        case "max":
          meta.set("maximum", n);
          break;
        case "less-than":
          meta.set("exclusiveMaximum", n);
          break;
        case "min-length":
          meta.set("minLength", n);
          break;
        case "max-length":
          meta.set("maxLength", n);
          break;
        case "length":
          meta.set("minLength", n);
          meta.set("maxLength", n);
          break;
        case "pattern":
          meta.set("pattern", `${asRegexLiteral(check.regex ?? "")}.source`);
          break;
      }
    }
  }
  return meta.size > 0 ? [...meta].map(([k, v]) => `${k}: ${v}`) : null;
}

/** When an invariant has a single-field shape AND the field is in
 *  `available`, return the field name + pattern so the schema
 *  emitter can chain it onto the inner field's zod base.  Removes
 *  the invariant from the refine list — it's been "absorbed" into
 *  the native chain. */
export function takeSingleFieldChain(
  inv: InvariantIR,
  ctx: ClassifyContext,
  decimal: RefineDecimalMode = "server-only",
): { field: string; pattern: SingleFieldPattern } | null {
  if (!classifyForWire(inv, ctx)) return null;
  // Every recognised single-field shape is comparison / `.length` / `matches`
  // — all renderable — but screen anyway so the two gates can never disagree.
  if (!refineRenderable(inv.expr, decimal)) return null;
  const single = singleFieldShape(inv);
  if (!single) return null;
  if (!ctx.available.has(single.field)) return null;
  return single;
}

/** Render a `.refine((d) => <predicate>, { path, message })` clause
 *  for an invariant — returns null when the invariant should NOT
 *  contribute a refine (server-only, references state outside the
 *  request body, etc.).  Single-field-shape invariants are ALSO
 *  filtered out here so they aren't double-applied; the schema
 *  emitter consumes them via `takeSingleFieldChain` first. */
export function refineClauseFor(
  inv: InvariantIR,
  ctx: ClassifyContext,
  decimal: RefineDecimalMode = "server-only",
  /** Merge-patch body (RS-47): the request members the rule reads.  The rule
   *  is judged here only when the body carries every one of them; a patch
   *  that leaves one out passes the refine and the domain floor judges the
   *  merged state. */
  presence?: readonly string[],
  /** How the surface spells decimal.js's `Decimal` class (`_expr/js-decimal.ts`). */
  decimalClass: string = FRONTEND_DECIMAL,
  /** Where the issue lands: a server names the one member the rule reads, or
   *  the judged object for a rule that reads several (`ruleMember`); a form
   *  shows the latter under the first field it mentions. */
  issueAt: "member" | "first-field" = "member",
): string | null {
  if (!classifyForWire(inv, ctx)) return null;
  // Local (browser-JS) admission — see the header note.  An invariant this
  // renderer cannot spell keeps its server-side enforcement instead of
  // shipping a broken refine.
  if (!refineRenderable(inv.expr, decimal)) return null;
  if (inv.guard && !refineRenderable(inv.guard, decimal)) return null;
  // A named single-field invariant is deliberately kept OUT of the native
  // chain (which has no message slot) so its refine survives — only suppress the
  // refine for an unnamed shape the chain already absorbed.
  if (!inv.message && takeSingleFieldChain(inv, ctx, decimal)) return null;
  const body = renderRefineExpr(inv.expr, decimalClass);
  const ruled = inv.guard ? `!(${renderRefineExpr(inv.guard, decimalClass)}) || (${body})` : body;
  const guarded =
    presence && presence.length > 0
      ? `${presence.map((m) => `data.${m} === undefined`).join(" || ")} || (${ruled})`
      : ruled;
  // The rule answers its text and carries its catalog code as `code` in
  // the zod issue `params` — a named rule's identity key, an unnamed rule's
  // generic key — so the route's `defaultHook` surfaces it on
  // `errors[].code` and a form localizes the issue by it at render time.  A
  // named rule also names the request members it reads (`reads`), whose
  // values ride the wire as `errors[].params`; `pointed` says the issue
  // path ends at the rule's field rather than at the object it judged.  An
  // unnamed rule answers the generic text — never its source expression.
  const message = JSON.stringify(ruleText(inv));
  const path = issueAt === "member" ? ruleMember(inv) : pickErrorPath(inv);
  const reads = inv.message ? ruleParams(inv) : [];
  const issueParams = [
    `${TS_RUNTIME.issueCode}: ${JSON.stringify(ruleCode(inv))}`,
    ...(reads.length > 0 ? [`${TS_RUNTIME.issueReads}: ${JSON.stringify(reads)}`] : []),
    ...(reads.length > 0 && path ? [`${TS_RUNTIME.issuePointed}: true`] : []),
  ];
  const code = `, params: { ${issueParams.join(", ")} }`;
  const opts = path
    ? `{ path: [${JSON.stringify(path)}], message: ${message}${code} }`
    : `{ message: ${message}${code} }`;
  // The explicit `any` isn't a type-safety regression: zod 4's `.refine<Ch
  // extends (arg: core.output<this>) => …>` constrains its generic FROM the
  // callback, which needs the callback's parameter type BEFORE it can be
  // inferred — a circularity plain contextual typing doesn't resolve under
  // the pinned TypeScript version, so `data` fell back to an IMPLICIT any
  // (TS7006 under `strict`) with no annotation at all. Naming it explicitly
  // restores exactly that same effective type while satisfying `noImplicitAny`.
  return `.refine((data: any) => ${guarded}, ${opts})`;
}

// ---------------------------------------------------------------------------
// Predicate-body renderer — walks ExprIR producing a JS expression
// that runs against a `data` object representing the request body.
// ---------------------------------------------------------------------------

/** The predicate-body renderer.  Exported for the renderability gate in
 *  `test/generator/zod-refine-renderable.test.ts`, which drives it WITHOUT the
 *  `refineRenderable` screen to prove the `UNRENDERABLE` backstop actually
 *  fires; production callers must go through `refineClauseFor`, which screens
 *  first. */
export function renderRefineExpr(e: ExprIR, decimal: string = FRONTEND_DECIMAL): string {
  const sub = (x: ExprIR): string => renderRefineExpr(x, decimal);
  switch (e.kind) {
    case "literal":
      return renderLiteral(e.lit, e.value);
    case "ref":
      return renderRef(e);
    case "member":
      return renderMember(e, decimal);
    case "method-call":
      return renderMethodCall(e, decimal);
    case "paren":
      return `(${sub(e.inner)})`;
    case "unary":
      return `${e.op}${groupedOperand(e, sub)}`;
    case "binary":
      return renderBinary(e, decimal);
    case "ternary":
      return `${sub(e.cond)} ? ${sub(e.then)} : ${sub(e.otherwise)}`;
    case "coalesce":
      return `${nullishOperand(sub(e.left))} ?? ${nullishOperand(sub(e.fallback))}`;
    case "lambda":
      // Lambda body is optional.  Wire-boundary refines never see block-body
      // lambdas — `classifyForWire` only admits single-expression predicates,
      // and `refineRenderable` re-checks — so the throw is unreachable.
      if (e.body) return `(${escapeTsIdent(e.param)}) => ${sub(e.body)}`;
      return unrenderable("a block-bodied lambda");
    case "object":
      return `({ ${e.fields.map((f) => `${f.name}: ${sub(f.value)}`).join(", ")} })`;
    case "i18nFormat":
      // Transparent i18n wrapper — render the wrapped operand (format dropped).
      return sub(e.inner);
    case "exists":
    case "this":
    case "id":
    case "call":
    case "new":
    case "convert":
    case "duration":
    case "match":
    case "list":
    case "action-ref":
    case "modelText":
    case "authz-filter":
      // `classifyForWire` excludes these AND `refineRenderable` re-checks, so
      // reaching the renderer means a bug upstream — fail generation loudly
      // rather than shipping a refine that is wrong.  (An `authz-filter`
      // sentinel is a query-filter node, never a wire-boundary invariant.)
      return unrenderable(`the \`${e.kind}\` expression kind`);
    default: {
      // EXHAUSTIVENESS — see the twin note on `refineRenderable` above.
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

type Lit = ExprIR & { kind: "literal" };

function renderLiteral(lit: Lit["lit"], value: string): string {
  if (lit === "string") return JSON.stringify(value);
  if (lit === "now") return "new Date()";
  if (lit === "null") return "null";
  if (lit === "long") return jsLongLiteral(value);
  return value; // int, decimal, bool — already a JS-compatible literal
}

function renderRef(e: Extract<ExprIR, { kind: "ref" }>): string {
  switch (e.refKind) {
    case "param":
    case "this-prop":
    case "this-vo-prop":
      // Wire-validator refs read off the request body / form data.
      return `data.${e.name}`;
    case "let":
    case "lambda":
      // Same escaping the domain renderer applies — a `let`/lambda name that
      // collides with a JS reserved word (`new`, `class`, `default`, …) is a
      // legal Loom identifier but a syntax error inside the refine body.
      return escapeTsIdent(e.name);
    case "enum-value":
      // Enums on the wire travel as their string form; `.parse`d
      // request bodies have already been narrowed by the enum
      // schema, so the bare value is enough.
      return JSON.stringify(e.name);
    default:
      // current-user / this-derived / helper-fn / resource / unknown — caller
      // filtered these out via `classifyForWire`.
      return unrenderable(`a \`${e.refKind}\` reference`);
  }
}

function renderMember(e: Extract<ExprIR, { kind: "member" }>, decimal: string): string {
  const recv = renderRefineExpr(e.receiver, decimal);
  // `lines.count` style — collection length on an array-typed receiver.
  if (e.receiverType.kind === "array" && e.member === "count") {
    return `${recv}.length`;
  }
  // String `.length` is CODE POINTS, not UTF-16 code units — see
  // `codePointLength` below.
  if (
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string" &&
    e.member === "length"
  ) {
    return codePointLength(recv);
  }
  return `${recv}.${e.member}`;
}

function renderMethodCall(e: Extract<ExprIR, { kind: "method-call" }>, decimal: string): string {
  const recv = renderRefineExpr(e.receiver, decimal);
  const args = e.args.map((a) => renderRefineExpr(a, decimal));
  if (sumIsDecimal(e)) {
    // Exact `decimal` fold (RS-37) — from a `new Decimal(0)` seed, narrowed once.
    const fold =
      args.length === 1
        ? `(${recv}).reduce((acc, x) => acc.plus((${args[0]})(x)), new ${decimal}(0))`
        : `(${recv}).reduce((acc, x) => acc.plus(x), new ${decimal}(0))`;
    return `${fold}${DECIMAL_NARROW}`;
  }
  if (isDecimalRound(e)) {
    // Exact half-even rounding (RS-37; decimal.js ROUND_HALF_EVEN).
    const recvDec = decimalChainOperand(recv, e.receiver) ?? `new ${decimal}(${recv})`;
    return `${recvDec}.toDecimalPlaces(${args[0] ?? "0"}, ${decimal}.ROUND_HALF_EVEN)${DECIMAL_NARROW}`;
  }
  if (e.isCollectionOp) {
    if (e.member === "sum" && isLongSum(e)) {
      // The predicate reads an untyped body, so the callback names its types.
      const item = args.length === 1 ? `(${args[0]})(x)` : "x";
      return `(${recv}).reduce((acc: bigint, x: any) => acc + ${item}, 0n)`;
    }
    // The refine reads `data: any`, so a callback handed to one of its array
    // methods gets no contextual type: its parameter is annotated (TS7006).
    const typed =
      e.member === "all" || e.member === "any" || e.member === "where"
        ? args.map((text, i) => {
            const arg = e.args[i];
            if (arg?.kind !== "lambda") return text;
            const param = `(${escapeTsIdent(arg.param)})`;
            return `(${escapeTsIdent(arg.param)}: any)${text.slice(param.length)}`;
          })
        : args;
    return renderCollectionOp(`(${recv})`, e.member, typed);
  }
  // `string.matches(literal)` — when it falls through to a
  // `.refine` predicate (e.g. cross-field), render as the same JS
  // RegExp call the domain layer uses.
  if (
    e.member === "matches" &&
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string" &&
    args.length === 1
  ) {
    const arg0 = e.args[0];
    if (arg0?.kind === "literal" && arg0.lit === "string") {
      return `${asRegexLiteral(arg0.value)}.test(${recv})`;
    }
    return `new RegExp(${args[0]}).test(${recv})`;
  }
  // Scalar intrinsics (`trim` / `toUpper` / `substring` / …) go through the
  // SHARED JS table the domain renderer and the four JSX walkers use — the
  // Loom spelling is NOT the JS spelling for several of them (`toUpper` →
  // `.toUpperCase()`, `contains` → `.includes()`, `replace` → `.replaceAll()`,
  // `substring(start, len)` → `.slice(start, start + len)`), so pasting
  // `.${member}(...)` verbatim was either a TS2339 or silently wrong.
  if (e.receiverType.kind === "primitive") {
    const key = intrinsicKey(e.receiverType.name, e.member);
    const intrinsic = JS_LONG_INTRINSICS[key] ?? jsIntrinsicRenderers(decimal)[key];
    if (intrinsic) return intrinsic(recv, args);
  }
  return unrenderable(`the scalar method \`${e.member}\``);
}

function renderCollectionOp(recv: string, name: string, args: string[]): string {
  switch (name) {
    case "count":
      return `${recv}.length`;
    case "sum":
      return args.length === 1
        ? `${recv}.reduce((acc: number, x: any) => acc + (${args[0]})(x), 0)`
        : `${recv}.reduce((acc: number, x: any) => acc + x, 0)`;
    case "all":
      return `${recv}.every(${args[0] ?? "() => true"})`;
    case "any":
      return `${recv}.some(${args[0] ?? "() => true"})`;
    case "contains":
      return `${recv}.includes(${args[0] ?? "undefined"})`;
    case "where":
      return `${recv}.filter(${args[0] ?? "() => true"})`;
    case "first":
      return `${recv}[0]`;
    case "firstOrNull":
      return `(${recv}[0] ?? null)`;
    default:
      // `map` / `sortBy` / `distinct` / `take` / `skip` / `join` / `min` /
      // `max` / `avg` — not JS array methods (or not with these semantics).
      // `refineRenderable` keeps them out; the throw is the backstop.
      return unrenderable(`the collection op \`${name}\``);
  }
}

/** A `decimal` arithmetic operand's UN-NARROWED `Decimal` text, or null when
 *  the operand is not itself a decimal chain — so `(a + b) * 3` is one exact
 *  computation, not two re-rounded doubles (the node domain renderer's
 *  `decimalChainOperand`). */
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

/** `null` on one side of an equality — the ONE place a wire refine must not
 *  tighten `==` into `===`.  See `renderBinary`. */
function isNullLiteral(e: ExprIR): boolean {
  const inner = e.kind === "paren" ? e.inner : e;
  return inner.kind === "literal" && inner.lit === "null";
}

function renderBinary(e: Extract<ExprIR, { kind: "binary" }>, decimal: string): string {
  const { op, left, right } = e;
  // `decimal` arithmetic — EXACT through decimal.js, the node domain
  // renderer's shape (RS-37).  Only reachable under `RefineDecimalMode`
  // "exact": `refineRenderable` screens it out otherwise.
  if (isDecimalArithmetic(e)) {
    const l = renderRefineExpr(left, decimal);
    const recv = decimalChainOperand(l, left) ?? `new ${decimal}(${l})`;
    const r = renderRefineExpr(right, decimal);
    const arg = decimalChainOperand(r, right) ?? r;
    return `${recv}.${DECIMAL_METHOD[op]}(${arg})${DECIMAL_NARROW}`;
  }
  // `x == null` / `x != null` render LOOSE, every other comparison strict.
  //
  // Loom has one absence value; JS has two.  A wire-optional field arrives as
  // `undefined` when the key is OMITTED and as `null` when it is sent
  // explicitly, and `nullish()` admits both — so `data.x === null` answered
  // FALSE for the omitted key and an `invariant x == null || x >= 0` denied a
  // request that left `x` out entirely (422).  The other four backends'
  // deserializers materialize an absent field as their single null, so they
  // answered 201: this renderer was the whole divergence (field-test A1).
  // `== null` is the idiomatic JS spelling of "absent", true for both, and it
  // is the same test the emitted route handlers already use to normalize the
  // body (`body.x == null ? null : body.x`).
  const looseNull = (op === "==" || op === "!=") && (isNullLiteral(left) || isNullLiteral(right));
  const opPrint = looseNull ? op : op === "==" ? "===" : op === "!=" ? "!==" : op;
  const [l, r] = jsLongOperands(...groupedOperands(e, (x) => renderRefineExpr(x, decimal)), e);
  return `${l} ${opPrint} ${r}`;
}
