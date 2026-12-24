# D-STORES — on node, only a store names a table, and it is opened for one scope

**Status:** PINNED (node).

**Decision.** In a generated node app the tables and the queryable database
handle belong to **store modules**: `*.store.ts` and `*.repository.ts`.

- Code outside a store holds the database as `Db`, an opaque handle with no
  `select` or `insert`. Only a store may call `sqlOf(db)`.
- A `*.store.ts` for tenant-owned or platform rows takes, when it is opened,
  whose rows it may touch: `PrincipalScope` (a signed-in caller), `TenantScope`
  (one tenant, for code that runs as nobody) or `SystemScope` (platform rows).
  The last two carry a reason string, so every access without a caller can be
  searched for. Aggregate repositories and the files store read the signed-in
  caller from the request context (`requireCurrentUser()`).
- The generator refuses an import of a table, or of `sqlOf`, from any other
  module. The exceptions are listed in
  `src/generator/typescript/store-imports.ts`: the wiring that opens the
  connection and seeds it, and the modules in `UNCONVERTED`, which query beside
  the stores. That list only shrinks.

```ddd
event PlanViewed is tenantOwned { plan: Plan id }
projection PlanViews keyed by plan {
  plan: Plan id
  times: int
  on(e: PlanViewed) { times := times + 1 }
}
```

```ts
// generated (node) — host/projections.store.ts
export function openPlanViews(db: Db, within: PrincipalScope<User>) {
  const conn = sqlOf<NodePgDatabase<typeof schema>>(db);
  const visible = eq(schema.planViewses.tenantId, within.tenant ?? "");
  …
```

**Why.** When any route or workflow can query a table, each query has to
remember the tenant filter. In a store that takes a scope, the filter is bound
once, at opening.

**Rejected.**

- *A scope argument on every store method.* More places to pass it, and nothing
  ties one call to the next.
- *An exported predicate each query adds itself.* Leaving it out compiles.
- *A symbol-keyed mark on a scope.* `{ ...scope, tenant: other }` would keep it.

**Enforced by:** `test/generator/typescript/store-module-imports.test.ts`, `test/kit/node-store.test.ts`
