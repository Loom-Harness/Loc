import { describe, expect, it } from "vitest";
import { COLLECTION_OP_SIGNATURES } from "../../src/util/collection-ops.js";
import { validate } from "../_helpers/versioned.js";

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
        tags: string[]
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

// What each op accepts, written here independently of the catalogue: a row
// loosened in src/util/collection-ops.ts disagrees with this table and fails.
// `fewer` is the longest argument list that misses one, where the op needs any.
const OPS: Record<string, { most: string[]; fewer?: string[] }> = {
  count: { most: [] },
  sum: { most: ["x => x"] },
  all: { most: ["x => x > 0"], fewer: [] },
  any: { most: ["x => x > 0"] },
  where: { most: ["x => x > 0"], fewer: [] },
  first: { most: [] },
  firstOrNull: { most: [] },
  contains: { most: ["1"], fewer: [] },
  map: { most: ["x => x"], fewer: [] },
  sortBy: { most: ["x => x", "true"], fewer: [] },
  distinct: { most: [] },
  take: { most: ["1"], fewer: [] },
  skip: { most: ["1"], fewer: [] },
  join: { most: ['","'], fewer: [] },
  min: { most: ["x => x"], fewer: [] },
  max: { most: ["x => x"], fewer: [] },
  avg: { most: ["x => x"] },
};

const call = (name: string, args: readonly string[]) =>
  model(`function f(): bool { let r = nums.${name}(${args.join(", ")}) return true }`);

describe("collection-op signatures", () => {
  it("covers every op in the catalogue", () => {
    expect(Object.keys(OPS).sort()).toEqual(COLLECTION_OP_SIGNATURES.map((o) => o.name).sort());
  });

  it.each(Object.entries(OPS))("refuses one argument more than '%s' reads", async (name, op) => {
    expect(await codes(call(name, [...op.most, "1"]))).toContain("loom.intrinsic-arity");
  });

  it.each(
    Object.entries(OPS).filter(([, op]) => op.fewer),
  )("refuses one argument fewer than '%s' needs", async (name, op) => {
    expect(await codes(call(name, op.fewer!))).toContain("loom.intrinsic-arity");
  });

  it.each(Object.entries(OPS))("accepts '%s' at the arity it reads", async (name, op) => {
    const got = await codes(call(name, op.most));
    expect(got.filter((c) => c?.startsWith("loom.intrinsic-"))).toEqual([]);
  });

  it.each([
    "all",
    "any",
    "where",
    "contains",
    "map",
    "sortBy",
    "take",
    "skip",
    "join",
  ])("refuses '%s' written without its parentheses", async (name) => {
    expect(await codes(model(`function f(): bool { let r = nums.${name} return true }`))).toContain(
      "loom.intrinsic-arity",
    );
  });

  it.each([
    ["a value where a predicate is read", `nums.where(true)`, "loom.intrinsic-arg-type"],
    ["a string count", `nums.take("1")`, "loom.intrinsic-arg-type"],
    ["a number as separator", `tags.join(1)`, "loom.intrinsic-arg-type"],
    ["a value that is not the element", `nums.contains("a")`, "loom.intrinsic-arg-type"],
    [
      "a branch that is not the element",
      `nums.contains(1 > 0 ? 1 : "a")`,
      "loom.intrinsic-arg-type",
    ],
    ["a named argument", `nums.where(pred: x => x > 1)`, "loom.intrinsic-named-arg"],
  ])("refuses %s", async (_what, expr, code) => {
    expect(await codes(model(`function f(): bool { let r = ${expr} return true }`))).toContain(
      code,
    );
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
      model(
        "",
        `      query Q { xs: int[] }  queryHandler Q(q: Q): int { return q.xs.first(x => x > 1) }`,
      ),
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
        derived b: bool = nums.any() and nums.any(x => x > 1) and nums.all(x => x > 1) and nums.contains(1)
        derived c: int = nums.first() + nums.sum() + nums.sum(x => x)
        derived e: int[] = nums.map(x => x).sortBy(x => x, true).distinct().take(1).skip(0)`);
    expect(await codes(src)).toEqual([]);
  });

  it("reports an argument that does not resolve at its own name only", async () => {
    const found = await errors(model("derived d: int = tags.take(nope).count"));
    expect(found.map((e) => e.message)).toEqual([expect.stringContaining("Unknown name 'nope'")]);
  });
});
