// The row scope a body's by-id load (`let o = Repo.get(id)`) reads through.
//
// A row the body CHANGES loads through its aggregate's write-scope load, the
// load every op route uses: a row the caller may read but not write
// (`deny write on X`, a read-only row rule, a `when`-gated write level)
// answers not-found before anything changes.
//
// A row the body only READS loads through the READ scope, exactly as the
// derived `GET /…/{id}` route does.  Loading it through the write scope would
// answer 404 for a row that route serves.  So a query handler's loads are
// reads, and so are a workflow's: it changes rows by sending commands, and the
// handler of a sent command loads its row for itself.
//
// `test/system/load-scope-census.test.ts` keeps every Hono workflow-statement
// target taking its load scope from here.

import type { BoundedContextIR } from "../types/loom-ir.js";
import { aggregateOpResolver } from "../util/domain-service-tier.js";
import { bodyEffects, type EffectBodyIR } from "../util/effects.js";

/** The row scope a by-id load reads through. */
export type ByIdLoadScope = "read" | "write";

/** The scope the by-id load that binds `name` reads through. */
export type ByIdLoadScopes = (name: string) => ByIdLoadScope;

/** The scope of each by-id load of `body`: `write` for a row the body changes,
 *  deletes or saves, under the name the load binds or under a name nothing in
 *  the body loads or creates (`let k = o`, a loop variable), which may be that
 *  row; `read` for every other. */
export function byIdLoadScope(
  body: EffectBodyIR,
  ctx: Pick<BoundedContextIR, "aggregates">,
): ByIdLoadScopes {
  const aggOf = new Map<string, string>();
  const changed: { name: string | undefined; aggName: string }[] = [];
  for (const e of bodyEffects(body, aggregateOpResolver(ctx))) {
    if (e.kind === "load" && e.binds !== undefined) aggOf.set(e.binds, e.aggName);
    if (e.kind === "create") aggOf.set(e.binds, e.aggName);
    if (e.kind === "persist") changed.push(e);
    if (e.kind === "mutate" && e.target.kind === "aggregate") changed.push(e.target);
    if (e.kind === "delete") {
      const name = e.entity.kind === "ref" ? e.entity.name : undefined;
      changed.push({ name, aggName: e.aggName });
    }
  }
  return (name) =>
    changed.some(
      (c) =>
        c.name === name ||
        (c.aggName === aggOf.get(name) && (c.name === undefined || !aggOf.has(c.name))),
    )
      ? "write"
      : "read";
}
