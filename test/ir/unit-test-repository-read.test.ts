import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

// A unit `test` has no repository, so a repository verb in one is refused; the
// same read in a context `test` runs against a store and stays admitted.

const sys = (member: string, contextMember = "") => `
system S {
  subdomain M { context C {
    aggregate Item {
      name: string
      sku: string
      unique (sku)
      create(name: string, sku: string) { name := name  sku := sku }
      ${member}
    }
    valueObject Tag { text: string }
    ${contextMember}
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] resources: [st] port: 8080 }
}`;

const ID = `"00000000-0000-0000-0000-000000000001"`;
const inTest = (body: string) => `test "t" { ${body} }`;

async function refusals(src: string): Promise<string[]> {
  const report = await validate(src);
  return report.diagnostics
    .filter((d) => d.code === "loom.aggregate-test-context")
    .map((d) => d.message);
}

// The suite a test becomes opens the repositories of its own context only.
describe("another context's aggregate in a test", () => {
  const two = (noteMember: string, contextMember: string) => `
system S {
  subdomain M {
    context P { aggregate Part has crud { sku: string } }
    context C {
      aggregate Note has crud { text: string  part: P.Part id? ${noteMember} }
      ${contextMember}
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  resource sp { for: P, kind: state, use: pg }
  deployable d { platform: node contexts: [C, P] resources: [st, sp] port: 8080 }
}`;
  const foreign = async (src: string) =>
    (await validate(src)).diagnostics.filter((d) => d.code === "loom.test-foreign-aggregate");

  it.each([
    ["a create", `let p = Part.create(sku: "a")`],
    ["a read", "let all = Part.all()"],
    ["a refusal", `expect(Part.create(sku: "a")).toThrow()`],
  ])("refuses %s, in a context test and in a unit test", async (_what, body) => {
    for (const src of [two("", inTest(body)), two(inTest(body), "")]) {
      const got = await foreign(src);
      expect(got.map((d) => d.severity)).toEqual(["error"]);
      expect(got[0]!.message).toContain("names 'Part', an aggregate of context 'P'");
    }
  });

  it("admits the context's own aggregates, and a foreign id", async () => {
    const own = inTest(`let n = Note.create(text: "hi", part: ${ID})  expect(n.text).toBe("hi")`);
    expect(await foreign(two("", own))).toEqual([]);
  });
});

describe("a repository read in a unit test", () => {
  it.each([
    ["Item.all", "let x = Item.all()"],
    ["Item.all", "expect(Item.all().count).toBe(0)"],
    ["Item.getById", `let x = Item.getById(${ID})`],
    ["Item.find", `let x = Item.find(${ID})`],
    ["Item.getBySku", `let x = Item.getBySku("a")`],
    ["Item.findBySku", `let x = Item.findBySku("a")`],
  ])("refuses %s in `%s`", async (call, body) => {
    const got = await refusals(sys(inTest(body)));
    expect(got).toHaveLength(1);
    expect(got[0]).toContain(`'${call}' reads a repository`);
  });

  it("refuses it in a value object's test", async () => {
    const got = await refusals(sys("", `test "t" for Tag { let x = Item.all() }`));
    expect(got).toHaveLength(1);
  });

  it("refuses a domain service that reads one, and admits one that does not", async () => {
    const services = `domainService Stock {
      operation held(): int { let all = Item.all()  return all.count }
      operation twice(n: int): int { return n * 2 }
      test "own" { expect(Stock.held()).toBe(0) }
    }`;
    const got = await refusals(sys(inTest("expect(Stock.held()).toBe(0)"), services));
    expect(got).toHaveLength(2);
    expect(got[0]).toContain("'Stock.held' reads a repository");
    expect(await refusals(sys(inTest("expect(Stock.twice(2)).toBe(4)"), services))).toHaveLength(1);
  });

  it("admits the factory", async () => {
    expect(await refusals(sys(inTest(`let x = Item.create({ name: "a", sku: "b" })`)))).toEqual([]);
  });

  it("admits a context test's read", async () => {
    expect(await refusals(sys("", `test "t" { let x = Item.all() }`))).toEqual([]);
  });
});
