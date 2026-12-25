# D-STORES — on node, only a store names a table or queries the database

**Reference:** none — which generated node modules may query the database; a model says nothing different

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
  module. The rules are one table,
  `src/generator/typescript/restricted-imports.ts`. Besides the stores, tables
  are named by the schema and row-scope modules, by the wiring that opens the
  connection and seeds it, by the generated project's tests, and by the modules
  in `UNCONVERTED` (`store-imports.ts`), which query beside the stores. That
  list only shrinks.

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
remember the tenant filter: a projection read without
`.where(eq(…tenantId, …))` answers every tenant's rows, and compiles. In a store that takes a scope, the filter is bound
once, at opening.

**Rejected.**

- *A scope argument on every store method.* More places to pass it, and nothing
  ties one call to the next.
- *An exported predicate each query adds itself.* Leaving it out compiles.
- *A symbol-keyed mark on a scope.* `{ ...scope, tenant: other }` would keep it.

**Enforced by:** `test/generator/typescript/store-module-imports.test.ts`, `test/kit/node-store.test.ts`
