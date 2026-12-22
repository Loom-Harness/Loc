import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { COLLECTION_OP_SIGNATURES } from "../../src/util/collection-ops.js";

// Lowering and every renderer read only the arguments a collection op declares,
// so an extra one validates and answers as if it were absent: `xs.first(pred)`
// hands every row the first element.  `loom.intrinsic-arity` refuses it, from
// the bounds in src/util/collection-ops.ts.

const model = (member: string, context = ""): string => `
system M {
  subdomain D {
    context C has handlers {
      aggregate Item has crud {
        name: string
        nums: int[]
        cur: Currency
        ${member}
      }
${context}
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
}
`;

async function errors(src: string): Promise<{ code?: string; message: string }[]> {
  const r = await validate(src);
  return r.diagnostics.filter((d) => d.severity === "error");
}

const codes = async (src: string) => (await errors(src)).map((e) => e.code);

describe("collection-op arity", () => {
  it.each(COLLECTION_OP_SIGNATURES)("refuses one argument more than '$name' reads", async ({
    name,
    max,
  }) => {
    const args = Array.from({ length: max + 1 }, () => "x => x > 0").join(", ");
    const got = await codes(
      model(`derived d: bool = nums.${name}(${args}) == nums.${name}(${args})`),
    );
    expect(got).toContain("loom.intrinsic-arity");
  });

  it("names 'where(pred).first' as the fix", async () => {
    const [e] = await errors(model(`derived d: int = nums.first(x => x > 1)`));
    expect(e?.code).toBe("loom.intrinsic-arity");
    expect(e?.message).toContain(".where(pred).first");
  });

  it.each([
    ["an operation body", model(`operation o() { let a = nums.first(x => x > 1) }`)],
    ["a function", model(`function f(): int = nums.count(x => x > 1)`)],
    ["an invariant", model(`invariant nums.firstOrNull(x => x > 0) != 3`)],
    ["a criterion", model("", `      criterion K of Item = nums.count(3) > 0`)],
    [
      "a handler body",
      model("", `      queryHandler Q(xs: int[]): int { return xs.first(x => x > 1) }`),
    ],
    [
      "a domain service",
      model(
        "",
        `      domainService S { operation g(xs: int[]): int { return xs.first(x => x > 1) } }`,
      ),
    ],
    ["a length call", model(`derived d: int = nums.length(3)`)],
    ["a 'zero:' on a sum that is not Money", model(`derived d: int = nums.sum(zero: 5)`)],
    ["a second argument to Money.zero", model(`derived d: Money = Money.zero(cur, "x")`)],
  ])("refuses it in %s", async (_where, src) => {
    expect(await codes(src)).toEqual(["loom.intrinsic-arity"]);
  });

  it("refuses a sortBy descending flag that is not a literal", async () => {
    expect(await codes(model(`function f(d: bool): int[] = nums.sortBy(x => x, d)`))).toEqual([
      "loom.intrinsic-arg-type",
    ]);
  });

  it("accepts every op at the arity it reads", async () => {
    const src = model(`derived a: int = nums.where(x => x > 1).count
        derived b: bool = nums.any() && nums.any(x => x > 1) && nums.all(x => x > 1) && nums.contains(1)
        derived c: int = nums.first() + nums.sum() + nums.sum(x => x)
        derived e: int[] = nums.map(x => x).sortBy(x => x, true).distinct().take(1).skip(0)`);
    expect(await codes(src)).toEqual([]);
  });
});
