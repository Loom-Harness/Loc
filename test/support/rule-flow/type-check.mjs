// The generated context of a run, type-checked.  The app is started by a bundler, which asks
// nothing of the types, so a comparison of two types that never meet shows only here.
//
// The app's own dependencies are not installed: what cannot be resolved is `any`, and only the
// files of the context are asked about.  A repository is left out: it infers its rows from the
// database library, and `npm run test:tsc-corpus` compiles it with that installed.

import { dirname, join, normalize } from "node:path";
import ts from "typescript";

const ROOT = "/app";
/** An import nobody installed, and a parameter whose type came from one. */
const UNRESOLVED = new Set([2307, 7006, 7016, 7031]);

/** What `tsc` says of the files under `folder` of the emission `files`. */
export function typeErrors(files, folder) {
  const text = (path) => (path.startsWith(`${ROOT}/`) ? files.get(path.slice(ROOT.length + 1)) : undefined);
  const options = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (path) => text(path) !== undefined || fileExists(path);
  host.readFile = (path) => text(path) ?? readFile(path);
  host.getSourceFile = (path, version, ...rest) => {
    const own = text(path);
    return own === undefined
      ? getSourceFile(path, version, ...rest)
      : ts.createSourceFile(path, own, version, true);
  };
  host.resolveModuleNameLiterals = (names, from) =>
    names.map(({ text: name }) => {
      const at = normalize(join(dirname(from), name));
      const found = name.startsWith(".")
        ? [`${at}.ts`, join(at, "index.ts"), at.replace(/\.js$/, ".ts")].find((p) => text(p) !== undefined)
        : undefined;
      return {
        resolvedModule: found && { resolvedFileName: found, extension: ".ts", isExternalLibraryImport: false },
      };
    });
  const roots = [...files.keys()].filter((f) => f.startsWith(folder) && f.endsWith(".ts"));
  const program = ts.createProgram(roots.map((f) => `${ROOT}/${f}`), options, host);
  return roots.filter((f) => !f.endsWith(".repository.ts")).flatMap((f) =>
    program
      .getSemanticDiagnostics(program.getSourceFile(`${ROOT}/${f}`))
      .filter((d) => !UNRESOLVED.has(d.code))
      .map((d) => {
        const { line } = d.file.getLineAndCharacterOfPosition(d.start);
        const said = ts.flattenDiagnosticMessageText(d.messageText, " ");
        return `${f}(${line + 1}): TS${d.code}: ${said} | ${d.file.text.split("\n")[line].trim()}`;
      }),
  );
}
