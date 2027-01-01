// A required field of an event-sourced aggregate must have a default or be assigned
// by the events of every create (`loom.applier-field-no-start`): until then a read
// would answer a value the model never says.  What a field that does have a start
// holds is `test/fixtures/corpus/eventlog-start-values.ddd`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/index.js";

const CODE = "loom.applier-field-no-start";

const sys = (field: string, create: string, appliers: string): string => `
system P {
  subdomain D { context C has handlers {
    domainService Calc {
      operation due(): datetime { return now() }
      operation later(): datetime { return Calc.due() }
    }
    event Opened { log: Log id, at: datetime }
    aggregate Log persistedAs: eventLog {
      title: string = ""
      ${field}
      ${create}
      ${appliers}
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: eventLog, use: pg }
  deployable d { platform: node contexts: [C] resources: [st] serves: A port: 3000 }
}
`;

async function found(src: string, code = CODE): Promise<string[]> {
  return validateLoomModel(await buildLoomModel(src))
    .filter((d) => d.code === code)
    .map((d) => d.message);
}

const OPEN = "create open(at: datetime) { emit Opened { log: id, at: at } }";
const FOLD = "apply(e: Opened) { since := e.at }";

describe("loom.applier-field-no-start", () => {
  it("refuses a field the create's events leave unassigned", async () => {
    const [message, ...rest] = await found(
      sys("since: datetime", OPEN, 'apply(e: Opened) { title := "x" }'),
    );
    expect(rest).toEqual([]);
    expect(message).toContain("'since'");
    expect(message).toContain("(Opened)");
  });

  it("refuses an assignment that may not run", async () => {
    const inBranch = 'apply(e: Opened) { if title == "" { since := e.at } }';
    expect(await found(sys("since: datetime", OPEN, inBranch))).toHaveLength(1);
  });

  it.each([
    ["the applier assigns it", "since: datetime", FOLD],
    ["it is optional", "since: datetime?", 'apply(e: Opened) { title := "x" }'],
    ["it has a default", "since: int = 0", 'apply(e: Opened) { title := "x" }'],
    ["it is a list", "since: int[]", 'apply(e: Opened) { title := "x" }'],
    [
      "every branch assigns it",
      "since: datetime",
      'apply(e: Opened) { if title == "" { since := e.at } else { since := e.at } }',
    ],
  ])("accepts it when %s", async (_why, field, fold) => {
    expect(await found(sys(field, OPEN, fold))).toEqual([]);
  });

  it.each([
    ["int", "int"],
    ["bool", "bool"],
    ["string", "string"],
    ["money", "money"],
  ])("refuses a field whose hidden zero nothing says: %s", async (_label, type) => {
    const [message, ...rest] = await found(
      sys(`since: ${type}`, OPEN, 'apply(e: Opened) { title := "x" }'),
    );
    expect(rest).toEqual([]);
    expect(message).toContain("'apply(e: Opened) { since := … }'");
  });

  it("refuses an applier that adds to a field with no value", async () => {
    const [message] = await found(sys("since: int", OPEN, "apply(e: Opened) { since += 1 }"));
    expect(message).toContain("is read before 'create open' gives it a value");
  });

  it("refuses an event raised on one path only", async () => {
    const some = 'create open(at: datetime) { if title == "" { emit Opened { log: id, at: at } } }';
    expect(await found(sys("since: datetime", some, FOLD))).toHaveLength(1);
  });

  it("a default that reads the clock is no start: the stream folds the same on every load", async () => {
    const [message] = await found(
      sys("since: datetime = now()", OPEN, 'apply(e: Opened) { title := "x" }'),
    );
    expect(message).toContain("would differ on every load");
    expect(await found(sys("since: datetime = now()", OPEN, FOLD))).toEqual([]);
  });
});

it.each([
  ["a clock anywhere in the default", "now() + days(3)"],
  ["a service that reads the clock", "Calc.due()"],
  ["a service that calls one, inside an expression", "Calc.later() + days(3)"],
])("%s is no start", async (_why, value) => {
  const [message] = await found(
    sys(`since: datetime = ${value}`, OPEN, 'apply(e: Opened) { title := "x" }'),
  );
  expect(message).toContain("would differ on every load");
});

describe("a default of an event-sourced aggregate on a frozen backend", () => {
  const onJava = (fold: string) =>
    found(
      sys("since: int = 0", OPEN, fold).replace("platform: node", "platform: java"),
      "loom.target-frozen-unsupported",
    );

  it("is refused where the create leaves it standing, also a zero: the field is unset there", async () => {
    const messages = await onJava('apply(e: Opened) { title := "x" }');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("field 'C.Log.since'");
  });

  it("is accepted where the events of the create assign the field", async () => {
    expect(await onJava('apply(e: Opened) { title := "x"  since := 1 }')).toEqual([]);
  });
});
