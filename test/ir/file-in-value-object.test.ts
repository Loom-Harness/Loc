// A `File` held only inside a value object needs an object store and the file
// routes, as a direct `File` field does.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel, generateSystemFiles } from "../_helpers/index.js";

const source = (store: boolean): string => `
system S {
  subdomain Sales {
    context Work has handlers {
      valueObject Att { label: string  file: File }
      aggregate Doc has crud { title: string  att: Att }
    }
  }
  api A has routes(of: Sales)
  storage pg { type: postgres }
  storage blob { type: s3  config: { bucket: "docs" } }
  resource st { for: Work, kind: state, use: pg }
  ${store ? "resource files { for: Work, kind: objectStore, use: blob }" : ""}
  deployable api { platform: node contexts: [Work] dataSources: [st${store ? ", files" : ""}] serves: A port: 3000 }
}
language Domain { term Doc { plural: Docs } term Att { plural: Atts } }
`;

describe("a File inside a value object", () => {
  it("is refused without an object store, naming its path", async () => {
    const hits = validateLoomModel(await buildLoomModel(source(false))).filter(
      (d) => d.code === "loom.file-field-needs-object-storage",
    );
    expect(hits.map((d) => d.message).join("\n")).toContain("att.file");
  });

  it("gets the file routes over the bound store", async () => {
    const files = await generateSystemFiles(source(true));
    expect([...files.keys()]).toContain("api/host/files.store.ts");
  });
});
