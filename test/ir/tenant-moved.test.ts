// `loom.tenant-moved`: no body gives a stored row another tenant.  A refusal, so
// no booted tier carries it.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

async function refused(
  operation: string,
  header = "is tenantOwned",
  beside = "",
): Promise<string[]> {
  const loom = await buildLoomModelUnchecked(
    `system S {
  user { id: string  tenantId: O.Org id }
  ${beside.startsWith("capability") ? beside : ""}
  subdomain Sub {
    tenancy using Org
    context O has handlers { aggregate Org { name: string } }
    context C has handlers {
      ${beside.startsWith("capability") ? "" : beside}
      aggregate Job ${header} { code: string  ${operation} }
    }
  }
}`,
    "the refused assignment is this test's subject",
  );
  return validateLoomModel(loom)
    .filter((d) => d.code === "loom.tenant-moved")
    .map((d) => d.source!);
}

describe("loom.tenant-moved", () => {
  it("refuses another tenant, at any depth of the body", async () => {
    expect(await refused("operation move(to: O.Org id) { tenant := to }")).toEqual(["C/Job/move"]);
    expect(
      await refused('operation move(to: O.Org id) { if code == "x" { tenant := to } }'),
    ).toHaveLength(1);
  });

  it("allows a field of shared data named alike", async () => {
    expect(
      await refused("tenant: O.Org id  operation move(to: O.Org id) { tenant := to }", ""),
    ).toEqual([]);
  });

  it.each([
    ["an update stamp", "stamp onUpdate { tenant := owner }"],
    ["a create stamp", "stamp onCreate { tenant := owner }"],
    ["a stamp beside others", 'stamp onUpdate { code := "x"  tenant := owner }'],
    ["a destroy", "destroy { tenant := owner }"],
  ])("refuses %s that sets another tenant", async (_what, member) => {
    expect(await refused(`owner: O.Org id  ${member}`)).toHaveLength(1);
  });

  it("refuses a stamp of the context and of a capability", async () => {
    const stamp = "stamp onUpdate { tenant := owner }";
    const body = "owner: O.Org id";
    expect(await refused(body, "is tenantOwned", stamp)).toHaveLength(1);
    expect(
      await refused(
        body,
        "is tenantOwned, moving",
        `capability moving { owner: O.Org id  ${stamp} }`,
      ),
    ).toHaveLength(1);
  });

  it("refuses an event-sourced fold that sets another tenant", async () => {
    expect(
      await refused(
        "to: O.Org id  apply(e: Moved) { tenant := e.to }",
        "persistedAs: eventLog is tenantOwned",
        "event Moved is tenantOwned { job: Job id  to: O.Org id }",
      ),
    ).toHaveLength(1);
  });

  // The one who writes a shared row may work in another tenant than the row's.
  it("allows the operating tenant in a create stamp alone", async () => {
    expect(await refused("stamp onCreate { tenant := currentTenant }")).toEqual([]);
    expect(await refused("stamp onUpdate { tenant := currentTenant }")).toHaveLength(1);
    expect(await refused("operation take() { tenant := currentTenant }")).toHaveLength(1);
    expect(await refused("owner: O.Org id  stamp onUpdate { code := code }")).toEqual([]);
  });
});
