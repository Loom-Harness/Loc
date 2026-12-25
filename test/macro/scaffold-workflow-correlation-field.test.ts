import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

// The scaffold picks a workflow's correlation field the way phase ⑦ does: an
// optional `X id?` state field is not a candidate.

const src = `
  system S {
    subdomain M {
      context C has handlers {
        aggregate Quote is optimisticallyConcurrent, has crud { ref: string  derived display: string = ref  operation accept() { emit Accepted { quote: id } } }
        aggregate Shipment is optimisticallyConcurrent, has crud { quote: Quote id }
        event Accepted { quote: Quote id }
        workflow Book {
          quoteId: Quote id
          shipmentId: Shipment id?
          create(e: Accepted) by e.quote {
            let s: Shipment id = send CreateShipment { quote: e.quote }
            shipmentId := s
          }
        }
      }
    }
    api A has routes(of: M)
    ui W has scaffold(subdomains: [M], api: [A]) { }
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: W { A: api }, port: 3001 }
  }
`;

describe("scaffold over a workflow with an optional id state field", () => {
  it("validates", async () => {
    const { model, errors } = await parseString(src);
    expect(errors).toEqual([]);
    const diags = validateLoomModel(enrichLoomModel(lowerModel(model)));
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });
});
