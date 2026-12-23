// D-WORKFLOW-STEPS: a workflow changes aggregates only through commands: a `create` / `on` body
// that creates, changes or removes one itself is refused at that statement; one
// that reads, sends, emits or keeps its own state is not.

import { describe, expect, it } from "vitest";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import type { LoomDiagnostic } from "../../src/ir/validate/checks/diagnostic.js";
import { validateWorkflowChanges } from "../../src/ir/validate/checks/workflow-changes-checks.js";
import { buildLoomModel } from "../_helpers/index.js";

async function changes(members: string): Promise<string[]> {
  const model = await buildLoomModel(`
    context C {
      event Noted { at: datetime }
      aggregate Order {
        n: int
        create(n: int) { n := n }
        operation bump(): int { n := n + 1  return n }
        destroy { }
      }
      criterion Big of Order = n > 10
      command Bump { order: Order id }
      commandHandler BumpHandler(cmd: Bump) { let o = Order.get(cmd.order)  o.bump() }
      ${members}
    }`);
  const diags: LoomDiagnostic[] = [];
  for (const ctx of allContexts(model)) validateWorkflowChanges(ctx, diags);
  return diags.map((d) => /'([^']*\(…\))'/.exec(d.message)?.[1] ?? d.message);
}

const wf = (body: string) => `workflow W { create(id: Order id) { ${body} } }`;

describe("loom.workflow-changes-aggregate", () => {
  it.each([
    ["a statement call", "let o = Order.get(id)  o.bump()", ["o.bump(…)"]],
    ["a `let`-bound call", "let o = Order.get(id)  let r = o.bump()", ["o.bump(…)"]],
    ["a call inside an expression", "let o = Order.get(id)  let r = o.bump() + 1", ["o.bump(…)"]],
    ["a create", "let o = Order.create(n: 1)", ["Order.create(…)"]],
    ["a removal", "let o = Order.get(id)  Order.remove(o)", ["Order.remove(…)"]],
    [
      "a `let`-bound removal",
      "let o = Order.get(id)  let g = Order.remove(o)",
      ["Order.remove(…)"],
    ],
    ["a loop body, once", "for o in Order.all(Big) { o.bump() }", ["o.bump(…)"]],
    [
      "both branches",
      "let o = Order.get(id)  if o.n > 1 { o.bump() } else { o.bump() }",
      ["o.bump(…)", "o.bump(…)"],
    ],
  ])("refuses %s", async (_what, body, expected) => {
    expect(await changes(wf(body))).toEqual(expected);
  });

  it("refuses it in an `on` reaction", async () => {
    expect(
      await changes(`workflow W { on(e: Noted) { for o in Order.all(Big) { o.bump() } } }`),
    ).toEqual(["o.bump(…)"]);
  });

  it("admits reads, a send and an emit, and any change in a handler", async () => {
    expect(
      await changes(
        wf(
          "let o = Order.get(id)  precondition o.n > 0  send Bump { order: id }  emit Noted { at: now() }",
        ),
      ),
    ).toEqual([]);
  });
});
