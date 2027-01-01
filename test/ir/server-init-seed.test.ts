// The first value of a server-owned field is the model's to say: a default, the
// `create` body, or an optional type.  `loom.unconstructible-server-field`
// refuses the rest, whatever the type; only a collection starts empty by itself.
// The seed table is what a create factory writes until the real value arrives.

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

const refusedFields = (field: string): Promise<string[]> => refusedIn(SYS(field));

const refusedIn = async (source: string): Promise<string[]> =>
  (await refused(source)).map((d) => d.source ?? "");

async function refused(source: string) {
  const { model } = await parseString(source);
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.severity === "error" && d.code === CODE,
  );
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
  describe("REFUSED — nothing says the first value", () => {
    it.each([
      ["a protected money", "protected total: money"],
      ["an internal money", "internal total: money"],
      ["a protected value object", "protected price: Cost"],
      ["a protected enum", "protected tier: Tier"],
      ["a protected guid", "protected token: guid"],
      ["a protected datetime", "protected placedAt: datetime"],
      ["a protected int counter", "protected loginCount: int"],
      ["an internal string", "internal adminNotes: string"],
      ["a protected decimal", "protected score: decimal"],
      ["a protected bool", "protected flagged: bool"],
      ["a token of the author's", "token revision: int"],
    ] as const)("%s", async (_label, field) => {
      expect(await refusedFields(field)).toHaveLength(1);
    });
  });

  it("the message offers the create body only to an aggregate that has a create", async () => {
    const own = SYS("protected loginCount: int");
    const none = own.replace("aggregate Account has crud {", "aggregate Account {");
    expect(none).not.toBe(own);
    expect((await refused(own))[0]!.message).toContain("body of the 'create'");
    expect((await refused(none))[0]!.message).not.toContain("body of the 'create'");
  });

  it("the message does not offer `?` to a token, which is never null", async () => {
    const message = async (field: string) => (await refused(SYS(field)))[0]!.message;
    expect(await message("protected revision: int")).toContain("make it optional");
    expect(await message("token revision: int")).toContain("give it a default".slice(1));
    expect(await message("token revision: int")).not.toContain("optional");
  });

  describe("ACCEPTED — the model says it", () => {
    it.each([
      ["a datetime with a default", "protected placedAt: datetime = now()"],
      ["a counter with a default", "protected loginCount: int = 0"],
      ["a token with a default", "token revision: int = 0"],
      ["a bool with a default", "internal flagged: bool = false"],
      ["a money with a default", 'protected total: money = money("0.00")'],
      ["an optional money", "protected total: money?"],
      ["an optional datetime", "protected placedAt: datetime?"],
      ["a collection, which starts empty", "protected tags: string[]"],
    ] as const)("%s", async (_label, field) => {
      expect(await refusedFields(field)).toEqual([]);
    });

    it("a money written by a stamp onCreate", async () => {
      expect(
        await refusedFields(
          'stamped total: money\n        stamp onCreate { total := money("0.00") }',
        ),
      ).toEqual([]);
    });

    it("a stamped field without a rule, which `loom.stamped-without-stamp` reports", async () => {
      expect(await refusedFields("stamped openedAt: datetime")).toEqual([]);
    });

    it("a counter the create body assigns", async () => {
      const crud = "aggregate Account has crud {";
      const own = SYS(
        "protected loginCount: int\n        create(email: string) { loginCount := 1 }",
      );
      expect(own).toContain(crud);
      expect(await refusedIn(own.replace(crud, "aggregate Account {"))).toEqual([]);
    });

    it("the built-in capabilities say theirs", async () => {
      const src = SYS("").replace(
        "aggregate Account has crud {",
        "aggregate Account is softDeletable, timestamped, optimisticallyConcurrent has crud {",
      );
      expect(src).toContain("is softDeletable");
      expect(await refusedIn(src)).toEqual([]);
    });
  });
});
