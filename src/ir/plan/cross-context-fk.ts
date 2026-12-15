// Which cross-context `X id` references carry a database foreign key.
//
// A reference into another context is a real FK (`ON DELETE RESTRICT`) exactly
// when the save-time admission probe reaches the producer's rows
// (`foreignReferences` → `reach: "checked"`): the producer's context is hosted
// by the writer's deployable, so both contexts' tables live in one database,
// on the same storage.  Deleting the referenced row is then refused by the
// database (409 `Referenced`) and the probe and the constraint agree on what
// "the same database" means.  A reference the deployable cannot reach has no
// FK, and neither has one written by a frozen target: a frozen backend takes no
// new rendering, so its schema keeps the id-only column.
//
// The constraint is a plain FK on the target's primary key.  Ids are globally
// unique, and admission already confines a tenant-scoped reference to the
// writer's tenant, so a composite tenant key would add nothing.
//
// Every consumer — the schema derivation, the chain order, the validators —
// asks here; `test/system/cross-context-fk-census.test.ts` forbids deciding it
// again.

import type { AggregateIR, BoundedContextIR, DeployableIR, SystemIR } from "../types/loom-ir.js";
import { type ForeignReference, foreignReferences } from "./ref-scope.js";

/** A persisted reference that carries a foreign key into another context. */
export type CrossContextForeignKey = ForeignReference;

/** The references of `agg` (declared in `ctx`) that carry a cross-context
 *  foreign key when `dep` writes them. */
export function crossContextForeignKeys(
  agg: AggregateIR,
  ctx: Pick<BoundedContextIR, "name" | "aggregates">,
  contexts: readonly BoundedContextIR[],
  deployment: {
    sys: Pick<SystemIR, "dataSources">;
    dep: Pick<DeployableIR, "contextNames" | "dataSourceNames">;
    /** The writer's target is frozen (`TargetFacts.frozen`): no FK. */
    frozen: boolean;
  },
): CrossContextForeignKey[] {
  if (deployment.frozen) return [];
  return foreignReferences(agg, ctx, contexts, deployment).filter((r) => r.reach === "checked");
}
