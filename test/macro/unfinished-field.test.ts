// A field whose type is still to be written (`note: }`), as an editor sees it on the way
// to every new field: the parser reports it, and what the macros write leaves it out.

import { describe, expect, it } from "vitest";
import { parseString } from "../_helpers/parse.js";

type At = { field?: string; part?: string; value?: string; derived?: string };

const model = (at: At): string => `
system S {
  subdomain D { context C has handlers, dashboard {
    valueObject P { a: int ${at.value ?? ""} }
    aggregate Task is optimisticallyConcurrent has crud {
      title: string  p: P  ps: P[]
      contains legs: Leg[]
      entity Leg { what: string ${at.part ?? ""} }
      derived display: ${at.derived ?? "string = title"}
      ${at.field ?? ""}
    }
  } }
  api A has routes(of: D)
  ui Web has pages(of: [A]), home {
    component Bar(t: Task) { body: Stack { fields(of: Task, from: t), cards(of: Task, from: t) } }
    page Mine { route: "/mine" body: QueryView { of: A.listTasks(), paged: true, data: rows => Table { rows: rows.items, columns(of: Task, except: [title]) } } }
  }
}
language E { term Task { plural: Tasks }  term Leg { plural: Legs } }`;

describe("a field without a type yet", () => {
  it.each<[string, At]>([
    ["an aggregate", { field: "note: " }],
    ["a part", { part: "note: " }],
    ["a value object", { value: "note: " }],
    ["a containment", { field: "contains more: " }],
    ["the display", { derived: "= title" }],
  ])("of %s is the parser's one error", async (_, at) => {
    const { errors } = await parseString(model(at));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(at.derived ? "=" : "}");
  });

  it("NON-VACUITY: the finished model is clean", async () => {
    expect((await parseString(model({ field: "note: string" }))).errors).toEqual([]);
  });
});
