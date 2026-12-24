// ---------------------------------------------------------------------------
// The words a generated file uses for the aggregate it is about.
//
// The repository and route builders spell their locals once for every
// aggregate: `aggregate`, `rootRows`, `linesRows`.  `nameInstance` gives the
// file the words a person would have written there: `order`, `orderRows`,
// `orderLineRows`.  `spellLocals` then numbers a word the scope already uses.
// ---------------------------------------------------------------------------

import type { AggregateIR, ContainmentIR } from "../../ir/types/loom-ir.js";
import { lowerFirst } from "../../util/naming.js";
import { renameBindings } from "../_symbols/ts-locals.js";

/** The word for one instance of `agg`, as a reserved local: `spellLocals`
 *  writes it as `order`, or `order2` where the scope uses that word. */
export const instanceLocal = (agg: AggregateIR): string => `__${lowerFirst(agg.name)}__0`;

/** `<field>Rows` of every containment, at any depth, to `<part>Rows`: the rows
 *  of `lines: OrderLine[]` are order-line rows. */
function partRows(agg: AggregateIR): [string, string][] {
  const words = new Map<string, string>();
  const visit = (contains: readonly ContainmentIR[]): void => {
    for (const c of contains) {
      const local = `${c.name}Rows`;
      if (words.has(local)) continue;
      words.set(local, `${lowerFirst(c.partName)}Rows`);
      visit(agg.parts.find((p) => p.name === c.partName)?.contains ?? []);
    }
  };
  visit(agg.contains);
  return [...words];
}

/** The repository module `src` of `agg`, naming what it loads and saves.
 *  `modelNames` are the names the model gave this file's parameters: they
 *  stay as written. */
export function nameRepositoryInstances(
  src: string,
  agg: AggregateIR,
  modelNames: ReadonlySet<string>,
): string {
  const instance = lowerFirst(agg.name);
  return rename(
    src,
    [
      ["aggregate", instance],
      ["root", `${instance}Row`],
      ["rootRow", `${instance}Row`],
      ["rootRows", `${instance}Rows`],
      ["rootIds", `${instance}Ids`],
      ["r", "row"],
      ["jr", "joinRow"],
      ["list", "group"],
      ...partRows(agg),
    ],
    modelNames,
  );
}

/** The routes module `src` of `agg`, naming the instance an operation loads. */
export function nameRouteInstances(
  src: string,
  agg: AggregateIR,
  modelNames: ReadonlySet<string>,
): string {
  return rename(src, [["aggregate", lowerFirst(agg.name)]], modelNames);
}

function rename(
  src: string,
  words: readonly (readonly [string, string])[],
  modelNames: ReadonlySet<string>,
): string {
  return renameBindings(src, Object.fromEntries(words.filter(([local]) => !modelNames.has(local))));
}
