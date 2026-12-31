// A member of a `T?` value is refused unless the value is narrowed: one rule
// for a field read, a scalar property, an intrinsic call and a collection op.

import { describe, expect, it } from "vitest";
import { lspCodes } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";

const sys = (members: string) => `
system Demo {
  subdomain S {
    context C {
      valueObject Addr { city: string }
      aggregate R has crud {
        name: string
        note: string?
        tags: string[]?
        addr: Addr?
        contains seal: Seal?
        entity Seal { mark: string }
        ${members}
      }
    }
  }
}`;

async function codes(members: string): Promise<string[]> {
  const { diagnostics } = await parseString(sys(members), { validate: true });
  return lspCodes(diagnostics);
}

const NULLABLE = "loom.nullable-receiver";

describe("loom.nullable-receiver", () => {
  it.each([
    ["a scalar property", "derived len: int = note.length"],
    ["an intrinsic call", "derived up: string = note.toUpper()"],
    ["a value-object field", "derived city: string = addr.city"],
    ["a contained part's field", "derived mark: string = seal.mark"],
    ["a collection op", "derived n: int = tags.count"],
    ["a field read through `this`", "derived len: int = this.note.length"],
  ])("refuses %s on a `T?` receiver", async (_what, member) => {
    expect(await codes(member)).toEqual([NULLABLE]);
  });

  it.each([
    ["a guarded name", "derived len: int = note != null ? note.length : 0"],
    ["a guarded `this` path", "derived len: int = this.note != null ? this.note.length : 0"],
    ["a guarded value-object read", 'derived city: string = addr != null ? addr.city : ""'],
    ["a guarded contained part", 'derived mark: string = seal != null ? seal.mark : ""'],
    ["an optional part cleared with null", "operation unseal() { seal := null }"],
    ["the null branch of `== null`", "derived len: int = note == null ? 0 : note.length"],
    ["a later `&&` operand", "derived some: bool = note != null and note.length > 0"],
    ["a later `||` operand", "invariant note == null or note.length <= 10"],
    [
      "a ternary on an `&&` condition",
      'derived up: string = note != null and name != "" ? note.toUpper() : ""',
    ],
  ])("admits %s", async (_what, member) => {
    expect(await codes(member)).toEqual([]);
  });

  it.each([
    ["an earlier `&&` operand", "derived some: bool = note.length > 0 and note != null"],
    ["an `||` operand after `!= null`", "derived some: bool = note != null or note.length > 0"],
    [
      "the else branch of an `&&` condition",
      'derived up: string = note != null and name != "" ? "" : note.toUpper()',
    ],
  ])("does not narrow %s", async (_what, member) => {
    expect(await codes(member)).toEqual([NULLABLE]);
  });

  // A bare call changes the aggregate only when it names an operation.
  it.each([
    [
      "a duration",
      "function due(t: datetime): datetime? = limit != null ? t + minutes(limit) : null",
    ],
    [
      "a function",
      "function twice(n: int): int = n * 2  derived d: int = limit != null ? twice(limit) : 0",
    ],
    [
      "a function between the test and the use",
      'function ok(): bool = name != ""  derived some: bool = note != null and ok() and note.length > 0',
    ],
  ])("narrows across %s", async (_what, member) => {
    expect(await codes(`limit: int?  ${member}`)).toEqual([]);
  });

  it("does not narrow across an operation inherited from a base aggregate", async () => {
    const src = `
system Demo { subdomain S { context C {
  abstract aggregate Base { note: string?  operation wipe(): bool { note := null  return true } }
  aggregate R extends Base has crud { derived some: bool = note != null and wipe() and note.length > 0 }
} } }`;
    const { diagnostics } = await parseString(src, { validate: true });
    expect(lspCodes(diagnostics)).toContain(NULLABLE);
  });

  it("does not narrow across an operation call between the test and the use", async () => {
    expect(
      await codes(`
        operation bump(): bool { note := null  return true }
        derived some: bool = note != null and bump() and note.length > 0`),
    ).toContain(NULLABLE);
  });

  it("does not narrow a different path than the one the guard tests", async () => {
    expect(await codes('derived city: string = note != null ? addr.city : ""')).toEqual([NULLABLE]);
  });

  it("leaves a member that does not exist to the member checks", async () => {
    const c = await codes('derived x: string = note.totallyMadeUp("")');
    expect(c).toContain("loom.intrinsic-unknown");
    expect(c).not.toContain(NULLABLE);
  });

  it("does not count a test matcher as a dereference", async () => {
    const c = await codes(`
      test "a supplied optional survives" {
        let r = R.create(name: "n", note: "kept")
        expect(r.note).toBe("kept")
      }`);
    expect(c).not.toContain(NULLABLE);
  });

  it("reports one diagnostic per chain", async () => {
    expect(await codes("derived len: int = addr.city.length")).toEqual([NULLABLE]);
  });
});

describe("loom.nullable-receiver in a frontend body", () => {
  const ui = (body: string) => `
system Demo {
  subdomain S {
    context C {
      valueObject Addr { city: string }
      aggregate R is optimisticallyConcurrent, has crud { name: string  note: string?  addr: Addr? }
    }
  }
  api A has routes(of: S)
  ui Web {
    component P(r: R) { body: Stack { ${body} } }
  }
}`;
  const uiCodes = async (body: string) =>
    lspCodes((await parseString(ui(body), { validate: true })).diagnostics);

  it("admits a field read off a nullable value object — the frontends spell it `?.`", async () => {
    expect(await uiCodes("Text { r.addr.city }")).toEqual([]);
  });

  it("still refuses a call on a nullable receiver", async () => {
    expect(await uiCodes("Text { r.addr.city }, Text { r.note.toUpper() }")).toEqual([NULLABLE]);
  });
});

describe("a text test over an optional column in a query condition", () => {
  const query = async (condition: string): Promise<string[]> => {
    const { diagnostics } = await parseString(
      `
system Demo { subdomain S { context C {
  aggregate R has crud { name: string  note: string?  size: int? }
  ${condition}
} } }`,
      { validate: true },
    );
    return lspCodes(diagnostics);
  };

  it.each([
    ["a criterion", "criterion A(q: string) of R = this.note.contains(q)"],
    ["its negation", "criterion A(q: string) of R = not this.note.contains(q)"],
    ["a prefix test", "criterion A(q: string) of R = note.startsWith(q)"],
    ["a computed column", "criterion A(q: string) of R = not this.note.toLower().contains(q)"],
    ["a retrieval", "retrieval A(q: string) of R { where not this.note.contains(q) }"],
    [
      "a projection",
      "projection A(q: string) { name: string from R as o where not o.note.contains(q) select name = o.name }",
    ],
  ])("needs no guard in %s", async (_label, condition) => {
    expect(await query(condition)).not.toContain(NULLABLE);
  });

  it.each([
    [
      "a projection's select",
      "projection A(q: string) { hit: bool from R as o select hit = o.note.contains(q) }",
    ],
    ["an optional parameter", "criterion A(q: string?) of R = q.contains(this.name)"],
    ["a test no database makes", "criterion A(q: string) of R = this.note.endsWith(q)"],
  ])("still needs one in %s", async (_label, condition) => {
    expect(await query(condition)).toContain(NULLABLE);
  });
});

// A page holds a masked field as the api answers it: null to a caller who may not
// see it.  The guarded reads compile in `test/behavioral/public-pages-ui.ddd`.
describe("loom.nullable-receiver on a masked field in a page", () => {
  const page = (body: string) => `
system Demo {
  roles { admin }
  user { id: string  role: string }
  subdomain S {
    context C has handlers {
      aggregate Note has crud {
        code: string mask unless currentUser.role == admin
        words: string[] mask unless currentUser.role == admin
        paid: bool mask unless currentUser.role == admin
        plain: string
        derived size: string = string(words.count)
        derived twice: string = size + size
        function shout(): string = code.toUpper()
      }
    }
  }
  api A has routes(of: S)
  ui W { page Own(id: Note id) { route: "/own/:id" body: QueryView { of: A.getNoteById(id: id), data: x => ${body} } } }
}`;
  const found = async (body: string) => {
    const { diagnostics } = await parseString(page(body), { validate: true });
    return diagnostics.filter((d) => d.severity === 1).map((d) => d.message);
  };

  it.each([
    ["an intrinsic call", "Text { x.code.toUpper() }", "code"],
    ["a count", "Text { `{x.words.count}` }", "words"],
    ["a filtered list", 'For { each: x.words.where(w => w != "a"), w => Text { w } }', "words"],
    ["a derived value over a masked field", "Text { x.size.toUpper() }", "size"],
    ["a derived value over that one", "Text { x.twice.toUpper() }", "twice"],
  ])("refuses %s", async (_name, body, field) => {
    const errors = await found(body);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`'${field}' is masked`);
  });

  it.each([
    ["a guarded call", 'Text { x.code != null ? x.code.toUpper() : "" }'],
    ["a fallback", 'Text { (x.code ?? "").toUpper() }'],
    ["the words of a list, joined", 'Text { x.words.join(", ") }'],
    ["a list, row by row", "For { each: x.words, w => Text { w } }"],
    ["a masked yes or no", 'Text { x.paid ? "yes" : "no" }'],
    ["a field without a mask", "Text { x.plain.toUpper() }"],
  ])("admits %s", async (_name, body) => {
    expect(await found(body)).toEqual([]);
  });
});
