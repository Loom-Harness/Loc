// Every entry kind declares the read join points it fires (`ENTRY_KINDS[k].reads`),
// which is what makes `observe onRead` reach every read: a kind that answers rows
// fires both, and one that does not answer rows of the model fires none.  The
// column is required, so a new kind does not compile without it; this holds it
// to the mask points, which say independently what the kind answers with.

import { describe, expect, it } from "vitest";
import { entryReadName } from "../../../src/ir/plan/disclosures.js";
import {
  ENTRY_KINDS,
  type EntryKind,
  type EntryReads,
} from "../../../src/ir/plan/entry-surface.js";

const rows = Object.entries(ENTRY_KINDS) as [string, { masks: string; reads: EntryReads }][];

describe("entry read join points", () => {
  it("a kind that answers rows fires both, or leaves it to its body, or says why it fires none", () => {
    const silent: string[] = [];
    for (const [kind, { masks, reads }] of rows) {
      if (masks === "none") continue;
      if (typeof reads === "object" && "none" in reads) silent.push(kind);
      else expect(reads, kind).toEqual(masks === "body" ? "body" : ["read", "disclose"]);
    }
    expect(silent).toEqual(["realtimeEvents"]);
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

  it("names a read for its observers: the handler, else what it reads", () => {
    const trigger = { via: "http", method: "get", path: "" } as const;
    const name = (kind: EntryKind, owner: Parameters<typeof entryReadName>[0]["owner"]) =>
      entryReadName({ kind, owner, trigger });
    expect(name("getById", { aggregate: "Visit", handler: "GetVisitById" })).toBe("GetVisitById");
    expect(name("history", { aggregate: "Visit" })).toBe("Visit.history");
    expect(name("queryProjection", { projection: "VisitCard" })).toBe("VisitCard");
    expect(name("workflowInstances", { workflow: "Stay" })).toBe("Stay");
    // A command that answers rows keeps the name its writes run under.
    expect(name("operation", { aggregate: "Visit", operation: "close" })).toBe("close");
    expect(name("create", { aggregate: "Visit" })).toBeUndefined();
    expect(name("realtimeEvents", {})).toBeUndefined();
  });
});
