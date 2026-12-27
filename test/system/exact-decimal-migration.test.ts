// The size of a `decimal(p, s)` over time: a size that holds every value of the
// old one is a safe column change, a smaller one is refused until it is allowed,
// and a change of the JSON type (`p` across 15) breaks the clients.

import { describe, expect, it } from "vitest";
import { renderSystemOpenApi } from "../../src/system/openapi.js";
import { diffOpenApi, type OpenApiDocument } from "../../src/system/openapi-diff.js";
import { buildLoomModel } from "../_helpers/index.js";
import { contextMigrations } from "../_helpers/migration-chains.js";
import { withPlurals } from "../_helpers/plurals.js";

const system = async (type: string) => {
  const loom = await buildLoomModel(
    withPlurals(`system S { subdomain D { context C has handlers {
      aggregate Rate has crud { size: ${type} }
    } }
      api Api has routes(of: D)
      storage pg { type: postgres }
      resource st { for: C, kind: state, use: pg }
      deployable d { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: Api }
    }`),
  );
  return loom.systems[0]!;
};

const change = async (from: string, to: string) => {
  const [first] = contextMigrations(await system(from));
  return contextMigrations(await system(to), { C: first!.next });
};

describe("a changed size", () => {
  it.each([
    ["decimal(5, 2)", "decimal(7, 4)"],
    ["decimal(5, 2)", "money"],
    ["money", "decimal(28, 10)"],
    ["decimal(28, 10)", "decimal"],
  ])("%s → %s holds every stored value, so the column just changes", async (from, to) => {
    const [delta] = await change(from, to);
    expect(delta!.steps.map((s) => s.op)).toEqual(["alterColumnType"]);
  });

  it.each([
    ["decimal(7, 4)", "decimal(5, 2)"],
    // One digit more in all, but one fewer before the point.
    ["decimal(5, 2)", "decimal(6, 4)"],
    ["decimal(28, 10)", "money"],
    ["decimal", "decimal(38, 10)"],
  ])("%s → %s may lose digits, so it is refused", async (from, to) => {
    await expect(change(from, to)).rejects.toMatchObject({ code: "loom.migration-destructive" });
  });

  it("changes the JSON type where the precision crosses 15, which breaks the clients", async () => {
    const wire = async (type: string) =>
      JSON.parse([...renderSystemOpenApi(await system(type)).values()][0]!) as OpenApiDocument;
    const breaks = async (from: string, to: string) =>
      diffOpenApi(await wire(from), await wire(to)).changes.filter((c) => c.breaking).length > 0;
    expect(await breaks("decimal(15, 2)", "decimal(16, 2)")).toBe(true);
    expect(await breaks("decimal(5, 2)", "decimal(15, 2)")).toBe(false);
    expect(await breaks("money", "decimal(28, 4)")).toBe(false);
  });
});
