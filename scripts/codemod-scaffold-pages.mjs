// Rewrites `has scaffold(…)` to `has pages(of: [Api]), home` (#8618):
//
//   ui Web has scaffold(subdomains: [Sales], api: [SalesApi]) { }
// becomes
//   ui Web has pages(of: [SalesApi]), home { }
//
// Only on a ui whose pages call apis (React on the shadcn pack, hosted by a live
// platform): a frozen ui renders no api call and keeps `scaffold(…)`.  The line
// written is the one `loom.removed-scaffold` quotes (`pagesReplacement`).  A ui
// whose apis route more than it scaffolded is listed and left alone, because
// `pages` would add pages to it; so is one no api routes.
//
//   npx tsc -b && node scripts/codemod-scaffold-pages.mjs     every tracked model
//   … <file>...   these files     … --check   list, change nothing, exit 1 on any
//   … --widen     rewrite a ui whose apis route more, too
//
// Models are read from `.ddd` files, from ```ddd fences of `.md` files, and from
// the template literals of test files that hold one with no `${…}` in it.  A
// second run changes nothing.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AstUtils, EmptyFileSystem } from "langium";
import { createDddServices } from "../out/language/ddd-module.js";
import { isUi } from "../out/language/generated/ast.js";
import {
  pagesReplacement,
  replacedPageCalls,
  replacePageCalls,
} from "../out/language/scaffold-api.js";
import { uiReadsThroughApis } from "../out/language/ui-hosts.js";

const parser = createDddServices(EmptyFileSystem).Ddd.parser.LangiumParser;

/** The model, and why each ui it left alone stays (`notes`). */
export function rewriteModel(source, { widen = false } = {}) {
  const notes = [];
  // A corpus fixture's platform is filled in per backend; the live one decides.
  const read = source.replaceAll("__PLATFORM__", "node        ");
  const { value, parserErrors } = parser.parse(read);
  if (parserErrors.length > 0) return { text: source, notes };
  let text = source;
  const uis = AstUtils.streamAllContents(value).filter(isUi).toArray();
  for (const ui of uis.reverse()) {
    if (replacedPageCalls(ui).length === 0 || !uiReadsThroughApis(ui)) continue;
    const { items, unrouted, ambiguous, added } = pagesReplacement(ui);
    if (unrouted.length + ambiguous.length > 0) {
      notes.push(
        `${ui.name}: no single api routes ${[...unrouted, ...ambiguous].map((c) => c.name)}`,
      );
    } else if (added.length > 0 && !widen) {
      notes.push(`${ui.name}: ${items} would add ${added}`);
    } else {
      const { offset, end } = ui.$cstNode;
      const next = replacePageCalls(ui, text.slice(offset, end), offset, items);
      text = text.slice(0, offset) + next + text.slice(end);
    }
  }
  return { text, notes };
}

/** Every model inside `text`, rewritten; `file` says how it is embedded. */
export function rewriteFile(file, text, options) {
  if (!/\bscaffold(Subdomain|Context|Aggregate|Workflow)?\s*\(/.test(text))
    return { text, notes: [] };
  if (file.endsWith(".ddd")) return rewriteModel(text, options);
  const notes = [];
  const one = (all, open, body, close) => {
    const r = rewriteModel(body, options);
    notes.push(...r.notes);
    return r.text === body ? all : open + r.text + close;
  };
  const embedded = file.endsWith(".md")
    ? /(```(?:ddd|loom)[^\n]*\n)([\s\S]*?)(```)/g
    : /(`)((?:[^`\\$]|\\.|\$(?!\{))*)(`)/g;
  return { text: text.replace(embedded, one), notes };
}

function main(argv) {
  const check = argv.includes("--check");
  const options = { widen: argv.includes("--widen") };
  const named = argv.filter((a) => !a.startsWith("--"));
  const files = named.length
    ? named
    : execFileSync("git", ["ls-files", "*.ddd", "*.md", "test/*.ts", "web/*.ts"], {
        encoding: "utf8",
      })
        .trim()
        .split("\n");
  let changed = 0;
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const r = rewriteFile(file, text, options);
    for (const n of r.notes) console.log(`${file}: left alone, ${n}`);
    if (r.text === text) continue;
    changed++;
    if (check) console.log(file);
    else writeFileSync(file, r.text);
  }
  console.log(`${changed} of ${files.length} files ${check ? "need the rewrite" : "rewritten"}`);
  process.exitCode = check && changed > 0 ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
