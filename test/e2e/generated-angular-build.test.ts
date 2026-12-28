import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { withPlurals } from "../_helpers/plurals.js";
import { withoutRefusedThemeTokens } from "../_helpers/theme.js";
import { asRoot } from "../_helpers/versioned.js";
import {
  assertExternUserModulesUnchanged,
  externUserModules,
  externUserPathSource,
  seedExternUserModules,
} from "./support/extern-user-path.js";
import { installGeneratedProjectAsync } from "./support/npm-install.js";
import { limiter, PARALLELISM, sh } from "./support/parallel.js";

// ---------------------------------------------------------------------------
// Generator build gate for the Angular frontend: generate a system with an
// angular deployable, npm-install the emitted project, and `ng build` it (the
// Angular CLI typechecks + bundles in one step — no separate `--noEmit` like the
// Vue/React harnesses).  Catches generator/pack drift invisible to the IR-level
// tests.  Angular renders no api call, so every page holds page state.
//
// Run modes:
//   1. `LOOM_ANGULAR_BUILD=1 npx vitest run …` (or `npm run test:angular-build`).
//   2. `LOOM_ANGULAR_BUILD_CASE=<name|name:pack>[,…]` filters to those cases —
//      a bare name selects it on every pack.
//
// CI runs the selected cases in ONE job, PARALLELISM at a time
// (support/parallel.ts), so the toolchain install happens once rather than
// once per case.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

const SHARD = process.env.LOOM_ANGULAR_BUILD_CASE;
const ENABLED = process.env.LOOM_ANGULAR_BUILD === "1" || SHARD !== undefined;

interface Case {
  name: string;
  source: string;
  angularDir: string;
  /** Markers that MUST appear somewhere under the emitted project's `src/`
   *  before it is built.  A build case is only as good as what it generates:
   *  if the emitter stops producing the surface the case exists to compile, a
   *  green `ng build` says nothing.  Spelling the marker out turns that silent
   *  hollowing-out into a failure. */
  mustEmit?: readonly string[];
  /** Hand-written modules (path relative to the project) written before
   *  generating; generating must leave each byte-identical. */
  userModules?: Readonly<Record<string, string>>;
}

/** Minimal angular system — one aggregate and one explicit static page. */
const MINIMAL: Case = {
  name: "minimal",
  angularDir: "web",
  source: `
    system Shop {
      subdomain Sales {
        context Orders has handlers {
          aggregate Customer is optimisticallyConcurrent, has crud {
            name: string
            email: string
          }
        }
      }
      ui WebApp {
        framework: angular
        page Home {
          route: "/"
          title: "Home"
          body: Heading { "Home" }
        }
      }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      api SalesApi has routes(of: Sales)
      deployable api { platform: node, contexts: [Orders], serves: SalesApi, dataSources: [ordersState], port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** The page set of a CRUD app, over page state: a `Home` page and one `area`
 *  per aggregate, each with its own `List`, `New` and `Detail` page, so the
 *  router emitters and the per-area file and class names compile together.
 *  Angular renders no api call, so the pages hold their own data.
 *
 *  `mustEmit` pins the parameterised route and the second area's list route. */
const SCAFFOLD: Case = {
  name: "scaffold",
  angularDir: "web",
  mustEmit: ['path: "orders/:id"', 'path: "customers/new"', "app-table"],
  source: `
    system Shop {
      subdomain Sales {
        context Orders has handlers {
          aggregate Customer is optimisticallyConcurrent, has crud {
            name: string
            email: string
          }
          aggregate Order is optimisticallyConcurrent, has crud {
            total: int
            tags: string[]
          }
          valueObject OrderRow { code: string  total: int }
        }
      }
      api SalesApi has routes(of: Sales)
      ui WebApp {
        framework: angular
        page Home {
          route: "/"
          body: Stack {
            Heading { "Welcome", level: 1 },
            Anchor { "Orders", to: "/orders" },
            Anchor { "Customers", to: "/customers" }
          }
        }
        area Orders {
          page List {
            route: "/orders"
            state {
              codes: string[]  codesPage: int = 1
              pageNum: int = 1  sortKey: string = ""  sortDir: string = "asc"  q: string = ""
              first: string = "A-1"  second: string = "A-2"  third: string = "A-3"
            }
            action load() { codes := ["A-1", "A-2", "A-3"] }
            body: Stack {
              Breadcrumbs { Anchor { "Home", to: "/" }, Text { "Orders" } },
              Toolbar { Heading { "Orders", level: 1 }, Button { "Load", onClick: load } },
              Paper {
                Table {
                  Column { "Code", c => c },
                  Column { "Lower", c => c.toLower() },
                  rows: codes, key: c => c,
                  page: codesPage, pageSize: 2, testid: "orders-codes"
                }
              },
              // Sorted, filtered and paged over rows with fields.
              Table {
                Column { "Code", o => o.code, sortable: true },
                Column { "Total", o => o.total, sortable: true },
                rows: [OrderRow(first, 30), OrderRow(second, 10), OrderRow(third, 20)], key: o => o.code,
                sortKey: sortKey, sortDir: sortDir, filter: q,
                page: pageNum, pageSize: 2, testid: "orders-list"
              },
              Empty { "No drafts." },
              Skeleton { count: 2 }
            }
          }
          page Detail {
            route: "/orders/:id"
            body: Stack {
              Heading { "Order", level: 1 },
              Paper { KeyValueRow { "Id", Text { id } }, KeyValueRow { "Placed", DateDisplay { "2026-01-01" } } },
              Alert { "This order is a sample." }
            }
          }
        }
        area Customers {
          page List {
            route: "/customers"
            body: Stack { Heading { "Customers", level: 1 }, Button { "New customer", to: "/customers/new" } }
          }
          page New {
            route: "/customers/new"
            state { name: string = ""  about: string = ""  secret: string = ""  visits: int = 0  active: bool = false  tier: string = "gold" }
            body: Card {
              "New customer",
              Field { "Name", bind: name },
              MultilineField { "About", bind: about },
              PasswordField { "Secret", bind: secret },
              NumberField { "Visits", bind: visits },
              Toggle { "Active", bind: active },
              SelectField { "Tier", bind: tier, options: ["gold", "silver"] },
              Text { \`{name}: {visits} {tier}\` }
            }
          }
          page Detail {
            route: "/customers/:id"
            body: Stack { Heading { "Customer", level: 1 }, Text { id } }
          }
        }
      }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** Hand-written components and pages: every component shape Angular emits as a
 *  standalone class, a tabbed page, a money and a match cell. */
const SHOWCASE: Case = {
  name: "showcase",
  angularDir: "web",
  // A walked component is invoked by its own TAG, and the children passed at the
  // call site are really IN the page's template.  A green build alone would not
  // say that: the outlet form also builds.
  mustEmit: [`<app-panel [label]='"Summary"'>`, "projected child", "<app-order-line [order]="],
  source: `
    system Shop {
      api SalesApi has routes(of: Sales)
      subdomain Sales {
        context Orders has handlers {
          enum OrderStatus { Draft, Confirmed, Shipped }
          valueObject OrderRow { customerId: string  status: OrderStatus  priority: int  price: money }
          aggregate Order has crud {
            customerId: string
            status: OrderStatus
            priority: int
            price: money
            total: money?
            operation confirm() { }
          }
        }
      }
      ui WebApp {
        framework: angular
        // User (non-extern) components — emitted as standalone @Component
        // classes under src/app/components/ (angular/components-emit.ts).  The
        // shapes typecheck differently under strictTemplates: scalar @Input()s
        // read bare in the template; an aggregate-typed input carrying the wire
        // DTO (its ../../api/<agg> import resolves only at component depth); a
        // value-object input, spelled structurally; and a STATEFUL component
        // whose signal / computed / action-method members come from the page
        // shell's own machinery.  ng build is the only gate that type-checks a
        // generated Angular TEMPLATE, so all of them live here.
        component TierBadge(label: string, level: int) {
          body: Stack {
            Text { label },
            Text { level > 2 ? "high" : "low" },
            Text { string(level * 2) }
          }
        }
        // No page holds an order, so this one is compiled at its declaration.
        component OrderSummary(order: Order) {
          body: Stack { Text { order.customerId }, Text { string(order.priority) } }
        }
        component OrderLine(order: OrderRow) {
          body: Stack {
            Text { order.customerId },
            EnumBadge { order.status },
            Money { order.price }
          }
        }
        component Ticker(caption: string) {
          state { n: int = 0 }
          derived doubled: int = n * 2
          action bump() { n := n + 1 }
          body: Stack {
            Text { caption },
            Text { string(doubled) },
            Button { "more", onClick: bump }
          }
        }
        // A component that RECEIVES CHILDREN.  Its call site is
        // \`<app-panel [label]='…'>…</app-panel>\`, a real element tag, which
        // only \`ng build\` can prove resolves: an unknown element under
        // strictTemplates is NG8001, and a class missing from the standalone
        // \`imports: []\` is exactly what produces one.
        component Panel(label: string) {
          body: Card { Heading { label, level: 3 }, Slot { } }
        }
        page OrderList {
          route: "/"
          state { price: money = 12.5  step: int = 1 }
          body: Stack {
            Heading { "Orders" },
            TierBadge { label: "gold", level: 3 },
            Ticker { caption: "hits" },
            Panel("Summary", Text { "projected child" }),
            For {
              each: [OrderRow("Ada", Confirmed, 1, price), OrderRow("Bob", Draft, 2, price)],
              o => OrderLine { order: o }
            },
            Group {
              Stat { "Confirmed orders", 1 },
              Stat { "Revenue", Money { price } },
              testid: "revenue-snapshot"
            },
            Tabs {
              Tab { "Open", Text { "None open." } },
              Tab { "Closed", Text { "None closed." } }
            },
            match {
              step > 1 => Text { "later" },
              else     => Text { "first" }
            },
            Anchor { "Order one", to: "/orders/1" }
          }
        }
        page OrderDetail {
          route: "/orders/:id"
          body: Stack { Heading { "Order" }, Text { id } }
        }
      }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** Store surface (named-actions-and-stores.md §3, Stage 5) — a shared
 *  client-side `store Cart { state {…} action … }` injectable signal service,
 *  a page that READS store state by dotted name (`Cart.lines`, `Cart.count`)
 *  in markup (`For { each: Cart.lines }`, a Heading) and CALLS a store action
 *  from a page action (`discard() { Cart.clear() }`).  Page-only by choice — the
 *  showcase case above is where walked user components are compiled — so the
 *  store-from-component path of the React `store-showcase.ddd` is covered here
 *  purely through pages.  Asserts
 *  the `@Injectable` signal store at `src/app/stores/cart.store.ts` and the
 *  per-page `inject(CartStore)` + `this.cart.lines()` read / `this.cart.clear()`
 *  call all `ng build` cleanly. */
const STORE: Case = {
  name: "store",
  angularDir: "web",
  source: `
    system StoreShowcase {
      subdomain Sales {
        context Sales has handlers {
          aggregate Order is optimisticallyConcurrent, has crud {
            customerId: string
          }
        }
      }
      api SalesApi has routes(of: Sales)
      ui WebApp {
        framework: angular
        store Cart {
          state {
            lines: string[]
            count: int = 0
          }
          action add(sku: string) {
            lines += sku
            count += 1
          }
          action clear() {
            lines := [ ]
            count := 0
          }
        }
        // Lifetime ladder (frontend-state-management.md §3.1) — gates the
        // native-router URL sync + the persist-middleware emit through ng build.
        store Filters persist: url {
          state {
            term: string = ""
            pageNo: int = 0
          }
          action setTerm(q: string) { term := q }
          action setPage(n: int) { pageNo := n }
        }
        store Draft persist: local {
          state { note: string = "" }
          action write(t: string) { note := t }
        }
        page CartPage {
          route: "/cart"
          state { confirming: bool = false }
          action discard() { Cart.clear() }
          action addOne() { Cart.add("SKU-1") }
          body: Stack {
            Heading { "Your cart", level: 1 },
            Heading { Cart.count, level: 3 },
            For { each: Cart.lines, line => Card { line } },
            Button { "Add item", onClick: addOne },
            Button { "Discard", onClick: discard }
          }
        }
        page Home {
          route: "/"
          body: Stack {
            Heading { "Store showcase", level: 1 },
            Heading { Filters.term, level: 3 },
            Heading { Draft.note, level: 3 }
          }
        }
      }
      storage primary { type: postgres }
      resource salesState { for: Sales, kind: state, use: primary }
      deployable api {
        platform: node
        contexts: [Sales]
        dataSources: [salesState]
        serves: SalesApi
        port: 3000
      }
      deployable web {
        platform: web
        design: angularMaterial
        targets: api
        ui: WebApp
        port: 3004
      }
    }
  `,
};

/** File upload — the standalone `FileUpload(bind: <File state>)` wires a
 *  `signal<FileRef | null>` through the component's `onFileUploadTo` method. */
const FILE: Case = {
  name: "file",
  angularDir: "web",
  source: `
    system AFileUp {
      subdomain Media { context Docs has handlers {
        aggregate Attachment is optimisticallyConcurrent, has crud { title: string  blob: File }
      } }
      ui WebApp {
        framework: angular
        page Up { route: "/up"  title: "Upload"
          state { doc: File }
          body: Stack { FileUpload { "Doc", bind: doc } } }
      }
      api DocsApi has routes(of: Media)
      storage primary { type: postgres }
      storage uploads { type: localDisk }
      resource docsState { for: Docs, kind: state, use: primary }
      resource docsFiles { for: Docs, kind: objectStore, use: uploads }
      deployable api { platform: node, contexts: [Docs], dataSources: [docsState, docsFiles], serves: DocsApi, port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** DataGrid — the TanStack-backed grid, whose markup the walker renders into a
 *  HOISTED SIBLING COMPONENT (`src/app/components/<kebab>.component.ts`).
 *  Angular is the target where that matters most: its template is type-checked
 *  under `strictTemplates`, and every name the markup calls has to be re-exposed
 *  as a CLASS MEMBER (`String`, `Math`, the format helpers, `t` for the pager's
 *  translated chrome).  A missing member is an `ng build` error the host's own
 *  compile never sees.
 *
 *  The page writes the rows, from cells of its own state.  Filterable + computed-cell + selection on purpose:
 *  those switch on the branches (`hasFilters`, the `@if` cell branch, the
 *  `selectionChange` output) a bare grid leaves unemitted. */
const GRID: Case = {
  name: "grid",
  angularDir: "web",
  mustEmit: ["selectionChange", "customer-data-grid"],
  source: `
    system AGrid {
      subdomain Sales { context Orders has handlers {
        enum Tier { Bronze, Silver, Gold }
        valueObject CustomerRow { name: string  tier: Tier  sequence: int  spend: money }
        aggregate Customer {
          name: string
        }
      } }
      api SalesApi has routes(of: Sales)
      ui WebApp {
        framework: angular
        page CustomerGrid {
          route: "/customers"
          title: "Customers"
          state {
            selectedIds: string[]
            ada: string = "Ada"  bob: string = "Bob"
            high: Tier = Gold  low: Tier = Bronze
            spend: money = 12.5
          }
          body: Stack {
            Heading { "Customers", level: 1 },
            Text { \`Selected: {selectedIds.length}\` },
            DataGrid {
              Column { "Name", o => o.name, sortable: true, filterable: true },
              Column { "Sequence", o => o.sequence, sortable: true },
              Column { "Spend", o => o.spend, sortable: true },
              Column { "Tier", o => EnumBadge { o.tier } },
              rows: [CustomerRow(ada, high, 1, spend), CustomerRow(bob, low, 2, spend)],
              selection: selectedIds,
              multiSort: true,
              columnVisibility: true,
              pageSize: 25,
              testid: "customer-data-grid"
            }
          }
        }
      }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** A change history: the `Timeline` markup over entries in the audit trail's own
 *  shape.
 *
 *  Its whole payload is a TEMPLATE — an `@for`/`@if` tree over the entries and
 *  their changes — and `ng build` runs `strictTemplates` over exactly that
 *  markup, resolving every name against the component class.  The entries come in
 *  as a typed component input, so each field the template reads is checked. */
const HISTORY: Case = {
  name: "history",
  angularDir: "web",
  mustEmit: ["app-timeline-changes", "order-history"],
  source: `
    system AuditShop {
      subdomain Sales {
        context Orders has handlers {
          valueObject FieldChange { field: string  before: string?  after: string? }
          valueObject HistoryEntry {
            auditId: string
            action: string
            at: datetime
            actor: string?
            changes: FieldChange[]
          }
          aggregate Order is changeAudited, optimisticallyConcurrent, has crud {
            reference: string
            quantity: int
          }
        }
      }
      api SalesApi has routes(of: Sales)
      ui WebApp {
        framework: angular
        component OrderHistory(entries: HistoryEntry[]) {
          body: Timeline { of: entries, testid: "order-history" }
        }
        page Home {
          route: "/"
          body: Stack {
            Heading { "History", level: 1 },
            OrderHistory { entries: [] }
          }
        }
      }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** Optional fields — every optionality shape a page reads, on one input: nullable
 *  scalars and an optional VALUE OBJECT with an enum field, plus a `File` cell in
 *  page state.  One row carries absent cells, the other a value in each.
 *
 *  Angular is where these fail LOUDLY.  `ng build` type-checks the template under
 *  `strictTemplates`, so `p.budget.amount` on a `Budget?` is TS2531 rather than a
 *  runtime throw nobody sees.
 *
 *  `mustEmit` pins the null-safe reads and the `File` cell. */
const OPTIONAL: Case = {
  name: "optional",
  angularDir: "web",
  mustEmit: ["budget?.amount", "budget?.kind", "FileRef | null"],
  source: `
    system AOptFields {
      subdomain Core {
        context Tracking has handlers {
          enum Kind { Capital, Running }
          valueObject Budget {
            amount: decimal
            currency: string
            kind: Kind
          }
          valueObject ProjectRow {
            name: string
            note: string?
            estimate: int?
            dueAt: datetime?
            budget: Budget?
          }
          aggregate Project is optimisticallyConcurrent, has crud {
            name: string
            budget: Budget?
            attachment: File?
            derived display: string = name
          }
        }
      }
      api TrackingApi has routes(of: Core)
      ui WebApp {
        framework: angular
        component ProjectFacts(project: ProjectRow) {
          body: Card {
            project.name,
            KeyValueRow { "Note", Text { project.note } },
            KeyValueRow { "Estimate", Text { project.estimate } },
            KeyValueRow { "Due", DateDisplay { project.dueAt } },
            KeyValueRow { "Amount", Text { project.budget.amount } },
            KeyValueRow { "Currency", Text { project.budget.currency } },
            KeyValueRow { "Kind", EnumBadge { project.budget.kind } }
          }
        }
        page Projects {
          route: "/"
          state {
            attachment: File
            note: string?  estimate: int?  dueAt: datetime?  budget: Budget?
          }
          body: Stack {
            Heading { "Projects", level: 1 },
            For {
              each: [
                ProjectRow("Bare", note, estimate, dueAt, budget),
                ProjectRow("Funded", "ready", 3, dueAt, Budget(12.5, "EUR", Capital))
              ],
              p => ProjectFacts { project: p }
            },
            FileUpload { "Attachment", bind: attachment }
          }
        }
      }
      storage primary { type: postgres }
      storage blobs { type: localDisk }
      resource trackingState { for: Tracking, kind: state, use: primary }
      resource trackingFiles { for: Tracking, kind: objectStore, use: blobs }
      deployable api { platform: node, contexts: [Tracking], dataSources: [trackingState, trackingFiles], serves: TrackingApi, port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** A value object nested inside a value object, and inside an array row: the
 *  template reads through both, against the structurally spelled input type. */
const NESTED_VO: Case = {
  name: "nested-vo",
  angularDir: "web",
  mustEmit: ["venue.address.geo.lat", "stop.spot.lng"],
  source: `
    system ANested {
      subdomain Core {
        context Places has handlers {
          valueObject Geo { lat: decimal  lng: decimal }
          valueObject Address { street: string  geo: Geo  zone: string }
          valueObject Stop { label: string  spot: Geo }
          valueObject VenueRow { name: string  address: Address  stops: Stop[] }
          aggregate Venue is optimisticallyConcurrent, has crud {
            name: string
            address: Address
            stops: Stop[]
            derived display: string = name
          }
        }
      }
      api PlacesApi has routes(of: Core)
      ui WebApp {
        framework: angular
        component VenueFacts(venue: VenueRow) {
          body: Stack {
            Heading { venue.name, level: 2 },
            Text { venue.address.zone },
            Text { venue.address.geo.lat },
            For {
              each: venue.stops,
              stop => Card { stop.label, Text { stop.spot.lat }, Text { stop.spot.lng } }
            }
          }
        }
        page Venues {
          route: "/"
          body: Stack {
            Heading { "Venues", level: 1 },
            VenueFacts {
              venue: VenueRow(
                "Hall",
                Address("1 Road", Geo(59.9, 10.7), "north"),
                [Stop("Gate", Geo(59.9, 10.8)), Stop("Dock", Geo(60.0, 10.9))]
              )
            }
          }
        }
      }
      storage primary { type: postgres }
      resource placesState { for: Places, kind: state, use: primary }
      deployable api { platform: node, contexts: [Places], dataSources: [placesState], serves: PlacesApi, port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** Arrays inside a value object: the inner loop runs over a field of the outer
 *  loop's row, a scalar collection beside a value-object collection.  Both
 *  bindings only typecheck under `ng build`'s strict templates. */
const NESTED_ARRAY: Case = {
  name: "nested-array",
  angularDir: "web",
  mustEmit: ["of leg.stops;", "of stop.tags;"],
  source: `
    system AArrays {
      subdomain Core {
        context Places has handlers {
          valueObject Stop { label: string  tags: string[] }
          valueObject Route { name: string  tags: string[]  stops: Stop[] }
          aggregate Venue is optimisticallyConcurrent, has crud { name: string }
        }
      }
      api PlacesApi has routes(of: Core)
      ui WebApp {
        framework: angular
        component RouteList(routes: Route[]) {
          body: Stack {
            For {
              each: routes,
              leg => Card {
                leg.name,
                For { each: leg.tags, tag => Badge { tag } },
                For {
                  each: leg.stops,
                  stop => Stack { Text { stop.label }, For { each: stop.tags, mark => Badge { mark } } }
                }
              }
            }
          }
        }
        page VenuePlan {
          route: "/"
          body: Stack {
            Heading { "Routes", level: 1 },
            RouteList {
              routes: [
                Route("Long", ["scenic"], [Stop("Gate", ["steps"]), Stop("Dock", [])]),
                Route("Short", [], [])
              ]
            }
          }
        }
      }
      storage primary { type: postgres }
      resource placesState { for: Places, kind: state, use: primary }
      deployable api { platform: node, contexts: [Places], dataSources: [placesState], serves: PlacesApi, port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** Translated page text: a rich `Text` (bound through `[innerHTML]` from the
 *  locale adapter's `tRich`) whose emphasis carries a plural hole.  The call
 *  resolves against the page class only under `strictTemplates`, which only
 *  `ng build` checks. */
const I18N_TEXT: Case = {
  name: "i18n-text",
  angularDir: "web",
  mustEmit: ["tRich("],
  source: `
    system AI18n {
      subdomain S {
        context Sales has handlers {
          aggregate Order has crud { code: string  derived display: string = code }
        }
      }
      api SalesApi has routes(of: S)
      ui WebApp {
        framework: angular
        page Home {
          route: "/"
          state { count: int = 0 }
          action more() { count := count + 1 }
          body: Stack {
            Text { "You have ", Bold { \`{count, plural, one {# order} other {# orders}}\` }, " waiting" },
            Button { "More", onClick: more }
          }
        }
      }
      storage primary { type: postgres }
      resource st { for: Sales, kind: state, use: primary }
      deployable api { platform: node, contexts: [Sales], dataSources: [st], serves: SalesApi, port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** The extern hatch at its documented user paths — the user's
 *  `src/components/RiskBadge.ts` (a standalone component class) and
 *  `src/lib/fmt.ts` exist before generating and must survive it untouched, and
 *  the shims must build against them (`support/extern-user-path.ts`). */
const EXTERN_USER_PATH: Case = {
  name: "extern-user-path",
  angularDir: "web",
  source: externUserPathSource("angular"),
  userModules: externUserModules("angular"),
};

/** The angular pack matrix.  angularMaterial (Material components), primeng
 *  (PrimeNG components), and spartanNg (shadcn-for-Angular design language,
 *  plain styled elements) all ship the required template surface. */
const PACKS = ["angularMaterial@v1", "primeng@v1", "spartanNg@v1"] as const;

interface MatrixCase extends Case {
  pack: (typeof PACKS)[number];
  label: string;
}

const allCases: MatrixCase[] = [
  MINIMAL,
  SCAFFOLD,
  SHOWCASE,
  STORE,
  FILE,
  GRID,
  HISTORY,
  OPTIONAL,
  NESTED_VO,
  NESTED_ARRAY,
  I18N_TEXT,
]
  .flatMap((c) => PACKS.map((pack) => ({ ...c, pack, label: `${c.name}:${pack}` })))
  // Pack-independent: one pack is enough to prove the shims resolve.
  .concat([{ ...EXTERN_USER_PATH, pack: PACKS[0], label: `${EXTERN_USER_PATH.name}:${PACKS[0]}` }]);

/** Inject `design: "<pack>"` into the angular deployable (single-line or
 *  multi-line `platform: web` block). */
function injectDesign(src: string, qualified: string): string {
  return withoutRefusedThemeTokens(retargetDesign(src, qualified), qualified.split("@")[0]!);
}

function retargetDesign(src: string, qualified: string): string {
  const existing = /(\bdesign:\s*)(?:"[^"]*"|\w+)/;
  if (existing.test(src)) return src.replace(existing, `$1"${qualified}"`);
  const singleLine = /(deployable \w+ \{[^}\n]*platform: web\b[^}\n]*?)(\s*)\}/;
  if (singleLine.test(src)) return src.replace(singleLine, `$1, design: "${qualified}"$2}`);
  return src.replace(
    /(deployable \w+ \{[^}]*?platform: web\b)/,
    `$1\n        design: "${qualified}"`,
  );
}

/** Concatenate every file under `dir`, recursively. */
function readAll(dir: string): string {
  let out = "";
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    out += entry.isDirectory() ? readAll(full) : fs.readFileSync(full, "utf8");
  }
  return out;
}

function selectCases(): MatrixCase[] {
  const wanted = SHARD?.split(",").filter(Boolean);
  if (!wanted || wanted.length === 0) return allCases;
  const unknown = wanted.filter((w) => !allCases.some((c) => c.label === w || c.name === w));
  if (unknown.length > 0) {
    throw new Error(
      `LOOM_ANGULAR_BUILD_CASE names no case: ${unknown.join(", ")}.  Available: ${allCases
        .map((c) => c.label)
        .join(", ")}`,
    );
  }
  return allCases.filter((c) => wanted.includes(c.label) || wanted.includes(c.name));
}

const cases = ENABLED ? selectCases() : [];

const limit = limiter(PARALLELISM);

describe.skipIf(!ENABLED)("generated Angular project compiles + bundles (ng build)", () => {
  it.concurrent.each(cases)(
    "$label → ng build passes",
    ({ source, angularDir, pack, mustEmit, userModules }) =>
      limit(async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-angular-build-"));
        try {
          const dddPath = path.join(outDir, "_case.ddd");
          fs.writeFileSync(dddPath, asRoot(withPlurals(injectDesign(source, pack))));
          const projectDir = path.join(outDir, angularDir);
          const userHashes = seedExternUserModules(projectDir, userModules ?? {});
          await sh(
            `node ${cli} scaffold ${dddPath} -o ${outDir} && node ${cli} generate system ${dddPath} -o ${outDir}`,
            {
              cwd: repoRoot,
              timeout: 300_000,
            },
          );
          if (!fs.existsSync(path.join(projectDir, "package.json"))) {
            throw new Error(`Expected Angular project at ${projectDir}`);
          }
          assertExternUserModulesUnchanged(projectDir, userHashes);
          if (mustEmit) {
            const src = readAll(path.join(projectDir, "src"));
            const missing = mustEmit.filter((m) => !src.includes(m));
            if (missing.length > 0) {
              throw new Error(
                `The generated project no longer emits ${missing.join(", ")} — this case ` +
                  `would build green while covering nothing.  Fix the emitter, or retire the case.`,
              );
            }
          }
          await installGeneratedProjectAsync(projectDir, { timeout: 240_000 });
          // `ng build` runs the Angular compiler (strict template typecheck) +
          // esbuild bundle in one step.  The Angular CLI enforces a hard Node
          // floor, and failing it fails every case at once — which reads exactly
          // like a broken diff — so the failure carries the Node version.  It
          // deliberately does NOT hardcode the floor: the CLI's own output (in the
          // error) states its requirement, which cannot go stale.
          try {
            await sh("npx ng build", { cwd: projectDir, timeout: 240_000 });
          } catch (e) {
            throw new Error(
              `npx ng build failed in ${projectDir} (running node ${process.version}).\n` +
                `If the output names a minimum Node version, that is an environment limit, ` +
                `not a code defect — every case fails together when the floor is unmet.\n` +
                `${(e as Error).message}`,
            );
          }
        } finally {
          fs.rmSync(outDir, { recursive: true, force: true });
        }
      }),
    1_800_000,
  );
});
