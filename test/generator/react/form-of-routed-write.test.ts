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
        weight: decimal
        hint: string?
        secret pin: string?
        veil: string? mask unless currentUser.desk == "north"
        operation tag(hint: string?, reason: string?) requires true { hint := hint }
        operation lock(pin: string?) requires true { pin := pin }
        operation cover(veil: string?) requires true { veil := veil }
        operation touch(note: string) requires true { code := note }
      }
      aggregate Memo has crud { text: string }
      command Adjust { id: Order id, code: string, salary: int, secretNote: string, due: datetime }
      commandHandler Adjust(cmd: Adjust) requires true {
        let o = Order.get(cmd.id)
        o.update(code: cmd.code, salary: cmd.salary, due: cmd.due)
        o.touch(cmd.code)
      }
      command Correct { id: Order id, code: string, salary: int, due: datetime }
      commandHandler Correct(cmd: Correct) {
        let o = Order.get(cmd.id)
        o.update(code: cmd.code, salary: cmd.salary, due: cmd.due)
      }
      command Remark { id: Order id, hint: string?, reason: string? }
      commandHandler Remark(cmd: Remark) requires true {
        let o = Order.get(cmd.id)
        o.tag(cmd.hint, cmd.reason)
        o.touch("x")
      }
      command Seal { id: Order id, pin: string? }
      commandHandler Seal(cmd: Seal) requires true {
        let o = Order.get(cmd.id)
        o.lock(cmd.pin)
        o.touch("x")
      }
      response OrderCode { code: string }
      query GetCode { id: Order id }
      queryHandler GetCode(q: GetCode): OrderCode requires true {
        let o = Order.get(q.id)
        return OrderCode { code: o.code }
      }
      query Peek { id: Order id }
      queryHandler Peek(q: Peek): int requires true { return 1 }
    }
  }
  api A has routes(of: Sales) {
    route POST "/orders/{id}/adjust" send C.Adjust
    route POST "/orders/{id}/correct" send C.Correct
    route GET "/orders/{id}/peek" send C.Peek
    route GET "/orders/{id}/code" send C.GetCode
    route POST "/orders/{id}/remark" send C.Remark
    route POST "/orders/{id}/seal" send C.Seal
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
  it("prefills by name and type, never an internal field", async () => {
    expect(await seedOf("OperationForm { A.adjust(id: id) }")).toBe(
      "{ id: given.id, code: record.code, salary: record.salary == null ? undefined : record.salary, secretNote: undefined, due: record.due }",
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

describe("a value a form is given", () => {
  it.each([
    ["none for a required field", "code: null"],
    ["one its record may leave out", "salary: o.salary"],
    ["a decimal for an int", "salary: 1.5"],
    ["a decimal for an int, off the record", "salary: o.weight"],
  ])("refuses %s", async (_, given) => {
    expect(await codes({ form: `OperationForm { A.adjust(id: id, ${given}) }` })).toEqual([
      "loom.api-call-argument",
    ]);
  });

  it("refuses a text that is no id", async () => {
    expect(await codes({ form: 'OperationForm { A.adjust(id: "x") }' })).toEqual([
      "loom.api-call-argument",
    ]);
  });

  it("takes a uuid for an id and a whole number for an int", async () => {
    const form =
      'OperationForm { A.adjust(id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", salary: 3) }';
    expect(await codes({ form })).toEqual([]);
  });

  it("refuses an operation given a value and no record", async () => {
    expect(await codes({ form: 'OperationForm { A.touchOrder(note: "x") }' })).toEqual([
      "loom.api-call-argument",
    ]);
  });
});

describe("an optional field whose stored value the page does not hold", () => {
  const view = (read: string, form: string) =>
    `QueryView { of: ${read}, single: true, data: r => OperationForm { ${form} } }`;
  const order = "A.getOrderById(id: id)";
  it.each([
    ["no record is read", "OperationForm { A.remark(id: id) }"],
    ["an operation, no record is read", "OperationForm { A.tagOrder(id: id) }"],
    ["another record is read", view("A.getOrderById(id: other)", "A.remark(id: id)")],
    ["the read leaves it out", view("A.getCode(id: id)", "A.remark(id: id)")],
    ["it is secret", view(order, "A.seal(id: id)")],
    ["an operation, it is secret", view(order, "A.lockOrder(id: id)")],
    ["it is secret, off the record", view(order, "r.lock")],
    ["it is masked and not read", "OperationForm { A.coverOrder(id: id) }"],
  ])("is refused: %s", async (_, page) => {
    expect(await codes({ page })).toEqual(["loom.page-form-value-unseen"]);
  });

  it.each([
    ["the record is read", view(order, "A.remark(id: id)")],
    ["the record names itself", view(order, "A.remark(id: r.id)")],
    ["the value is given", 'OperationForm { A.remark(id: id, hint: "x") }'],
    ["it is masked and read", view(order, "A.coverOrder(id: id)")],
    ["an update leaves it out", view(order, "A.updateOrder(id: id)")],
    ["an update, no record is read", "OperationForm { A.updateOrder(id: id) }"],
  ])("is taken: %s", async (_, page) => {
    expect(await codes({ page })).toEqual([]);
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

  it.each([
    ["a read", "A.peek(id: id)", "loom.page-primitive-arg-invalid"],
    ["a list named alone", "A.listOrders", "loom.api-call-argument"],
  ])("refuses %s, once", async (_, operand, code) => {
    expect(await codes({ form: `OperationForm { ${operand} }` })).toEqual([code]);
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
