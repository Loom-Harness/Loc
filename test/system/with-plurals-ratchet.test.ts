// `withPlurals` declares, for a model a test composes from fragments, the
// plurals a user's model writes in its `language` block.  Every file using it
// is listed in `with-plurals-ratchet.allowlist.txt`, and the list only
// shrinks: a new test writes its `language` terms in the model, or asserts the
// name as written.

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const TESTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWLIST = path.join(TESTS, "system/with-plurals-ratchet.allowlist.txt");
const IMPORTS = /from "(?:\.\.?\/)+(?:_helpers\/)?plurals\.js"/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "fixtures" ? [] : sources(p);
    return e.name.endsWith(".ts") ? [p] : [];
  });
}

describe("withPlurals users", () => {
  const all = sources(TESTS);
  const users = all
    .filter((f) => IMPORTS.test(readFileSync(f, "utf8")))
    .map((f) => path.relative(TESTS, f).split(path.sep).join("/"))
    .sort();
  const listed = readFileSync(ALLOWLIST, "utf8").split("\n").filter(Boolean);

  it("scans the test tree", () => {
    expectReach("test source files scanned", all.length, 1000);
  });

  it("gains no new user", () => {
    expect(users.filter((f) => !listed.includes(f))).toEqual([]);
  });

  it("lists only files that still use it", () => {
    expect(listed.filter((f) => !users.includes(f))).toEqual([]);
  });
});
