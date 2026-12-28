// A keystroke, or a second file of the workspace arriving, cancels the build in
// flight.  Langium then announces a phase again for the documents resting at it,
// so a build cancelled right after macro expansion hands the same AST to the
// expander twice.  The finished document must have the diagnostics of an
// uninterrupted build: a second expansion declares every synthesised `create`
// and `destroy` twice, and that error blocks Generate.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cancellation, DocumentState, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterAll, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { extractErrors } from "../../_helpers/parse.js";
import { asRoot } from "../../_helpers/versioned.js";

const SOURCE = `system Shop {
  subdomain Sales {
    context Orders {
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
      }
    }
  }
}
`;

const dir = mkdtempSync(join(tmpdir(), "loom-cancelled-build-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("a build cancelled after macro expansion does not expand the document twice", async () => {
  const file = join(dir, "shop.ddd");
  writeFileSync(file, asRoot(SOURCE));
  const { shared } = createDddServices(NodeFileSystem);
  const { LangiumDocuments, DocumentBuilder } = shared.workspace;
  const doc = await LangiumDocuments.getOrCreateDocument(URI.file(file));

  const source = new Cancellation.CancellationTokenSource();
  const hook = DocumentBuilder.onBuildPhase(DocumentState.IndexedContent, () => source.cancel());
  await expect(DocumentBuilder.update([doc.uri], [], source.token)).rejects.toBeDefined();
  hook.dispose();
  expect(doc.state).toBe(DocumentState.IndexedContent);

  await DocumentBuilder.update([], []);
  expect(doc.state).toBe(DocumentState.Validated);
  expect(extractErrors(doc.diagnostics)).toEqual([]);
});
