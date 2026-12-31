// Gate for D-I18N-KEY (docs/decisions).
// Every label a generated form renders is one a translator can reach: it goes
// through `t(…)`, and its key is in the catalog.  A missing entry shows English in
// every locale and nothing reports it, so no compile and no English run sees it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isModelTextKey } from "../../src/util/model-text-key.js";
import { generateSystemFiles } from "../_helpers/index.js";

// Forms of a create, of an operation whose parameters are no fields of the
// aggregate, and of writes to explicit routes, with nested and optional inputs.
const FORMS = "test/behavioral/form-write-ui.ddd";

describe("the labels of generated forms", () => {
  it("are all translated through a key the catalog carries", async () => {
    const files = await generateSystemFiles(readFileSync(FORMS, "utf8"));
    const catalog = JSON.parse(
      [...files].find(([p]) => p.endsWith("/src/locales/en.json"))![1],
    ) as Record<string, string>;
    const pages = [...files].filter(([p]) => p.includes("/src/pages/") && p.endsWith(".tsx"));
    const labels = pages.flatMap(([, text]) =>
      [...text.matchAll(/<FormLabel>([\s\S]*?)<\/FormLabel>/g)].map((m) => m[1]!.trim()),
    );
    expect(labels.length).toBeGreaterThan(20);
    expect(labels.filter((l) => !/^\{\s*t\(/.test(l))).toEqual([]);

    const read = pages.flatMap(([, text]) =>
      [...text.matchAll(/\bt\(\s*"([^"]+)"/g)].map((m) => m[1]!).filter(isModelTextKey),
    );
    expect([...new Set(read)].filter((k) => !(k in catalog))).toEqual([]);
    expect(catalog["Ordering.Order.addLine.field.qty"]).toBe("Qty");
    expect(catalog["Ordering.addOrderLine.field.qty"]).toBe("Qty");
  });
});
