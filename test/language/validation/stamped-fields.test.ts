// A `stamped` field and the `stamp` rule that sets it stand together: the rule
// sets nothing else but an `internal` field, and nothing else sets the field.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const model = (members: string, header = "", beside = "", inContext = "") => `system S {
  ${beside}
  subdomain D { context C {
    ${inContext}
    event Opened { order: Order id }
    aggregate Order ${header} { name: string  ${members} }
  } }
}`;

async function found(...args: Parameters<typeof model>): Promise<string[]> {
  const { diagnostics } = await parseString(model(...args), { validate: true });
  return diagnostics
    .filter((d) => /stamped|parse/.test(String(d.code)) || /stamped/.test(String(d.message)))
    .map((d) => `${d.code}@${d.range.start.line}: ${d.message}`);
}

const one = async (code: string, ...args: Parameters<typeof model>): Promise<string> => {
  const all = await found(...args);
  expect(all).toHaveLength(1);
  expect(all[0]).toMatch(new RegExp(`^${code.replaceAll(".", "\\.")}@`));
  return all[0]!;
};

describe("the target of a stamp", () => {
  it.each(["stamped", "internal", "token"])("may be %s", async (word) => {
    expect(await found(`${word} at: datetime  stamp onCreate { at := now() }`)).toEqual([]);
  });

  it.each(["", "immutable", "protected", "secret"])("may not be '%s'", async (word) => {
    const message = await one(
      "loom.stamp-target-not-stamped",
      `${word} at: datetime  stamp onCreate { at := now() }`,
    );
    expect(message).toContain(
      word === "secret"
        ? "replace 'secret' with 'internal'"
        : word
          ? `replace '${word}' with 'stamped'`
          : "write 'stamped at: …'",
    );
  });

  it("is judged on each aggregate a stamp of the context lands on", async () => {
    const stamp = `stamp onUpdate { name := "x" }`;
    expect(await one("loom.stamp-target-not-stamped", "", "", "", stamp)).toContain("'Order.name'");
  });

  it("is judged on the aggregate a capability's stamp lands on", async () => {
    const cap = `capability marks { stamp onCreate { mark := "x" } }`;
    // The field is the aggregate's: the error stands on it.
    const own = await one("loom.stamp-target-not-stamped", "\n mark: string", "is marks", cap);
    expect(own).toContain("The stamp of the capability 'marks' sets 'Order.mark'");
    expect(own).toContain("@6:");
    // Both come from capabilities: it stands on the aggregate, not on line 1.
    const both = await one(
      "loom.stamp-target-not-stamped",
      "",
      "is marked, marks",
      `capability marked { mark: string } ${cap}`,
    );
    expect(both).toContain("@5:");
    expect(await found("stamped mark: string", "is marks", cap)).toEqual([]);
  });
});

describe("the target of a stamp, further", () => {
  it.each([
    "",
    "protected",
  ])("is the field a concrete aggregate redeclares ('%s')", async (word) => {
    const base = `abstract aggregate Base { stamped at: datetime  stamp onCreate { at := now() } }`;
    const message = await one(
      "loom.stamp-target-not-stamped",
      `\n ${word} at: datetime`,
      "extends Base",
      "",
      base,
    );
    expect(message).toContain("'Order.at'");
    expect(message).toContain("@6:");
  });

  it("is a field the aggregate stores", async () => {
    const codes = async (members: string) =>
      (await parseString(model(members), { validate: true })).diagnostics.map((d) => d.code);
    expect(await codes("stamp onCreate { nope := 1 }")).toContain("loom.stamp-field-missing");
    expect(await codes('derived up: string = name  stamp onUpdate { up := "x" }')).toContain(
      "loom.stamp-field-missing",
    );
  });
});

describe("the writer of a `stamped` field", () => {
  const FIELD = "stamped at: datetime  stamp onCreate { at := now() }";

  it.each([
    ["an operation", "operation touch() { at := now() }"],
    ["an internal operation", "internal operation touch() { at := now() }"],
    ["a create", "create(name: string) { at := now() }"],
  ])("is not %s", async (_, body) => {
    const message = await one("loom.assign-to-stamped", `${FIELD}  ${body}`);
    expect(message).toContain("'protected'");
  });

  it("has to exist", async () => {
    expect(await one("loom.stamped-without-stamp", "stamped at: datetime")).toContain("Order.at");
    const cap = "capability seen { stamped at: datetime }";
    expect(await one("loom.stamped-without-stamp", "", "is seen", cap)).toContain("Order.at");
  });

  it("runs at creation, unless the field may be absent", async () => {
    const onUpdate = (type: string) => `stamped at: ${type}  stamp onUpdate { at := now() }`;
    expect(await one("loom.stamped-without-stamp", onUpdate("datetime"))).toContain("optional");
    expect(await found(onUpdate("datetime?"))).toEqual([]);
    expect(await found(`${onUpdate("datetime")}  stamp onCreate { at := now() }`)).toEqual([]);
  });

  it.each([
    "n := n + 1",
    "n := this.n + 1",
    "n += 1",
  ])("does not start from the field: %s", async (stmt) => {
    const message = await one(
      "loom.stamped-without-stamp",
      `stamped n: int  stamp onCreate, onUpdate { ${stmt} }`,
    );
    expect(message).toContain("n := 0");
  });

  it("counts from a start of its own", async () => {
    expect(
      await found("stamped n: int  stamp onCreate { n := 0 }  stamp onUpdate { n := n + 1 }"),
    ).toEqual([]);
  });

  it("may be the context, a base aggregate or a capability", async () => {
    expect(await found("stamped at: datetime", "", "", "stamp onCreate { at := now() }")).toEqual(
      [],
    );
    const base = `abstract aggregate Base { stamped at: datetime  stamp onCreate { at := now() } }`;
    expect(await found("", "extends Base", "", base)).toEqual([]);
    // An abstract base has no rows; the concrete one answers for its field.
    const bare = "abstract aggregate Base { stamped at: datetime }";
    expect(await one("loom.stamped-without-stamp", "", "extends Base", "", bare)).toContain(
      "'Order.at'",
    );
  });
});

describe("the place of a `stamped` field", () => {
  it("is no value object, part or record", async () => {
    for (const holder of ["valueObject V", "payload P"]) {
      const held = `${holder} { stamped at: datetime }`;
      expect(await one("loom.stamped-field-place", "", "", "", held)).toContain("here");
    }
    const part = "entity Line { stamped at: datetime }";
    expect(await one("loom.stamped-field-place", part)).toContain("'Line'");
  });

  it("is no event-sourced aggregate", async () => {
    const header = "persistedAs: eventLog";
    expect(await one("loom.stamped-field-place", "stamped at: datetime", header)).toContain(
      "apply",
    );
  });

  it("takes no default", async () => {
    const field = "stamped at: datetime = now()  stamp onCreate { at := now() }";
    expect(await one("loom.stamped-field-default", field)).toContain("stamp onCreate { at := … }");
  });
});

describe("a `protected` field", () => {
  it("is what operations change, and `has crud` leaves it out of both inputs", async () => {
    const src = model(
      'protected status: string = "new"  operation open() { status := "open" }',
      "has crud",
    );
    const { diagnostics } = await parseString(src, { validate: true });
    expect(diagnostics.filter((d) => d.severity === 1)).toEqual([]);
    const sent = await parseString(
      model('protected status: string = "new"  operation update(status: string) { patch(status) }'),
      { validate: true },
    );
    expect(sent.diagnostics.map((d) => d.code)).toContain("loom.operation-patch");
  });
});

describe("`managed`", () => {
  it("names the two words that replace it", async () => {
    const { errors } = await parseString(model("managed at: datetime"));
    expect(errors.join()).toMatch(/`protected at: …`.*`stamped at: …`/);
  });
});
