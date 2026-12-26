// A request handled while a document is being rebuilt.  An update drops the
// document's exported symbols, then re-indexes it a phase later, and the build
// yields in between; an LSP request running there (semantic highlighting reads
// references and types while it walks the tree) sees a half-built workspace.
// Nothing it looks up may outlive the build: the finished document must have
// the diagnostics a fresh one has.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AstUtils, DocumentState, type LangiumDocument, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterAll, describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { isResource, type Model, type Resource } from "../../../src/language/generated/ast.js";
import { extractErrors } from "../../_helpers/parse.js";
import { asRoot } from "../../_helpers/versioned.js";

const SOURCE = `system Shop {
  subdomain Sales {
    context Orders {
      aggregate Order is optimisticallyConcurrent {
        code: string
        operation relabel(next: string) { code := next }
      }
    }
  }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
}
`;

const dir = mkdtempSync(join(tmpdir(), "loom-rebuild-window-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Build `SOURCE`, edit it, and run `request` on the rebuilding document at the
 *  moment its symbols are not yet re-indexed. */
async function rebuildWith(
  name: string,
  request: (doc: LangiumDocument, services: ReturnType<typeof createDddServices>) => void,
): Promise<string[]> {
  const file = join(dir, `${name}.ddd`);
  writeFileSync(file, asRoot(SOURCE));
  const services = createDddServices(NodeFileSystem);
  const { LangiumDocuments, DocumentBuilder } = services.shared.workspace;
  const doc = await LangiumDocuments.getOrCreateDocument(URI.file(file));
  await DocumentBuilder.build([doc], { validation: true });
  let requests = 0;
  const hook = DocumentBuilder.onBuildPhase(DocumentState.Parsed, () => {
    requests++;
    request(doc, services);
  });
  writeFileSync(file, asRoot(`${SOURCE}\n`));
  await DocumentBuilder.update([doc.uri], []);
  hook.dispose();
  expect(requests).toBe(1);
  return extractErrors(doc.diagnostics);
}

const resourceOf = (doc: LangiumDocument): Resource =>
  AstUtils.streamAllContents(doc.parseResult.value as Model)
    .filter(isResource)
    .head()!;

describe("a request handled while its document is rebuilding", () => {
  it("a scope lookup leaves no stale global scope behind", async () => {
    const errors = await rebuildWith("scope", (doc, { Ddd }) => {
      Ddd.references.ScopeProvider.getScope({
        container: resourceOf(doc),
        property: "context",
        reference: { $refText: "Orders" },
      } as never);
    });
    expect(errors).toEqual([]);
  });

  it("a reference it reads is still linked by the build", async () => {
    const errors = await rebuildWith("reference", (doc) => {
      // Unresolvable here: the context is not indexed yet.
      void resourceOf(doc).context?.ref;
    });
    expect(errors).toEqual([]);
  });
});
