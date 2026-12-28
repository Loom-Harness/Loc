// Helpers shared by two or more themed validator modules.  Anything
// used by only one module lives there directly.
//
// Categories:
//   * Env builders (`envForAggregate` / `envForPart` / `envForValueObject`) —
//     shared by `structural.ts` (aggregate / part / value-object walks),
//     `statements.ts` (operation body walk), and `types.ts`.
//   * Literal-promotion gates (`canPromoteLiteralTo` / `canPromoteAstLitTo`
//     / `literalPromotionAnchor`) — shared by `types.ts`
//     (`checkDerived`, `checkSingleBinaryOperands`) and `statements.ts`
//     (`checkAssignOrCall`).
//   * `isInfallibleConversion` — used by `types.ts` only today, but
//     conceptually a type-system helper so kept here for visibility.
//   * `pathString` — used by `statements.ts` only; kept here because it
//     reads LValue and is a generic AST-formatting concern.
//   * Page / api walking helpers used by `ui.ts`.

import { type AstNode, AstUtils } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { aggregateServesHistory } from "../../util/audit-ast.js";
import { AUDIT_HISTORY_FIND } from "../../util/audit-names.js";
import { isIdText } from "../../util/uuid-wire.js";
import {
  type Aggregate,
  type DerivedProp,
  type EntityPart,
  type Expression,
  type FunctionDecl,
  type Invariant,
  isBoundedContext,
  isContainment,
  isCreate,
  isCriterion,
  isDecLit,
  isDerivedProp,
  isDestroy,
  isIntLit,
  isNamedType,
  isNameRef,
  isOperation,
  isProperty,
  isQueryHandler,
  isRetrieval,
  isStringLit,
  isUnaryExpr,
  type LValue,
  type Subdomain,
  type ValueObject,
} from "../generated/ast.js";
import {
  declaredRuleName,
  type RuleNode,
  ruleAction,
  ruleOwner,
  rulesBeside,
} from "../rule-names.js";
import {
  containmentType,
  type Env,
  makeEnv,
  paramType,
  resolveTypeRef,
  type Ty,
} from "../type-system.js";

// ---------------------------------------------------------------------------
// Env builders
// ---------------------------------------------------------------------------

export function envForAggregate(agg: Aggregate, fn?: FunctionDecl): Env {
  const bindings = new Map<string, { type: Ty; origin: AstNode }>();
  // Aggregate properties / derived / contains are in scope as bare
  // identifiers — same as if we accessed them via `this`.
  for (const m of agg.members) {
    if (isProperty(m))
      bindings.set(m.name, {
        type: resolveTypeRef(m.type),
        origin: m,
      });
    else if (isDerivedProp(m)) bindings.set(m.name, { type: resolveTypeRef(m.type), origin: m });
    else if (isContainment(m) && m.partType?.ref)
      bindings.set(m.name, { type: containmentType(m), origin: m });
  }
  if (fn) for (const p of fn.params) bindings.set(p.name, { type: paramType(p), origin: p });
  return makeEnv(undefined, bindings, { aggregate: agg });
}

export function envForPart(agg: Aggregate, part: EntityPart, fn?: FunctionDecl): Env {
  const bindings = new Map<string, { type: Ty; origin: AstNode }>();
  for (const m of part.members) {
    if (isProperty(m))
      bindings.set(m.name, {
        type: resolveTypeRef(m.type),
        origin: m,
      });
    else if (isDerivedProp(m)) bindings.set(m.name, { type: resolveTypeRef(m.type), origin: m });
    else if (isContainment(m) && m.partType?.ref)
      bindings.set(m.name, { type: containmentType(m), origin: m });
  }
  if (fn) for (const p of fn.params) bindings.set(p.name, { type: paramType(p), origin: p });
  return makeEnv(undefined, bindings, { aggregate: agg, part });
}

export function envForValueObject(vo: ValueObject): Env {
  const bindings = new Map<string, { type: Ty; origin: AstNode }>();
  for (const m of vo.members) {
    if (isProperty(m)) bindings.set(m.name, { type: resolveTypeRef(m.type), origin: m });
    else if (isDerivedProp(m)) bindings.set(m.name, { type: resolveTypeRef(m.type), origin: m });
  }
  return makeEnv(undefined, bindings, { valueObject: vo });
}

// ---------------------------------------------------------------------------
// Literal-promotion gates
// ---------------------------------------------------------------------------

/**
 * Literal-promotion gate.  A bare numeric literal (IntLit or DecLit)
 * may flow into a typed numeric / money target context — the
 * lowering layer elaborates the literal to the matching IR literal
 * kind so backends emit the right form (`new Decimal("373.34")` for
 * money, `5L` for large long literals in C#, `5m` for decimal
 * literals in C#).  Mirrors `lowerExprInContext` in
 * `lower-expr.ts`; the validator MUST stay in lockstep so the
 * strict gates (`isAssignable`, `comparable`, the pass's arithmetic) don't
 * reject what the lowering happily elaborates.
 *
 * The promotion is one-sided.  A typed VALUE (e.g. a `taxRate:
 * decimal` field used opposite money, or a `count: int` field used
 * opposite long) still rejects — the rule fires only on AST forms
 * that are bare numeric literals, not on typed expressions that
 * happen to resolve to a numeric type.  Keeps strict-mode
 * guarantees intact while letting ergonomic source forms typecheck.
 *
 * Promotions admitted:
 *   IntLit / DecLit → money   (the original #508 case)
 *   IntLit          → long    (C# `L` suffix — without elaboration,
 *                              long literals > Int32.MaxValue
 *                              silently overflow at .NET compile time)
 *   IntLit          → decimal (C# `m` suffix; IR type-honesty)
 * DecLit → long / int is intentionally NOT admitted — a fractional
 * literal in an integer context is almost certainly a typo and the
 * strict gate should surface it.
 */
export function canPromoteLiteralTo(
  expr: import("../generated/ast.js").Expression | undefined,
  target: Ty,
): boolean {
  if (!expr) return false;
  if (target.kind !== "primitive") return false;
  return canPromoteAstLitTo(expr, target.name);
}

/** A string literal that is a well-formed id, compared with an `X id`: the one
 *  text an id compares with. */
export function isIdLiteralFor(expr: Expression | undefined, target: Ty): boolean {
  return isStringLit(expr) && isIdText(expr.value) && isIdTy(target);
}

/** `X id` or `X id?`. */
export function isIdTy(t: Ty): boolean {
  return (t.kind === "optional" ? t.inner : t).kind === "id";
}

/** Inner gate used by both `canPromoteLiteralTo` (top-level checks)
 *  and `checkSingleBinaryOperands` (per-operand checks).  Takes a
 *  bare target name (not a wrapped `Ty`) so the caller doesn't
 *  have to box the type they already have in hand. */
function canPromoteAstLitTo(
  expr: import("../generated/ast.js").Expression | undefined,
  target: string,
): boolean {
  if (!expr) return false;
  if (isUnaryExpr(expr) && expr.op === "-") return canPromoteAstLitTo(expr.operand, target);
  if (target === "money") return isIntLit(expr) || isDecLit(expr);
  if (target === "long" || target === "decimal") return isIntLit(expr);
  return false;
}

/** Mirror of `lower-expr.ts`'s `literalPromotionAnchor`: when one
 *  side of a binary expression is typed as long / decimal / money,
 *  that type is the "anchor" a bare numeric literal on the other
 *  side promotes against.  int isn't an anchor — every IntLit
 *  already types as int.
 *
 *  `money` anchors only the operators money is CLOSED under — `+`, `-`
 *  and the comparisons.  Scaling (`*`, `/`) is money × SCALAR by
 *  definition (the typing pass's `arithmetic`: money × money and
 *  money ÷ money are both rejected), so promoting the scalar literal to
 *  money there manufactures the very `money × money` the type-system
 *  refuses — and the refusal then printed the hint that says the form is
 *  allowed.  `derived half: money = price / 2` is legal source; it must
 *  reach the pass's arithmetic as `money ÷ int`, not `money ÷ money`. */
export function literalPromotionAnchor(t: Ty, op: string): "long" | "decimal" | "money" | null {
  if (t.kind !== "primitive") return null;
  if (t.name === "money") return op === "*" || op === "/" ? null : "money";
  if (t.name === "long" || t.name === "decimal") return t.name;
  return null;
}

// ---------------------------------------------------------------------------
// Primitive-conversion admissibility table
// ---------------------------------------------------------------------------

/**
 * Allowed (source, target) primitive-conversion pairs.  Each pair is
 * infallible at runtime — no parse failures, no precision overflow.
 * Identity (source === target) is admitted separately by the caller
 * as a no-op.
 *
 * Pairs:
 *   string ← int | long | decimal | money | bool
 *   long   ← int                              (widening)
 *   decimal ← int | long                      (widening)
 *   decimal ← money                           (lossy projection)
 *   money  ← int | long | decimal             (widening)
 *
 * Notably absent:
 *   - string → anything else (parse-fallible; needs `T?`/throw design)
 *   - narrowing (long→int, decimal→long, money→{int,long})
 *   - datetime / guid / enum conversions (separate design — backend-
 *     specific format choices)
 */
export function isInfallibleConversion(source: string, target: string): boolean {
  if (target === "string") {
    return (
      source === "int" ||
      source === "long" ||
      source === "decimal" ||
      source === "money" ||
      source === "bool" ||
      // Both have ONE canonical text form, so the conversion is infallible and
      // backend-agnostic: a guid renders as its UUID text, a datetime as
      // ISO-8601.  Three backends already carried the `from === "datetime"`
      // arm (.NET's round-trip "O", java's `java.time` ISO `toString`,
      // python's `.isoformat()`) while this gate refused every call that
      // could reach them; TS and elixir gained the matching arm alongside
      // this change.  `json` / `File` stay refused — neither has a canonical
      // scalar form, which is the actual reason the old "any primitive"
      // wording was wrong.
      // A calendar `date` renders as its ISO-8601 `YYYY-MM-DD` text.
      source === "guid" ||
      source === "date" ||
      source === "datetime"
    );
  }
  if (target === "long") return source === "int";
  if (target === "decimal") {
    return source === "int" || source === "long" || source === "money";
  }
  if (target === "money") {
    return source === "int" || source === "long" || source === "decimal";
  }
  return false;
}

// ---------------------------------------------------------------------------
// LValue formatter
// ---------------------------------------------------------------------------

export function pathString(lv: LValue): string {
  // Keep the `this.` the user wrote — a diagnostic that quotes the path back
  // has to quote the spelling that produced it.
  return [...(lv.thisRef ? ["this"] : []), lv.head, ...lv.tail].join(".");
}

// ---------------------------------------------------------------------------
// Page / api helpers used by ui.ts
// ---------------------------------------------------------------------------

/** Find an Aggregate by name across the contexts of a Subdomain. */
export function findAggregateInModule(mod: Subdomain, name: string): Aggregate | undefined {
  for (const ctx of mod.contexts ?? []) {
    for (const am of ctx.members ?? []) {
      if (am.$type === "Aggregate" && am.name === name) return am;
    }
  }
  return undefined;
}

/** The reads a page may name on an aggregate's api handle: the two derived
 *  reads, the entity-history read where the aggregate serves it, and the paged
 *  reads a `queryHandler` over a criterion / retrieval of this aggregate runs.
 *
 *  DERIVED reads count.  This list runs at phase ④, over the AST, but the api
 *  surface it describes is finalised at phase ⑥, so a read the enrichment
 *  synthesizes is real even though nothing declares it.  `audited` is an AST
 *  flag, so history membership is derived from it here. */
export function listReadableApiOperations(agg: Aggregate): string[] {
  const ops = ["all", "byId"];
  if (aggregateServesHistory(agg)) ops.push(AUDIT_HISTORY_FIND);
  const ctx = agg.$container;
  if (isBoundedContext(ctx)) {
    const handlers = (ctx.members ?? []).filter(isQueryHandler);
    for (const [name, spelling] of pagedReadSpellings(agg)) {
      const run = handlers.some((h) =>
        [...AstUtils.streamAllContents(h)].some((n) => isNameRef(n) && n.name === name),
      );
      if (run) ops.push(spelling);
    }
  }
  return ops.sort();
}

/** `[criterion or retrieval name, the read name the enrichment synthesizes for
 *  a paged handler that runs it]` for every one over `agg`
 *  (`findAllBy<Criterion>` / `page<Retrieval>`, `ir/util/paged-run.ts`). */
function pagedReadSpellings(agg: Aggregate): [string, string][] {
  const ctx = agg.$container;
  if (!isBoundedContext(ctx)) return [];
  const out: [string, string][] = [];
  for (const m of ctx.members ?? []) {
    if (!isCriterion(m) && !isRetrieval(m)) continue;
    const base = m.target?.base;
    if (!base || !isNamedType(base) || base.target.$refText !== agg.name) continue;
    out.push([m.name, isCriterion(m) ? `findAllBy${m.name}` : `page${m.name}`]);
  }
  return out;
}

/** The operations an aggregate's api handle serves, as a refusal lists them: its
 *  reads, plus the writes the api actually exposes for it.  `create` and
 *  `delete` exist only where the aggregate declares the lifecycle member (by
 *  hand or through `has crud`; an event-sourced aggregate is created by any of
 *  its creates), and `update` is an ordinary public operation. */
export function listValidApiOperations(agg: Aggregate): string[] {
  const ops = new Set<string>(listReadableApiOperations(agg));
  // Which paged read a handler runs is the IR gate's question
  // (`loom.ui-read-unresolved`); here the spelling is only recognised.
  for (const [, spelling] of pagedReadSpellings(agg)) ops.add(spelling);
  const eventSourced = agg.persistedAs === "eventLog";
  for (const m of agg.members ?? []) {
    if (isCreate(m) && (eventSourced || !m.name)) ops.add("create");
    else if (isDestroy(m) && !m.name) ops.add("delete");
    // Public `operation`s are api routes (each gets a `use<Op><Agg>` hook), so a
    // UI body may call them off the handle, including as the awaited subject
    // of a variant-`match`.
    else if (isOperation(m) && !m.private) ops.add(m.name);
  }
  return [...ops].sort();
}

/** Map of PageProp $type names back to the source-side property
 *  name for diagnostics.  Used by `checkPage`'s duplicate-property
 *  message. */
export function pagePropDisplayName(typeName: string): string {
  switch (typeName) {
    case "RouteProp":
      return "route";
    case "TitleProp":
      return "title";
    case "RequiresProp":
      return "requires";
    case "BodyProp":
      return "body";
    case "PageMenuMeta":
      return "menu";
    case "DescriptionProp":
      return "description";
    case "OgImageProp":
      return "ogImage";
    case "CanonicalProp":
      return "canonical";
    default:
      return typeName;
  }
}

/** The rule-naming check every `invariant` / field `check` / `precondition`
 *  runs (`src/language/rule-names.ts`): `loom.rule-name-duplicate` — a declared
 *  name another rule of the same namespace declared first (an owner's invariants
 *  and checks share one, each aggregate action has its own: the name is the i18n
 *  key). */
export function checkRuleNaming(
  node: RuleNode,
  accept: import("langium").ValidationAcceptor,
): void {
  const declared = declaredRuleName(node);
  const owner = ruleOwner(node);
  if (declared === undefined || !owner) return;
  const action = ruleAction(node);
  const first = rulesBeside(node).find((r) => declaredRuleName(r) === declared);
  if (first !== undefined && first !== node) {
    // The name is on `checkName` for a field check, `name` otherwise.
    const at = (
      isProperty(node) ? { node, property: "checkName" } : { node, property: "name" }
    ) as {
      node: Invariant;
      property: "name";
    };
    accept(
      "error",
      diagMessage("loom.rule-name-duplicate", {
        name: declared,
        owner: action === undefined ? owner.name : `${owner.name}.${action}`,
      }),
      { ...at, code: "loom.rule-name-duplicate" },
    );
  }
}

// Used by derived-prop check on aggregates / value objects to test
// the lvalue path's final segment.
export type { DerivedProp };
