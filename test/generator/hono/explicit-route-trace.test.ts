// `--trace` on the routes an api declares: the request body's keys
// (`wire_in`) and the answer's keys (`wire_out`), as the aggregate routes
// log them.  String tier: trace-level lines are dev-stream output that no
// booted tier asserts (the obs legs run at info level).
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Ordering with scaffoldHandlers {
      aggregate Order with crudish {
        code: string
        operation rename(to: string) { code := to }
      }
      repository Orders for Order { }
    }
  }
  api ShopApi with scaffoldApi(of: Sales)
  storage primary { type: postgres }
  resource orderingState { for: Ordering, kind: state, use: primary }
  deployable d { platform: node contexts: [Ordering] dataSources: [orderingState] serves: ShopApi port: 3000 }
}`;

function routesOf(files: Map<string, string>): string {
  const key = [...files.keys()].find((k) => k.endsWith("http/shopApi-routes.ts"));
  expect(key, "the api routes file is not emitted").toBeDefined();
  return files.get(key!)!;
}

describe("--trace on an api's routes", () => {
  it("logs the body's keys after the parse and the answer's keys before it is sent", async () => {
    const routes = routesOf(await generateSystemFiles(SRC, { emitTrace: true }));
    expect(routes).toMatch(
      /const body = httpCtx\.req\.valid\("json"\);\n\s*httpCtx\.get\("log"\)\.trace\(\{ event: "wire_in", keys: Object\.keys\(body as Record<string, unknown>\) \}\);/,
    );
    // The create answers `{ id }` and the by-id read the row: both log their
    // keys from the value they send.
    const outs = routes.match(
      /const __wire = .*;\n\s*httpCtx\.get\("log"\)\.trace\(\{ event: "wire_out", keys: Object\.keys\(__wire as Record<string, unknown>\) \}\);\n\s*return httpCtx\.json\(__wire, \d+\);/g,
    );
    expect(outs?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it("logs neither without --trace", async () => {
    const routes = routesOf(await generateSystemFiles(SRC));
    expect(routes).not.toContain('event: "wire_in"');
    expect(routes).not.toContain('event: "wire_out"');
  });
});
