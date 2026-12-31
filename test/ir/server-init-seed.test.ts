// ---------------------------------------------------------------------------
// Which server-owned fields `loom.unconstructible-server-field` refuses — and,
// just as load-bearing, which it must NOT.
//
// The gate's first shape refused every non-optional `protected`/`internal` field
// with no default and no stamp, exempting only `bool` and collections. That
// swept up three idioms that already work on every backend, measured on `main`
// before the narrowing:
//
//   protected placedAt: datetime     node `new Date()`, python `datetime.now()`
//   protected loginCount: int        node `0`, python `0`, java/dotnet primitive 0
//   internal adminNotes: string    node `""`, python `""`
//
// and it refused them alongside the one shape that genuinely has no value:
//
//   protected total: money           node `total: null` into a non-nullable Decimal
//
// So the acceptance half below is not padding — it is the half that says the
// gate did not become a ban on `protected`.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { TypeIR } from "../../src/ir/types/loom-ir.js";
import { serverInitSeed } from "../../src/ir/util/server-init-seed.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.unconstructible-server-field";

const SYS = (field: string) => `
system Acct {
  subdomain S {
    context C has handlers {
      valueObject Cost { amount: money  currency: string }
      enum Tier { Free, Paid }
      aggregate Account has crud {
        email: string
        ${field}
      }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] resources: [st] serves: A port: 3000 }
}`;

async function refusedFields(field: string): Promise<string[]> {
  const { model } = await parseString(SYS(field));
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error" && d.code === CODE)
    .map((d) => d.source ?? "");
}

const prim = (name: string): TypeIR => ({ kind: "primitive", name }) as TypeIR;

describe("the server-init seed table", () => {
  it.each([
    ["datetime", "now"],
    ["int", "zero"],
    ["long", "zero"],
    ["decimal", "zero"],
    ["bool", "false"],
    ["string", "empty-string"],
  ] as const)("%s seeds to %s", (name, expected) => {
    expect(serverInitSeed(prim(name))).toBe(expected);
  });

  // `guid`: `""` is not a uuid (a uuid column refuses it) and the nil uuid is a
  // real value a client could be handed, so absent has no spelling.
  it.each(["money", "json", "guid"] as const)("%s has no seed", (name) => {
    expect(serverInitSeed(prim(name))).toBeNull();
  });

  it("a collection is the empty collection", () => {
    expect(serverInitSeed({ kind: "array", element: prim("string") } as TypeIR)).toBe(
      "empty-collection",
    );
  });
});

describe("loom.unconstructible-server-field", () => {
  describe("REFUSED — the type has no absent value", () => {
    it.each([
      ["a protected money", "protected total: money"],
      ["an internal money", "internal total: money"],
      ["a protected value object", "protected price: Cost"],
      ["a protected enum", "protected tier: Tier"],
      ["a protected guid", "protected token: guid"],
    ] as const)("%s", async (_label, field) => {
      expect(await refusedFields(field)).toHaveLength(1);
    });
  });

  describe("ACCEPTED — the type has one, or the model supplies one", () => {
    it.each([
      ["a protected datetime (the placement-stamp idiom)", "protected placedAt: datetime"],
      ["a protected int counter", "protected loginCount: int"],
      ["an internal string", "internal adminNotes: string"],
      ["a protected decimal", "protected score: decimal"],
      ["a protected bool", "protected flagged: bool"],
      ["a protected collection", "protected tags: string[]"],
      ["a protected money WITH a default", 'protected total: money = money("0.00")'],
      ["an optional protected money", "protected total: money?"],
    ] as const)("%s", async (_label, field) => {
      expect(await refusedFields(field)).toEqual([]);
    });

    it("a protected money written by a stamp onCreate", async () => {
      expect(
        await refusedFields(
          'stamped total: money\n        stamp onCreate { total := money("0.00") }',
        ),
      ).toEqual([]);
    });
  });
});
