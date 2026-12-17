// `user Janitor { role: janitor }` and `with currentUser = Janitor | cause`:
// the AST checks over the declaration and the `with` value.  What a block run
// as a service principal DOES is the `service-principal` corpus fixture's
// `test e2e`; this file covers the refusals no booted tier reaches.
import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

function model(principals: string, withValue = "Janitor"): string {
  return `system S {
  roles { clerk grants [ordersRead]  janitor grants [ordersRead] }
  user { id: string  tenantId: string  role: string  permissions: string[] }
  ${principals}
  tenancy by user.tenantId of Org
  subdomain Shop {
    permissions { ordersRead }
    context C has scaffoldHandlers {
      aggregate Org has crudish { name: string }
      aggregate Order is tenantOwned has crudish { title: string }
      command Sweep { order: Order id }
      commandHandler SweepHandler(cmd: Sweep): int {
        with currentUser = ${withValue} {
          let o = Order.get(cmd.order)
        }
        return 1
      }
      policy { write Org requires currentUser.role == janitor }
    }
  }
}`;
}

async function codes(src: string): Promise<string[]> {
  return (await validate(src)).diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");
}

describe("service principals", () => {
  it("admits a declared principal and `cause` as a `with currentUser` value", async () => {
    expect(await codes(model("user Janitor { role: janitor }"))).toEqual([]);
    expect(await codes(model("user Janitor { role: janitor }", "cause"))).toEqual([]);
  });

  it("refuses a value that is neither `cause` nor a declared principal", async () => {
    expect(await codes(model("user Janitor { role: janitor }", "Mallory"))).toEqual([
      "loom.with-provider",
    ]);
  });

  it("refuses a role outside the catalogue", async () => {
    expect(await codes(model("user Janitor { role: superuser }"))).toEqual(["loom.role-unknown"]);
  });

  it("refuses a setting other than role, a missing role and a repeated name", async () => {
    expect(await codes(model("user Janitor { shift: janitor }"))).toEqual([
      "loom.role-service-principal",
      "loom.role-service-principal",
    ]);
    expect(
      await codes(model("user Janitor { role: janitor }\n  user Janitor { role: clerk }")),
    ).toEqual(["loom.role-service-principal"]);
  });
});
