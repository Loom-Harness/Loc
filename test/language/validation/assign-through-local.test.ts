// Writes and rebindings the language refuses: an assignment whose head is a
// local (`loom.assign-to-local`), a write through a local that holds a part
// and is no reference to it (`loom.assign-through-local`), and a `let` that rebinds a name
// already bound in its body (`loom.duplicate-let`).

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const model = (members: string) => `
system R { subdomain S { context C {
  enum St { Open, Done }
  aggregate Case has crud {
    title: string
    status: St
    contains tasks: Task[]
${members}
    entity Task { code: string  status: St }
  }
} } }
`;

async function codes(src: string): Promise<string[]> {
  const { diagnostics } = await parseString(src, { validate: true });
  return diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => String((d as { code?: unknown }).code ?? d.message));
}

describe("an assignment writes a member, never a local", () => {
  it("refuses a head that is a `let` or a parameter", async () => {
    expect(await codes(model("operation t() { let x = 1\n x := 2 }"))).toEqual([
      "loom.assign-to-local",
    ]);
    expect(await codes(model('operation u(n: string) { n := "a" }'))).toEqual([
      "loom.assign-to-local",
    ]);
  });

  it("refuses a write through a local holding a part picked out of a list", async () => {
    const src = model(`operation finish(code: string) {
      precondition tasks.any(t => t.code == code)
      let task = tasks.where(t => t.code == code).first
      task.status := Done
    }`);
    expect(await codes(src)).toEqual(["loom.assign-through-local"]);
  });

  // An `apply` and a projection's `on` fold an event into the row: same rules, no operation.
  const stream = (body: string): string => `
system R { subdomain S { context C {
  event Opened { van: Van id  plate: string }
  aggregate Van persistedAs: eventLog {
    plate: string
    total: int
    derived twice: int = total * 2
    contains stock: Line[]
    entity Line { sku: string  qty: int }
    create open(plate: string) { emit Opened { van: id, plate: plate } }
    apply(e: Opened) { plate := e.plate  total := 0  ${body} }
  }
} } }`;
  const fold = (body: string): string => `
system R { subdomain S { context C {
  event Opened { van: Van id  plate: string }
  aggregate Van has crud { plate: string  operation go() { emit Opened { van: id, plate: plate } } }
  projection VanBoard key: van {
    van: Van id
    plate: string
    on(e: Opened) by e.van { ${body} }
  }
} } }`;

  it.each([
    ["for s in stock.where(s => s.sku == e.plate) { s.qty += 1 }", "loom.assign-through-local"],
    ["let l = stock.where(s => s.sku == e.plate).first  l.qty := 2", "loom.assign-through-local"],
    [`e.plate := "x"`, "loom.assign-through-local"],
    ["let y = 1  y := 2", "loom.assign-to-local"],
    ["id := e.van", "loom.assign-to-id"],
    ["twice := 4", "loom.assign-to-derived"],
    [`plate += "x"`, "loom.collection-mutation-non-collection"],
  ])("holds an `apply` to them: %s", async (body, code) => {
    expect(await codes(stream(body))).toEqual([code]);
  });

  it("lets an `apply` change each part in turn", async () => {
    const body = "for s in stock { if s.sku == e.plate { s.qty += 1 } }";
    expect(await codes(stream(body))).toEqual([]);
  });

  it("holds a projection's `on` to them", async () => {
    expect(await codes(fold("plate := e.plate"))).toEqual([]);
    expect(await codes(fold(`e.plate := "x"`))).toEqual(["loom.assign-through-local"]);
    expect(await codes(fold("let y = 1  y := 2"))).toEqual(["loom.assign-to-local"]);
  });

  it("accepts a head that names a member, even when a local shadows it", async () => {
    expect(await codes(model("operation r(title: string) { title := title }"))).toEqual([]);
    expect(await codes(model('operation s() { let title = "x"\n this.title := title }'))).toEqual(
      [],
    );
  });
});

describe("a `let` binds a name once per body", () => {
  it("refuses a `let` rebinding an earlier `let` in its block (#4793)", async () => {
    expect(await codes(model("operation v() { let y = 1\n let y = 2 }"))).toEqual([
      "loom.duplicate-let",
    ]);
  });

  it("refuses a `let` shadowing an enclosing `let` or a parameter", async () => {
    const nested = model(`operation w() { let n = 1
      if n == 1 { let n = 2
        title := "x" } }`);
    expect(await codes(nested)).toEqual(["loom.duplicate-let"]);
    const param = model(`operation p(code: string) { let code = "b"
      title := code }`);
    expect(await codes(param)).toEqual(["loom.duplicate-let"]);
  });

  it("accepts the same name in sibling branches and a `let` named like a member", async () => {
    const siblings = model(`operation q(code: string) {
      if code == "a" { let n = 1
        title := "a" } else { let n = 2
        title := "b" } }`);
    expect(await codes(siblings)).toEqual([]);
    expect(await codes(model('operation m() { let title = "x"\n this.title := title }'))).toEqual(
      [],
    );
  });

  it("covers workflow and handler bodies", async () => {
    const src = `
system R { subdomain S { context C {
  aggregate Case is optimisticallyConcurrent, has crud { title: string  operation t(n: string) { title := n } }
  command H { c: Case id }
  commandHandler H(cmd: H) { let k = Case.get(cmd.c)
    let k = Case.get(cmd.c)
    k.t("a") }
  command TCase { id: Case id  n: string }
  commandHandler TCase(cmd: TCase) {
    let o = Case.get(cmd.id)
    o.t(cmd.n)
  }

  workflow W { create(c: Case id, k: Case id) { let c = 3
    send TCase { id: k, n: "b" } } }
} } }`;
    expect(await codes(src)).toEqual(["loom.duplicate-let", "loom.duplicate-let"]);
  });
});
