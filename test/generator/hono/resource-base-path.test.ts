import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// The call path is APPENDED to the base URL's own path (docs/resources.md).
// The emitted client is run here against a recording `fetch`: the claim is the
// URL it requests, which no compile tier observes.

const src = `
  system S {
    subdomain M {
      context C has handlers {
        aggregate Note is optimisticallyConcurrent, has crud { title: string }
        workflow Look { create(q: string) { let r = crm.get("/x") } }
      }
    }
    storage db { type: postgres }
    storage crmStore { type: restApi, config: { baseUrl: "http://h/v1/" } }
    resource st { for: C, kind: state, use: db }
    resource crm { for: C, kind: api, use: crmStore }
    api A has routes(of: M)
    deployable api { platform: node, contexts: [C], dataSources: [st, crm], serves: A, port: 3000 }
  }
`;

describe("a restApi resource whose baseUrl carries a path", () => {
  it("keeps that path in front of the call path", async () => {
    const files = await generateSystemFiles(src);
    const [, module] = [...files].find(([p]) => /resources\/rest-?[aA]pi\.ts$/.test(p))!;
    const js = ts.transpileModule(module, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const requested: string[] = [];
    const fetchStub = async (url: URL) => {
      requested.push(String(url));
      return { ok: true, json: async () => ({}) };
    };
    const exports: Record<string, (path: string, body?: unknown) => Promise<unknown>> = {};
    // The port kit's `upstreamCall`, which the client runs each call through.
    const require = () => ({
      upstreamCall: (_port: string, _op: string, run: () => Promise<unknown>) => run(),
    });
    new Function("exports", "fetch", "process", "require", js)(
      exports,
      fetchStub,
      { env: {} },
      require,
    );
    await exports.crm$get!("/x");
    await exports.crm$get!("x?a=1");
    await exports.crm$post!("/y", {});
    expect(requested).toEqual(["http://h/v1/x", "http://h/v1/x?a=1", "http://h/v1/y"]);
  });
});
