// Ruling 240 (narrowed by row 400): `loom.sensitive-flow` refuses a workflow
// routed by a `sensitive(…)` value, because the routing key is written to the
// `event_unrouted` log line.  An untagged routing value is fine.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (eventField: string, stateField: string) => `
system S {
  user { id: string  role: string }
  subdomain M {
    context C {
      aggregate Lead with crudish {
        name: string
        operation nudge() { emit Nudged { lead: id } }
      }
      event Nudged { ${eventField} }
      workflow follow {
        ${stateField}
        create(e: Nudged) by e.lead { }
      }
    }
  }
}`;

async function flow(eventField: string, stateField: string) {
  const loom = await buildLoomModel(model(eventField, stateField));
  return validateLoomModel(loom).filter((d) => d.code === "loom.sensitive-flow");
}

describe("loom.sensitive-flow", () => {
  it("refuses a routing key read off a tagged event field", async () => {
    const ds = await flow("lead: Lead id sensitive(pii)", "lead: Lead id");
    expect(ds.map((d) => [d.severity, d.source])).toEqual([["error", "C/follow"]]);
    expect(ds[0]!.message).toContain("'Nudged.lead'");
  });

  it("refuses a tagged correlation field", async () => {
    const ds = await flow("lead: Lead id", "lead: Lead id sensitive(pii)");
    expect(ds.map((d) => d.message.includes("'follow.lead'"))).toEqual([true]);
  });

  it("accepts an untagged routing value", async () => {
    expect(await flow("lead: Lead id", "lead: Lead id")).toEqual([]);
  });
});
