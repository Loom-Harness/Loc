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
    expect(renderHistoryLookup("audit", TARGETS, historyTableConst, "auditRecordsOf")).toBe(
      [
        "export const auditRecordsOf = {",
        "  Sales: {",
        "    Order: salesAuditRecords,",
        "  },",
        "  Billing: {",
        "    Order: billingAuditRecords,",
        "  },",
        "} as const;",
      ].join("\n"),
    );
    expect(
      renderHistoryLookup("provenance", TARGETS, historyRowClass, "provenanceRecordRowOf"),
    ).toContain("  Billing: {\n    Order: BillingProvenanceRecordRow,");
  });

  it("writers name the context with the aggregate", () => {
    expect(historyTableOf("audit", "Billing", "Order", "schema")).toBe(
      "schema.auditRecordsOf.Billing.Order",
    );
    expect(spellMarkers(historyRowOf("provenance", "Sales", "Order"))).toBe(
      "provenanceRecordRowOf.Sales.Order",
    );
  });
});
