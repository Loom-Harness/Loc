import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerProject } from "../../src/ir/lower/lower.js";
import type { LoomDiagnostic } from "../../src/ir/validate/validate.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { loadProject } from "../../src/language/project-loader.js";

function writeProject(rootDir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

async function validateProject(entryDdd: string): Promise<LoomDiagnostic[]> {
  const services = createDddServices(NodeFileSystem);
  const { all } = await loadProject(URI.file(entryDdd), services.shared);
  // The CLI's own path: one `lowerProject` over the import graph, so a
  // macro-spliced record typed by a sibling document's root-level value
  // object or enum resolves through the project-wide declaration index.
  const loom = enrichLoomModel(lowerProject(all.map((d) => d.parseResult.value as Model)));
  return validateLoomModel(loom);
}

describe("workspace-uniqueness validation (multi-file)", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mf-validate-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("rejects duplicate root-level valueobjects across files", async () => {
    writeProject(tmp, {
      "main.ddd": `
        import "./a.ddd"
        import "./b.ddd"
        context Z { }
      `,
      "a.ddd": `valueObject Cost { amount: decimal }`,
      "b.ddd": `valueObject Cost { amount: decimal }`,
    });
    const diags = await validateProject(path.join(tmp, "main.ddd"));
    const errors = diags.filter((d) => d.severity === "error");
    expect(errors.some((e) => e.message.includes("duplicate root-level value object 'Cost'"))).toBe(
      true,
    );
  });

  it("rejects duplicate root-level enums across files", async () => {
    writeProject(tmp, {
      "main.ddd": `
        import "./a.ddd"
        import "./b.ddd"
        context Z { }
      `,
      "a.ddd": `enum CurrencyCode { USD, EUR }`,
      "b.ddd": `enum CurrencyCode { USD, JPY }`,
    });
    const diags = await validateProject(path.join(tmp, "main.ddd"));
    expect(
      diags.some(
        (d) =>
          d.severity === "error" && d.message.includes("duplicate root-level enum 'CurrencyCode'"),
      ),
    ).toBe(true);
  });

  it("rejects two contexts of the same name across files", async () => {
    writeProject(tmp, {
      "main.ddd": `
        import "./a.ddd"
        import "./b.ddd"
      `,
      "a.ddd": `context Sales { }`,
      "b.ddd": `context Sales { }`,
    });
    const diags = await validateProject(path.join(tmp, "main.ddd"));
    expect(
      diags.some((d) => d.severity === "error" && d.message.includes("duplicate context 'Sales'")),
    ).toBe(true);
  });

  it("rejects two systems of the same name across files", async () => {
    writeProject(tmp, {
      "main.ddd": `
        import "./a.ddd"
        import "./b.ddd"
      `,
      "a.ddd": `system Shop {
        subdomain M { }
        deployable api { platform: node, contexts: [Sales], serves: none
}
      }`,
      "b.ddd": `system Shop {
        subdomain M2 { }
        deployable api2 { platform: node, contexts: [M2], serves: none
}
      }`,
    });
    const diags = await validateProject(path.join(tmp, "main.ddd"));
    expect(
      diags.some((d) => d.severity === "error" && d.message.includes("duplicate system 'Shop'")),
    ).toBe(true);
  });

  it("rejects a context-local VO that shadows a root-level one", async () => {
    writeProject(tmp, {
      "main.ddd": `
        import "./shared.ddd"
        import "./sales.ddd"
      `,
      "shared.ddd": `valueObject Cost { amount: decimal }`,
      "sales.ddd": `
        context Sales {
          valueObject Cost { amount: decimal, currency: string }
        }
      `,
    });
    const diags = await validateProject(path.join(tmp, "main.ddd"));
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          d.message.includes("declares value object 'Cost' that shadows the root-level"),
      ),
    ).toBe(true);
  });

  // `Kind` in Billing is the root's whichever comes first, so the refusal of
  // Sales's declaration is what the author reads, not a type error in Billing.
  describe("a context enum or value object over a root one is the only error", () => {
    const contexts = (own: string) => `
      system Shop { subdomain S {
        context Billing has handlers { aggregate Bill has crud { kind: Kind } }
        context Sales has handlers { ${own} aggregate Deal has crud { kind: Kind } }
      } }`;
    const cases = [
      ["enum", "enum Kind { a, b }", "enum Kind { a, sale }", "loom.enum-shadows-root"],
      [
        "value object",
        "valueObject Kind { a: int }",
        "valueObject Kind { z: int }",
        "loom.valueobject-shadows-root",
      ],
    ] as const;
    for (const [kind, root, own, code] of cases) {
      const layouts: Record<string, Record<string, string>> = {
        "root first": { "main.ddd": `${root}\n${contexts(own)}` },
        "root last": { "main.ddd": `${contexts(own)}\n${root}` },
        "root imported": {
          "main.ddd": `import "./shared.ddd"\n${contexts(own)}`,
          "shared.ddd": root,
        },
      };
      for (const [layout, files] of Object.entries(layouts))
        it(`${kind}, ${layout}`, async () => {
          writeProject(tmp, files);
          const main = path.join(tmp, "main.ddd");
          const services = createDddServices(NodeFileSystem);
          const { all } = await loadProject(URI.file(main), services.shared);
          const ast = all.flatMap((d) => d.diagnostics ?? []).filter((d) => d.severity === 1);
          expect(ast.map((d) => d.message)).toEqual([]);
          const errors = (await validateProject(main)).filter((d) => d.severity === "error");
          expect(errors.map((d) => d.code)).toEqual([code]);
        });
    }
  });

  it("accepts a clean multi-file project", async () => {
    writeProject(tmp, {
      "main.ddd": `
        import "./shared.ddd"
        import "./sales.ddd"
        system Shop {
          subdomain M { }
          storage db { type: postgres }
          resource salesState { for: Sales, kind: state, use: db }
          deployable api { platform: node, contexts: [Sales], resources: [salesState], serves: none
}
        }
      `,
      "shared.ddd": `
        valueObject Cost { amount: decimal, currency: string }
        enum CurrencyCode { USD, EUR }
      `,
      "sales.ddd": `
        context Sales {
          aggregate Order {
            total: Cost
            currency: CurrencyCode
          }
        }
      `,
    });
    const diags = await validateProject(path.join(tmp, "main.ddd"));
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });
});
