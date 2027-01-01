// A gate may not use what an operation that reads `currentUser` answers
// (`loom.precondition-caller-answer`): the access rule is written as a `policy`.
// A refused model emits nothing, so no booted tier can carry it.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const model = (members: string, context: string) => `system S {
  roles { staff hr }
  user { id: string  role: string  desk: string? }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context Work has handlers {
    policy Is(r: string): bool = currentUser.role == r
    domainService Names { operation same(a: string, b: string): bool { return a == b } }
    aggregate Obs is optimisticallyConcurrent has crud {
      note: string
      function isLong(): bool = note.length > 3
      private operation sent(r: string): bool { return currentUser.role == r }
      private operation away(): bool { return currentUser.desk != "north" }
      private operation byService(r: string): bool { return Names.same(currentUser.role, r) }
      private operation again(r: string): bool { return sent(r) }
      private operation plain(r: string): bool { return note == r }
      private operation gated(): bool { precondition currentUser.role == hr  return note != "" }
      private operation desk(): string? { return currentUser.desk }
      private operation names(): string[] { return [currentUser.role] }
      private operation early(): bool { if currentUser.role == hr { return true }  return false }
      private operation held(): bool { let who = currentUser.role  let ok = who == note  return ok }
      private operation stamped(): int { note := currentUser.id  return 3 }
      private operation noted(): int {
        let who = currentUser.id  if currentUser.role == hr { note := who }  stamped()  return 3
      }
      operation deskOf(): string? { return currentUser.desk }
      operation check(r: string): bool { return currentUser.role == r }
      operation same(r: string): bool { return note == r }
      operation touch() { note := "t" }
      ${members}
    }
    ${context}
  } }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  deployable d { platform: node contexts: [Work] resources: [state] serves: WorkApi port: 4000 auth: required }
}`;

async function refused(members: string, context = ""): Promise<string[]> {
  const { model: ast, errors } = await parseString(model(members, context));
  expect(errors).toEqual([]);
  return validateLoomModel(await toLoomModel(ast))
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.source} ${/(?:operation|handler of) '(.*?)'/.exec(d.message)?.[1]}`);
}

const op = (body: string) => `operation a(r: string): int { ${body}  return 1 }`;
const handler = (body: string) => `command K { obs: Obs id  r: string }
  commandHandler K(c: K) { let o = Obs.get(c.obs)  ${body}  o.touch() }`;

describe("a condition on what an operation that reads the caller answers", () => {
  it.each([
    ["directly", "precondition sent(r)", "sent"],
    ["over an optional claim", "precondition away()", "away"],
    ["inside an expression", `precondition note != "" and not sent(r)`, "sent"],
    ["through a service it calls", "precondition byService(r)", "byService"],
    ["through an operation it calls", "precondition again(r)", "again"],
    ["through a local", "let ok = sent(r)  precondition ok", "sent"],
    ["through a local of a local", "let ok = sent(r)  let no = not ok  precondition no", "sent"],
    ["where the caller picks the branch that returns", "precondition early()", "early"],
    ["where the operation returns a local", "precondition held()", "held"],
    ["through an element of a list", "for n in names() { precondition n == r }", "names"],
    [
      "through the binding of a `match` arm",
      "let x = desk()  match x { string d => { precondition d == r } else => { } }",
      "desk",
    ],
    ["in a branch", `if note != "" { precondition sent(r) }`, "sent"],
  ])("is refused %s", async (_, body, name) => {
    expect(await refused(op(body))).toEqual([`loom.precondition-caller-answer Work/Obs/a ${name}`]);
  });

  it("is refused in a `requires`", async () => {
    const found = await refused("operation a(r: string): int requires sent(r) { return 1 }");
    expect(found).toContain("loom.precondition-caller-answer Work/Obs/a sent");
  });

  it.each([
    ["an operation that reads the caller", "let ok = o.check(c.r)  precondition ok", "check"],
    ["one that is handed a claim", "let ok = o.same(currentUser.role)  precondition ok", "same"],
    [
      "one that is handed a claim in a local",
      "let who = currentUser.role  let ok = o.same(who)  precondition ok",
      "same",
    ],
    [
      "one bound in a `match` arm",
      "let x = o.deskOf()  match x { string d => { precondition d == c.r } else => { } }",
      "deskOf",
    ],
  ])("is refused in a handler, of %s", async (_, body, name) => {
    expect(await refused("", handler(body))).toEqual([
      `loom.precondition-caller-answer Work/K Obs.${name}`,
    ]);
  });
});

describe("is accepted:", () => {
  it.each([
    ["a policy", "precondition Is(r)"],
    ["a policy through a local", "let ok = Is(r)  precondition ok"],
    ["an operation that reads the row alone", "precondition plain(r)"],
    ["an operation whose gate reads the caller", "precondition gated()"],
    ["an operation that only writes the caller down", "precondition stamped() < 5"],
    ["one that does so in a branch and a call", "precondition noted() < 5"],
    ["a function", "precondition isLong()"],
    ["a service handed the claim in the condition", "precondition Names.same(currentUser.role, r)"],
    ["an answer no gate uses", `let ok = sent(r)  if ok { note := "x" }`],
    [
      "a local of the same name in another branch",
      `if note != "" { let b = sent(r)  note := b ? "x" : "y" } else { let b = plain(r)  precondition b }`,
    ],
  ])("%s", async (_, body) => {
    expect(await refused(op(body))).toEqual([]);
  });

  it("the same answers in a handler", async () => {
    const body = `let ok = o.same(c.r)  precondition ok  let k = o.check(c.r)  if k { o.touch() }`;
    expect(await refused("", handler(body))).toEqual([]);
  });
});

describe("the answer of a sent record", () => {
  const ASK = "query Ask { r: string }  query On { r: string }";
  const asks = (handlers: string, use = "precondition ok") =>
    `${ASK}  ${handlers}
     ${handler(`let ok = send Ask { r: c.r }  ${use}`)}`;
  const ask = (body: string, gate = "") => `queryHandler Ask(a: Ask): bool ${gate} { ${body} }`;
  const REFUSED = ["loom.precondition-caller-answer Work/K Ask"];

  it.each([
    ["the return reads the caller", ask("return currentUser.role == a.r")],
    ["a `match` picks it", ask("return match { currentUser.role == hr => true  else => false }")],
    ["a ternary picks it", ask(`return currentUser.desk != "north" ? a.r == "x" : false`)],
    ["a local holds it", ask("let mine = currentUser.role == a.r  return mine")],
    [
      "a branch of a final `if let` does",
      ask(
        `if let o = Obs.find(Named(a.r)) { let mine = currentUser.role == o.note  return mine }
         else { return false }`,
      ),
    ],
    [
      "a query it sends on does",
      `${ask("let v = send On { r: a.r }  return v")}
       queryHandler On(b: On): bool { return currentUser.role == b.r }`,
    ],
  ])("is refused where %s", async (_, handlers) => {
    const criterion = "criterion Named(n: string) of Obs = this.note == n";
    expect(await refused("", `${criterion}  ${asks(handlers)}`)).toEqual(REFUSED);
  });

  it.each([
    [
      "a gate of its own alone reads the caller",
      ask("return true", "requires currentUser.role == hr"),
    ],
    ["a policy in that gate does", ask(`return a.r == "x"`, "requires Is(a.r)")],
    [
      "the rows it reads are the caller's",
      `criterion Mine of Obs = this.note == currentUser.id
       ${ask("let r = Obs.all(Mine, page: {offset: 0, limit: 5})  return r.count > 0")}`,
    ],
    ["it reads no caller", ask(`return a.r == "x"`)],
  ])("is accepted where %s", async (_, handlers) => {
    expect(await refused("", asks(handlers))).toEqual([]);
  });

  it("is accepted where no gate uses it", async () => {
    const handlers = ask("return currentUser.role == a.r");
    expect(await refused("", asks(handlers, "if ok { o.touch() }"))).toEqual([]);
  });

  it("is accepted where it is a permission query", async () => {
    const handlers = `queryHandler Ask(a: Ask): bool { return true }
      query May { obs: Obs id }
      queryHandler May(m: May): bool { let o = Obs.get(m.obs)  return can o.shut() }`;
    const source = asks(handlers, "let may = send May { obs: c.obs }  precondition may");
    expect(await refused("operation shut() requires currentUser.role == hr { }", source)).toEqual(
      [],
    );
  });

  it("is refused across contexts", async () => {
    const there = `} context Far has handlers {
      published query Ask { r: string }
      ${ask("return currentUser.role == a.r")}`;
    const use = handler("let ok = send Far.Ask { r: c.r }  precondition ok");
    // The deployable does not host `Far`, which is refused on its own.
    expect(await refused("", `${use} ${there}`)).toEqual(expect.arrayContaining(REFUSED));
  });
});
