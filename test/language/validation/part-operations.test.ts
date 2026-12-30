// An operation declared on an entity part: who calls it, and what is refused
// (docs/language-reference/06-behavior-and-statements.md → "Operations of a part").

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";

interface Parts {
  /** Members of the aggregate, of its part `Line`, and of the context. */
  root?: string;
  line?: string;
  context?: string;
  platform?: string;
  kind?: string;
}

const model = ({ root = "", line = "", context = "", platform = "node", kind = "" }: Parts) => `
system S {
  roles { clerk }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D { context C has handlers {
  event Done { order: Order id }
  error TooFew { left: int }
  aggregate Order ${kind || "has crud"} {
    name: string  open: bool
    contains lines: Line[]
    contains bill: Bill?
    entity Bill { city: string  operation move(to: string) { city := to } }
    entity Mark { text: string  operation rename(s: string) { text := s } }
    entity Line {
      qty: int  note: string?
      contains marks: Mark[]
      operation change(q: int) { qty := q }
      ${line}
    }
    function big(n: int): bool = n > 5
    operation rootOp(q: int) { open := q > 1 }
    ${root}
  }
  aggregate Other has crud { label: string }
  ${context}
} }
  api A has routes(of: D) { httpStatus TooFew -> 422 }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform}, ${platform === "elixir" ? "design: coreComponents, " : ""}contexts: [C], dataSources: [st], serves: A, port: 4000, auth: required }
}
language Domain { term Order { plural: Orders } term Other { plural: Others } }`;

/** The errors of the first phase that has any. */
async function errors(parts: Parts) {
  const { model: ast, diagnostics } = await parseString(model(parts), { validate: true });
  const first = diagnostics.filter((d) => d.severity === 1);
  if (first.length > 0) return first.map((d) => ({ code: d.code, message: String(d.message) }));
  return validateLoomModel(enrichLoomModel(lowerModel(ast)))
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code, message: d.message }));
}
const codes = async (parts: Parts) => (await errors(parts)).map((e) => e.code);

describe("a call of a part operation", () => {
  it.each<[string, Parts]>([
    [
      "on a part taken by its id",
      { root: "operation x(l: Line id) { let k = lines.get(l)  k.change(1) }" },
    ],
    ["on each part of a loop", { root: "operation x() { for l in lines { l.change(1) } }" }],
    [
      "on a single part, by its path",
      { root: 'operation x() { if bill != null { bill.move("a") } }' },
    ],
    [
      "the same through `this`",
      { root: 'operation x() { if this.bill != null { this.bill.move("a") } }' },
    ],
    [
      "after a precondition found it",
      { root: 'operation x() { precondition bill != null  bill.move("a") }' },
    ],
    [
      "from a private operation",
      { root: "private operation x() { for l in lines { l.change(1) } }" },
    ],
    [
      "from another one of its part, bare and by `this`",
      { line: "operation y() { change(1)  this.change(2) }" },
    ],
    ["on a part inside its own", { line: 'operation y() { for m in marks { m.rename("a") } }' }],
    [
      "on a local named like a member",
      { root: "operation x(l: Line id) { let bill = lines.get(l)  bill.change(1) }" },
    ],
    [
      "with a part it only reads",
      {
        line: "operation copy(o: Line) { qty := o.qty }",
        root: "operation x(l: Line id, m: Line id) { let a = lines.get(l)  let b = lines.get(m)  a.copy(b) }",
      },
    ],
    [
      "whose result is matched",
      {
        line: "operation take(): int or TooFew { if qty < 1 { fail TooFew { left: qty } }  return qty }",
        root: "operation x(l: Line id): int or TooFew { let k = lines.get(l)  let r = k.take()  match r { int v => { return v }  TooFew e => { fail e } } }",
      },
    ],
  ])("stands %s", async (_, parts) => {
    expect(await codes(parts)).toEqual([]);
  });

  it.each<[string, Parts]>([
    [
      "a command handler",
      {
        context:
          "command H { order: Order id }  commandHandler H(c: H) { let o = Order.get(c.order)  for l in o.lines { l.change(1) } }",
      },
    ],
    ["a function", { root: 'function f(): bool { bill.move("a")  return true }' }],
    ["a `destroy`", { root: 'destroy() { bill.move("a") }' }],
    [
      "a unit test",
      { root: 'test "t" { let o = Order.create(name: "a", open: true)  o.bill.move("x") }' },
    ],
    [
      "a domain service",
      { context: 'domainService V { operation f(o: Order): int { o.bill.move("x")  return 1 } }' },
    ],
    [
      "a `derived`",
      { line: "operation peek(): int { return qty }", root: "derived t: int = lines.first.peek()" },
    ],
  ])("is refused in %s", async (_, parts) => {
    const found = await errors(parts);
    expect(found.map((e) => e.code)).toContain("loom.part-operation-call");
    expect(found.find((e) => e.code === "loom.part-operation-call")!.message).toMatch(
      /only an operation or a 'create' of 'Order' calls it\. Declare an operation on 'Order'/,
    );
  });

  it.each<[string, Parts]>([
    [
      "picked out by a `where`",
      { root: "operation x() { let l = lines.where(k => k.qty > 1).first  l.change(1) }" },
    ],
    [
      "taken and called in one line",
      {
        line: "operation peek(): int { return qty }",
        root: "operation x(l: Line id) { let n = lines.get(l).peek()  open := n > 1 }",
      },
    ],
    ["a parameter holds", { line: 'operation y(m: Mark) { m.rename("a") }' }],
    [
      "a lambda walks",
      {
        line: "operation peek(): int { return qty }",
        root: "operation x() { open := lines.all(l => l.peek() > 1) }",
      },
    ],
  ])("is refused on a part %s", async (_, parts) => {
    const found = await errors(parts);
    expect(found.map((e) => e.code)).toEqual(["loom.part-operation-call"]);
    expect(found[0]!.message).toMatch(/a value read out of the aggregate/);
  });

  it.each<[string, Parts, string]>([
    ["an operation of the aggregate", { line: "operation y() { rootOp(1) }" }, "Order"],
    ["an operation of another part", { line: 'operation y() { move("a") }' }, "Bill"],
  ])("from a part operation does not reach %s", async (_, parts, owner) => {
    const found = await errors(parts);
    expect(found.map((e) => e.code)).toEqual(["loom.part-operation-call"]);
    expect(found[0]!.message).toContain(`belongs to '${owner}'`);
  });

  it("in an expression reaches no operation of the aggregate either", async () => {
    expect(await codes({ line: "operation y() { let z = rootOp(1) }" })).toContain(
      "loom.part-operation-call",
    );
  });

  it("on a part that may be absent says how to test for it", async () => {
    const [found] = await errors({ root: 'operation x() { bill.move("a") }' });
    expect(found).toMatchObject({ code: "loom.nullable-receiver" });
    expect(found!.message).toContain("Cannot call 'bill.move'");
  });

  it("a test for null ends where an operation has run", async () => {
    const parts = (between: string): Parts => ({
      line: "operation forget() { note := null }",
      root: `operation x(l: Line id): string { let k = lines.get(l)  if k.note != null { ${between} return k.note }  return "" }`,
    });
    expect(await codes(parts(""))).toEqual([]);
    expect(await codes(parts("k.forget() "))).toEqual(["loom.return-type-mismatch"]);
  });

  it("a test for null on a part stands when a part inside it runs its own operation", async () => {
    const parts = (call: string): Parts => ({
      line: `operation wipe() { note := null }  contains tab: Tab`,
      root: `entity Tab { color: string  operation wipe() { color := "" } }
        operation x(l: Line id): string { let k = lines.get(l)  if k.note != null { ${call}  return k.note }  return "" }`,
    });
    expect(await codes(parts("k.tab.wipe()"))).toEqual([]);
    expect(await codes(parts("k.wipe()"))).toEqual(["loom.return-type-mismatch"]);
  });

  it.each<[string, Parts, string]>([
    [
      "a wrong argument",
      { root: 'operation x() { for l in lines { l.change("a") } }' },
      "loom.call-arg-type",
    ],
    [
      "a missing argument",
      { root: "operation x() { for l in lines { l.change() } }" },
      "loom.call-arg-count",
    ],
    [
      "an operation the part has not",
      { root: "operation x() { for l in lines { l.chnge(1) } }" },
      "loom.unresolved-member",
    ],
  ])("with %s is refused", async (_, parts, code) => {
    expect(await codes(parts)).toEqual([code]);
  });

  it.each<[string, Parts]>([
    [
      "`when`",
      { line: "operation ok(): bool { return true }  operation y() when ok() { qty := 1 }" },
    ],
    [
      "`requires`",
      { line: "operation ok(): bool { return true }  operation y() requires ok() { qty := 1 }" },
    ],
    ["`function`", { line: "operation ok(): bool { return true }  function f(): bool = ok()" }],
    [
      "`when` of the aggregate",
      {
        line: "operation ok(): bool { return true }",
        root: "operation x() when lines.first.ok() { open := true }",
      },
    ],
  ])("may not decide a %s", async (_, parts) => {
    const found = await codes(parts);
    expect(["loom.operation-call-placement", "loom.part-operation-call"]).toContain(found[0]);
  });

  it.each<[string, Parts]>([
    ["derived", { line: "operation t(): int { return qty }  derived d: int = t()" }],
    ["invariant", { line: "operation ok(): bool { return true }  invariant ok()" }],
  ])("may not stand in a %s of the part", async (_, parts) => {
    expect(await codes(parts)).toEqual(["loom.rule-expr-impure"]);
  });
});

describe("a part operation's declaration", () => {
  it.each([
    "private operation y() { }",
    "operation y() extern { }",
    "operation y() rateLimited(5, per: hours(1), by: currentUser.id) { }",
  ])("refuses `%s`", async (line) => {
    const found = await errors({ line });
    expect(found.map((e) => e.code)).toEqual(["loom.callable-modifier-not-allowed-here"]);
    expect(found[0]!.message).toContain("on an operation of a part");
  });

  it("raises no event", async () => {
    const found = await errors({
      root: "",
      line: "note2: Order id?  operation y() { if note2 != null { emit Done { order: note2 } } }",
    });
    expect(found.map((e) => e.code)).toEqual(["loom.part-operation-emit"]);
    expect(found[0]!.message).toContain("Emit it in the operation of 'Order' that calls 'y'");
  });

  it("is refused on an event-sourced aggregate", async () => {
    const found = await errors({ kind: "persistedAs: eventLog" });
    const ours = found.filter((e) => e.code === "loom.part-operation-event-sourced");
    expect(ours).toHaveLength(3);
    expect(ours[0]!.message).toContain("its parts change in 'apply'");
  });

  it("reads no parameter in its `when`", async () => {
    expect(await codes({ line: "operation y(q: int) when q > 1 { qty := q }" })).toEqual([
      "loom.when-references-op-param",
    ]);
  });

  it("looks no row up in its gates", async () => {
    const line = "operation y() requires exists Other as o where o.label == note { qty := 1 }";
    expect(await codes({ line })).toContain("loom.exists-outside-query");
  });

  it("shares the part's one namespace", async () => {
    expect(await codes({ line: "operation qty() { }" })).toEqual(["loom.member-name-collision"]);
    expect(await codes({ line: "operation change(a: int) { }" })).toEqual([
      "loom.member-name-collision",
    ]);
  });

  it.each<[string, string]>([
    ["a field of the aggregate", "operation y() { open := true }"],
    ["the aggregate's field in a condition", "operation y() { if open { qty := 1 } }"],
    ["a parameter's field", "operation y(m: Mark) { m.text := note ?? note }"],
  ])("writes and reads its own members: %s", async (_, line) => {
    expect((await codes({ line })).length).toBeGreaterThan(0);
  });

  it.each(["dotnet", "java", "python", "elixir"])("is refused on %s", async (platform) => {
    const found = await errors({ platform });
    const said = found
      .map((e) => e.message)
      .filter((m) => m.includes("an operation declared on an entity part"));
    expect(said).toHaveLength(3);
  });
});
