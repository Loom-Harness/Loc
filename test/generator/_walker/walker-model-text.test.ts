// Gate for D-I18N-KEY (docs/decisions).
// `label(…)` / `plural(…)` through the body walker — the React reference
// (i18n identity keys, #4448).
//
// Explicit sites: the call renders as `t(<identity key>, <English default>)` in
// every slot shape (markup text, attribute, column header), and the catalog
// carries ONE entry per key with no page prefix however many pages use it.
// Implicit sites: an enum select's options and an `EnumBadge` read the same
// identity keys through a value → label lookup.

import { describe, expect, it } from "vitest";
import { isModelTextKey } from "../../../src/util/model-text-key.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SYSTEM = (pages: string) =>
  bindUiApis(`
system Shop {
  api ShopApi has routes(of: Catalog)
  subdomain Catalog {
    context Cat has handlers {
      enum Status { Draft, InReview }
      aggregate Product has crud { name: string  status: Status }
    }
  }
  storage db { type: postgres }
  resource s { for: Cat, kind: state, use: db }
  ui WebApp {
    ${pages}
  }
  deployable api { platform: node contexts: [Cat] dataSources: [s] serves: ShopApi port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp port: 3005 }
}
language Domain { term Product { plural: Products } }
`);

const TWO_PAGES = `
    page Home {
      route: "/"
      body: Stack {
        Heading { plural(Product) },
        KeyValueRow { label(Product.name), "x" },
        Button { label(Product.update) },
        CreateForm { of: Product }
      }
    }
    page Other {
      route: "/other"
      body: Stack {
        Heading { plural(Product) },
        QueryView {
          of: ShopApi.Product.all,
          paged: true,
          data: rows => Table { Column { label(Product.status), p => EnumBadge { p.status } }, rows: rows.items }
        }
      }
    }`;

function fileEnding(files: Map<string, string>, suffix: string): string {
  const hit = [...files].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`no ${suffix}`);
  return hit[1];
}

describe("label(…) / plural(…) on React", () => {
  it("renders t(<identity key>, <default>) in text, attribute and header slots", async () => {
    const files = await generateSystemFiles(SYSTEM(TWO_PAGES));
    const home = fileEnding(files, "src/pages/home.tsx");
    expect(home).toContain('<Title order={2}>{t("Cat.Product.name.other", "Products")}</Title>');
    expect(home).toContain('label={t("Cat.Product.field.name", "Name")}');
    expect(home).toContain('{t("Cat.Product.op.update", "Update")}');
    const other = fileEnding(files, "src/pages/other.tsx");
    expect(other).toContain('{t("Cat.Product.field.status", "Status")}');
  });

  it("catalogs each fact once, under its identity key, with no page prefix", async () => {
    const files = await generateSystemFiles(SYSTEM(TWO_PAGES));
    const catalog = JSON.parse(fileEnding(files, "contracts/messages.en.json")) as Record<
      string,
      string
    >;
    expect(catalog["Cat.Product.name.other"]).toBe("Products");
    expect(Object.entries(catalog).filter(([, v]) => v === "Products")).toEqual([
      ["Cat.Product.name.other", "Products"],
    ]);
  });

  it("labels enum options and badges by identity", async () => {
    const files = await generateSystemFiles(SYSTEM(TWO_PAGES));
    const home = fileEnding(files, "src/pages/home.tsx");
    // The create form's enum select maps each wire value to its label.
    expect(home).toContain('"InReview": t("Cat.Status.value.InReview", "In Review")');
    expect(home).toContain('label={ t("Cat.Product.field.status", "Status") }');
    expect(home).toContain('{t("Cat.Product.op.create", "Create")}');
    // The badge renders the label, falling back to the raw value.
    const other = fileEnding(files, "src/pages/other.tsx");
    expect(other).toMatch(/"Draft": t\("Cat\.Status\.value\.Draft", "Draft"\).*\)\(row\.status\)/);
    const catalog = JSON.parse(fileEnding(files, "contracts/messages.en.json")) as Record<
      string,
      string
    >;
    expect(catalog["Cat.Status.value.InReview"]).toBe("In Review");
  });
});

// ---------------------------------------------------------------------------
// The implicit sites on the Vue, Svelte and Angular packs — every pack of every
// framework reads the identity keys (form labels, enum options, submit and op
// buttons, badges), and every identity key its catalogs carry is read back by
// the app source (a key no emitter reads is a dead key the translator pays for).
// ---------------------------------------------------------------------------

const DETAIL_PAGE = `
    page Detail(id: Product id) {
      route: "/p/:id"
      body: Stack {
        Heading { plural(Product) },
        OperationForm { of: Product, op: update }
      }
    }`;

const FRAMEWORK_PACKS: ReadonlyArray<{ framework: string; designs: readonly string[] }> = [
  { framework: "vue", designs: ["vuetify", "shadcnVue"] },
  { framework: "svelte", designs: ["flowbite", "shadcnSvelte"] },
  { framework: "angular", designs: ["angularMaterial", "primeng", "spartanNg"] },
];

function systemOn(framework: string, design: string): string {
  return SYSTEM(TWO_PAGES + DETAIL_PAGE)
    .replace("ui WebApp {", `ui WebApp {\n    framework: ${framework}`)
    .replace("platform: web design: mantine", `platform: web design: ${design}`);
}

/** The app's own source: everything but the catalogs, which would make a key
 *  "render" merely by being listed. */
function appSource(files: Map<string, string>): string {
  return [...files]
    .filter(([p]) => !p.startsWith(".loom/") && !p.includes("/locales/"))
    .map(([, c]) => c)
    .join("\n");
}

for (const { framework, designs } of FRAMEWORK_PACKS) {
  for (const design of designs) {
    describe(`implicit model text on ${framework} / ${design}`, () => {
      it("keys form labels, enum options and the submit button by identity", async () => {
        const src = appSource(await generateSystemFiles(systemOn(framework, design)));
        expect(src).toContain('"Cat.Product.field.name", "Name"');
        expect(src).toContain('"Cat.Product.field.status", "Status"');
        expect(src).toContain('"InReview": t("Cat.Status.value.InReview", "In Review")');
        expect(src).toContain('"Cat.Product.op.create", "Create"');
      });

      it("keys an operation form's submit button by the op's identity", async () => {
        const src = appSource(await generateSystemFiles(systemOn(framework, design)));
        expect(src).toContain('"Cat.Product.op.update", "Update"');
      });

      it("labels an EnumBadge by the value's identity key", async () => {
        const src = appSource(await generateSystemFiles(systemOn(framework, design)));
        expect(src).toMatch(/"Draft":\s*t\("Cat\.Status\.value\.Draft", "Draft"\)/);
      });

      it("reads back every identity key its catalogs carry", async () => {
        const files = await generateSystemFiles(systemOn(framework, design));
        const src = appSource(files);
        const catalogs = [...files].filter(
          ([p]) => p.endsWith("contracts/messages.en.json") || p.endsWith("/locales/en.json"),
        );
        expect(catalogs.length).toBeGreaterThanOrEqual(2);
        for (const [path, content] of catalogs) {
          const keys = Object.keys(JSON.parse(content) as Record<string, string>).filter(
            isModelTextKey,
          );
          expect(keys.length, path).toBeGreaterThan(0);
          const dead = keys.filter((k) => !src.includes(`"${k}"`));
          expect(dead, `${path}: identity keys no emitter reads`).toEqual([]);
        }
      });
    });
  }
}
