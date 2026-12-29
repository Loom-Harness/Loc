// The rules over a repository read (`get` takes an id, `sort:` goes with a criterion)
// hold for a built-in aggregate as for a declared one, and name what the author wrote.
// The order `sort:` gives is the corpus fixture `dead-letter-error`.

import { describe, expect, it } from "vitest";
import { parseString } from "../_helpers/parse.js";

async function codes(read: string): Promise<string[]> {
  const { diagnostics } = await parseString(`system S { subdomain D { context C has handlers {
    event Rung { note: string }
    channel Bells { carries: Rung  delivery: queue  retention: work }
    aggregate Note { text: string  create(text: string) { text := text  emit Rung { note: text } } }
    criterion Typed(t: string) of DeadLetter = this.type == t
    criterion Named(t: string) of Note = this.text == t
    query Q { t: string }
    response A { n: int }
    queryHandler Read(q: Q): A { let r = ${read}  return A { n: 1 } }
  } } }`);
  return diagnostics
    .filter((d) => String(d.code).startsWith("loom.repo-"))
    .map((d) => `${d.code}: ${String(d.message).slice(0, 60)}`);
}

describe("the repository verbs on a built-in aggregate", () => {
  it.each([
    ["DeadLetter", "Typed"],
    ["Note", "Named"],
  ])("take `sort:` on an `all` over a criterion: %s", async (agg, criterion) => {
    const field = agg === "Note" ? "text" : "error";
    expect(await codes(`${agg}.all(${criterion}(q.t), sort: [${field} desc])`)).toEqual([]);
  });

  it.each([
    ["DeadLetter", "Typed"],
    ["Note", "Named"],
  ])("refuse a criterion where an id belongs: %s", async (agg, criterion) => {
    const found = await codes(`${agg}.get(${criterion}(q.t))`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^loom\.repo-get-criterion/);
  });

  it("name the aggregate, not its repository", async () => {
    const [found] = await codes("DeadLetter.find(Typed(q.t), sort: [error])");
    expect(found).toContain("loom.repo-sort-placement");
    expect(found).toContain("DeadLetter.find(");
  });
});
