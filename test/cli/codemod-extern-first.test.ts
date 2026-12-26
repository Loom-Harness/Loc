// `scripts/codemod-extern-first.mjs`: `extern` moves in front of a handler's
// gates, in a source the grammar no longer parses and in an interpolated
// template, and a second run changes nothing.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

const SCRIPT = join(__dirname, "../../scripts/codemod-extern-first.mjs");
const dir = mkdtempSync(join(tmpdir(), "loom-extern-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(source: string): string {
  const file = join(dir, "m.ts");
  writeFileSync(file, source);
  execFileSync("node", [SCRIPT, file]);
  return readFileSync(file, "utf8");
}

it.each([
  [
    'commandHandler H(c: C): R requires c.s != "x; extern" extern;',
    'commandHandler H(c: C): R extern requires c.s != "x; extern";',
  ],
  [
    "queryHandler Q(n: string): R\n  requires a\n  requires b rateLimited(1, per: days(1)) extern;",
    "queryHandler Q(n: string): R\n  extern requires a\n  requires b rateLimited(1, per: days(1));",
  ],
  [
    "commandHandler H(${p}): R requires ${gate} extern;",
    "commandHandler H(${p}): R extern requires ${gate};",
  ],
  [
    "commandHandler H(c: C): R requires a extern { let x = 1 }",
    "commandHandler H(c: C): R extern requires a { let x = 1 }",
  ],
])("moves `extern`: %s", (before, after) => {
  expect(run(before)).toBe(after);
  expect(run(after)).toBe(after);
});

it("leaves a handler with a body, or with no gate, alone", () => {
  const source =
    "commandHandler H(c: C): R requires a { return c.x }\n" +
    "queryHandler Q(n: string): R extern;\noperation op() extern requires a { }";
  expect(run(source)).toBe(source);
});
