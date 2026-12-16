import { NodeFileSystem } from "langium/node";
import { parseHelper } from "langium/test";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";

// `api X from S` is not part of the language: a whole-subdomain api is
// `api X with scaffoldApi(of: S)` with `scaffoldHandlers` on S's contexts.  The
// keyword still parses, so the refusal names the rewrite.

async function codes(source: string): Promise<{ code: string; message: string }[]> {
  const services = createDddServices(NodeFileSystem);
  const doc = await parseHelper(services.Ddd)(source, { validation: true });
  return (doc.diagnostics ?? [])
    .filter((d) => d.severity === 1)
    .map((d) => ({ code: String(d.code ?? ""), message: d.message }));
}

const sys = (context: string, api: string) => `
system S {
  subdomain Sales {
    ${context} {
      aggregate Order { code: string }
      repository Orders for Order
    }
  }
  ${api}
}`;

describe("loom.api-from-removed", () => {
  it("refuses `from` and names the rewrite", async () => {
    const errors = await codes(sys("context Ordering", "api SalesApi from Sales"));
    expect(errors.map((e) => e.code)).toEqual(["loom.api-from-removed"]);
    expect(errors[0]!.message).toContain("api SalesApi with scaffoldApi(of: Sales)");
    expect(errors[0]!.message).toContain("with scaffoldHandlers");
  });

  it("accepts the scaffold spelling", async () => {
    expect(
      await codes(
        sys("context Ordering with scaffoldHandlers", "api SalesApi with scaffoldApi(of: Sales)"),
      ),
    ).toEqual([]);
  });
});
