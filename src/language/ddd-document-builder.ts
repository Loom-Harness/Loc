// Re-expanding the documents whose macros read a file that changed.
//
// A macro reads the other files of its project (`pages` reads the aggregates its apis
// route) and writes into its own document's AST.  Langium links a document again when
// a file it refers to changed, but keeps that AST, so what the macros wrote would go
// on showing the files as they were.
//
// An edit that changes the declarations of a file (`declarationsOf`) therefore leaves
// the other documents of the project exactly as they are, links and diagnostics
// included, until typing pauses.  Then the macros of the project run again on the side,
// and only a document they write differently is built again.  While the edited file has
// a syntax error nothing that reads it is touched at all.

import {
  Cancellation,
  DefaultDocumentBuilder,
  DocumentState,
  interruptAndCheck,
  type LangiumDocument,
  type Mutable,
  type URI,
} from "langium";
import type { LangiumSharedServices } from "langium/lsp";
import { expandDocuments, getMacroRefDeps, macroDiagnostics } from "../macros/index.js";
import { keepLastGood, lastGoodRoot, rebindRoot } from "./composed-roots.js";
import { declarationsOf } from "./declarations-text.js";
import type { Model } from "./generated/ast.js";
import { sameTree } from "./same-tree.js";
import { connectedTo } from "./validators/composition.js";

/** How long an editor has to be still before the macros run again. */
export const TYPING_PAUSE_MS = 400;

export class DddDocumentBuilder extends DefaultDocumentBuilder {
  /** The documents left as they were, and whether one of them has to be linked again. */
  private readonly owed = new Map<string, boolean>();
  /** The files whose declarations changed since the macros last ran over their project. */
  private readonly moved = new Set<string>();
  /** The last edit left its file with a syntax error. */
  private halfTyped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly shared: LangiumSharedServices) {
    super(shared);
  }

  override async update(
    changed: URI[],
    deleted: URI[],
    cancelToken = Cancellation.CancellationToken.None,
  ): Promise<void> {
    clearTimeout(this.timer);
    const rebuilt = await this.readEdits(changed, deleted);
    if (!this.halfTyped && this.moved.size === 0) this.release(new Set());
    await super.update(rebuilt, deleted, cancelToken);
    if (this.halfTyped || this.moved.size === 0) return;
    // Only an editor types; another caller gets the finished project.
    if (!this.shared.lsp.Connection) return this.expandAgain(cancelToken);
    this.timer = setTimeout(() => {
      this.shared.workspace.WorkspaceLock.write((token) => this.expandAgain(token)).catch((err) =>
        console.error("The macros could not be expanded again.", err),
      );
    }, TYPING_PAUSE_MS);
  }

  /** Parse the edited files ahead of the build, note what it has to leave alone, and
   *  return the files it has to build. */
  private async readEdits(changed: URI[], deleted: URI[]): Promise<URI[]> {
    const edited = new Set<string>();
    const sameText: URI[] = [];
    let halfTyped: string[] = [];
    for (const uri of changed) {
      const key = uri.toString();
      const doc = this.langiumDocuments.getDocument(uri);
      if (!doc || doc.state < DocumentState.IndexedContent) {
        // A new file, or a folder: nothing was written from it yet.
        this.moved.add(key);
        edited.add(key);
        continue;
      }
      const before = doc.parseResult.value as Model;
      const good = hasSyntaxErrors(doc) ? lastGoodRoot(doc) : before;
      const state = doc.state;
      try {
        await this.langiumDocumentFactory.update(doc, Cancellation.CancellationToken.None);
      } catch {
        // The build reads the file again, and reports it.
        edited.add(key);
        continue;
      }
      if (doc.parseResult.value === before) {
        doc.state = state;
        sameText.push(uri);
        continue;
      }
      edited.add(key);
      if (hasSyntaxErrors(doc)) {
        keepLastGood(doc, good);
        halfTyped.push(key);
        continue;
      }
      keepLastGood(doc, undefined);
      if (!good || declarationsOf(good) !== declarationsOf(doc.parseResult.value as Model))
        this.moved.add(key);
    }
    if (edited.size > 0 || deleted.length > 0) this.halfTyped = halfTyped.length > 0;
    for (const uri of deleted) {
      halfTyped = halfTyped.filter((key) => key !== uri.toString());
      this.moved.add(uri.toString());
    }
    for (const key of this.project([...this.moved, ...halfTyped]))
      if (!edited.has(key)) this.owed.set(key, this.owed.get(key) ?? false);
    for (const key of edited) this.owed.delete(key);
    for (const uri of deleted) this.owed.delete(uri.toString());
    return changed.filter((uri) => !sameText.includes(uri) || !this.isLeftAlone(uri.toString()));
  }

  /** The documents that compose with one of `starts`, or whose macros name one. */
  private project(starts: readonly string[]): Set<string> {
    if (starts.length === 0) return new Set();
    return connectedTo(starts, this.langiumDocuments.all, (doc) => {
      const deps = getMacroRefDeps(doc);
      return deps ? [...deps.providers, ...(deps.unresolved ? starts : [])] : [];
    });
  }

  /** Whether the document of `key` stays as it is: it is owed, and has links to keep. */
  private isLeftAlone(key: string): boolean {
    if (!this.owed.has(key)) return false;
    const doc = this.langiumDocuments.all.find((d) => d.uri.toString() === key);
    return !!doc && doc.state >= DocumentState.Linked;
  }

  protected override shouldRelink(doc: LangiumDocument, changedUris: Set<string>): boolean {
    const key = doc.uri.toString();
    const relink = super.shouldRelink(doc, changedUris);
    if (!this.owed.has(key) || doc.state < DocumentState.Linked) return relink;
    if (relink) this.owed.set(key, true);
    return false;
  }

  /** An owed document that an interrupted build left unfinished is linked, for the
   *  requests that wait for it, and not checked against the file being typed in. */
  protected override shouldValidate(doc: LangiumDocument): boolean {
    return !this.owed.has(doc.uri.toString()) && super.shouldValidate(doc);
  }

  /** Let the next build have the owed documents, to link those that need it again. */
  private release(parsedAgain: ReadonlySet<string>): void {
    for (const doc of this.langiumDocuments.all) {
      const key = doc.uri.toString();
      if (this.owed.get(key) && !parsedAgain.has(key))
        this.resetToState(doc, DocumentState.ComputedScopes);
    }
    this.owed.clear();
  }

  private async expandAgain(cancelToken: Cancellation.CancellationToken): Promise<void> {
    const project = this.project([...this.moved]);
    const docs = this.langiumDocuments.all
      .filter((doc) => project.has(doc.uri.toString()) && !hasSyntaxErrors(doc))
      .toArray();
    const different = await this.writtenDifferently(docs, cancelToken);
    // Nothing is waited for from here to the build, so a newer edit finds either all
    // of it undone or all of it done.
    this.moved.clear();
    this.release(new Set(different.map((doc) => doc.uri.toString())));
    for (const doc of different) this.parseAgain(doc);
    await super.update(
      different.map((doc) => doc.uri),
      [],
      cancelToken,
    );
  }

  /** The documents of `docs` in which the macros would now write something else. */
  private async writtenDifferently(
    docs: readonly LangiumDocument[],
    cancelToken: Cancellation.CancellationToken,
  ): Promise<LangiumDocument[]> {
    const fresh = new Map<LangiumDocument, LangiumDocument["parseResult"]>();
    for (const doc of docs) {
      await interruptAndCheck(cancelToken);
      fresh.set(doc, this.parsed(doc));
    }
    const current = docs.map((doc) => [doc, doc.parseResult] as const);
    try {
      for (const [doc, result] of fresh) (doc as Mutable<LangiumDocument>).parseResult = result;
      expandDocuments(docs, this.shared);
    } finally {
      for (const [doc, result] of current) (doc as Mutable<LangiumDocument>).parseResult = result;
    }
    return docs.filter((doc) => {
      const was = doc.parseResult.value;
      const is = fresh.get(doc)!.value;
      return !sameTree(was, is) || reported(was) !== reported(is);
    });
  }

  private parsed(doc: LangiumDocument): LangiumDocument["parseResult"] {
    const { parser } = this.serviceRegistry.getServices(doc.uri);
    const result = parser.LangiumParser.parse<Model>(doc.textDocument.getText());
    (result.value as Mutable<Model>).$document = doc as LangiumDocument<Model>;
    rebindRoot(doc.parseResult.value as Model, result.value);
    return result;
  }

  /** The build's own parse phase keeps the AST of a document whose text did not change. */
  private parseAgain(doc: LangiumDocument): void {
    (doc as Mutable<LangiumDocument>).parseResult = this.parsed(doc);
  }
}

function hasSyntaxErrors(doc: LangiumDocument): boolean {
  return doc.parseResult.lexerErrors.length > 0 || doc.parseResult.parserErrors.length > 0;
}

function reported(root: object): string {
  return macroDiagnostics(root as Model)
    .map((d) => `${d.code} ${d.message}`)
    .join("\n");
}
