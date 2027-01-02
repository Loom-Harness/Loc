// ---------------------------------------------------------------------------
// Index-suggestion advisory lint (uniqueness-and-indexes.md §11, D-INDEX-SUGGEST).
//
// The compiler NEVER auto-derives a performance index from finders — an infra
// decision (write-amplification, cardinality, the composite a DBA actually
// wants) it can't see.  Instead it SUGGESTS: a column read on a filter path
// (`find ... where`, a reified `filter`, a `criterion` body, or a `retrieval`'s
// `where`) that has no covering leading-column index gets a
// `loom.index-suggestion` WARNING naming the fix — the author opts in via
// `resource index: [Entity.col]` (§3.2) if they agree.  Every spelling of one
// query counts: migrating a `find … where` to the criterion / retrieval form
// must not silently drop the advice.
//
// Delivery: a WARNING-severity `loom.index-suggestion` pushed onto the normal
// `validateLoomModel` diagnostics — the same IR-warning channel every surface
// already consumes (api → LSP squiggles / playground / `parse --json` /
// `generate --json`).  Warning-only, so it can't flip a report's `ok` or block
// generation (both are error-gated); `ddd parse` filters this code into a
// `Suggestions:` footer.  Nothing is ever auto-derived — the author opts in via
// `resource index: [Entity.col]` (§3.2) if they agree.
//
// Coverage (a column is "already indexed", so no suggestion) — LEADING column
// of any derived/declared index: an FK column, `tenant_id` (multi-tenancy
// 1b-tail derives it), the first column of a `unique (...)` key, or the first
// column of a manual `resource index:` spec.  Excludes boolean columns (a
// standalone btree rarely helps) and non-`kind: state` aggregates (no
// relational table).
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedSystemIR,
  ExprIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { loweredAggregate, loweredUniqueKey } from "../../types/lowered.js";
import { manualIndexObstacle } from "../../util/index-column.js";
import { listMembership } from "../../util/list-membership.js";
import { resolveResourceForAggregate } from "../../util/resolve-resource.js";
import { tenantFieldName } from "../../util/tenant-field.js";
import { hasTenantOwned } from "../../util/tenant-stance.js";
import { searchedFields } from "../../util/word-search.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { walkExpr } from "./shared.js";

const COMPARISONS: ReadonlySet<string> = new Set(["==", "!=", "<", "<=", ">", ">="]);

/** The field `e` reads as it is stored: `this.<field>`, or its bare name. */
function storedField(e: ExprIR): string | undefined {
  if (e.kind === "paren") return storedField(e.inner);
  if (e.kind === "member" && e.receiver.kind === "this") return e.member;
  return e.kind === "ref" && e.refKind === "this-prop" ? e.name : undefined;
}

/** The fields a filter predicate (a find `where`, a reified `filter`, a `criterion`
 *  body or a `retrieval` `where`) compares as they are stored, or looks up in a list.
 *  A field read through a function (`this.title.contains(q)` is `strpos(title, …)`) or
 *  an operator is not one: an index on the column holds the column's values. */
function collectFilterColumns(expr: ExprIR | undefined, out: Set<string>): void {
  const add = (e: ExprIR): void => {
    const field = storedField(e);
    if (field) out.add(field);
  };
  walkExpr(expr, (n) => {
    if (n.kind === "binary" && COMPARISONS.has(n.op)) {
      add(n.left);
      add(n.right);
    }
    const listed = listMembership(n);
    if (listed) add(listed.value);
  });
}

/** The field lists the searches of a predicate read (`matches(q, title, note)`),
 *  by their names joined.  One over a row an `exists` binds is left out. */
function collectSearches(expr: ExprIR | undefined, out: Map<string, string[]>): void {
  walkExpr(expr, (n) => {
    const searched = searchedFields(n);
    if (searched.length === 0 || searched.some((f) => f.row)) return;
    const names = searched.map((f) => f.field);
    out.set(names.join(), names);
  });
}

/** The fields whose column already leads a derived or declared index of this
 *  aggregate's root table: every `X id` field, the tenant field, each
 *  `unique (...)` key's first, each manual `resource index:` first (for a spec
 *  targeting this aggregate). */
function coveredFields(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  sys: EnrichedSystemIR,
): Set<string> {
  const covered = new Set<string>();
  // Every `X id` field is indexed by the migrations builder.
  for (const f of agg.fields) {
    if (baseType(f.type).kind === "id") covered.add(f.name);
  }
  // The tenant field leads the tenant read index.
  if (hasTenantOwned(agg)) covered.add(tenantFieldName(agg));
  for (const uk of agg.uniqueKeys ?? []) {
    const first = loweredUniqueKey(uk).columns[0];
    if (first) covered.add(first);
  }
  const ds = resolveResourceForAggregate(agg, ctx, sys);
  for (const mi of ds?.manualIndexes ?? []) {
    if (mi.entity === agg.name && mi.columns[0] && !mi.search) covered.add(mi.columns[0]);
  }
  return covered;
}

function baseType(t: TypeIR): TypeIR {
  return t.kind === "optional" ? t.inner : t;
}

/** Does this `of <T>` candidate type name the given aggregate?  A criterion
 *  over `of bool` (a pure ambient predicate) has no candidate and never
 *  matches. */
function candidateIs(t: TypeIR, aggName: string): boolean {
  const b = baseType(t);
  return b.kind === "entity" && b.name === aggName;
}

/** A boolean column is a poor standalone-index candidate (low selectivity) —
 *  never suggested; a partial/composite there is a human call. */
function isBooleanField(t: TypeIR): boolean {
  const b = baseType(t);
  return b.kind === "primitive" && b.name === "bool";
}

export function validateIndexSuggestions(sys: EnrichedSystemIR, diags: LoomDiagnostic[]): void {
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      const repoByAgg = new Map(ctx.repositories.map((r) => [r.aggregateName, r] as const));
      for (const agg of ctx.aggregates) {
        // Only a relational state table has btree indexes to suggest.  Skip
        // event-sourced / document / abstract aggregates.
        if (agg.isAbstract || agg.persistedAs === "eventLog" || agg.savingShape === "document") {
          continue;
        }
        const ds = resolveResourceForAggregate(agg, ctx, sys);
        if (ds && ds.kind !== "state") continue;

        // Filter columns: every finder's `where` + the aggregate's reified
        // filters (capability + hand-written), read on every / some read —
        // PLUS the criterion / retrieval spelling of the same query.  A
        // `find … where` migrated to `criterion` + `retrieval` (the migration
        // `loom.list-find-removed` asks for) filters the same
        // columns, so it must keep earning the same suggestion; scanning finds
        // alone made the advice vanish on the migration the tool told you to
        // make (audit 2026-09-10 §D7).
        const filterColumns = new Set<string>();
        const searches = new Map<string, string[]>();
        for (const find of repoByAgg.get(agg.name)?.finds ?? []) {
          collectFilterColumns(find.filter, filterColumns);
          collectSearches(find.filter, searches);
        }
        for (const f of loweredAggregate(agg).contextFilters)
          collectFilterColumns(f, filterColumns);
        for (const crit of ctx.criteria) {
          if (!candidateIs(crit.targetType, agg.name)) continue;
          const { body } = crit;
          collectFilterColumns(body, filterColumns);
          collectSearches(body, searches);
        }
        for (const ret of ctx.retrievals) {
          if (!candidateIs(ret.targetType, agg.name)) continue;
          collectFilterColumns(ret.where, filterColumns);
          collectSearches(ret.where, searches);
        }

        const covered = coveredFields(agg, ctx, sys);
        const resourceName = ds?.name;
        const voNames = new Set(mod.contexts.flatMap((c) => c.valueObjects.map((v) => v.name)));

        // Deterministic order (declared field order) so output is stable.
        for (const f of agg.fields) {
          if (!filterColumns.has(f.name)) continue;
          if (isBooleanField(f.type)) continue;
          if (covered.has(f.name)) continue;
          // Never suggest an `index:` entry the validator would refuse.
          if (manualIndexObstacle(agg, agg.name, f, voNames, ctx.aggregates)) continue;
          diags.push({
            severity: "warning",
            code: "loom.index-suggestion",
            message: diagMessage("loom.index-suggestion", {
              name: agg.name,
              fName: f.name,
              resource: resourceName,
            }),
            source: `${ctx.name}/${agg.name}`,
            origin: agg.origin,
          });
        }
        // A search is served by the index over the same fields in the same order.
        const indexed = new Set(
          (ds?.manualIndexes ?? [])
            .filter((mi) => mi.search && mi.entity === agg.name)
            .map((mi) => mi.columns.join()),
        );
        for (const [key, fields] of searches) {
          const stored = fields.map((name) => agg.fields.find((f) => f.name === name));
          if (indexed.has(key)) continue;
          if (
            stored.some((f) => !f || manualIndexObstacle(agg, agg.name, f, voNames, ctx.aggregates))
          )
            continue;
          diags.push({
            severity: "warning",
            code: "loom.index-suggestion",
            message: diagMessage("loom.index-suggestion#search", {
              name: agg.name,
              fields: fields.join(", "),
              resource: resourceName,
            }),
            source: `${ctx.name}/${agg.name}`,
            origin: agg.origin,
          });
        }
      }
    }
  }
}
