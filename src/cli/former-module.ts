// A hand-written module sitting where a `.tsx` hatch could also be imported
// from.  A `component … extern from "<p>"` (or `frame:`) stub is the single file
// `<p>.tsx`; the import of `<p>` also resolves a `.ts`, `.jsx`, `.js` or
// `index.*` module, which a stub written beside it would shadow or lose to.

import * as fs from "node:fs";
import * as path from "node:path";

const OTHER_FORMS = [".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];

/** The modules found in place of the missing hatch file `relPath`, as paths
 *  below `outDir`. */
export function formerModules(outDir: string, relPath: string): string[] {
  if (!relPath.endsWith(".tsx")) return [];
  const base = relPath.slice(0, -".tsx".length);
  return OTHER_FORMS.map((form) => `${base}${form}`).filter((p) => {
    const full = path.join(outDir, p);
    return fs.existsSync(full) && fs.statSync(full).isFile();
  });
}

/** The lines a refusal adds under the expected path of a hatch whose module was
 *  found elsewhere; none where nothing was. */
export function formerModuleLines(relPath: string, found: readonly string[]): string[] {
  return found.map(
    (p) =>
      `      found ${p} instead: move it to ${relPath}, or point \`extern from\` at it (with its extension).`,
  );
}
