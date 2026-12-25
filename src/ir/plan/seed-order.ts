// The order a deployable runs its contexts' seed datasets in.
//
// A seeded row that names a row of another context needs that row stored first:
// the reference is a foreign key where the producer has a table, and the save's
// admission probe reads it either way (`foreignReferences` → `checked`).  So a
// context's datasets run after those of every context its aggregates reference on
// the same storage, and otherwise in declaration order.  Contexts that reference
// each other have no such order and keep the declared one.

import type { BoundedContextIR, DeployableIR, SystemIR } from "../types/loom-ir.js";
import { foreignReferences } from "./ref-scope.js";

/** The contexts each of `contexts` references on its own storage, as `dep`
 *  hosts them. */
function referencedContexts(
  contexts: readonly BoundedContextIR[],
  deployment: {
    sys: Pick<SystemIR, "dataSources">;
    dep: Pick<DeployableIR, "contextNames" | "dataSourceNames">;
  },
): Map<string, Set<string>> {
  return new Map(
    contexts.map((ctx) => [
      ctx.name,
      new Set(
        ctx.aggregates
          .flatMap((agg) => foreignReferences(agg, ctx, contexts, deployment))
          .filter((r) => r.reach === "checked")
          .map((r) => r.context),
      ),
    ]),
  );
}

/** `datasets` in the order they run. */
export function seedOrder<D extends { readonly context: string }>(
  datasets: readonly D[],
  contexts: readonly BoundedContextIR[],
  deployment: Parameters<typeof referencedContexts>[1],
): D[] {
  const needs = referencedContexts(contexts, deployment);
  const out: D[] = [];
  const visited = new Set<string>();
  const place = (context: string): void => {
    if (visited.has(context)) return;
    visited.add(context);
    for (const needed of needs.get(context) ?? []) place(needed);
    out.push(...datasets.filter((d) => d.context === context));
  };
  for (const d of datasets) place(d.context);
  return out;
}
