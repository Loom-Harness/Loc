import { EmptyFileSystem, URI } from "langium";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { EditorOwnedDocumentsModule } from "../../../src/language/lsp/editor-owned-documents.js";
import { asRoot } from "../../_helpers/versioned.js";

// The playground's language server runs on `EmptyFileSystem`: the editor is
// its only document source.  A document the editor closes (a workspace switch
// disposing the previous workspace's models) must leave the server's
// workspace, or its declarations keep competing with the next workspace's
// same-named ones.

// The previous workspace's file declares a value object the new one only names:
// the reference links for as long as the closed copy stays in the server.
const STALE = "valueObject Cost { amount: int }";
const CURRENT = "context Orders { aggregate Order { total: Cost } }";
const UNLINKED = expect.stringContaining("Unknown type 'Cost'");

type Shared = ReturnType<typeof createDddServices>["shared"];

async function settle(shared: Shared): Promise<void> {
  // `fireDocumentUpdate` enqueues the rebuild a microtask later, behind the
  // workspace-ready promise; a read queued after it runs once it finishes.
  await new Promise((r) => setTimeout(r, 0));
  await shared.workspace.WorkspaceLock.read(async () => {});
}

async function setup(withModule: boolean, staleText = STALE, currentText = CURRENT) {
  const { shared } = withModule
    ? createDddServices(EmptyFileSystem, EditorOwnedDocumentsModule)
    : createDddServices(EmptyFileSystem);
  await shared.workspace.WorkspaceManager.initializeWorkspace([]);
  const factory = shared.workspace.LangiumDocumentFactory;
  const docs = shared.workspace.LangiumDocuments;
  // The previous workspace's file, still in the server, then the new one's.
  const stale = factory.fromString(staleText, URI.parse("inmemory:///old/main.ddd"));
  const current = factory.fromString(
    asRoot(currentText),
    URI.parse("inmemory:///workspace/main.ddd"),
  );
  docs.addDocument(stale);
  docs.addDocument(current);
  await shared.workspace.DocumentBuilder.build([stale, current], { validation: true });
  const handler = shared.lsp.DocumentUpdateHandler;
  const close = async (): Promise<void> => {
    handler?.didCloseDocument?.({ document: { uri: stale.uri.toString() } } as never);
    await settle(shared);
  };
  const errors = (): string[] =>
    (docs.getDocument(current.uri)?.diagnostics ?? [])
      .filter((d) => d.severity === 1)
      .map((d) => (typeof d.message === "string" ? d.message : d.message.value));
  return { docs, stale, close, errors };
}

describe("EditorOwnedDocumentsModule", () => {
  it("closing a document removes it from the workspace and re-validates its dependents", async () => {
    const { docs, stale, close, errors } = await setup(true);
    // the precondition the playground hit after a workspace switch
    expect(errors()).toEqual([]);
    await close();
    expect(docs.hasDocument(stale.uri)).toBe(false);
    expect(errors()).toEqual([UNLINKED]);
  });

  it("without it a closed document stays in the workspace (Langium's default, right on a real filesystem)", async () => {
    const { docs, stale, close, errors } = await setup(false);
    await close();
    expect(docs.hasDocument(stale.uri)).toBe(true);
    expect(errors()).toEqual([]);
  });

  // A handler `has handlers` writes copies the field's `Context.Name` type, and
  // that copy follows the source's reference when the declaration goes away.
  it("leaves no synthesised code linked into the closed document", async () => {
    const lib = "context Catalog { aggregate Product has crud { sku: string } }";
    const main = `import "../old/main.ddd"
      system S { subdomain D { context Orders has handlers {
        aggregate Order has crud {
          contains lines: Line[]
          entity Line { productId: Catalog.Product id }
          operation addLine(productId: Catalog.Product id) { lines += Line { productId: productId } }
        }
      } } }`;
    const { close, errors } = await setup(true, lib, main);
    expect(errors()).toEqual([]);
    await close();
    expect(errors().length).toBeGreaterThan(0);
    for (const error of errors()) expect(error).toContain("Unknown type 'Catalog.Product'");
  });
});
