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

import { type LangiumDocuments, type URI, UriUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { LANGUAGE_VERSION } from "../../util/toolchain-version.js";
import type { Model, VersionDecl } from "../generated/ast.js";
import { VERSION_LINE_REQUIRED } from "../language-version.js";

export function checkLanguageVersion(
  model: Model,
  accept: ValidationAcceptor,
  documents: LangiumDocuments,
  required: boolean = VERSION_LINE_REQUIRED,
): void {
  const versions = model.versions ?? [];
  const uri = model.$document?.uri;
  const imported = uri !== undefined && isImported(uri, documents);

  if (versions.length === 0) {
    if (required && !imported && uri !== undefined) {
      accept("error", diagMessage("loom.version-missing", { current: LANGUAGE_VERSION }), {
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

/** True when another document of the workspace imports `uri`. */
function isImported(uri: URI, documents: LangiumDocuments): boolean {
  const key = uri.toString();
  for (const doc of documents.all) {
    if (doc.uri.toString() === key) continue;
    const root = doc.parseResult?.value as Model | undefined;
    for (const imp of root?.imports ?? []) {
      if (!imp.path) continue;
      const target = UriUtils.resolvePath(UriUtils.dirname(doc.uri), imp.path);
      if (UriUtils.equals(target, uri)) return true;
    }
  }
  return false;
}
