// `--trace` logs every rule's result.  What the rule tested stays narrowed for
// the lines after it, so the traced output type-checks where the plain one does.

import { expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { errorsIn } from "../../_helpers/generated-tsc.js";

const SOURCE = `system S {
  subdomain D { context C has handlers {
    aggregate Order has crud {
      name: string
      cap: int?
      floor: int?
      contains bill: Bill?
      entity Bill { city: string }
      operation move(to: string) {
        precondition bill != null
        bill.city := to
      }
      operation raise(by: int) {
        precondition cap != null
        precondition cap > by
        cap := cap + by
      }
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], serves: A, port: 4000 }
}`;

it.each([false, true])("a precondition narrows what it tested (trace: %s)", async (emitTrace) => {
  const files = await generateSystemFiles(SOURCE, { emitTrace });
  const app = new Map([...files].map(([path, text]) => [path.replace(/^d\//, ""), text]));
  expect(app.get("c/order.ts")!.includes("precondition_evaluated")).toBe(emitTrace);
  expect(errorsIn(app, ["c/order.ts"])).toEqual([]);
});
