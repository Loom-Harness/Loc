// The renamed spellings of one rewrite pass, for a step that has to PARSE.
//
// Steps apply in any order, so a step may meet a file another step has already
// rewritten — or not yet.  The loaded grammar reads only one of the two
// spellings; `parseView` hands the parser that one and maps every offset back
// to the file's own text.

import * as fs from "node:fs";

const RENAMES = [{ from: "dataSources", to: "resources", suffix: "(?=\\s*:)" }];

const grammar = fs.readFileSync(
  new URL("../../out/language/generated/grammar.js", import.meta.url),
  "utf8",
);
const reads = (word) => new RegExp(`"value":\\s*"${word}"`).test(grammar);

/** Settings the pass removes: blanked, at the same length, for a grammar that
 *  no longer reads them. */
const REMOVED = ["tablePrefix"];

export function parseView(text) {
  let view = text;
  for (const key of REMOVED) {
    if (reads(key)) continue;
    const clause = new RegExp(`,?[ \\t]*\\b${key}\\s*:\\s*"[^"\\n]*"`, "g");
    view = view.replace(clause, (m) => " ".repeat(m.length));
  }
  /** Offsets of `view` where a replacement moved everything after it. */
  const shifts = [];
  for (const r of RENAMES) {
    const [have, want] = reads(r.to) ? [r.from, r.to] : [r.to, r.from];
    const re = new RegExp(`\\b${have}${r.suffix}`, "g");
    let out = "";
    let last = 0;
    for (const m of view.matchAll(re)) {
      out += view.slice(last, m.index) + want;
      shifts.push({ at: out.length, by: have.length - want.length });
      last = m.index + have.length;
    }
    view = out + view.slice(last);
  }
  const back = (offset) => offset + shifts.reduce((n, s) => (offset >= s.at ? n + s.by : n), 0);
  return { view, back };
}
