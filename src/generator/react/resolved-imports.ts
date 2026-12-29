// Every import of the generated app has to find its name: the finalizer writes the
// line a reference asks for, and this check refuses a reference to a module the app
// does not hold, or to a name that module does not export.

import { UndeclaredNameError } from "../../util/undeclared-name.js";

const IMPORT =
  /^import\s+(?:type\s+)?(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\})?[^"'\n]*from\s+"([^"]+)";?$/gm;
const EXPORT =
  /^export\s+(?:declare\s+)?(?:abstract\s+|async\s+)?(?:function\*?|class|const|let|var|type|interface|enum)\s+([\w$]+)/gm;
const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx"];

/** The names a module exports, or undefined when it passes on another module's. */
function exportsOf(source: string): ReadonlySet<string> | undefined {
  if (/^export \*/m.test(source)) return undefined;
  const names = new Set([...source.matchAll(EXPORT)].map((m) => m[1]!));
  for (const [, list] of source.matchAll(/^export (?:type )?\{([^}]*)\}/gm))
    for (const part of list!.split(",")) names.add(part.trim().split(/\s+/).pop()!);
  if (/^export default\b/m.test(source)) names.add("default");
  return names;
}

/** The path below the project root a specifier in `file` names, or undefined for a
 *  package. */
function modulePath(file: string, specifier: string): string | undefined {
  if (specifier.startsWith("@/")) return `src/${specifier.slice(2)}`;
  if (!specifier.startsWith(".")) return undefined;
  const parts = file.split("/").slice(0, -1);
  for (const step of specifier.split("/")) {
    if (step === "..") parts.pop();
    else if (step !== ".") parts.push(step);
  }
  return parts.join("/");
}

/** Throws when a file under `src/` imports what neither the app nor a package it
 *  installs provides. */
export function assertImportsResolve(files: ReadonlyMap<string, string>): void {
  const manifest = JSON.parse(files.get("package.json")!) as Record<string, object | undefined>;
  const installed = new Set(
    ["dependencies", "devDependencies"].flatMap((k) => Object.keys(manifest[k] ?? {})),
  );
  const known = new Map<string, ReadonlySet<string> | undefined>();
  const provided = (path: string): ReadonlySet<string> | undefined => {
    if (!known.has(path)) known.set(path, exportsOf(files.get(path)!));
    return known.get(path);
  };
  for (const [file, source] of files) {
    if (!/^src\/.*\.tsx?$/.test(file)) continue;
    for (const [, own, list, specifier] of source.matchAll(IMPORT)) {
      const names = [
        ...(own === undefined ? [] : ["default"]),
        ...(list ?? "").split(",").flatMap((part) => {
          const name = part
            .trim()
            .replace(/^type\s+/, "")
            .split(/\s+/)[0]!;
          return name === "" ? [] : [name];
        }),
      ];
      const target = modulePath(file, specifier!);
      if (target === undefined) {
        const name = specifier!
          .split("/")
          .slice(0, specifier!.startsWith("@") ? 2 : 1)
          .join("/");
        if (!installed.has(name)) throw new UndeclaredNameError(file, specifier!, undefined);
        continue;
      }
      const path = EXTENSIONS.map((e) => `${target}${e}`).find((p) => files.has(p));
      if (path === undefined) throw new UndeclaredNameError(file, specifier!, undefined);
      if (!/\.[jt]sx?$/.test(path)) continue;
      const exported = provided(path);
      const missing = exported && names.find((n) => !exported.has(n));
      if (missing) throw new UndeclaredNameError(file, missing, undefined);
    }
  }
}
