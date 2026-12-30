// One bare name, one declaration: a context type may not take the name of a
// type the model root declares, whatever the two kinds are, and a top-level
// function is declared once in the project.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import { loadProject } from "../../src/language/project-loader.js";
import { parseString } from "../_helpers/parse.js";

async function refusals(root: string, member: string, beside = ""): Promise<string[]> {
  const { model, errors } = await parseString(`${root}
system S { subdomain D { context C { ${member}  aggregate A { n: int } } ${beside} } }`);
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code}: ${d.message.split(",")[0]}`);
}

const ROOTS = [
  ["value object", "valueObject V { n: int }"],
  ["enum", "enum V { p, q }"],
  ["record", "payload V { n: int }"],
] as const;
const MEMBERS = [
  ["value object", "valueObject V { m: int }"],
  ["enum", "enum V { b, c }"],
  ["event", "event V { m: int }"],
  ["record", "payload V { m: int }"],
  ["aggregate", "aggregate V { m: int }"],
] as const;

describe("a context type named like a root type", () => {
  for (const [rootKind, root] of ROOTS) {
    for (const [kind, member] of MEMBERS) {
      it(`${kind} over a root ${rootKind} is refused once`, async () => {
        const found = await refusals(root, member);
        expect(found).toHaveLength(1);
        expect(found[0]).toMatch(
          rootKind === kind && kind !== "record"
            ? /^loom\.(valueobject|enum)-shadows-root: /
            : new RegExp(`^loom\\.duplicate-context-type: context 'C' declares ${kind} 'V'$`),
        );
        // Another context that takes the name too does not hide this one.
        const both = await refusals(root, member, `context Zzz { ${member} }`);
        expect(both.filter((m) => m.includes("'C'"))).toEqual(found);
      });
    }
  }

  it("a root type every context sees is not its own duplicate", async () => {
    expect(
      await refusals(ROOTS.map(([, r], i) => r.replace(" V ", ` V${i} `)).join("\n"), ""),
    ).toEqual([]);
  });
});

describe("a top-level function declared twice", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-root-names-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** `file: line` of every duplicate report in the project. */
  async function duplicates(files: Record<string, string>): Promise<string[]> {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(tmp, name), text);
    const { shared } = createDddServices(NodeFileSystem);
    const { all } = await loadProject(URI.file(path.join(tmp, "main.ddd")), shared);
    await shared.workspace.DocumentBuilder.build(all, { validation: true });
    return all
      .flatMap((doc) =>
        (doc.diagnostics ?? [])
          .filter((d) => d.code === "loom.duplicate-toplevel-function")
          .map((d) => `${path.basename(doc.uri.fsPath)}: ${d.range.start.line + 1}`),
      )
      .sort();
  }

  const SYS =
    "system S { subdomain D { context C { aggregate A { n: int  derived m: int = f(n) } } } }";

  it("in one file, the later declaration is reported", async () => {
    expect(
      await duplicates({
        "main.ddd": `function f(n: int): int = n\nfunction f(n: int): int = n + 1\n${SYS}`,
      }),
    ).toEqual(["main.ddd: 2"]);
  });

  it("at the root and in the system, the later declaration is reported", async () => {
    expect(
      await duplicates({
        "main.ddd": `function f(n: int): int = n\nsystem S {\nfunction f(n: int): int = n + 1\n}`,
      }),
    ).toEqual(["main.ddd: 3"]);
  });

  it("across files, each declaration is reported", async () => {
    expect(
      await duplicates({
        "main.ddd": `import "./a.ddd"\nfunction f(n: int): int = n\n${SYS}`,
        "a.ddd": "function f(n: int): int = n + 1",
      }),
    ).toEqual(["a.ddd: 1", "main.ddd: 2"]);
  });

  it("one that shadows a prelude function is not a duplicate", async () => {
    expect(
      await duplicates({
        "main.ddd": `function isBlank(s: string): bool = s == ""\n${SYS.replace("f(n)", "n")}`,
      }),
    ).toEqual([]);
  });
});
