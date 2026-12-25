// ---------------------------------------------------------------------------
// The names of a finished `App.fs`.
//
// One Elmish program is one flat namespace: every form, read and message of
// the ui sits beside every other.  `wire.ts` therefore spells them so that no
// two can meet (`ShipOrderOpForm`, `ShipOrderWorkflowForm`, `AllOrders`,
// `OrderById`).  Most models need none of that, so this pass gives each group
// the plain name a person would write (`ShipOrderForm`, `Orders`, `Order`)
// and keeps the longer spelling only for a group whose plain names are taken.
//
// The names emitters reserve for their own locals (`__model`) are settled
// last, by `spellBlockLocals`.
// ---------------------------------------------------------------------------

import { lowerFirst, plural, upperFirst } from "../../util/naming.js";
import { spellBlockLocals } from "../_symbols/block-locals.js";
import type { FelizForm, FelizOperationForm, FelizRead, FelizWorkflowForm } from "./wire.js";

/** What the names of an `App.fs` are derived from. */
export interface FelizNameSources {
  readonly forms: readonly FelizForm[];
  readonly operationForms: readonly FelizOperationForm[];
  readonly workflowForms: readonly FelizWorkflowForm[];
  readonly reads: readonly FelizRead[];
}

/** Code with its strings and comments kept apart: a name inside one is text. */
const TEXT_OR_NAME = /@"(?:[^"]|"")*"|"(?:\\.|[^"\\\n])*"|\/\/.*$|(?<!\w)[A-Za-z_]\w*/gm;

const isName = (s: string): boolean => /^[A-Za-z_]/.test(s);

/** Names that move together: all of them take their plain spelling, or none. */
type Group = ReadonlyMap<string, string>;

/** Every name of `names` built from the form `from`, spelled from `to`. */
function formGroup(
  names: ReadonlySet<string>,
  from: string,
  to: string,
  more: Readonly<Record<string, string>> = {},
): Group {
  const group = new Map<string, string>();
  const built = new RegExp(
    `^(Set|Touch|Toggle|Add|Remove|Select|empty|)(${from}|${lowerFirst(from)})((?:[A-Z0-9]\\w*)?)$`,
  );
  for (const name of names) {
    const m = built.exec(name);
    if (m) group.set(name, `${m[1]}${m[2] === from ? to : lowerFirst(to)}${m[3]}`);
  }
  group.set(`Submit${from}`, `Submit${to.replace(/Form$/, "")}`);
  for (const [k, v] of Object.entries(more)) group.set(k, v);
  return new Map([...group].filter(([k, v]) => names.has(k) && k !== v));
}

/** Every name of a read's Model field `from`, spelled from `to`. */
function readGroup(names: ReadonlySet<string>, from: string, to: string): Group {
  return new Map(
    [from, `${from}Loaded`, `${from}PageMeta`, `Refetch${from}`]
      .filter((n) => names.has(n))
      .map((n) => [n, n.replace(from, to)]),
  );
}

/** The labels of the `Model` record and the cases of `Page` and `Msg`: the
 *  names a Model field must stay clear of.  A type may share a field's name. */
function programNames(src: string): Set<string> {
  const out = new Set<string>();
  const model = /^type Model =\n {2}\{\n([\s\S]*?)^ {2}\}/m.exec(src)?.[1] ?? "";
  for (const m of model.matchAll(/^\s*(\w+)\s*:/gm)) out.add(m[1]!);
  for (const block of src.matchAll(/^type (?:Page|Msg) =\n((?: {2}\|.*\n)*)/gm)) {
    for (const m of block[1]!.matchAll(/^ {2}\| (\w+)/gm)) out.add(m[1]!);
  }
  return out;
}

/** The finished `App.fs`: plain names wherever the model leaves them free. */
export function spellAppNames(src: string, sources: FelizNameSources): string {
  const names = new Set((src.match(TEXT_OR_NAME) ?? []).filter(isName));
  const spelled = new Map<string, string>();
  const rowsByName = new Map<string, string>();
  const program = programNames(src);

  const take = (group: Group, clear: (to: string, from: string) => boolean): void => {
    const targets = [...group.values()];
    if (new Set(targets).size !== targets.length) return;
    if (![...group].every(([from, to]) => clear(to, from))) return;
    for (const [from, to] of group) {
      spelled.set(from, to);
      names.add(to);
      program.add(to);
    }
  };
  const unused = (to: string): boolean => !names.has(to);

  for (const f of sources.forms) {
    take(formGroup(names, f.formType, `Create${upperFirst(f.aggregate)}Form`), unused);
  }
  for (const f of sources.operationForms) {
    const to = f.formType.replace(/OpForm$/, "Form");
    const done = { [f.doneMsg]: f.doneMsg.replace(/OpDone$/, "Completed") };
    take(formGroup(names, f.formType, to, done), unused);
  }
  for (const f of sources.workflowForms) {
    take(new Map([[f.doneMsg, f.doneMsg.replace(/WorkflowDone$/, "Completed")]]), unused);
  }
  for (const r of sources.reads) {
    const one = upperFirst(r.aggregate);
    const to = r.field === `${one}ById` ? one : plural(one);
    const isList = r.field === `All${plural(one)}`;
    if (r.field !== `${one}ById` && !isList) continue;
    // An aggregate whose plural is its own name keeps `All<Agg>` for its rows.
    if (isList && to === one) {
      rowsByName.set(loadedName(r.field), lowerFirst(r.field));
      continue;
    }
    if (spelled.has(r.field)) continue;
    take(readGroup(names, r.field, to), (name, from) =>
      from === r.field ? !program.has(name) : !names.has(name),
    );
  }

  const renamed = src.replace(TEXT_OR_NAME, (s) => spelled.get(s) ?? rowsByName.get(s) ?? s);
  return spellBlockLocals(renamed, "fsharp");
}

/** The name a view gives the loaded value of a read's Model field: the record
 *  (`OrderById` → `order`) or the rows (`AllOrders` → `orders`). */
export function loadedName(field: string): string {
  const list = /^All([A-Z]\w*)$/.exec(field);
  if (list) return `__${lowerFirst(list[1]!)}__1`;
  const one = /^(\w+)ById$/.exec(field);
  return one ? `__${lowerFirst(one[1]!)}__0` : lowerFirst(field);
}
