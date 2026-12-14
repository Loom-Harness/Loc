// `observe` members: the phase-⑦ body rules, the event-log and mikroorm
// refusals, and the frozen-target refusal.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

const VALID = `observe onCreate, onUpdate when qty > 2 {
          let d = qty - qty
          emit Bumped { by: d }
        }`;

const model = (
  opts: { observe?: string; aggHeader?: string; platform?: string; persistence?: string } = {},
) => `
system Shop {
  subdomain Sales {
    context Orders {
      event Bumped { by: int }
      aggregate Audit { note: string }
      aggregate Order ${opts.aggHeader ?? ""} {
        name: string
        qty: int
        ${opts.observe ?? VALID}
        create(name: string, qty: int) { }
        operation bump() { qty := qty + 1 }
      }
      repository Orders for Order
      repository Audits for Audit
    }
  }
  storage pg { type: postgres }
  resource sr { for: Orders, kind: state, use: pg }
  deployable api { platform: ${opts.persistence ? `node { persistence: ${opts.persistence} }` : platformSource(opts.platform ?? "node")}, contexts: [Orders], dataSources: [sr], port: 3000 }
}`;

async function codes(opts: Parameters<typeof model>[0] = {}): Promise<string[]> {
  const parsed = await parseString(model(opts));
  expect(parsed.doc.parseResult.parserErrors.map((e) => e.message)).toEqual([]);
  const loom = enrichLoomModel(lowerModel(parsed.model));
  return validateLoomModel(loom).map((d) => d.code ?? "");
}

describe("observe checks", () => {
  it("accepts a valid observer", async () => {
    const c = await codes({
      observe: `observe onCreate, onUpdate when qty > 2 { emit Bumped { by: qty } }`,
    });
    expect(c.filter((x) => x.startsWith("loom.observe-"))).toEqual([]);
    expect(
      (
        await codes({
          observe: `observe onUpdate when qty > 2 { let d = qty - persisted.qty
 emit Bumped { by: d } }`,
        })
      ).filter((x) => x.startsWith("loom.observe-")),
    ).toEqual([]);
  });

  it("refuses a statement that changes the host", async () => {
    expect(await codes({ observe: `observe onUpdate { qty := 1 }` })).toContain(
      "loom.observe-body-statement",
    );
  });

  it("refuses a statement nested in an if", async () => {
    expect(await codes({ observe: `observe onUpdate { if qty > 1 { qty := 1 } }` })).toContain(
      "loom.observe-body-statement",
    );
  });

  it("refuses an exists in the guard", async () => {
    expect(
      await codes({
        observe: `observe onUpdate when exists Audit as a where a.note == name { emit Bumped { by: 1 } }`,
      }),
    ).toContain("loom.observe-body-effect");
  });

  it("refuses creating a row", async () => {
    expect(
      await codes({
        observe: `observe onUpdate { let a = Audit.create(note: name)
 emit Bumped { by: 1 } }`,
      }),
    ).toContain("loom.observe-body-effect");
  });

  it("refuses an observer on an event-sourced aggregate", async () => {
    expect(
      await codes({
        aggHeader: "persistedAs: eventLog",
        observe: `observe onUpdate { emit Bumped { by: 1 } }`,
      }),
    ).toContain("loom.observe-event-log");
  });

  it("refuses persisted in an onCreate observer", async () => {
    expect(
      await codes({ observe: `observe onCreate { emit Bumped { by: persisted.qty } }` }),
    ).toContain("loom.observe-persisted-on-create");
  });

  it("refuses an observer under persistence: mikroorm", async () => {
    expect(await codes({ persistence: "mikroorm" })).toContain(
      "loom.observe-persistence-unsupported",
    );
  });

  it("refuses an observer on a frozen backend", async () => {
    expect(await codes({ platform: "python" })).toContain("loom.target-frozen-unsupported");
    expect(await codes()).not.toContain("loom.target-frozen-unsupported");
  });
});
