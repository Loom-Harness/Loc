// `loom.tenant-moved`: no operation gives a stored row another tenant.  A refusal, so
// no booted tier carries it.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";

async function refused(operation: string, header = "is tenantOwned"): Promise<string[]> {
  const loom = await buildLoomModelUnchecked(
    `system S {
  user { id: string  tenantId: Org id }
  subdomain Sub {
    tenancy using Org
    context C has handlers {
      aggregate Org { name: string }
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
    expect(await refused("operation move(to: Org id) { tenant := to }")).toEqual(["C/Job/move"]);
    expect(
      await refused('operation move(to: Org id) { if code == "x" { tenant := to } }'),
    ).toHaveLength(1);
  });

  it("allows the tenant the row has, and a field of shared data named alike", async () => {
    expect(await refused("operation keep() { tenant := currentTenant }")).toEqual([]);
    expect(
      await refused("tenant: Org id  operation move(to: Org id) { tenant := to }", ""),
    ).toEqual([]);
  });
});
