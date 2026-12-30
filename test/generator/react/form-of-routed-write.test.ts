// The form of a routed write asks for the fields of the record the route sends
// (D-FORM-BINDS-ACTION).  What it sends and where a refusal shows runs in a
// browser (`test/behavioral/form-write-ui.mjs`); here are the absences no
// running page shows: a field that must not be prefilled, and a call refused.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/index.js";

const source = (o: { form?: string; page?: string; design?: string; framework?: string }) => `
system S {
  user { id: guid  desk: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    context C has handlers {
      aggregate Order has crud {
        code: string
        salary: int mask unless currentUser.desk == "north"
        internal secretNote: string = "n"
        due: datetime
        operation touch() requires true { code := code }
      }
      aggregate Memo has crud { text: string }
      command Adjust { id: Order id, code: string, salary: int, secretNote: string, due: datetime }
      commandHandler Adjust(cmd: Adjust) requires true {
        let o = Order.get(cmd.id)
        o.update(code: cmd.code, salary: cmd.salary, due: cmd.due)
        o.touch()
      }
      command Correct { id: Order id, code: string, salary: int, due: datetime }
      commandHandler Correct(cmd: Correct) {
        let o = Order.get(cmd.id)
        o.update(code: cmd.code, salary: cmd.salary, due: cmd.due)
      }
      query Peek { id: Order id }
      queryHandler Peek(q: Peek): int requires true { return 1 }
    }
  }
  api A has routes(of: Sales) {
    route POST "/orders/{id}/adjust" send C.Adjust
    route POST "/orders/{id}/correct" send C.Correct
    route GET "/orders/{id}/peek" send C.Peek
  }
  ui W ${o.framework ? `{ framework: ${o.framework}` : "{"}
    page P(id: Order id, other: Order id) { route: "/o/:id/:other"  body: ${
      o.page ??
      `QueryView { of: A.getOrderById(id: id), single: true, data: o => ${o.form ?? "OperationForm { A.adjust(id: id) }"} }`
    } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] resources: [st] serves: A port: 3000 auth: required }
  deployable web { platform: web design: ${o.design ?? "shadcn"} targets: api ui: W { A: api } port: 3001 auth: ui }
}
language Domain { term Order { plural: Orders }  term Memo { plural: Memos } }
`;

const seedOf = async (form: string): Promise<string> => {
  const files = await generateSystemFiles(source({ form }));
  const page = files.get("web/src/pages/p.tsx")!;
  return /defaultValues: (\{.*\}),/.exec(page)![1]!;
};

const codes = async (o: Parameters<typeof source>[0]): Promise<string[]> =>
  validateLoomModel(await buildLoomModel(source(o)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");

describe("a form over a hand-written command", () => {
  it("prefills by name and type, never a masked or an internal field", async () => {
    expect(await seedOf("OperationForm { A.adjust(id: id) }")).toBe(
      '{ id: given.id, code: record.code, salary: 0, secretNote: "", due: record.due }',
    );
  });

  it("asks for the masked field its route requires, though the handler is one update", async () => {
    expect(await seedOf("OperationForm { A.correct(id: id) }")).toBe(
      "{ id: given.id, code: record.code, salary: 0, due: record.due }",
    );
  });

  it("prefills nothing from a record the write does not name", async () => {
    const seed = await seedOf("OperationForm { A.adjust(id: other) }");
    expect(seed).not.toContain("record.");
  });

  it("prefills from the record whose id the call gives", async () => {
    expect(await seedOf("OperationForm { A.adjust(id: o.id) }")).toContain("record.code");
  });

  it("prefills nothing when the record is asked for", async () => {
    const seed = await seedOf("OperationForm { A.adjust }");
    expect(seed).toContain('id: ""');
    expect(seed).not.toContain("record.");
  });
});

describe("what a form's operand may be", () => {
  it.each([
    ["the write alone", "OperationForm { A.adjust }"],
    ["with a value given", 'OperationForm { A.adjust(id: id, code: "x") }'],
    ["a create", "OperationForm { A.createOrder(code: o.code) }"],
  ])("takes %s", async (_, form) => {
    expect(await codes({ form })).toEqual([]);
  });

  it("refuses a read", async () => {
    expect(await codes({ form: "OperationForm { A.peek(id: id) }" })).toContain(
      "loom.page-primitive-arg-invalid",
    );
  });

  it.each([
    ["a name the record has no field for", 'OperationForm { A.adjust(id: id, nope: "x") }'],
    ["a value without a name", "OperationForm { A.adjust(id) }"],
    ["another aggregate's id", "OperationForm { A.updateMemo(id: id) }"],
    ["a value of another type", 'OperationForm { A.adjust(id: id, salary: "x") }'],
  ])("refuses %s", async (_, form) => {
    expect(await codes({ form })).toContain("loom.api-call-argument");
  });

  it.each([
    [{ design: "mantine" }],
    [{ design: "vuetify", framework: "vue" }],
  ])("is refused by a frozen target (%o)", async (target) => {
    const page = 'Stack { OperationForm { A.adjust(id: id, code: "x") } }';
    expect(await codes({ page, ...target })).toContain("loom.target-frozen-unsupported");
  });
});
