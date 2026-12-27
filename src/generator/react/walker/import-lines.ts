// Page-top import-block rendering. All three renderers group names by
// source path, sort, and emit `import { … } from "…";` lines through a
// shared core. They differ only in how the path→names map is built, the
// path-sort comparator, and whether the scaffold-depth prefix rewrite
// applies — so each is a thin adapter over groupedImportLines.

import type { DataBinding, ImportMap } from "../body-walker.js";

/** Code-unit (default `Array.prototype.sort`) string ordering. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Remove the `"react"` entry from a walked-body import map, returning its
 *  specifiers.
 *
 *  The shell builds its OWN react import line (`Fragment`/`useState`/
 *  `useEffect`/`useMemo`, driven by what the shell itself emits), while
 *  primitives that need a react hook — `DataGrid`'s hoisted child calls
 *  `useMemo`/`useState`/`useEffect` — register theirs through `addImport`.
 *  Rendering both produces two `from "react"` lines and a duplicate-identifier
 *  error the moment they overlap (a page with `state {}` *and* a DataGrid).
 *  So the shell drains this one and merges it into its own line. */
export function takeReactSpecifiers(imports: ImportMap): string[] {
  const names = imports.get("react");
  if (!names) return [];
  imports.delete("react");
  return [...names];
}

/** Render `import { … } from "<path>";` lines from a path→names map.
 *  Names are sorted within each line; sources are sorted by
 *  `comparePaths`.  When `srcImportPrefix` is non-default, paths
 *  written with the default `../` shape are rewritten to it
 *  (scaffold-expanded pages live deeper under `src/`).  An empty map
 *  renders as `""` so callers can splice without a guard. */
function groupedImportLines(
  byPath: Map<string, ReadonlySet<string>>,
  comparePaths: (a: string, b: string) => number,
  srcImportPrefix: string,
): string {
  const lines: string[] = [];
  for (const [path, names] of [...byPath.entries()].sort(([a], [b]) => comparePaths(a, b))) {
    const rewritten =
      srcImportPrefix !== "../" && path.startsWith("../") ? srcImportPrefix + path.slice(3) : path;
    lines.push(`import { ${[...names].sort().join(", ")} } from "${rewritten}";\n`);
  }
  return lines.join("");
}

/** Render the page's import block from the per-source map.  One
 *  `import { … } from "<from>";` line per source, alphabetically
 *  sorted within each line and sources sorted by `from`.  Empty
 *  map renders as an empty string so callers can splice the
 *  result without a guard. */
export function renderImportLines(
  imports: ImportMap,
  /** Page-relative prefix for paths the pack writes
   *  with the default `../` shape (which assumes pages live one
   *  hop under `src/`).  Scaffold-expanded pages live two hops
   *  under `src/`, so they pass `"../../"` and we rewrite each
   *  pack-supplied `../X` → `../../X`. */
  srcImportPrefix: string = "../",
): string {
  return groupedImportLines(imports, (a, b) => a.localeCompare(b), srcImportPrefix);
}

/** `imports` without the names `code` never says.  A pack declares the imports of a
 *  primitive as a whole (every part of a `Card`), and one use may write only some of
 *  them.  A name that stands in a comment or a text counts as said, so an import a
 *  page needs is never dropped. */
export function importsSaidIn(code: string, imports: ImportMap): ImportMap {
  const said = (name: string): boolean => {
    const local = name.replace(/^type /, "").replace(/^.* as /, "");
    return new RegExp(`(?<![\\w$])${local.replace(/\$/g, "\\$")}(?![\\w$])`).test(code);
  };
  return new Map(
    [...imports]
      .map(([from, names]) => [from, new Set([...names].filter(said))] as const)
      .filter(([, names]) => names.size > 0),
  );
}

/** Group api-hook imports by source file so multiple ops on one
 *  aggregate (e.g. `useAllCustomers` + `useCreateCustomer`) collapse
 *  to a single import line — matches the existing scaffold output
 *  shape (one api/<aggregate>.ts per aggregate, exporting all
 *  hooks). */
export function renderApiHookImports(
  dataBindings: Map<string, DataBinding>,
  /** See `renderImportLines` for prefix semantics. */
  srcImportPrefix: string = "../",
): string {
  const byPath = new Map<string, Set<string>>();
  for (const h of dataBindings.values()) {
    let names = byPath.get(h.importFrom);
    if (!names) {
      names = new Set();
      byPath.set(h.importFrom, names);
    }
    names.add(h.hookName);
  }
  return groupedImportLines(byPath, byCodeUnit, srcImportPrefix);
}

/** `blocks` of import lines with every name kept only where it is first
 *  imported from its module.  Each block comes from a part of the page that
 *  records its own hooks (the forms, the reads and actions, the `Action`
 *  buttons), and two parts may call the same operation. */
export function withoutRepeatedNames(...blocks: string[]): string {
  const imported = new Set<string>();
  return blocks
    .join("")
    .replace(/^import \{ (.+) \} from "(.+)";\n/gm, (line, names: string, from: string) => {
      const all = names.split(", ");
      const fresh = all.filter((n) => !imported.has(`${from} ${n}`));
      for (const n of fresh) imported.add(`${from} ${n}`);
      if (fresh.length === all.length) return line;
      return fresh.length === 0 ? "" : `import { ${fresh.join(", ")} } from "${from}";\n`;
    });
}
