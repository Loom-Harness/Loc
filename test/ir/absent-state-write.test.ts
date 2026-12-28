// `loom.action-absent-state-write`: one field of a state is written while the
// state may hold no value, in a page, a component or a store.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.action-absent-state-write";

async function refused(ui: string, web = "platform: web, design: shadcn"): Promise<string[]> {
  const { model } = await parseString(
    `valueObject Place { row: string  number: int }
system S {
  subdomain D { context C has handlers { aggregate Seat has crud { name: string } } }
  api SeatApi has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: SeatApi, port: 3000 }
  ui WebApp { ${ui} }
  deployable web { ${web}, targets: api, ui: WebApp, port: 3001 }
}
language Domain { term Seat { plural: Seats } }`,
    { validate: false },
  );
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.source} ${d.message}`);
}

const page = (state: string, act: string) =>
  `page Now { route: "/now" state { ${state} } action move() { ${act} } body: Button { "Move", onClick: move } }`;
const MADE = `Place { row: "A", number: 1 }`;

describe(CODE, () => {
  it("refuses a value object and a record without an initial value, once per field", async () => {
    const vo = await refused(page("place: Place", `place.row := "B"  place.row := "C"`));
    expect(vo).toHaveLength(1);
    expect(vo[0]).toContain(`${CODE} page 'Now' 'place.row' is written, but state 'place' has no`);
    expect(await refused(page("seat: Seat", `seat.name := "B"`))).toHaveLength(1);
    expect(await refused(page("place: Place", `place.number += 1`))).toHaveLength(1);
  });

  it("refuses an optional state, whatever it starts with", async () => {
    const found = await refused(page(`place: Place? = ${MADE}`, `place.row := "B"`));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("state 'place' is optional");
  });

  it("refuses it in a component, a store and a control's lambda", async () => {
    const home = `page Home { route: "/" body: Text { "x" } }`;
    const comp = `component C1() { state { place: Place } action move() { place.row := "B" } body: Button { "Move", onClick: move } }`;
    expect((await refused(`${comp} ${home}`))[0]).toContain(`${CODE} component 'C1'`);
    const store = `store Desk { state { place: Place } action move() { place.row := "B" } }`;
    expect((await refused(`${store} ${home}`))[0]).toContain(`${CODE} store 'Desk'`);
    const lambda = `page L { route: "/l" state { place: Place } body: Button { "Move", onClick: e => { place.row := "B" } } }`;
    expect((await refused(lambda)).some((d) => d.startsWith(CODE))).toBe(true);
  });

  it("accepts a state that holds a value, and an assignment of the whole value", async () => {
    expect(await refused(page(`place: Place = ${MADE}`, `place.row := "B"`))).toEqual([]);
    expect(await refused(page("place: Place", `place := ${MADE}`))).toEqual([]);
    const home = `page Home { route: "/" body: Text { "x" } }`;
    const store = `store Desk { state { place: Place = ${MADE} } action move() { place.row := "B" } }`;
    expect(await refused(`${store} ${home}`)).toEqual([]);
  });
});

describe("a value object as a store field's initial value", () => {
  const store = (init: string) =>
    `store Desk { state { place: Place = ${init} } } page Home { route: "/" body: Text { "x" } }`;

  it("is constant only when everything in it is", async () => {
    const found = await refused(store("Place { row: now().format(), number: 1 }"));
    expect(found.some((d) => d.startsWith("loom.store-init-not-constant"))).toBe(true);
  });

  it("is refused on a frozen pack", async () => {
    const found = await refused(store(MADE), "platform: web, design: mantine");
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("loom.target-frozen-unsupported");
    expect(found[0]).toContain("store 'Desk' field 'place'");
  });
});
