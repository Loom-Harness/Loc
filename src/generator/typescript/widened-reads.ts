// A repository's `ignoring tenantOwned` / `ignoring *` reads under row-level security.
//
// Each such read is a method of its own (`findByCodeIgnoringTenantOwned`), on every saving
// shape and both adapters, and whatever it calls, the loads of its child rows included, has
// to see every tenant's rows too.  So the method works on a second instance of its
// repository, whose `work` reads across tenants:
//
//   async findByCodeIgnoringTenantOwned(c: string): Promise<LoadedOrder[]> {
//     const __wide = new OrderRepository(this.#work.across());
//     return __wide.#work.run(async (__handle) => { … });
//   }

import { dropsTenant, widenedReadsOf } from "../../ir/plan/cross-tenant-writes.js";
import { queryMethodName } from "../../ir/plan/query-method.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  RepositoryIR,
} from "../../ir/types/loom-ir.js";
import { tenantField } from "../../ir/util/tenant-field.js";
import { hasTenantOwned } from "../../ir/util/tenant-stance.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import { synthProjectionFinds } from "./projection-finds.js";

/** The repository's methods that touch rows of every tenant. */
function widenedMethods(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  repo: RepositoryIR | undefined,
): string[] {
  // An entry the app writes itself is of the tenant its row is of, which a read across
  // tenants may have taken from another one than the caller's.
  const entries =
    agg.name === AUDIT_ENTRY_AGGREGATE && tenantField(agg) !== undefined ? ["insertAll"] : [];
  if (!hasTenantOwned(agg)) return entries;
  return [
    ...entries,
    ...(repo?.finds ?? []).filter(dropsTenant).map((f) => f.name),
    ...widenedReadsOf(ctx, agg.name).retrievals.map((name) => queryMethodName(ctx, name)),
    ...synthProjectionFinds(agg.name, ctx)
      .filter(dropsTenant)
      .map((f) => f.name),
  ];
}

/** `repository`, the module of `agg`, with its widened reads on the platform role.  `repo`
 *  is what the module was rendered from: its finds carry the names of the methods. */
export function widenReads(
  repository: string,
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  repo: RepositoryIR | undefined,
): string {
  let out = repository;
  for (const name of new Set(widenedMethods(agg, ctx, repo))) {
    const method = new RegExp(`^( {2}async ${name}\\(.*\\{\\n)([\\s\\S]*?)(^ {2}\\}$)`, "m");
    if (!method.test(out))
      throw new Error(`internal: '${agg.name}' has no read '${name}' to open to every tenant`);
    out = out.replace(
      method,
      (_, head: string, body: string, end: string) =>
        `${head}    const __wide = new ${agg.name}Repository(this.#work.across());\n${body.replace(/\bthis\.(?=[#_a-zA-Z])/g, "__wide.")}${end}`,
    );
  }
  return out;
}
