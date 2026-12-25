// React API-client coverage for the paged list read (payload-transport-layer.md,
// P3b emission — React slice).  The paged `all` (the auto-findAll) emits a
// `<Agg>Paged` response schema, adds 1-based `page`/`pageSize` to its query
// schema, and the generated React Query hook
// parses the paged envelope — so a hono-served react frontend consumes the same
// wire shape the backend emits.

import { describe, expect, it } from "vitest";
import { contractAggregate } from "../../../src/generator/_frontend/aggregate-model.js";
import { buildApiModule } from "../../../src/generator/_frontend/api-module.js";
import {
  buildFrontendContract,
  contractOperations,
} from "../../../src/ir/contract/frontend-contract.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { pagedReturn, pagedSortDefault } from "../../../src/ir/stdlib/generics.js";
import { contractResponsesFor } from "../../../src/ir/util/declared-response.js";
import { deriveContextOperations } from "../../../src/ir/util/derived-operations.js";
import { withBackendSystem } from "../../_helpers/backend-system.js";
import { enrichedContexts } from "../../_helpers/ir.js";
import { parseString } from "../../_helpers/parse.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { theSystem } from "../../_helpers/system-view.js";

const SRC = `
  context Inventory {
    aggregate Warehouse { code: string  region: string }
  }
`;

async function apiModule(): Promise<string> {
  const { model } = await parseString(withPlurals(withBackendSystem(SRC, "node").source), {
    validate: false,
  });
  const enriched = enrichLoomModel(lowerModel(model));
  const ctx = enrichedContexts(enriched).find((c) => c.name === "Inventory")!;
  const agg = ctx.aggregates.find((a) => a.name === "Warehouse")!;
  const repo = ctx.repositories.find((r) => r.aggregateName === "Warehouse");
  // The client finds are the repository's auto-\`all\` (no synthesized find
  // is routed).
  const finds = (repo?.finds ?? [])
    .filter((f) => f.name === "all")
    .map((f) => ({
      name: f.name,
      params: f.params,
      returnType: f.returnType,
      ...(pagedReturn(f.returnType) ? { sortDefault: pagedSortDefault(f) } : {}),
    }));
  const contract = buildFrontendContract(enriched, theSystem(enriched));
  return buildApiModule(contractAggregate(contract, "Warehouse", finds), {
    operations: contractOperations(ctx, deriveContextOperations(ctx)),
    records: ctx.payloads,
    finds,
    history: false,
    // The hosted context declares the response records.
    responses: contractResponsesFor(ctx.payloads, agg)!,
  });
}

describe("react api-builder — the paged list read (P3b)", () => {
  it("emits a <Agg>Paged response schema reusing the carrier's response", async () => {
    const api = await apiModule();
    expect(api).toContain(
      "export const WarehousePaged = z.object({ items: z.array(WarehouseResponse), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() });",
    );
    expect(api).toContain("export type WarehousePaged = z.infer<typeof WarehousePaged>;");
  });

  it("adds 1-based page/pageSize to the paged read's query schema", async () => {
    const api = await apiModule();
    expect(api).toContain("export const WarehouseListQuery = z.object({");
    expect(api).toContain("page: z.coerce.number().int().min(1).max(1000000).default(1),");
    expect(api).toContain("pageSize: z.coerce.number().int().min(1).max(500).default(20),");
  });

  it("exposes the caller-facing z.input alias for a paged query (page/pageSize optional)", async () => {
    const api = await apiModule();
    // z.output (z.infer) makes the defaulted page/pageSize required; the
    // input alias is what a caller actually supplies — they may omit them.
    expect(api).toContain(
      "export type WarehouseListQueryInput = z.input<typeof WarehouseListQuery>;",
    );
  });

  it("the hook accepts the input shape and parses the paged envelope", async () => {
    const api = await apiModule();
    // The list read takes no domain parameters, so the query argument is
    // DEFAULTED — a page reading it with nothing to put in the bag type-checks.
    // `{}` satisfies `AllQueryInput` because the input alias makes every paged
    // control optional (that is the assertion just above).
    expect(api).toContain(
      "export function useWarehouseList(query: WarehouseListQueryInput = {}) {",
    );
    expect(api).toContain("return WarehousePaged.parse(response);");
  });
});
