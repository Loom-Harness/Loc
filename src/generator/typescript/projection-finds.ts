// ---------------------------------------------------------------------------
// Query-time `projection`s sourced from an aggregate synthesise a repository
// read — `repo.<projName>(<params>)` returns the filtered aggregate rows the
// projection route then follows (`join`) + projects (`select`).  The method
// is named after the projection (the `stem` of its type name), so the routes
// that call it and every builder that defines it spell it alike.
//
// The find carries the projection's OWN parameters: inlining `where:
// OwnedBy(o)` substitutes the criterion's body with the projection's parameter
// `o`, so the filter references a name only a parameterised method binds — a
// parameterless method reads a free variable (`TS2304` on node, a JPQL `:o`
// with no `@Param` on java), and an unused parameter returns unfiltered rows.
//
// EVERY TypeScript repository builder must emit these, whatever its persistence
// adapter or saving shape: the projection query routes call the method BY NAME
// (`repo.articleTitles()`), so a builder that skips them emits a project that
// does not compile ("Property 'articleTitles' does not exist on type
// '<Agg>Repository'").  The one synthesis lives here and every builder reads
// it; reusing the `FindIR` shape means each builder's find-method emitter
// (predicate lowering, capability-filter AND, hydration) applies for free.
//
// A projection `from <abstract base>` has no table-owning repository to read
// through: each concrete of the base's polymorphic read synthesises the find
// (so its whole read scope and the `ignoring` clause apply to it), and the base
// reader merges them (`base-reader-builder.ts`).
//
// A projection of a SIBLING context reads through the same repository: the find
// is synthesised where the aggregate is declared, so its read scope applies as
// it does to a projection declared beside it.
// ---------------------------------------------------------------------------

import { polymorphicReadFor } from "../../ir/enrich/read-scope.js";
import { projectionQueryParams } from "../../ir/plan/projection-params.js";
import type { EnrichedBoundedContextIR, FindIR, TypeIR } from "../../ir/types/loom-ir.js";
import { isQueryTimeProjection, PLAIN_FIND_FLAGS } from "../../ir/types/loom-ir.js";
import { pagedListReads } from "../../ir/util/paged-run.js";
import { groupedAggregates, wholeTableAggregates } from "../../ir/util/projection-aggregate.js";
import { tsProjectionFind, tsProjectionPageFind } from "../_symbols/plan.js";
import { hostedContextsBeside } from "./repository-find-predicate.js";

/** The synthesised repository finds for every query-time projection in `ctx`
 *  sourced from the aggregate named `aggName`, in declaration order.  A
 *  projection a paged handler reads also gets `<proj>Page`, the paged find over
 *  the same rows; an abstract base has none, its page being cut from the merged
 *  reads of its concretes. */
export function synthProjectionFinds(aggName: string, ctx: EnrichedBoundedContextIR): FindIR[] {
  const bases = new Set<string | undefined>(
    ctx.aggregates
      .filter((base) =>
        polymorphicReadFor(base, ctx.aggregates)?.variants.some((v) => v.aggregate === aggName),
      )
      .map((base) => base.name),
  );
  const isBase = ctx.aggregates.some((a) => a.name === aggName && a.isAbstract);
  const readers = [
    { ctx, projections: ctx.projections ?? [] },
    ...hostedContextsBeside(ctx.name).map((c) => ({
      ctx: c,
      projections: (c.projections ?? []).filter((p) => p.query?.sourceContext === ctx.name),
    })),
  ];
  return readers.flatMap(({ ctx: reader, projections }) => {
    const paged = pagedListReads(reader).projections;
    return projections
      .filter(
        (p) =>
          isQueryTimeProjection(p) && (p.query?.source === aggName || bases.has(p.query?.source)),
      )
      .flatMap((p): FindIR[] => {
        const row: TypeIR = { kind: "entity", name: aggName, declKind: "aggregate" };
        const read = {
          ...PLAIN_FIND_FLAGS,
          params: [...projectionQueryParams(p, reader)],
          filter: p.query?.filter,
          bypassAll: p.query?.bypassAll,
          bypassCaps: p.query?.bypassCaps,
        };
        const whole: FindIR = {
          ...read,
          name: tsProjectionFind(p.name),
          returnType: { kind: "array", element: row },
        };
        // A whole-table or grouped aggregation reads its table, not the repository.
        const rowsRead = !wholeTableAggregates(p) && !groupedAggregates(p);
        return paged.has(p.name) && rowsRead && p.query?.source === aggName && !isBase
          ? [
              whole,
              {
                ...read,
                name: tsProjectionPageFind(p.name),
                returnType: { kind: "genericInstance", ctor: "paged", arg: row },
              },
            ]
          : [whole];
      });
  });
}
