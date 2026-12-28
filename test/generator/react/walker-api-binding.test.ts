// `api X has routes(of: Module)` declaration + walker auto-injection of React
// Query hooks per body reference of the form `<Api>.<aggregate>.<op>`.
//
// Architecture:
//   1. system-level: `api SalesApi has routes(of: Sales)` declares a contract.
//   2. body refs:    `SalesApi.listCustomers().data`, `CreateForm { SalesApi.createCustomer }`.
//   3. walker auto-emits at page top:
//        const customers = useCustomerList();
//        const create    = useCreateCustomer();
//      and rewrites the read to the local var name.
//
// A route that maps to an aggregate's read or write uses the hook of
// `web/src/api/<aggregate>.ts` (`use<Single>List`, `use<Single>ById`,
// `useCreate<Single>`, …); any other read uses its hook in `web/src/api/routes.ts`.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const buildAndGenerate = generateSystemFiles;

describe("api binding + walker hook injection", () => {
  it("a body ref through an api injects the list hook at page top", async () => {
    const files = await buildAndGenerate(`
      system S {
        subdomain Sales {
          context Orders has handlers {
            aggregate Customer is optimisticallyConcurrent { name: string }
          }
        }
        api SalesApi has routes(of: Sales)
        ui WebApp {
          page List {
            route: "/customers"
            body: Stack {
              Heading { "Customers" },
              Text { SalesApi.listCustomers().isLoading }
            }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const content = files.get("web/src/pages/list.tsx")!;
    expect(content).toBeDefined();
    // Hook import + page-top declaration deterministic.
    expect(content).toMatch(/import \{ useCustomerList \} from "\.\.\/api\/customer";/);
    expect(content).toMatch(/const customers = useCustomerList\(\);/);
    // Body ref rewritten to local var.
    expect(content).toMatch(/<p [^>]*>\{customers\.isLoading\}<\/p>/);
  });

  it("parameterized query: getCustomerById(id: slug) hoists with the arg at hook decl time", async () => {
    const files = await buildAndGenerate(`
      system S {
        subdomain Sales {
          context Orders has handlers {
            aggregate Customer is optimisticallyConcurrent { name: string }
          }
        }
        api SalesApi has routes(of: Sales)
        ui WebApp {
          page Detail(slug: string) {
            route: "/customers/:slug"
            body: Stack {
              Heading { "Customer" },
              Text { SalesApi.getCustomerById(id: slug).isLoading }
            }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const content = files.get("web/src/pages/detail.tsx")!;
    expect(content).toMatch(/import \{ useCustomerById \} from "\.\.\/api\/customer";/);
    // Hook arg passed through at decl time; the param is in scope from useParams above.
    expect(content).toMatch(/const customer = useCustomerById\(slug\);/);
    expect(content).toMatch(/<p [^>]*>\{customer\.isLoading\}<\/p>/);
    // The param consumed by the hook arg gets destructured in the shell.
    expect(content).toMatch(/const \{ slug = "" \} = useParams<\{ slug: string \}>\(\);/);
  });

  it("magic route id: getCustomerById(id: id) binds `id` from useParams even with no declared param", async () => {
    const files = await buildAndGenerate(`
      system S {
        subdomain Sales {
          context Orders has handlers {
            aggregate Customer is optimisticallyConcurrent { name: string }
          }
        }
        api SalesApi has routes(of: Sales)
        ui WebApp {
          page Detail(id: Customer id) {
            route: "/customers/:id"
            body: Stack {
              Heading { "Customer" },
              Text { SalesApi.getCustomerById(id: id).isLoading }
            }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const content = files.get("web/src/pages/detail.tsx")!;
    // The magic `id` binds from useParams.
    expect(content).not.toContain("unsupported expr: id");
    expect(content).toMatch(/const \{ id = "" \} = useParams<\{ id: string \}>\(\);/);
    expect(content).toMatch(/const customer = useCustomerById\(id\);/);
  });

  it("multiple references to same op de-dupe to one hook decl", async () => {
    const files = await buildAndGenerate(`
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
              Text { SalesApi.listCustomers().data.count },
              Text { SalesApi.listCustomers().isLoading },
              Text { SalesApi.listCustomers().error }
            }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const content = files.get("web/src/pages/x.tsx")!;
    // One request behind the three: the count needs every row, so its state is
    // that of the read that walks the pages.
    const decls = [...content.matchAll(/const (\w+) = use(Customer\w+)\(\);/g)];
    expect(decls.map((d) => d[2])).toEqual(["CustomerOptions"]);
    const read = decls[0]![1];
    for (const part of ["data", "isLoading", "error"]) expect(content).toContain(`${read}.${part}`);
  });

  it("multiple reads of the same aggregate share a single import line", async () => {
    const files = await buildAndGenerate(`
      system S {
        subdomain Sales {
          context Orders has handlers {
            aggregate Customer is optimisticallyConcurrent { name: string }
          }
        }
        api SalesApi has routes(of: Sales)
        ui WebApp {
          page X(id: Customer id) {
            route: "/x/:id"
            body: Stack {
              Text { SalesApi.listCustomers().isLoading },
              Text { SalesApi.getCustomerById(id: id).isLoading }
            }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const content = files.get("web/src/pages/x.tsx")!;
    // Both hooks on one import line.
    expect(content).toMatch(
      /import \{ useCustomerById, useCustomerList \} from "\.\.\/api\/customer";/,
    );
    // Both hooks declared.
    expect(content).toMatch(/const customers = useCustomerList\(\);/);
    expect(content).toMatch(/const customer = useCustomerById\(id\);/);
  });

  it("criterion read: listCustomerByWithEmail → useListCustomerByWithEmail with the criterion argument in place", async () => {
    const files = await buildAndGenerate(`
      system S {
        subdomain Sales {
          context Orders has handlers, pagedHandler(of: WithEmail) {
            aggregate Customer is optimisticallyConcurrent { name: string  email: string }
            criterion WithEmail(email: string) of Customer = this.email == email
          }
        }
        api SalesApi has routes(of: Sales), pagedRoute(of: WithEmail)
        ui WebApp {
          page Lookup(email: string) {
            route: "/lookup/:email"
            body: Text { SalesApi.listCustomerByWithEmail(email: email).isLoading }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const content = files.get("web/src/pages/lookup.tsx")!;
    expect(content).toMatch(/import \{ useListCustomerByWithEmail \} from "\.\.\/api\/routes";/);
    expect(content).toContain("const listCustomerByWithEmail = useListCustomerByWithEmail(email);");
    // The client sends the argument under the criterion's own parameter name.
    expect(files.get("web/src/api/routes.ts")!).toMatch(
      /export function useListCustomerByWithEmail\(email\?: [\s\S]*?\["email", email\]/,
    );
  });

  it("criterion read: a numeric literal for a money parameter is a query value", async () => {
    // Spelling tier: the literal's TYPE at the call site is what a compile of
    // the page would catch, and no compiled page reaches this arm.
    const files = await buildAndGenerate(`
      system S {
        subdomain Sales {
          context Orders has handlers, pagedHandler(of: Over) {
            aggregate Customer is optimisticallyConcurrent { name: string  spend: money }
            criterion Over(amount: money) of Customer = this.spend >= amount
          }
        }
        api SalesApi has routes(of: Sales), pagedRoute(of: Over)
        ui WebApp {
          page Big {
            route: "/big"
            body: Text { SalesApi.listCustomerByOver(amount: 100000).isLoading }
          }
        }
        storage loomDb { type: postgres }
        resource ordersState { for: Orders, kind: state, use: loomDb }
        deployable api { platform: node, contexts: [Orders], dataSources: [ordersState], serves: SalesApi, port: 3000 }
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp { SalesApi: api }, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const content = files.get("web/src/pages/big.tsx")!;
    expect(content).toContain('useListCustomerByOver(new Decimal("100000"))');
    expect(files.get("web/src/api/routes.ts")!).toMatch(
      /export function useListCustomerByOver\(amount\?: [^,)]*\bnumber\b/,
    );
  });

  it("UI without api parameters: existing behaviour unchanged (no hook injection)", async () => {
    const files = await buildAndGenerate(`
      system S {
        subdomain M { context C { } }
        ui WebApp {
          page X {
            route: "/x"
            body: Heading { "hi" }
          }
        }
        deployable api { platform: node, contexts: [C], port: 3000, serves: none
}
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
      }
    `);
    const content = files.get("web/src/pages/x.tsx")!;
    // No api hooks emitted — no api binding declared.
    expect(content).not.toMatch(/use\w+from "\.\.\/api\//);
    expect(content).not.toMatch(/const \w+ = use\w+\(\);/);
  });
});
