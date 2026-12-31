# Loom

> **The speed of no-code. The keys to the codebase.**

Loom is a high-level DSL that lets you describe complete systems at the
altitude of a no-code platform &mdash; and walk away with real, owned
source code across five backends (**Hono**, **.NET**, **Phoenix
LiveView**, **Java/Spring Boot**, **Python/FastAPI**) and six frontends
(**React**, **Vue**, **Svelte**, **Angular**, **Feliz** (F#/Fable),
**Flutter**).  No vendor lock-in.  No scaling cliff.  Every layer is
generated from one model, so the layers share one contract (a target
can still lag on a feature &mdash; the known gaps are listed; see
[What's in the box](#whats-in-the-box)).  Just the model, a visual
builder, and full ownership of every line that's generated.

The supported pair is the node (Hono) backend with the React frontend and
the `shadcn` pack.  The other backends and frontends are frozen and
experimental, and any other stack gets a [skeleton](docs/skeleton.md) and
the conformance gate, `ddd conform`.

- All the speed of no-code
- All the source you'd write by hand
- Zero vendor lock-in

**Live site:** <https://loom-harness.github.io/Loc/> — landing, browser
playground (typed editor + visual system builder + live preview +
in-browser test runner), and the full documentation set.

---

## At a glance

| | |
|---|---|
| **Backends** | Hono · .NET · Phoenix LiveView · Java/Spring Boot · Python/FastAPI |
| **Frontends** | React · Vue · Svelte · Angular · Feliz (F#/Fable) · Flutter |
| **Design systems** | Mantine · shadcn/ui · MUI · Chakra (React) · Vuetify · shadcnVue (Vue) · shadcnSvelte · Flowbite (Svelte) · Angular Material · PrimeNG · Spartan/NG (Angular) · Phoenix HEEx (coreComponents, daisyui) — swap any time |
| **Visual tools** | Typed editor · system builder · live preview · in-browser test runner |
| **Quality story** | `requirement` → `solution` → `testCase` → `test` → `ddd verify` → per-requirement Definition-of-Done verdicts |
| **LLM-safe** | One source of truth · validated before emission · refactor the model, regenerate the stack |

## Versus the alternatives

Every shortcut to building a system has a hidden tax &mdash; lock-in,
drift, framework jail, or a scaling cliff.  Loom is the row where
everything turns into a check mark:

- **vs no-code/low-code** (Bubble, Retool, OutSystems, Mendix,
  Appsmith): same minutes-to-first-prototype, but you own the source,
  there's no scaling cliff, no platform lock-in.
- **vs starter kits / frameworks** (Rails, Phoenix, Blitz, Wasp):
  same source ownership, but Loom is a single source of truth across
  *all* layers (frontend, backend, DB, tests) instead of one
  framework's conventions.
- **vs AI codegen** (Cursor projects, v0, Bolt, Lovable): same speed
  at the prompt, but no architectural drift after a few prompts &mdash;
  the model is the source of truth, the LLM can't hallucinate fields
  the model doesn't have or write a frontend that disagrees with its
  backend.

Full feature-by-feature comparison: <https://loom-harness.github.io/Loc/#compare>.

## Quickstart

You need **Node 22.12+** and **Docker** (with `docker compose`).

```bash
git clone https://github.com/Loom-Harness/Loc.git && cd Loc
npm install                                   # also builds the CLI (the `prepare` script)
node bin/cli.js new demo --platform node      # writes ./demo/main.ddd + a README with run steps
cd demo
node ../bin/cli.js generate system main.ddd -o .
docker compose up --build
```

Open <http://localhost:3001> for the generated React UI (the API is on
<http://localhost:3000>).  The API's OpenAPI document is in
`contracts/api.openapi.json`, and served at `/openapi.json` (the node backend
asks for the scrape token there: `curl -H 'Authorization: Bearer
dev-scrape-token' localhost:3000/openapi.json`).  `--platform`
takes `node`, `dotnet`, `elixir`, `java` or `python`; `--template blank`
starts from an empty system instead of the CRUD starter.  Behind a
TLS-intercepting proxy, the generated Dockerfiles need its CA first &mdash;
see [Proxy CAs](docs/tools.md#proxy-cas-sandboxed-builds).

**There is no global `ddd` on your PATH after this** — `npm install` in a
clone does not link the bin.  Every command below is spelled
`node bin/cli.js <args>` from the repo root; `npx ddd <args>` works too,
but only inside the clone &mdash; anywhere else it fetches an unrelated npm
package named `ddd` (Loom is not published to npm).  Add
`alias ddd='node "$PWD/bin/cli.js"'` if you want the short form in a shell
session.

## Quick example

A complete `.ddd` source &mdash; domain, deployables across three
runtimes, an end-to-end test.  It ships as
[`examples/quickstart.ddd`](examples/quickstart.ddd):

```ddd
system Acme {
  subdomain Sales {
    context Orders has handlers {

      enum OrderStatus { Draft, Confirmed }

      event OrderConfirmed { order: Order id, at: datetime }

      aggregate Order is optimisticallyConcurrent {
        customerId: string check customerIdIsRequired: customerId.trim().length > 0
        protected status: OrderStatus = Draft
        placedAt: datetime
        contains lines: OrderLine[]

        // An order has a lifecycle, so it writes its own create and operations
        // instead of `has crud`.
        create(customerId: string, placedAt: datetime) { }

        derived display: string = customerId

        derived total: Money =
          Money { amount: lines.sum(l => l.subtotal.amount), currency: USD }

        invariant confirmedOrderMustHaveLines: lines.count > 0 when status == Confirmed

        function isMutable(): bool = status == Draft

        operation confirm() {
          precondition onlyDraftOrdersCanBeConfirmed: isMutable()
          precondition orderMustHaveAtLeastOneLine: lines.count > 0
          status := Confirmed
          emit OrderConfirmed { order: id, at: now() }
        }

        // Only `AddProduct` below calls this: a customer must not choose the price.
        internal operation addLine(productId: Products.Product id, qty: int, price: Money) {
          precondition linesCanOnlyBeAddedToDraftOrders: isMutable()
          precondition quantityMustBePositive: qty > 0
          lines += OrderLine { productId: productId, quantity: qty, unitPrice: price }
        }

        entity OrderLine {
          productId: Products.Product id
          quantity: int
          unitPrice: Money
          derived subtotal: Money =
            Money { amount: unitPrice.amount * quantity, currency: unitPrice.currency }
          invariant lineQuantityMustBePositive: quantity > 0
        }
      }

      // Reads the price from the catalog and stores a copy on the line.
      command AddProduct { id: Order id, product: Products.Product id, qty: int }
      commandHandler AddProduct(cmd: AddProduct) {
        let price = send Products.PriceOf { product: cmd.product }
        let order = Order.get(cmd.id)
        order.addLine(cmd.product, cmd.qty, price)
      }
    }
  }

  subdomain Catalog {
    context Products has handlers {
      aggregate Product is optimisticallyConcurrent, has crud {
        sku: string check skuIsRequired: sku.trim().length > 0
        price: Money
        derived display: string = sku
      }

      // The current price, for another context to ask.
      published query PriceOf { product: Product id }
      queryHandler PriceOf(q: PriceOf): Money { return Product.get(q.product).price }
    }
  }

  storage primary { type: postgres }
  resource orderState   { for: Orders,   kind: state, use: primary }
  resource productState { for: Products, kind: state, use: primary }

  // Pick the runtime: node, dotnet, python, java or elixir.  Switch any time.
  api SalesApi has routes(of: Sales) {
    route POST "/orders/{id}/add_product" send Orders.AddProduct
  }
  api CatalogApi has routes(of: Catalog)
  deployable api { platform: node, contexts: [Orders, Products], resources: [orderState, productState], port: 3000, serves: [SalesApi, CatalogApi] }

  ui WebApp has pages(of: [SalesApi, CatalogApi]), home { }

  // The React frontend targets any backend.
  deployable webApp {
    platform: web
    targets:  api
    ui: WebApp { SalesApi: api, CatalogApi: api }
    design:   shadcn
    port:     3001
  }

  test e2e "create and confirm an order" against api {
    let prod = CatalogApi.createProduct(sku: "W-1", price: { amount: money("5.0"), currency: USD })
    let ord  = SalesApi.createOrder(customerId: "c-1", placedAt: "2024-01-01T00:00:00Z")
    SalesApi.addProduct(id: ord.id, product: prod.id, qty: 3)
    SalesApi.confirmOrder(id: ord.id)
    let read = SalesApi.getOrderById(id: ord.id)
    expect(read.status).toBe(Confirmed)
    expect(read.lines.length).toBe(1)
  }
}

language Domain {
  term Order { plural: Orders }
  term OrderLine { plural: OrderLines }
  term Product { plural: Products }
}
```

```bash
node bin/cli.js generate system examples/quickstart.ddd -o ./out
cd out && docker compose up -d --build
```

The first command writes a runnable multi-project tree +
`docker-compose.yml` + healthchecks + generated migrations + e2e suite;
the second starts the API on port 3000 and the React app on port 3001.

**Every REST route the backends serve is mounted under `/api`**, named by
the aggregate's snake_cased plural — so it is
`curl localhost:3000/api/orders` (and `/api/orders/{id}`), not
`/orders`.  The full surface of a generated backend is its
`contracts/<deployable>.openapi.json`, also served at `GET /openapi.json` (on
node, [to the scrape token only](docs/observability.md)).

## CLI

```bash
node bin/cli.js new <name> [--platform node|dotnet|elixir|java|python] [--template blank|crud]  # scaffold a starter project
node bin/cli.js parse <file.ddd>                       # parse + validate, exit non-zero on errors
node bin/cli.js generate system <file.ddd> -o <out>    # full multi-deployable tree + docker-compose.yml
node bin/cli.js snapshot        <file.ddd> -o <out>    # capture immutable provenance/<ts>-<guid>.json (provenance rule snapshot)
node bin/cli.js verify          <file.ddd> --results <results.json>  # join existing test-results onto the requirements graph → verification/verification.{json,md} (gates the exit code; does NOT run the suites)
node bin/cli.js verify  <file.ddd> --from-vitest <report.json>  # …reading `vitest run --reporter=json` directly
node bin/cli.js migrate add <name> <file.ddd>          # record schema changes in migrations/ (also `migrate status|remove|rebase`)
node bin/cli.js diff    <file.ddd> [--git <ref>]       # classify model changes: compatible / breaking-for-clients / breaking-for-data
node bin/cli.js patch   <file.ddd> --patches <p.json>  # apply node-addressed model patches
node bin/cli.js trace   <logfile> -o <out>             # map a stack trace back to .ddd source (needs `generate system --sourcemap`)
node bin/cli.js breakpoints <file.ddd> --line <n> -o <out>  # resolve a .ddd line to the generated file:line(s)
node bin/cli.js i18n    <extract|init|sync|status|check|approve|export|import|prune> <file.ddd>  # translator workflow
```

Every flag and sub-command is in [`docs/tools.md`](docs/tools.md#cli); `node bin/cli.js <command> --help` is the source of truth.

Common flags:

| Flag | Effect |
| --- | --- |
| `-o, --out <dir>` | Output directory (`generate system`, `snapshot`, `new`).  Created if missing. |
| `-w, --watch` | Re-run `generate system` on every save of the `.ddd` source. |
| `--dry-run` | Print the plan with `write` / `skip` annotations; touch nothing (`generate system`, `snapshot`). |

`ddd parse` exits non-zero on validation errors.  `generate system` runs validation first and refuses to emit if
there are errors.

## What's in the box

**Five backends from one source.** Hono (TypeScript), ASP.NET Core
(.NET), Phoenix LiveView (Elixir, plain Ecto/Phoenix), Spring Boot
(Java), and FastAPI (Python).  Six frontends &mdash; React, Vue,
Svelte, Angular, Feliz (F#/Fable/Elmish), Flutter.  Pick per
deployable.  Switch any time.  One wire contract, derived from one
model, and checked on every PR by the cross-backend wire differential
([`docs/conformance.md`](docs/conformance.md)); idiomatic per-runtime
output.  Not every feature reaches every backend yet: the known
per-backend gaps are listed in the
[unsupported register](src/diagnostics/unsupported-register.ts) (each
row a `loom.*-unsupported` diagnostic the compiler raises) and in
[`docs/conformance.md` § What the harness can't catch](docs/conformance.md#what-the-harness-cant-catch).

**Thirteen design packs.** Mantine, shadcn/ui, MUI, Chakra (React),
Vuetify, shadcnVue (Vue), Flowbite, shadcnSvelte (Svelte), Angular
Material, PrimeNG, Spartan/NG (Angular), and the Phoenix HEEx packs
(coreComponents, daisyui) ship in-tree.  shadcn/ui on React renders the
whole page DSL; the others are frozen and render static pages, without
api calls.  Bring your own &mdash; design packs are
just templates against a small page contract.

**Browser playground.** Typed editor with LSP support, visual system
builder for deployables and modules, live preview of the generated
app booting in a sandboxed iframe, in-browser test runner.  Same
`.ddd` source across all views.  Open it at
<https://loom-harness.github.io/Loc/playground/>.

**Built-in traceability.** Declare `requirement`, `solution`, and
`testCase` alongside your domain.  Executable tests link back to test
cases; `ddd verify` rolls results into per-requirement
Definition-of-Done verdicts in `verification/verification.{md,json}`.  No
separate Jira/CI/git triangulation.

**LLM-safe by construction.** One source of truth across frontend,
backend, database, and tests &mdash; they regenerate together.  The DSL
is small enough to fit in a prompt.  Validation gates catch
hallucinated fields and out-of-scope references before any code is
emitted.

**Per-aggregate generation.** Aggregate roots with private state,
factories, invariant checks, derived properties, domain events.
Repositories with `find-by-id`, `save`, `find-all`, plus your finds,
all with master-detail load/save.  HTTP routes per operation and find.
Generated migrations (Drizzle / EF Core / Ecto / JPA / SQLAlchemy).  Generated UI pages
(list, detail, create) with a modal-form button per public operation.
Generated end-to-end tests against the live stack &mdash; the same DSL
test runs against whichever runtime you point it at.

## Examples

| Example | Highlights |
| --- | --- |
| [`sales.ddd`](examples/sales.ddd) | DDD basics &mdash; `Order` aggregate with `OrderLine` parts, built-in `Money` value object, `OrderStatus` enum, `OrderConfirmed` event, an `OrdersByCustomer` criterion read through `Order.all(…)`, test blocks. |
| [`banking.ddd`](examples/banking.ddd) | Optional fields, multiple aggregates with cross-references via `X id`, richer criterion filters over the aggregates' reads. |
| [`inventory.ddd`](examples/inventory.ddd) | Nested parts, explicit `ids guid` override on an aggregate. |
| [`money-primitive.ddd`](examples/money-primitive.ddd) | The `Money` primitive and how decimal arithmetic is preserved across backends. |
| [`provenance.ddd`](examples/provenance.ddd) | `provenanced` fields + the runtime trace SDK for explaining business decisions. |
| [`roster.ddd`](examples/roster.ddd) | `X id[]` association collections and the join tables generated for them. |
| [`sales-ui.ddd`](examples/sales-ui.ddd) | **Historical prototype &mdash; does not parse.** The page-metamodel discussion's target syntax; several names in it were never shipped or were retired. Kept as the design record (its own header says so); read [`docs/page-metamodel.md`](docs/page-metamodel.md) for the shipping page DSL. |
| [`acme.ddd`](examples/acme.ddd) | Full system mode &mdash; multi-deployable, OpenAPI parity-checked.  See the [annotated walkthrough](examples/acme.md). |
| [`acme-order-explicit.ddd`](examples/acme-order-explicit.ddd) | The `Order` pages of `acme.ddd` written by hand; asserted byte-equivalent in CI. |
| [`showcase.ddd`](examples/showcase.ddd) | Multi-pack design showcase; exercised by the design-pack matrix in CI. |
| [`event-sourcing.ddd`](examples/event-sourcing.ddd) | An event-sourced ledger aggregate: `apply` folds over an append-only event stream. |
| [`timers.ddd`](examples/timers.ddd) | `timerSource` &mdash; time as an event source feeding workflows. |
| [`seeding.ddd`](examples/seeding.ddd) | Database seeding in the top-level context form. |
| [`tasks-vanilla.ddd`](examples/tasks-vanilla.ddd) | Plain Phoenix + Ecto on `platform: elixir`. |
| [`lifecycle.ddd`](examples/lifecycle.ddd) | Canonical CRUD lifecycle via `crud`. |
| [`document.ddd`](examples/document.ddd) | The three saving shapes: relational, `document`, `embedded`. |
| [`vue-showcase.ddd`](examples/vue-showcase.ddd) | The acme system with a `platform: web` frontend (Vuetify pack). |
| [`svelte-shop.ddd`](examples/svelte-shop.ddd) | A themed system with a Svelte frontend. |

## Project layout

```
src/
  language/        # Langium grammar, scoping, themed validators, type system, LSP, .ddd printer
  macros/          # macro pipeline — expander, registry, authoring API, stdlib (scaffold/softDelete/crud)
  ir/              # IR types, lowering, enrichment, validation
  generator/
    typescript/    # shared TypeScript emitter (consumed by the Hono backend)
    dotnet/        # ASP.NET Core + EF Core + Mediator backend
    java/          # Spring Boot + Spring Data JPA backend
    python/        # FastAPI + SQLAlchemy backend
    elixir/        # Phoenix LiveView backend (plain Ecto/Phoenix, HEEx walker)
    react/ vue/ svelte/ angular/ feliz/ flutter/   # the six frontends + walker targets + page-object generators
    _packs/        # design-pack discovery + loader (13 pack families)
    _walker/       # cross-framework walker registry + WalkerTarget contract
    _expr/ _type/ _workflow/   # shared dispatchers + per-backend leaf tables
    _obs/          # observability catalog + per-backend log renderers
  platform/        # PlatformSurface registry + version pinning; Hono: shared emitter in platform/hono/shared, registered node@v5 in platform/hono/v5
  system/          # multi-deployable orchestrator + docker-compose + the derived docs/ and contracts/ artifacts
  verify/          # ddd verify rollup (joins test results onto traceability)
  mcp/ dap-server/ # MCP + DAP stdio-server cores (Node-only islands over src/tools + src/dap)
  cli/             # bin entry point
  util/            # naming + code-building helpers

packages/          # published workspaces: @loom/core · @loom/backend-hono-v5 · @loom/ui-test-driver · ddd-mcp · ddd-dap
web/               # browser playground (editor, system builder, live preview, test runner)
vscode/            # VS Code extension (LSP client)
designs/           # 13 design-pack families (versioned) — mantine, mui, chakra, shadcn (React); vuetify, shadcnVue (Vue); flowbite, shadcnSvelte (Svelte); angularMaterial, primeng, spartanNg (Angular); coreComponents, daisyui (HEEx)
stacks/            # versioned generated-project dependency manifests (v1, v3, vue1, sv1, ng1)
test/              # vitest suites + opt-in docker e2e
examples/          # sample .ddd sources
docs/              # full reference documentation
```

## VS Code extension

The sibling [`vscode/`](vscode/) package ships a minimal VS Code
extension that bundles the Loom language server.  Install locally
from a built `.vsix`:

```sh
cd vscode
npm install
npm run build
npm run package      # produces loom-ddd-0.1.0.vsix
code --install-extension loom-ddd-0.1.0.vsix
```

What you get: syntax highlighting, hover with inferred types,
go-to-definition (including member access), type-driven completion,
workspace symbols (Cmd+T), a "Loom: Generate from current file"
command, and an "Unfold macro" code action that rewrites a
`has X(...)` item into its expanded source in place.  See
[`vscode/README.md`](vscode/README.md) for details.

## Documentation

[`docs/README.md`](docs/README.md) is the canonical doc index.
The headline references:

| Doc | Contents |
| --- | --- |
| [`language-reference/`](docs/language-reference/README.md) | The language reference &mdash; every construct, with the code it generates. |
| [`page-metamodel.md`](docs/page-metamodel.md) | The `ui` / `page` / `component` surface, the page macros and the closed walker-stdlib primitive set. |
| [`architecture.md`](docs/architecture.md) | System-level composition &mdash; `module`, `deployable`, `api`, `storage`, `ui` and how they wire together. |
| [`generators.md`](docs/generators.md) | Per-platform feature matrix &mdash; what each backend emits, file-by-file. |
| [`design-packs.md`](docs/design-packs.md) | Design-pack authoring guide; how to add your own pack version. |
| [`platforms.md`](docs/platforms.md) | Backend registry, `family@version` pinning, the `PlatformSurface` contract. |
| [`tools.md`](docs/tools.md) | CLI usage, `.loomignore`, watch mode, Docker workflow, OpenAPI parity check, proxy CAs. |

Per-feature references &mdash; [`auth.md`](docs/auth.md),
[`tenancy.md`](docs/tenancy.md),
[`workflow.md`](docs/workflow.md),
[`payloads.md`](docs/payloads.md),
[`inheritance.md`](docs/inheritance.md),
[`channels.md`](docs/channels.md),
[`extern.md`](docs/extern.md),
[`capabilities.md`](docs/capabilities.md),
[`scaffold-macros.md`](docs/scaffold-macros.md),
[`provenance.md`](docs/provenance.md),
[`observability.md`](docs/observability.md),
[`traceability.md`](docs/traceability.md),
[`conformance.md`](docs/conformance.md),
[`migrations.md`](docs/migrations.md),
[`verify.md`](docs/verify.md),
[`debugging.md`](docs/debugging.md) &mdash; plus
[`macro-api.md`](docs/macro-api.md) for the macro authoring surface,
[`loom-artifacts.md`](docs/loom-artifacts.md) for the derived
artifacts, and
[`license-faq.md`](docs/license-faq.md) for usage terms.

Work state &mdash; the roadmap, open gaps, who is on what &mdash; lives in
[GitHub issues](https://github.com/Loom-Harness/Loc/issues). The legacy
design record (plans, proposals, audits, the mission plan) is no longer in
the tree; [browse it in history](https://github.com/Loom-Harness/Loc/tree/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs).

Plus [`experience_gathered.md`](experience_gathered.md) &mdash; running
retrospective of design choices and gotchas; worth reading before
non-trivial changes.

## Maturity & known limitations

Loom is **pre-1.0** (`0.1.0`), not yet published to npm.  Read this before
adopting it:

- **The language is still moving.** Surface syntax changes between
  releases (removed clauses stop parsing, and every
  model in this repository is rewritten in the same change), and parts of it are being redesigned &mdash; see the
  [`vision`](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Avision) issues.
- **A valid model is not yet a guarantee of valid output.** `ddd parse`
  catches what the validators know about, but a model can still be
  misgenerated on some targets.  Treat `generate` **plus the target
  toolchain's own build** (and the generated e2e suite) as the real gate.
- **One pair is supported.** The Hono (`node`) backend with the React
  frontend and the `shadcn` pack.  Every other backend, frontend and design
  pack is frozen and experimental.  Compare open bugs per
  target: [node](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Abug+label%3Aarea%3Anode) ·
  [dotnet](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Abug+label%3Aarea%3Adotnet) ·
  [elixir](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Abug+label%3Aarea%3Aelixir) ·
  [java](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Abug+label%3Aarea%3Ajava) ·
  [python](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Abug+label%3Aarea%3Apython) ·
  [frontend](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Abug+label%3Aarea%3Afrontend).
- **Open defects in generated code** are tracked, not hidden:
  [`security`](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Asecurity) ·
  [`P0`](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3AP0) ·
  [all open bugs](https://github.com/Loom-Harness/Loc/issues?q=is%3Aissue+is%3Aopen+label%3Abug).
- **The escape hatch is narrow.** An [`extern`](docs/extern.md) hook
  reaches its aggregate's own state, but gets no database, unit-of-work
  or principal context and no channel to inject your own services;
  anything richer means pinning hand-written files in `.loomignore`
  (see [the customization gradient](docs/customization-gradient.md)).

These links are live queries &mdash; status lives on the issues, not in
this file.

## Test suite

- **1,300+ test files / 9,000+ tests** cover parsing, validation, all
  five backends and six frontends, the system orchestrator, the CLI,
  design-pack rendering, and the cross-platform OpenAPI parity harness.
- **Opt-in suites** gated on `LOOM_E2E=1` /
  `LOOM_TS_BUILD=1` / `LOOM_REACT_BUILD=1` / `LOOM_DOTNET_BUILD=1` /
  `LOOM_JAVA_BUILD=1` / `LOOM_PYTHON_BUILD=1` /
  `LOOM_PHOENIX_VANILLA_BUILD=1` / `LOOM_OBS_E2E*=1` build and boot the
  generated stacks against real toolchains (vitest, tsup, tsc,
  `dotnet build /warnaserror`, `gradle testClasses bootJar`,
  `uv sync` + ruff + mypy + pytest, `mix compile --warnings-as-errors`).
- **CI matrix** generates every example against every design pack and
  `tsc --noEmit`s the frontend output; the backends are compiled against
  real toolchains &mdash; .NET `dotnet build /warnaserror`'d, Java built
  with Gradle, Python type-checked with mypy, and Phoenix compiled
  against plain Ecto/Phoenix in an Elixir docker image.

## License

The **generator** in this repository is proprietary to Loom-Harness
&mdash; see [`LICENSE`](LICENSE).  The source is published for
viewing; every right not granted there is reserved.

The **code Loom generates** is licensed to you under the **MIT
License**, with none of the generator's terms attaching to it.  That grant covers
everything the generator writes &mdash; every file `ddd generate`
(including `ddd generate system`) emits into `<outdir>/`, and every
file `ddd new` scaffolds &mdash; and it holds regardless of which verb
produced the file.  Production users can ship generated projects
without inheriting the generator's terms.

The grant lives in the generator's own licence terms (this `LICENSE`
plus [§2 of the licence FAQ](docs/license-faq.md#2-what-about-the-code-loom-generates)),
**not** in a file written into your output directory.  `ddd new` does
scaffold a `LICENSE` file carrying the MIT grant into the starter
project it creates; `ddd generate` deliberately writes none &mdash; it
emits build output into a tree whose identity files are yours, and a
`LICENSE` it re-created on every regenerate would overwrite your own.
**Nothing about the grant depends on that file**: generated output is
MIT whether or not a `LICENSE` sits beside it.

For the full posture &mdash; what counts as Competing Use, how runtime
helpers are licensed when they ship inside generated projects, and
what to tell legal/procurement &mdash; see
[`docs/license-faq.md`](docs/license-faq.md).
