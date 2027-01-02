// The checks of phase ⑦ in the editor.
//
// They read the lowered model of a whole project, which `src/language/` knows nothing
// about, so the server runs them beside the language services: once the documents are
// built and typing has paused, each project an edit reached goes through the path of
// `ddd parse` (`src/api/diagnose.ts`), a few checks at a time.  A newer edit cancels
// what is left.
//
// A file is published as one list, so what Langium reports on it and what its projects
// report meet in `sendDiagnostics`.  Until a project is checked again its messages move
// along with the text they stand on.

import {
  type Cancellation,
  DocumentState,
  interruptAndCheck,
  isReference,
  type LangiumDocument,
  URI,
  UriUtils,
} from "langium";
import type { LangiumSharedServices } from "langium/lsp";
import type { Connection, Diagnostic, PublishDiagnosticsParams } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";
import { hasParseError, projectIrSteps, type ToolkitOptions } from "../api/diagnose.js";
import { irDiagnosticsToLsp } from "../api/lsp.js";
import { DddDocumentBuilder } from "../language/ddd-document-builder.js";
import type { Model } from "../language/generated/ast.js";
import {
  type ImportedDocuments,
  importedDocuments,
  importsOf,
  isFile,
} from "../language/project-documents.js";

/** The reader of custom design packs for a project whose entry file is in `folder`. */
export type DesignPacksFor = (folder: string) => ToolkitOptions["designPacks"];

/** What a project's check reported on one file, and the text it stood in. */
interface Found {
  text: string;
  diagnostics: Diagnostic[];
}

type Files = Map<string, Found>;

/** A check that is done: of which files, and as of which build. */
interface Checked {
  files: string;
  build: number;
}

export class WholeModelChecks {
  /** The client, with the whole-model messages added to what is published. */
  readonly connection: Connection;
  /** What Langium last published, per file. */
  private readonly langium = new Map<string, Diagnostic[]>();
  /** What the client shows, per file. */
  private readonly shown = new Map<string, string>();
  /** What the projects reported, per file and per entry file of the project. */
  private readonly found = new Map<string, Map<string, Found>>();
  private readonly checked = new Map<string, Checked>();
  /** The build that last validated each file. */
  private readonly builtIn = new Map<string, number>();
  private builds = 0;
  /** Files outside the workspace folders that were read because a file imports them. */
  private readonly fetched = new Set<string>();
  private shared!: LangiumSharedServices;
  private builder!: DddDocumentBuilder;

  constructor(
    private readonly client: Connection,
    private readonly designPacks: DesignPacksFor = () => undefined,
  ) {
    this.connection = Object.create(client) as Connection;
    this.connection.sendDiagnostics = (params: PublishDiagnosticsParams) => {
      this.langium.set(params.uri, params.diagnostics);
      const { uri, diagnostics } = this.list(params.uri);
      return client.sendDiagnostics({ ...params, uri, diagnostics });
    };
  }

  /** Call before `startLanguageServer`: a deleted file is forgotten before Langium
   *  publishes that it has no diagnostics. */
  watch(shared: LangiumSharedServices): void {
    const builder = shared.workspace.DocumentBuilder;
    if (!(builder instanceof DddDocumentBuilder)) throw new Error("not the Loom document builder");
    this.shared = shared;
    this.builder = builder;
    builder.onUpdate((_, deleted) => {
      for (const uri of deleted) {
        this.found.delete(uri.toString());
        this.builtIn.delete(uri.toString());
        this.fetched.delete(uri.toString());
      }
    });
    builder.onBuildPhase(DocumentState.Validated, (docs) => {
      this.builds++;
      for (const doc of docs) this.builtIn.set(key(doc), this.builds);
    });
    builder.onRest((cancelToken) => this.run(cancelToken));
  }

  private async run(cancelToken: Cancellation.CancellationToken): Promise<void> {
    const docs = this.shared.workspace.LangiumDocuments.all.toArray();
    if (await this.readAgain(docs, cancelToken)) return;
    const projects = await this.projects(docs, cancelToken);
    if (!projects) return;
    const entries = new Set(projects.map((p) => key(p.entry)));
    for (const entry of [...this.checked.keys()]) {
      if (!entries.has(entry)) this.replace(entry, undefined, new Map());
    }
    const lastBuilt = (p: ImportedDocuments) =>
      Math.max(...p.all.map((doc) => this.builtIn.get(key(doc)) ?? 0));
    // What was edited last comes first.
    for (const p of [...projects].sort((a, b) => lastBuilt(b) - lastBuilt(a)))
      await this.check(p, lastBuilt(p), cancelToken);
  }

  /** Brings the files of `fetched` up to date, which no file watcher of the client reports:
   *  one that changed on disk is read again, one that is gone or that no file of the
   *  workspace reaches any longer leaves.  One that is open in the editor is the editor's.
   *  Answers whether there was any; the build then ends in another run. */
  private async readAgain(
    docs: readonly LangiumDocument[],
    cancelToken: Cancellation.CancellationToken,
  ): Promise<boolean> {
    const { FileSystemProvider, TextDocuments, WorkspaceLock } = this.shared.workspace;
    const held = docs.filter((doc) => this.fetched.has(key(doc)) && !TextDocuments?.get(key(doc)));
    if (held.length === 0) return false;
    const byKey = new Map(docs.map((doc) => [key(doc), doc]));
    const reached = new Set(docs.filter((doc) => !held.includes(doc)));
    for (const doc of reached)
      for (const { uri } of importsOf(doc)) {
        const imported = byKey.get(uri.toString());
        if (imported) reached.add(imported);
      }
    const changed: URI[] = [];
    const gone: URI[] = [];
    for (const doc of held) {
      if (!reached.has(doc) || !(await isFile(FileSystemProvider, doc.uri))) gone.push(doc.uri);
      else if ((await FileSystemProvider.readFile(doc.uri)) !== doc.textDocument.getText())
        changed.push(doc.uri);
    }
    if (cancelToken.isCancellationRequested) return true;
    if (changed.length + gone.length === 0) return false;
    await WorkspaceLock.write((token) => this.builder.update(changed, gone, token));
    return true;
  }

  /** The projects among `docs`, each under the file `ddd parse` would be given: one that
   *  no other file imports, or the first of a circle.  Nothing when an imported file had
   *  to be read first; the build that reads it ends in another run. */
  private async projects(
    docs: readonly LangiumDocument[],
    cancelToken: Cancellation.CancellationToken,
  ): Promise<ImportedDocuments[] | undefined> {
    const { LangiumDocuments, FileSystemProvider, WorkspaceLock } = this.shared.workspace;
    const imported = new Set(docs.flatMap((doc) => importsOf(doc).map((i) => i.uri.toString())));
    const absent: URI[] = [];
    const find = async (uri: URI): Promise<LangiumDocument | undefined> => {
      const doc = LangiumDocuments.getDocument(uri);
      if (doc || this.fetched.has(uri.toString())) return doc;
      if (await isFile(FileSystemProvider, uri)) absent.push(uri);
      return undefined;
    };
    const isEntry = (doc: LangiumDocument) => !imported.has(key(doc));
    const circles = docs.filter((doc) => !isEntry(doc)).sort((a, b) => (key(a) < key(b) ? -1 : 1));
    const reached = new Set<string>();
    const out: ImportedDocuments[] = [];
    for (const doc of [...docs.filter(isEntry), ...circles]) {
      if (reached.has(key(doc))) continue;
      await interruptAndCheck(cancelToken);
      const project = await importedDocuments(doc as LangiumDocument<Model>, find);
      for (const d of project.all) reached.add(key(d));
      out.push(project);
    }
    if (cancelToken.isCancellationRequested) return undefined;
    if (absent.length === 0) return out;
    for (const uri of absent) this.fetched.add(uri.toString());
    await WorkspaceLock.write((token) => this.builder.update(absent, [], token));
    return undefined;
  }

  private async check(
    project: ImportedDocuments,
    build: number,
    cancelToken: Cancellation.CancellationToken,
  ): Promise<void> {
    const { entry, all, problems } = project;
    const files = [...all.map(key), ...problems.map((p) => p.diagnostic.message)].join("\n");
    const last = this.checked.get(key(entry));
    if (last && last.files === files && last.build === build) return;

    const langium = all.map((doc) => ({
      doc,
      diagnostics: [
        ...(doc.diagnostics ?? []),
        ...problems.filter((p) => p.doc === doc).map((p) => p.diagnostic),
      ],
    }));
    // A file that waits was not checked against the others yet.
    if (
      !langium.some((d) => hasParseError(d.diagnostics)) &&
      all.some((doc) => this.builder.waits(key(doc)))
    )
      return;

    if (this.readsAnotherProject(all))
      return this.replace(key(entry), { files, build }, found(problems));

    const steps = projectIrSteps(langium, entry.uri.fsPath, {
      designPacks: this.designPacks(UriUtils.dirname(entry.uri).fsPath),
    });
    let step = steps.next();
    while (!step.done) {
      await interruptAndCheck(cancelToken);
      step = steps.next();
    }
    await interruptAndCheck(cancelToken);

    const ir = irDiagnosticsToLsp(all, entry, step.value.ir);
    this.replace(key(entry), { files, build }, found([...problems, ...ir]));
  }

  /** Whether a name resolves into a workspace file that `docs` do not import.  The
   *  lowered model then lacks the declaration, and what it is refused for is not true. */
  private readsAnotherProject(docs: readonly LangiumDocument[]): boolean {
    const { LangiumDocuments } = this.shared.workspace;
    const own = new Set(docs.map(key));
    return docs.some((doc) =>
      doc.references.some((ref) => {
        const uri = isReference(ref) ? ref.$nodeDescription?.documentUri : undefined;
        return uri !== undefined && !own.has(uri.toString()) && LangiumDocuments.hasDocument(uri);
      }),
    );
  }

  /** Puts `found` in place of what the project of `entry` reported, and publishes the
   *  files either names. */
  private replace(entry: string, checked: Checked | undefined, found: Files): void {
    if (checked) this.checked.set(entry, checked);
    else this.checked.delete(entry);
    const changed = new Set(found.keys());
    for (const [file, projects] of this.found) if (projects.delete(entry)) changed.add(file);
    for (const [file, at] of found) {
      const projects = this.found.get(file) ?? new Map<string, Found>();
      this.found.set(file, projects.set(entry, at));
    }
    for (const uri of changed) {
      const shown = this.shown.get(uri);
      const list = this.list(uri);
      if (this.shown.get(uri) !== shown) void this.client.sendDiagnostics(list);
    }
  }

  /** Everything to show on a file. */
  private list(uri: string): PublishDiagnosticsParams {
    const langium = this.langium.get(uri) ?? [];
    const diagnostics = hasParseError(langium) ? langium : [...langium, ...this.reportedOn(uri)];
    this.shown.set(uri, JSON.stringify(diagnostics));
    return { uri, diagnostics };
  }

  /** What the projects of a file report on it, once where several say the same. */
  private reportedOn(uri: string): Diagnostic[] {
    const doc = this.shared.workspace.LangiumDocuments.getDocument(URI.parse(uri));
    if (!doc) return [];
    const text = doc.textDocument.getText();
    const out: Diagnostic[] = [];
    for (const at of this.found.get(uri)?.values() ?? []) {
      const said = new Set(out.map((d) => JSON.stringify(d)));
      out.push(...movedTo(text, at).filter((d) => !said.has(JSON.stringify(d))));
    }
    return out;
  }
}

const key = (doc: LangiumDocument): string => doc.uri.toString();

function found(said: readonly { doc: LangiumDocument; diagnostic: Diagnostic }[]): Files {
  const out: Files = new Map();
  for (const { doc, diagnostic } of said) {
    const at = out.get(key(doc)) ?? { text: doc.textDocument.getText(), diagnostics: [] };
    at.diagnostics.push(diagnostic);
    out.set(key(doc), at);
  }
  return out;
}

/** The diagnostics of an older text where they stand in `text`.  One whose place was
 *  edited away is left out. */
function movedTo(text: string, { text: old, diagnostics }: Found): Diagnostic[] {
  if (text === old || diagnostics.length === 0) return diagnostics;
  const shorter = Math.min(text.length, old.length);
  let start = 0;
  while (start < shorter && text[start] === old[start]) start++;
  let rest = 0;
  while (rest < shorter - start && text[text.length - 1 - rest] === old[old.length - 1 - rest])
    rest++;
  const end = old.length - rest;
  const was = TextDocument.create("", "", 0, old);
  const is = TextDocument.create("", "", 0, text);
  const moved = (offset: number): number =>
    offset <= start
      ? offset
      : offset >= end
        ? offset + text.length - old.length
        : Math.min(offset, text.length - rest);
  return diagnostics.flatMap((d) => {
    const from = was.offsetAt(d.range.start);
    const to = was.offsetAt(d.range.end);
    if (from >= start && to <= end && from < to) return [];
    const range = { start: is.positionAt(moved(from)), end: is.positionAt(moved(to)) };
    return [{ ...d, range }];
  });
}
