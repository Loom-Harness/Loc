#!/usr/bin/env node
// Runs the rewrites of one pass over the repository, each alone or together.
//
//   node scripts/rewrite-pass.mjs list <step>      the files it would change
//   node scripts/rewrite-pass.mjs dry-run <step>   its full report, writes nothing
//   node scripts/rewrite-pass.mjs apply <step|all>    `all` leaves out the steps
//                                                  marked `alone`
//   node scripts/rewrite-pass.mjs check-order [n] [file…]  apply every step to n files in
//                                                  two orders and compare
//
// After `apply all`, the typing ledger's keys have moved; re-key it once, or
// its test is red:
//   LOOM_TYPING_DIFF_REKEY=origin/main npx vitest run test/system/typing-differential.test.ts
//
// A step is a script that takes `[--dry-run] <file>…`, prints `write <file>` or
// `same <file>` for each, and exits 0, or 2 when it leaves something to a
// person.  Needs `npm run build`.

import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const git = (args, cwd = ROOT) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });

/** Tracked files that are rewritten by hand or by a re-record, never by a step.
 *  A model is also committed as `.ddd.txt` (the frozen-output inputs, the
 *  diagnostic fixtures): a step reads those as models. */
const NEVER =
  /^test\/system\/frozen-output|baseline-output|typing-differential|wire-golden|^src\/|^web\/src\/(?!examples)|^scripts\/(codemod-|rewrite)|^experience_gathered/;
const tracked = (re) =>
  git(["ls-files"])
    .split("\n")
    .filter((f) => re.test(f) && !NEVER.test(f));
const mentions = (files, re) =>
  files.filter((f) => re.test(fs.readFileSync(path.join(ROOT, f), "utf8")));

export const STEPS = [
  {
    id: "tenant",
    script: "scripts/codemod-tenant-field.mjs",
    files: () => [
      ...tracked(/\.ddd(\.txt)?$/),
      ...mentions(
        tracked(/\.(json|mjs|tsx?|md)$/),
        /tenantId|orgId|\b(acme|globex|initech|umbrella|oscorp|pym)\b/,
      ),
    ],
  },
  {
    id: "resources",
    script: "scripts/codemod-resources-clause.mjs",
    files: () => mentions(tracked(/\.(ddd|ddd\.txt|md|mjs|tsx?)$/), /\bdataSources\s*:/),
  },
  {
    id: "header-settings",
    // Lands on its own, ahead of the pass; a lane runs it when it rebases.
    alone: true,
    script: "scripts/codemod-header-settings.mjs",
    files: () =>
      mentions(
        tracked(/\.(ddd|ddd\.txt|md|mjs|tsx?)$/),
        /transactional|keyed by|keyed-by|\b(covers|entitles)\s*\[|\bisolation\s*\(/,
      ),
  },
  {
    id: "removed-settings",
    // Lands on its own, ahead of the pass; a lane runs it when it rebases.
    alone: true,
    script: "scripts/codemod-removed-settings.mjs",
    files: () =>
      mentions(
        tracked(/\.(ddd|ddd\.txt|md|mjs|tsx?)$/),
        /\b(urlStyle|sessions|vhost|exchange|isolationLevel|contexts|origins|design|favicon)\s*:|auth\s*:\s*required/,
      ),
  },
  // Changes schema names, so it lands with the tenant step's re-mint.
  {
    id: "schema",
    script: "scripts/codemod-resource-settings.mjs",
    files: () =>
      mentions(
        tracked(/\.(ddd|ddd\.txt|md|mjs|tsx?)$/),
        /\btablePrefix\b|kind:\s*eventLog\b.*\bschema:/,
      ),
  },
  {
    id: "access-word",
    script: "scripts/codemod-field-access.mjs",
    files: () =>
      mentions(
        tracked(/\.(ddd|ddd\.txt|md|mjs|tsx?)$/),
        /\b(immutable|managed|token|internal|secret)\b/,
      ),
  },
];

/** The steps of the pass: what `all` and the order check run. */
const ready = () => STEPS.filter((s) => s.script && !s.alone);

/** A line two steps write: the order check always reads the files that hold one. */
const SHARED_LINE =
  /^(?=.*\b(tenantId|resources|dataSources)\b)(?=.*\b(immutable|managed|token|internal|secret)\b)/m;

function run(step, files, { dryRun, cwd = ROOT }) {
  let out = "";
  let code = 0;
  for (let i = 0; i < files.length; i += 400) {
    const r = spawnSync(
      "node",
      [path.join(cwd, step.script), ...(dryRun ? ["--dry-run"] : []), ...files.slice(i, i + 400)],
      { cwd, encoding: "utf8", maxBuffer: 1 << 28 },
    );
    if (r.status !== 0 && r.status !== 2) throw new Error(`${step.id} failed:\n${r.stderr}`);
    out += r.stdout;
    code ||= r.status;
  }
  return { out, code };
}

/** `n` files spread over the ones two steps both read, filled from the rest. */
function sample(n) {
  const sets = ready().map((s) => new Set(s.files()));
  const all = [...new Set(sets.flatMap((s) => [...s]))].sort();
  const shared = all.filter((f) => sets.filter((s) => s.has(f)).length > 2);
  const spread = (list, k) =>
    k >= list.length
      ? list
      : Array.from({ length: k }, (_, i) => list[Math.floor((i * list.length) / k)]);
  const touching = spread(mentions(all, SHARED_LINE), Math.ceil(n / 4));
  const first = [...new Set([...touching, ...spread(shared, n - touching.length)])];
  return [
    ...first,
    ...spread(
      all.filter((f) => !first.includes(f)),
      n - first.length,
    ),
  ];
}

function checkOrder(n, named) {
  const files = named.length ? named : sample(n);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rewrite-order-"));
  const trees = ["forward", "backward"].map((name) => {
    const tree = path.join(dir, name);
    git(["worktree", "add", "-q", "--detach", tree, "HEAD"]);
    for (const l of ["node_modules", "out"]) fs.symlinkSync(path.join(ROOT, l), path.join(tree, l));
    // The scripts as they stand, committed or not.
    fs.cpSync(path.join(ROOT, "scripts"), path.join(tree, "scripts"), { recursive: true });
    return tree;
  });
  try {
    const orders = [ready(), [...ready()].reverse()];
    orders.forEach((steps, i) => {
      for (const step of steps) {
        const mine = new Set(step.files());
        run(
          step,
          files.filter((f) => mine.has(f)),
          { dryRun: false, cwd: trees[i] },
        );
      }
    });
    const read = (tree, f) => fs.readFileSync(path.join(tree, f), "utf8");
    const differ = files.filter((f) => read(trees[0], f) !== read(trees[1], f));
    const changed = files.filter(
      (f) => read(trees[0], f) !== fs.readFileSync(path.join(ROOT, f), "utf8"),
    );
    console.log(
      `${ready()
        .map((s) => s.id)
        .join(
          " + ",
        )}: ${files.length} files, ${changed.length} changed, ${differ.length} differ by order`,
    );
    for (const f of differ) console.log(`    differs ${f}`);
    process.exitCode = differ.length ? 1 : 0;
  } finally {
    for (const tree of trees) git(["worktree", "remove", "--force", tree]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const [command, arg, ...rest] = process.argv.slice(2);
const chosen = () => {
  if (arg === "all") return ready();
  const step = STEPS.find((s) => s.id === arg);
  if (!step) throw new Error(`steps: ${STEPS.map((s) => s.id).join(", ")}, all`);
  if (!step.script) throw new Error(`${step.id} waits for ${step.waits}`);
  return [step];
};

if (command === "check-order") checkOrder(Number(arg ?? 50), rest);
else if (["list", "dry-run", "apply"].includes(command)) {
  for (const step of chosen()) {
    const { out, code } = run(step, step.files(), { dryRun: command !== "apply" });
    if (command === "list") {
      for (const line of out.split("\n")) if (line.startsWith("write ")) console.log(line.slice(6));
    } else process.stdout.write(out);
    process.exitCode ||= code;
  }
} else {
  console.error("usage: rewrite-pass.mjs list|dry-run|apply <step|all> | check-order [n] [file…]");
  process.exitCode = 1;
}
