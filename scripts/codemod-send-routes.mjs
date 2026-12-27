#!/usr/bin/env node
// Writes `send` routes: every `commandHandler` / `queryHandler` takes one
// request record, and a route sends that record instead of naming the handler.
//
//   queryHandler Quote(sku: string, n: int): money { return price(sku, n) }
//   route GET "/quote/{sku}" -> Sales.Quote
// becomes
//   query Quote { sku: string  n: int }
//   queryHandler Quote(q: Quote): money { return price(q.sku, q.n) }
//   route GET "/quote/{sku}" send Sales.Quote
//
// The record is named after its handler, and its fields are the parameters, so
// a request binds as it did and callers keep the operation's name.  Text only:
// it reads a source the grammar no longer parses, and a template literal with
// `${…}` in it.  Whatever it cannot settle is listed, and the exit code is 2.
//
// Usage:  node scripts/codemod-send-routes.mjs [--dry-run] <file>…

import * as fs from "node:fs";

const CLOSE = { "(": ")", "[": "]", "{": "}" };
const upperFirst = (s) => s[0].toUpperCase() + s.slice(1);

/** The index after the string, comment or bracketed group that starts at `i`,
 *  or `undefined` when none does. */
function skip(s, i) {
  if (s[i] === '"') {
    let j = i + 1;
    while (j < s.length && s[j] !== '"' && s[j] !== "\n") j += s[j] === "\\" ? 2 : 1;
    return j + 1;
  }
  if (s.startsWith("//", i)) return s.indexOf("\n", i) < 0 ? s.length : s.indexOf("\n", i);
  const close = CLOSE[s[i]];
  if (!close) return undefined;
  let j = i + 1;
  while (j < s.length && s[j] !== close) j = skip(s, j) ?? j + 1;
  return j + 1;
}

/** `text` split at its top-level commas, blanks dropped. */
function parts(text) {
  const out = [];
  let from = 0;
  for (let i = 0; i < text.length; ) {
    if (text[i] === ",") {
      out.push(text.slice(from, i));
      from = i + 1;
    }
    i = skip(text, i) ?? i + 1;
  }
  return [...out, text.slice(from)].map((p) => p.trim()).filter(Boolean);
}

/** Every read of a name in `names` in the expression or statement text `s`,
 *  written as a field of `record`.  A label (`name:`), a member (`.name`), a
 *  string, a comment and an interpolation of the host language stay. */
function readFields(s, names, record, report) {
  let out = "";
  let last = ""; // the last character that is not a space
  let ternary = [0]; // open `?` per nesting level
  for (let i = 0; i < s.length; ) {
    if (s[i] === '"' || s.startsWith("//", i)) {
      const end = skip(s, i);
      out += s.slice(i, end);
      last = '"';
      i = end;
      continue;
    }
    if (s.startsWith("${", i)) {
      const end = skip(s, i + 1);
      report(`interpolation ${s.slice(i, end)} in a handler`);
      out += s.slice(i, end);
      last = "}";
      i = end;
      continue;
    }
    const word = /^[A-Za-z_]\w*/.exec(s.slice(i, i + 80))?.[0];
    if (word) {
      const rest = s.slice(i + word.length);
      const labels = /^\s*:/.test(rest) && ternary.at(-1) === 0;
      if (!names.has(word) || last === "." || labels) out += word;
      else {
        // `match { pick => … }` reads it; `list.where(pick => …)` binds it.
        if ((/^\s*=>/.test(rest) && last === "(") || /\blet\s+$/.test(out))
          report(`'${word}' is bound again`);
        out += `${record}.${word}`;
      }
      last = "a";
      i += word.length;
      continue;
    }
    const c = s[i];
    if (CLOSE[c]) ternary.push(0);
    else if (")]}".includes(c)) ternary = ternary.length > 1 ? ternary.slice(0, -1) : [0];
    else if (c === "?" && s[i + 1] === " " && s[i - 1] === " ") ternary[ternary.length - 1]++;
    else if (c === ":" && ternary.at(-1) > 0) ternary[ternary.length - 1]--;
    if (!/\s/.test(c)) last = c;
    out += c;
    i++;
  }
  return out;
}

const HANDLER = /\b(command|query)Handler(\s+)(\w+)(\s*)\(/g;

/** `text` with every handler on one record and every route sending it. */
export function sendRoutes(text, report = () => {}) {
  // A declaration of the name, in the file or in the fence or literal around `at`.
  const declares = (kinds, name, near) =>
    new RegExp(`\\b(?:${kinds})\\s+${name}\\b\\s*[{=(]`).test(
      near === undefined ? text : text.slice(text.lastIndexOf("`", near) + 1).split("`")[0],
    );
  let out = "";
  let at = 0;
  const recordOf = new Map(); // handler name → the record it takes
  for (const m of text.matchAll(HANDLER)) {
    if (m.index < at) continue;
    const [head, kind, , name] = m;
    const open = m.index + head.length - 1;
    const close = skip(text, open) - 1;
    const inner = text.slice(open + 1, close);
    const line = () => `${text.slice(0, m.index).split("\n").length}: ${kind}Handler ${name}`;
    // A mention of a handler (`commandHandler H(…)`), not a declaration.
    if (
      /^\s*(…|\.\.\.)\s*$/.test(inner) ||
      !/^\s*(:|\{|;|extern|requires|isolation|rateLimited|\$)/.test(text.slice(close + 1))
    )
      continue;
    // A handler written in a comment is prose; it is listed, not parsed.
    if (/^\s*(\/\/|\*)/.test(text.slice(text.lastIndexOf("\n", m.index) + 1, m.index))) {
      if (!/^\s*\w+\s*:\s*[A-Z]\w*\s*$/.test(inner))
        report(`${line()}(${inner.trim()}) in a comment`);
      continue;
    }
    const params = parts(inner);
    const only = /^\w+\s*:\s*([A-Z]\w*)$/.exec(params.length === 1 ? params[0] : "")?.[1];
    // Named like its handler, or read as `cmd`, it is a record declared elsewhere.
    const byName = only === upperFirst(name) || /^(cmd|q|query)\b/.test(params[0] ?? "");
    if (only && (byName || declares("command|query", only))) {
      recordOf.set(name, only);
      continue;
    }
    if (params.some((p) => !/^\w+\s*:/.test(p)) || inner.includes("${")) {
      report(`${line()}(${inner.trim()})`);
      continue;
    }
    const record = upperFirst(name);
    if (
      declares(
        "aggregate|entity|valueObject|enum|event|payload|response|error|command|query|projection|workflow",
        record,
        m.index,
      )
    ) {
      report(`${line()}: the name '${record}' is taken`);
      continue;
    }
    // The header after the parameters and the body, or the header up to `;`.
    let end = close + 1;
    let from = -1; // where the gates and the body start: the return type stays
    while (end < text.length && text[end] !== ";" && text[end] !== "`") {
      if (text.startsWith("${", end)) {
        end = skip(text, end + 1);
        continue;
      }
      if (text[end] === "{") {
        if (from < 0) from = end;
        end = skip(text, end);
        // `{ }` of a record literal in a gate is not the body.
        if (!/^\s*(&&|\|\||==|!=|\.|\?)/.test(text.slice(end))) break;
        continue;
      }
      const word = /^[A-Za-z_]\w*/.exec(text.slice(end, end + 40))?.[0];
      if (from < 0 && ["requires", "when", "rateLimited", "extern"].includes(word)) from = end;
      end = word ? end + word.length : (skip(text, end) ?? end + 1);
    }
    if (from < 0) from = end;
    const tail = text.slice(from, end);
    const param = kind === "query" ? "q" : "cmd";
    const used = new RegExp(`\\b${param}\\b`).test(tail) ? "request" : param;
    const names = new Set(params.map((p) => /^\w+/.exec(p)[0]));
    const start = text.lastIndexOf("\n", m.index) + 1;
    const indent = text.slice(start, m.index);
    const gap = /^\s*$/.test(indent) ? `\n${indent}` : "  ";
    const fields = params.length ? `{ ${params.join("  ")} }` : "{ }";
    out += `${text.slice(at, m.index)}${kind} ${record} ${fields}${gap}${head}${used}: ${record})`;
    out += text.slice(close + 1, from);
    out += readFields(tail, names, used, (why) => report(`${line()}: ${why}`));
    at = end;
    recordOf.set(name, record);
  }
  out += text.slice(at);
  return out.replace(
    /(\broute\s+(?:GET|POST|PUT|PATCH|DELETE)\s+"[^"\n]*"\s*)->(\s*)(\w+)\.(\w+)/g,
    (all, route, space, ctx, handler) => {
      const record = recordOf.get(handler);
      if (record) return `${route}send${space || " "}${ctx}.${record}`;
      // `has handlers` writes the handler, on a record of its own name.
      if (/\bhandlers\b/.test(text))
        return `${route}send${space || " "}${ctx}.${upperFirst(handler)}`;
      report(`route to ${ctx}.${handler}: no handler of that name in the file`);
      return all;
    },
  );
}

const args = process.argv.slice(2);
let left = 0;
for (const file of args.filter((a) => a !== "--dry-run")) {
  const before = fs.readFileSync(file, "utf8");
  if (!/(?:command|query)Handler\s|->/.test(before)) continue;
  const after = sendRoutes(before, (why) => {
    left++;
    console.log(`by hand  ${file}:${why}`);
  });
  if (after === before) continue;
  console.log(`rewrote  ${file}`);
  if (!args.includes("--dry-run")) fs.writeFileSync(file, after);
}
if (left > 0) process.exitCode = 2;
