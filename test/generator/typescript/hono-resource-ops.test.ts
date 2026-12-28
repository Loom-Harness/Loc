// Phase 4a — hono emits resource-op call sites + s3 verb helpers.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { workflowText } from "../../_helpers/node-layout.js";

const SRC = `
system Sys {
  subdomain Sales { context Sales has handlers {
    aggregate Order is optimisticallyConcurrent { name: string }
    workflow Archive {
      create(name: string) {
      let prev = salesFiles.get("orders/" + name)
      salesFiles.put("orders/" + name, name)
    }
    }
  } }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  storage files { type: s3, config: { bucket: "app-files" } }
  resource salesState { for: Sales, kind: state, use: pg }
  resource salesFiles { for: Sales, kind: objectStore, use: files }
  deployable api { platform: node, contexts: [Sales], dataSources: [salesState, salesFiles], port: 3000 serves: SalesApi }
}`;

describe("hono resource-op emission", () => {
  it("emits async put/get verb helpers in the s3 client module", async () => {
    const files = await generateSystemFiles(SRC);
    const s3 = files.get("api/platform/resources/s3.ts")!;
    expect(s3).toMatch(/PutObjectCommand/);
    expect(s3).toMatch(/GetObjectCommand/);
    expect(s3).toMatch(/export async function salesFiles\$put\(key: string, body: unknown\)/);
    expect(s3).toMatch(/export async function salesFiles\$get\(key: string\)/);
    expect(s3).toMatch(/JSON\.stringify\(body\)/);
  });

  it("renders the workflow body calling the awaited verb helpers", async () => {
    const files = await generateSystemFiles(SRC);
    const wf = workflowText(files);
    expect(wf).toMatch(/await salesFiles\$get\(/);
    expect(wf).toMatch(/await salesFiles\$put\(/);
  });

  it("imports the verb helpers from the resource client module (so it compiles)", async () => {
    const files = await generateSystemFiles(SRC);
    const wf = workflowText(files);
    expect(wf).toMatch(
      /import \{\n {2}salesFiles\$get,\n {2}salesFiles\$put,\n\} from "\.\.\/platform\/resources\/s3";/,
    );
  });
});
