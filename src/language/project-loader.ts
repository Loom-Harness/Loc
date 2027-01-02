import type { LangiumDocument, URI } from "langium";
import type { LangiumSharedServices } from "langium/lsp";
import type { Model } from "./generated/ast.js";
import { importedDocuments, isFile } from "./project-documents.js";

/**
 * Loads a multi-file Loom project starting from `entryUri` and
 * walking transitive `import` statements (`importedDocuments`).
 *
 * Each `import "<path>"` resolves relative to the importing file.
 * Reaching the same URI through two paths is fine (deduplicated by
 * the workspace's URI string).  A cycle (file A → B → A) is a
 * `loom.import-cycle` diagnostic on the import that closes it, with the
 * chain, and a missing import target a `loom.import-not-found` one with the
 * resolved absolute path the loader tried.
 *
 * Returns the entry document plus every reachable document, all
 * registered with the shared `LangiumDocuments` index and run
 * through one `DocumentBuilder.build(...)` call so cross-document
 * references resolve through Langium's standard machinery.  Caller
 * picks the entry's `Model` for the system-level orchestration and
 * lowers every document independently (see `mergeLoomModels`).
 *
 * Single-file callers can still use `getOrCreateDocument` directly
 * — this helper is purely additive.
 */
export async function loadProject(
  entryUri: URI,
  shared: LangiumSharedServices,
): Promise<{ entry: LangiumDocument<Model>; all: LangiumDocument<Model>[] }> {
  const { LangiumDocuments, FileSystemProvider, DocumentBuilder } = shared.workspace;
  const entry = (await LangiumDocuments.getOrCreateDocument(entryUri)) as LangiumDocument<Model>;
  const { all, problems } = await importedDocuments(entry, async (uri) =>
    LangiumDocuments.hasDocument(uri) || (await isFile(FileSystemProvider, uri))
      ? LangiumDocuments.getOrCreateDocument(uri)
      : undefined,
  );
  await DocumentBuilder.build(all, { validation: true });
  for (const { doc, diagnostic } of problems)
    doc.diagnostics = [...(doc.diagnostics ?? []), diagnostic];
  return { entry, all };
}
