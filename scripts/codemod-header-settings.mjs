#!/usr/bin/env node
// The settings of a declaration, written `key: value` (#5826):
//
//   workflow W transactional(serializable)     workflow W transactional: serializable
//   workflow W transactional                   workflow W transactional: default
//   commandHandler H(c: C) isolation(L)        commandHandler H(c: C) isolationLevel: L
//   projection P keyed by k                    projection P key: k
//   testCase T { covers [ X ] }                testCase T { covers: [ X ] }
//   solution S { entitles [ X ] }              solution S { entitles: [ X ] }
//
// A change of spelling only: nothing is parsed, so it reads a file whichever other
// rewrite ran first, and a second run changes nothing.  Each form is matched behind the
// header it belongs to, as a whole string literal or as quoted code, so prose that says
// "keyed by" stays.  Anything else that looks like an old form is listed, never edited.
//
// Usage:  node scripts/codemod-header-settings.mjs [--dry-run] <file>…
// Exit code 2 when something is listed.

import * as fs from "node:fs";
import { pathToFileURL } from "node:url";

/** A name, or a template hole standing for one. */
const NAME = String.raw`(?:\w|\$\{[^{}]*\})+`;
const PARAMS = String.raw`\s*\((?:[^()]|\([^()]*\))*\)`;
const TRANSACTIONAL = new RegExp(
  String.raw`(\bworkflow\s+${NAME}\s+(?:persistedAs:\s*\w+\s*,?\s*)?)transactional\b(?:\s*\(\s*(${NAME})\s*\)|(?=\s*(?:[{"'\`]|requires\b|$)))`,
  "gm",
);
const KEYED = new RegExp(
  String.raw`(\bprojection\s+${NAME}(?:${PARAMS})?\s+)keyed\s+by\s+(?=${NAME})`,
  "g",
);
const ISOLATION = new RegExp(
  String.raw`(\bcommandHandler\s+${NAME}${PARAMS}(?:(?!isolation|[{};\`]).)*?\s)isolation\s*\(\s*(${NAME})\s*\)`,
  "g",
);

/** The two list clauses of `testCase` / `solution`; not a member read (`x.covers[0]`) or
 *  a markdown link (`covers [the rest](…)`). */
const TRACE_LIST = /((?<![.\w])(?:covers|entitles))\s*(?=\[(?![^\]]*\]\())/g;

/** Each form as `{ re, to }`: what follows the first group of a match becomes
 *  `to(match)`.  `back` spells the settings as the grammar before them read them. */
export const HEADER_FORMS = {
  forth: [
    { re: TRANSACTIONAL, to: (m) => `transactional: ${m[2] ?? "default"}` },
    { re: KEYED, to: () => "key: " },
    { re: ISOLATION, to: (m) => `isolationLevel: ${m[2]}` },
    { re: TRACE_LIST, to: () => ": " },
  ],
  back: [
    {
      re: new RegExp(
        String.raw`(\bworkflow\s+${NAME}\s+(?:persistedAs:\s*\w+\s*,?\s*)?)transactional:\s*(${NAME})`,
        "g",
      ),
      to: (m) => (m[2] === "default" ? "transactional" : `transactional(${m[2]})`),
    },
    {
      re: new RegExp(String.raw`(\bprojection\s+${NAME}(?:${PARAMS})?\s+)key:\s*(?=${NAME})`, "g"),
      to: () => "keyed by ",
    },
    {
      re: new RegExp(
        String.raw`(\bcommandHandler\s+${NAME}${PARAMS}(?:(?!isolationLevel|[{};\`]).)*?\s)isolationLevel:\s*(${NAME})`,
        "g",
      ),
      to: (m) => `isolation(${m[2]})`,
    },
    { re: /((?<![.\w])(?:covers|entitles)):\s*(?=\[)/g, to: () => " " },
  ],
};

export const rewrite = (text) =>
  HEADER_FORMS.forth
    .reduce((s, { re, to }) => s.replace(re, (...m) => m[1] + to(m)), text)
    // The same words quoted as code in prose, and the anchor of the heading that does.
    .replace(/`transactional\(((?:\w|[<>…])+)\)`/g, "`transactional: $1`")
    .replace(/`isolation\(((?:\w|[<>…])+)\)`/g, "`isolationLevel: $1`")
    .replace(/`keyed by`/g, "`key:`")
    .replace(/`keyed by (\w+|<\w+>)`/g, "`key: $1`")
    .replace(/folded--keyed-by--one-event/g, "folded--key--one-event")
    // A header fragment a test hands to its template: `" transactional"`, `" isolation(L)"`.
    .replace(/(["'] )transactional(?=["'])/g, "$1transactional: default")
    .replace(/(["'] ?(?:\w+ )?)transactional\((\w+)\)(?=["'])/g, "$1transactional: $2")
    .replace(/(["'] ?)isolation\((\w+)\)(?=["'])/g, "$1isolationLevel: $2");

const FRAGMENT =
  /\btransactional\s*\(\s*[\w<]+\s*\)|["']\s*transactional\s*["']|\bisolation\s*\(\s*\w+\s*\)|["']\s*keyed by\b|\bkeyed by \$\{/;

export function leftovers(text) {
  return text
    .split("\n")
    .flatMap((line, i) => (FRAGMENT.test(line) ? [`${i + 1}: ${line.trim().slice(0, 120)}`] : []));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  for (const file of args.filter((a) => !a.startsWith("--"))) {
    const text = fs.readFileSync(file, "utf8");
    const out = rewrite(text);
    console.log(`${out !== text ? "write" : "same "} ${file}`);
    for (const line of leftovers(out)) {
      console.log(`    ${line}`);
      process.exitCode = 2;
    }
    if (out !== text && !dryRun) fs.writeFileSync(file, out);
  }
}
