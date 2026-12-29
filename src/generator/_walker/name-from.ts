// A name another module holds, written where the walker uses it.

import type { WalkerTarget } from "./target.js";
import type { ImportMap } from "./walker-core.js";

/** Add named import clauses to an import map.  Idempotent: a name dedupes
 *  inside its module's set. */
export function addImportToMap(imports: ImportMap, from: string, ...names: string[]): void {
  let s = imports.get(from);
  if (!s) {
    s = new Set();
    imports.set(from, s);
  }
  for (const n of names) s.add(n);
}

/** What `nameFrom` reads of a walk. */
export interface NameScope {
  readonly target: Pick<WalkerTarget, "reference">;
  readonly imports: ImportMap;
}

/** The text of `name`, which the module `from` (`../lib/format`) exports, for the
 *  caller to write.  On a target with `reference` the file's import follows from
 *  the written text, and the map only gives the import line its place; on any
 *  other the bare name is written and the map is its import. */
export function nameFrom(scope: NameScope, from: string, name: string): string {
  addImportToMap(scope.imports, from, name);
  return scope.target.reference?.(from, name) ?? name;
}

/** The function that goes to another page, for the caller to write. */
export const navigator = (scope: { readonly target: Pick<WalkerTarget, "navigator"> }): string =>
  scope.target.navigator ?? "navigate";

/** The function that shows a refused write in a toast. */
export const refusalToast = (scope: NameScope): string =>
  nameFrom(scope, "../lib/refusal-toast", "showRefusalToast");

/** {@link nameFrom} for a name that exists only in the type layer (the
 *  `<Action>FormState` aliases).  The map holds the inline `type X` specifier, so
 *  every frontend writes `import { type X, ... }`: under `verbatimModuleSyntax`,
 *  which SvelteKit's generated tsconfig turns on, a plain value import of a type is
 *  a hard svelte-check error (TS1484). */
export function typeFrom(scope: NameScope, from: string, name: string): string {
  addImportToMap(scope.imports, from, `type ${name}`);
  return scope.target.reference?.(from, name, "type") ?? name;
}
