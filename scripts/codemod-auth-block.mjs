// Gives every model that signs callers in without an `auth { … }` block the
// one-line block (#5153): `auth: required` and `auth: ui` need one.
//
//   node scripts/codemod-auth-block.mjs [--check] [path…]
//
// Default paths: every tracked `.ddd`, the documents' examples, and every
// tracked test file with a model in it.  A model that has a block is left alone,
// so the script can run again after a merge.  `--check` lists what it would change and exits 1 if anything.
//
// It writes `enforcement: opt`: these models had no default-deny check, so the
// plain block would refuse their ungated reads and writes.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const AUTH_BLOCK = "auth { provider: keycloak  enforcement: opt }";

/** Tests whose models lack the block on purpose: they prove its absence is
 *  refused, or pin how a model without one parses. */
const REFUSED = [
  "system/diagnostic-firing-census",
  "system/no-development-login",
  "language/parsing/reserved-field-name-widening",
].map((t) => `:!test/${t}.test.ts`);

const SIGNS_IN = /\bauth\s*:\s*(?:required|ui)\b/;
/** A block, or in a test's template a placeholder that stands for one. */
const HAS_BLOCK = /(?:^|[\s;{}`"'])auth\s*\{|\$\{\w*(?:auth|oidc|keycloak)\w*(?:\(\w*\))?\}/i;
const COMMENT = /(^|\s)\/\/.*$/gm;

/** The offset after the `}` that closes the `{` at `open`, or -1. */
function closing(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/** The `system … { … }` around `at`, or the whole text for a member declared
 *  outside one (a file of a several-file project). */
function modelAround(text, at) {
  for (const m of [...text.slice(0, at).matchAll(/\bsystem\s+[\w${}]+[^{\n]*\{/g)].reverse()) {
    const end = closing(text, m.index + m[0].length - 1);
    if (end > at) return text.slice(m.index, end);
  }
  return text;
}

/** `text` with the block after the `user { … }` of each model that needs it. */
export function withAuthBlock(text) {
  let out = "";
  let from = 0;
  for (const m of text.matchAll(/(^|\n)([ \t]*)user\s*\{/g)) {
    let end = closing(text, m.index + m[0].length - 1);
    if (end < 0) continue;
    end += /^[ \t]*\/\/.*/.exec(text.slice(end))?.[0].length ?? 0;
    const model = modelAround(text, m.index).replace(COMMENT, "$1");
    if (!SIGNS_IN.test(model) || HAS_BLOCK.test(model)) continue;
    out += `${text.slice(from, end)}\n${m[2]}${AUTH_BLOCK}`;
    from = end;
  }
  return out + text.slice(from);
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const paths = args.filter((a) => !a.startsWith("--"));
  const tracked = execFileSync(
    "git",
    [
      "grep",
      "-lE",
      "auth[[:space:]]*:[[:space:]]*(required|ui)",
      "--",
      ...(paths.length
        ? paths
        : [
            "*.ddd",
            "*.ddd.txt",
            "docs/*.md",
            "test/*.ts",
            "test/*.mjs",
            "web/*.ts",
            ":!test/fixtures/frozen-output",
            ...REFUSED,
          ]),
    ],
    { cwd: root, encoding: "utf8" },
  );
  const changed = [];
  for (const file of tracked.trim().split("\n").filter(Boolean)) {
    const before = readFileSync(join(root, file), "utf8");
    const after = withAuthBlock(before);
    if (after === before) continue;
    changed.push(file);
    if (!check) writeFileSync(join(root, file), after);
  }
  for (const f of changed) console.log(f);
  console.log(`${changed.length} file(s) ${check ? "need" : "got"} an auth block`);
  if (check && changed.length > 0) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
