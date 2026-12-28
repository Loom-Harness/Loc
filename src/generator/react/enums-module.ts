// `src/lib/enums.ts` — one label function and one value list per enum a page
// shows or lets the user pick.  A label is looked up at every badge, option and
// chart category; written out at each of them it is one long line per use, and
// an enum the size of `Currency` hides the page around it.
//
// Holds only what the project imports; a ui that shows no enum has no file.

import { lines } from "../../util/code-builder.js";
import { modelTextDefaultOfKey } from "../../util/model-text-key.js";
import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { sourceText } from "../_i18n/source-text.js";
import { ref } from "../_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../_imports/ts.js";
import { type NamedEnum, namedEnums } from "../_walker/enum-names.js";
import type { WalkerModel } from "../_walker/walker-model.js";

export const REACT_ENUMS_PATH = "src/lib/enums.ts";

const I18N = "~/src/i18n";
const T = ref(tsNamed(I18N, "t"));

const WIDTH = 96;

/** `items` joined by commas, wrapped to lines indented two spaces. */
function wrapped(items: readonly string[]): string[] {
  const out: string[] = [];
  let line = " ";
  for (const item of items) {
    if (line.length > 1 && line.length + item.length + 2 > WIDTH) {
      out.push(line);
      line = " ";
    }
    line += ` ${item},`;
  }
  return [...out, line];
}

function valueList(e: NamedEnum): string[] {
  const values = e.values.map((v) => JSON.stringify(v));
  const oneLine = `export const ${e.valueList} = [${values.join(", ")}];`;
  return [
    "",
    ...(oneLine.length <= WIDTH
      ? [oneLine]
      : [`export const ${e.valueList} = [`, ...wrapped(values), "];"]),
  ];
}

function labelFunction(e: NamedEnum): string[] {
  return [
    "",
    `export function ${e.label}(value: string | null | undefined): string {`,
    `  if (value == null) return "";`,
    "  const labels: Record<string, string> = {",
    ...e.values.map((v, i) => {
      const key = e.keys[i]!;
      const text = sourceText(key, modelTextDefaultOfKey(key));
      const name = /^[A-Za-z_$][\w$]*$/.test(v) ? v : JSON.stringify(v);
      return `    ${name}: ${T}(${JSON.stringify(key)}, ${JSON.stringify(text)}),`;
    }),
    "  };",
    "  return labels[value] ?? value;",
    "}",
  ];
}

/** The module, holding what `modules` import from it, or undefined when none does. */
export function renderEnumsModule(
  modules: Iterable<string>,
  model: WalkerModel,
): string | undefined {
  const used = new Set<string>();
  for (const text of modules)
    for (const [, clause] of text.matchAll(/^import \{ (.*) \} from "[^"]*lib\/enums";$/gm))
      for (const name of clause!.split(", ")) used.add(name.split(" as ")[0]!);
  if (used.size === 0) return undefined;
  const enums = [...namedEnums(model).values()];
  const module = lines(
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot(I18N),
    enums.flatMap((e) => [
      ...(used.has(e.valueList) ? valueList(e) : []),
      ...(used.has(e.label) ? labelFunction(e) : []),
    ]),
    "",
  );
  return finalizeFrontendModule(module, REACT_ENUMS_PATH);
}
