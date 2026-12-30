// A contained part is no column of the aggregate's table, so a condition that runs in the
// database cannot test it.  `this.spare == null` was refused; the bare `spare == null` was
// not, and the generated repository read `schema.jobs.spare`, which `tsc` rejects.
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

async function errors(members: string, job = "", shape = ""): Promise<string[]> {
  const { model, errors: ast } = await parseString(`
system X {
  subdomain S {
    context C has handlers {
      aggregate Job {
        title: string  contains spare: Quote?  entity Quote { note: string }
        ${job}
      }
      ${members}
    }
  }
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p${shape} }
  deployable api { platform: node, contexts: [C], resources: [r], port: 3000, serves: none }
}
language Domain { term Job { plural: Jobs } }`);
  expect(ast).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code}: ${d.message}`);
}

const LIST = "query Q { }  queryHandler Q(q: Q): Job[] { let r = Job.all(NoSpare)  return r }";

describe("a condition on a contained part", () => {
  it.each(["spare == null", "this.spare != null"])("is refused in a criterion: %s", async (c) => {
    for (const shape of ["", ", shape: { Job: embedded }", ", shape: { Job: document }"]) {
      const [found, ...others] = await errors(
        `criterion NoSpare of Job = ${c}  ${LIST}`,
        "",
        shape,
      );
      expect(others).toEqual([]);
      expect(found).toContain("loom.retrieval-where-unknown-field");
      expect(found).toContain("'this.spare' (a contained part is no column");
    }
  });

  it("is refused in a projection's `where` and in a `filter`", async () => {
    const [where] = await errors(
      "projection P { title: string  from Job as j  where j.spare == null  select title = j.title }",
    );
    expect(where).toContain("loom.projection-where-not-queryable");
    expect(where).toContain("'this.spare' (a contained part is no column");
    const [filter] = await errors("", "filter spare == null");
    expect(filter).toContain("loom.criterion-not-selectable");
  });

  it("is taken where the condition runs on a loaded row", async () => {
    expect(await errors("", 'invariant named: spare != null or title != ""')).toEqual([]);
  });
});
