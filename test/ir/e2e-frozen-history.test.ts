// `loom.e2e-frozen-history-list`: a `test e2e` that uses a row's history is
// warned where its target is a frozen backend, which answers a list.

import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

const system = (platform: string, body: string): string => `
system S {
  subdomain D { context C has handlers {
    policy { read AuditEntry requires true }
    aggregate Product is changeAudited has crud { sku: string }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [C], dataSources: [st], serves: A, port: 4100 }
  test e2e "t" against d {
    let p = api.products.create({ sku: "W-1" })
    ${body}
  }
}
language Domain { term Product { plural: Products } }`;

const warnings = async (platform: string, body: string): Promise<string[]> => {
  const { diagnostics } = await validate(system(platform, body));
  expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return diagnostics
    .filter((d) => d.code === "loom.e2e-frozen-history-list")
    .map((d) => d.severity);
};

const READ = "expect(api.products.history(p).total).toBe(1)";

describe("a test that reads history against a frozen backend", () => {
  it.each(["dotnet", "java", "python"])("is warned on %s", async (platform) => {
    expect(await warnings(platform, READ)).toEqual(["warning"]);
  });

  it("is warned once, however often it reads", async () => {
    expect(await warnings("python", `${READ}\n    ${READ}`)).toEqual(["warning"]);
  });

  it("is not warned on node", async () => {
    expect(await warnings("node", READ)).toEqual([]);
  });

  it("is not warned where it only expects a refusal", async () => {
    const refused = "expect(api.products.history(p)).toThrow(403)";
    expect(await warnings("python", refused)).toEqual([]);
  });
});
