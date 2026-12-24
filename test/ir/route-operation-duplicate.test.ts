import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

// The served OpenAPI document names a routed operation by the handler its route
// reaches, so a deployable refuses a second route onto one handler.

const CODE = "loom.route-operation-duplicate";

const sys = (routes: string) => `
system S {
  subdomain M { context C has handlers {
    aggregate Foo has crud { name: string  operation settle() { name := "x" } }
  } }
  api A has routes(of: M) {
    ${routes}
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`;

async function errors(routes: string): Promise<string[]> {
  const report = await validate(sys(routes));
  return report.diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

describe("two routes onto one handler", () => {
  it("is refused when a written route repeats the handler a spliced route reaches", async () => {
    expect(await errors(`route POST "/settle/{id}" send C.SettleFooCommand`)).toEqual([CODE]);
  });

  it("is not reported for a route written where the splice already puts it", async () => {
    expect(await errors(`route POST "/foo/{id}/settle" send C.SettleFooCommand`)).not.toContain(
      CODE,
    );
  });
});
