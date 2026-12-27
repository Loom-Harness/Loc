// storage declarations + per-module storage map on
// backend deployables.
//
//   storage primarySql  { type: postgres }
//   storage hotCache    { type: redis    }
//   storage events      { type: kafka }
//
//   deployable salesApi {
//     platform: node
//     contexts: [C] {
//       primary: primarySql
//       cache:   hotCache
//       events:  events
//     }
//     serves: SalesApi
//     port: 3000
//   }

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

describe.skip("storage declarations + module-storage map (legacy — superseded by D-STORAGE-SPLIT)", () => {
  describe("storage declaration", () => {
    it("accepts a postgres storage", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          storage mainDb { type: postgres }
          deployable api {
            platform: node
            contexts: [Orders]
            serves: SalesApi
            port: 3000
          }
        }
      `),
      );
      expect(errors).toEqual([]);
    });

    it("accepts each registered relational / cache / event type", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          storage pg     { type: postgres }
          storage my     { type: mysql }
          storage lite   { type: sqlite }
          storage mem    { type: inMemory }
          storage cache  { type: redis }
          storage events { type: kafka }
          deployable api {
            platform: node
            contexts: [Orders]
            serves: SalesApi
            port: 3000
          }
        }
      `),
      );
      // Every name is a registered sourceType; structure-only check.
      expect(errors.filter((e) => /storage|type/.test(e))).toEqual([]);
    });

    it("flags duplicate storage names", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          storage db { type: postgres }
          storage db { type: postgres }
          deployable api {
            platform: node
            contexts: [Orders]
            serves: SalesApi
            port: 3000
          }
        }
      `),
      );
      expect(errors.some((e) => /Duplicate storage 'db'/.test(e))).toBe(true);
    });
  });

  describe("module-storage map on backend deployable", () => {
    it("accepts a primary binding", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          storage pg { type: postgres }
          deployable api {
            platform: node
            contexts: [Orders]
            serves: SalesApi
            port: 3000
          }
        }
      `),
      );
      expect(errors).toEqual([]);
    });

    it("accepts a multi-role binding (primary + cache + events)", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          storage pg     { type: postgres   }
          storage cache  { type: redis      }
          storage events { type: kafka      }
          deployable api {
            platform: node
            contexts: [Orders]
            serves: SalesApi
            port: 3000
          }
        }
      `),
      );
      expect(errors).toEqual([]);
    });

    it("flags missing primary in a non-empty module brace block", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          storage cache { type: redis }
          deployable api {
            platform: node
            contexts: [Orders]
            serves: SalesApi
            port: 3000
          }
        }
      `),
      );
      expect(errors.some((e) => /must include a 'primary: <storage>' binding/.test(e))).toBe(true);
    });

    it("flags duplicate role within one module block", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          storage db1 { type: postgres }
          storage db2 { type: postgres }
          deployable api {
            platform: node
            contexts: [Orders]
            serves: SalesApi
            port: 3000
          }
        }
      `),
      );
      expect(errors.some((e) => /binds role 'primary' more than once/.test(e))).toBe(true);
    });

    it("flags storage ref that doesn't resolve", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          deployable api {
            platform: node
            contexts: [Orders]
            serves: SalesApi
            port: 3000
          }
        }
      `),
      );
      expect(errors.some((e) => /references undeclared storage 'noSuchStorage'/.test(e))).toBe(
        true,
      );
    });

    it("flags brace-block on a frontend deployable", async () => {
      const { errors } = await parse(
        bindUiApis(`
        system S {
          ${SALES_DOMAIN}
          storage pg { type: postgres }
          ui WebApp { page X { route: "/x" body: Heading { "hi" } } }
          deployable api {
            platform: node
            contexts: [Orders]
            serves: SalesApi
            port: 3000
          }
          deployable webApp {
            platform: web
            design: mantine
            contexts: [Orders]
            targets: api
            ui: WebApp
            port: 3001
          }
        }
      `),
      );
      expect(
        errors.some((e) => /storage block is only valid on a backend deployable/.test(e)),
      ).toBe(true);
    });

    it("multi-module deployable with separate storage allocations", async () => {
      const { errors } = await parse(`
        system S {
          subdomain Sales { context SalesOps has handlers { } }
          subdomain Marketing { context MktgOps has handlers { } }
          api SalesApi has routes(of: Sales)
          api MktgApi has routes(of: Marketing)
          storage salesPg  { type: postgres }
          storage mktgPg   { type: postgres }
          storage shared   { type: postgres }
          resource salesState { for: SalesOps, kind: state, use: salesPg }
          resource mktgState  { for: MktgOps,  kind: state, use: mktgPg }
          resource salesBi    { for: SalesOps, kind: state, use: shared }
          resource mktgBi     { for: MktgOps,  kind: state, use: shared }
          deployable api {
            platform: node
            contexts: [SalesOps, MktgOps]
            dataSources: [salesState, mktgState, salesBi, mktgBi]
            serves: [SalesApi, MktgApi]
            port: 3000
          }
        }
      `);
      expect(errors).toEqual([]);
    });

    it("backward compat: bare-list `contexts: [C], Marketing` still works", async () => {
      const { errors } = await parse(`
        system S {
          subdomain Sales { context C has handlers { } }
          subdomain Marketing { context C has handlers { } }
          deployable api {
            platform: node
            contexts: [Sales, Marketing]
            port: 3000
            serves: none
}
        }
      `);
      expect(errors).toEqual([]);
    });
  });
});
