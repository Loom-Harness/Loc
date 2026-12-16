// Field names Ecto / Elixir reserve on a schema struct — legal `.ddd`
// identifiers, each probed against `mix compile --warnings-as-errors`
// (Elixir 1.18.4, ecto 3.14.2):
//
//   inserted_at / updated_at / insertedAt   (aggregate ROOT or entity part)
//     → an ORDINARY declared column.  No schema or migration uses Ecto's
//       bundled `timestamps()` (every table carries exactly the shared
//       migration's columns, which another backend may have created), so
//       nothing else defines the field.
//   createdAt / updatedAt on an entity part (embedded or relational)
//     → an ORDINARY declared column: nothing stamps a part, so the part
//       schema declares and casts it.  Skipping it as a root-style audit name
//       left it in `@derive {Jason.Encoder, only: …}` with no struct key
//       ("`:only` specified keys ([:updated_at]) that are not defined in
//       defstruct") and a relational `created_at` NOT NULL column unwritten.
//   __meta__ / __struct__   (any record)
//     → "field/association :__meta__ already exists on schema" / "cannot set
//       :__struct__ in struct definition"; pydantic also ignores dunder
//       fields.  REFUSED on every backend (`loom.dunder-field-name`).
//   meta / updatedAt   (aggregate ROOT)
//     → compile clean; untouched.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

function system(body: string, platform = "elixir", contextExtras = ""): string {
  return `
system E {
  subdomain D {
    context Ec with scaffoldHandlers {
      ${contextExtras}
      aggregate Thing with crudish {
        ${body}
        label: string
      }
      repository Things for Thing { }
    }
  }
  api EcApi with scaffoldApi(of: D)
  storage pg { type: postgres }
  resource ecState { for: Ec, kind: state, use: pg }
  deployable api {
    platform: ${platformSource(platform)}
    contexts: [Ec]
    dataSources: [ecState]
    serves: EcApi
    port: 4000
  }
}`;
}

async function codes(source: string, code: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === code)
    .map((d) => d.message);
}

describe("loom.dunder-field-name", () => {
  const CODE = "loom.dunder-field-name";

  it("is universal — node and python refuse it too", async () => {
    expect(await codes(system("__meta__: string", "node"), CODE)).toHaveLength(1);
    expect(await codes(system("__meta__: string", "python"), CODE)).toHaveLength(1);
  });

  it("covers value objects, events and declared payloads", async () => {
    const diags = await codes(
      system(
        "",
        "elixir",
        `valueObject Box { __meta__: string }
      event Moved { __struct__: string }
      command Go { __meta__: string }`,
      ),
      CODE,
    );
    expect(diags.map((d) => d.split(" declares")[0])).toEqual([
      "'Ec.Box'",
      "'Ec.Moved'",
      "'Ec.Go'",
    ]);
  });

  it("leaves single-underscore and plain names alone", async () => {
    expect(
      await codes(system("meta: string\n        _meta: string\n        meta__: string"), CODE),
    ).toEqual([]);
  });
});
