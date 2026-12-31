// Re-expanding the documents an update leaves stale.
//
// A macro reads the whole import closure of its document (`pages` reads the
// aggregates its apis route), and it writes into the document's own AST.  Langium
// relinks a document whose references an edit elsewhere touched, but keeps that AST,
// so what the macros wrote would go on showing the files as they were.  Each such
// document is parsed again here, and the expander writes into the new root.

import { Cancellation, DocumentState, type LangiumDocument, type Mutable, type URI } from "langium";
import type { LangiumSharedServices } from "langium/lsp";
import { composedFor } from "../language/composed-roots.js";
import type { Model } from "../language/generated/ast.js";

export function registerReexpansion(shared: LangiumSharedServices): void {
  const { DocumentBuilder, IndexManager, LangiumDocuments, LangiumDocumentFactory } =
    shared.workspace;
  /** The files each document's macros read at its last expansion.  A file deleted
   *  since is no longer in the closure `composedFor` answers. */
  const readFrom = new WeakMap<LangiumDocument, ReadonlySet<string>>();
  const closureOf = (doc: LangiumDocument): string[] =>
    composedFor(doc.parseResult.value as Model).flatMap((r) => r.$document?.uri.toString() ?? []);

  DocumentBuilder.onBuildPhase(DocumentState.IndexedContent, (docs) => {
    for (const doc of docs) readFrom.set(doc, new Set(closureOf(doc)));
  });

  /** The text of each document that its last error-free parse read. */
  const readText = new WeakMap<LangiumDocument, string>();
  const parsesCleanly = (doc: LangiumDocument): boolean =>
    doc.parseResult.lexerErrors.length === 0 && doc.parseResult.parserErrors.length === 0;
  DocumentBuilder.onBuildPhase(DocumentState.Parsed, (docs) => {
    for (const doc of docs) if (parsesCleanly(doc)) readText.set(doc, doc.textDocument.getText());
  });

  DocumentBuilder.onUpdate(async (changed: URI[], deleted: URI[]) => {
    const edited = new Set(deleted.map(String));
    for (const uri of changed) {
      const doc = LangiumDocuments.getDocument(uri);
      // `build` announces the documents it is given as well; it starts from their
      // parsed state and builds no other, so nothing else may be reset for it.
      if (doc?.state !== DocumentState.Changed) continue;
      // Parsed here, ahead of the build's own parse phase, which then has nothing to
      // do: a half-typed declaration has no type to expand from, so what read the file
      // keeps what it read until the file parses again.
      await LangiumDocumentFactory.update(doc, Cancellation.CancellationToken.None);
      if (parsesCleanly(doc) && readText.get(doc) !== doc.textDocument.getText())
        edited.add(uri.toString());
    }
    if (edited.size === 0) return;
    const documents = LangiumDocuments.all.toArray();
    // A document announced as changed whose own text is as it was belongs here too: it
    // kept its AST.
    const stale = documents.filter(
      (doc) =>
        !edited.has(doc.uri.toString()) &&
        [...closureOf(doc), ...(readFrom.get(doc) ?? [])].some((uri) => edited.has(uri)),
    );
    if (stale.length === 0) return;
    const reparsed = new Set(stale.map((d) => d.uri.toString()));
    // A document that refers into a reparsed one holds nodes of its former AST.
    for (const doc of documents)
      if (!reparsed.has(doc.uri.toString()) && IndexManager.isAffected(doc, reparsed))
        DocumentBuilder.resetToState(doc, DocumentState.ComputedScopes);
    for (const doc of stale) {
      DocumentBuilder.resetToState(doc, DocumentState.Changed);
      reparse(doc, shared);
    }
  });
}

/** Parse the text `doc` already holds.  The builder's own parse phase keeps the AST
 *  of a document whose text did not change. */
function reparse(doc: Mutable<LangiumDocument>, shared: LangiumSharedServices): void {
  const { parser } = shared.ServiceRegistry.getServices(doc.uri);
  doc.parseResult = parser.LangiumParser.parse(doc.textDocument.getText());
  (doc.parseResult.value as Mutable<Model>).$document = doc;
  doc.state = DocumentState.Parsed;
}
