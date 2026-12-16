// The type names python and java cannot spell in one generated unit.  Both
// emitters throw on them (`collisionAliases`, `bind`), so the capability table
// refuses them (`loom.target-unsupported#python-wire-model-name` /
// `#java-library-type-name`).  Each name is proven both ways: the generator
// still throws on the unrefused model (the refusal is the only thing between
// the author and the throw), and validation refuses it.  This is a behaviour
// claim about two frozen generators that no corpus fixture can express — it
// needs a model the product refuses — so it lives here, not in the string tier.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import {
  JAVA_LIBRARY_TYPE_NAMES,
  PYTHON_WIRE_MODEL_SUFFIX,
} from "../../src/util/unspellable-type-names.js";
import { generateSystemFilesUnchecked, parseValid } from "../_helpers/index.js";

const WHY = "a model the capability table refuses must still show the generator's throw";

async function refusals(src: string): Promise<string[]> {
  const model = await parseValid(src);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.target-unsupported")
    .map((d) => d.message);
}

const wrap = (platform: string, context: string): string => `
system P {
  subdomain D { context C with scaffoldHandlers {
${context}
  } }
  api A with scaffoldApi(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [C], dataSources: [st], serves: A, port: 4000 }
}`;

describe("python: a value object beside a value object or enum named after its wire model", () => {
  const holder = (decls: string, y: string): string =>
    wrap(
      "python",
      `${decls}
    aggregate Holder with crudish { x: Base, y: ${y} }
    repository Holders for Holder`,
    );
  const wire = `Base${PYTHON_WIRE_MODEL_SUFFIX}`;

  for (const [kind, decl] of [
    ["value object", `valueobject ${wire} { b: int }`],
    ["enum", `enum ${wire} { One, Two }`],
  ] as const) {
    it(`${kind}: the generator throws and validation refuses`, async () => {
      const src = holder(`    valueobject Base { a: int }\n    ${decl}`, wire);
      await expect(generateSystemFilesUnchecked(src, WHY)).rejects.toThrow(
        `two imports bind '${wire}'`,
      );
      expect(await refusals(src)).toEqual([expect.stringContaining(`'${wire}'`)]);
    });
  }

  it("the name alone, or beside an aggregate of the name, is not refused", async () => {
    for (const src of [
      wrap(
        "python",
        `    valueobject ${wire} { b: int }
    aggregate Holder with crudish { x: ${wire} }
    repository Holders for Holder`,
      ),
      wrap(
        "python",
        `    valueobject Base { a: int }
    aggregate ${wire} with crudish { q: int }
    repository ${wire}s for ${wire}
    aggregate Holder with crudish { x: Base }
    repository Holders for Holder`,
      ),
    ]) {
      expect(await refusals(src)).toEqual([]);
      await expect(generateSystemFilesUnchecked(src, WHY)).resolves.toBeDefined();
    }
  });
});

// One context that makes the java units import every library type in the table:
// a workflow (the carriers), `versioned` (the optimistic-lock failure), a
// `datetime` and a `money` field.
const javaContext = (aggregate: string, part: string): string => `
    enum Status { Open, Closed }
    event Placed { order: ${aggregate} id }
    aggregate ${aggregate} with crudish, versioned {
      title: string
      at: datetime
      price: money
      status: Status
      tags: string[]
      contains lines: ${part}[]
      operation close() { status := Closed
        emit Placed { order: id } }
      entity ${part} { sku: string, qty: int }
    }
    repository ${aggregate}s for ${aggregate}
    seed default { ${aggregate} { title: "a", at: "2024-01-01T00:00:00Z", price: 1, status: Open, tags: [] } }
    workflow flow { create(t: string) { let o = ${aggregate}.create(title: t, at: now(), price: 1, status: Open, tags: []) } }`;

describe("java: an aggregate or entity part named like a library type its units import", () => {
  for (const name of JAVA_LIBRARY_TYPE_NAMES) {
    it(`aggregate ${name}: the generator throws and validation refuses`, async () => {
      const src = wrap("java", javaContext(name, "Line"));
      await expect(generateSystemFilesUnchecked(src, WHY)).rejects.toThrow(
        new RegExp(`two imports bind '${name}'`),
      );
      expect(await refusals(src)).toEqual([expect.stringContaining(`aggregate '${name}'`)]);
    });
  }

  it("entity part UUID: the generator throws and validation refuses", async () => {
    const src = wrap("java", javaContext("Order", "UUID"));
    await expect(generateSystemFilesUnchecked(src, WHY)).rejects.toThrow(/two imports bind 'UUID'/);
    expect(await refusals(src)).toEqual([expect.stringContaining(`entity 'UUID'`)]);
  });

  it("a library name the units spell fully qualified is not refused", async () => {
    for (const name of ["Optional", "Set", "Map", "Objects"]) {
      const src = wrap("java", javaContext(name, "Line"));
      expect(await refusals(src)).toEqual([]);
      await expect(generateSystemFilesUnchecked(src, WHY)).resolves.toBeDefined();
    }
  });

  it("a node-hosted context takes every name", async () => {
    const src = wrap("node", javaContext("UUID", "Line"));
    expect(await refusals(src)).toEqual([]);
  });
});
