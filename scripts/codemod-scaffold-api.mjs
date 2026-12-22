// Adds `api: <Api>` to every `has scaffold(...)` header that names none: the api the ui binds
// (`api D: DeskApi`), else the first `api` declared in the same system.  Rewrites .ddd files and
// the model strings of .ts files in place; a header with no api to name is left and reported.
//
//   node scripts/codemod-scaffold-api.mjs <file>...
import { readFileSync, writeFileSync } from "node:fs";

const HEADER = /has scaffold\(/g;

function closingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}

/** The text of the `system { … }` block that holds `at`, or the whole text when there is none. */
function systemBlock(text, at) {
  const from = text.lastIndexOf("system ", at);
  if (from < 0) return text;
  const open = text.indexOf("{", from);
  let depth = 0;
  for (let i = open; open >= 0 && i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return text.slice(from, i + 1);
  }
  return text.slice(from);
}

function apiFor(text, at) {
  const window = systemBlock(text, at);
  // The ui's own block: from the `{` after the header to its matching `}`.
  const open = text.indexOf("{", at);
  let depth = 0;
  let end = open;
  for (let i = open; open >= 0 && i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) {
      end = i;
      break;
    }
  }
  const bound =
    open >= 0 ? /(?:^|[\n{;\s])api\s+\w+\s*:\s*(\w+)/.exec(text.slice(open, end)) : null;
  if (bound) return bound[1];
  const declared = /(?:^|\n)\s*api\s+(\w+)\s*(?:has|\{|\n)/.exec(window);
  return declared?.[1];
}

let missing = 0;
for (const file of process.argv.slice(2)) {
  const text = readFileSync(file, "utf8");
  let out = "";
  let last = 0;
  let changed = false;
  for (const m of text.matchAll(HEADER)) {
    const open = m.index + m[0].length - 1;
    const close = closingParen(text, open);
    if (close < 0) continue;
    const args = text.slice(open + 1, close);
    const named = /\bapi\s*:\s*(\w+)/.exec(args);
    if (named) {
      // Drop an `api:` this system does not declare (a wrong guess of an earlier run).
      const declared = new RegExp(`\\bapi\\s+${named[1]}\\b`).test(systemBlock(text, m.index));
      if (process.env.REPAIR && !declared) {
        const cleaned = args.replace(/,?\s*api\s*:\s*\w+/, "").replace(/^\s*,\s*/, "");
        out += `${text.slice(last, open + 1)}${cleaned}`;
        last = close;
        changed = true;
      }
      continue;
    }
    const api = apiFor(text, m.index);
    if (!api) {
      process.stderr.write(`${file}: no api to name for ${m[0]}${args.slice(0, 40)}\n`);
      missing++;
      continue;
    }
    out += `${text.slice(last, close)}${args.trim() === "" ? "" : ", "}api: [${api}]`;
    last = close;
    changed = true;
  }
  if (changed) {
    writeFileSync(file, out + text.slice(last));
    process.stdout.write(`${file}\n`);
  }
}
if (missing > 0) process.stderr.write(`${missing} header(s) left without an api\n`);
