// ---------------------------------------------------------------------------
// A value-object collection on an ENTITY PART (`Rule.conditions: Cond[]`).
//
// The shared migration gives the part's list its own id-less child table,
// `rule_conditions` (FK `rule_id`, keyed by ordinal).  Every child-table
// adapter reads and writes that table — none maps a `conditions` column on the
// part row, which the migration never creates.  On a `shape: document`
// aggregate the list lives inside the part's entry in the jsonb blob instead.
// The fixtures are the corpus `part-value-collection` cases, whose `test e2e`
// round-trips the list on every backend's behavioural leg.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import type { Backend } from "../fixtures/corpus/backends.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

async function emitted(
  feature: string,
  backend: Backend,
  suffix: string,
  persistence?: string,
): Promise<string> {
  const files = await generateSystemFiles(corpusSourceFor(feature, backend, persistence));
  const hits = [...files.keys()].filter((p) => p.endsWith(suffix));
  expect(hits, `one emitted path ending in ${suffix}`).toHaveLength(1);
  return files.get(hits[0]!)!;
}

const RELATIONAL = "part-value-collection";

describe("a part's value-object collection — the part's child table", () => {
  it("node drizzle loads it per part row and replaces it under each part on save", async () => {
    const repo = await emitted(RELATIONAL, "node", "/ruleSet.repository.ts");
    expect(repo).toContain(
      "const ruleConditionsRows = await tx.select().from(schema.ruleConditions).where(inArray(schema.ruleConditions.parentId, ruleRows.map((row) => row.id))).orderBy(schema.ruleConditions.ordinal);",
    );
    expect(repo).toContain("conditions: ruleConditionsByPart.get(row.id) ?? []");
    expect(repo).toContain(
      "await tx.delete(schema.ruleConditions).where(eq(schema.ruleConditions.parentId, rule.id));",
    );
    expect(repo).toContain(
      "for (const batch of batches(ruleConditionsList.map((e, i) => ({ parentId: rule.id as string, ordinal: i, attr: e.attr, min: e.min })))) {",
    );
    // The part row itself carries no `conditions` column.
    expect(repo).not.toContain("conditions: rule.conditions");
  });
});
