import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// No backend ships a message catalog.
//
// The server never translates a response (#4473): every refusal carries the
// catalog `code` a client localizes it by, and `errors[].message` stays the
// English.  A NAMED `invariant` / `check` / `precondition` puts its identity
// key `<Ctx>.<Owner>.rule.<name>` as that `code`; the ONE catalog for
// translators is the system's `contracts/messages.en.json`, and a `locales/en`
// override changes the English every backend answers.
//
// Asserted per backend: no runtime catalog file and no locale lookup at the
// 422 chokepoint, and every named rule's identity key spelled as a code.
// ---------------------------------------------------------------------------
const DOMAIN = `
      aggregate Product {
        sku: string check skuRequired: sku.length > 0
        name: string
        qty: int
        invariant nameLength: name.length >= 2 and name.length <= 120
        invariant qty >= 0
        create(name: string, sku: string, qty: int) { }
        operation restock(amount: int) {
          precondition amountPositive: amount >= 1
          qty := qty + amount
        }
      }
`;

/** The same system on each backend, so the catalogs are directly comparable. */
const src = (platform: string, domain = DOMAIN) => `
  system S {
    subdomain Sales {
      context Cat has handlers {
${domain}
      }
    }
    api CatApi has routes(of: Sales)
    storage db { type: postgres }
    resource st { for: Cat, kind: state, use: db }
    deployable api { platform: ${platformSource(platform)} contexts: [Cat] dataSources: [st] serves: CatApi port: 8080 }
  }
`;

const NAME_CODE = "Cat.Product.rule.nameLength";
const SKU_CODE = "Cat.Product.rule.skuRequired";
const AMOUNT_CODE = "Cat.Product.restock.rule.amountPositive";
const ALL_CODES = [AMOUNT_CODE, NAME_CODE, SKU_CODE].sort();

async function filesFor(platform: string, domain?: string): Promise<Map<string, string>> {
  return generateSystemFiles(src(platform, domain));
}

/** The catalog file for a backend, found by suffix (java/dotnet route files
 *  through a layout adapter, so an exact path would be layout-coupled). */
function bySuffix(files: Map<string, string>, suffix: string): string | undefined {
  const key = dotnetPaths(files, suffix)[0];
  return key ? files.get(key) : undefined;
}

describe("node/Hono — no catalog: the 422 answers the code, the client localizes", () => {
  it("ships no message catalog and no locale lookup", async () => {
    const files = await filesFor("node");
    expect(bySuffix(files, "/messages.ts")).toBeUndefined();
    const problem = bySuffix(files, "platform/problem-details.ts")!;
    expect(problem).not.toContain("localizeMessage");
    // The entry answers the English message with its catalog code beside it.
    expect(problem).toContain(
      "return { pointer, message: issue.message, code: issueCode(issue), ...(params ? { params } : {}) };",
    );
  });
});

describe(".NET — no catalog: the 422 answers the code, the client localizes", () => {
  it("ships no message catalog and no locale lookup", async () => {
    const files = await filesFor("dotnet");
    expect(bySuffix(files, "Localization/LoomMessages.cs")).toBeUndefined();
    const filter = bySuffix(files, "Api/DomainExceptionFilter.cs")!;
    expect(filter).not.toContain("LoomMessages");
    // Every rule names its catalog code, an unnamed one included.
    expect(filter).toContain('err["code"] = e.ErrorCode');
  });
});

describe("python/FastAPI — no catalog: the 422 answers the code, the client localizes", () => {
  it("ships no message catalog and no locale lookup", async () => {
    const files = await filesFor("python");
    expect(bySuffix(files, "app/i18n.py")).toBeUndefined();
    const problem = bySuffix(files, "app/platform/http/problem.py")!;
    expect(problem).not.toContain("localize_message");
    expect(problem).toContain('"code": _wire_code(e),');
  });
});

describe("java/Spring — no catalog: the 422 answers the code, the client localizes", () => {
  it("ships no message bundle and no MessageSource lookup", async () => {
    const files = await filesFor("java");
    expect(bySuffix(files, "src/main/resources/messages.properties")).toBeUndefined();
    const advice = bySuffix(files, "ApiExceptionAdvice.java")!;
    expect(advice).not.toContain("MessageSource");
  });
});

describe("elixir/Phoenix — no catalog: the 422 answers the code, the client localizes", () => {
  it("ships no gettext catalog and no locale switch on the 422", async () => {
    const files = await filesFor("elixir");
    expect(bySuffix(files, "priv/gettext/en/LC_MESSAGES/default.po")).toBeUndefined();
    const all = [...files.values()].join("\n");
    expect(all).not.toContain("Gettext.with_locale");
  });
});

describe("the system catalog", () => {
  it("carries every named rule's identity key — the codes every backend answers", async () => {
    const files = await filesFor("node");
    const systemCatalog = JSON.parse(files.get("contracts/messages.en.json")!) as Record<
      string,
      string
    >;
    for (const code of ALL_CODES) {
      expect(Object.keys(systemCatalog)).toContain(code);
    }
    expect(systemCatalog[NAME_CODE]).toBe("Not met: name length");
  });
});

describe("a locales/en override", () => {
  it("lists a contained part's named rules for translators, with the code it answers", async () => {
    const files = await filesFor(
      "node",
      `
      aggregate Battle has crud {
        title: string
        contains rounds: Round[]
        entity Round {
          damage: int check damageSane: damage < 1000
          invariant damagePositive: damage > 0
        }
      }
`,
    );
    const catalog = JSON.parse(files.get("contracts/messages.en.json")!) as Record<string, string>;
    const keys = Object.keys(catalog).filter((k) => /rule\.damage/.test(k));
    expect(keys.map((k) => k.split(".").at(-1)).sort()).toEqual(["damagePositive", "damageSane"]);
    const domain = [...files.entries()]
      .filter(([p]) => p.endsWith(".ts"))
      .map(([, text]) => text)
      .join("\n");
    for (const k of keys) expect(domain).toContain(JSON.stringify(k));
  });

  it("replaces a named rule's English on the wire of every backend", async () => {
    const overrides = new Map([[NAME_CODE, "Name must be 2-120 characters"]]);
    for (const platform of ["node", "dotnet", "python", "java", "elixir"] as const) {
      const files = await generateSystemFiles(src(platform), { sourceOverrides: overrides });
      const all = [...files.values()].join("\n");
      expect(all, platform).toContain("Name must be 2-120 characters");
    }
  });
});
