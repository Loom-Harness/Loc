# Platforms — the backend registry

The `platform:` slot on a `deployable` picks which backend renders it.
Every platform is implemented by a `PlatformSurface` in
`src/platform/`, registered in `src/platform/registry.ts`.  This doc
covers the registered set, how a `platform:` value is resolved, and
what each platform contributes.

For per-construct generator output (DTO shapes, route files, repository
shapes), see [`generators.md`](generators.md) — that's the one with the
per-platform file maps.  This doc covers the **registry contract**:
which platforms exist, what flags they carry, and how backend
versioning works.

## Registered platforms

| `platform:` keyword | Surface file | Default port | Needs DB | Mounts UI |
|---|---|---|---|---|
| `node` (default and only version `node@v5`; Hono web framework) | `src/platform/hono/v5/index.ts` (shared surface factory: `src/platform/hono/shared/index.ts`) | 3000 | ✓ | ✗ |
| `dotnet` (default `dotnet@v10`) | `src/platform/dotnet.ts` | 8080 | ✓ | ✓ (when `ui:` is declared) |
| `elixir` (default `elixir@v1`; the only spelling: `phoenix` / `phoenixLiveView` are not platform names, though `phoenixLiveView` remains a valid ui `framework:` value) | `src/platform/elixir.ts` | 4000 | ✓ | ✓ (fullstack) |
| `python` (default `python@v1`) | `src/platform/python.ts` | 8000 | ✓ | ✓ (when `ui:` is declared — dotnet-style dual mode) |
| `java` (default `java@v1`) | `src/platform/java.ts` | 8081 | ✓ | ✓ (`ui:` embedded-SPA mount; `hosts:` gated) |
| `web` (static-bundle SPA — the bound ui's `framework:` picks `react` (default), `vue`, `svelte` or `angular`) | `src/platform/web.ts` | per framework: react 3001, svelte 3002, vue 3003, angular 3004 | ✗ | ✓ |
| `feliz` (Fable/F#/Elmish SPA — `dotnet fable` + vite, self-hosting) | `src/platform/feliz.ts` | 3005 | ✗ | ✓ (hosts only `framework: feliz`) |
| `flutter` (mobile axis — Dart/Flutter + Riverpod, self-hosting `flutter build web`) | `src/platform/flutter.ts` | 3006 | ✗ | ✓ (hosts only `framework: flutter`) |
| `gateway` (one front door over the web deployables its `gathers:` lists; after version 1, refused until then) | `src/platform/gateway.ts` | 8080 | ✗ | ✗ |
| `mock` (contract-class backend — hosts contexts and `serves:` apis with no domain logic or database) | `src/platform/mock.ts` | 3000 | ✗ | ✗ |

**Live and frozen.** `node` is the reference backend and `web` with
`framework: react` and `design: shadcn` the reference ui; they take new
rendering.  `dotnet`, `elixir`, `python`, `java`, `feliz` and `flutter`, the
`vue`, `svelte`, `angular` and `phoenixLiveView` frameworks, and every design
pack but `shadcn` are **frozen and experimental**: they keep compiling and keep
their behaviour, take no new rendering and no bug fixes, and refuse a construct
added after the freeze with `loom.target-frozen-unsupported`.  A frozen
backend answers the list reads of a workflow's instances, a projection's rows
and a row's history with every row as a plain list, where `node` answers a page;
the generated test client wraps that list as one page, so a `test e2e` reads the
same on both.  A target's `frozen` fact says which targets are frozen (`src/platform/target-facts.ts`); the rules
are in [`agent-runbook.md`](agent-runbook.md#frozen-targets).  `gateway` and
`mock` render no domain or ui and are live.

A `gateway` comes after version 1, which refuses it (`loom.gateway-after-v1`).  It is neither a frontend nor a backend: it hosts no context, ui or
database, and its `gathers:` clause lists the web deployables it serves, each
under a base path (`gathers: [ backoffice at "/", ops at "/ops" ]`).  Its
parts are frontend deployables (`web`, `feliz`, `flutter`) that all target one
backend; the full rule set is in [the language reference](language-reference/02-systems-and-topology.md#gateway-platform--gathers).
Compose runs the gateway as an nginx service and a cluster gets the same
routes as one Ingress; each part is built and served under its path.
What a target is reads off its `facts`: `gathersWebDeployables` marks the
gateway.

A `mock` deployable stands in for a backend at the api contract.  It takes
`contexts:` and `serves:` like a backend, and a frontend `targets:` it exactly
as it targets one, but it runs no domain logic and owns no database, broker,
migrations, metrics or tracing — `servesContractOnly` in its `facts` marks
it, and the persistence, tenancy and channel checks skip it as they skip a
frontend.  Its project (`src/platform/mock/`) is a Hono app with the `node`
backend's routes: the same paths, methods, operationIds, request and response
schemas and declared statuses, so its `/openapi.json` is the `node` backend's
for the same model.  It answers them from an in-memory store of wire rows,
seeded at start with generated rows, and simulates no rule, permission,
tenancy check or workflow.  A `dataSources:` list on it is accepted and binds
nothing.

A frontend's framework is the `ui`'s own `framework:` clause, never the
deployable's: one `ui` renders in exactly one framework, and a `web`
deployable renders whichever static-bundle framework its ui names
(D-WEB-PLATFORM).

```ddd
ui Shop {
  framework: vue
  page Home { route: "/" body: Heading { "Shop", level: 1 } }
}
deployable shop { platform: web, targets: api, ui: Shop, design: vuetify }
```

- **Needs DB** — the system orchestrator (`src/system/index.ts`)
  reads this flag to decide whether to emit a per-deployable
  (idempotent) `CREATE DATABASE` line in `db-init/00-create-databases.sql` and
  wire a `depends_on: db` healthcheck plus the `db-bootstrap` one-shot
  (`service_completed_successfully`) in `docker-compose.yml`.
- **Mounts UI** — whether the deployable validator allows a `ui:`
  binding on this platform.  `web` / `feliz` / `flutter` always mount; `dotnet`, `java` and `python` are
  dual-mode (mount when `ui:` is declared, otherwise backend-only);
  `elixir` always mounts (fullstack LiveView); `node` never does.

> **`flutter` is the mobile axis, not a sixth web SPA.**  Like Feliz it is a
> self-hosting frontend (own SDK build, not a vite static bundle), so it hosts
> only its own `framework: flutter` UI and dispatches through
> `src/generator/flutter/`.  It emits a Dart/Flutter (Material 3) app on
> Riverpod: wire models (`sealed class` for payload unions), `ConsumerWidget`
> pages, `Notifier` state + actions, `FutureProvider` reads for `QueryView`, and
> `StatefulWidget` forms (`CreateForm` / `OperationForm` / `DestroyForm`).  From
> the one Dart source the emitted `Makefile` builds **three surfaces** — web
> (`make web`, the compose-served surface), Android (`make apk`), and iOS
> (`make ipa`); the native folders are materialised on demand (`make prepare`).
> The web build is compiled per-PR by `generated-flutter-build.yml`
> (`flutter analyze` + `flutter build web`); the native surface has no CI gate
> yet.

## Resolving a `platform:` value

The grammar accepts two forms:

```ddd
deployable api1 { platform: node,        ...  }              // bareword
deployable api2 { platform: "node@v5",   ... }              // pinned
```

Resolution happens in two parts (see `parseBuiltinPlatformRef` in
`src/platform/registry.ts`):

1. **Bareword backend** — resolves through `BUILTIN_PLATFORM_LATEST`
   to today's default version.  Currently: `node → v5`,
   `dotnet → v10`, `elixir → v1`, `python → v1`, `java → v1`.
   Older in-tree versions can stay resolvable through an explicit pin
   (`BUILTIN_PLATFORM_EXTRA_VERSIONS` in `src/platform/metadata.ts`);
   no backend registers one today.  A pin to an unregistered version is
   `loom.platform-version-unknown`, listing the registered versions.
   Frontend platforms (`web`, `feliz`, `flutter`)
   intentionally aren't versioned at the platform layer — their
   version lives on the design pack / stack axis (see
   [`design-packs.md`](design-packs.md)).

   > **What `vN` means.** A backend package's Loom version tracks the
   > **package's own dependency-major evolution**, *not* the platform's
   > name and *not* the JS runtime. `node@v5` — today's default and only
   > version — carries **zod 4, TypeScript 6,
   > vitest 4** (`src/platform/hono/v5/pins.ts`), with Hono itself still on
   > 4.x because there is no Hono 5. Elsewhere the number does line up with
   > the defining framework (`dotnet@v10` tracks **.NET 10**, `mantine@v9`
   > tracks Mantine 9). What `node@v5` is definitely *not* is "Node.js 5".
   > (Sources never spell this out: every deployable uses the bareword
   > `platform: node`, and `@v5` is only the internal qualified ref the
   > resolver fills in.)
2. **Pinned `family@version`** — looked up directly in the
   registered backend surfaces.  Unknown versions are a validation
   error that lists the available pins (`backendVersionsForFamily`).

Both forms resolve to the same `PlatformSurface` instance the system
orchestrator dispatches against.

## Realization axes — picking *how* a backend renders

Beyond *which* backend, a deployable can pick *how* that backend
realises the code, via an optional block on `platform:` — the
**realization axes** (full design in
[`proposals/platform-realization-axes.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/platform-realization-axes.md);
in-flight tracker in
[`plans/realization-axes-rollout.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/realization-axes-rollout.md)):

```ddd
deployable api { platform: dotnet { persistence: dapper }   ...  serves: none }
deployable web { platform: node   { persistence: mikroorm } ...  serves: none }
```

Each axis has a per-platform **menu** of real adapters; an out-of-menu or
not-yet-implemented value is a validation error that lists what's
available. The one axis is **`persistence:`**:

| Platform | `persistence:` | Default |
|---|---|---|
| `dotnet` | `efcore`, `dapper` | `efcore` |
| `node` | `drizzle`, `mikroorm` | `drizzle` |
| `elixir` | `ecto` | `ecto` |
| `java` | `jpa` | `jpa` |

`python` has no adapter menu.

- **The default (`efcore` / `drizzle`) is the full-surface adapter** — every
  aggregate shape, inheritance, associations, audit/provenance, etc.
- **The alternates (`dapper`, `mikroorm`) match their default on aggregate
  shape**: every relational / document / embedded / event-sourced / inheritance
  (TPH+TPC) shape, containment (incl. recursive part-in-part), associations,
  filters, audit / provenance / managed fields, retrievals, seeds, and the
  workflow outbox all emit. `dapper` answers like EF Core on the wire and
  `mikroorm` like Drizzle, and both map the one schema the shared migration
  chain creates, so either shares a database with any other backend. The
  alternates share the generated **domain layer** with the default and only
  swap the persistence layer (Dapper SQL repositories / MikroORM
  `EntitySchema` + `EntityManager`), so a project can switch persistence
  without touching its domain code. What they refuse is one *placement*, never
  a shape: a `tablePrefix:` on the deployable's dataSource binding
  (`loom.dapper-unsupported` / `loom.mikroorm-unsupported`), because their
  SQL names tables unprefixed; a `schema:` is honoured through the
  connection's `search_path`. For the same reason two contexts of one
  deployable may not own the same table name there
  (`loom.persisted-table-collision`): one would read and write the other's
  rows. The default adapters name the schema and accept it.

  Use `persistence: efcore` / `drizzle` on a deployable that needs one of the
  refused placements.

**Event-sourcing** (`persistedAs: eventLog` + `apply(...)`) emits on **node,
.NET, Python, Java and Elixir** (append-only per-aggregate `<agg>_events`
stream, fold-on-load). A dedicated **Marten**
document/event-store backend is **3rd priority (if ever)**: `D-DOCUMENT-AXIS`
(see [`decisions.md`](decisions.md)) currently pins *no new Marten backend* —
the event log lives on the existing relational stores.

`persistence:` is the only user-selectable axis. Each backend has one fixed
emission style (`cqrs` on dotnet, `layered` elsewhere) and one directory layout,
neither selectable: node lays out context-first (`host/` · `platform/` ·
`kernel/` beside one folder per context and one per served api,
`src/generator/typescript/layout.ts`), dotnet by layer (`Domain/` ·
`Application/` · `Infrastructure/` · `Api/`), java packages by context (`<context>/domain/`, `application/`, `persistence/`), elixir follows
Phoenix contexts (`lib/<app>/<context>/` beside `platform/` and `kernel/`, one web unit per served api under `lib/<app>_web/`,
`src/generator/elixir/layout.ts`), and python lays out by context
(`app/<context>/` · `app/kernel/` · `app/platform/` · `app/host/`). So a `platform { … }` block accepts
only `persistence:` (`ddd.langium`; validator `RealizationAxis`). See
D-REALIZATION-AXES in `decisions/`.

### Phoenix backend (plain Ecto/Phoenix)

`platform: elixir` emits plain `Ecto.Schema` / `Ecto.Changeset` / `Ecto.Repo`
over `Phoenix.Endpoint` + LiveView. The former `foundation: ash` is **removed**,
and with it the `foundation:` axis itself. A would-be
`foundation:` clause no longer parses.

The document sub-case below is the one feature with a partial story:

| Feature | `elixir` (vanilla) | Gate (fail-fast) |
|---|---|---|
| Event-sourced storage `persistedAs: eventLog` | ✓ emits (incl. every `apply(…)` fold shape²) | — |
| Event-sourced **workflow** (`persistedAs: eventLog` saga) | ✓ emits (per-correlation stream + fold) | — (no per-backend gate) |
| Provenanced fields (runtime trace) | ✓ emits | — |
| `shape: document` aggregate | ✓ CRUD + finds/ops/functions/returning-ops; small residual gated¹ | `loom.vanilla-document-unsupported` (sub-case) |
| `or`-union-returning op with `emit`/`add`/`remove` body | ✓ full bodies | — |
| State persistence, unions, carriers, filters, stamping, inheritance | ✓ emits | — |

¹ `vanilla` emits the document CRUD surface (an `(id, data, version)` jsonb
table) plus **custom finds** (in-memory `Enum.filter` over the `data` map, incl.
value-object-subfield reads), **named operations** (body over the `data` map →
`update/2`), pure **functions** (over the `data` map), **returning ops**
(`: A or B` → tagged tuple), paged and union finds, containment mutation, and
**collection reads over the aggregate's own in-memory lists** (`lines.sum(l =>
l.qty)` / `.count` / `.any(λ)` over a containment `embeds_many`, `.contains`
over a scalar array) — DEBT-07 + Route A. It also applies **capability filters**
(`filter` / `policy` / tenancy) on every document read, evaluated in-app over
the rehydrated `%<Agg>.Data{}` embed. The residual that stays gated:
provenanced ops, derived and dereferenced-entity reads, collection ops over a
REFERENCE collection (`X id[]` — a join table a jsonb blob has no equivalent
for), and value-object METHOD calls; host those on node/dotnet/python/java.

² An `apply(e: E) { … }` fold rebinds in-memory state (an ES aggregate has no
state table), so EVERY fold shape emits — `src/generator/elixir/vanilla/fold-stmt-emit.ts`
(M-T6.2, shared by the aggregate and event-sourced-workflow folds):
- scalar compound `-=` (`balance -= e.amount`) → arithmetic;
- primitive-collection `+=` (`tags += e.tag`) → list append;
- value-object-collection `+=` (`charges += Money{…}`) → a plain map appended
  inline (NO `<agg>_charges` child schema is emitted for an ES aggregate — it
  has no child table);
- contained-**entity-part** `+=` (`boxes += Box{…}`) → a plain map over the
  part's wire shape with a freshly minted `id` and `[]` for any of the part's
  own containments (part-in-part), since the ES path emits no `%Ctx.Box{}` Ecto
  struct — mirroring the other backends' ES folds (node: `Box._create({ id:
  Ids.newBoxId(), … })`).

Before M-T6.2 the compound-mutation shapes were silently dropped (a `# unsupported
applier statement` comment that compiled green while losing the transition).
Minting the contained-part id in the fold makes it non-deterministic across
replays: a replay mints a different id than the original apply did.

Every emitter is compiled against real Elixir/Ecto by
`elixir-vanilla-build.yml` (one fixture per feature under
`test/e2e/fixtures/elixir-vanilla-build/`), so the gate is verified, not paper.

## Backend versioning

Backend families are discoverable through an injectable source
(`setBackendSource` / `resetBackendSource` in `registry.ts`) so the
playground can back it with a VFS impl instead of `fs` /
`node_modules`.  The in-tree set is exposed by
`defaultBuiltInBackends()`.

Each registered backend ships a manifest:

```ts
interface LoomBackendManifest {
  kind: "backend";
  family: BackendFamily;       // "node" | "dotnet" | "elixir" | "python" | "java"
  backendVersion: string;         // e.g. "v5"
  core: string;                // semver range against @loom/core
}
```

`src/platform/registry.ts` registers one version per backend family.  The Hono
backend's emitter and surface factory live in `src/platform/hono/shared/`;
`src/platform/hono/v5/` is the registered version's pin set fed through that
factory.  A directory carries a version name only while that version is
registered (D-HONO-SHARED in `decisions.md`).  Adding a second version for a
family means:

1. Build the new surface (e.g. `src/platform/hono/v6/index.ts`),
   typically by feeding a new pin set through the existing surface
   factory and applying upstream migration steps.
2. Add an entry in `inTreeBackends` (`src/platform/registry.ts`) with
   the new manifest + surface.
3. Optionally flip `BUILTIN_PLATFORM_LATEST[family]` once the new
   version is the recommended default.  Pinning via
   `platform: "<family>@<version>"` is the opt-out for projects that
   want determinism across toolchain upgrades.

## The `PlatformSurface` contract

Every surface implements:

| Member | Role |
|---|---|
| `name` | Discriminator matching the `Platform` IR / grammar token. |
| `defaultPort` | Used when the deployable doesn't specify one. |
| `needsDb` | Drives `db-init` script + `depends_on: db` wiring. |
| `mountsUi` | Drives validator acceptance of `ui:` on this platform. |
| `isFrontend` | True for the frontend platforms (`web` / `feliz` / `flutter`). |
| `hostableFrameworks` | The ui `framework:` values this platform can serve. |
| `capabilities` | What the target renders, per construct × position — `src/util/target-capabilities.ts`. |
| `facts` | What the target is — its default ui framework, whether it carries a `design:`, whether it is fullstack, serves realtime, implements the shared-table layout — `src/platform/target-facts.ts`.  UI-framework facts (pack format, what `design:` selects, and the frontend `axes` — `stateHome` × `handlerTopology` and the `dataAccess` that follows, from `src/util/frontend-axes.ts`; see D-LIVEVIEW-REFERENCE) live in the same file, read through `frameworkFacts(framework)`. |
| `adapters?()` / `adapterDefaults?()` | The live persistence / style / layout adapter menu and its defaults (backends that have one); `src/platform/resolve-adapters.ts` reads them, `adapter-metadata.ts` mirrors them as client-safe data. |
| `debugLaunch?({ deployable, slug, contexts })` | The editor launch configuration for debugging the generated project, or `undefined`. |
| `emitProject({ contexts, deployable, sys, migrations, emitTrace })` | Returns `Map<path, content>` for the deployable's project tree. |
| `composeService({ deployable, sys, slug })` | Returns the docker-compose stanza (env, internal port, DB dependency). |
| `operations` | The operational contract — see below. |

`emitProject` is the platform's entire output surface.  It MUST be
self-contained — no cross-platform calls.  The system orchestrator
in `src/system/` composes the resulting per-deployable file maps into
one tree and writes the cross-cutting `docker-compose.yml`,
`db-init/`, and the derived `docs/` / `contracts/` artefacts on top.

### The operational contract

`operations` (`src/platform/operations.ts`) is what the generated service
promises whatever runs it — compose, the k8s manifests, the Helm chart:

| Field | Meaning |
|---|---|
| `health` | `liveness` (dependency-free), `readiness` (DB-aware) and the `compose` healthcheck endpoint.  The k8s probes and the compose healthcheck read these; nothing in `src/system/` names a path. |
| `env({ deployable, sys })` | Every variable the deployable's code reads, as `boot` (refuses to start without it), `deploy` (its fallback is right only in the dev compose network) or `optional`.  Compose and the k8s manifests must both wire every `boot` / `deploy` one — `test/platform/env-contract-conformance.test.ts`; the chart's `wiring` block is built from the `deploy` tier. |
| `healthcheck(port, path)` / `healthcheckBinaries` | The compose `test:` command and the binaries it needs in the runtime image. |
| `listen` | Address families the listener accepts — `ipv4`, `dual-stack`, or the defect `ipv6-required` (k8s probes dial IPv4). |
| `log` | `loom-json` (the shared envelope, `docs/observability.md`), `framework-json` or `text`, plus the log-level env var. |
| `broker` | Broker-client resilience: reconnect, the outbox rides out a broker outage without spending attempts, a post-commit publish failure keeps the commit, bounded retry dead-letters under the generated ACL, competing relays publish each row once, trace propagation, messaging metrics. The retry, backoff and claim numbers are decided once in `src/generator/_channels/delivery-policy.ts` and rendered by each backend's channel emitter (`test/system/channel-delivery-policy-census.test.ts`). |
| `migrations` | The boot migrator is idempotent on reboot and applies a changed non-last module. |
| `gaps` | The open issue behind every fact above a platform does not meet yet. |

The register is honest: `test/platform/operations-contract.test.ts` fails
when an unmet fact names no issue or a gap outlives its fact, so a fix flips
the fact and deletes its gap together.

### Per-target knowledge lives on the target's row

Lowering, the validators and system composition (`src/ir/`, `src/language/`,
`src/system/`) never compare a platform or ui-framework name against a
literal.  A fact about one target is a field on its row — `facts` for what it
is, a `capabilities` verdict for what it renders, a capability-table scope
for a rule that applies only to the targets it describes — and the front half
reads that field.  Adding a target therefore means adding its rows, not
editing a branch under `src/ir/lower/`.  The Biome plugin
`biome-plugins/no-target-name-literal.grit` refuses such a comparison in
those directories, so `npm run lint` fails on one.

### `platform: node` does not mount a UI — a settled non-goal

`node` is the only backend with `mountsUi: false`, and that is **deliberate,
not a gap**: the Hono emitter serves JSON only.  It emits no static-asset
middleware (`serveStatic` appears nowhere in `src/platform/hono/`), so there is
nothing for a `ui:` binding to be served *by*.  A React/Vue/Svelte/Angular UI
against a node backend is its own deployable — an nginx-served bundle with
`targets:` pointed at the API — which is the shape every shipped example uses.
The four `mountsUi: true` backends (dotnet, java, python, elixir) each host a
bundle from their own web server; node's runtime has no equivalent story that
does not amount to reimplementing one.

Re-open this only with the static-serving emission in hand, not the flag:
flipping `mountsUi` alone would admit a `ui:` binding that generates a
deployable serving 404s for every page.

> **Known inconsistency (recorded, not fixed):** node's descriptor still
> declares `hostableFrameworks: STATIC_BUNDLE_FRAMEWORKS`.  That field is
> read only by the `loom.ui-framework-unhostable` rule, which is itself
> guarded by `platformMountsUi(...)` — so on node it is unreachable data
> that reads as a capability claim the emitter does not honour.  Emptying it
> touches the `adapter-metadata.ts` mirror and its consistency test, so it is
> a separate change.

## Cross-references

- [`generators.md`](generators.md) — per-platform feature matrix
  (what each backend emits, file-by-file).
- [`architecture.md`](architecture.md) — how `subdomain`, `deployable`,
  `api`, `storage`, `resource`, and `ui` compose into a runnable system.
- [`design-packs.md`](design-packs.md) — frontend versioning via
  design pack + stack.
- [`technical.md`](technical.md) — pipeline phases, including how
  phase ⑨ dispatches over the platform registry.
- [`plans/backend-packages.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/backend-packages.md) — the
  in-flight design for distributing backends as installable npm
  packages.
