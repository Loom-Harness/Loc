// What a page file imports for the names its design pack spells as plain text.

import type { ImportMap } from "../body-walker.js";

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

/** Compute the relative-path prefix from a page's emit
 *  path back to the `src/` root.  Used by the walker shell to
 *  rewrite per-pack `../api/X` and `../lib/format` imports so they
 *  resolve correctly regardless of how deep the page lives.
 *
 *    src/pages/x.tsx                 → "../"
 *    src/pages/orders/list.tsx       → "../../"
 *    src/pages/workflows/fulfill_order/x → "../../../"
 *
 *  Strips a leading `src/` segment before counting, since some call
 *  sites pass paths rooted at the project root rather than `src/`. */
export function srcPrefixFrom(emitPath: string): string {
  let path = emitPath;
  if (path.startsWith("src/")) path = path.slice(4);
  // Count directory hops from `src/` (root) to the file's parent.
  // `pages/x.tsx` has one segment of directories (`pages/`) → 1 hop.
  // `pages/orders/list.tsx` has two (`pages/orders/`) → 2 hops.
  const dirCount = path.split("/").length - 1;
  return "../".repeat(Math.max(dirCount, 1));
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
