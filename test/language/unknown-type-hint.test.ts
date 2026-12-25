// The "Did you mean …?" hint on an unknown TYPE (`src/language/ddd-linker.ts`).
//
// The hint's candidate set used to be `streamAllContents(root)` — every named
// node in the document.  That walk runs over the MACRO-EXPANDED tree, so it
// also swept up the operations `has crud` synthesises and the page state
// `has pages` synthesises.  The result was a confidently wrong suggestion
// pointing at something that can never stand in a type position:
//
//   aggregate A has crud { occurredOn: moment }
//     → Unknown type 'date'. Did you mean 'update'?     (a crud operation)
//   … plus a `ui has pages`
//     → Unknown type 'date'. Did you mean 'data'?       (a page state variable)
//
// Following either replaces one error with another.  The candidates are now
// declared TYPES only.  Both halves matter and are asserted here: no
// non-type may be suggested, and a real near-miss on the user's own
// `valueobject` / `enum` must still be suggested (the reason the walk existed).

import { describe, expect, it } from "vitest";
import { parseString } from "../_helpers/parse.js";

const hintFor = (errors: string[]): string | undefined =>
  errors.find((e) => e.includes("Unknown type"));

describe("unknown-type hint candidates are declared types, not every named node", () => {
  it("does not suggest a macro-synthesised operation (`has crud` → 'update')", async () => {
    const { errors } = await parseString(`
      context C has handlers {
        aggregate A has crud { occurredOn: moment }
      }
    `);
    const msg = hintFor(errors);
    expect(msg, "expected the unknown-type diagnostic").toBeDefined();
    expect(msg).not.toContain("Did you mean 'update'");
    expect(msg).not.toContain("Did you mean 'create'");
    expect(msg).not.toContain("Did you mean 'destroy'");
  });

  it("does not suggest a macro-synthesised page state variable ('data')", async () => {
    const { errors } = await parseString(`
      system S {
        context C has handlers {
          aggregate A is optimisticallyConcurrent, has crud { occurredOn: moment  name: string }
        }
        api CApi has routes(of: C)
        ui U has pages(of: [CApi]) { }
        storage primary { type: postgres }
        resource st { for: C, kind: state, use: primary }
        deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none
}
      }
    `);
    const msg = hintFor(errors);
    expect(msg, "expected the unknown-type diagnostic").toBeDefined();
    expect(msg).not.toContain("Did you mean 'data'");
  });

  it("still suggests the user's own value object on a near miss", async () => {
    const { errors } = await parseString(`
      context C has handlers {
        valueObject Cost { amount: decimal }
        aggregate A has crud { m: Cosst  name: string }
      }
    `);
    expect(hintFor(errors)).toContain("Did you mean 'Cost'");
  });

  it("still suggests the user's own enum on a near miss", async () => {
    const { errors } = await parseString(`
      context C has handlers {
        enum Status { Open, Closed }
        aggregate A has crud { s: Staus  name: string }
      }
    `);
    expect(hintFor(errors)).toContain("Did you mean 'Status'");
  });

  it("still suggests a primitive on a near miss", async () => {
    const { errors } = await parseString(`
      context C has handlers {
        aggregate A has crud { n: strng  name: string }
      }
    `);
    expect(hintFor(errors)).toContain("Did you mean 'string'");
  });
});
