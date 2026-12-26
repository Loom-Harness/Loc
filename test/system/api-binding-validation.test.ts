// validator coverage for api declarations, a deployable's
// api bindings, and body-ref chains.
//
// Three categories of checks:
//   1. Api declaration: name uniqueness within system, source
//      module reference resolves.
//   2. Binding: a deployable binds exactly the apis its ui names.
//   3. Body ref: chain `<Api>.<aggregate>.<op>` rooted at an
//      api of the system must resolve to a real aggregate + op.

import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../src/language/ddd-module.js";
import { diagText } from "../_helpers/diagnostics.js";
import { parseHelper } from "../_helpers/versioned.js";

async function parse(source: string) {
  const services = createDddServices(NodeFileSystem);
  const helper = parseHelper(services.Ddd);
  const doc = await helper(source, { validation: true });
  const diags = doc.diagnostics ?? [];
  return {
    errors: diags.filter((d) => d.severity === 1).map(diagText),
    warnings: diags.filter((d) => d.severity === 2).map(diagText),
  };
}

describe("api binding validator", () => {
  describe("api declaration", () => {
    it("flags duplicate api names", async () => {
      const { errors } = await parse(`
        system S {
          subdomain Sales { context C has handlers { } }
          api Foo has routes(of: Sales)
          api Foo has routes(of: Sales)
          deployable api { platform: node, contexts: [C], port: 3000   serves: none
}
        }
      `);
      expect(errors.some((e) => /Duplicate api 'Foo'/.test(e))).toBe(true);
    });

    it("flags api referencing an undeclared subdomain", async () => {
      const { errors } = await parse(`
        system S {
          api Foo has routes(of: MissingSubdomain)
          deployable api { platform: node, port: 3000   serves: none
}
        }
      `);
      expect(errors.some((e) => /references unknown Subdomain 'MissingSubdomain'/.test(e))).toBe(
        true,
      );
    });

    it("accepts a valid api declaration", async () => {
      const { errors } = await parse(`
        system S {
          subdomain Sales { context Orders has handlers { aggregate Customer is optimisticallyConcurrent { name: string } } }
          api SalesApi has routes(of: Sales)
          deployable api { platform: node, contexts: [Orders], port: 3000   serves: none
}
        }
      `);
      expect(errors.filter((e) => /api/.test(e))).toEqual([]);
    });
  });

  describe("the api binding of a deployable", () => {
    const system = (page: string, ui: string) => `
        system S {
          subdomain Sales {
            context Orders has handlers {
              aggregate Customer has crud { name: string }
            }
          }
          api SalesApi has routes(of: Sales)
          api OtherApi has routes(of: Sales)
          ui WebApp { page X { route: "/x" ${page} } }
          storage pg { type: postgres }
          resource st { for: Orders, kind: state, use: pg }
          deployable api { platform: node, contexts: [Orders], dataSources: [st], port: 3000, serves: [SalesApi, OtherApi] }
          deployable web { platform: web design: shadcn, targets: api, ${ui}, port: 3001 }
        }
      `;
    const reads = 'body: QueryView { of: SalesApi.listCustomers(), data: r => Text { "x" } }';
    const bindingErrors = async (page: string, ui: string) =>
      (await parse(system(page, ui))).errors.filter((e) => /bind/.test(e));

    it("accepts each api the ui names, bound to the backend it is generated against", async () => {
      expect(await bindingErrors(reads, "ui: WebApp { SalesApi: api }")).toEqual([]);
      expect(await bindingErrors('body: Text { "x" }', "ui: WebApp")).toEqual([]);
    });

    it("names the whole clause to write when an api is unbound", async () => {
      for (const ui of ["ui: WebApp", "ui: WebApp { }"]) {
        const [error, ...more] = await bindingErrors(reads, ui);
        expect(error).toContain("Write `ui: WebApp { SalesApi: api }` on 'web'.");
        expect(more).toEqual([]);
      }
    });

    it("refuses an api the ui never names", async () => {
      const errors = await bindingErrors(reads, "ui: WebApp { SalesApi: api, OtherApi: api }");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("which ui 'WebApp' never names");
    });

    it("refuses the removed `api X: Y` member and names its replacement", async () => {
      const { errors } = await parse(
        system(reads, "ui: WebApp { SalesApi: api }").replace(
          "ui WebApp {",
          "ui WebApp { api Sales: SalesApi",
        ),
      );
      expect(errors.join("\n")).toContain("Delete `api Sales: SalesApi`, write `SalesApi.…`");
    });
  });

  describe("body ref chain `<Api>.<aggregate>.<op>`", () => {
    it("flags an unknown aggregate", async () => {
      const { errors } = await parse(`
        system S {
          subdomain Sales {
            context Orders has handlers {
              aggregate Customer is optimisticallyConcurrent { name: string }
            }
          }
          api SalesApi has routes(of: Sales)
          ui WebApp {
            page X { route: "/x" body: Text { SalesApi.NoSuchAggregate.all.isLoading } }
          }
          deployable api { platform: node, contexts: [Orders], port: 3000   serves: none
}
          deployable web { platform: web design: mantine, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
        }
      `);
      expect(
        errors.some((e) => /Aggregate 'NoSuchAggregate' not found in api 'SalesApi'/.test(e)),
      ).toBe(true);
    });

    it("flags an unknown operation on a real aggregate", async () => {
      const { errors } = await parse(`
        system S {
          subdomain Sales {
            context Orders has handlers {
              aggregate Customer is optimisticallyConcurrent { name: string }
            }
          }
          api SalesApi has routes(of: Sales)
          ui WebApp {
            page X { route: "/x" body: Text { SalesApi.Customer.allll.isLoading } }
          }
          deployable api { platform: node, contexts: [Orders], port: 3000   serves: none
}
          deployable web { platform: web design: mantine, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
        }
      `);
      expect(
        errors.some((e) => /Operation 'allll' is not declared on aggregate 'Customer'/.test(e)),
      ).toBe(true);
      // Suggestion lists the available ops.
      expect(errors.some((e) => /Available: all, byId\./.test(e))).toBe(true);
    });

    it("accepts standard CRUD operations: all, byId, create", async () => {
      const { errors } = await parse(`
        system S {
          subdomain Sales {
            context Orders has handlers {
              aggregate Customer is optimisticallyConcurrent { name: string }
            }
          }
          api SalesApi has routes(of: Sales)
          ui WebApp {
            page X {
              route: "/x"
              body: Stack {
                Text { SalesApi.Customer.all.isLoading },
                Text { SalesApi.Customer.byId("xx").isLoading },
                Button { "Create", onClick: e => { SalesApi.Customer.create.mutate({ name: "x" }) } }
              }
            }
          }
          deployable api { platform: node, contexts: [Orders], port: 3000   serves: none
}
          deployable web { platform: web design: mantine, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
        }
      `);
      expect(errors.filter((e) => /Operation .* is not declared/.test(e))).toEqual([]);
    });

    it("does NOT flag chains rooted at a name that is no api (those are different feature)", async () => {
      // `lodash.compact(items)` should not be validated as an api ref.
      const { errors } = await parse(`
        system S {
          subdomain Sales { context C has handlers { } }
          api SalesApi has routes(of: Sales)
          ui WebApp {
            page X {
              route: "/x"
              state { items: int = 0 }
              body: Button { "Foo", onClick: e => { lodash.compact.foo(items) } }
            }
          }
          deployable api { platform: node, contexts: [C], port: 3000   serves: none
}
          deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
        }
      `);
      // No api-binding error for the lodash chain.
      expect(errors.filter((e) => /Aggregate 'compact'/.test(e))).toEqual([]);
      expect(errors.filter((e) => /Operation 'foo' is not declared/.test(e))).toEqual([]);
    });
  });
});
