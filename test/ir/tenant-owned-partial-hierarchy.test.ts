import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

const FIXTURE = readFileSync(
  new URL(
    "../system/diagnostic-firing-fixtures/loom.tenant-owned-partial-hierarchy.ddd.txt",
    import.meta.url,
  ),
  "utf8",
);

async function found(edit: (model: string) => string): Promise<string[]> {
  const { diagnostics } = await validate(edit(FIXTURE));
  return diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code}: ${d.message}`);
}

describe("tenantOwned on a hierarchy", () => {
  it("on one of two subtypes is refused at the base", async () => {
    expect(await found((m) => m)).toEqual([
      "loom.tenant-owned-partial-hierarchy: Of the subtypes of 'Party', 'Person' is 'tenantOwned' and 'Company' is not, so a read of 'Party' would mix tenant data with shared data. Write 'is tenantOwned' on 'Party', or on no subtype.",
    ]);
  });

  it.each<[string, (m: string) => string]>([
    ["on no subtype", (m) => m.replace("extends Party is tenantOwned", "extends Party")],
    [
      "on every subtype",
      (m) => m.replace("Company extends Party", "Company extends Party is tenantOwned"),
    ],
    [
      "on the base",
      (m) =>
        m
          .replace("extends Party is tenantOwned", "extends Party")
          .replace("aggregate Party", "aggregate Party is tenantOwned"),
    ],
  ])("%s is free", async (_where, edit) => {
    expect(await found(edit)).toEqual([]);
  });
});
