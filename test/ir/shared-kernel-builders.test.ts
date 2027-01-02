// A record at the root of an imported file is built in a body as one of the same file is:
// the two projects lower to the same model.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerProject } from "../../src/ir/lower/lower.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { loadProject } from "../../src/language/project-loader.js";
import { diagText } from "../_helpers/diagnostics.js";

const SHARED = `valueObject Repaired { ok: bool }
error Rejected { why: string }
`;
const ONE_FILE = `valueObject Repaired { ok: bool }
error Rejected { why: string }
system Garage {
  subdomain Core {
    context Shop has handlers {
      aggregate Car {
        wheels: int
        last: Repaired?
        operation repair(): Repaired { return Repaired { ok: true } }
        operation note() { last := Repaired { ok: wheels > 3 } }
        operation go(n: int): int or Rejected { if n > 3 { fail Rejected { why: "x" } }  return 1 }
        operation check(n: int) {
          let r = n > 3 ? 1 : 2
          wheels := r
        }
      }
    }
  }
}
language Domain { term Car { plural: Cars } }
`;

/** The errors of the project, and its one context without source positions. */
async function load(files: Record<string, string>): Promise<{ errors: string[]; shop: unknown }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-kernel-"));
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    const services = createDddServices(NodeFileSystem);
    const { all } = await loadProject(URI.file(path.join(dir, "main.ddd")), services.shared);
    const errors = all.flatMap((d) =>
      (d.diagnostics ?? []).filter((x) => x.severity === 1).map(diagText),
    );
    const loom = enrichLoomModel(lowerProject(all.map((d) => d.parseResult.value as Model)));
    const shop = loom.systems[0]?.subdomains[0]?.contexts[0];
    const bare = JSON.stringify(shop, (k, v) => (k === "origin" ? undefined : v));
    return { errors, shop: JSON.parse(bare) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("a root-level record of an imported file", () => {
  it("is built in a body, a `fail` and a scaffolded handler as in one file", async () => {
    const one = await load({ "main.ddd": ONE_FILE });
    const two = await load({
      "main.ddd": `import "./shared.ddd"\n${ONE_FILE.slice(SHARED.length)}`,
      "shared.ddd": SHARED,
    });
    expect(one.errors).toEqual([]);
    expect(two.errors).toEqual([]);
    expect(two.shop).toEqual(one.shop);
  });

  // `Repaired(ok: true)` would come out as a class called without `new`.
  it("is refused when it is called like a function, as in one file", async () => {
    const called = ONE_FILE.replace("return Repaired { ok: true }", "return Repaired(ok: true)");
    const one = await load({ "main.ddd": called });
    const two = await load({
      "main.ddd": `import "./shared.ddd"\n${called.slice(SHARED.length)}`,
      "shared.ddd": SHARED,
    });
    expect(one.errors).toHaveLength(1);
    expect(one.errors[0]).toContain("'Repaired' is not callable");
    expect(two.errors).toEqual(one.errors);
  });
});
