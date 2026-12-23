// A send from a body with no tenant (a timer tick, a reaction to a shared
// event) is judged by what its handler does: one limited to shared data runs
// with no tenant, any other needs `with organizationContext.org = …`.  An
// absence claim, so no booted tier can carry it.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

const model = (handler: string, extra = "") => `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Note is tenantOwned has crud { text: string }
      aggregate Tally has crud {
        n: int
        operation bump() { n := n + 1 }
      }
      aggregate Loud has crud {
        n: int
        operation shout() { emit Noted { at: "x" } }
      }
      aggregate Plan has crud {
        code: string
        operation reprice() { emit Repriced { plan: this.id } }
      }
      event Repriced { plan: Plan id }
      event Noted is tenantOwned { at: string }
      event Counted { at: string }
      criterion AnyNote of Note = text != ""
      ${extra}
      command Work { n: int }
      ${handler}
      workflow w {
        plan: Plan id
        create(e: Repriced) by e.plan { send Work { n: 1 } }
      }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`;

async function refused(handler: string, extra?: string): Promise<boolean> {
  const loom = await buildLoomModelUnchecked(
    model(handler, extra),
    "the refused models are this test's subject",
  );
  return validateLoomModel(loom).some((d) => d.code === "loom.tenantless-tenant-work");
}

const handles = (body: string) => `commandHandler WorkHandler(cmd: Work) { ${body} }`;

describe("a send with no tenant", () => {
  it.each([
    ["creates a shared row", handles("let t = Tally.create(n: cmd.n)")],
    ["changes shared rows", handles("for t in Tally.all() { t.bump() }")],
    ["raises a shared event", handles('emit Counted { at: "x" }')],
  ])("runs when its handler %s", async (_what, handler) => {
    expect(await refused(handler)).toBe(false);
  });

  it("follows a send its handler makes", async () => {
    const next = (body: string) =>
      `command Next { n: int }  commandHandler NextHandler(cmd: Next) { ${body} }`;
    const forward = handles("send Next { n: cmd.n }");
    expect(await refused(forward, next("let t = Tally.create(n: cmd.n)"))).toBe(false);
    expect(await refused(forward, next('let t = Note.create(text: "x")'))).toBe(true);
  });

  it.each([
    ["creates a tenant's row", handles('let t = Note.create(text: "x")')],
    ["reads a tenant's rows", handles("let t = Note.all(AnyNote)")],
    ["reads them in an expression", handles("precondition Note.all(AnyNote).count >= 0")],
    ["raises a tenant event", handles('emit Noted { at: "x" }')],
    ["calls an operation that raises one", handles("for l in Loud.all() { l.shout() }")],
    ["is hand-written", "commandHandler WorkHandler(cmd: Work) extern;"],
  ])("is refused when its handler %s", async (_what, handler) => {
    expect(await refused(handler)).toBe(true);
  });
});
