// The frozen-emitter census: the source of every frozen target, hashed.
//
// A frozen target (`frozen` in `src/platform/target-facts.ts`) changes only by
// a byte-identical refactor, by a shared change that flows into it mechanically
// and passes its existing wire-golden leg, or by an honest refusal.  Its
// generator, platform surface and design-pack files are hashed into
// `test/system/frozen-emitters.lock.json`; a change to any of them fails
// `test/system/frozen-emitter-census.test.ts` until it is declared in
// `test/system/frozen-emitters.ledger/` as one of those three kinds, with the
// hash it declares and a review date.  The ledger holds one declaration file per
// declared source file, at that file's path plus `.json`, so declarations of
// different files never conflict.  `--fold` moves the ledger into the lock, so
// a declaration covers one content of one file and expires.
//
//   node scripts/frozen-emitters.mjs                       list undeclared changes
//   node scripts/frozen-emitters.mjs --declare <kind> "<why>"
//                                                          declare every undeclared change
//   node scripts/frozen-emitters.mjs --fold                fold the ledger into the lock
//
// <kind> is `byte-identical`, `flow-through` or `refusal`.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

/** The source each frozen target's emission is written in, by the fact that
 *  freezes it.  The census pins this to the facts: every frozen target has
 *  paths here, and no live one does. */
export const FROZEN_SOURCES = {
  platform: {
    dotnet: ["src/generator/dotnet", "src/platform/dotnet.ts"],
    java: ["src/generator/java", "src/platform/java.ts"],
    python: ["src/generator/python", "src/platform/python.ts"],
    elixir: ["src/generator/elixir", "src/platform/elixir.ts"],
    feliz: ["src/generator/feliz", "src/platform/feliz.ts"],
    flutter: ["src/generator/flutter", "src/platform/flutter.ts"],
  },
  framework: {
    vue: ["src/generator/vue", "vue"],
    svelte: ["src/generator/svelte", "sveltekit"],
    angular: ["src/generator/angular", "angular"],
    phoenixLiveView: ["src/generator/elixir"],
    feliz: ["src/generator/feliz"],
    flutter: ["src/generator/flutter"],
  },
  pack: Object.fromEntries(
    [
      "mantine",
      "chakra",
      "mui",
      "coreComponents",
      "daisyui",
      "shadcnSvelte",
      "flowbite",
      "vuetify",
      "shadcnVue",
      "angularMaterial",
      "primeng",
      "spartanNg",
    ].map((family) => [family, [`designs/${family}`]]),
  ),
};

export const LOCK_PATH = "test/system/frozen-emitters.lock.json";
export const LEDGER_DIR = "test/system/frozen-emitters.ledger";
export const KINDS = ["byte-identical", "flow-through", "refusal"];
/** How long a declaration may stand before it is folded into the lock. */
export const MAX_REVIEW_DAYS = 30;

function walk(rel, out) {
  const abs = path.join(repoRoot, rel);
  if (!fs.existsSync(abs)) return;
  if (fs.statSync(abs).isFile()) {
    out.push(rel);
    return;
  }
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) walk(`${rel}/${e.name}`, out);
}

/** `{ path: sha256 }` over every frozen source file, sorted by path. */
export function hashFrozenSources() {
  const roots = new Set(
    Object.values(FROZEN_SOURCES).flatMap((byTarget) => Object.values(byTarget).flat()),
  );
  const files = [];
  for (const r of roots) walk(r, files);
  const out = {};
  for (const f of [...new Set(files)].sort()) {
    out[f] = crypto
      .createHash("sha256")
      .update(fs.readFileSync(path.join(repoRoot, f)))
      .digest("hex");
  }
  return out;
}

export function readJson(rel, fallback) {
  const abs = path.join(repoRoot, rel);
  return fs.existsSync(abs) ? JSON.parse(fs.readFileSync(abs, "utf8")) : fallback;
}

function writeJson(rel, value) {
  const abs = path.join(repoRoot, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `${JSON.stringify(value, null, 2)}\n`);
}

/** The declarations under `dir`, one per file.  The declared source path is the
 *  file's own path below `dir` without `.json`, so no two files can declare the
 *  same source; a file that is not `.json` comes back with `path` null. */
export function readLedger(dir = LEDGER_DIR) {
  const files = [];
  walk(dir, files);
  return files.sort().map((file) => {
    const named = file.endsWith(".json");
    return {
      file,
      path: named ? file.slice(dir.length + 1, -".json".length) : null,
      ...(named ? readJson(file, {}) : {}),
    };
  });
}

/** The hash each path is allowed to have: the lock's, unless a declaration
 *  names a newer one (`null` = the file is declared deleted). */
export function declaredHashes(lock, ledger) {
  const allowed = new Map(Object.entries(lock).map(([f, h]) => [f, new Set([h])]));
  for (const { path: f, hash: h } of ledger) {
    if (!allowed.has(f)) allowed.set(f, new Set());
    allowed.get(f).add(h);
  }
  return allowed;
}

/** Every frozen path whose content is neither the locked one nor a declared
 *  one: `{ path, hash }`, `hash` null for a deleted file. */
export function undeclaredChanges(current, lock, ledger) {
  const allowed = declaredHashes(lock, ledger);
  const out = [];
  for (const [f, h] of Object.entries(current)) {
    if (!allowed.get(f)?.has(h)) out.push({ path: f, hash: h });
  }
  for (const f of Object.keys(lock)) {
    if (!(f in current) && !allowed.get(f)?.has(null)) out.push({ path: f, hash: null });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function isoDay(d) {
  return d.toISOString().slice(0, 10);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const current = hashFrozenSources();
  const lock = readJson(LOCK_PATH, {});
  const ledger = readLedger();
  if (args[0] === "--fold") {
    writeJson(LOCK_PATH, current);
    fs.rmSync(path.join(repoRoot, LEDGER_DIR), { recursive: true, force: true });
    console.log(`locked ${Object.keys(current).length} frozen source files; ledger cleared`);
  } else if (args[0] === "--declare") {
    const [kind, why] = args.slice(1);
    if (!KINDS.includes(kind) || !why) {
      console.error(`usage: --declare <${KINDS.join("|")}> "<why>"`);
      process.exit(2);
    }
    const changes = undeclaredChanges(current, lock, ledger);
    if (changes.length === 0) {
      console.log("no undeclared change to a frozen target");
    } else {
      const reviewUntil = new Date(Date.now() + MAX_REVIEW_DAYS * 86400000);
      for (const c of changes) {
        writeJson(`${LEDGER_DIR}/${c.path}.json`, {
          kind,
          why,
          reviewUntil: isoDay(reviewUntil),
          hash: c.hash,
        });
      }
      console.log(`declared ${changes.length} file(s) as ${kind}`);
    }
  } else {
    const changes = undeclaredChanges(current, lock, ledger);
    for (const c of changes) console.log(`${c.hash === null ? "deleted" : "changed"} ${c.path}`);
    if (changes.length > 0) process.exit(1);
  }
}
