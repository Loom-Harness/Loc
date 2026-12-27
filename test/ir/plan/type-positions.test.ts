// A cell of `TYPE_POSITIONS` says a type renders in a position, or which code
// refuses it.  The renderer tables cannot disagree with it (`tsc`), and the
// compile sweep holds the rendering cells.  This file holds the refusals: a
// model with the type in that place gets exactly the code the cell names.

import { describe, expect, it } from "vitest";
import {
  TYPE_POSITIONS,
  type TypeKey,
  type TypeWrapper,
} from "../../../src/ir/plan/type-positions.js";
import { validate } from "../../_helpers/versioned.js";

/** Each refused type as an author would write it. */
const SPELLED: Partial<Record<TypeKey, readonly string[]>> = {
  bytes: ["bytes(max: 10)"],
  AuditEntry: ["AuditEntry"],
  duration: ["duration"],
  record: ["Pay", "Err", "Cmd", "Ev"],
  model: ["Ref"],
  union: ["Pay or Cmd", "Either"],
  genericInstance: ["Pay paged"],
  none: ["none"],
  slot: ["slot"],
  action: ["action"],
};

const SUFFIX: Record<TypeWrapper, string> = { plain: "", optional: "?", list: "[]" };

/** The three places a stored field is declared. */
const DECLARED: Record<string, (t: string) => string> = {
  aggregate: (t) => `aggregate H { f: ${t} }`,
  part: (t) => `aggregate H { name: string contains lines: Line[] entity Line { f: ${t} } }`,
  valueObject: (t) => `valueObject V { f: ${t} } aggregate H { v: V }`,
};

const model = (body: string): string => `system M { subdomain D { context C {
  payload Pay { n: int } error Err { n: int } command Cmd { n: int } event Ev { n: int }
  payload Either = Pay or Cmd
  aggregate Ref { label: string }
  ${body}
} } }`;

describe("type positions", () => {
  it("spells every refused type", () => {
    const refused = (cells: (typeof TYPE_POSITIONS)[keyof typeof TYPE_POSITIONS]) =>
      Object.entries(cells)
        .filter(([, w]) => Object.values(w).some((c) => c !== "render"))
        .map(([k]) => k);
    // The stored-field positions refuse every type this file spells; another
    // position refuses a subset (a prop spells an entity or record as its DTO).
    expect(refused(TYPE_POSITIONS.columnRead).sort()).toEqual(Object.keys(SPELLED).sort());
    for (const cells of Object.values(TYPE_POSITIONS)) {
      expect(Object.keys(SPELLED)).toEqual(expect.arrayContaining(refused(cells)));
    }
  });

  it.each(
    Object.keys(DECLARED),
  )("a stored field of an %s refuses with the code its cell names", async (place) => {
    const wrong: string[] = [];
    for (const [key, spellings] of Object.entries(SPELLED)) {
      for (const [wrapper, suffix] of Object.entries(SUFFIX)) {
        const code = TYPE_POSITIONS.columnRead[key as TypeKey][wrapper as TypeWrapper];
        for (const s of spellings) {
          const r = await validate(model(DECLARED[place]!(`${s}${suffix}`)));
          const codes = r.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
          if (!codes.includes(code))
            wrong.push(`${s}${suffix}: ${code}, got ${[...new Set(codes)]}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
