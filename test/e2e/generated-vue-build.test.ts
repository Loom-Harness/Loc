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
import { maskedFieldsSource } from "./support/masked-fields.js";
import { installGeneratedProjectAsync } from "./support/npm-install.js";
import { limiter, PARALLELISM, sh } from "./support/parallel.js";

// ---------------------------------------------------------------------------
// Generator build gate for the Vue frontend (vue-frontend-plan.md
// Slice 3): generate a system with a vue deployable, npm-install the
// emitted project, `vue-tsc --noEmit` it, and `vite build` it.
// Mirrors `generated-react-build.test.ts`'s harness shape; the
// example matrix (examples × vuetify@v3 + shadcnVue@v1) grows with
// the walker + second-pack slices — Slice 3 gates the minimal and
// scaffold-free shells.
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

/** Minimal vue system — one aggregate (create+destroy so the api
 *  module carries the full hook surface), one explicit page. */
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

/** Scaffolded ui — exercises the stub-page emitter + router across
 *  the scaffold-synthesised page set (list / new / detail / home).
 *
 *  It also carries every FORM-BINDING shape the 2026-09-10 e-shop audit (§P4)
 *  measured `vue-tsc` red on — all of them scaffold-emitted, none of them
 *  previously in this corpus, which is why `npm run build` failed on the
 *  generated Vue app of any real model:
 *
 *    shipping: Address?      an optional VALUE OBJECT dereferenced by its own
 *                            op-form group (`values.shipping.line1` — TS18049)
 *    Address.line2: string?  an optional field INSIDE that value object, one
 *                            level below where the null-strip used to stop
 *    price: money            a `money` field on a form: the input model is a
 *                            `Decimal`, and the pack template wrote a bare
 *                            `string` into it (TS2322)
 *    LineItem.price: money   the SAME money slot one level down, inside an
 *                            array of value objects — the repeatable row group
 *                            routed its cell through the generic string arm and
 *                            seeded a fresh row with the string `"0"`, both
 *                            against a `Decimal` slot (§P8).  `items:
 *                            LineItem[]` was already here; only the money
 *                            sub-field was missing, which is why the row half
 *                            of the defect outlived the field half's fix
 *    description: string?    an optional scalar bound to a typed input, which
 *                            rejects `string | null | undefined` (TS2322)
 *    tier: Tier?             the same, through the enum-select arm
 *
 *  Plus the PARAMETERLESS PAGED read (the aggregate's paged `all`), whose
 *  page calls its hook with no argument — the Vue twin of the
 *  Svelte arity defect (§P5), kept here so both frontends gate the shape.
 *
 *  `placedBy` is an OPTIONAL cross-aggregate reference, and it is here because
 *  this gate is the one that would have caught M-T1.33 and did not: every
 *  reference in the case was required, so no scaffolded page ever had to render
 *  a reference that might be absent — and the unguarded link the packs emit for
 *  one binds `:title="row.placedBy"`, which `vue-tsc` rejects with TS2345
 *  because `RouterLink`'s `title` does not accept `null`.  The generated app
 *  did not build.  `customer` beside it stays REQUIRED so the case still covers
 *  the unguarded emission too. */
const SCAFFOLD: Case = {
  name: "scaffold",
  vueDir: "web",
  source: `
    system Shop {
      subdomain Sales {
        context Orders has handlers {
          valueObject Address { line1: string  line2: string?  city: string }
          enum Tier { Bronze, Silver, Gold }
          aggregate Customer is optimisticallyConcurrent, has crud {
            name: string
            email: string
            shipping: Address?
            tier: Tier?
            // Required by loom.ui-id-ref-no-display once anything references
            // 'Customer id': the scaffolded form's <Select> picker needs a
            // label for its options.
            derived display: string = name
          }
          valueObject LineItem { sku: string  qty: int  price: money }
          aggregate Order is optimisticallyConcurrent, has crud {
            total: int
            items: LineItem[]
            placedBy: Customer id?
            customer: Customer id
          }
          aggregate Product is optimisticallyConcurrent, has crud {
            name: string
            price: money
            description: string?
            sellable: bool
            derived display: string = name
          }
        }
      }
      api SalesApi has routes(of: Sales)
      ui WebApp has scaffold(subdomains: [Sales], api: [SalesApi]) {
        framework: vue
        page ShopPage {
          route: "/shop"
          title: "Shop"
          state { pageNum: int = 1, sortKey: string = "", sortDir: string = "asc" }
          body: Stack {
            QueryView {
              of: SalesApi.Product.all(pageNum, 20, sortKey, sortDir),
              paged: true,
              data: rows => Table {
                rows: rows.items,
                page: pageNum, sortKey: sortKey, sortDir: sortDir, serverPaged: true, totalPages: rows.totalPages,
                Column { "Name", o => Text { o.name }, sortable: true, field: "name" }
              }
            }
          }
        }
      }
      storage primary { type: postgres }
      resource ordersState { for: Orders, kind: state, use: primary }
      deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
      deployable web {
        platform: web
        design: vuetify
        targets: api
        ui: WebApp { SalesApi: api }
        port: 3003
      }
    }
  `,
};

/** Showcase-scale example (vue-frontend-plan.md Slice 5): the acme
 *  system with the frontend on `platform: web` — three modules,
 *  views, workflows, money, enums, value objects, id-selects. */
const SHOWCASE: Case = {
  name: "showcase",
  vueDir: "web_app",
  fromFile: "examples/vue-showcase.ddd",
};

/** Store showcase (named-actions-and-stores.md §3, Stage 5): a `store Cart`
 *  shared client-side container read/written by a page AND a component — the
 *  Vue sibling of `store-showcase.ddd`.  Validates the `reactive()` singleton
 *  module + the per-member store wiring (field → `computed`, action → bound
 *  callable) compiles under each vue pack. */
const STORE: Case = {
  name: "store",
  vueDir: "web",
  fromFile: "web/src/examples/vue-store-showcase.ddd",
};

/** The vue pack matrix.  Mirrors the React harness's
 *  `{example × pack}` sweep: every case runs against each pack via a
 *  `design:` injection into the vue deployable. */
/** File upload (M-T1.2 slice 4b) — a `File` aggregate field in a CreateForm
 *  (`field-input-file`) + a standalone `FileUpload(bind:)` over a `File` state
 *  field (`primitive-file-upload`).  Guards both surfaces compiling under each
 *  vue pack (the `api.uploadFile` call, the FileRef import, the nullable
 *  request field, the typed `ref<FileRef | null>` state). */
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
        page NewDoc { route: "/new"  title: "New"
          body: Stack { CreateForm { of: Attachment } } }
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

/** DataGrid (M-T1.1 slice 10) — the TanStack-backed grid, whose markup the
 *  walker renders into a HOISTED SIBLING SFC (`src/components/<Name>.vue`)
 *  rather than the page.  That child is the one emitted file no other case
 *  reaches: it carries its own pack imports, its own `../lib/format` import,
 *  its own `t` import for the pager's translated chrome, and the walker-built
 *  header/cell fragments — none of which the page's own type-check covers.
 *
 *  React has had a DataGrid build case since the primitive landed
 *  (`react-build-cases.ts`); Vue, Svelte and Angular never did, so every
 *  change to their grid children rode on hand-run builds.  Filterable +
 *  computed-cell + selection on purpose: those three switch on the branches
 *  (`hasFilters`, the template cell branch, the `selectionChange` emit) that a
 *  bare grid leaves unemitted. */
const GRID: Case = {
  name: "grid",
  vueDir: "web",
  source: `
    system VGrid {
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
        framework: vue
        page CustomerGrid {
          route: "/customers"
          title: "Customers"
          state { selectedIds: string[] }
          body: Stack {
            Heading { "Customers", level: 1 },
            Text { \`Selected: {selectedIds.length}\` },
            QueryView { of: SalesApi.Customer.all, data: rows => DataGrid {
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
        design: vuetify
        targets: api
        ui: WebApp { SalesApi: api }
        port: 3003
      }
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

/** Masked fields read null-safely on every scaffolded page
 *  (`support/masked-fields.ts`). */
const MASKED_FIELDS: Case = {
  name: "masked-fields",
  vueDir: "web",
  source: maskedFieldsSource("vue"),
};

const PACKS = ["vuetify@v3", "shadcnVue@v1"] as const;

interface MatrixCase extends Case {
  pack: (typeof PACKS)[number];
  label: string;
}

const allCases: MatrixCase[] = [
  ...[MINIMAL, SCAFFOLD, SHOWCASE, STORE, FILE, GRID, MASKED_FIELDS].flatMap((c) =>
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
