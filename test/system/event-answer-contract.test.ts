// A handler may answer an event (`type-positions.ts` admits one as a handler
// return), so the reference contract publishes its record.  The claim is that
// generation succeeds and every `$ref` of the contract resolves.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const system = (handler: string) => `
system A { subdomain S { context C has handlers {
  aggregate Order has crud { code: string }
  event Paid { order: Order id }
  event Voided { order: Order id }
  ${handler}
} }
api Api has routes(of: S) { route GET "/q" send C.Q }
storage pg { type: postgres } resource st { for: C, kind: state, use: pg }
deployable d { platform: node contexts: [C] dataSources: [st] serves: Api port: 4000 } }`;

async function contract(handler: string) {
  const files = await generateSystemFiles(system(handler));
  return JSON.parse(files.get("contracts/d.openapi.json")!);
}

describe("an event a handler answers", () => {
  it.each([
    "Paid",
    "Paid?",
    "Paid[]",
    "Paid paged",
    "Paid or Voided",
  ])("is published for '%s'", async (answer) => {
    const doc = await contract(`query Q { }  queryHandler Q(q: Q): ${answer} extern;`);
    const schemas = doc.components.schemas;
    const refs = [...JSON.stringify(doc).matchAll(/#\/components\/schemas\/([A-Za-z0-9_]+)/g)];
    expect(refs.map((m) => m[1]).filter((n) => !(n! in schemas))).toEqual([]);
    expect(Object.keys(schemas).join(" ")).toMatch(/Paid/);
  });

  it("takes no component name when nothing answers it", async () => {
    const doc = await contract("query Q { }  queryHandler Q(q: Q): string extern;");
    expect(Object.keys(doc.components.schemas)).not.toContain("PaidResponse");
  });
});
