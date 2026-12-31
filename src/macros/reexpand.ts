// Re-expanding the documents an update leaves stale.
//
// A macro reads the whole import closure of its document (`pages` reads the
// aggregates its apis route), and it writes into the document's own AST.  Langium
// relinks a document whose references an edit elsewhere touched, but keeps that AST,
// so what the macros wrote would go on showing the files as they were.  Each such
// document is parsed again here, and the expander writes into the new root.

import { DocumentState, type LangiumDocument, type Mutable, type URI } from "langium";
import type { LangiumSharedServices } from "langium/lsp";
import { composedFor } from "../language/composed-roots.js";
import type { Model } from "../language/generated/ast.js";

export function registerReexpansion(shared: LangiumSharedServices): void {
  const { DocumentBuilder, IndexManager, LangiumDocuments } = shared.workspace;
  /** The files each document's macros read at its last expansion.  A file deleted
   *  since is no longer in the closure `composedFor` answers. */
  const readFrom = new WeakMap<LangiumDocument, ReadonlySet<string>>();
  const closureOf = (doc: LangiumDocument): string[] =>
    composedFor(doc.parseResult.value as Model).flatMap((r) => r.$document?.uri.toString() ?? []);

  DocumentBuilder.onBuildPhase(DocumentState.IndexedContent, (docs) => {
    for (const doc of docs) readFrom.set(doc, new Set(closureOf(doc)));
  });

  DocumentBuilder.onUpdate((changed: URI[], deleted: URI[]) => {
    // `build` announces the documents it is given as well; it starts from their
    // parsed state and builds no other, so nothing else may be reset for it.
    const edited = new Set([
      ...changed
        .filter((uri) => LangiumDocuments.getDocument(uri)?.state === DocumentState.Changed)
        .map(String),
      ...deleted.map(String),
    ]);
    if (edited.size === 0) return;
    const others = LangiumDocuments.all.filter((d) => !edited.has(d.uri.toString())).toArray();
    const stale = others.filter(
      (doc) =>
        doc.state !== DocumentState.Changed &&
        [...closureOf(doc), ...(readFrom.get(doc) ?? [])].some((uri) => edited.has(uri)),
    );
    if (stale.length === 0) return;
    const reparsed = new Set(stale.map((d) => d.uri.toString()));
    // A document that refers into a reparsed one holds nodes of its former AST.
    for (const doc of others)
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
