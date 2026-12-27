// A required field of an event-sourced aggregate whose type has no zero must be
// assigned by the events of every create (`loom.applier-field-no-start`): until
// then a read has no value to answer.  What a field that does have a start holds
// is `test/fixtures/corpus/eventlog-start-values.ddd`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/index.js";

const CODE = "loom.applier-field-no-start";

const sys = (field: string, create: string, appliers: string): string => `
system P {
  subdomain D { context C has handlers {
    event Opened { log: Log id, at: datetime }
    aggregate Log persistedAs: eventLog {
      title: string
      ${field}
      ${create}
      ${appliers}
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: eventLog, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
}
`;

async function found(src: string): Promise<string[]> {
  return validateLoomModel(await buildLoomModel(src))
    .filter((d) => d.code === CODE)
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
    ["its type has a zero", "since: int", 'apply(e: Opened) { title := "x" }'],
  ])("accepts it when %s", async (_why, field, fold) => {
    expect(await found(sys(field, OPEN, fold))).toEqual([]);
  });
});
