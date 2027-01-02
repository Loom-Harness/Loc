// A request handled while a document is being rebuilt.  An update drops the
// document's exported symbols, then re-indexes it a phase later, and the build
// yields in between; an LSP request running there (semantic highlighting reads
// references and types while it walks the tree) sees a half-built workspace.
// Nothing it looks up may outlive the build: the finished document must have
// the diagnostics a fresh one has.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AstUtils, Cancellation, DocumentState, type LangiumDocument, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterAll, describe, expect, it, vi } from "vitest";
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

  /** A project of two files: what reading every reference of `main.ddd` leaves behind, at
   *  the moment an update of `types.ddd` has taken that file out of the index. */
  async function readWhile(name: string, arrives: boolean): Promise<string[]> {
    const types = join(dir, `${name}-types.ddd`);
    const main = join(dir, `${name}.ddd`);
    const TYPES = "enum Size { small, large }\n";
    writeFileSync(
      main,
      asRoot(`import "./${name}-types.ddd"
system Shop { subdomain Sales { context Orders { aggregate Order { size: Size  parent: Order id? } } } }
`),
    );
    if (!arrives) writeFileSync(types, asRoot(TYPES));
    const { shared } = createDddServices(NodeFileSystem);
    const { LangiumDocuments, DocumentBuilder } = shared.workspace;
    const doc = await LangiumDocuments.getOrCreateDocument(URI.file(main));
    if (!arrives) await LangiumDocuments.getOrCreateDocument(URI.file(types));
    DocumentBuilder.updateBuildOptions = { validation: true };
    await DocumentBuilder.build(LangiumDocuments.all.toArray(), { validation: true });
    if (arrives) {
      // An edit of `main.ddd` whose build stops after the parse: nothing was read of it yet.
      const source = new Cancellation.CancellationTokenSource();
      const parsed = DocumentBuilder.onBuildPhase(DocumentState.Parsed, () => source.cancel());
      writeFileSync(main, `${readFileSync(main, "utf8")}\n`);
      await expect(DocumentBuilder.update([doc.uri], [], source.token)).rejects.toBeDefined();
      parsed.dispose();
    }
    const hook = DocumentBuilder.onUpdate(() => {
      for (const node of AstUtils.streamAst(doc.parseResult.value))
        for (const { reference } of AstUtils.streamReferences(node))
          if ("ref" in reference) void reference.ref;
    });
    writeFileSync(types, asRoot(`${TYPES}\n`));
    await DocumentBuilder.update([URI.file(types)], []);
    hook.dispose();
    return extractErrors(doc.diagnostics);
  }

  it("a reference it reads into a file that is out of the index is linked again", async () => {
    expect(await readWhile("edited", false)).toEqual([]);
  });

  it("a file that has just arrived is not read before it is parsed", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await readWhile("arrived", true)).toEqual([]);
    const traces = logged.mock.calls.length;
    logged.mockRestore();
    expect(traces).toBe(0);
  });
});
