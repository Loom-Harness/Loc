// Names a model may use that a generated React file also binds.
//
// A state field `t` hides the translation function, a component `Fragment`
// meets React's own `Fragment`, a page `Outlet` meets the router's.  The model
// is right in each case, so the emitted file gives way: it spells the shell's
// binding (or the second binding of the model's name) differently, and only
// where the two actually meet — a file with no clash is returned as it is.

import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { mapExprChildren } from "../../../ir/util/walk.js";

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

/** The user components whose import meets another binding of the file, each
 *  with the local name the file gives it instead. */
export function componentAliases(
  source: string,
  components: Iterable<string>,
): ReadonlyMap<string, string> {
  const names = moduleBindings(source);
  const aliases = new Map<string, string>();
  for (const c of components) {
    if (bound(names, c) > 1) aliases.set(c, `${c}View`);
  }
  return aliases;
}

/** `body` with every invocation of an aliased component spelled by its alias. */
export function aliasComponentCalls(body: ExprIR, aliases: ReadonlyMap<string, string>): ExprIR {
  const walk = (e: ExprIR): ExprIR => {
    const next = mapExprChildren(e, walk);
    const alias = next.kind === "call" ? aliases.get(next.name) : undefined;
    return alias && next.kind === "call" ? { ...next, name: alias } : next;
  };
  return walk(body);
}

/** The shell functions a model name can hide, with the import or declaration
 *  that binds each and the spelling it takes when hidden. */
const SHELL_FUNCTIONS = [
  { name: "t", as: "translate", from: /i18n"$/ },
  { name: "navigate", as: "goTo", from: undefined },
  { name: "toast", as: "showToast", from: /lib\/toast"$/ },
  { name: "signOut", as: "endSession", from: /auth\/session"$/ },
  { name: "ariaSort", as: "ariaSortOf", from: /lib\/sort-header"$/ },
] as const;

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
  // The enum label functions the page imports (`lib/enums.ts`).
  const enumLabels = [...out.matchAll(/^import \{ (.*) \} from "[^"]*lib\/enums";$/gm)]
    .flatMap(([, list]) => list!.split(", "))
    .filter((name) => name.endsWith("Label"));
  const shellNames = [
    ...SHELL_FUNCTIONS,
    ...enumLabels.map((name) => ({ name, as: `${name}Of`, from: /lib\/enums"$/ })),
  ];
  for (const fn of shellNames) {
    if (!model.values.has(fn.name) && !model.actions.has(fn.name)) continue;
    let next = fn.as as string;
    while (model.values.has(next) || model.actions.has(next)) next = `${next}_`;
    let renamed = out;
    if (fn.from) {
      renamed = out.replace(/^import \{ (.*) \} from ("[^"]*");$/gm, (line, list, path) =>
        fn.from.test(path)
          ? `import { ${String(list)
              .split(", ")
              .map((n) => (n === fn.name ? `${n} as ${next}` : n))
              .join(", ")} } from ${path};`
          : line,
      );
    } else {
      renamed = out.replace(`const ${fn.name} = useNavigate();`, `const ${next} = useNavigate();`);
    }
    if (renamed === out) continue;
    // An action of the same name is called too; the shell's call is the one
    // whose argument is a literal (a key, a path).
    const call = model.actions.has(fn.name) ? `(?=["\`])` : "";
    out = renamed.replace(new RegExp(`(?<![\\w$.])${fn.name}\\(${call}`, "g"), `${next}(`);
  }
  return out;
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
