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
// Generator build gate for the Vue frontend: generate a system with a vue
// deployable, npm-install the emitted project, `vue-tsc --noEmit` it, and
// `vite build` it.  Mirrors `generated-react-build.test.ts`'s harness shape.
// Vue renders no api call, so every page holds page state.
//
// Run modes:
//   1. `LOOM_VUE_BUILD=1 npx vitest run …` (or `npm run test:vue-build`).
//   2. `LOOM_VUE_BUILD_CASE=<name|name:pack>[,…]` filters to those cases —
//      a bare name selects it on every pack.
//
// CI runs the selected cases in ONE job, PARALLELISM at a time
// (support/parallel.ts), so the toolchain install happens once rather than
// once per case.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

const SHARD = process.env.LOOM_VUE_BUILD_CASE;
const ENABLED = process.env.LOOM_VUE_BUILD === "1" || SHARD !== undefined;

interface Case {
  name: string;
  /** Inline .ddd source, or — when `fromFile` is set — the repo-
   *  relative path of a checked-in example to copy. */
  source?: string;
  fromFile?: string;
  vueDir: string;
  /** Hand-written modules (path relative to the project) written before
   *  generating; generating must leave each byte-identical. */
  userModules?: Readonly<Record<string, string>>;
}

/** Minimal vue system — one aggregate and one explicit static page. */
const MINIMAL: Case = {
  name: "minimal",
  vueDir: "web",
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
        framework: vue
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
      deployable web { platform: web design: vuetify, targets: api, ui: WebApp, port: 3003 }
    }
  `,
};

/** The page set of a CRUD app, over page state: a `Home` page and one `area`
 *  per aggregate with its own `List`, `New` and `Detail` page, so the router and
 *  the per-area file names compile together.  Vue renders no api call, so the
 *  pages hold their own data.
 *
 *  It also carries the binding shapes `vue-tsc` is strict about:
 *
 *    shipping: Address?      an optional VALUE OBJECT read by a component
 *                            (`customer.shipping.line1` is TS18049 unguarded)
 *    Address.line2: string?  an optional field INSIDE that value object
 *    tier: Tier?             an optional enum, read through its label lookup
 *    spend: money            a `Decimal` cell of page state, displayed and passed
 *                            into a row
 *    key: l => l.sku         a sorted, filtered and paged `Table` over rows that
 *                            carry no `id` */
const SCAFFOLD: Case = {
  name: "scaffold",
  vueDir: "web",
  source: `
    system Shop {
      subdomain Sales {
        context Orders has handlers {
          valueObject Address { line1: string  line2: string?  city: string }
          enum Tier { Bronze, Silver, Gold }
          valueObject CustomerRow { name: string  spend: money  tier: Tier?  shipping: Address? }
          valueObject LineItem { sku: string  qty: int  price: money }
          aggregate Customer is optimisticallyConcurrent, has crud {
            name: string
            shipping: Address?
            tier: Tier?
            derived display: string = name
          }
          aggregate Order is optimisticallyConcurrent, has crud {
            total: int
            items: LineItem[]
            placedBy: Customer id?
            customer: Customer id
          }
        }
      }
      api SalesApi has routes(of: Sales)
      ui WebApp {
        framework: vue
        component CustomerFacts(customer: CustomerRow) {
          body: Card {
            customer.name,
            KeyValueRow { "Spend", Money { customer.spend } },
            KeyValueRow { "Tier", EnumBadge { customer.tier } },
            KeyValueRow { "Line 1", Text { customer.shipping.line1 } },
            KeyValueRow { "Line 2", Text { customer.shipping.line2 } }
          }
        }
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
              first: string = "A-1"  second: string = "A-2"  third: string = "A-3"  price: money = 12.5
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
              Table {
                Column { "Sku", l => l.sku, sortable: true },
                Column { "Quantity", l => l.qty, sortable: true },
                Column { "Price", l => Money { l.price } },
                rows: [LineItem(first, 30, price), LineItem(second, 10, price), LineItem(third, 20, price)],
                key: l => l.sku,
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
            state { spend: money = 12.5  tier: Tier?  shipping: Address? }
            body: Stack {
              Heading { "Customers", level: 1 },
              Button { "New customer", to: "/customers/new" },
              For {
                each: [
                  CustomerRow("Ada", spend, Gold, Address("1 Road", "Floor 2", "Oslo")),
                  CustomerRow("Bob", spend, tier, shipping)
                ],
                c => CustomerFacts { customer: c }
              }
            }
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
      deployable web { platform: web design: vuetify, targets: api, ui: WebApp, port: 3003 }
    }
  `,
};

/** Showcase-scale example: three modules, two backends, traceability, enums and
 *  value objects behind a static vue ui. */
const SHOWCASE: Case = {
  name: "showcase",
  vueDir: "web_app",
  fromFile: "examples/vue-showcase.ddd",
};

/** Store showcase: a `store Cart` shared client-side container read/written by a
 *  page AND a component — the Vue sibling of `store-showcase.ddd`.  Validates the
 *  `reactive()` singleton module + the per-member store wiring (field →
 *  `computed`, action → bound callable) compiles under each vue pack. */
const STORE: Case = {
  name: "store",
  vueDir: "web",
  fromFile: "web/src/examples/vue-store-showcase.ddd",
};

/** File upload — a standalone `FileUpload(bind:)` over a `File` state field
 *  (`primitive-file-upload`): the `api.uploadFile` call, the FileRef import and
 *  the typed `ref<FileRef | null>` state under each vue pack. */
const FILE: Case = {
  name: "file",
  vueDir: "web",
  source: `
    system VFileUp {
      subdomain Media { context Docs has handlers {
        aggregate Attachment is optimisticallyConcurrent, has crud { title: string  blob: File }
      } }
      ui WebApp {
        framework: vue
        page Up { route: "/up"  title: "Up"
          state { doc: File }
          body: Stack { FileUpload { "Doc", bind: doc } } }
      }
      api DocsApi has routes(of: Media)
      storage primary { type: postgres }
      storage uploads { type: localDisk }
      resource docsState { for: Docs, kind: state, use: primary }
      resource docsFiles { for: Docs, kind: objectStore, use: uploads }
      deployable api { platform: node, contexts: [Docs], dataSources: [docsState, docsFiles], serves: DocsApi, port: 3000 }
      deployable web { platform: web design: vuetify, targets: api, ui: WebApp, port: 3003 }
    }
  `,
};

/** DataGrid — the TanStack-backed grid, whose markup the walker renders into a
 *  HOISTED SIBLING SFC (`src/components/<Name>.vue`) rather than the page.  That
 *  child carries its own pack imports, its own `../lib/format` import, its own
 *  `t` import for the pager's translated chrome, and the walker-built header/cell
 *  fragments — none of which the page's own type-check covers.
 *
 *  The page writes the rows, from cells of its own state.  Filterable + computed-cell + selection on purpose:
 *  those three switch on the branches (`hasFilters`, the template cell branch,
 *  the `selectionChange` emit) that a bare grid leaves unemitted. */
const GRID: Case = {
  name: "grid",
  vueDir: "web",
  source: `
    system VGrid {
      subdomain Sales { context Orders has handlers {
        enum Tier { Bronze, Silver, Gold }
        valueObject CustomerRow { name: string  tier: Tier  sequence: int  spend: money }
        aggregate Customer {
          name: string
        }
      } }
      api SalesApi has routes(of: Sales)
      ui WebApp {
        framework: vue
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
      deployable web { platform: web design: vuetify, targets: api, ui: WebApp, port: 3003 }
    }
  `,
};

/** The extern hatch at its documented user paths — the user's
 *  `src/components/RiskBadge.vue` and `src/lib/fmt.ts` exist before generating
 *  and must survive it untouched, and the shims must build against them
 *  (`support/extern-user-path.ts`). */
const EXTERN_USER_PATH: Case = {
  name: "extern-user-path",
  vueDir: "web",
  source: externUserPathSource("vue"),
  userModules: externUserModules("vue"),
};

/** The vue pack matrix: every case runs against each pack via a `design:`
 *  injection into the vue deployable. */
const PACKS = ["vuetify@v3", "shadcnVue@v1"] as const;

interface MatrixCase extends Case {
  pack: (typeof PACKS)[number];
  label: string;
}

const allCases: MatrixCase[] = [
  ...[MINIMAL, SCAFFOLD, SHOWCASE, STORE, FILE, GRID].flatMap((c) =>
    PACKS.map((pack) => ({ ...c, pack, label: `${c.name}:${pack}` })),
  ),
  // Pack-independent: one pack is enough to prove the shims resolve.
  { ...EXTERN_USER_PATH, pack: PACKS[0], label: `${EXTERN_USER_PATH.name}:${PACKS[0]}` },
];

/** Inject `design: "<pack>"` into the vue deployable.  Rewrites an
 *  existing slot in place; otherwise appends to the single-line or
 *  multi-line `platform: web` deployable block. */
function injectDesign(src: string, qualified: string): string {
  return withoutRefusedThemeTokens(retargetDesign(src, qualified), qualified.split("@")[0]!);
}

function retargetDesign(src: string, qualified: string): string {
  const existing = /(\bdesign:\s*)(?:"[^"]*"|\w+)/;
  if (existing.test(src)) return src.replace(existing, `$1"${qualified}"`);
  // Single-line: `deployable web { platform: web design: vuetify, targets: api, ui: WebApp, port: 3003 }`
  const singleLine = /(deployable \w+ \{[^}\n]*platform: web\b[^}\n]*?)(\s*)\}/;
  if (singleLine.test(src)) return src.replace(singleLine, `$1, design: "${qualified}"$2}`);
  // Multi-line block containing `platform: web`.
  return src.replace(
    /(deployable \w+ \{[^}]*?platform: web\b)/,
    `$1\n        design: "${qualified}"`,
  );
}

function selectCases(): MatrixCase[] {
  const wanted = SHARD?.split(",").filter(Boolean);
  if (!wanted || wanted.length === 0) return allCases;
  const unknown = wanted.filter((w) => !allCases.some((c) => c.label === w || c.name === w));
  if (unknown.length > 0) {
    throw new Error(
      `LOOM_VUE_BUILD_CASE names no case: ${unknown.join(", ")}.  Available: ${allCases.map((c) => c.label).join(", ")}`,
    );
  }
  return allCases.filter((c) => wanted.includes(c.label) || wanted.includes(c.name));
}

const cases = ENABLED ? selectCases() : [];

const limit = limiter(PARALLELISM);

describe.skipIf(!ENABLED)("generated Vue project compiles + bundles (vue-tsc + vite build)", () => {
  it.concurrent.each(cases)(
    "$label → vue-tsc --noEmit + vite build pass",
    ({ source, fromFile, vueDir, pack, userModules }) =>
      limit(async () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-vue-build-"));
        try {
          const dddPath = path.join(outDir, "_case.ddd");
          const raw = fromFile
            ? fs.readFileSync(path.join(repoRoot, fromFile), "utf-8")
            : (source ?? "");
          fs.writeFileSync(dddPath, asRoot(withPlurals(injectDesign(raw, pack))));
          const projectDir = path.join(outDir, vueDir);
          const userHashes = seedExternUserModules(projectDir, userModules ?? {});
          await sh(
            `node ${cli} scaffold ${dddPath} -o ${outDir} && node ${cli} generate system ${dddPath} -o ${outDir}`,
            {
              cwd: repoRoot,
              timeout: 300_000,
            },
          );
          if (!fs.existsSync(path.join(projectDir, "package.json"))) {
            throw new Error(`Expected Vue project at ${projectDir}`);
          }
          assertExternUserModulesUnchanged(projectDir, userHashes);
          await installGeneratedProjectAsync(projectDir, { timeout: 240_000 });
          // vue-tsc carries the .vue SFC type surface that plain tsc
          // can't see; --noEmit honours the project tsconfig.
          await sh("npx vue-tsc --noEmit", { cwd: projectDir, timeout: 180_000 });
          await sh("npx vite build", { cwd: projectDir, timeout: 180_000 });
        } finally {
          fs.rmSync(outDir, { recursive: true, force: true });
        }
      }),
    1_800_000,
  );
});
