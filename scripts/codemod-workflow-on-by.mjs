#!/usr/bin/env node
// Every `on` entry of a stateful workflow names its key with `by`.  This adds
// the clause where an entry relied on the event having a field named like the
// workflow's id field: `on(e: Shipped)` → `on(e: Shipped) by e.order`.
//
//   node scripts/codemod-workflow-on-by.mjs <file>…        (rewrite)
//   node scripts/codemod-workflow-on-by.mjs --dry <file>…  (list only)
//
// Reads any text that holds workflow source (`.ddd`, or a test's template
// string).  Only a workflow with exactly one `<name>: <Type> id` field is
// rewritten.  Whether the event has the field is the validator's to check.

import { readFileSync, writeFileSync } from "node:fs";

const dry = process.argv.includes("--dry");
const files = process.argv.slice(2).filter((a) => a !== "--dry");

/** The index after the brace that closes the one at `open`. */
function blockEnd(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/** `body` with every nested block emptied, so only its own members are left. */
function topLevel(body) {
  let depth = 0;
  let out = "";
  for (const ch of body) {
    if (ch === "}") depth--;
    out += depth > 0 ? " " : ch;
    if (ch === "{") depth++;
  }
  return out;
}

for (const file of files) {
  const source = readFileSync(file, "utf8");
  let text = source;
  const added = [];
  const head = /\bworkflow\s+\w+[^{}\n]*\{/g;
  for (let m = head.exec(text); m; m = head.exec(text)) {
    const open = m.index + m[0].length - 1;
    const end = blockEnd(text, open);
    if (end < 0) continue;
    const body = text.slice(open + 1, end - 1);
    const keys = [...topLevel(body).matchAll(/(?:^|[\s;])(\w+)\s*:\s*\w+\s+id\b(?!\s*[,)])/g)];
    // None is stateless, several is ambiguous: neither has a key to name.
    if (keys.length !== 1) continue;
    const key = keys[0][1];
    const next = body.replace(
      /\bon\s*\(\s*(\w+)\s*:\s*([\w.]+)\s*\)(\s*)(?=\{)/g,
      (_all, binding, event, gap) => {
        added.push(`on(${binding}: ${event}) by ${binding}.${key}`);
        return `on(${binding}: ${event}) by ${binding}.${key}${gap || " "}`;
      },
    );
    text = text.slice(0, open + 1) + next + text.slice(end - 1);
  }
  if (text === source) continue;
  console.log(`${file}: ${added.join("; ")}`);
  if (!dry) writeFileSync(file, text);
}
