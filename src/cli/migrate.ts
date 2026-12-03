import * as fs from "node:fs";
import * as path from "node:path";

import {
  type ChainEntry,
  EMPTY_CHAIN,
  entryPath,
  MIGRATIONS_DIR,
  type MigrationChain,
  parseChain,
  serializeEntry,
} from "../system/migration-chain.js";

// ---------------------------------------------------------------------------
// The filesystem side of the migration chain: `<source-dir>/migrations/`.
// `src/system/migration-chain.ts` owns the format and every rule; this file
// only moves its files on and off disk.
// ---------------------------------------------------------------------------

/** `migrations/` beside the entry `.ddd`. */
function migrationsDir(sourceFile: string): string {
  return path.join(path.dirname(path.resolve(sourceFile)), MIGRATIONS_DIR);
}

/** The committed chains for `sourceFile`, or `undefined` when the source has
 *  no `migrations/` directory (nothing recorded yet).  Throws
 *  `MigrationChainError` when the directory cannot be read as its chains. */
export function readMigrationChain(sourceFile: string): MigrationChain | undefined {
  const dir = migrationsDir(sourceFile);
  if (!fs.existsSync(dir)) return undefined;
  return readChainDir(dir);
}

/** Like {@link readMigrationChain}, but a missing directory is an empty chain
 *  — what `migrate add` appends to. */
export function readMigrationChainOrEmpty(sourceFile: string): MigrationChain {
  return readMigrationChain(sourceFile) ?? EMPTY_CHAIN;
}

function readChainDir(dir: string): MigrationChain {
  return parseChain(readDirFiles(dir));
}

/** The `.json` files under `sourceFile`'s `migrations/`, as `parseChain` /
 *  `parseForkedChain` take them; `undefined` when the directory is absent. */
export function readChainFiles(
  sourceFile: string,
): { name: string; content: string }[] | undefined {
  const dir = migrationsDir(sourceFile);
  return fs.existsSync(dir) ? readDirFiles(dir) : undefined;
}

/** Every `.json` file under `dir`, keyed by its `/`-separated path relative to
 *  `dir` — the chain directories (`contexts/<Context>/`, `deployables/<d>/`)
 *  and any stray file `parseChain` should refuse. */
function readDirFiles(dir: string): { name: string; content: string }[] {
  const out: { name: string; content: string }[] = [];
  const walk = (rel: string): void => {
    for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(child);
      else if (ent.name.endsWith(".json")) {
        out.push({ name: child, content: fs.readFileSync(path.join(dir, child), "utf8") });
      }
    }
  };
  walk("");
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Delete `entries`' files from `sourceFile`'s `migrations/`, and any chain
 *  directory left empty.  Returns the deleted paths. */
export function deleteChainEntries(sourceFile: string, entries: readonly ChainEntry[]): string[] {
  const dir = migrationsDir(sourceFile);
  return entries.map((e) => {
    const file = path.join(dir, entryPath(e));
    fs.rmSync(file);
    const chainDir = path.dirname(file);
    if (fs.readdirSync(chainDir).length === 0) fs.rmdirSync(chainDir);
    return file;
  });
}

/** Write `entries` into `sourceFile`'s `migrations/`, creating their chain
 *  directories.  Returns the written paths. */
export function writeChainEntries(sourceFile: string, entries: readonly ChainEntry[]): string[] {
  const dir = migrationsDir(sourceFile);
  return entries.map((e) => {
    const file = path.join(dir, entryPath(e));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, serializeEntry(e));
    return file;
  });
}
