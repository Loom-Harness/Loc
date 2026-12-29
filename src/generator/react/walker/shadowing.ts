// Names a model may use that a generated React file also binds.
//
// A state field `t` hides the translation function, a component `Fragment`
// meets React's own `Fragment`, a page `Outlet` meets the router's.  The model
// is right in each case, so the emitted file gives way: it spells the shell's
// binding (or the second binding of the model's name) differently, and only
// where the two actually meet — a file with no clash is returned as it is.

import { mapMarkers, ref } from "../../_imports/symbol.js";
import {
  componentsIn,
  enumLabelRef,
  enumLabelsIn,
  namesIn,
  placeComponents,
  placeNavigate,
  placePages,
  R,
} from "../react-symbols.js";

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

/** `code`, not yet finalized, with each function of the shell the model hides under
 *  its other name: the imported ones, and `navigate`. */
export function aliasImports(code: string, model: ModelNames): string {
  const labels = enumLabelsIn(code).map((name) => ({
    symbol: enumLabelRef(name),
    name,
    as: `${name}Of`,
  }));
  const placed = placeNavigate(
    code,
    namesIt(model, "navigate") ? freeName("goTo", model) : "navigate",
  );
  return [...FUNCTIONS, ...labels].reduce((text, { symbol, name, as }) => {
    if (!namesIt(model, name) || !text.includes(symbol)) return text;
    const local = freeName(as, model);
    return mapMarkers(text, (sym) => ref(ref(sym) === symbol ? { ...sym, alias: local } : sym));
  }, placed);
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

/** The module's own function meets an import: the default export is imported
 *  under the importer's name, so this one is free to change. */
export const unshadowModule = (source: string, moduleName: string): string =>
  bound(moduleBindings(source), moduleName) > 1
    ? source.replace(
        `export default function ${moduleName}(`,
        `export default function ${moduleName}View(`,
      )
    : source;

/** `App.tsx`, not yet finalized, with its user components and pages under their
 *  local names.  One named like a binding of the shell (`Outlet`, `Button`,
 *  `React`) gives way: `<Name>View`, `<Name>Page`.  A shell that writes its own
 *  import lines imports a component under its own name (`ownLines`). */
export function placeShellNames(
  app: string,
  externs: ReadonlySet<string>,
  ownLines: boolean,
): string {
  const taken = new Set([...moduleBindings(app), ...namesIn(app)]);
  const used = [...new Set(componentsIn(app))].sort();
  const components = new Map(
    used.map((c) => [c, !ownLines && taken.has(c) ? `${c}View` : c] as const),
  );
  for (const tag of components.values()) taken.add(tag);
  return placePages(placeComponents(app, components, externs), taken);
}
