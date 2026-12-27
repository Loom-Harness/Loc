// The implicit model-text owner and the explicit `label(X)` agree: a context
// that references a type it does not declare while two others do is reported
// (`loom.model-text-implicit-ambiguous`); the neighbouring spellings stay legal.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const CODE = "loom.model-text-implicit-ambiguous";

async function codes(source: string): Promise<{ code?: string; message: string }[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter((d) => d.code === CODE);
}

const system = (
  home: string,
  ui = "api DApi has routes(of: D) ui WebApp has pages(of: [DApi]), home { }",
) => `
system S {
  subdomain D {
    context Alpha has handlers { aggregate Widget has crud { n: int } enum Status { On, Off } }
    context Beta has handlers { aggregate Gadget has crud { n: int } enum Status { Up, Down } }
    ${home}
  }
  ${ui}
}`;

describe("implicit model-text owner ambiguity", () => {
  it("a context referencing a type two other contexts declare is reported once, naming them", async () => {
    const d = await codes(
      system("context Home has handlers { aggregate Hub has crud { s: Status } }"),
    );
    expect(d).toHaveLength(1);
    expect(d[0]!.message).toContain("'Home'");
    expect(d[0]!.message).toContain("Alpha, Beta");
  });

  it("the home context declaring the type settles it", async () => {
    const d = await codes(
      system(
        "context Home has handlers { aggregate Hub has crud { s: Status } enum Status { Lo, Hi } }",
      ),
    );
    expect(d).toEqual([]);
  });

  it("a type only one other context declares is not ambiguous", async () => {
    const d = await codes(`
system S {
  subdomain D {
    context Alpha has handlers { aggregate Widget is optimisticallyConcurrent, has crud { n: int } enum Status { On, Off } }
    context Home has handlers { aggregate Hub is optimisticallyConcurrent, has crud { s: Status } }
  }
  ui WebApp has pages(of: [DApi]), home { }
}`);
    expect(d).toEqual([]);
  });

  it("a system without a ui renders no implicit label", async () => {
    const d = await codes(
      system("context Home has handlers { aggregate Hub has crud { s: Status } }", ""),
    );
    expect(d).toEqual([]);
  });
});
