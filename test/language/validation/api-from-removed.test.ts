import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { diagText } from "../../_helpers/diagnostics.js";
import { parseHelper } from "../../_helpers/versioned.js";

// `api X from S` is not part of the language: a whole-subdomain api is
// `api X has routes(of: S)` with `handlers` on S's contexts.  The
// refusal lands on `from` and names the rewrite.

async function codes(source: string): Promise<{ code: string; message: string }[]> {
  const services = createDddServices(NodeFileSystem);
  const doc = await parseHelper(services.Ddd)(source, { validation: true });
  return (doc.diagnostics ?? [])
    .filter((d) => d.severity === 1)
    .map((d) => ({ code: String(d.code ?? ""), message: diagText(d) }));
}

const sys = (context: string, api: string) => `
system S {
  subdomain Sales {
    ${context} {
      aggregate Order { code: string }
    }
  }
  ${api}
}`;

describe("loom.api-from-removed", () => {
  it("refuses `from` and names the rewrite", async () => {
    const errors = await codes(sys("context Ordering", "api SalesApi from Sales"));
    expect(errors.map((e) => e.code)).toEqual(["loom.api-from-removed"]);
    expect(errors[0]!.message).toContain("api SalesApi has routes(of: Sales)");
    expect(errors[0]!.message).toContain("has handlers");
  });

  it("accepts the scaffold spelling", async () => {
    expect(
      await codes(sys("context Ordering has handlers", "api SalesApi has routes(of: Sales)")),
    ).toEqual([]);
  });
});
