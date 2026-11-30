import { type ReadOrderTerm, readSortFor } from "../../ir/enrich/read-scope.js";
import { domainFindShape, singleReadOrder } from "../../ir/plan/index.js";
import { codePointSortFields } from "../../ir/plan/sort-order.js";
import type {
  BoundedContextIR,
  EnrichedAggregateIR,
  FindIR,
  RepositoryIR,
  RetrievalIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import type { AggPool } from "../../ir/util/inheritance.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { canEmitToExpressionFor } from "./criteria-emit.js";
import { bypassedFilterNames, hasNonBypassableFilter } from "./emit/efcore.js";
import { csLocalNamer, csReadOwnParams } from "./local-names.js";
import { collectCsExprUsings, csSortComparer, renderCsExpr } from "./render-expr.js";
import { csFindAbsentException } from "./wire-policy-cs.js";

const N = DOMAIN_NAMES.csharp;

/** The `.IgnoreQueryFilters(…)` clause for an `ignoring`-bearing read
 *  (named-filter-bypass.md §11), inserted on the `_db.<Set>` IQueryable BEFORE
 *  the `.Where(...)`.  `ignoring *` → the parameterless overload (drop every
 *  query filter); `ignoring <Cap>` → `IgnoreQueryFilters(["Name1", …])` for the
 *  EF filters the bypassed capabilities contributed.  Returns "" when nothing
 *  is bypassed (a `*` on a filterless aggregate is a harmless no-op).
 *
 *  The parameterless overload drops EVERY query filter, so it is only safe
 *  when the aggregate carries no NON-bypassable filter.  A `policy { deny on X }`
 *  carve-out is exactly that: `ignoring *` must not lift the always-false
 *  sentinel, so the bypassable filters are enumerated by name instead. */
export function ignoreFiltersClause(
  agg: EnrichedAggregateIR,
  pool: AggPool,
  bypass: { bypassAll?: boolean; bypassCaps?: string[] },
): string {
  const wildcard = bypass.bypassAll;
  if (wildcard && !hasNonBypassableFilter(agg, pool)) return ".IgnoreQueryFilters()";
  const names = bypassedFilterNames(agg, pool, bypass);
  if (names.length === 0) return "";
  return `.IgnoreQueryFilters([${names.map((n) => JSON.stringify(n)).join(", ")}])`;
}

// ---------------------------------------------------------------------------
// Repository find-method bodies.
//
// Two paths:
//   - Explicit `where Expression` clause on the find — render the IR
//     expression in a LINQ predicate context (`x => …`).  The standard
//     C# expression renderer accepts a `thisName` in its context, so
//     `this.Status` becomes `x.Status` automatically.
//   - No `where` — convention-based equality: each parameter is matched
//     to an aggregate property with the same name (or `<name>Id` →
//     `<name>` if the param's name strips an `Id` suffix), and an
//     `&&`-conjunction is emitted.
// ---------------------------------------------------------------------------

export function buildFindBodies(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: BoundedContextIR,
): Array<{
  name: string;
  ignoreClause: string;
  filterClause: string;
  orderClause: string;
  projectionClause: string;
}> {
  if (!repo) return [];
  return repo.finds.map((raw) => {
    const find = domainFindShape(raw, agg.name);
    const order = singleReadOrder(find);
    return {
      name: find.name,
      ignoreClause: ignoreFiltersClause(agg, ctx.aggregates, find),
      filterClause: filterClauseFor(find, agg, ctx),
      // The row a first-match read answers; a server-side read only — the
      // in-memory document read orders its whole set itself.
      orderClause: order
        ? renderCsOrderTerms(order, csLocalNamer(find.params.map((p) => p.name))("x"))
        : "",
      projectionClause: projectionClauseFor(
        find.returnType,
        csReadOwnParams(find.params.map((p) => p.name)).ct,
      ),
    };
  });
}

/** Namespaces the find-filter predicates of `repo` reach into (e.g.
 *  System.Text.RegularExpressions for a `where … matches …` find) — the
 *  repository-impl emitter declares these as `using`s.  Pure mirror of
 *  what `filterClauseFor` renders. */
export function collectFindBodyUsings(
  repo: RepositoryIR | undefined,
  into: Set<string>,
  /** Project root namespace — a find `where` may call a `domainService`, which
   *  needs `${ns}.Domain.Services` on the repository impl. */
  ns: string,
): Set<string> {
  for (const find of repo?.finds ?? []) {
    if (find.filter) collectCsExprUsings(find.filter, into, ns);
  }
  return into;
}

/** LINQ clause fragments for a `retrieval`'s `Run<Name>Async` method
 *  (retrieval.md): the `where` predicate, the `sort` ordering, and the
 *  default-whole projection.  Paging (`Skip`/`Take`) is spliced from the
 *  call-site `page` argument by the impl emitter, not here. */
export function buildRetrievalBodies(
  agg: EnrichedAggregateIR,
  retrievals: RetrievalIR[],
  ctx: BoundedContextIR,
): Array<{ name: string; whereClause: string; orderByClause: string }> {
  return retrievals.map((r) => ({
    name: r.name,
    whereClause: retrievalWhereClause(r, agg, ctx),
    orderByClause: orderByClauseFor(r, codePointSortFields(agg.fields)),
  }));
}

/** A retrieval's `.Where(...)` clause.  When the `where` is exactly a named
 *  criterion with an emitted reified class, consume its
 *  `ToExpression()` — `.Where(new XCriterion(args).ToExpression())` — so the
 *  query is the reified Specification rather than an inlined predicate.
 *  Composed / anonymous / non-eligible `where`s fall back to the inline
 *  `x => …` form (byte-identical to before). */
function retrievalWhereClause(
  r: RetrievalIR,
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
): string {
  if (r.criterionRef && canEmitToExpressionFor(r.criterionRef.name, ctx, agg.name)) {
    const args = r.criterionRef.args
      .map((a) => renderCsExpr(a, { thisName: "x", agg, efQuery: true }))
      .join(", ");
    return `.Where(new ${N.type(r.criterionRef.name)}Criterion(${args}).ToExpression())`;
  }
  // The lambda parameter yields to a same-named retrieval param, which the
  // predicate reads (`x => x.Name == x` would compare the row to itself).
  const x = csLocalNamer(r.params.map((p) => p.name))("x");
  return `.Where(${x} => ${renderCsExpr(r.where, { thisName: x, agg, efQuery: true })})`;
}

/** `.OrderBy(x => x.Col)[.ThenBy…]` for a retrieval's sort terms plus the
 *  `id` tie-break, or `.OrderBy(x => x.Id)` when unsorted (`readSortFor`).
 *  Only the first path segment is used in v1 (a direct column), matching the
 *  Hono emitter + validateRetrievals gating. */
function orderByClauseFor(r: RetrievalIR, codePoint: ReadonlySet<string>): string {
  // The lambda parameter yields to a same-named retrieval param, as the
  // `where` lambda does (a param `x` would otherwise be shadowed).
  const x = csLocalNamer(r.params.map((p) => p.name))("x");
  return renderOrderBy(readSortFor(r.sort), x, codePoint);
}

/** The declared sort terms alone (empty when unsorted) — for an in-memory
 *  read over rehydrated aggregates, whose typed id is not guaranteed
 *  comparable, so it takes no `id` tie-break.  `x` is the lambda parameter.
 *  A root field compares by the one sort order (`src/ir/plan/sort-order.ts`)
 *  through its comparer; LINQ's sort is stable. */
export function inMemoryOrderByClauseFor(
  r: RetrievalIR,
  x: string,
  agg: { fields: readonly { name: string; type: TypeIR }[] },
): string {
  return r.sort
    .map((s, i) => {
      const field = s.path[0]!.name;
      const comparer =
        s.path.length === 1
          ? csSortComparer(agg.fields.find((f) => f.name === field)?.type)
          : undefined;
      const method =
        i === 0
          ? s.direction === "desc"
            ? "OrderByDescending"
            : "OrderBy"
          : s.direction === "desc"
            ? "ThenByDescending"
            : "ThenBy";
      return `.${method}(${x} => ${x}.${N.prop(field)}${comparer ? `, ${comparer}` : ""})`;
    })
    .join("");
}

function renderOrderBy(
  terms: RetrievalIR["sort"],
  x: string,
  codePoint: ReadonlySet<string> = new Set(),
): string {
  return renderCsOrderTerms(
    terms.map((s) => ({ field: s.path[0]!.name, direction: s.direction })),
    x,
    false,
    codePoint,
  );
}

/** `.OrderBy(x => x.Col)[.ThenBy…]` for a list of order terms over the
 *  candidate's own columns.  `x` is the lambda parameter; `continued` renders
 *  every term as a `ThenBy`, after an order the query already has. */
export function renderCsOrderTerms(
  terms: readonly ReadOrderTerm[],
  x: string,
  continued = false,
  /** Text / enum columns, sorted by code point (`COLLATE "C"`, the one sort
   *  order — `src/ir/plan/sort-order.ts`).  Server-side reads only: an
   *  in-memory read passes none. */
  codePoint: ReadonlySet<string> = new Set(),
): string {
  return terms
    .map((s, i) => {
      const col = csOrderKey(x, s.field, codePoint);
      const method =
        i === 0 && !continued
          ? s.direction === "desc"
            ? "OrderByDescending"
            : "OrderBy"
          : s.direction === "desc"
            ? "ThenByDescending"
            : "ThenBy";
      return `.${method}(${x} => ${col})`;
    })
    .join("");
}

/** The ORDER BY key for a column, collated by code point when it is text. */
export function csOrderKey(x: string, field: string, codePoint: ReadonlySet<string>): string {
  const col = `${x}.${N.prop(field)}`;
  return codePoint.has(field)
    ? `global::Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate(global::Microsoft.EntityFrameworkCore.EF.Functions, ${col}, "C")`
    : col;
}

/** Namespaces a retrieval's `where` predicates reach into — same role as
 *  `collectFindBodyUsings` for finds. */
export function collectRetrievalBodyUsings(
  retrievals: RetrievalIR[],
  into: Set<string>,
  /** Project root namespace — see `collectFindBodyUsings`. */
  ns: string,
): Set<string> {
  for (const r of retrievals) collectCsExprUsings(r.where, into, ns);
  return into;
}

function filterClauseFor(find: FindIR, agg: EnrichedAggregateIR, ctx?: BoundedContextIR): string {
  // The predicate lambda's parameter yields to a same-named find param, which
  // the predicate reads (`x => x.Name == x` would compare the row to itself).
  const x = csLocalNamer(find.params.map((p) => p.name))("x");
  // A `where` that is exactly a named, eligible criterion consumes its
  // reified `ToExpression` (symmetric to the retrieval path).
  if (ctx && find.criterionRef && canEmitToExpressionFor(find.criterionRef.name, ctx, agg.name)) {
    const args = find.criterionRef.args
      .map((a) => renderCsExpr(a, { thisName: "x", agg, efQuery: true }))
      .join(", ");
    return `.Where(new ${N.type(find.criterionRef.name)}Criterion(${args}).ToExpression())`;
  }
  if (find.filter) {
    // `agg` is threaded so the renderer can resolve a
    // `this.<refColl>.contains(param)` predicate to its
    // AssociationIR and emit a join-table subquery.  See
    // `render-expr.ts:renderMethodCall`.
    return `.Where(${x} => ${renderCsExpr(find.filter, { thisName: x, agg, efQuery: true })})`;
  }
  return "";
}

function projectionClauseFor(t: TypeIR, ct: string): string {
  if (t.kind === "array") return `.ToListAsync(${ct})`;
  if (t.kind === "optional") return `.FirstOrDefaultAsync(${ct})`;
  // A NON-optional single find has no absent representation, so an empty result
  // set is the domain not-found rung — the `?? throw` idiom this backend already
  // uses for the same situation in a workflow body, landing on the
  // `DomainExceptionFilter`'s `AggregateNotFoundException` arm and the 404 the
  // shared table declares for `findSingle`.
  //
  // NOT `.FirstAsync(cancellationToken)`, which throws EF's
  // `InvalidOperationException("Sequence contains no elements")` — no filter arm
  // matches it, so the route answers 500 where node/java/python answer 404 and
  // elixir answers `200 null`.  A four-way split on a route all five agree
  // about on the happy path, invisible to the wire differential (it GETs
  // collections) and to the corpus (no case reads a single find that misses).
  // `"not_found"` is the canonical find-miss detail token on every backend
  // (RS-27 scopes the by-id sentence out of a find).
  return `.FirstOrDefaultAsync(${ct}) ?? throw ${csFindAbsentException()}`;
}
