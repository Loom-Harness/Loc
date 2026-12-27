// `loom.reserved-member-name` (D-TARGET-RESERVED-NAMES) — `constructor`,
// `__proto__`, `toString` and their siblings are members of every JavaScript
// object, so no model member may take them.  Refused alike on every platform; names that only look close are admitted.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/index.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

const CODE = "loom.reserved-member-name";

const model = (members: string, platform = "node") => `
system S {
  subdomain Sub { context C has handlers {
    aggregate Holder has crud { label: string }
${members}
  } }
  api A has routes(of: Sub)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)} contexts: [C] dataSources: [st] serves: A port: 4000 }
}`;

/** The refused members, as the message names them. */
async function refused(source: string): Promise<string[]> {
  const { diagnostics } = await parseString(source);
  return diagnostics
    .filter((d) => d.code === CODE)
    .map((d) => String(d.message).split(" takes ")[0] as string);
}

const positions = (n: string): Record<string, string> => ({
  [`field '${n}'`]: `aggregate X has crud { name: string  ${n}: string? }`,
  [`derived '${n}'`]: `aggregate X has crud { name: string  derived ${n}: string = name }`,
  [`operation '${n}'`]: `aggregate X has crud { name: string  operation ${n}() { name := "a" } }`,
  [`function '${n}'`]: `aggregate X has crud { name: string  function ${n}(): string { return name } }`,
  [`parameter '${n}'`]: `aggregate X has crud { name: string  operation go(${n}: string) { name := ${n} } }`,
});

const RECORDS: Record<string, (n: string) => string> = {
  "an entity part": (n) => `aggregate X { name: string  entity P { ${n}: string }  ps: P[] }`,
  "a value object": (n) => `valueObject V { ${n}: string }`,
  "an event": (n) => `event E { ${n}: string }`,
  "a payload record": (n) => `payload R { ${n}: string }`,
};

describe("validator: loom.reserved-member-name", () => {
  for (const name of [
    "constructor",
    "__proto__",
    "toString",
    "valueOf",
    "hasOwnProperty",
    "toLocaleString",
    "isPrototypeOf",
    "propertyIsEnumerable",
  ]) {
    for (const [subject, member] of Object.entries(positions(name)))
      it(`refuses ${subject}`, async () => {
        expect(await refused(model(`    ${member}`))).toEqual([subject]);
      });
    for (const [where, member] of Object.entries(RECORDS))
      it(`refuses '${name}' as a field of ${where}`, async () => {
        expect(await refused(model(`    ${member(name)}`))).toEqual([`field '${name}'`]);
      });
    it(`refuses a domain-service operation '${name}'`, async () => {
      const svc = `domainService Sv { operation ${name}(v: int): int { return v } }`;
      expect(await refused(model(`    ${svc}`))).toEqual([`operation '${name}'`]);
    });
  }

  it("refuses it on every backend alike", async () => {
    for (const p of ["node", "dotnet", "java", "python", "elixir"])
      expect(await refused(model("    event E { constructor: string }", p)), p).toEqual([
        "field 'constructor'",
      ]);
  });

  it("refuses an enum value `__proto__`, and admits `constructor` there", async () => {
    expect(await refused(model("    enum K { __proto__, other }"))).toEqual([
      "enum value '__proto__'",
    ]);
    expect(await refused(model("    enum K { constructor, other }"))).toEqual([]);
  });

  it("admits `prototype` everywhere, and a function's own parameter `constructor`", async () => {
    const all = Object.values(positions("prototype")).map((m, i) => m.replace("X", `X${i}`));
    const own =
      "aggregate Fn has crud { name: string  function f(constructor: string): string { return constructor } }";
    const { errors } = await parseString(model([...all, own].join("\n")), { validate: true });
    expect(errors).toEqual([]);
  });
});
