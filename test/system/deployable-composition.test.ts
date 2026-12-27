// deployable composition: backend `serves:` +
// frontend `ui: WebApp { <Api>: <backend> }` compose-block.
//
// Closes the explicit binding loop:
//   1. backend deployable says: "I serve SalesApi"   (`serves: SalesApi`)
//   2. a page names the api:                          `SalesApi.Customer.all.data`
//   3. the frontend deployable binds it to a backend:
//        `ui: WebApp { SalesApi: salesApi }`
//
// Validator catches every misalignment in the chain.

import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../src/language/ddd-module.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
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

const SALES_DOMAIN = `
  subdomain Sales {
    context Orders has handlers {
      aggregate Customer is optimisticallyConcurrent { name: string }
    }
  }
  api SalesApi has routes(of: Sales)
`;

describe("deployable composition (serves + ui-compose)", () => {
  describe("serves:", () => {
    it("backend can serve a declared api", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          deployable salesApi {
            platform: node
            contexts: [Orders]
            serves: SalesApi
            port: 3000
          }
        }
      `),
      );
      expect(errors.filter((e) => /serves|ui:/.test(e))).toEqual([]);
    });

    it("flags `serves:` on a frontend platform", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          ui WebApp { page X { route: "/x" body: Heading { "hi" } } }
          deployable api { platform: node, contexts: [Orders], port: 3000, serves: none }
          deployable webApp {
            platform: web
            design: mantine
            targets: api
            serves: SalesApi
            ui: WebApp
            port: 3001
          }
        }
      `),
      );
      expect(errors.some((e) => /'serves:' is only valid on a backend deployable/.test(e))).toBe(
        true,
      );
    });

    it("flags duplicate api in serves list", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          deployable salesApi {
            platform: node
            contexts: [Orders]
            serves: [SalesApi, SalesApi]
            port: 3000
          }
        }
      `),
      );
      expect(errors.some((e) => /lists api 'SalesApi' more than once/.test(e))).toBe(true);
    });
  });

  describe("ui: WebApp { <Api>: <backend> } compose-block", () => {
    /** A ui reading `names`, hosted by a `webApp` that says `ui`. */
    const bound = async (ui: string, names = ["SalesApi"], serves = "SalesApi") => {
      const reads = names.map((n) => `Text { ${n}.Customer.all.isLoading }`).join(", ");
      const { errors } = await parse(`
        system S {
          ${SALES_DOMAIN}
          subdomain Marketing { context Campaigns has handlers { aggregate Campaign { name: string } } }
          api MktgApi has routes(of: Marketing)
          ui WebApp { page X { route: "/x" body: Stack { ${reads || 'Text { "hi" }'} } } }
          deployable salesApi { platform: node contexts: [Orders] serves: ${serves} port: 3000 }
          deployable mktgApi { platform: node contexts: [Campaigns] serves: MktgApi port: 3001 }
          deployable webApp { platform: web design: mantine targets: salesApi ui: WebApp${ui} port: 3002 }
        }
      `);
      return errors.filter((e) => /bind|serves|resolve/.test(e)).join("\n");
    };

    it("binds an api to the serving backend the frontend targets", async () => {
      expect(await bound(" { SalesApi: salesApi }")).toBe("");
    });

    it("takes the bare form for a ui that names no api", async () => {
      expect(await bound("", [])).toBe("");
    });

    it("prints the clause to write when an api is unbound", async () => {
      expect(await bound("")).toContain("Write `ui: WebApp { SalesApi: salesApi }` on 'webApp'");
    });

    it("refuses a backend that does not serve the api", async () => {
      expect(await bound(" { SalesApi: salesApi }", ["SalesApi"], "none")).toContain(
        "'salesApi' does not 'serves: SalesApi'",
      );
    });

    it("refuses a backend the frontend is not generated against", async () => {
      expect(
        await bound(" { SalesApi: salesApi, MktgApi: mktgApi }", ["SalesApi", "MktgApi"]),
      ).toContain("mktgApi");
    });

    it("refuses a name that is no api, and an api bound twice", async () => {
      expect(await bound(" { SalesApi: salesApi, Misspelled: salesApi }")).toContain("Misspelled");
      expect(await bound(" { SalesApi: salesApi, SalesApi: salesApi }")).toMatch(
        /SalesApi.*more than once|twice/,
      );
    });
  });
});
