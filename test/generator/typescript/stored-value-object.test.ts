// RS-10: loading trusts the store.  A value object's rule is checked when a
// value is built from a request, never when a stored row is rebuilt.  No
// booted tier can plant an invalid row (a seed goes through the domain), so
// this runs the emitted class and reads the emitted load paths.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const source = (persistence: string) => `
system S {
  subdomain D {
    context C has handlers {
      valueObject Qty { value: int  invariant value >= 1 }
      aggregate Item has crud { qty: Qty  extra: Qty[]  maybe: Qty? }
      aggregate Doc has crud { qty: Qty }
      aggregate Emb has crud { qty: Qty  contains lines: Line[]  entity Line { q: Qty } }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg, shape: { Doc: document, Emb: embedded } }
  deployable d { platform: node ${persistence} contexts: [C] dataSources: [st] serves: A port: 4000 }
}`;

type StoredClass = {
  new (value: number): { value: number };
  _fromStored(value: number): { value: number };
};

describe("a stored value object that breaks its rule", () => {
  it.each(["", "{ persistence: mikroorm }"])("is rebuilt unchecked %s", async (persistence) => {
    const files = await generateSystemFiles(source(persistence));
    const loads = [...files].filter(([p]) => p.endsWith(".repository.ts"));
    expect(loads.length).toBeGreaterThan(0);
    for (const [path, text] of loads) expect(text, path).not.toMatch(/new Qty\(/);

    const vos = [...files].find(([p]) => p.endsWith("/c/value-objects.ts"))![1];
    const js = ts.transpileModule(vos, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    class Refused extends Error {}
    const exports: Record<string, StoredClass> = {};
    new Function("exports", "require", js)(exports, () => ({
      ValueObjectInvariantError: Refused,
      DomainError: Refused,
    }));
    const Qty = exports.Qty!;
    expect(() => new Qty(0)).toThrow(Refused);
    const stored = Qty._fromStored(0);
    expect(stored).toBeInstanceOf(Qty);
    expect(stored.value).toBe(0);
  });
});
