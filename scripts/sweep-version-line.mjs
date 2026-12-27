// Writes `version <N>` as the first statement of every model root in the tree,
// N being the language version this toolchain compiles (`LANGUAGE_VERSION`).
//
//   npx tsc -b && node scripts/sweep-version-line.mjs   write
//   … --check                                          list, change nothing, exit 1 on any
//   … <file>...                                        these files only (.ddd or .md)
//
// A root that has no line gets one; a line with another number gets this one,
// so the same command that adds the lines moves them all when the toolchain's
// major moves.  A second run changes nothing.
//
// What it writes:
//   - every tracked `.ddd` no other tracked `.ddd` imports (an imported file
//     states no version: `loom.version-not-root`);
//   - every whole program in a ```ddd / ```loom fence of a tracked `.md`: a
//     fence that opens with `system` or `import`, holds no elision marker and
//     parses.  A fragment is not a root.
//
// What it leaves:
//   - a frozen snapshot (`test/language-corpus/v<N>/`);
//   - models inside test code: the test helpers write the line
//     (`test/_helpers/versioned.ts`);
//   - models inside `src/` and `web/src/`: they write `LANGUAGE_VERSION`
//     themselves, so they never lag.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EmptyFileSystem } from "langium";
import { createDddServices } from "../out/language/ddd-module.js";
import { withVersionLine } from "../out/language/language-version.js";
import { LANGUAGE_VERSION } from "../out/util/toolchain-version.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT = /^test\/language-corpus\/v\d+\//;
const parser = createDddServices(EmptyFileSystem).Ddd.parser.LangiumParser;

const tracked = (glob) =>
  execFileSync("git", ["ls-files", "-z", glob], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter((f) => f && !SNAPSHOT.test(f));

/** The tracked `.ddd` files another one imports, as repository paths. */
function importedFiles() {
  const out = new Set();
  for (const file of tracked("*.ddd")) {
    const text = readFileSync(resolve(ROOT, file), "utf8");
    for (const m of text.matchAll(/^[ \t]*import\s+"([^"]+)"/gm)) {
      out.add(relative(ROOT, resolve(ROOT, dirname(file), m[1])));
    }
  }
  return out;
}

/** Whether a fence is a program a reader can save and run. */
export function isWholeProgram(text) {
  if (/…|\.\.\./.test(text)) return false;
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  if (!/^\s*(version\s+\d+\s*;?\s*)?(system|import)\b/.test(code)) return false;
  const { value, parserErrors, lexerErrors } = parser.parse(text);
  return (
    parserErrors.length === 0 &&
    lexerErrors.length === 0 &&
    value.members.some((m) => m.$type === "System")
  );
}

/** `md` with the line in every whole-program fence. */
export function sweepMarkdown(md) {
  return md.replace(
    /^([ \t]*)(```(?:ddd|loom)[^\n]*\n)([\s\S]*?)(^[ \t]*```)/gm,
    (all, indent, open, body, close) => {
      // A fence inside a list is indented with it; its text is read without.
      const text = indent ? body.replaceAll(new RegExp(`^${indent}`, "gm"), "") : body;
      if (!isWholeProgram(text)) return all;
      const next = withVersionLine(text);
      const back = indent ? next.replaceAll(/^(?=.)/gm, indent) : next;
      return next === text ? all : `${indent}${open}${back}${close}`;
    },
  );
}

function main(argv) {
  const check = argv.includes("--check");
  const named = argv.filter((a) => !a.startsWith("--"));
  const files = named.length
    ? named.map((f) => relative(ROOT, resolve(f)))
    : [...tracked("*.ddd"), ...tracked("*.md")];
  const imported = importedFiles();
  const changed = [];
  for (const file of files) {
    if (imported.has(file)) continue;
    const text = readFileSync(resolve(ROOT, file), "utf8");
    const next = file.endsWith(".md") ? sweepMarkdown(text) : withVersionLine(text);
    if (next === text) continue;
    changed.push(file);
    if (!check) writeFileSync(resolve(ROOT, file), next);
  }
  if (check) for (const f of changed) console.log(f);
  console.log(
    `version ${LANGUAGE_VERSION}: ${changed.length} of ${files.length} files ${check ? "need the line" : "rewritten"}`,
  );
  process.exitCode = check && changed.length > 0 ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
