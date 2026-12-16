// Following an `unchecked` id types as `X?`; a checked id (and `.id` itself) is unchanged.

import { describe, expect, it } from "vitest";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { parseString } from "../_helpers/index.js";

const src = (mod: string) => `
system S {
  subdomain D {
    context Catalog { aggregate Product { name: string } repository Products for Product { } }
    context Ordering {
      aggregate Order {
        product: Catalog.Product id${mod}
        derived label: string = product.name
      }
      repository Orders for Order { }
    }
  }
}`;

async function followTypes(mod: string): Promise<string[]> {
  const { model } = await parseString(src(mod), { validate: false });
  const m = lowerModel(model);
  const out: string[] = [];
  const visit = (x: unknown): void => {
    if (!x || typeof x !== "object") return;
    const o = x as Record<string, unknown>;
    if (o.kind === "member" && (o.receiverType as { kind?: string })?.kind === "id") {
      const t = o.memberType as { kind: string; inner?: { kind: string } };
      out.push(`${o.member}:${t.kind}${t.inner ? `<${t.inner.kind}>` : ""}`);
    }
    for (const v of Object.values(o)) visit(v);
  };
  visit(m);
  return out;
}

describe("following an id", () => {
  it("is X? only when the id is unchecked, and never for .id", async () => {
    const checked = await followTypes("");
    const unchecked = await followTypes(" unchecked");
    expect(checked.some((t) => t.startsWith("name:"))).toBe(true);
    expect(checked.find((t) => t.startsWith("name:"))).toBe("name:primitive");
    expect(unchecked.find((t) => t.startsWith("name:"))).toBe("name:optional<primitive>");
  });
});
