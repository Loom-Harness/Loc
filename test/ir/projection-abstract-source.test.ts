// `loom.projection-abstract-source-unsupported` — a query-time projection over
// an abstract aggregate is admitted only where a polymorphic read serves it.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const CODE = "loom.projection-abstract-source-unsupported";

async function refusals(platform: string, projection: string): Promise<string[]> {
  const source = `
system R {
  subdomain S {
    context C has handlers {
      abstract aggregate Unit { code: string }
      abstract aggregate Home extends Unit { beds: int }
      aggregate Flat extends Home has crud { floor: int }
      aggregate Shop extends Unit has crud { useClass: string }
      abstract aggregate Lonely { code: string }
      aggregate Lease has crud { unit: Unit id  note: string }
      projection P { ${projection} }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg, inheritanceUsing: { Unit: sharedTable, Home: sharedTable, Lonely: sharedTable } }
  deployable d { platform: ${platformSource(platform)} contexts: [C] dataSources: [st] serves: A port: 4000 }
}`;
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === CODE)
    .map((d) => d.message);
}

const perRow = "code: string  from Unit as u  select code = u.code";
const join = "code: string  from Lease as l  join Unit as u on l.unit  select code = u.code";
const count = "n: int  from Unit as u  select n = count()";

describe(CODE, () => {
  it("refuses an abstract aggregate with no polymorphic read, on every read shape", async () => {
    for (const projection of [
      "code: string  from Home as h  select code = h.code",
      "n: int  from Home as h  select n = count()",
      "code: string  from Lonely as l  select code = l.code",
    ]) {
      const hits = await refusals("node", projection);
      expect(hits, projection).toHaveLength(1);
      expect(hits[0]).toContain("has no polymorphic read");
    }
  });

  it("admits every read of a hierarchy root on node", async () => {
    for (const projection of [perRow, join, count]) {
      expect(await refusals("node", projection), projection).toEqual([]);
    }
  });

  it("refuses a per-row read or a join of a base on the backends with no base find", async () => {
    for (const platform of ["dotnet", "java", "python"]) {
      for (const projection of [perRow, join]) {
        const hits = await refusals(platform, projection);
        expect(hits, `${platform}: ${projection}`).toHaveLength(1);
        expect(hits[0]).toContain("row by row");
      }
      expect(await refusals(platform, count), platform).toEqual([]);
    }
  });
});
