// One name rule: a word that can be declared can be referred to, and a keyword
// names an operation as it names a field.

import { describe, expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const system = (platform: string, member: string, e2e = "") => `
language D { term Doc { plural: Docs } }
system S {
  subdomain D { context C has handlers {
    aggregate Doc has crud { title: string
      ${member}
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform} contexts: [C] dataSources: [st] serves: A port: 3000 }
  ${e2e}
}`;

/** Every error the CLI would report, through phase ⑦. */
const errors = async (src: string): Promise<string[]> =>
  (await validate(src)).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);

describe("one name rule", () => {
  it("`operation find()` and a `filter` field are both legal", async () => {
    expect(await errors(system("node", "filter: string\n operation find() { }"))).toEqual([]);
  });

  it("no `create` may take a contract verb", async () => {
    const found = await errors(system("node", "create all(title: string) { }"));
    expect(found.join("\n")).toContain("so a `create` cannot take it");
  });

  it("a frozen backend refuses a member named by a keyword or contract verb", async () => {
    for (const member of ["operation find() { }", "operation import() { }"]) {
      const found = await errors(system("dotnet", member));
      expect(found.join("\n"), member).toContain("deployable 'd' does not render");
    }
    expect(await errors(system("dotnet", "operation rename() { }"))).toEqual([]);
  });

  // `test e2e` rendering has no runtime to observe it in a unit tier: this is
  // the text of the request each call makes.
  it("e2e: a declared `history` / `all` operation wins; a bare `all()` stays the list read", async () => {
    const files = await generateSystemFiles(
      system(
        "node",
        "operation history() { }\n operation all() { }",
        `test e2e "t" against d {
          let c = api.docs.create({ title: "x" })
          api.docs.history(c)
          api.docs.all(c)
          let rows = api.docs.all()
          expect(rows.total).toBe(1)
        }`,
      ),
    );
    const spec = [...files].find(([path]) => path.startsWith("e2e/") && path.endsWith(".test.ts"));
    expect(spec?.[1]).toMatch(/__post\(`[^`]*\/history`/);
    expect(spec?.[1]).toMatch(/__post\(`[^`]*\/all`/);
    expect(spec?.[1]).toMatch(/__getQuery\(`[^`]*\/docs`/);
  });
});
