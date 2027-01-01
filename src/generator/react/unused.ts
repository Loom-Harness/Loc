import { EXTERN_FUNCTION_DIR } from "../_frontend/extern-shim.js";
import { dropUnreachedCode, type Files } from "../_imports/unused.js";

// ---------------------------------------------------------------------------
// What a React project holds and nothing in it uses.
//
// An api module offers a hook per read and write of its aggregate and the
// helpers under `src/lib` serve every kind of form, while a page uses a few of
// them.  Which ones is known only when every page is there, so the project is
// written in full and this last step leaves out the declarations and the files
// nothing reaches from the files `index.html` loads.
//
// Taken whole: the pages, components, stores and theme, which the model declares; the
// browser tests under `e2e/`, whose page objects name request types; the
// component library under `src/components/ui`, a file at a time, as shadcn
// installs it; and the contracts of the hand-written modules,
// which are all that such a module is offered (docs/extern.md).
// ---------------------------------------------------------------------------

/** The modules written for the generated pages to use: pruned by declaration. */
const PRUNED = /^src\/(?:api|auth|lib|platform)\/|^src\/(?:App\.tsx|i18n(?:\.params)?\.ts)$/;
const isPruned = (path: string): boolean =>
  PRUNED.test(path) && !path.startsWith(`${EXTERN_FUNCTION_DIR}/`);
/** Reached as a whole file or left out. */
const ON_DEMAND = /^src\/components\/ui\/|^src\/theme\.ts$/;

const PAGE_FILE = /["']\/(src\/[^"']+)["']/g;

/** Leaves out of `files`, in place, every declaration and module that nothing
 *  reaches.  `kept` are more files taken whole, reached or not. */
export function dropUnused(files: Files, kept: ReadonlySet<string> = new Set()): void {
  const loaded = new Set(
    [...(files.get("index.html") ?? "").matchAll(PAGE_FILE)].map((m) => m[1]!),
  );
  const leftOut = dropUnreachedCode(files, (path) => {
    if (!/^(?:src|e2e)\/.*\.tsx?$/.test(path)) return undefined;
    if (kept.has(path) || loaded.has(path)) return "entry";
    if (isPruned(path)) return "declarations";
    return ON_DEMAND.test(path) ? "whole" : "entry";
  });
  dropTexts(files, leftOut);
}

const textKeys = (text: string): string[] =>
  [...text.matchAll(/\bt(?:Rich)?\(\s*"([^"]+)"/g)].map((m) => m[1]!);

/** Leaves a text out of the catalogs when only code of `leftOut` shows it.  Every
 *  other key stays: one the server names is looked up by the code it sent. */
function dropTexts(files: Files, leftOut: readonly string[]): void {
  const shown = new Set([...files].flatMap(([p, t]) => (/\.tsx?$/.test(p) ? textKeys(t) : [])));
  const gone = new Set(leftOut.flatMap(textKeys).filter((k) => !shown.has(k)));
  if (gone.size === 0) return;
  for (const [path, catalog] of [...files]) {
    if (!/^src\/locales\/[^/]+\.json$/.test(path)) continue;
    const kept = Object.entries(JSON.parse(catalog)).filter(([key]) => !gone.has(key));
    files.replace(path, `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`);
  }
}

/** Leaves out of `package.json` the packages no file of the project names.  The tools of
 *  `devDependencies` are run, not imported, and stay. */
export function dropPackages(
  files: ReadonlyMap<string, string> & { replace(path: string, text: string): unknown },
): void {
  const code = [...files].flatMap(([p, t]) => (p.endsWith(".json") ? [] : [t])).join("\n");
  const manifest = JSON.parse(files.get("package.json")!) as { dependencies: object };
  const named = Object.entries(manifest.dependencies).filter(([name]) =>
    ['"', "/"].some((end) => code.includes(`"${name}${end}`)),
  );
  manifest.dependencies = Object.fromEntries(named);
  files.replace("package.json", `${JSON.stringify(manifest, null, 2)}\n`);
}
