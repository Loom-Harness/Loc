// Printer coverage for the aggregate-header modifier REGION: `persistedAs:` and
// the `is` / `has` items follow the name, with `abstract` leading.  A dropped
// printer branch is silent (`unfold` ejects source without the modifier), so
// these pin the emission and the round-trip.

import { describe, expect, it } from "vitest";
import type { Aggregate, Model } from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { parseRawResult } from "../../_helpers/index.js";

const SRC = (header: string): string => `system S {
  subdomain M {
    context C {
      ${header} {
        label: string
      }
    }
  }
}
`;

/** Print the whole `system` (recursively exercises the aggregate printer). */
function printedFor(header: string): string {
  const res = parseRawResult(SRC(header));
  expect(res.parserErrors, `fixture must parse: ${header}`).toEqual([]);
  const member = (res.value as Model).members[0]!;
  return printStructural(member);
}

function findAggregate(model: Model): Aggregate {
  const stack: unknown[] = [...((model as unknown as { members?: unknown[] }).members ?? [])];
  while (stack.length) {
    const n = stack.pop() as Record<string, unknown> | undefined;
    if (n?.$type === "Aggregate") return n as unknown as Aggregate;
    for (const k of ["members", "contexts", "subdomains"]) {
      const kids = n?.[k];
      if (Array.isArray(kids)) stack.push(...kids);
    }
  }
  throw new Error("no Aggregate found");
}

describe("aggregate-header modifier printing", () => {
  it("keeps `abstract` leading while the modifiers follow the name", () => {
    const printed = printedFor("abstract aggregate Base persistedAs: eventLog is softDeletable");
    expect(printed).toContain("abstract aggregate Base persistedAs: eventLog is softDeletable");
  });

  // The point of a printer test: what it emits must parse back to the same model.
  it("round-trips through print → re-parse", () => {
    const printed = printedFor("aggregate Cart persistedAs: eventLog has crud");
    const re = parseRawResult(printed);
    expect(re.parserErrors, `printed source must parse:\n${printed}`).toEqual([]);
    const agg = findAggregate(re.value as Model);
    expect(agg.persistedAs).toBe("eventLog");
    expect(agg.header?.items.map((i) => [i.word, i.call.name])).toEqual([["has", "crud"]]);
  });

  it("omits the modifiers when unset (off pays nothing in the printed source)", () => {
    expect(printedFor("aggregate Plain")).toContain("aggregate Plain {");
  });
});
