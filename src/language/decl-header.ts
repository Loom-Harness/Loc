// Reading a declaration header (`is a, b has c(x)`): the flat call list the
// expander walks, and the word each call was written under.

import type { DeclHeader, HeaderItem, MacroCall } from "./generated/ast.js";

export type HeaderWord = "is" | "has" | "with";

/** The word an item was written with (`with` is the removed spelling), or
 *  undefined for a bare name after a comma. */
function ownWord(item: HeaderItem): HeaderWord | undefined {
  return item.legacyWith ? "with" : item.word;
}

/** The word an item sits under: its own, else the one it continues. */
function itemWord(header: DeclHeader, item: HeaderItem): HeaderWord {
  const at = header.items.indexOf(item);
  for (let i = at; i >= 0; i--) {
    const w = ownWord(header.items[i] as HeaderItem);
    if (w) return w;
  }
  return "has";
}

/** Every item of the header, in source order. */
export function headerCalls(header: DeclHeader | undefined): MacroCall[] {
  // A recovered AST (the document has a syntax error) can lack an item's call.
  return (header?.items ?? []).flatMap((i) => (i.call ? [i.call] : []));
}

/** The word a call sits under.  A call outside a header (a `tenancy using`
 *  entry's binding) applies a macro, so it reads as `has`. */
export function callWord(call: MacroCall): HeaderWord {
  if (call.$container?.$type !== "HeaderItem") return "has";
  const item = call.$container as HeaderItem;
  return itemWord(item.$container as DeclHeader, item);
}

/** The header of a host declaration, when it has one. */
export function hostHeader(host: object): DeclHeader | undefined {
  return (host as { header?: DeclHeader }).header;
}

/** The items a header names under `word`, with the word each sits under. */
export function wordedCalls(
  header: DeclHeader | undefined,
): { word: HeaderWord; call: MacroCall }[] {
  return (header?.items ?? []).flatMap((i) =>
    i.call ? [{ word: itemWord(header as DeclHeader, i), call: i.call }] : [],
  );
}

/** The header text for `items` (each a source slice under its word).  Items
 *  apply in source order, so the printed form keeps the order: the `is` items
 *  first and the `has` items after when the source already reads that way (the
 *  canonical form), otherwise one run per change of word (`has crudish is
 *  tenantOwned`), so a reformat never changes what a header expands to. */
export function renderHeader(items: readonly { word: HeaderWord; text: string }[]): string {
  const runs: { word: HeaderWord; texts: string[] }[] = [];
  for (const it of items) {
    const last = runs[runs.length - 1];
    if (last && last.word === it.word) last.texts.push(it.text);
    else runs.push({ word: it.word, texts: [it.text] });
  }
  const firstHas = runs.findIndex((r) => r.word !== "is");
  const isAfterHas = firstHas >= 0 && runs.slice(firstHas).some((r) => r.word === "is");
  if (!isAfterHas) {
    // Already `is` items then `has` items (then any removed `with`): one run per word.
    const merged = new Map<HeaderWord, string[]>();
    for (const r of runs) merged.set(r.word, [...(merged.get(r.word) ?? []), ...r.texts]);
    return [...merged].map(([w, t]) => `${w} ${t.join(", ")}`).join(" ");
  }
  return runs.map((r) => `${r.word} ${r.texts.join(", ")}`).join(" ");
}
