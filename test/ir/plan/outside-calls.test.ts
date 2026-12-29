// Which bodies wait for another service while no transaction of the request may be open
// (`callsOutside`, D-REQUEST-TX).

import { describe, expect, it } from "vitest";
import { callsOutside } from "../../../src/ir/plan/outside-effects.js";
import { waitsOutside } from "../../../src/platform/hono/shared/workflow/route.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const SOURCE = `
system S {
  subdomain D {
    context C has handlers {
      aggregate Bill is optimisticallyConcurrent, has crud { total: int }
      port Rates { read today(): int }
      query Rate { }
      queryHandler Rate(q: Rate): int { let r = Rates.today()  return r }
      query Twice { }
      queryHandler Twice(q: Twice): int { let r = send Rate { }  return r + r }
      query One { }
      queryHandler One(q: One): int { return 1 }
      query Hatch { }
      queryHandler Hatch(q: Hatch): int extern;
      query ToHatch { }
      queryHandler ToHatch(q: ToHatch): int { let r = send Hatch { }  return r }
      command Scan { }
      commandHandler Scan(cmd: Scan) extern;
      workflow asks { create(at: int) { let r = send Hatch { }  send CreateBill { total: r + at } } }
      workflow scans { create(at: int) { send CreateBill { total: at }  send Scan { } } }
      workflow price { create(at: int) { let r = Rates.today()  send CreateBill { total: r + at } } }
      workflow priceHeld transactional: default { create(at: int) { let r = Rates.today()  send CreateBill { total: r + at } } }
      workflow plain { create(at: int) { send CreateBill { total: at } } }
    }
  }
}
language Domain { term Bill { plural: Bills } }`;

describe("a body that calls outside the system", () => {
  it("is found by its own call, by hand-written code, and by a handler it sends to", async () => {
    const sys = (await buildLoomModel(SOURCE)).systems[0]!;
    const ctx = sys.subdomains[0]!.contexts[0]!;
    const waits = Object.fromEntries([
      ...ctx.queryHandlers.map((q) => [q.name, callsOutside(q, [ctx])]),
      ...ctx.workflows.map((w) => [w.name, waitsOutside(w, ctx)]),
    ]);
    // `priceHeld` asks for its transaction from the first read on, so it keeps it.
    expect(waits).toMatchObject({
      Rate: true,
      Twice: true,
      One: false,
      Hatch: true,
      ToHatch: true,
      price: true,
      asks: true,
      // A hand-written command is undone with what was stored before it.
      scans: false,
      priceHeld: false,
      plain: false,
    });
  });
});
