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
import { columnNamed, columnOf } from "../../util/column-name.js";
import { manualIndexObstacle } from "../../util/index-column.js";
import { resolveDataSourceForAggregate } from "../../util/resolve-datasource.js";
import { hasTenantOwned } from "../../util/tenant-stance.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { walkExpr } from "./shared.js";

/** Aggregate-field names read as `this.<field>` anywhere in a filter
 *  predicate (a find `where`, a reified `filter`, a `criterion` body or a
 *  `retrieval` `where`) — the columns a query filters on. */
function collectFilterColumns(expr: ExprIR | undefined, out: Set<string>): void {
  walkExpr(expr, (n) => {
    if (n.kind === "member" && n.receiver.kind === "this") out.add(n.member);
    else if (n.kind === "ref" && n.refKind === "this-prop") out.add(n.name);
  });
}

/** The snake-cased LEADING columns already covered by a derived or declared
 *  index for this aggregate's root table — FK columns, `tenant_id`, each
 *  `unique (...)` key's first column, each manual `resource index:` first
 *  column (for a spec targeting this aggregate). */
function coveredColumns(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  sys: EnrichedSystemIR,
): Set<string> {
  const covered = new Set<string>();
  // FK columns — every `X id` field is auto-indexed by the migrations builder.
  for (const f of agg.fields) {
    if (baseType(f.type).kind === "id") covered.add(columnOf(f));
  }
  // `tenant_id` — derived on every tenantOwned aggregate (multi-tenancy 1b-tail).
  if (hasTenantOwned(agg)) covered.add("tenant_id");
  // `unique (...)` leading columns (§4) + manual `resource index:` leading
  // columns targeting this aggregate (§3.2).
  for (const uk of agg.uniqueKeys ?? []) {
    const first = loweredUniqueKey(uk).columns[0];
    if (first) covered.add(columnNamed(agg.fields, first));
  }
  const ds = resolveDataSourceForAggregate(agg, ctx, sys);
  for (const mi of ds?.manualIndexes ?? []) {
    if (mi.entity === agg.name && mi.columns[0])
      covered.add(columnNamed(agg.fields, mi.columns[0]));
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
        const ds = resolveDataSourceForAggregate(agg, ctx, sys);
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
        for (const find of repoByAgg.get(agg.name)?.finds ?? []) {
          collectFilterColumns(find.filter, filterColumns);
        }
        for (const f of loweredAggregate(agg).contextFilters)
          collectFilterColumns(f, filterColumns);
        for (const crit of ctx.criteria) {
          if (candidateIs(crit.targetType, agg.name))
            collectFilterColumns(crit.body, filterColumns);
        }
        for (const ret of ctx.retrievals) {
          if (candidateIs(ret.targetType, agg.name)) collectFilterColumns(ret.where, filterColumns);
        }

        const covered = coveredColumns(agg, ctx, sys);
        const resourceName = ds?.name;
        const voNames = new Set(mod.contexts.flatMap((c) => c.valueObjects.map((v) => v.name)));

        // Deterministic order (declared field order) so output is stable.
        for (const f of agg.fields) {
          if (!filterColumns.has(f.name)) continue;
          if (isBooleanField(f.type)) continue;
          if (covered.has(columnOf(f))) continue;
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
      }
    }
  }
}
