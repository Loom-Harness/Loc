import { existsSync } from "node:fs";
import { posix } from "node:path";
import { kitFile } from "../../src/generator/_kit/kit.js";

/** `app`, a generated node app, with the helper files of `paths` as the kit has them, and
 *  every kit file those import.  An app ships only the helpers it reads; a test whose own
 *  code reads more takes them from here. */
export function withWholeKit(
  app: ReadonlyMap<string, string>,
  paths: readonly string[],
): Map<string, string> {
  const out = new Map(app);
  const taken = new Set(paths);
  // A set visits what is added to it while it is walked.
  for (const path of taken) {
    const text = kitFile("node", path);
    out.set(path, text);
    for (const [, specifier] of text.matchAll(/ from "(\.[^"]+)"/g)) {
      const next = `${posix.join(posix.dirname(path), specifier!)}.ts`;
      if (existsSync(`kit/node/${next}`)) taken.add(next);
    }
  }
  return out;
}
