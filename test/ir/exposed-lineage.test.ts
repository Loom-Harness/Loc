// `exposed(…)` and the lineage of a `provenanced` field: the waiver accepts the
// computed value, and a read serves the field with every input it names.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

async function found(fields: string, body: string, members = ""): Promise<(string | undefined)[]> {
  const loom = await buildLoomModel(`
system S {
  roles { hr }
  user { id: string  role: string }
  subdomain M {
    context C {
      aggregate P has crud {
        pay: int mask unless currentUser.role == hr
        rate: int
        ${fields}
        ${members}
        operation grade() { ${body} }
      }
    }
  }
}`);
  return validateLoomModel(loom)
    .filter((d) => d.code?.startsWith("loom.mask-"))
    .map((d) => (d.message.includes("not what it was computed from") ? "lineage" : d.code));
}

const BAND = "band: int provenanced = 0";
const OPEN = "loom.mask-exposed";

describe("a masked input of a provenanced field, accepted with `exposed(…)`", () => {
  it.each([
    ["the value", "band := exposed(pay)"],
    ["a choice by it", "band := exposed(pay > 100 ? 1 : 2)"],
    ["one operand", "band := rate + exposed(pay)"],
    ["a call's argument", "band := twice(exposed(pay))"],
    ["a local that holds it", "let p = pay  band := exposed(p * 2)"],
  ])("is refused: %s", async (_, body) => {
    const members = "function twice(n: int): int = n * 2";
    expect((await found(BAND, body, members)).sort()).toEqual(["lineage", OPEN]);
  });

  it("names the field, the reason and a way out", async () => {
    const loom = await buildLoomModel(`
system S { roles { hr }  user { id: string  role: string }
  subdomain M { context C { aggregate P has crud {
    pay: int mask unless currentUser.role == hr
    ${BAND}
    operation grade() { band := exposed(pay * 2) }
  } } } }`);
    const [refusal] = validateLoomModel(loom).filter((d) => d.code === "loom.mask-flow");
    expect(refusal!.message).toContain("'P.grade' writes the provenanced field 'P.band'");
    expect(refusal!.message).toContain("every caller would read 'P.pay' there");
    expect(refusal!.message).toContain("a field that is not `provenanced`");
  });

  it.each([
    ["the field is not provenanced", "band: int = 0", "band := exposed(pay * 2)"],
    ["no read serves the field", "band: int provenanced internal = 0", "band := exposed(pay * 2)"],
    [
      "the lineage names only a value already accepted",
      BAND,
      "let high = exposed(pay > 100)  band := high ? 1 : 2",
    ],
    [
      "the write only depends on a value already accepted",
      BAND,
      "if exposed(pay > 100) { band := 1 }",
    ],
  ])("is accepted when %s", async (_, field, body) => {
    expect(await found(field, body)).toEqual([OPEN]);
  });

  it("is accepted when a called function accepts the value, which the lineage does not list", async () => {
    const high = "function high(): bool = exposed(pay > 100)";
    expect(await found(BAND, "band := high() ? 1 : 2", high)).toEqual([OPEN]);
  });

  it("is accepted where the field carries the same mask, needed or not", async () => {
    const field = "band: int provenanced mask unless currentUser.role == hr";
    expect(await found(field, "band := exposed(pay * 2)")).toEqual([OPEN]);
  });

  it("needs no waiver where the field carries the same mask", async () => {
    const field = "band: int provenanced mask unless currentUser.role == hr";
    expect(await found(field, "band := pay * 2")).toEqual([]);
  });

  it("does not hide an `internal` input that shares the waiver", async () => {
    const fields = `risk: int internal = 0\n        ${BAND}`;
    const loom = await found(fields, "band := exposed(pay + risk)");
    expect(loom.sort()).toEqual(["lineage", OPEN, "loom.mask-flow"]);
  });
});
