// The row-level authorization fact: `rowScope`, `composeRowScope`,
// `authzTruth`, `systemAdmits`, and the per-restriction form a reader renders
// (`rowScopeRestrictions`, `rowScopeDiscriminator`), and the write-access
// carve-out a command load adds on top of the read (`rowScopeWriteGuard`).  Backends read it here;
// the composition is in `src/ir/util/row-scope.ts`, which enrichment also uses
// to store the composite it renders, and the per-restriction derivation is in
// `src/ir/enrich/read-scope.ts`.
//
// A reader that renders the scope as ONE predicate takes
// `composeRowScope(rowScope(…))`.  A reader whose target applies restrictions
// one at a time — a named ORM filter per capability, so `ignoring X` can switch
// one off, or a TPH root hosting each subtype's own restrictions behind its
// discriminator — takes `rowScopeRestrictions`: the same scope, split at the
// `contextFilters` boundaries, its tenancy restriction being the composite
// above.  `rowScopeDiscriminator` is the TPH `kind` a read is scoped by and a
// write stamps.  No emitter calls `readScopeFor` itself
// (`test/system/row-scope-census.test.ts`), and the stored filters the fact is
// built from are not on the type an emitter holds (`../types/lowered.ts`).

import {
  type ReadBypass,
  type ReadScope,
  readDiscriminator,
  readScopeFor,
} from "../enrich/read-scope.js";
import type { AggregateIR, BoundedContextIR, ExprIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { exprUsesCurrentUser } from "../types/queries.js";
import type { AggPool } from "../util/inheritance.js";
import { isDenyFilter } from "../util/tenant-stance.js";
import { walkExprDeep } from "../util/walk.js";

export {
  type GuardedReadRestriction,
  hasIgnoring,
  ignoringDrops,
  type ReadBypass,
  type ReadRestriction,
  type ReadRestrictionKind,
  type ReadScope,
  readDiscriminator,
  readFilterRestrictions,
} from "../enrich/read-scope.js";
export * from "../util/row-scope.js";

/** The restrictions one read of `agg` (resolved within its context's aggregate
 *  `pool`) applies, in application order, with the read's `ignoring` clause
 *  applied: the TPH discriminator, then every filter root-most ancestor first.
 *  For a TPH root, `subtypeRestrictions` carries each concrete's own
 *  restrictions, root-hosted and discriminator-guarded.
 *
 *  `split` (a live backend) gives the tenancy restriction as two, the tenant
 *  floor and the caller's reach: `ignoring tenantOwned` drops the floor alone. */
export function rowScopeRestrictions(
  agg: AggregateIR,
  pool: AggPool,
  opts: { ignoring?: ReadBypass; split?: boolean } = {},
): ReadScope {
  return readScopeFor(agg, pool, opts);
}

/** The caller conditions under which a read of folded projection `projection`
 *  (declared in `ctx`) drops its tenant floor: the `when` of every
 *  `allow crossTenant on <projection> when …` rung.  A caller one admits reads
 *  every tenant's fold rows; every other caller keeps the floor. */
export function foldReadRungs(
  projection: string,
  ctx: Pick<BoundedContextIR, "policyReadLevels">,
): ExprIR[] {
  return (ctx.policyReadLevels ?? []).flatMap((l) =>
    l.aggregate === projection && l.level === "crossTenant" && l.when ? [l.when] : [],
  );
}

/** The TPH discriminator a read of `agg` is scoped by and a write of it stamps,
 *  or undefined when `agg` has a table of its own. */
export function rowScopeDiscriminator(agg: AggregateIR, pool: AggPool): string | undefined {
  return readDiscriminator(readScopeFor(agg, pool));
}

/** The predicate an INSTANCE mutation's command load must satisfy on top of
 *  the read scope it already applies. */
export interface WriteGuard {
  predicate: ExprIR;
  /** The write scope admits no row (`policy { deny write on X }`): the guard is
   *  the constant false, so a command load answers not-found unloaded. */
  deniesAll: boolean;
  /** The guard compares a principal claim, so the emitting load needs the
   *  request principal in scope. */
  usesPrincipal: boolean;
}

/** The write-access carve-out on `agg`, or undefined when a write of a row is
 *  scoped exactly as its read. */
export function rowScopeWriteGuard(
  agg: AggregateIR,
  opts: { split?: boolean } = {},
): WriteGuard | undefined {
  const stored = loweredAggregate(agg).writeScopeFilter;
  if (stored === undefined) return undefined;
  // `deny` replaces the whole write scope after the rules are composed.
  const predicate =
    (opts.split && !isDenyFilter(stored) ? agg.rowScopeSplit?.write : undefined) ?? stored;
  return {
    predicate,
    deniesAll: isDenyFilter(predicate),
    usesPrincipal: exprUsesCurrentUser(predicate),
  };
}

/** The `filter`s `agg` declares by hand, apart from the caller's reach: the
 *  ones a row a conformance probe seeds has to satisfy.  A part of the row
 *  scope, so no emitter renders it. */
export function handWrittenRowFilters(agg: AggregateIR): ExprIR[] {
  const stored = loweredAggregate(agg);
  return stored.contextFilters.filter(
    (_, i) => stored.contextFilterOrigins[i] === undefined && i !== stored.reachSlot,
  );
}

/** The aggregates a row filter or a row rule of `contexts` asks about through
 *  `exists`: their rows decide whose rows a caller has. */
export function aggregatesAskedByScopes(contexts: readonly BoundedContextIR[]): Set<string> {
  const asked = new Set<string>();
  for (const c of contexts) {
    const scopes = [
      ...c.aggregates.flatMap((a) => loweredAggregate(a).contextFilters ?? []),
      ...c.policyRowRules.map((r) => r.where),
      ...[...c.policyReadLevels, ...c.policyWriteLevels].map((l) => l.where),
    ];
    for (const s of scopes)
      walkExprDeep(s, (e) => {
        if (e.kind === "exists") asked.add(e.aggregate);
      });
  }
  return asked;
}
