// Every entry kind declares the write join points it fires (`ENTRY_KINDS[k].writes`),
// which is what makes `observe` reach every write path: a lifecycle route fires
// its own join point, and an entry whose body decides fires any of them through
// the repository save and delete.  The lifecycle rows must agree with their
// gate ladder, so a kind that writes cannot claim `none`.

import { describe, expect, it } from "vitest";
import { ENTRY_KINDS } from "../../../src/ir/plan/entry-surface.js";

const LADDER_WRITES: Record<string, unknown> = {
  create: ["create"],
  destroy: ["delete"],
  operation: ["update"],
};

describe("entry write join points", () => {
  it("a lifecycle route fires exactly its ladder's join point", () => {
    for (const [kind, row] of Object.entries(ENTRY_KINDS)) {
      const want = LADDER_WRITES[row.ladder];
      if (want) expect(row.writes, kind).toEqual(want);
    }
  });

  it("an entry with a body that writes fires every join point through it", () => {
    const body = Object.entries(ENTRY_KINDS)
      .filter(([, r]) => r.writes === "body")
      .map(([k]) => k)
      .sort();
    expect(body).toEqual(
      ["explicitRoute", "reactor", "timer", "workflowEventStart", "workflowStart"].sort(),
    );
    for (const [kind, row] of Object.entries(ENTRY_KINDS)) {
      if (row.ladder === "body") expect(row.writes, kind).toBe("body");
    }
  });

  it("a read or infrastructure entry writes no aggregate row", () => {
    for (const [kind, row] of Object.entries(ENTRY_KINDS)) {
      if (row.ladder === "read" || row.ladder === "projection")
        expect(row.writes, kind).toBe("none");
    }
  });
});
