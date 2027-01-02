// `policy {}` level rules and row rules → each aggregate's read and write scope
// (D-SHARING).
//
// Per aggregate and per access, visibility composes as
//
//     scope = reach ∨ share₁ ∨ … ∨ (reach' ∧ crossTenant₁) ∨ …   (then `deny`)
//     reach = ⋁ᵢ (whenᵢ ∧ levelᵢ ∧ whereᵢ)
//
// with no level rule the reach is `local`.  `local` is the tenant floor the
// `tenantOwned` capability contributes; `own` is that floor AND
// `this.createdBy == currentUser.id`; a level rule's `where` narrows its arm
// further.  A caller no `when` admits reaches nothing — only a share shows
// them a row.
//
// READ: the composite replaces the `tenantOwned` entry of `contextFilters` (on
// the registry, its self-scope entry) in place, keeping its origin, so an
// `ignoring` clause drops the whole tenant scope exactly as it dropped the bare
// floor.
//
// An aggregate outside tenancy has no entry to replace: its floor is every row,
// so its reach is appended as a filter of its own (`AggregateIR.reachSlot`)
// with no origin, which no `ignoring` drops.
//
// WRITE: the write composite becomes `writeScopeFilter`.  Every command load
// applies the read scope AND the write scope, so a row a read rule opens is
// still out of write reach unless a write rule (or the write default) admits it
// — which is why an aggregate with any read row rule gets an explicit write
// scope even when it declares no write rule — and a row a write rule names is
// writable only while it is also readable.
//
// A live backend renders the split form instead (`rowScopeSplit`): the frozen
// ones apply the tenancy term as one filter, so `ignoring tenantOwned` drops the
// caller's reach there with the floor, and the system principal has none.
//
// The composition itself is the plan fact `rowScope` / `composeRowScope`
// (`src/ir/plan/row-scope.ts`); this pass stores its rendering where the
// backends read it, and keeps the floor it replaced as `tenancyFloor`.  An
// aggregate in an inheritance hierarchy is left untouched — its scope is
// hosted on the root, and phase ⑦ refuses the rule
// (`loom.policy-scope-inheritance-unsupported`).  Byte-neutral for every
// aggregate whose rules are only unconditional, unnarrowed `allow [write] local`.

import type {
  EnrichedBoundedContextIR,
  EnrichedSubdomainIR,
  SystemIR,
  TypeIR,
} from "../types/loom-ir.js";
import { type LoweredAggregateIR, loweredAggregate } from "../types/lowered.js";
import { denyLines } from "../util/policy-lines.js";
import {
  composeRowScope,
  isPolicyShaped,
  joinRowScope,
  principalIdType,
  rowScope,
  splitRowScope,
  tenancySlot,
} from "../util/row-scope.js";

export { OWN_CREATOR_FIELD } from "../util/row-scope.js";

export function applyPolicyScopes(m: EnrichedSubdomainIR, sys: SystemIR): EnrichedSubdomainIR {
  const any = m.contexts.some(
    (c) =>
      (c.policyRowRules ?? []).length > 0 ||
      [...(c.policyReadLevels ?? []), ...(c.policyWriteLevels ?? [])].some(
        (l) => l.level !== "local" || l.when !== undefined || l.where !== undefined,
      ),
  );
  if (!any) return m;
  const idType = principalIdType(sys);
  return { ...m, contexts: m.contexts.map((ctx) => composeContext(ctx, idType)) };
}

function composeContext(ctx: EnrichedBoundedContextIR, idType: TypeIR) {
  const policy = {
    policyReadLevels: ctx.policyReadLevels ?? [],
    policyWriteLevels: ctx.policyWriteLevels ?? [],
    policyRowRules: ctx.policyRowRules ?? [],
    policyDenies: denyLines(ctx),
  };
  return {
    ...ctx,
    aggregates: ctx.aggregates.map((agg) => {
      // Idempotent: every aggregate this pass composes leaves with a write
      // scope or a reach of its own (and only `deny`, which runs after it, sets one otherwise), so a
      // second enrichment finds the composite in place and keeps it.
      if (loweredAggregate(agg).writeScopeFilter !== undefined || agg.reachSlot !== undefined)
        return agg;
      const read = rowScope(agg, "read", policy, idType);
      const write = rowScope(agg, "write", policy, idType);
      if (!isPolicyShaped(read) && !isPolicyShaped(write)) return agg;
      const readSplit = splitRowScope(read);
      const writeSplit = splitRowScope(write);
      const slot = tenancySlot(agg);
      if (slot === undefined) {
        return {
          ...agg,
          ...(readSplit
            ? ({
                contextFilters: [...loweredAggregate(agg).contextFilters, readSplit.reach],
                contextFilterRefs: [...loweredAggregate(agg).contextFilterRefs, undefined],
                contextFilterOrigins: [...loweredAggregate(agg).contextFilterOrigins, undefined],
                reachSlot: loweredAggregate(agg).contextFilters.length,
              } satisfies Partial<LoweredAggregateIR>)
            : {}),
          ...(writeSplit
            ? ({ writeScopeFilter: writeSplit.reach } satisfies Partial<LoweredAggregateIR>)
            : {}),
        };
      }
      const filters = [...loweredAggregate(agg).contextFilters];
      filters[slot] = composeRowScope(read)!;
      return {
        ...agg,
        contextFilters: filters,
        tenancyFloor: read.floor,
        writeScopeFilter: composeRowScope(write),
        ...(readSplit || writeSplit
          ? {
              rowScopeSplit: {
                ...(readSplit ? { read: readSplit } : {}),
                ...(writeSplit ? { write: joinRowScope(writeSplit) } : {}),
              },
            }
          : {}),
      } satisfies Partial<LoweredAggregateIR>;
    }),
  };
}
