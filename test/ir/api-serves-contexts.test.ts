// `loom.serves-context-unhosted` and `loom.api-no-surface`: a deployable that
// `serves:` an api must host what the api serves, and an api must declare a
// surface at all.  Before these, a deployable serving `api AApi from A` while
// hosting only subdomain B's contexts compiled `0 error(s)` and served B's
// routes; a route to an unhosted context was dropped by the router builder;
// and `api Floating` (no `from`, no `with`, no `route`) only warned.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const sys = (deployables: string, apis = "api AApi from A") => `
system S {
  subdomain A {
    context Ca {
      aggregate Foo with crudish { name: string }
      repository Foos for Foo { }
      commandHandler Echo(text: string): string { return text }
    }
    context Ca2 { aggregate Baz with crudish { name: string } repository Bazs for Baz { } }
  }
  subdomain B { context Cb { aggregate Bar with crudish { name: string } repository Bars for Bar { } } }
  ${apis}
  storage pg { type: postgres }
  resource caState { for: Ca, kind: state, use: pg }
  resource ca2State { for: Ca2, kind: state, use: pg }
  resource cbState { for: Cb, kind: state, use: pg }
  ${deployables}
}`;

async function irDiags(src: string) {
  const { model, errors } = await parseString(src);
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.code === "loom.serves-context-unhosted",
  );
}

describe("loom.serves-context-unhosted", () => {
  it("refuses a deployable serving an api whose `from` subdomain it hosts none of", async () => {
    const hits = await irDiags(
      sys(`deployable be { platform: node, contexts: [Cb], dataSources: [cbState], serves: AApi, port: 3000 }
  deployable ab { platform: node, contexts: [Ca, Ca2], dataSources: [caState, ca2State], port: 3001 }`),
    );
    // The api's scaffolded surface routes every context of `A`, so the
    // deployable is also refused once per unhosted context (`Ca`, `Ca2`).
    expect(hits).toHaveLength(3);
    for (const h of hits) {
      expect(h.severity).toBe("error");
      expect(h.source).toBe("S/be");
    }
    expect(hits[0]!.message).toContain("derived from subdomain 'A'");
    expect(hits[0]!.message).toContain("'Ca', 'Ca2'");
    expect(hits.slice(1).map((h) => h.message.match(/target context '(\w+)'/)![1])).toEqual([
      "Ca",
      "Ca2",
    ]);
  });

  it("refuses an explicit route to a context the deployable does not host", async () => {
    const hits = await irDiags(
      sys(
        `deployable be { platform: node, contexts: [Cb], dataSources: [cbState], serves: RApi, port: 3000 }
  deployable ab { platform: node, contexts: [Ca, Ca2], dataSources: [caState, ca2State], port: 3001 }`,
        `api RApi { route POST "/echo/{text}" -> Ca.Echo }`,
      ),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]!.message).toContain("route 'POST /echo/{text}' targets context 'Ca'");
  });

  it("refuses hosting part of the subdomain: every deployable serving the api must host every context", async () => {
    const hits = await irDiags(
      sys(`deployable a1 { platform: node, contexts: [Ca], dataSources: [caState], serves: AApi, port: 3000 }
  deployable a2 { platform: node, contexts: [Ca2, Cb], dataSources: [ca2State, cbState], serves: AApi, port: 3001 }`),
    );
    expect(hits.map((h) => [h.source, h.message.match(/target context '(\w+)'/)![1]])).toEqual([
      ["S/a1", "Ca2"],
      ["S/a2", "Ca"],
    ]);
  });

  it("allows a route to a hosted context", async () => {
    expect(
      await irDiags(
        sys(
          `deployable ab { platform: node, contexts: [Ca, Ca2, Cb], dataSources: [caState, ca2State, cbState], serves: RApi, port: 3000 }`,
          `api RApi { route POST "/echo/{text}" -> Ca.Echo }`,
        ),
      ),
    ).toEqual([]);
  });
});

const scaffolded = (apis: string, contexts: string, ds: string) => `
system S {
  subdomain A {
    context Ca with scaffoldHandlers { aggregate Foo with crudish { name: string } repository Foos for Foo { } }
    context Ca2 with scaffoldHandlers { aggregate Baz with crudish { name: string } repository Bazs for Baz { } }
  }
  subdomain B { context Cb with scaffoldHandlers { aggregate Bar with crudish { name: string } repository Bars for Bar { } } }
  ${apis}
  storage pg { type: postgres }
  resource caState { for: Ca, kind: state, use: pg }
  resource cbState { for: Cb, kind: state, use: pg }
  deployable d { platform: node, contexts: [${contexts}], dataSources: [${ds}], serves: [${apis
    .match(/api (\w+)/g)!
    .map((a) => a.slice(4))
    .join(", ")}], port: 3000 }
}`;

describe("loom.serves-context-unhosted — one diagnostic per unhosted context", () => {
  it("names every route of a scaffolded api's unhosted context in one diagnostic", async () => {
    const hits = await irDiags(scaffolded("api AApi with scaffoldApi(of: A)", "Cb", "cbState"));
    // Ca and Ca2 are both unhosted: two diagnostics, not one per route.
    expect(hits.map((h) => h.message.match(/context '(\w+)'/)![1]).sort()).toEqual(["Ca", "Ca2"]);
    expect(hits[0]!.message).toContain("routes 'GET /");
    expect(hits[0]!.message).toContain("'DELETE /");
  });
});

describe("loom.serves-route-duplicate", () => {
  async function dupes(src: string) {
    const { model, errors } = await parseString(src);
    expect(errors).toEqual([]);
    return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.code === "loom.serves-route-duplicate",
    );
  }

  it("refuses two apis scaffolding the same subdomain on one deployable, once per pair", async () => {
    const hits = await dupes(
      scaffolded("api X with scaffoldApi(of: B)\n  api Y with scaffoldApi(of: B)", "Cb", "cbState"),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]!.message).toContain("from both api 'X' and api 'Y'");
    expect(hits[0]!.message).toContain("'POST /bars'");
    expect(hits[0]!.message).toContain("'DELETE /bars/{id}'");
  });

  it("refuses one api declaring a method and path twice, parameters compared by position", async () => {
    const hits = await dupes(
      sys(
        `deployable ab { platform: node, contexts: [Ca, Ca2, Cb], dataSources: [caState, ca2State, cbState], serves: RApi, port: 3000 }`,
        `api RApi {
    route POST "/echo/{text}" -> Ca.Echo
    route POST "/echo/{other}" -> Ca.Echo
  }`,
      ),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]!.message).toContain("Api 'RApi'");
    expect(hits[0]!.message).toContain("more than once");
  });

  it("NON-VACUITY: distinct apis, and one api split across deployables, are legal", async () => {
    expect(
      await dupes(
        scaffolded(
          "api X with scaffoldApi(of: A)\n  api Y with scaffoldApi(of: B)",
          "Ca, Cb",
          "caState, cbState",
        ),
      ),
    ).toEqual([]);
  });
});

describe("loom.api-no-surface", () => {
  const deployable =
    "deployable ab { platform: node, contexts: [Ca, Ca2, Cb], dataSources: [caState, ca2State, cbState], serves: AApi, port: 3000 }";

  it("refuses an api with no `from`, no `with` and no `route`", async () => {
    const { diagnostics } = await parseString(sys(deployable, "api AApi from A\n  api Floating"));
    const hits = diagnostics.filter((d) => d.code === "loom.api-no-surface");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.severity).toBe(1);
    expect(hits[0]!.message).toContain("api 'Floating' declares no surface");
    // One diagnostic at the cause: the IR-level unserved warning is not repeated.
    const { model } = await parseString(sys(deployable, "api AApi from A\n  api Floating"), {
      validate: false,
    });
    const ir = validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code);
    expect(ir).not.toContain("loom.api-unserved");
  });

  it("accepts each of the three surface sources", async () => {
    for (const api of [
      "api AApi from A",
      "api AApi with scaffoldApi(of: A)",
      'api AApi { route POST "/echo/{text}" -> Ca.Echo }',
    ]) {
      const { diagnostics } = await parseString(sys(deployable, api));
      expect(
        diagnostics.map((d) => d.code),
        api,
      ).not.toContain("loom.api-no-surface");
    }
  });
});
