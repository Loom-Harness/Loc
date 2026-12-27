// Takes the version cut (`test/language-corpus/README.md`, steps 2 to 6), or
// rehearses it on a tree of branches that are not on `main` yet.
//
//   node scripts/version-cut.mjs <major>                      the cut, in this checkout
//   node scripts/version-cut.mjs --rehearse <dir> <ref>…      a local tree: main and the refs, merged in order
//   node scripts/version-cut.mjs --rehearse <dir> --continue <ref>…
//                                                             after resolving a conflict: commits it and merges the rest
//
// A rehearsal makes the worktree `<dir>` on the local branch `rehearse/<name of
// the folder>` and pushes nothing.  It stops at the first conflict it cannot
// settle and lists the files.  Generated files it settles itself, by taking the
// incoming side, and names at the end: the parser is generated again, and the
// recorded ones (goldens, locks, typing counts) need a run that records them.
// Git remembers each hand-made resolution (`rerere`), so a repeat after the next
// train asks only about what is new.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = "test/system/language-version.test.ts";
const RECORDED = [
  /^src\/language\/generated\//,
  /^test\/behavioral\/wire-golden/,
  /^test\/system\/frozen-output\//,
  /^test\/system\/node-api-unit-import-census\.allowlist\//,
  /^test\/system\/typing-differential\.(allowance|legacy)\//,
];
/** The codemods a model written before a merged branch may still need. */
const CODEMODS = [
  { script: "codemod-auth-block.mjs", files: null },
  { script: "codemod-send-routes.mjs", files: "*.ddd" },
  { script: "codemod-model-roots.mjs", files: null },
];

const started = Date.now();
const say = (text) =>
  console.log(`[${String(Math.round((Date.now() - started) / 1000)).padStart(4)}s] ${text}`);

/** Run a command in `cwd`; its output shows only when it fails. */
function run(cwd, command, args, env = {}) {
  const r = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 1 << 28,
  });
  if (r.status !== 0) {
    process.stderr.write(`${r.stdout}${r.stderr}`);
    throw new Error(`${command} ${args.join(" ")} failed`);
  }
  return r.stdout;
}

/** Steps 2 to 6 of the README, in the checkout at `root`. */
function takeCut(root, major) {
  const version = `${major}.0.0`;
  const pinned = new RegExp(`^  ${major}: "[0-9a-f]{64}",$`, "m");
  if (pinned.test(readFileSync(join(root, GATE), "utf8")))
    throw new Error(`version ${major} is cut already: a snapshot never changes`);
  // What a cut that stopped left behind.
  rmSync(join(root, `test/language-corpus/v${major}`), { recursive: true, force: true });
  run(root, "npm", [
    "version",
    version,
    "--no-git-tag-version",
    "--allow-same-version",
    "--ignore-scripts",
  ]);
  edit(join(root, "src/util/toolchain-version.ts"), (s) =>
    s.replace(/TOOLCHAIN_VERSION = "[^"]*"/, `TOOLCHAIN_VERSION = "${version}"`),
  );
  // The two pages that show the current number.
  edit(join(root, "docs/observability.md"), (s) =>
    s.replace(/("toolchain": )"[\d.]+"(,\s*"language": )\d+/, `$1"${version}"$2${major}`),
  );
  edit(join(root, "docs/language-reference/01-lexical-structure.md"), (s) =>
    s
      .replace(/^version \d+$/gm, `version ${major}`)
      .replace(
        /language version \d+; this toolchain compiles version \d+\./g,
        `language version ${major + 1}; this toolchain compiles version ${major}.`,
      ),
  );
  run(root, "npx", ["tsc", "-b"]);
  say(`version ${version}`);
  say(run(root, "node", ["scripts/sweep-version-line.mjs"]).trim());
  run(root, "npx", ["vitest", "run", "test/cli/json-report.test.ts", "-u"]);
  run(root, "npx", ["vitest", "run", GATE], { LOOM_LANGUAGE_CORPUS_CUT: "1" });
  const manifest = readFileSync(join(root, `test/language-corpus/v${major}/manifest.json`));
  const digest = createHash("sha256").update(manifest).digest("hex");
  say(`snapshot of ${JSON.parse(manifest.toString()).roots.length} models`);
  edit(join(root, GATE), (s) =>
    s.replace(
      /(const FROZEN_MANIFESTS: Record<number, string> = \{)([\s\S]*?)(\};)/,
      (_all, open, rows, close) => {
        const others = rows
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith(`${major}:`));
        return `${open}\n${[...others, `${major}: "${digest}",`].map((l) => `  ${l}\n`).join("")}${close}`;
      },
    ),
  );
  run(root, "npx", ["vitest", "run", GATE]);
  say("the frozen-corpus gate passes");
}

function edit(file, change) {
  const before = readFileSync(file, "utf8");
  const after = change(before);
  if (after !== before) writeFileSync(file, after);
}

// ---------------------------------------------------------------------------
// The rehearsal
// ---------------------------------------------------------------------------

/** `node_modules` of the main checkout, with the workspace links pointing into
 *  this tree: the packages are part of what is rehearsed. */
function linkModules(root) {
  const from = join(REPO, "node_modules");
  const to = join(root, "node_modules");
  if (existsSync(to)) return;
  mkdirSync(to);
  for (const entry of readdirSync(from)) {
    if (["@loom", "ddd-mcp", "ddd-dap"].includes(entry))
      cpSync(join(from, entry), join(to, entry), { recursive: true, verbatimSymlinks: true });
    else symlinkSync(join(from, entry), join(to, entry));
  }
}

function rehearse(dir, continued, refs) {
  const root = resolve(dir);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const conflicted = () =>
    git("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
  const recorded = new Set();

  if (!continued) {
    run(REPO, "git", ["fetch", "-q", "origin"]);
    run(REPO, "git", [
      "worktree",
      "add",
      "-q",
      "-b",
      `rehearse/${basename(root)}`,
      root,
      "origin/main",
    ]);
    git("config", "rerere.enabled", "true");
    linkModules(root);
  } else if (existsSync(resolve(root, git("rev-parse", "--git-path", "MERGE_HEAD").trim()))) {
    git("add", "-A");
    git("commit", "-q", "--no-edit");
  }

  for (const ref of refs) {
    if (spawnSync("git", ["merge-base", "--is-ancestor", ref, "HEAD"], { cwd: root }).status === 0)
      continue;
    const merged = spawnSync("git", ["merge", "-q", "--no-edit", ref], {
      cwd: root,
      encoding: "utf8",
    });
    if (merged.status !== 0) {
      for (const file of conflicted()) {
        if (!RECORDED.some((r) => r.test(file))) continue;
        recorded.add(file);
        const theirs = spawnSync("git", ["checkout", "--theirs", "--", file], { cwd: root });
        if (theirs.status !== 0) rmSync(join(root, file), { force: true });
        // A file both sides renamed keeps its markers through the checkout.
        else
          edit(join(root, file), (s) =>
            s.replace(/^<{7,8} .*\n[\s\S]*?^={7,8}\n([\s\S]*?)^>{7,8} .*\n/gm, "$1"),
          );
        git("add", "-A", "--", file);
      }
      const open = conflicted().filter((f) => {
        const path = join(root, f);
        return (
          !existsSync(path) ||
          /^<<<<<<< /m.test(readFileSync(path, "utf8")) ||
          !resolvedByHand(git, f)
        );
      });
      if (open.length > 0) {
        say(
          `${ref}: ${open.length} file(s) to resolve in ${root}, then run again with --continue:`,
        );
        for (const f of open) console.log(`  ${f}`);
        process.exitCode = 1;
        return;
      }
      git("add", "-A");
      git("commit", "-q", "--no-edit");
    }
    say(`merged ${ref}`);
  }

  run(root, "npm", ["run", "langium:generate"]);
  run(root, "npx", ["tsc", "-b"]);
  for (const { script, files } of CODEMODS) {
    if (!existsSync(join(root, "scripts", script))) continue;
    const named = files
      ? git("ls-files", files, ":!test/language-corpus/v*").split("\n").filter(Boolean)
      : [];
    const said = run(root, "node", [`scripts/${script}`, ...named])
      .trim()
      .split("\n");
    say(`${script}: ${said.at(-1) || "nothing to do"}`);
  }
  run(root, "npx", ["biome", "check", "--write", "test"]);
  // Read off the merged tree, not the files: a cut that stopped has moved them.
  const before = git("show", "HEAD:src/util/toolchain-version.ts");
  takeCut(root, 1 + Number(/TOOLCHAIN_VERSION = "(\d+)/.exec(before)[1]));
  git("add", "-A");
  git("commit", "-q", "-m", "Rehearsal: the version cut");
  say(run(root, "node", ["scripts/test-typecheck.mjs"]).trim().split("\n").at(-1));
  if (recorded.size > 0) {
    say("settled by the incoming side, to be recorded again:");
    for (const f of recorded) console.log(`  ${f}`);
  }
}

/** Whether both sides changed the file, so a kept resolution can hold; a file
 *  one side deleted has none and is always asked about. */
function resolvedByHand(git, file) {
  const stages = git("ls-files", "-u", "--", file).split("\n").filter(Boolean);
  return stages.some((l) => / 2\t/.test(l)) && stages.some((l) => / 3\t/.test(l));
}

const args = process.argv.slice(2);
if (args[0] === "--rehearse" && args[1]) {
  const rest = args.slice(2);
  rehearse(
    args[1],
    rest.includes("--continue"),
    rest.filter((a) => a !== "--continue"),
  );
} else if (/^\d+$/.test(args[0] ?? "")) {
  takeCut(REPO, Number(args[0]));
} else {
  console.error("usage: version-cut.mjs <major> | --rehearse <dir> [--continue] <ref>…");
  process.exitCode = 2;
}
