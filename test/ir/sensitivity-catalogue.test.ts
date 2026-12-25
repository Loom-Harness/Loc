// Ruling 579 / row 686: a `sensitive(…)` tag must be a category its
// subdomain's `sensitivity { … }` catalogue declares
// (`loom.sensitive-tag-unknown`).  Blocks in one subdomain merge.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (catalogue: string, field: string) => `
system S {
  subdomain HR {
    ${catalogue}
    context People {
      aggregate Person has crud { name: string  ${field} }
    }
  }
}`;

async function unknown(catalogue: string, field: string) {
  const loom = await buildLoomModel(model(catalogue, field));
  return validateLoomModel(loom).filter((d) => d.code === "loom.sensitive-tag-unknown");
}

describe("loom.sensitive-tag-unknown", () => {
  it("accepts a tag the subdomain declares", async () => {
    expect(
      await unknown("sensitivity { pii }", "ssn: string sensitive(pii) of this internal"),
    ).toEqual([]);
  });

  it("refuses a tag the subdomain does not declare, naming the tag", async () => {
    const ds = await unknown(
      "sensitivity { phi }",
      "ssn: string sensitive(pii, phi) of this internal",
    );
    expect(ds.map((d) => [d.severity, d.source])).toEqual([["error", "S/People/Person.ssn"]]);
    expect(ds[0]!.message).toContain("sensitivity { pii }");
  });

  it("refuses every tag when the subdomain declares no catalogue", async () => {
    expect((await unknown("", "ssn: string sensitive(pii) of this internal")).length).toBe(1);
  });

  it("merges the subdomain's blocks", async () => {
    expect(
      await unknown(
        "sensitivity { pii }  sensitivity { phi }",
        "ssn: string sensitive(pii, phi) of this internal",
      ),
    ).toEqual([]);
  });
});
