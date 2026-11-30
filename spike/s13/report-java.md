**Spike S13 (Java): context-first output by hand (no branch, no PR).** RAN = executed in scratch; READ = from code/issue text. I used the standing reading (ruling 208): one Gradle project, packages per context. The Gradle-subproject text of this issue is READ only.

**Model.** `examples/acme.ddd` with deployable `api` switched to `platform: java` (3 contexts; only cross-context edge `Orders → Product id`). Generated, then a scratch script moved files, rewrote packages/imports and edited Flyway wiring; no generator edits. JDK 25, Gradle 9, Postgres 16.

**Tree (RAN).**
```
build.gradle.kts  settings.gradle.kts   com/loom/api/Application.java (host, scan root)
kernel/    DomainException*, Paged, DomainEvent, Money
platform/  config/* (filters, CatalogLog, RequestContext, MigrationCatalogConfig), ApiExceptionAdvice, Health/TestReset controllers, OffsetLimitPageRequest
products|orders|customers/
  published/ ids, OrderStatus, OrderConfirmed
  domain/    <Agg>, OrderLine, <Agg>Repository (port), <Agg>Criteria
  db/        <Agg>JpaRepository, <Agg>RepositoryImpl
  http/      controllers (Orders also: workflows + SalesApiRoutes controllers)
  handlers/  <Agg>Service, Create/Update requests+validators, responses, Paged, workflows
resources/db/migration/<ctx>/V…sql
```
The flat output already uses a `features/<plural>/` package: all 17 files of `features/orders` (aggregate, JPA repo, service, controller, DTOs) share one package.

**Persistence (RAN).** One `EntityManagerFactory` (single storage; per-storage EMFs from the #5382 comment are not tried). Flyway: `spring.flyway.enabled=false`; `MigrationCatalogConfig` now builds one `Flyway` per context (`schemas(ctx)`, `defaultSchema(ctx)`, `table("flyway_schema_history")`, `createSchemas(true)`, `locations(db/migration/<ctx>)`, same catalog callback). Fresh DB: `products|orders|customers.flyway_schema_history` exist and 3 `migration_applied` events were logged.

**Compile / boot / e2e (RAN).** `compileJava` and `compileTestJava`: 0 errors, no package-private access breakage after the split. One script bug fixed: a token heuristic imported aggregate `Order` into the Spring `@Order` filters. In emitted code the plan must drive imports (see below). `bootJar` built and booted on Postgres; the generated `Acme.e2e.test.ts` gives **3/5, identical to the flat baseline** (the 2 failures target `catalog_web`/`catalog_api`, not booted). Warm `compileJava --rerun-tasks`: flat 8.8 s, context 8.7 s.
Not run: ArchUnit, a multi-subproject Gradle build, Spring Modulith, docker build, JUnit execution.

**Violations today (flat, RAN grep/census).**
| Construct | Where |
|---|---|
| `domain` imports `features.*` | `domain/criteria/{Customer,Order,Product}Criteria` (3); they also import Spring Data `Specification` |
| `application` imports `features.*` | `application/workflows/{OrdersWorkflows,ListOrdersByCustomerHandler}` (a query handler filed under `workflows`) |
| `api` reaches into `application` and `features` | `SalesApiRoutesController`, `OrdersWorkflowsController` |
| Layers share a package | `features/<ctx>`: aggregate + `JpaRepository` + `RepositoryImpl` + service + controller. A layer rule is not expressible |
| Global `domain/{ids,events,enums}` mix contexts | 4 ids, 3 contexts |
After the move my census (519 and 526 over imports) reports **0 violations**, plus 3 framework flags: Spring Data `Specification` in `domain` for all three `*Criteria`. That is grey: #5382 forbids Spring *Web* and `platform` in `domain`, not Spring Data. The census first flagged 2 spurious `orders.domain.Order` imports from `Sort.Order` that my script added; I removed them. Mutants (RAN): `products.domain→orders.db`, `orders.domain→platform`, `customers.http→products.db`, `orders.domain→orders.http` all fire; `compileJava` accepts all four.

**Build system vs census.** One Gradle project: `compileJava` enforces neither rule (RAN). With a subproject per context (READ): a dependency blocks only an *unreferenced* context. `orders → products` exposes `products.db` as well (same finding as the node spike). ArchUnit (READ, generated, run in the compile tier) covers 526 inside a context. "Only what the model names" (519) is a model fact that ArchUnit would need fed from the plan, so it is a census either way.

**Emitter touch points (READ).**
- `adapters/by-layer-layout.ts`, `by-feature-layout.ts`, `index.ts` (2227 lines): one context layout.
- About 35 `emit/*.ts` files spell `<pkg>.domain.{ids,events,enums,common,valueobjects}` or `features.<plural>`: `ids`, `events`, `enums-vos`, `entity`, `repository`, `service`, `api`, `dto`, `validator`, `workflow*`, `criteria`, `seed`, `tests`, `channels`, `scheduler`, `projection-*`, …
- `emit/criteria.ts`: `*Criteria` has to live in `domain` without importing `features`, so the `Specification` must go to `db`, or the entity import must be via the port.
- `emit/observability.ts` (`MigrationCatalogConfig`): per-context Flyway. `emit/migrations.ts`: `db/migration/<ctx>/`. `emit/program.ts`: `application.yml` and `spring.flyway.enabled=false`.
- `emit/tests.ts`: `OrderTests` moves to `orders.domain`.

**Plan facts (#5379) needed.** (1) Per declaration: owning context + layer, including workflows and query handlers. (2) `contextSurface(ctx)`: exact `Context.Name` references, so imports come from the model, not tokens (`Sort.Order`, `@Order` are the collision cases). (3) Per context: schema, migration chain, Flyway location. (4) Storage → hosted contexts (per-storage EMF, `@EntityScan` packages). (5) Kernel type set. (6) Names that collide with framework types (`Order`, …) so the emitter qualifies them. (7) The qualified-reference set the census reads.

**PR order (each ≤1 day).** 1. #5379 facts + census (java waived). 2. Split global `ids/events/enums/criteria` per context; `Criteria` out of `domain`. 3. Per-context Flyway chains (#5380). 4. Move to `<ctx>/{published,domain,db,http,handlers}` via the layout adapter; drop `directoryLayout` (#5378). 5. Flip the census to enforcing; add the generated ArchUnit test for layers inside a context.

---
_Generated by [Claude Code](https://claude.ai/code)_
