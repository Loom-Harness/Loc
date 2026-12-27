// The access word of a field stands in front of it (`internal note: string`),
// at most one, on the field's own line.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isProperty } from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { parseString } from "../../_helpers/parse.js";

const model = (members: string) =>
  `system S { subdomain D { context C { aggregate A is optimisticallyConcurrent {\n${members}\n} } } }`;

async function read(src: string) {
  const { model, diagnostics } = await parseString(src);
  return {
    model,
    fields: [...AstUtils.streamAllContents(model)]
      .filter(isProperty)
      .filter((p) => p.$cstNode)
      .map((p) => (p.access ? `${p.access} ${p.name}` : p.name)),
    codes: diagnostics.filter((d) => d.severity === 1).map((d) => String(d.code)),
    messages: diagnostics.map((d) => String(d.message)).join("\n"),
  };
}

// Spelled apart, so that a rewrite of the models leaves the old form here alone.
const BEHIND = "internal";

describe("the access word in front of a field", () => {
  it("marks the field after it, also one named by such a word", async () => {
    const r = await read(
      model(`note: string
internal internal: string
managed secret: int
token: string
immutable slug: string sensitive(pii) of this = "" check slug != ""`),
    );
    expect(r.messages).not.toMatch(/Expecting|Unexpected/);
    expect(r.fields).toEqual([
      "note",
      "internal internal",
      "managed secret",
      "token",
      "immutable slug",
    ]);
  });

  it("stands so in every record, and on an adapter's parameter", async () => {
    const r = await read(`system S { subdomain D { context C {
      valueObject V { city: string  secret phone: string }
      event E { note: string, internal batch: int }
      command K { secret pin: string }
      port P { read ask(q: string): string }
    } }
    adapter Http(secret key: string, retries: int?) for C.P;
    }`);
    expect(r.fields).toEqual(["city", "secret phone", "note", "internal batch", "secret pin"]);
    expect(printStructural(r.model.members[0]!)).toContain(
      "Http(secret key: string, retries: int?)",
    );
  });

  for (const [what, member] of Object.entries({
    "behind the type": `note: string ${BEHIND}`,
    "behind the type in a list": `note: string ${BEHIND}, n: int`,
    twice: "internal secret note: string",
  }))
    it(`does not parse ${what}`, async () => {
      expect((await read(model(member))).messages).toMatch(/Expecting|Unexpected/);
    });

  it("on the line above its field is an error, not that field's word in silence", async () => {
    const r = await read(model(`note: string ${BEHIND}\ntotal: int = 0`));
    expect(r.codes).toEqual(["loom.field-access-line"]);
    expect(r.messages).toContain("Write 'internal total: …'");
  });

  it("holds across a comment, and for `private operation`", async () => {
    const field = await read(model("internal // why\nnote: string"));
    expect(field.codes).toEqual(["loom.field-access-line"]);
    const operation = await read(model("private\noperation go() { }"));
    expect(operation.codes).toEqual(["loom.field-access-line"]);
    expect(operation.messages).toContain("Write 'private operation go(…)'");
  });

  it("asks nothing of a member a macro wrote", async () => {
    const src = `system S { subdomain D { context C {
      aggregate A is timestamped, softDeletable, optimisticallyConcurrent has crud { note: string }
    } } }`;
    const { model: tree, codes } = await read(src);
    const written = [...AstUtils.streamAllContents(tree)]
      .filter(isProperty)
      .filter((p) => p.access);
    expect(written.length).toBeGreaterThan(2);
    expect(codes).not.toContain("loom.field-access-line");
  });

  it("prints first, with a long rule on a line of its own", async () => {
    const src = model(`immutable cost: money provenanced = 1 mask unless currentUser.role == hr
immutable username: string check usernameIs3To250: username.length >= 3 && username.length <= 250`);
    const printed = printStructural((await read(src)).model.members[0]!);
    expect(printed).toContain(
      "immutable cost: money provenanced = 1 mask unless currentUser.role == hr\n",
    );
    expect(printed).toMatch(
      /( +)immutable username: string\n\1 {2}check usernameIs3To250: username\.length >= 3/,
    );
    expect(printStructural((await read(printed)).model.members[0]!)).toBe(printed);
  });
});
