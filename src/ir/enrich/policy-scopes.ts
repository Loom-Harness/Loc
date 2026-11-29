// `policy {}` level rules and row rules → each aggregate's read and write scope
// (D-SHARING).
//
// Per aggregate and per access, visibility composes as
//
//     scope   = default ∨ rule₁ ∨ rule₂ ∨ …          (then `deny` ANDs on top)
//     default = ⋁ᵢ (whenᵢ ∧ levelᵢ) ∨ (¬(when₁ ∨ … ∨ whenₙ) ∧ local)
//
// with no level rule the default is `local`, and a level rule without `when`
// admits every caller, so its `¬…` arm vanishes.  `local` is the tenant floor
// the `tenantOwned` capability contributes; `own` is that floor AND
// `this.createdBy == currentUser.id`.  A level rule REPLACES the default for
// the callers its `when` admits (an OR of `local` and `own` would just be
// `local`), and callers no `when` admits keep `local`.
//
// READ: the composite replaces the `tenantOwned` entry of `contextFilters` (on
// the registry, its self-scope entry) in place, keeping its origin, so an
// `ignoring` clause drops the whole tenant scope exactly as it dropped the bare
// floor.
//
// WRITE: the write composite becomes `writeScopeFilter`.  Every command load
// applies the read scope AND the write scope, so a row a read rule opens is
// still out of write reach unless a write rule (or the write default) admits it
// — which is why an aggregate with any read row rule gets an explicit write
// scope even when it declares no write rule — and a row a write rule names is
// writable only while it is also readable.
//
// The composition itself is the plan fact `rowScope` / `composeRowScope`
// (`src/ir/plan/row-scope.ts`); this pass stores its rendering where the
// backends read it, and keeps the floor it replaced as `tenancyFloor`.  An
// aggregate in an inheritance hierarchy is left untouched — its scope is
// hosted on the root, and phase ⑦ refuses the rule
// (`loom.policy-scope-inheritance-unsupported`).  Byte-neutral for every
// aggregate whose rules are only unconditional `allow [write] local`.

import type {
  EnrichedBoundedContextIR,
  EnrichedSubdomainIR,
  SystemIR,
  TypeIR,
} from "../types/loom-ir.js";
import {
  composeRowScope,
  isPolicyShaped,
  principalIdType,
  rowScope,
  tenancySlot,
} from "../util/row-scope.js";

export { OWN_CREATOR_FIELD } from "../util/row-scope.js";

export function applyPolicyScopes(m: EnrichedSubdomainIR, sys: SystemIR): EnrichedSubdomainIR {
  const any = m.contexts.some(
    (c) =>
      (c.policyRowRules ?? []).length > 0 ||
      [...(c.policyReadLevels ?? []), ...(c.policyWriteLevels ?? [])].some(
        (l) => l.level !== "local" || l.when !== undefined,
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
    policyDenies: ctx.policyDenies ?? [],
  };
  return {
    ...ctx,
    aggregates: ctx.aggregates.map((agg) => {
      // Idempotent: every aggregate this pass composes leaves with a write
      // scope (and only `deny`, which runs after it, sets one otherwise), so a
      // second enrichment finds the composite in place and keeps it.
      if (agg.writeScopeFilter !== undefined) return agg;
      const read = rowScope(agg, "read", policy, idType);
      const write = rowScope(agg, "write", policy, idType);
      if (!isPolicyShaped(read) && !isPolicyShaped(write)) return agg;
      const slot = tenancySlot(agg)!;
      const filters = [...agg.contextFilters];
      filters[slot] = composeRowScope(read)!;
      return {
        ...agg,
        contextFilters: filters,
        tenancyFloor: read.floor,
        writeScopeFilter: composeRowScope(write),
      };
    }),
  };
}
