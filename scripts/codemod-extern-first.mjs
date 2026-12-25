#!/usr/bin/env node
// Moves `extern` of a handler in front of its gates: `commandHandler H(c: C): R
// requires g extern;` becomes `commandHandler H(c: C): R extern requires g;`,
// the order every other callable writes.  Text only, so it reads a source the
// grammar no longer parses, and a template literal with `${…}` in it.
//
// Usage:  node scripts/codemod-extern-first.mjs [--dry-run] <file>…

import * as fs from "node:fs";

const OPEN = { "(": ")", "[": "]", "{": "}" };

/** The index after the group (`(…)`, `{…}`, `"…"`) that opens at `i`. */
function skip(s, i) {
  if (s[i] === '"') {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === "\\") j++;
      else if (s[j] === '"') return j + 1;
    }
    return s.length;
  }
  const close = OPEN[s[i]];
  let j = i + 1;
  while (j < s.length && s[j] !== close) j = s[j] === '"' || OPEN[s[j]] ? skip(s, j) : j + 1;
  return j + 1;
}

/** `text` with every handler's `extern` before its first gate. */
export function externFirst(text) {
  let out = "";
  let at = 0;
  for (const m of text.matchAll(/\b(?:command|query)Handler\s+(?:\w|\$\{[^}]*\})+\s*\(/g)) {
    if (m.index < at) continue;
    let i = skip(text, m.index + m[0].length - 1);
    let gate = -1;
    for (; i < text.length && text[i] !== ";" && text[i] !== "`"; ) {
      if (text.startsWith("${", i)) i = skip(text, i + 1);
      else if (text[i] === "{") break;
      else if (text[i] === '"' || OPEN[text[i]]) i = skip(text, i);
      else {
        const word = /^[A-Za-z_]\w*/.exec(text.slice(i, i + 40))?.[0];
        if (gate < 0 && (word === "requires" || word === "when" || word === "rateLimited"))
          gate = i;
        i += word?.length ?? 1;
      }
    }
    if (gate < 0 || (text[i] !== ";" && text[i] !== "{")) continue;
    const space = text[i] === "{" ? " " : "";
    const gates = /^([\s\S]*?)\s+extern\s*$/.exec(text.slice(gate, i))?.[1];
    if (gates === undefined) continue;
    out += `${text.slice(at, gate)}extern ${gates}${space}`;
    at = i;
  }
  return out + text.slice(at);
}

const args = process.argv.slice(2);
for (const file of args.filter((a) => a !== "--dry-run")) {
  const before = fs.readFileSync(file, "utf8");
  const after = externFirst(before);
  if (after === before) continue;
  console.log(file);
  if (!args.includes("--dry-run")) fs.writeFileSync(file, after);
}
