# Command audit & entity history

Loom's audit facility has two halves: a **write** side that records every
written row as an append-only entry, and a **read** side that exposes those
entries as an entity's change history.

- Write side — `is changeAudited` on an aggregate or a context.
- Read side — `GET /<aggregates>/{id}/history`. Served by a subset of the
  backends (§3 — the list lives in the corpus manifest, not in prose), and
  consumed by the api clients and the scaffolded Detail page on the four
  JS-family frontends ("Rendering it"). Every target that falls short is named
  where it does, rather than left to be discovered.

---

## 1. Declaring audit

```ddd
aggregate Order is changeAudited has crud {
  reference: string
  quantity: int
  operation cancel(reason: int) { … }
}
```

Audit is a property of the data, not of a command: `changeAudited` records every
row change of its aggregate, whichever operation, handler, workflow or reaction
wrote it. There is no `audited` modifier on an operation, `create` or
`destroy`; writing one is `loom.removed-audited`. `unfold` shows the capability
as the three `observe` members it is
([capabilities](language-reference/11-capabilities-filters-stamps.md)).

## 2. What a row records

The reference backend (node) appends one built-in `AuditEntry` per written row,
**in the write's transaction**, to the context's `audit_entries` table:

| Field | Meaning |
|---|---|
| `kind` | `change` for these entries |
| `targetType` / `targetId` | The aggregate and row that changed |
| `action` / `commandId` | The command that caused the write; a handler that writes two rows records two entries with one `commandId` |
| `before` / `after` | Snapshots of the row (`null` on a create / a delete respectively) |
| `actor` | A copy of the caller (`currentUser.copy`) |
| `operatingTenant` / `correlationId` | The tenant the command ran in and the request's correlation id, filled from the request frame |
| `at` | When |

A command that fails rolls back its entries with it, and a command that writes
nothing records nothing: its `change` entries answer **what changed**, never who
tried. An [`override` entry](#entries-into-another-tenant) is kept either way.
The store is read as ordinary data (`AuditEntry.all()`), gated by
`policy { read AuditEntry requires … }`. Under a tenancy an entry belongs to
the tenant of the row it is about, and a tenant reads its own entries only.

Each context that uses the store has its own table, its own gate and its own
address. The context is always in the address: a context `Sales` serves
`GET /api/audit_entries/sales` (`listSalesAuditEntries`) and
`GET /api/audit_entries/sales/{id}` (`getSalesAuditEntryById`), and every
context answers the one record `AuditEntryResponse`. On `persistence: mikroorm`,
which names tables without their schema, one context of a deployable can use the
store (`loom.audit-store-persistence-unsupported`).

`persistence: mikroorm` renders no
observer and refuses the capability
(`loom.observe-persistence-unsupported`).

### Entries into another tenant

A `with currentTenant = x { … }` block in a context that uses the audit store
writes one entry of kind `override`, each time it is entered:

```ddd
context Billing has handlers, multitenancy {
  policy { read AuditEntry requires currentUser.role == auditor }
  commandHandler RemindOrgHandler(cmd: RemindOrg): int {
    with currentTenant = cmd.org { let r = Reminder.create(invoice: "x", note: cmd.note) }
    return 1
  }
}
```

```ts
await inTenant(work, cmd.org, { site: "Billing:1190" }, async (work) => {
  const reminders = new ReminderRepository(work);
  await recordOverride(work);
  const reminder = await newReminder(work, { invoice: "x", note: cmd.note });
  await reminders.insert(reminder);
});
```

- The entry belongs to the tenant entered, so that tenant's auditor reads it.
  `targetType` and `targetId` name that tenant's registry row, `action` the
  running command. An actor from another tenant is shown as a pseudonym, and the
  entry does not name the tenant they came from.
- It is kept when the command fails and its writes are rolled back: entering
  happened either way. It is written once the outermost transaction has settled,
  before the answer goes out (`Work.apart` in `platform/work.ts`).
- A process that dies between the block and the end of the command loses the
  entry. The `tenant-override` log line, written on entry, stays.
- A command whose work is stored but whose entry cannot be written answers 500.
  Such a request is safe to retry only with an idempotency key.
- A context that does not use the store writes the log line alone.

### Who may read the trail

`read AuditEntry` is a strong grant. Without that policy every read of the store
answers 403; with it, the admitted caller sees:

| Field | Shown |
|---|---|
| `before` / `after` | As recorded. A source field's `mask unless` is **not** applied again; `secret` and `internal` fields never enter a snapshot |
| `actor` | As the entry's tenant may see it, by the rule of [the history read](tenancy.md#who-acted-in-a-tenants-history): another tenant's caller is an opaque id with no role, permissions or home tenant |

The rule on `actor` holds for every read: the list and by-id routes, a criterion
read, and a handler that takes `.actor` off a row. A criterion or row rule may
test `actor` only for absence (`actor == null`); comparing it is refused
(`loom.audit-actor-compared`), since the predicate runs over the stored copy.

### Reads and disclosures

`is readAudited` and `is disclosureAudited` record who read a row and which
of its sensitive values were shown, in the same store (kinds `read` and `disclosure`).
The entries are written before the answer goes out, in one statement, and a read
whose entries cannot be written answers 500. A `persistence: mikroorm`
deployable renders neither and refuses both
(`loom.observe-persistence-unsupported`).

An entry belongs to the tenant whose row was read, also when the reader stood in
another one (`ignoring tenantOwned`). That tenant's auditor sees that the read
happened, when, which row and fields it served, and the id of the tenant the
reader worked in (`operatingTenant`); not who read it: `actor` is an opaque id.
The reader's own tenant gets no entry. A workflow's instance is read only in the
tenant that started it, so its entry is in that trail. An instance no tenant
started is recorded in the trail of the tenant the reader works in, where that
tenant's callers whom the `read AuditEntry` line admits see it.

A read of a dead letter records the `sensitive(…)` fields its event shows the
caller: `targetType` is `DeadLetter` and `targetId` the letter. A field the mask hid
from the caller is left out. Under `is readAudited` reading one leaves no `read` entry,
as with every built-in store.

A list pays for each row it serves. Measured on one machine with a local
PostgreSQL 16, a 50-row page with one tagged field per row went from a median of
1.6 ms to 7.8 ms (500 sequential requests, three runs): 50 `read` and 50
`disclosure` entries in one `INSERT`. The trail grows by as many rows on every
request, so weigh `is readAudited` on an aggregate whose list is polled. See
[the read join points](language-reference/11-capabilities-filters-stamps.md#observe-onread--ondisclose--what-an-answer-serves).

### Frozen backends

.NET, Java, Python and Elixir read a change-audited aggregate as one whose
public operations, creates and destroys are recorded in an `audit_records`
table (`src/util/audit-records-table.ts` holds its columns), and say so with a
warning (`loom.observe-frozen-public-only`): a row written by a workflow, a
reaction or a handler's own body is not recorded there.

---

## 3. Reading history

A `changeAudited` aggregate automatically serves its own change history:

```
GET /<aggregates>/{id}/history?page=1&pageSize=20  →  AuditEntry paged
```

The answer is one page of the trail, oldest entry first:
`{ items, page, pageSize, total, totalPages }`. `total` counts the whole trail,
and a page past the end has no items. The count and the entries are read one after the
other, so `total` can be one command behind or ahead while the row is being changed. Entries of the same instant are ordered by
their id, so none falls between two pages. The route is the one
[`has handlers`](scaffold-macros.md#the-history-and-projection-reads) writes. It
answers a page where every backend that hosts the context is node and every ui
over it is React with the `shadcn` pack; there a handler that returns the whole
trail as `AuditEntry[]` is refused (`loom.history-read-unpaged`). Anywhere else
the read answers the whole trail as a plain list, which is a listed known
difference of the frozen targets.

Nothing is declared for it. Enrichment derives a `history(id)` read for the
aggregate — the auto-`findAll` analog, in the same pure pass — and
the backend serves it from the aggregate's `change` entries in `audit_entries` (a
frozen backend, from `audit_records`).

A handler reads the same trail with the read verb `history(id)`
(`let h = Order.history(orderId)` in a `queryHandler` body — see
[the repository verbs](language-reference/10-repositories-and-queries.md#the-repository-verbs)).
Each backend serves the route and the verb through one reader, so the gate,
the reachability probe and the values shown are the same for both.

> **Backend support — all five, and don't take that from prose.** The
> `audit-history` row (`test/fixtures/corpus/audit-history.corpus.json`) names exactly the
> backends that serve the endpoint, and widening that row *is* what "backend X
> now serves history" means. It currently reads `ALL`, so the read side has
> caught up with the write side; a hand-maintained list here would be one more
> thing to forget, and it already had been once.
>
> That claim is proven, not asserted: each backend's behavioral leg diffs its
> booted responses against `test/behavioral/wire-golden/audit-history.json`,
> minted from node — the oracle. A≡golden ∧ B≡golden ⇒ A≡B, so the row being
> `ALL` is a cross-backend equality rather than five self-assertions. The shape,
> the diff boundary and the authorization rules below are platform-neutral
> (`src/ir/util/audit-history.ts`), which is why the ports were emitter work.


### The entry shape

The entries of a page (`items`):

```jsonc
[
  {
    "auditId": "…",
    "at": "2026-08-03T05:19:50.554Z",
    "action": "cancel",
    "operationId": "…",                      // the entry's command id
    "actor": { "id": "u-17", "role": "clerk" },  // the declared user shape at command time (RS-45)
    "correlationId": "…",
    "changes": [
      { "field": "status", "before": 0, "after": 7 }
    ]
  }
]
```

Entries are ordered oldest-first — a timeline reads forwards, and `at` plus the
`(target_type, target_id)` index make it the natural scan order.

### `changes` is derived, not stored

The diff is computed **at read time** by comparing the entry's two snapshots.
Nothing about it is persisted: a stored diff is a cache with no invalidation
story, and the snapshots already contain everything it says.

A field appears in `changes` only if it actually moved. In the example above,
`cancel` also re-saved `reference` and `quantity` unchanged, and neither is
listed — a field that did not move is not a change. A `create` has no `before`,
so every field reads `null → value`; a `destroy` has no `after`.

**Managed and token fields are excluded.** `after` is captured *post-save*, so a
lifecycle stamp (`timestamped` / `attributed`'s `updatedAt` / `updatedBy`) and the `optimisticallyConcurrent`
counter differ on every single entry. Left in, they would be most of the
timeline and would bury the change the reader came for. The surviving set is
exactly what a caller can influence — which is what "what changed" means.
`internal` and `secret` fields never appear: a snapshot is the aggregate's wire
body, so it does not hold them.

### Authorization

The snapshots are written server-side **inside the command's transaction**,
where there is no caller to mask against. They therefore hold **raw, unmasked**
values for every wire field, and reading them is a grant of its own:

| Guard | How history gets it |
|---|---|
| **The trail's gate** | `policy { read AuditEntry requires … }`, the same line that gates the store. Fails → `403`, before any query runs. With no such line the answer is `403` for everyone: a row's history is closed until the model says who reads the trail, and the build warns that it is (`loom.audit-history-closed`). |
| **Read gate** | The aggregate's own read gate (`policy { read X requires … }`) holds as well: the synthesized find joins it, taken from the list read `all`, with the trail's gate, and a caller has to pass both. |
| **Capability filters** (`tenantOwned`, and any `filter` capability) | The history read addresses the store by `target_type`/`target_id` and applies no tenant predicate of its own. Scoping rides the **entity** instead — the handler resolves the row through `findById`, which already carries every capability predicate. A row the caller cannot read yields `404`, the same answer the entity read gives, so history discloses nothing about another tenant's rows, not even their existence. The find's `ignoring` stance is copied from the list read too, so widening one widens both. |

```ddd
policy {
  read Order       requires currentUser.role == clerk or currentUser.role == auditor
  read AuditEntry  requires currentUser.role == auditor
}
```

A clerk reads the orders and gets `403` from `GET /orders/{id}/history`; the
auditor reads both.

#### Values are shown as recorded

A caller the gate admits sees every value the entry holds. A field's
`mask unless` is not applied again, and a `sensitive(…)` field shows its values,
inside a value object too. Whoever may read the trail reads what the mask hides
on the row itself, so grant `read AuditEntry` accordingly. `internal` and
`secret` fields are not in an entry at all. The runtime proof is
`test/behavioral/history-read-gate.mjs`.

A frozen backend has no `AuditEntry` store. A `read AuditEntry` line gates its
history route all the same, but with no such line only the aggregate's read gate
holds, and a masked field's change is left out of `changes` for a caller who
fails the predicate.

#### Why the raw snapshots are not exposed

`AuditEntry` carries the derived `changes` list and not the `before`/`after`
blobs. The field-keyed diff is a typed projection: it lists the fields a caller
can influence and leaves out the stamps and counters every entry moves. The
blobs are read through the store (`AuditEntry.all()`). Point-in-time state reconstruction ("time travel") is a separate
feature and would need its own authorization story.

### Rendering it

The `Timeline` page primitive renders a list of `AuditEntry` (a page's `items`) as an ordered list of
what changed, when, and by whom. The scaffolded Detail page shows its History section
this way, 20 entries at a time, and leaves the section out for a caller the read refuses:

```ddd
page OrderHistory(id: Order id) {
  route: "/orders/:id/history"
  state { entries: string[] }
  body: Stack {
    Timeline { of: entries }
  }
}
```

It emits native `<ol>`/`<li>`/`<time>`/`<dl>` — no design-pack component, no
client state. A timeline *is* an ordered list, and saying so in HTML beats
styling a `<div>` to look like one; it also means the primitive needs no
per-pack template across the 13 design packs. Ships on React, Vue, Svelte,
Angular and Phoenix/HEEx. Feliz and Flutter fall through to a visible comment
until they implement the `renderTimeline` `WalkerTarget` seam.

On React with `shadcn` an entry reads `Reprice · Jan 2, 2027, 11:33 AM · Ada`, then a
line per changed field. Inside a `QueryView` over `Get<Agg>History` the operation and
the fields carry the aggregate's labels, in the reader's language, and a value shows as
it does on the record's page; anywhere else the names stand as words. Somebody the
entry has no name for is shown by their id, and the reader by their own name:

```tsx
<Timeline entries={(getOrderHistory.data.items ?? [])}
  actions={{ create: t("Sales.Order.op.create", "Create"), reprice: t("Sales.Order.op.reprice", "Reprice") }}
  fields={{ price: { label: t("Sales.Order.field.price", "Price"), as: "money" } }} me={currentUser} />
```

Two things it deliberately does not do:

- **No redacted placeholders.** A masked field's change is dropped
  *server-side*, so the client never learns it existed — there is nothing to
  render.
- **An entry with no changes still renders its header.** A command that touched
  only diff-excluded fields still happened, and "someone ran `recalc` at 14:02"
  is information even when nothing user-visible moved.

#### Fetching it — `history(id)` on the api client

Each frontend's per-aggregate api module gains a `history` read for an audited
aggregate, over `GET /<aggregates>/{id}/history`:

```ts
// web/src/api/order.ts — Vue (svelte-query takes a thunk; Angular an
// `injectQuery` factory over an `OrderService.history` method)
export function useHistoryOrder(id: string | undefined) {
  return useQuery({
    queryKey: ["orders", id, "history"],
    enabled: !!id,
    queryFn: async () => {
      const r = await api.get(`/orders/${id}/history`);
      return AuditEntryListResponse.parse(r);
    },
  });
}
```

On React the read is the api operation the page calls, a page of entries at a time:
`useGetOrderHistory(id, page, pageSize)` in `src/api/routes.ts`.

The `AuditEntry` / `AuditFieldChange` DTOs beside it are derived from
`auditEntryWireShape()` — the same platform-neutral field list the backends
serve — so the client cannot drift from the wire by hand-transcription. The one
narrowing: `changes` is `json[]` on the wire (the IR has no nested-record type
to say "array of `AuditFieldChange`" with), and the client types the element
precisely so `__c.field` resolves in the timeline.

It is a read of its own rather than an arm of the generic find loop, because
`historyFind` deliberately sits **beside** `finds` (§3): a find reads the
aggregate's own table at `/<name>`, and this one reads the audit entries at a
path-nested `/{id}/history`. An aggregate with no audit trail emits neither the
DTOs nor the hook.

#### Calling it from a hand-written page

Both spellings work, and mean the same read:

```ddd
QueryView { of: Order.history(id),        data: entries => Timeline { of: entries } }
QueryView { of: Sales.Order.history(id),  data: entries => Timeline { of: entries } }
```

The second — read through the api — is the one the scaffold itself
emits. It is worth stating because for a while it was the one the validator
*refused*: `listValidApiOperations` (the phase-④ allowlist behind
`checkApiBodyRefs`) knew the CRUD verbs, the public operations and the declared
finds, and `history` is none of those — it is synthesized at phase ⑥. Membership
is now derived from the aggregate's `changeAudited` capability through the same predicate the
scaffold macro uses to decide whether to emit the section at all
(`aggregateServesHistory`, `src/util/audit-ast.ts`), so "the macro emits it" and
"the validator accepts it" are one answer. On a non-audited aggregate — or one
that serves no history read for any of the §3 reasons — both spellings are still
refused, since the client hook would never have been emitted.

#### The scaffolded History section

`has pages(of: …)` grows an audited aggregate's **Detail** page a History
section — a framed `Timeline` over `history(id)`, wrapped in a `QueryView` so
the trail gets the same loading / error / empty arms every other scaffolded read
has (an audit trail that silently renders nothing while in flight reads as
"this entity was never touched"). It is a page-level sibling of the record
view, not a child of it: the trail is addressed by the route `id`, so it neither
needs nor should wait for the entity read. A non-audited aggregate's scaffold is
byte-identical.

> **Frontend support is narrower than `Timeline`'s.** The primitive renders on
> five targets, but only **React, Vue, Svelte and Angular** *collect* the derived
> read. Feliz binds every non-`byId` operation to its `All<Plural>` Model field,
> Flutter skips the read in `collectFlutterReads` while still referencing a
> provider, and Phoenix/HEEx maps it onto `list_<aggregates>` — the list, not the
> trail. That damage is in the read the surrounding `QueryView` registers, one
> level above the primitive, so on those three the whole view is skipped with a
> visible comment (`src/generator/_walker/history-read.ts`) rather than emitting
> a dangling handle that only fails at `dotnet fable` / `flutter analyze` /
> `mix compile` time. A frontend joins the set by collecting the read *and*
> rendering `Timeline` — the same day, or not at all.

### What history does *not* answer

Only **successful** commands are recorded (§2). A denied, failed, or
precondition-tripped command leaves no row. Read a timeline as a complete
history of *changes*, never as a complete history of *access* or of *attempts*.
