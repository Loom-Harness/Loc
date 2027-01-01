# 11. Capabilities, filters & stamps

A `capability` is a **pure typed mixin** — a named bundle of *fields* + a query `filter` + lifecycle `stamp`s + save-time `precondition`s that an aggregate (or every aggregate in a context) opts into with `is <Cap>` in its declaration header. The two building blocks are also usable directly on an aggregate or context: `filter <expr>` AND-s a predicate into every read of the host, and `stamp onCreate|onUpdate { … }` runs assignments at the persistence boundary. Six capabilities ship built in — `timestamped`, `attributed`, `softDeletable`, `tenantOwned`, `tenantRegistry`, and `optimisticallyConcurrent` (opt-in: a row-version check on every write) — alongside the `softDelete` / `crud` operation macros. Reach for this chapter when you want a cross-cutting read rule, automatic audit/tenant stamping, or to bundle either into a reusable opt-in.

> **Grammar:** `Capability`, `CapabilityMember`, `FilterDecl`, `StampDecl`, `StampEvent`, `SavePrecondition`, `SavePreconditionEvent`, `DeclHeader`, `SelfType` (`Self id`), `IgnoringClause` · **Validators:** `loom.unknown-capability`, `loom.unknown-macro`, `loom.macro-word-mismatch`, `loom.removed-with-header`, `loom.removed-implements`, `loom.capability-host-invalid`, `loom.capability-event-sourced`, `loom.self-outside-capability`, `loom.criterion-not-selectable`, `loom.context-filter-no-principal`, `loom.stamp-principal-without-auth`, `loom.stamp-on-event-sourced-invalid`, `loom.stamp-read-before-flush`, `loom.save-precondition-expr-invalid` / `-token-ambiguous` / `-unknown-error`, `loom.softdelete-field-collision`, `loom.version-field-collision`, `loom.filter-bypass-unknown-capability` / `-no-filter`, `loom.ignoring-clause-placement`, `loom.ignoring-read-after-write`, `loom.tenant-owned-without-tenancy` / `loom.tenant-owned-claim-type` / `loom.tenant-registry-authored`, `loom.audit-history-ungated` · **Docs:** [`../capabilities.md`](../capabilities.md), [`../tenancy.md`](../tenancy.md), [`../scaffold-macros.md`](../scaffold-macros.md)

A `capability` is a *pure* mixin: its body is only `Property` / `FilterDecl` / `StampDecl` — never operations or structure (those stay macros, §[Relationship to macros](#relationship-to-macros)). Applying it is a pre-link, AST→AST splice in the macro expander, so everything downstream (scope, lower, enrich, validate, codegen) sees the spliced members as if hand-written. All examples are generated from one scratch `system` (`user { id  tenantId }`, `auth: required`, a `Sales.Order` and an `Inventory.Item`) once per backend pin; output is excerpted.

## `capability` — a typed mixin

`capability <Name> { <field>* filter <expr>? stamp <event> {…}* }` declares a reusable bundle. Resolution of an `is <Name>` item is by the expander's document-wide inventory (built-ins + every `capability` declaration in the workspace), **not** a Langium cross-reference — so a capability is globally visible by name.

```ddd
system Shop {
  user { id: string  tenantId: string }

  capability tenantScoped {
    tenantId: string
    stamped createdAt: datetime
    stamped touchedAt: datetime
    filter this.tenantId == currentUser.tenantId   // every read scoped to the caller's tenant
    stamp onCreate { createdAt := now()  touchedAt := now() }   // stamped at persist time
    stamp onUpdate { touchedAt := now() }
  }

  subdomain D {
    context Sales {
      aggregate Order is tenantScoped, optimisticallyConcurrent has crud {  // gains the fields, the filter, AND the stamps
        subject: string
        total: decimal
      }
    }
  }
}
```

The capability contributes three things to `Order`: the `tenantId` / `createdAt` / `touchedAt` fields, the tenancy `filter`, and the two stamps. The next two sections show the `filter` and `stamp` halves in real generated output; the rest of the chapter covers application, the built-ins, and the validator-gated cases.

## `filter <expr>` — a predicate AND-ed into every read

`filter <expr>` declares a query-filter predicate the backend applies to **every** read of the host aggregate (by-id, by-ids, list, every declared find, every projection sourced from it). The expression has `this` in scope and must lower to the [queryable subset](10-repositories-and-queries.md#the-queryable-subset) (`loom.criterion-not-selectable` otherwise). At context scope it propagates to every aggregate inside (see [Propagation](#propagation--context-vs-aggregate-scope)). The *principal-referencing* `filter this.tenantId == currentUser.tenantId` above lands at the per-backend read site — **on all five backends**:

::: tabs backend
== node
Drizzle has no global query filter, so the repository builder AND-s the predicate into every root-table read, resolving the principal from the caller of its `work`:
```ts
// <context>/order.repository.ts
import { userOf } from "../platform/auth/callers";

const orderRows = await tx.select().from(schema.orders).where(and(eq(schema.orders.id, id), eq(schema.orders.tenantId, userOf(this.#work.caller).tenantId)));          // findById
const countRows = await conn.select({ value: count() }).from(schema.orders).where(eq(schema.orders.tenantId, userOf(this.#work.caller).tenantId));            // all()
```
== dotnet
EF Core **named query filters** — one `HasQueryFilter("<Name>", …)` per filter. The name is derived from the column the predicate touches (`tenantId` → `"TenantIdFilter"`), so multiple capability filters are additive and `ignoring` can bypass just one (`IgnoreQueryFilters(["TenantIdFilter"])`). A principal filter is registered on the `DbContext` (it needs the DI-scoped principal); a non-principal one lives in the entity configuration:
```csharp
// Infrastructure/Persistence/AppDbContext.cs
modelBuilder.Entity<Order>().HasQueryFilter("TenantIdFilter", x => x.TenantId == _currentUser.User.TenantId);
// <Context>/Infrastructure/Configurations/ItemConfiguration.cs (non-principal, softDeletable)
builder.HasQueryFilter("IsDeletedFilter", x => !x.IsDeleted);
```
== java
A principal predicate AND-s a SpEL-principal JPQL clause into every read of the JPA repository (the non-principal case instead rides a static `@SQLRestriction` on the entity — see `softDeletable` below):
```java
// orders/persistence/OrderJpaRepository.java
@Query("select e from Order e where (e.tenantId = :#{@currentUserAccessor.user()?.tenantId()})")
Page<Order> findAllPaged(Pageable pageable);
@Query("select e from Order e where e.id = :id and (e.tenantId = :#{@currentUserAccessor.user()?.tenantId()})")
Optional<Order> findById(@Param("id") OrderId id);
```
== python
```python
# app/<context>/repository.py
from app.auth.user import require_current_user

row = (await self._session.execute(select(OrderRow).where(and_(OrderRow.id == id, (OrderRow.tenant_id == require_current_user().tenant_id))))).scalars().first()
```
== elixir
The principal is threaded as a `current_user` argument into every repository read:
```elixir
# lib/api/sales/order_repository.ex
def list(page \\ 1, page_size \\ 20, sort \\ "id", dir \\ "asc", current_user \\ nil) do
  query = from(record in Api.Sales.Order, where: record.tenant_id == ^(current_user && current_user.tenant_id))
  # …
end
def find_by_id(id, current_user \\ nil) when is_binary(id) do
  case Repo.one(from(record in Api.Sales.Order, where: record.id == ^id and (record.tenant_id == ^(current_user && current_user.tenant_id)))) do
```
::: end

Every backend family wires capability filters on every persistence shape (relational, `shape: document`, `shape: embedded`); there is no per-backend deferral table. (The one shape-specific consequence: a query-time `projection` that aggregates *in SQL* over a filtered `shape: document` aggregate has no column to name — `loom.projection-document-source-capability-filtered`; per-row reads still apply the filter on hydration.) The one gate is shape- and backend-independent: a principal-referencing filter needs a request principal, so a deployable **without** `auth: required` (and a system `user {}` block) hosting one is `loom.context-filter-no-principal`. Under TPH inheritance .NET/EF hosts every filter on the hierarchy root ([chapter 8](08-inheritance-and-polymorphism.md#backend-gating--validation)).

### Reifying a named `criterion`

A filter that is *exactly* one named [`criterion`](../criterion.md) (`capability activeOnly { filter Active }`) **reifies** on node — a module-level `<name>Criterion` predicate function, shared with every find / retrieval consumer of the same criterion — while the other backends inline the predicate at each read. Behaviour-identical to the inline form; only the code organisation differs.

::: tabs backend
== node
```ts
// <context>/order.repository.ts — one shared predicate, called at every read
const activeCriterion = () => not(eq(schema.orders.archived, true));
// findById:  .where(and(eq(schema.orders.id, id), activeCriterion()))
// byRegion:  .where(and(eq(schema.orders.region, r), activeCriterion()))
```
== elixir
```elixir
# lib/api/sales/order_repository.ex — inlined into each query
query = from(record in Api.Sales.Order, where: not record.archived)
# byRegion:
query = from(record in Api.Sales.Order, where: (record.region == ^r) and (not record.archived))
```
::: end

## `stamp onCreate|onUpdate { … }` — lifecycle assignments

`stamp <event> { <assign>* }` runs assignments on every create (`onCreate`, insert only) or update (`onUpdate`, update only) of the host; a field that must be filled on both is assigned in both blocks, or in one that lists both events, `stamp onCreate, onUpdate { updatedAt := now() }`; `onUpdate` alone does not fire on insert. The target is a [`stamped`](03-domain-modeling.md#protected-and-stamped--who-changes-a-field) or `internal` field (or a `token`), so a reader of the field sees that a rule sets it. The body holds `field := value` statements only (`loom.stamp-compound-assign`), with `this` in scope. All stamps of one save are computed from the row before any of them is written, so a stamp does not read a field that another one sets in the same save (`loom.stamp-reads-stamped`), itself or through a `derived` or a `function`; `now()` and `currentUser` (bare, or a claim `currentUser.tenantId`) resolve normally. The `createdAt := now()` / `touchedAt := now()` stamps from §[`capability`](#capability--a-typed-mixin) land at each backend's persistence boundary — the aggregate class stays pure:

::: tabs backend
== node
Persist-time, in the Drizzle write: `platform/audit-stamp.ts` holds one `stampInsert<Agg>` / `stampUpdate<Agg>` pair per stamping aggregate, so each save applies only its own aggregate's stamps. An insert stamps the create fields; an update overlays only the update fields (create-only columns stay immutable). A bare `currentUser` becomes the id of the caller who saves (`by`). A save with no signed-in user (seed, timer, reactor) takes the user whose request caused the work, else the all-zero system id:
```ts
// platform/audit-stamp.ts
export function stampInsertOrder<T extends Record<string, unknown>>(row: T, by: StampedBy): T {
  const actorId = by.actorId ?? "00000000-0000-0000-0000-000000000000";
  return { ...row, createdAt: new Date(), touchedAt: new Date(), createdBy: actorId, updatedAt: new Date(), updatedBy: actorId };
}
export function stampUpdateOrder<T extends Record<string, unknown>>(row: T, by: StampedBy): Partial<T> {
  const actorId = by.actorId ?? "00000000-0000-0000-0000-000000000000";
  const { createdAt: _createdAt, createdBy: _createdBy, ...rest } = row;
  return { ...rest, touchedAt: new Date(), updatedAt: new Date(), updatedBy: actorId } as unknown as Partial<T>;
}
// <context>/order.repository.ts:  tx.insert(schema.orders).values(stampInsertOrder({ … }, stampedBy(work.caller)))  /  tx.update(schema.orders).set(stampUpdateOrder({ … }, stampedBy(work.caller)))
```
== dotnet
A `SaveChangesInterceptor` (`AuditableInterceptor`) on the `DbContext`, one switch arm per stamping aggregate, keyed on `entry.State` (`onCreate` fires on `Added`, `onUpdate` on `Modified`). `now()` → `DateTime.UtcNow`:
```csharp
// Infrastructure/Persistence/AuditableInterceptor.cs
case Order e:
    if (entry.State == EntityState.Added)
    {
        ctx.Entry(e).Property(x => x.CreatedAt).CurrentValue = DateTime.UtcNow;
        ctx.Entry(e).Property(x => x.TouchedAt).CurrentValue = DateTime.UtcNow;
    }
    if (entry.State == EntityState.Modified)
    {
        ctx.Entry(e).Property(x => x.TouchedAt).CurrentValue = DateTime.UtcNow;
    }
    break;
```
== java
Spring Data JPA auditing: bare `now()` stamps map to `@CreatedDate` / `@LastModifiedDate`, bare `currentUser` stamps to `@CreatedBy` / `@LastModifiedBy` fed by an `AuditorAware<String>` over the `CurrentUserAccessor` (`config/JpaAuditingConfig.java`). Any other value — a claim (`currentUser.tenantId`) or a computed one (`now() + hours(slaHours())`) — is assigned in an explicit `@PrePersist _stampOnCreate()` / `@PreUpdate _stampOnUpdate()` hook on the entity:
```java
// orders/domain/Order.java
@EntityListeners(AuditingEntityListener.class)
public class Order {
    @CreatedDate      Instant createdAt;
    @LastModifiedDate Instant touchedAt;
```
== python
A `_stamp_on_create` / `_stamp_on_update` method on the aggregate, called by the route right before persist (`current_user` passed only when a stamp reads it):
```python
# app/<context>/domain.py
def _stamp_on_create(self) -> None:
    self._created_at = datetime.now(UTC)
    self._touched_at = datetime.now(UTC)
def _stamp_on_update(self) -> None:
    self._touched_at = datetime.now(UTC)
# app/<api>/<segment>.py:  ticket._stamp_on_create()  …  ticket._stamp_on_update()
```
== elixir
`Ecto.Changeset.put_change` in the repository's `insert` / `update` (insert applies the `onCreate` stamps, update the `onUpdate` stamps); a principal stamp reads the threaded `current_user`:
```elixir
# lib/api/sales/order_repository.ex
|> Ecto.Changeset.put_change(:created_at, DateTime.utc_now() |> DateTime.truncate(:second))
|> Ecto.Changeset.put_change(:touched_at, DateTime.utc_now() |> DateTime.truncate(:second))  # insert: both onCreate assignments
```
::: end

### Invariants on a stamped field

An invariant that reads a field a `stamp onCreate` fills, itself or through a `derived` or a `function`, is checked against the stamped value: the create evaluates that stamp before it asserts, and the insert writes it. So a create the stamped value satisfies is accepted, and one it breaks is refused (422) before anything is stored. Node only; the frozen backends check the invariants first and refuse every such create.

```ddd
aggregate Ticket has crud {
  title: string
  stamped desk: string
  stamp onCreate { desk := currentUser.desk }
  invariant deskIsKnown: desk == "north" or desk == "south"
}
```

```ts
// node — <context>/ticket.ts: the factory seeds the field, the constructor asserts
const { currentUser } = by;   // `stampedBy(work.caller)`, handed in by the gated create
return new Ticket({ …, desk: (currentUser ? currentUser.desk : undefined) ?? "" });
```

### Stamps that read the aggregate

A stamp belongs to its host: one declared on an aggregate (directly or through a capability it implements) stamps only that aggregate's rows, and a context-level stamp stamps every aggregate in the context. Because `this` is in scope, a stamp value may read the host's fields, derived values and `function`s; it is evaluated against the instance being persisted:

```ddd
aggregate Ticket is optimisticallyConcurrent {
  priority: Priority
  stamped dueAt: datetime
  function slaHours(): int = match { priority == Urgent => 4, else => 72 }
  stamp onCreate { dueAt := now() + hours(slaHours()) }
}
```

```ts
// node — platform/audit-stamp.ts: the save site passes the domain instance
export function stampInsertTicket<T extends Record<string, unknown>>(row: T, aggregate: Ticket, by: StampedBy): T {
  return { ...row, dueAt: new Date((new Date()).getTime() + (((aggregate.slaHours()) * 3600000))) };
}
```

```elixir
# elixir — lib/api/ticketing/ticket_repository.ex: the changeset with its changes applied
|> then(fn cs ->
  ticket = Ecto.Changeset.apply_changes(cs)
  Ecto.Changeset.put_change(cs, :due_at, Api.Datetime.normalize(DateTime.add(DateTime.utc_now(), ((Api.Ticketing.sla_hours(ticket)) * 3600000), :millisecond)))
end)
```

.NET reads it off the tracked entity (`e.SlaHours()`), Java and Python off `this` / `self` in the stamp hook.

### Validator-gated stamp cases

Three model-level refusals (each reads only the model — the old per-backend `loom.<plat>-stamp-unsupported` codes are gone), plus one backend gap:

- `loom.stamp-reads-aggregate-unsupported` — the backend gap: a stamp value that reads the aggregate (see above) on a **document-shaped** aggregate hosted by an **elixir** deployable. That write seam merges stamps into the request attributes before any record exists; compute the value in the create/operation body, or store the aggregate relationally.

- `loom.stamp-principal-without-auth` — a `currentUser` stamp on a deployable **without** `auth: required` / a system `user {}` (no principal to stamp from; use `now()`-only stamps or add auth).
- `loom.capability-event-sourced` — a capability whose member needs a stored row (`timestamped`, `softDeletable`, `optimisticallyConcurrent`, or your own capability with a stamp) on a `persistedAs: eventLog` aggregate, written on the aggregate or on its context; the message names the capability, the member and the aggregate.
- `loom.stamp-on-event-sourced-invalid` — a lifecycle stamp written on a `persistedAs: eventLog` aggregate (there is no row to stamp; the truth is the stream). The `tenantOwned` capability's own `tenant` stamp is not one: it stamps the stream's tenant metadata ([`tenancy.md` § Event-sourced aggregates](../tenancy.md#event-sourced-aggregates--the-tenant-lives-on-the-stream)).
- `loom.stamp-read-before-flush` — on a stamping aggregate, a `create` body that *reads* any of the four audit columns (`createdAt` / `createdBy` / `updatedAt` / `updatedBy`), or an `operation` body that reads `updatedAt` / `updatedBy`: the value lands only when the unit of work flushes, so the body would observe the prior value (an operation may read `createdAt` / `createdBy` — the create flush already set them).

## `precondition onUpdate|onDelete` — a save-time guard

`precondition <event> <expr> [else <Error>]` declares a predicate the store checks **atomically with the write it guards**: `onUpdate` guards the row's `UPDATE`, `onDelete` its `DELETE`. Inside the expression, `persisted` is the row as it is stored at save time (`persisted.<field>`); a bare field — or `this.<field>` — is the writer's value. The predicate is rendered into the guarded `UPDATE … WHERE` / `DELETE … WHERE`, so another writer cannot slip in between the check and the write: zero affected rows means the precondition failed, and the write answers its error. `else <Error>` names that error — a declared `error` record or a stdlib error; without `else` it is the stdlib `ConcurrencyConflict`, which answers **409** (retarget it per api with `httpStatus ConcurrencyConflict -> <code>`); the stdlib `Immutable` (409) is the error of the built-in `appendOnly` capability. The in-body `precondition` statement is a different check: it reads the loaded aggregate before the write and answers 422.

It is admissible on an aggregate, on a context (every aggregate of the context) and inside a `capability`, so optimistic concurrency is an ordinary capability:

```ddd
capability optimisticallyConcurrent {
  token rowVersion: int = 1
  stamp onUpdate { rowVersion := rowVersion + 1 }
  precondition onUpdate persisted.rowVersion == rowVersion else ConcurrencyConflict
  precondition onDelete persisted.rowVersion == rowVersion else ConcurrencyConflict
}

context Sales is optimisticallyConcurrent {
  enum Status { Draft, Submitted }
  error AlreadySubmitted { }
  aggregate Order {
    status: Status = Draft
    // a transition that holds under concurrent edits
    precondition onUpdate persisted.status == Draft else AlreadySubmitted
    operation submit() { status := Submitted }
  }
}
```

```sql
-- the guarded writes the predicates render into
UPDATE orders SET …, row_version = row_version + 1
 WHERE id = $1 AND row_version = $2 AND status = 'Draft'   -- 0 rows → ConcurrencyConflict / AlreadySubmitted
DELETE FROM orders WHERE id = $1 AND row_version = $2       -- 0 rows → ConcurrencyConflict (409)
```

`onDelete` is a lifecycle event of save-time preconditions only; `stamp` keeps `onCreate` / `onUpdate`. A `token` field a precondition reads through `persisted` is the one a write compares against the stored row — the field a request carries as `If-Match` and a read answers as `ETag` — so an aggregate reads at most one.

Validation:

- the predicate is a `bool` → `loom.precondition-not-bool`;
- it may read only `persisted.<field>`, the writer's fields, literals, enum values and the comparison, boolean and arithmetic operators — it runs inside the SQL write → `loom.save-precondition-expr-invalid`;
- at most one `token` field read through `persisted` per aggregate → `loom.save-precondition-token-ambiguous`;
- `else <Error>` names a stdlib error or an `error` in scope → `loom.save-precondition-unknown-error`;
- the `else` error declares no fields, since the guarded write learns only that it matched no row → `loom.save-precondition-error-has-fields`;
- an event-sourced aggregate (`persistedAs: eventLog`) updates and deletes no row, so it has nothing to guard → `loom.save-precondition-event-sourced`;
- a backend whose persistence adapter does not render the guarded write refuses the aggregate → `loom.target-unsupported#save-precondition-unrendered`.

## `observe` — a post-write observer

`observe onCreate|onUpdate|onDelete [, …] [when <expr>] { … }` runs after the write of its join points, in the save's transaction, as an aggregate, context or capability member. Inside, `this` is the row after the write, `persisted` the row before it, with `command`, `currentUser` and `now()`. A failing observer fails the command. Its `when` is taken as written, so a missing claim counts as "not equal": `when currentUser.desk != "north"` runs for a caller without a desk. A ternary, `match`, lambda or `Name { … }` in its `when` goes in parentheses, since the `{` after a gate opens the body.

```ddd
aggregate Order is optimisticallyConcurrent {
  name: string
  qty: int
  observe onCreate, onUpdate when qty > 2 {
    let q = qty - persisted.qty
    emit Shipped { orderId: name, qty: q }
  }
}
```

An observer appends a row with `X.create(…)` written as a statement of its own, with the same positional or named arguments as any factory call. The row is built by `X`'s factory (its defaults, create body and invariants run) and written by `X`'s repository on the observed save's transaction, after the observed write, so a refused row fails the command and rolls the write back with it. Only an aggregate that refuses every update and delete (`is appendOnly`) takes an appended row.

```ddd
aggregate Ledger is appendOnly, optimisticallyConcurrent { note: string  qty: int  create(note: string, qty: int) { } }
aggregate Order is optimisticallyConcurrent, has crud {
  title: string
  qty: int
  observe onUpdate when qty != persisted.qty { Ledger.create(note: title, qty: qty) }
}
```

The row is created by the [system principal](../auth.md#the-system-principal--currentuserissystem), not by the user whose write it follows: `currentUser.isSystem` is true in `X`'s `create` and its `requires` gate, and `causedBy` names the user. So a gate has to admit it, `requires currentUser.isSystem or …`; one that never does is refused (`loom.observe-gate-unsatisfiable`), and one that refuses for the row's own values fails the command with 403. The stamps of the row name the user whose save caused it. So `createdBy` on an observed row can name someone the gate would refuse if they created the row themselves: it says whose change led to the row, not that they were allowed to write one.

On node the observer method returns what to create, and the repository creates and inserts it in the save's transaction:

```ts
// order.ts
_observeOnUpdate(persisted: Order): { into: "Ledger"; input: CreateInput<typeof Ledger> }[] {
  const appended: { into: "Ledger"; input: CreateInput<typeof Ledger> }[] = [];
  if (this._qty !== persisted.qty) {
    appended.push({ into: "Ledger", input: { note: this._title, qty: this._qty } });
  }
  return appended;
}

// order.repository.ts, inside `save`'s `work.join(async (work) => …)`
if (persisted !== null) await this._writeAppended(order._observeOnUpdate(persisted), work);

private async _writeAppended(rows: readonly { into: "Ledger"; input: CreateInput<typeof Ledger> }[], work: Work<StoreCaller>): Promise<void> {
  const system = work.as(systemFor(work.caller, "observer of Order"));
  for (const { input } of rows) await new LedgerRepository(work).insert(await newLedger(system, input));
}
```

### `command` and `currentUser.copy`

An observer also reads the invocation its write runs in. `command.name` is the entry invoked: the handler a route names, else `create`, `destroy`, the operation, the workflow, or `<Workflow>.<Event>` for a reactor. `command.id` is one uuid per invocation, shared by every row it writes, and `command.isPublic` is true for every entry (a request's caller, or the system principal an event runs as) and false for a write no entry makes, such as a first-boot seed. `currentUser.copy` is the copy of the caller as json ([the copy of the caller](../auth.md#the-copy-of-the-caller--principalcopy)), or null when no principal is bound. The copy is `{ id, role, permissions, homeOrg, operatingTenant, isSystem, causedBy }`; a delivery between tenants carries only the system and the sending tenant. Neither name means anything outside an `observe` body: `command` is an unknown name there and `copy` is not a claim.

```ddd
aggregate Trail is appendOnly, optimisticallyConcurrent {
  action: string  cmd: string  actor: json?
  create(action: string, cmd: string, actor: json?) { }
}
aggregate Order is optimisticallyConcurrent, has crud {
  title: string
  observe onCreate, onUpdate, onDelete when command.isPublic {
    Trail.create(action: command.name, cmd: command.id, actor: currentUser.copy)
  }
}
```

On node each write route runs as one command through its middleware, and the event dispatcher runs each reactor as a command of its own (`platform/obs/command.ts`):

```ts
// order.ts
_observeOnCreate(): Trail[] {
  const appended: Trail[] = [];
  if (currentCommand().isPublic) {
    appended.push(Trail.create({ action: currentCommand().name, cmd: currentCommand().id, actor: currentPrincipalCopy() }));
  }
  return appended;
}

// routes.ts
createRoute({ method: "post", path: "/", operationId: "createOrder", middleware: [command("create")] as const, … })

// host/workflows.ts
await runReactor(opts, "echoOnBumped", event, () => runCommand("Echo.Bumped", () => echoOnBumped(db, dispatcher, event)));
```

Validation:

- the body (and the nested `if` / `match` arms) holds only `let`, `emit`, `if` and `match` statements and `X.create(…)` appends → `loom.observe-body-statement`;
- the guard and body read no repository and send nothing (no `exists`, repository read, resource call, domain-service call or private-operation call) → `loom.observe-body-effect`;
- a created row is only appended: `X.create(…)` bound with `let` or used in an expression is refused (`loom.observe-body-effect`), as is an append to an aggregate that accepts an update or a delete, or that has observers of its own (an appended row runs no observer);
- an event-sourced aggregate (`persistedAs: eventLog`) has no observers → `loom.observe-event-log`;
- an observer listing `onCreate` reads no `persisted` (a created row has no stored state) → `loom.observe-persisted-on-create`;
- a deployable on `persistence: mikroorm` refuses observers → `loom.observe-persistence-unsupported`.

### `observe onRead` / `onDisclose` — what an answer serves

Two join points stand at the response instead of the save. `onRead` fires for each row an answer serves; `onDisclose` for the `sensitive(…)` fields of that row whose mask let them through, once per row. Both run after every filter, gate, row rule and mask, so they see only what leaves.

Node renders them. The other backends refuse one (`loom.target-frozen-unsupported`), and so does a node deployable on `persistence: mikroorm` (`loom.observe-persistence-unsupported`), so no read is served unrecorded.

```ddd
context Wards is disclosureAudited has handlers {
  policy { read AuditEntry requires currentUser.role == auditor }
  aggregate Patient is optimisticallyConcurrent, has crud { name: string sensitive(pii) mask unless currentUser.role == medic }
  aggregate Doctor is optimisticallyConcurrent, has crud { name: string }
  aggregate Visit is readAudited, optimisticallyConcurrent has crud {
    patient: Patient id
    doctor: Doctor id
    notes: string sensitive(phi) mask unless currentUser.role == medic
  }
}
```

`readAudited` and `disclosureAudited` are prelude source, which `unfold` prints. `readAudited` is written as both observers:

```ddd
observe onRead {
  AuditEntry.create(kind: read, targetType: served.shape, targetId: served.id, action: command.name,
    commandId: command.id, fields: served.fields, actor: currentUser.copy, at: now())
}
observe onDisclose {
  AuditEntry.create(kind: disclosure, targetType: served.shape, targetId: served.id, action: command.name,
    commandId: command.id, fields: served.fields, actor: currentUser.copy, at: now())
}
```

The row's serializer names what it serves, and `recordingReads` writes it before the answer goes out. An exit that forgets the wrapper has no `served` to pass, so the generated project does not compile:

```ts
// a/routes.ts — GET /visits
return answer(c, await recordingReads({ db, events }, "ListVisits", async (served) =>
  wirePage(result, (item) => visitWire(item, viewer, served))), 200);

// wards/visit.wire.ts
export function visitWire(visit: Visit, currentUser: User | null, served: ServedRows) {
  const answered = wire(visitShown(visit, currentUser));
  served.add(recordWardsReads, {
    shape: "Visit",
    id: visit.id as string,
    fields: ["id", "patient", "doctor", ...(currentUser !== null && (currentUser.role === "medic") ? ["notes"] : [])],
    disclosed: [
      ...(currentUser !== null && (currentUser.role === "medic") ? [disclosed("notes", ["phi"])] : []),
    ],
  });
  return answered;
}
```

**When.** All the entries of one answer are one `INSERT`, committed before the response: there is no answer without its entry. A command that answers a row writes the entry in its own transaction, whoever wrote its body: a hand-written (`extern`) command and a workflow's `create` too. When an observer fails the read answers 500, whatever the observer raised, and a command rolls back. A repeated request (`idempotency-key`) gets the stored answer and no second entry.

- `onRead` fires for every served row, tagged fields or not.
- `onDisclose` fires only for a field that **passed its mask**. An empty value counts: that there is nothing is a fact about the row. A masked field is in neither entry's `fields`.
- A row the answer holds twice is recorded once. A body that only computes on a row it loaded answers none, so it records none.
- A row's history shows values as recorded, so each value it shows of a tagged field is disclosed.

**Who.** `currentUser.copy` is the person who asked, also where a block runs as a service principal for them (`with currentUser = Janitor`). A read with nobody behind it (a reaction, a fold, the relay) records nothing. Under a tenancy an entry belongs to the tenant of the row it is about.

**Cache.** An aggregate whose reads are recorded is not cached (`loom.cache-read-uncached`, a warning); its neighbours in the context are.

**Body.** There is no host row, so the body reads `served` in place of `this`:

| Member | Is |
|---|---|
| `served.shape` | the aggregate, projection or workflow the row belongs to |
| `served.id` | the row's id, or its key |
| `served.fields` | the names of the fields served; in `onDisclose`, of the disclosed ones |

`command`, `currentUser`, `currentUser.copy` and `now()` read as in any observer. `onDisclose(phi, …)` fires only for fields carrying one of the listed tags.

**Reach.** One declared on a context, or brought by a capability the context takes, reaches every shape the context serves: aggregates, projections and workflow instances. One on an aggregate reaches that aggregate's rows wherever they are served, a projection that joins it in another context included, and an abstract base hands its own to every concrete. The same observer reached both ways runs once. The built-in stores fire none, so reading the trail adds nothing to it. A row that sums up many (`group by`, `count()`) is no row of the shape and fires no `onRead`.

**The person.** An entry names the row, the fields and the reader, not whose data it is: "who saw this patient's data?" is answered through the patient's rows. After a row is deleted or moved to another person, the entry alone no longer says whose data was read. A model that needs the person in the record writes an `observe onDisclose` that stores it.

Validation, besides the body rules above:

- one member lists join points of a save or of a response, not both → `loom.observe-mixed-join-points`;
- a tag list stands after `onDisclose` alone → `loom.observe-tags-misplaced`, and names declared tags → `loom.sensitive-tag-unknown`;
- the body reads no `this`, field or `persisted` → `loom.observe-read-body`;
- a tagged field leaves in a row that can be named, so neither in a grouped projection nor as a value of its own in a handler's answer, `exposed(…)` or not, nor in a contained part answered without its aggregate when the part cannot name the row or its tenant, nor in a workflow's instance whose `<W>Instance` record leaves out its key → `loom.disclosure-unnamed`.

A read of a dead letter discloses the tagged fields its event shows the caller; the letter itself is a row of the runtime, so it leaves no `read` entry.

A part answered by itself is recorded as its aggregate's row, which it names. A part inside another part cannot, so it is refused by itself:

```ddd
aggregate Visit is readAudited has crud {
  entity Finding {
    text: string sensitive(phi) mask unless currentUser.role == medic
    contains images: Image[]
  }
  entity Image { url: string }
  contains findings: Finding[]
}
query Images { visit: Visit id }
queryHandler Images(q: Images): ImageResponse[] {   // loom.disclosure-unnamed
  let v = Visit.get(q.visit)
  return v.findings.first().images
}
```

Answer the `Visit`. It is refused whether or not the part holds a `sensitive(…)` field: the read would go unrecorded. So is a row of a query-time projection that a hand-written handler builds, which does not say which source row it shows, and a part read `ignoring tenantOwned`, which cannot name the tenant whose trail the entry belongs in. Answer the aggregate.

## `appendOnly` — rows written once

`is appendOnly` is prelude source, `capability appendOnly { precondition onUpdate, onDelete false else Immutable }`: the row is written at create and never changed or deleted. The plan reads the constant `false` as a fact (no capability-name check), so a hand-written `precondition onUpdate false` behaves the same.

```ddd
aggregate Ledger is appendOnly, optimisticallyConcurrent {
  entry: string
  create(entry: string) { }
}
```

- An operation that assigns, adds to or removes from the aggregate's state, a `destroy`, and a workflow or handler `<Agg>.remove(…)` of it are compile errors → `loom.append-only-write`. `has crud` synthesises an `update` operation and a destroy, so declare `create` by hand.
- Code Loom did not write (an `extern` operation or handler body, a form-C skeleton route) that reaches the guarded save answers `Immutable` (409) at run time, and the row stands.
- On node with the default Drizzle persistence, migration also revokes the refused `UPDATE` / `DELETE` on the table from the runtime role (`migrations/runtime-grants.json`), and the service refuses to start when it signs in as a role this does not bind ([the two database roles](../kubernetes.md#the-two-database-roles)). With `persistence: mikroorm` there is one database role and nothing is revoked: only the app refuses the write.

## `changeAudited` — every row change recorded

`is changeAudited` is prelude source: three observers that append one built-in `AuditEntry` (kind `change`) per row a command writes, in that write's transaction, whichever operation, handler, workflow or reactor wrote it. A create records the new row as `after`, an update records `before` and `after`, a delete records the removed row as `before`. A read writes nothing and records nothing. `typeName(this)` is the host's aggregate name, resolved at compile time.

```ddd
capability changeAudited {
  observe onCreate when command.isPublic {
    AuditEntry.create(kind: change, targetType: typeName(this), targetId: this.id,
      action: command.name, commandId: command.id,
      after: snapshot(this), actor: currentUser.copy, at: now())
  }
  observe onUpdate when command.isPublic {
    AuditEntry.create(kind: change, targetType: typeName(this), targetId: this.id,
      action: command.name, commandId: command.id,
      before: snapshot(persisted), after: snapshot(this), actor: currentUser.copy, at: now())
  }
  observe onDelete when command.isPublic {
    AuditEntry.create(kind: change, targetType: typeName(this), targetId: this.id,
      action: command.name, commandId: command.id,
      before: snapshot(this), actor: currentUser.copy, at: now())
  }
}

aggregate Order is changeAudited has crud { title: string }
```

On node each observer returns the entry it appends, and the repository writes it on the save's transaction:

```ts
_observeOnUpdate(persisted: Order): AuditEntry[] {
  const appended: AuditEntry[] = [];
  if (currentCommand().isPublic) {
    appended.push(AuditEntry.create({ kind: AuditKind.change, targetType: "Order", targetId: this.id, action: currentCommand().name, commandId: currentCommand().id, before: persisted.toSnapshot(), after: this.toSnapshot(), actor: currentPrincipalCopy(), at: new Date() }));
  }
  return appended;
}
```

- `AuditEntry.create(…)` is the one write Loom code makes to the built-in store, and only as an observer's append; anywhere else it is refused → `loom.builtin-readonly`. The append is also what gives the context its `audit_entries` table.
- `typeName(x)` over anything but an aggregate row → `loom.snapshot-operand`.
- The frozen targets refuse an `observe` member, so they refuse `changeAudited` too (`loom.target-frozen-unsupported`).

## Declaration header

One header after the declaration name lists what the declaration is made of: `is` names capabilities, `has` names macros (with their arguments). Items come in any order, either word may repeat, and a bare name after a comma continues the previous word. The formatter prints one canonical form — the `is` items first, then the `has` items, each word once.

```ddd
aggregate Order is softDeletable, timestamped, attributed, optimisticallyConcurrent has crud(updateOnly: true), softDelete { subject: string }
// the same header, a word on every item (the formatter prints the form above):
aggregate Order is softDeletable, timestamped, attributed, optimisticallyConcurrent has crud(updateOnly: true), softDelete { subject: string }
```

An `is` item applies a capability: the expander deep-clones its members (fields + `filter` + `stamp` + `precondition onUpdate|onDelete`) into the host. A `has` item runs a macro, and never changes a declaration outside its host (a context's aggregates are inside it); a macro that needs a capability on its host adds the `is` item itself, and `unfold` prints it in the header. An `event` header takes `is` items only.

An `is` item naming no declared capability is `loom.unknown-capability`; a `has` item naming no macro is `loom.unknown-macro`; a macro after `is` or a capability after `has` is `loom.macro-word-mismatch`. A capability may only be applied to an aggregate or a context — `ui W is tagged { }` is `loom.capability-host-invalid`. The old `with` header and `implements <Cap>` are refused with `loom.removed-with-header` and `loom.removed-implements`.

## Propagation — context vs aggregate scope

`filter` / `stamp` / `precondition onUpdate|onDelete` / the `is` header item are admissible at **both** aggregate and context scope. At context scope they fan out to every aggregate in the context (filters/stamps propagate at lowering, `src/ir/lower/lower-capabilities.ts`; capability application splices at expansion):

| Declaration | Applies to |
|---|---|
| `filter <expr>` at aggregate scope | that aggregate |
| `stamp <event> {…}` at aggregate scope | that aggregate |
| `precondition <event> <expr>` at aggregate scope | that aggregate |
| `filter <expr>` / `stamp <event> {…}` / `precondition <event> <expr>` at **context** scope | every aggregate in the context |
| `is <Cap>` at **context** scope | the capability is applied to every aggregate in the context |

A capability on an abstract base applies to every aggregate that `extends` it, transitively: its fields, filters, stamps and tags (`tenantOwned` included), so `ignoring <Cap>` works on a subtype too ([chapter 8](08-inheritance-and-polymorphism.md#abstract-aggregate--the-base)).

```ddd
capability tagged { tag: string = "x"  filter this.tag != "hidden" }

context Orders {
  abstract aggregate Vehicle is tagged { plate: string }
  aggregate Car extends Vehicle has crud { doors: int }
}
```

```ts
// node — <context>/read-scopes.ts: Car's reads carry the base's filter
drops(use, "tagged") ? undefined : ne(schema.vehicle.tag, "hidden"),
```

Some capability and inheritance pairs are refused until a behavioural test proves them, `softDeletable` among them (`loom.target-unsupported`).

## `Self id` — self-reference inside a capability

A capability that needs to reference its own implementor uses `Self id`; the expander rewrites `Self id` → `<Host> id` when it splices the capability into each aggregate. `Self id` **outside** a capability is `loom.self-outside-capability`.

```ddd
capability hierarchical {
  parent: Self id?           // becomes `parent: Order id?` when applied to Order
}
aggregate Order is hierarchical, has crud { subject: string }
```

```ts
// <context>/order.ts (node) — the concrete self-FK the backends see
static create(input: { subject: string; /* … */ parent?: Ids.OrderId | null }): Order {
  // … parent: input.parent ?? null
}
```

## `ignoring` — bypassing a filter at a read site

On a read the clause has exactly two homes: a query-time projection's `where` slot (*before* `join` / `group by` / `select`), and an inline repository read (`let xs = Agg.all(…) ignoring …`, `Agg.all(…) ignoring …`, `if let o = Agg.find(C) ignoring …`, `Agg.getBy(…) ignoring …`). `ignoring *` drops every capability filter on the aggregate; `ignoring A, B` drops exactly those capabilities'. The `let` form rides an ordinary postfix chain, so `group by o.status ignoring softDeletable` also *parses* — it would bind the clause to the grouping expression, where nothing reads it back, so any position other than the two above is `loom.ignoring-clause-placement`; naming a capability the aggregate lacks is `loom.filter-bypass-unknown-capability`, naming one that contributes no filter (`ignoring timestamped`) is `loom.filter-bypass-no-filter`. All five backends honour the bypass (EF `IgnoreQueryFilters`, a dropped Drizzle / SQLAlchemy / Ecto conjunct, a Hibernate `@FilterDef`/`@Filter` the read disables) — the per-backend output is in [chapter 10](10-repositories-and-queries.md#ignoring--capability-filter-bypass). A *principal* filter (`currentUser` in the predicate) rides the JPQL `@Query` on Java; a widened read there omits that conjunct from its query, so the bypass covers principal and non-principal filters alike.

A read that drops the tenant floor draws the warning `loom.tenancy-filter-bypass`. It sees committed rows only, so it comes before the first write of its transaction; after one it is an error (`loom.ignoring-read-after-write`, [`../tenancy.md`](../tenancy.md)).

A `create(…)` call takes the clause too, and there it skips the named capability's stamp for that row. The call then sets every field the capability stamps (`loom.ignoring-create-missing-field`). A create cannot skip `tenantOwned` (`loom.ignoring-create-tenant`), and a `send` takes no clause (`loom.ignoring-send`).

```ddd
let r = Reminder.create(note: cmd.note, createdAt: cmd.at, createdBy: cmd.by,
                        updatedAt: cmd.at, updatedBy: cmd.by) ignoring timestamped, attributed
```

```ddd
criterion Big of Order = this.total > 1000
// … let xs = Order.all(Big()) ignoring *   — skips every capability filter
```

## The built-in capabilities

Seven capabilities ship in the toolchain prelude (`src/macros/prelude.ts`) — usable by name with nothing declared. A user `capability` of the same name wins (the prelude is a default, not an override). All are opt-in (`appendOnly` is described [above](#appendonly--rows-written-once)); no aggregate is given a version counter it does not ask for.

| Capability | Fields it contributes | Filter / stamps |
|---|---|---|
| **`timestamped`** | `createdAt` / `updatedAt` (`stamped datetime`) | `stamp onCreate { createdAt := now()  updatedAt := now() }`, `stamp onUpdate { updatedAt := now() }` |
| **`attributed`** | `createdBy` / `updatedBy` (`stamped User id` — the principal-id type; prelude-only, a hand-written `User id` does not resolve, and the columns emit as `string`) | `stamp onCreate { createdBy := currentUser  updatedBy := currentUser }`, `stamp onUpdate { updatedBy := currentUser }`. Needs a principal (`loom.stamp-principal-without-auth`) |
| **`softDeletable`** | `isDeleted` (`internal bool`), `deletedAt` (`protected datetime?`) | `filter not this.isDeleted` — the `softDelete()` / `restore()` **operations** are the separate `softDelete` macro; compose `is softDeletable has softDelete`. A user field named `isDeleted` of another type is `loom.softdelete-field-collision` |
| **`tenantOwned`** | `tenant: <Registry> id unchecked` (`internal`) — the only field tenancy adds to a row, stored as `tenant_id` | `stamp onCreate { tenant := currentTenant }`, `filter this.tenant == currentTenant`; without a tenancy it is `loom.tenant-owned-without-tenancy` ([`../tenancy.md`](../tenancy.md)) |
| **`tenantRegistry`** | none | none — marks the registry aggregate named by `tenancy using <Registry>`, a flat list of tenants; the registry is self-scoped, never `tenantOwned`; the block writes it, and an authored `is tenantRegistry` is refused (`loom.tenant-registry-authored`) |
| **`optimisticallyConcurrent`** | `token rowVersion: int = 1` (column `row_version`) | none — shows the row's version to the client, which sends it back on a write (`If-Match`; a mismatch is a 409). Opt-in: no aggregate has it unless the model applies it. On node every row has the counter with or without it ([Concurrent saves](03-domain-modeling.md#concurrent-saves)). Refused on `persistedAs: eventLog` (`loom.target-unsupported`). `version` is an ordinary field name (plain data, any type); a user `rowVersion: int` is accepted as the counter (it is what `unfold` ejects); a non-`int` `rowVersion`, or another spelling that snake-cases to `row_version`, is `loom.version-field-collision` |

Nothing retries a lost version race or a refused serializable commit inside a request: the client gets the error and decides. The language has no lock construct; concurrency control is the row-version check.

```ddd
context Inventory {
  aggregate Item is timestamped, attributed, softDeletable, optimisticallyConcurrent has crud(updateOnly: true), softDelete {
    name: string
    create(name: string) { }
  }
}
```

`crud(updateOnly: true)` leaves out the generic `create` and `destroy`, so `softDelete` is the only way to remove an item. Plain `has crud, softDelete` adds a `destroy` too, and that one is a hard delete: `DELETE /{id}` removes the row and does not set `isDeleted`. The compiler points it out with a suggestion (`loom.crud-hard-delete`).

The `softDeletable` `filter not this.isDeleted` is **non-principal**, so no auth is needed and all five backends emit it:

::: tabs backend
== node
```ts
// <context>/item.repository.ts — !isDeleted AND-ed into every read
const itemRows = await conn.select().from(schema.items).where(not(eq(schema.items.isDeleted, true)));
```
== dotnet
```csharp
// <Context>/Infrastructure/Configurations/ItemConfiguration.cs — named query filter
builder.HasQueryFilter("IsDeletedFilter", x => !x.IsDeleted);
```
== java
```java
// items/domain/Item.java — a static restriction on the entity (+ a Hibernate filter `ignoring` can disable)
@SQLRestriction("not (is_deleted)")
public class Item { … }
```
== python
```python
# app/<context>/repository.py
rows = (await self._session.execute(select(ItemRow).where(not_(ItemRow.is_deleted)).order_by(_order).limit(page_size).offset(offset))).scalars().all()
```
== elixir
```elixir
# lib/api/inventory/item_repository.ex — Ecto where clause threaded onto every read
query = from(record in Api.Inventory.Item, where: not record.is_deleted)
```
::: end

The `attributed` stamps thread `currentUser` — each backend through its own stamping seam (§[`stamp`](#stamp-oncreateonupdate-----lifecycle-assignments)):

::: tabs backend
== node
```ts
// platform/audit-stamp.ts — createdBy / updatedBy from the caller who saves
return { ...row, createdAt: new Date(), createdBy: actorId, updatedAt: new Date(), updatedBy: actorId };
```
== dotnet
```csharp
// Infrastructure/Persistence/AuditableInterceptor.cs
case Item e:
    if (entry.State == EntityState.Added)
    {
        ctx.Entry(e).Property(x => x.CreatedAt).CurrentValue = DateTime.UtcNow;
        ctx.Entry(e).Property(x => x.UpdatedAt).CurrentValue = DateTime.UtcNow;
        ctx.Entry(e).Property(x => x.CreatedBy).CurrentValue = RequestContext.Current!.CurrentUser!.Id;
        // … UpdatedBy
    }
    if (entry.State == EntityState.Modified)
    {
        ctx.Entry(e).Property(x => x.UpdatedAt).CurrentValue = DateTime.UtcNow;
        // … UpdatedBy
    }
    break;
```
== java
```java
// items/domain/Item.java
@CreatedDate      Instant createdAt;
@LastModifiedDate Instant updatedAt;
@CreatedBy        String createdBy;
@LastModifiedBy   String updatedBy;
```
== python
```python
# app/<context>/domain.py
def _stamp_on_create(self, current_user: User) -> None: …
def _stamp_on_update(self, current_user: User) -> None: …
# app/<api>/<segment>.py:  ticket._stamp_on_create(current_user)  /  ticket._stamp_on_update(current_user)
```
== elixir
```elixir
# lib/api/inventory/item_repository.ex — insert applies the onCreate stamps
|> Ecto.Changeset.put_change(:created_at, DateTime.utc_now() |> DateTime.truncate(:second))
|> Ecto.Changeset.put_change(:created_by, current_user && current_user.id)
|> Ecto.Changeset.put_change(:updated_at, DateTime.utc_now() |> DateTime.truncate(:second))
|> Ecto.Changeset.put_change(:updated_by, current_user && current_user.id)
```
::: end

The `softDelete` macro contributes the operations the capability deliberately omits:

```ts
// <context>/item.ts (node)
public softDelete(): void {
  this._isDeleted = true;
  this._deletedAt = new Date();
  this._assertInvariants();
}
public restore(): void {
  this._isDeleted = false;
  this._deletedAt = null;
  this._assertInvariants();
}
```

## Relationship to macros

A `capability` subsumes the field/filter/stamp surface; **operations and structure stay macros** — `softDelete` (the `softDelete()`/`restore()` ops), `softDelete` on a context (context-wide application), `crud` (canonical `create(...)` / `destroy {}` plus an `update(...)`, built from the host's writable fields; `crud(updateOnly: true)` leaves deletion to `softDelete`), and the `scaffold*` family. `crud` builds its parameters from the host's fields minus two sets: fields another macro contributed (origin-tagged), and fields whose access modifier keeps them off the payload (`protected`, `stamped`, `token`, `internal`; `update` also drops `immutable`) — so the `timestamped` / `attributed` columns, `softDeletable`'s `isDeleted`, `tenantOwned`'s `internal tenant` and the default `version` token are all out. A plain field a user capability contributes is **in**: `tenantScoped`'s `tenantId: string` above lands in `create(input: { subject; total; tenantId; … })`. Audit is the capability [`changeAudited`](#changeaudited--every-row-change-recorded); there is no `audited` modifier on an aggregate, `operation`, `create` or `destroy`. See [`../scaffold-macros.md`](../scaffold-macros.md).

## Validation rules

- `is <X>` naming no capability → `loom.unknown-capability`; `has <X>` naming no macro → `loom.unknown-macro`; a macro after `is` (or a capability after `has`) → `loom.macro-word-mismatch`; a capability on a `ui` / `api` host → `loom.capability-host-invalid`.
- A capability with no implementors is allowed (declared but unused).
- A capability's `filter` / `stamp` body type-checks against **each** implementing aggregate — e.g. a `stamp onCreate { createdBy := currentUser }` requires every implementor to carry a `createdBy` field; a missing field is an IR-validation error. A `filter` outside the queryable subset → `loom.criterion-not-selectable`.
- `Self id` outside a capability → `loom.self-outside-capability`.
- A principal-referencing `filter` or `stamp` on a deployable with no auth → `loom.context-filter-no-principal` / `loom.stamp-principal-without-auth`; a lifecycle stamp on an event-sourced aggregate (other than `tenantOwned`'s stream-tenant stamp) → `loom.stamp-on-event-sourced-invalid`; reading a stamp field in the stamped body → `loom.stamp-read-before-flush`.
- A user field colliding with a built-in's flag → `loom.softdelete-field-collision` (a non-`bool` `isDeleted` under `softDeletable`), `loom.version-field-collision` (a non-`int` `rowVersion`, or a `row_version` / `RowVersion` field, on an aggregate that `is optimisticallyConcurrent`; on node any field stored in `row_version`, on every aggregate).
- `tenantOwned` outside a tenant system (no `tenancy using` block) → `loom.tenant-owned-without-tenancy`; a tenancy claim not typed `<Registry> id` → `loom.tenancy-claim-type-mismatch`; `tenantRegistry` written by hand → `loom.tenant-registry-authored`.
- `ignoring` placement / target → `loom.ignoring-clause-placement`, `loom.filter-bypass-unknown-capability`, `loom.filter-bypass-no-filter`.
