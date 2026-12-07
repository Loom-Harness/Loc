// Reading a generated java project by what a class IS, not where it lives.
//
// The java output is laid out context-first (src/generator/java/layout.ts): a
// class sits in the package of the context declaring it (`<ctx>.domain`,
// `<ctx>.application`, `<ctx>.persistence`), in an api unit, or in the host /
// platform / kernel.  A test that asserts on "Order's service" names the class
// the way the flat layout did; `javaPath` finds it in the tree by its file
// name, within the same deployable and source set.

/** The `<deployable>/src/(main|test)/java/` prefix of a path, or "" when the
 *  path names no java source. */
function sourceRoot(path: string): string {
  const m = /^(.*?src\/(?:main|test)\/java\/)/.exec(path);
  return m ? m[1]! : "";
}

/** How many trailing segments of two paths agree — what picks between two
 *  classes of one name (a request record two contexts each declare). */
function tailMatch(a: string, b: string): number {
  const x = a.split("/").reverse();
  const y = b.split("/").reverse();
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return i;
}

/** The path in `files` of the class a flat-layout path names: the file of that
 *  name under the same source root; of several, the one agreeing most with the
 *  legacy path. */
export function javaPath(files: ReadonlyMap<string, string>, legacy: string): string | undefined {
  if (files.has(legacy)) return legacy;
  const root = sourceRoot(legacy);
  const name = legacy.slice(legacy.lastIndexOf("/") + 1);
  const found = [...files.keys()]
    .filter((p) => p.startsWith(root) && p.slice(p.lastIndexOf("/") + 1) === name)
    .sort();
  if (found.length <= 1) return found[0];
  return found.map((p) => [p, tailMatch(p, legacy)] as const).sort((a, b) => b[1] - a[1])[0]![0];
}

/** The text of the class a flat-layout path names. */
export function javaFile(files: ReadonlyMap<string, string>, legacy: string): string | undefined {
  const p = javaPath(files, legacy);
  return p === undefined ? undefined : files.get(p);
}

/** Whether the tree holds the class a flat-layout path names. */
export function hasJavaFile(files: ReadonlyMap<string, string>, legacy: string): boolean {
  return javaPath(files, legacy) !== undefined;
}

/** The text at a path of any backend's tree: a java source path resolves by
 *  what the class is (see `javaFile`), every other path is read exactly. */
export function fileAt(files: ReadonlyMap<string, string>, path: string): string | undefined {
  return /\/src\/(?:main|test)\/java\//.test(path) ? javaFile(files, path) : files.get(path);
}
