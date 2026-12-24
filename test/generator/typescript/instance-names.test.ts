// The words a generated repository uses for the aggregate it loads and saves
// (`src/generator/typescript/instance-names.ts`).  String tier on purpose: a
// local's spelling has no wire effect, so no booted tier observes it.

import { describe, expect, it } from "vitest";
import { ref } from "../../../src/generator/_imports/symbol.js";
import { tsNamed } from "../../../src/generator/_imports/ts.js";
import { renameBindings, spellLocals } from "../../../src/generator/_symbols/ts-locals.js";
import { kebabFile, nestedKey } from "../../../src/util/naming.js";

const named = (src: string, words: Record<string, string>): string =>
  spellLocals(renameBindings(src, words));

const save = `import * as schema from "./schema";
export class R {
  async save(aggregate: Order): Promise<unknown> {
    const saved = { aggregate, id: aggregate.id };
    return use(saved, schema.orders);
  }
}`;

describe("the words for an aggregate's instances", () => {
  it("renames the binding and its uses, and keeps an object key", () => {
    const out = named(save, { aggregate: "order" });
    expect(out).toContain("async save(order: Order)");
    expect(out).toContain("{ aggregate: order, id: order.id }");
  });

  it("keeps an object key spelled like the binding", () => {
    const src = "function f(aggregate: A) {\n  return { aggregate: aggregate.id };\n}\n";
    expect(named(src, { aggregate: "order" })).toBe(
      "function f(order: A) {\n  return { aggregate: order.id };\n}\n",
    );
  });

  it("leaves the module path inside an unresolved import marker", () => {
    const wire = tsNamed("~@aggregate-wire/Order", "orderWire");
    const src = `function f(aggregate: A): ${ref(wire)} {\n  return ${ref(wire)}(aggregate);\n}\n`;
    expect(named(src, { aggregate: "order" })).toBe(
      `function f(order: A): ${ref(wire)} {\n  return ${ref(wire)}(order);\n}\n`,
    );
  });

  it("leaves a name the file does not declare", () => {
    const src = "export const f = () => aggregate.id;";
    expect(named(src, { aggregate: "order" })).toBe(src);
  });

  it("keeps the instance apart from a local the emitter numbered itself", () => {
    const src =
      "function f(aggregate: A) {\n  const __order__0 = rows(aggregate.id);\n  return use(__order__0, aggregate);\n}\n";
    expect(named(src, { aggregate: "order" })).toBe(
      "function f(order: A) {\n  const order2 = rows(order.id);\n  return use(order2, order);\n}\n",
    );
  });

  it("does not shadow an import or take a reserved word", () => {
    expect(named(save, { aggregate: "schema" })).toContain("async save(schema2: Order)");
    expect(named(save, { aggregate: "case" })).toContain("async save(case2: Order)");
  });
});

describe("nestedKey", () => {
  it("joins as one word where the column stays the same", () => {
    expect(nestedKey("balance", "amount")).toBe("balanceAmount");
  });

  it("keeps the two apart where the joined word names another column", () => {
    expect(nestedKey("unitX", "y")).toBe("unitX_y");
  });
});

it("kebabFile spells a module path with dashes", () => {
  expect(kebabFile("src/pages/workflows/place_order.tsx")).toBe(
    "src/pages/workflows/place-order.tsx",
  );
});
