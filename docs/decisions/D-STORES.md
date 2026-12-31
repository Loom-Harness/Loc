# D-STORES — on node, only a store names a table or queries the database

**Reference:** none — which generated node modules may query the database; a model says nothing different

**Status:** PINNED (node).

**Decision.** In a generated node app the tables and the queryable database
handle belong to **store modules**: `*.store.ts` and `*.repository.ts`.

- Code outside a store holds the database as `Db`, an opaque handle with no
  `select` or `insert`. Only a store may call `sqlOf(db)`.
- A store of a caller's rows is opened with `work`, which names whose rows it may
  touch ([D-NODE-WORK](D-NODE-WORK.md)). A store of platform rows takes a
  `SystemScope`, and one row of one tenant a `TenantScope`; both carry a reason
  string, so every access without a signed-in caller can be searched for.
- The generator refuses an import of a table, or of `sqlOf`, from any other
  module. The rules are one table,
  `src/generator/typescript/restricted-imports.ts`. Besides the stores, tables
  are named by the schema and row-scope modules, by the wiring that opens the
  connection and seeds it, and by the generated project's tests.

```ddd
event PlanViewed is tenantOwned { plan: Plan id }
projection PlanViews key: plan {
  plan: Plan id
  times: int
  on(e: PlanViewed) { times := times + 1 }
}
```

```ts
// generated (node) — host/projections.store.ts
export function openPlanViews(work: Work<StoreCaller>) {
  const { caller: within } = work;
  const tenants = within.tenant === null ? [] : [within.tenant];
  const visible = inArray(schema.planViews.tenantId, tenants);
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
