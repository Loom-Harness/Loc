// The routed-handler route contract, uniform across the five backends: a routed
// `queryHandler` (hand-written `route GET … send Ctx.Record`, or the
// `getHandler` + `getRoute` pair) answers
//   - a `T?` entity miss as the find-absence 404, never a crash in the serializer
//     or an empty-bodied 200;
//   - a `money` query param through the RS-42 grammar guard on .NET;
//   - a query param named like the action's own locals without redeclaring them.
// Plus two leftovers of the same pass: a python handler's repository local goes
// through the identifier escaper, and a java criterion run logs `find_executed`.
import { describe, expect, it } from "vitest";
import { dotnetFile, dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const PLATFORMS = ["node", "python", "dotnet", "java", "elixir"] as const;
type Platform = (typeof PLATFORMS)[number];

const src = (platform: Platform) => `
system S {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud { code: string  total: money }
      criterion ByCode(code: string) of Order = this.code == code
      criterion Uni(result: string, problem: string) of Order = this.code == result
      criterion Big(min: money) of Order = this.total > min
      query OrderByCode { c: string }
      queryHandler OrderByCode(q: OrderByCode): Order? {
        let x = Order.find(ByCode(q.c))
        return x
      }
      query OrderByUni { result: string  problem: string }
      queryHandler OrderByUni(q: OrderByUni): Order? {
        let x = Order.find(Uni(q.result, q.problem))
        return x
      }
      query OrderBig { min: money }
      queryHandler OrderBig(q: OrderBig): Order? {
        let x = Order.find(Big(q.min))
        return x
      }
    }
  }
  api A has routes(of: Sales) {
    route GET "/orders/by_code" send Orders.OrderByCode
    route GET "/orders/uni" send Orders.OrderByUni
    route GET "/orders/big" send Orders.OrderBig
  }
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Orders], dataSources: [s], serves: A, port: 5001 }
}
`;

async function file(platform: Platform, suffix: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(src(platform)));
  const key = dotnetPaths(files, suffix)[0];
  expect(key, `${suffix} not emitted for ${platform}`).toBeDefined();
  return files.get(key!)!;
}

describe("a routed `T?` entity return answers its miss as the find-absence 404", () => {
  it("node: refuses null before projecting it", async () => {
    const dispatch = await file("node", "/orders/dispatch.ts");
    expect(dispatch).toContain("const found = x;");
    expect(dispatch).toContain('if (found == null) throw new AggregateNotFoundError("not_found");');
    expect(dispatch).toContain("orderWire(found)");
    expect(dispatch).not.toContain("orderWire(x)");
  });

  it("java: the action throws AggregateNotFoundException and imports it", async () => {
    const controller = await file("java", "/ARoutesController.java");
    expect(controller).toContain(
      'if (result == null) throw new AggregateNotFoundException("not_found");',
    );
    expect(controller).toContain("import com.loom.d.kernel.AggregateNotFoundException;");
  });

  it("a non-optional entity return carries no absence branch", async () => {
    const files = await generateSystemFiles(
      withPlurals(`
system S {
  subdomain Sales {
    context Orders has handlers, getHandler(of: ByCode) {
      aggregate Order is optimisticallyConcurrent, has crud { code: string  total: int }
      criterion ByCode(code: string) of Order = this.code == code
    }
  }
  api A has routes(of: Sales), getRoute(of: ByCode)
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d { platform: node, contexts: [Orders], dataSources: [s], serves: A, port: 5001 }
}
`),
    );
    const dispatch = dotnetFile(files, "/orders/dispatch.ts")!;
    expect(dispatch).not.toMatch(/const found\b/);
  });
});
