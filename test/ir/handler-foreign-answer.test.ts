// `loom.handler-foreign-answer`: an entry point answers a row of its own
// context.  Another context's row has no response record here, and the node
// emitter had nothing to render it with.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

const model = (handler: string): string => `
system Q {
  subdomain House {
    context Rooms has handlers {
      aggregate Badge is optimisticallyConcurrent has crud { label: string }
      published query GetBadge { id: Badge id }
      queryHandler GetBadge(q: GetBadge): Badge { return Badge.get(q.id) }
    }
    context Lockers has handlers {
      aggregate Locker is optimisticallyConcurrent has crud { n: int }
      query One { id: Rooms.Badge id }
      command Do { id: Rooms.Badge id }
      response BadgeCard { label: string }
      ${handler}
    }
  }
  api A has routes(of: House)
  storage pg { type: postgres }
  resource s1 { for: Rooms, kind: state, use: pg }
  resource s2 { for: Lockers, kind: state, use: pg }
  deployable d { platform: node, contexts: [Rooms, Lockers], resources: [s1, s2], serves: A, port: 3000 }
}
language Domain { term Badge { plural: Badges }  term Locker { plural: Lockers } }
`;

const SENT = "let b = send Rooms.GetBadge { id: q.id }";

async function read(handler: string) {
  const { model: ast, errors } = await parseString(model(handler));
  expect(errors).toEqual([]);
  const refused = validateLoomModel(enrichLoomModel(lowerModel(ast)))
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.source}`);
  return { ast, refused };
}

const OWN = `queryHandler One(q: One): BadgeCard { ${SENT}  return BadgeCard { label: b.label } }`;
const FOREIGN = "loom.handler-foreign-answer Lockers/One";

describe("loom.handler-foreign-answer", () => {
  it("refuses another context's row, also as an optional", async () => {
    expect(
      (await read(`queryHandler One(q: One): Rooms.Badge { ${SENT}  return b }`)).refused,
    ).toEqual([FOREIGN]);
    expect(
      (await read(`queryHandler One(q: One): Rooms.Badge? { ${SENT}  return b }`)).refused,
    ).toContain(FOREIGN);
    expect(
      (await read(`commandHandler Do(q: Do): Rooms.Badge { ${SENT}  return b }`)).refused,
    ).toContain("loom.handler-foreign-answer Lockers/Do");
  });

  it("admits a record of its own, another context's id, and its own row", async () => {
    const own = await read(OWN);
    expect(own.refused).toEqual([]);
    expect((await generateSystemFiles(model(OWN))).size).toBeGreaterThan(0);
    expect(
      (await read("queryHandler One(q: One): Rooms.Badge id { return q.id }")).refused,
    ).toEqual([]);
    expect(
      (
        await read(
          "query Mine { id: Locker id }  queryHandler Mine(q: Mine): Locker { return Locker.get(q.id) }",
        )
      ).refused,
    ).toEqual([]);
  });
});
