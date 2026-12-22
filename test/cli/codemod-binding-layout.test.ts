// Gate for D-BINDING-LAYOUT (docs/decisions).
// `scripts/codemod-binding-layout.mjs` moves `shape:` / `inheritanceUsing:` off
// aggregate headers onto the context's `kind: state` binding.  Every case parses
// the rewritten source and reads the layout back through the language, so a
// codemod that dropped, duplicated or mis-targeted a clause fails here.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { transformSource } from "../../scripts/codemod-binding-layout.mjs";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { parseString } from "../_helpers/parse.js";

const REMOVED = ["loom.removed-aggregate-layout-header", "loom.removed-binding-shape-scalar"];

async function layoutOf(src: string) {
  const { model, diagnostics } = await parseString(src, { validate: true });
  const codes = diagnostics.map((d) => d.code).filter((c): c is string => c !== undefined);
  const loom = lowerModel(model);
  const aggs = loom.systems
    .flatMap((s) => s.subdomains.flatMap((m) => m.contexts))
    .flatMap((c) => c.aggregates);
  return {
    codes,
    shapes: Object.fromEntries(aggs.map((a) => [a.name, a.savingShape])),
    layouts: Object.fromEntries(aggs.map((a) => [a.name, a.inheritanceUsing])),
  };
}

describe("codemod-binding-layout", () => {
  it("moves a header `shape:` onto the existing binding", async () => {
    const before = `
system S {
  subdomain M { context C {
    aggregate Cart shape: document, with crud, optimisticallyConcurrent { name: string }
    aggregate Wish shape: embedded is optimisticallyConcurrent { label: string  contains items: Item[]  entity Item { sku: string } }
    aggregate Plain with crud, optimisticallyConcurrent { name: string }
  } }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
}`;
    const { out, notes } = transformSource(before);
    expect(notes).toEqual([]);
    expect(out).toContain("aggregate Cart with crud {");
    expect(out).toContain(
      "resource cState { for: C, kind: state, use: pg, shape: { Cart: document, Wish: embedded } }",
    );
    const after = await layoutOf(out);
    expect(after.codes.filter((c) => REMOVED.includes(c))).toEqual([]);
    expect(after.shapes).toMatchObject({ Cart: "document", Wish: "embedded" });
    expect(after.shapes.Plain).toBeUndefined();
    // The old source was refused with the removed-form code, so the codemod is what clears it.
    expect((await layoutOf(before)).codes).toContain("loom.removed-aggregate-layout-header");
  });

  it("moves `inheritanceUsing:` on a base and a subtype, keeping the other header clauses", async () => {
    const before = `
system S {
  subdomain M { context C {
    abstract aggregate Asset inheritanceUsing: ownTable is optimisticallyConcurrent { label: string }
    aggregate Machine extends Asset inheritanceUsing: ownTable with crud, optimisticallyConcurrent { serial: string }
  } }
  storage pg { type: postgres }
  resource cState {
    for: C
    kind: state
    use: pg
  }
}`;
    const { out, notes } = transformSource(before);
    expect(notes).toEqual([]);
    expect(out).toContain("abstract aggregate Asset {");
    expect(out).toContain("aggregate Machine extends Asset with crud {");
    expect(out).toContain("inheritanceUsing: { Asset: ownTable, Machine: ownTable }");
    const after = await layoutOf(out);
    expect(after.codes.filter((c) => REMOVED.includes(c))).toEqual([]);
    expect(after.layouts).toMatchObject({ Asset: "ownTable", Machine: "ownTable" });
  });

  it("rewrites a bare binding `shape:` to the map over the context's state aggregates", async () => {
    const before = `
system S {
  subdomain M { context C {
    aggregate A with crud, optimisticallyConcurrent { x: int }
    aggregate B with crud, optimisticallyConcurrent { y: int }
  } }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg, shape: document }
}`;
    const { out } = transformSource(before);
    expect(out).not.toMatch(/shape: document/);
    const after = await layoutOf(out);
    expect(after.codes.filter((c) => REMOVED.includes(c))).toEqual([]);
    expect(after.shapes).toMatchObject({ A: "document", B: "document" });
  });

  it("adds a storage and a binding to a source that has none", async () => {
    const before = `
context C {
  aggregate Doc shape: document, with crud { title: string }
}`;
    const { out, notes } = transformSource(before);
    expect(notes).toEqual([]);
    expect(out).toContain("storage pg { type: postgres }");
    expect(out).toContain(
      "resource cState { for: C, kind: state, use: pg, shape: { Doc: document } }",
    );
    const after = await layoutOf(out);
    expect(after.codes.filter((c) => REMOVED.includes(c))).toEqual([]);
    expect(after.shapes.Doc).toBe("document");
  });

  it("reports a clause on an aggregate outside any context and leaves it", () => {
    const before = "aggregate Orphan shape: document { x: int }";
    const { out, notes } = transformSource(before);
    expect(out).toBe(before);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("Orphan");
  });

  it("is idempotent", () => {
    const before = `
system S {
  subdomain M { context C { aggregate Cart shape: document is optimisticallyConcurrent { name: string } } }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
}`;
    const once = transformSource(before).out;
    expect(transformSource(once).out).toBe(once);
  });

  it("adds a clause to the binding in another of the given files", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-codemod-"));
    try {
      const model = path.join(dir, "model.ddd");
      const deploy = path.join(dir, "deploy.ddd");
      fs.writeFileSync(
        model,
        "subdomain M { context C { aggregate Cart shape: document with crud { name: string } } }\n",
      );
      fs.writeFileSync(
        deploy,
        "storage pg { type: postgres }\nresource cState { for: C, kind: state, use: pg }\n",
      );
      execFileSync("node", ["scripts/codemod-binding-layout.mjs", dir], { stdio: "pipe" });
      expect(fs.readFileSync(model, "utf8")).not.toMatch(/shape:/);
      expect(fs.readFileSync(deploy, "utf8")).toContain(
        "resource cState { for: C, kind: state, use: pg, shape: { Cart: document } }",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
