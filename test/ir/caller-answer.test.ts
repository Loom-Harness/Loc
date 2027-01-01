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
    .map((d) => `${d.code} ${d.source} ${/operation '(.*?)'/.exec(d.message)?.[1]}`);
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
