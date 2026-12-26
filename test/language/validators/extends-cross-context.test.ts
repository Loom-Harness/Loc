import { expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";

async function codes(contexts: string): Promise<(string | undefined)[]> {
  const { diagnostics } = await validate(
    `version 0\nsystem S { subdomain D { ${contexts} } subdomain E { context G { aggregate G1 { n: int } } } }`,
  );
  return diagnostics.map((d) => d.code).filter((c) => c?.startsWith("loom.extends-"));
}

it("a subtype lives in the context of its base", async () => {
  const base = "abstract aggregate Party { name: string }";
  const sub = "aggregate Person extends Party { age: int }";
  expect(await codes(`context C { ${base} } context F { ${sub} }`)).toEqual([
    "loom.extends-cross-context",
  ]);
  expect(await codes(`context C { ${base} ${sub} }`)).toEqual([]);
});
