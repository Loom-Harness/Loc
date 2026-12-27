// The `Decimal` binding in a page body — one signal, four frontends, two
// different mechanics.
//
// `money` is a decimal.js `Decimal` on every JS frontend, so three catalogue
// arms name the binding itself rather than calling a method on the receiver:
// `Decimal.min(…)`, `Decimal.max(…)`, and `toDecimalPlaces(…,
// Decimal.ROUND_HALF_EVEN)`.  Rendered verbatim they would not compile:
// decimal.js has no INSTANCE `.min`/`.max` (TS2339) and its instance `.round()`
// takes no arguments (TS2554).
//
// One frontend diverges:
//
//   react / vue / svelte — markup reads module-scoped bindings, so an
//     `import Decimal from "decimal.js"` in the page file is sufficient.
//   angular — a template resolves identifiers against the COMPONENT INSTANCE,
//     never module scope.  An import alone leaves `Decimal.min(…)` unresolvable
//     in the template, so the binding is also HOISTED onto the class as
//     `protected readonly Decimal = Decimal` — the same lift the Angular shell
//     applies to `Math` and `String`, for exactly this reason.
//
// Every shell decides its import by scanning its own RENDERED source
// (`usesDecimalBinding`), which is what makes it cover the OTHER producer too:
// `jsExprLeaves.exprConvert` emits `new Decimal(…)` for a cast to money.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

const PAGE_OF: Record<string, RegExp> = {
  react: /\/src\/pages\/p\.tsx$/,
  vue: /\/src\/pages\/p\.vue$/,
  svelte: /\+page\.svelte$/,
  angular: /\/src\/app\/pages\/p\.component\.ts$/,
};

const SYSTEM = (framework: string, body: string): string =>
  bindUiApis(`
system S {
  subdomain D {
    context C has handlers {
      aggregate A has crud { name: string  price: money }
    }
  }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui W {
    framework: ${framework}
    page P {
      route: "/p"
      state { amt: money = money("1.50")  cap: money = money("9.99") }
      body: ${body}
    }
  }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
  deployable web { platform: web${designClauseFor(framework)}, targets: api, ui: W, port: 3001 }
}
`);

async function page(framework: string, body: string): Promise<string> {
  const files = await generateSystemFiles(SYSTEM(framework, body));
  const found = [...files].find(([k]) => PAGE_OF[framework]!.test(k))?.[1];
  expect(found, `no page emitted for ${framework}: ${[...files.keys()].join(", ")}`).toBeDefined();
  return found!;
}

const FRAMEWORKS = ["react", "vue", "svelte", "angular"] as const;

describe("money intrinsics render in a page body on every JS frontend", () => {
  it("the three arms that name the `Decimal` binding are translated, not verbatim", async () => {
    for (const framework of FRAMEWORKS) {
      for (const [expr, expected] of [
        ["amt.min(cap)", "Decimal.min("],
        ["amt.max(cap)", "Decimal.max("],
        ["amt.round(2)", "Decimal.ROUND_HALF_EVEN"],
      ] as const) {
        const src = await page(framework, `Text { string(${expr}) }`);
        expect(src, `${framework}: ${expr} should render as ${expected}`).toContain(expected);
        // The verbatim fallthrough is the bug's signature: an INSTANCE call
        // with the Loom spelling, which decimal.js does not define.
        const member = expr.split(".")[1]!.split("(")[0]!;
        expect(src, `${framework}: ${expr} must not survive verbatim`).not.toMatch(
          new RegExp(`amt\\(?\\)?\\.${member}\\(`),
        );
      }
    }
  }, 300_000);

  it("each page file brings the binding into scope", async () => {
    for (const framework of FRAMEWORKS) {
      const src = await page(framework, "Text { string(amt.min(cap)) }");
      expect(src, `${framework} must import decimal.js`).toContain(
        'import Decimal from "decimal.js"',
      );
    }
  }, 300_000);

  it("a page with no `Decimal` in it does not import decimal.js", async () => {
    // The import is conditional, so a money-free page stays byte-identical.
    const files = await generateSystemFiles(`
      system S2 {
        subdomain D { context C has handlers { aggregate A is optimisticallyConcurrent, has crud { name: string } } }
        api Api has routes(of: D)
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        ui W {
          framework: react
          page P { route: "/p" state { n: int = 1 } body: Text { string(n.abs()) } }
        }
        deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: W, port: 3001 }
      }
    `);
    const src = [...files].find(([k]) => PAGE_OF.react!.test(k))?.[1] ?? "";
    expect(src).not.toContain("decimal.js");
  }, 120_000);
});

// ---------------------------------------------------------------------------
// The import has ONE owner, and the count is the assertion.
//
// The tests above ask whether the binding is PRESENT.  A pack declaring a
// `decimal.js` import for a template beside the page shell's own scan would give
// the page two `Decimal` bindings (TS2300) that a containment check cannot see;
// only counting can.
// ---------------------------------------------------------------------------

/** Every `… from "decimal.js"` line in an emitted page, in source order. */
function decimalImportLines(src: string): string[] {
  return src.split("\n").filter((l) => /^\s*import\s.*\bfrom\s+["']decimal\.js["']/.test(l));
}

/** A create form and an operation form over a money field, on React: a form
 *  writes through an api. */
const MONEY_FORM_SYSTEM = bindUiApis(`
system MF {
  subdomain D {
    context C has handlers {
      aggregate A is optimisticallyConcurrent, has crud {
        name: string
        price: money
        derived display: string = name
        operation reprice(price: money) { }
      }
    }
  }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui W {
    framework: react
    page P { route: "/p" body: CreateForm { Api.createA } }
    page Q(id: A id) { route: "/q/:id" body: OperationForm { Api.repriceA } }
  }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
  deployable web { platform: web design: shadcn, targets: api, ui: W, port: 3001 }
}
`);

async function moneyFormPage(name: "p" | "q"): Promise<string> {
  const files = await generateSystemFiles(MONEY_FORM_SYSTEM);
  const src = files.get(`web/src/pages/${name}.tsx`) ?? "";
  expect(src, "no page emitted").not.toBe("");
  return src;
}

describe("a money form field brings no second decimal.js import", () => {
  it("react — a money input builds no Decimal, and the page imports none", async () => {
    // A money form field holds the typed text (the request schema parses it),
    // so the pack declares no `decimal.js` import under `field-input-money`
    // and the page needs none.
    const src = await moneyFormPage("p");
    expect(src).not.toContain("new Decimal(");
    expect(decimalImportLines(src)).toEqual([]);
  }, 300_000);
});

describe("the FormState alias rides a type-only import specifier", () => {
  // The alias is a `type` export (`export type CreateAFormState = z.input<…>`),
  // and under `verbatimModuleSyntax` a plain VALUE import of a type is TS1484.
  // So the walker registers the alias through `addTypeImport`, which stores the
  // inline `type X` import SPECIFIER — valid TS on every frontend.  A create
  // form and an operation form register it at different call sites.
  it.each([
    ["p", "CreateAFormState"],
    ["q", "RepriceAFormState"],
  ] as const)("react: page %s imports `type %s`, never the value form", async (page, alias) => {
    const src = await moneyFormPage(page);
    expect(src, "the alias must arrive as an inline type specifier").toMatch(
      new RegExp(`import \\{[^}]*\\btype ${alias}\\b[^}]*\\} from`),
    );
    expect(src, "a bare value import of the alias").not.toMatch(new RegExp(`[{,]\\s*${alias}`));
  });
});

describe("a React component brings its own `Decimal` into scope", () => {
  // A `component` with a money `state {}` field emits
  // `useState<Decimal>(new Decimal("1.50"))`; the component shell owns the import
  // (TS2304 without it).
  it("a money `state {}` field in a component imports decimal.js exactly once", async () => {
    const files = await generateSystemFiles(`
      system CM {
        subdomain D {
          context C has handlers {
            aggregate A is optimisticallyConcurrent, has crud { name: string  price: money  derived display: string = name }
          }
        }
        api Api has routes(of: D)
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        ui W {
          framework: react
          component Wallet() {
            state { amt: money = money("1.50") }
            body: Text { string(amt) }
          }
          page P { route: "/p" body: Wallet() }
        }
        deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: W, port: 3001 }
      }
    `);
    const src = [...files].find(([k]) => /\/src\/components\/Wallet\.tsx$/.test(k))?.[1] ?? "";
    expect(src, "no component emitted").not.toBe("");
    expect(src, "the component really does bind Decimal").toContain('new Decimal("1.50")');
    const lines = decimalImportLines(src);
    expect(
      lines,
      `expected ONE decimal.js import in the component, got ${lines.length}:\n${lines.join("\n")}`,
    ).toHaveLength(1);
  }, 300_000);
});

describe("the Svelte api module exports the dual FormState/Payload aliases", () => {
  // `moneySchema` is the one wire schema that TRANSFORMS on parse (decimal
  // string in, `Decimal` out), so a money-bearing action's `z.input` differs
  // from its `z.output`.  The api module exports the pair a form binds to.
  const MONEY_SYSTEM = `
    system SM {
      subdomain D {
        context C has handlers {
          aggregate A is optimisticallyConcurrent, has crud {
            name: string
            price: money
            derived display: string = name
            operation reprice(price: money) { }
          }
        }
      }
      api Api has routes(of: D)
      storage pg { type: postgres }
      resource st { for: C, kind: state, use: pg }
      ui W { framework: svelte  page P { route: "/p" body: Text { "Prices" } } }
      deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
      deployable web { platform: web design: shadcnSvelte, targets: api, ui: W, port: 3001 }
    }
  `;

  it("a money create input and a money operation each get their alias pair", async () => {
    const files = await generateSystemFiles(MONEY_SYSTEM);
    const src = [...files].find(([k]) => /\/src\/lib\/api\/a\.ts$/.test(k))?.[1] ?? "";
    expect(src, `no svelte api module emitted: ${[...files.keys()].join(", ")}`).not.toBe("");
    for (const name of [
      "export type CreateAFormState = z.input<typeof CreateARequest>;",
      "export type CreateAPayload = z.output<typeof CreateARequest>;",
      "export type RepriceAFormState = z.input<typeof RepriceARequest>;",
      "export type RepriceAPayload = z.output<typeof RepriceARequest>;",
    ]) {
      expect(src, `svelte api module must export: ${name}`).toContain(name);
    }
  }, 300_000);

  it("a money-free action gets no aliases — they would be structurally identical", async () => {
    const files = await generateSystemFiles(`
      system SN {
        subdomain D {
          context C has handlers {
            aggregate B is optimisticallyConcurrent, has crud { name: string  derived display: string = name }
          }
        }
        api Api has routes(of: D)
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        ui W { framework: svelte  page P { route: "/p" body: Text { "Names" } } }
        deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
        deployable web { platform: web design: shadcnSvelte, targets: api, ui: W, port: 3001 }
      }
    `);
    const src = [...files].find(([k]) => /\/src\/lib\/api\/b\.ts$/.test(k))?.[1] ?? "";
    expect(src).not.toBe("");
    expect(src).not.toContain("FormState");
    expect(src).not.toContain("Payload");
  }, 300_000);
});
