// The `.ddd` files that reach a given file through `import`: a CLI command that
// edits an imported file has to check the projects built on top of it.

import * as fs from "node:fs";
import * as path from "node:path";

const IMPORT = /^[ \t]*import[ \t]+"([^"\n]+)"/gm;

/** The directory importers are searched in: the nearest ancestor of `file`
 *  holding `.git`; without one, the working directory when `file` is inside
 *  it, else the file's own directory. */
function searchRoot(file: string): string {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    if (path.dirname(dir) === dir) break;
  }
  const cwd = process.cwd();
  return file.startsWith(`${cwd}${path.sep}`) ? cwd : path.dirname(file);
}

function dddFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const child = path.join(dir, e.name);
    if (e.isDirectory()) {
      return e.name.startsWith(".") || e.name === "node_modules" ? [] : dddFiles(child);
    }
    return e.isFile() && e.name.endsWith(".ddd") ? [child] : [];
  });
}

/** The entry files of the projects that import `file`, directly or through
 *  other files: every importer that nothing else imports.  `file` itself is
 *  not listed.  An importer outside {@link searchRoot} is not seen. */
export function importingEntries(file: string): string[] {
  const importers = new Map<string, string[]>();
  for (const from of dddFiles(searchRoot(file))) {
    for (const m of fs.readFileSync(from, "utf8").matchAll(IMPORT)) {
      const to = path.resolve(path.dirname(from), m[1]!);
      importers.set(to, [...(importers.get(to) ?? []), from]);
    }
  }
  const reaching = new Set<string>([file]);
  const queue = [file];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const from of importers.get(next) ?? []) {
      if (reaching.has(from)) continue;
      reaching.add(from);
      queue.push(from);
    }
  }
  return [...reaching]
    .filter((f) => f !== file && !(importers.get(f) ?? []).some((i) => reaching.has(i)))
    .sort();
}
