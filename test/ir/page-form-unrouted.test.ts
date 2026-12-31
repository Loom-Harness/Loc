import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

/** The errors of a page whose one form names `operand` on the ui's api. */
async function errors(form: string, operation: string): Promise<string[]> {
  const { diagnostics } = await validate(`system S {
  subdomain D {
    context C has handlers {
      event Activated { c: Customer id }
      aggregate Customer has crud {
        name: string
        operation activate() { name := "a" emit Activated { c: id } }
      }
      workflow Welcome { cust: Customer id create(e: Activated) by e.c { cust := e.c } }
      workflow Import { cust: Customer id create(c: Customer id) { cust := c } }
    }
  }
  api A has routes(of: D)
  ui W { page M(id: Customer id) { route: "/m/:id" body: Stack { ${form} { A.${operation} } } } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] resources: [st] serves: A port: 4000 }
  deployable w { platform: web targets: d ui: W { A: d } design: shadcn port: 3000 }
}
language Domain { term Customer { plural: Customers } term Welcome { plural: Welcomes } term Import { plural: Imports } }`);
  return diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code}: ${d.message}`);
}

const unrouted = (form: string, operation: string, advice: string): string[] => [
  `loom.api-call-unknown-operation: \`${form} { A.${operation} }\`: api 'A' routes no operation named '${operation}'. ${advice}`,
];

describe("a form that names an operation its api does not route", () => {
  it.each([
    ["CreateForm", "creatCustomer", "createCustomer", ""],
    ["OperationForm", "activatCustomer", "activateCustomer", "(id: id)"],
    ["DestroyForm", "destroyCustmer", "destroyCustomer", "(id: id)"],
    ["WorkflowForm", "startimport", "startImport", ""],
  ])("%s { %s } names the nearest one", async (form, operation, nearest, given) => {
    expect(await errors(form, `${operation}${given}`)).toEqual(
      unrouted(form, operation, `Did you mean \`A.${nearest}\`?`),
    );
    expect(await errors(form, `${nearest}${given}`)).toEqual([]);
  });

  it("a workflow only an event starts has no start", async () => {
    expect(await errors("WorkflowForm", "startWelcome")).toEqual(
      unrouted(
        "WorkflowForm",
        "startWelcome",
        "Check the spelling, or route it in the api. A workflow that only an event starts has no start to call.",
      ),
    );
  });
});
