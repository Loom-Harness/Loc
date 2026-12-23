// Whose rows each entry works on (`src/ir/plan/entry-scope.ts`).  The list is
// total over `EntryKind` by its type; what is pinned here is the split a wrong
// row would weaken without a type error.
import { describe, expect, it } from "vitest";
import { entryScopeKind } from "../../../src/ir/plan/entry-scope.js";
import { ENTRY_KINDS, type EntryKind } from "../../../src/ir/plan/entry-surface.js";

const kinds = Object.keys(ENTRY_KINDS) as EntryKind[];
const of = (kind: EntryKind, principal: "caller" | "anonymous" | "system" = "caller") =>
  entryScopeKind({ kind, principal });

describe("entry scope", () => {
  it("an api route works for its caller, or for nobody when it is anonymous", () => {
    for (const kind of kinds.filter((k) => ENTRY_KINDS[k].role === "api")) {
      expect(of(kind), kind).toBe("principal");
      expect(of(kind, "anonymous"), kind).toBe("anonymous");
    }
  });

  it("only a body an event started runs as a reaction", () => {
    expect(kinds.filter((k) => of(k, "system") === "reaction").sort()).toEqual([
      "reactor",
      "workflowEventStart",
    ]);
  });

  it("no route reaches every tenant's rows", () => {
    for (const kind of kinds.filter((k) => ENTRY_KINDS[k].via === "http")) {
      expect(["principal", undefined], kind).toContain(of(kind));
    }
  });
});
