import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

const FIXTURE = readFileSync(
  new URL(
    "../system/diagnostic-firing-fixtures/loom.projection-param-type.ddd.txt",
    import.meta.url,
  ),
  "utf8",
);

async function codes(type: string, on = "node"): Promise<(string | undefined)[]> {
  const { diagnostics } = await validate(
    FIXTURE.replace("limit: Lim", `limit: ${type}`)
      .replace("where o.total > limit.n ", "")
      .replace("platform: node", `platform: ${on}`),
  );
  return diagnostics.map((d) => d.code).filter((c) => c === "loom.projection-param-type");
}

it("a projection takes no value object, on any platform", async () => {
  for (const type of ["Lim", "Lim?", "Lim[]", "Money"])
    expect(await codes(type), type).toEqual(["loom.projection-param-type"]);
  expect(await codes("Lim", "python")).toEqual(["loom.projection-param-type"]);
});

it("a scalar, an id and a list of them are free", async () => {
  for (const type of ["int", "date?", "Order id", "string[]", "Order id[]"])
    expect(await codes(type), type).toEqual([]);
});
