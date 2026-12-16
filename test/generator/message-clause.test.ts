import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Custom validation messages — a rule name (and its `locales/en` text) on
// invariant / check / precondition (M-T1.11 foundation slice, Hono/React
// vertical).  A named rule renders through the wire refine carrier (with
// the rule text + a stable `code` issue param) and the domain floor; an unnamed
// rule keeps its native chain byte-identical.
// ---------------------------------------------------------------------------

// The rules' English comes from the translator tree (`locales/en/Cat.json`); a
// test hands the generator the same overrides.
const TEXT = new Map([
  ["Cat.Product.rule.skuRequired", "SKU is required"],
  ["Cat.Product.rule.nameLength", "Name must be 2-120 characters"],
  ["Cat.Product.rule.amountPositive", "Amount must be positive"],
]);

const SOURCE = `
  system S {
    subdomain Sales {
      context Cat with scaffoldHandlers {
        aggregate Product {
          sku: string check skuRequired: sku.length > 0
          name: string
          invariant nameLength: name.length >= 2 && name.length <= 120
          invariant sku.length > 0
          // Empty body on purpose: on a state-based aggregate the canonical
          // create's assignments are DROPPED (loom.lifecycle-body-dropped) —
          // each field takes its value from the request body.  The declaration
          // is still what makes the aggregate constructible.
          create(name: string, sku: string) { }
          operation restock(amount: int) {
            precondition amountPositive: amount >= 1
            name := name
          }
        }
        repository Products for Product { }
      }
    }
    api CatApi with scaffoldApi(of: Sales)
    ui Web { api Sales: CatApi page P { route: "/" body: CreateForm { of: Product } } }
    storage db { type: postgres }
    resource st { for: Cat, kind: state, use: db }
    deployable api { platform: node contexts: [Cat] dataSources: [st] serves: CatApi port: 8080 }
    deployable web { platform: web design: mantine targets: api ui: Web { Sales: api } port: 3000 }
  }
`;

async function gen() {
  const all = await generateSystemFiles(SOURCE, { sourceOverrides: TEXT });
  return {
    reactApi: all.get("web/src/api/product.ts")!,
    domain: all.get("api/domain/product.ts")!,
    problem: all.get("api/http/problem-details.ts")!,
  };
}

describe("message clause — wire refine carrier", () => {
  it("renders a named check as a refine with its text", async () => {
    const { reactApi } = await gen();
    expect(reactApi).toContain('message: "SKU is required"');
  });

  it("keeps an UNNAMED invariant on the native chain", async () => {
    const { reactApi } = await gen();
    // `invariant sku.length > 0` (no message) stays on the chain rather than
    // becoming a named refine.  A string LENGTH bound is a code-point
    // predicate, not zod's code-unit `.min` (RS-31).
    expect(reactApi).toContain(
      'sku: z.string().refine((v: any) => [...v].length >= 1, { message: "Sku must be at least 1 character", params: { code: "field.min-length", values: {"min":1} } })',
    );
  });
});
