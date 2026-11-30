**Spike S13 (.NET): context-first output by hand (no branch, no PR).** RAN = executed in scratch; READ = from code/issue text. I used the standing reading (ruling 208: one project, folders per context). The project-per-context text of this issue is READ only.

**Model.** `examples/acme.ddd`, deployable `api` (dotnet, 3 contexts: Products, Orders, Customers; only cross-context edge is `Orders → Product id`). Generated, then a scratch script moved files and rewrote namespaces; no generator edits. Postgres 16, .NET 10.

**Tree (RAN).**
```
Api.csproj  Host/Program.cs
Kernel/      Money, IDomainEvent, exceptions, RequestContext, ports (IUnitOfWork…)   ns Api.Kernel
Platform/    Db/{StorageSession,PersistencePorts,QueryablePaging} Http/filters Middleware Observability Serialization Handlers/ValidationBehavior
Products|Orders|Customers/
  Published/ ids, OrderStatus, OrderConfirmed      ns Api.<Ctx>.Published
  Domain/    aggregate, I<Agg>Repository, criteria
  Db/        <Ctx>DbContext, <Agg>Configuration, <Agg>Repository, Migrations/
  Http/      controllers        Handlers/  Commands Queries Requests Responses Workflows
  <Ctx>Module.cs   (Add<Ctx>Module: DbContext on StorageSession + repositories)
```
**Persistence (RAN).** One `DbContext` per context (`HasDefaultSchema`, own `MigrationsHistoryTable("__EFMigrationsHistory","<schema>")`, `[DbContext(typeof(<Ctx>DbContext))]` on its migration). A `StorageSession` (scoped, one `NpgsqlConnection`) is shared by all three. On a fresh DB the Host's migrate loop created `products|orders|customers.__EFMigrationsHistory`, one row each; EF created the history schema itself (no manual `CREATE SCHEMA`; this answers the open point in #5380). Cross-context step: a scratch endpoint began one transaction on the session, did `UseTransaction` on `OrdersDbContext` + `CustomersDbContext`, saved through both repositories. Rollback left 0/0 rows, commit 1/1. Bug found: `StorageSession` must implement `IDisposable` as well as `IAsyncDisposable` (the sync migrate scope disposes it).

**Compile / boot / e2e (RAN).** `dotnet build` 0 errors. One hand fix: `Orders/Db/OrderRepository` needs `using Api.Platform` for the `ApplyPaging` extension (token-based import generation can't see extension methods). Booted on Postgres; the generated `Acme.e2e.test.ts`: **3/5 pass, identical to the flat baseline**; the 2 failures target `catalog_web`/`catalog_api`, which I did not boot. Warm clean build: flat 2.4 s, context 2.6 s.
Not run: generated `Tests/Api.Tests`, the Dapper path, NetArchTest, docker build, multi-project build.

**Violations today (flat output, RAN grep/census).**
| Construct | Where |
|---|---|
| `Microsoft.EntityFrameworkCore.DbUpdateConcurrencyException` in handlers | `Application/{Products,Orders,Customers}/Commands/Destroy*Handler.cs` (3) |
| `Ardalis.Specification` in Domain (library, not EF; grey for 526) | `Domain/Orders/FindAllByOrdersByCustomerSpec.cs` |
| Global per-kind folders and one namespace each | `Domain/{Ids,Events,Enums,Criteria,ValueObjects}`: 4 ids, 3 contexts |
| One `AppDbContext` with all 3 `DbSet`s + configurations; every repository takes it | `Infrastructure/Persistence` |
Cross-context edge: only `Orders → ProductId`, so the model-named rule (519) already holds in the flat code; it is just not checkable.
After the move my census (519: other context only via `Published`; 526: Domain never imports Db/Http/Handlers/Platform/EF/ASP.NET) reports **0**. It first reported 1 and 2 spurious imports that my script added by matching a parameter/property name to a type name (`Order`, `CustomerId`); I removed them. Mutants (RAN): `Products/Domain→Orders.Db`, `Orders/Domain→Orders.Db`, `Customers/Http→Products.Db`, `Orders/Domain→Microsoft.EntityFrameworkCore` all fire; `dotnet build` accepts all four.

**Build system vs census.** In one project, `dotnet build` enforces neither rule (RAN). With a project per context (READ): a reference catches use of an *unreferenced* context only. `Orders → Products` exposes `Products.Db` too, the same finding as the node spike, so 519 needs a separate `Published` project or the census. 526 inside a context needs the census (or NetArchTest) either way. Only the census can check "named in the model".

**Emitter touch points (READ).**
- `adapters/by-layer-layout.ts`, `by-feature-layout.ts`, `layout-namespaces.ts`: becomes the one context layout; `layout-namespaces.ts` already rewrites namespaces/usings after placement and handles splits.
- `index.ts` (~285–611, 2023) + `emit/ids.ts`, `events.ts`, `enums-vos.ts`, `criteria-emit.ts`, `spec-emit.ts`: per-context path + namespace.
- `emit/efcore.ts` (1565 lines): per-context `DbContext`; move `Fork/TrackerOf/SaveChangesWith` to a platform base. 27 files spell `AppDbContext` (`emit/{repository,migrations,program,persistence-ports,outbox,audit,seed,timer,consumer-inbox,dapper-*}.ts`, `workflow-emit.ts`, `projection-emit.ts`, `auth-emit.ts`, …).
- `emit/migrations.ts`: `[DbContext]` per chain. `emit/program.ts` (2016 lines): `AddXModule`, migrate loop, `/ready` and `/__test/reset` off `StorageSession`.
- `emit/persistence-ports.ts`: `EfUnitOfWork`/stores are bound to `AppDbContext`; with N contexts `IUnitOfWork` is ambiguous. I dropped the registration, which is unsolved.
- `cqrs/commands.ts`: Destroy handler's EF exception becomes a kernel port exception.

**Plan facts (#5379) needed.** (1) Per declaration: owning context + layer (published/domain/db/http/handlers/kernel/platform), including workflows and handlers (`placeOrder` → Orders). (2) `contextSurface(ctx)`: the exact `Context.Name` references, so usings come from the model, not tokens. (3) Per context: schema, migration chain id, history table. (4) Storage → hosted contexts, so `StorageSession` and module wiring need no re-derivation. (5) Kernel type set. (6) Owner namespace of platform extension methods. (7) The qualified-reference set the census reads.

**PR order (each ≤1 day).** 1. #5379 facts + census (dotnet waived). 2. Split the global Ids/Events/Enums/Criteria files per context, same folders (byte-diff the rest). 3. `DbContext` per context + `StorageSession` + per-chain migrations (#5380) + the ports binding. 4. Move paths via the one layout adapter; remove `directoryLayout` (#5378). 5. Remove EF from Destroy handlers, then flip the census to enforcing.

---
_Generated by [Claude Code](https://claude.ai/code)_
