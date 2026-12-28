// `loom.containment-order-lost`: a part list reads in the order its parts were
// added, so a body that writes one back in another order is refused, on every shape.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const model = (body: string, shape = "") => `
system S {
  subdomain D {
    context C has handlers {
      valueObject Tone { hue: string }
      aggregate Cart has crud {
        name: string
        tags: string[]
        contains lines: Line[]
        entity Line { sku: string  rank: int  contains notes: Note[]  tones: Tone[] = [] }
        entity Note { text: string }
        derived ordered: Line[] = lines.sortBy(l => l.sku)
        operation go() { ${body} }
      }
    }
  }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg${shape && `, shape: { Cart: ${shape} }`} }
  deployable d { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 4000 }
}
language Domain { term Cart { plural: Carts } term Line { plural: Lines } term Note { plural: Notes } }
`;

async function refused(body: string, shape?: string): Promise<string[]> {
  const parsed = await parseString(model(body, shape));
  if (parsed.errors.length) throw new Error(parsed.errors.join("\n"));
  const errors = validateLoomModel(enrichLoomModel(lowerModel(parsed.model))).filter(
    (d) => d.severity === "error",
  );
  expect(errors.filter((d) => d.code !== "loom.containment-order-lost")).toEqual([]);
  return errors.map((d) => d.message);
}

describe("a part list set to a sorted one", () => {
  it.each(["", "embedded", "document"])("is refused, shape '%s'", async (shape) => {
    const [message, ...rest] = await refused("lines := lines.sortBy(l => l.sku)", shape);
    expect(rest).toEqual([]);
    expect(message).toContain("`lines` is set to its parts in another order");
  });

  it.each([
    ["descending", "lines := lines.sortBy(l => l.sku, true)"],
    ["after a filter", "lines := lines.where(l => l.rank > 1).sortBy(l => l.sku)"],
    ["before a filter", "lines := lines.sortBy(l => l.sku).where(l => l.rank > 1)"],
    ["the first of a sort", "lines := lines.sortBy(l => l.sku).take(3)"],
    [
      "with one more item",
      'lines := lines.sortBy(l => l.sku) + Line { sku: "z", rank: 1, notes: [] }',
    ],
    ["named first", "let s = lines.sortBy(l => l.sku)  lines := s"],
    ["in one arm", 'lines := name == "a" ? lines : lines.sortBy(l => l.sku)'],
    ["in a match arm", 'lines := match { name == "a" => lines, else => lines.sortBy(l => l.sku) }'],
    [
      "written out",
      "let a = lines.first()  let b = lines.where(l => l.rank > 1).first()  lines := [b, a]",
    ],
    ["behind a new part", 'lines := [Line { sku: "z", rank: 1, notes: [] }, lines.first()]'],
    ["in a branch", 'if name == "a" { lines := lines.sortBy(l => l.sku) }'],
  ])("is refused %s", async (_how, body) => {
    expect(await refused(body)).toHaveLength(1);
  });

  it.each([
    ["a filter", "lines := lines.where(l => l.rank > 1)"],
    ["one part kept", "lines := [lines.first()]"],
    [
      "one part kept, then new ones",
      'let n = Line { sku: "n", rank: 1, notes: [] }  lines := [lines.first(), n, Line { sku: "a", rank: 2, notes: [] }]',
    ],
    [
      "value objects in a new part",
      'lines += Line { sku: "a", rank: 1, notes: [], tones: [Tone { hue: "r" }, Tone { hue: "g" }] }',
    ],
    ["values written out", 'tags := [tags.where(t => t != "x").first(), "x", tags.first()]'],
    ["a sort of plain values", "tags := tags.sortBy(t => t)"],
    ["a sorted list that is only read", "let s = lines.sortBy(l => l.sku)  name := s.first().sku"],
    [
      "parts built from a sorted source",
      "lines := lines.sortBy(l => l.sku).map(l => Line { sku: l.sku, rank: l.rank, notes: [] })",
    ],
    [
      "new parts",
      'lines := [Line { sku: "b", rank: 1, notes: [] }, Line { sku: "a", rank: 2, notes: [] }]',
    ],
  ])("accepts %s", async (_how, body) => {
    expect(await refused(body)).toEqual([]);
  });
});
