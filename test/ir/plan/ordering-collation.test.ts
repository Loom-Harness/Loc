// Which comparisons order by code point in SQL (`orderingCollatesByCodePoint`),
// and that both node adapters collate exactly those.  The generated apps are
// booted on databases whose own order is code-point order, so no booted tier
// tells a missing `COLLATE "C"` apart: the SQL text is read here instead.

import { describe, expect, it } from "vitest";
import { orderingCollatesByCodePoint } from "../../../src/ir/plan/sort-order.js";
import type { TypeIR } from "../../../src/ir/types/loom-ir.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const text: TypeIR = { kind: "primitive", name: "string" };
const int: TypeIR = { kind: "primitive", name: "int" };

describe("orderingCollatesByCodePoint", () => {
  it.each([
    [">", text, text, true],
    ["<=", { kind: "optional", inner: text } as TypeIR, text, true],
    ["<", { kind: "enum", name: "Level" } as TypeIR, text, true],
    [">=", undefined, text, true],
    [">", int, int, false],
    ["==", text, text, false],
    ["!=", text, text, false],
  ])("%s", (op, leftType, rightType, expected) => {
    expect(orderingCollatesByCodePoint({ op, leftType, rightType })).toBe(expected);
  });
});

const source = (platform: string) => `
system S {
  subdomain D { context C has handlers {
    aggregate Rec has crud { s: string  note: string?  n: int }
    criterion After(v: string) of Rec = this.s > v
    criterion Mirrored(v: string) of Rec = v <= this.s
    criterion Absent(v: string?) of Rec = this.note < v
    criterion Upper(v: string) of Rec = this.s.toUpper() >= v
    criterion Same(v: string) of Rec = this.s == v
    criterion Count(v: int) of Rec = this.n > v
    retrieval ByAfter(v: string) of Rec { where After(v) }
    retrieval ByMirrored(v: string) of Rec { where Mirrored(v) }
    retrieval ByAbsent(v: string?) of Rec { where Absent(v) }
    retrieval ByUpper(v: string) of Rec { where Upper(v) }
    retrieval BySame(v: string) of Rec { where Same(v) }
    retrieval ByCount(v: int) of Rec { where Count(v) }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform} contexts: [C] dataSources: [st] serves: none port: 4000 }
}
language Domain { term Rec { plural: Recs } }`;

describe("an ordering of text in a filter collates by code point", () => {
  it.each([
    ["drizzle", "node", [/gt\(sql/, /gte\(sql/, /lt\(sql/, /upper\(.*collate "C"/]],
    ["mikroorm", "node { persistence: mikroorm }", [/\$gt: v/, /\$gte: v/, /\$lt: v/, /upper\(/]],
  ])("%s", async (_adapter, platform, orderings) => {
    const files = await generateSystemFiles(source(platform));
    const code = [...files]
      .filter(([path]) => path.startsWith("d/c/"))
      .flatMap(([, content]) => content.split("\n"));
    const collated = code.filter(
      (l) => /collate \\?"C\\?"/.test(l) && !/sortColumns|orderBy: Rec/.test(l),
    );
    expect(collated).toHaveLength(4);
    for (const o of orderings) expect(collated.some((l) => o.test(l))).toBe(true);
  });
});
