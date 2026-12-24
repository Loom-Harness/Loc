import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// A row reaches a caller through its serializer, which drops what the model
// hides.  An aggregate or a part handed to `JSON.stringify` by mistake would send
// every stored field instead, so both refuse.  Nothing booted reaches this: no
// generated exit hands one over.

const source = (member = ""): string => `system S {
  subdomain M {
    context C has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
        pin: string secret
        ${member}
        contains lines: Line[]
        entity Line { sku: string  cost: int internal }
      }
    }
  }
  api A has routes(of: M)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable d { platform: node contexts: [C] serves: A dataSources: [st] port: 3000 }
}`;

/** The generated classes of the order's module, loaded with every import stubbed. */
async function classes(member?: string): Promise<Record<string, { prototype: object }>> {
  const files = await generateSystemFiles(source(member));
  const text = [...files].find(([p]) => p.endsWith("/order.ts"))![1];
  const js = ts.transpileModule(text, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports: Record<string, { prototype: object }> = {};
  const stub: unknown = new Proxy(class {}, {
    get: (t, k) => (k === "prototype" ? t.prototype : stub),
  });
  new Function("exports", "require", js)(exports, () => stub);
  return exports;
}

describe("an aggregate has no JSON form", () => {
  it.each(["Order", "Line"])("%s refuses JSON.stringify", async (name) => {
    const row = Object.create((await classes())[name]!.prototype);
    row._pin = "1234";
    const refusal = `${name} is answered through its serializer`;
    expect(() => JSON.stringify(row)).toThrow(refusal);
    expect(() => JSON.stringify({ rows: [row] })).toThrow(refusal);
  });

  // A model's own member takes the name, so this class has no refusal.  #8507
  // renames the member inside the class, and then this expects the refusal.
  it("gap until #8507, due 2027-02-28: a class whose model declares `toJSON`", async () => {
    expect(Date.now(), "#8507 is overdue").toBeLessThan(Date.parse("2027-03-01"));
    const { Order } = await classes("derived toJSON: string = code");
    const row = Object.create(Order!.prototype);
    row._code = "A1";
    expect(() => JSON.stringify(row)).not.toThrow();
  });
});
