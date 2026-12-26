// Gate for D-LONG-AVG-DEFAULTS (docs/decisions).
// `loom.integer-literal-imprecise` — a literal outside int64 is refused, and
// one past 2^53 keeps every digit it was written with.  The `INT` terminal
// returns a JS `number`, so the digits are read off the source text.

import { describe, expect, it } from "vitest";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { parseString } from "../_helpers/index.js";

const SYSTEM = (member: string) => `system Lits {
  subdomain D { context C has handlers {
    aggregate Thing has crud {
      name: string
      sold: long
      count: int
${member}
    }
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
}`;

async function errorsFor(member: string): Promise<string[]> {
  const { errors } = await parseString(SYSTEM(member));
  return errors;
}

const derivedValue = async (member: string): Promise<unknown> => {
  const { model, errors } = await parseString(SYSTEM(member));
  expect(errors).toEqual([]);
  const thing = allContexts(lowerModel(model))[0]!.aggregates[0]!;
  return thing.derived[0]!.expr;
};

describe("an integer literal", () => {
  it("keeps every digit past 2^53, as a long", async () => {
    expect(await derivedValue("      derived big: long = 9007199254740993")).toMatchObject({
      kind: "literal",
      lit: "long",
      value: "9007199254740993",
    });
  });

  it("keeps its digits in a copy a macro makes of it", async () => {
    // `crud` clones the field's default into its create record.
    const { model } = await parseString(SYSTEM("      floor: long = 9007199254740993"));
    const record = allContexts(lowerModel(model))[0]!.payloads.find(
      (p) => p.name === "CreateThing",
    );
    expect(record?.fields.find((f) => f.name === "floor")?.default).toMatchObject({
      value: "9007199254740993",
    });
  });

  it("is refused past int64, and accepted at both ends of it", async () => {
    expect(await errorsFor("      derived top: long = 9223372036854775807")).toEqual([]);
    expect(await errorsFor("      derived low: long = -9223372036854775808")).toEqual([]);
    const errs = await errorsFor("      derived over: long = 9223372036854775808");
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain("9223372036854775808");
    expect(await errorsFor("      derived under: long = -9223372036854775809")).toHaveLength(1);
  });

  it("past 2^53 does not fit an int slot", async () => {
    expect(await errorsFor("      derived small: int = 9007199254740993")).not.toEqual([]);
  });

  it("is refused wherever it is written, not only in a derived body", async () => {
    expect(await errorsFor("      invariant sold < 9223372036854775808")).toHaveLength(1);
  });

  it("says nothing about ordinary literals, including leading zeros", async () => {
    expect(await errorsFor("      derived small: int = 42")).toEqual([]);
    expect(await errorsFor("      derived padded: int = 007")).toEqual([]);
  });
});
