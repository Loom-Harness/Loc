// `migrations/runtime-grants.json`: which rights the app's own database role loses, table
// by table.  What the database then refuses is test/e2e/runtime-role.test.ts.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const system = (first: string, second: string) => `
system Two {
  subdomain DA { context A has handlers { ${first} } }
  subdomain DB { context B has handlers { ${second} } }
  api XA has routes(of: DA)
  api XB has routes(of: DB)
  storage pg { type: postgres }
  resource sa { for: A, kind: state, use: pg }
  resource sb { for: B, kind: state, use: pg }
  deployable a { platform: node contexts: [A] dataSources: [sa] serves: XA port: 4000 }
  deployable b { platform: node contexts: [B] dataSources: [sb] serves: XB port: 4001 }
}
language Domain { term Entry { plural: Entries } }`;

const OPEN = "aggregate Entry is optimisticallyConcurrent has crud { text: string }";
const CLOSED =
  "aggregate Entry is appendOnly { text: string  create(text: string) { text := text } }";

const revoked = async (source: string, deployable: string): Promise<unknown> => {
  const files = await generateSystemFiles(source);
  return JSON.parse(files.get(`${deployable}/migrations/runtime-grants.json`)!).revoke;
};

describe("the rights an app's role loses", () => {
  it.each([
    ["first", system(CLOSED, OPEN), "a", "b"],
    ["second", system(OPEN, CLOSED), "b", "a"],
  ])("are its own tables', not a namesake's of another service: append-only in the %s", async (_, source, closed, open) => {
    expect(await revoked(source, closed)).toEqual([
      { schema: closed, table: "entries", revoke: ["UPDATE", "DELETE"] },
    ]);
    expect(await revoked(source, open)).toEqual([]);
  });

  it("leave an access record's two moving columns open, and nothing else of it", async () => {
    const source = readFileSync("test/fixtures/corpus/access-record.ddd", "utf8");
    expect(await revoked(source.replaceAll("__PLATFORM__", "node"), "d")).toEqual([
      {
        schema: "directory",
        table: "access_records",
        revoke: ["UPDATE", "DELETE"],
        columns: ["last_seen", "count"],
      },
    ]);
  });
});
