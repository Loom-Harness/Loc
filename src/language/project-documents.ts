// The documents of one project: an entry file and every file it reaches through
// `import`, in the order they are lowered.  `ddd parse` reads them from disk
// (`project-loader.ts`), an editor finds them among the files it holds.

import { type FileSystemProvider, type LangiumDocument, type URI, UriUtils } from "langium";
import type { Diagnostic } from "vscode-languageserver-types";
import { diagMessage } from "../diagnostics/messages.js";
import { type ImportStmt, isModel, type Model } from "./generated/ast.js";
import { mismatchedLanguageVersion } from "./language-version.js";

/** An `import` that leads nowhere, or back to a file that is being read. */
export interface ImportProblem {
  doc: LangiumDocument<Model>;
  diagnostic: Diagnostic;
}

export interface ImportedDocuments {
  entry: LangiumDocument<Model>;
  /** Every document reached, each after the ones it imports; the entry is last. */
  all: LangiumDocument<Model>[];
  problems: ImportProblem[];
}

/** The `import` statements of a document that lead somewhere, with what each names.  A
 *  file written for another language version is reported by its `loom.version-mismatch`
 *  alone (`DddDocumentValidator`); its imports are read against the same wrong grammar,
 *  so they are not followed. */
export function importsOf(doc: LangiumDocument): { imp: ImportStmt; uri: URI }[] {
  const model = doc.parseResult?.value;
  if (!isModel(model) || mismatchedLanguageVersion(doc.textDocument.getText())) return [];
  const folder = UriUtils.dirname(doc.uri);
  return (model.imports ?? []).flatMap((imp) =>
    imp.path ? [{ imp, uri: UriUtils.resolvePath(folder, imp.path) }] : [],
  );
}

/** Whether there is a file to read at `uri`. */
export async function isFile(files: FileSystemProvider, uri: URI): Promise<boolean> {
  return (await files.exists(uri)) && (await files.stat(uri)).isFile;
}

/** Walks the imports of `entry`.  `find` answers the document at a URI, or nothing when
 *  there is no such file. */
export async function importedDocuments(
  entry: LangiumDocument<Model>,
  find: (uri: URI) => LangiumDocument | undefined | Promise<LangiumDocument | undefined>,
): Promise<ImportedDocuments> {
  const visited = new Map<string, LangiumDocument<Model>>();
  const open: LangiumDocument<Model>[] = [];
  const problems: ImportProblem[] = [];

  const walk = async (doc: LangiumDocument<Model>): Promise<void> => {
    open.push(doc);
    for (const { imp, uri } of importsOf(doc)) {
      if (visited.has(uri.toString())) continue;
      const from = open.findIndex((d) => UriUtils.equals(d.uri, uri));
      if (from >= 0) {
        const chain = [...open.slice(from).map((d) => d.uri), uri].map((u) => u.fsPath);
        problems.push(
          ...problem(
            doc,
            imp,
            "loom.import-cycle",
            diagMessage("loom.import-cycle", { chain: chain.join(" → ") }),
          ),
        );
        continue;
      }
      const imported = await find(uri);
      if (imported) await walk(imported as LangiumDocument<Model>);
      else
        problems.push(
          ...problem(
            doc,
            imp,
            "loom.import-not-found",
            diagMessage("loom.import-not-found", { path: imp.path, resolved: uri.fsPath }),
          ),
        );
    }
    open.pop();
    visited.set(doc.uri.toString(), doc);
  };

  await walk(entry);
  return { entry, all: [...visited.values()], problems };
}

/** The importing document's own error, on its `import` statement, so every caller
 *  reports it like any other diagnostic. */
function problem(
  doc: LangiumDocument<Model>,
  imp: ImportStmt,
  code: string,
  message: string,
): ImportProblem[] {
  const range = imp.$cstNode?.range;
  if (!range) return [];
  return [
    { doc, diagnostic: { severity: 1, range, message, code, source: "loom", data: { code } } },
  ];
}
