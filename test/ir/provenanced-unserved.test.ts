// `loom.mask-flow` on a value no caller reads: the lineage a read
// serves with a provenanced field lists its inputs, so a field written from an
// `internal` or `secret` one has to be `internal` or `secret` itself.  The
// masked half is pinned in `mask-stores.test.ts`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

async function leaks(fields: string, value: string): Promise<string[]> {
  const loom = await buildLoomModel(`
system S {
  subdomain M {
    sensitivity { pii }
    context C {
      valueObject Contact { city: string  rank: int sensitive(pii) of this }
      aggregate P has crud {
        name: string
        ${fields}
        operation rate() { score := ${value} }
      }
    }
  }
}`);
  return validateLoomModel(loom)
    .filter((d) => d.code === "loom.mask-flow")
    .map((d) => d.message);
}

describe("a provenanced field written from a value no read serves", () => {
  it.each([
    ["risk: int internal = 0", "risk * 2", "P.risk"],
    ["risk: int secret", "risk * 2", "P.risk"],
    [`contact: Contact internal = Contact { city: "x", rank: 1 }`, "contact.rank * 2", "P.contact"],
  ])("refuses `%s` as an input", async (field, value, via) => {
    const found = await leaks(`${field}\n        score: int provenanced = 0`, value);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`from '${via}'`);
    expect(found[0]).toContain("Mark 'P.score' `internal` or `secret` too");
  });

  it("refuses one that arrives through a parameter", async () => {
    const found = await leaks(
      "risk: int internal = 0\n        score: int provenanced = 0\n        operation set(n: int) { score := n * 2 }\n        operation pass() { set(risk) }",
      "1",
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("from 'P.risk'");
  });

  it("accepts it when no read serves the written field either", async () => {
    expect(
      await leaks(
        "risk: int internal = 0\n        score: int provenanced internal = 0",
        "risk * 2",
      ),
    ).toEqual([]);
  });

  it("accepts a served input", async () => {
    expect(await leaks("risk: int\n        score: int provenanced = 0", "risk * 2")).toEqual([]);
  });
});
