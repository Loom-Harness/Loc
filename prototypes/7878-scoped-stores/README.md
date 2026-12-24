# Step 10 prototype: a repository is opened with its caller (#7878)

Today a generated node repository is built on `(db, events)` and asks an ambient
`requireCurrentUser()` whose rows it may touch. Here it is opened with one value,
a `work`: the database handle, the caller, and the events raised so far.

```ts
await work.transaction(async (work) => {
  await openOrders(work).save(order);
  await inTenant(work, partner, { site }, async (work) => {
    await openNotes(work).save(note);        // the partner's tenant, same transaction
  });
});                                          // events go out here, after the commit
```

The decision, the alternatives and the conversion plan are in the comment on #7878.
This folder is the evidence.

| File | What it is |
|---|---|
| `kit/work.ts` | the `work`: opening, transactions, raising events, ending. The part to review first |
| `kit/callers.ts` | who a body runs for: the request, a reaction, `with currentTenant`, `with currentUser` |
| `kit/ambient-work.ts` | the temporary bridge that lets repositories be converted before their callers |
| `desk.ddd` | the model: derived routes, handlers, nested sends, a reactor, a timer, a seed, a hand-written handler |
| `convert.mjs` | rewrites the generated app; it stands in for the emitters, which this branch does not touch |
| `boot.mjs` | sends every app the same requests and prints the answers and the stored rows |
| `defects.mjs` | plants one defect at a time and lists which results notice it |
| `mistakes/refused.ts`, `tsc.mjs` | the mistakes `tsc` refuses, and proof that the marks are what refuses them |
| `mistakes/kept.ts` | the option not taken: a type against keeping a repository |
| `shapes.ddd`, `boot-shapes.mjs`, `run-shapes.sh` | the same for a document aggregate, an event-sourced one, a fold and two query-time projections (repositories converted, callers on the bridge) |
| `convert-registry.mjs`, `boot-registry.mjs` | the tenant switch by hand: the registry read by a caller not admitted yet, and the access record that survives a rollback |
| `kit/work.test.ts` | the kit file against a fake handle: errors, forgotten calls, savepoints, listeners, a second database |
| `harness.mjs` | boots an app for the scenario scripts |
| `cost.mjs` | response times, today and converted, in turns |
| `results/` | what the runs answered |

Run it with a Postgres you may create databases on (`npm install` at the repository
root first):

```bash
./run.sh postgres://postgres@localhost:5432 /tmp/step10             # about a minute
./run.sh postgres://postgres@localhost:5432 /tmp/step10 --defects --cost
./run-shapes.sh postgres://postgres@localhost:5432 /tmp/step10      # after run.sh
```

## Not shown

- Three small models. No membership, partnership or closed tenants; no embedded
  repositories, read ports, files or broker channels.
- A second database is covered by the kit test only, not by a booted app.
- In the MikroORM half of `shapes.ddd` the event-sourced context has no tenant: that
  adapter refuses a tenant-owned event stream (`loom.target-unsupported`).
- `convert.mjs` drops the partner check of an emit into another tenant. In this model
  the only such emit is the timer's, which is never checked.
- The key middleware here has neither the claim fence nor the per-route isolation level
  of #7000's branch.
- Of the conversion order, only the first step (`--repositories-only`) was booted.
- `keptUsedByOtherTenant` can differ between runs of today's app: it depends on which
  pooled connection the kept repository still holds.
