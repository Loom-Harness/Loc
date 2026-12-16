import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";

/** IR-validation diagnostic codes for a parsed-clean `source` (validation here
 *  is the Langium-level pass; IR validation is a separate, later pass). */
async function irCodes(source: string): Promise<string[]> {
  const { model, errors } = await parseString(source);
  if (errors.length) throw new Error(`unexpected parse/validation errors:\n${errors.join("\n")}`);
  return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code ?? "");
}

describe("store/elixir — validator (IR level)", () => {
  const wrapElixir = (body: string) => `
system Demo {
  subdomain S { context C with scaffoldHandlers { aggregate Order with crudish { customerId: string } repository Orders for Order { } } }
  api A with scaffoldApi(of: S)
  ui Web {
    api C: A
    ${body}
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable app {
    platform: elixir
    design: coreComponents
    contexts: [C]
    dataSources: [st]
    serves: A
    ui: Web { C: app }
    port: 4000
  }
}`;

  // SPA twin — same body on a react deployable that targets a separate backend.
  const wrapReact = (body: string) => `
system Demo {
  subdomain S { context C with scaffoldHandlers { aggregate Order with crudish { customerId: string } repository Orders for Order { } } }
  api A with scaffoldApi(of: S)
  ui Web {
    api C: A
    ${body}
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api {
    platform: node
    contexts: [C]
    dataSources: [st]
    serves: A
    port: 3000
  }
  deployable web {
    platform: web
    design: mantine
    targets: api
    ui: Web { C: api }
    port: 3001
  }
}`;

  it("(a) a memory store on a phoenixLiveView mount is CLEAN — no loom.store-*-unsupported", async () => {
    const codes = await irCodes(
      wrapElixir(`
      store Cart { state { count: int = 0 } action bump() { count += 1 } }
      page P { route: "/p" body: Heading { Cart.count, level: 1 } }`),
    );
    expect(codes).not.toContain("loom.store-on-liveview-unsupported");
    expect(codes).not.toContain("loom.store-cross-store-on-liveview-invalid");
  });

  it("(b) a store action calling a DIFFERENT store's action on LiveView fires loom.store-cross-store-on-liveview-invalid", async () => {
    const codes = await irCodes(
      wrapElixir(`
      store B { state { y: int = 0 } action g() { D.h() } }
      store D { state { z: int = 0 } action h() { z := 1 } }
      page P { route: "/p" body: Heading { B.y, level: 1 } }`),
    );
    expect(codes).toContain("loom.store-cross-store-on-liveview-invalid");
  });

  it("(c) same-store action→action composition on LiveView is CLEAN", async () => {
    const codes = await irCodes(
      wrapElixir(`
      store B { state { y: int = 0 } action g() { reset() } action reset() { y := 0 } }
      page P { route: "/p" body: Heading { B.y, level: 1 } }`),
    );
    expect(codes).not.toContain("loom.store-cross-store-on-liveview-invalid");
  });

  it("(d) the SAME cross-store ddd on a react (SPA) mount is CLEAN — the gate is phoenixLiveView-scoped", async () => {
    const codes = await irCodes(
      wrapReact(`
      store B { state { y: int = 0 } action g() { D.h() } }
      store D { state { z: int = 0 } action h() { z := 1 } }
      page P { route: "/p" body: Heading { B.y, level: 1 } }`),
    );
    expect(codes).not.toContain("loom.store-cross-store-on-liveview-invalid");
  });
});
