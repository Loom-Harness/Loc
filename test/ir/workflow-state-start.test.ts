// A required field of a workflow's state must have a default, or be assigned by every
// starting `create`, or be optional (`loom.state-field-no-start`), whether the state is
// stored as a row or as a stream.  A frozen backend ignores such a default, so it refuses
// one that is not the zero it writes.  What an instance starts at is
// `test/fixtures/corpus/workflow-state-defaults.ddd`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.state-field-no-start";

const sys = (workflow: string, platform = "node"): string => `
system P {
  user { id: guid  name: string }
  subdomain D { context C has handlers {
    enum Phase { Open, Busy }
    domainService Calc { operation due(): datetime { return now() } }
    event Placed { order: Order id, big: bool }
    event Counted { order: Order id, n: int }
    event Told { order: Order id }
    aggregate Order is optimisticallyConcurrent {
      code: string
      create(code: string) { }
      operation place() { emit Placed { order: id, big: true } }
    }
    channel L { carries: [Placed]  delivery: broadcast  retention: ephemeral }
    ${workflow}
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  resource lg { for: C, kind: eventLog, use: pg }
  deployable d { platform: ${platform} ${platform === "elixir" ? "design: coreComponents " : ""}contexts: [C] resources: [st, lg] serves: A port: 3000 }
}
`;

const row = (field: string, body: string): string =>
  sys(`workflow W { order: Order id  ${field}  create(e: Placed) by e.order { ${body} } }`);

const stream = (field: string, body: string, applies: string): string =>
  sys(
    `workflow W persistedAs: eventLog { order: Order id  ${field}  ` +
      `create(e: Placed) by e.order { ${body} } ${applies} }`,
  );

async function found(src: string, code = CODE): Promise<string[]> {
  return validateLoomModel(await buildLoomModel(src))
    .filter((d) => d.code === code)
    .map((d) => d.message);
}

describe("loom.state-field-no-start — state stored as a row", () => {
  it.each([
    "int",
    "bool",
    "string",
    "money",
    "datetime",
    "Phase",
  ])("refuses a %s that the create leaves unset", async (type) => {
    const [message, ...rest] = await found(row(`f: ${type}`, ""));
    expect(rest).toEqual([]);
    expect(message).toContain("state field 'f' of workflow 'W'");
    expect(message).toContain("'create(e: Placed)' does not assign it on every path");
  });

  it.each([
    ["one branch of an if", "if e.big { f := 1 }"],
    ["a branch of an if let", "if let o = Order.find(e.order) { f := 1 }"],
  ])("refuses an assignment in %s", async (_why, body) => {
    expect(await found(row("f: int", body))).toHaveLength(1);
  });

  it("refuses a read before the first assignment", async () => {
    const [message] = await found(row("f: int", "f := f + 1"));
    expect(message).toContain("is read before 'create(e: Placed)' gives it a value");
  });

  it("judges every starting create", async () => {
    const two = sys(
      "workflow W { order: Order id  f: int  create(order: Order id) { f := 1 }  " +
        "create again(order: Order id) { } }",
    );
    const [message, ...rest] = await found(two);
    expect(rest).toEqual([]);
    expect(message).toContain("'create again'");
  });

  it("refuses a default that reads the caller, whom an event does not have", async () => {
    const [message] = await found(row("f: string = currentUser.name", ""));
    expect(message).toContain("Its default reads the caller");
  });

  it.each([
    ["a default", "f: int = 5", ""],
    ["a default that reads the clock", "f: datetime = now()", ""],
    ["an optional type", "f: int?", ""],
    ["a list", "f: int[]", ""],
    ["an assignment", "f: int", "f := 1"],
    ["an assignment in every branch", "f: int", "if e.big { f := 1 } else { f := 2 }"],
    [
      "a branch that ends the create",
      "f: int",
      "if let o = Order.find(e.order) { f := 1 } else { notFound }",
    ],
    ["an assignment under another principal", "f: int", "with currentUser = cause { f := 1 }"],
  ])("accepts %s", async (_why, field, body) => {
    expect(await found(row(field, body))).toEqual([]);
  });
});

it("a branch that fails starts nothing, so it owes no value", async () => {
  const src = sys(
    "error Refused { why: string }  " +
      "workflow W { order: Order id  f: int  create(order: Order id, ok: bool): Order id or Refused { " +
      'if ok { f := 1 } else { fail Refused { why: "no" } }  return order } }',
  );
  expect(await found(src)).toEqual([]);
});

describe("loom.state-field-no-start — state stored as a stream", () => {
  const COUNT = "emit Counted { order: e.order, n: 1 }";
  const TELL = "emit Told { order: e.order }";
  const BOTH = "apply(c: Counted) { f := c.n } apply(t: Told) { }";

  it("refuses a field that no apply of an emitted event assigns", async () => {
    const [message, ...rest] = await found(stream("f: int", TELL, BOTH));
    expect(rest).toEqual([]);
    expect(message).toContain("'apply(e: Told) { f := … }'");
  });

  it("does not count the event that starts it, which the stream does not hold", async () => {
    const [message] = await found(stream("f: bool", "", "apply(p: Placed) { f := p.big }"));
    expect(message).toContain("the event that starts it is not folded");
  });

  it("refuses an event emitted on one path only", async () => {
    expect(await found(stream("f: int", `if e.big { ${COUNT} }`, BOTH))).toHaveLength(1);
  });

  it("refuses an apply that adds to a field with no value", async () => {
    const [message] = await found(stream("f: int", COUNT, "apply(c: Counted) { f := f + c.n }"));
    expect(message).toContain("is read before");
  });

  it("refuses a read in the create behind the emit: the stream folds on the next load", async () => {
    const [message] = await found(stream("f: int", `${COUNT} precondition f == 1`, BOTH));
    expect(message).toContain("is read before");
  });

  it("refuses a default that reads the clock", async () => {
    const [message] = await found(stream("f: datetime = now()", TELL, "apply(t: Told) { }"));
    expect(message).toContain("would differ on every load");
  });

  it.each([
    ["an apply of what the create emits", "f: int", COUNT],
    ["one of two events, both emitted", "f: int", `${TELL} ${COUNT}`],
    ["a default", "f: int = 5", TELL],
    ["an optional type", "f: int?", TELL],
  ])("accepts %s", async (_why, field, body) => {
    expect(await found(stream(field, body, BOTH))).toEqual([]);
  });
});

describe("a default on workflow state stands alone and fits its field", () => {
  const NOT_CONSTANT = "loom.field-default-not-constant";
  const TOLD = "emit Told { order: e.order }";

  it.each([
    ["another field", "n: int = 5  f: int = n + 1", ""],
    ["a function of the workflow", "f: int = two()", "function two(): int = 2"],
  ])("refuses one that reads %s, in a row and in a stream", async (_why, field, member) => {
    const told = "apply(t: Told) { }";
    for (const src of [
      row(field, "").replace("create(e:", `${member} create(e:`),
      stream(field, TOLD, `${told} ${member}`),
    ]) {
      const [message, ...rest] = await found(src, NOT_CONSTANT);
      expect(rest).toEqual([]);
      expect(message).toContain("state field 'W.f'");
    }
  });

  it.each([
    ["int", '"x"', true],
    ["int", "null", true],
    ["int?", "null", false],
    ["money", "5", false],
    ["Phase", "Busy", false],
  ])("checks the type: %s = %s", async (type, value, refused) => {
    const { errors } = await parseString(row(`f: ${type} = ${value}`, ""), { validate: true });
    expect(errors.filter((e) => e.includes("Default for 'f'"))).toHaveLength(refused ? 1 : 0);
  });

  it.each([
    ["a clock inside the expression", "f: datetime = now() + days(3)"],
    ["a clock on an optional field, which would be dropped", "f: datetime? = now()"],
    ["a service, which may read the clock", "f: datetime = Calc.due()"],
  ])("refuses %s in a stream, and accepts it in a row", async (_why, field) => {
    const [message, ...rest] = await found(stream(field, TOLD, "apply(t: Told) { }"));
    expect(rest).toEqual([]);
    expect(message).toContain("would differ on every load");
    expect(message).toContain("remove the default and make it optional");
    expect(await found(row(field, ""))).toEqual([]);
  });
});

describe("a default on workflow state on a frozen backend", () => {
  const FROZEN = "loom.target-frozen-unsupported";
  const on = (platform: string, field: string, body = "") =>
    found(
      sys(
        `workflow W { order: Order id  ${field}  create(e: Placed) by e.order { ${body} } }`,
        platform,
      ),
      FROZEN,
    );

  it.each([
    "dotnet",
    "java",
    "python",
    "elixir",
  ])("is refused on %s where it is no zero", async (p) => {
    const [message, ...rest] = await on(p, "f: int = 5");
    expect(rest).toEqual([]);
    expect(message).toContain("state field 'C.W.f'");
  });

  it.each([
    ["an int zero", "f: int = 0"],
    ["a money zero", 'f: money = money("0.00")'],
    ["false", "f: bool = false"],
    ["an empty string", 'f: string = ""'],
    ["the first member", "f: Phase = Open"],
  ])("is accepted where it is the zero: %s", async (_why, field) => {
    expect(await on("java", field)).toEqual([]);
  });

  it.each([
    ["another member", "f: Phase = Busy"],
    ["true", "f: bool = true"],
    ["a value for an optional field", "f: int? = 0"],
  ])("is refused: %s", async (_why, field) => {
    expect(await on("java", field)).toHaveLength(1);
  });

  it("is accepted where every create assigns the field, so that nothing holds it", async () => {
    expect(await on("java", "f: int = 5", "f := 1")).toEqual([]);
  });
});
