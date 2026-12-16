import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

// Angular and Feliz seed constant/enum `= default`s into their forms (create +
// operation), at parity with React/Svelte, rather than the type-zero.
// this-relative defaults fall back on both.

const SRC = (frontend: string, port: number) => `
system S { subdomain M { context C with scaffoldHandlers {
  aggregate Order with crudish { customerId: string status: string = "draft" active: bool = true
    operation cancel(reason: string = "customer request") { status := reason } }
  repository Orders for Order { } } }
  api Api with scaffoldApi(of: M)
  ui Web with scaffold(aggregates: [Order]) { ${frontend === "feliz" ? "" : `framework: ${frontend} `}api C: Api
    page NewOrder { route: "/orders/create" body: CreateForm { of: Order } } }
  storage loomDb { type: postgres }
  resource cState { for: C, kind: state, use: loomDb }
  deployable api { platform: node, contexts: [C], dataSources: [cState], serves: Api, port: ${port} }
  deployable web { platform: ${frontend === "feliz" ? "feliz" : "web"}${designClauseFor(frontend)}, targets: api, ui: Web { C: api }, port: ${port + 1} } }`;

describe("Angular default-seed parity", () => {
  it("seeds constant field + op-param defaults into FormControls", async () => {
    const files = await generateSystemFiles(SRC("angular", 3100));
    const all = [...files.entries()]
      .filter(([k]) => /web.*\.ts$/.test(k))
      .map(([, v]) => v)
      .join("\n");
    // Create form: constant field defaults seed the control init (not type-zero).
    expect(all).toMatch(/status:\s*new FormControl\("draft"/);
    expect(all).toMatch(/active:\s*new FormControl\(true/);
    // Op form: param default seeds the control.
    expect(all).toMatch(/reason:\s*new FormControl\("customer request"/);
  });
});
