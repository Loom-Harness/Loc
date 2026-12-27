// The renamed spellings of one rewrite pass, for a step that has to PARSE.
//
// Steps apply in any order, so a step may meet a file another step has already
// rewritten — or not yet.  The loaded grammar reads only one of the two
// spellings; `parseView` hands the parser that one and maps every offset back
// to the file's own text.

import * as fs from "node:fs";
import { FIELD_ACCESS_FORMS, readsAccessInFront } from "../codemod-field-access.mjs";
import { HEADER_FORMS } from "../codemod-header-settings.mjs";

const grammar = fs.readFileSync(
  new URL("../../out/language/generated/grammar.js", import.meta.url),
  "utf8",
);
const reads = (word) => new RegExp(`"value":\\s*"${word}"`).test(grammar);

/** `{ re, to }`: what follows the first group of a match becomes `to(match)`. */
const resources = reads("resources")
  ? { re: /()\bdataSources(?=\s*:)/g, to: () => "resources" }
  : { re: /()\bresources(?=\s*:)/g, to: () => "dataSources" };
/** Settings the pass removes: blanked, at the same length, for a grammar that
 *  no longer reads them. */
const removed = ["tablePrefix"]
  .filter((key) => !reads(key))
  .map((key) => ({
    re: new RegExp(`(),?[ \\t]*\\b${key}\\s*:\\s*"[^"\\n]*"`, "g"),
    to: (m) => " ".repeat(m[0].length),
  }));

const PASSES = [
  ...removed,
  resources,
  ...(reads("keyed") ? HEADER_FORMS.back : HEADER_FORMS.forth),
  readsAccessInFront(grammar) ? FIELD_ACCESS_FORMS.forth : FIELD_ACCESS_FORMS.back,
];

export function parseView(text) {
  let view = text;
  /** Per pass, the offsets of its result where a replacement moved what follows. */
  const passes = [];
  for (const { re, to } of PASSES) {
    const shifts = [];
    let out = "";
    let last = 0;
    for (const m of view.matchAll(re)) {
      const start = m.index + m[1].length;
      const want = to(m);
      out += view.slice(last, start) + want;
      last = m.index + m[0].length;
      shifts.push({ at: out.length, by: last - start - want.length });
    }
    view = out + view.slice(last);
    passes.unshift(shifts);
  }
  const back = (offset) =>
    passes.reduce(
      (at, shifts) => at + shifts.reduce((n, s) => (at >= s.at ? n + s.by : n), 0),
      offset,
    );
  return { view, back };
}
