#!/usr/bin/env node
// `resource { … }` settings (#8878): `tablePrefix:` leaves the language, and a
// context has one `schema:`, set on its `kind: state` resource, which its event
// log follows.  No parse, so it reads a file whichever other rewrite ran first.
//
// Left to a person, because an edit would move or merge tables:
//   - two state resources with one `schema:` and different `tablePrefix:`;
//   - a `schema:` on an event log whose context has no state resource here.
//
// Only `.ddd` and `.ddd.txt` are rewritten.  Anything else that writes a removed setting is
// listed: those tests and docs are about the setting itself.
//
// Usage:  node scripts/codemod-resource-settings.mjs [--dry-run] <file>…
// Exit code 2 when something is left to a person.

import * as fs from "node:fs";

const VALUE = '"(?:[^"\\\\\\n]|\\\\.)*"';

/** Every `resource X { … }` block, by the offsets of its body. */
function resources(text) {
  // Comments and strings blanked, so a brace or a word inside one is not read.
  const code = text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"/g, (m) =>
    m.startsWith('"') ? `"${" ".repeat(m.length - 2)}"` : " ".repeat(m.length),
  );
  const found = [];
  for (const m of code.matchAll(/\bresource\s+\w+\s*\{/g)) {
    const from = m.index + m[0].length;
    let depth = 1;
    let to = from;
    for (; to < code.length && depth; to++) depth += { "{": 1, "}": -1 }[code[to]] ?? 0;
    const body = text.slice(from, to - 1);
    const bare = code.slice(from, to - 1);
    const word = (key) => new RegExp(`\\b${key}\\s*:\\s*([\\w.]+)`).exec(bare)?.[1];
    const setting = (key) => new RegExp(`\\b${key}\\s*:\\s*(${VALUE})`).exec(body)?.[1];
    found.push({
      from,
      to: to - 1,
      line: text.slice(0, m.index).split("\n").length,
      context: word("for"),
      kind: word("kind"),
      schema: setting("schema"),
      prefix: setting("tablePrefix"),
    });
  }
  return found;
}

/** `body` without the `key: "…"` setting and the comma that joined it. */
function drop(body, key) {
  const clause = `\\b${key}\\s*:\\s*${VALUE}`;
  // A setting alone on its line takes the line with it.
  const line = new RegExp(`\\n[ \\t]*${clause}[ \\t]*,?[ \\t]*(?=\\n)`);
  if (line.test(body)) return body.replace(line, "");
  const after = new RegExp(`[ \\t]*,[ \\t]*${clause}`);
  if (after.test(body)) return body.replace(after, "");
  return body.replace(new RegExp(`${clause}[ \\t]*,?[ \\t]*`), "");
}

export function rewriteSettings(text) {
  const all = resources(text);
  const notes = [];
  // A context's schema when unwritten is its own name.
  const states = all.filter((r) => r.kind === "state");
  const merged = new Set();
  for (const a of states) {
    for (const b of states) {
      if (a.context !== b.context && a.schema && a.schema === b.schema && a.prefix !== b.prefix) {
        merged.add(a);
      }
    }
  }
  let out = text;
  for (const r of [...all].reverse()) {
    let body = out.slice(r.from, r.to);
    if (r.prefix !== undefined) {
      if (merged.has(r))
        notes.push(`${r.line}: hand ${r.context} shares schema ${r.schema} apart by prefix only`);
      else body = drop(body, "tablePrefix");
    }
    if (r.kind === "eventLog" && r.schema !== undefined) {
      if (states.some((s) => s.context === r.context)) body = drop(body, "schema");
      else
        notes.push(`${r.line}: hand ${r.context} has no state resource to take schema ${r.schema}`);
    }
    out = out.slice(0, r.from) + body + out.slice(r.to);
  }
  return { out, notes: notes.reverse() };
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
let open = false;
for (const file of args.filter((a) => !a.startsWith("--"))) {
  const text = fs.readFileSync(file, "utf8");
  const model = /\.ddd(\.txt)?$/.test(file);
  const r = model ? rewriteSettings(text) : { out: text, notes: [] };
  if (!model) {
    text.split("\n").forEach((l, i) => {
      if (/\btablePrefix\b/.test(l) || /kind:\s*eventLog\b.*\bschema:/.test(l))
        r.notes.push(`${i + 1}: hand`);
    });
  }
  console.log(`${r.out !== text ? "write" : "same "} ${file}`);
  for (const n of r.notes) console.log(`    ${n}`);
  if (r.notes.length) open = true;
  if (r.out !== text && !dryRun) fs.writeFileSync(file, r.out);
}
process.exitCode = open ? 2 : 0;
