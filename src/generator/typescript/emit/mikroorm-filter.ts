// -------------------------------------------------------------------------
// `ExprIR` → MikroORM `FilterQuery` where-clause rendering — capability
// context filters, the `ignoring` bypass, write-scope filters, and the
// get-by-id predicate builders every shape repository (relational /
// embedded / document / event-sourced) reads from.  Split out of
// mikroorm.ts by packet 2.6 (wave-2) — mechanical move, no logic change.
// -------------------------------------------------------------------------

import { existsScopePredicates } from "../../../ir/enrich/read-scope.js";
import { aggregateTableName } from "../../../ir/enrich/storage-names.js";
import { rowScopeWriteGuard } from "../../../ir/plan/row-scope.js";
import { orderingCollatesByCodePoint } from "../../../ir/plan/sort-order.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
} from "../../../ir/types/loom-ir.js";
import { type OrientedComparison, orientComparison } from "../../../ir/util/comparison-operands.js";
import { type ListMembership, listMembership } from "../../../ir/util/list-membership.js";
import { guardedChain, isParamTerm } from "../../../ir/util/param-term.js";
import { principalMembership, principalTerm } from "../../../ir/util/principal-term.js";
import { refCollectionFieldName } from "../../../ir/util/ref-collection.js";
import { wordSearch } from "../../../ir/util/word-search.js";
import { intrinsicFor, intrinsicKey, isQueryableBoolIntrinsic } from "../../../util/intrinsics.js";
import { nestedKey, snake } from "../../../util/naming.js";
import { jsLongLiteral } from "../../_expr/js-long.js";
import { MAKE_INTERVAL_ARG, temporalInterval } from "../../_expr/pg-interval.js";
import { pgRoundHalfEven } from "../../_expr/pg-intrinsics.js";
import { renderPrincipalMembership, renderPrincipalTest } from "../../_expr/principal-term.js";
import { QueryEmissionRefusal, refuseOutOfVocabulary } from "../../_expr/target.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { isReservedIdent } from "../../sql-reserved.js";
import {
  castOperand,
  columnOperand,
  columnTypeOf,
  filterListOperand,
  mayBeNull,
  wideningCast,
} from "../filter-operand.js";
import { type GetByIdForm, getByIdForms } from "../get-by-id.js";
import { markAdmitted, storedRowType } from "../marked-rows.js";
import { TS_INTRINSIC_RENDERERS } from "../render-expr.js";
import { documentWriteScopeBody, writeScopeDeniesAll } from "../repository-document-builder.js";
import { hostedAggregatesOf, renderParamTerm } from "../repository-find-predicate.js";
import { T } from "../ts-symbols.js";
import { tsNotFoundThrow } from "../wire-policy-ts.js";
import { mikroFilterOption } from "./mikroorm-schema-filters.js";
import { type RowOwner, rowColumnName } from "./mikroorm-shared.js";
import { WORK_USER } from "./mikroorm-work.js";

const N = DOMAIN_NAMES.ts;

// ---------------------------------------------------------------------------
// find `where` → MikroORM FilterQuery object literal.  Every predicate the IR
// validator admits renders; a shape outside the subset is a validator gap and
// fails generation as `loom.query-emission-invalid` (`mikroFilterOrRefuse`),
// never as a method that compiles and throws on its first call.
// ---------------------------------------------------------------------------

const FILTER_OP: Record<string, string> = {
  "<": "$lt",
  ">": "$gt",
  "<=": "$lte",
  ">=": "$gte",
  "!=": "$ne",
};

/** The aggregate a predicate's `this` names: its associations and its shape resolve a
 *  `this.<refColl>.contains(x)` membership to the join table or to the row's own json
 *  list, the rest names its columns inside a raw fragment (`rowColumnName`).  Absent for a read-model
 *  Row (a projection over a workflow's state or a folded projection). */
export type FilterRoot = RowOwner & Pick<EnrichedAggregateIR, "associations" | "savingShape">;

/** The column of an embedded row that holds the ids `field` lists, or null where a join
 *  table holds them. */
function heldIdsColumn(field: string | null, root: FilterRoot | undefined): string | null {
  if (root?.savingShape !== "embedded") return null;
  const f = root.fields.find((x) => x.name === field);
  return f ? mikroIdent(rowColumnName(root, f)) : null;
}

/** The FilterQuery property name for a `this`-rooted field access, or null.
 *  Accepts `this.<field>` (a `member` over `this` — the shape a repository
 *  `find ... where this.field` lowers to), a bare `this-prop` ref (`total` — the
 *  shape a projection `... where total` / criterion candidate field lowers to), and a
 *  VO subfield `this.<field>.<sub>` (→ the flattened `<field><Sub>` property, the
 *  MikroORM twin of the drizzle key of the same name). */

function thisFieldColumn(e: ExprIR): string | null {
  if (e.kind === "member" && e.receiver.kind === "this") return e.member;
  if (e.kind === "ref" && e.refKind === "this-prop") return e.name;
  if (e.kind === "member" && e.receiver.kind === "member" && e.receiver.receiver.kind === "this")
    return nestedKey(e.receiver.member, e.member);
  return null;
}

/** The SQL column of what {@link thisFieldColumn} names on `root`'s row, for a raw
 *  fragment. */
function thisColumnSql(e: ExprIR, root: FilterRoot | undefined): string | null {
  const name = thisFieldColumn(e);
  const type = e.kind === "member" ? e.memberType : e.kind === "ref" ? e.type : undefined;
  return name !== null && type ? mikroIdent(rowColumnName(root, { name, type })) : null;
}

// ---------------------------------------------------------------------------
// Queryable scalar intrinsics (`this.name.trim()`, `this.path.startsWith(p)`).
//
// The FilterQuery vocabulary has no function-call position at all, so an
// intrinsic can only reach SQL through a `raw()` fragment — used as the
// FilterQuery KEY, with the comparison's right-hand side as the value
// (`{ [raw("trim(name)")]: "x" }` → `trim(name) = 'x'`), or with an empty-array
// value when the fragment IS the whole predicate (a bool-returning intrinsic).
//
// The SQL is deliberately the SAME Postgres call the drizzle twin emits
// (`DRIZZLE_INTRINSIC_SQL` in `repository-find-predicate.ts`): two adapters of
// one platform must not disagree about what `round` or `startsWith` MEANS, and
// the only difference here is the wrapper (a `raw()` string vs a `sql` tag).
// ---------------------------------------------------------------------------

/** `receiver.member` → the Postgres call, given already-rendered SQL text for
 *  the receiver and each argument.  Mirrors `DRIZZLE_INTRINSIC_SQL` one-for-one;
 *  every entry puts the receiver FIRST, which is what lets the caller collect
 *  bind params in the order the `?` placeholders appear. */

export const MIKRO_INTRINSIC_SQL: Record<string, (recv: string, args: string[]) => string> = {
  "string.trim": (r) => `trim(${r})`,
  "string.toUpper": (r) => `upper(${r})`,
  "string.toLower": (r) => `lower(${r})`,
  // Prefix match.  Anchored `starts_with`, never `LIKE ? || '%'`: the argument
  // is a VALUE, so a `%`/`_` inside it must match LITERALLY (the corpus fixture
  // `prefix-filter.ddd` asserts exactly that, alongside the delimiter trap).
  // `starts_with` has no pattern language, so no ESCAPE discipline is needed —
  // the twin of drizzle's `strpos(col, $p) = 1`.
  "string.startsWith": (r, a) => `starts_with(${r}, ${a[0]})`,
  "string.contains": (r, a) => `strpos(${r}, ${a[0]}) > 0`,
  "int.abs": (r) => `abs(${r})`,
  "long.abs": (r) => `abs(${r})`,
  "decimal.abs": (r) => `abs(${r})`,
  "money.abs": (r) => `abs(${r})`,
  "int.min": (r, a) => `least(${r}, ${a[0]})`,
  "long.min": (r, a) => `least(${r}, ${a[0]})`,
  "decimal.min": (r, a) => `least(${r}, ${a[0]})`,
  "money.min": (r, a) => `least(${r}, ${a[0]})`,
  "int.max": (r, a) => `greatest(${r}, ${a[0]})`,
  "long.max": (r, a) => `greatest(${r}, ${a[0]})`,
  "decimal.max": (r, a) => `greatest(${r}, ${a[0]})`,
  "money.max": (r, a) => `greatest(${r}, ${a[0]})`,
  "decimal.round": (r, a) => pgRoundHalfEven(r, a[0]),
  "money.round": (r, a) => pgRoundHalfEven(r, a[0]),
  "decimal.floor": (r) => `floor(${r})`,
  "money.floor": (r) => `floor(${r})`,
  "decimal.ceil": (r) => `ceil(${r})`,
  "money.ceil": (r) => `ceil(${r})`,
  "datetime.startOfDay": (r) => `date_trunc('day', ${r})`,
};

/** A column name in a raw-SQL identifier position: quoted when the word cannot
 *  appear bare in Postgres (`src/generator/sql-reserved.ts` owns the list),
 *  bare otherwise so no existing fragment moves. */

function mikroIdent(name: string): string {
  return isReservedIdent(name) ? `"${name}"` : name;
}

/** A raw SQL fragment plus the TypeScript expressions its `?` placeholders
 *  bind, in placeholder order. */

interface MikroRawFragment {
  sql: string;
  params: string[];
}

/** Render a COLUMN-position expression to raw SQL, appending any bind params.
 *  Returns null for a shape that is not a column / intrinsic-over-a-column.
 *
 *  Column identifiers are inlined as DB column names (`rowColumnName`) rather than
 *  bound: a FilterQuery key names entity PROPERTIES, but a raw fragment is SQL
 *  and is past the mapping layer.  Only VALUES bind — which is why a RESERVED
 *  name (`end`, `order`, `limit`, …) has to be quoted here, or the fragment is
 *  a runtime syntax error (F2-ADP-6).  The
 *  escaping is trivial on this backend — the fragment is `JSON.stringify`d into
 *  a TS string literal, so the `"` needs no further treatment (unlike Dapper's
 *  regular/verbatim split). */

function mikroColumnSql(
  e: ExprIR,
  params: string[],
  acc: string,
  root: FilterRoot | undefined,
): string | null {
  const inner = e.kind === "paren" ? e.inner : e;
  const col = thisColumnSql(inner, root);
  if (col !== null) return col;
  if (inner.kind === "method-call" && inner.receiverType.kind === "primitive") {
    const sig = intrinsicFor(inner.receiverType.name, inner.member);
    const render = MIKRO_INTRINSIC_SQL[intrinsicKey(inner.receiverType.name, inner.member)];
    if (!sig?.queryable || !render) return null;
    const recv = mikroColumnSql(inner.receiver, params, acc, root);
    if (recv === null) return null;
    // An argument may itself be a column (`this.a.min(this.b)` → `least(a, b)`);
    // anything else binds as a `?`.  Evaluated left to right AFTER the receiver,
    // which is the order the `?`s appear, because every snippet is receiver-first.
    const args: string[] = [];
    for (const a of inner.args) {
      const asColumn = mikroColumnSql(a, params, acc, root);
      if (asColumn !== null) {
        args.push(asColumn);
        continue;
      }
      params.push(filterValue(a, acc));
      args.push("?");
    }
    return render(recv, args);
  }
  return null;
}

/** A bool-returning queryable intrinsic standing alone in a PREDICATE position
 *  (`filter this.path.startsWith(p)`) — its SQL is already a complete
 *  predicate, so the fragment takes the empty-array value form. */

function boolIntrinsicFragment(
  e: ExprIR,
  acc: string,
  root: FilterRoot | undefined,
): MikroRawFragment | null {
  const inner = e.kind === "paren" ? e.inner : e;
  if (
    inner.kind !== "method-call" ||
    inner.receiverType.kind !== "primitive" ||
    !isQueryableBoolIntrinsic(inner.receiverType.name, inner.member)
  )
    return null;
  const params: string[] = [];
  const sql = mikroColumnSql(inner, params, acc, root);
  return sql === null ? null : { sql, params };
}

/** Raw-SQL comparison operators — the FilterQuery `$lt`/`$gte` vocabulary does
 *  not reach inside a `raw()` fragment, which is plain SQL text. */
const RAW_COMPARE_OP: Record<string, string> = {
  "==": "=",
  "!=": "<>",
  "<": "<",
  "<=": "<=",
  ">": ">",
  ">=": ">=",
};

/** The column side of comparison `e`: an ordering of text is by code point. */
const collated = (e: Extract<ExprIR, { kind: "binary" }>, sql: string): string =>
  orderingCollatesByCodePoint(e) ? `${sql} collate "C"` : sql;

/** `<side> ± make_interval(<unit> => <amount>)`.
 *
 *  A BOUND datetime (`?`) carries no type, and Postgres resolves
 *  `unknown + interval` to `interval` — so the comparison becomes
 *  `timestamptz < interval` and the query fails at run time.  Cast exactly the
 *  bare bind: a column is already typed by the table, and a nested fragment must
 *  not be cast or the suffix binds to `make_interval(...)` rather than to the
 *  sum.  Same rule as the drizzle twin. */
function intervalSql(
  interval: NonNullable<ReturnType<typeof temporalInterval>>,
  side: string,
  amount: string,
): string {
  const typedSide = side === "?" ? "?::timestamptz" : side;
  const arg = MAKE_INTERVAL_ARG[interval.duration.unit];
  return `(${typedSide} ${interval.op} make_interval(${arg} => ${amount}))`;
}

/** Render EITHER side of a comparison to raw SQL: a column (or an intrinsic
 *  over one) inlines, a temporal interval recurses, and anything else binds as
 *  a `?`.  Null for a shape with no raw spelling at all. */
function mikroOperandSql(
  e: ExprIR,
  params: string[],
  acc: string,
  root: FilterRoot | undefined,
): string | null {
  const asColumn = mikroColumnSql(e, params, acc, root);
  if (asColumn !== null) return asColumn;
  const interval = temporalInterval(e);
  if (interval) {
    const side = mikroOperandSql(interval.operand, params, acc, root);
    if (side === null) return null;
    const amount = mikroOperandSql(interval.duration.amount, params, acc, root);
    if (amount === null) return null;
    return intervalSql(interval, side, amount);
  }
  // A bound value.  `filterValue` THROWS on a shape it cannot bind (`now()`,
  // say), and here that is not fatal — it just means this comparison has no
  // raw spelling, so the caller falls through to the ordinary FilterQuery path
  // and, failing that, to the adapter's runtime-throwing stub.
  const before = params.length;
  try {
    params.push(filterValue(e, acc));
  } catch {
    params.length = before;
    return null;
  }
  return "?";
}

/** A5 temporal — a comparison with `datetime ± days/hours/minutes(n)` on
 *  EITHER side, as one `raw()` FilterQuery entry.
 *
 *  A FilterQuery has no arithmetic vocabulary at all, so unlike an intrinsic
 *  (which keeps the comparison's operator as a `$lt` payload) the WHOLE
 *  comparison becomes SQL text with the empty-array value — the same
 *  `RawQueryFragment` shape every raw entry here uses.  One path serves both
 *  orientations: the column side (`this.due + days(30) < q`) and the value side
 *  (`this.due < q + days(2)`), which differ only in which operand inlines a
 *  column and which binds.
 *
 *  Null when either side has no raw spelling, leaving the ordinary path to run.
 *  `MIKROORM_SUBSET` already admits this shape — a comparison's operands are
 *  walked only for the adapter-wide rejections — so before this arm the
 *  descriptor promised a lowering the emitter did not have, and the find
 *  emitted a stub that threw at RUNTIME (a 500, not a `loom.*` refusal).  The
 *  corpus `temporal` fixture is what drove it. */
function temporalComparisonEntry(
  e: Extract<ExprIR, { kind: "binary" }>,
  acc: string,
  root: FilterRoot | undefined,
): string | null {
  if (!temporalInterval(e.left) && !temporalInterval(e.right)) return null;
  const op = RAW_COMPARE_OP[e.op];
  if (!op) return null;
  // Params bind in `?` order, so render left before right.
  const params: string[] = [];
  const left = mikroOperandSql(e.left, params, acc, root);
  if (left === null) return null;
  const right = mikroOperandSql(e.right, params, acc, root);
  if (right === null) return null;
  return rawEntry({ sql: `${left} ${op} ${right}`, params }, "[]");
}

/** `[raw("<sql>", [<params>])]: <value>` — one FilterQuery entry. */

function rawEntry(frag: MikroRawFragment, value: string): string {
  return `[${T.raw}(${JSON.stringify(frag.sql)}, [${frag.params.join(", ")}])]: ${value}`;
}

/** Render a `this.<col> <op> <param>` comparison as a `{ col: ... }` entry.
 *
 *  A FilterQuery has no left-hand VALUE position — the key is always the
 *  column — so a predicate written the other way round (`where 100 <
 *  this.qty`, which `MIKROORM_SUBSET` admits, since the capability descriptor
 *  walks a comparison's operands symmetrically) is commuted here, with the
 *  operator mirrored by the shared normalizer.  Requiring the column on the
 *  left instead is what made that validator-accepted shape emit the
 *  `not yet supported` runtime-throwing stub. */

function comparisonEntry(
  e: Extract<ExprIR, { kind: "binary" }>,
  acc: string,
  root: FilterRoot | undefined,
): string {
  // A5 temporal first: `datetime ± duration` is arithmetic, which the
  // FilterQuery vocabulary cannot express on either side, so the whole
  // comparison lowers to one raw fragment.
  const temporal = temporalComparisonEntry(e, acc, root);
  if (temporal !== null) return temporal;
  // Column vs column (`this.qty > this.cap`): a FilterQuery value is always a
  // bound value, never another column, so the whole comparison becomes one
  // `raw()` entry with both columns inlined, the shape the temporal arm uses.
  {
    const params: string[] = [];
    const l = mikroColumnSql(e.left, params, acc, root);
    const r = l === null ? null : mikroColumnSql(e.right, params, acc, root);
    const rawOp = RAW_COMPARE_OP[e.op];
    if (l !== null && r !== null && rawOp)
      return rawEntry({ sql: `${collated(e, l)} ${rawOp} ${r}`, params }, "[]");
  }
  // FilterQuery keys are entity PROPERTY names (== field names), not DB
  // columns — or, for an intrinsic over a column, a `raw()` SQL fragment.
  // Either spelling counts as a column position for orientation purposes.
  const isColumnSide = (operand: ExprIR): boolean =>
    thisFieldColumn(operand) !== null || mikroColumnSql(operand, [], acc, root) !== null;
  const oriented = orientComparison(e.op, e.left, e.right, isColumnSide);
  if (oriented === null)
    throw new Error("mikroorm: unsupported find predicate (neither operand is this.<field>)");
  const cast = castEntry(oriented, acc, root);
  if (cast !== null) return cast;
  const col = thisFieldColumn(oriented.column);
  if (col === null || orderingCollatesByCodePoint(e)) {
    // …unless the column side is an intrinsic over a column, or a collated
    // one, which have no FilterQuery spelling at all — it becomes a `raw()` KEY with the
    // comparison's value (or operator object) as the payload.
    const params: string[] = [];
    const sql = mikroColumnSql(oriented.column, params, acc, root);
    if (sql === null)
      throw new Error("mikroorm: unsupported find predicate (lhs not this.<field>)");
    const rhs = filterValue(oriented.value, acc);
    if (oriented.op === "==") return rawEntry({ sql, params }, rhs);
    const rawOp = FILTER_OP[oriented.op];
    if (!rawOp) throw new Error(`mikroorm: unsupported operator '${oriented.op}' in find`);
    return rawEntry({ sql: collated(e, sql), params }, `{ ${rawOp}: ${rhs} }`);
  }
  const rhs = boundValue(oriented.value, filterValue(oriented.value, acc), oriented.column);
  if (oriented.op === "==") return `${col}: ${rhs}`;
  const op = FILTER_OP[oriented.op];
  if (!op) throw new Error(`mikroorm: unsupported operator '${oriented.op}' in find`);
  return `${col}: { ${op}: ${rhs} }`;
}

/** `column <op> value` where the value is the wider number (`wideningCast`): a
 *  raw entry, because a FilterQuery value has no place for the cast. */
function castEntry(
  { op, column, value }: OrientedComparison<ExprIR>,
  acc: string,
  root: FilterRoot | undefined,
): string | null {
  const cast = wideningCast(column, value);
  const rawOp = RAW_COMPARE_OP[op];
  const params: string[] = [];
  const sql = cast && rawOp ? mikroColumnSql(column, params, acc, root) : null;
  if (!cast || sql === null) return null;
  const bare = filterValue(value, acc);
  const given =
    value.kind === "literal" ? JSON.stringify(value.value) : castOperand(cast, bare, false);
  const entry = rawEntry({ sql: `${sql} ${rawOp} ?::${cast}`, params: [...params, given] }, "[]");
  if (!mayBeNull(value)) return entry;
  // A null value is `IS [NOT] NULL` under an equality; ordered against null no row matches.
  const onNull = rawEntry(
    { sql: op === "==" ? `${sql} is null` : op === "!=" ? `${sql} is not null` : "1 = 0", params },
    "[]",
  );
  return `...(${bare} == null ? { ${onNull} } : { ${entry} })`;
}

/** A value compared with a column, in the form the row's property takes
 *  (`../filter-operand.ts`).  A literal is spelled as the column holds it, and
 *  `null` / an absent optional stays null (`IS NULL`). */
function boundValue(value: ExprIR, rendered: string, column: ExprIR): string {
  if (value.kind === "paren") return boundValue(value.inner, rendered, column);
  const type = columnTypeOf(column);
  return type ? columnOperand(type, value, rendered, mayBeNull(value)) : rendered;
}

/** The list of a membership test, each value in the form the column takes. */
const unparen = (e: ExprIR): ExprIR => (e.kind === "paren" ? unparen(e.inner) : e);

function listValues(m: ListMembership, acc: string): string {
  return filterListOperand(m, filterValue(m.list, acc));
}

function filterValue(e: ExprIR, acc: string): string {
  switch (e.kind) {
    case "ref":
      if (e.refKind === "param") return N.binding(e.name);
      if (e.refKind === "enum-value") return JSON.stringify(e.name);
      throw new Error(`mikroorm: unsupported ref '${e.refKind}' in find`);
    case "member":
      // `currentUser.<claim>` — a principal-referencing (tenancy) capability
      // filter reads the user of the repository's caller,
      // exactly as the drizzle repository does; the value is compared against
      // the row column on the LHS.
      if (e.receiver.kind === "ref" && e.receiver.refKind === "current-user")
        return `${acc}.${e.member}`;
      throw new Error("mikroorm: unsupported member value in find");
    // `(2)` — grouping only; the value is its inner expression.
    case "paren":
      return filterValue(e.inner, acc);
    // A queryable intrinsic over bound values (`"x".toUpper()`, `q.trim()`)
    // is a VALUE: computed in JS before the query, through the same snippet
    // table drizzle's `renderValue` uses. An intrinsic over a COLUMN never
    // gets here; it is a column side (`mikroColumnSql`).
    case "method-call": {
      if (e.receiverType.kind !== "primitive") {
        throw new Error("mikroorm: unsupported value 'method-call' in find");
      }
      const sig = intrinsicFor(e.receiverType.name, e.member);
      const snippet = TS_INTRINSIC_RENDERERS[intrinsicKey(e.receiverType.name, e.member)];
      if (!sig?.queryable || !snippet) {
        throw new Error("mikroorm: unsupported value 'method-call' in find");
      }
      return snippet(
        filterValue(e.receiver, acc),
        e.args.map((a) => filterValue(a, acc)),
      );
    }
    case "literal":
      switch (e.lit) {
        case "string":
          return JSON.stringify(e.value);
        case "bool":
          return e.value;
        case "int":
        case "decimal":
        case "money":
          return e.value;
        case "long":
          return jsLongLiteral(e.value);
        // `{ col: null }` / `{ col: { $ne: null } }` — MikroORM renders a null
        // operand as `IS NULL` / `IS NOT NULL`, the same SQL the drizzle and
        // EF Core lowerings emit for `== null` / `!= null`.
        case "null":
          return "null";
        // The filter object is built per query, so `new Date()` is read at
        // query time, as drizzle's `now()` binding is.
        case "now":
          return "new Date()";
        default:
          throw new Error("mikroorm: unsupported literal in find");
      }
    // The rest of `ExprIR` has no FilterQuery value form.  Enumerated instead
    // of left to a bare `default` so a new expression kind is a compile error
    // here (the `never` below) and has to be classified — rendered or refused —
    // rather than silently inheriting the refusal.
    case "this":
    case "id":
    case "call":
    case "new":
    case "object":
    case "list":
    case "lambda":
    case "action-ref":
    case "authz-filter":
    case "unary":
    case "binary":
    case "coalesce":
    case "ternary":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "modelText":
    case "match":
    case "exists":
      throw new Error(`mikroorm: unsupported value '${e.kind}' in find`);
    default: {
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/** `this.<field>` (or `this.<vo>.<sub>`) where the field is a boolean column
 *  → the column name, else null.  MikroORM lowers a bare boolean column to
 *  `{ col: true }` (and `!this.col` to `{ col: false }`), the FilterQuery
 *  analogue of drizzle's `col = true`.  The value-object sub-property spelling
 *  is `thisFieldColumn`'s (`<field>_<subField>`) — the same flattened column a
 *  COMPARISON against it already targets, so the bare and compared forms of
 *  `this.flags.active` now reach the same column. */

function booleanColumnName(e: ExprIR): string | null {
  const inner = e.kind === "paren" ? e.inner : e;
  if (
    inner.kind === "member" &&
    inner.memberType.kind === "primitive" &&
    inner.memberType.name === "bool"
  )
    return thisFieldColumn(inner);
  if (
    inner.kind === "ref" &&
    inner.refKind === "this-prop" &&
    inner.type?.kind === "primitive" &&
    inner.type.name === "bool"
  )
    return inner.name;
  return null;
}

/** One conjunct → a single FilterQuery entry (`key: value`).  Handles
 *  comparisons (`col <op> value`), bare boolean columns (`this.active` →
 *  `active: true`), negated boolean columns (`!this.active` → `active:
 *  false`), and a general `!<compound>` (→ `$not: {...}`). */

function predicateEntry(
  e: ExprIR,
  acc: string,
  root: FilterRoot | undefined,
  aggs: readonly EnrichedAggregateIR[],
): string {
  const inner = e.kind === "paren" ? e.inner : e;
  // Authorization/tenancy filter sentinels (M-T9.9).  A DISCRIMINATED node, so
  // a missing arm here is a `tsc` error rather than a fall-through to the
  // `unsupported find predicate` throw at the bottom of this function — which
  // is how the `deny` carve-out becomes unreachable on this adapter.  That is
  // the whole point of giving the sentinel its own `ExprIR.kind`.
  if (inner.kind === "authz-filter") return authzFilterEntry(inner);
  if (inner.kind === "exists") return existsEntry(inner, acc, aggs, root);
  const boolCol = booleanColumnName(inner);
  if (boolCol) return `${boolCol}: true`;
  if (inner.kind === "unary" && inner.op === "!") {
    const negCol = booleanColumnName(inner.operand);
    if (negCol) return `${negCol}: false`;
    return `$not: ${whereToMikroFilter(inner.operand, acc, root, aggs)}`;
  }
  // `this.<refColl>.contains(x)` — membership over an `X id[]` reference
  // collection, which persists as a join TABLE rather than a column, so it is
  // the one queryable shape with no FilterQuery spelling at all.  It was the
  // last `MIKROORM_SUBSET` narrowing (a per-adapter code, since deleted), and
  // the reason recorded for it — "needs a correlated join the adapter emits
  // nowhere" — held only for the EXISTS spelling.  An UNCORRELATED `id in
  // (select …)` says the same thing and needs no outer alias: MikroORM names
  // the root table `e0` in the SQL it builds, so an EXISTS fragment correlating
  // on `<table>.id` would fail with "missing FROM-clause entry", while a bare
  // `id` resolves in the outer scope exactly like every other unqualified
  // column this file emits.
  const membership = containsMembershipFragment(inner, acc, root);
  if (membership) return rawEntry(membership, "[]");
  // `ids.contains(this.<col>)` — the column is one of a bound list.
  const listed = listMembership(inner);
  if (listed) {
    const col = thisFieldColumn(listed.value);
    if (col === null) throw new Error("mikroorm: unsupported list membership in find");
    return `${col}: { $in: ${listValues(listed, acc)} }`;
  }
  // `matches(q, this.title, …)` — every word asked starts a word of a field.
  const search = wordSearch(inner);
  const columns = search?.fields.map((f) => thisColumnSql(unparen(f), root)) ?? [];
  if (search && !columns.includes(null)) {
    const args = [filterValue(search.asked, acc), ...columns.map((c) => JSON.stringify(c))];
    return `[${T.raw}(...${T.wordCondition}(${args.join(", ")}))]: []`;
  }
  // A principal term (`currentUser.role == agent`) reads no column, so it
  // has no FilterQuery key: it is decided in JS against the principal and
  // enters the query as a constant raw condition, built inside the object
  // literal like every other raw fragment here.
  // A leaf the parameters alone decide is a constant raw condition too.
  if (isParamTerm(inner)) return `[${T.raw}(${renderParamTerm(inner)} ? "1 = 1" : "1 = 0")]: []`;
  const pt = principalTerm(inner);
  if (pt) {
    const test = renderPrincipalTest(pt, {
      claim: (field) => `${acc}.${field}`,
      value: (v) => filterValue(v, acc),
      isNull: (x) => `${x} == null`,
      isNotNull: (x) => `${x} != null`,
      eq: (l, r) => `${l} === ${r}`,
      ne: (l, r) => `${l} !== ${r}`,
    });
    if (test !== null) return `[${T.raw}(${test} ? "1 = 1" : "1 = 0")]: []`;
  }
  const held = principalMembership(inner);
  if (held)
    return `[${T.raw}(${renderPrincipalMembership(held, acc, (v) => filterValue(v, acc))} ? "1 = 1" : "1 = 0")]: []`;
  if (inner.kind === "binary" && (inner.op === "==" || FILTER_OP[inner.op] !== undefined)) {
    return comparisonEntry(inner, acc, root);
  }
  // A bool-returning queryable intrinsic standing ALONE in a boolean position
  // (`find under(p) where this.path.startsWith(p)`, or the same shape reached
  // through a `criterion` installed as a capability `filter`).  Its SQL already
  // IS a complete predicate, so the raw fragment takes the empty-array value.
  // Without this arm the shape fell through to the throw below — which the find
  // emitter turned into a runtime-throwing stub and the validator declared as a
  // `MIKROORM_SUBSET` narrowing.
  const boolFrag = boolIntrinsicFragment(inner, acc, root);
  if (boolFrag) return rawEntry(boolFrag, "[]");
  throw new Error(`mikroorm: unsupported find predicate '${inner.kind}'`);
}

/** `this.<refColl>.contains(x)` → `<column> @> '["<x>"]'` on an embedded row, which holds
 *  its ids as a json list, else an `id in (select <ownerFk> from <joinTable>
 *  where <targetFk> = ?)` raw fragment, the FilterQuery mirror of Dapper's
 *  EXISTS subquery and EF's `_db.<JoinDbSet>.Any(...)`.
 *
 *  Detection is structural (a `contains` method call whose receiver type is
 *  `array<id>` and whose receiver resolves to a field with an `AssociationIR`),
 *  so an ordinary collection `.contains` cannot reach here — those are not
 *  queryable predicates and never survive `firstNonQueryableNode`.
 *
 *  Null when the shape is not a membership test, or when the owning aggregate's
 *  associations were not threaded to this call site, leaving the ordinary path
 *  (and, ultimately, the throw) to run. */

function containsMembershipFragment(
  e: ExprIR,
  acc: string,
  root: FilterRoot | undefined,
): MikroRawFragment | null {
  if (
    e.kind !== "method-call" ||
    e.member !== "contains" ||
    e.receiverType.kind !== "array" ||
    e.receiverType.element.kind !== "id" ||
    e.args.length !== 1
  )
    return null;
  const fieldName = refCollectionFieldName(e.receiver);
  const held = heldIdsColumn(fieldName, root);
  if (held)
    return {
      sql: `${held} @> ?::jsonb`,
      params: [`JSON.stringify([${filterValue(e.args[0]!, acc)}])`],
    };
  const assoc = root?.associations?.find((a) => a.fieldName === fieldName);
  if (!assoc) return null;
  const sql =
    `id in (select __j.${assoc.ownerFk} from ${assoc.joinTable} __j ` +
    `where __j.${assoc.targetFk} = ?)`;
  return { sql, params: [filterValue(e.args[0]!, acc)] };
}

/** The `authz-filter` sentinels as a MikroORM FilterQuery ENTRY (a `key: value`
 *  fragment `predicateEntry`'s callers splice into an object literal) — the
 *  MikroORM twin of Dapper's `authzFilterToSql` (`1 = 0`) and Drizzle's
 *  `and(isNull(id), isNotNull(id))`. */

function authzFilterEntry(e: Extract<ExprIR, { kind: "authz-filter" }>): string {
  switch (e.filter.kind) {
    // DENY carve-out (authorization — deny-wins).  The always-false
    // term, ANDed into every read FilterQuery (and into the write-scope
    // existence pre-guard).  A genuine CONTRADICTION on the always-present
    // primary key rather than the bare `{ id: null }` this file uses elsewhere:
    // self-contained, needs no column beyond `id`, and does not lean on the PK
    // being NOT NULL.  `$and` keeps it ONE entry, so it composes with the
    // sibling entries `flattenAnd` merges into the same object literal.
    case "deny":
      return `$and: [{ id: null }, { id: { $ne: null } }]`;
    default: {
      const _exhaustive: never = e.filter.kind;
      throw new Error(`unhandled authz-filter kind: ${String(_exhaustive)}`);
    }
  }
}

/** Conjunctions merge into one object; `||` becomes `$or`.  Bare boolean
 *  columns and unary `!` are lowered via `predicateEntry`.
 *
 *  Exported for the query-time projection routes (M-T6.23): an
 *  aggregation reads the source table directly through the QueryBuilder, and its
 *  `where` must lower through the SAME subset a find predicate does — a second
 *  lowering would be a second set of bugs.  Throws on a predicate outside the
 *  FilterQuery subset, which the caller turns into the adapter's usual
 *  runtime-throwing stub. */

/** {@link whereToMikroFilter} for a repository method's predicate: a shape the
 *  FilterQuery subset cannot spell is refused as `loom.query-emission-invalid`
 *  (mode `mikroorm-filter`), failing generation the way Dapper's `whereToSql`
 *  does, instead of emitting a stub that throws at run time. */
export function mikroFilterOrRefuse(
  e: ExprIR,
  acc: string,
  root: FilterRoot | undefined,
  aggs: readonly EnrichedAggregateIR[] = [],
): string {
  // The match-everything filter (`criterion All of T = true`): the empty
  // FilterQuery reads every row.
  const whole = e.kind === "paren" ? e.inner : e;
  if (whole.kind === "literal" && whole.lit === "bool" && whole.value === "true") return "{}";
  try {
    return whereToMikroFilter(e, acc, root, aggs);
  } catch (err) {
    if (err instanceof QueryEmissionRefusal) throw err;
    const why = err instanceof Error ? err.message : String(err);
    return refuseOutOfVocabulary("mikroorm-filter", `predicate (${why})`);
  }
}

/** The key of a rendered `key: value` entry.  A `[raw(…)]` key is a symbol of its own, so the
 *  whole entry stands for it. */
const entryKey = (entry: string): string =>
  entry.startsWith("[") ? entry : entry.slice(0, entry.indexOf(":"));

function isBooleanCombination(e: ExprIR): boolean {
  const inner = e.kind === "paren" ? e.inner : e;
  return inner.kind === "binary" && (inner.op === "&&" || inner.op === "||");
}

/** `e` as a FilterQuery literal, each imported name a symbol. */
export function whereToMikroFilter(
  e: ExprIR,
  acc: string,
  root: FilterRoot | undefined,
  /** The context's aggregates — needed only to resolve an `exists <Agg> …`
   *  quantifier to the quantified table and its read scope. */
  aggs: readonly EnrichedAggregateIR[] = [],
): string {
  const inner = e.kind === "paren" ? e.inner : e;
  const guarded = guardedChain(inner);
  if (guarded) {
    const rest = whereToMikroFilter(guarded.rest, acc, root, aggs);
    const decided = (sql: string): string => `{ [${T.raw}("${sql}")]: [] }`;
    const test = renderParamTerm(guarded.test);
    const chosen =
      guarded.op === "&&"
        ? `(${test} ? ${rest} : ${decided("1 = 0")})`
        : `(${test} ? ${decided("1 = 1")} : ${rest})`;
    if (guarded.before.length === 0) return chosen;
    const before = guarded.before.map((t) => whereToMikroFilter(t, acc, root, aggs));
    return `{ ${guarded.op === "&&" ? "$and" : "$or"}: [${[...before, chosen].join(", ")}] }`;
  }
  if (inner.kind === "binary" && inner.op === "&&") {
    const conjuncts = flattenAnd(inner);
    // One object literal holds a key once and would silently keep only the last
    // of two, so the conjuncts become objects of their own under `$and` where
    // two of them test one column (`n > lo && n < hi`), and where one is itself
    // a boolean combination (`(a || b) && …`), which has no single key.
    const entries = conjuncts.some(isBooleanCombination)
      ? undefined
      : conjuncts.map((c) => predicateEntry(c, acc, root, aggs));
    if (entries && new Set(entries.map(entryKey)).size === entries.length)
      return `{ ${entries.join(", ")} }`;
    return `{ $and: [${conjuncts.map((c) => whereToMikroFilter(c, acc, root, aggs)).join(", ")}] }`;
  }
  if (inner.kind === "binary" && inner.op === "||") {
    return `{ $or: [${orBranches(inner)
      .map((b) => whereToMikroFilter(b, acc, root, aggs))
      .join(", ")}] }`;
  }
  return `{ ${predicateEntry(inner, acc, root, aggs)} }`;
}

// ---------------------------------------------------------------------------
// `exists <Agg> as s where p` — a correlated EXISTS subquery.
//
// A FilterQuery cannot spell a subquery, so the whole quantifier is ONE
// `raw()` key with the empty-array value (the shape every other raw entry
// here takes).  Unlike the reference-collection membership above it IS
// correlated, so it needs the root entity's alias: MikroORM names the root
// table itself (`e0`), and hands that name to a `raw((alias) => …)` callback,
// which is how `this.<col>` reaches `<alias>.<col>` inside the subquery.  The
// quantified table takes its own alias (`loom_<row>_<depth>`), so its columns never
// resolve to the outer row's.  The depth counts the `exists` around it: a scope an
// `exists` brings along may name its row as the enclosing one does.
//
// The quantified aggregate's read scope is inlined into the subquery as raw
// SQL: MikroORM's global filters apply to an entity query, never to a raw
// fragment, so dropping it would let an `exists` see rows its caller cannot.
// ---------------------------------------------------------------------------

/** Where a raw EXISTS predicate's columns and values come from. */
interface ExistsSqlScope {
  /** `this.<col>` → the outer row's alias expression (a JS template hole). */
  outer: string;
  /** The aggregate `this` names. */
  root: FilterRoot | undefined;
  /** Each in-scope `exists … as <row>` binding → its table alias and aggregate. */
  rows: Map<string, { alias: string; agg: EnrichedAggregateIR }>;
  acc: string;
  aggs: readonly EnrichedAggregateIR[];
  params: string[];
  /** How many `exists` enclose the predicate. */
  depth: number;
}

function existsEntry(
  e: Extract<ExprIR, { kind: "exists" }>,
  acc: string,
  aggs: readonly EnrichedAggregateIR[],
  root: FilterRoot | undefined,
): string {
  const scope: ExistsSqlScope = {
    outer: "${a}",
    root,
    rows: new Map(),
    acc,
    aggs,
    params: [],
    depth: 0,
  };
  const sql = existsSql(e, scope);
  if (sql === null) throw new Error(`mikroorm: unsupported 'exists ${e.aggregate}' predicate`);
  // A JS template literal: the outer alias is spliced in at query time.
  const body = sql.replace(/`/g, "\\`");
  return `[${T.raw}((a: string) => \`${body}\`, [${scope.params.join(", ")}])]: []`;
}

function existsSql(e: Extract<ExprIR, { kind: "exists" }>, sc: ExistsSqlScope): string | null {
  // The enclosing context's aggregate, or the named one's: MikroORM maps every
  // context's tables into one schema, so the table name is enough.
  const pool = e.context === undefined ? sc.aggs : (hostedAggregatesOf(e.context) ?? []);
  const inner = pool.find((a) => a.name === e.aggregate);
  if (!inner) return null;
  const depth = sc.depth + 1;
  const alias = `loom_${snake(e.binding)}_${depth}`;
  const rows = new Map(sc.rows);
  rows.set(e.binding, { alias, agg: inner });
  const sub: ExistsSqlScope = { ...sc, rows, depth };
  const terms: string[] = [];
  const pred = rawPredicateSql(e.where, sub);
  if (pred === null) return null;
  terms.push(pred);
  // The quantified aggregate's own read scope, over its own alias, for the user the
  // enclosing read compares with.
  const own: ExistsSqlScope = {
    ...sc,
    outer: alias,
    root: inner,
    rows,
    aggs: pool,
    depth,
  };
  for (const pred of existsScopePredicates(inner.name, pool, e.ignoring, { split: true })) {
    const t = rawPredicateSql(pred, own);
    if (t === null) return null;
    terms.push(t);
  }
  const table = aggregateTableName(inner, pool);
  return `exists (select 1 from ${table} ${alias} where ${terms.map((t) => `(${t})`).join(" and ")})`;
}

/** A column-position operand: `this.<col>` / `this.<vo>.<sub>` on the outer
 *  row, `<row>.<col>` / `<row>.<vo>.<sub>` on a quantified one. */
function rawColumnSql(e: ExprIR, sc: ExistsSqlScope): string | null {
  const x = e.kind === "paren" ? e.inner : e;
  const outerCol = thisColumnSql(x, sc.root);
  if (outerCol !== null) return `${sc.outer}.${outerCol}`;
  if (x.kind === "member" && x.receiver.kind === "ref" && x.receiver.refKind === "row") {
    const row = sc.rows.get(x.receiver.name);
    return row
      ? `${row.alias}.${mikroIdent(rowColumnName(row.agg, { name: x.member, type: x.memberType }))}`
      : null;
  }
  if (
    x.kind === "member" &&
    x.receiver.kind === "member" &&
    x.receiver.receiver.kind === "ref" &&
    x.receiver.receiver.refKind === "row"
  ) {
    const row = sc.rows.get(x.receiver.receiver.name);
    return row
      ? `${row.alias}.${mikroIdent(rowColumnName(row.agg, { name: nestedKey(x.receiver.member, x.member), type: x.memberType }))}`
      : null;
  }
  return null;
}

/** A column or a bound value (`?`, its TS expression pushed onto `params`), cast
 *  where it is a wider number than the column it is compared with. */
function rawOperandSql(e: ExprIR, sc: ExistsSqlScope, comparedWith?: ExprIR): string | null {
  const col = rawColumnSql(e, sc);
  if (col !== null) return col;
  const interval = temporalInterval(e);
  if (interval) {
    const side = rawOperandSql(interval.operand, sc);
    const amount = side === null ? null : rawOperandSql(interval.duration.amount, sc);
    return side === null || amount === null ? null : intervalSql(interval, side, amount);
  }
  const cast = comparedWith && wideningCast(comparedWith, e);
  try {
    const value = filterValue(e, sc.acc);
    sc.params.push(cast ? castOperand(cast, value, mayBeNull(e)) : value);
  } catch {
    return null;
  }
  return cast ? `?::${cast}` : "?";
}

function isBoolTyped(e: ExprIR): boolean {
  const t = e.kind === "member" ? e.memberType : e.kind === "ref" ? e.type : undefined;
  return t?.kind === "primitive" && t.name === "bool";
}

/** One predicate as raw Postgres SQL over the columns `sc` resolves. */
function rawPredicateSql(e: ExprIR, sc: ExistsSqlScope): string | null {
  switch (e.kind) {
    case "paren":
      return rawPredicateSql(e.inner, sc);
    case "exists":
      return existsSql(e, sc);
    case "authz-filter":
      return e.filter.kind === "deny" ? "1 = 0" : null;
    case "unary": {
      if (e.op !== "!") return null;
      const inner = rawPredicateSql(e.operand, sc);
      return inner === null ? null : `not (${inner})`;
    }
    case "binary": {
      if (e.op === "&&" || e.op === "||") {
        const l = rawPredicateSql(e.left, sc);
        if (l === null) return null;
        const r = rawPredicateSql(e.right, sc);
        if (r === null) return null;
        return `(${l}) ${e.op === "&&" ? "and" : "or"} (${r})`;
      }
      const pt = principalTerm(e);
      if (pt) {
        const test = renderPrincipalTest(pt, {
          claim: (field) => `${sc.acc}.${field}`,
          value: (v) => filterValue(v, sc.acc),
          isNull: (x) => `${x} == null`,
          isNotNull: (x) => `${x} != null`,
          eq: (l, r) => `${l} === ${r}`,
          ne: (l, r) => `${l} !== ${r}`,
        });
        return test === null ? null : `\${(${test}) ? "1 = 1" : "1 = 0"}`;
      }
      const op = RAW_COMPARE_OP[e.op];
      if (!op) return null;
      const isNull = (x: ExprIR) => x.kind === "literal" && x.lit === "null";
      if (isNull(e.right) || isNull(e.left)) {
        const side = rawColumnSql(isNull(e.right) ? e.left : e.right, sc);
        if (side === null || (e.op !== "==" && e.op !== "!=")) return null;
        return `${side} ${e.op === "==" ? "is null" : "is not null"}`;
      }
      const l = rawOperandSql(e.left, sc, e.right);
      if (l === null) return null;
      const r = rawOperandSql(e.right, sc, e.left);
      if (r === null) return null;
      return `${collated(e, l)} ${op} ${r}`;
    }
    case "member":
    case "ref": {
      if (!isBoolTyped(e)) return null;
      const col = rawColumnSql(e, sc);
      return col === null ? null : `${col} = true`;
    }
    case "literal":
      return e.lit === "bool" ? (e.value === "true" ? "1 = 1" : "1 = 0") : null;
    case "method-call": {
      const held = principalMembership(e);
      if (held) {
        const test = renderPrincipalMembership(held, sc.acc, (v) => filterValue(v, sc.acc));
        return test === null ? null : `\${${test} ? "1 = 1" : "1 = 0"}`;
      }
      // `ids.contains(<row>.<col>)`: a placeholder per listed value, since a
      // raw fragment binds values, not arrays; an empty list matches nothing.
      const listed = listMembership(e);
      if (listed) {
        const col = rawColumnSql(listed.value, sc);
        if (col === null) return null;
        const list = listValues(listed, sc.acc);
        sc.params.push(`...${list}`);
        return `\${${list}.length === 0 ? "1 = 0" : "${col} in (" + ${list}.map(() => "?").join(", ") + ")"}`;
      }
      // `this.<refColl>.contains(x)` inside a quantifier's predicate: the join
      // table correlated to the filtered row, `x` a value or a quantified
      // row's column.
      if (e.member !== "contains" || e.args.length !== 1) return null;
      const field = refCollectionFieldName(e.receiver);
      const assoc = field ? sc.root?.associations?.find((a) => a.fieldName === field) : undefined;
      if (!assoc) return null;
      const target = rawOperandSql(e.args[0]!, sc);
      return target === null
        ? null
        : `exists (select 1 from ${assoc.joinTable} __j where __j.${assoc.ownerFk} = ${sc.outer}.id and __j.${assoc.targetFk} = ${target})`;
    }
    case "call": {
      const search = wordSearch(e);
      if (!search) return null;
      const columns = search.fields.map((f) => rawColumnSql(f, sc));
      if (columns.includes(null)) return null;
      // The outer row's alias is a parameter of the fragment's function.
      const column = (c: string): string =>
        c.startsWith("${a}") ? `a + ${JSON.stringify(c.slice("${a}".length))}` : JSON.stringify(c);
      const args = [filterValue(search.asked, sc.acc), ...(columns as string[]).map(column)];
      const condition = `${T.wordCondition}(${args.join(", ")})`;
      sc.params.push(`...${condition}[1]`);
      return `\${${condition}[0]}`;
    }
    case "this":
    case "id":
    case "new":
    case "object":
    case "list":
    case "lambda":
    case "action-ref":
    case "coalesce":
    case "ternary":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "modelText":
    case "match":
      return null;
    default: {
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/** Split a `&&` chain into its conjuncts (each rendered by `predicateEntry`). */

function flattenAnd(e: Extract<ExprIR, { kind: "binary" }>): ExprIR[] {
  const out: ExprIR[] = [];
  const visit = (n: ExprIR): void => {
    const inner = n.kind === "paren" ? n.inner : n;
    if (inner.kind === "binary" && inner.op === "&&") {
      visit(inner.left);
      visit(inner.right);
    } else {
      out.push(inner);
    }
  };
  visit(e);
  return out;
}

/** Split a `||` chain into its disjuncts (each a full FilterQuery object). */

function orBranches(e: Extract<ExprIR, { kind: "binary" }>): ExprIR[] {
  const out: ExprIR[] = [];
  const visit = (n: ExprIR): void => {
    const inner = n.kind === "paren" ? n.inner : n;
    if (inner.kind === "binary" && inner.op === "||") {
      visit(inner.left);
      visit(inner.right);
    } else {
      out.push(inner);
    }
  };
  visit(e);
  return out;
}

// ---------------------------------------------------------------------------
// Capability `filter` predicates (`filter <expr>` → AggregateIR.contextFilters)
// are NOT rendered per read.  MikroORM has global query filters: the read scope
// of an aggregate is declared once on its `EntitySchema` as named
// `default: true` filters (mikroorm-schema-filters.ts), which the ORM applies
// to every `find` / `count` / `nativeUpdate` / `nativeDelete`.  This file only
// supplies the predicate lowering those filters (and each find's own `where`)
// share: `whereToMikroFilter`, with `currentUser.<claim>` rendered against the
// caller of the read.
//
// A principal filter is not gated for FilterQuery-lowerability (the phase-⑦
// predicate gate skips it), so a shape that cannot lower reaches the schema
// emitter — and DROPPING a tenancy predicate is not a degraded read, it is NO
// tenant predicate, i.e. every tenant's rows on every read.  An unlowerable one
// therefore THROWS at generation; a crash there is the strictly safer failure.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Write-scope pre-guard (authorization / deny-write).
//
// The write guard (`rowScopeWriteGuard`) is the predicate an INSTANCE mutation's command load
// must satisfy when the write scope is strictly NARROWER than the read scope
// (an `allow write local` under a widened read, or a `deny write` carve-out).
// Every mutation route loads through `getById`, so that is where the narrowing
// is enforced: a row the caller may READ but not WRITE is indistinguishable
// from a missing one (404), and the ordinary `findById` read filter still
// hydrates the row afterwards.
//
// Byte-identical (plain `findById` + not-found throw) when the aggregate
// carries no narrowing.
// ---------------------------------------------------------------------------

/** The aggregate's write guard as a MikroORM FilterQuery object-literal
 *  string, or null when the write scope does not narrow the read scope. */

function mikroWriteScopeFilter(
  agg: EnrichedAggregateIR,
  aggs: readonly EnrichedAggregateIR[],
): string | null {
  const guard = rowScopeWriteGuard(agg, { split: true });
  if (!guard) return null;
  return whereToMikroFilter(guard.predicate, WORK_USER, agg, aggs);
}

/** The `getById` body lines for a QUERYABLE-COLUMN shape (relational /
 *  embedded): an existence pre-guard counting rows that match BOTH the id and
 *  the write scope, then the ordinary `findById` load. */

export function mikroGetByIdLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  idVar: string,
  rowClass: string,
): readonly string[] {
  const writeFilter = mikroWriteScopeFilter(agg, ctx.aggregates);
  // The entity's own filters apply to the count too, so it passes by what the load does.
  const guard = (ignoring: GetByIdForm["ignoring"]): string[] => {
    if (!writeFilter) return [];
    const passed = mikroFilterOption(agg, ctx.aggregates, ignoring);
    return [
      `    const inScope = await this.#query((em) => em.count(${rowClass}, { $and: [{ id: id as string }, ${writeFilter}] }${passed ? `, { ${passed} }` : ""}));`,
      `    if (inScope === 0) ${tsNotFoundThrow(agg.name, "id")}`,
    ];
  };
  return getByIdForms(agg, ctx, ({ get, find, ignoring }) => [
    `  async ${get}(id: ${idVar}): Promise<${storedRowType(agg, ctx)}> {`,
    ...guard(ignoring),
    `    const found = await this.${find}(id);`,
    `    if (!found) ${tsNotFoundThrow(agg.name, "id")}`,
    markAdmitted(agg, ctx),
    `  }`,
  ]);
}

/** The `getById` body lines for a BLOB shape (`shape: document`, event-sourced
 *  stream): neither has queryable columns, so the write scope is checked
 *  IN-APP over the loaded aggregate — the same place those shapes already
 *  evaluate their capability read filters. */

export function mikroBlobGetByIdLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  idVar: string,
): readonly string[] {
  const notFound = tsNotFoundThrow(agg.name, "id");
  // `deny write` → the in-app form is the constant `false`, so no row is ever
  // writable: answer not-found without loading (and without emitting the
  // `if (!(false))` a constant-condition lint would flag).
  if (writeScopeDeniesAll(agg)) {
    return getByIdForms(agg, ctx, ({ get }) => [
      `  async ${get}(id: ${idVar}): Promise<${storedRowType(agg, ctx)}> {`,
      `    // policy { deny write on ${agg.name} } — no row is in write scope.`,
      `    ${notFound}`,
      `  }`,
    ]);
  }
  const pred = documentWriteScopeBody(agg, "found");
  const bind =
    pred && rowScopeWriteGuard(agg, { split: true })?.usesPrincipal
      ? [`    const currentUser = ${WORK_USER};`]
      : [];
  return getByIdForms(agg, ctx, ({ get, find }) => [
    `  async ${get}(id: ${idVar}): Promise<${storedRowType(agg, ctx)}> {`,
    ...bind,
    `    const found = await this.${find}(id);`,
    `    if (!found) ${notFound}`,
    ...(pred ? [`    if (!(${pred})) ${notFound}`] : []),
    markAdmitted(agg, ctx),
    `  }`,
  ]);
}
