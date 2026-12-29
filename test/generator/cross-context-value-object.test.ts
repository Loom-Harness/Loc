// A `valueobject` declared INSIDE one bounded context and referenced from
// ANOTHER — the README's own Quick Example shape (`Cost` in `context Orders`,
// `Product.price: Cost` in `context Products`) — is DECLARED (or imported) in
// every emitted file that uses it.  An emitter that gathers "value objects to
// emit for this file" from the DECLARING context (`ctx.valueObjects`) rather than
// from the set the aggregate's own wire shape REFERENCES leaves the consuming
// module with a dangling name (TS2304 on the frontends, CS0246 on .NET), while
// `ddd generate` exits 0.
//
// The emitters look the name up in a POOL (`valueObjectPool` /
// `findValueObjectInScope` over `ctx.siblingValueObjects`) and keep the
// reachability filter, so an unreferenced sibling VO emits nothing and a
// single-context model has no pool at all.
//
// The other half of the same shape: `crud`'s synthesized `update(paid: Cost)`
// keeps its type only because the lowering-time ambient decl index reaches into
// `subdomain > context`, on which the macro-emitted (unlinked) reference falls
// back.
//
// React scaffolds its pages; the api clients of the frozen frontends are emitted
// whatever their pages show, so those have a static page.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel, mergeLoomModels } from "../../src/ir/lower/lower.js";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesOnBackendsPyRoles as generateSystemFilesOnBackends } from "../_helpers/generate.js";
import { parseValid } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

/** `Cost` lives in `context Alpha`; `Payment` in `context Beta` references it.
 *  One backend, generated once per backend platform, plus every JSX frontend. */
const src = `
system Shared {
  subdomain Left {
    context Alpha has handlers {
      published valueObject Cost { amount: decimal  currency: string }
      aggregate Invoice is optimisticallyConcurrent, has crud { total: Cost }
    }
  }
  subdomain Right {
    context Beta has handlers {
      aggregate Payment is optimisticallyConcurrent, has crud { paid: Alpha.Cost }
    }
  }
  api LeftApi has routes(of: Left)
  api RightApi has routes(of: Right)
  storage pg { type: postgres }
  resource alphaState { for: Alpha, kind: state, use: pg }
  resource betaState  { for: Beta,  kind: state, use: pg }
  deployable apiNet  { platform: dotnet, contexts: [Alpha, Beta], dataSources: [alphaState, betaState], serves: [LeftApi, RightApi], port: 8080 }
  ui WebReact  has pages(of: [LeftApi, RightApi]), home { framework: react   }
  ui WebVue { framework: vue page Home { route: "/" body: Text { "Payments" } } }
  ui WebSvelte { framework: svelte page Home { route: "/" body: Text { "Payments" } } }
  ui WebNg { framework: angular page Home { route: "/" body: Text { "Payments" } } }
  deployable webReact  { platform: web design: shadcn, targets: apiNet, ui: WebReact { LeftApi: apiNet, RightApi: apiNet }, port: 3001 }
  deployable webVue    { platform: web design: vuetify, targets: apiNet, ui: WebVue, port: 3002 }
  deployable webSvelte { platform: web design: shadcnSvelte, targets: apiNet, ui: WebSvelte, port: 3003 }
  deployable webNg     { platform: web design: angularMaterial,  targets: apiNet, ui: WebNg, port: 3004 }
}
`;

/** The same model with `Cost` declared in the SAME context as `Payment` — the
 *  control. */
const sameContextSrc = `
system Shared {
  subdomain Left {
    context Alpha has handlers {
      published valueObject Cost { amount: decimal  currency: string }
      aggregate Invoice is optimisticallyConcurrent, has crud { total: Cost }
      aggregate Payment is optimisticallyConcurrent, has crud { paid: Cost }
    }
  }
  api LeftApi has routes(of: Left)
  storage pg { type: postgres }
  resource alphaState { for: Alpha, kind: state, use: pg }
  deployable apiNet { platform: dotnet, contexts: [Alpha], dataSources: [alphaState], serves: LeftApi, port: 8080 }
}
`;

let cached: Map<string, string> | undefined;
async function files(): Promise<Map<string, string>> {
  if (!cached) {
    cached = await generateSystemFilesOnBackends(withPlurals(src), "apiNet", {
      dotnet: "apiNet",
      java: "apiJava",
      node: "apiNode",
      python: "apiPy",
    });
  }
  return cached;
}

async function emitted(suffix: string): Promise<string> {
  const all = await files();
  const key = dotnetPaths(all, suffix)[0];
  expect(key, `${suffix} not emitted — emitted keys: ${[...all.keys()].join(", ")}`).toBeDefined();
  return all.get(key as string) as string;
}

describe("a value object declared in another context is DECLARED where it is used", () => {
  it("react: the consuming aggregate's api module declares CostSchema", async () => {
    const payment = await emitted("web_react/src/api/payment.ts");
    expect(payment).toContain("paid: CostSchema");
    expect(payment).toMatch(/export const CostSchema = z\.object\(/);
  });

  it("vue: the consuming aggregate's api module declares CostSchema", async () => {
    const payment = await emitted("web_vue/src/api/payment.ts");
    expect(payment).toContain("paid: CostSchema");
    expect(payment).toMatch(/export const CostSchema = z\.object\(/);
  });

  it("svelte: the consuming aggregate's api module declares CostSchema", async () => {
    const payment = await emitted("web_svelte/src/lib/api/payment.ts");
    expect(payment).toContain("paid: CostSchema");
    expect(payment).toMatch(/export const CostSchema = z\.object\(/);
  });

  it("angular: the consuming aggregate's api module declares CostResponse", async () => {
    const payment = await emitted("web_ng/src/api/payment.ts");
    expect(payment).toContain("paid: CostResponse");
    expect(payment).toMatch(/export interface CostResponse \{/);
  });

  it("react: the scaffolded create form renders the VO's fields, not one text input", async () => {
    // The `undefined` branch of the VO lookup is a DEGRADED fallback (one text
    // input for a whole object), not an error, so a miss is invisible until the
    // form is used.
    const newPage = await emitted("web_react/src/pages/payments/new.tsx");
    expect(newPage).toContain('name="paid.amount"');
    expect(newPage).toContain('name="paid.currency"');
    expect(newPage).toContain('defaultValues: { paid: { amount: 0, currency: "" } }');
  });

  it("an unreferenced sibling VO is NOT pulled into a file that never names it", async () => {
    // `Invoice` references `Cost` itself, so the pool cannot be proven inert
    // there — assert instead that the pool is a LOOKUP, not an emission list:
    // no aggregate module gains a schema for a type its wire shape never names.
    const invoice = await emitted("web_react/src/api/invoice.ts");
    expect(invoice).not.toContain("PaymentSchema");
  });
});

// The three backends that emit their value objects into ONE project-wide module
// still have to IMPORT that module from the consuming aggregate's file, and that
// import list was gated on the same context-local lookup — so "node/python/java
// are fine" held only for the module's CONTENT, not for reaching it.
describe("the backends with a shared value-object module import it where it is used", () => {
  it("node: the consuming aggregate's domain module imports the VO class", async () => {
    const payment = await emitted("api_node/beta/payment.ts");
    expect(payment).toContain("paid: Cost");
    expect(payment).toMatch(/import .*\bCost\b.* from "\.\/value-objects"/);
  });

  it("node: the consuming aggregate's route module declares the VO schema", async () => {
    const routes = await emitted("api_node/right-api/payment.routes.ts");
    expect(routes).toContain("CostSchema");
    expect(routes).toMatch(/const CostSchema = z\.object\(/);
  });
});

describe("the ambient decl index reaches into `subdomain > context`", () => {
  // The macro-emitted `update(<field>: <type>)` reference is unlinked (no
  // `$refNode`), so it falls back to the project-global ambient decl index; a
  // declaration the index does not reach collapses the param type to `string`.
  const irFor = async (source: string) => {
    const model = await parseValid(withPlurals(source));
    return enrichLoomModel(mergeLoomModels([lowerModel(model)]));
  };

  it("a cross-context VO keeps its type in a macro-emitted `update` param", async () => {
    const ir = await irFor(src);
    const beta = ir.systems[0].subdomains.flatMap((s) => s.contexts).find((c) => c.name === "Beta");
    const payment = beta?.aggregates.find((a) => a.name === "Payment");
    const update = payment?.operations.find((o) => o.name === "update");
    expect(update?.params[0].type).toEqual({ kind: "valueobject", name: "Cost", context: "Alpha" });
  });

  it("the consuming context carries the foreign value objects it reaches, by declaring context", async () => {
    const ir = await irFor(src);
    const contexts = ir.systems[0].subdomains.flatMap((s) => s.contexts);
    const beta = contexts.find((c) => c.name === "Beta");
    const alpha = contexts.find((c) => c.name === "Alpha");
    expect(beta?.valueObjects.map((v) => v.name)).toEqual([]);
    expect(beta?.foreignTypes?.map((f) => [f.context, f.valueObjects.map((v) => v.name)])).toEqual([
      ["Alpha", ["Cost"]],
    ]);
    // A context that names no foreign type carries none.
    expect(alpha?.foreignTypes).toBeUndefined();
  });

  it("a single-context model carries no foreign types", async () => {
    const ir = await irFor(sameContextSrc);
    const alpha = ir.systems[0].subdomains.flatMap((s) => s.contexts)[0];
    expect(alpha.foreignTypes).toBeUndefined();
  });
});
