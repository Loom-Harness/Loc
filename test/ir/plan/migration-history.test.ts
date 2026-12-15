// The migration history plan facts: which chains a deployable applies, in which
// order, each with the schema its own history lives in (`chainHistories`,
// `src/ir/plan/migration-chains.ts`), and which contexts keep an audit or
// provenance history table, in which schema (`src/ir/plan/history-tables.ts`).
// Pure IR facts, pinned here; that every backend's runner keeps each chain's
// history where this says is the migration-evolution legs' runtime check.

import { describe, expect, it } from "vitest";
import { historySchemas, keepsHistory } from "../../../src/ir/plan/history-tables.js";
import { ChainOrderCycle, chainHistories } from "../../../src/ir/plan/migration-chains.js";
import type { MigrationsIR } from "../../../src/ir/types/migrations-ir.js";
import type { LoomDiagnostic } from "../../../src/ir/validate/checks/diagnostic.js";
import { validateFrozenTargets } from "../../../src/ir/validate/checks/frozen-target-checks.js";
import { MigrationMoveCycleError } from "../../../src/system/migration-chain.js";
import { generateSystemFiles, recordChain } from "../../_helpers/generate.js";
import { buildLoomModel, systemContexts } from "../../_helpers/ir.js";

const SRC = `
system S {
  subdomain Core {
    context Sales {
      aggregate Order with crudish { ref: string  operation confirm() audited { } }
      repository Orders for Order { }
    }
    context Billing {
      aggregate Invoice with crudish { total: int provenanced }
      repository Invoices for Invoice { }
    }
    context Plain {
      aggregate Note with crudish { text: string }
      repository Notes for Note { }
    }
  }
  storage pg { type: postgres }
  resource salesState { for: Sales, kind: state, use: pg, schema: "shop" }
  resource billingState { for: Billing, kind: state, use: pg }
  resource plainState { for: Plain, kind: state, use: pg }
  deployable api { platform: node, contexts: [Sales, Billing, Plain], dataSources: [salesState, billingState, plainState], port: 3000, serves: none
}
}
`;

function gen(
  chain: MigrationsIR["chain"],
  module: string,
  version: string,
  withSteps = true,
): MigrationsIR {
  return {
    chain,
    module,
    storageName: "",
    baseline: null,
    next: { schemaVersion: 1, tables: [] },
    steps: withSteps ? [{ op: "dropTable", name: `t_${version}` }] : [],
    version,
    name: "Initial",
  };
}

describe("chainHistories", () => {
  it("orders the deployable chain first, then the context chains in declaration order, each with its history schema", async () => {
    const sys = (await buildLoomModel(SRC)).systems[0]!;
    const histories = chainHistories(sys, [
      gen("context", "Plain", "20260101000003"),
      gen("context", "Billing", "20260101000002"),
      gen("deployable", "api", "20260101000009"),
      gen("context", "Sales", "20260101000001"),
      gen("context", "Sales", "20260101000010"),
    ]);
    expect(histories.map((h) => [h.kind, h.name, h.schema])).toEqual([
      ["deployable", "api", "api"],
      ["context", "Sales", "shop"],
      ["context", "Billing", "billing"],
      ["context", "Plain", "plain"],
    ]);
    // A chain's generations stay together, in version order.
    expect(histories[1]!.migrations.map((m) => m.version)).toEqual([
      "20260101000001",
      "20260101000010",
    ]);
  });

  it("leaves out a chain with nothing to apply", async () => {
    const sys = (await buildLoomModel(SRC)).systems[0]!;
    const histories = chainHistories(sys, [
      gen("deployable", "api", "20260101000000", false),
      gen("context", "Sales", "20260101000001"),
    ]);
    expect(histories.map((h) => h.name)).toEqual(["Sales"]);
  });
});

/** A generation of context `module` moving table `t` in from `fromSchema`. */
function moveIn(module: string, version: string, fromSchema: string): MigrationsIR {
  return {
    ...gen("context", module, version),
    steps: [{ op: "renameTable", from: "t", to: "t", schema: "x", fromSchema }],
  };
}

describe("chainHistories — a chain that moves a table in applies after its source", () => {
  it("puts the source chain first when the target context is declared before it", async () => {
    const sys = (await buildLoomModel(SRC)).systems[0]!;
    // Sales is declared first, but its second generation moves a table in
    // from Billing's schema: on a fresh database Billing must create it first.
    const histories = chainHistories(sys, [
      gen("context", "Sales", "20260101000000"),
      gen("context", "Billing", "20260101000001"),
      gen("context", "Plain", "20260101000002"),
      moveIn("Sales", "20260101000003", "billing"),
    ]);
    expect(histories.map((h) => h.name)).toEqual(["Billing", "Sales", "Plain"]);
  });

  it("finds no order for two chains that each move a table in from the other", async () => {
    const sys = (await buildLoomModel(SRC)).systems[0]!;
    const run = () =>
      chainHistories(sys, [
        gen("context", "Sales", "20260101000000"),
        gen("context", "Billing", "20260101000001"),
        moveIn("Sales", "20260101000002", "billing"),
        moveIn("Billing", "20260101000003", "shop"),
      ]);
    expect(run).toThrow(ChainOrderCycle);
    expect(run).toThrow("contexts 'Billing' and 'Sales'");
  });
});

// `generate system` refuses such a chain before any backend renders it.
describe("loom.migration-move-cycle", () => {
  const model = (where: { note: "A" | "B" }, move?: string) => `
system S {
  subdomain One { context A {
    aggregate Keep with crudish { name: string }
    repository Keeps for Keep { }
    ${where.note === "A" ? "aggregate Note with crudish { text: string }\n    repository Notes for Note { }" : ""}
  } }
  subdomain Two { context B {
    aggregate Shelf with crudish { name: string }
    repository Shelves for Shelf { }
    ${where.note === "B" ? "aggregate Note with crudish { text: string }\n    repository Notes for Note { }" : ""}
  } }
  storage pg { type: postgres }
  resource aState { for: A, kind: state, use: pg }
  resource bState { for: B, kind: state, use: pg }
  deployable api { platform: node, contexts: [A, B], dataSources: [aState, bState], port: 3000, serves: none }
}
${move ? `migration "${move}" { ${move === "to-b" ? "A.Note -> B.Note" : "B.Note -> A.Note"} }` : ""}
`;

  it("refuses a chain whose two contexts each move a table in from the other", async () => {
    const v1 = model({ note: "A" });
    const v2 = model({ note: "B" }, "to-b");
    const v3 = model({ note: "A" }, "to-a");
    const chain = await recordChain([v1, v2, v3]);
    const err = await generateSystemFiles(v3, { migrationChain: chain }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MigrationMoveCycleError);
    expect((err as MigrationMoveCycleError).code).toBe("loom.migration-move-cycle");
    expect((err as Error).message).toContain("a fresh database cannot replay them");
  });

  it("renders a one-way move", async () => {
    const v1 = model({ note: "A" });
    const v2 = model({ note: "B" }, "to-b");
    await expect(
      generateSystemFiles(v2, { migrationChain: await recordChain([v1, v2]) }),
    ).resolves.toBeDefined();
  });
});

describe("history tables", () => {
  it("each context with an audited target or a provenanced field keeps its own, in its schema", async () => {
    const sys = (await buildLoomModel(SRC)).systems[0]!;
    const contexts = systemContexts(sys);
    const byName = (n: string) => contexts.find((c) => c.name === n)!;
    expect(keepsHistory(byName("Sales"), "audit")).toBe(true);
    expect(keepsHistory(byName("Billing"), "audit")).toBe(false);
    expect(keepsHistory(byName("Billing"), "provenance")).toBe(true);
    expect(historySchemas(contexts, sys, "audit")).toEqual(["shop"]);
    expect(historySchemas(contexts, sys, "provenance")).toEqual(["billing"]);
  });
});

// A frozen backend maps one history table per deployable, so it refuses a
// deployable whose audit history spans two context schemas; the reference
// backend writes each to its own table.
describe("history:multiSchema@deployable on a frozen backend", () => {
  const twoAudited = (platform: string, contexts: string) => `
system S {
  subdomain Core {
    context Sales {
      aggregate Order with crudish { ref: string  operation confirm() audited { } }
      repository Orders for Order { }
    }
    context Billing {
      aggregate Invoice with crudish { total: int  operation settle() audited { } }
      repository Invoices for Invoice { }
    }
  }
  storage pg { type: postgres }
  resource salesState { for: Sales, kind: state, use: pg }
  resource billingState { for: Billing, kind: state, use: pg }
  deployable api { platform: ${platform}, contexts: [${contexts}], dataSources: [${contexts === "Sales" ? "salesState" : "salesState, billingState"}], port: 3000, serves: none }
  ${contexts === "Sales" ? "deployable api2 { platform: node, contexts: [Billing], dataSources: [billingState], port: 3001, serves: none }" : ""}
}
`;
  const refusals = async (src: string): Promise<LoomDiagnostic[]> => {
    const diags: LoomDiagnostic[] = [];
    for (const sys of (await buildLoomModel(src)).systems) {
      validateFrozenTargets(sys, diags, ["history:multiSchema@deployable"]);
    }
    return diags;
  };

  it("refuses two audited context schemas on one java deployable", async () => {
    const diags = await refusals(twoAudited("java", "Sales, Billing"));
    expect(diags.map((d) => [d.code, d.source])).toEqual([
      ["loom.target-frozen-unsupported", "Sales"],
      ["loom.target-frozen-unsupported", "Billing"],
    ]);
  });

  it("is silent for one audited context schema per deployable", async () => {
    expect(await refusals(twoAudited("java", "Sales"))).toEqual([]);
  });

  it("is silent on the reference backend", async () => {
    expect(await refusals(twoAudited("node", "Sales, Billing"))).toEqual([]);
  });
});
