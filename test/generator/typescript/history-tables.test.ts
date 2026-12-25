// The node history-table lookup (`src/generator/typescript/emit/history-tables.ts`):
// a row goes to the table of its TARGET aggregate's context, so the lookup the
// writers go through is keyed by context and aggregate.  One deployable cannot
// host two same-named aggregates today (`loom.hosted-type-name-collision`), so
// this pins the lookup itself on that shape: two contexts' `Order`s, each
// reaching its own context's table.  String-tier by necessity — no booted
// system can carry the shape.

import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import {
  historyRowClass,
  historyRowOf,
  historyTableConst,
  historyTableOf,
  renderHistoryLookup,
} from "../../../src/generator/typescript/emit/history-tables.js";

const TARGETS = [
  { context: "Sales", aggregate: "Order", schema: "sales" },
  { context: "Billing", aggregate: "Order", schema: "billing" },
];

describe("node history lookup — keyed by context and aggregate", () => {
  it("gives each context's same-named aggregate its own context's table", () => {
    expect(renderHistoryLookup(TARGETS, historyTableConst, "provenanceRecordsOf")).toBe(
      [
        "export const provenanceRecordsOf = {",
        "  Sales: {",
        "    Order: salesProvenanceRecords,",
        "  },",
        "  Billing: {",
        "    Order: billingProvenanceRecords,",
        "  },",
        "} as const;",
      ].join("\n"),
    );
    expect(renderHistoryLookup(TARGETS, historyRowClass, "provenanceRecordRowOf")).toContain(
      "  Billing: {\n    Order: BillingProvenanceRecordRow,",
    );
  });

  it("writers name the context with the aggregate", () => {
    expect(historyTableOf("Billing", "Order", "schema")).toBe(
      "schema.provenanceRecordsOf.Billing.Order",
    );
    expect(spellMarkers(historyRowOf("Sales", "Order"))).toBe("provenanceRecordRowOf.Sales.Order");
  });
});
