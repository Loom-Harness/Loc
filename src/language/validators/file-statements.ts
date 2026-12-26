// The order of the file-level statements: `version N` stands once, first,
// and only in the root file; every `import` comes before the first
// declaration.  The grammar reads all three in one loop, so the order is
// checked here and each misplacement has its own code.
//
// A root is a file no other file of the workspace imports, so the CLI, the LSP
// and the playground agree on it without knowing which file a command was
// started on.  The number itself is checked by the pre-scan
// (`../language-version.ts`) when the line comes first; a misplaced or
// repeated line naming another number is a mismatch here too.

import {
  type LangiumDocument,
  type LangiumDocuments,
  URI,
  UriUtils,
  type ValidationAcceptor,
} from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { LANGUAGE_VERSION } from "../../util/toolchain-version.js";
import type { Model, VersionDecl } from "../generated/ast.js";

export function checkLanguageVersion(
  model: Model,
  accept: ValidationAcceptor,
  documents: LangiumDocuments,
): void {
  const versions = model.versions ?? [];
  const uri = model.$document?.uri;
  const imported = uri !== undefined && isImported(uri, documents);

  if (versions.length === 0) {
    if (!imported && uri !== undefined) {
      // Beside a root that states its version, this file is most likely one not
      // imported yet.  Only an editor sees both: a command loads one project.
      const severity = documents.all.some((d) => d.uri !== uri && statesVersion(d))
        ? "hint"
        : "error";
      accept(severity, diagMessage("loom.version-missing", { current: LANGUAGE_VERSION }), {
        node: model,
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
        code: "loom.version-missing",
      });
    }
    return;
  }

  if (imported) {
    for (const v of versions) {
      accept("error", diagMessage("loom.version-not-root", {}), {
        node: v,
        code: "loom.version-not-root",
      });
    }
    return;
  }

  const [first, ...rest] = versions;
  if (first && startsAfterOtherStatement(first, model)) {
    accept("error", diagMessage("loom.version-misplaced", {}), {
      node: first,
      code: "loom.version-misplaced",
    });
  }
  for (const v of rest) {
    accept("error", diagMessage("loom.version-repeated", {}), {
      node: v,
      code: "loom.version-repeated",
    });
  }
  for (const v of versions) {
    if (v.number === LANGUAGE_VERSION) continue;
    accept(
      "error",
      diagMessage("loom.version-mismatch", {
        file: uri ? UriUtils.basename(uri) : "This file",
        written: v.number,
        current: LANGUAGE_VERSION,
      }),
      { node: v, property: "number", code: "loom.version-mismatch" },
    );
  }
}

/** An `import` after a declaration is misplaced: imports head the file. */
export function checkImportPlacement(model: Model, accept: ValidationAcceptor): void {
  const firstMember = model.members[0]?.$cstNode?.offset;
  if (firstMember === undefined) return;
  for (const imp of model.imports) {
    const at = imp.$cstNode?.offset;
    if (at !== undefined && at > firstMember) {
      accept("error", diagMessage("loom.import-misplaced", {}), {
        node: imp,
        code: "loom.import-misplaced",
      });
    }
  }
}

/** True when an import or a declaration comes before `decl`. */
function startsAfterOtherStatement(decl: VersionDecl, model: Model): boolean {
  const at = decl.$cstNode?.offset;
  if (at === undefined) return false;
  return [...model.imports, ...model.members].some((n) => (n.$cstNode?.offset ?? at) < at);
}

function statesVersion(doc: LangiumDocument): boolean {
  return ((doc.parseResult?.value as Model | undefined)?.versions?.length ?? 0) > 0;
}

/** True when another document of the workspace imports `uri`. */
function isImported(uri: URI, documents: LangiumDocuments): boolean {
  const key = uri.toString();
  return documents.all.some((doc) => doc.uri.toString() !== key && imports(doc, uri));
}

function imports(doc: LangiumDocument, uri: URI): boolean {
  const root = doc.parseResult?.value as Model | undefined;
  return (root?.imports ?? []).some(
    (imp) =>
      !!imp.path && UriUtils.equals(UriUtils.resolvePath(UriUtils.dirname(doc.uri), imp.path), uri),
  );
}

/** Whether a change to `changed` can turn `document` from a root into an
 *  imported file or back, which its `version` diagnostics depend on.  The new
 *  text of a changed file is not parsed yet, so a document whose diagnostics
 *  rest on its role is checked again on any change; one that says nothing is
 *  checked when a file that imported it changed or went away. */
export function rootRoleMayChange(
  document: LangiumDocument,
  changed: ReadonlySet<string>,
  documents: LangiumDocuments,
): boolean {
  const code = (d: { code?: unknown }) => d.code;
  const codes = document.diagnostics?.map(code) ?? [];
  if (codes.includes("loom.version-missing") || codes.includes("loom.version-not-root"))
    return true;
  const root = document.parseResult?.value as Model | undefined;
  if (root?.versions?.length) return false;
  for (const key of changed) {
    if (key === document.uri.toString()) continue;
    const other = documents.getDocument(URI.parse(key));
    if (!other || imports(other, document.uri)) return true;
  }
  return false;
}
