// A ratchet register kept as a directory of small files, so that two changes
// that touch different items never conflict (a single count, or one list file,
// does: two insertions at the same place collide).

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const names = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

/** How `dir` differs from `expected` (file name → content): one message per
 *  missing, stale or changed file, naming the lines that differ. */
export function diffLineFiles(dir: string, expected: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const name of names(dir)) {
    if (!expected.has(name)) out.push(`${name}: stale file, nothing is listed for it — delete it`);
  }
  for (const [name, content] of [...expected].sort(([a], [b]) => a.localeCompare(b))) {
    const path = join(dir, name);
    const have = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (have === content) continue;
    const before = have.split("\n").filter(Boolean);
    const after = content.split("\n").filter(Boolean);
    const without = (xs: readonly string[], ys: readonly string[]): string[] => {
      const left = [...ys];
      return xs.filter((x) => {
        const i = left.indexOf(x);
        if (i >= 0) left.splice(i, 1);
        return i < 0;
      });
    };
    out.push(
      [
        `${name}:`,
        ...without(after, before).map((l) => `  new, add it:      ${l}`),
        ...without(before, after).map((l) => `  stale, remove it: ${l}`),
      ].join("\n"),
    );
  }
  return out;
}

/** Make `dir` hold exactly `expected`. */
export function writeLineFiles(dir: string, expected: ReadonlyMap<string, string>): void {
  mkdirSync(dir, { recursive: true });
  for (const name of names(dir)) if (!expected.has(name)) rmSync(join(dir, name));
  for (const [name, content] of expected) writeFileSync(join(dir, name), content);
}
