// A workflow with no state field is a stateless reaction (`isStatelessWorkflow`):
// its `on` handlers need no `by` and no starter, and everything that addresses
// an instance is refused by name.  Each refusal is a `#stateless` message slug
// on an existing code, so the test pins the MESSAGE as well as the code.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { workflowEmitsCommandRoute } from "../../src/ir/types/queries.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles, parseString } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

function source(body: string, opts: { user?: boolean } = {}) {
  return `
system S {
  roles { admin }
  ${opts.user ? "user { id: guid  role: string }" : ""}
  subdomain D { context Ops {
    aggregate Order { ref: string }
    event OrderPaid { order: Order id }
    event OrderSeen { order: Order id }
    channel bus { carries: OrderPaid  delivery: broadcast  retention: ephemeral }
${body}
  } }
}
language Domain { term Order { plural: Orders } }
`;
}

async function check(body: string, opts: { user?: boolean } = {}) {
  const { model } = await parseString(source(body, opts), { validate: false });
  const ir = enrichLoomModel(lowerModel(model));
  return { diags: validateLoomModel(ir), ir };
}
const errs = (ds: { severity: string; code?: string; message: string }[]) =>
  ds.filter((d) => d.severity === "error");

describe("stateless reactions — field-less workflow with only `on` handlers", () => {
  const stateless = `workflow Ship { on(e: OrderPaid) { emit OrderSeen { order: e.order } } }`;

  it("compiles clean: no starter, no correlation field, no route", async () => {
    const { diags, ir } = await check(stateless);
    expect(errs(diags)).toEqual([]);
    const wf = allContexts(ir)[0].workflows[0];
    expect(workflowEmitsCommandRoute(wf)).toBe(false);
    expect(wf.instanceWireShape).toBeUndefined();
  });

  it("`reactor-without-starter` still fires for a stateful workflow", async () => {
    const { diags } = await check(`workflow Settle {
      order: Order id
      st: string
      on(e: OrderPaid) by e.order { st := "paid" }
    }`);
    expect(errs(diags).map((d) => d.code)).toContain("loom.reactor-without-starter");
  });

  it("`on … by` is refused: nothing to correlate", async () => {
    const { diags } = await check(
      `workflow Ship { on(e: OrderPaid) by e.order { emit OrderSeen { order: e.order } } }`,
    );
    const d = errs(diags).find((x) => x.code === "loom.workflow-correlation-required");
    expect(d?.message).toContain("no instance to correlate");
  });

  it("`eventSourced` is refused, naming what would make it stateful", async () => {
    const { diags } = await check(
      `workflow Ship persistedAs: eventLog { on(e: OrderPaid) { emit OrderSeen { order: e.order } } }`,
    );
    const d = errs(diags).find((x) => x.code === "loom.workflow-correlation-required");
    expect(d?.message).toContain("declares no state field");
    expect(d?.message).toContain("drop 'persistedAs: eventLog'");
  });

  it("a header `requires` is refused", async () => {
    const { diags } = await check(
      `workflow Ship requires currentUser.role == admin { on(e: OrderPaid) { emit OrderSeen { order: e.order } } }`,
      { user: true },
    );
    const d = errs(diags).find((x) => x.code === "loom.workflow-gate-not-current-user");
    expect(d?.message).toContain("no instance reads");
  });

  it("`apply` is refused, naming the missing state", async () => {
    // An AST-level refusal: it is raised by the language validator.
    const { errors } = await parseString(
      source(`workflow Ship {
      on(e: OrderPaid) { let o = Order.create(ref: "x") }
      apply(e: OrderPaid) { }
    }`),
    );
    expect(errors.some((m) => m.includes("declares no state field"))).toBe(true);
  });

  // Absence: nothing in the emitted tree can observe "no instance machinery",
  // so this is a string assertion by design (docs/testing.md).
  it("emits no state table, no instance route and no command route", async () => {
    const src = readFileSync("test/fixtures/corpus/stateless-reactor.ddd", "utf8");
    for (const platform of ["node", "java", "python", "dotnet", "elixir"]) {
      const files = await generateSystemFiles(
        src.replace("__PLATFORM__", platformSource(platform)),
      );
      const text = [...files.entries()]
        .filter(([path]) => !path.startsWith("docs/") && !path.startsWith("contracts/"))
        .map(([, c]) => c)
        .join("\n");
      expect(text, platform).not.toMatch(/ship_on_placement_state|ShipOnPlacementState/i);
      expect(text, platform).not.toMatch(/workflows\/ship[-_]?on[-_]?placement/i);
    }
  });
});
