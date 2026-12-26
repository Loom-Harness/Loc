// The workflow and timer rules of the target language that name what a listener
// may not do: a reaction starts a workflow by event only, a stateful
// workflow's `on` names its key, and a tick carries the time alone.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/index.js";

const codesOf = async (members: string, timer = ""): Promise<string[]> => {
  const { model, errors } = await parseString(`
system S {
  subdomain Sub { context C has handlers {
    aggregate Order has crud { name: string }
    ${members}
  } }
  storage db { type: postgres }
  resource state { for: C, kind: state, use: db }
  api A has routes(of: Sub)
  deployable api { platform: node  contexts: [C]  dataSources: [state]  serves: A  port: 3000 }
  ${timer}
}`);
  if (errors.length > 0) return errors.map(String);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.message);
};

const EVENTS = "event Placed { order: Order id }";
const SHIP = `workflow Ship { order: Order id  create(order: Order id) { order := order } }`;

describe("a reaction and a start command (rulings 117, 416)", () => {
  it("may not send it", async () => {
    const errors = await codesOf(
      `${EVENTS} ${SHIP} workflow React { on(e: Placed) { send StartShip { order: e.order } } }`,
    );
    expect(errors.join("\n")).toContain("a reaction starts a workflow by event only");
  });

  it("is what another workflow's create may do", async () => {
    expect(
      await codesOf(
        `${SHIP} workflow Go { create(order: Order id) { send StartShip { order: order } } }`,
      ),
    ).toEqual([]);
  });
});

describe("a stateful workflow's `on` (ruling 184)", () => {
  const wf = (by: string): string =>
    `event Shipped { order: Order id }
     workflow W { order: Order id  n: int
       create(e: Shipped) by e.order { order := e.order  n := 0 }
       on(e: Shipped) ${by} { n := n + 1 } }`;

  it("names its key, even where a field of the event has the field's name", async () => {
    expect((await codesOf(wf(""))).join("\n")).toContain("on(Shipped) has no 'by'");
    expect(await codesOf(wf("by e.order"))).toEqual([]);
  });
});

describe("a timer's tick (ruling 199)", () => {
  const sweep = (fields: string): Promise<string[]> =>
    codesOf(
      `event Tick { ${fields} } workflow Sweep { on(t: Tick) { let fired = t.at } }`,
      "timerSource t { for: Tick, every: 7m }",
    );

  it("declares `at: datetime` and nothing else", async () => {
    expect((await sweep("run: Order id  at: datetime")).join("\n")).toContain("declares 'run'");
    expect(await sweep("at: datetime")).toEqual([]);
  });
});
