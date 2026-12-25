import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// A form's enum input starts with nothing chosen, so an untouched form cannot
// submit a value nobody picked; a declared default is still used.  No booted
// tier leaves the input alone, so the seeds are read from the emitted page.

const src = `
  system S {
    subdomain M { context C has handlers {
      enum Kind { Small, Big }
      valueObject Box { size: Kind  note: string }
      aggregate Parcel is optimisticallyConcurrent, has crud { kind: Kind  alt: Kind = Big  opt: Kind?  boxes: Box[] }
    } }
    api A has routes(of: M)
    ui W has scaffold(subdomains: [M], api: [A]) { }
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: W { A: api }, port: 3001 }
  }

  language Domain {
    term Parcel { plural: Parcels }
    term Box { plural: Boxes }
  }
`;

describe("the seed of an enum input", () => {
  it("is nothing, unless the model declares a default", async () => {
    const form = (await generateSystemFiles(src)).get("web/src/pages/parcels/new.tsx")!;
    expect(form).toContain(
      'defaultValues: { kind: undefined!, alt: "Big", opt: undefined!, boxes: [] },',
    );
    expect(form).toContain('appendBoxes({ size: undefined!, note: "" })');
  });
});
