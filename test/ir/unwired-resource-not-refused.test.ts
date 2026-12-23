import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

// A capability refusal is about what a deployable wires.  A resource on a hosted
// context that the deployable does not list in `dataSources:` refuses nothing.

const src = (listed: string) => `
  system S {
    subdomain M { context C has handlers { aggregate Thing is optimisticallyConcurrent, has crud { label: string } } }
    storage pg { type: postgres }
    storage kf { type: kafka }
    resource st { for: C, kind: state, use: pg }
    resource ev { for: C, kind: eventLog, use: kf }
    api A has routes(of: M)
    deployable d { platform: node, contexts: [C], dataSources: [${listed}], serves: A, port: 3000 }
  }
`;

const refusals = async (listed: string) => {
  const { model, errors } = await parseString(src(listed));
  expect(errors).toEqual([]);
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.code === "loom.target-unsupported",
  );
};

describe("capability detectors read the deployable's dataSources", () => {
  it("refuses a listed resource and leaves an unlisted one alone", async () => {
    expect(await refusals("st, ev")).toHaveLength(1);
    expect(await refusals("st")).toEqual([]);
  });
});
