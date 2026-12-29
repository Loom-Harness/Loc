// Names a model may use that a generated React file also binds.
//
// A state field `t` hides the translation function, a component `Fragment`
// meets React's own `Fragment`, a page `Outlet` meets the router's.  The model
// is right in each case, so the emitted file gives way: it spells the shell's
// binding (or the second binding of the model's name) differently, and only
// where the two actually meet — a file with no clash is returned as it is.

import { mapMarkers, ref } from "../../_imports/symbol.js";
import { enumLabelRef, enumLabelsIn, R } from "../react-symbols.js";

/** Every name the module binds at its top level, imports and declarations, one
 *  entry per binding. */
function moduleBindings(source: string): string[] {
  const names: string[] = [];
  for (const [, clause] of source.matchAll(/^import (?:type )?(.+?) from "/gm)) {
    const braces = /\{(.*)\}/.exec(clause!);
    for (const part of braces?.[1]?.split(",") ?? []) {
      const local = part
        .trim()
        .replace(/^type /, "")
        .split(" as ")
        .pop();
      if (local) names.push(local);
    }
    const first = clause!
      .replace(/\{.*\}/, "")
      .split(",")[0]!
      .trim();
    if (first) names.push(first);
  }
  const declaration =
    /^(?:export (?:default )?)?(?:async )?(?:function|class|const|let|interface|type) (\w+)/gm;
  for (const [, name] of source.matchAll(declaration)) names.push(name!);
  return names;
}

const bound = (names: readonly string[], name: string): number =>
  names.filter((n) => n === name).length;

/** The local name of each user component in a file: its own, or `<Name>View`
 *  where `source`, the file without them, binds that name already. */
export function componentTags(
  source: string,
  components: readonly string[],
): ReadonlyMap<string, string> {
  const names = new Set(moduleBindings(source));
  return new Map(components.map((c) => [c, names.has(c) ? `${c}View` : c]));
}

/** The imported functions a model name can hide, with the name each takes then. */
const FUNCTIONS = [
  { symbol: R.toast, name: "toast", as: "showToast" },
  { symbol: R.signOut, name: "signOut", as: "endSession" },
  { symbol: R.signIn, name: "signIn", as: "startSignIn" },
  { symbol: R.t, name: "t", as: "translate" },
  { symbol: R.ariaSort, name: "ariaSort", as: "ariaSortOf" },
] as const;

/** `code`, not yet finalized, with each imported function the model hides under
 *  its other name. */
export function aliasImports(code: string, model: ModelNames): string {
  const labels = enumLabelsIn(code).map((name) => ({
    symbol: enumLabelRef(name),
    name,
    as: `${name}Of`,
  }));
  return [...FUNCTIONS, ...labels].reduce((text, { symbol, name, as }) => {
    if (!namesIt(model, name) || !text.includes(symbol)) return text;
    const local = freeName(as, model);
    return mapMarkers(text, (sym) => ref(ref(sym) === symbol ? { ...sym, alias: local } : sym));
  }, code);
}

const namesIt = (model: ModelNames, name: string): boolean =>
  model.values.has(name) || model.actions.has(name);

function freeName(name: string, model: ModelNames): string {
  let free = name;
  while (namesIt(model, free)) free = `${free}_`;
  return free;
}

export interface ModelNames {
  /** Parameters, state cells, derived values and the names bound inside the body
   *  and the actions: never called. */
  readonly values: ReadonlySet<string>;
  /** Actions, which the file calls under their own names. */
  readonly actions: ReadonlySet<string>;
}

export function unshadowShell(source: string, moduleName: string, model: ModelNames): string {
  let out = source;
  const names = moduleBindings(out);
  // The module's own function meets an import: the default export is imported
  // under the importer's name, so this one is free to change.
  if (bound(names, moduleName) > 1) {
    out = out.replace(
      `export default function ${moduleName}(`,
      `export default function ${moduleName}View(`,
    );
  }
  if (!namesIt(model, "navigate")) return out;
  const next = freeName("goTo", model);
  const renamed = out.replace("const navigate = useNavigate();", `const ${next} = useNavigate();`);
  if (renamed === out) return out;
  // An action of the same name is called too; the shell's call is the one whose
  // argument is a literal path.
  const call = model.actions.has("navigate") ? `(?=["\`])` : "";
  return renamed.replace(new RegExp(`(?<![\\w$.])navigate\\(${call}`, "g"), `${next}(`);
}

/** `App.tsx` imports each page by its name; a page named like one of the
 *  shell's own bindings (`Outlet`, `Button`, `React`) is bound as `<Name>Page`. */
export function unshadowPages(app: string, pages: readonly string[]): string {
  const names = moduleBindings(app);
  let out = app;
  for (const page of new Set(pages)) {
    if (bound(names, page) < 2) continue;
    out = out
      .replace(
        new RegExp(`const ${page} = (?=(?:pagePerPath\\()?React\\.lazy\\()`),
        `const ${page}Page = `,
      )
      .replaceAll(`element={<${page} />}`, `element={<${page}Page />}`);
  }
  return out;
}
