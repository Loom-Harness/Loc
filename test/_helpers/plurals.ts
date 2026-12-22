// Declares plurals for a `.ddd` source a test composes from fragments.
//
// Generated names never inflect by rule: without a `language` term an
// aggregate is exposed under its name as written.  A test whose subject is not
// naming wraps the finished source here, so its model declares the plurals the
// way a user's model does — nothing is installed behind the compiler's back.
// A test about naming writes its terms by hand instead.
// `test/system/with-plurals-ratchet.test.ts` pins the users.

import type { LoomModel } from "../../src/ir/types/loom-ir.js";
import { setDeclaredPlurals } from "../../src/util/naming.js";

/** Re-installs a lowered model's dictionary.  The plural registry is one per
 *  process and the last lowering wins, so a suite that caches models and derives
 *  names from one of them later installs that model's terms first. */
export function installPlurals(loom: Pick<LoomModel, "language">): void {
  setDeclaredPlurals(
    new Map(loom.language.flatMap((t) => (t.plural ? [[t.name, t.plural] as const] : []))),
  );
}

/** The regular English plural of a declaration name. */
export function regularPlural(name: string): string {
  if (/[^aeiou]y$|^y$/.test(name)) return `${name.slice(0, -1)}ies`;
  return /(s|x|z|ch|sh)$/.test(name) ? `${name}es` : `${name}s`;
}

const DECL = /\b(?:aggregate|entity|workflow|projection)\s+([A-Za-z_]\w*)/g;
/** Under `urlStyle: resource` an operation's route segment is its plural. */
const RESOURCE_DECL =
  /\b(?:aggregate|entity|workflow|projection|operation|create|destroy)\s+([A-Za-z_]\w*)/g;
const DECLARED = /\bterm\s+(\w+)/g;
/** Strings and comments, matched together so a `//` inside a string is text. */
const STRING_OR_COMMENT = /"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

const strip = (source: string): string =>
  source.replace(STRING_OR_COMMENT, (m) => (m.startsWith('"') ? '""' : ""));

/** `source` with a `language` block appended for every aggregate, part,
 *  workflow and projection it declares (and operation, under `urlStyle:
 *  resource`) and has no term for.  Appended at the
 *  end, so the line numbers of the model do not move.
 *
 *  `earlier` are previous versions of the model: a rename migration reads the
 *  old table name from the old name's term, so the dictionary keeps it. */
export function withPlurals(source: string, ...earlier: string[]): string {
  const bare = strip(source);
  const all = [bare, ...earlier.map(strip)].join("\n");
  const declared = new Set([...bare.matchAll(DECLARED)].map((m) => m[1]));
  const decl = /\burlStyle\s*:\s*resource\b/.test(bare) ? RESOURCE_DECL : DECL;
  const names = [...new Set([...all.matchAll(decl)].map((m) => m[1]!))].filter(
    (n) => !declared.has(n),
  );
  if (names.length === 0) return source;
  const terms = names.map((n) => `term ${n} { plural: ${regularPlural(n)} }`).join(" ");
  // A trailing `// loom-test-source:` marker has to stay the last line.
  const marker = /\n\/\/ loom-test-source: \S+\s*$/.exec(source)?.[0] ?? "";
  const body = source.slice(0, source.length - marker.length);
  return `${body}\nlanguage Domain { ${terms} }\n${marker.slice(1)}`;
}
