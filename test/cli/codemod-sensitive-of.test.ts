// `scripts/codemod-sensitive-of.mjs`: the `of` clause goes from every text that
// holds a model, and what the script cannot read is listed.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "sensitive-of-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Split, so the rewrite of this repository leaves the old spelling here. */
const OF = " of" + " ";

function run(name: string, text: string): { text: string; status: number | null } {
  const file = join(dir, name);
  writeFileSync(file, text);
  const r = spawnSync("node", ["scripts/codemod-sensitive-of.mjs", file], { encoding: "utf8" });
  return { text: readFileSync(file, "utf8"), status: r.status };
}

describe("codemod-sensitive-of", () => {
  it("drops the clause, and a second run changes nothing", () => {
    const once = run(
      "a.ddd",
      `notes: string sensitive(phi, pii)${OF}patient mask unless a\nssn: string sensitive(\n  pii\n)${OF}this\n`,
    );
    expect(once).toEqual({
      text: "notes: string sensitive(phi, pii) mask unless a\nssn: string sensitive(\n  pii\n)\n",
      status: 0,
    });
    expect(run("a.ddd", once.text).text).toBe(once.text);
  });

  it("lists a word that comes from outside the text", () => {
    const source = `const m = \`x: string sensitive(pii)${OF}\${who}\`;\n`;
    expect(run("b.ts", source)).toEqual({ text: source, status: 2 });
  });
});
