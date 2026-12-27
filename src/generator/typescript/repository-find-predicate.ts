// Repository predicate lowering — the `where`-clause oracle for the
// Hono/Drizzle backend.  Extracted from repository-find-builder.ts:
//
//   - lowerToDrizzle: IR `where` expression → Drizzle operator tree
//     (eq / ne / gt / … / and / or / not), or null for shapes Drizzle
//     can't represent in plain SQL (the validator rejects those).
//   - the read-restriction helpers (the `kind` scope and the filters of the
//     row-scope plan fact, `src/ir/plan/row-scope.ts`) that lower onto every
//     root read, plus the combinator that AND-s a
//     filter predicate into an existing read predicate.
//
// Pure leaf — the find method builders depend on these, never the reverse.

import { type ReadOrderTerm, readOrderFor } from "../../ir/enrich/read-scope.js";
import { streamTenancyFor } from "../../ir/enrich/stream-tenancy.js";
import { clientSortTieBreak, orderingCollatesByCodePoint } from "../../ir/plan/index.js";
import { isMoneyType } from "../../ir/plan/money-ops.js";
import {
  hasIgnoring,
  type ReadBypass,
  type ReadRestriction,
  type ReadScope,
  readDiscriminator,
  readFilterRestrictions,
  rowScopeRestrictions,
  rowScopeWriteGuard,
} from "../../ir/plan/row-scope.js";
import type {
  BoundedContextIR,
  CriterionIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  SortTermIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { nullComparison, orientComparison } from "../../ir/util/comparison-operands.js";
import { idColumnVsOperatingTenant, idColumnVsTenantColumn } from "../../ir/util/current-tenant.js";
import { tableOwnerName } from "../../ir/util/inheritance.js";
import { listMembership } from "../../ir/util/list-membership.js";
import { isParamTerm } from "../../ir/util/param-term.js";
import { principalMembership, principalTerm } from "../../ir/util/principal-term.js";
import { refCollectionFieldName } from "../../ir/util/ref-collection.js";
import { durationCtorOperand } from "../../ir/util/temporal.js";
import { guidFromStringSelfScope } from "../../ir/util/tenant-stance.js";
import { runtimeTableStore, servedPerContext } from "../../util/builtin-aggregates.js";
import { intrinsicFor, intrinsicKey, isQueryableBoolIntrinsic } from "../../util/intrinsics.js";
import { nestedKey } from "../../util/naming.js";
import { DURATION_UNIT_MS, type DurationUnit } from "../../util/temporal.js";
import { jsLongLiteral } from "../_expr/js-long.js";
import { pgRoundHalfEven } from "../_expr/pg-intrinsics.js";
import { renderPrincipalMembership, renderPrincipalTest } from "../_expr/principal-term.js";
import { refuseOutOfVocabulary } from "../_expr/target.js";
import { ref, spellMarkers } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { DOMAIN_NAMES, tsHeldTableConst, tsTableConst } from "../_symbols/plan.js";
import { joinColumnName, joinTableConstName } from "./emit.js";
import { columnTypeOf, filterListOperand, filterOperand, mayBeNull } from "./filter-operand.js";
import { barrel } from "./layout.js";
import { spelledForCaller, WORK_USER } from "./open-repository.js";
import { TS_INTRINSIC_RENDERERS } from "./render-expr.js";
import { renderModuleExpr } from "./render-module-expr.js";
import { associationsOf } from "./repository-associations-builder.js";
import { DB, T, TT } from "./ts-symbols.js";
import { tsNotFoundThrow } from "./wire-policy-ts.js";

const N = DOMAIN_NAMES.ts;

// SQL-side scalar-intrinsic snippets (src/util/intrinsics.ts) — how a
// `queryable` intrinsic applied to a COLUMN renders inside a Drizzle
// predicate.  The snippet receives the already-rendered column ref (and
// rendered value args) and yields a `sql\`…\`` wrapper Drizzle accepts in
// operator position; callers add `sql` to the import set.  Value-side
// intrinsic applications (a param receiver) render through the plain TS
// snippet table instead — the value side is host-language JS.  Exported
// for the intrinsic completeness test.
/** Half-even `round` as a drizzle `sql` tag over the rendered JS operands. */
function drizzleRoundHalfEven(recv: string, places: string | undefined): string {
  return `${T.sql}\`${pgRoundHalfEven(`\${${recv}}`, places === undefined ? undefined : `\${${places}}`)}\``;
}

export const DRIZZLE_INTRINSIC_SQL: Record<string, (recv: string, args: string[]) => string> = {
  "string.trim": (recv) => `${T.sql}\`trim(\${${recv}})\``,
  "string.toUpper": (recv) => `${T.sql}\`upper(\${${recv}})\``,
  "string.toLower": (recv) => `${T.sql}\`lower(\${${recv}})\``,
  // Prefix match (tenancy-authorization-final-surface decision 2).  Anchored
  // `strpos` rather than `LIKE ${arg} || '%'`: the argument is a VALUE, so a
  // `%`/`_` inside it must match literally, and an anchored position test needs
  // no ESCAPE discipline to guarantee that.  `strpos(col, '')` is 1 on
  // Postgres, matching every host language's `startsWith("")`.
  "string.startsWith": (recv, args) => `${T.sql}\`strpos(\${${recv}}, \${${args[0]}}) = 1\``,
  "string.contains": (recv, args) => `${T.sql}\`strpos(\${${recv}}, \${${args[0]}}) > 0\``,
  // Numerics (A3) — int/long map to integer/bigint columns, decimal/money
  // both to `numeric`, so the same Postgres function applies per op.
  // `round` is half-even (`pgRoundHalfEven`: Postgres's own `round(numeric)`
  // rounds a half away from zero); LEAST/GREATEST are the two-value forms.
  "int.abs": (recv) => `${T.sql}\`abs(\${${recv}})\``,
  "long.abs": (recv) => `${T.sql}\`abs(\${${recv}})\``,
  "decimal.abs": (recv) => `${T.sql}\`abs(\${${recv}})\``,
  "money.abs": (recv) => `${T.sql}\`abs(\${${recv}})\``,
  "int.min": (recv, args) => `${T.sql}\`least(\${${recv}}, \${${args[0]}})\``,
  "long.min": (recv, args) => `${T.sql}\`least(\${${recv}}, \${${args[0]}})\``,
  "decimal.min": (recv, args) => `${T.sql}\`least(\${${recv}}, \${${args[0]}})\``,
  "money.min": (recv, args) => `${T.sql}\`least(\${${recv}}, \${${args[0]}})\``,
  "int.max": (recv, args) => `${T.sql}\`greatest(\${${recv}}, \${${args[0]}})\``,
  "long.max": (recv, args) => `${T.sql}\`greatest(\${${recv}}, \${${args[0]}})\``,
  "decimal.max": (recv, args) => `${T.sql}\`greatest(\${${recv}}, \${${args[0]}})\``,
  "money.max": (recv, args) => `${T.sql}\`greatest(\${${recv}}, \${${args[0]}})\``,
  "decimal.round": (recv, args) => drizzleRoundHalfEven(recv, args[0]),
  "money.round": (recv, args) => drizzleRoundHalfEven(recv, args[0]),
  "decimal.floor": (recv) => `${T.sql}\`floor(\${${recv}})\``,
  "money.floor": (recv) => `${T.sql}\`floor(\${${recv}})\``,
  "decimal.ceil": (recv) => `${T.sql}\`ceil(\${${recv}})\``,
  "money.ceil": (recv) => `${T.sql}\`ceil(\${${recv}})\``,
  // ---- datetime — midnight-UTC bucket (the daily-series grouping key).
  // `timestamptz` columns are stored in UTC, so `date_trunc('day', …)` cuts
  // the day at the UTC boundary, matching the in-memory snippet.
  "datetime.startOfDay": (recv) => `${T.sql}\`date_trunc('day', \${${recv}})\``,
};

// IR expression → Drizzle expression
//
// Lowers the common subset of `where`-clause expressions to Drizzle
// operators (eq / ne / gt / gte / lt / lte / and / or / not), keyed
// off `schema.<table>.<column>` references.  Returns null when the
// expression contains shapes Drizzle can't represent in plain SQL
// (collection ops, lambdas, member access into parts, etc.).
//
// The caller does NOT fall back to a comment — it used to, which is why §18 of
// the gap survey lists a "drizzle predicate TODO fallback".  Re-verified on
// this tree (Wave C1 packet 1d-ii): there is no such fallback left anywhere
// under `src/platform/hono/**` or `src/generator/typescript/**`.  Every caller
// holding a DECLARED filter routes the null through
// `refuseOutOfVocabulary("drizzle-predicate", …)` (`_expr/target.ts`), which
// throws a `QueryEmissionRefusal` carrying `loom.query-emission-invalid` — so
// the condition is a coded refusal, not a silent comment.  This sentence was
// the last trace of the old behaviour.
// ---------------------------------------------------------------------------

/** A drizzle operator or aggregate function, as a symbol. */
export const drizzleOp = (name: string): string => ref(tsNamed("drizzle-orm", name));

const COMPARE_OP_TO_DRIZZLE: Record<string, string> = {
  "==": "eq",
  "!=": "ne",
  "<": "lt",
  "<=": "lte",
  ">": "gt",
  ">=": "gte",
};

/** Postgres `make_interval` named-argument spelling per duration unit
 *  (A5 temporal). */
const MAKE_INTERVAL_ARG: Record<DurationUnit, string> = {
  days: "days",
  hours: "hours",
  minutes: "mins",
};

/** Emitted source for "is this claim a well-formed UUID?" — the JS side of the
 *  malformed-tenant-claim guard (M-T3.7(c)).  Postgres accepts the canonical
 *  8-4-4-4-12 hex form for a `uuid` column, so that is exactly what this
 *  admits; anything else would make the driver's bind fail, and we route it to
 *  the always-false term instead.  Case-insensitive because Postgres normalises
 *  the input, so an upper-case claim is a VALID one.  Shared with the MikroORM
 *  persistence adapter, which ANDs the same filters into its own reads. */
export const GUID_CLAIM_RE_LITERAL =
  "/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i";

export interface DrizzleLowering {
  /** The TypeScript source for the whole expression. */
  expr: string;
  /** Operators referenced; caller adds them to the file's import line. */
  ops: Set<string>;
}

/** Declared `QueryEmissionMode` (§F2, Wave 2 packet 2.4): `"drizzle-predicate"`.
 *  Returns `null` (not a throw) for a shape it can't lower — the internal
 *  signal every caller with a DECLARED filter in hand must route through
 *  `refuseOutOfVocabulary("drizzle-predicate", …)` rather than treating as
 *  "no filter" (see the call sites in `repository-find-builder.ts` /
 *  `repository-find-predicate.ts`'s own `contextFilterPredicate`). */
/** The contexts of the deployable being emitted, by name: an `exists` in one
 *  of them may quantify an aggregate of another, because `exists-checks.ts`
 *  admits that only when every deployable hosting the enclosing context also
 *  hosts the other on the same storage.  The node emitter sets it once per
 *  deployable (`hostContexts`). */
let hosted: ReadonlyMap<string, EnrichedBoundedContextIR> = new Map();

/** Record the contexts the deployable being emitted hosts. */
export function hostContexts(contexts: readonly EnrichedBoundedContextIR[]): void {
  hosted = new Map(contexts.map((c) => [c.name, c] as const));
}

/** The other hosted contexts whose query-time projections may read an aggregate
 *  of context `home`. */
export function hostedContextsBeside(home: string): readonly EnrichedBoundedContextIR[] {
  return [...hosted.values()].filter((c) => c.name !== home);
}

/** The quantified aggregate of an `exists` in `ctx`, with the context that
 *  declares it: `ctx` itself, else a hosted context. */
function quantified(
  name: string,
  ctx: EnrichedBoundedContextIR,
): { agg: EnrichedAggregateIR; ctx: EnrichedBoundedContextIR } | undefined {
  const own = ctx.aggregates.find((a) => a.name === name);
  if (own) return { agg: own, ctx };
  for (const c of hosted.values()) {
    if (c.name === ctx.name) continue;
    const agg = c.aggregates.find((a) => a.name === name);
    if (agg) return { agg, ctx: c };
  }
  return undefined;
}

/** A parameter-only leaf as a JS condition.  A null test is loose (\`== null\`),
 *  so an absent argument and a null one read alike. */
export function renderParamTerm(e: ExprIR): string {
  const inner = e.kind === "paren" ? e.inner : e;
  if (inner.kind === "binary" && (inner.op === "==" || inner.op === "!=")) {
    const nullTest = nullComparison(inner.op, inner.left, inner.right);
    if (nullTest)
      return `${renderModuleExpr(nullTest.operand)} ${nullTest.negated ? "!=" : "=="} null`;
  }
  return renderModuleExpr(e);
}

export interface DrizzleLoweringOptions {
  /** How a `currentUser.<field>` reference renders.  Defaults to the bare
   *  `currentUser` parameter (the per-find `where` path threads it in). */
  principalAccessor?: string;
  /** The user the read scope of an `exists` compares with: that scope is inlined, so
   *  the caller of the enclosing read is named here.  Defaults to the ambient user, for
   *  code that has no `work` yet. */
  scopeUser?: string;
}

/** The aggregates of the hosted context that declares `name`, for an `exists`
 *  over another context's aggregate; `undefined` when no hosted context does. */
export function hostedAggregatesWith(name: string): readonly EnrichedAggregateIR[] | undefined {
  for (const c of hosted.values()) {
    if (c.aggregates.some((a) => a.name === name)) return c.aggregates;
  }
  return undefined;
}

/** {@link lowerToDrizzle} for a module whose imports are derived from use: each
 *  drizzle operator and the `schema` namespace is a symbol. */
export function lowerToDrizzleSymbols(
  expr: ExprIR,
  tableName: string,
  ctx: EnrichedBoundedContextIR,
  opts?: DrizzleLoweringOptions,
): DrizzleLowering | null {
  const principal = opts?.principalAccessor ?? "currentUser";
  const ops = new Set<string>();
  /** A drizzle operator, as a symbol. */
  const op = (name: string): string => {
    ops.add(name);
    return drizzleOp(name);
  };
  /** The table each in-scope `exists … as <row>` binding reads. */
  const rows = new Map<string, string>();
  // The match-everything filter (`criterion All of T = true`): a whole `where`
  // that is the literal `true` reads every row.  Only at the top — the IR
  // validator admits it nowhere else.
  const whole = expr.kind === "paren" ? expr.inner : expr;
  if (whole.kind === "literal" && whole.lit === "bool" && whole.value === "true") {
    ops.add("sql");
    return { expr: `${T.sql}\`true\``, ops };
  }
  const text = lowerExpr(expr);
  if (text === null) return null;
  return { expr: text, ops };

  /** The term no row satisfies: a column that is both NULL and not. */
  function noRow(col: string): string {
    return `${op("and")}(${op("isNull")}(${col}), ${op("isNotNull")}(${col}))`;
  }

  function lowerExpr(e: ExprIR): string | null {
    if (e.kind === "paren") return lowerExpr(e.inner);
    // Authorization/tenancy filter sentinels (M-T9.9) — a discriminated node so
    // a missing arm is a `tsc` error here, not a silent authorization bypass.
    if (e.kind === "authz-filter") {
      switch (e.filter.kind) {
        // DENY carve-out (authorization — deny-wins): the always-present `id`
        // column under `noRow`, which works on any table.
        case "deny": {
          const idCol = `${T.schema}.${tableName}.id`;
          return noRow(idCol);
        }
        default: {
          const _exhaustive: never = e.filter.kind;
          throw new Error(`unhandled authz-filter kind: ${String(_exhaustive)}`);
        }
      }
    }
    // Registry self-scope against a `string` tenancy claim (M-T3.7(c)).  The
    // claim is raw token text bound straight into a `uuid` column, so a
    // malformed one ("not-a-guid") makes Postgres reject the whole statement
    // (`invalid input syntax for type uuid`) → 500 on an ordinary bad token.
    // Branch in JS instead: a well-formed claim compares as before, anything
    // else falls back to the always-false term the `deny` arm uses, so the read
    // is the same EMPTY result a foreign-but-well-formed claim already gives.
    // Self-contained (a literal regex + standard Drizzle ops), so no repository
    // gains an import — the `deny` arm's reasoning.
    {
      const selfScope = guidFromStringSelfScope(e);
      if (selfScope) {
        const idCol = `${T.schema}.${tableName}.id`;
        const claim = `${principal}.${selfScope.claim}`;
        return (
          `(${GUID_CLAIM_RE_LITERAL}.test(${claim}) ? ${op("eq")}(${idCol}, ${claim}) ` +
          `: ${noRow(idCol)})`
        );
      }
    }
    // A leaf the parameters alone decide (`type == null`) is decided in JS and
    // enters the query as a constant.
    if (isParamTerm(e)) {
      const sql = op("sql");
      return `(${renderParamTerm(e)} ? ${sql}\`true\` : ${sql}\`false\`)`;
    }
    if (e.kind === "exists") return lowerExists(e);
    // A permission test (the registry rung's `when`) is decided in JS too.
    const held = principalMembership(e);
    if (held) {
      const test = renderPrincipalMembership(held, principal, renderValue);
      if (test === null) return null;
      ops.add("sql");
      return `(${test} ? sql\`true\` : sql\`false\`)`;
    }
    if (e.kind === "binary") {
      if (e.op === "&&" || e.op === "||") {
        const l = lowerExpr(e.left);
        const r = lowerExpr(e.right);
        if (l === null || r === null) return null;
        const fn = e.op === "&&" ? "and" : "or";
        return `${op(fn)}(${l}, ${r})`;
      }
      // An id column against the operating tenant compares as text (see
      // `idColumnVsOperatingTenant`).
      {
        const orgCmp = idColumnVsOperatingTenant(e);
        if (orgCmp) {
          const col = renderColumnRef(orgCmp.column);
          const org = renderValue(orgCmp.org);
          if (col === null || org === null) return null;
          ops.add("sql");
          return `${T.sql}\`\${${col}}::text ${orgCmp.negated ? "<>" : "="} \${${org}}\``;
        }
      }
      // An id column against a row's `tenantId` compares as text too (see
      // `idColumnVsTenantColumn`).
      {
        const tenantCmp = idColumnVsTenantColumn(e);
        if (tenantCmp) {
          const col = renderColumnRef(tenantCmp.column);
          const tenant = renderColumnRef(tenantCmp.tenant);
          if (col === null || tenant === null) return null;
          ops.add("sql");
          return `${T.sql}\`\${${col}}::text ${tenantCmp.negated ? "<>" : "="} \${${tenant}}\``;
        }
      }
      // A principal term (`currentUser.role == agent`) reads no column: its
      // truth is fixed for the request, so it is decided in JS against the
      // principal and enters the query as a constant `sql` TRUE / FALSE.
      {
        const pt = principalTerm(e);
        if (pt) {
          const test = renderPrincipalTest(pt, {
            claim: (field) => `${principal}.${field}`,
            value: (v) => renderValue(v),
            isNull: (x) => `${x} == null`,
            isNotNull: (x) => `${x} != null`,
            eq: (l, r) => `${l} === ${r}`,
            ne: (l, r) => `${l} !== ${r}`,
          });
          if (test === null) return null;
          ops.add("sql");
          return `(${test} ? ${T.sql}\`true\` : ${T.sql}\`false\`)`;
        }
      }
      const drizzleFn = COMPARE_OP_TO_DRIZZLE[e.op];
      if (!drizzleFn) return null;
      // `this.<optionalCol> == null` / `!= null` — SQL's IS [NOT] NULL, which
      // is a DIFFERENT operator from `=`/`<>`, not a value binding.  Drizzle
      // types `eq`/`ne` as `(column, column | value)` with no `null` in the
      // value union, so binding it emitted `ne(schema.x.y, null)` and the
      // generated project failed `tsc` with TS2769 (F-007).  Handled ahead of
      // the temporal/orientation arms below: a null literal is neither a
      // temporal fragment nor a bindable value, so both would mis-handle it.
      {
        const nullTest = nullComparison(e.op, e.left, e.right);
        if (nullTest) {
          const col = renderColumnRef(nullTest.operand);
          if (col === null) return null;
          const fn = nullTest.negated ? "isNotNull" : "isNull";
          return `${op(fn)}(${col})`;
        }
      }
      // A5 temporal — a `datetime ± duration` side is an sql`…` fragment
      // that composes on EITHER side of the comparison, against a column, a
      // bound value, or another fragment (`this.due + days(1) < q`,
      // `q + days(2) < this.due`, `this.a + days(1) == this.b`).  Handled
      // before the column/value split below, whose one-column-one-value
      // shape doesn't fit a fragment.
      {
        const lT = renderTemporalArith(e.left);
        const rT = renderTemporalArith(e.right);
        if (lT !== null || rT !== null) {
          const l = lT ?? renderColumnRef(e.left) ?? renderValue(e.left);
          const r = rT ?? renderColumnRef(e.right) ?? renderValue(e.right);
          if (l === null || r === null) return null;
          return `${op(drizzleFn)}(${l}, ${r})`;
        }
      }
      // Drizzle's operator vocabulary is `<fn>(<column>, <value>)` — there is
      // no left-hand value position — so a predicate written with the column
      // on the RIGHT (`where 100 < this.qty`) has to be commuted, and the
      // operator mirrored with it.  Both halves come from the shared
      // normalizer; keeping only the first half is how `100 < this.qty`
      // used to emit `lt(qty, 100)`, the exact opposite read.
      const oriented = orientComparison(
        e.op,
        e.left,
        e.right,
        (operand) => renderColumnRef(operand) !== null,
      );
      if (oriented === null) return null;
      const orientedFn = COMPARE_OP_TO_DRIZZLE[oriented.op];
      if (!orientedFn) return null;
      const colExpr = renderColumnRef(oriented.column);
      // Column vs column (`this.qty > this.cap`): Drizzle's comparison
      // operators take a column in the value position as readily as a bound
      // value, so the other side renders as its column reference.
      const valueExpr = renderValue(oriented.value) ?? renderColumnRef(oriented.value);
      if (colExpr === null || valueExpr === null) return null;
      // Text orders by code point, as a sort does; equality needs no collation.
      const collates = orderingCollatesByCodePoint(e);
      if (collates) ops.add("sql");
      const compared = collates ? `${T.sql}\`\${${colExpr}} collate "C"\`` : colExpr;
      // A NULLABLE value operand — `this.techId == currentUser.techId` with the
      // claim declared `Technician id?`, or an optional find param.  Drizzle
      // types the value slot `column | value` with no `null`, so binding it
      // straight failed the generated project's `tsc` (TS2769), and a
      // `col = NULL` would match nothing anyway.  Branch in JS on the runtime
      // value: null takes SQL's IS [NOT] NULL (Loom's `null == null` is true);
      // an ordering against null matches no row (the `deny` arm's always-false
      // term); otherwise the ordinary comparison, where TS has narrowed the
      // value to non-null.  Value renderings here are side-effect-free member
      // / identifier reads, so evaluating twice is safe.
      if (isNullableValue(oriented.value)) {
        let onNull: string;
        if (oriented.op === "==") {
          onNull = `${op("isNull")}(${colExpr})`;
        } else if (oriented.op === "!=") {
          onNull = `${op("isNotNull")}(${colExpr})`;
        } else {
          onNull = noRow(colExpr);
        }
        // TS narrows a member chain rooted at an identifier (`currentUser.x`)
        // but not one rooted at a CALL (`userOf(caller).x`), so the non-null branch asserts what the
        // ternary just tested.
        const narrowed = valueExpr.includes("(") ? `${valueExpr}!` : valueExpr;
        return `(${valueExpr} == null ? ${onNull} : ${op(orientedFn)}(${compared}, ${boundValue(oriented.value, narrowed, oriented.column, colExpr, true)}))`;
      }
      return `${op(orientedFn)}(${compared}, ${boundValue(oriented.value, valueExpr, oriented.column, colExpr)})`;
    }
    if (e.kind === "unary" && e.op === "!") {
      // A bare boolean column under `!` — `!this.isDeleted` — has no
      // comparison to lower, so normalise it to `not(eq(col, true))`.
      // (The same column standing alone in a boolean position is handled
      // by the bare-boolean fallback at the end of this function.)
      const col = booleanColumnRef(e.operand);
      if (col) {
        return `${op("not")}(${op("eq")}(${col}, true))`;
      }
      const inner = lowerExpr(e.operand);
      if (inner === null) return null;
      return `${op("not")}(${inner})`;
    }
    // `ids.contains(this.<col>)` — the column is one of a bound list
    // (`<col> in (…)`; drizzle spells an empty list `false`).
    const listed = listMembership(e);
    if (listed) {
      const col = renderColumnRef(listed.value);
      const type = columnTypeOf(listed.value);
      const list = renderValue(listed.list);
      if (col === null || list === null) return null;
      const values = type ? filterListOperand(type, list) : list;
      return `${op("inArray")}(${col}, ${values})`;
    }
    // `this.<refColl>.contains(x)` — membership over a reference
    // collection.  Lowers to a subquery over the field's join table:
    // the owner row is matched iff a (owner, target=x) pair exists.
    if (
      e.kind === "method-call" &&
      e.member === "contains" &&
      e.receiverType.kind === "array" &&
      e.receiverType.element.kind === "id" &&
      e.args.length === 1
    ) {
      const fieldName = refCollectionFieldName(e.receiver);
      const owner = ctx.aggregates.find((a) => tsHeldTableConst(a, ctx) === tableName);
      const assoc = owner
        ? associationsOf(owner).find((x) => x.fieldName === fieldName)
        : undefined;
      // A bound value, or a column of an enclosing `exists … as <row>`.
      const arg = renderValue(e.args[0]!) ?? renderColumnRef(e.args[0]!);
      if (!assoc || arg === null) return null;
      const joinConst = joinTableConstName(assoc);
      const ownerCol = joinColumnName(assoc.ownerFk);
      const targetCol = joinColumnName(assoc.targetFk);
      ops.add("sql");
      // A `sql` subquery, not `db.select(…)`: the predicate is also rendered
      // where no repository handle is in scope (a reified criterion function,
      // the `db/read-scopes` helpers).
      return `${op("inArray")}(${T.schema}.${tableName}.id, ${T.sql}\`(select \${${T.schema}.${joinConst}.${ownerCol}} from \${${T.schema}.${joinConst}} where \${${op("eq")}(${T.schema}.${joinConst}.${targetCol}, ${arg})})\`)`;
    }
    // A bool-returning queryable intrinsic standing alone in a boolean
    // position (`filter this.code.startsWith(p)`).  Its SQL snippet already
    // IS a complete predicate (`strpos(col, $p) = 1`), and Drizzle accepts a
    // `sql` tag wherever an operator goes, so the column-position renderer is
    // the whole answer — no comparison to synthesise, unlike the bare-boolean
    // column below.
    if (
      e.kind === "method-call" &&
      e.receiverType.kind === "primitive" &&
      isQueryableBoolIntrinsic(e.receiverType.name, e.member)
    ) {
      const frag = renderColumnRef(e);
      if (frag !== null) return frag;
    }
    // Bare boolean column standing alone in a boolean position
    // (`filter this.isActive`) — lower to `eq(col, true)`.
    const boolCol = booleanColumnRef(e);
    if (boolCol) {
      return `${op("eq")}(${boolCol}, true)`;
    }
    return null;
  }

  /** `exists <Agg> as s where p` — a correlated `EXISTS (SELECT 1 FROM <agg's
   *  table> WHERE p AND <agg's read scope>)`.  The subquery is a `sql` tag, not
   *  a query builder, so it needs no `db` handle and renders the same in a
   *  repository method and in the pooled `db/read-scopes` helpers.  Drizzle
   *  qualifies every column with its table, so `s.<col>` (the quantified
   *  table) and `this.<col>` (the filtered row's) stay distinct inside it.  The
   *  quantified aggregate's own read scope is inlined, never dropped: an
   *  `exists` sees only rows its caller could read. */
  function lowerExists(e: Extract<ExprIR, { kind: "exists" }>): string | null {
    const found = quantified(e.aggregate, ctx);
    if (!found) return null;
    const { agg: inner, ctx: innerCtx } = found;
    const innerTable = repoTableName(inner, innerCtx);
    const shadowed = rows.get(e.binding);
    rows.set(e.binding, innerTable);
    const pred = lowerExpr(e.where);
    if (shadowed === undefined) rows.delete(e.binding);
    else rows.set(e.binding, shadowed);
    if (pred === null) return null;
    const scope = scopeConjuncts(inner, innerCtx, opts?.scopeUser ?? `${T.requireCurrentUser}()`);
    const dropped = new Set(e.ignoring ?? []);
    const filters = scope.filters.filter(
      (f) => f.capability === undefined || !dropped.has(f.capability),
    );
    const terms = [pred, ...(scope.kind ? [scope.kind] : []), ...filters.map((f) => f.expr)];
    ops.add("sql");
    const where = terms.length === 1 ? pred : `${op("and")}(${terms.join(", ")})`;
    return `${T.sql}\`exists (select 1 from \${${T.schema}.${innerTable}} where \${${where}})\``;
  }

  /** A `this.<field>` (or bare `this-prop` ref) whose type is the
   *  primitive `bool`, rendered as its schema column — else null.  Lets
   *  the lowerer treat a bare boolean column as `eq(col, true)` in a
   *  boolean position (`filter this.isActive` / `filter !this.isDeleted`).
   *  Non-boolean columns return null so a bare non-bool column in a
   *  boolean slot stays a (correctly rejected) non-queryable shape. */
  function booleanColumnRef(e: ExprIR): string | null {
    if (e.kind === "paren") return booleanColumnRef(e.inner);
    const isBool = (t: TypeIR | undefined): boolean => t?.kind === "primitive" && t.name === "bool";
    // `this.<field>` AND `this.<vo>.<sub>` — both are columns (the schema
    // flattens a value object to `<field>_<subField>`), so both can stand
    // alone in a boolean position.  `renderColumnRef` owns the spelling of
    // each; this only adds the bool TYPE requirement, so a bare non-bool
    // column in a boolean slot stays the (correctly rejected) shape it was.
    if (e.kind === "member" && isBool(e.memberType)) return renderColumnRef(e);
    if (e.kind === "ref" && e.refKind === "this-prop" && isBool(e.type)) {
      return `${T.schema}.${tableName}.${e.name}`;
    }
    return null;
  }

  /** A5 temporal — `datetime ± days/hours/minutes(n)` renders as SQL
   *  interval arithmetic: `sql\`\${side} ± make_interval(days => \${n})\``.
   *  Works for BOTH sides of a comparison: a column interpolates into the
   *  tag, a param / `new Date()` value binds as a parameter, and the
   *  amount likewise binds (param / literal) or interpolates (column).
   *  Only the DIRECT constructor operand form lowers (paren-transparent) —
   *  mirroring exactly what `firstNonQueryableNode` admits (the parity
   *  test pins the agreement).  Loom `datetime - datetime` in
   *  where-position is NOT lowered — the gate rejects it, so no arm is
   *  needed here. */
  function renderTemporalArith(e: ExprIR): string | null {
    if (e.kind === "paren") return renderTemporalArith(e.inner);
    if (e.kind !== "binary" || (e.op !== "+" && e.op !== "-")) return null;
    const rightDur = durationCtorOperand(e.right);
    const leftDur = e.op === "+" ? durationCtorOperand(e.left) : null;
    const dur = rightDur ?? leftDur;
    const other = rightDur ? e.left : leftDur ? e.right : null;
    if (!dur || !other || durationCtorOperand(other)) return null;
    const column = renderColumnRef(other);
    const side = column ?? renderValue(other);
    const amount = renderValue(dur.amount) ?? renderColumnRef(dur.amount);
    if (side === null || amount === null) return null;
    ops.add("sql");
    // A BOUND datetime on the value side needs its type spelled out: the
    // driver sends it as an untyped `$n`, and Postgres cannot resolve
    // `unknown + interval` (`could not determine data type of parameter`),
    // so the whole query fails at runtime.  A column side is already typed
    // by the table, and a nested interval fragment must NOT be cast — the
    // suffix would bind to `make_interval(...)`, not to the sum.
    const sideSql = column !== null ? `\${${side}}` : `\${${side}}::timestamptz`;
    return `${T.sql}\`${sideSql} ${e.op} make_interval(${MAKE_INTERVAL_ARG[dur.unit]} => \${${amount}})\``;
  }

  function renderColumnRef(e: ExprIR): string | null {
    if (e.kind === "paren") return renderColumnRef(e.inner);
    // A5 temporal — column-side `this.due + days(n)` wraps in the SQL
    // interval fragment (Drizzle accepts a `sql` tag in operator position).
    if (e.kind === "binary") return renderTemporalArith(e);
    // Queryable scalar intrinsic over a column — `this.name.trim()` —
    // wraps the column ref in its SQL snippet (`sql\`trim(col)\``).
    if (e.kind === "method-call" && e.receiverType.kind === "primitive") {
      const sig = intrinsicFor(e.receiverType.name, e.member);
      const sqlSnippet = DRIZZLE_INTRINSIC_SQL[intrinsicKey(e.receiverType.name, e.member)];
      if (sig?.queryable && sqlSnippet) {
        const col = renderColumnRef(e.receiver);
        // An intrinsic ARG may itself be a column (`this.a.min(this.b)` →
        // `least(a, b)`) — values bind as params, columns interpolate, so
        // both render fine inside the sql tag.
        const args = e.args.map((a) => renderValue(a) ?? renderColumnRef(a));
        if (col === null || args.some((a) => a === null)) return null;
        ops.add("sql");
        return sqlSnippet(col, args as string[]);
      }
      return null;
    }
    // `this.field` — direct column access.  In the IR this is a
    // `member` over the `this` literal.
    if (e.kind === "member" && e.receiver.kind === "this") {
      return `${T.schema}.${tableName}.${e.member}`;
    }
    // `s.field` / `s.vo.sub` on an `exists … as s` row — a column of the
    // quantified aggregate's table.
    if (e.kind === "member" && e.receiver.kind === "ref" && e.receiver.refKind === "row") {
      const t = rows.get(e.receiver.name);
      return t ? `${T.schema}.${t}.${e.member}` : null;
    }
    if (
      e.kind === "member" &&
      e.receiver.kind === "member" &&
      e.receiver.receiver.kind === "ref" &&
      e.receiver.receiver.refKind === "row"
    ) {
      const t = rows.get(e.receiver.receiver.name);
      return t ? `${T.schema}.${t}.${nestedKey(e.receiver.member, e.member)}` : null;
    }
    // `this.field.subField` (value-object member access).  Schema
    // flattens VO fields into `<field><SubField>` keys.
    if (
      e.kind === "member" &&
      e.receiver.kind === "member" &&
      e.receiver.receiver.kind === "this"
    ) {
      return `${T.schema}.${tableName}.${nestedKey(e.receiver.member, e.member)}`;
    }
    // Bare-identifier reference to a `this` property (the validator
    // resolves these to `this-prop`).
    if (e.kind === "ref" && e.refKind === "this-prop") {
      return `${T.schema}.${tableName}.${e.name}`;
    }
    return null;
  }

  /** Whether a value operand's static type admits null — a `currentUser.<x>`
   *  claim declared `T?`, or a param / let typed `T?`. */
  function isNullableValue(e: ExprIR): boolean {
    if (e.kind === "paren") return isNullableValue(e.inner);
    if (e.kind === "member") return e.memberType.kind === "optional";
    if (e.kind === "ref") return e.type?.kind === "optional";
    return false;
  }

  /** A value bound against a column, in the column's JS type
   *  (`filter-operand.ts`).  A literal is already spelled for its column, a
   *  `money` one quoted and a `decimal` one quoted here.  Against an `sql`
   *  fragment (a column under an intrinsic, `round(price, 2)`) drizzle takes
   *  any value, so it binds as rendered. */
  function boundValue(
    e: ExprIR,
    rendered: string,
    column: ExprIR,
    colExpr: string,
    /** The caller has already taken the null case (`isNull(col)`). */
    present = false,
  ): string {
    if (colExpr.startsWith(T.sql)) return rendered;
    if (e.kind === "paren") return boundValue(e.inner, rendered, column, colExpr, present);
    if (e.kind === "literal") {
      return e.lit === "decimal" && rendered === e.value ? JSON.stringify(e.value) : rendered;
    }
    const type = columnTypeOf(column);
    if (!type || renderColumnRef(e) !== null) return rendered;
    return filterOperand(type, rendered, !present && mayBeNull(e));
  }

  function renderValue(e: ExprIR): string | null {
    if (e.kind === "paren") return renderValue(e.inner);
    // A5 temporal — value-side `q + days(n)` / `now() - hours(n)` lowers
    // through the same SQL interval fragment as the column side (the
    // datetime value binds as a parameter inside the tag).
    if (e.kind === "binary") return renderTemporalArith(e);
    if (e.kind === "literal") {
      switch (e.lit) {
        case "string":
          return JSON.stringify(e.value);
        case "int":
        case "decimal":
          return e.value;
        case "long":
          return jsLongLiteral(e.value);
        case "money":
          // Drizzle's `numeric()` column accepts a string parameter
          // without precision loss — pass the literal's source value
          // directly, quoted.
          return JSON.stringify(e.value);
        case "bool":
          return e.value;
        case "now":
          // Server-side clock read at query time — binds as a Date
          // parameter (consistent with `renderLiteral`'s `new Date()`).
          return "new Date()";
        case "null":
          return "null";
        default:
          return null;
      }
    }
    // A5 — a standalone duration constructor is plain milliseconds on the
    // value side, mirroring the TS runtime representation.
    if (e.kind === "duration") {
      const amt = renderValue(e.amount);
      return amt === null ? null : `((${amt}) * ${DURATION_UNIT_MS[e.unit]})`;
    }
    if (e.kind === "ref") {
      // Param / let / lambda: bare identifier.  Drizzle's `eq<T>` infers
      // `T` from the column on the left side; branded id types are
      // structurally assignable to the column's plain string/number
      // type, so a bare reference type-checks cleanly.  An older
      // version cast `${e.name} as never` defensively — that hid a
      // class of type errors (a where-clause referencing a renamed
      // column or a parameter with the wrong type compiled silently),
      // so the cast is gone.
      if (e.refKind === "param" || e.refKind === "let" || e.refKind === "lambda") {
        // Escaped like the binding it names (`class` → `class_`).
        return N.binding(e.name);
      }
      // Enum value: render as the literal string.  EF / Drizzle store
      // enums as text columns matching `OrderStatus.Draft` → "Draft".
      if (e.refKind === "enum-value") {
        return JSON.stringify(e.name);
      }
    }
    // `currentUser.<field>` — row-level filter.  The repo
    // method receives a `currentUser: User` parameter; the renderer
    // emits a plain JS member access against it.  Drizzle infers
    // the column-side branded type and the User field's plain type
    // is structurally assignable.
    if (e.kind === "member" && e.receiver.kind === "ref" && e.receiver.refKind === "current-user") {
      return `${principal}.${e.member}`;
    }
    // Queryable scalar intrinsic over a VALUE (a param/let receiver —
    // `q.trim()`): the value side of a Drizzle comparison is plain JS,
    // so render through the TS in-memory snippet table.  If an ARG is
    // itself a column (`q.min(this.cap)`), plain JS can't express it —
    // fall over to the SQL snippet instead (the param receiver binds as
    // a parameter inside the sql tag, the column interpolates).
    if (e.kind === "method-call" && e.receiverType.kind === "primitive") {
      const sig = intrinsicFor(e.receiverType.name, e.member);
      const key = intrinsicKey(e.receiverType.name, e.member);
      const tsSnippet = TS_INTRINSIC_RENDERERS[key];
      const sqlSnippet = DRIZZLE_INTRINSIC_SQL[key];
      if (sig?.queryable && tsSnippet) {
        const recv = renderValue(e.receiver);
        if (recv === null) return null;
        const plainArgs = e.args.map((a) => renderValue(a));
        if (plainArgs.every((a) => a !== null)) {
          return tsSnippet(recv, plainArgs as string[]);
        }
        if (sqlSnippet) {
          const mixedArgs = e.args.map((a) => renderValue(a) ?? renderColumnRef(a));
          if (mixedArgs.some((a) => a === null)) return null;
          ops.add("sql");
          return sqlSnippet(recv, mixedArgs as string[]);
        }
        return null;
      }
    }
    void ctx;
    return null;
  }
}

/** An expression as a drizzle predicate in plain text, for a module that keeps
 *  its own import lines.  Null for a shape drizzle cannot express. */
export function lowerToDrizzle(
  expr: ExprIR,
  tableName: string,
  ctx: EnrichedBoundedContextIR,
  opts?: DrizzleLoweringOptions,
): DrizzleLowering | null {
  const lowered = lowerToDrizzleSymbols(expr, tableName, ctx, opts);
  if (!lowered) return null;
  return { ...lowered, expr: spelledForCaller(lowered.expr) };
}

// ---------------------------------------------------------------------------
// Read restrictions — the row-scope plan fact, per restriction
// (`rowScopeRestrictions`, `src/ir/plan/row-scope.ts`).
//
// EF Core installs these once via `HasQueryFilter` and applies them to
// every query automatically.  Drizzle has no global query filter, so the
// generated repository must AND each predicate into every root-table read
// site (findById / findManyByIds / find*).
//
// PRINCIPAL-REFERENCING filters (tenancy: `currentUser.tenantId`) are
// APPLIED, not rejected: `contextFilterPredicate` below lowers them with
// a `principalAccessor`, the user of the repository's caller, so the read needs no
// `currentUser` parameter (DEBT-01).  The only thing such a filter cannot do is REIFY
// into a module-level `<name>Criterion(...)` fn — that fn has no
// `currentUser` in scope — so it always inlines.
// ---------------------------------------------------------------------------

/** A read's `ignoring` stance (`ignoring <Cap>` / `ignoring *`), as carried on
 *  `FindIR` / the repo-run stmt / a projection query.  The row-scope plan fact
 *  (`rowScopeRestrictions`) decides which restrictions it drops. */
export type FilterBypass = ReadBypass;

/** The row-scope restrictions of one read of `agg` — the single source every drizzle
 *  read site takes its `kind` scope and its filters from. */
function drizzleReadScope(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  bypass?: FilterBypass,
): ReadScope {
  return rowScopeRestrictions(agg, ctx.aggregates, { ignoring: bypass, split: true });
}

/** The predicate-carrying restrictions of one read of `agg` (the `kind` scope
 *  excluded), with the read's `ignoring` clause applied, each paired with its
 *  `criterionRef`.  A principal restriction (`currentUser.tenantId`) is
 *  included. */
export function allContextFilterEntries(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  bypass?: FilterBypass,
  applies: (r: ReadRestriction) => boolean = () => true,
): { predicate: ExprIR; criterionRef?: { name: string; args: ExprIR[] } }[] {
  return readFilterRestrictions(drizzleReadScope(agg, ctx, bypass))
    .filter(applies)
    .map((r) => ({ predicate: r.predicate, criterionRef: r.criterionRef }));
}

/** The WRITE scope of `agg` as a call of its generated scope helper
 *  (`<agg>Scope({ write: true })`): the TPH `kind` scope of its shared table
 *  alone — a write is scoped by the type mapping, not by a read restriction —
 *  or null when `agg` writes a table of its own. */
export function drizzleKindPredicate(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
): string | null {
  return drizzleScopeCall(agg, ctx, { write: true });
}

// ---------------------------------------------------------------------------
// The generated scope helper.
//
// Drizzle has no global query filter and no discriminator mapping, so every
// statement over an aggregate's rows would have to spell its `kind` scope and
// its capability / tenancy / deny predicates by hand — the same predicate at
// ~8 sites per repository.  Instead each aggregate gets ONE generated function
// (`db/read-scopes.ts`, rendered by `read-scopes-builder.ts` from the read-scope
// fact), and every read and write site calls it:
//
//   forkliftScope()                          // a read
//   forkliftScope({ ignoring: "*" })         // a read with `ignoring *`
//   forkliftScope({ ignoring: ["softDeletable"] })
//   forkliftScope({ write: true })           // a write: the `kind` scope only
//
// This file is the only place that decides WHICH call a site makes.
// ---------------------------------------------------------------------------

/** Where the generated scope helpers live, relative to `db/repositories/`. */
const READ_SCOPES_MODULE = barrel("read-scopes");

/** The generated scope helper's name: `<agg>Scope`. */
export function drizzleScopeFnName(agg: { name: string }): string {
  return `${N.stem(agg.name)}Scope`;
}

/** The user a scope helper's body compares with (`read-scopes-builder.ts`). */
export const SCOPE_USER = "whose(use)";

/** How a site uses the scope helper. */
export interface DrizzleScopeUse {
  /** The read's `ignoring` clause. */
  ignoring?: FilterBypass;
  /** A write site: the `kind` scope alone, whatever restrictions a read applies. */
  write?: boolean;
  /** Whose rows, as an expression: the caller of a repository's `work`.  Without one
   *  the scope asks the ambient frame, for code that has no `work` yet. */
  by?: string;
}

/** The call of `agg`'s scope helper for one site, or null when nothing applies
 *  there (no `kind` scope, and every filter dropped by the site's `ignoring`).
 *  Whether a helper EXISTS is decided by {@link aggregateHasReadScope}. */
export function drizzleScopeCall(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  use: DrizzleScopeUse = {},
): string | null {
  const scope = drizzleReadScope(agg, ctx, use.write ? undefined : use.ignoring);
  const applies =
    isRuntimeTableBuiltin(agg) ||
    (use.write
      ? readDiscriminator(scope) !== undefined
      : scope.restrictions.length > 0 || scope.subtypeRestrictions.length > 0);
  if (!applies) return null;
  const fn = drizzleScopeFnName(agg);
  if (use.write) return `${fn}({ write: true })`;
  const asksCaller = [
    ...scope.restrictions.map((r) => r.predicate),
    ...scope.subtypeRestrictions.map((g) => g.restriction.predicate),
  ].some((e) => e !== undefined && exprUsesCurrentUser(e));
  const args = [
    ...(hasIgnoring(use.ignoring) ? [`ignoring: ${ignoringArg(use.ignoring)}`] : []),
    ...(use.by !== undefined && asksCaller ? [`by: ${use.by}`] : []),
  ];
  return args.length > 0 ? `${fn}({ ${args.join(", ")} })` : `${fn}()`;
}

/** {@link drizzleScopeCall} with the helper as a symbol, for a module whose
 *  imports are derived from use. */
export function drizzleScopeCallSymbol(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  use: DrizzleScopeUse = {},
): string | null {
  const fn = drizzleScopeFnName(agg);
  const call = drizzleScopeCall(agg, ctx, use);
  return call && ref(tsNamed(READ_SCOPES_MODULE, fn)) + call.slice(fn.length);
}

/** The import of `agg`'s scope helper into a repository file, derived from the
 *  rendered body (`bodyScan`: string contents blanked): present exactly when the
 *  body calls it, so an import and its use cannot drift. */
export function scopeImportLine(
  aggs: { name: string } | readonly { name: string }[],
  bodyScan: string,
): string | false {
  const list = Array.isArray(aggs) ? aggs : [aggs as { name: string }];
  const fns = [...new Set(list.map(drizzleScopeFnName))].filter((fn) =>
    new RegExp(`\\b${fn}\\(`).test(bodyScan),
  );
  const line = `import { ${fns.join(", ")} } from "${READ_SCOPES_MODULE}";`;
  return fns.length > 0 ? line : false;
}

/** True when `agg` has a scope helper: some restriction applies to a plain read of it. */
export function aggregateHasReadScope(agg: EnrichedAggregateIR, ctx: BoundedContextIR): boolean {
  if (isRuntimeTableBuiltin(agg)) return true;
  const scope = drizzleReadScope(agg, ctx);
  return scope.restrictions.length > 0 || scope.subtypeRestrictions.length > 0;
}

/** One lowered conjunct of a scope helper. */
export interface DrizzleScopeConjunct {
  expr: string;
  /** The capability that contributed it — the target of an `ignoring <Cap>`. */
  capability?: string;
}

/** Every conjunct of one aggregate's read scope. */
export interface DrizzleScopeConjuncts {
  kind: string | null;
  filters: DrizzleScopeConjunct[];
  guarded: DrizzleScopeConjunct[];
}

/** The lowered conjuncts of `agg`'s read scope, for the helper's body, bypass not
 *  applied:
 *
 *   - `kind`: the TPH discriminator scope (`kind = '<Concrete>'`), if any;
 *   - `filters`: every filter the read applies;
 *   - `guarded`: for a TPH ROOT, each concrete's own restrictions hosted on the
 *     root and guarded by that concrete's discriminator,
 *     `or(not(kind = '<d>'), <pred>)`, so they constrain that concrete's rows only.
 *
 *  Predicates are inlined (never reified into a `<name>Criterion(...)` call —
 *  those fns live in repository files) and render a principal reference against
 *  the caller the helper is given (`SCOPE_USER`). */
export function drizzleScopeConjuncts(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): DrizzleScopeConjuncts {
  const { kind, filters, guarded } = scopeConjuncts(agg, ctx);
  const spelled = (c: DrizzleScopeConjunct): DrizzleScopeConjunct => ({
    ...c,
    expr: spellMarkers(c.expr),
  });
  return {
    kind: kind === null ? null : spellMarkers(kind),
    filters: filters.map(spelled),
    guarded: guarded.map(spelled),
  };
}

/** The same conjuncts, each imported name a symbol. */
function scopeConjuncts(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  user = SCOPE_USER,
): DrizzleScopeConjuncts {
  const tableName = repoTableName(agg, ctx);
  const scope = drizzleReadScope(agg, ctx);
  const kind = readDiscriminator(scope);
  const runtimeStore = agg.builtin ? runtimeTableStore(agg.name) : undefined;
  const lower = (predicate: ExprIR, on: string): string =>
    (
      lowerToDrizzleSymbols(predicate, tableName, ctx, {
        principalAccessor: user,
        scopeUser: user,
      }) ??
      // Dropping this would ship unfiltered reads — a hard stop, not a fallback.
      refuseOutOfVocabulary("drizzle-predicate", `read restriction on '${on}'`)
    ).expr;
  const cap = (capability: string | undefined): { capability?: string } =>
    capability !== undefined ? { capability } : {};
  return {
    kind: runtimeStore
      ? builtinRowsScope(runtimeStore, ctx, tableName)
      : kind
        ? drizzleDiscriminatorEq(tableName, kind)
        : null,
    filters: readFilterRestrictions(scope).map((r) => ({
      expr: lower(r.predicate, agg.name),
      ...cap(r.capability),
    })),
    guarded: scope.subtypeRestrictions.map((g) => ({
      expr: `${drizzleOp("or")}(${drizzleOp("not")}(${drizzleDiscriminatorEq(tableName, g.discriminator)}), ${lower(g.restriction.predicate!, g.restriction.declaredOn)})`,
      ...cap(g.restriction.capability),
    })),
  };
}

/** True for a built-in whose rows are a view over a runtime table; a built-in
 *  with a table of its own reads and writes as an authored aggregate does. */
function isRuntimeTableBuiltin(agg: { name: string; builtin?: true }): boolean {
  return !!agg.builtin && runtimeTableStore(agg.name) !== undefined;
}

/** A built-in's rows within the runtime table it reads: the rows its
 *  descriptor marks present, of an event `ctx` declares — the scope every read
 *  and every write of it takes, as a TPH concrete's `kind` scope is. */
function builtinRowsScope(
  b: NonNullable<ReturnType<typeof runtimeTableStore>>,
  ctx: BoundedContextIR,
  tableName: string,
): string {
  const events = JSON.stringify(ctx.events.map((e) => e.name));
  return `${T.and}(${drizzleOp("isNotNull")}(${T.schema}.${tableName}.${b.presentWhen}), ${drizzleOp("inArray")}(${T.schema}.${tableName}.${b.eventField}, ${events}))`;
}

// ---------------------------------------------------------------------------
// The stream scope of a tenant-scoped event stream (`stream-tenancy.ts`).
//
// A `tenantOwned` event-sourced aggregate has no table of its own: its stream
// is the `stream_type = '<Agg>'` subset of the context's event log, and its
// tenant is metadata on every stored event.  Its tenancy restrictions lower
// over the log's metadata columns — they carry the aggregate's `tenantOwned`
// field names, so the predicate is the one a `tenantOwned` table applies — into
// a second generated helper, `<agg>StreamScope(...)`, beside the read scopes.
// ---------------------------------------------------------------------------

/** The generated stream-scope helper's name: `<agg>StreamScope`. */
export function drizzleStreamScopeFnName(agg: { name: string }): string {
  return `${N.stem(agg.name)}StreamScope`;
}

/** The drizzle table constant of `ctx`'s event log. */
function drizzleEventLogTable(ctx: { name: string }): string {
  return `${N.stem(ctx.name)}Events`;
}

/** True when `agg` has a stream-scope helper: a tenant-scoped stream with at
 *  least one tenancy restriction. */
export function aggregateHasStreamScope(agg: EnrichedAggregateIR, ctx: BoundedContextIR): boolean {
  return (streamTenancyFor(agg, ctx.aggregates, { split: true })?.restrictions.length ?? 0) > 0;
}

/** The call of `agg`'s stream-scope helper for one read, or `"undefined"` when
 *  the read's `ignoring` drops every restriction (or there is none). */
export function drizzleStreamScopeCall(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  ignoring?: FilterBypass,
  by?: string,
): string {
  if (!aggregateHasStreamScope(agg, ctx)) return "undefined";
  const kept = streamTenancyFor(agg, ctx.aggregates, { ignoring, split: true })?.restrictions ?? [];
  if (kept.length === 0) return "undefined";
  const fn = drizzleStreamScopeRef(agg);
  const args = [
    ...(hasIgnoring(ignoring) ? [`ignoring: ${ignoringArg(ignoring)}`] : []),
    ...(by !== undefined ? [`by: ${by}`] : []),
  ];
  return args.length > 0 ? `${fn}({ ${args.join(", ")} })` : `${fn}()`;
}

/** The `ignoring` argument a scope helper takes: `"*"`, or the capability list. */
function ignoringArg(b: FilterBypass | undefined): string {
  const caps = b?.bypassCaps ?? [];
  return b?.bypassAll ? '"*"' : JSON.stringify([...new Set(caps)]);
}

/** A reference to `agg`'s stream-scope helper from its repository: the marker
 *  derives the import of the generated `db/read-scopes` module. */
export function drizzleStreamScopeRef(agg: { name: string }): string {
  return ref(tsNamed(barrel("read-scopes"), drizzleStreamScopeFnName(agg)));
}

/** The lowered conjuncts of `agg`'s stream scope, bypass not applied. */
export function drizzleStreamScopeConjuncts(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): DrizzleScopeConjunct[] {
  const table = drizzleEventLogTable(ctx);
  return (streamTenancyFor(agg, ctx.aggregates, { split: true })?.restrictions ?? []).map((r) => ({
    expr: (
      lowerToDrizzle(r.predicate!, table, ctx, {
        principalAccessor: SCOPE_USER,
        scopeUser: SCOPE_USER,
      }) ??
      // Dropping this would ship an unscoped stream — a hard stop, not a fallback.
      refuseOutOfVocabulary("drizzle-predicate", `stream tenancy of '${agg.name}'`)
    ).expr,
    ...(r.capability !== undefined ? { capability: r.capability } : {}),
  }));
}

/** The one drizzle spelling of a TPH discriminator scope: `kind = '<value>'`
 *  over the shared table. */
export function drizzleDiscriminatorEq(tableName: string, kind: string): string {
  return `${T.eq}(${T.schema}.${tableName}.kind, ${JSON.stringify(kind)})`;
}

/** True when any restriction a read of `agg` applies reads the principal
 *  (`currentUser.<claim>`), so the repository must bind its
 *  caller's user. */
export function readScopeUsesPrincipal(agg: EnrichedAggregateIR, ctx: BoundedContextIR): boolean {
  return allContextFilterEntries(agg, ctx).some((e) => exprUsesCurrentUser(e.predicate));
}

/** The ORDER BY arguments a drizzle read takes (`asc(schema.t.id)`), from the
 *  read-scope order: the declared terms with an `id` tie-break, or `id` alone
 *  when the read declares none. */
export function drizzleOrderBy(
  tableName: string,
  declared?: readonly SortTermIR[],
  codePoint: ReadonlySet<string> = new Set(),
  agg?: EnrichedAggregateIR,
): string {
  return drizzleOrderTerms(
    tableName,
    agg && declared?.length ? flatSortOrder(agg, declared) : readOrderFor(declared),
    codePoint,
  );
}

/** The declared `sort` terms over the table's flattened columns: a path into a
 *  value object is its `<field>_<member>` column, and a whole `Money` is its
 *  amount (`total` → `total_amount`).  `id` ends the order as the tie-break. */
function flatSortOrder(agg: EnrichedAggregateIR, declared: readonly SortTermIR[]): ReadOrderTerm[] {
  const terms = declared.map((t) => {
    const names = t.path.map((s) => s.name);
    const field = agg.fields.find((f) => f.name === names[0]);
    const whole = names.length === 1 && isMoneyType(field?.type);
    return {
      field: whole ? `${names[0]}_amount` : names.join("_"),
      direction: t.direction,
    };
  });
  if (!terms.some((t) => t.field === "id")) terms.push({ field: "id", direction: "asc" });
  return terms;
}

/** The ORDER BY arguments a page sorted by the caller's `?sort=` key takes
 *  after that key (`clientSortTieBreak`). */
export function drizzleClientSortTieBreak(tableName: string): string {
  return drizzleOrderTerms(tableName, clientSortTieBreak());
}

/** The `?sort=` whitelist of a paged read — each accepted key to its ORDER BY
 *  operand, a text or enum column (`codePoint`) collated by code point like
 *  every other sort (`src/ir/plan/sort-order.ts`) — and the record type that
 *  holds it. */
export function drizzleClientSortColumns(
  tableName: string,
  fields: readonly string[],
  codePoint: ReadonlySet<string>,
): { entries: string; type: string } {
  const collated = fields.filter((f) => codePoint.has(f));
  const entries = fields
    .map((f) => {
      const col = `schema.${tableName}.${f}`;
      return `${JSON.stringify(f)}: ${codePoint.has(f) ? `sql\`\${${col}} collate "C"\`` : col}`;
    })
    .join(", ");
  // drizzle's `SQL` by name, not `ReturnType<typeof sql>`: the TS global
  // `ReturnType` is shadowed by a domain type of that name, an import is not.
  const type = `Record<string, ${collated.length > 0 ? `${TT.AnyPgColumn} | ${TT.SQL}` : TT.AnyPgColumn}>`;
  return { entries, type };
}

/** ORDER BY arguments; a text or enum column (`codePoint`) sorts by code point
 *  (`COLLATE "C"`, the one sort order — `src/ir/plan/sort-order.ts`). */
export function drizzleOrderTerms(
  tableName: string,
  terms: readonly ReadOrderTerm[],
  codePoint: ReadonlySet<string> = new Set(),
): string {
  return terms
    .map((t) => {
      const col = `schema.${tableName}.${t.field}`;
      return `${t.direction}(${codePoint.has(t.field) ? `sql\`\${${col}} collate "C"\`` : col})`;
    })
    .join(", ");
}

// ---------------------------------------------------------------------------
// Reified criteria (reified-criteria.md) — the module-level predicate fn a
// `criterionRef` use-site (find / retrieval `where`, capability `filter`)
// calls instead of re-inlining the criterion's body.  The fn rendering
// itself (`renderCriterionFn`) lives in repository-find-builder.ts (it needs
// the TS param-type mapping); these three are the lower-layer pieces the
// capability-filter builder below shares with it.
// ---------------------------------------------------------------------------

/** Module-level fn name for a reified criterion (`inRegionCriterion`). */
export function criterionFnName(name: string): string {
  return `${N.stem(name)}Criterion`;
}

/** The criterion a use-site `criterionRef` reifies to — present in the context
 *  and with a Drizzle-lowerable body — or `undefined` (fall back to inline). */
export function reifiableCriterion(
  ref: { name: string; args: ExprIR[] } | undefined,
  ctx: EnrichedBoundedContextIR,
  tableName: string,
): CriterionIR | undefined {
  if (!ref) return undefined;
  const c = ctx.criteria.find((x) => x.name === ref.name);
  if (!c) return undefined;
  return lowerToDrizzle(c.body, tableName, ctx) ? c : undefined;
}

/** Render a criterion-call argument (the value passed at the use-site) — a
 *  parameter/let reference renders as its name, a literal as its value. */
export function renderCriterionArg(e: ExprIR): string {
  if (e.kind === "ref") {
    // A param / let binding is declared under its escaped spelling.
    return e.refKind === "param" || e.refKind === "let" || e.refKind === "lambda"
      ? N.binding(e.name)
      : e.name;
  }
  if (e.kind === "literal") return e.lit === "string" ? JSON.stringify(e.value) : e.value;
  // Criterion call args are values (param refs / literals) in v1.
  return "undefined as never";
}

/** The Drizzle table const a repository reads `agg` from — the shared TPH base
 *  table for a TPH concrete, otherwise the aggregate's own table.  Lives here
 *  (rather than beside the find builders) so the predicate lowerer can derive
 *  it itself: every read a capability filter AND-s into targets this table, and
 *  a caller that passed the subtype's own plural instead emitted
 *  `schema.cars.tenantId` against `select().from(schema.vehicles)` — a table
 *  object that does not exist under TPH (`F2-CB-C3`, 7 × TS2339). */
export function repoTableName(agg: EnrichedAggregateIR, ctx: BoundedContextIR): string {
  return servedPerContext(agg)
    ? tsHeldTableConst(agg, ctx)
    : tsTableConst(tableOwnerName(agg, ctx.aggregates));
}

/** The read scope of `agg` as a call of its generated scope helper (the `kind`
 *  scope and every filter the read's `ignoring` clause leaves), or null when
 *  nothing applies.  Threaded into each root-table read site; child /
 *  containment reads (parentId-keyed) are unaffected — the scope constrains root
 *  rows.  The helper's body throws at generation on a non-lowerable predicate
 *  (`drizzleScopeConjuncts`): returning null there would silently drop the whole
 *  conjunction — a declared read restriction absent from the emitted SQL with no
 *  compile error and no diagnostic. */
export function contextFilterPredicate(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  bypass?: FilterBypass,
  by?: string,
): string | null {
  return drizzleScopeCall(agg, ctx, { ignoring: bypass, by });
}

/** Lower an aggregate's write guard (authorization — the
 *  WRITE-ladder guard) to a single Drizzle predicate string, or null when the
 *  aggregate has no write-scope narrowing.  Throws a `QueryEmissionRefusal`
 *  when a declared scope is not lowerable.  Renders `currentUser.<field>`
 *  against the caller of the repository's `work`.  Adds the Drizzle ops it uses to `ops`. */
export function writeScopePredicate(
  agg: EnrichedAggregateIR,
  tableName: string,
  ctx: EnrichedBoundedContextIR,
  ops: Set<string>,
): string | null {
  const guard = rowScopeWriteGuard(agg, { split: true });
  if (!guard) return null;
  const l = lowerToDrizzle(guard.predicate, tableName, ctx, {
    principalAccessor: WORK_USER,
    scopeUser: WORK_USER,
  });
  // A declared write scope that cannot be lowered is a coded refusal: returning
  // null would drop the guard and leave every mutation unscoped (fail-open).
  if (!l) refuseOutOfVocabulary("drizzle-predicate", `write restriction on '${agg.name}'`);
  for (const op of l.ops) ops.add(op);
  return l.expr;
}

/** The write-scope existence PRE-GUARD lines for a QUERYABLE-COLUMN shape
 *  (relational / `shape: embedded`): a one-row probe matching BOTH the id and
 *  the write scope, ahead of the ordinary `findById` load.  Every mutation
 *  route loads through `getById`, so that is where a narrowing write scope is
 *  enforced — a row the caller may READ but not WRITE is indistinguishable
 *  from a missing one (404), and the read filter still hydrates it afterwards.
 *  Empty (byte-identical emission) when nothing narrows.  Shared by the
 *  relational and embedded builders — the MikroORM adapter's twin is
 *  `mikroGetByIdLines` (emit/mikroorm.ts). */
export function writeScopeGuardLines(
  agg: EnrichedAggregateIR,
  tableName: string,
  ctx: EnrichedBoundedContextIR,
  ops: Set<string>,
): string[] {
  const pred = writeScopePredicate(agg, tableName, ctx, ops);
  if (!pred) return [];
  ops.add("and");
  ops.add("eq");
  return [
    `    const inScope = await this.#work.run(async (handle) => ${T.sqlOf}<${DB}>(handle).select({ id: schema.${tableName}.id }).from(schema.${tableName}).where(and(eq(schema.${tableName}.id, id), ${pred})).limit(1));`,
    `    if (inScope.length === 0) ${tsNotFoundThrow(agg.name, "id")}`,
  ];
}

/** Combine a capability-filter predicate with an existing read predicate.
 *  `existing` is a raw Drizzle predicate expression (the argument that
 *  would go inside `.where(...)`), e.g. `eq(schema.docs.id, id)`.  When a
 *  capability filter is present both are wrapped in `and(...)`.  `and` is
 *  always in the repository's default Drizzle-op set, and the filter
 *  predicate's own ops were collected when it was lowered, so no ops set
 *  is threaded here — the import narrower keys off the emitted body. */
export function combinePredicate(existing: string, filterPred: string | null): string {
  if (!filterPred) return existing;
  return `and(${existing}, ${filterPred})`;
}
