// Which cross-context `X id` references carry a database foreign key.
//
// A reference into another context is a real FK (`ON DELETE RESTRICT`) exactly
// when the save-time admission probe reaches the producer's rows
// (`foreignReferences` → `reach: "checked"`): the producer's context is hosted
// by the writer's deployable, so both contexts' tables live in one database,
// on the same storage.  Deleting the referenced row is then refused by the
// database (409 `Referenced`) and the probe and the constraint agree on what
// "the same database" means.  A reference the deployable cannot reach has no
// FK, nor has one whose target has no table of its own (an event stream), nor
// one written by a frozen target: a frozen backend takes no
// new rendering, so its schema keeps the id-only column.  Neither has one inside
// a list of value objects: a list's child table keys only the row that holds it.
//
// The constraint is a plain FK on the target's primary key.  Ids are globally
// unique, and admission already confines a tenant-scoped reference to the
// writer's tenant, so a composite tenant key would add nothing.
//
// Every consumer — the schema derivation, the chain order, the validators —
// asks here; `test/system/cross-context-fk-census.test.ts` forbids deciding it
// again.

import { aggregateTableName, tableNameFor } from "../enrich/storage-names.js";
import type { AggregateIR, BoundedContextIR, DeployableIR, SystemIR } from "../types/loom-ir.js";
import { isTphBase } from "../util/inheritance.js";
import {
  type ForeignReference,
  foreignReferences,
  inValueList,
  type ReferenceScope,
} from "./ref-scope.js";

/** A persisted reference that carries a foreign key into another context. */
export type CrossContextForeignKey = ForeignReference;

/** The references of `agg` (declared in `ctx`) that carry a cross-context
 *  foreign key when `dep` writes them. */
export function crossContextForeignKeys(
  agg: AggregateIR,
  ctx: ReferenceScope,
  contexts: readonly BoundedContextIR[],
  deployment: {
    sys: Pick<SystemIR, "dataSources">;
    dep: Pick<DeployableIR, "contextNames" | "dataSourceNames">;
    /** The writer's target is frozen (`TargetFacts.frozen`): no FK. */
    frozen: boolean;
  },
): CrossContextForeignKey[] {
  if (deployment.frozen) return [];
  return foreignReferences(agg, ctx, contexts, deployment).filter((r) => {
    const producer = contexts.find((c) => c.name === r.context);
    const target = producer?.aggregates.find((a) => a.name === r.target);
    return (
      r.reach === "checked" &&
      !inValueList(r) &&
      !!target &&
      hasOwnTable(target, producer!.aggregates)
    );
  });
}

/** Whether rows of `target` are keyed in a table named after it: an event
 *  stream has no table, an `ownTable` base has none, and a `sharedTable` subtype
 *  lives in its base's. */
function hasOwnTable(target: AggregateIR, pool: readonly AggregateIR[]): boolean {
  if (target.persistedAs === "eventLog") return false;
  if (target.isAbstract && !isTphBase(target, pool)) return false;
  return aggregateTableName(target, pool) === tableNameFor(target.name);
}
