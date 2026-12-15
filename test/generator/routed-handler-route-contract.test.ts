// The routed-handler route contract, uniform across the five backends: a routed
// `queryHandler` (hand-written `route GET … -> Ctx.Handler`, or the
// `scaffoldGet` + `scaffoldGetApi` pair) answers
//   - a `T?` entity miss as the find-absence 404, never a `toWire(null)` crash
//     or an empty-bodied 200;
//   - a `money` query param through the RS-42 grammar guard on .NET;
//   - a query param named like the action's own locals without redeclaring them.
// Plus two leftovers of the same pass: a python handler's repository local goes
// through the identifier escaper, and a java criterion run logs `find_executed`.
import { describe, expect, it } from "vitest";
import { dotnetFile, dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const PLATFORMS = ["node", "python", "dotnet", "java", "elixir"] as const;
type Platform = (typeof PLATFORMS)[number];

const src = (platform: Platform, repo = "Orders") => `
system S {
  subdomain Sales {
    context Orders with scaffoldHandlers {
      aggregate Order with crudish { code: string  total: money }
      repository ${repo} for Order
      criterion ByCode(code: string) of Order = this.code == code
      criterion Uni(result: string, problem: string) of Order = this.code == result
      criterion Big(min: money) of Order = this.total > min
      queryHandler OrderByCode(c: string): Order? {
        let x = ${repo}.find(ByCode(c))
        return x
      }
      queryHandler OrderByUni(result: string, problem: string): Order? {
        let x = ${repo}.find(Uni(result, problem))
        return x
      }
      queryHandler OrderBig(min: money): Order? {
        let x = ${repo}.find(Big(min))
        return x
      }
    }
  }
  api A with scaffoldApi(of: Sales) {
    route GET "/orders/by_code" -> Orders.OrderByCode
    route GET "/orders/uni" -> Orders.OrderByUni
    route GET "/orders/big" -> Orders.OrderBig
  }
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Orders], dataSources: [s], serves: A, port: 5001 }
}
`;

async function file(platform: Platform, suffix: string, repo?: string): Promise<string> {
  const files = await generateSystemFiles(src(platform, repo));
  const key = dotnetPaths(files, suffix)[0];
  expect(key, `${suffix} not emitted for ${platform}`).toBeDefined();
  return files.get(key!)!;
}

describe("a routed `T?` entity return answers its miss as the find-absence 404", () => {
  it("node: refuses null before projecting it", async () => {
    const routes = await file("node", "/a/routes.ts");
    expect(routes).toContain("const __found = x;");
    expect(routes).toContain('if (__found == null) throw new AggregateNotFoundError("not_found");');
    expect(routes).toContain("orders.toWire(__found)");
    expect(routes).not.toContain("orders.toWire(x)");
  });

  it("java: the action throws AggregateNotFoundException and imports it", async () => {
    const controller = await file("java", "/ARoutesController.java");
    expect(controller).toContain(
      'if (result == null) throw new AggregateNotFoundException("not_found");',
    );
    expect(controller).toContain("import com.loom.d.kernel.AggregateNotFoundException;");
  });

  it("a non-optional entity return carries no absence branch", async () => {
    const files = await generateSystemFiles(`
system S {
  subdomain Sales {
    context Orders with scaffoldHandlers, scaffoldGet(of: ByCode) {
      aggregate Order with crudish { code: string  total: int }
      repository Orders for Order
      criterion ByCode(code: string) of Order = this.code == code
    }
  }
  api A with scaffoldApi(of: Sales), scaffoldGetApi(of: ByCode)
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d { platform: node, contexts: [Orders], dataSources: [s], serves: A, port: 5001 }
}
`);
    const routes = dotnetFile(files, "/a/routes.ts")!;
    expect(routes).not.toContain("__found");
  });
});
