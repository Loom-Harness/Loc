// `loom.projection-select-optional`: a per-row `select` of a value that may be
// absent cannot fill a required row field, whose published schema is never null.
// The same holds for a `min` / `max` that has no value and no zero to answer.
// Silent for an optional field, a fallback, a joined column and a number's
// aggregate.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseErrorsOf, parseString } from "../_helpers/parse.js";

const CODE = "loom.projection-select-optional";

async function hits(projection: string): Promise<string[]> {
  const source = `
system S {
  subdomain D { context C {
    aggregate Team has crud { title: string  motto: string? }
    aggregate Employee has crud { nick: string?  name: string  left: datetime?  pay: money?  team: Team id }
    ${projection}
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 3000  serves: none }
}`;
  expect(parseErrorsOf(source)).toEqual([]);
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === CODE)
    .map((d) => d.message);
}

describe(CODE, () => {
  it("fires for each required field an optional column fills", async () => {
    const found = await hits(
      "projection Picked { nick: string  left: datetime  from Employee as e  select nick = e.nick, left = e.left }",
    );
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("declare 'nick: string?'");
  });

  it("fires for a `group by` key", async () => {
    expect(
      await hits(
        "projection ByNick { nick: string  n: int  from Employee as e  group by e.nick  select nick = e.nick, n = count() }",
      ),
    ).toHaveLength(1);
  });

  it("fires for a column read from another projection", async () => {
    expect(
      await hits(`projection Base { nick: string?  from Employee as e  select nick = e.nick }
    projection Over { nick: string  from Base as b  select nick = b.nick }`),
    ).toHaveLength(1);
  });

  it("is silent for an optional field, a required column and a fallback", async () => {
    expect(
      await hits(
        'projection Picked { nick: string?  name: string  shown: string  from Employee as e  select nick = e.nick, name = e.name, shown = e.nick ?? "none" }',
      ),
    ).toEqual([]);
  });

  it("is silent for a joined column and a number's aggregate", async () => {
    expect(
      await hits(
        "projection J { motto: string  from Employee as e  join Team as t on e.team  select motto = t.motto }",
      ),
    ).toEqual([]);
    expect(
      await hits("projection A { most: money  from Employee as e  select most = max(e.pay) }"),
    ).toEqual([]);
  });

  it("fires for an extremum with no zero, over a table that may have no rows", async () => {
    const found = await hits(
      "projection A { last: datetime  who: string  from Employee as e  select last = max(e.left), who = min(e.name) }",
    );
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("over no rows");
    expect(found[1]).toContain("Declare 'who: string?'");
    // A row that declares no fields publishes each select as required.
    expect(
      await hits("projection A { from Employee as e  select who = min(e.name) }"),
    ).toHaveLength(1);
    expect(
      await hits("projection A { who: string?  from Employee as e  select who = min(e.name) }"),
    ).toEqual([]);
  });

  it("fires in a group only over an optional column", async () => {
    const found = await hits(
      "projection G { team: Team id  last: datetime  who: string  from Employee as e  group by e.team  select team = e.team, last = max(e.left), who = min(e.name) }",
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("over a group with no value");
  });
});
