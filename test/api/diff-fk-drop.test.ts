// `ddd diff` flags a dropped cross-context foreign key as a compatible,
// client-visible note: the OpenAPI document does not move, but a delete the key
// answered with 409 now succeeds.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { diff } from "../../src/api/evolve.js";

const checked = readFileSync("test/fixtures/corpus/cross-context-fk.ddd", "utf8")
  .replace(/__PLATFORM__/g, "node")
  .replace(/\n {2}test e2e[\s\S]*\n {2}}\n(?=})/, "\n");
const unchecked = checked.replace(
  "product: Catalog.Product id\n",
  "product: Catalog.Product id unchecked\n",
);

describe("ddd diff on a dropped foreign key", () => {
  it("notes the drop as compatible, and only the drop", async () => {
    expect(unchecked).not.toBe(checked);
    const dropped = await diff(unchecked, checked);
    const notes = dropped.wireChanges.filter((c) => c.kind === "foreign-key-dropped");
    expect(notes.map((c) => [c.class, c.field])).toEqual([["compatible", "product_id"]]);
    expect(notes[0].detail).toContain("no longer answers 409");
    expect(dropped.breakingForClients).toBe(false);
    const added = await diff(checked, unchecked);
    expect(added.wireChanges.filter((c) => c.kind === "foreign-key-dropped")).toEqual([]);
  });
});
