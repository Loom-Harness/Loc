// Type-checks generated TypeScript held in memory, a few files at a time.
import ts from "typescript";

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  esModuleInterop: true,
  skipLibCheck: true,
  erasableSyntaxOnly: true,
  types: [],
};
/** Parsed library declarations, shared by every program. */
const libs = new Map<string, ts.SourceFile | undefined>();

/** The kit's `serve()` without hono: what it types the context by is not installed
 *  here.  A context typed from nothing would be an error at every answer, and hide
 *  the one in the answered value. */
const SERVE =
  "export declare function serve(app: unknown, route: unknown, handler: (c: any) => unknown): void;";

/** The errors `tsc --strict` reports in the files of `app` that `of` names.  An
 *  npm package that is not installed here is not one. */
export function errorsIn(app: ReadonlyMap<string, string>, of: readonly string[]): string[] {
  const root = "/app/";
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  const own = (f: string): string | undefined => {
    if (!f.startsWith(root)) return undefined;
    const text = app.get(f.slice(root.length));
    return text !== undefined && f.endsWith("/platform/route.ts") ? SERVE : text;
  };
  host.getCurrentDirectory = () => root;
  host.directoryExists = (d) => `${d}/`.startsWith(root) && !d.includes("node_modules");
  host.fileExists = (f) => own(f) !== undefined || (!f.startsWith(root) && fileExists(f));
  host.readFile = (f) => own(f) ?? readFile(f);
  host.getSourceFile = (f, v) => {
    const text = own(f);
    if (text !== undefined) return ts.createSourceFile(f, text, v);
    if (!libs.has(f)) libs.set(f, getSourceFile.call(host, f, v));
    return libs.get(f);
  };
  const program = ts.createProgram(
    of.map((f) => root + f),
    options,
    host,
  );
  return of.flatMap((f) => {
    const file = program.getSourceFile(root + f)!;
    return [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]
      .map((d) => {
        const at = file.getLineAndCharacterOfPosition(d.start ?? 0).line;
        return `${f}: TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}\n    ${file.text.split("\n")[at]!.trim()}`;
      })
      .filter((e) => !/TS2307 Cannot find module '[^.~]/.test(e)); // an npm package
  });
}
