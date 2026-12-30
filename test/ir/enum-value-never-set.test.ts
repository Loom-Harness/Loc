// `loom.enum-value-never-set`: an enum value of an aggregate's state field that
// nothing writes, where no caller can write the field.  One silent model per
// condition that makes the claim uncertain.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

interface Model {
  field?: string;
  create?: string;
  members?: string;
  header?: string;
  base?: string;
  /** No generated handler, which would pass a create field on. */
  bare?: boolean;
  context?: string;
  system?: string;
  top?: string;
}

const model = (m: Model): string => `
system S {
  subdomain Sales { context Ordering ${m.bare ? "" : "has handlers "}{
    enum OrderStatus { Draft, Placed, Cancelled }
    aggregate Order${m.base ?? ""} is optimisticallyConcurrent${m.header ?? ""} {
      customer: string
      ${m.field ?? "status: OrderStatus = Draft"}
      ${m.create ?? "create(customer: string) { customer := customer }"}
      operation place() when status == Draft { status := Placed }
      ${m.members ?? ""}
    }
    ${m.context ?? ""}
  } }
  ${m.system ?? ""}
}
${m.top ?? ""}
`;

async function found(m: Model): Promise<string[]> {
  const parsed = await parseString(model(m));
  if (parsed.errors.length) throw new Error(parsed.errors.join("\n"));
  const diags = validateLoomModel(enrichLoomModel(lowerModel(parsed.model)));
  const errors = diags.filter((d) => d.severity === "error");
  if (errors.length) throw new Error(errors.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return diags
    .filter((d) => d.code === "loom.enum-value-never-set")
    .map((d) => `${d.severity} ${d.source}: ${d.message}`);
}

const NEVER = (values: string, noun = "value") =>
  `warning Ordering/Order/status: No operation sets 'Order.status' to '${values}', and callers cannot write the field. Add the operation, or remove the ${noun}.`;

describe("loom.enum-value-never-set", () => {
  it("names the value no operation sets", async () => {
    expect(await found({})).toEqual([NEVER("Cancelled")]);
  });

  it("names several values in one warning", async () => {
    expect(await found({ field: "status: OrderStatus = Placed" })).toEqual([
      NEVER("Draft' or 'Cancelled", "values"),
    ]);
  });

  it("is cleared by an operation that sets the value, also in a branch", async () => {
    expect(await found({ members: "operation cancel() { status := Cancelled }" })).toEqual([]);
    expect(
      await found({
        members: 'operation cancel() { if customer == "x" { status := Cancelled } }',
      }),
    ).toEqual([]);
  });

  it("does not count a comparison or a gate as setting the value", async () => {
    expect(
      await found({
        members: `operation reopen() {
          precondition status == Cancelled or [Cancelled, Placed].contains(status)
          status := Draft
        }
        derived closed: bool = status == Cancelled`,
      }),
    ).toEqual([NEVER("Cancelled")]);
  });

  describe("stays silent when", () => {
    const silent: Record<string, Model> = {
      "the create takes the field": {
        bare: true,
        create: "create(customer: string, status: OrderStatus) { }",
      },
      "crud's update takes the field": { header: " has crud", create: "" },
      "a parameter writes it": { members: "operation move(to: OrderStatus) { status := to }" },
      "an expression writes it": {
        members: 'operation close() { status := customer == "x" ? Cancelled : Placed }',
      },
      "an extern operation may write it": {
        members: "operation settle() extern { }",
      },
      "an extern handler of the context may write it": {
        context: `command Settle { order: Order id }
          commandHandler Settle(cmd: Settle) extern;`,
      },
      "the value is the default": {
        field: "status: OrderStatus = Cancelled",
        members: "operation reopen() { status := Draft }",
      },
      "a seed row uses it": {
        context: 'seed { Order { customer: "a", status: Cancelled } }',
      },
      "another field of the enum holds it": {
        members: "previous: OrderStatus = Cancelled",
      },
      "another field of the enum takes any value": {
        members: "previous: OrderStatus = Draft  operation note(s: OrderStatus) { previous := s }",
      },
      "a value object holds the enum": { context: "valueObject Leg { at: OrderStatus }" },
      "the create sets it from a parameter": {
        field: "internal status: OrderStatus?",
        create: "create(customer: string, s: OrderStatus) { customer := customer status := s }",
      },
      "a migration backfill writes it": {
        top: 'migration "old-orders" { Order.status := Cancelled }',
      },
      "the aggregate takes part in an inheritance": {
        base: " extends Sale",
        context: "abstract aggregate Sale is optimisticallyConcurrent { note: string? }",
        system: `api SalesApi has routes(of: Sales)
          storage pg { type: postgres }
          resource st { for: Ordering, kind: state, use: pg }
          deployable d { platform: node, contexts: [Ordering], resources: [st], serves: SalesApi, port: 3000 }`,
      },
      "an emitted event names it": {
        context: "event Moved { to: OrderStatus }",
        members: "operation drop() { emit Moved { to: Cancelled } }",
      },
    };
    for (const [name, m] of Object.entries(silent))
      it(name, async () => {
        expect(await found(m)).toEqual([]);
      });

    // The generated sign-in makes an invited member active; no operation does.
    it("a macro wrote the enum", async () => {
      const file = new URL("../behavioral/membership-default-deny.ddd", import.meta.url);
      const parsed = await parseString(readFileSync(file, "utf8"));
      expect(parsed.errors).toEqual([]);
      const loom = enrichLoomModel(lowerModel(parsed.model));
      expect(allContexts(loom).some((c) => c.enums.some((e) => e.values.includes("active")))).toBe(
        true,
      );
      expect(validateLoomModel(loom).filter((d) => d.code === "loom.enum-value-never-set")).toEqual(
        [],
      );
    });
  });
});
