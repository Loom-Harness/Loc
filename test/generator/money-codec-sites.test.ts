import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// Money call sites that must spell a `money` value through the shared Codec
// fact (src/ir/enrich/codec.ts): a seed-row literal is a Decimal, never a float.

function sys(platform: string, body: string): string {
  return bindUiApis(`system R {
  subdomain S {
    context C has handlers {
${body}
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)} contexts: [C] dataSources: [st] serves: A port: 4000 }
}
`);
}

function gen(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(withPlurals(src));
}

function pick(files: Map<string, string>, re: RegExp): string {
  for (const [k, v] of files) if (re.test(k)) return v;
  throw new Error(`no file matched ${re}`);
}

describe("money seed literals (#3535)", () => {
  const SEED = `
      aggregate Band has crud { code: string  minRent: money  maxRent: money? }
      seed default {
        Band { code: "A", minRent: 500.00, maxRent: -7 }
      }`;

  it("node: money seed literal is a Decimal", async () => {
    const seed = pick(await gen(sys("node", SEED)), /\/host\/seed\.ts$/);
    expect(seed).toContain('minRent: new Decimal("500.00")');
    expect(seed).toContain('maxRent: new Decimal("7").neg()');
    expect(seed).not.toMatch(/minRent: 500/);
    expect(seed).toContain('import Decimal from "decimal.js"');
  });
});

const UNION = `
      payload Repaired { notes: string  unitCost: money  extra: money? }
      payload Deferred { reason: string }
      aggregate Ticket has crud {
        title: string
        operation resolve(notes: string, cost: money): Repaired or Deferred {
          return Repaired { notes: notes, unitCost: cost }
        }
      }
     `;

describe("union-variant money payload (#3544)", () => {
  it("node: the success arm's money rides as the 4-dp string", async () => {
    const files = await gen(sys("node", UNION));
    const w = pick(files, /\/record-wires\.ts$/);
    expect(w).toContain("unitCost: r.unitCost.toFixed(4, Decimal.ROUND_HALF_EVEN)");
    expect(w).toContain(
      "extra: r.extra == null ? null : r.extra.toFixed(4, Decimal.ROUND_HALF_EVEN)",
    );
    // The body answers its success arm through that serializer.
    const body = [...files].filter(([p]) => /\/(routes|dispatch)\.ts$/.test(p));
    expect(body.map(([, c]) => c).join("\n")).toContain('wireArm("Repaired", repairedWire(');
  });
});

describe("ui e2e money literals (#3434)", () => {
  it("fill(...) carries the exact quoted money string, not a JS number", async () => {
    const files = await gen(`system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Rate is optimisticallyConcurrent, has crud { label: string  hourly: money }
    }
  }
  ui WebApp has pages(of: [SalesApi]), home { }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  api SalesApi has routes(of: Sales)
  deployable api { platform: node, contexts: [Orders], dataSources: [st], port: 3000, serves: SalesApi
}
  deployable webApp { platform: web design: shadcn, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
  test e2e "money round trip" against webApp {
    let r = ui.rates.create({ label: "x", hourly: money("98.7654") })
    let s = ui.rates.create({ label: "y", hourly: money("42.00") })
  }
}
`);
    const spec = [...files.entries()].find(
      ([k, v]) => /\.ui\.spec\.ts$/.test(k) && v.includes("money round trip"),
    )?.[1];
    expect(spec).toBeDefined();
    expect(spec).toContain('hourly: "98.7654"');
    expect(spec).toContain('hourly: "42.00"');
    expect(spec).not.toMatch(/hourly: 42\b/);
  });
});
