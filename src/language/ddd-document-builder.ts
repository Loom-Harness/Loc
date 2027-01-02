// Re-expanding the documents whose macros read a file that changed.
//
// A macro reads the other files of its project (`pages` reads the aggregates its apis
// route) and writes into its own document's AST.  Langium links a document again when
// a file it refers to changed, but keeps that AST, so what the macros wrote would go
// on showing the files as they were.
//
// An edit that changes the declarations of a file (`declarationsOf`) therefore leaves
// what the macros wrote into the other documents of the project, and what was reported
// there, until typing pauses.  Those documents are only linked again, so navigation
// finds the edited text.  Then the macros of the project run again on the side, and
// only a document they write differently is built again.  The others are checked again:
// a rule may read the whole project (how many systems it has, which context declares a
// name), and no reference says so.  While the edited file has a syntax error the other
// documents wait.

import {
  type AstNode,
  type BuildOptions,
  Cancellation,
  DefaultDocumentBuilder,
  DocumentState,
  interruptAndCheck,
  isOperationCancelled,
  type LangiumDocument,
  type Mutable,
  type URI,
} from "langium";
import type { LangiumSharedServices } from "langium/lsp";
import type { Diagnostic } from "vscode-languageserver";
import { expandDocuments, getMacroRefDeps, macroDiagnostics } from "../macros/index.js";
import { keepLastGood, lastGoodRoot, rebindRoot } from "./composed-roots.js";
import { declarationsOf } from "./declarations-text.js";
import type { Model } from "./generated/ast.js";
import { startReading, stopReading } from "./read-run.js";
import { sameTree } from "./same-tree.js";
import { connectedTo } from "./validators/composition.js";

/** How long an editor has to be still before the macros run again, and before the host's
 *  checks of whole projects do (`onRest`). */
export const TYPING_PAUSE_MS = 400;

export class DddDocumentBuilder extends DefaultDocumentBuilder {
  /** The documents that wait: linked, and neither expanded again nor checked. */
  private readonly owed = new Set<string>();
  /** The waiting documents that finished a build with the diagnostics they had. */
  private readonly unchecked = new Set<LangiumDocument>();
  /** What the last check of each document reported. */
  private readonly reported = new WeakMap<LangiumDocument, readonly Diagnostic[]>();
  /** The files whose declarations changed since the macros last ran over their project. */
  private readonly moved = new Set<string>();
  /** The files that composed with an edited one before the edit, until they are checked
   *  again: once an import is gone nothing else leads to them. */
  private readonly apart = new Set<string>();
  /** The files with a syntax error that were so while another file was edited: what was
   *  checked then read them broken, and nothing else says so once they are repaired. */
  private readonly readBroken = new Set<string>();
  /** The last edit left its file with a syntax error. */
  private halfTyped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private atRest: ((cancelToken: Cancellation.CancellationToken) => Promise<void>) | undefined;
  private resting = new Cancellation.CancellationTokenSource();

  constructor(private readonly shared: LangiumSharedServices) {
    super(shared);
  }

  /** `run` is called each time the documents are built and typing has paused.  The next
   *  edit cancels what is left of it, and it is then called again. */
  onRest(run: (cancelToken: Cancellation.CancellationToken) => Promise<void>): void {
    this.atRest = run;
  }

  private rest(pause: number): void {
    const run = this.atRest;
    if (!run) return;
    const { token } = this.resting;
    this.timer = setTimeout(() => {
      run(token).catch((err) => {
        if (!isOperationCancelled(err)) console.error("The project could not be checked.", err);
      });
    }, pause);
  }

  private stopResting(): void {
    clearTimeout(this.timer);
    this.resting.cancel();
    this.resting = new Cancellation.CancellationTokenSource();
  }

  override async build<T extends AstNode>(
    documents: LangiumDocument<T>[],
    options?: BuildOptions,
    cancelToken?: Cancellation.CancellationToken,
  ): Promise<void> {
    this.stopResting();
    await super.build(documents, options, cancelToken);
    this.rest(0);
  }

  override async update(
    changed: URI[],
    deleted: URI[],
    cancelToken = Cancellation.CancellationToken.None,
  ): Promise<void> {
    this.stopResting();
    const rebuilt = await this.readEdits(changed, deleted);
    if (!this.halfTyped && this.moved.size === 0) this.release();
    await super.update(rebuilt, deleted, cancelToken);
    if (this.halfTyped || this.moved.size === 0) return this.rest(TYPING_PAUSE_MS);
    // Only an editor types; another caller gets the finished project.
    if (!this.shared.lsp.Connection) return this.expandAgain(cancelToken);
    this.timer = setTimeout(() => {
      this.shared.workspace.WorkspaceLock.write((token) => this.expandAgain(token)).catch((err) =>
        console.error("The macros could not be expanded again.", err),
      );
    }, TYPING_PAUSE_MS);
  }

  /** Parse the edited files ahead of the build, note which documents wait for it, and
   *  return the files it has to build. */
  private async readEdits(changed: URI[], deleted: URI[]): Promise<URI[]> {
    const edited = new Set<string>();
    const sameText: URI[] = [];
    let halfTyped: string[] = [];
    const before = this.project([...changed, ...deleted].map((uri) => uri.toString()));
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
      if (
        this.readBroken.delete(key) ||
        !good ||
        declarationsOf(good) !== declarationsOf(doc.parseResult.value as Model)
      )
        this.moved.add(key);
    }
    if (edited.size > 0 || deleted.length > 0) {
      this.halfTyped = halfTyped.length > 0;
      for (const doc of this.langiumDocuments.all) {
        const key = doc.uri.toString();
        if (hasSyntaxErrors(doc) && !edited.has(key)) this.readBroken.add(key);
      }
    }
    for (const uri of deleted) {
      halfTyped = halfTyped.filter((key) => key !== uri.toString());
      this.moved.add(uri.toString());
      this.readBroken.delete(uri.toString());
    }
    if (this.moved.size > 0 || halfTyped.length > 0) for (const key of before) this.apart.add(key);
    for (const key of this.project([...this.moved, ...halfTyped, ...this.apart]))
      if (!edited.has(key)) this.owed.add(key);
    for (const key of edited) this.owed.delete(key);
    for (const uri of deleted) this.owed.delete(uri.toString());
    return changed.filter((uri) => !sameText.includes(uri) || !this.waits(uri.toString()));
  }

  /** The documents that compose with one of `starts`, or whose macros name one. */
  private project(starts: readonly string[]): Set<string> {
    if (starts.length === 0) return new Set();
    return connectedTo(starts, this.langiumDocuments.all, (doc) => {
      const deps = getMacroRefDeps(doc);
      return deps ? [...deps.providers, ...(deps.unresolved ? starts : [])] : [];
    });
  }

  /** Whether the document of `key` is owed, and was built before. */
  waits(key: string): boolean {
    if (!this.owed.has(key)) return false;
    const doc = this.langiumDocuments.all.find((d) => d.uri.toString() === key);
    return !!doc && doc.state >= DocumentState.Linked;
  }

  /** The phases up to validation write to the trees, and validation, the last one, only
   *  reads them: its runs share what they read. */
  protected override async buildDocuments(
    documents: LangiumDocument[],
    options: BuildOptions,
    cancelToken: Cancellation.CancellationToken,
  ): Promise<void> {
    const validating = this.onBuildPhase(DocumentState.IndexedReferences, startReading);
    try {
      await super.buildDocuments(documents, options, cancelToken);
    } finally {
      validating.dispose();
      stopReading();
    }
  }

  /** What an owed document holds of the macros is older than the files it names, so
   *  checking it would report errors nobody made.  It keeps what its last check
   *  reported and counts as validated, which a request for code actions waits for. */
  protected override async validate(
    doc: LangiumDocument,
    cancelToken: Cancellation.CancellationToken,
  ): Promise<void> {
    if (this.owed.has(doc.uri.toString())) {
      doc.diagnostics = [...(this.reported.get(doc) ?? [])];
      this.unchecked.add(doc);
      return;
    }
    await super.validate(doc, cancelToken);
    this.unchecked.delete(doc);
    this.reported.set(doc, [...(doc.diagnostics ?? [])]);
  }

  /** Nothing waits any longer: the next build checks what was not checked. */
  private release(): void {
    this.owed.clear();
    this.apart.clear();
    for (const doc of this.unchecked) this.resetToState(doc, DocumentState.IndexedReferences);
    this.unchecked.clear();
  }

  private async expandAgain(cancelToken: Cancellation.CancellationToken): Promise<void> {
    const project = this.project([...this.moved, ...this.apart]);
    const all = this.langiumDocuments.all
      .filter((doc) => project.has(doc.uri.toString()))
      .toArray();
    const docs = all.filter((doc) => !hasSyntaxErrors(doc));
    const different = await this.writtenDifferently(docs, cancelToken);
    // Nothing is waited for from here to the build, so a newer edit finds either all
    // of it undone or all of it done.
    this.moved.clear();
    for (const doc of all) this.unchecked.add(doc);
    this.release();
    for (const doc of different) this.parseAgain(doc);
    await super.update(
      different.map((doc) => doc.uri),
      [],
      cancelToken,
    );
    this.rest(0);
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
