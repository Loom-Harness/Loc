// A refused start "changes nothing", so its refusal precedes every effect,
// an outside call bound by a `let` included.  An ordering in the emitted
// source: booting it needs an object store.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { workflowText } from "../../_helpers/node-layout.js";

const SRC = `
system T {
  subdomain D {
    context Sales has handlers {
      aggregate Note is optimisticallyConcurrent, has crud { label: string }
      workflow Fulfil {
        note: Note id
        create(note: Note id, label: string) {
          let stored = salesFiles.put("receipts/" + label, label)
          send CreateNote { label: label }
        }
      }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  storage s3 { type: s3, config: { bucket: "b" } }
  resource st { for: Sales, kind: state, use: pg }
  resource salesFiles { for: Sales, kind: objectStore, use: s3 }
  deployable d { platform: node, contexts: [Sales], dataSources: [st, salesFiles], serves: A, port: 4000 }
}
`;

describe("node: a refused workflow start", () => {
  it("is thrown before an outside call a let binds", async () => {
    const files = await generateSystemFiles(SRC);
    const workflows = files.get("d/http/workflows.ts") ?? workflowText(files);
    const refusal = workflows.indexOf("problem.workflow-already-started");
    const put = workflows.indexOf("receipts/");
    expect(refusal).toBeGreaterThan(0);
    expect(workflows.slice(put - 1)).toMatch(/^`receipts\/\$\{/);
    expect(put).toBeGreaterThan(refusal);
  });
});
