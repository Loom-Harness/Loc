import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { withPlurals } from "../_helpers/plurals.js";
import { withoutRefusedThemeTokens } from "../_helpers/theme.js";
import {
  assertExternUserModulesUnchanged,
  externUserModules,
  externUserPathSource,
  seedExternUserModules,
} from "./support/extern-user-path.js";
import { maskedFieldsSource } from "./support/masked-fields.js";
import { installGeneratedProjectAsync } from "./support/npm-install.js";
import { limiter, PARALLELISM, sh } from "./support/parallel.js";

// ---------------------------------------------------------------------------
// Generator build gate for the Angular frontend (angular-frontend-plan.md
// Slice 4): generate a system with an angular deployable, npm-install the
// emitted project, and `ng build` it (the Angular CLI typechecks + bundles in
// one step — no separate `--noEmit` like the Vue/React harnesses).  Catches
// generator/pack drift invisible to the IR-level tests; institutionalises the
// per-PR `ng build` verification done by hand through the Slice-4 batches.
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

/** Minimal angular system — one aggregate (crud → full read + create
 *  surface) and one explicit static page. */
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

/** Scaffolded ui — exercises the router emitters across the
 *  scaffold-synthesised page set (list / new / detail / home).  Every page
 *  now renders a real body: the detail page's op-forms (#1457), the list
 *  (QueryView), and the new (CreateForm) — no page stubs in this set.
 *
 *  `LineItem.price: money` is the money-in-a-ROW witness (2026-09-10 e-shop
 *  audit, P8).  Angular builds its row controls from its OWN `form-fields.ts`
 *  rather than the shared `_walker/form-fields-vm.ts` the JSX/markup frontends
 *  use, so it did NOT carry that defect — and nothing in this corpus proved it,
 *  because `items: LineItem[]` had no money sub-field.  `mustEmit` pins the row
 *  control's seed, the Angular twin of SHOWCASE's single-field pin: Angular maps
 *  wire `money` to `string`, so a future row that reached for a `Decimal` (or
 *  for `FormControl(0)`) is a `ng build` TS2345 rather than a silent divergence
 *  from the other five frontends. */
const SCAFFOLD: Case = {
  name: "scaffold",
  angularDir: "web",
  mustEmit: [
    'price: new FormControl("0"',
    'inputmode="decimal"',
    // The scalar-array control seeds [] (not null) so `getRawValue()` stays
    // assignable to `string[]`, and renders the comma-separated list input that
    // writes the parsed array back (never a string-writing value accessor).
    // Pinning both halves keeps a green `ng build` from hiding the second one.
    //
    // Pinned WITH the explicit generic, which is the part that carries the
    // guarantee: `nonNullableTsType` names the element type, so a regression to
    // `FormControl(null)` or to the accidental `FormControl<never[]>` fails
    // here.  An earlier revision of this line pinned the bare `FormControl([]`
    // spelling — it matched a fix that was superseded, and then matched nothing
    // at all, which this gate only discovered in the merge queue.
    "tags: new FormControl<string[]>([]",
    "setListItems(",
  ],
  source: `
    system Shop {
      subdomain Sales {
        context Orders has handlers {
          aggregate Customer is optimisticallyConcurrent, has crud {
            name: string
            email: string
          }
          valueObject LineItem { sku: string  qty: int  price: money }
          aggregate Order is optimisticallyConcurrent, has crud {
            total: int
            items: LineItem[]
            // A SCALAR array, which is NOT the same shape as the value-object
            // array above: a VO array is diverted to a FormArray of row groups,
            // a scalar array falls through to a plain FormControl.  This case
            // carried only the VO array, and its only scalar array lived in a
            // store/state block — a position that structurally cannot reach
            // controlInit — so the gate contained the literal string[] and
            // still never touched the code under test, and
            // FormControl(null, { nonNullable: true }) shipped (F-033).
            tags: string[]
          }
        }
      }
      ui WebApp has scaffold(subdomains: [Sales], api: [SalesApi]) { framework: angular }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      api SalesApi has routes(of: Sales)
      deployable api { platform: node, contexts: [Orders], serves: SalesApi, dataSources: [ordersState], port: 3000 }
      deployable web { platform: web design: angularMaterial, targets: api, ui: WebApp, port: 3004 }
    }
  `,
};

/** Feature-comprehensive hand-written ui covering the Slice-4 surface that
 *  actually renders: a collection QueryView + Table list, a CreateForm (string
 *  / enum / int / bool / datetime fields), and a byId detail page hosting an
 *  inline `Action(inst.op)` button. */
const SHOWCASE: Case = {
  name: "showcase",
  angularDir: "web",
  // The required-money form control is the surface this case exists to compile
  // for M-T1.24: a `FormControl(0)` behind the `price: string` request field is
  // exactly the TS2345 `ng build` catches.  Pinning both halves (the string seed
  // and the non-numeric input) keeps a green build honest.
  //
  // The last two pins are wave C2 packet 2h's: a walked component is invoked by
  // its own TAG, and the children passed at the call site are really IN the
  // page's template (they used to be dropped with a comment).  A green build
  // alone would not say that — the outlet form also builds.
  mustEmit: [
    'price: new FormControl("0"',
    'inputmode="decimal"',
    `<app-panel [label]='"Summary"'>`,
    "projected child",
    // The Angular validation fork (M-T1.12 slice 6).  Pack-NEUTRAL on purpose:
    // the message carries an id a screen reader can be pointed at, under both
    // shapes the fork emits — a `<mat-error>` inside the form field on
    // angularMaterial (`MatFormField` derives `aria-describedby` from it), a
    // trailing `<p>` plus explicit `[attr.aria-*]` on the raw packs.  A pin on
    // either spelling would fail on two thirds of this matrix.
    `id="orders-new-error-customerId"`,
    "@if (orderForm.controls.customerId.invalid && orderForm.controls.customerId.touched)",
  ],
  source: `
    system Shop {
      api SalesApi has routes(of: Sales)
      subdomain Sales {
        context Orders has handlers {
          enum OrderStatus { Draft, Confirmed, Shipped }
          aggregate Order has crud {
            customerId: string
            status: OrderStatus
            priority: int
            rush: bool
            placedAt: datetime
            // REQUIRED money — the only shape that reaches a non-null money
            // FormControl (M-T1.24 / audit F6).  \`total: money?\` below stays
            // because the optional arm seeds \`null\` and compiled either way;
            // it never proved the string seed.
            price: money
            total: money?
            // Wire-translatable invariants — the only shape that reaches
            // \`angularValidatorMap\`, and with it the inline \`ValidatorFn\`
            // (an \`AbstractControl\` arrow) and the two \`[attr.aria-*]\`
            // bindings on the control (M-T1.12 slice 6).  Nothing in this
            // matrix carried an invariant before, so the whole Angular
            // validation fork — a TEMPLATE expression on a typed
            // \`FormGroup\`, which only \`ng build\` checks — was never compiled.
            invariant customerId.length >= 1
            invariant priority >= 1
            operation confirm() { }
          }
          criterion ConfirmedOrders of Order as o = o.status == OrderStatus.Confirmed
          projection RevenueSnapshot {
            confirmed: int
            revenue: money
            from Order as o
            where ConfirmedOrders
            select confirmed = count, revenue = sum(o.total)
          }
        }
      }
      ui WebApp {
        framework: angular
        api Sales: SalesApi
        // User (non-extern) components — emitted as standalone @Component
        // classes under src/app/components/ (angular/components-emit.ts).
        // THREE shapes, because they typecheck differently under
        // strictTemplates: scalar @Input()s read bare in the template; an
        // aggregate-typed input carrying the wire DTO (its ../../api/<agg>
        // import resolves only at component depth); and a STATEFUL component
        // whose signal / computed / action-method members come from the page
        // shell's own machinery; a component that ISSUES A READ (its TanStack
        // query hoists as a class field, the same as a page's); and the
        // canonical Action host (an @Input()-typed record + the mutation the
        // click method awaits).  ng build is the only gate that type-checks a
        // generated Angular TEMPLATE, so all five live here.
        component TierBadge(label: string, level: int) {
          body: Stack {
            Text { label },
            Text { level > 2 ? "high" : "low" },
            Text { string(level * 2) }
          }
        }
        component OrderLine(order: Order) {
          body: Stack { Text { order.customerId }, Text { string(order.priority) } }
        }
        component OrderActions(order: Order) {
          body: Stack { Action { order.confirm } }
        }
        component OrderCount() {
          body: QueryView {
            of: Sales.Order.all,
            loading: Loader { },
            error: Alert { "Could not count orders" },
            empty: Text { "No orders yet" },
            data: rows => Text { string(rows.length) }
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
        // A component that RECEIVES CHILDREN (wave C2 packet 2h).  Its call
        // site is \`<app-panel [label]='…'>…</app-panel>\` — a real element tag,
        // which only \`ng build\` can prove resolves: an unknown element under
        // strictTemplates is NG8001, and a class missing from the standalone
        // \`imports: []\` is exactly what produces one.  The old
        // \`ngComponentOutlet\` form could never fail that way (the outlet is
        // selector-free), so this shape is the one the build gate gained.
        component Panel(label: string) {
          body: Card { Heading { label, level: 3 }, Slot { } }
        }
        page OrderList {
          route: "/"
          state { pageNum: int = 1, sortKey: string = "", sortDir: string = "asc" }
          body: Stack {
            Heading { "Orders" },
            TierBadge { label: "gold", level: 3 },
            Ticker { caption: "hits" },
            Panel("Summary", Text { "projected child" }),
            OrderCount { },
            QueryView {
              of: Sales.Order.all(pageNum, 20, sortKey, sortDir),
              paged: true,
              data: rows => Table {
                Column { "Customer", o => Text { o.customerId }, sortable: true, field: "customerId" },
                Column { "Status", o => Text { o.status }, sortable: true, field: "status" },
                rows: rows.items,
                page: pageNum, sortKey: sortKey, sortDir: sortDir, serverPaged: true, totalPages: rows.totalPages
              }
            },
            Anchor { "New order", to: "/orders/new" },
            QueryView {
              of: Sales.RevenueSnapshot,
              loading: Loader { },
              error: Alert { "Could not load revenue" },
              empty: Text { "No confirmed orders yet" },
              data: r => Group {
                Stat { "Confirmed orders", r.confirmed },
                Stat { "Revenue", Money { r.revenue } },
                testid: "revenue-snapshot"
              }
            }
          }
        }
        page OrderNew {
          route: "/orders/new"
          body: Card { CreateForm { of: Order, testid: "orders-new" } }
        }
        page OrderDetail {
          route: "/orders/:id"
          body: QueryView {
            of: Sales.Order.byId(id),
            single: true,
            data: o => Stack {
              Heading { "Order" },
              Text { o.customerId },
              OrderLine { order: o },
              OrderActions { order: o },
              Action { o.confirm }
            }
          }
        }
      }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      deployable api {
        platform: node
        contexts: [Orders]
        dataSources: [ordersState]
        serves: SalesApi
        port: 8080
      }
      deployable web {
        platform: web
        design: angularMaterial
        targets: api
        ui: WebApp { Sales: api }
        port: 3004
      }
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
        api Sales: SalesApi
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
        ui: WebApp { Sales: api }
        port: 3004
      }
    }
  `,
};

/** The angular pack matrix.  angularMaterial (Material components), primeng
 *  (PrimeNG components), and spartanNg (shadcn-for-Angular design language,
 *  plain styled elements) all ship the required template surface. */
/** File upload (M-T1.2 slice 4b) — a `File` aggregate field in a CreateForm
 *  renders a native file input wired through `onFileUpload` into a
 *  `FormControl<FileRef | null>`; the standalone `FileUpload(bind: <File
 *  state>)` (the `Up` page) wires a `signal<FileRef | null>` through the
 *  component's `onFileUploadTo` method.  Both paths must tsc-build. */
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
        page NewDoc { route: "/new"  title: "New"
          body: Stack { CreateForm { of: Attachment } } }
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

/** DataGrid (M-T1.1 slice 10) — the TanStack-backed grid, whose markup the
 *  walker renders into a HOISTED SIBLING COMPONENT
 *  (`src/app/components/<kebab>.component.ts`) rather than the page.  Angular
 *  is the target where that matters most: its template is type-checked under
 *  `strictTemplates`, and every name the markup calls has to be re-exposed as
 *  a CLASS MEMBER (`String`, `Math`, the format helpers, `t` for the pager's
 *  translated chrome) — a missing member is an `ng build` error the page's own
 *  compile never sees.
 *
 *  React has had a DataGrid build case since the primitive landed
 *  (`react-build-cases.ts`); Vue, Svelte and Angular never did.  Filterable +
 *  computed-cell + selection on purpose: those switch on the branches
 *  (`hasFilters`, the `@if` cell branch, the `selectionChange` output) a bare
 *  grid leaves unemitted. */
const GRID: Case = {
  name: "grid",
  angularDir: "web",
  source: `
    system AGrid {
      subdomain Sales { context Orders has handlers {
        enum Tier { Bronze, Silver, Gold }
        aggregate Customer {
          name: string
          tier: Tier
          sequence: int
          spend: money
        }
      } }
      api SalesApi has routes(of: Sales)
      ui WebApp {
        framework: angular
        api Sales: SalesApi
        page CustomerGrid {
          route: "/customers"
          title: "Customers"
          state { selectedIds: string[] }
          body: Stack {
            Heading { "Customers", level: 1 },
            Text { \`Selected: {selectedIds.length}\` },
            QueryView { of: Sales.Customer.all, data: rows => DataGrid {
              Column { "Name", o => o.name, sortable: true, filterable: true },
              Column { "Sequence", o => o.sequence, sortable: true },
              Column { "Spend", o => o.spend, sortable: true },
              Column { "Tier", o => EnumBadge { o.tier } },
              rows: rows,
              selection: selectedIds,
              multiSort: true,
              columnVisibility: true,
              pageSize: 25,
              testid: "customer-data-grid"
            } }
          }
        }
      }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
      deployable web {
        platform: web
        design: angularMaterial
        targets: api
        ui: WebApp { Sales: api }
        port: 3004
      }
    }
  `,
};

/** Entity history (M-T3.9) — an `audited` aggregate PAIRED WITH a scaffolded
 *  `ui`, which is the only shape that emits the scaffolded History section.
 *
 *  Why this case has to exist at all: no example and no corpus fixture pairs
 *  those two, so the section — the `Timeline` over `useHistory<Agg>(id)` that
 *  `scaffoldDetails` hangs off the Detail page — was never generated by any
 *  build matrix.  Its author verified it by hand across four frontends, and
 *  hand verification is exactly what rots.
 *
 *  Why ANGULAR is the arm that carries it (and, per the matrix policy in
 *  `.github/workflows/generated-angular-build.yml`, ONE cell of it): the
 *  History section's whole payload is a TEMPLATE — an `@for`/`@if` tree over an
 *  `AuditEntry[]` whose `actor` / `before` / `after` are `unknown` on the wire.
 *  `ng build` runs `strictTemplates` over exactly that markup, resolving every
 *  name against the component class.  The defect that shipped and was caught by
 *  hand is in this class: `(orderHistory.data() ?? []) ?? []`, TS2869, because
 *  the `QueryView` data-lambda binding arrives already guarded and `Timeline`
 *  re-guarded it (`_walker/primitives/timeline.ts` `guardedList`).
 *
 *  Deliberately minimal: ONE audited aggregate, `crud` for the write surface
 *  the trail records, and nothing else — every other page the scaffold emits is
 *  already covered by the `scaffold` case. */
const HISTORY: Case = {
  name: "history",
  angularDir: "web",
  // The three pieces that have to meet for this case to be testing anything:
  // the api-client read, the scaffolded section frame, and the `Timeline`
  // markup `strictTemplates` then has to accept.
  mustEmit: ["useHistoryOrder", "orders-detail-history", "app-timeline"],
  source: `
    system AuditShop {
      subdomain Sales {
        context Orders has handlers {
          aggregate Order is changeAudited, optimisticallyConcurrent, has crud {
            reference: string
            quantity: int
          }
        }
      }
      ui WebApp has scaffold(subdomains: [Sales], api: [SalesApi]) { framework: angular }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      api SalesApi has routes(of: Sales)
      deployable api {
        platform: node
        contexts: [Orders] serves: SalesApi
        dataSources: [ordersState]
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

/** Optional fields (M-FT.22) — every optionality shape a scaffolded page has
 *  to render, on one aggregate: nullable scalars, an optional VALUE OBJECT
 *  (read as flattened leaf rows on the detail page, bound as a nested field
 *  group in the `fund` op-form), and an optional `File`.
 *
 *  Angular is where these fail LOUDLY.  `ng build` type-checks the template
 *  under `strictTemplates`, so `p.budget.amount` on a `Budget?` is TS2531
 *  rather than a runtime throw nobody sees; and a `File?` used to miss the
 *  `fieldInput` File arm entirely (which matched the RAW type), so the emitted
 *  `FormControl<FileRef | null>` referenced an unimported `FileRef` and an
 *  unimported `api` — TS2304, twice, on a page the other frontends bundled
 *  green because their build never type-checked it.
 *
 *  `mustEmit` pins both halves: the File control's generic (the emitter still
 *  reaches the File arm) and the null-safe read (the guard is still applied). */
const OPTIONAL: Case = {
  name: "optional",
  angularDir: "web",
  mustEmit: ["FormControl<FileRef | null>", "budget?.amount", "attachment: FileRef | null"],
  source: `
    system AOptFields {
      subdomain Core {
        context Tracking has handlers {
          valueObject Budget {
            amount: decimal
            currency: string
          }
          aggregate Project is optimisticallyConcurrent, has crud {
            name: string
            note: string?
            estimate: int?
            dueAt: datetime?
            budget: Budget?
            attachment: File?
            derived display: string = name
            operation fund(amount: decimal, currency: string) {
              budget := Budget { amount: amount, currency: currency }
            }
          }
        }
      }
      api TrackingApi has routes(of: Core)
      ui WebApp has scaffold(subdomains: [Core], api: [TrackingApi]) {
        framework: angular
        api Tracking: TrackingApi
      }
      storage primary { type: postgres }
      storage blobs { type: localDisk }
      resource trackingState { for: Tracking, kind: state, use: primary }
      resource trackingFiles { for: Tracking, kind: objectStore, use: blobs }
      deployable api {
        platform: node
        contexts: [Tracking]
        dataSources: [trackingState, trackingFiles]
        serves: TrackingApi
        port: 3000
      }
      deployable web {
        platform: web
        design: angularMaterial
        targets: api
        ui: WebApp { Tracking: api }
        port: 3004
      }
    }
  `,
};

/** A value object nested inside a value object, and inside an array row: each
 *  renders as a nested `FormGroup`, so the typed `getRawValue()` keeps the
 *  nested wire shape the request DTO declares.  `mustEmit` pins the nested
 *  group declaration.
 *
 *  `Address.zone` is `internal`: a value object is served whole, so its
 *  `AddressResponse` interface carries the field the detail page renders —
 *  without it `ng build` fails the template's `.zone` read (TS2339). */
const NESTED_VO: Case = {
  name: "nested-vo",
  angularDir: "web",
  mustEmit: [
    'geo: new FormGroup({ lat: new FormControl("0", { nonNullable: true',
    'formGroupName="spot"',
    "  zone: string;",
    ".address.zone",
  ],
  source: `
    system ANested {
      subdomain Core {
        context Places has handlers {
          valueObject Geo { lat: decimal  lng: decimal }
          valueObject Address { street: string  geo: Geo  zone: string internal }
          valueObject Stop { label: string  spot: Geo }
          aggregate Venue is optimisticallyConcurrent, has crud {
            name: string
            address: Address
            stops: Stop[]
            derived display: string = name
          }
        }
      }
      api PlacesApi has routes(of: Core)
      ui WebApp has scaffold(subdomains: [Core], api: [PlacesApi]) {
        framework: angular
        api Places: PlacesApi
      }
      storage primary { type: postgres }
      resource placesState { for: Places, kind: state, use: primary }
      deployable api {
        platform: node
        contexts: [Places]
        dataSources: [placesState]
        serves: PlacesApi
        port: 3000
      }
      deployable web {
        platform: web
        design: angularMaterial
        targets: api
        ui: WebApp { Places: api }
        port: 3004
      }
    }
  `,
};

/** Arrays inside a value object: a scalar collection is one `string[]` control
 *  of the nested group, a value-object collection a nested `FormArray` whose
 *  accessors take the enclosing control (a group path, or a row's loop
 *  variable).  Both only typecheck under `ng build`'s strict templates. */
const NESTED_ARRAY: Case = {
  name: "nested-array",
  angularDir: "web",
  mustEmit: [
    "tags: new FormControl<string[]>([], { nonNullable: true })",
    "rowsRouteStops(parent: AbstractControl | null)",
    "@for (__row1 of rowsRoutesStops(__row)",
  ],
  source: `
    system AArrays {
      subdomain Core {
        context Places has handlers {
          valueObject Note { text: string  tags: string[] }
          valueObject Stop { label: string  tags: string[] }
          valueObject Route { name: string  tags: string[]  stops: Stop[] }
          aggregate Venue is optimisticallyConcurrent, has crud {
            name: string
            note: Note
            operation plan(route: Route, routes: Route[]) { }
          }
        }
      }
      api PlacesApi has routes(of: Core)
      ui WebApp {
        framework: angular
        api Places: PlacesApi
        page VenueNew {
          route: "/"
          body: CreateForm { of: Venue, testid: "venues-new" }
        }
        page VenuePlan {
          route: "/plan/:id"
          body: OperationForm { of: Venue, op: plan, testid: "venues-plan" }
        }
      }
      storage primary { type: postgres }
      resource placesState { for: Places, kind: state, use: primary }
      deployable api {
        platform: node
        contexts: [Places]
        dataSources: [placesState]
        serves: PlacesApi
        port: 3000
      }
      deployable web {
        platform: web
        design: angularMaterial
        targets: api
        ui: WebApp { Places: api }
        port: 3004
      }
    }
  `,
};

/** Translated page text: a rich `Text` (bound through `[innerHTML]` from the
 *  locale adapter's `tRich`) whose emphasis carries a plural hole, and a
 *  `WorkflowForm` whose run button reads the workflow's `op.run` key.  Both
 *  calls resolve against the page class only under `strictTemplates`, which
 *  only `ng build` checks. */
const I18N_TEXT: Case = {
  name: "i18n-text",
  angularDir: "web",
  mustEmit: ["tRich(", '"Sales.PlaceOrder.op.run"'],
  source: `
    system AI18n {
      subdomain S {
        context Sales has handlers {
          aggregate Order has crud { code: string  derived display: string = code }
          workflow PlaceOrder transactional {
            create(ref: string) {
              send CreateOrderCommand { code: ref }
            }
          }
        }
      }
      api SalesApi has routes(of: S)
      ui WebApp {
        framework: angular
        api Sales: SalesApi
        page Home {
          route: "/"
          state { count: int = 0 }
          body: Stack {
            Text { "You have ", Bold { \`{count, plural, one {# order} other {# orders}}\` }, " waiting" },
            WorkflowForm { runs: PlaceOrder }
          }
        }
      }
      storage primary { type: postgres }
      resource st { for: Sales, kind: state, use: primary }
      deployable api {
        platform: node
        contexts: [Sales]
        dataSources: [st]
        serves: SalesApi
        port: 3000
      }
      deployable web {
        platform: web
        design: angularMaterial
        targets: api
        ui: WebApp { Sales: api }
        port: 3004
      }
    }
  `,
};

/** Optional value object with an enum field + optional reference on a scaffolded
 *  detail page.  The enum-label lookup reads through `vehicle?.usage` and the
 *  reference label takes a nullable id; both must compile under
 *  `strictTemplates`. */
const OPTIONAL_VO_ENUM_REF: Case = {
  name: "optional-vo-enum-ref",
  angularDir: "web",
  mustEmit: ["?.usage", "app-ref-label"],
  source: `
    system Cover {
      subdomain Cover {
        context Cover has handlers {
          enum Usage { Private, Commercial }
          valueObject Vehicle {
            vin: string
            usage: Usage
          }
          aggregate Provider is optimisticallyConcurrent, has crud {
            name: string
            derived display: string = name
          }
          aggregate Policy is optimisticallyConcurrent, has crud {
            holder: string
            provider: Provider id
            backup: Provider id?
            vehicle: Vehicle?
          }
        }
      }
      api CoverApi has routes(of: Cover)
      ui WebApp has scaffold(subdomains: [Cover], api: [CoverApi]) { framework: angular }
      storage primary { type: postgres }
      resource coverState { for: Cover, kind: state, use: primary }
      deployable api { platform: node, contexts: [Cover], dataSources: [coverState], serves: CoverApi, port: 3000 }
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

/** Masked fields read null-safely on every scaffolded page
 *  (`support/masked-fields.ts`). */
const MASKED_FIELDS: Case = {
  name: "masked-fields",
  angularDir: "web",
  source: maskedFieldsSource("angular"),
};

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
  OPTIONAL_VO_ENUM_REF,
  MASKED_FIELDS,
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
          fs.writeFileSync(dddPath, withPlurals(injectDesign(source, pack)));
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
