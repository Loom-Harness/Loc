// Every entry kind declares the read join points it fires (`ENTRY_KINDS[k].reads`),
// which is what makes `observe onRead` reach every read: a kind that answers rows
// fires both, and one that does not answer rows of the model fires none.  The
// column is required, so a new kind does not compile without it; this holds it
// to the mask points, which say independently what the kind answers with.

import { describe, expect, it } from "vitest";
import { ENTRY_KINDS, type EntryReads } from "../../../src/ir/plan/entry-surface.js";

const rows = Object.entries(ENTRY_KINDS) as [string, { masks: string; reads: EntryReads }][];

describe("entry read join points", () => {
  it("a kind that answers rows fires both, or says why it fires none", () => {
    const silent: string[] = [];
    for (const [kind, { masks, reads }] of rows) {
      if (masks !== "always") continue;
      if (typeof reads === "object" && "none" in reads) silent.push(kind);
      else expect(reads, kind).toEqual(["read", "disclose"]);
    }
    expect(silent).toEqual(["realtimeEvents"]);
  });

  it("a kind whose body decides what it answers leaves it to the body", () => {
    for (const [kind, { masks, reads }] of rows)
      if (masks === "body") expect(reads, kind).toBe("body");
  });

  it("a kind that answers no row fires none", () => {
    for (const [kind, { masks, reads }] of rows) {
      if (masks !== "none") continue;
      const none = reads === "none" || (typeof reads === "object" && "none" in reads);
      expect(none, kind).toBe(true);
    }
  });

  it("a reason is written wherever one is needed", () => {
    for (const [kind, { reads }] of rows)
      if (typeof reads === "object" && "none" in reads)
        expect(reads.none.length, kind).toBeGreaterThan(20);
  });
});
